#pragma once

#include "MacMapWidget.h"
#include <cmath>
#include <cstdint>
#include <iterator>

namespace FortMacDamageNumbers
{
// Mac CL 14190742. ServerAbilityRPCBatch opens before the guest's effects.
// FlushPendingCues (0x234d840) can open its own batch *after* the effects.
constexpr uintptr_t BeginRPC = 0x22fdc4f, FlushRPC = 0x22fdcc9, UnwindRPC = 0x22fdd3a;
constexpr uintptr_t BeginCues = 0x22fddc4, FlushCues = 0x22fde3e;
constexpr uintptr_t BatchingRVA = 0x390d4e0, ApplySpecRVA = 0x5cf070;
constexpr unsigned BatchingSlot = 0x1410 / 8, ApplySpecSlot = 0x608 / 8;
constexpr uintptr_t PlayerTables[] = {0xab5a700, 0xab5d2a0, 0xab78de0, 0xadc42c8, 0xadec800};
constexpr uintptr_t AbilityTables[] = {0xaaacf00, 0xab33930};
constexpr uintptr_t CueManagerTable = 0xaab9800, ProcessCueRVA = 0x234beb0, FlushPendingRVA = 0x234c9a0;
constexpr unsigned ProcessCueSlot = 0x2a0 / 8, FlushPendingSlot = 0x288 / 8;

constexpr uintptr_t Avatar = 0x3d8, Role = 0xf0, HealthSet = 0xc10, DownedFlags = 0x552;
constexpr uint8_t Authority = 3, DownedBit = 2;
// FortHealthSet.Health / CurrentShield + GameplayAttributeData.CurrentValue.
constexpr uintptr_t Health = 0x30 + 0xc, Shield = 0x80 + 0xc;
constexpr uintptr_t Magnitude = 0xf30, Pending = 0xf5a, HitActor = 0xf60;
constexpr uintptr_t OtherMagnitude = 0xf54, OtherHitActor = 0xf68;

struct FTarget
{
    void* Pawn = nullptr;
    void* Attributes = nullptr;
    float Before = 0;
    bool WasDowned = false;
    float CueLoss = -1;
    void* Source = nullptr;
    bool MultipleLosses = false;
    bool Late = false;

    static float Total(void* Set)
    {
        using FortMacMap::Field;
        const float HP = Field<float>(Set, Health), Armor = Field<float>(Set, Shield);
        return (HP >= 0 && Armor >= 0) ? HP + Armor : -1.0f;
    }

    static FTarget Capture(void* Pawn)
    {
        using FortMacMap::Field;
        if (!Pawn || Field<uint8_t>(Pawn, Role) != Authority) return {};
        void* Set = Field<void*>(Pawn, HealthSet);
        if (!Set) return {};
        return {Pawn, Set, Total(Set), (Field<uint8_t>(Pawn, DownedFlags) & DownedBit) != 0};
    }

    bool Sample(float& Loss) const
    {
        using FortMacMap::Field;
        if (!Pawn || Before < 0 || !std::isfinite(Before) ||
            Field<void*>(Pawn, HealthSet) != Attributes || Field<uint8_t>(Pawn, Role) != Authority) return false;
        if (CueLoss >= 0)
        {
            Loss = CueLoss;
            return true;
        }
        // A knock starts a new DBNO health pool. It wasn't part of the shot.
        const bool Knock = !WasDowned && (Field<uint8_t>(Pawn, DownedFlags) & DownedBit);
        const float After = Knock ? 0.0f : Total(Attributes);
        if (!(After >= 0 && After <= Before)) return false;
        Loss = Before - After;
        return true;
    }

    bool Correct(float& Display) const
    {
        float Loss;
        if (!Sample(Loss) || Loss == Display) return false;
        Display = Loss;
        return true;
    }
};

// FGameplayCuePendingExecute holds a cosmetic copy, either parameters or
// FGameplayEffectSpecForRPC. Correct it before the manager adds magnitudes
// (0x234c564 / 0x234c6ab), including when no player batch is opened.
constexpr uintptr_t CueSystem = 0x30, CueType = 0x28, RawMagnitude = 0xb4;
constexpr uintptr_t ModifiedAttributes = 0x40, AttributeStride = 0x40, AttributeMagnitude = 0x38;

struct FDamageNames
{
    uint64_t Attribute, Damage, Shielded, Physical;
};

inline float* DamageMagnitude(void* Cue, const FDamageNames& Names)
{
    using FortMacMap::Field;
    if (Field<uint8_t>(Cue, CueType) == 1)
    {
        auto* Items = Field<uint8_t*>(Cue, ModifiedAttributes);
        const int32_t Count = Field<int32_t>(Cue, ModifiedAttributes + 8);
        for (int32_t i = 0; Items && i < Count; ++i)
        {
            auto* Item = Items + i * AttributeStride;
            void* Property = Field<void*>(Item, 0x10);
            if (Property && Field<uint64_t>(Property, 0x28) == Names.Attribute)
                return &Field<float>(Item, AttributeMagnitude);
        }
    }
    else if (Field<uint8_t>(Cue, CueType) == 0)
    {
        // TInlineAllocator<1> stores a single tag in the cue itself.
        auto* Tags = Field<uint64_t*>(Cue, 8);
        if (!Tags) Tags = static_cast<uint64_t*>(Cue);
        for (int32_t i = 0; i < Field<int32_t>(Cue, 0x10); ++i)
            if (Tags[i] == Names.Damage || Tags[i] == Names.Shielded || Tags[i] == Names.Physical)
                return &Field<float>(Cue, RawMagnitude);
    }
    return nullptr;
}

struct FBatch
{
    void* Shooter = nullptr;
    FTarget Targets[16];
    unsigned Count = 0;

    // Keep the first sample for each pawn, even across multiple pellets.
    void Remember(const FTarget& Target)
    {
        if (!Target.Pawn || Target.Pawn == Shooter || Count == std::size(Targets)) return;
        for (unsigned i = 0; i < Count; ++i) if (Targets[i].Pawn == Target.Pawn) return;
        Targets[Count] = Target;
        Targets[Count++].Source = Shooter;
    }

    // Sum measured deltas, never the health change between effects.
    // Only an active RPC supplies a shooter at enqueue time.
    void Record(FTarget Target, void* Source, float Loss)
    {
        if (!Target.Pawn || Target.Pawn == Source || !std::isfinite(Loss) || Loss < 0) return;
        for (unsigned i = 0; i < Count; ++i)
        {
            auto& Entry = Targets[i];
            if (Entry.Pawn != Target.Pawn || Entry.Source != Source ||
                Entry.Attributes != Target.Attributes) continue;
            if (Entry.CueLoss > 0 && Loss > 0) Entry.MultipleLosses = true;
            Entry.CueLoss = Entry.CueLoss < 0 ? Loss : Entry.CueLoss + Loss;
            return;
        }
        if (Count == std::size(Targets)) return;
        Target.Source = Source;
        Target.CueLoss = Loss;
        Targets[Count++] = Target;
    }

    // Never recreate a sample consumed by a synchronous flush.
    void AddLate(const FTarget& Target, void* Source, float Loss)
    {
        for (unsigned i = 0; i < Count; ++i)
        {
            auto& Entry = Targets[i];
            if (Entry.Pawn != Target.Pawn || Entry.Attributes != Target.Attributes ||
                Entry.Source != Source || Entry.CueLoss < 0) continue;
            Entry.CueLoss += Loss;
            Entry.Late = true;
            return;
        }
    }

    bool Correct(void* Hit, float& Display, bool Promoted = false) const
    {
        if (!Hit || Hit == Shooter) return false;
        const FTarget* Match = nullptr;
        for (unsigned i = 0; i < Count; ++i)
        {
            const auto& Entry = Targets[i];
            if (Hit != Entry.Pawn || (Entry.Source && Entry.Source != Shooter)) continue;
            if (Match) return false; // mixed known and anonymous sources
            Match = &Entry;
        }
        if (!Match || (Display == 0 && !Match->Late && !Promoted)) return false;
        // Anonymous effects might belong to different shooters. Their sum
        // is only an upper bound, not a reason to inflate a native slot.
        if (!Match->Source && Match->MultipleLosses && Display < Match->CueLoss) return false;
        return Match->Correct(Display);
    }

    bool Check(void* Pawn, uintptr_t Caller, bool Enabled)
    {
        using FortMacMap::Field;
        if (Caller == BeginRPC || Caller == BeginCues)
        {
            if (Caller == BeginRPC) Count = 0;
            Shooter = Enabled && Field<uint8_t>(Pawn, Role) == Authority ? Pawn : nullptr;
            return false;
        }
        if (Caller != FlushRPC && Caller != FlushCues && Caller != UnwindRPC) return false;
        bool Changed = false;
        void* Hit = nullptr;
        void* Other = nullptr;
        if (Enabled && Shooter && Shooter == Pawn && Caller != UnwindRPC &&
            Field<uint8_t>(Pawn, Role) == Authority && Field<uint8_t>(Pawn, Pending))
        {
            Hit = Field<void*>(Pawn, HitActor);
            Other = Field<void*>(Pawn, OtherHitActor);
            // InvokeBatchedCues promotes the second slot if the first is empty
            // or both refer to the same actor (0x390cae6). Leave buildings alone.
            float& Primary = Field<float>(Pawn, Magnitude);
            float& Secondary = Field<float>(Pawn, OtherMagnitude);
            // Only consume anonymous losses for slots actually processed.
            const bool Promote = Other == Hit && Primary > 0;
            if (Hit && Hit != Other && Primary >= 0) Changed = Correct(Hit, Primary);
            if (Hit == Other || !(Primary > 0 || Changed)) Hit = nullptr;
            // A duplicate may already have been reduced to zero in OnCue.
            const bool ChangedOther = Other && Secondary >= 0 && Correct(Other, Secondary, Promote);
            if (!(Secondary > 0 || Promote || ChangedOther)) Other = nullptr;
            Changed |= ChangedOther;
        }
        // A manager flush can visit several shooters in the same detached
        // queue. Only consume anonymous samples for victims in this flush.
        // Remaining entries expire with FlushCuesWithDamageSamples.
        unsigned Remaining = 0;
        if (Caller == FlushCues)
        {
            for (unsigned i = 0; i < Count; ++i)
                if (Targets[i].Source ? Targets[i].Source != Pawn
                                      : Targets[i].Pawn != Hit && Targets[i].Pawn != Other)
                    Targets[Remaining++] = Targets[i];
        }
        Shooter = nullptr;
        Count = Remaining;
        return Changed;
    }
};

struct FEffect
{
    void* System;
    FTarget Target;

    FEffect* Parent = nullptr;
    float NestedLoss = 0;
    void* EarlySource = nullptr;

    // Each ancestor spans this same health interval. Exclude only losses
    // already reported for this pawn and this particular health set.
    void AccountNested(float Loss)
    {
        if (!(Loss > 0)) return;
        for (auto* Outer = Parent; Outer; Outer = Outer->Parent)
            if (Outer->Target.Pawn == Target.Pawn && Outer->Target.Attributes == Target.Attributes)
                Outer->NestedLoss += Loss;
    }
    bool Measured = false;

    // Only resolve a first zero inside the same active effect and RPC.
    // Never keep a pointer to native cue storage beyond OnCue.
    void Finish(FBatch& Queue, FBatch& RPC)
    {
        if (Measured || !RPC.Shooter) return;
        if (!EarlySource)
        {
            // Without a recognized cue the old fallback sampled at FlushRPC,
            // including damage or healing AFTER ApplySpec returned. Freeze
            // the outer interval here. An ancestor for the same pawn owns
            // uncued children, while cued children already added NestedLoss.
            if (!Target.Pawn || Target.Pawn == RPC.Shooter) return;
            for (auto* Outer = Parent; Outer; Outer = Outer->Parent)
                if (Outer->Target.Pawn == Target.Pawn && Outer->Target.Attributes == Target.Attributes)
                    return;
            for (unsigned i = 0; i < RPC.Count; ++i)
            {
                auto& Entry = RPC.Targets[i];
                if (Entry.Pawn != Target.Pawn || Entry.Attributes != Target.Attributes ||
                    Entry.Source != RPC.Shooter) continue;
                float Delta;
                if (Target.Sample(Delta))
                    RPC.Record(Target, RPC.Shooter, Delta > NestedLoss ? Delta - NestedLoss : 0.f);
                return;
            }
            return;
        }
        if (EarlySource != RPC.Shooter) return;
        float Loss;
        if (Target.Sample(Loss) && Loss > NestedLoss)
        {
            Loss -= NestedLoss;
            AccountNested(Loss);
            RPC.AddLate(Target, EarlySource, Loss);
            Queue.AddLate(Target, EarlySource, Loss);
        }
        EarlySource = nullptr;
    }

    void OnCue(void* Cue, const FDamageNames& Names, FBatch& Queue, FBatch* RPC = nullptr)
    {
        using FortMacMap::Field;
        if (!Target.Pawn || Field<void*>(Cue, CueSystem) != System) return;
        float* Display = DamageMagnitude(Cue, Names);
        if (!Display || !(*Display > 0)) return;
        float Loss;
        if (Target.Sample(Loss))
        {
            // Only this effect can satisfy its own early cue.
            Loss = Loss > NestedLoss ? Loss - NestedLoss : 0.f;
            if (Loss > 0) Measured = true;
            else if (RPC && !Measured) EarlySource = RPC->Shooter;
            AccountNested(Loss);
            *Display = Loss;
            Queue.Record(Target, RPC ? RPC->Shooter : nullptr, Loss);
            if (RPC && RPC->Shooter) RPC->Record(Target, RPC->Shooter, Loss);
        }
        // A second cue within this effect can report only additional loss.
        NestedLoss = 0;
        Target = FTarget::Capture(Target.Pawn);
    }
};

// Restore the enclosing effect or flush on every return, including unwinding.
template<class T> struct FScope
{
    T*& Slot;
    T* Previous;
    FScope(T*& Slot, T& Value) : Slot(Slot), Previous(Slot) { Slot = &Value; }
    ~FScope() { Slot = Previous; }
};
}

#pragma once

#include "FortniteGame/Public/Gameplay/FortAbilitySet.h"
#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"

#include <algorithm>
#include <unordered_map>

// The stripped inventory grant never applies a gadget's ability set. Keycard
// scanners test its effects' tags, and a disguise's own ability removes it when
// its wearer deals or takes damage. Bind both to inventory ownership, including
// drops, consumption and pawn replacement, rather than leaving a permanent
// access tag or an unbreakable disguise after the gadget has gone away.
class FFortGadgetEffects
{
public:
    // Disguise abilities need the host's grantor. Without one, only effects apply.
    void Initialize(const FFortAbilityGrantor& InAbilities) { Abilities = &InAbilities; }

    void Refresh(const AFortPlayerControllerAthena& Controller)
    {
#if FORT_PLATFORM_MAC
        if (!Controller) return;
        const auto Pawn = Controller.GetPawn().GetObject();
        const auto ASC = Controller.GetPawn().GetAbilitySystemComponent();
        if (!Pawn || !ASC) return;
        auto& State = States[Controller.GetAddress()];
        if (State.Pawn != Pawn) { Clear(State); State.Pawn = Pawn; State.ASC = ASC; }
        // A removal ability still running after its disguise went away finishes
        // first: it swaps the outfit back and charges the disguise's cost.
        std::erase_if(State.Retiring, [&](const FObjectHandle& Ability) { return !Abilities || Abilities->ClearAbility(State.ASC, Ability); });
        const FFortInventory Inventory(Controller);
        std::vector<FObjectHandle> Owned;
        for (const auto& Item : Inventory.GetItems())
        {
            if (Item.Count > 0 && Item.ItemDefinition.IsA("FortGadgetItemDefinition") &&
                std::find(Owned.begin(), Owned.end(), Item.ItemDefinition) == Owned.end()) Owned.push_back(Item.ItemDefinition);
        }
        for (auto I = State.Grants.begin(); I != State.Grants.end();)
        {
            if (std::find(Owned.begin(), Owned.end(), I->second.Definition) != Owned.end()) { ++I; continue; }
            RemoveEffects(State.ASC, I->second.Handles);
            RemoveDisguiseEffects(State.ASC, I->second);
            for (const auto& Ability : I->second.Abilities)
                if (Abilities && !Abilities->ClearAbility(State.ASC, Ability)) State.Retiring.push_back(Ability);
            I = State.Grants.erase(I);
        }
        for (const auto& Definition : Owned)
        {
            if (State.Grants.contains(Definition.GetAddress())) continue;
            const auto& Runtime = Controller.GetRuntime();
            const auto SetAddress = Definition.GetPropertyAddress("AbilitySet");
            const auto Set = SetAddress ? FortAssets::ResolveSoftObject(Runtime, SetAddress, Runtime.FindClass("FortAbilitySet")) : FObjectHandle();
            if (!Set) continue;
            FGrant Grant{Definition, {}, Set, {}, {}};
            if (!ApplyEffects(ASC, Set, Grant.Handles)) { RemoveEffects(ASC, Grant.Handles); continue; }
            for (const auto& Default : EffectDefaults(Set))
            {
                const auto Tags = Default.GetPropertyAddress("InheritableOwnedTagsContainer");
                const auto Array = Tags ? Runtime.GetMemory().Read<FScriptArrayView>(Tags) : FScriptArrayView{};
                for (int32 Index = 0; Array.Data && Index < Array.ArrayNum && Index < 64; ++Index)
                    Grant.Tags.push_back(Runtime.GetMemory().Read<FName>(Array.Data + static_cast<uint64>(Index) * sizeof(FName)));
            }
            if (Abilities && IsDisguise(Grant))
            {
                const auto List = Set.GetArrayProperty("GameplayAbilities");
                for (int32 Index = 0; Index < std::min(List.ArrayNum, 16); ++Index)
                {
                    const auto Ability = Set.GetArrayElementAsObject("GameplayAbilities", Index);
                    std::erase(State.Retiring, Ability);
                    if (Ability && Abilities->GrantSingleAbility(ASC, Ability, Definition)) Grant.Abilities.push_back(Ability);
                }
            }
            State.Grants.emplace(Definition.GetAddress(), std::move(Grant));
        }
#endif
    }

    // Whether a gadget the controller held at its last refresh grants the tag,
    // for example Granted.Athena.DishFries.Active while disguised.
    bool OwnsTag(FRemoteAddress Controller, const FName& Tag) const
    {
        const auto State = States.find(Controller);
        if (State == States.end() || Tag.IsNone()) return false;
        for (const auto& [Definition, Grant] : State->second.Grants)
            if (std::find(Grant.Tags.begin(), Grant.Tags.end(), Tag) != Grant.Tags.end()) return true;
        return false;
    }

    void Shutdown()
    {
        for (auto& [Controller, State] : States) Clear(State);
        States.clear();
    }

private:
    struct FGrant { FObjectHandle Definition; std::vector<uint64> Handles; FObjectHandle Set; std::vector<FName> Tags; std::vector<FObjectHandle> Abilities; };
    struct FState { FObjectHandle Pawn, ASC; std::unordered_map<FRemoteAddress, FGrant> Grants; std::vector<FObjectHandle> Retiring; };
    std::unordered_map<FRemoteAddress, FState> States;
    const FFortAbilityGrantor* Abilities = nullptr;

    static bool IsDisguise(const FGrant& Grant) { return Grant.Definition.GetName().starts_with("AGID_Disguise_"); }

    static void RemoveEffects(const FObjectHandle& ASC, const std::vector<uint64>& Handles)
    {
        if (!ASC) return;
        for (const auto Handle : Handles)
        {
            struct { uint64 Handle; int32 Stacks = -1; uint8 Result = 0; uint8 Pad[3]{}; } Parameters{Handle};
            ASC.InvokeFunction("RemoveActiveGameplayEffect", &Parameters, sizeof(Parameters));
        }
    }

    // The pawn or the host is going away: running abilities are cancelled.
    void Clear(FState& State)
    {
        for (const auto& [Definition, Grant] : State.Grants) {
            RemoveEffects(State.ASC, Grant.Handles);
            RemoveDisguiseEffects(State.ASC, Grant);
            for (const auto& Ability : Grant.Abilities) if (Abilities) Abilities->ClearAbility(State.ASC, Ability, true);
        }
        for (const auto& Ability : State.Retiring) if (Abilities) Abilities->ClearAbility(State.ASC, Ability, true);
        State = {};
    }

    // Class default objects of the set's granted and passive effects.
    static std::vector<FObjectHandle> EffectDefaults(const FObjectHandle& Set)
    {
        std::vector<FObjectHandle> Defaults;
        const auto& Runtime = Set.GetRuntime();
        for (const bool Soft : {false, true}) {
            const auto Effects = Set.GetArrayProperty(Soft ? "PassiveGameplayEffects" : "GrantedGameplayEffects");
            const auto Type = Runtime.FindObject(Soft ? "/Script/FortniteGame.GameplayEffectApplicationInfo" : "/Script/FortniteGame.GameplayEffectApplicationInfoHard");
            if (!Type || (Effects.ArrayNum && !Effects.Data)) continue;
            const auto Field = Runtime.FindPropertyInStruct(Type.GetAddress(), "GameplayEffect");
            const auto Stride = Runtime.GetMemory().Read<int32>(Type.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
            if (!Field.IsValid() || Stride <= 0 || Stride > 128 || Effects.ArrayNum < 0 || Effects.ArrayNum > 128) continue;
            for (int I=0;I<Effects.ArrayNum;++I) {
                const auto Entry = Effects.Data + I * Stride + Field.Offset;
                const auto Class = Soft ? FortAssets::ResolveSoftObject(Runtime, Entry, Runtime.FindClass("Class")) : Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Entry));
                if (const auto Default = Class ? Runtime.FindObject("Default__" + Class.GetName(), Class) : FObjectHandle()) Defaults.push_back(Default);
            }
        }
        return Defaults;
    }

    static void RemoveDisguiseEffects(const FObjectHandle& ASC, const FGrant& Grant)
    {
        // Native gadget passives survive on the shared player-state ASC when
        // the pawn/inventory changes. Remove the disguise's authored tags too.
        if (!ASC || !Grant.Set || !IsDisguise(Grant)) return;
        const auto& Runtime = Grant.Set.GetRuntime();
        for (const auto& Default : EffectDefaults(Grant.Set)) {
            const auto Tags = Default.GetPropertyAddress("InheritableOwnedTagsContainer");
            struct { uint64 Tags[4]{}; int32 Removed=0; uint32 Pad=0; } Parameters;
            if (!Tags || !Runtime.GetMemory().ReadRaw(Tags, Parameters.Tags, sizeof(Parameters.Tags))) continue;
            const auto Array = Runtime.GetMemory().Read<FScriptArrayView>(Tags);
            if (!Array.Data || Array.ArrayNum <= 0 || Array.ArrayNum > 64) continue;
            ASC.InvokeFunction("RemoveActiveEffectsWithGrantedTags", &Parameters, sizeof(Parameters));
        }
    }

    static bool ApplyEffects(const FObjectHandle& ASC, const FObjectHandle& Set, std::vector<uint64>& Handles)
    {
        const auto& Runtime = Set.GetRuntime();
        for (const bool Soft : {false, true})
        {
            const auto Effects = Set.GetArrayProperty(Soft ? "PassiveGameplayEffects" : "GrantedGameplayEffects");
            if (Effects.ArrayNum < 0 || Effects.ArrayNum > 128 || (Effects.ArrayNum && !Effects.Data)) return false;
            if (!Effects.ArrayNum) continue;
            const auto Type = Runtime.FindObject(Soft ? "/Script/FortniteGame.GameplayEffectApplicationInfo" :
                "/Script/FortniteGame.GameplayEffectApplicationInfoHard");
            const auto Effect = Type ? Runtime.FindPropertyInStruct(Type.GetAddress(), "GameplayEffect") : FPropertyInfo();
            const auto Level = Type ? Runtime.FindPropertyInStruct(Type.GetAddress(), "Level") : FPropertyInfo();
            const auto Stride = Type ? Runtime.GetMemory().Read<int32>(Type.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize) : 0;
            if (!Effect.IsValid() || !Level.IsValid() || Stride <= 0 || Stride > 128) return false;
            for (int32 I = 0; I < Effects.ArrayNum; ++I)
            {
                const auto Entry = Effects.Data + static_cast<uint64>(I) * Stride;
                const auto Class = Soft ? FortAssets::ResolveSoftObject(Runtime, Entry + Effect.Offset, Runtime.FindClass("Class")) :
                    Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Entry + Effect.Offset));
                if (!Class) return false;
                // No allocated context is needed for inventory tags or passives.
                struct { FRemoteAddress Class; float Level; uint32 Pad = 0; uint64 Context[3]{}; uint64 Handle = 0xffffffffu; }
                    Parameters{Class.GetAddress(), Runtime.GetMemory().Read<float>(Entry + Level.Offset)};
                static_assert(sizeof(Parameters) == 48);
                if (!std::isfinite(Parameters.Level) || !ASC.InvokeFunction("BP_ApplyGameplayEffectToSelf", &Parameters, sizeof(Parameters))) return false;
                if (static_cast<int32>(Parameters.Handle) >= 0) Handles.push_back(Parameters.Handle);
                else if (!(Parameters.Handle >> 32 & 0xff)) return false;
            }
        }
        return true;
    }
};

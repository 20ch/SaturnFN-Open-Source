#pragma once

#include <cstddef>
#include <cstdint>

namespace FortMacResetOnRelease
{
// Mac 13.40, CL 14190742. BuildingEditReset binds IE_Pressed only. Its
// callback resets the preview through BuildingSMActor slot 431, shared by
// walls, floors, stairs and roofs. Confirm uses CompleteBuildingEditInteraction.
// EditSelect's own release callback and bEditConfirmOnReleaseEnabled are separate
// and must retain their shipped behavior; no INI setting adds reset release.
constexpr uintptr_t BindActionRVA = 0x39a4d20;
constexpr uintptr_t ResetPressedRVA = 0x39ac2f0;
constexpr uintptr_t SelectPressedRVA = 0x39ac210;
constexpr uintptr_t ConfirmRVA = 0x39ac310;
constexpr uintptr_t EndEditRVA = 0x39b7580;
constexpr uintptr_t AssignWeakRVA = 0x4edd620;
constexpr uintptr_t ResolveWeakRVA = 0x4edd800;
constexpr uintptr_t GetPreviewRVA = 0x2cef6f0;
constexpr uintptr_t EditBuildingActorOffset = 0x1498;
constexpr uintptr_t EditModeSupportOffset = 0x9f0;
constexpr unsigned GetPreviewSlot = 425;
constexpr uint8_t Pressed = 0, Released = 1;

struct FWeakObject { int32_t Index = -1, Serial = 0; };
struct FEditModeState
{
    void* BuildingClass;
    int32_t Rotation;
    uint8_t Mirrored, Valid, Padding[2];
};
static_assert(sizeof(FWeakObject) == 8 && sizeof(FEditModeState) == 16 && offsetof(FEditModeState, Valid) == 0xd);

template<class T> T& Field(void* Object, uintptr_t Offset)
{
    return *reinterpret_cast<T*>(reinterpret_cast<uintptr_t>(Object) + Offset);
}

struct FNatives
{
    void (*AssignWeak)(FWeakObject*, void*);
    void* (*ResolveWeak)(const FWeakObject*);
    void (*Reset)(void*);
    void (*Confirm)(void*);
    void* GetPreview;
};

// Input callbacks run on the game thread. Weak references neither retain an old
// world nor allow a destroyed/recycled building to satisfy a later release.
class FPendingReset
{
    bool bArmed = false;
    FWeakObject Controller, Building, Support, BuildingClass;
    FEditModeState Preview{};

    static bool ReadPreview(void* Actor, void*& OutSupport, FEditModeState& OutState, const FNatives& Natives)
    {
        if (!Actor || !(OutSupport = Field<void*>(Actor, EditModeSupportOffset))) return false;
        FWeakObject SupportRef;
        Natives.AssignWeak(&SupportRef, OutSupport);
        if (Natives.ResolveWeak(&SupportRef) != OutSupport) return false;
        auto* Table = Field<void**>(Actor, 0);
        if (Table[GetPreviewSlot] != Natives.GetPreview) return false;
        const auto* State = reinterpret_cast<const FEditModeState*(*)(void*)>(Table[GetPreviewSlot])(Actor);
        if (!State || !State->Valid || !State->BuildingClass) return false;
        OutState = *State;
        return true;
    }

public:
    void Cancel(void* Player, const FNatives& Natives)
    {
        if (bArmed && Natives.ResolveWeak(&Controller) == Player) bArmed = false;
    }

    void ResetPressed(void* Player, const FNatives& Natives)
    {
        bArmed = false;
        // Keep the native preview reset on press; only confirmation is deferred
        // to release. No state is armed outside an active, valid edit.
        Natives.Reset(Player);
        void* Actor = Field<void*>(Player, EditBuildingActorOffset);
        FWeakObject ActorRef;
        Natives.AssignWeak(&ActorRef, Actor);
        if (!Actor || Natives.ResolveWeak(&ActorRef) != Actor) return;
        void* EditSupport = nullptr;
        if (!ReadPreview(Actor, EditSupport, Preview, Natives)) return;
        Natives.AssignWeak(&Controller, Player);
        Building = ActorRef;
        Natives.AssignWeak(&Support, EditSupport);
        Natives.AssignWeak(&BuildingClass, Preview.BuildingClass);
        bArmed = Natives.ResolveWeak(&Controller) == Player && Natives.ResolveWeak(&Support) == EditSupport &&
            Natives.ResolveWeak(&BuildingClass) == Preview.BuildingClass;
    }

    void ResetReleased(void* Player, const FNatives& Natives)
    {
        if (!bArmed || Natives.ResolveWeak(&Controller) != Player) return;
        // Consume first: a repeated release or reentrant EndEdit cannot confirm
        // twice, and a failed native confirmation leaves no delayed request.
        bArmed = false;
        void* Actor = Natives.ResolveWeak(&Building);
        if (!Actor || Field<void*>(Player, EditBuildingActorOffset) != Actor) return;
        void* EditSupport = nullptr;
        FEditModeState Current{};
        if (!ReadPreview(Actor, EditSupport, Current, Natives) || Natives.ResolveWeak(&Support) != EditSupport ||
            Natives.ResolveWeak(&BuildingClass) != Current.BuildingClass || Current.Rotation != Preview.Rotation ||
            Current.Mirrored != Preview.Mirrored) return;
        // The snapshot also covers selection already held when reset was
        // pressed: a subsequent tile/rotation change must remain a normal edit.
        Natives.Confirm(Player);
    }
};
}

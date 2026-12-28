#pragma once

#include "FortniteGame/Public/Gameplay/FortLoot.h"
#include "FortniteGame/Public/Gameplay/FortAbilitySet.h"
#include "FortniteGame/Public/Gameplay/FortBuildMode.h"
#include "FortniteGame/Public/Gameplay/FortBuildingEffects.h"
#include "FortniteGame/Public/Gameplay/FortServerFunctionHook.h"
#include "FortniteGame/Public/Gameplay/FortNativeGameplay.h"
#include "FortniteGame/Public/Gameplay/FortGadgetEffects.h"
#include "FortniteGame/Public/Gameplay/FortActorReveals.h"
#include "FortniteGame/Public/Gameplay/FortInventoryLookup.h"
#include "FortniteGame/Public/Gameplay/FortInventoryGrants.h"
#include "FortniteGame/Public/Gameplay/FortHeldObjects.h"
#include "FortniteGame/Public/Gameplay/FortLagCompensation.h"

#include "FortniteGame/Public/Gameplay/FortBuildingGrid.h"
#include <unordered_map>

// Athena building costs 10 of the piece's material.
inline constexpr int32 PlayerBuildingResourceCost = 10;

// The server RPCs this client compiles out, implemented for the listen-server
// player and remote clients alike: equipping inventory items, building, editing,
// searching containers, picking items up and reviving teammates.
class FFortServerGameplay
{
public:
    void Initialize(FEngineRuntime& InEngine, int32 InBackpackSize);

    // After the Athena game mode starts the match.
    void Install(bool bInLateGame = false, int32 TeamSize = 1, bool bClassic = false);

    void Shutdown(bool bKeepWorldHooks = false);

    void RefreshPlayer(const FObjectHandle& Controller);

    // Finish a local edit even when the native end path sends no server RPC.
    void TickLocalEditing();

    void TickRevives();
    FRecentBuilds* GetBuildGuard() { return bGuardBuildSlots ? &RecentBuilds : nullptr; }

    void TickHeldObjects() { HeldObjects.Tick(); }

    FFortLoot& GetLoot() { return Loot; }

    const FFortGadgetEffects& GetGadgetEffects() const { return GadgetEffects; }

    // Before Install: judges hitscan hits and times the building and editing handlers (owned by the match).
    void SetLagCompensation(FFortLagCompensation* Value) { LagCompensation = Value; }

private:
    bool ExecuteInventoryItem(const FServerFunctionCall& Call);

    bool CreateBuildingActor(const FServerFunctionCall& Call);

    FObjectHandle PlacePlayerBuilding(const AFortPlayerControllerAthena& Controller, const FObjectHandle& Class,
        const FVector& Location, const FRotator& Rotation, bool bMirrored);

    void InstallTrapSupportBuildingHook();

    void InstallWeaponUpgradeHook();

    bool BeginEditingBuildingActor(const FServerFunctionCall& Call);

    bool EditBuildingActor(const FServerFunctionCall& Call);

    bool EndEditingBuildingActor(const FServerFunctionCall& Call);

    bool AttemptInventoryDrop(const FServerFunctionCall& Call);

    bool AttemptInteract(const FServerFunctionCall& Call);

    bool StartReviving(const FServerFunctionCall& Call);
    bool InterruptReviving(const FServerFunctionCall& Call);
    bool ReviveFromDBNO(const FServerFunctionCall& Call);
    void CancelRevive(FRemoteAddress ReviverAddress);
    bool FinishRevive(const FObjectHandle& Reviver, const FObjectHandle& Target);

    bool HandlePickup(const FServerFunctionCall& Call);

    bool SendZiplineState(const FServerFunctionCall& Call);

    bool PlayEmote(const FServerFunctionCall& Call);

    bool StopEmote(const FServerFunctionCall& Call);

    // A squad map marker: shown to the sender's teammates, then taken away.
    bool AddMapMarker(const FServerFunctionCall& Call);
    bool RemoveMapMarker(const FServerFunctionCall& Call);
    // The sender's human teammates (the sender excluded), with the sender's player state.
    std::vector<AFortPlayerControllerAthena> GetMarkerRecipients(const FObjectHandle& Component, FObjectHandle& OutPlayerState) const;

    bool IsBuildingClass(const FObjectHandle& Class) const;

    // The material of a player-buildable class, from its class default object.
    int32 GetBuildingResourceType(const FObjectHandle& Class);

    void RefreshBuildingAffordHook(const FObjectHandle& Controller);

    void RefreshInventoryRemovalHooks(const FObjectHandle& Controller);

    FEngineRuntime* Engine = nullptr;
    FFortLagCompensation* LagCompensation = nullptr;
    FServerFunctionHooks Hooks;
    FFortLoot Loot;
    FFortAbilityGrantor Abilities;
    FFortLocalBuildMode LocalBuildMode;
    FFortBuildingEffects BuildingEffects;
    FFortNativeGameplayFunctions NativeGameplay;
    FFortGadgetEffects GadgetEffects;
    FFortActorReveals ActorReveals;
    FFortInventoryLookup InventoryLookup;
    FFortInventoryGrants InventoryGrants;
    FFortHeldObjects HeldObjects;
    bool bGuardBuildSlots = false;
    FRecentBuilds RecentBuilds;
    std::unordered_map<FRemoteAddress, FRemoteAddress> BuildFamilies;
    bool bLateGame = false;
    bool bLateGameDuo = false;
    int32 BackpackSize = 5;
    int32 TrapSupportBuildingChannel = InvalidIndex;
    int32 WeaponUpgradeChannel = InvalidIndex;
    std::unordered_map<FRemoteAddress, int32> BuildingResourceTypes;
    // A positive class check is cheap to reuse, but the address can be recycled
    // after a collection: keep a weak reference and validate it on every hit.
    // Absent references (negative index or serial <= 0) are never stored nor
    // accepted; misses are never cached, a class can arrive with streaming.
    mutable std::unordered_map<FRemoteAddress, FWeakObjectPtrView> KnownBuildingClasses;
    std::unordered_map<FRemoteAddress, int32> BuildingAffordChannels;
    std::unordered_map<FRemoteAddress, int32> InventoryRemovalChannels;
    struct FPendingLocalEditTarget
    {
        FWeakObjectPtrView Controller;
        FWeakObjectPtrView Building;
        FWeakObjectPtrView Replacement;
    } PendingLocalEditTarget;
    struct FReviveHold
    {
        FWeakObjectPtrView Controller;
        FWeakObjectPtrView Pawn;
        FWeakObjectPtrView Target;
        float KnockTime = 0.0f;
        float Deadline = 0.0f;
    };
    std::unordered_map<FRemoteAddress, FReviveHold> ReviveHolds;
    uint64 LastRevivePoll = 0;
    FWeakObjectPtrView LocalEditingController;
    FWeakObjectPtrView LocalEditingBuilding;
    bool bLoggedFirstBuild = false;
    int32 RefusedOverlappingBuilds = 0;
    bool bLoggedFirstEdit = false;
};

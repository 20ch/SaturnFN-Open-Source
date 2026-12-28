#include "FortniteGame/Public/Gameplay/FortPawnDeaths.h"
#include "FortniteGame/Public/Gameplay/FortLoot.h"
#include "FortniteGame/Public/Gameplay/FortPickupRules.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Core/Public/HAL/PlatformMisc.h"

namespace
{
    // A pawn first seen during this window still has its controller recorded in time.
    constexpr uint64 DiscoveryIntervalMilliseconds = 1000;
    constexpr uint8 DestroyOnDrop = 1; // EWorldItemDropBehavior

    bool SameObject(const FWeakObjectPtrView& A, const FWeakObjectPtrView& B)
    {
        return A.ObjectIndex == B.ObjectIndex && A.ObjectSerialNumber == B.ObjectSerialNumber;
    }
}

void FFortPawnDeaths::Reset()
{
    Pawns.clear();
    DyingField = {};
    NextDiscoveryTimestamp = 0;
}

void FFortPawnDeaths::Tick(FEngineRuntime& Engine, FFortLoot& Loot, uint64 Now, bool bRosterVisited)
{
#if FORT_PLATFORM_MAC
    const auto& Runtime = Engine.GetUnrealRuntime();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    if (Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID || Offsets.PawnTornOffVirtualIndex < 0) return;
    if (NeedsDiscovery(Now))
    {
        NextDiscoveryTimestamp = Now + DiscoveryIntervalMilliseconds;
        if (!bRosterVisited)
            for (const auto& Pawn : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortPlayerPawnAthena")))
                Watch(Pawn);
    }
    if (!DyingField.IsValid()) return;

    const auto& Memory = Runtime.GetMemory();
    for (auto It = Pawns.begin(); It != Pawns.end();)
    {
        auto& Watched = It->second;
        const auto Pawn = Runtime.ResolveWeakObjectReference(Watched.Pawn);
        if (!Pawn)
        {
            It = Pawns.erase(It);
            continue;
        }
        // bIsDying is only set by the final death, never by a knock.
        const uint8 Flags = Memory.Read<uint8>(Pawn.GetAddress() + DyingField.Offset + DyingField.ByteOffset);
        if (!Watched.bHandled && (Flags & DyingField.FieldMask))
        {
            Watched.bHandled = true;
            // Drop first: TornOff hides the body and shortens its lifespan to the dissolve.
            const int32 Dropped = DropInventory(Engine, Loot, Pawn, Runtime.ResolveWeakObjectReference(Watched.Controller));
            Runtime.GetBridge().CallFunction(Pawn.GetVirtualFunction(Offsets.PawnTornOffVirtualIndex), {Pawn.GetAddress()});
            UE_LOG_DISPLAY("Death", Pawn.GetName() + (Runtime.GetBridge().WasLastCallSuccessful() ? " played its death" : " could not play its death") +
                " and dropped " + std::to_string(Dropped) + " items");
        }
        ++It;
    }
#endif
}

void FFortPawnDeaths::Watch(const FObjectHandle& Pawn)
{
    const auto& Runtime = Pawn.GetRuntime();
    if (!DyingField.IsValid()) DyingField = Pawn.FindProperty("bIsDying");
    auto& Watched = Pawns[Pawn.GetAddress()];
    const auto Reference = Runtime.ReadWeakObjectReference(Pawn);
    if (!SameObject(Watched.Pawn, Reference)) Watched = FWatchedPawn{Reference, {}, false};
    // A pawn keeps its controller until it dies (a reboot spawns a new pawn): once recorded,
    // skip the four reads per pawn and per second for the hundred pawns of a Solo match.
    else if (Watched.Controller.ObjectIndex >= 0) return;
    if (const auto Controller = Pawn.GetObjectProperty("Controller")) Watched.Controller = Runtime.ReadWeakObjectReference(Controller);
}

int32 FFortPawnDeaths::DropInventory(FEngineRuntime& Engine, FFortLoot& Loot, const FObjectHandle& Pawn, const FObjectHandle& Controller) const
{
    if (!Controller || (!Controller.IsA("FortPlayerControllerAthena") && !Controller.IsA("FortAthenaAIBotController")) ||
        !Pawn.GetBoolProperty("bShouldDropItemsOnDeath", true) ||
        Engine.GetWorld().GetAuthorityGameMode().GetBoolProperty("bNeverSpawnPickupsOnPawnDeath"))
    {
        return 0;
    }

    const FVector Location = AActor(Pawn).GetActorLocation();
    // Guards and bosses carry a large ammo reserve; their blueprint picks the ammo
    // they drop (AmmoDefToSpawn x AmmoCountToDrop), which its OnDeathServer cannot spawn.
    const bool bGuard = Pawn.IsA("BP_MangPlayerPawn_Parent_C");
    const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
    const auto Items = Inventory.GetItems();
    const int32 ItemCount = static_cast<int32>(Items.size());
    int32 Dropped = 0;
    for (const auto& Item : Items)
    {
        const auto& Definition = Item.ItemDefinition;
        // The pickaxe, build pieces and edit tool cannot be dropped.
        if (!Item.IsValid() || Item.Count <= 0 || !Definition.GetBoolProperty("bCanBeDropped") ||
            Definition.GetProperty<uint8>("DropBehavior") == DestroyOnDrop || (bGuard && Definition.IsA("FortAmmoItemDefinition")))
        {
            continue;
        }
        const FVector Destination = Location + FortPickup::ScatterOffset(Dropped, ItemCount);
        if (Loot.SpawnPickup(Definition, Item.Count, Item.LoadedAmmo, Location, Pawn, EFortPickupSource::Player, &Destination)) ++Dropped;
    }
    const auto GuardAmmo = bGuard && Pawn.GetBoolProperty("ShouldDropAmmo") ? Pawn.GetObjectProperty("AmmoDefToSpawn") : FObjectHandle();
    const int32 GuardAmmoCount = GuardAmmo ? Pawn.GetProperty<int32>("AmmoCountToDrop") : 0;
    const FVector AmmoDestination = Location + FortPickup::ScatterOffset(Dropped, std::max(ItemCount, Dropped + 1));
    if (GuardAmmoCount > 0 && Loot.SpawnPickup(GuardAmmo, GuardAmmoCount, 0, Location, Pawn, EFortPickupSource::Player, &AmmoDestination)) ++Dropped;
    return Dropped;
}

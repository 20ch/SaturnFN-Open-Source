#pragma once

#include "FortniteGame/Public/Gameplay/FortLootSelection.h"
#include "FortniteGame/Public/Gameplay/FortHarvesting.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

#include <map>
#include <unordered_map>

enum class EFortPickupSource : uint8
{
    Chest,
    AmmoBox,
    SupplyDrop,
    Player,
    Floor
};

// Server-side loot, which this client compiles out: PickLootDrops and the pickup
// spawners are empty stubs, and a container's SpawnLoot only logs. The host reads
// the playlist's loot tables and spawns the pickups itself.
class FFortLoot
{
public:
    void Initialize(FEngineRuntime& InEngine) { Engine = &InEngine; }
    // The VPS's Battle Royale plan seeds every roll (FortBattleRoyalePlan.h); otherwise the clock does.
    void SetSeed(uint64 Seed) { Random = FRandomStream(Seed); }

    void Reset(bool bKeepWorldHooks = false);
    void InstallThrownConsumablePickup();
    void InstallChugSplash();
    void InstallFishing();

    // Reads the current playlist's loot tier and package tables (once).
    bool LoadTables();

    // What the server's container search does: mark it searched, bounce it and
    // toss its loot in front of it. False when it was already searched.
    bool SearchContainer(const FObjectHandle& Container, const FObjectHandle& Pawn);

    static bool IsLootContainer(const FObjectHandle& Actor);
    static bool IsContainerSearched(const FObjectHandle& Actor);

    void RefreshHooks(const UWorld& World, bool bNewLevels = false);
    void RefreshSupplyDropHooks(const UWorld& World);
    void DiscoverFloorSpawns(const UWorld& World);
    void TickFloorLoot(const UWorld& World, const std::vector<FWeakObjectPtrView>* TrackedPawns = nullptr);
    void TickPickups(const UWorld& World, int32 BackpackSize = 5, const std::vector<FWeakObjectPtrView>* TrackedPawns = nullptr);

    bool DropContainerLoot(const FObjectHandle& Container, const FObjectHandle& Pawn, bool bNativeOpen = false);
    bool SpawnContainerLoot(const FObjectHandle& Container, const FObjectHandle& Pawn);

    enum class EPickupMode { NoSwap, AllowSwap, ExistingStackOnly };

    // Both human RPCs and AI use the same inventory transfer and pickup visuals.
    bool CollectPickup(const FObjectHandle& Pawn, const FObjectHandle& Pickup, int32 BackpackSize = 5,
        FRemoteAddress Request = 0, EPickupMode Mode = EPickupMode::NoSwap);
    static FFortItemEntryView ReadPickup(const FObjectHandle& Pickup);

    // Containers and explicit landing targets toss immediately; inventory drops
    // are placed at Location and fall without the container's upward arc.
    FObjectHandle SpawnPickup(const FObjectHandle& ItemDefinition, int32 Count, int32 LoadedAmmo, const FVector& Location,
        const FObjectHandle& ItemOwner, EFortPickupSource Source, const FVector* TossDestination = nullptr);

    // Pickups this host spawned since the last call: chest drops and eliminated
    // players' items. AI sees them at once instead of after a map-wide scan.
    struct FSpawnedPickup { FWeakObjectPtrView Actor; FVector Position; };
    void TakeSpawnedPickups(std::vector<FSpawnedPickup>& Out);

    // Containers a pawn searched since the last call, for the searcher's XP.
    struct FSearchedContainer { FWeakObjectPtrView Pawn; EFortPickupSource Source; bool bLlama; };
    void TakeSearchedContainers(std::vector<FSearchedContainer>& Out);

    // Items rolled from a tier group (e.g. Loot_AthenaFloorLoot), weapons with
    // their reserve ammo, without spawning anything.
    std::vector<std::pair<FObjectHandle, int32>> RollLoot(std::string_view TierGroup);

    // Loot weapons come with a full magazine.
    static int32 GetClipSize(const FObjectHandle& ItemDefinition);

    static FObjectHandle GetAmmoDefinition(const FObjectHandle& ItemDefinition);
    static int32 GetAmmoDropCount(const FObjectHandle& AmmoDefinition);

private:
    using FLootEvent = void (FFortLoot::*)(const FObjectHandle&);
    void InstallLootEvent(const FObjectHandle& Function, FLootEvent Handler);
    void OpenSupplyDrop(const FObjectHandle& Actor);
    void TryCatch(const FObjectHandle& Line);
    bool SpawnFishingLoot(const FObjectHandle& Line);

    uint64 RedirectTierGroup(uint64 TierGroup) const;

    FObjectHandle ResolveItem(uint64 Item);

    FEngineRuntime* Engine = nullptr;
    FLootTables Tables;
    bool bTablesLoaded = false;
    std::unordered_map<uint64, FName> ItemPaths;
    std::unordered_map<uint64, FWeakObjectPtrView> Items;
    std::unordered_map<uint64, uint64> TierGroupRedirects;
    FRandomStream Random;
    std::unordered_map<FRemoteAddress, int32> ContainerHooks;
    struct FLootFunctionHook { FObjectHandle Function; uint32 Flags; int32 Channel; };
    std::vector<FLootFunctionHook> LootFunctionHooks;
    std::unordered_map<FRemoteAddress, FName> LootedContainers;
    FHarvestScanSchedule ScanSchedule;
    struct FFloorSpawn { FWeakObjectPtrView Actor; FVector Position; };
    std::vector<FFloorSpawn> FloorSpawns;
    std::unordered_map<FRemoteAddress, FWeakObjectPtrView> KnownFloorSpawns;
    size_t FloorCursor = 0;
    uint64 NextFloorPlayerScan = 0;
    std::vector<FVector> FloorPlayerPositions;
    struct FGroundPickup
    {
        FWeakObjectPtrView Actor;
        uint64 FirstSeen = 0;
        uint64 NextSupportCheck = 0;
        uint64 LastFallUpdate = 0;
        uint64 TossStartedAt = 0;
        FRemoteAddress DropperToClear = InvalidRemoteAddress;
        float FallSpeed = 0;
        bool bOwnsToss = false;
        FVector TossStart{};
        FVector TossTarget{};
        // Where the last visit read it, so distant pickups can be skipped unread.
        FVector Position{};
        uint64 PositionReadAt = 0;
    };
    bool StartPickupToss(const FObjectHandle& Pickup, FGroundPickup& Watched, const FVector& Position, uint64 Now) const;
    void DiscoverDedicatedPickups(const UWorld& World, uint64 Now);
    std::map<FRemoteAddress, FGroundPickup> GroundPickups;
    FRemoteAddress LastProcessedPickup = InvalidRemoteAddress;
    std::vector<std::pair<FRemoteAddress, FWeakObjectPtrView>> PendingPickupDiscovery;
    std::vector<FWeakObjectPtrView> PickupPlayers;
    uint64 NextPickupScan = 0;
    uint64 NextPickupTick = 0;
    std::vector<FSpawnedPickup> SpawnedPickups;
    std::vector<FSearchedContainer> SearchedContainers;
    void AddWeaponAmmo(std::vector<std::pair<FObjectHandle, int32>>& Resolved) const;
};

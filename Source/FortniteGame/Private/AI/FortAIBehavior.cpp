#include "FortniteGame/Public/AI/FortAIBehavior.h"
#include "FortniteGame/Public/Gameplay/FortBuildingGrid.h"
#include "FortniteGame/Public/AI/FortAIPresentation.h"
#include "FortniteGame/Public/AI/FortAIPlayerRules.h"
#include "FortniteGame/Public/AI/FortAIPlayerActions.h"
#include "FortniteGame/Public/AI/FortAIWorkSlice.h"
#include "FortniteGame/Public/Gameplay/FortGadgetEffects.h"
#include "FortniteGame/Public/Gameplay/FortHarvesting.h"
#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"
#include "FortniteGame/Public/Gameplay/FortLootSelection.h"
#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Gameplay/FortLoot.h"
#include <array>
#include <cstring>
#include <unordered_map>
#if FORT_PLATFORM_MAC
#include <mach/mach.h>
#endif

namespace
{
    // Item definitions are loaded assets for the whole match. Whether one is a
    // gun needs its clip size, which can be a remote call: classify it once.
    std::unordered_map<FRemoteAddress, bool> GunDefinitions;

    bool Alive(const FObjectHandle& Pawn, float* Health = nullptr)
    {
        if (!Pawn || Pawn.GetBoolProperty("bActorIsBeingDestroyed") || Pawn.GetBoolProperty("bHidden")) return false;
        const float Current = AFortPlayerPawnAthena(Pawn).GetHealth();
        if (Health) *Health = Current;
        return Current > 0 && !Pawn.GetBoolProperty("bIsDBNO");
    }

    int32 Team(const FObjectHandle& Pawn)
    {
        const auto State = Pawn.GetObjectProperty("Controller").GetObjectProperty("PlayerState");
        return State ? AFortPlayerStateAthena(State).GetTeamIndex() : Pawn.GetProperty<uint8>("Team", 255);
    }

    using FortAI::PositionOf;

    void Fire(const FObjectHandle& Pawn, bool bFire)
    {
        const uint8 Mode = 0;
        Pawn.InvokeFunction(bFire ? "PawnStartFire" : "PawnStopFire", const_cast<uint8*>(&Mode), sizeof(Mode));
    }

    FRotator AimAt(const FVector& From, const FVector& To)
    {
        const FVector Delta = To - From;
        return FRotator(std::atan2(Delta.Z, std::max(Delta.Size2D(), 1.0f)) * 57.2957795f,
            std::atan2(Delta.Y, Delta.X) * 57.2957795f, 0);
    }

    // Forced acceleration makes character movement derive a full acceleration
    // from the velocity each frame, which the locomotion animation needs. A
    // stopped pawn would keep it along its facing and jog in place.
    void SetForcedAcceleration(const FObjectHandle& Movement, bool& bForced, bool bEnable)
    {
        if (bForced == bEnable || !Movement) return;
        Movement.SetBoolProperty("bForceMaxAccel", bEnable);
        bForced = bEnable;
    }

    bool IsGun(const FObjectHandle& Definition)
    {
        if (!Definition) return false;
        const auto Known = GunDefinitions.find(Definition.GetAddress());
        if (Known != GunDefinitions.end()) return Known->second;
        const bool Gun = Definition.IsA("FortWeaponRangedItemDefinition") &&
            FortAI::ConsumableUse(Definition.GetName(), 100).Seconds == 0 && FFortLoot::GetClipSize(Definition) > 0;
        GunDefinitions[Definition.GetAddress()] = Gun;
        return Gun;
    }

    int32 ItemCount(const std::vector<FFortItemEntryView>& Items, const FObjectHandle& Definition)
    {
        if (!Definition) return 0;
        const auto Found = std::find_if(Items.begin(), Items.end(), [&](const auto& Item) { return Item.ItemDefinition == Definition; });
        return Found == Items.end() ? 0 : Found->Count;
    }

    // A gun with a loaded magazine or reserve ammo, wherever it is in the
    // inventory: holding a pickaxe to farm or break a wall is not unarmed.
    bool HasUsableGun(const FFortInventory& Inventory)
    {
        const auto Items = Inventory.GetItems();
        for (const auto& Item : Items)
        {
            if (Item.Count <= 0 || !IsGun(Item.ItemDefinition)) continue;
            if (Item.LoadedAmmo > 0) return true;
            const auto Ammo = FFortLoot::GetAmmoDefinition(Item.ItemDefinition);
            if (ItemCount(Items, Ammo) > 0) return true;
        }
        return false;
    }

    int32 Materials(const FFortInventory& Inventory, const std::vector<FFortItemEntryView>& Items)
    {
        if (Items.empty()) return 0;
        return std::max(ItemCount(Items, Inventory.GetResourceDefinition(EFortResourceType::Wood)), 0) +
            std::max(ItemCount(Items, Inventory.GetResourceDefinition(EFortResourceType::Stone)), 0) +
            std::max(ItemCount(Items, Inventory.GetResourceDefinition(EFortResourceType::Metal)), 0);
    }

    int32 Materials(const FFortInventory& Inventory)
    {
        return Materials(Inventory, Inventory.GetItems());
    }

    // Whether a consumable in the inventory would restore health or shield now.
    bool CanHeal(const FFortInventory& Inventory, float Health, float Shield)
    {
        for (const auto& Item : Inventory.GetItems())
        {
            if (Item.Count > 0 && FortAI::ConsumableUse(Item.ItemDefinition.GetName(), Health).Useful(Health, Shield)) return true;
        }
        return false;
    }

    FGuid LootSwap(const FFortInventory& Inventory, const FObjectHandle& Definition, int32 Loaded)
    {
        const bool IncomingGun = IsGun(Definition);
        const bool IncomingHeal = FortAI::ConsumableUse(Definition.GetName(), 50).Seconds > 0;
        if (!IncomingGun && !IncomingHeal) return {};
        std::vector<FFortItemEntryView> Items;
        std::map<FortAI::EWeaponRole, int32> Roles;
        std::map<FRemoteAddress, bool> Usable;
        int32 UsableGuns = 0;
        const auto Snapshot = Inventory.GetItems();
        for (const auto& Item : Snapshot)
        {
            if (Item.Count <= 0 || !FFortInventory::OccupiesQuickbarSlot(Item.ItemDefinition)) continue;
            Items.push_back(Item);
            if (IsGun(Item.ItemDefinition))
            {
                ++Roles[FortAI::WeaponRole(Item.ItemDefinition.GetName())];
                Usable[Item.EntryAddress] = Item.LoadedAmmo > 0 || ItemCount(Snapshot, FFortLoot::GetAmmoDefinition(Item.ItemDefinition)) > 0;
                if (Usable[Item.EntryAddress]) ++UsableGuns;
            }
        }
        FGuid Swap;
        float BestGain = 8;
        const auto IncomingRole = FortAI::WeaponRole(Definition.GetName());
        const bool IncomingUsable = Loaded > 0 || (IncomingGun && ItemCount(Snapshot, FFortLoot::GetAmmoDefinition(Definition)) > 0);
        for (const auto& Item : Items)
        {
            const bool OwnedGun = IsGun(Item.ItemDefinition);
            const auto OwnedRole = FortAI::WeaponRole(Item.ItemDefinition.GetName());
            const bool OwnedUsable = OwnedGun && Usable[Item.EntryAddress];
            // Consumables cannot displace the last usable gun.
            if (!IncomingGun && OwnedGun && OwnedUsable && UsableGuns <= 1) continue;
            const float OwnedValue = OwnedGun ? FortAI::GunLoadoutValue(Item.ItemDefinition.GetName(),
                Item.ItemDefinition.GetProperty<uint8>("Rarity"), OwnedUsable, Roles[OwnedRole] > 1) :
                FortAI::ConsumableUse(Item.ItemDefinition.GetName(), 50).Seconds > 0 ? 65.0f : 10.0f;
            if (OwnedGun && OwnedUsable && IncomingGun && !IncomingUsable) continue;
            const float IncomingValue = IncomingGun ? FortAI::GunLoadoutValue(Definition.GetName(),
                Definition.GetProperty<uint8>("Rarity"), IncomingUsable, Roles[IncomingRole] - (OwnedGun && OwnedRole == IncomingRole ? 1 : 0) > 0) : 65.0f;
            if (IncomingValue - OwnedValue > BestGain) { BestGain = IncomingValue - OwnedValue; Swap = Item.ItemGuid; }
        }
        return Swap;
    }

    const char* ActivityName(int32 Index)
    {
        static constexpr const char* Names[] = {"idle", "fighting", "looting", "healing", "rotating", "investigating",
            "fleeing", "farming", "regrouping", "roaming"};
        return Index >= 0 && Index < static_cast<int32>(std::size(Names)) ? Names[Index] : "?";
    }

    // Time this thread actually ran: a slow tick with little CPU time was
    // waiting, not computing. Under Rosetta, CLOCK_THREAD_CPUTIME_ID reports
    // a fraction of the real time; the Mach thread times are accurate.
    uint64 ThreadCpuMicroseconds()
    {
#if FORT_PLATFORM_MAC
        thread_basic_info_data_t Info{};
        mach_msg_type_number_t Count = THREAD_BASIC_INFO_COUNT;
        const mach_port_t Thread = mach_thread_self();
        const bool bRead = thread_info(Thread, THREAD_BASIC_INFO, reinterpret_cast<thread_info_t>(&Info), &Count) == KERN_SUCCESS;
        mach_port_deallocate(mach_task_self(), Thread);
        if (!bRead) return 0;
        return static_cast<uint64>(Info.user_time.seconds + Info.system_time.seconds) * 1000000 +
            static_cast<uint64>(Info.user_time.microseconds + Info.system_time.microseconds);
#else
        return 0;
#endif
    }

    // The traffic of a span, keeping the slowest call recorded at its end.
    FRemoteTraffic TrafficBetween(const FRemoteTraffic& From, const FRemoteTraffic& To)
    {
        FRemoteTraffic Span = To;
        Span.Reads -= From.Reads; Span.ReadMicroseconds -= From.ReadMicroseconds;
        Span.Writes -= From.Writes; Span.WriteMicroseconds -= From.WriteMicroseconds;
        Span.Calls -= From.Calls; Span.CallMicroseconds -= From.CallMicroseconds;
        return Span;
    }

    std::string DescribeTraffic(const FUnrealRuntime& Runtime, const FRemoteTraffic& Span, bool bSlowestCall)
    {
        char Text[160];
        std::snprintf(Text, sizeof(Text), "%llu calls %.1f ms, %llu reads %.1f ms, %llu writes %.1f ms",
            static_cast<unsigned long long>(Span.Calls), Span.CallMicroseconds / 1000.0, static_cast<unsigned long long>(Span.Reads),
            Span.ReadMicroseconds / 1000.0, static_cast<unsigned long long>(Span.Writes), Span.WriteMicroseconds / 1000.0);
        std::string Result = Text;
        if (bSlowestCall && Span.Calls && Span.SlowestCallMicroseconds >= 1000)
        {
            std::snprintf(Text, sizeof(Text), " (%llu polls, %.1f ms longest gap)", static_cast<unsigned long long>(Span.SlowestCallPolls),
                Span.SlowestCallPollGap / 1000.0);
            char Head[48];
            std::snprintf(Head, sizeof(Head), "; slowest call %.1f ms ", Span.SlowestCallMicroseconds / 1000.0);
            Result += Head + Runtime.DescribeRemoteCall(Span.SlowestCallTarget, Span.SlowestCallFunction) + Text;
        }
        return Result;
    }
}

void FFortAIBehavior::Reset()
{
    Agents.clear(); Candidates.clear(); WorldLoot.clear(); NextDiscovery = 0; MotionCursor = 0;
    LootGrid.Clear(); NearbyLoot.clear();
    DiscoveredLoot.clear(); DiscoveredCandidates.clear(); DiscoveryActors.clear(); PerceptionCandidates.clear();
    ContainerLoot.clear(); DiscoveredContainers.clear(); RecentLoot.clear(); RecentLootTimes.clear(); SpentLoot.clear();
    SpawnedBuffer.clear(); NextContainerScan = 0; bContainerStageRan = false;
    DiscoveryCursor = DiscoveryStage = 0; bDiscovering = false;
    NextLootScan = 0; PerceptionTicks = 0;
    Noises.clear(); HumanWeapons.clear(); AgentPawns.clear();
    WallClasses.clear(); RampClasses.clear(); bWallClassesRead = false; BuildsThisTick = 0;
    DecisionStats = {}; BuildStats = {}; ActivityMaxMicroseconds = {};
    GunDefinitions.clear();
    NextStatus = 0;
    NextZoneRead = ZoneRadius = NextZoneRadius = ZoneShrinkStart = 0;
    ZoneCenter = NextZoneCenter = {};
}

bool FFortAIBehavior::DescribeLoot(const FUnrealRuntime& Runtime, const FObjectHandle& Actor, bool bContainer, FWorldLoot& Entry) const
{
    if (!Actor || Actor.GetBoolProperty("bHidden") || Actor.GetBoolProperty("bActorIsBeingDestroyed")) return false;
    if (bContainer ? (Actor.GetClass().GetName().find("FloorLoot") != std::string::npos || FFortLoot::IsContainerSearched(Actor)) :
        Actor.GetBoolProperty("bPickedUp")) return false;
    Entry.Actor = Runtime.ReadWeakObjectReference(Actor); Entry.Position = PositionOf(Actor); Entry.bContainer = bContainer;
    if (!FortAI::IsFinite(Entry.Position)) return false;
    if (bContainer)
    {
        if (Actor.HasProperty("bAllowInteract") && !Actor.GetBoolProperty("bAllowInteract")) return false;
        Entry.Name = Actor.GetClass().GetName();
        Entry.bWeaponContainer = FortAI::WeaponLootContainer(Entry.Name);
        return true;
    }
    const auto Item = FFortLoot::ReadPickup(Actor);
    if (!Item.IsValid() || Item.Count <= 0) return false;
    Entry.Definition = Runtime.ReadWeakObjectReference(Item.ItemDefinition);
    Entry.Name = Item.ItemDefinition.GetName(); Entry.LoadedAmmo = Item.LoadedAmmo;
    Entry.Rarity = Item.ItemDefinition.GetProperty<uint8>("Rarity");
    Entry.bGun = IsGun(Item.ItemDefinition);
    Entry.bAmmo = Item.ItemDefinition.IsA("FortAmmoItemDefinition");
    Entry.bResource = Item.ItemDefinition.IsA("FortResourceItemDefinition");
    Entry.bHeal = FortAI::ConsumableUse(Entry.Name, 50).Seconds > 0;
    return true;
}

void FFortAIBehavior::Discover(FEngineRuntime& Engine, float WorldTime, bool bCombatEnabled)
{
    const auto& Runtime = Engine.GetUnrealRuntime();
    const auto World = Engine.GetWorld();
    if (!bDiscovering)
    {
        if (WorldTime < NextDiscovery) return;
        bDiscovering = true;
        DiscoveryStage = DiscoveryCursor = 0;
        DiscoveredLoot.clear(); DiscoveredCandidates.clear();
        bContainerStageRan = false;
    }
    static constexpr const char* Classes[] = {"FortPlayerPawnAthena", "FortAthenaAIBotController",
        "FortPickup", "BuildingContainer", "FortAthenaSupplyDrop"};
    static constexpr size_t ContainerStage = 3;
    if (DiscoveryActors.empty() && DiscoveryCursor == 0 && (DiscoveryStage != ContainerStage || WorldTime >= NextContainerScan))
    {
        // Thousands of map containers made every pass a 40 ms hitch and kept
        // new pickups out of the list for a minute. They are rescanned rarely.
        if (DiscoveryStage == ContainerStage) { bContainerStageRan = true; DiscoveredContainers.clear(); }
        // Capture serials while the query's actors are live. Only weak references
        // survive to another tick: streaming and pickup collection may delete them.
        DiscoveryActors = Runtime.ReadWeakObjectReferences(World.GetAllActorsOfClass(Runtime.FindClass(Classes[DiscoveryStage])));
    }
    DiscoveryCursor += FortAI::RunWorkSlice(DiscoveryCursor, DiscoveryActors.size(), 128, 3,
        []() { return FPlatformMisc::GetTimeMilliseconds(); }, [&](size_t Index)
    {
        const auto Actor = Runtime.ResolveWeakObjectReference(DiscoveryActors[Index]);
        if (!Actor) return;
        if (DiscoveryStage == 0)
        {
            if (bSmallTeamBR || Alive(Actor)) DiscoveredCandidates.push_back(DiscoveryActors[Index]);
            return;
        }
        if (DiscoveryStage >= 2)
        {
            FWorldLoot Entry;
            if (!DescribeLoot(Runtime, Actor, DiscoveryStage >= ContainerStage, Entry)) return;
            (DiscoveryStage == ContainerStage ? DiscoveredContainers : DiscoveredLoot).push_back(std::move(Entry));
            return;
        }
        const auto Controller = Actor;
        const auto Pawn = Controller.GetObjectProperty("Pawn");
        if (!Alive(Pawn)) return;
        const auto Reference = Runtime.ReadWeakObjectReference(Pawn);
        auto It = Agents.find(Controller.GetAddress());
        if (It != Agents.end() && It->second.Pawn.ObjectIndex == Reference.ObjectIndex &&
            It->second.Pawn.ObjectSerialNumber == Reference.ObjectSerialNumber) return;
        FAgent Agent;
        Agent.Controller = Runtime.ReadWeakObjectReference(Controller);
        Agent.Pawn = Reference;
        Agent.Home = Agent.Previous = Agent.LastPosition = PositionOf(Pawn);
        Agent.LastTick = Agent.NextThink = WorldTime;
        Agent.bGuard = FortAI::IsGuard(Pawn) || Controller.IsA("BP_MangPlayerController_Boss_C");
        if (Agent.bGuard) Agent.DisguiseTag = Pawn.GetProperty<FName>("TC_DisguiseTag");
        Agent.Courage = Random.RandomFloatRange(0.75f, 1.25f);
        Agent.Skill = Random.RandomFloatRange(0.75f, 1.25f);
        Agent.PreviousHealth = AFortPlayerPawnAthena(Pawn).GetHealth();
        Agent.PreviousShield = AFortPlayerPawnAthena(Pawn).GetShield();
        FortAI::RestoreAnimations(Pawn);
        FortAI::EnableWeaponHits(Pawn);
        Agent.TurnSign = (Reference.ObjectIndex & 1) ? 1.0f : -1.0f;
        const auto Path = Controller.GetObjectProperty("CachedPatrollingComponent").GetObjectProperty("PatrolPath");
        // Patrol paths own authored points. Do not copy their TArray allocations.
        for (const char* Name : {"PatrolPoints", "PatrolPointList"})
        {
            const auto Points = Path.GetArrayProperty(Name);
            for (int32 Index = 0; Index < std::min(Points.ArrayNum, 64); ++Index)
                if (const auto Point = Path.GetArrayElementAsObject(Name, Index)) Agent.Patrol.push_back(AActor(Point).GetActorLocation());
            if (!Agent.Patrol.empty()) break;
        }
        if (Agent.Patrol.empty())
        {
            // A small home patrol still works if a blueprint has no path assigned.
            for (const FVector Offset : {FVector(600, 0, 0), FVector(0, 600, 0), FVector(-600, 0, 0), FVector(0, -600, 0)})
                Agent.Patrol.push_back(Agent.Home + Offset);
        }
        // Stop a native tree that would continuously request unavailable nav paths.
        uint64 Reason[2]{};
        Controller.GetObjectProperty("BrainComponent").InvokeFunction("StopLogic", Reason, sizeof(Reason));
        Controller.InvokeFunction("K2_ClearFocus");
        Controller.SetBoolProperty("bSetControlRotationFromPawnOrientation", false);
        Agents[Controller.GetAddress()] = std::move(Agent);
    });
    if (DiscoveryCursor < DiscoveryActors.size()) return;
    if (DiscoveryStage == 0) Candidates.swap(DiscoveredCandidates);
    if (DiscoveryStage == ContainerStage && bContainerStageRan)
    {
        ContainerLoot.swap(DiscoveredContainers);
        DiscoveredContainers.clear();
        // Opened containers are no longer in the scan; only pickups stay spent.
        SpentLoot.clear();
        NextContainerScan = WorldTime + (bSmallTeamBR ? 180 : 45);
    }
    DiscoveryActors.clear(); DiscoveryCursor = 0;
    if (++DiscoveryStage == 2)
    {
        std::erase_if(Agents, [&](const auto& Pair) {
            return !Runtime.ResolveWeakObjectReference(Pair.second.Controller) || !Runtime.ResolveWeakObjectReference(Pair.second.Pawn);
        });
        // Player connections and respawns still get their own frequent scan.
        // Most new ground loot already arrives through IngestSpawnedPickups.
        if (bSmallTeamBR && WorldTime < NextLootScan)
        {
            NextDiscovery = WorldTime + (bCombatEnabled ? 2.0f : 5.0f);
            bDiscovering = false;
            return;
        }
    }
    if (DiscoveryStage < std::size(Classes)) return;
    // Pickups and supply drops from this pass, those spawned while it ran,
    // and the cached containers nobody has opened since their scan.
    WorldLoot.swap(DiscoveredLoot);
    DiscoveredLoot.clear();
    std::unordered_map<uint64, size_t> Present;
    for (size_t Index = 0; Index < WorldLoot.size(); ++Index) Present[LootKey(WorldLoot[Index].Actor)] = Index;
    for (size_t Index = 0; Index < RecentLoot.size();)
    {
        if (WorldTime - RecentLootTimes[Index] > 30)
        {
            RecentLoot.erase(RecentLoot.begin() + static_cast<std::ptrdiff_t>(Index));
            RecentLootTimes.erase(RecentLootTimes.begin() + static_cast<std::ptrdiff_t>(Index));
            continue;
        }
        const auto Found = Present.find(LootKey(RecentLoot[Index].Actor));
        if (Found == Present.end()) WorldLoot.push_back(RecentLoot[Index]);
        else WorldLoot[Found->second].bFresh = true;
        ++Index;
    }
    for (const auto& Container : ContainerLoot)
        if (!IsSpent(Container)) WorldLoot.push_back(Container);
    LootGrid.Clear();
    for (size_t Index = 0; Index < WorldLoot.size(); ++Index) LootGrid.Insert(WorldLoot[Index].Position, Index);
    NextDiscovery = WorldTime + (bCombatEnabled ? 2.0f : 5.0f);
    NextLootScan = WorldTime + (bCombatEnabled ? 8.0f : 20.0f);
    bDiscovering = false;
}

void FFortAIBehavior::IngestSpawnedPickups(FEngineRuntime& Engine, float WorldTime)
{
    if (!Loot) return;
    SpawnedBuffer.clear();
    Loot->TakeSpawnedPickups(SpawnedBuffer);
    const auto& Runtime = Engine.GetUnrealRuntime();
    for (const auto& Spawned : SpawnedBuffer)
    {
        FWorldLoot Entry;
        if (!DescribeLoot(Runtime, Runtime.ResolveWeakObjectReference(Spawned.Actor), false, Entry)) continue;
        // The toss destination: the pickup is still in the air.
        if (FortAI::IsFinite(Spawned.Position)) Entry.Position = Spawned.Position;
        Entry.bFresh = true;
        LootGrid.Insert(Entry.Position, WorldLoot.size());
        WorldLoot.push_back(Entry);
        if (RecentLoot.size() >= 256) { RecentLoot.erase(RecentLoot.begin()); RecentLootTimes.erase(RecentLootTimes.begin()); }
        RecentLoot.push_back(std::move(Entry));
        RecentLootTimes.push_back(WorldTime);
    }
}

void FFortAIBehavior::AddNoise(const FVector& Position, float WorldTime, int32 Team)
{
    if (!FortAI::IsFinite(Position)) return;
    // A burst is one noise source: refresh it instead of recording every shot.
    for (auto& Noise : Noises)
        if (Noise.Team == Team && FVector::Distance2D(Noise.Position, Position) < 500) { Noise.Position = Position; Noise.Time = WorldTime; return; }
    if (Noises.size() >= 64) Noises.erase(Noises.begin());
    Noises.push_back({Position, WorldTime, Team});
}

void FFortAIBehavior::ListenForHumans(FEngineRuntime& Engine, float WorldTime)
{
    // Human shots are heard through their weapon's magazine count. Bots
    // record their own shots when they fire.
    const auto& Runtime = Engine.GetUnrealRuntime();
    AgentPawns.clear();
    for (const auto& [Address, Agent] : Agents) AgentPawns.insert(LootKey(Agent.Pawn));
    for (const auto& Candidate : PerceptionCandidates)
    {
        const uint64 Key = LootKey(Candidate.Pawn);
        if (AgentPawns.contains(Key)) continue;
        const auto Pawn = Runtime.ResolveWeakObjectReference(Candidate.Pawn);
        if (!Pawn) continue;
        const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
        const int32 Ammo = Weapon ? Weapon.GetProperty<int32>("AmmoCount") : 0;
        auto& Seen = HumanWeapons[Key];
        if (Weapon && Weapon.GetAddress() == Seen.Weapon && Ammo < Seen.Ammo) AddNoise(Candidate.Position, WorldTime, Candidate.Team);
        Seen = {Weapon.GetAddress(), Ammo};
    }
}

void FFortAIBehavior::ReportStatus(FEngineRuntime& Engine, float WorldTime)
{
    NextStatus = WorldTime + 30;
    const auto& Runtime = Engine.GetUnrealRuntime();
    int32 Players = 0, Armed = 0, Grounded = 0;
    int64 TotalMaterials = 0;
    std::array<int32, 10> Activities{};
    for (const auto& [Address, Agent] : Agents)
    {
        if (Agent.bGuard) continue;
        const auto Pawn = Runtime.ResolveWeakObjectReference(Agent.Pawn);
        if (!Alive(Pawn)) continue;
        ++Players;
        if (Agent.LandedTime < 0) continue;
        ++Grounded;
        Armed += Agent.bArmed;
        TotalMaterials += Agent.Materials;
        ++Activities[static_cast<size_t>(Agent.Activity)];
    }
    if (!Players) return;
    std::string Text = "Status: " + std::to_string(Players) + " player bots alive, " + std::to_string(Grounded) + " landed, " +
        std::to_string(Armed) + " armed";
    for (size_t Index = 0; Index < Activities.size(); ++Index)
        if (Activities[Index]) Text += ", " + std::to_string(Activities[Index]) + " " + ActivityName(static_cast<int32>(Index));
    if (Grounded) Text += "; " + std::to_string(TotalMaterials / Grounded) + " materials on average";
    UE_LOG_DISPLAY("AI", Text);
    // How often bots could decide, and what it cost the held game thread.
    const auto Describe = [](const char* Name, const FDecisionStats& Stats) {
        if (!Stats.Count) return std::string(Name) + " none";
        char Line[256];
        std::snprintf(Line, sizeof(Line), "%s %llu (%.1f ms mean, %.1f max; %.2f s late mean, %.2f max; per decision %.1f calls %.2f ms, "
            "%.0f reads %.2f ms)", Name,
            static_cast<unsigned long long>(Stats.Count), Stats.Microseconds / 1000.0 / Stats.Count, Stats.MaxMicroseconds / 1000.0,
            Stats.Lateness / Stats.Count, Stats.MaxLateness, static_cast<double>(Stats.Calls) / Stats.Count,
            Stats.CallMicroseconds / 1000.0 / Stats.Count, static_cast<double>(Stats.Reads) / Stats.Count,
            Stats.ReadMicroseconds / 1000.0 / Stats.Count);
        return std::string(Line);
    };
    const uint64 Traces = FortAI::TraceCalls - ReportedTraceCalls, TraceTime = FortAI::TraceMicroseconds - ReportedTraceMicroseconds;
    char Builds[96];
    std::snprintf(Builds, sizeof(Builds), "; builds %llu (%.1f ms mean); traces %llu (%.0f us mean)",
        static_cast<unsigned long long>(BuildStats.Count), BuildStats.Count ? BuildStats.Microseconds / 1000.0 / BuildStats.Count : 0.0,
        static_cast<unsigned long long>(Traces), Traces ? static_cast<double>(TraceTime) / Traces : 0.0);
    std::string Slowest;
    for (size_t Index = 0; Index < ActivityMaxMicroseconds.size(); ++Index)
    {
        if (!ActivityMaxMicroseconds[Index]) continue;
        char Part[48];
        std::snprintf(Part, sizeof(Part), "%s%s %.1f", Slowest.empty() ? "; slowest by activity (ms): " : ", ",
            Index + 1 == ActivityMaxMicroseconds.size() ? "guard" : ActivityName(static_cast<int32>(Index)), ActivityMaxMicroseconds[Index] / 1000.0);
        Slowest += Part;
    }
    UE_LOG_DISPLAY("AI", "Decisions: " + Describe("fighting", DecisionStats[0]) + ", " + Describe("other", DecisionStats[1]) + Builds + Slowest);
    DecisionStats = {}; BuildStats = {}; ActivityMaxMicroseconds = {};
    ReportedTraceCalls = FortAI::TraceCalls; ReportedTraceMicroseconds = FortAI::TraceMicroseconds;
}

void FFortAIBehavior::BeginPhases()
{
    Profile.Count = 0;
    const auto& Traffic = FRemoteTraffic::Get();
    PhaseStart = FRemoteTraffic::NowMicroseconds(); PhaseCalls = Traffic.Calls; PhaseReads = Traffic.Reads;
}

void FFortAIBehavior::Phase(const char* Name)
{
    const auto& Traffic = FRemoteTraffic::Get();
    const uint64 Now = FRemoteTraffic::NowMicroseconds();
    FDecisionPhase* const Used = Profile.Phases.data() + Profile.Count;
    FDecisionPhase* Entry = std::find_if(Profile.Phases.data(), Used,
        [Name](const FDecisionPhase& Phase) { return std::strcmp(Phase.Name, Name) == 0; });
    if (Entry == Used)
    {
        if (Profile.Count == Profile.Phases.size()) Entry = &Profile.Phases.back();
        else { Entry = &Profile.Phases[Profile.Count++]; *Entry = {Name}; }
    }
    Entry->Microseconds += Now - PhaseStart; Entry->Calls += Traffic.Calls - PhaseCalls; Entry->Reads += Traffic.Reads - PhaseReads;
    PhaseStart = Now; PhaseCalls = Traffic.Calls; PhaseReads = Traffic.Reads;
}

void FFortAIBehavior::Tick(FEngineRuntime& Engine, float WorldTime, bool bCombatEnabled)
{
#if FORT_PLATFORM_MAC
    const auto World = Engine.GetWorld();
    if (!World || !std::isfinite(WorldTime)) return;
    // Never run a second controller over a functioning native navigation system.
    if (World.GetObject().GetObjectProperty("NavigationSystem")) return;
    const auto Now = []() { return FPlatformMisc::GetTimeMilliseconds(); };
    // Cross-process traffic at the end of each part of the tick, with the
    // slowest remote call of that part, to name the cause of a slow tick.
    auto& Traffic = FRemoteTraffic::Get();
    std::array<FRemoteTraffic, 5> Marks;
    const auto Mark = [&Traffic, &Marks](size_t Index) { Marks[Index] = Traffic; Traffic.SlowestCallMicroseconds = 0; };
    const uint64 Start = Now(), CpuStart = ThreadCpuMicroseconds();
    Mark(0);
    Discover(Engine, WorldTime, bCombatEnabled);
    IngestSpawnedPickups(Engine, WorldTime);
    const uint64 Discovered = Now();
    Mark(1);
    if (Agents.empty()) return;
    if (!bWallClassesRead && !bCombatEnabled) ReadWallClasses(Engine);
    if (bCombatEnabled && WorldTime >= NextZoneRead)
    {
        const AFortGameStateAthena State(World.GetGameState());
        ZoneRadius = State.GetSafeZoneRadius(); ZoneCenter = State.GetSafeZoneCenter();
        NextZoneRadius = ZoneShrinkStart = 0;
        // Athena's game state has no reflected SafeZoneLocation/Radius. Read the
        // native indicator once for all agents, instead of zero-valued getters.
        const auto Indicator = State.GetObject().GetObjectProperty("SafeZoneIndicator");
        if (Indicator)
        {
            float Radius = 0; FVector Center;
            if (Indicator.InvokeFunction("GetSafeZoneRadius", &Radius, sizeof(Radius)) &&
                Indicator.InvokeFunction("GetSafeZoneCenter", &Center, sizeof(Center)) &&
                std::isfinite(Radius) && Radius > 1 && FortAI::IsFinite(Center))
            { ZoneRadius = Radius; ZoneCenter = Center; }
            NextZoneCenter = Indicator.GetProperty<FVector>("NextCenter");
            NextZoneRadius = Indicator.GetProperty<float>("NextRadius");
            ZoneShrinkStart = Indicator.GetProperty<float>("SafeZoneStartShrinkTime");
        }
        NextZoneRead = WorldTime + 1;
    }
    // Ranking can use older positions. Sight checks validate the live pawns.
    if (!bCombatEnabled)
    {
        PerceptionCandidates.clear();
        PerceptionTicks = 0;
    }
    else if (PerceptionTicks == 0)
    {
        PerceptionCandidates.clear();
        for (const auto& Reference : Candidates)
        {
            const auto Pawn = Engine.GetUnrealRuntime().ResolveWeakObjectReference(Reference);
            float Health = 0;
            if (!Alive(Pawn, &Health)) continue;
            const auto Position = PositionOf(Pawn);
            if (FortAI::IsFinite(Position)) PerceptionCandidates.push_back({Reference, Position, Team(Pawn), Health,
                Health < 60 ? AFortPlayerPawnAthena(Pawn).GetShield() : 0.0f});
        }
        ListenForHumans(Engine, WorldTime);
        PerceptionTicks = bSmallTeamBR ? 3 : 0;
    }
    else --PerceptionTicks;
    std::erase_if(Noises, [&](const FNoise& Noise) { return WorldTime - Noise.Time > 5 || Noise.Time > WorldTime + 1; });
    // Fights go first, but a busy fight must not starve bots that are still
    // looting or rotating. Within each priority, the oldest deadline wins.
    std::vector<FAgent*> Due;
    for (auto& [Address, Agent] : Agents)
    {
        // Release the trigger even when this bot misses its decision or motion
        // budget. Guards in particular only turn on their decision ticks.
        if (!bCombatEnabled) { Agent.SightUntil = 0; Agent.bTrackTarget = Agent.bWantsFire = false; }
        if ((Agent.bFiring && (WorldTime >= Agent.BurstEnd || WorldTime >= Agent.SightUntil)) ||
            (Agent.bMeleeSwing && WorldTime >= Agent.StrikeEnd))
        {
            if (const auto Pawn = Engine.GetUnrealRuntime().ResolveWeakObjectReference(Agent.Pawn)) Fire(Pawn, false);
            Agent.bFiring = Agent.bMeleeSwing = false;
        }
        if (WorldTime >= Agent.NextThink) Due.push_back(&Agent);
    }
    const auto Priority = [&](const FAgent& Agent) {
        return Urgent(Agent, WorldTime) || (bSmallTeamBR && !Agent.bGuard && WorldTime - Agent.NextThink >= 1.0f);
    };
    std::sort(Due.begin(), Due.end(), [&](const FAgent* A, const FAgent* B)
    { return FortAI::ThinksBefore(Priority(*A), A->NextThink, Priority(*B), B->NextThink); });
    BuildsThisTick = 0;
    const uint64 Perceived = Now();
    Mark(2);
    uint64 SlowestThink = 0, SlowestTraces = 0;
    const FAgent* Slowest = nullptr;
    const size_t Thinks = FortAI::RunWorkSlice(0, Due.size(), 6, 6, Now, [&](size_t Index)
    {
        auto& Agent = *Due[Index];
        const uint64 TracesBefore = FortAI::TraceCalls, MicroStart = FRemoteTraffic::NowMicroseconds(), CpuBefore = ThreadCpuMicroseconds();
        Traffic.SlowestCallMicroseconds = 0;
        const FRemoteTraffic Before = Traffic;
        const bool Fighting = Urgent(Agent, WorldTime);
        const float Lateness = WorldTime - Agent.NextThink;
        BeginPhases();
        Agent.bWorkingOnObstacle = false;
        TickAgent(Engine, Agent, WorldTime, bCombatEnabled);
        // Any other decision (including a new threat or a vanished wall)
        // ends the interaction, even if it returned before navigation.
        if (!Agent.bWorkingOnObstacle && (Agent.Obstacle.ObjectIndex >= 0 || Agent.GuardWeapon.IsValid()))
            FinishObstacle(Agent, Engine.GetUnrealRuntime().ResolveWeakObjectReference(Agent.Pawn), WorldTime);
        Phase("rest");
        const uint64 Spent = FRemoteTraffic::NowMicroseconds() - MicroStart;
        const auto Used = TrafficBetween(Before, Traffic);
        auto& ActivityMax = ActivityMaxMicroseconds[Agent.bGuard ? ActivityMaxMicroseconds.size() - 1 : static_cast<size_t>(Agent.Activity)];
        if (bCombatEnabled) ActivityMax = std::max(ActivityMax, Spent);
        if (!Agent.bGuard && bCombatEnabled)
        {
            auto& Stats = DecisionStats[Fighting ? 0 : 1];
            ++Stats.Count; Stats.Microseconds += Spent; Stats.MaxMicroseconds = std::max(Stats.MaxMicroseconds, Spent);
            Stats.Lateness += std::max(Lateness, 0.0f); Stats.MaxLateness = std::max(Stats.MaxLateness, Lateness);
            Stats.Calls += Used.Calls; Stats.CallMicroseconds += Used.CallMicroseconds;
            Stats.Reads += Used.Reads; Stats.ReadMicroseconds += Used.ReadMicroseconds;
        }
        if (Spent >= SlowestThink)
        {
            SlowestThink = Spent; SlowestTraces = FortAI::TraceCalls - TracesBefore; Slowest = Due[Index];
            SlowestProfile = Profile; SlowestProfile.Traffic = Used;
            SlowestProfile.CpuMicroseconds = ThreadCpuMicroseconds() - CpuBefore;
        }
    });
    const uint64 Thought = Now();
    Mark(3);
    // Steering and the combat reflex run independently of decisions. Bring
    // overdue movers forward so their floor checks still run in crowded fights.
    const auto MotionPriority = [&](const FAgent& Agent) {
        return Urgent(Agent, WorldTime) || (bSmallTeamBR && !Agent.bGuard && Agent.bMotionActive &&
            WorldTime - Agent.LastMotionTick >= 0.4f);
    };
    std::vector<FAgent*> Motion;
    for (auto& [Address, Agent] : Agents) if (MotionPriority(Agent)) Motion.push_back(&Agent);
    if (bSmallTeamBR)
        std::sort(Motion.begin(), Motion.end(), [](const auto* A, const auto* B) { return A->LastMotionTick < B->LastMotionTick; });
    const size_t PriorityCount = Motion.size();
    MotionCursor %= Agents.size();
    auto MotionIt = Agents.begin(); std::advance(MotionIt, MotionCursor);
    std::vector<size_t> Positions;
    for (size_t Step = 0; Step < Agents.size(); ++Step)
    {
        auto& Agent = MotionIt->second;
        if (!Agent.bGuard && !MotionPriority(Agent) && (!bSmallTeamBR ||
            WorldTime - Agent.LastMotionTick >= 0.18f || Agent.JumpRelease > 0 || Agent.bMeleeSwing))
        { Motion.push_back(&Agent); Positions.push_back((MotionCursor + Step) % Agents.size()); }
        if (++MotionIt == Agents.end()) MotionIt = Agents.begin();
    }
    const size_t MotionBudget = std::min(Motion.size(), std::max<size_t>(16, PriorityCount));
    const size_t Moved = FortAI::RunWorkSlice(0, MotionBudget, MotionBudget, 3,
        []() { return FPlatformMisc::GetTimeMilliseconds(); }, [&](size_t Index) { TickPlayerMotion(Engine, *Motion[Index], WorldTime); });
    if (Moved > PriorityCount) MotionCursor = (Positions[Moved - PriorityCount - 1] + 1) % Agents.size();
    const uint64 Steered = Now();
    Mark(4);
    if (bCombatEnabled && WorldTime >= NextStatus) ReportStatus(Engine, WorldTime);
    // Name the part of a long AI tick: the match tick holds the game thread.
    if (Now() - Start >= 40 && Now() >= NextSlowReport)
    {
        NextSlowReport = Now() + 2000;
        const auto& Runtime = Engine.GetUnrealRuntime();
        const auto Part = [&](size_t Index, bool bSlowestCall) {
            return " [" + DescribeTraffic(Runtime, TrafficBetween(Marks[Index], Marks[Index + 1]), bSlowestCall) + "]";
        };
        UE_LOG_WARNING("AI", "Slow AI tick " + std::to_string(Now() - Start) + " ms, cpu " +
            std::to_string((ThreadCpuMicroseconds() - CpuStart) / 1000) + " ms: discovery=" + std::to_string(Discovered - Start) + Part(0, true) +
            " perception=" + std::to_string(Perceived - Discovered) + Part(1, true) + " decisions=" + std::to_string(Thought - Perceived) + " (" +
            std::to_string(Thinks) + " of " + std::to_string(Due.size()) + " due)" + Part(2, false) +
            " steering=" + std::to_string(Steered - Thought) + " (" + std::to_string(Moved) + ")" + Part(3, true) +
            " report=" + std::to_string(Now() - Steered));
        if (Slowest && SlowestThink >= 5000)
        {
            // The slowest decision's named parts, costliest first.
            auto Phases = std::vector<FDecisionPhase>(SlowestProfile.Phases.begin(), SlowestProfile.Phases.begin() + SlowestProfile.Count);
            std::sort(Phases.begin(), Phases.end(), [](const auto& A, const auto& B) { return A.Microseconds > B.Microseconds; });
            std::string Parts;
            for (size_t Index = 0; Index < std::min<size_t>(Phases.size(), 5) && Phases[Index].Microseconds >= 500; ++Index)
            {
                char Line[96];
                std::snprintf(Line, sizeof(Line), "%s%s %.1f ms (%llu calls, %llu reads)", Parts.empty() ? "" : ", ", Phases[Index].Name,
                    Phases[Index].Microseconds / 1000.0, static_cast<unsigned long long>(Phases[Index].Calls),
                    static_cast<unsigned long long>(Phases[Index].Reads));
                Parts += Line;
            }
            char Head[96];
            std::snprintf(Head, sizeof(Head), "Slowest decision %.1f ms, cpu %.1f ms, %llu traces, ", SlowestThink / 1000.0,
                SlowestProfile.CpuMicroseconds / 1000.0, static_cast<unsigned long long>(SlowestTraces));
            UE_LOG_WARNING("AI", Head + (Slowest->bGuard ? std::string("guard ") : std::string()) +
                ActivityName(static_cast<int32>(Slowest->Activity)) + ": " + Parts + " [" + DescribeTraffic(Runtime, SlowestProfile.Traffic, true) + "]");
        }
    }
#endif
}

void FFortAIBehavior::SetAim(FAgent& Agent, const FObjectHandle& Controller, const FRotator& Rotation, bool bAtTarget)
{
    if (Agent.bGuard)
    {
        auto Value = Rotation;
        Controller.InvokeFunction("SetControlRotation", &Value, sizeof(Value));
    }
    else { Agent.DesiredAim = Rotation; Agent.bHasAim = true; Agent.bAimAtTarget = bAtTarget; }
}

void FFortAIBehavior::SetCrouched(FAgent& Agent, const FObjectHandle& Pawn, bool bCrouch)
{
    if (Agent.bCrouched == bCrouch || !Pawn) return;
    uint8 ClientSimulation = 0;
    // A player crouches while healing. Failure only leaves the bot standing.
    if (Pawn.InvokeFunction(bCrouch ? "Crouch" : "UnCrouch", &ClientSimulation, sizeof(ClientSimulation)) || !bCrouch)
        Agent.bCrouched = bCrouch;
}

void FFortAIBehavior::TickPlayerMotion(FEngineRuntime& Engine, FAgent& Agent, float WorldTime)
{
    const float Elapsed = std::clamp(WorldTime - Agent.LastMotionTick, 0.0f, 0.1f);
    Agent.LastMotionTick = WorldTime;
    if (bSmallTeamBR && !Agent.bGrounded && !Agent.bForcedAcceleration && !Agent.bFiring &&
        !Agent.bMeleeSwing && Agent.JumpRelease <= 0) return;
    const auto& Runtime = Engine.GetUnrealRuntime();
    const auto Pawn = Runtime.ResolveWeakObjectReference(Agent.Pawn);
    const auto Controller = Runtime.ResolveWeakObjectReference(Agent.Controller);
    if (!Pawn || !Controller) return;
    if (Agent.JumpRelease > 0 && WorldTime >= Agent.JumpRelease)
    { Pawn.InvokeFunction("StopJumping"); Agent.JumpRelease = 0; }
    const auto Movement = Pawn.GetObjectProperty("CharacterMovement");
    if (!Movement) return;
    if (!Alive(Pawn) || Pawn.GetBoolProperty("bIsSkydiving") || Pawn.GetBoolProperty("bIsParachuteOpen"))
    {
        Agent.bMotionActive = false;
        SetForcedAcceleration(Movement, Agent.bForcedAcceleration, false);
        return;
    }
    // Taking damage calls for a decision now: look for the shooter, answer
    // or take cover, rather than at the next scheduled decision.
    if (Agent.bGrounded && WorldTime - Agent.LastDamageTime > 0.5f)
    {
        const AFortPlayerPawnAthena Player(Pawn);
        if (Player.GetHealth() + Player.GetShield() < Agent.PreviousHealth + Agent.PreviousShield - 1)
        { Agent.LastDamageTime = WorldTime; Agent.NextThink = std::min(Agent.NextThink, WorldTime); }
    }
    // Glance for enemies in view, from positions read once per tick and no
    // trace: an enemy walking into view gets a decision now, not up to a
    // second later when a crowded match next schedules this bot.
    if (!Agent.bTrackTarget && Agent.LandedTime >= 0 && WorldTime >= Agent.NextAlertCheck && !PerceptionCandidates.empty())
    {
        Agent.NextAlertCheck = WorldTime + 0.25f;
        const auto Position = PositionOf(Pawn);
        const float Yaw = Controller.GetProperty<FRotator>("ControlRotation").Yaw * 0.0174532925f;
        const float ForwardX = std::cos(Yaw), ForwardY = std::sin(Yaw);
        for (const auto& Candidate : PerceptionCandidates)
        {
            if (Candidate.Team < 0 || Candidate.Team == Agent.TeamIndex || LootKey(Candidate.Pawn) == LootKey(Agent.Pawn)) continue;
            const FVector Delta = Candidate.Position - Position;
            const float DistanceSquared = Delta.SizeSquared();
            if (DistanceSquared > 5000.0f * 5000.0f || (DistanceSquared > FortAI::HearingRadius * FortAI::HearingRadius &&
                Delta.X * ForwardX + Delta.Y * ForwardY < std::sqrt(DistanceSquared) * 0.4f)) continue;
            // At most one early decision a second when the enemy stays hidden.
            Agent.AlertTime = WorldTime; Agent.NextAlertCheck = WorldTime + 1;
            Agent.NextThink = std::min(Agent.NextThink, WorldTime);
            break;
        }
    }
    const auto Mode = Movement.GetProperty<uint8>("MovementMode");
    const bool Falling = Mode == static_cast<uint8>(EMovementMode::Falling);
    const bool Swimming = Mode == static_cast<uint8>(EMovementMode::Swimming) ||
        (Mode == static_cast<uint8>(EMovementMode::Custom) && Movement.GetProperty<uint8>("CustomMovementMode") == 10);
    if (Mode != static_cast<uint8>(EMovementMode::Walking) && !Swimming && !Falling) return;
    bool Active = Agent.bMotionActive && WorldTime - Agent.LastTick < 3 && Agent.HealEnd <= 0;
    // A crowded match can delay a brain decision beyond the checked segment.
    // Recheck its ground before carrying that velocity over an unseen ledge.
    if (Active && !Falling && !Swimming && WorldTime - Agent.LastTick > 0.5f &&
        WorldTime >= Agent.NavigationValidUntil && WorldTime >= Agent.NextMotionSafetyCheck)
    {
        Agent.NextMotionSafetyCheck = WorldTime + 0.4f;
        if (!CanTraverse(Pawn, PositionOf(Pawn), Agent.DesiredVelocity.GetSafeNormal(),
            Agent.DesiredVelocity.Size2D() * 0.6f + 80, false))
        {
            Agent.bMotionActive = Active = false;
            const auto Velocity = Movement.GetProperty<FVector>("Velocity");
            Movement.SetProperty("Velocity", FVector(0, 0, Velocity.Z));
        }
    }
    const auto Current = Movement.GetProperty<FVector>("Velocity");
    if (!FortAI::IsFinite(Current)) return;
    auto Velocity = FortAI::SmoothPlayerVelocity(Current, Active ? Agent.DesiredVelocity : FVector(), Elapsed);
    // Preserve gravity and vertical swimming motion through all steering changes.
    if (Velocity.Size2D() < 5 && (!Active || Agent.DesiredVelocity.Size2D() < 5)) Velocity = {0, 0, Current.Z};
    SetForcedAcceleration(Movement, Agent.bForcedAcceleration, !Falling && Velocity.Size2D() > 5);
    if ((Velocity - Current).SizeSquared() > 0.01f) Movement.SetProperty("Velocity", Velocity);
    float TargetDistance = 0;
    const auto Target = TrackTarget(Engine, Agent, Pawn, WorldTime, TargetDistance);
    auto Aim = Controller.GetProperty<FRotator>("ControlRotation");
    if (Agent.bHasAim && Agent.HealEnd <= 0)
    {
        // Flick quickly toward a large correction, then settle like a mouse.
        const auto CurrentAim = Aim;
        auto Desired = Agent.DesiredAim;
        if (!Agent.bAimAtTarget && WorldTime < Agent.GlanceUntil) { Desired.Yaw += Agent.Glance.Yaw; Desired.Pitch += Agent.Glance.Pitch; }
        Aim = FRotator(FortAI::SmoothTurn(CurrentAim.Pitch, Desired.Pitch, Elapsed, Agent.Skill),
            FortAI::SmoothTurn(CurrentAim.Yaw, Desired.Yaw, Elapsed, Agent.Skill), 0);
        if (std::fabs(std::remainder(Aim.Yaw - CurrentAim.Yaw, 360.0f)) > 0.05f || std::fabs(Aim.Pitch - CurrentAim.Pitch) > 0.05f)
            Controller.InvokeFunction("SetControlRotation", &Aim, sizeof(Aim));
    }
    // Weapons cannot fire while swimming.
    TickTrigger(Agent, Pawn, Swimming ? FObjectHandle() : Target, TargetDistance, Aim, WorldTime);
}

FObjectHandle FFortAIBehavior::TrackTarget(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Pawn, float WorldTime, float& Distance)
{
    // Compensate for the bot's own movement. An enemy changing direction
    // or getting behind cover is only observed at the next sight check.
    if (!Agent.bTrackTarget || WorldTime >= Agent.SightUntil || Agent.HealEnd > 0) return {};
    const auto Target = Engine.GetUnrealRuntime().ResolveWeakObjectReference(Agent.Target);
    if (!Alive(Target)) { Agent.SightUntil = 0; return {}; }
    const auto Position = PositionOf(Pawn);
    if (!FortAI::IsFinite(Position)) return {};
    Distance = FVector::Distance(Position, Agent.LastSeen);
    const auto AimPoint = Agent.LastSeen + FVector(0, 0, Agent.TargetAimHeight);
    if (WorldTime >= Agent.NextAimError)
    {
        const float Error = FortAI::TrackingAimError(Distance, WorldTime - Agent.TargetAcquiredTime,
            Agent.Skill, Agent.DesiredVelocity.Size2D() > 300);
        Agent.AimError = {Random.RandomFloatRange(-Error * 0.6f, Error * 0.6f), Random.RandomFloatRange(-Error, Error), 0};
        Agent.NextAimError = WorldTime + Random.RandomFloatRange(0.3f, 0.6f);
    }
    auto Desired = AimAt(Position + FVector(0, 0, 60), AimPoint);
    Desired.Pitch += Agent.AimError.Pitch; Desired.Yaw += Agent.AimError.Yaw;
    Agent.DesiredAim = Desired; Agent.bHasAim = true; Agent.bAimAtTarget = true;
    return Target;
}

void FFortAIBehavior::TickTrigger(FAgent& Agent, const FObjectHandle& Pawn, const FObjectHandle& Target, float Distance,
    const FRotator& Aim, float WorldTime)
{
    // The trigger follows the aim every tick: a bot fires as soon as its
    // crosshair is on a visible enemy, not at its next decision.
    if (!Agent.bFiring && (!Target || !Agent.bWantsFire || Agent.HealEnd > 0 || Agent.ReloadEnd > 0 || Agent.bMeleeSwing)) return;
    const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
    const auto Data = Weapon.GetObjectProperty("WeaponData");
    const bool Gun = Weapon && IsGun(Data);
    const int32 Ammo = Gun ? Weapon.GetProperty<int32>("AmmoCount") : 0;
    const bool Ready = Target && Agent.bWantsFire && Gun && Ammo > 0 && Agent.ReloadEnd <= 0 && Agent.HealEnd <= 0 && !Agent.bMeleeSwing;
    const bool Aligned = Ready && FortAI::AimAligned(Aim, Agent.DesiredAim, Distance);
    if (Agent.bFiring && (!Aligned || WorldTime >= Agent.BurstEnd))
    {
        Fire(Pawn, false); Agent.bFiring = false;
        if (Ready && !Aligned) Agent.NextBurst = std::max(Agent.NextBurst, WorldTime + 0.1f);
    }
    else if (!Agent.bFiring && Aligned && WorldTime >= Agent.NextBurst)
    {
        const auto Role = FortAI::WeaponRole(Data.GetName());
        const auto Burst = FortAI::FireBurst(Role == FortAI::EWeaponRole::Shotgun || Role == FortAI::EWeaponRole::Sniper,
            Distance, Random.RandomFloat(), Random.RandomFloat());
        Agent.bFiring = true;
        Agent.BurstEnd = WorldTime + Burst.Hold;
        Agent.NextBurst = Agent.BurstEnd + Burst.Pause;
        Fire(Pawn, true);
        AddNoise(PositionOf(Pawn), WorldTime, Agent.TeamIndex);
    }
    // An empty magazine needs the next decision now, for a reload or a swap.
    if (Target && Gun && Ammo <= 0 && Agent.ReloadEnd <= 0) Agent.NextThink = std::min(Agent.NextThink, WorldTime);
}

void FFortAIBehavior::TickAgent(FEngineRuntime& Engine, FAgent& Agent, float WorldTime, bool bCombatEnabled)
{
    const auto& Runtime = Engine.GetUnrealRuntime();
    const auto Pawn = Runtime.ResolveWeakObjectReference(Agent.Pawn);
    const auto Controller = Runtime.ResolveWeakObjectReference(Agent.Controller);
    const float PreviousTick = Agent.LastTick;
    const float Elapsed = std::clamp(WorldTime - PreviousTick, 0.0f, 0.5f);
    Agent.LastTick = WorldTime;
    const bool bQuietPlayer = bSmallTeamBR && !Agent.bGuard && !Urgent(Agent, WorldTime);
    Agent.NextThink = WorldTime + (bQuietPlayer ? Random.RandomFloatRange(0.75f, 0.95f) : Random.RandomFloatRange(0.38f, 0.5f));
    if (Pawn && Agent.JumpRelease > 0 && WorldTime >= Agent.JumpRelease) { Pawn.InvokeFunction("StopJumping"); Agent.JumpRelease = 0; }
    const bool Airborne = Pawn && (Pawn.GetBoolProperty("bIsSkydiving") || Pawn.GetBoolProperty("bIsParachuteOpen"));
    if (!Controller || !Alive(Pawn) || Airborne)
    {
        // Hidden on the bus counts as off the ground too: the host's descent
        // does not always raise the native skydiving flags on a bot.
        Agent.bGrounded = false;
        Agent.bMotionActive = false; Agent.bHasAim = false; Agent.Activity = EActivity::Idle;
        Agent.bTrackTarget = Agent.bWantsFire = false;
        Agent.SightUntil = Agent.NavigationValidUntil = 0;
        if (Agent.bFiring && Pawn) Fire(Pawn, false);
        Agent.bFiring = false;
        // Falling and skydiving use the same acceleration path.
        if (Agent.bForcedAcceleration && Pawn) SetForcedAcceleration(Pawn.GetObjectProperty("CharacterMovement"), Agent.bForcedAcceleration, false);
        return;
    }
    Phase("pawn state");
    FFortInventory(AFortPlayerControllerAthena(Controller)).SyncEquippedAmmo(bSmallTeamBR ? &Agent.EquippedAmmo : nullptr);
    Phase("ammo sync");
    const auto Movement = Pawn.GetObjectProperty("CharacterMovement");
    const uint8 Mode = Movement.GetProperty<uint8>("MovementMode");
    // Athena swims at the water surface through EFortCustomMovement::SurfaceSwimming
    // (10), rather than the engine's regular Swimming mode. Ignoring it froze bots
    // as soon as they entered the flooded season-13 terrain.
    const bool Swimming = Mode == static_cast<uint8>(EMovementMode::Swimming) ||
        (Mode == static_cast<uint8>(EMovementMode::Custom) && Movement.GetProperty<uint8>("CustomMovementMode") == 10);
    if (!Movement || (!Swimming && Mode != static_cast<uint8>(EMovementMode::Walking)))
    {
        // Keep horizontal steering through an ordinary jump/drop. Clearing it
        // here made every hop lose momentum before the next landing decision.
        if (!Agent.bGuard && Mode == static_cast<uint8>(EMovementMode::Falling))
        {
            Agent.NextThink = WorldTime + 0.15f;
            return;
        }
        Agent.bGrounded = false;
        if (Agent.bFiring) Fire(Pawn, false);
        Agent.bFiring = false;
        SetForcedAcceleration(Movement, Agent.bForcedAcceleration, false);
        return;
    }
    if (!Agent.bMovementConfigured)
    {
        // Native movement carries velocity between decisions. Player steering
        // checks ground ahead, so it can descend small steps with native gravity.
        Movement.SetProperty("BrakingDecelerationWalking", 0.0f);
        Movement.SetProperty("BrakingFrictionFactor", 0.0f);
        Movement.SetBoolProperty("bCanWalkOffLedges", !Agent.bGuard);
        Agent.bMovementConfigured = true;
        if (!Agent.bGuard)
        {
            Pawn.SetBoolProperty("bUseControllerRotationYaw", false);
            Movement.SetBoolProperty("bUseControllerDesiredRotation", true);
            Movement.SetBoolProperty("bOrientRotationToMovement", false);
            Movement.SetProperty("RotationRate", FRotator(0, 540, 0));
        }
    }
    const FVector Position = PositionOf(Pawn);
    if (!FortAI::IsFinite(Position)) return;
    const int32 OwnTeam = Team(Pawn);
    Agent.TeamIndex = OwnTeam; Agent.LastPosition = Position;
    const float Health = AFortPlayerPawnAthena(Pawn).GetHealth(), Shield = AFortPlayerPawnAthena(Pawn).GetShield();
    if (Health + Shield < Agent.PreviousHealth + Agent.PreviousShield - 1)
    {
        Agent.LastDamageTime = WorldTime;
        const auto Attacker = Pawn.GetObjectProperty("LastHitBy").GetObjectProperty("Pawn");
        if (Alive(Attacker))
        {
            const int32 AttackerTeam = Team(Attacker);
            if (AttackerTeam != OwnTeam)
            {
                Agent.Attacker = Runtime.ReadWeakObjectReference(Attacker);
                Agent.LastSeen = PositionOf(Attacker);
                Agent.LastSeenTime = WorldTime;
                AddNoise(Agent.LastSeen, WorldTime, AttackerTeam);
            }
        }
    }
    Agent.PreviousHealth = Health; Agent.PreviousShield = Shield;
    // The first step on the ground after the bus, a glide or a respawn.
    const bool Landed = !Agent.bGrounded;
    Agent.bGrounded = true;
    if (!Agent.bGuard && bCombatEnabled && (Landed || Agent.LandedTime < 0))
    {
        Agent.Home = Agent.Previous = Position;
        Agent.Patrol.clear(); Agent.PatrolIndex = 0;
        Agent.LandedTime = WorldTime;
        Agent.NextLuckyFind = 0;
        Agent.NavigationValidUntil = 0;
        for (const FVector Offset : {FVector(1000, 0, 0), FVector(0, 1000, 0), FVector(-1000, 0, 0), FVector(0, -1000, 0)})
            Agent.Patrol.push_back(Position + Offset);
    }
    const FVector Eyes = Position + FVector(0, 0, 60);
    const float SpeedSampleSeconds = WorldTime - Agent.SpeedSampleTime;
    if (!Agent.bGuard && SpeedSampleSeconds >= 1)
    {
        if (Agent.bMotionActive && SpeedSampleSeconds < 10)
            Agent.TravelSpeed = std::clamp(Agent.TravelSpeed * 0.7f +
                FVector::Distance2D(Position, Agent.SpeedSamplePosition) / SpeedSampleSeconds * 0.3f, 180.0f, 450.0f);
        Agent.SpeedSamplePosition = Position; Agent.SpeedSampleTime = WorldTime;
    }
    float Radius = ZoneRadius;
    FVector Center = ZoneCenter;
    const bool CurrentUnsafe = FortAI::IsFinite(Center) && FortAI::NeedsStormEscape(Position, Center, Radius);
    if (!Agent.bGuard && bCombatEnabled && FortAI::IsFinite(NextZoneCenter) && NextZoneRadius > 1 &&
        (FortAI::ShouldRotateToNextZone(Position, NextZoneCenter, NextZoneRadius, ZoneShrinkStart, WorldTime,
            std::min(Agent.TravelSpeed, Swimming ? 250.0f : 350.0f)) ||
            (CurrentUnsafe && ZoneShrinkStart > 0 && WorldTime >= ZoneShrinkStart)))
    { Radius = NextZoneRadius; Center = NextZoneCenter; }
    const bool NeedsRotation = !Agent.bGuard && bCombatEnabled && FortAI::IsFinite(Center) &&
        FortAI::NeedsStormEscape(Position, Center, Radius);
    if (NeedsRotation && (!Agent.bRotatingToZone || Agent.StormDestinationRadius != Radius || Agent.StormDestinationCenter != Center))
    {
        Agent.StormDestination = FortAI::SafeInterior(Position, Center, Radius);
        Agent.StormDestinationRadius = Radius; Agent.StormDestinationCenter = Center;
        if (!Agent.bRotatingToZone) { Agent.Route.Reset(); Agent.NavigationValidUntil = 0; }
        Agent.bRotatingToZone = true;
    }
    if (!bCombatEnabled || Radius <= 1 || (!NeedsRotation &&
        (Agent.StormDestinationRadius != Radius || Agent.StormDestinationCenter != Center ||
            FVector::Distance2D(Position, Agent.StormDestination) < 150 ||
            FortAI::NeedsStormEscape(Agent.StormDestination, Center, Radius)))) Agent.bRotatingToZone = false;
    const bool AvoidStorm = !Agent.bGuard && Agent.bRotatingToZone;
    const bool AtHome = !Agent.bGuard || FVector::Distance2D(Position, Agent.Home) < 6000;
    float TeammateDistance = std::numeric_limits<float>::max();
    const FAgent* Teammate = nullptr;
    if (!Agent.bGuard && OwnTeam > 1 && OwnTeam < 255) for (const auto& [Address, Other] : Agents)
    {
        if (&Other == &Agent || Other.bGuard || !Other.bGrounded || Other.TeamIndex != OwnTeam ||
            Other.LandedTime < 0 || WorldTime - Other.LastTick > 3) continue;
        const float Distance = FVector::Distance2D(Position, Other.LastPosition);
        if (Distance < TeammateDistance) { TeammateDistance = Distance; Teammate = &Other; }
    }
    const bool bSupportTeammate = bSmallTeamBR && Teammate && TeammateDistance < 8000 &&
        Teammate->SightUntil > WorldTime && Teammate->Activity == EActivity::Fighting;
    FObjectHandle Target;
    FWeakObjectPtrView SeenTarget;
    FVector SeenPosition;
    float SeenHealth = 0, SeenHeight = 20;
    int32 NearbyEnemies = 0;
    float Closest = Agent.bGuard ? 4500.0f : 7000.0f;
    // Where the bot looks: its control rotation is a memory read, the actor
    // rotation a remote call.
    const FVector Forward = RotateVector(FRotator(0, Controller.GetProperty<FRotator>("ControlRotation").Yaw, 0), FVector(1, 0, 0));
    const bool RecentlyHit = WorldTime - Agent.LastDamageTime < 3;
    // Distance/FOV checks precede traces. Acquire only a visible enemy; preserve
    // the last seen position for a short search after they move behind cover.
    // Candidates are ranked first, so the sight traces go to the likeliest
    // targets: at most three per decision, each a remote call.
    Phase("health and zone");
    struct FSighting { const FPerceptionCandidate* Candidate; float Distance = 0, Score = 0; };
    std::vector<FSighting> Sightings;
    if (bCombatEnabled && AtHome) for (const auto& Candidate : PerceptionCandidates)
    {
        if (Candidate.Pawn.ObjectIndex == Agent.Pawn.ObjectIndex && Candidate.Pawn.ObjectSerialNumber == Agent.Pawn.ObjectSerialNumber) continue;
        if (Candidate.Team == OwnTeam) continue;
        const FVector Location = Candidate.Position;
        const FVector Delta = Location - Position;
        const float DistanceSquared = Delta.SizeSquared();
        const float Range = Agent.bGuard ? 4500.0f : 7000.0f;
        if (DistanceSquared > Range * Range) continue;
        const float Distance = std::sqrt(DistanceSquared);
        // Out of view, a player still hears the footsteps of a close enemy.
        if (!RecentlyHit && Distance > (Agent.bGuard ? 800.0f : FortAI::HearingRadius) &&
            Delta.X * Forward.X + Delta.Y * Forward.Y < -0.15f * Distance) continue;
        if (Agent.bGuard && FVector::Distance2D(Location, Agent.Home) > 6500) continue;
        // Players keep their target, answer whoever is shooting them, and
        // prefer an enemy they can finish.
        float ThreatScore = Distance;
        if (!Agent.bGuard)
        {
            if (LootKey(Candidate.Pawn) == LootKey(Agent.Target)) ThreatScore *= 0.65f;
            if (RecentlyHit && LootKey(Candidate.Pawn) == LootKey(Agent.Attacker)) ThreatScore *= 0.6f;
            if (bSupportTeammate && LootKey(Candidate.Pawn) == LootKey(Teammate->Target)) ThreatScore *= 0.7f;
            if (Distance < 4000)
            {
                if (Candidate.Health < 60 && Candidate.Health + Candidate.Shield < 60) ThreatScore *= 0.8f;
            }
        }
        Sightings.push_back({&Candidate, Distance, ThreatScore});
    }
    std::sort(Sightings.begin(), Sightings.end(), [](const FSighting& A, const FSighting& B) { return A.Score < B.Score; });
    Phase("sight candidates");
    size_t SightChecks = 0;
    for (const auto& Sighting : Sightings)
    {
        if (SightChecks >= 3) break;
        if (bSmallTeamBR && Target && Sighting.Distance > 3300) continue;
        // Validate only ranked finalists. A previous agent may have killed a pawn during this tick.
        const auto Other = Runtime.ResolveWeakObjectReference(Sighting.Candidate->Pawn);
        float OtherHealth = 0;
        if (!Alive(Other, &OtherHealth) || Team(Other) == OwnTeam) continue;
        if (Agent.bGuard && Gadgets && Gadgets->OwnsTag(Other.GetObjectProperty("Controller").GetAddress(), Agent.DisguiseTag)) continue;
        const auto Location = PositionOf(Other);
        if (!FortAI::IsFinite(Location)) continue;
        const float Distance = FVector::Distance(Location, Position);
        if (Distance > (Agent.bGuard ? 4500.0f : 7000.0f)) continue;
        float AimHeight = 30;
        auto Sight = FortAI::Trace(Pawn, Eyes, Location + FVector(0, 0, AimHeight));
        ++SightChecks;
        // A low obstacle can hide the torso while leaving the head exposed.
        if (bSmallTeamBR && !Agent.bGuard && !Target && SightChecks < 3 && Sight.bValid && Sight.bBlocking && Sight.Actor != Other)
        {
            AimHeight = 65;
            Sight = FortAI::Trace(Pawn, Eyes, Location + FVector(0, 0, AimHeight));
            ++SightChecks;
        }
        if (Sight.bValid && (!Sight.bBlocking || Sight.Actor == Other))
        {
            if (Distance < 3000) ++NearbyEnemies;
            if (!Target)
            {
                Target = Other; Closest = Distance;
                SeenTarget = Sighting.Candidate->Pawn; SeenPosition = Location;
                SeenHealth = OtherHealth; SeenHeight = AimHeight;
            }
            if (Agent.bGuard || (bSmallTeamBR && !RecentlyHit && Health + Shield * 0.5f >= 130)) break;
        }
    }
    if (Target)
    {
        const bool SameTarget = LootKey(Agent.Target) == LootKey(SeenTarget);
        if (FortAI::NeedsReaction(SameTarget, Agent.SightUntil, WorldTime))
        {
            // A human reaction delay before the first shot at a new enemy.
            if (Agent.bFiring) { Fire(Pawn, false); Agent.bFiring = false; }
            const float Delay = Agent.bGuard ? Random.RandomFloatRange(0.8f, 1.4f) :
                FortAI::ReactionSeconds(Agent.Skill, Random.RandomFloat());
            Agent.NextBurst = std::max(Agent.NextBurst, WorldTime + Delay);
            Agent.NextAimError = 0;
            Agent.TargetAcquiredTime = WorldTime;
            if (!SameTarget && !Agent.Awareness.bAlerted) Agent.Awareness = {};
        }
        Agent.Target = SeenTarget;
        Agent.TargetAimHeight = SeenHeight;
        Agent.LastSeen = SeenPosition;
        Agent.LastSeenTime = WorldTime;
        Agent.SightUntil = WorldTime + 0.48f;
        Agent.InvestigateUntil = 0;
    }
    else
    {
        Agent.SightUntil = 0;
        Agent.bTrackTarget = Agent.bWantsFire = false;
        if (Agent.bFiring) { Fire(Pawn, false); Agent.bFiring = false; }
    }
    Phase("sight traces");
    const bool WasAlerted = Agent.Awareness.bAlerted;
    if (Agent.bGuard) Agent.Awareness.Update(Elapsed, bool(Target), Closest, bCombatEnabled);
    if (Agent.bGuard && !WasAlerted && Agent.Awareness.bAlerted)
        Agent.NextBurst = WorldTime + Random.RandomFloatRange(0.35f, 0.65f);
    if (Agent.bGuard) FortAI::SyncAwareness(Controller, Pawn, Agent.Awareness, bool(Target), WorldTime);
    Phase("awareness");
    const bool CanEngage = !Agent.bGuard || Agent.Awareness.bAlerted;
    // A calm patrolling guard needs few decisions; player bots get the time.
    if (Agent.bGuard && !Target && !Agent.Awareness.bAlerted && Agent.Awareness.Suspicion <= 0)
        Agent.NextThink = WorldTime + Random.RandomFloatRange(0.6f, 0.8f);
    FVector Destination = Agent.Home;
    FVector Direction;
    if (!Agent.bGuard && Agent.HealEnd <= 0 && Agent.BoxQueue.empty() && WorldTime >= Agent.NextEquipmentDecision &&
        (!Runtime.ResolveWeakObjectReference(Agent.Obstacle) || Target) &&
        (Agent.ReloadEnd <= 0 || (Target && Closest < 1800 &&
            (Agent.ReloadStartingAmmo > 0 || Pawn.GetObjectProperty("CurrentWeapon").GetProperty<int32>("AmmoCount") <= 0))))
    {
        Agent.NextEquipmentDecision = WorldTime + 0.5f;
        SelectWeapon(Agent, Controller, Pawn, Target ? Closest : 2500, WorldTime);
    }
    Phase("weapon choice");
    const auto Equipped = Pawn.GetObjectProperty("CurrentWeapon");
    const auto EquippedData = Equipped.GetObjectProperty("WeaponData");
    const bool HasGun = IsGun(EquippedData);
    const FFortInventory Items{AFortPlayerControllerAthena(Controller)};
    const bool HasAmmo = HasGun && (Equipped.GetProperty<int32>("AmmoCount") > 0 ||
        Items.FindItemByDefinition(FFortLoot::GetAmmoDefinition(EquippedData)).Count > 0);
    // Strategy follows the whole inventory; shooting follows the held weapon.
    bool Armed = HasAmmo || (!Agent.bGuard && HasUsableGun(Items));
    if (!Agent.bGuard && !Armed && bCombatEnabled && Agent.LandedTime >= 0 && WorldTime - Agent.LandedTime > 40 &&
        WorldTime >= Agent.NextLuckyFind && (!Target || Closest > 1500) && !Runtime.ResolveWeakObjectReference(Agent.LootTarget))
        Armed = GrantFloorWeapon(Agent, Controller, Pawn, WorldTime);
    Agent.bArmed = Armed;
    Phase("arms check");
    const bool KnownAttacker = RecentlyHit && Agent.LastSeenTime >= Agent.LastDamageTime;
    const float ThreatDistance = Target ? Closest : FVector::Distance2D(Position, Agent.LastSeen);
    const float EnemyDurability = Target ? SeenHealth + AFortPlayerPawnAthena(Target).GetShield() : 200;
    const bool Push = !Agent.bGuard && Target && FortAI::ShouldPush(Health, Shield, EnemyDurability, Closest, Armed, Agent.Courage);
    const bool Retreat = !Agent.bGuard && !AvoidStorm && !Push && (Target || KnownAttacker) && FortAI::ShouldRetreat(
        {Health, Shield, ThreatDistance, std::max(NearbyEnemies, 1), Armed, Armed, RecentlyHit, Agent.Courage,
            EnemyDurability});
    // A short reposition must not be extended on every sighting indefinitely.
    if (Retreat && WorldTime >= Agent.RetreatUntil) Agent.RetreatUntil = WorldTime + Random.RandomFloatRange(1.5f, 3.0f);
    if (!Retreat && Armed && (!RecentlyHit || EnemyDurability < 35 || Push)) Agent.RetreatUntil = 0;
    const bool Escaping = !Agent.bGuard && !AvoidStorm && WorldTime < Agent.RetreatUntil;
    if ((Target && (Agent.bGuard || Armed)) || AvoidStorm || (Escaping && Armed))
    {
        Agent.LootTarget = {}; Agent.LootClaimUntil = 0; Agent.SearchEnd = 0;
        Agent.FarmTarget = {};
    }
    // Building under fire, like a player: a wall toward the shooter, often a
    // ramp behind it to take height, or a whole box when losing the trade.
    if (!Agent.bGuard && !AvoidStorm && Agent.CombatBuilds.empty() && (Target || KnownAttacker) &&
        (WorldTime >= Agent.BoxUntil || WorldTime >= Agent.NextBuild))
    {
        const int32 Mats = Agent.Materials = Materials(Items);
        if (WorldTime >= Agent.BoxUntil && FortAI::ShouldBoxUp(Health, Shield, ThreatDistance, Mats, true) && CanHeal(Items, Health, Shield))
        {
            Agent.BoxUntil = WorldTime + 20;
            QueueBox(Agent, Pawn, Agent.LastSeen, Agent.CombatBuilds);
            if (!Agent.CombatBuilds.empty()) UE_LOG_DISPLAY("AI", Controller.GetName() + ": boxing up mid-fight");
        }
        else if (!Push && (Retreat || RecentlyHit || Agent.ReloadEnd > WorldTime))
        {
            const bool Ramp = !Escaping && !RampClasses.empty() && Mats >= 30 && Health + Shield >= 90 &&
                ThreatDistance > 700 && ThreatDistance < 3500 && Random.RandomChance(std::clamp(0.45f * Agent.Skill, 0.0f, 0.6f));
            if (BuildCover(Engine, Agent, Pawn, Agent.LastSeen, WorldTime, Ramp)) Agent.NextBurst = std::max(Agent.NextBurst, WorldTime + 0.35f);
        }
    }
    // Queued pieces go up one per decision, and the next decision comes soon.
    const bool Building = !Agent.bGuard && !Agent.CombatBuilds.empty();
    if (Building && CanBuildThisTick())
    {
        const auto Piece = Agent.CombatBuilds.back();
        Agent.CombatBuilds.pop_back();
        if (PlacePiece(Engine, Controller, Piece))
        {
            Agent.NextBurst = std::max(Agent.NextBurst, WorldTime + 0.25f);
            // Run up a fresh ramp toward the wall in front of it.
            if (Piece.bRamp) { Agent.ClimbUntil = WorldTime + 1.3f; Agent.ClimbDirection = FortAI::RampRise(Piece); }
        }
    }
    Phase("building");
    // Heal out of sight: after a fight a player boxes up and heals, instead of
    // waiting until no enemy has been seen for a long while.
    const bool SafeToHeal = !AvoidStorm && !Target && WorldTime - Agent.LastSeenTime > 1.5f && WorldTime - Agent.LastDamageTime > 1.5f;
    if (TickHealing(Engine, Agent, Controller, Pawn, WorldTime, !SafeToHeal)) { Agent.Activity = EActivity::Healing; return; }
    Phase("healing");
    if (!Agent.bGuard) TickPlayerReload(Agent, Controller, Pawn, WorldTime, !Target && !RecentlyHit);
    Phase("reload");
    // Being unarmed is an equipment objective, even with an enemy in sight.
    // This route takes priority over orbiting or repeatedly fleeing that enemy.
    const bool LootUnderPressure = !Agent.bGuard && !Armed && !AvoidStorm && (Target || Escaping) &&
        SeekLoot(Engine, Agent, Pawn, Position, WorldTime, Destination, true);
    Phase("urgent loot");
    bool WantsJump = false;
    FVector CombatAlternative;
    const bool FaceThreat = !Agent.bGuard && !Target && RecentlyHit && WorldTime - Agent.LastSeenTime < 3;
    if (Target)
    {
        Agent.Activity = Escaping ? EActivity::Fleeing : LootUnderPressure ? EActivity::Looting : EActivity::Fighting;
        // Player bots aim and shoot every tick through the reflex; decisions
        // only refresh sight, movement and equipment.
        Agent.NextThink = WorldTime + (Agent.bGuard ? Random.RandomFloatRange(0.25f, 0.32f) :
            Building ? 0.15f : Random.RandomFloatRange(0.28f, 0.36f));
        bool GuardAligned = false;
        if (!Agent.bGuard)
        {
            Agent.bTrackTarget = !Agent.bWorkingOnObstacle;
            Agent.bWantsFire = CanEngage && !LootUnderPressure;
        }
        else
        {
            if (WorldTime >= Agent.NextAimError)
            {
                const float Error = FortAI::AimErrorDegrees(true, Closest);
                Agent.AimError = {Random.RandomFloatRange(-Error * 0.6f, Error * 0.6f), Random.RandomFloatRange(-Error, Error), 0};
                Agent.NextAimError = WorldTime + Random.RandomFloatRange(0.3f, 0.6f);
            }
            auto Desired = AimAt(Eyes, Agent.LastSeen + FVector(0, 0, Agent.TargetAimHeight));
            Desired.Pitch += Agent.AimError.Pitch;
            Desired.Yaw += Agent.AimError.Yaw;
            const auto Aim = FortAI::TrackAim(Controller.GetProperty<FRotator>("ControlRotation"), Desired, Elapsed);
            SetAim(Agent, Controller, Aim, true);
            GuardAligned = FortAI::AimAligned(Aim, Desired, Closest) && !Swimming;
            if (!GuardAligned && Agent.bFiring) { Fire(Pawn, false); Agent.bFiring = false; }
        }
        // A suspicious guard watches the player while its question mark fills.
        // Combat strafing and firing begin only after full detection.
        if (!Agent.bGuard && WorldTime >= Agent.NextStrafe)
        {
            Agent.NextStrafe = WorldTime + FortAI::StrafeInterval(Closest, Random.RandomFloat());
            // At range a player often stops to shoot accurately.
            if (Closest > 3000 && !Push && Random.RandomChance(0.3f)) Agent.TurnSign = 0;
            else if (Agent.TurnSign == 0) Agent.TurnSign = Random.RandomChance(0.5f) ? 1.0f : -1.0f;
            else if (Random.RandomChance(0.7f)) Agent.TurnSign *= -1;
        }
        const float WeaponRange = FortAI::PreferredWeaponRange(EquippedData.GetName());
        const float PreferredRange = Agent.bGuard ? 1800 : Push ? std::min(WeaponRange, 600.0f) : WeaponRange;
        if (CanEngage) Direction = FortAI::CombatDirection(Position, Agent.LastSeen, PreferredRange,
            Agent.TurnSign * (Agent.bGuard ? 0.25f : 0.6f));
        // The other strafe side, if the chosen one is blocked.
        if (!Agent.bGuard && CanEngage)
            CombatAlternative = FortAI::CombatDirection(Position, Agent.LastSeen, PreferredRange, (Agent.TurnSign == 0 ? 1.0f : -Agent.TurnSign) * 0.6f);
        if (Escaping)
        {
            const auto Away = FVector(Position.X - Agent.LastSeen.X, Position.Y - Agent.LastSeen.Y, 0).GetSafeNormal();
            Direction = (Away + FVector(-Away.Y, Away.X, 0) * (Agent.TurnSign == 0 ? 1.0f : Agent.TurnSign) * 0.35f).GetSafeNormal();
            CombatAlternative = (Away - FVector(-Away.Y, Away.X, 0) * (Agent.TurnSign == 0 ? 1.0f : Agent.TurnSign) * 0.35f).GetSafeNormal();
        }
        if (!Agent.bGuard && !Escaping && WorldTime < Agent.ClimbUntil) Direction = CombatAlternative = Agent.ClimbDirection;
        // Stand still inside a box or behind a wall while it goes up.
        if (Building) Direction = CombatAlternative = {};
        if (LootUnderPressure) Direction = FVector(Destination.X - Position.X, Destination.Y - Position.Y, 0).GetSafeNormal();
        // Players jump in close fights, above all when they are being hit.
        if (!Agent.bGuard && !AvoidStorm && !Escaping && !LootUnderPressure && Closest < 2500 && WorldTime >= Agent.NextCombatJump)
        {
            Agent.NextCombatJump = WorldTime + Random.RandomFloatRange(1.0f, 3.0f) / Agent.Skill;
            WantsJump = Random.RandomChance(RecentlyHit || Closest < 1200 ? 0.55f : 0.2f);
        }
        const auto Weapon = Equipped;
        if (Agent.bGuard && Agent.ReloadEnd > 0 && Runtime.ResolveWeakObjectReference(Agent.ReloadWeapon) != Weapon) Agent.ReloadEnd = 0;
        if (Agent.bGuard && Weapon && IsGun(Weapon.GetObjectProperty("WeaponData")) && Weapon.GetProperty<int32>("AmmoCount") <= 0)
        {
            if (Agent.bFiring) { Fire(Pawn, false); Agent.bFiring = false; }
            if (Agent.ReloadEnd <= 0)
            {
                float Duration = 0;
                Weapon.InvokeFunction("GetReloadTime", &Duration, sizeof(Duration));
                Weapon.InvokeFunction("Reload");
                Agent.ReloadWeapon = Runtime.ReadWeakObjectReference(Weapon);
                Agent.ReloadEnd = WorldTime + (std::isfinite(Duration) && Duration > 0 ? std::clamp(Duration, 0.5f, 8.0f) : 2.5f);
            }
            else if (WorldTime >= Agent.ReloadEnd)
            {
                // Some NPC reload grants are stripped too. Complete a timed
                // reload from its real reserve, without creating infinite ammo.
                int32 Capacity = 0; FRemoteAddress AmmoDefinition = 0;
                const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
                Weapon.InvokeFunction("GetBulletsPerClip", &Capacity, sizeof(Capacity));
                Weapon.InvokeFunction("GetWeaponDataAmmoWorldItemDefinition", &AmmoDefinition, sizeof(AmmoDefinition));
                const auto Reserve = Inventory.FindItemByDefinition(Runtime.MakeHandle(AmmoDefinition));
                const int32 Loaded = std::min(std::clamp(Capacity, 0, 1000), std::max(Reserve.Count, 0));
                if (Loaded > 0 && Inventory.RemoveItemCount(Reserve.ItemGuid, Loaded, false))
                {
                    Weapon.SetProperty("AmmoCount", Loaded);
                    const auto Entry = Inventory.FindItemByDefinition(Weapon.GetObjectProperty("WeaponData"));
                    if (Entry.IsValid()) Inventory.SetItemLoadedAmmo(Entry.ItemGuid, Loaded);
                    int32 Previous = 0; Weapon.InvokeFunction("OnRep_AmmoCount", &Previous, sizeof(Previous));
                    Weapon.SetBoolProperty("bIsReloadingWeapon", false);
                }
                Agent.ReloadEnd = 0;
                Agent.NextBurst = WorldTime + 0.3f;
            }
        }
        else if (Agent.bGuard) Agent.ReloadEnd = 0;
        // Guards: finite bursts and a reaction delay instead of continuous
        // perfect fire. Player bots fire from the per-tick reflex.
        if (Agent.bGuard && CanEngage && GuardAligned && !Agent.bFiring && Agent.ReloadEnd <= 0 && Weapon && IsGun(Weapon.GetObjectProperty("WeaponData")) &&
            Weapon.GetProperty<int32>("AmmoCount") > 0 && WorldTime >= Agent.NextBurst)
        {
            Agent.bFiring = true;
            Agent.BurstEnd = WorldTime + Random.RandomFloatRange(0.15f, 0.28f);
            Agent.NextBurst = Agent.BurstEnd + Random.RandomFloatRange(1.1f, 1.7f);
            Fire(Pawn, true);
            AddNoise(Position, WorldTime, OwnTeam);
        }
    }
    else
    {
        Agent.Activity = EActivity::Idle;
        bool bUrgentTravel = false;
        // The nearest gunfire worth a reaction: third-party it, avoid it, or
        // run to a teammate's fight. Kept for a while once chosen.
        if (!Agent.bGuard && bCombatEnabled && WorldTime >= Agent.InvestigateUntil && !AvoidStorm)
        {
            float Nearest = std::numeric_limits<float>::max();
            for (const auto& Noise : Noises)
            {
                if (WorldTime - Noise.Time > 4) continue;
                const float Distance = FVector::Distance2D(Position, Noise.Position);
                const auto Response = FortAI::RespondToNoise(Distance, Noise.Team == OwnTeam, Armed, Health + Shield, Agent.Courage);
                if (Response == FortAI::ENoiseResponse::Ignore || Distance >= Nearest) continue;
                Nearest = Distance;
                Agent.InvestigatePoint = Noise.Position;
                Agent.bInvestigateAway = Response == FortAI::ENoiseResponse::Avoid;
                Agent.InvestigateUntil = WorldTime + (Agent.bInvestigateAway ? 3.0f : 10.0f);
            }
        }
        if (!Agent.bInvestigateAway && WorldTime < Agent.InvestigateUntil && FVector::Distance2D(Position, Agent.InvestigatePoint) < 500)
            Agent.InvestigateUntil = 0;
        const bool Investigating = !Agent.bGuard && WorldTime < Agent.InvestigateUntil;
        Phase("noise and team");
        if (AvoidStorm) { Destination = Agent.StormDestination; Agent.Activity = EActivity::Rotating; bUrgentTravel = true; }
        else if (LootUnderPressure) { Agent.Activity = EActivity::Looting; bUrgentTravel = true; }
        else if (Escaping)
        {
            Destination = Position + FVector(Position.X - Agent.LastSeen.X, Position.Y - Agent.LastSeen.Y, 0).GetSafeNormal() * 2000;
            Agent.Activity = EActivity::Fleeing; bUrgentTravel = true;
        }
        else if (!Agent.bGuard && !Armed && SeekLoot(Engine, Agent, Pawn, Position, WorldTime, Destination, true))
        { Agent.Activity = EActivity::Looting; bUrgentTravel = true; }
        else if (Armed && bSupportTeammate && TeammateDistance > 1200 && Health + Shield >= 65)
        {
            // Join from the teammate's side of the fight, keeping some
            // separation. The ally's sighting never authorizes this bot to shoot.
            const auto Delta = Teammate->LastSeen - Teammate->LastPosition;
            const auto Toward = FVector(Delta.X, Delta.Y, 0).GetSafeNormal();
            const auto Side = FVector(-Toward.Y, Toward.X, 0);
            const auto FromAlly = Position - Teammate->LastPosition;
            const float Sign = FromAlly.X * Side.X + FromAlly.Y * Side.Y >= 0 ? 1.0f : -1.0f;
            Destination = Teammate->LastPosition + Side * Sign * 650;
            Agent.Activity = EActivity::Regrouping; bUrgentTravel = true;
        }
        else if (AtHome && WorldTime - Agent.LastSeenTime < (Agent.bGuard ? 4.0f : 8.0f) &&
            (!bSmallTeamBR || Agent.bGuard || FVector::Distance2D(Position, Agent.LastSeen) > 80))
        { Destination = Agent.LastSeen; Agent.Activity = EActivity::Fighting; }
        else if (bSmallTeamBR && bCombatEnabled && Armed && Teammate && TeammateDistance > 2800 && TeammateDistance < 40000)
        {
            const auto Offset = Position - Teammate->LastPosition;
            Destination = Teammate->LastPosition + FVector(Offset.X, Offset.Y, 0).GetSafeNormal() * 850;
            Agent.Activity = EActivity::Regrouping;
        }
        else if (Investigating)
        {
            Destination = Agent.bInvestigateAway ?
                Position + FVector(Position.X - Agent.InvestigatePoint.X, Position.Y - Agent.InvestigatePoint.Y, 0).GetSafeNormal() * 2000 :
                Agent.InvestigatePoint;
            Agent.Activity = Agent.bInvestigateAway ? EActivity::Fleeing : EActivity::Investigating;
        }
        else if (!Agent.bGuard && SeekLoot(Engine, Agent, Pawn, Position, WorldTime, Destination)) Agent.Activity = EActivity::Looting;
        else if (!Agent.bGuard && bCombatEnabled && Armed && SeekFarm(Engine, Agent, Pawn, Position, WorldTime, Destination))
            Agent.Activity = EActivity::Farming;
        else if (!Agent.bGuard && bCombatEnabled && Teammate && TeammateDistance > 2500 && TeammateDistance < 40000)
        {
            const auto Offset = Position - Teammate->LastPosition;
            Destination = Teammate->LastPosition + FVector(Offset.X, Offset.Y, 0).GetSafeNormal() * 600;
            Agent.Activity = EActivity::Regrouping;
        }
        else if (!Agent.bGuard && bCombatEnabled)
        {
            if (WorldTime >= Agent.RoamUntil || FVector::Distance2D(Position, Agent.RoamDestination) < 200)
            {
                Agent.RoamUntil = WorldTime + Random.RandomFloatRange(8, 15);
                // Continue roughly forwards between objectives instead of
                // choosing an unrelated heading every few seconds, drifting
                // toward the safe zone like a player rotating early.
                auto Travel = Agent.DesiredVelocity.Size2D() > 50 ? Agent.DesiredVelocity.GetSafeNormal() :
                    FVector(Forward.X, Forward.Y, 0).GetSafeNormal();
                const FVector ToZone(Center.X - Position.X, Center.Y - Position.Y, 0);
                if (Radius > 1 && FortAI::IsFinite(Center) && ToZone.Size2D() > Radius * 0.4f)
                    Travel = (Travel + ToZone.GetSafeNormal()).GetSafeNormal();
                Agent.RoamDestination = Position + FortAI::RotateHeading(Travel, Random.RandomFloatRange(-55, 55)) *
                    Random.RandomFloatRange(Armed ? 1800 : 800, Armed ? 4500 : 2000);
                Agent.RoamDestination.Z = Position.Z;
                if (Radius > 1) Agent.RoamDestination = FortAI::SafeInterior(Agent.RoamDestination, Center, Radius);
            }
            Destination = Agent.RoamDestination;
            Agent.Activity = EActivity::Roaming;
        }
        else if (AtHome && !Agent.Patrol.empty())
        {
            Destination = Agent.Patrol[Agent.PatrolIndex % Agent.Patrol.size()];
            if (FVector::Distance2D(Position, Destination) < 140) ++Agent.PatrolIndex;
        }
        Phase("objective");
        Direction = FVector(Destination.X - Position.X, Destination.Y - Position.Y, 0).GetSafeNormal();
        // Players look around while they travel and loot.
        if (!Agent.bGuard && WorldTime >= Agent.NextGlance)
        {
            Agent.NextGlance = WorldTime + Random.RandomFloatRange(2.5f, 6.0f);
            Agent.GlanceUntil = WorldTime + Random.RandomFloatRange(0.35f, 0.9f);
            const float Yaw = Random.RandomFloatRange(25.0f, bUrgentTravel ? 35.0f : 70.0f);
            Agent.Glance = {Random.RandomFloatRange(-10.0f, 6.0f), Random.RandomChance(0.5f) ? Yaw : -Yaw, 0};
        }
        // Shot by an enemy out of view: turn to the shooter at once, so the
        // next decision can see and answer him, instead of walking away.
        if (FaceThreat && !Agent.bWorkingOnObstacle) SetAim(Agent, Controller, AimAt(Eyes, Agent.LastSeen + FVector(0, 0, 40)));
        else if (Direction.SizeSquared() > 0.1f && !Runtime.ResolveWeakObjectReference(Agent.Obstacle) && Agent.SearchEnd <= 0)
        {
            auto Rotation = AimAt(Position, Position + Direction);
            // Toward gunfire, look where it came from.
            if (Investigating && !Agent.bInvestigateAway) Rotation = AimAt(Eyes, Agent.InvestigatePoint + FVector(0, 0, 60));
            SetAim(Agent, Controller, Rotation);
        }
    }
    Phase(Target ? "combat" : "look");
    // Rotation controls the route, not perception or the trigger. A player can
    // return fire while running to safety instead of ignoring every opponent.
    if (AvoidStorm)
    {
        Destination = Agent.StormDestination;
        Direction = FVector(Destination.X - Position.X, Destination.Y - Position.Y, 0).GetSafeNormal();
        Agent.Activity = EActivity::Rotating;
    }
    if (Agent.bFiring && (!Target || !CanEngage || WorldTime >= Agent.BurstEnd || !bCombatEnabled))
    {
        Fire(Pawn, false); Agent.bFiring = false;
    }
    if (Elapsed <= 0) return;
    const auto Stop = [&Movement, &Agent] {
        Agent.DesiredVelocity = {}; Agent.bMotionActive = false;
        Agent.NavigationValidUntil = 0;
        const auto Velocity = Movement.GetProperty<FVector>("Velocity");
        Movement.SetProperty("Velocity", FVector(0, 0, Velocity.Z));
        Movement.SetProperty("Acceleration", FVector());
        SetForcedAcceleration(Movement, Agent.bForcedAcceleration, false);
    };
    if (Agent.bWorkingOnObstacle) { Stop(); return; }
    if (Direction.SizeSquared() < 0.1f)
    {
        Agent.NavigationValidUntil = 0;
        if (Agent.bGuard) Stop();
        else { Agent.DesiredVelocity = {}; Agent.bMotionActive = false; }
        if (WantsJump && !Swimming) { Agent.JumpRelease = WorldTime + 0.2f; Pawn.InvokeFunction("Jump"); }
        return;
    }
    SetCrouched(Agent, Pawn, false);
    const bool Hurry = AvoidStorm || Escaping || LootUnderPressure || (bSupportTeammate && Agent.Activity == EActivity::Regrouping);
    float Speed = 0;
    if (Agent.bGuard) Speed = Target ? 420.0f : 220.0f;
    else if (Hurry) Speed = 550.0f;
    else if (Target) Speed = Push ? 550.0f : 410.0f;
    else if (!bCombatEnabled) Speed = FortAI::TravelSpeed(FVector::Distance2D(Position, Destination), false) * 0.75f;
    else Speed = FortAI::TravelSpeed(FVector::Distance2D(Position, Destination), Agent.Activity == EActivity::Investigating ||
        Agent.Activity == EActivity::Regrouping);
    if (!Agent.bGuard && Radius > 1 && !AvoidStorm)
    {
        const auto Intended = Position + Direction * 500;
        if (FortAI::NeedsStormEscape(Intended, Center, Radius))
            Direction = (FortAI::SafeInterior(Intended, Center, Radius) - Position).GetSafeNormal();
    }
    if (FVector::Distance2D(Position, Agent.Previous) < 10)
        Agent.StuckTime += std::min(WorldTime - PreviousTick, 1.25f);
    else Agent.StuckTime = 0;
    Agent.Previous = Position;
    if (Agent.StuckTime > 3.0f && !Runtime.ResolveWeakObjectReference(Agent.Obstacle))
    {
        ++Agent.PatrolIndex; Agent.StuckTime = 0;
        Agent.IgnoredLoot = Agent.LootTarget; Agent.IgnoreLootUntil = WorldTime + 20;
        Agent.LootTarget = {}; Agent.SearchEnd = 0; Agent.RoamUntil = 0;
        Agent.FarmTarget = {}; Agent.InvestigateUntil = 0;
    }
    // A fight needs only the next couple of metres: the chosen strafe side,
    // then the other, else hold position and keep shooting. A full detour
    // search here cost dozens of traces per decision beside cover walls.
    if (!Agent.bGuard && Target && !LootUnderPressure && !AvoidStorm && !Escaping)
    {
        Agent.NavigationValidUntil = 0;
        const FVector Choices[] = {Direction, CombatAlternative};
        if (CombatStep(Pawn, Position, Choices, std::size(Choices), Swimming, Direction))
        { Agent.DesiredVelocity = Direction * Speed; Agent.bMotionActive = true; }
        else { Agent.DesiredVelocity = {}; Agent.bMotionActive = false; Agent.TurnSign = Agent.TurnSign == 0 ? 1.0f : -Agent.TurnSign; }
        if (WantsJump && !Swimming && WorldTime >= Agent.JumpRelease) { Agent.JumpRelease = WorldTime + 0.2f; Pawn.InvokeFunction("Jump"); }
        return;
    }
    const float LookAhead = bSmallTeamBR && !Agent.bGuard ?
        std::clamp(Speed * std::max(Agent.NextThink - WorldTime, 0.35f) + 160, 350.0f, 760.0f) :
        std::clamp(Speed * std::max(Elapsed, 0.35f) + 220, 350.0f, 650.0f);
    const auto Goal = Target && !LootUnderPressure && !AvoidStorm ? Position + Direction * 2000 : Destination;
    const bool bSampleRouteFirst = bSmallTeamBR && !Agent.bGuard;
    const float GoalDistance = FVector::Distance2D(Position, Goal);
    if (bSampleRouteFirst && GoalDistance < LookAhead)
        Agent.NextThink = std::min(Agent.NextThink, WorldTime + std::clamp((GoalDistance - 90) / std::max(Speed, 1.0f), 0.15f, 0.7f));
    const float RouteDistance = FVector::Distance2D(Position, Agent.ValidatedPosition);
    const float NextTravel = Speed * std::max(Agent.NextThink - WorldTime, 0.15f);
    const bool ReuseRoute = !Agent.bGuard && WorldTime < Agent.NavigationValidUntil && Agent.StuckTime < 0.5f &&
        FVector::Distance2D(Goal, Agent.ValidatedGoal) < (bSampleRouteFirst ? 120.0f : 200.0f) &&
        (bSampleRouteFirst ? Agent.bValidatedSwimming == Swimming &&
            FortAI::CheckedSegmentRemaining(Agent.ValidatedPosition, Agent.ValidatedDirection, Agent.ValidatedDistance, Position) >=
                NextTravel : RouteDistance < LookAhead * 0.4f);
    const FVector Direct = Direction;
    if (ReuseRoute) Direction = Agent.ValidatedDirection;
    Phase("steer setup");
    float CheckedDistance = 0;
    const auto Steer = [&](FVector& Heading) {
        return Agent.Route.Steer(Position, Goal, WorldTime, LookAhead, [&](const FVector& ProbeDirection, float Length) {
            const bool Clear = CanTraverse(Pawn, Position, ProbeDirection, Length, Swimming);
            if (Clear) CheckedDistance = Length;
            return Clear;
        }, Heading);
    };
    const bool Pursuing = !Target && Agent.Activity == EActivity::Fighting && (!Agent.bGuard || CanEngage);
    const bool TryPickaxe = bCombatEnabled && !Swimming && !Building && (Pursuing ||
        (!Agent.bGuard && (!Target || LootUnderPressure) && Agent.Activity != EActivity::Farming));
    const bool ContinueStrike = TryPickaxe && Agent.Obstacle.ObjectIndex >= 0;
    // While working on the same obstacle, avoid a full detour search per swing.
    bool Found = bSampleRouteFirst && !ContinueStrike && (ReuseRoute || Steer(Direction));
    // A successful detour may lead straight away from a wall. Probe the
    // original heading only on blocked routes, never on clear BR segments.
    FortAI::FTraceResult Obstacle;
    Obstacle.bValid = true;
    if (!Found || (TryPickaxe && Agent.Route.Following))
    {
        const float Probe = TryPickaxe ? std::min(GoalDistance, LookAhead) : 250.0f;
        Obstacle = FortAI::Trace(Pawn, Position, Position + Direct * Probe, Agent.bGuard ? 0 : 42);
    }
    Phase("obstacle trace");
    if (!Obstacle.bValid) { Stop(); return; }
    // Only jump a low obstruction when there is supported ground beyond it.
    if (!Agent.bGuard && !ContinueStrike && Obstacle.bBlocking && FVector::Distance2D(Position, Obstacle.Point) <= 250 &&
        Obstacle.Actor != Target && WorldTime >= Agent.NextJump)
    {
        const auto Above = FortAI::Trace(Pawn, Position + FVector(0, 0, 140), Position + Direct * 300 + FVector(0, 0, 140), 42);
        const auto Landing = FortAI::Trace(Pawn, Position + Direct * 300 + FVector(0, 0, 80), Position + Direct * 300 - FVector(0, 0, 250));
        if (Above.bValid && !Above.bBlocking && (Swimming || (Landing.bValid && Landing.bBlocking && Landing.Normal.Z >= 0.55f)))
        {
            Agent.NextJump = WorldTime + 2; Agent.JumpRelease = WorldTime + 0.2f;
            Pawn.InvokeFunction("Jump");
            Agent.NavigationValidUntil = 0;
            Agent.DesiredVelocity = Direct * Speed; Agent.bMotionActive = true;
            return;
        }
    }
    const bool SameObstacle = ContinueStrike && Obstacle.Actor && Runtime.ResolveWeakObjectReference(Agent.Obstacle) == Obstacle.Actor;
    if (!Agent.bGuard && (!bSampleRouteFirst || ContinueStrike) && !SameObstacle)
        Found = (ReuseRoute && !Obstacle.bBlocking) || Steer(Direction);
    Phase("route");
    if (TryPickaxe && Obstacle.bBlocking && Obstacle.Actor && Obstacle.Normal.Z < 0.55f)
    {
        const auto Wall = Obstacle.Actor;
        const bool Placed = Wall.GetBoolProperty("bPlayerPlaced");
        const float Progress = Direction.X * Direct.X + Direction.Y * Direct.Y;
        const bool Valuable = Pursuing || AvoidStorm || Escaping || Agent.Activity == EActivity::Looting ||
            Agent.Activity == EActivity::Regrouping || Agent.Activity == EActivity::Investigating;
        if ((Placed || (Valuable && !Agent.bGuard)) && FortAI::ShouldBreakThrough(Placed, Pursuing, Found, Progress))
        {
            // Stop within real melee reach. Check the short approach for
            // drops too, even if the full route beyond it failed.
            const float Distance = FVector::Distance2D(Position, Obstacle.Point);
            if (Distance <= FortAI::PickaxeReach)
            {
                if (BreakObstacle(Engine, Agent, Pawn, Wall, Obstacle.Point, WorldTime))
                { Agent.StuckTime = 0; Agent.Route.Reset(); Stop(); return; }
            }
            else if (CanBreakThrough(Agent, Pawn, Wall) && CanTraverse(Pawn, Position, Direct, Distance - 120, false))
            {
                const float ApproachSpeed = std::min(Speed, (Distance - 120) / 0.35f);
                Agent.NextThink = WorldTime + 0.2f;
                Agent.NavigationValidUntil = 0;
                if (Agent.bGuard)
                {
                    SetForcedAcceleration(Movement, Agent.bForcedAcceleration, true);
                    Movement.SetProperty("Velocity", Direct * ApproachSpeed);
                }
                else { Agent.DesiredVelocity = Direct * ApproachSpeed; Agent.bMotionActive = true; }
                return;
            }
        }
    }
    if (!Agent.bGuard)
    {
        if (SameObstacle) Found = Steer(Direction);
        if (!Found) { Agent.RoamUntil = 0; Stop(); return; }
        if (!ReuseRoute || Obstacle.bBlocking)
        {
            Agent.ValidatedPosition = Position; Agent.ValidatedGoal = Goal; Agent.ValidatedDirection = Direction;
            Agent.ValidatedDistance = CheckedDistance; Agent.bValidatedSwimming = Swimming;
            Agent.NavigationValidUntil = WorldTime + (bSampleRouteFirst ?
                std::clamp((CheckedDistance - 120) / std::max(Speed, 1.0f), 0.0f, 1.2f) : 0.5f);
        }
        // Players hop now and then while they run across open ground.
        if (!Target && !Swimming && Speed >= 500 && !Obstacle.bBlocking && WorldTime >= Agent.NextHop &&
            (!bSampleRouteFirst || !Agent.Route.Following))
        {
            Agent.NextHop = WorldTime + Random.RandomFloatRange(2.5f, 7.0f);
            WantsJump = Random.RandomChance(0.45f);
        }
    }
    else
    {
        if (Obstacle.bBlocking && Obstacle.Actor != Target)
        {
            const FVector Side(-Direction.Y * Agent.TurnSign, Direction.X * Agent.TurnSign, 0);
            const auto SideHit = FortAI::Trace(Pawn, Position, Position + Side * 220);
            if (!SideHit.bValid || SideHit.bBlocking) { Agent.TurnSign *= -1; Stop(); return; }
            Direction = Side;
        }
        const auto Step = Position + Direction * Speed * Elapsed;
        const auto Floor = FortAI::Trace(Pawn, Step, Step - FVector(0, 0, 250));
        if (!Swimming && (!Floor.bValid || !Floor.bBlocking || Floor.Normal.Z < 0.55f))
        { Agent.TurnSign *= -1; ++Agent.PatrolIndex; Stop(); return; }
    }
    // Athena's locomotion graph leaves idle on acceleration, not velocity. A
    // one-frame movement input is consumed long before the next update, so
    // the mesh stayed idle while the capsule slid. NPC movement attributes
    // are empty (native max speed 0): forced acceleration keeps this velocity.
    if (Agent.bGuard)
    {
        SetForcedAcceleration(Movement, Agent.bForcedAcceleration, true);
        Movement.SetProperty("Velocity", Direction * Speed);
    }
    else
    {
        Agent.DesiredVelocity = Direction * Speed; Agent.bMotionActive = true;
        if (!Target && !FaceThreat && !Runtime.ResolveWeakObjectReference(Agent.Obstacle) && Agent.SearchEnd <= 0 &&
            !(Agent.Activity == EActivity::Investigating && !Agent.bInvestigateAway))
            SetAim(Agent, Controller, AimAt(Position, Position + Direction));
        if (WantsJump && !Swimming && WorldTime >= Agent.JumpRelease)
        {
            Agent.JumpRelease = WorldTime + 0.2f;
            Pawn.InvokeFunction("Jump");
        }
    }
}

bool FFortAIBehavior::CanTraverse(const FObjectHandle& Pawn, const FVector& Position,
    const FVector& Heading, float Distance, bool Swimming)
{
    if (Swimming)
    {
        const auto Sweep = FortAI::Trace(Pawn, Position, Position + Heading * Distance, 42);
        return Sweep.bValid && !Sweep.bBlocking;
    }
    // Sample support along the segment, following the ground height on slopes.
    // A far-end ray alone can accept the opposite bank of a gap. Four samples
    // keep a full detour search within the decision's time budget.
    std::array<FVector, 5> Path;
    Path[0] = Position;
    FVector Start = Position;
    const int Samples = std::clamp(static_cast<int>(std::ceil(Distance / 180)), 1, 4);
    for (int Sample = 1; Sample <= Samples; ++Sample)
    {
        const float Length = Distance * Sample / Samples;
        const FVector Point(Position.X + Heading.X * Length, Position.Y + Heading.Y * Length, Start.Z);
        const auto Ground = FortAI::Trace(Pawn, Point + FVector(0, 0, 80), Point - FVector(0, 0, 380));
        if (!Ground.bValid || !Ground.bBlocking || Ground.Normal.Z < 0.55f) return false;
        const FVector End(Ground.Point.X, Ground.Point.Y, Ground.Point.Z + 90);
        // A built ramp rises 384 cm over 512: steeper than most terrain, walkable.
        if (End.Z < Start.Z - 200 || End.Z > Start.Z + std::max(80.0f, FVector::Distance2D(Start, End) * 0.8f)) return false;
        if (!bSmallTeamBR || Samples == 1)
        {
            const auto Sweep = FortAI::Trace(Pawn, Start, End, 42);
            if (!Sweep.bValid || Sweep.bBlocking) return false;
        }
        Path[Sample] = End;
        Start = End;
    }
    if (bSmallTeamBR && Samples > 1)
    {
        // One capsule-width sweep covers level ground. Trace each section
        // when the straight sweep would cut through a crest or skip a dip.
        bool bStraight = true;
        for (int Sample = 1; Sample < Samples && bStraight; ++Sample)
        {
            const float LinearHeight = Position.Z + (Start.Z - Position.Z) * Sample / Samples;
            bStraight = std::fabs(Path[Sample].Z - LinearHeight) <= 12;
        }
        if (bStraight)
        {
            const auto Sweep = FortAI::Trace(Pawn, Position, Start, 42);
            return Sweep.bValid && !Sweep.bBlocking;
        }
        for (int Sample = 1; Sample <= Samples; ++Sample)
        {
            const auto Sweep = FortAI::Trace(Pawn, Path[Sample - 1], Path[Sample], 42);
            if (!Sweep.bValid || Sweep.bBlocking) return false;
        }
    }
    return true;
}

bool FFortAIBehavior::CombatStep(const FObjectHandle& Pawn, const FVector& Position, const FVector* Choices, size_t Count,
    bool Swimming, FVector& Direction)
{
    // One ground sample (two traces) per heading: the next decision is close.
    for (size_t Index = 0; Index < Count; ++Index)
        if (Choices[Index].SizeSquared() > 0.1f && CanTraverse(Pawn, Position, Choices[Index], 180, Swimming))
        { Direction = Choices[Index]; return true; }
    Direction = {};
    return false;
}

bool FFortAIBehavior::CanBreakThrough(const FAgent& Agent, const FObjectHandle& Pawn, const FObjectHandle& Actor)
{
    if (!FortAI::CanBreakObstacle(Actor) || Actor == Pawn.GetRuntime().ResolveWeakObjectReference(Agent.Unbreakable) ||
        Actor.GetObjectProperty("Owner") == Pawn.GetObjectProperty("Controller")) return false;
    return !Actor.GetBoolProperty("bPlayerPlaced") || !FortAI::FriendlyBuild(Agent.TeamIndex, Actor.GetProperty<uint8>("TeamIndex", 255));
}

void FFortAIBehavior::FinishObstacle(FAgent& Agent, const FObjectHandle& Pawn, float WorldTime)
{
    if (Agent.bMeleeSwing && Pawn) Fire(Pawn, false);
    Agent.bMeleeSwing = false;
    Agent.Obstacle = {};
    Agent.NextDamageCheck = 0;
    Agent.NextEquipmentDecision = 0;
    // Patrol guards don't run the player weapon selector. Return the exact
    // weapon they put away, including its remaining magazine.
    if (!Agent.GuardWeapon.IsValid()) return;
    if (!Alive(Pawn)) { Agent.GuardWeapon = {}; return; }
    const auto Controller = Pawn.GetObjectProperty("Controller");
    if (!Controller) return;
    const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
    if (Pawn.GetObjectProperty("CurrentWeapon").GetProperty<FGuid>("ItemEntryGuid") == Agent.GuardWeapon ||
        Inventory.EquipItem(Agent.GuardWeapon) || SelectWeapon(Agent, Controller, Pawn, 1800, WorldTime))
        Agent.GuardWeapon = {};
}

bool FFortAIBehavior::BreakObstacle(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Pawn,
    const FObjectHandle& Actor, const FVector& HitPoint, float WorldTime)
{
    const auto& Runtime = Engine.GetUnrealRuntime();
    const auto Position = PositionOf(Pawn);
    if (!FortAI::IsFinite(Position) || !FortAI::IsFinite(HitPoint) || FVector::Distance2D(Position, HitPoint) > FortAI::PickaxeReach ||
        FVector::Distance(Position, HitPoint) > 250 || !CanBreakThrough(Agent, Pawn, Actor)) return false;
    const auto Controller = Runtime.ResolveWeakObjectReference(Agent.Controller);
    float Health = 0;
    if (!Controller || !Actor.InvokeFunction("GetHealth", &Health, sizeof(Health)) || Health <= 0) return false;
    const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
    auto Pickaxe = Inventory.FindFirstItemOfClass("FortniteGame.FortWeaponMeleeItemDefinition");
    // Map spawners can supply a guard's gun without a harvesting tool.
    if (!Pickaxe.IsValid() && Agent.bGuard && Inventory.ApplyDefaultLoadout({GetActiveBuildProfile().AssetPaths.DefaultPickaxe}))
        Pickaxe = Inventory.FindFirstItemOfClass("FortniteGame.FortWeaponMeleeItemDefinition");
    if (!Pickaxe.IsValid()) return false;
    const auto Held = Pawn.GetObjectProperty("CurrentWeapon");
    const auto HeldGuid = Held.GetProperty<FGuid>("ItemEntryGuid");
    const bool Same = Runtime.ResolveWeakObjectReference(Agent.Obstacle) == Actor;
    if (Agent.bFiring || (!Same && Agent.bMeleeSwing))
    { Fire(Pawn, false); Agent.bFiring = Agent.bMeleeSwing = false; }
    if (HeldGuid != Pickaxe.ItemGuid)
    {
        if (Agent.bGuard && !HeldGuid.IsValid()) return false;
        if (!Inventory.EquipItem(Pickaxe.ItemGuid)) return false;
        if (Agent.bGuard) Agent.GuardWeapon = HeldGuid;
        Agent.ReloadEnd = 0; Agent.ReloadWeapon = {};
    }
    Agent.bTrackTarget = Agent.bWantsFire = false;
    const auto Rotation = AimAt(Position + FVector(0, 0, 50), HitPoint);
    SetAim(Agent, Controller, Rotation, true);
    if (!Same)
    {
        Agent.Obstacle = Runtime.ReadWeakObjectReference(Actor);
        Agent.ObstacleStalls = 0;
        Agent.NextDamageCheck = 0;
    }
    if (Same && WorldTime >= Agent.NextDamageCheck && Agent.NextDamageCheck > 0)
    {
        // Prefer the native melee hit. Only a swing that caused no damage needs
        // a server damage event, with the same real material-award accounting.
        if (Health >= Agent.ObstacleHealth - 0.1f)
        {
            const auto Type = Actor.GetProperty<uint8>("ResourceType", 255);
            const int32 Resources = Type <= 2 ? Inventory.GetResourceCount(static_cast<EFortResourceType>(Type)) : 0;
            const float Applied = FortAI::DamageObstacle(Pawn, Actor, 50);
            float After = Health; Actor.InvokeFunction("GetHealth", &After, sizeof(After));
            if (Applied > 0 && Harvesting && Type <= 2 && Inventory.GetResourceCount(static_cast<EFortResourceType>(Type)) == Resources)
                Harvesting->AwardHit(Actor, Pawn, std::max(Health - After, 0.0f));
            // Neither the swing nor the server hit can take its last health:
            // walk around it rather than swinging at it forever.
            if (Applied > 0) Agent.ObstacleStalls = 0;
            else if (++Agent.ObstacleStalls >= 3)
            {
                Agent.Unbreakable = Runtime.ReadWeakObjectReference(Actor);
                return false;
            }
            Health = After;
        }
        else Agent.ObstacleStalls = 0;
        if (Health < Agent.ObstacleHealth - 0.1f) Agent.LootProgressTime = WorldTime;
        Agent.NextDamageCheck = 0;
        if (Actor.GetBoolProperty("bDestroyed") || Health <= 0)
        {
            UE_LOG_DISPLAY("AI", Controller.GetName() + ": broke an obstacle");
            return true;
        }
    }
    Agent.bWorkingOnObstacle = true;
    if (!Agent.bMeleeSwing && WorldTime >= Agent.NextStrike &&
        FortAI::AimAligned(Controller.GetProperty<FRotator>("ControlRotation"), Rotation, FVector::Distance(Position, HitPoint)))
    {
        Agent.ObstacleHealth = Health;
        Agent.StrikeEnd = WorldTime + 0.45f;
        Agent.NextDamageCheck = WorldTime + 0.6f;
        Agent.NextStrike = WorldTime + Random.RandomFloatRange(0.8f, 1.0f);
        Fire(Pawn, true); Agent.bMeleeSwing = true;
    }
    Agent.NextThink = std::min(Agent.NextThink, WorldTime + 0.3f);
    return true;
}

void FFortAIBehavior::ReadWallClasses(FEngineRuntime& Engine)
{
    // Read the buildable wall classes once, in warmup: the first read of every
    // class name is a remote call, a half-second pause in the middle of a fight.
    const auto& Runtime = Engine.GetUnrealRuntime();
    const auto Classes = Engine.GetWorld().GetGameState().GetArrayProperty("AllPlayerBuildableClasses");
    WallClasses.clear(); RampClasses.clear();
    for (int32 I = 0; I < std::min(Classes.ArrayNum, 1024); ++I)
    {
        const auto Class = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Classes.Data + I * sizeof(FRemoteAddress)));
        if (!Class) continue;
        const auto Name = Class.GetName();
        const bool Wall = Name.find("_Solid_C") != std::string::npos, Ramp = Name.find("_StairW_C") != std::string::npos;
        if (!Wall && !Ramp) continue;
        const auto Default = Runtime.FindObject("Default__" + Name, Class);
        const auto Type = Default.GetProperty<uint8>("ResourceType", 255);
        if (Type > 2) continue;
        if (Wall && Default.IsA("BuildingWall")) WallClasses.push_back({Class, Type});
        if (Ramp && Default.IsA("BuildingStairs")) RampClasses.push_back({Class, Type});
    }
    // Players build with wood first, then stone and metal.
    const auto ByResource = [](const FWallClass& A, const FWallClass& B) { return A.ResourceType < B.ResourceType; };
    std::sort(WallClasses.begin(), WallClasses.end(), ByResource);
    std::sort(RampClasses.begin(), RampClasses.end(), ByResource);
    bWallClassesRead = !WallClasses.empty();
}

bool FFortAIBehavior::PlacePiece(FEngineRuntime& Engine, const FObjectHandle& Controller, const FortAI::FWallSlot& Slot, FObjectHandle* Placed)
{
    if (!bWallClassesRead) ReadWallClasses(Engine);
    const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
    const auto Start = std::chrono::steady_clock::now();
    ++BuildsThisTick;
    bool Done = false;
    for (const auto& Piece : Slot.bRamp ? RampClasses : WallClasses)
    {
        if (Inventory.GetResourceCount(static_cast<EFortResourceType>(Piece.ResourceType)) < 10) continue;
        const auto Family = Slot.bRamp ? FRecentBuilds::Stairs : FRecentBuilds::Wall;
        const FRotator Rotation(0, Slot.Yaw, 0);
        const auto World = Engine.GetWorld();
        // Trying a different material cannot free an occupied slot.
        if (BuildGuard && (BuildGuard->HasLivePiece(Engine.GetUnrealRuntime(), Slot.Location, Slot.Yaw, Family) ||
            IsGridSpotTaken(QueryGridPlacement(Engine.GetUnrealRuntime(), World.GetObject(), Piece.Class,
                Slot.Location, Rotation, false)))) break;
        const auto Building = FortAI::PlaceBotBuilding(World, Controller, Piece.Class, Slot.Location, Rotation);
        if (!Building) continue;
        if (BuildGuard) BuildGuard->Record(Slot.Location, Slot.Yaw, Family, Building);
        if (Placed) *Placed = Building;
        Done = true;
        break;
    }
    const uint64 Spent = std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - Start).count();
    ++BuildStats.Count; BuildStats.Microseconds += Spent; BuildStats.MaxMicroseconds = std::max(BuildStats.MaxMicroseconds, Spent);
    return Done;
}

bool FFortAIBehavior::BuildCover(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Pawn,
    const FVector& Threat, float WorldTime, bool bWithRamp)
{
    if (WorldTime < Agent.NextBuild || !CanBuildThisTick()) return false;
    // Better players build sooner and more often under fire.
    Agent.NextBuild = WorldTime + Random.RandomFloatRange(1.5f, 3.0f) / Agent.Skill;
    const auto& Runtime = Engine.GetUnrealRuntime();
    const auto Controller = Runtime.ResolveWeakObjectReference(Agent.Controller);
    const auto Position = PositionOf(Pawn);
    const auto Floor = FortAI::Trace(Pawn, Position, Position - FVector(0, 0, 400));
    if (!Floor.bValid || !Floor.bBlocking || Floor.Normal.Z < 0.55f) return false;
    float Yaw = 0;
    const auto Location = FortAI::CoverPosition(Position, Threat, Floor.Point.Z, Yaw);
    const auto Cover = Runtime.ResolveWeakObjectReference(Agent.Cover);
    if (Cover && !Cover.GetBoolProperty("bDestroyed") && FVector::Distance2D(PositionOf(Cover), Location) < 100) return false;
    const auto Space = FortAI::Trace(Pawn, Position + FVector(0, 0, 100), Location + FVector(0, 0, 100));
    if (!Space.bValid || Space.bBlocking) return false;
    FObjectHandle Building;
    const FortAI::FWallSlot Wall{Location, Yaw};
    if (!PlacePiece(Engine, Controller, Wall, &Building)) return false;
    Agent.Cover = Runtime.ReadWeakObjectReference(Building);
    // The ramp goes up at the next decision, on level ground behind the wall.
    const auto Ramp = FortAI::RampBehindWall(Wall, Position);
    const auto Cell = FortAI::RampCellCenter(Ramp);
    const auto Ground = bWithRamp ? FortAI::Trace(Pawn, Cell + FVector(0, 0, 250), Cell - FVector(0, 0, 150)) : FortAI::FTraceResult();
    const bool QueueRamp = Ground.bValid && Ground.bBlocking && std::fabs(Ground.Point.Z - Floor.Point.Z) < 60;
    if (QueueRamp) Agent.CombatBuilds.push_back(Ramp);
    UE_LOG_DISPLAY("AI", Controller.GetName() + (QueueRamp ? ": built defensive cover, ramp next" : ": built defensive cover"));
    return true;
}

void FFortAIBehavior::QueueBox(FAgent& Agent, const FObjectHandle& Pawn, const FVector& Threat, std::vector<FortAI::FWallSlot>& Queue)
{
    const auto Position = PositionOf(Pawn);
    const auto Floor = FortAI::Trace(Pawn, Position, Position - FVector(0, 0, 400));
    if (!Floor.bValid || !Floor.bBlocking || Floor.Normal.Z < 0.55f) return;
    Queue = FortAI::BoxWalls(Position, Floor.Point.Z);
    // Placed from the back: the wall facing the threat goes up first.
    std::sort(Queue.begin(), Queue.end(), [&](const FortAI::FWallSlot& A, const FortAI::FWallSlot& B) {
        return FVector::Distance2D(A.Location, Threat) > FVector::Distance2D(B.Location, Threat); });
}

bool FFortAIBehavior::IsLootClaimed(const FAgent& Agent, const FWorldLoot& Candidate, float WorldTime) const
{
    for (const auto& [Address, Other] : Agents)
    {
        if (&Other == &Agent || Other.bGuard || Other.LootClaimUntil <= WorldTime || Other.LootTarget.ObjectIndex < 0) continue;
        if ((Candidate.Actor.ObjectIndex == Other.LootTarget.ObjectIndex && Candidate.Actor.ObjectSerialNumber == Other.LootTarget.ObjectSerialNumber) ||
            (Candidate.bContainer && Other.bLootIsContainer && FVector::Distance2D(Candidate.Position, Other.LootDestination) < 450)) return true;
    }
    return false;
}

bool FFortAIBehavior::SelectWeapon(FAgent& Agent, const FObjectHandle& Controller, const FObjectHandle& Pawn, float Distance, float WorldTime)
{
    const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
    const auto Held = Pawn.GetObjectProperty("CurrentWeapon");
    const auto HeldGuid = Held.GetProperty<FGuid>("ItemEntryGuid");
    const auto Items = Inventory.GetItems();
    std::vector<std::pair<float, FGuid>> Choices;
    for (const auto& Item : Items)
    {
        if (Item.Count <= 0 || !IsGun(Item.ItemDefinition)) continue;
        const auto Ammo = FFortLoot::GetAmmoDefinition(Item.ItemDefinition);
        const int32 Loaded = Item.ItemGuid == HeldGuid ? Held.GetProperty<int32>("AmmoCount") : Item.LoadedAmmo;
        const float Score = FortAI::WeaponSelectionScore(Item.ItemDefinition.GetName(), Distance,
            Item.ItemDefinition.GetProperty<uint8>("Rarity"), Loaded, ItemCount(Items, Ammo), Item.ItemGuid == HeldGuid);
        if (Score >= 0) Choices.emplace_back(Score, Item.ItemGuid);
    }
    std::sort(Choices.begin(), Choices.end(), [](const auto& A, const auto& B) { return A.first > B.first; });
    for (const auto& [Score, Guid] : Choices)
    {
        if (Guid == HeldGuid) return true;
        if (Agent.bFiring || Agent.bMeleeSwing) Fire(Pawn, false);
        Agent.bFiring = Agent.bMeleeSwing = false;
        // If a definition fails to equip, try the next usable gun this turn.
        if (!Inventory.EquipItem(Guid)) continue;
        Agent.ReloadEnd = 0; Agent.ReloadWeapon = {};
        Agent.NextBurst = std::max(Agent.NextBurst, WorldTime + 0.18f);
        return true;
    }
    return false;
}

bool FFortAIBehavior::GrantFloorWeapon(FAgent& Agent, const FObjectHandle& Controller, const FObjectHandle& Pawn, float WorldTime)
{
    // A safety net, not the way bots arm themselves: one that found no
    // usable gun for 40 s on the ground gets what floor loot would have given.
    Agent.NextLuckyFind = WorldTime + 25;
    if (!Loot) return false;
    const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
    for (int32 Attempt = 0; Attempt < 8; ++Attempt)
    {
        const auto Rolled = Loot->RollLoot("Loot_AthenaFloorLoot");
        const auto Weapon = std::find_if(Rolled.begin(), Rolled.end(), [](const auto& Item) { return IsGun(Item.first); });
        if (Weapon == Rolled.end()) continue;
        if (Inventory.AddItem(Weapon->first, 1, FFortLoot::GetClipSize(Weapon->first)) <= 0) return false;
        const auto Ammo = FFortLoot::GetAmmoDefinition(Weapon->first);
        for (const auto& [Definition, Count] : Rolled)
            if (Definition == Ammo && Count > 0) Inventory.AddItem(Definition, Count);
        UE_LOG_DISPLAY("AI", Controller.GetName() + ": found " + Weapon->first.GetName() + " after " +
            std::to_string(static_cast<int32>(WorldTime - Agent.LandedTime)) + " s without a usable gun");
        Agent.NextEquipmentDecision = 0;
        SelectWeapon(Agent, Controller, Pawn, 2500, WorldTime);
        return true;
    }
    return false;
}

bool FFortAIBehavior::SeekFarm(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Pawn, const FVector& Position,
    float WorldTime, FVector& Destination)
{
    Phase("objective");
    struct FFarmPhase { FFortAIBehavior& Self; ~FFarmPhase() { Self.Phase("farm"); } } FarmPhase{*this};
    const auto& Runtime = Engine.GetUnrealRuntime();
    auto Target = Runtime.ResolveWeakObjectReference(Agent.FarmTarget);
    const auto EndFarm = [&]() {
        FinishObstacle(Agent, Pawn, WorldTime);
        Agent.FarmTarget = {}; Target = {};
        Agent.NextFarmSearch = WorldTime + Random.RandomFloatRange(5.0f, 9.0f);
    };
    if (Target && (WorldTime >= Agent.FarmUntil || !FortAI::CanBreakObstacle(Target))) EndFarm();
    if (!Target)
    {
        if (WorldTime < Agent.NextFarmSearch) return false;
        Agent.NextFarmSearch = WorldTime + 4;
        const auto Controller = Runtime.ResolveWeakObjectReference(Agent.Controller);
        if (Materials(FFortInventory{AFortPlayerControllerAthena(Controller)}) >= 150) return false;
        // Like a player glancing around for a tree or a wall to farm.
        const auto Facing = FVector(std::cos(Agent.DesiredAim.Yaw * 0.0174532925f), std::sin(Agent.DesiredAim.Yaw * 0.0174532925f), 0);
        for (const float Angle : {0.0f, -45.0f, 45.0f, -90.0f, 90.0f})
        {
            const auto Heading = FortAI::RotateHeading(Facing, Angle);
            const auto Hit = FortAI::Trace(Pawn, Position, Position + Heading * 800);
            if (!Hit.bValid || !Hit.bBlocking || !FortAI::CanBreakObstacle(Hit.Actor) || Hit.Actor.GetBoolProperty("bPlayerPlaced") ||
                Hit.Actor == Runtime.ResolveWeakObjectReference(Agent.Unbreakable)) continue;
            Agent.FarmTarget = Runtime.ReadWeakObjectReference(Hit.Actor);
            Agent.FarmPoint = Hit.Point;
            Agent.FarmStand = Hit.Point - Heading * 110;
            Agent.FarmUntil = WorldTime + Random.RandomFloatRange(6.0f, 11.0f);
            Target = Hit.Actor;
            break;
        }
        if (!Target) return false;
    }
    if (FVector::Distance2D(Position, Agent.FarmPoint) > FortAI::PickaxeReach) { Destination = Agent.FarmStand; return true; }
    Destination = Position;
    if (!BreakObstacle(Engine, Agent, Pawn, Target, Agent.FarmPoint, WorldTime)) { EndFarm(); return false; }
    return true;
}

void FFortAIBehavior::TickPlayerReload(FAgent& Agent, const FObjectHandle& Controller, const FObjectHandle& Pawn, float WorldTime, bool bQuiet)
{
    const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
    const auto Data = Weapon.GetObjectProperty("WeaponData");
    if (!Weapon || !IsGun(Data)) { Agent.ReloadEnd = 0; return; }
    const auto& Runtime = Pawn.GetRuntime();
    if (Agent.ReloadEnd > 0 && Runtime.ResolveWeakObjectReference(Agent.ReloadWeapon) != Weapon) Agent.ReloadEnd = 0;
    if (Agent.ReloadEnd > WorldTime) return;
    const int32 Loaded = Weapon.GetProperty<int32>("AmmoCount");
    if (Agent.ReloadEnd <= 0 && Loaded > 0 && !bQuiet) return;
    int32 Capacity = bSmallTeamBR ? FFortLoot::GetClipSize(Data) : 0;
    if (Capacity <= 0 && !Weapon.InvokeFunction("GetBulletsPerClip", &Capacity, sizeof(Capacity))) return;
    if (Capacity <= 0 || Capacity > 1000) return;
    if (Agent.ReloadEnd <= 0 && Loaded > 0 && Loaded >= Capacity * 0.7f) return;
    const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
    const auto Reserve = Inventory.FindItemByDefinition(FFortLoot::GetAmmoDefinition(Data));
    if (Agent.ReloadEnd > 0)
    {
        // Native reload may already have completed. Only transfer a real reserve
        // if the magazine still has the same count as at the start of this reload.
        const int32 Rounds = FortAI::ReloadRounds(Capacity, Loaded, Reserve.Count);
        if (Loaded == Agent.ReloadStartingAmmo && Rounds > 0 && Inventory.RemoveItemCount(Reserve.ItemGuid, Rounds, false))
        {
            Weapon.SetProperty("AmmoCount", Loaded + Rounds);
            const auto Item = Inventory.FindItemByGuid(Weapon.GetProperty<FGuid>("ItemEntryGuid"));
            if (Item.IsValid()) Inventory.SetItemLoadedAmmo(Item.ItemGuid, Loaded + Rounds);
            int32 Old = Loaded; Weapon.InvokeFunction("OnRep_AmmoCount", &Old, sizeof(Old));
            Weapon.SetBoolProperty("bIsReloadingWeapon", false);
        }
        Agent.ReloadEnd = 0;
        Agent.NextBurst = WorldTime + 0.15f;
        return;
    }
    if (Reserve.Count <= 0) return;
    if (Agent.bFiring) Fire(Pawn, false);
    Agent.bFiring = false;
    float Duration = 0; Weapon.InvokeFunction("GetReloadTime", &Duration, sizeof(Duration));
    Weapon.InvokeFunction("Reload");
    Agent.ReloadStartingAmmo = Loaded;
    Agent.ReloadWeapon = Runtime.ReadWeakObjectReference(Weapon);
    Agent.ReloadEnd = WorldTime + (std::isfinite(Duration) && Duration > 0 ? std::clamp(Duration, 0.5f, 8.0f) : 2.5f);
}

bool FFortAIBehavior::TickHealing(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Controller, const FObjectHandle& Pawn,
    float WorldTime, bool bDanger)
{
    AFortPlayerPawnAthena Player(Pawn);
    const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
    const float Health = Agent.PreviousHealth, Shield = Agent.PreviousShield;
    const auto StopMoving = [&]() {
        const auto Movement = Pawn.GetObjectProperty("CharacterMovement");
        Agent.DesiredVelocity = {}; Agent.bMotionActive = false;
        Movement.SetProperty("Velocity", FVector());
        Movement.SetProperty("Acceleration", FVector());
        SetForcedAcceleration(Movement, Agent.bForcedAcceleration, false);
    };
    if (Agent.HealEnd > 0)
    {
        const auto Item = Inventory.FindItemByGuid(Agent.HealItem);
        const bool Interrupted = bDanger || Health < Agent.HealHealth - 0.1f || Shield < Agent.HealShield - 0.1f ||
            Pawn.GetObjectProperty("CurrentWeapon") != Pawn.GetRuntime().ResolveWeakObjectReference(Agent.HealWeapon);
        if (Interrupted)
        {
            Fire(Pawn, false); Agent.HealEnd = 0;
            SetCrouched(Agent, Pawn, false);
            SelectWeapon(Agent, Controller, Pawn, 2000, WorldTime);
            return false;
        }
        if (WorldTime < Agent.HealEnd)
        {
            Agent.NextThink = std::min(Agent.NextThink, Agent.HealEnd + 0.05f);
            return true;
        }
        Fire(Pawn, false);
        // Native abilities normally apply and consume the item. The stripped AI
        // inventory-owner path can leave it untouched: only then finish the same
        // timed use by removing a real item before applying its bounded effect.
        if (Item.IsValid() && Item.Count == Agent.HealCount && Inventory.RemoveItemCount(Item.ItemGuid, 1, false) &&
            Health <= Agent.HealHealth && Shield <= Agent.HealShield)
        {
            Player.SetHealth(std::max(Health, std::min(Health + Agent.HealUse.Health, Agent.HealUse.HealthLimit)));
            Player.SetShield(std::max(Shield, std::min(Shield + Agent.HealUse.Shield, Agent.HealUse.ShieldLimit)));
        }
        Agent.HealEnd = 0;
        SetCrouched(Agent, Pawn, false);
        SelectWeapon(Agent, Controller, Pawn, 2500, WorldTime);
        UE_LOG_DISPLAY("AI", Controller.GetName() + ": used a consumable; health=" + std::to_string(static_cast<int32>(Player.GetHealth())) +
            " shield=" + std::to_string(static_cast<int32>(Player.GetShield())));
        // Chain the next consumable without walking away in between.
        Agent.NextThink = WorldTime + 0.1f;
        return true;
    }
    if (Agent.bGuard || bDanger || Agent.ReloadEnd > 0) { Agent.BoxQueue.clear(); return false; }
    if (Health >= 100 && Shield >= 100) { Agent.BoxQueue.clear(); return false; }
    // Boxing up: one wall per decision while standing still, then heal inside.
    if (!Agent.BoxQueue.empty())
    {
        // Another bot built during this tick: place this wall at the next one.
        if (CanBuildThisTick())
        {
            PlacePiece(Engine, Controller, Agent.BoxQueue.back());
            Agent.BoxQueue.pop_back();
            if (Agent.BoxQueue.empty()) UE_LOG_DISPLAY("AI", Controller.GetName() + ": boxed up to heal");
        }
        StopMoving();
        Agent.NextThink = WorldTime + 0.15f;
        return true;
    }
    FFortItemEntryView Best;
    FortAI::FConsumableUse Use;
    float BestScore = 0;
    for (const auto& Item : Inventory.GetItems())
    {
        const auto Rule = FortAI::ConsumableUse(Item.ItemDefinition.GetName(), Health);
        if (!Rule.Useful(Health, Shield)) continue;
        const float Benefit = std::min(Rule.Health, std::max(Rule.HealthLimit - Health, 0.0f)) * (Health < 50 ? 3 : 1) +
            std::min(Rule.Shield, std::max(Rule.ShieldLimit - Shield, 0.0f));
        const float Score = Benefit / Rule.Seconds;
        if (Score > BestScore) { Best = Item; Use = Rule; BestScore = Score; }
    }
    if (!Best.IsValid()) return false;
    // After a fight a player boxes up before a long heal.
    if (WorldTime - Agent.LastSeenTime < 15 && WorldTime >= Agent.BoxUntil && Use.Seconds >= 2 && Materials(Inventory) >= 40)
    {
        Agent.BoxUntil = WorldTime + 20;
        QueueBox(Agent, Pawn, Agent.LastSeen, Agent.BoxQueue);
        if (!Agent.BoxQueue.empty()) { StopMoving(); Agent.NextThink = WorldTime + 0.1f; return true; }
    }
    if (Agent.bFiring || Agent.bMeleeSwing) Fire(Pawn, false);
    Agent.bFiring = Agent.bMeleeSwing = false;
    if (!Inventory.EquipItem(Best.ItemGuid)) return false;
    Agent.HealItem = Best.ItemGuid; Agent.HealCount = Best.Count; Agent.HealUse = Use;
    Agent.HealHealth = Health; Agent.HealShield = Shield;
    Agent.HealWeapon = Pawn.GetRuntime().ReadWeakObjectReference(Pawn.GetObjectProperty("CurrentWeapon"));
    Agent.HealEnd = WorldTime + Use.Seconds + 0.25f;
    StopMoving();
    SetCrouched(Agent, Pawn, true);
    Fire(Pawn, true);
    return true;
}

bool FFortAIBehavior::SeekLoot(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Pawn, const FVector& Position,
    float WorldTime, FVector& Destination, bool bUrgent)
{
    if (!Loot) return false;
    // Everything before this choice, then this choice, in the decision profile.
    Phase("objective");
    struct FLootPhase { FFortAIBehavior& Self; ~FLootPhase() { Self.Phase("loot action"); } } LootPhase{*this};
    const auto& Runtime = Engine.GetUnrealRuntime();
    const auto Controller = Pawn.GetObjectProperty("Controller");
    const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
    auto Target = Runtime.ResolveWeakObjectReference(Agent.LootTarget);
    const auto IgnoreTarget = [&]() {
        Agent.IgnoredLoot = Agent.LootTarget; Agent.IgnoreLootUntil = WorldTime + 15;
        Agent.LootTarget = {}; Agent.LootClaimUntil = 0; Agent.SearchEnd = 0; Agent.NextLootDecision = 0;
        Target = {};
    };
    if (Target && (Target.GetBoolProperty("bHidden") || Target.GetBoolProperty("bActorIsBeingDestroyed") ||
        Target.GetBoolProperty("bPickedUp") || FFortLoot::IsContainerSearched(Target)))
    { MarkSpent(Agent.LootTarget); Target = {}; }
    if (Target)
    {
        const float Distance = FVector::Distance2D(Position, PositionOf(Target));
        if (Distance + 75 < Agent.LootProgressDistance)
        { Agent.LootProgressDistance = Distance; Agent.LootProgressTime = WorldTime; }
        // Claims expire when a route makes no progress, even if the actor lives.
        if (WorldTime - Agent.LootProgressTime > 8) IgnoreTarget();
    }
    if (!Target && WorldTime >= Agent.NextLootDecision)
    {
        Agent.NextLootDecision = WorldTime + (bUrgent ? 0.4f : 1.0f); Agent.SearchEnd = 0;
        struct FAmmoNeed { FWeakObjectPtrView Definition; int32 Reserve = 0, Desired = 0; };
        std::vector<FAmmoNeed> AmmoNeeds;
        std::map<FortAI::EWeaponRole, int32> Roles;
        std::map<std::string, int32> OwnedSpace;
        const auto Snapshot = Inventory.GetItems();
        std::vector<FFortItemEntryView> Items;
        bool HasUsableGun = false;
        int32 GunCount = 0;
        for (const auto& Item : Snapshot)
        {
            if (Item.Count <= 0) continue;
            Items.push_back(Item);
            OwnedSpace[Item.ItemDefinition.GetName()] = FFortInventory::GetMaxStackSize(Item.ItemDefinition) - Item.Count;
            if (!IsGun(Item.ItemDefinition)) continue;
            ++GunCount; ++Roles[FortAI::WeaponRole(Item.ItemDefinition.GetName())];
            const auto Ammo = FFortLoot::GetAmmoDefinition(Item.ItemDefinition);
            const int32 Reserve = ItemCount(Snapshot, Ammo);
            HasUsableGun = HasUsableGun || Item.LoadedAmmo > 0 || Reserve > 0;
            if (Ammo) AmmoNeeds.push_back({Runtime.ReadWeakObjectReference(Ammo), Reserve, std::max(FFortLoot::GetClipSize(Item.ItemDefinition) * 3, 12)});
        }
        const bool Full = std::count_if(Snapshot.begin(), Snapshot.end(), [](const auto& Item) {
            return FFortInventory::OccupiesQuickbarSlot(Item.ItemDefinition);
        }) >= 5;
        const float Health = Agent.PreviousHealth, Shield = Agent.PreviousShield;
        const bool NeedAmmo = std::any_of(AmmoNeeds.begin(), AmmoNeeds.end(), [](const auto& Need) { return Need.Reserve < Need.Desired; });
        const int32 OwnedMaterials = Agent.Materials = Materials(Inventory, Snapshot);
        std::vector<std::pair<float, const FWorldLoot*>> Ranked;
        const float LootRadius = HasUsableGun ? 6500.0f : 11000.0f;
        LootGrid.Query(Position, LootRadius, NearbyLoot);
        Ranked.reserve(NearbyLoot.size());
        const bool InsideZone = ZoneRadius > 1 && !FortAI::NeedsStormEscape(Position, ZoneCenter, ZoneRadius);
        // Rank the cached metadata before resolving actors or issuing traces.
        // Perception and movement should not wait on thousands of loot objects.
        for (const size_t Index : NearbyLoot)
        {
            const auto& Candidate = WorldLoot[Index];
            const auto Delta = Candidate.Position - Position;
            if (Delta.X * Delta.X + Delta.Y * Delta.Y > LootRadius * LootRadius ||
                std::fabs(Delta.Z) > (HasUsableGun ? 650 : 900)) continue;
            if (IsSpent(Candidate)) continue;
            const float Distance = Delta.Size2D();
            if (!Candidate.bContainer)
            {
                const auto Space = OwnedSpace.find(Candidate.Name);
                if (Space != OwnedSpace.end() && Space->second <= 0) continue;
            }
            if (WorldTime < Agent.IgnoreLootUntil && Candidate.Actor.ObjectIndex == Agent.IgnoredLoot.ObjectIndex &&
                Candidate.Actor.ObjectSerialNumber == Agent.IgnoredLoot.ObjectSerialNumber) continue;
            if (InsideZone &&
                FortAI::NeedsStormEscape(Candidate.Position, ZoneCenter, ZoneRadius)) continue;
            float Weight = 1;
            if (Candidate.bContainer)
            {
                if (!Candidate.bWeaponContainer && !NeedAmmo) continue;
                if (HasUsableGun && GunCount >= 3 && !NeedAmmo && Health >= 75 && Shield >= 75 && Distance > 1500) continue;
                Weight = !HasUsableGun && Candidate.bWeaponContainer ? 0.65f : 1.2f;
            }
            else if (Candidate.bGun)
            {
                Weight = !HasUsableGun ? 0.12f : Roles[FortAI::WeaponRole(Candidate.Name)] == 0 ? 0.45f : 1.0f;
            }
            else if (Candidate.bAmmo)
            {
                if (std::none_of(AmmoNeeds.begin(), AmmoNeeds.end(), [&](const auto& Need) {
                    return Need.Definition.ObjectSerialNumber > 0 && LootKey(Need.Definition) == LootKey(Candidate.Definition) && Need.Reserve < Need.Desired;
                })) continue;
                Weight = !HasUsableGun ? 0.18f : 0.5f;
            }
            else if (Candidate.bHeal)
            {
                if (bUrgent || !HasUsableGun) continue;
                const auto Use = FortAI::ConsumableUse(Candidate.Name, Health);
                Weight = Use.Useful(Health, Shield) ? 0.55f : 1.2f;
            }
            else if (Candidate.bResource)
            {
                if (bUrgent || !HasUsableGun || OwnedMaterials >= 300 || Distance > 1800) continue;
                Weight = OwnedMaterials < 100 ? 0.6f : 0.9f;
            }
            else continue;
            // A chest's loot or an eliminated player's drop, right where the
            // bot is standing, is worth more than a walk to the next chest.
            if (Candidate.bFresh && !Candidate.bContainer && Distance < 2500) Weight *= 0.6f;
            if (IsLootClaimed(Agent, Candidate, WorldTime)) continue;
            Ranked.emplace_back(Distance * Weight, &Candidate);
        }
        // Only the first twelve can be checked below; sorting the remainder adds no information.
        const size_t RankedCount = std::min<size_t>(Ranked.size(), 12);
        std::partial_sort(Ranked.begin(), Ranked.begin() + RankedCount, Ranked.end(), [](const auto& A, const auto& B) { return A.first < B.first; });
        Ranked.resize(RankedCount);
        Phase("loot ranking");
        float BestScore = std::numeric_limits<float>::max();
        size_t Checks = 0;
        for (const auto& [Score, Candidate] : Ranked)
        {
            if (Score >= BestScore || Checks++ >= 12) break;
            const auto Actor = Runtime.ResolveWeakObjectReference(Candidate->Actor);
            if (!Actor || Actor.GetBoolProperty("bHidden") || Actor.GetBoolProperty("bActorIsBeingDestroyed") ||
                Actor.GetBoolProperty("bPickedUp") || FFortLoot::IsContainerSearched(Actor))
            { MarkSpent(Candidate->Actor); continue; }
            if (Candidate->bContainer)
            {
                if (Actor.HasProperty("bAllowInteract") && !Actor.GetBoolProperty("bAllowInteract")) continue;
            }
            else
            {
                const auto Item = FFortLoot::ReadPickup(Actor);
                if (!Item.IsValid() || Item.Count <= 0) continue;
                if (bUrgent && Candidate->bGun && Item.LoadedAmmo <= 0 &&
                    ItemCount(Snapshot, FFortLoot::GetAmmoDefinition(Item.ItemDefinition)) <= 0) continue;
                const auto Existing = std::find_if(Snapshot.begin(), Snapshot.end(), [&](const auto& Entry) {
                    return Entry.ItemDefinition == Item.ItemDefinition;
                });
                if (Existing != Snapshot.end() && Existing->Count >= FFortInventory::GetMaxStackSize(Item.ItemDefinition)) continue;
                if (Full && FFortInventory::OccupiesQuickbarSlot(Item.ItemDefinition) &&
                    (Existing == Snapshot.end() || FFortInventory::GetMaxStackSize(Item.ItemDefinition) <= 1) &&
                    !LootSwap(Inventory, Item.ItemDefinition, Item.LoadedAmmo).IsValid()) continue;
                if (Candidate->bHeal && !FortAI::ConsumableUse(Candidate->Name, Health).Useful(Health, Shield))
                {
                    const auto Heals = std::count_if(Items.begin(), Items.end(), [](const auto& Owned) {
                        return FortAI::ConsumableUse(Owned.ItemDefinition.GetName(), 50).Seconds > 0;
                    });
                    if (Heals >= 2) continue;
                }
            }
            // A just-tossed pickup is judged by where it lands, not mid-air.
            const FVector Point = Candidate->bFresh ? Candidate->Position : PositionOf(Actor);
            const auto Sight = FortAI::Trace(Pawn, Position + FVector(0, 0, 50), Point + FVector(0, 0, 20));
            if (!Sight.bValid || (Sight.bBlocking && Sight.Actor != Actor && !CanBreakThrough(Agent, Pawn, Sight.Actor))) continue;
            const float RouteScore = Score + (Sight.bBlocking && Sight.Actor != Actor ? 500 : 0);
            if (RouteScore < BestScore)
            { Target = Actor; BestScore = RouteScore; Agent.bLootIsContainer = Candidate->bContainer; }
        }
        Phase("loot checks");
        Agent.LootTarget = Runtime.ReadWeakObjectReference(Target);
        Agent.LootDestination = Target ? PositionOf(Target) : FVector();
        Agent.LootClaimUntil = Target ? WorldTime + 8 : 0;
        Agent.LootProgressTime = WorldTime; Agent.LootProgressDistance = FVector::Distance2D(Position, Agent.LootDestination);
    }
    if (!Target) { Agent.LootTarget = {}; Agent.LootClaimUntil = 0; return false; }
    Agent.LootClaimUntil = WorldTime + 8;
    Destination = PositionOf(Target);
    if (FVector::Distance2D(Position, Destination) > (Agent.bLootIsContainer ? 220 : 140)) return true;
    Destination = Position;
    const float Height = PositionOf(Target).Z - Position.Z;
    if (std::fabs(Height) > (Agent.bLootIsContainer ? 250 : 160))
    {
        // A tossed pickup is still in the air above the bot: wait for it.
        if (!Agent.bLootIsContainer && Height > 0 && Height < 600 && WorldTime - Agent.LootProgressTime < 3) return true;
        IgnoreTarget(); return false;
    }
    const auto Sight = FortAI::Trace(Pawn, Position + FVector(0, 0, 50), PositionOf(Target) + FVector(0, 0, 20));
    if (!Sight.bValid || (Sight.bBlocking && Sight.Actor != Target))
    {
        if (Sight.bValid && Sight.bBlocking && CanBreakThrough(Agent, Pawn, Sight.Actor))
        {
            if (FVector::Distance2D(Position, Sight.Point) > FortAI::PickaxeReach)
            { Destination = PositionOf(Target); return true; }
            if (BreakObstacle(Engine, Agent, Pawn, Sight.Actor, Sight.Point, WorldTime)) return true;
        }
        IgnoreTarget(); return false;
    }
    if (FFortLoot::IsLootContainer(Target))
    {
        if (Agent.SearchEnd <= 0)
        {
            Agent.SearchEnd = WorldTime + Random.RandomFloatRange(0.65f, 0.95f);
            SetAim(Agent, Controller, AimAt(Position + FVector(0, 0, 50), PositionOf(Target) + FVector(0, 0, 30)));
            Agent.NextThink = std::min(Agent.NextThink, Agent.SearchEnd + 0.02f);
        }
        else if (WorldTime >= Agent.SearchEnd)
        {
            const bool Searched = Loot->SearchContainer(Target, Pawn);
            if (Searched) UE_LOG_DISPLAY("AI", Controller.GetName() + ": opened a container");
            else { Agent.IgnoredLoot = Agent.LootTarget; Agent.IgnoreLootUntil = WorldTime + 30; }
            MarkSpent(Agent.LootTarget);
            Agent.LootTarget = {}; Agent.LootClaimUntil = 0; Agent.SearchEnd = 0;
            // Its loot is in the journal by the next decision: pick it up next.
            Agent.NextLootDecision = WorldTime + (Searched ? 0.25f : 0.1f);
            Agent.NextThink = WorldTime + 0.3f;
        }
    }
    else
    {
        const auto Item = FFortLoot::ReadPickup(Target);
        const auto Existing = Inventory.FindItemByDefinition(Item.ItemDefinition);
        const bool NeedsSlot = FFortInventory::OccupiesQuickbarSlot(Item.ItemDefinition) &&
            (!Existing.IsValid() || Existing.Count >= FFortInventory::GetMaxStackSize(Item.ItemDefinition));
        bool Swap = false;
        if (NeedsSlot && Inventory.CountQuickbarItems() >= 5)
        {
            const auto Worst = LootSwap(Inventory, Item.ItemDefinition, Item.LoadedAmmo);
            if (Worst.IsValid())
            {
                if (Agent.bFiring || Agent.bMeleeSwing) Fire(Pawn, false);
                Agent.bFiring = Agent.bMeleeSwing = false;
                Swap = Inventory.EquipItem(Worst);
            }
        }
        if (Loot->CollectPickup(Pawn, Target, 5, 0, Swap ? FFortLoot::EPickupMode::AllowSwap : FFortLoot::EPickupMode::NoSwap))
        {
            UE_LOG_DISPLAY("AI", Controller.GetName() + ": picked up " + Item.ItemDefinition.GetName());
            SelectWeapon(Agent, Controller, Pawn, 2500, WorldTime);
            Agent.NextEquipmentDecision = WorldTime + 0.3f;
            MarkSpent(Agent.LootTarget);
        }
        Agent.IgnoredLoot = Agent.LootTarget; Agent.IgnoreLootUntil = WorldTime + 10;
        Agent.LootTarget = {}; Agent.LootClaimUntil = 0; Agent.NextLootDecision = 0;
        // Chests drop several items: grab the next one without a pause.
        Agent.NextThink = WorldTime + 0.15f;
    }
    return true;
}

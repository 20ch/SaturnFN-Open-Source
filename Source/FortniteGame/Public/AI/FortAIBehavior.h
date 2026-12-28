#pragma once

#include "FortniteGame/Public/AI/FortAIWorldQuery.h"
#include "FortniteGame/Public/AI/FortAISpatialGrid.h"
#include "FortniteGame/Public/AI/FortAICombatRules.h"
#include "Runtime/Core/Public/Math/RandomStream.h"
#include "FortniteGame/Public/AI/FortAIInventoryRules.h"
#include "FortniteGame/Public/AI/FortAILocalNavigation.h"
#include "FortniteGame/Public/AI/FortAIPlayerRules.h"
#include "FortniteGame/Public/Gameplay/FortLoot.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include <array>
#include <map>
#include <unordered_set>

struct FRecentBuilds;
class FFortHarvesting;
class FFortGadgetEffects;

// Collision-aware fallback for the Mac client world, which has no Recast mesh.
// Native navigation/behavior trees remain responsible when navigation exists.
class FFortAIBehavior
{
public:
    void Reset();
    void SetSeed(uint64 Seed) { Random = FRandomStream(Seed); }
    void Tick(FEngineRuntime& Engine, float WorldTime, bool bCombatEnabled);
    void SetSmallTeamBR(bool bEnabled) { bSmallTeamBR = bEnabled; }
    void SetBuildGuard(FRecentBuilds* Guard) { BuildGuard = Guard; }
    void SetLoot(FFortLoot* InLoot) { Loot = InLoot; }
    void SetHarvesting(FFortHarvesting* InHarvesting) { Harvesting = InHarvesting; }
    // Guards look through no one wearing their disguise tag.
    void SetGadgetEffects(const FFortGadgetEffects* InGadgets) { Gadgets = InGadgets; }

private:
    // What a player bot is doing, for the periodic status report.
    enum class EActivity : uint8 { Idle, Fighting, Looting, Healing, Rotating, Investigating, Fleeing, Farming, Regrouping, Roaming };

    struct FAgent
    {
        FWeakObjectPtrView Controller;
        FWeakObjectPtrView Pawn;
        FWeakObjectPtrView Target;
        FWeakObjectPtrView Attacker;
        FVector Home;
        FVector LastSeen;
        FVector Previous;
        std::vector<FVector> Patrol;
        size_t PatrolIndex = 0;
        float LastSeenTime = -100;
        float LastTick = 0;
        float NextThink = 0;
        float NextBurst = 0;
        float BurstEnd = 0;
        FortAI::FGuardAwareness Awareness;
        FRotator AimError;
        float TargetAimHeight = 20;
        float NextAimError = 0;
        float TargetAcquiredTime = 0;
        float ReloadEnd = 0;
        FWeakObjectPtrView ReloadWeapon;
        FWeakObjectPtrView LootTarget;
        FWeakObjectPtrView IgnoredLoot;
        float IgnoreLootUntil = 0;
        float NextLootDecision = 0;
        float SearchEnd = 0;
        float HealEnd = 0;
        float HealHealth = 0, HealShield = 0;
        int32 HealCount = 0;
        FGuid HealItem;
        FWeakObjectPtrView HealWeapon;
        FortAI::FConsumableUse HealUse;
        float NextEquipmentDecision = 0;
        FFortInventory::FEquippedAmmoSample EquippedAmmo;
        int32 ReloadStartingAmmo = 0;
        FVector DesiredVelocity;
        FRotator DesiredAim;
        float LastMotionTick = 0;
        float NextMotionSafetyCheck = 0;
        FVector SpeedSamplePosition;
        float SpeedSampleTime = 0, TravelSpeed = 350;
        bool bMotionActive = false;
        bool bHasAim = false;
        bool bAimAtTarget = false;
        float NextStrafe = 0;
        FVector RoamDestination;
        float RoamUntil = 0;
        FortAI::FLocalRoute Route;
        FVector ValidatedPosition, ValidatedGoal, ValidatedDirection;
        float NavigationValidUntil = 0;
        float ValidatedDistance = 0;
        bool bValidatedSwimming = false;
        FVector StormDestination;
        float StormDestinationRadius = 0;
        FVector StormDestinationCenter;
        bool bRotatingToZone = false;
        float LootProgressTime = 0, LootProgressDistance = 0;
        float StuckTime = 0;
        // Personality: how readily it fights, and how well it aims and reacts.
        float Courage = 1;
        float Skill = 1;
        float PreviousHealth = 100, PreviousShield = 0;
        float LastDamageTime = -100;
        float RetreatUntil = 0;
        float LootClaimUntil = 0;
        FVector LootDestination;
        bool bLootIsContainer = false;
        float NextBuild = 0;
        FWeakObjectPtrView Cover;
        std::vector<FortAI::FWallSlot> BoxQueue;
        // Pieces placed one per decision during a fight: a box, a wall and ramp.
        std::vector<FortAI::FWallSlot> CombatBuilds;
        // Between sight checks, aim only at the last visible position.
        float SightUntil = 0;
        bool bTrackTarget = false, bWantsFire = false;
        // Running up a ramp it just built, toward its cover wall.
        float ClimbUntil = 0;
        FVector ClimbDirection;
        // An enemy came into view between decisions: decide now.
        float AlertTime = -100, NextAlertCheck = 0;
        float BoxUntil = 0;
        float NextJump = 0;
        float JumpRelease = 0;
        float NextHop = 0;
        float NextCombatJump = 0;
        FWeakObjectPtrView Obstacle;
        bool bWorkingOnObstacle = false;
        FGuid GuardWeapon;
        float ObstacleHealth = 0;
        int32 ObstacleStalls = 0;
        FWeakObjectPtrView Unbreakable;
        float NextStrike = 0;
        float NextDamageCheck = 0;
        float StrikeEnd = 0;
        bool bMeleeSwing = false;
        float TurnSign = 1;
        bool bGuard = false;
        // The tag a guard's disguise grants (BP_MangPlayerPawn_Parent_C.TC_DisguiseTag).
        FName DisguiseTag;
        bool bFiring = false;
        bool bGrounded = false;
        bool bMovementConfigured = false;
        bool bForcedAcceleration = false;
        bool bCrouched = false;
        // Ground time without a usable gun, for the floor-loot safety net.
        float LandedTime = -1;
        float NextLuckyFind = 0;
        FVector InvestigatePoint;
        float InvestigateUntil = 0;
        bool bInvestigateAway = false;
        float NextGlance = 0, GlanceUntil = 0;
        FRotator Glance;
        FWeakObjectPtrView FarmTarget;
        FVector FarmPoint, FarmStand;
        float FarmUntil = 0, NextFarmSearch = 0;
        FVector LastPosition;
        int32 TeamIndex = -1;
        bool bArmed = false;
        int32 Materials = 0;
        EActivity Activity = EActivity::Idle;
    };

    struct FWorldLoot
    {
        FWeakObjectPtrView Actor, Definition;
        FVector Position;
        std::string Name;
        int32 LoadedAmmo = 0;
        uint8 Rarity = 0;
        bool bContainer = false, bGun = false, bAmmo = false, bHeal = false, bResource = false, bWeaponContainer = false;
        // Just dropped by a chest or an eliminated player.
        bool bFresh = false;
    };

    // Gunfire heard by bots: their own shots, hits they take, human shots.
    struct FNoise { FVector Position; float Time = 0; int32 Team = -1; };

    void Discover(FEngineRuntime& Engine, float WorldTime, bool bCombatEnabled);
    void IngestSpawnedPickups(FEngineRuntime& Engine, float WorldTime);
    void ListenForHumans(FEngineRuntime& Engine, float WorldTime);
    void AddNoise(const FVector& Position, float WorldTime, int32 Team);
    void ReportStatus(FEngineRuntime& Engine, float WorldTime);
    void TickAgent(FEngineRuntime& Engine, FAgent& Agent, float WorldTime, bool bCombatEnabled);
    bool TickHealing(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Controller, const FObjectHandle& Pawn, float WorldTime, bool bDanger);
    static bool CanBreakThrough(const FAgent& Agent, const FObjectHandle& Pawn, const FObjectHandle& Actor);
    void FinishObstacle(FAgent& Agent, const FObjectHandle& Pawn, float WorldTime);
    bool BreakObstacle(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Pawn, const FObjectHandle& Actor,
        const FVector& HitPoint, float WorldTime);
    bool BuildCover(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Pawn, const FVector& Threat, float WorldTime,
        bool bWithRamp = false);
    bool PlacePiece(FEngineRuntime& Engine, const FObjectHandle& Controller, const FortAI::FWallSlot& Slot, FObjectHandle* Placed = nullptr);
    bool CanBuildThisTick() const { return BuildsThisTick == 0; }
    void ReadWallClasses(FEngineRuntime& Engine);
    void QueueBox(FAgent& Agent, const FObjectHandle& Pawn, const FVector& Threat, std::vector<FortAI::FWallSlot>& Queue);
    static bool Urgent(const FAgent& Agent, float WorldTime)
    {
        return !Agent.bGuard && (WorldTime < Agent.SightUntil + 1.5f || WorldTime - Agent.LastDamageTime < 3 || Agent.bFiring ||
            WorldTime - Agent.AlertTime < 0.5f);
    }
    FObjectHandle TrackTarget(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Pawn, float WorldTime, float& Distance);
    void TickTrigger(FAgent& Agent, const FObjectHandle& Pawn, const FObjectHandle& Target, float Distance, const FRotator& Aim, float WorldTime);
    bool CombatStep(const FObjectHandle& Pawn, const FVector& Position, const FVector* Choices, size_t Count, bool Swimming, FVector& Direction);
    bool SeekFarm(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Pawn, const FVector& Position, float WorldTime, FVector& Destination);
    bool GrantFloorWeapon(FAgent& Agent, const FObjectHandle& Controller, const FObjectHandle& Pawn, float WorldTime);
    bool SelectWeapon(FAgent& Agent, const FObjectHandle& Controller, const FObjectHandle& Pawn, float Distance, float WorldTime);
    void SetCrouched(FAgent& Agent, const FObjectHandle& Pawn, bool bCrouch);
    void TickPlayerMotion(FEngineRuntime& Engine, FAgent& Agent, float WorldTime);
    bool CanTraverse(const FObjectHandle& Pawn, const FVector& Position, const FVector& Heading, float Distance, bool Swimming);
    void TickPlayerReload(FAgent& Agent, const FObjectHandle& Controller, const FObjectHandle& Pawn, float WorldTime, bool bQuiet);
    void SetAim(FAgent& Agent, const FObjectHandle& Controller, const FRotator& Rotation, bool bAtTarget = false);
    bool SeekLoot(FEngineRuntime& Engine, FAgent& Agent, const FObjectHandle& Pawn, const FVector& Position, float WorldTime, FVector& Destination, bool bUrgent = false);
    bool DescribeLoot(const FUnrealRuntime& Runtime, const FObjectHandle& Actor, bool bContainer, FWorldLoot& Entry) const;
    static uint64 LootKey(const FWeakObjectPtrView& Actor)
    {
        return (static_cast<uint64>(static_cast<uint32>(Actor.ObjectIndex)) << 32) | static_cast<uint32>(Actor.ObjectSerialNumber);
    }
    void MarkSpent(const FWeakObjectPtrView& Actor) { SpentLoot.insert(LootKey(Actor)); }
    bool IsSpent(const FWorldLoot& Candidate) const { return SpentLoot.contains(LootKey(Candidate.Actor)); }

    std::vector<FWorldLoot> WorldLoot;
    FortAI::FSpatialGrid LootGrid;
    std::vector<size_t> NearbyLoot;
    std::vector<FWorldLoot> DiscoveredLoot;
    // Map containers change only with streaming: rescanned every 45 s, not
    // with every pickup scan, and pruned as bots and players open them.
    std::vector<FWorldLoot> ContainerLoot;
    std::vector<FWorldLoot> DiscoveredContainers;
    std::vector<FWorldLoot> RecentLoot;
    std::vector<float> RecentLootTimes;
    std::unordered_set<uint64> SpentLoot;
    std::vector<FFortLoot::FSpawnedPickup> SpawnedBuffer;
    float NextContainerScan = 0;
    float NextLootScan = 0;
    bool bContainerStageRan = false;
    std::vector<FWeakObjectPtrView> DiscoveryActors;
    size_t DiscoveryCursor = 0;
    size_t DiscoveryStage = 0;
    bool bDiscovering = false;
    bool IsLootClaimed(const FAgent& Agent, const FWorldLoot& Candidate, float WorldTime) const;
    FFortLoot* Loot = nullptr;
    FFortHarvesting* Harvesting = nullptr;
    const FFortGadgetEffects* Gadgets = nullptr;
    std::map<FRemoteAddress, FAgent> Agents;
    std::vector<FWeakObjectPtrView> Candidates;
    std::vector<FWeakObjectPtrView> DiscoveredCandidates;
    // Shared samples for ranking. Positions and eligibility are rechecked before tracing finalists.
    struct FPerceptionCandidate { FWeakObjectPtrView Pawn; FVector Position; int32 Team = -1; float Health = 0, Shield = 0; };
    std::vector<FPerceptionCandidate> PerceptionCandidates;
    uint8 PerceptionTicks = 0;
    FRecentBuilds* BuildGuard = nullptr;
    bool bSmallTeamBR = false;
    std::vector<FNoise> Noises;
    struct FHumanWeapon { FRemoteAddress Weapon = 0; int32 Ammo = 0; };
    std::map<uint64, FHumanWeapon> HumanWeapons;
    std::unordered_set<uint64> AgentPawns;
    struct FWallClass { FObjectHandle Class; uint8 ResourceType = 255; };
    std::vector<FWallClass> WallClasses, RampClasses;
    bool bWallClassesRead = false;
    // A placed piece spawns an actor: several milliseconds of remote calls.
    // One per server tick keeps simultaneous builds from adding up to a hitch.
    int32 BuildsThisTick = 0;
    // Decision cost, reported with the status: fighting bots, then the others.
    struct FDecisionStats
    {
        uint64 Count = 0, Microseconds = 0, MaxMicroseconds = 0;
        double Lateness = 0; float MaxLateness = 0;
        uint64 Calls = 0, CallMicroseconds = 0, Reads = 0, ReadMicroseconds = 0;
    };
    std::array<FDecisionStats, 2> DecisionStats;
    FDecisionStats BuildStats;
    // The slowest decision per resulting activity, guards last.
    std::array<uint64, 11> ActivityMaxMicroseconds{};
    // Where the slowest decision of a tick spent its time: named parts of
    // TickAgent and the cross-process traffic of the whole decision.
    struct FDecisionPhase { const char* Name = nullptr; uint64 Microseconds = 0, Calls = 0, Reads = 0; };
    struct FDecisionProfile
    {
        std::array<FDecisionPhase, 24> Phases{};
        size_t Count = 0;
        FRemoteTraffic Traffic;
        uint64 CpuMicroseconds = 0;
    };
    FDecisionProfile Profile, SlowestProfile;
    uint64 PhaseStart = 0, PhaseCalls = 0, PhaseReads = 0;
    void BeginPhases();
    // Closes the part of the decision since the previous mark under this name.
    void Phase(const char* Name);
    uint64 ReportedTraceCalls = 0, ReportedTraceMicroseconds = 0;
    FRandomStream Random;
    float NextDiscovery = 0;
    float NextStatus = 0;
    uint64 NextSlowReport = 0;
    float NextZoneRead = 0, ZoneRadius = 0, NextZoneRadius = 0, ZoneShrinkStart = 0;
    FVector ZoneCenter, NextZoneCenter;
    size_t MotionCursor = 0;
};

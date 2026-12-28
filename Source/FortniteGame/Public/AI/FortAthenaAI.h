#pragma once

#include "FortniteGame/Public/Gameplay/FortAbilitySet.h"
#include "FortniteGame/Public/Player/FortPlayerBootstrap.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Core/Public/Math/RandomStream.h"
#include "FortniteGame/Public/AI/FortAIBehavior.h"

struct FSpawnedAI
{
    FRemoteAddress ControllerAddress = InvalidRemoteAddress;
    FRemoteAddress PawnAddress = InvalidRemoteAddress;
    FWeakObjectPtrView PawnReference;
    FWeakObjectPtrView ControllerReference;
    std::string DisplayName;
    // The bot's random locker pickaxe, granted again whenever its loadout resets.
    std::string PickaxeId;
    int32 TeamIndex = InvalidIndex;
    bool bIsBoss = false;
    bool bEliminated = false;
    // Seated on the battle bus until JumpTime (server world seconds).
    bool bOnAircraft = false;
    float JumpTime = 0.0f;
    float ThankTime = -1.0f;
    bool bDescending = false;
    bool bGliding = false;
    FVector LandingLocation;
    float LastFlightTick = 0.0f;
    float FlightStuckTime = 0.0f;
};

class FFortAIDirector
{
public:
    void Initialize(FEngineRuntime& InEngineRuntime, const FPlayerBootstrapSettings& InPlayerSettings);

    void Reset();

    // The VPS's Battle Royale plan seeds the bots' landings, looks and behaviour (FortBattleRoyalePlan.h).
    void SetSeed(uint64 DirectorSeed, uint64 BehaviorSeed);

    bool IsSupported() const;

    std::string DescribeSupport() const;

    FSpawnedAI SpawnAI(const FFortAIDefinition& Definition, int32 TeamIndex) const;

    int32 SpawnPlayerBots(int32 Count, int32 FirstTeamIndex);

    void QueuePlayerBots(int32 Count, int32 FirstTeamIndex, int32 TeamSize);
    void TickSpawning();
    bool IsSpawning() const { return PendingPlayerBots > 0; }

    int32 SpawnBosses();

    // OnEliminated receives the bot's pawn while it still holds its death data.
    void UpdateEliminationState(const std::function<void(const FSpawnedAI&, const FObjectHandle&)>& OnEliminated = {});

    // The Mac server bot manager's phase handler is an empty stub, so player bots
    // never board the bus. They wait hidden, choose a POI, jump during the drop
    // window and descend with native skydive/glider visuals and collision sweeps.
    int32 BoardAircraft(float WorldTime, float DropStartTime, float DropEndTime, const FVector& FlightStart = {}, const FVector& FlightEnd = {});
    void TickAircraft(const FObjectHandle& Aircraft, float WorldTime, bool bFlightOver);
    void TickBehavior(float WorldTime, bool bCombatEnabled);
    void SetBuildGuard(FRecentBuilds* Guard) { Behavior.SetBuildGuard(Guard); }
    void SetSmallTeamBR(bool bEnabled) { bSmallTeamBR = bEnabled; Behavior.SetSmallTeamBR(bEnabled); }
    void SetLoot(FFortLoot* Loot) { Behavior.SetLoot(Loot); }
    void SetHarvesting(FFortHarvesting* Harvesting) { Behavior.SetHarvesting(Harvesting); }
    void SetGadgetEffects(const FFortGadgetEffects* Effects) { Behavior.SetGadgetEffects(Effects); }

    int32 GetAliveCount() const;
    int32 GetAliveTeamCount() const;

    int32 GetSpawnedCount() const;

    const std::vector<FSpawnedAI>& GetSpawnedAI() const;

    void SetSpawnLocationProvider(std::function<FVector()> Provider);

    bool SetupSubsystems();

private:
    FObjectHandle ResolveBotPawnClass() const;

    FObjectHandle ResolveBotControllerClass() const;

    FVector ChooseSpawnLocation(const FFortAIDefinition& Definition) const;

    // A random combo (FortAthenaLoadout member -> loaded item) from the bot cosmetic pool.
    std::map<std::string, FObjectHandle> PickBotCosmetics() const;

    void ApplyDefaultAbilitySets(const FObjectHandle& Pawn) const;

    void RegisterWithDirector(const FObjectHandle& Pawn) const;

    FEngineRuntime* EngineRuntime = nullptr;
    FFortAbilityGrantor AbilityGrantor;
    FPlayerBootstrapSettings PlayerSettings;
    std::function<FVector()> SpawnLocationProvider;

    std::vector<FSpawnedAI> SpawnedAI;
    FRemoteAddress AIDirectorHandle = InvalidRemoteAddress;
    mutable FRandomStream RandomStream;
    mutable bool bLoggedUnsupported = false;
    bool bSubsystemsReady = false;
    mutable FObjectHandle NativeBotData;
    int32 PendingPlayerBots = 0;
    int32 NextBotTeam = 3;
    int32 BotTeamSize = 1;
    bool bSmallTeamBR = false;
    int32 QueuedBotsSpawned = 0;
    std::vector<FVector> PlayerBotStarts;
    FVector LastAircraftLocation;
    FFortAIBehavior Behavior;
};

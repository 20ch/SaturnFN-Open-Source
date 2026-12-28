#pragma once

#include <utility>
#include "FortniteGame/Public/AI/FortAthenaAI.h"
#include "FortniteGame/Public/Athena/FortGameMembers.h"
#include "FortniteGame/Public/Gameplay/FortAntiCheat.h"
#include "FortniteGame/Public/Athena/FortGameModeAthena.h"
#include "FortniteGame/Public/Gameplay/FortAircraft.h"
#include "FortniteGame/Public/Gameplay/FortBattleRoyalePlan.h"
#include "FortniteGame/Public/Gameplay/FortHarvesting.h"
#include "FortniteGame/Public/Gameplay/FortKillFeed.h"
#include "FortniteGame/Public/Gameplay/FortLateGame.h"
#include "FortniteGame/Public/Gameplay/FortMapRendering.h"
#include "FortniteGame/Public/Gameplay/FortMapPopulation.h"
#include "FortniteGame/Public/Gameplay/FortSupplyDrops.h"
#include "FortniteGame/Public/Gameplay/FortPawnDeaths.h"
#include "FortniteGame/Public/Gameplay/FortQuestHud.h"
#include "FortniteGame/Public/Gameplay/FortQuests.h"
#include "FortniteGame/Public/Gameplay/FortSafeZone.h"
#include "FortniteGame/Public/Gameplay/FortSafeZoneTiming.h"
#include "FortniteGame/Public/Gameplay/FortServerGameplay.h"
#include "FortniteGame/Public/Gameplay/FortLagCompensation.h"
#include "FortniteGame/Public/Gameplay/FortSoloBotMaterials.h"
#include "FortniteGame/Public/Gameplay/FortXPEvents.h"
#include "FortniteGame/Public/Player/FortPlayerBootstrap.h"
#include "FortniteGame/Public/Player/FortPlayerLifecycle.h"
#include "FortniteGame/Public/Player/FortSpectating.h"
#include "FortniteGame/Public/Player/FortTeamRoster.h"
#include "Runtime/Engine/Public/Engine/NetworkHooks.h"

#include <algorithm>
#include <deque>
#include <map>
#include <optional>
#include <set>
#include <unordered_map>
#include <utility>
#include "FortniteGame/Public/Gameplay/FortArena.h"
#include "FortniteGame/Public/Gameplay/FortGarbageCollection.h"

struct FAthenaMatchSettings
{
    std::string PlaylistPath = std::string(FAthenaPaths::DefaultSoloPlaylist);
    std::string MapName = std::string(FAthenaPaths::AthenaMap);
    std::string GameModeClassPath = std::string(FAthenaPaths::AthenaGameMode);

    int32 MaxPlayers = 100;
    int32 TeamSize = 1;
    int32 MinimumPlayersToStart = 2;

    float WarmupCountdownSeconds = 120.0f;
    // Human players (the host's own included) the warmup waits for before its countdown, up to the wait below; 0: none.
    int32 ExpectedHumanPlayers = 0;
    float ExpectedHumanWaitSeconds = 180.0f;
    // The countdown starts once every player's loading screen drops, or after this.
    float MaximumLoadingWaitSeconds = 120.0f;
    float AircraftFlightSeconds = 45.0f;
    float SafeZoneStartDelaySeconds = 30.0f;
    float EndOfMatchDelaySeconds = 15.0f;

    bool bArena = false;
    // How hits are checked against where their target was (--lag-compensation, FortLagCompensationRules.h).
    FortLagCompensation::EMode LagCompensationMode = FortLagCompensation::EMode::Observe;
#if SATURN_PLAYER_ENGINE
    // The engine players install never hosts these (PlatformDetection.h): constants, so their code compiles away.
    static constexpr bool bDedicated = false;
    static constexpr bool bLateGame = false;
#else
    // A dedicated (Linux) server: the host's own player is a spectator only, never a participant.
    bool bDedicated = false;
    // LateGame Arena drops players directly after warmup, following the VPS's plan.
    bool bLateGame = false;
#endif
    FortLateGame::FPlan LateGamePlan;
    // The VPS may add players to this match until the roster closes (--roster-updates).
    bool bRosterUpdates = false;
    // Solo, Duo, Squads: the VPS's draw of what was this host's chance (seed, bots, storm centres, bus line). None: the host draws.
    std::optional<FortBattleRoyale::FPlan> BattleRoyalePlan;
    bool bAllowJoinInProgress = false;
    bool bAllowSpectateAfterDeath = true;
    bool bFriendlyFireEnabled = false;
    bool bUseGameSessions = false;
    // Authenticated accounts assigned to this listen host by the coordinator.
    std::vector<std::string> LandingFeats;
    std::vector<std::string> ReservedPlayers;
    bool bPlayerBotsEnabled = false;
    int32 PlayerBotCount = 0;
    bool bBossesEnabled = false;
    // The host player's active quests (none in the Arena modes).
    std::vector<FortQuests::FQuest> Quests;

    FPlayerBootstrapSettings PlayerSettings;

    // Fortnite also uses the HUD countdown to start its bus. Keep its last second pending
    // in LateGame while the host finishes the countdown and opens the storm itself.
    float NativeWarmupEndTime(float WorldTime, float Elapsed, float Seconds) const
    {
        const float End = WorldTime - Elapsed + Seconds;
        return bLateGame ? std::max(End, WorldTime + 1.0f) : End;
    }
};

struct FTrackedPlayer
{
    FRemoteAddress ControllerAddress = InvalidRemoteAddress;
    FRemoteAddress ConnectionAddress = InvalidRemoteAddress;
    FRemoteAddress PawnAddress = InvalidRemoteAddress;
    // The same pawn, safe to resolve once its controller lost it (death unpossesses it).
    FWeakObjectPtrView PawnReference;
    FWeakObjectPtrView ControllerReference;
    FWeakObjectPtrView PlayerStateReference;
    FName ControllerName, PlayerStateName;
    FRemoteAddress PlayerStateAddress = InvalidRemoteAddress;
    std::string PlayerName;
    // The SaturnFN account, read once at join; empty for developer sessions.
    std::string AccountId;
    // Where the host last saw a guest's pawn, for the guest diagnostic.
    FVector LastLoggedLocation;
    bool bHasLoggedLocation = false;
    int32 TeamIndex = InvalidIndex;
    FortGameMembers::FPanelRegistration PanelRegistration;
    bool bInitialized = false;
    bool bEliminated = false;
    bool bMatchResultSent = false;
    // Spawned before any player start had streamed in.
    bool bAwaitingStart = false;
    // Where the warmup spawned the player: its teammates spawn beside it.
    FVector SpawnLocation;
    bool bHasSpawnLocation = false;
    uint64 SpawnTimeMilliseconds = 0;
    // ClientRestart resends to a guest whose game had not acknowledged its pawn.
    int32 PossessionRetries = 0;
    // LateGame guests equip their pickaxe after acknowledging the warmup pawn.
    uint64 NextWarmupPickaxeAttempt = 0;
    uint64 NextHitMeshCheck = 0;
    // The LateGame storm start took the warmup pawn away and the drop has not reached this player yet: having no pawn is
    // no death, and no other check reads its pawn until the drop gives it one.
    FortQuests::FLanding Landing;
    FortQuests::FFeatWindow FeatWindow;
    float NextFeatRead = 0;
    int32 FeatCursor = 0;
    std::map<std::string, int32> FeatCounts, FeatBaseline, FeatKills;
    std::vector<FortQuests::FObjectiveUpdate> FeatUpdates;
    bool bAwaitingLateGameDrop = false;
    FFortSpectatorRefresh SpectatorRefresh;
    FRemoteAddress ReplayWeapon = 0;
    float ReplayFireTime = 0;
    bool bReplayEliminated = false;
    FFortInventory::FEquippedAmmoSample EquippedAmmo;
    // The battle bus the player sits in, and where it was on the last tick.
    FRemoteAddress AircraftAddress = InvalidRemoteAddress;
    FRemoteAddress AircraftComponentAddress = InvalidRemoteAddress;
    FVector AircraftLocation;
    bool bAircraftJumpRequested = false;
    FRotator AircraftJumpRotation;
    uint64 JoinTimeMilliseconds = 0;
};

struct FAthenaMatchRewards
{
    int32 Kills = 0;
    bool bVictory = false;
    // The in-match XP the local player's HUD showed (FFortXPEvents).
    int32 Xp = 0;
};

class FFortAthenaMatch
{
public:
    bool Initialize(FEngineRuntime& InEngineRuntime, FNetworkHooks& InNetworkHooks, const FAthenaMatchSettings& InSettings);

    void Shutdown(bool bKeepWorldHooks = false);

    bool TravelToAthena();

    bool PrepareMatch();
    // The warmup island is streamed in (what PrepareMatch waits for first): a preloading server reports it is ready.
    bool PrepareWarmupIsland();
    void PreloadWorldHooks(const UWorld& World);
    // The loaded world's own match state (empty without a game mode): a preloaded server watches it never starts alone.
    std::string GetNativeMatchState() const;

    void Tick();

    // Work spread over the frames between two ticks (FGameServerHost::OnGameThreadFrame): the LateGame drop's pawns, then
    // their planned loadouts, and a dedicated server's starting loadouts after a join.
    bool HasFrameWork() const { return bLateGameDropping || !PendingLoadouts.empty() || PlayerUpkeep.Pending(); }
    void TickFrameWork();

    EAthenaGamePhase GetGamePhase() const;

    const FAthenaMatchRewards& GetLocalPlayerRewards() const { return LocalPlayerRewards; }

    // A sampled frame of the match host's view, for player reports.
    std::optional<std::string> TakeReplayFrame();

    // What the anti-cheat found since the last call, for the lobby events (FGameServerHost::ReportAntiCheat).
    std::vector<FAntiCheatReport> TakeAntiCheatReports() { return AntiCheat.TakeReports(); }

    // The host player's quest counts per objective when they changed, for the lobby events (FGameServerHost::ReportQuests).
    auto TakeFeats() { return std::exchange(FeatReports, {}); }
    std::vector<std::string> TakeLandings() { return std::exchange(LandedAccounts, {}); }
    std::optional<std::string> TakeQuestReport() { return Quests.TakeReport(); }

    // The final table of a LateGame Arena match, once, for the lobby events.
    // The match's players changed on the VPS before the bus left. False once it is too late.
    bool UpdateLateGameRoster(const FAthenaMatchSettings& Updated, bool bClosed);
    // True once, when the VPS must stop adding players (FBoarding).
    bool TakeBoardingRequest() { return std::exchange(bBoardingRequested, false); }
    std::optional<std::string> TakeLateGameReport() { return Settings.bLateGame ? LateGame.TakeReport(CurrentPhase == EAthenaGamePhase::EndGame) : std::nullopt; }

    int32 GetConnectedPlayerCount() const;

    int32 GetAlivePlayerCount() const;

    int32 GetConnectedHumanCount() const;

    int32 GetAliveBotCount() const;

    const FFortAIDirector& GetAIDirector() const;

    const FAthenaMatchSettings& GetSettings() const;

    void SetSettings(const FAthenaMatchSettings& InSettings);

    bool HasMatchStarted() const;

    bool HasMatchEnded() const;

    std::vector<FTrackedPlayer> GetTrackedPlayers() const;

    // Once the match has ended, sends every player still connected back to the front end (as the listen host does for its
    // own player). Returns how many were asked to leave.
    int32 ReturnRemainingPlayersToLobby() const;

    void ForceStartMatch();

    void ForceEndMatch();

private:
    // The listen host's own player controller, or none on a dedicated server, whose
    // spectator controller must never be treated as a participant.
    FObjectHandle HostController() const;
    void KeepDedicatedSpectatorSafe();
    void RefreshDedicatedPlayers();

    void ScanForNewConnections();

    // Free building belongs only to a normal BR session with one human and bots.
    void RefreshSoloBotMaterials();
    void ApplySoloBotMaterials(bool bEnabled);

    void InitializeJoiningPlayer(const AFortPlayerControllerAthena& Controller, FRemoteAddress ConnectionAddress);

    // Tells an arena player's client which ranked event it entered (FortArena::NotifyMatchEntered).
    void NotifyCompetitiveEvent(const AFortPlayerControllerAthena& Controller);

    // Whether a guest's game has loaded long enough for its pawn (see GuestLoading).
    bool IsGuestReadyToSpawn(const AFortPlayerControllerAthena& Controller);

    void RefreshPlayerPawns(bool bWatchDeaths);

    void MoveWaitingPlayersToStarts();

    void HandleAircraftExits();

    void InstallAircraftJumpHook(const FObjectHandle& Component);

    void ReturnLocalPlayerToLobby();

    void AddToNativeAlivePlayers(const AFortPlayerControllerAthena& Controller) const;

    void RemoveFromNativeAlivePlayers(const AFortPlayerControllerAthena& Controller) const;

    void RefreshSpectatingPlayers();


    mutable FWeakObjectPtrView DeathReportType{};
    FObjectHandle GetReportedKiller(const FObjectHandle& Controller) const;
    void TrackPawn(FTrackedPlayer& Player, const FObjectHandle& Pawn) const;
    // The pawn the player last controlled while it still exists, possessed or not.
    FObjectHandle GetTrackedPawn(const FTrackedPlayer& Player) const;

    void RemoveStalePlayers();

    int32 CountPlayersStillLoading() const;
    // Expected players with no pawn yet: connected guests still loading, and LateGame's seated players not connected (1 min).
    int32 CountPlayersStillJoining(float WarmupElapsedSeconds) const;

    void UpdateWarmupPhase(float CurrentTime);
    // The HUD's countdown and the game mode's own: `Seconds` from now.
    void SetWarmupCountdown(float Elapsed, float Seconds);
    void GrantWarmupLoadout(const AFortPlayerControllerAthena& Controller, FTrackedPlayer& Player);
    // LateGame warmup: free building and full material stacks until the drop.
    static constexpr int32 LateGameWarmupMaterials = 999;
    void GrantLateGameWarmupMaterials(const AFortPlayerControllerAthena& Controller);
    void SetBuildFree(const AFortPlayerControllerAthena& Controller, bool bEnabled);
    void EquipWarmupPickaxes();

    // Applies the plan to everyone: the storm in the tick that starts the match, then the drop over the following frames
    // (ContinueLateGameDrop), then the inventories.
    void StartLateGameDrop();
    // Drops at least one queued player, then more while the frame's budget lasts. After the last one: the safe zones.
    void ContinueLateGameDrop(uint64 BudgetMilliseconds);
    void DropLateGamePlayer(FTrackedPlayer& Player, const AFortPlayerControllerAthena& Controller);
    void FinishLateGameDrop(bool bCompleted);
    // The tracked player a queued entry was made for, while it is still connected, initialized and alive.
    FTrackedPlayer* FindQueuedPlayer(FRemoteAddress ControllerAddress, const std::string& AccountId);
    void TickLateGame();
    bool CanStartWithHumans(int32 Humans) const;

    void UpdateAircraftPhase(float CurrentTime);

    void TickBotAircraft(bool bFlightOver);

    void KeepWeaponScopesToOwner(const UWorld& World);
    // Every few seconds, how the host simulates each guest's pawn: place, movement, outfit, visibility.
    void LogGuestStates();

    void TickAntiCheat(const UWorld& World);
    void TickLagCompensation();

    void UpdateSafeZonePhase(float CurrentTime);

    // The VPS's Battle Royale plan: seeds at preparation, the bus line once the game spawned its bus, each storm centre as the
    // game's storm reaches its phase. Each piece leaves the game's own behaviour in place when it cannot be applied.
    void SeedFromBattleRoyalePlan();
    void ApplyBattleRoyaleBusPlan();
    void TickBattleRoyaleStorm();

    void UpdateEndGamePhase(float CurrentTime);

    void UpdateEliminationState();

#if FORT_PLATFORM_MAC
    void InstallRebootVanHook();
    void DropRebootCard(const AFortPlayerControllerAthena& Controller, const FObjectHandle& VictimPawn);
    void CompleteReboots();
    bool RebootPlayer(FTrackedPlayer& Player, const AFortPlayerControllerAthena& Controller, const FObjectHandle& Van, const FVector& Location);

    struct FPendingReboot
    {
        FWeakObjectPtrView Van;
        uint8 Team;
    };
    std::vector<FPendingReboot> PendingReboots;
    int32 RebootVanChannel = InvalidIndex;
#endif

    void ReportArenaPlacementPoints();

    void RecordKillReward(const FObjectHandle& CreditedKiller);

    void TickXPEvents();
    // Counts an event of the host player for its quests and shows the quests it completes.
    void RecordQuestEvent(const FObjectHandle& Controller, const FortQuests::FEvent& Event);

    void TransitionToPhase(EAthenaGamePhase Phase, float CurrentTime);

    void DropPlayerFromAircraft(const AFortPlayerControllerAthena& Controller, float CurrentTime) const;

    void AnnounceVictory(int32 WinningTeam, bool bGrantRewards);

    float GetMatchTimeSeconds() const;

    AFortGameModeAthena GetGameMode() const;

    AFortGameStateAthena GetGameState() const;

    FEngineRuntime* EngineRuntime = nullptr;
    FNetworkHooks* NetworkHooks = nullptr;

    FAthenaMatchSettings Settings;
    FFortPlayerBootstrap PlayerBootstrap;
    FFortTeamRoster TeamRoster;
    FFortGameMembers GameMembers;
    // When the squad panel's list goes out again (FFortGameMembers::Republish): a few seconds after the last join.
    uint64 GameMembersRepublishAt = 0;
    FFortSafeZoneDirector SafeZoneDirector;
    FFortSafeZoneTiming SafeZoneTiming;
    FFortAircraftDirector AircraftDirector;
    FFortHarvesting Harvesting;
    FFortServerGameplay ServerGameplay;
    FFortSoloBotMaterials SoloBotMaterials;
    FFortLocalVehicleHUD LocalVehicleHUD;
    FFortLocalInputStack LocalInputStack;
    FFortLocalMinimap LocalMinimap;
    FFortMapDiscovery MapDiscovery;
    FFortLoadedLevelTracker LoadedLevels;
    enum class EWorldHookScan { None, Harvest, Loot, FloorLoot };
    EWorldHookScan WorldHookScan = EWorldHookScan::None;
    FFortMapPopulation MapPopulation;
    FFortSupplyDrops SupplyDrops;
    FFortKillFeed KillFeed;
    FFortXPEvents XPEvents;
    FortQuests::FProgress Quests;
    // The host player's quest list and objective updates in its HUD.
    FFortQuestHud QuestHud;
    // Quests completed since the last TickXPEvents (definition path, XP), shown there.
    std::vector<std::pair<std::string, int32>> CompletedQuests;
    FAthenaMatchRewards LocalPlayerRewards;
    FFortPawnDeaths PawnDeaths;
    FFortAntiCheat AntiCheat;
    FFortLagCompensation LagCompensation;
    std::map<FRemoteAddress, int32> AircraftJumpHooks;
    FFortAIDirector AIDirector;
    FortArena::FAISpawnBlocker ArenaAISpawnBlocker;
    FFortLateGame LateGame;
    FortLateGame::FBoarding Boarding;
    bool bBoardingRequested = false;
    // Accounts that reached this match (one that left is not awaited again), when each later one was seated, and the last change.
    std::map<std::string, std::map<std::string, int32>> FeatReports;
    std::vector<std::string> LandedAccounts;
    std::set<std::string> SeenAccounts;
    std::map<std::string, float> SeatedAt;
    float LastRosterChangeTime = 0.0f;
    bool bLateGameDropped = false;
    // The players the storm start took out of their warmup pawns, in drop order, while the drop goes on.
    struct FPendingDrop
    {
        FRemoteAddress ControllerAddress = InvalidRemoteAddress;
        std::string AccountId;
    };
    std::deque<FPendingDrop> PendingDrops;
    bool bLateGameDropping = false;
    // For the drop's summary line: when it started, how many frames and players it took, and its longest frame.
    uint64 LateGameDropStartTimestamp = 0;
    int32 LateGameDropFrames = 0;
    int32 LateGameDroppedPlayers = 0;
    uint64 LateGameDropLongestFrame = 0;
    enum class EPendingLoadout : uint8 { Starting, LateGame };
    struct FPendingLoadout
    {
        FRemoteAddress ControllerAddress = InvalidRemoteAddress;
        std::string AccountId;
        EPendingLoadout Kind = EPendingLoadout::Starting;
    };
    std::deque<FPendingLoadout> PendingLoadouts;
    // At least one, then more while the frame's budget lasts. A player who left or was eliminated meanwhile is skipped.
    void GrantPendingLoadouts(uint64 BudgetMilliseconds);
    // The storm phase whose planned centre was last applied, as the game mode and indicator described it.
    int32 PlannedStormModePhase = InvalidIndex;
    float PlannedStormNextRadius = -1.0f;
    uint64 NextPlannedStormCheck = 0;
    bool bLoggedStormLocations = false;
    FortBattleRoyale::FPoint PlannedStormCenter;
    bool bPlannedStormCenterApplied = false;

    std::map<FRemoteAddress, FTrackedPlayer> TrackedPlayers;
    FFortPlayerUpkeep PlayerUpkeep;
    // Guests whose pawn waits for their game to load, by controller: when the host
    // first saw them, and when their game reported the world loaded (0 until then).
    struct FGuestLoading { uint64 FirstSeenMilliseconds = 0; uint64 LoadedMilliseconds = 0; };
    std::map<FRemoteAddress, FGuestLoading> GuestLoading;
    // Ranged weapons whose scope visibility already suits their owner: object index by address.
    std::unordered_map<FRemoteAddress, int32> SettledWeaponScopes;

    EAthenaGamePhase CurrentPhase = EAthenaGamePhase::None;
    float PhaseStartTime = 0.0f;
    float LastHumanWaitLogTime = -100.0f;
    uint64 MatchStartTimestamp = 0;
    uint64 LastStartSearchTimestamp = 0;
    uint64 LastMapRenderingTimestamp = 0;
    // The once-a-second upkeep runs one quarter per frame, 250 ms apart, so no single frame carries it all (33.3 ms budget).
    int32 PeriodicStep = 0;
    // A dedicated server syncs equipped ammunition ten times a second rather than every frame.
    uint64 LastAmmoSyncTimestamp = 0;
    uint64 LastDedicatedUIRemoval = 0;
    bool bLoggedDedicatedUIRemoval = false;
    uint64 LastGuestLogTimestamp = 0;
    uint64 LastArenaAIPollTimestamp = 0;
    uint64 SpectatorRosterRevision = 0;
    uint64 ReplayStart = 0, NextReplayFrame = 0;
    int32 ArenaStartingHumans = 0;
    uint8 ArenaPlacementMask = 0;
    int32 LastPlayersLeft = InvalidIndex;
    int32 LastTotalPlayers = InvalidIndex;
    // What TickXPEvents last saw: the storm's circle and the players left.
    int32 LastXPStormPhase = 0;
    int32 LastXPPlayersLeft = InvalidIndex;
    bool bMapRenderingComplete = false;
    bool bHLODTransitionsComplete = false;
    bool bPlayerBotsQueued = false;
    bool bBotsBoarded = false;

    bool bInitialized = false;
    bool bMatchPrepared = false;
    bool bMatchStarted = false;
    bool bMatchEnded = false;
    bool bForceStartRequested = false;
    bool bWarmupCountdownStarted = false;
    bool bHadOpponents = false;
    bool bReturnToLobbyRequested = false;
    uint64 LocalPlayerLeftTimestamp = 0;
    int32 WinningTeam = InvalidIndex;
};

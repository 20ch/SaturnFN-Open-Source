#include "FortniteGame/Public/Athena/FortAthenaMatch.h"
#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "FortniteGame/Public/Gameplay/FortMapRendering.h"
#include "FortniteGame/Public/Gameplay/FortGuestSmoothing.h"
#include "FortniteGame/Public/Gameplay/FortHitCollision.h"
#include "FortniteGame/Public/Gameplay/FortWeaponVisuals.h"

#include "FortniteGame/Public/AI/FortAIWorldQuery.h"
#include "FortniteGame/Public/Gameplay/FortSessionAdmission.h"
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <set>
#include <utility>
#include "FortniteGame/Public/Gameplay/FortArena.h"

namespace
{
    // Leaves the game's own leave flow a chance to travel before forcing it.
    constexpr uint64 ReturnToLobbyDelayMilliseconds = 3000;

#if FORT_PLATFORM_MAC
    // Mac 13.40: the van schedules an empty native callback on interaction.
    constexpr uint32 RebootVanTimerRVA = 0x2c89a10;
    constexpr uint32 FinishVanInteractionRVA = 0x2c89940;
    constexpr uint32 RemoveRebootCardRVA = 0x2b82340;
    constexpr uint32 SetRebootInProgressRVA = 0x2b824b0;

    bool HasRebootCard(const FUnrealRuntime& Runtime, const FScriptArrayView& Cards, FRemoteAddress UniqueId)
    {
        const auto& Memory = Runtime.GetMemory();
        const auto Id = UniqueId ? Memory.ReadPointer(UniqueId + FortGameMembers::UniqueIdObject) : 0;
        if (!Id) return false;
        auto& Bridge = Runtime.GetBridge();
        for (int32 Index = 0; Index < Cards.ArrayNum; ++Index)
        {
            const auto CardId = Memory.ReadPointer(Cards.Data + Index * FortGameMembers::UniqueIdSize + FortGameMembers::UniqueIdObject);
            if (!CardId) continue;
            if (CardId == Id) return true;
            // The local player's online ID may be a different instance. Use the
            // same FUniqueNetId equality as the native van and card removal.
            const auto Equals = Memory.ReadPointer(Memory.ReadPointer(CardId));
            if (Memory.IsExecutable(Equals) && (Bridge.CallFunction(Equals, {CardId, Id}) & 0xff)) return true;
        }
        return false;
    }

    struct FBox2DView
    {
        FVector2D Min;
        FVector2D Max;
        uint8 bIsValid = 0;
        uint8 Padding[3] = {};
    };
    static_assert(sizeof(FBox2DView) == 20);

    // InitializeFlightPath projects the bus path onto MapInfo.AircraftDropVolume when
    // it is set, with no fallback; on this client that projection fails and no bus can
    // be spawned. Without the volume, the game uses the map's AircraftDropZone box.
    void UseAircraftDropZoneBox(const UWorld& World, const AFortGameStateAthena& GameState)
    {
        // The game state only references the map info after the match starts, which
        // is also when the flight path is built; the actor itself is placed in the map.
        FObjectHandle MapInfo = GameState.GetMapInfo();
        if (!MapInfo)
        {
            const std::vector<FObjectHandle> Placed = World.GetAllActorsOfClass(World.GetObject().GetRuntime().FindClass("FortAthenaMapInfo"));
            MapInfo = Placed.empty() ? FObjectHandle() : Placed.front();
        }

        if (!MapInfo)
        {
            UE_LOG_WARNING("Aircraft", "No Athena map info is placed in this world");
            return;
        }

        const FObjectHandle Volume = MapInfo.GetObjectProperty("AircraftDropVolume");
        if (!Volume)
        {
            return;
        }

        const FBox2DView DropZone = MapInfo.GetProperty<FBox2DView>("AircraftDropZone");
        if (!DropZone.bIsValid || DropZone.Min.X >= DropZone.Max.X || DropZone.Min.Y >= DropZone.Max.Y)
        {
            UE_LOG_WARNING("Aircraft", "The map has no valid AircraftDropZone box; keeping " + Volume.GetName());
            return;
        }

        MapInfo.SetObjectProperty("AircraftDropVolume", FObjectHandle());
        UE_LOG_DISPLAY("Aircraft", "Bus drop zone uses the map box (" + std::to_string(static_cast<int32>(DropZone.Min.X)) + "," +
            std::to_string(static_cast<int32>(DropZone.Min.Y)) + ")-(" + std::to_string(static_cast<int32>(DropZone.Max.X)) + "," +
            std::to_string(static_cast<int32>(DropZone.Max.Y)) + ") instead of " + Volume.GetName());
    }
#endif

    // The match tick runs while the client's game thread waits on the blocking
    // TickFlush hook. Name the sections of any tick long enough to be a hitch.
    class FTickSectionTimer
    {
    public:
        static constexpr uint64 ReportThresholdMilliseconds = 30;

        explicit FTickSectionTimer(const char* InSubject = "Tick held the game thread") : Subject(InSubject) {}

        void Mark(const char* Section)
        {
            const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
            if (Now > Last) Sections.emplace_back(Section, Now - Last);
            Last = Now;
        }

        void Report(bool bRecordSample = true) const
        {
            if (bRecordSample)
            {
                static std::vector<uint64> Samples;
                static uint64 LastReport = Start;
                Samples.push_back(Last - Start);
                if (Last - LastReport >= 30000)
                {
                    std::sort(Samples.begin(), Samples.end());
                    uint64 Total = 0;
                    for (const uint64 Duration : Samples) Total += Duration;
                    UE_LOG_DISPLAY("Perf", "Host ticks: mean=" + std::to_string(static_cast<double>(Total) / Samples.size()) +
                        " ms, p95=" + std::to_string(Samples[(Samples.size() - 1) * 95 / 100]) + " ms, max=" +
                        std::to_string(Samples.back()) + " ms (" + std::to_string(Samples.size()) + " ticks, " +
                        std::to_string(Samples.size() * 1000 / std::max<uint64>(1, Last - LastReport)) + " host ticks/s)");
                    Samples.clear();
                    LastReport = Last;
                }
            }
            if (Last - Start < ReportThresholdMilliseconds) return;
            std::string Text = std::string(Subject) + " " + std::to_string(Last - Start) + " ms:";
            for (const auto& [Section, Duration] : Sections) Text += " " + std::string(Section) + "=" + std::to_string(Duration);
            UE_LOG_WARNING("Perf", Text);
        }

    private:
        const char* Subject;
        uint64 Start = FPlatformMisc::GetTimeMilliseconds();
        uint64 Last = Start;
        std::vector<std::pair<const char*, uint64>> Sections;
    };

    // A LateGame player's drop costs the game thread about 15 to 22 ms on the Linux server (new pawn, bus exit, glider), and
    // a frame there has 33 ms. One player per frame keeps the frame rate; cheaper drops fit several.
    constexpr uint64 LateGameDropBudgetMilliseconds = 15;
}

bool FFortAthenaMatch::Initialize(FEngineRuntime& InEngineRuntime, FNetworkHooks& InNetworkHooks, const FAthenaMatchSettings& InSettings)
{
    EngineRuntime = &InEngineRuntime;
    NetworkHooks = &InNetworkHooks;
    Settings = InSettings;
#if !SATURN_PLAYER_ENGINE
    Settings.bLateGame = Settings.bLateGame || FortLateGame::IsLateGamePlaylist(Settings.PlaylistPath);
#endif
    Settings.bArena = Settings.bArena || FortArena::IsArenaPlaylist(Settings.PlaylistPath) || Settings.bLateGame;
    if (Settings.bArena)
    {
        Settings.TeamSize = Settings.bLateGame ? Settings.LateGamePlan.TeamSize : 1;
        const int32 MinimumHumans = Settings.bLateGame ? Settings.LateGamePlan.MinHumans : FortArena::MinimumHumans;
        Settings.MinimumPlayersToStart = MinimumHumans;
        Settings.ExpectedHumanPlayers = std::max(Settings.ExpectedHumanPlayers, MinimumHumans);
        Settings.bPlayerBotsEnabled = false;
        Settings.PlayerBotCount = 0;
        Settings.bBossesEnabled = false;
        Settings.PlayerSettings.BotCosmeticPaths.clear();
    }

    if (Settings.bArena) ArenaAISpawnBlocker.Initialize(InEngineRuntime);
    if (Settings.bLateGame)
    {
        LateGame.Initialize(InEngineRuntime, Settings.LateGamePlan);
        Boarding.Reset(Settings.bRosterUpdates);
        std::map<std::string, int32> Teams;
        for (const auto& [Account, Player] : Settings.LateGamePlan.Players) Teams[Account] = Player.Team;
        TeamRoster.SetPlannedTeams(Teams);
    }
    PlayerBootstrap.Initialize(InEngineRuntime, Settings.PlayerSettings);
    Harvesting.Initialize(InEngineRuntime);
    ServerGameplay.Initialize(InEngineRuntime, Settings.PlayerSettings.BackpackSize);
    LagCompensation.Initialize(InEngineRuntime, Settings.LagCompensationMode, Settings.bDedicated);
    ServerGameplay.SetLagCompensation(&LagCompensation);
    SafeZoneTiming.Initialize(InEngineRuntime);
    AIDirector.Initialize(InEngineRuntime, Settings.PlayerSettings);
    AIDirector.SetSmallTeamBR(!Settings.bArena &&
        (Settings.PlaylistPath.find("Playlist_DefaultSolo") != std::string::npos ||
         Settings.PlaylistPath.find("Playlist_DefaultDuo") != std::string::npos));
    AIDirector.SetLoot(&ServerGameplay.GetLoot());
    AIDirector.SetHarvesting(&Harvesting);
    AIDirector.SetGadgetEffects(&ServerGameplay.GetGadgetEffects());
    AIDirector.SetSpawnLocationProvider([this]() { return PlayerBootstrap.ChooseWarmupSpawnLocation(); });
    SeedFromBattleRoyalePlan();
    const bool bUseNativeSoloTeams = FORT_PLATFORM_MAC && Settings.bLateGame && Settings.TeamSize == 1;
    TeamRoster.Initialize(Settings.TeamSize, std::max(Settings.MaxPlayers / std::max(Settings.TeamSize, 1), 1), Settings.bUseGameSessions, bUseNativeSoloTeams);
    GameMembers.Initialize(InEngineRuntime);
    AntiCheat.Initialize(InEngineRuntime);
    AntiCheat.SetMovementSampleInterval(Settings.bDedicated ? 250 : 100);
    AntiCheat.Reset();
    XPEvents.Initialize(InEngineRuntime);
    Quests.Reset(Settings.Quests);
    QuestHud.Reset();
    if (!Settings.Quests.empty()) UE_LOG_DISPLAY("Quests", std::to_string(Settings.Quests.size()) + " quests of the host player are counted in this match");
    Harvesting.SetResourcesGranted([this](const FObjectHandle& Controller, int32 Type, int32 Count) {
        static constexpr const char* Resources[] = {"wood", "stone", "metal"};
        if (Type < 0 || Type > 2) return;
        FortQuests::FEvent Event;
        Event.Stat = FortQuests::EStat::Harvest;
        Event.Amount = Count;
        Event.Resource = Resources[Type];
        RecordQuestEvent(Controller, Event);
    });

    bInitialized = true;
    return true;
}

void FFortAthenaMatch::Shutdown(bool bKeepWorldHooks)
{
    if (!bInitialized) return;
    LocalVehicleHUD.Reset();
    LocalInputStack.Reset();
    LocalMinimap.Reset();
    MapDiscovery.Reset();
    KillFeed.Reset();
    XPEvents.Reset();
    FeatReports.clear();
    LandedAccounts.clear();
    Quests.Reset({});
    CompletedQuests.clear();
    QuestHud.Reset();
    Harvesting.SetResourcesGranted(nullptr);
    LocalPlayerRewards = {};
    PawnDeaths.Reset();
    if (!bKeepWorldHooks) LoadedLevels.Reset();
    WorldHookScan = EWorldHookScan::None;
    MapPopulation.Reset();
    SupplyDrops.Reset();
    ApplySoloBotMaterials(false);
    SoloBotMaterials.Reset();
    if (!bKeepWorldHooks) Harvesting.Shutdown();
    ServerGameplay.Shutdown(bKeepWorldHooks);
    SafeZoneTiming.Shutdown();
#if FORT_PLATFORM_MAC
    if (EngineRuntime && RebootVanChannel != InvalidIndex)
        EngineRuntime->GetUnrealRuntime().GetBridge().RemoveHook(RebootVanChannel);
    RebootVanChannel = InvalidIndex;
    PendingReboots.clear();
#endif
    if (EngineRuntime != nullptr)
    {
        for (const auto& [Slot, Channel] : AircraftJumpHooks)
        {
            EngineRuntime->GetUnrealRuntime().GetBridge().RemoveHook(Channel);
        }
    }
    AircraftJumpHooks.clear();
    TrackedPlayers.clear();
    DeathReportType = {};
    GameMembersRepublishAt = 0;
    TeamRoster.Reset();
    ArenaAISpawnBlocker.Reset();
    AIDirector.Reset();
    SafeZoneDirector.Reset();
#if !SATURN_PLAYER_ENGINE
    LateGame.Reset();
#endif
    Boarding.Reset(false);
    bBoardingRequested = false;
    SeenAccounts.clear();
    SeatedAt.clear();
    LastRosterChangeTime = 0.0f;
    bLateGameDropped = false;
    bLateGameDropping = false;
    PendingDrops.clear();
    PendingLoadouts.clear();
    AircraftDirector.Reset();

    bInitialized = false;
    bMatchPrepared = false;
    bMatchStarted = false;
    bMatchEnded = false;
    bForceStartRequested = false;
    bWarmupCountdownStarted = false;
    bHadOpponents = false;
    bReturnToLobbyRequested = false;
    LocalPlayerLeftTimestamp = 0;
    LastMapRenderingTimestamp = 0;
    LastArenaAIPollTimestamp = 0;
    LastAmmoSyncTimestamp = 0;
    LastDedicatedUIRemoval = 0;
    bLoggedDedicatedUIRemoval = false;
    PeriodicStep = 0;
    PlayerUpkeep = {};
    SpectatorRosterRevision = 0;
    ReplayStart = NextReplayFrame = 0;
    LastPlayersLeft = LastTotalPlayers = InvalidIndex;
    LastXPStormPhase = 0;
    PlannedStormModePhase = InvalidIndex;
    PlannedStormNextRadius = -1.0f;
    NextPlannedStormCheck = 0;
    bLoggedStormLocations = false;
    bPlannedStormCenterApplied = false;
    LastXPPlayersLeft = InvalidIndex;
    ArenaStartingHumans = 0;
    ArenaPlacementMask = 0;
    bMapRenderingComplete = bHLODTransitionsComplete = false;
    bPlayerBotsQueued = false;
    bBotsBoarded = false;
    SettledWeaponScopes.clear();
    CurrentPhase = EAthenaGamePhase::None;
}

const FAthenaMatchSettings& FFortAthenaMatch::GetSettings() const
{
    return Settings;
}

void FFortAthenaMatch::SetSettings(const FAthenaMatchSettings& InSettings)
{
    Settings = InSettings;
#if !SATURN_PLAYER_ENGINE
    Settings.bLateGame = Settings.bLateGame || FortLateGame::IsLateGamePlaylist(Settings.PlaylistPath);
#endif
    Settings.bArena = Settings.bArena || FortArena::IsArenaPlaylist(Settings.PlaylistPath) || Settings.bLateGame;
    if (Settings.bArena)
    {
        Settings.TeamSize = Settings.bLateGame ? Settings.LateGamePlan.TeamSize : 1;
        const int32 MinimumHumans = Settings.bLateGame ? Settings.LateGamePlan.MinHumans : FortArena::MinimumHumans;
        Settings.MinimumPlayersToStart = MinimumHumans;
        Settings.ExpectedHumanPlayers = std::max(Settings.ExpectedHumanPlayers, MinimumHumans);
        Settings.bPlayerBotsEnabled = false;
        Settings.PlayerBotCount = 0;
        Settings.bBossesEnabled = false;
        Settings.PlayerSettings.BotCosmeticPaths.clear();
    }
    PlayerBootstrap.SetSettings(Settings.PlayerSettings);
}

EAthenaGamePhase FFortAthenaMatch::GetGamePhase() const
{
    return CurrentPhase;
}

bool FFortAthenaMatch::HasMatchStarted() const
{
    return bMatchStarted;
}

bool FFortAthenaMatch::HasMatchEnded() const
{
    return bMatchEnded;
}

int32 FFortAthenaMatch::GetConnectedPlayerCount() const
{
    return static_cast<int32>(TrackedPlayers.size());
}

// A dedicated server's own player only watches: whatever pawn its spectator controller holds can never be damaged, so
// neither the storm nor a stray shot can eliminate the server or count it among the players.
void FFortAthenaMatch::KeepDedicatedSpectatorSafe()
{
    if (!EngineRuntime) return;
    const auto Controller = EngineRuntime->GetLocalPlayer().GetObjectProperty("PlayerController");
    const auto Pawn = Controller.GetObjectProperty("Pawn");
    if (Pawn && Pawn.HasProperty("bCanBeDamaged") && Pawn.GetBoolProperty("bCanBeDamaged"))
    {
        Pawn.SetBoolProperty("bCanBeDamaged", false);
        UE_LOG_DISPLAY("Match", "The dedicated server's own pawn can no longer be damaged");
    }
    // Nobody looks at a dedicated server: its spectator's interface (the HUD, the map, the menus) still ticked and laid out
    // every frame, 2.3 to 2.7 ms on average and up to 220 ms in a fight. Remove it, and again if the game builds it anew.
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (std::getenv("SATURN_KEEP_SERVER_UI") || Now - LastDedicatedUIRemoval < 10000) return;
    LastDedicatedUIRemoval = Now;
    const auto World = EngineRuntime->GetWorld();
    const auto Library = EngineRuntime->GetUnrealRuntime().GetClassDefaultObject("WidgetLayoutLibrary");
    FRemoteAddress WorldContext = World ? World.GetObject().GetAddress() : 0;
    if (!Library || !WorldContext) return;
    const bool bRemoved = Library.InvokeFunction("RemoveAllWidgets", &WorldContext, sizeof(WorldContext));
    if (!bLoggedDedicatedUIRemoval)
    {
        bLoggedDedicatedUIRemoval = true;
        if (bRemoved) UE_LOG_DISPLAY("Match", "The dedicated server's interface is removed (nobody watches it)");
        else UE_LOG_WARNING("Match", "The dedicated server's interface could not be removed");
    }
}

FObjectHandle FFortAthenaMatch::HostController() const
{
    if (!EngineRuntime || Settings.bDedicated) return {};
    return EngineRuntime->GetLocalPlayer().GetObjectProperty("PlayerController");
}

int32 FFortAthenaMatch::GetConnectedHumanCount() const
{
    if (!EngineRuntime) return 0;
    const auto LocalController = HostController();
    const auto Driver = EngineRuntime->GetWorld().GetNetDriver();
    std::map<FRemoteAddress, FRemoteAddress> LiveConnections;
    if (!Driver || Driver.GetClientConnectionCount() < 0 || Driver.GetClientConnectionCount() > 100) return 0;
    for (int32 Index = 0; Index < Driver.GetClientConnectionCount(); ++Index)
        if (const auto Connection = Driver.GetClientConnection(Index)) LiveConnections.emplace(Connection.GetAddress(), Connection.GetPlayerController().GetAddress());
    std::vector<FortArena::FHumanConnection> Players;
    for (const auto& [Address, Player] : TrackedPlayers)
    {
        const auto Controller = EngineRuntime->GetUnrealRuntime().MakeHandle(Address);
        const auto State = Controller.GetObjectProperty("PlayerState");
        const auto& Runtime = EngineRuntime->GetUnrealRuntime();
        // Some new UObjects have no weak serial until the engine first creates
        // a weak pointer to them. Keep the spawn's unique FName/address as the
        // fallback, rather than rejecting an otherwise valid new human forever.
        const auto SameName = [](FName Left, FName Right) { return Left.ComparisonIndex == Right.ComparisonIndex && Left.Number == Right.Number; };
        const bool SameController = Player.ControllerReference.ObjectIndex >= 0 ? Runtime.ResolveWeakObjectReference(Player.ControllerReference) == Controller
            : SameName(Player.ControllerName, Controller.GetFName());
        const bool SameState = Player.PlayerStateReference.ObjectIndex >= 0 ? Runtime.ResolveWeakObjectReference(Player.PlayerStateReference) == State
            : Player.PlayerStateAddress == State.GetAddress() && SameName(Player.PlayerStateName, State.GetFName());
        const bool Eligible = Player.bInitialized && !Player.bEliminated && Controller && State && !Controller.IsA("AIController") &&
            Controller.IsA("FortPlayerControllerAthena") && !Controller.GetBoolProperty("bIsDisconnecting") &&
            !Controller.GetBoolProperty("bActorIsBeingDestroyed") && !State.GetBoolProperty("bActorIsBeingDestroyed") &&
            !State.GetBoolProperty("bIsABot") && !State.GetBoolProperty("bOnlySpectator") &&
            SameController && SameState;
        const auto ConnectionController = LiveConnections.find(Player.ConnectionAddress);
        Players.push_back({Address, State.GetAddress(), Player.ConnectionAddress,
            ConnectionController == LiveConnections.end() ? 0 : ConnectionController->second, Controller == LocalController, Eligible});
    }
    return FortArena::CountConnectedHumans(Players);
}

int32 FFortAthenaMatch::GetAliveBotCount() const
{
    return AIDirector.GetAliveCount();
}

const FFortAIDirector& FFortAthenaMatch::GetAIDirector() const
{
    return AIDirector;
}

int32 FFortAthenaMatch::GetAlivePlayerCount() const
{
    int32 Alive = 0;

    for (const auto& Entry : TrackedPlayers)
    {
        if (!Entry.second.bEliminated)
        {
            ++Alive;
        }
    }

    return Alive;
}

std::vector<FTrackedPlayer> FFortAthenaMatch::GetTrackedPlayers() const
{
    std::vector<FTrackedPlayer> Players;
    Players.reserve(TrackedPlayers.size());

    for (const auto& Entry : TrackedPlayers)
    {
        Players.push_back(Entry.second);
    }

    return Players;
}

int32 FFortAthenaMatch::ReturnRemainingPlayersToLobby() const
{
    if (EngineRuntime == nullptr || !bMatchEnded) return 0;
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    const auto LocalController = HostController();
    int32 Returned = 0;
    for (const auto& [Address, Player] : TrackedPlayers)
    {
        // Only the controller this entry was tracked for: a freed address may hold another object by now.
        const auto Handle = Player.ControllerReference.ObjectIndex >= 0 ? Runtime.ResolveWeakObjectReference(Player.ControllerReference)
            : Runtime.MakeHandle(Address);
        if (!Handle || Handle.GetAddress() != Address || Handle == LocalController || !Handle.IsA("FortPlayerControllerAthena") ||
            Handle.IsA("AIController") || Handle.GetBoolProperty("bIsDisconnecting") || Handle.GetBoolProperty("bActorIsBeingDestroyed"))
            continue;
        if (AFortPlayerControllerAthena(Handle).ClientReturnToMainMenu()) ++Returned;
    }
    return Returned;
}

AFortGameModeAthena FFortAthenaMatch::GetGameMode() const
{
    if (EngineRuntime == nullptr)
    {
        return AFortGameModeAthena();
    }

    const UWorld World = EngineRuntime->GetWorld();
    if (!World)
    {
        return AFortGameModeAthena();
    }

    return AFortGameModeAthena(World.GetAuthorityGameMode());
}

AFortGameStateAthena FFortAthenaMatch::GetGameState() const
{
    if (EngineRuntime == nullptr)
    {
        return AFortGameStateAthena();
    }

    const UWorld World = EngineRuntime->GetWorld();
    if (!World)
    {
        return AFortGameStateAthena();
    }

    return AFortGameStateAthena(World.GetGameState());
}

float FFortAthenaMatch::GetMatchTimeSeconds() const
{
    if (MatchStartTimestamp == 0)
    {
        return 0.0f;
    }

    return static_cast<float>(FPlatformMisc::GetTimeMilliseconds() - MatchStartTimestamp) / 1000.0f;
}

bool FFortAthenaMatch::TravelToAthena()
{
    if (EngineRuntime == nullptr)
    {
        return false;
    }

    const FObjectHandle LocalPlayer = EngineRuntime->GetLocalPlayer(0);
    if (!LocalPlayer)
    {
        UE_LOG_ERROR("Match", "No local player is available to issue the level travel");
        return false;
    }

    const FObjectHandle LocalController = LocalPlayer.GetObjectProperty("PlayerController");
    if (!LocalController)
    {
        UE_LOG_ERROR("Match", "The local player has no player controller yet");
        return false;
    }

    std::string TravelUrl = Settings.MapName + "?listen";
    // The listen host's own player logs in with these options: a dedicated server only watches.
    if (Settings.bDedicated) TravelUrl += "?SpectatorOnly=1";
#if FORT_PLATFORM_MAC
    const auto Viewport = EngineRuntime->GetGameViewportClient();
    return Viewport && UWorld(Viewport).ExecuteConsoleCommand("open " + TravelUrl);
#else
    if (!Settings.GameModeClassPath.empty()) TravelUrl += "?game=" + Settings.GameModeClassPath;

    AFortPlayerControllerAthena Controller(LocalController);
    Controller.ClientTravelToMap(TravelUrl);

    UE_LOG_DISPLAY("Match", "Travelling to " + TravelUrl);
    return true;
#endif
}

bool FFortAthenaMatch::PrepareWarmupIsland()
{
#if FORT_PLATFORM_MAC
    return PlayerBootstrap.PrepareWarmupIsland();
#else
    return true;
#endif
}

void FFortAthenaMatch::PreloadWorldHooks(const UWorld& World)
{
    if (!Settings.bDedicated || !LoadedLevels.Refresh(World)) return;
    Harvesting.RefreshHooks(World, true);
    auto& Loot = ServerGameplay.GetLoot();
    Loot.RefreshHooks(World, true);
    Loot.DiscoverFloorSpawns(World);
}

std::string FFortAthenaMatch::GetNativeMatchState() const
{
    const AFortGameModeAthena GameMode = GetGameMode();
    return GameMode ? GameMode.GetMatchState() : std::string();
}

bool FFortAthenaMatch::PrepareMatch()
{
    if (EngineRuntime == nullptr || bMatchPrepared)
    {
        return bMatchPrepared;
    }

    AFortGameModeAthena GameMode = GetGameMode();
    AFortGameStateAthena GameState = GetGameState();

    if (!GameMode || !GameState)
    {
        return false;
    }
#if FORT_PLATFORM_MAC
    // The disabled lobby foundation is absent from the initial streamed world.
    // Wait for its real warmup starts before creating any player's pawn.
    if (!PlayerBootstrap.PrepareWarmupIsland()) return false;
#endif

    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();
    if (Settings.bArena && !ArenaAISpawnBlocker.Refresh())
    {
        UE_LOG_ERROR("Arena", "The reflected AI spawn entry point could not be blocked; refusing this arena");
        return false;
    }
    if (Settings.bArena && GameMode.GetMatchState() == FMatchStateNames::InProgress)
    {
        UE_LOG_ERROR("Arena", "Native match started before the human gate; refusing this arena world");
        return false;
    }
    const auto PawnClass = PlayerBootstrap.GetPlayerPawnClass();
    if (!PawnClass || !GameMode.GetObject().SetObjectProperty("DefaultPawnClass", PawnClass)) {
        UE_LOG_ERROR("Match", "The Athena default pawn class could not be configured");
        return false;
    }

#if FORT_PLATFORM_MAC
    AFortPlaylistAthena Playlist(Runtime.FindObject(Settings.PlaylistPath, Runtime.FindClass("FortPlaylistAthena")));
    // The front end only loads the playlists it lists first: LateGame's may still be on disk.
    if (!Playlist && Settings.bLateGame)
        Playlist = AFortPlaylistAthena(FortAssets::LoadAssetPath(Runtime, "/Game/Athena/Playlists/Showdown/" + Settings.PlaylistPath + "." + Settings.PlaylistPath, Runtime.FindClass("FortPlaylistAthena")));
#else
    AFortPlaylistAthena Playlist(Runtime.FindOrLoadObject(Settings.PlaylistPath));
#endif
    if (Playlist)
    {
        Playlist.SetMaxSquadSize(Settings.TeamSize);
        if (Settings.bArena)
        {
            Playlist.GetObject().SetProperty<int32>("MinPlayers", Settings.MinimumPlayersToStart);
            Playlist.GetObject().SetBoolProperty("bUsePlayerBots", false);
        }
        Playlist.SetMaxTeamCount(std::max(Settings.MaxPlayers / std::max(Settings.TeamSize, 1), 1));
        Playlist.SetFriendlyFireType(Settings.bFriendlyFireEnabled ? EFriendlyFireType::On : EFriendlyFireType::Off);
        Playlist.SetDownedButNotOutEnabled(Settings.TeamSize > 1);

#if FORT_PLATFORM_MAC
        // The local HUD picks its extensions once the playlist is set, below: its event must already be known.
        if (Settings.bArena)
            NotifyCompetitiveEvent(AFortPlayerControllerAthena(HostController()));
#endif
        if (!GameMode.SetupPlaylist(Playlist)) return false;
    }
    else
    {
        UE_LOG_ERROR("Match", "Playlist " + Settings.PlaylistPath + " could not be resolved");
        return false;
    }

#if FORT_PLATFORM_MAC
    // Guests must see the no-bus rule from warmup, before native match readiness.
    GameState.SetSkipAircraft(Settings.bLateGame);
    if (!Settings.bLateGame) UseAircraftDropZoneBox(EngineRuntime->GetWorld(), GameState);
    TeamRoster.SetFirstTeamIndex(Playlist.GetObject().GetProperty<uint8>("DefaultFirstTeam", 3));
#else
    GameState.SetSkipAircraft(true);
#endif
    GameState.SetAircraftStartTime(99999.0f);
    GameState.SetWarmupCountdownEndTime(99999.0f);
    GameState.SetTeamSize(Settings.TeamSize);

    GameMode.SetDisableGarbageCollectionDuringMatch(true);
    GameMode.SetAllowSpectateAfterDeath(Settings.bAllowSpectateAfterDeath);
    GameMode.SetEnableReplicationGraph(true);
    GameMode.SetMinRespawnDelay(5.0f);
    GameMode.SetUseSeamlessTravel(false);
    GameMode.ChangeGameSessionMaxPlayers(Settings.MaxPlayers);

    // Prevent native readiness from starting an arena with only its host.
    if (Settings.bArena)
    {
        if (!GameMode.GetObject().SetBoolProperty("bDelayedStart", true) ||
            !GameMode.GetObject().SetBoolProperty("bWorldIsReady", false))
        {
            UE_LOG_ERROR("Arena", "Native readiness could not be held; refusing to prepare this arena");
            return false;
        }
        MapPopulation.SuppressAI(EngineRuntime->GetWorld());
    }
    GameMode.StartPlay();
    if (Settings.bArena && GameMode.GetMatchState() == FMatchStateNames::InProgress)
    {
        UE_LOG_ERROR("Arena", "Native StartPlay bypassed the human gate; refusing this arena world");
        return false;
    }

    GameState.SetReplicatedHasBegunPlay(true);
#if FORT_PLATFORM_MAC
    // Warmup first, so the game mode chooses a warmup start for the local player.
    GameState.SetGamePhase(EAthenaGamePhase::Warmup);
    // A dedicated server's own player is a spectator: no participant waits on it.
    const auto Controller = HostController();
    if (Controller)
    {
        InitializeJoiningPlayer(AFortPlayerControllerAthena(Controller), 0);
        const auto Player = TrackedPlayers.find(Controller.GetAddress());
        if (Player == TrackedPlayers.end() || !Player->second.bInitialized) return false;
    }
    else if (!Settings.bDedicated) return false;
    if (!Settings.bArena)
    {
        GameMode.GetObject().SetBoolProperty("bWorldIsReady", true);
        if (Controller) Controller.InvokeFunction("ServerReadyToStartMatch");
    }
#endif
    if (!Settings.bArena) GameMode.StartMatch();
#if FORT_PLATFORM_MAC
    if (!Settings.bArena && GameMode.GetMatchState() != FMatchStateNames::InProgress) {
        UE_LOG_ERROR("Match", "Native StartMatch did not enter InProgress");
        return false;
    }
#endif

    SafeZoneDirector.Initialize(GameState, FVector(0.0f, 0.0f, 0.0f));
    SafeZoneTiming.Install();
    // Building, editing, equipping, containers and pickups are server code that
    // this client compiles out.
    ServerGameplay.Install(Settings.bLateGame, Settings.TeamSize, !Settings.bArena &&
        (Settings.PlaylistPath.find("Playlist_DefaultSolo") != std::string::npos ||
         Settings.PlaylistPath.find("Playlist_DefaultDuo") != std::string::npos));
    AIDirector.SetBuildGuard(ServerGameplay.GetBuildGuard());
#if FORT_PLATFORM_MAC
    InstallRebootVanHook();
    // The assigned playlist may have loaded supply-drop classes since the world was parked.
    if (Settings.bDedicated) ServerGameplay.GetLoot().RefreshSupplyDropHooks(EngineRuntime->GetWorld());
#endif
    // Load the planned weapons while the match is still preparing. Synchronous
    // asset loads at the drop froze every player just as the countdown ended.
    // The drop retries anything missing; already loaded definitions are retained.
    if (Settings.bLateGame && !LateGame.PreloadItems())
        UE_LOG_WARNING("LateGame", "Some planned items are not ready yet; the drop will retry them");
    AircraftDirector.Initialize(*EngineRuntime, GameState);

    MatchStartTimestamp = FPlatformMisc::GetTimeMilliseconds();

    TransitionToPhase(EAthenaGamePhase::Warmup, GetMatchTimeSeconds());

    bMatchPrepared = true;
    NetworkHooks->SetTravelCompleted(true);

    UE_LOG_DISPLAY("Match", "Match prepared and waiting for players");
    return true;
}

void FFortAthenaMatch::TransitionToPhase(EAthenaGamePhase Phase, float CurrentTime)
{
    CurrentPhase = Phase;
    PhaseStartTime = CurrentTime;

    AFortGameStateAthena GameState = GetGameState();
    // The native aircraft phase sets the phase itself; do not replay its OnRep.
    if (GameState && GameState.GetGamePhase() != Phase)
    {
        GameState.SetGamePhase(Phase);
    }

    switch (Phase)
    {
    case EAthenaGamePhase::Warmup:
        UE_LOG_DISPLAY("Match", "Phase changed to Warmup");
        break;
    case EAthenaGamePhase::Aircraft:
        UE_LOG_DISPLAY("Match", "Phase changed to Aircraft");
        break;
    case EAthenaGamePhase::SafeZones:
        UE_LOG_DISPLAY("Match", "Phase changed to SafeZones");
        break;
    case EAthenaGamePhase::EndGame:
        UE_LOG_DISPLAY("Match", "Phase changed to EndGame");
        break;
    default:
        break;
    }
}

void FFortAthenaMatch::Tick()
{
    if (!bInitialized || EngineRuntime == nullptr)
    {
        return;
    }

    if (!bMatchPrepared)
    {
        PrepareMatch();
        return;
    }

    const float CurrentTime = GetMatchTimeSeconds();

    FTickSectionTimer Timer;
    const auto World = EngineRuntime->GetWorld();
    if (!World || World.GetObject().GetName() != Settings.MapName) return;
    Timer.Mark("World");
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    // Spawn hooks remain installed and a full purge runs before the match starts. In dedicated LateGame, the periodic
    // purge is a fallback for native spawns. Avoid repeatedly scanning the entire world during a fight.
    const uint64 ArenaAIPollInterval = Settings.bDedicated && Settings.bLateGame && bMatchStarted ? 5000 : 1000;
    if (Settings.bArena && Now - LastArenaAIPollTimestamp >= ArenaAIPollInterval)
    {
        LastArenaAIPollTimestamp = Now;
        ArenaAISpawnBlocker.Refresh();
        MapPopulation.SuppressAI(World, Settings.bLateGame);
    }
    Timer.Mark("ArenaAI");
    // Once every game has every player state: their squad panels list the teammates they missed.
    if (GameMembersRepublishAt && Now >= GameMembersRepublishAt)
    {
        GameMembersRepublishAt = 0;
        for (auto& [Address, Player] : TrackedPlayers)
        {
            auto& Registration = Player.PanelRegistration;
            if (!Registration.Pending()) continue;
            const auto& Runtime = EngineRuntime->GetUnrealRuntime();
            const auto GameState = GetGameState();
            FObjectHandle State;
            const auto Count = GameState ? GameState.GetPlayerArray().ArrayNum : 0;
            for (int32 Index = 0; Index < Count && Index < 256; ++Index)
            {
                const auto Candidate = GameState.GetPlayerStateAt(Index);
                if (Candidate.GetAddress() == Player.PlayerStateAddress) { State = Candidate; break; }
            }
            if (!State || State.GetAddress() != Player.PlayerStateAddress ||
                State.GetFName().ComparisonIndex != Player.PlayerStateName.ComparisonIndex ||
                State.GetFName().Number != Player.PlayerStateName.Number ||
                (Player.PlayerStateReference.ObjectIndex >= 0 && !(Runtime.ResolveWeakObjectReference(Player.PlayerStateReference) == State)) ||
                State.GetBoolProperty("bActorIsBeingDestroyed") || State.GetBoolProperty("bIsABot"))
            {
                Registration.Record(false);
                if (Registration.Pending()) GameMembersRepublishAt = Now + 5000;
                continue;
            }
            AFortPlayerStateAthena Member(State);
            const bool Listed = Member.GetTeamIndex() == Player.TeamIndex &&
                GameMembers.Add(GetGameState(), Member);
            Registration.Record(Listed);
            // Let the recovered player state replicate before the final replay.
            if (Listed) Member.ForceNetUpdate();
            if (Listed || Registration.Pending()) GameMembersRepublishAt = Now + 5000;
        }
        if (const int32 Count = GameMembers.Republish(GetGameState()))
            UE_LOG_DISPLAY("Squads", "Republished " + std::to_string(Count) + " squad panel entries");
    }
#if FORT_PLATFORM_MAC
    // Each part of the once-a-second upkeep on its own frame, a quarter second apart. A dedicated server skips what only
    // serves a local player (its HUD, map rendering and minimap) and the diagnostics a player's Mac logs.
    if (Now - LastMapRenderingTimestamp >= 250)
    {
        LastMapRenderingTimestamp = Now;
        const int32 Step = PeriodicStep;
        PeriodicStep = (PeriodicStep + 1) % 4;
        if (Step == 0)
        {
            const bool bLevelsChanged = LoadedLevels.Refresh(World);
            if (bLevelsChanged)
            {
                // A streamed level may create a native spawner. Check it on the next frame, apart from hook discovery.
                if (Settings.bDedicated && Settings.bLateGame) LastArenaAIPollTimestamp = 0;
                bMapRenderingComplete = bHLODTransitionsComplete = false;
                if (Settings.bDedicated) WorldHookScan = EWorldHookScan::Harvest;
                else
                {
                    Harvesting.RefreshHooks(World, true);
                    Timer.Mark("HarvestHooks");
                    ServerGameplay.GetLoot().RefreshHooks(World, true);
                    Timer.Mark("LootHooks");
                    ServerGameplay.GetLoot().DiscoverFloorSpawns(World);
                    Timer.Mark("FloorSpawns");
                }
            }
            // The parked world's hooks survive assignment, but population still needs the match settings.
            if (bLevelsChanged || (Settings.bDedicated && Settings.bLateGame && !MapPopulation.IsReady()))
            {
                MapPopulation.Discover(World, !Settings.bArena, !Settings.bLateGame);
                Timer.Mark("DiscoverPopulation");
            }
        }
        if (Step == 1 && Settings.bDedicated && Settings.bLateGame)
        {
            if (!bMatchEnded) PlayerUpkeep.Begin();
            KeepDedicatedSpectatorSafe();
        }
        else if (Step == 1)
        {
            std::vector<FObjectHandle> Controllers;
            for (const auto& [Address, Player] : TrackedPlayers)
            {
                Controllers.push_back(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));
                ServerGameplay.RefreshPlayer(Controllers.back());
            }
            Timer.Mark("RefreshPlayer");
            // Every player's map names its places, the dedicated server's guests included.
            MapDiscovery.Reveal(Controllers, Now);
            Timer.Mark("Discovery");
            if (Settings.bDedicated) KeepDedicatedSpectatorSafe();
        }
        if (Step == 2 && !Settings.bDedicated)
        {
            LocalVehicleHUD.Refresh(HostController());
            Timer.Mark("VehicleHUD");
            const int32 Changed = bMapRenderingComplete ? 0 : RefreshApolloMapRendering(World, &bMapRenderingComplete);
            if (Changed > 0) UE_LOG_DISPLAY("MapRendering", "Hidden " + std::to_string(Changed) + " foundation proxies; detailed levels are visible");
            const int32 Resumed = bHLODTransitionsComplete ? 0 : ResumeFoundationHLODTransitions(World, &bHLODTransitionsComplete);
            if (Resumed > 0) UE_LOG_DISPLAY("MapRendering", "Resumed " + std::to_string(Resumed) + " paused foundation HLODs; their detailed levels are shown");
            Timer.Mark("MapRendering");
            LocalMinimap.Refresh(World);
            MapDiscovery.RevealLocalLabels(World, HostController(), Now);
            Timer.Mark("Minimap");
        }
        if (Step == 3 && !Settings.bDedicated)
        {
            KeepWeaponScopesToOwner(World);
            Timer.Mark("WeaponScopes");
            LogGuestStates();
            Timer.Mark("GuestDiag");
        }
    }
    // Also advance at low frame rates when there are no frames between host ticks.
    if (PlayerUpkeep.Pending() && !bLateGameDropping && PendingLoadouts.empty())
    {
        RefreshDedicatedPlayers();
        Timer.Mark("RefreshPlayer");
    }
    // A streamed level can add new actor types. Keep each dedicated-server scan on a different tick.
    switch (WorldHookScan)
    {
    case EWorldHookScan::Harvest:
        Harvesting.RefreshHooks(World, true);
        Timer.Mark("HarvestHooks");
        WorldHookScan = EWorldHookScan::Loot;
        break;
    case EWorldHookScan::Loot:
        ServerGameplay.GetLoot().RefreshHooks(World, true);
        Timer.Mark("LootHooks");
        WorldHookScan = EWorldHookScan::FloorLoot;
        break;
    case EWorldHookScan::FloorLoot:
        ServerGameplay.GetLoot().DiscoverFloorSpawns(World);
        Timer.Mark("FloorSpawns");
        WorldHookScan = EWorldHookScan::None;
        break;
    case EWorldHookScan::None:
        break;
    }
    if (!Settings.bDedicated) ServerGameplay.TickLocalEditing();
    Timer.Mark("LocalEditing");
    ServerGameplay.TickRevives();
    ServerGameplay.TickHeldObjects();
    MapPopulation.Tick(*EngineRuntime, World);
    Timer.Mark("PopulationSpawn");
    std::vector<FWeakObjectPtrView> LootPawns;
    if (Settings.bDedicated)
    {
        LootPawns.reserve(TrackedPlayers.size());
        for (const auto& [Address, Player] : TrackedPlayers)
            if (Player.bInitialized && !Player.bEliminated && !Player.bAwaitingLateGameDrop && Player.PawnReference.ObjectIndex >= 0)
                LootPawns.push_back(Player.PawnReference);
    }
    const auto* TrackedLootPawns = Settings.bDedicated ? &LootPawns : nullptr;
    ServerGameplay.GetLoot().TickFloorLoot(World, TrackedLootPawns);
    Timer.Mark("FloorLoot");
    ServerGameplay.GetLoot().TickPickups(World, Settings.PlayerSettings.BackpackSize, TrackedLootPawns);
    Timer.Mark("Pickups");
    SupplyDrops.Tick(*EngineRuntime, GetGameState().GetServerWorldTimeSeconds());
    Timer.Mark("SupplyDrops");
    if (!Settings.bArena && CurrentPhase == EAthenaGamePhase::Aircraft && CurrentTime - PhaseStartTime < 10.0f)
        MapPopulation.RestoreAircraftGuards(World);
    Timer.Mark("MapPopulation");
    if (MapPopulation.IsReady() && !bPlayerBotsQueued)
    {
        bPlayerBotsQueued = true;
        if (Settings.bPlayerBotsEnabled && Settings.PlayerBotCount > 0)
        {
            // Reserved humans can arrive after population loading. Keep their slots
            // and teams free instead of placing bots alongside future duo/squad guests.
            const int32 ReservedHumans = std::max(GetConnectedPlayerCount(), Settings.ExpectedHumanPlayers);
            const int32 Available = std::max(Settings.MaxPlayers - ReservedHumans, 0);
            const int32 FirstTeam = TeamRoster.GetFirstTeamIndex() + (ReservedHumans + Settings.TeamSize - 1) / Settings.TeamSize;
            AIDirector.QueuePlayerBots(std::min(Settings.PlayerBotCount, Available), FirstTeam, Settings.TeamSize);
        }
    }
    AIDirector.TickSpawning();
    Timer.Mark("PlayerBotSpawn");
    if (const int32 Released = Settings.bDedicated ? 0 : LocalInputStack.Release(HostController(),
        GetActiveBuildProfile().EngineOffsets.PlayerControllerInputStack))
    {
        UE_LOG_DISPLAY("Input", "Popped " + std::to_string(Released) + " glider input components off the local controller");
    }
    Timer.Mark("InputStack");
#endif
    ScanForNewConnections();
    RefreshSoloBotMaterials();
    Timer.Mark("Connections");
    RemoveStalePlayers();
    ReturnLocalPlayerToLobby();
    if (bMatchStarted && !bMatchEnded && !Settings.bLateGame)
    {
        HandleAircraftExits();
    }
    Timer.Mark("Exits");
    const bool bWatchDeaths = Settings.bDedicated && Settings.bLateGame && PawnDeaths.NeedsDiscovery(Now);
    RefreshPlayerPawns(bWatchDeaths);
    Timer.Mark("Pawns");
    UpdateEliminationState();
    Timer.Mark("Eliminations");
#if FORT_PLATFORM_MAC
    CompleteReboots();
    Timer.Mark("Reboots");
#endif
    RefreshSpectatingPlayers();
    Timer.Mark("Spectating");
    AIDirector.UpdateEliminationState([this](const FSpawnedAI& Bot, const FObjectHandle& Pawn)
    {
        auto State = Pawn.GetObjectProperty("PlayerState");
        const auto Controller = EngineRuntime->GetUnrealRuntime().MakeHandle(Bot.ControllerAddress);
        if (!State && FFortKillFeed::IsLive(Controller)) State = Controller.GetObjectProperty("PlayerState");
        RecordKillReward(KillFeed.ReportElimination(State, Pawn));
    });
    // Poll replays local HUD notifications for the listen player. Guests receive the replicated
    // knock/thanks themselves. Elimination credit and team scores above still run on the server.
    if (!Settings.bDedicated) KillFeed.Poll(GetGameState());
    Timer.Mark("KillFeed");
#if FORT_PLATFORM_MAC
    // After the eliminations above, which read the victims' pawns first.
    PawnDeaths.Tick(*EngineRuntime, ServerGameplay.GetLoot(), Now, bWatchDeaths);
    Timer.Mark("PawnDeaths");
#endif
    TickXPEvents();
    Timer.Mark("XPEvents");

    switch (CurrentPhase)
    {
    case EAthenaGamePhase::Warmup:
        // The LateGame drop has started: no warmup start, pickaxe or countdown any more, only the players still to drop.
        if (bLateGameDropping)
        {
            ContinueLateGameDrop(LateGameDropBudgetMilliseconds);
            break;
        }
        MoveWaitingPlayersToStarts();
        if (Settings.bLateGame) EquipWarmupPickaxes();
        UpdateWarmupPhase(CurrentTime);
        break;
    case EAthenaGamePhase::Aircraft:
        UpdateAircraftPhase(CurrentTime);
        break;
    case EAthenaGamePhase::SafeZones:
        UpdateSafeZonePhase(CurrentTime);
        break;
    case EAthenaGamePhase::EndGame:
        UpdateEndGamePhase(CurrentTime);
        break;
    default:
        break;
    }
    Timer.Mark("Phase");
    if (Settings.bLateGame) TickLateGame();
    Timer.Mark("LateGame");
#if FORT_PLATFORM_MAC
    TickAntiCheat(World);
    Timer.Mark("AntiCheat");
    TickLagCompensation();
    Timer.Mark("LagCompensation");
#endif

    // Keep sampling each active weapon, with fewer inventory lookups for steady magazines on the dedicated server.
    if (!Settings.bDedicated || FPlatformMisc::GetTimeMilliseconds() - LastAmmoSyncTimestamp >= 100)
    {
        LastAmmoSyncTimestamp = FPlatformMisc::GetTimeMilliseconds();
        for (auto& [Address, Player] : TrackedPlayers)
            if (Player.bInitialized && !Player.bEliminated)
                FFortInventory(AFortPlayerControllerAthena(EngineRuntime->GetUnrealRuntime().MakeHandle(Address)))
                    .SyncEquippedAmmo(Settings.bDedicated ? &Player.EquippedAmmo : nullptr);
    }
    Timer.Mark("AmmoSync");
    // Arena and LateGame spawn no bot and destroy every AI controller (SuppressAI above). The behavior's world scans
    // (pawns, pickups, then the map's thousands of containers) still held the game thread 70 to 180 ms every minute.
    if (!Settings.bArena)
    {
        if (bMatchStarted && !bMatchEnded && CurrentPhase != EAthenaGamePhase::Aircraft) TickBotAircraft(true);
        if (const auto State = GetGameState()) AIDirector.TickBehavior(State.GetServerWorldTimeSeconds(), bMatchStarted && !bMatchEnded);
    }
    Timer.Mark("AIBehavior");

    AFortGameStateAthena GameState = GetGameState();
    if (GameState)
    {
        const int32 Alive = GetAlivePlayerCount() + GetAliveBotCount();
        const int32 Total = GetConnectedPlayerCount() + AIDirector.GetSpawnedCount();
#if FORT_PLATFORM_MAC
        // The native GetPlayersLeft/GetTotalPlayers add the separate bot fields
        // to the human fields. Writing the combined count doubles bots in the HUD.
        if (Alive != LastPlayersLeft || Total != LastTotalPlayers)
        {
            GameState.SetPlayerPopulation(GetAlivePlayerCount(), GetAliveBotCount(),
                GetConnectedPlayerCount(), AIDirector.GetSpawnedCount());
            LastPlayersLeft = Alive;
            LastTotalPlayers = Total;
        }
#else
        if (Alive != LastPlayersLeft) { GameState.SetPlayersLeft(Alive); LastPlayersLeft = Alive; }
        if (Total != LastTotalPlayers) { GameState.SetTotalPlayers(Total); LastTotalPlayers = Total; }
#endif
    }
    Timer.Mark("GameState");
    Timer.Report();
}

std::optional<std::string> FFortAthenaMatch::TakeReplayFrame()
{
    if (!bMatchStarted || bMatchEnded || Settings.ReservedPlayers.size() < 2) return std::nullopt;
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (Now < NextReplayFrame) return std::nullopt;
    if (!ReplayStart) ReplayStart = Now;
    NextReplayFrame = Now + 250;
    std::string Rows;
    for (auto& [Address, Player] : TrackedPlayers)
    {
        if (!Player.bInitialized || Player.bAwaitingLateGameDrop || !FortSessionAdmission::IsAccountId(Player.AccountId)) continue;
        const AFortPlayerControllerAthena PC(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));
        if (!PC || PC.IsDisconnecting()) continue;
        if (Player.bEliminated && Player.bReplayEliminated) continue;
        const auto Pawn = Player.bEliminated ? AFortPlayerPawnAthena(GetTrackedPawn(Player)) : PC.GetPawn();
        if (!Pawn && !Player.AircraftAddress) continue;
        const auto Location = Player.AircraftAddress ? Player.AircraftLocation : FortAI::PositionOf(Pawn.GetObject());
        const auto View = PC.GetObject().GetProperty<FRotator>("ControlRotation");
        const float Health = Player.bEliminated ? 0 : Pawn ? Pawn.GetHealth() : Settings.PlayerSettings.MaxHealth;
        const float Shield = Pawn ? Pawn.GetShield() : 0;
        if (!FortAI::IsFinite(Location) || !std::isfinite(View.Yaw) || !std::isfinite(View.Pitch) ||
            !std::isfinite(Health) || !std::isfinite(Shield)) continue;
        const auto Item = Pawn ? Pawn.GetObject().GetObjectProperty("CurrentWeapon") : FObjectHandle();
        const float FireTime = Item ? Item.GetProperty<float>("LastFireTime") : 0;
        const bool bFired = Item && Player.ReplayWeapon == Item.GetAddress() && FireTime > Player.ReplayFireTime;
        Player.ReplayWeapon = Item.GetAddress();
        Player.ReplayFireTime = FireTime;
        Player.bReplayEliminated = Player.bEliminated;
        const int Flags = (Pawn && Pawn.GetObject().GetBoolProperty("bIsTargeting") ? 1 : 0) | (bFired ? 2 : 0) |
            (Pawn && Pawn.GetObject().GetBoolProperty("bIsDBNO") ? 4 : 0) | (Player.bEliminated ? 8 : 0) | (Player.AircraftAddress ? 16 : 0);
        // Decimetres and tenths of a degree. Only numeric game state and the reserved account ID leave the host.
        char Row[256];
        const int Size = std::snprintf(Row, sizeof(Row), R"(["%s",%.0f,%.0f,%.0f,%.0f,%.0f,%.0f,%.0f,%d,%d,%d])",
            Player.AccountId.c_str(), Location.X / 10, Location.Y / 10, Location.Z / 10,
            std::remainder(View.Yaw, 360.f) * 10, std::remainder(View.Pitch, 360.f) * 10,
            std::max(Health, 0.f), std::max(Shield, 0.f), PC.GetPlayerState().GetKillScore(), Flags, Player.TeamIndex);
        if (Size <= 0 || Size >= static_cast<int>(sizeof(Row))) continue;
        if (!Rows.empty()) Rows += ',';
        Rows += Row;
    }
    if (Rows.empty()) return std::nullopt;
    return R"({"state":"replay","at":)" + std::to_string(Now - ReplayStart) + R"(,"rows":[)" + Rows + "]}";
}

void FFortAthenaMatch::TickAntiCheat(const UWorld& World)
{
    AntiCheat.HardenMovement(World, Settings.bDedicated);
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    const FRemoteAddress Local = HostController().GetAddress();
    std::vector<FAntiCheatPawn> Pawns;
    for (const auto& [Address, Player] : TrackedPlayers)
    {
        if (!Player.bInitialized || Player.bEliminated) continue;
        const auto Controller = Runtime.MakeHandle(Address);
        Pawns.push_back({Controller, Controller ? Controller.GetObjectProperty("Pawn") : FObjectHandle(), Player.TeamIndex, true, Address == Local,
            Controller ? Controller.GetObjectProperty("PlayerState") : FObjectHandle()});
    }
    // Bots are never judged (the host moves them itself), only aimed at.
    for (const auto& Bot : AIDirector.GetSpawnedAI())
        if (!Bot.bEliminated)
            if (const auto Pawn = Runtime.ResolveWeakObjectReference(Bot.PawnReference))
                Pawns.push_back({FObjectHandle(), Pawn, Bot.TeamIndex, false, false, FObjectHandle()});
    // From the bus's departure to the end of the match: warmup respawns and teleports are the host's own.
    const bool bActive = bMatchStarted && !bMatchEnded &&
        (CurrentPhase == EAthenaGamePhase::Aircraft || CurrentPhase == EAthenaGamePhase::SafeZones);
    AntiCheat.Tick(Pawns, bActive);
}

void FFortAthenaMatch::TickLagCompensation()
{
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    std::vector<FLagCompensationPlayer> Players;
    Players.reserve(TrackedPlayers.size());
    for (const auto& [Address, Player] : TrackedPlayers)
    {
        if (!Player.bInitialized || Player.bEliminated || Player.bAwaitingLateGameDrop) continue;
        const auto Controller = Runtime.MakeHandle(Address);
        if (!Controller) continue;
        Players.push_back({Controller, Runtime.MakeHandle(Player.PlayerStateAddress),
            Player.PlayerName.empty() ? Controller.GetName() : Player.PlayerName});
    }
    // Hits only matter once players fight: from the bus (or the LateGame drop) to the end of the match.
    LagCompensation.Tick(Players, bMatchStarted && !bMatchEnded &&
        (CurrentPhase == EAthenaGamePhase::Aircraft || CurrentPhase == EAthenaGamePhase::SafeZones));
}

void FFortAthenaMatch::RefreshSoloBotMaterials()
{
    if (!EngineRuntime) return;
    const auto Driver = EngineRuntime->GetWorld().GetNetDriver();
    // Include reserved/loading guests and remember them even after they leave
    // or die. The alive-human count alone would make a multiplayer match free.
    const int32 Humans = std::max({GetConnectedPlayerCount(), Settings.ExpectedHumanPlayers,
        static_cast<int32>(Settings.ReservedPlayers.size())});
    // A guest counts once it has logged in (its connection owns a controller), even while it is still loading.
    // A handshake that never gets that far (a join refused mid-match, a relay probe) is nobody: it used to end
    // free building for the rest of a solo match.
    const int32 Connections = Driver ? Driver.GetClientConnectionCount() : 0;
    int32 Guests = 0;
    for (int32 Index = 0; Index < Connections && Index < 100; ++Index)
        if (const auto Connection = Driver.GetClientConnection(Index); Connection && Connection.GetPlayerController()) ++Guests;
    const bool bWasEnabled = SoloBotMaterials.IsEnabled();
    SoloBotMaterials.ObserveHumans(Humans, Guests != 0);
    if (bWasEnabled && !SoloBotMaterials.IsEnabled())
        UE_LOG_DISPLAY("Building", "Another human joined (" + std::to_string(Humans) + " players, " + std::to_string(Guests) + " of " +
            std::to_string(Connections) + " connections logged in): infinite materials end");
    // LateGame sets free building itself, for everyone during the warmup only (GrantLateGameWarmupMaterials).
    if (!Settings.bLateGame) ApplySoloBotMaterials(SoloBotMaterials.IsEnabled() && !Settings.bArena);
}

void FFortAthenaMatch::ApplySoloBotMaterials(bool bEnabled)
{
    if (!EngineRuntime) return;
    const auto Controller = HostController();
    if (!Controller || !TrackedPlayers.contains(Controller.GetAddress())) return;
    if (Controller.GetBoolProperty("bBuildFree") == bEnabled) return;
    if (Controller.SetBoolProperty("bBuildFree", bEnabled))
    {
        AActor(Controller).ForceNetUpdate();
        UE_LOG_DISPLAY("Building", bEnabled ? "Infinite materials enabled for solo BR with bots" : "Infinite materials disabled");
    }
}

void FFortAthenaMatch::ScanForNewConnections()
{
    const UWorld World = EngineRuntime->GetWorld();
    if (!World)
    {
        return;
    }

    const auto LocalController = HostController();
    // The listen-server player is the host itself: never treat it as a late joiner,
    // or the end-of-match teardown turns into a ServerReturnToMainMenu loop. Once it has
    // left during warmup, re-adding it would respawn its pawn and clear bIsDisconnecting.
    if (!bMatchStarted && LocalPlayerLeftTimestamp == 0 && LocalController && LocalController.IsA("FortPlayerControllerAthena") && !TrackedPlayers.contains(LocalController.GetAddress())) {
        InitializeJoiningPlayer(AFortPlayerControllerAthena(LocalController), 0);
    }
    const UNetDriver NetDriver = World.GetNetDriver();
    if (!NetDriver)
    {
        return;
    }

    const int32 ConnectionCount = NetDriver.GetClientConnectionCount();
    std::set<FRemoteAddress> Connected;
    // A join holds the game thread 70 to 160 ms. Players who finish loading together spawn one per tick (100 ms apart), not
    // all in one long freeze. The others keep their loading state and are looked at again next tick.
    bool bJoinedThisTick = false;

    for (int32 Index = 0; Index < ConnectionCount; ++Index)
    {
        const UNetConnection Connection = NetDriver.GetClientConnection(Index);
        if (!Connection)
        {
            continue;
        }

        const FObjectHandle ControllerHandle = Connection.GetPlayerController();
        if (!ControllerHandle)
        {
            continue;
        }
        Connected.insert(ControllerHandle.GetAddress());

        if (TrackedPlayers.find(ControllerHandle.GetAddress()) != TrackedPlayers.end())
        {
            continue;
        }

        if (bJoinedThisTick || !IsGuestReadyToSpawn(AFortPlayerControllerAthena(ControllerHandle))) continue;
        InitializeJoiningPlayer(AFortPlayerControllerAthena(ControllerHandle), Connection.GetAddress());
        bJoinedThisTick = true;
    }
    // A guest that left while loading must not lend its timestamps to a later controller at the same address.
    std::erase_if(GuestLoading, [&](const auto& Entry) { return !Connected.contains(Entry.first); });
}

bool FFortAthenaMatch::IsGuestReadyToSpawn(const AFortPlayerControllerAthena& Controller)
{
    // A dedicated server spawns a player once its game has loaded the world, so its
    // PlayerState, attribute sets and inventory reach it before its pawn. With a pawn
    // and no inventory yet, the guest's game crashed in OnRep_WorldInventorySizeBonus
    // (SIGSEGV at 0xe0, ~3 s after joining) when those attributes arrived.
    static constexpr uint64 SettleMilliseconds = 3000, TimeoutMilliseconds = 30000;
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    const auto [Entry, bNew] = GuestLoading.try_emplace(Controller.GetAddress(), FGuestLoading{Now, 0});
    if (bNew)
    {
        AFortPlayerControllerAthena MutableController = Controller;
        MutableController.MarkServerLoadingComplete();
        UE_LOG_DISPLAY("Match", "A guest joined; its pawn waits until its game has loaded the world");
    }
    FGuestLoading& Loading = Entry->second;
    if (!Loading.LoadedMilliseconds && Controller.HasClientFinishedLoading())
    {
        Loading.LoadedMilliseconds = Now;
        UE_LOG_DISPLAY("Match", "The guest's game loaded the world after " + std::to_string(Now - Loading.FirstSeenMilliseconds) + " ms");
    }
    const bool bSettled = Loading.LoadedMilliseconds && Now - Loading.LoadedMilliseconds >= SettleMilliseconds;
    const bool bTimedOut = Now - Loading.FirstSeenMilliseconds >= TimeoutMilliseconds;
    if (!bSettled && !bTimedOut) return false;
    if (!bSettled) UE_LOG_WARNING("Match", "The guest's game never reported the world loaded; spawning its pawn anyway");
    GuestLoading.erase(Entry);
    return true;
}

void FFortAthenaMatch::NotifyCompetitiveEvent(const AFortPlayerControllerAthena& Controller)
{
    const auto Event = FortArena::CompetitiveEventFor(Settings.bLateGame, Settings.LateGamePlan.Format);
    const auto PlayerState = Controller ? Controller.GetPlayerState() : AFortPlayerStateAthena();
    if (!Event || !PlayerState)
    {
        UE_LOG_WARNING("Arena", "No ranked event to show this player's client");
        return;
    }
    if (FortArena::NotifyMatchEntered(PlayerState.GetObject(), *Event))
        UE_LOG_DISPLAY("Arena", "Client told it entered " + Event->EventId + " (" + Event->WindowId + ")");
    else
        UE_LOG_WARNING("Arena", "The client could not be told its ranked event; its Arena HUD stays hidden");
}

void FFortAthenaMatch::InitializeJoiningPlayer(const AFortPlayerControllerAthena& Controller, FRemoteAddress ConnectionAddress)
{
    if (!Controller)
    {
        return;
    }
    if (Settings.bArena && (Controller.GetObject().IsA("AIController") || Controller.GetPlayerState().GetObject().GetBoolProperty("bIsABot"))) return;

    if (bMatchStarted && !Settings.bAllowJoinInProgress)
    {
        // ServerReturnToMainMenu waits for a game session that is never destroyed here: the player stayed in the bus. This RPC
        // disconnects and travels to the front end at once (as at the end of a match).
        UE_LOG_WARNING("Match", "Rejecting a player because the match has already started");
        if (!Controller.ClientReturnToMainMenu())
        {
            AFortPlayerControllerAthena MutableController = Controller;
            MutableController.ServerReturnToMainMenu();
        }
        return;
    }

    FTickSectionTimer Timer("Player join held the game thread");
    FTrackedPlayer Player;
    Player.ControllerAddress = Controller.GetAddress();
    Player.ConnectionAddress = ConnectionAddress;
    Player.JoinTimeMilliseconds = FPlatformMisc::GetTimeMilliseconds();

    const AFortPlayerStateAthena PlayerState = Controller.GetPlayerState();
    Player.PlayerName = PlayerState ? PlayerState.GetPlayerName() : std::string("Player");
    Player.AccountId = PlayerState.GetAccountId();
    if (Settings.bLateGame) SeenAccounts.insert(Player.AccountId);

    Player.TeamIndex = TeamRoster.AssignPlayer(Controller, GetGameMode());
    // Retry a Solo join before spawning a pawn or publishing its squad.
    if (Settings.bLateGame && Settings.TeamSize == 1 && Player.TeamIndex == InvalidIndex) return;

    // The host's own client was told before its playlist was set (PrepareMatch).
    if (Settings.bArena && ConnectionAddress) NotifyCompetitiveEvent(Controller);
    PlayerBootstrap.ApplyCosmetics(Controller);
    Timer.Mark("IdentityAndCosmetics");

    // A duo or squad starts the warmup together, beside the first teammate to spawn.
    bool bFoundStart = false;
    FVector SpawnLocation;
    const FTrackedPlayer* Teammate = nullptr;
    int32 TeammatesPlaced = 0;
    for (const auto& [Address, Other] : TrackedPlayers)
    {
        if (Player.TeamIndex == InvalidIndex || Other.TeamIndex != Player.TeamIndex || !Other.bHasSpawnLocation || Other.bEliminated) continue;
        if (!Teammate) Teammate = &Other;
        ++TeammatesPlaced;
    }
    if (Teammate && !bMatchStarted)
    {
        SpawnLocation = SpawnBesideTeammate(Teammate->SpawnLocation, TeammatesPlaced - 1);
        bFoundStart = true;
        UE_LOG_DISPLAY("PlayerBootstrap", "Spawning beside teammate " + Teammate->PlayerName);
    }
    else
    {
        SpawnLocation = PlayerBootstrap.ChooseSpawnLocation(Controller, &bFoundStart);
    }
    Player.bAwaitingStart = !bFoundStart;
    if (Player.bAwaitingStart)
    {
        UE_LOG_DISPLAY("Match", "No player start has streamed in yet; the player moves to one once it does");
    }
    Timer.Mark("ChooseStart");
    Player.bInitialized = PlayerBootstrap.SpawnAndPossess(Controller, SpawnLocation);
    Timer.Mark("SpawnAndPossess");
    if (!Player.bInitialized) {
        TeamRoster.RemovePlayer(Controller);
        UE_LOG_WARNING("Match", "Player initialization failed; the next tick will retry");
        return;
    }

    // A dedicated server hands out the starting loadout on the next frame (TickFrameWork): about 40 ms of this join's hold.
    const bool bDeferLoadout = Settings.bDedicated && Controller.GetObject().IsA("PlayerController");
    if (Player.bInitialized)
    {
        Player.SpawnLocation = SpawnLocation;
        Player.bHasSpawnLocation = bFoundStart;
        Player.SpawnTimeMilliseconds = FPlatformMisc::GetTimeMilliseconds();
        if (!bDeferLoadout) GrantWarmupLoadout(Controller, Player);

        Timer.Mark("StartingLoadout");
        AFortPlayerPawnAthena Pawn = Controller.GetPawn();
        if (Pawn)
        {
            Pawn.SetCanBeDamaged(bMatchStarted);
            TrackPawn(Player, Pawn.GetObject());
        }

        AddToNativeAlivePlayers(Controller);
        // The squad panel lists the humans; bots keep only their team.
        if (Controller.GetObject().IsA("PlayerController"))
        {
            const bool Listed = GameMembers.Add(GetGameState(), Controller.GetPlayerState());
            Player.PanelRegistration.Start(Settings.bLateGame, Settings.TeamSize, Listed);
            if (Listed || Player.PanelRegistration.Pending())
                GameMembersRepublishAt = FPlatformMisc::GetTimeMilliseconds() + 5000;
        }
        // The client shows the HUD level bar only in playlists that award XP;
        // the Mac host builds its HUD before the playlist exists, so decide here.
        if (GetGameState().GetCurrentPlaylist().GetObject().GetBoolProperty("bRewardsAllowXPProgression"))
            Controller.RegisterWithQuestManager();
#if !SATURN_PLAYER_ENGINE
        // A guest's XP component initializes on its client. Replicate its profile level to the entire squad.
        if (Settings.bLateGame && Settings.TeamSize == 2)
        {
            const auto Seat = Settings.LateGamePlan.Players.find(Player.AccountId);
            if (Seat != Settings.LateGamePlan.Players.end() && Seat->second.SeasonLevel > 0)
                Controller.GetPlayerState().SetSeasonLevelUIDisplay(Seat->second.SeasonLevel);
        }
#endif
    }

    Timer.Mark("NativeRegistration");
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    Player.ControllerReference = Runtime.ReadWeakObjectReference(Controller.GetObject());
    Player.PlayerStateReference = Runtime.ReadWeakObjectReference(Controller.GetPlayerState().GetObject());
    Player.ControllerName = Controller.GetObject().GetFName();
    Player.PlayerStateName = Controller.GetPlayerState().GetObject().GetFName();
    Player.PlayerStateAddress = Controller.GetPlayerState().GetAddress();
    TrackedPlayers[Player.ControllerAddress] = Player;
    ++SpectatorRosterRevision;
    if (bDeferLoadout && Player.bInitialized) PendingLoadouts.push_back({Player.ControllerAddress, Player.AccountId, EPendingLoadout::Starting});
    Timer.Mark("References");
    Timer.Report(false);

    UE_LOG_DISPLAY("Match", Player.PlayerName + (Player.AccountId.empty() ? std::string() : " (" + Player.AccountId + ")") +
        (ConnectionAddress ? " joined from another Mac, team " : " joined, team ") + std::to_string(Player.TeamIndex) + ", " +
        std::to_string(GetConnectedPlayerCount()) + " connected");
}

void FFortAthenaMatch::AddToNativeAlivePlayers(const AFortPlayerControllerAthena& Controller) const
{
#if FORT_PLATFORM_MAC
    // The host skips the native login flow that registers players with the game
    // mode, so the game would not count, seat or eject them otherwise.
    const FEngineOffsetProfile& Offsets = GetActiveBuildProfile().EngineOffsets;
    const AFortGameModeAthena GameMode = GetGameMode();
    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();
    if (!GameMode || !Controller || Offsets.AddToAlivePlayers == 0 || Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID)
    {
        return;
    }

    Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + Offsets.AddToAlivePlayers, { GameMode.GetAddress(), Controller.GetAddress() });

    const FScriptArrayView AlivePlayers = GameMode.GetObject().GetArrayProperty("AlivePlayers");
    for (int32 Index = 0; Index < AlivePlayers.ArrayNum; ++Index)
    {
        if (GameMode.GetObject().GetArrayElementAsObject("AlivePlayers", Index) == Controller.GetObject())
        {
            UE_LOG_DISPLAY("Match", "The game mode lists the player as alive (" + std::to_string(AlivePlayers.ArrayNum) + " alive)");
            return;
        }
    }

    UE_LOG_WARNING("Match", "The game mode did not list the player as alive (team " +
        std::to_string(Controller.GetPlayerState().GetTeamIndex()) + ")");
#endif
}

void FFortAthenaMatch::MoveWaitingPlayersToStarts()
{
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (Now - LastStartSearchTimestamp < 1000)
    {
        return;
    }
    LastStartSearchTimestamp = Now;

    for (auto& [Address, Player] : TrackedPlayers)
    {
        if (!Player.bAwaitingStart)
        {
            continue;
        }

        bool bFoundStart = false;
        const FVector Location = PlayerBootstrap.ChooseWarmupSpawnLocation(&bFoundStart);
        if (!bFoundStart)
        {
            return;
        }

        const AFortPlayerControllerAthena Controller(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));
        AFortPlayerPawnAthena Pawn = Controller.GetPawn();
        if (Pawn && Pawn.TeleportTo(Location, FRotator()))
        {
            Player.bAwaitingStart = false;
            Player.SpawnLocation = Location;
            Player.bHasSpawnLocation = true;
        }
    }
}

void FFortAthenaMatch::InstallAircraftJumpHook(const FObjectHandle& Component)
{
#if FORT_PLATFORM_MAC
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    if (!Component || Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID ||
        Offsets.AircraftJumpVirtualIndex == InvalidIndex || Offsets.AircraftJumpImplementation == 0)
    {
        return;
    }

    const auto Vtable = Runtime.GetMemory().ReadPointer(Component.GetAddress());
    const auto Slot = Vtable + Offsets.AircraftJumpVirtualIndex * sizeof(FRemoteAddress);
    if (AircraftJumpHooks.contains(Slot)) return;
    // Replace only the verified no-op, leaving other builds and overrides alone.
    if (Runtime.GetMemory().ReadPointer(Slot) != Runtime.GetImage().GetBaseAddress() + Offsets.AircraftJumpImplementation)
    {
        return;
    }

    const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
        [this](const FHookInvocation& Invocation)
        {
            for (auto& [Address, Player] : TrackedPlayers)
            {
                if (Player.AircraftComponentAddress == Invocation.IntegerArguments[0] && !Player.bEliminated)
                {
                    // The native Rotator ABI passes Pitch/Yaw in xmm0 and Roll
                    // in xmm1. Defer spawning until the next held engine tick.
                    std::memcpy(&Player.AircraftJumpRotation.Pitch, &Invocation.FloatArgumentBits[0], sizeof(float) * 2);
                    Player.AircraftJumpRotation.Roll = Invocation.GetFloatArgument(1);
                    Player.bAircraftJumpRequested = true;
                    break;
                }
            }
            return FHookResponse::OverrideWith(0);
        });
    if (Channel != InvalidIndex)
    {
        AircraftJumpHooks.emplace(Slot, Channel);
        UE_LOG_DISPLAY("Aircraft", "The host now handles the native bus jump request");
    }
#endif
}

void FFortAthenaMatch::HandleAircraftExits()
{
    // Once the aircraft phase has ended and every player has left, none of the
    // component queries/RPCs below are needed again for this match.
    if (CurrentPhase != EAthenaGamePhase::Aircraft && std::none_of(TrackedPlayers.begin(), TrackedPlayers.end(),
        [](const auto& Entry) { return Entry.second.AircraftAddress != InvalidRemoteAddress; })) return;
    const bool bNativeFlightEnded = AircraftDirector.IsNative() && GetGameState().GetGamePhase() != EAthenaGamePhase::Aircraft;
    for (auto& [Address, Player] : TrackedPlayers)
    {
        if (Player.bEliminated)
        {
            continue;
        }

        const AFortPlayerControllerAthena Controller(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));
        struct FGetAircraftComponentParameters
        {
            FRemoteAddress ReturnValue = InvalidRemoteAddress;
        } Parameters;

        if (!Player.AircraftComponentAddress)
        {
            Controller.GetObject().InvokeFunction("GetAircraftComponent", &Parameters, sizeof(Parameters));
            Player.AircraftComponentAddress = Parameters.ReturnValue;
        }
        const FObjectHandle Component = EngineRuntime->GetUnrealRuntime().MakeHandle(Player.AircraftComponentAddress);
        if (!Component) continue;
        Player.AircraftComponentAddress = Component.GetAddress();
        InstallAircraftJumpHook(Component);
        struct { bool ReturnValue = false; } InAircraft;
        if (!Component.InvokeFunction("IsInAircraft", &InAircraft, sizeof(InAircraft))) continue;
        const FObjectHandle Aircraft = Component ? Component.GetObjectProperty("CurrentAircraft") : FObjectHandle();
        if (InAircraft.ReturnValue && Aircraft)
        {
            Player.AircraftAddress = Aircraft.GetAddress();
            const auto Location = AActor(Aircraft).GetActorLocation();
            // A destroyed bus can still be referenced by the component and
            // return zero. Keep the last airborne position for forced exits.
            if (std::isfinite(Location.X) && std::isfinite(Location.Y) && std::isfinite(Location.Z) && Location.Z > 500.0f)
            {
                Player.AircraftLocation = Location;
            }
        }

        if (Player.AircraftAddress == InvalidRemoteAddress)
        {
            Player.bAircraftJumpRequested = false;
            continue;
        }
        if (InAircraft.ReturnValue && !Player.bAircraftJumpRequested && !bNativeFlightEnded) continue;

        const AFortPlayerPawnAthena Pawn = Controller.GetPawn();
        if (!InAircraft.ReturnValue && Pawn && Pawn.GetAddress() != Player.PawnAddress)
        {
            Player.AircraftAddress = InvalidRemoteAddress;
            Player.bAircraftJumpRequested = false;
            continue;
        }

        // The Mac jump RPC is a no-op and native end-of-flight spawning can fail.
        // Spawn before ClientExitAircraft so its camera/HUD flow sees a pawn.
        FVector DropLocation = Player.AircraftLocation;
        if (DropLocation.Z <= 500.0f) DropLocation = AircraftDirector.GetFlightStart();
        if (DropLocation.Z <= 500.0f) continue;
        DropLocation.Z -= 500.0f;
        if (!PlayerBootstrap.SpawnSkydiving(Controller, DropLocation))
        {
            UE_LOG_WARNING("Aircraft", Player.PlayerName + " left the bus but no skydiving pawn could be spawned");
            continue;
        }

        if (Player.bAircraftJumpRequested && std::isfinite(Player.AircraftJumpRotation.Pitch) &&
            std::isfinite(Player.AircraftJumpRotation.Yaw) && std::isfinite(Player.AircraftJumpRotation.Roll))
        {
            struct { FRotator NewRotation; bool bResetCamera = true; } Rotation{Player.AircraftJumpRotation};
            Controller.GetObject().SetProperty<FRotator>("ControlRotation", Player.AircraftJumpRotation);
            Controller.GetObject().InvokeFunction("ClientSetRotation", &Rotation, sizeof(Rotation));
        }
        Component.InvokeFunction("ClientExitAircraft");
        LocalVehicleHUD.Refresh(HostController());
        Player.AircraftAddress = InvalidRemoteAddress;
        Player.bAircraftJumpRequested = false;

        AFortPlayerPawnAthena NewPawn = Controller.GetPawn();
        TrackPawn(Player, NewPawn.GetObject());
        NewPawn.SetCanBeDamaged(true);
        if (!PlayerBootstrap.ApplyStartingLoadout(Controller))
        {
            UE_LOG_WARNING("Match", "The skydiving pawn's inventory is incomplete");
        }
        UE_LOG_DISPLAY("Aircraft", Player.PlayerName + " jumped from the bus at " + std::to_string(static_cast<int32>(DropLocation.X)) + "," +
            std::to_string(static_cast<int32>(DropLocation.Y)) + "," + std::to_string(static_cast<int32>(DropLocation.Z)));
    }
}

void FFortAthenaMatch::RefreshPlayerPawns(bool bWatchDeaths)
{
#if FORT_PLATFORM_MAC && !SATURN_PLAYER_ENGINE
    const bool bCheckHits = Settings.bDedicated && Settings.bLateGame && bMatchStarted && !bMatchEnded;
    const uint64 Now = bCheckHits ? FPlatformMisc::GetTimeMilliseconds() : 0;
#endif
    for (auto& [Address, Player] : TrackedPlayers)
    {
        // A player still to drop gets its pawn from the drop, which replaces any other.
        if (Player.bEliminated || Player.bAwaitingLateGameDrop)
        {
            continue;
        }

        const AFortPlayerControllerAthena Controller(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));
        AFortPlayerPawnAthena Pawn = Controller.GetPawn();
        if (bWatchDeaths || (Settings.bDedicated && Settings.bLateGame && Pawn && Pawn.GetAddress() != Player.PawnAddress))
        {
            // A death can unpossess the pawn immediately before discovery.
            const auto Candidate = Pawn ? Pawn.GetObject() : GetTrackedPawn(Player);
            if (Candidate.IsA("FortPlayerPawnAthena")) PawnDeaths.Watch(Candidate);
        }
        if (!Pawn) continue;
#if FORT_PLATFORM_MAC && !SATURN_PLAYER_ENGINE
        if (bCheckHits && Player.bInitialized && Player.ConnectionAddress && Now >= Player.NextHitMeshCheck)
        {
            // Spread the checks across host ticks after a simultaneous drop.
            Player.NextHitMeshCheck = Now + (Player.NextHitMeshCheck ? 500 : 100 * (1 + (Address >> 4) % 5));
            if (FortHitCollision::RefreshGuest(Pawn.GetObject()))
                UE_LOG_DISPLAY("LateGame", "Restored weapon hit collision on " + Pawn.GetObject().GetName());
        }
#endif
        if (Pawn.GetAddress() == Player.PawnAddress)
        {
            continue;
        }

        // The game mode spawns a new pawn for the bus jump: dress it and hand the pickaxe back.
        TrackPawn(Player, Pawn.GetObject());
        PlayerBootstrap.ApplyGameplayAbilities(Pawn);
        PlayerBootstrap.ApplyCosmetics(Controller);
        if (Settings.bLateGame && CurrentPhase == EAthenaGamePhase::Warmup)
        {
            GrantWarmupLoadout(Controller, Player);
        }
        else if (!PlayerBootstrap.ApplyStartingLoadout(Controller))
        {
            UE_LOG_WARNING("Match", "The new pawn's inventory is incomplete");
        }
        Pawn.SetCanBeDamaged(bMatchStarted);
        UE_LOG_DISPLAY("Match", Player.PlayerName + " now controls " + Pawn.GetObject().GetName());
    }
}

void FFortAthenaMatch::RemoveStalePlayers()
{
    std::vector<FRemoteAddress> ToRemove;

    for (const auto& Entry : TrackedPlayers)
    {
        const AFortPlayerControllerAthena Controller(EngineRuntime->GetUnrealRuntime().MakeHandle(Entry.first));

        if (!Controller || Controller.IsDisconnecting())
        {
            ToRemove.push_back(Entry.first);
        }
    }

    for (const FRemoteAddress Address : ToRemove)
    {
        const AFortPlayerControllerAthena Controller(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));

        TeamRoster.RemovePlayer(Controller);

        const auto Entry = TrackedPlayers.find(Address);
        if (Entry != TrackedPlayers.end())
        {
            if (Controller && Entry->second.bEliminated) Controller.GetPlayerState().EnsureSpectatingTarget({});
            UE_LOG_DISPLAY("Match", Entry->second.PlayerName + " left the match");
            if (Entry->second.ConnectionAddress == InvalidRemoteAddress)
            {
                LocalPlayerLeftTimestamp = FPlatformMisc::GetTimeMilliseconds();
            }
            TrackedPlayers.erase(Entry);
            ++SpectatorRosterRevision;
        }
    }
}

void FFortAthenaMatch::ReturnLocalPlayerToLobby()
{
    // The game's own leave flow shows the loading screen but never travels (its game
    // session stays in the Destroying state), and the "disconnect" command re-enters
    // that same flow; kick the player to the front end like the end of a match does.
    if (LocalPlayerLeftTimestamp == 0 || bReturnToLobbyRequested ||
        FPlatformMisc::GetTimeMilliseconds() - LocalPlayerLeftTimestamp < ReturnToLobbyDelayMilliseconds)
    {
        return;
    }

    const AFortPlayerControllerAthena Controller(HostController());
    if (!Controller)
    {
        return;
    }

    bReturnToLobbyRequested = true;
    if (Controller.ClientReturnToMainMenu())
    {
        UE_LOG_DISPLAY("Match", "Returning the local player to the lobby");
    }
    else
    {
        UE_LOG_WARNING("Match", "The local player could not be sent back to the lobby");
    }
}

void FFortAthenaMatch::UpdateEliminationState()
{
    if (!bMatchStarted) return;
    for (auto& Entry : TrackedPlayers)
    {
        // Between the storm start and its turn in the drop, a LateGame player has no pawn without having died.
        if (Entry.second.bEliminated || Entry.second.bAwaitingLateGameDrop)
        {
            continue;
        }

        const AFortPlayerControllerAthena Controller(EngineRuntime->GetUnrealRuntime().MakeHandle(Entry.first));
        if (!Controller)
        {
            continue;
        }

        const AFortPlayerPawnAthena Pawn = Controller.GetPawn();
        // A dying pawn is unpossessed in the frame it dies: a guest's controller then has no pawn and no notification.
        const FObjectHandle LastPawn = Pawn ? FObjectHandle() : GetTrackedPawn(Entry.second);
        if (!IsFinalPlayerDeath(bool(Pawn), Pawn ? Pawn.GetHealth() : 0.0f,
            Pawn && Pawn.GetObject().GetBoolProperty("bIsDBNO"),
            !Pawn && Controller.GetObject().GetBoolProperty("bClientNotifiedOfPawnDied"),
            LastPawn && LastPawn.GetBoolProperty("bIsDying")))
        {
            continue;
        }

        Entry.second.bEliminated = true;
        ++SpectatorRosterRevision;
        Entry.second.AircraftAddress = InvalidRemoteAddress;
        Entry.second.bAircraftJumpRequested = false;
        // The victim's pawn names its killer (death instigator), the listen player's included: hand over the dying one.
        const FObjectHandle VictimPawn = Pawn ? Pawn.GetObject() : LastPawn;
        RecordKillReward(KillFeed.ReportElimination(Controller.GetPlayerState().GetObject(), VictimPawn, GetReportedKiller(Controller.GetObject())));
        TeamRoster.SetPlayerEliminated(Controller, true);
        RemoveFromNativeAlivePlayers(Controller);

        // A duo/squad member can spectate while teammates are still alive. The
        // final result is sent to the whole team only when its last member dies.
        if (TeamRoster.IsTeamEliminated(Entry.second.TeamIndex))
        {
            // Rank 1 selects the native victory screen, even in a solo diagnostic
            // world with no opponents. A death must use the elimination screen.
            const int32 Place = std::max(2, TeamRoster.GetAliveTeamCount() + AIDirector.GetAliveTeamCount() + 1);
            for (auto& [Address, Teammate] : TrackedPlayers)
            {
                if (Teammate.TeamIndex != Entry.second.TeamIndex || Teammate.bMatchResultSent) continue;
                AFortPlayerControllerAthena TeamController(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));
                TeamController.SendMatchResult(Place, GetConnectedPlayerCount() + AIDirector.GetSpawnedCount(), false);
                if (Settings.bLateGame) LateGame.SetPlace(Teammate.AccountId, Place);
                Teammate.bMatchResultSent = true;
            }
        }

#if FORT_PLATFORM_MAC
        else if (Entry.second.bInitialized && !Controller.IsDisconnecting()) DropRebootCard(Controller, VictimPawn);
#endif

        UE_LOG_DISPLAY("Match", Entry.second.PlayerName + " was eliminated, " + std::to_string(GetAlivePlayerCount()) + " players remain");
    }
}

#if FORT_PLATFORM_MAC
void FFortAthenaMatch::InstallRebootVanHook()
{
    if (!FortLateGame::UsesRebootVans(Settings.TeamSize, Settings.bLateGame) || RebootVanChannel != InvalidIndex) return;
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    const auto& Image = Runtime.GetImage();
    if (Image.GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
    const auto Base = Image.GetBaseAddress();
    for (const auto RVA : {RebootVanTimerRVA, FinishVanInteractionRVA, RemoveRebootCardRVA, SetRebootInProgressRVA})
        if (Image.FindDeclaredFunctionStart(Base + RVA) != Base + RVA) return;

    RebootVanChannel = Runtime.GetBridge().InstallPaddedStubHook(Base + RebootVanTimerRVA, EHookDispatchMode::Blocking,
        [this](const FHookInvocation& Hit) {
            const auto& Runtime = EngineRuntime->GetUnrealRuntime();
            const auto Van = Runtime.MakeHandle(Hit.IntegerArguments[0]);
            // Possession and inventory changes run from the match tick after the timer returns.
            PendingReboots.push_back({Runtime.ReadWeakObjectReference(Van), Van.GetProperty<uint8>("ActiveTeam")});
            return FHookResponse::OverrideWith(0);
        });
    if (RebootVanChannel != InvalidIndex)
        Runtime.GetBridge().SetPassThroughWhileServicing(RebootVanChannel, true, true);
}

void FFortAthenaMatch::DropRebootCard(const AFortPlayerControllerAthena& Controller, const FObjectHandle& VictimPawn)
{
    if (RebootVanChannel == InvalidIndex || bMatchEnded || !VictimPawn) return;
    const auto State = Controller.GetPlayerState().GetObject();
    if (!State) return;
    const auto GameState = GetGameState().GetObject();
    // A null pawn queries the playlist. The native pawn-specific check also
    // requires a live controller, which a dying pawn may have already lost.
    struct { FRemoteAddress PlayerPawn = 0; uint8 ReturnValue = 0; } Enabled;
    if (!GameState.InvokeFunction("IsResurrectionEnabled", &Enabled, sizeof(Enabled)) || !Enabled.ReturnValue) return;

    const auto& Runtime = State.GetRuntime();
    const auto Availability = State.GetPropertyAddress("ResurrectionChipAvailable");
    // bResurrectionChipAvailable is the first byte of the replicated struct.
    // The native death ability may already have spawned the card.
    if (!Availability || Runtime.GetMemory().Read<uint8>(Availability)) return;

    const auto CardClass = FortAssets::LoadAssetPath(Runtime,
        "/Game/Athena/Items/EnvironmentalItems/SCMachine/BGA_Athena_SCMachine_Pickup.BGA_Athena_SCMachine_Pickup_C",
        Runtime.FindClass("Class"));
    const auto World = EngineRuntime->GetWorld();
    const auto Transform = FTransform::FromLocation(AActor(VictimPawn).GetActorLocation() + FVector(0.0f, 0.0f, 20.0f));
    const auto Card = World.BeginDeferredSpawnActor(CardClass, Transform, true);
    if (!Card) return;
    // BeginPlay copies this controller's player state, account ID and team and
    // sets up the card's replication and expiry.
    if (!Card.SetObjectProperty("OwnerPlayerController", Controller.GetObject()) || !World.FinishSpawningActor(Card, Transform))
        AActor(Card).DestroyActor();
}

void FFortAthenaMatch::CompleteReboots()
{
    if (PendingReboots.empty()) return;
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    auto& Bridge = Runtime.GetBridge();
    const auto Base = Runtime.GetImage().GetBaseAddress();

    for (const auto& Pending : std::exchange(PendingReboots, {}))
    {
        const auto Van = Runtime.ResolveWeakObjectReference(Pending.Van);
        if (!Van.IsA("BuildingGameplayActorSpawnMachine") || Van.GetProperty<uint8>("ActiveTeam") != Pending.Team) continue;
        const auto Instigator = Runtime.ResolveWeakObjectReference(Van.GetProperty<FWeakObjectPtrView>("InstigatorPC"));
        const auto InstigatorPlayer = TrackedPlayers.find(Instigator.GetAddress());
        const auto Cards = Van.GetArrayProperty("PlayerIdsForResurrection");
        const auto Team = TeamRoster.GetTeamMembers(Pending.Team);
        int32 Rebooted = 0;
        if (bMatchStarted && !bMatchEnded && !TeamRoster.IsTeamEliminated(Pending.Team) &&
            InstigatorPlayer != TrackedPlayers.end() && InstigatorPlayer->second.TeamIndex == Pending.Team &&
            Cards.Data && Cards.ArrayNum > 0 && Cards.ArrayNum <= Cards.ArrayMax && Cards.ArrayNum <= 100)
        {
            const auto Start = Van.GetObjectProperty("ResurrectLocation");
            const auto Location = Start ? AActor(Start).GetActorLocation()
                : AActor(Van).GetActorLocation() + FVector(0.0f, 0.0f, 200.0f);
            for (const auto Address : Team)
            {
                const auto Entry = TrackedPlayers.find(Address);
                if (Entry == TrackedPlayers.end() || !Entry->second.bEliminated) continue;
                const AFortPlayerControllerAthena Controller(Runtime.MakeHandle(Address));
                const auto UniqueId = Controller.GetPlayerState().GetObject().GetPropertyAddress("UniqueId");
                if (Controller.IsDisconnecting() || !HasRebootCard(Runtime, Cards, UniqueId) ||
                    !RebootPlayer(Entry->second, Controller, Van, Location + FVector(140.0f * Rebooted, 0.0f, 0.0f))) continue;

                ++Rebooted;
                for (const auto Member : Team)
                    if (const auto Component = Runtime.MakeHandle(Member).GetObjectProperty("ResurrectionComponent"))
                        Bridge.CallFunction(Base + RemoveRebootCardRVA, {Component.GetAddress(), UniqueId});
            }
        }
        // Drop the progress flag on every squad member, including a player whose spawn failed.
        for (const auto Address : Team)
            if (const auto Component = Runtime.MakeHandle(Address).GetObjectProperty("ResurrectionComponent"))
                Bridge.CallFunction(Base + SetRebootInProgressRVA, {Component.GetAddress(), 0});
        if (Rebooted)
        {
            uint8 Complete = 3; // ESpawnMachineState::Complete
            Van.InvokeFunction("SetSpawnMachineState", &Complete, sizeof(Complete));
        }
        // Removes the native timer and delegate and dispatches the van's completion Blueprint.
        Bridge.CallFunction(Base + FinishVanInteractionRVA, {Van.GetAddress(), Pending.Team});
    }
}

bool FFortAthenaMatch::RebootPlayer(FTrackedPlayer& Player, const AFortPlayerControllerAthena& Controller,
    const FObjectHandle& Van, const FVector& Location)
{
    if (!Player.bInitialized || Player.bMatchResultSent) return false;
    const auto PC = Controller.GetObject();
    const auto State = Controller.GetPlayerState().GetObject();
    const bool bWasSpectating = State.GetBoolProperty("bIsSpectator");
    State.SetBoolProperty("bIsSpectator", false);
    if (!PlayerBootstrap.SpawnAndPossess(Controller, Location))
    {
        State.SetBoolProperty("bIsSpectator", bWasSpectating);
        return false;
    }

    PC.SetBoolProperty("bClientNotifiedOfPawnDied", false);
    PC.SetObjectProperty("PlayerToSpectateOnDeath", {});
    Controller.GetPlayerState().EnsureSpectatingTarget({});
    auto Playing = PC.GetRuntime().CreateName("Playing");
    PC.InvokeFunction("ClientGotoState", &Playing, sizeof(Playing));

    KillFeed.ResetPlayerDeath(State);
    State.SetProperty<int32>("RebootCounter", State.GetProperty<int32>("RebootCounter") + 1);
    State.InvokeFunction("OnRep_RebootCounter");
    AActor(State).ForceNetUpdate();

    auto Pawn = Controller.GetPawn();
    Pawn.SetCanBeDamaged(true);
    Pawn.SetHealth(100.0f);
    Pawn.SetShield(0.0f);
    const FFortInventory Inventory(Controller);
    Inventory.ClearInventory();
    PlayerBootstrap.ApplyStartingLoadout(Controller);
    if (const auto Weapon = Van.GetObjectProperty("WeapontoGive"))
        Inventory.AddItem(Weapon, 1, FFortLoot::GetClipSize(Weapon));
    if (const auto Materials = Van.GetObjectProperty("MatsToGive"))
        Inventory.AddItem(Materials, Van.GetProperty<int32>("MatNumberToGive"));
    if (const auto Ammo = Van.GetObjectProperty("AmmoToGive"))
        Inventory.AddItem(Ammo, Van.GetProperty<int32>("AmmoNumberToGive"));

    TrackPawn(Player, Pawn.GetObject());
    Player.SpectatorRefresh = {};
    Player.SpawnTimeMilliseconds = FPlatformMisc::GetTimeMilliseconds();
    Player.PossessionRetries = 0;
    Player.bEliminated = false;
    TeamRoster.SetPlayerEliminated(Controller, false);
    AddToNativeAlivePlayers(Controller);
    ++SpectatorRosterRevision;
    UE_LOG_DISPLAY("Reboot", Player.PlayerName + " returned at a Reboot Van");
    return true;
}
#endif

void FFortAthenaMatch::RecordKillReward(const FObjectHandle& CreditedKiller)
{
    // The Arena points HUD shows elimination points from the team's kill score.
    if (Settings.bArena && CreditedKiller) KillFeed.ReportTeamKill(GetGameState(), CreditedKiller);
    if (!bMatchStarted || bMatchEnded || CurrentPhase == EAthenaGamePhase::EndGame || !CreditedKiller) return;
    if (Settings.bLateGame) LateGame.OnElimination(CreditedKiller);
    // A player state's owner is its controller; a bot's is not a player controller.
    const auto Owner = CreditedKiller.GetObjectProperty("Owner");
    XPEvents.RecordElimination(Owner);
    if (Owner && !CreditedKiller.GetBoolProperty("bIsABot") && (!Settings.bArena || Settings.bLateGame) && Settings.TeamSize <= 2)
    {
        const auto Found = TrackedPlayers.find(Owner.GetAddress());
        if (Found != TrackedPlayers.end() && !Found->second.AccountId.empty())
        {
            auto& P = Found->second;
            const auto& Kill = KillFeed.GetLastKill();
            const auto Weapon = FortQuests::WeaponCategory(Kill.WeaponName);
            auto Credit = [&](std::string Key, int32 Goal = 1) {
                auto& Count = P.FeatKills[Key];
                if (Count >= Goal || ++Count <= P.FeatCounts[Key]) return;
                FeatReports[P.AccountId][Key] = P.FeatCounts[Key] = Count;
                if (Count != Goal) return;
                if (Key.starts_with("kill_manyweapons_"))
                    for (int I = 0; I < 6; ++I) if (!P.FeatKills["kill_manyweapons_obj" + std::to_string(I)]) return;
                const auto Name = "quest_s13_feat_" + Key.substr(0, Key.rfind("_obj"));
                P.FeatUpdates.push_back({"/Game/Athena/Items/Quests/Feats/Season13/" + Name + "." + Name,
                    "quest_s13_feat_" + Key, Count, 1, true, true});
            };
            if (Weapon == "pickaxe") Credit("kill_pickaxe_obj0");
            if (Kill.Gliding) Credit("kill_gliding_obj0");
            if (Kill.WeaponName.starts_with("WID_Shotgun_Charge_")) Credit("kill_chargeshotgun_singlematch_obj0", 4);
            const char* Types[] = {"pistol","smg","pickaxe","shotgun","assault","sniper"};
            for (int I = 0; I < 6; ++I) if (Weapon == Types[I]) Credit("kill_manyweapons_obj" + std::to_string(I));
        }
    }
    const auto LocalController = HostController();
    if (LocalController && CreditedKiller == LocalController.GetObjectProperty("PlayerState") && !CreditedKiller.GetBoolProperty("bIsABot"))
    {
        ++LocalPlayerRewards.Kills;
        const auto& Kill = KillFeed.GetLastKill();
        FortQuests::FEvent Event;
        Event.Stat = FortQuests::EStat::Kill;
        Event.Weapon = FortQuests::WeaponCategory(Kill.WeaponName);
        Event.Rarity = FortQuests::WeaponRarity(Kill.WeaponName);
        Event.DistanceMeters = Kill.Distance / 100.0f;
        RecordQuestEvent(LocalController, Event);
    }
    LocalPlayerRewards.Xp = XPEvents.GetMatchXp(LocalController);
}

void FFortAthenaMatch::TickXPEvents()
{
    std::vector<FFortLoot::FSearchedContainer> Searched;
    ServerGameplay.GetLoot().TakeSearchedContainers(Searched);
    if (bMatchStarted && !bMatchEnded && (!Settings.bArena || Settings.bLateGame) && Settings.TeamSize <= 2)
    {
        const float Now = GetMatchTimeSeconds();
        bool Read = false;
        for (auto& [Address, P] : TrackedPlayers)
        {
            if (!P.bInitialized || P.AccountId.empty() || (P.FeatUpdates.empty() && (Read || Now < P.NextFeatRead))) continue;
            const AFortPlayerControllerAthena PC(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));
            if (!PC || PC.IsDisconnecting()) continue;
            // At most one player's native list per tick. Never merge another player's manager into this profile.
            if (!Read && Now >= P.NextFeatRead)
            {
                Read = true;
                P.NextFeatRead = Now + 2.0f;
                FFortQuestHud::ReadFeats(PC.GetObject(), [&](const std::string& Key, int32 Saved, int32 Current, int32 Goal, bool Notify) {
                    if (Key.starts_with("athenarank_") || Key == "land_firsttime_obj0") return;
                    const auto Base = P.FeatBaseline.try_emplace(Key, Saved).first->second;
                    if (Current - Base <= P.FeatCounts[Key]) return;
                    FeatReports[P.AccountId][Key] = P.FeatCounts[Key] = Current - Base;
                    // Fortnite already handled most popups. Forward only a completed, unannounced quest.
                    if (!Notify) return;
                    const auto Stem = Key.substr(0, Key.rfind("_obj"));
                    const auto Name = "quest_s13_feat_" + (Stem == "cb_complete" ? std::string("cb_completed") : Stem);
                    const auto Path = "/Game/Athena/Items/Quests/Feats/Season13/" + Name + "." + Name;
                    for (const auto& Update : P.FeatUpdates) if (Update.QuestPath == Path) return;
                    P.FeatUpdates.push_back({Path, "quest_s13_feat_" + Key, Current, 1, true, true});
                }, &P.FeatCursor);
                if (P.FeatCursor) P.NextFeatRead = Now + 0.15f;
            }
            for (const auto& Update : std::exchange(P.FeatUpdates, {}))
                if (QuestHud.ShowUpdate(PC.GetObject(), Update) && Update.bQuestCompleted)
                    P.FeatWindow.Sent(GetMatchTimeSeconds());
        }
    }
    // The owning controller sends the existing quest update to its own HUD, including on dedicated servers.
    if (bMatchStarted && !bMatchEnded && (CurrentPhase == EAthenaGamePhase::Aircraft || CurrentPhase == EAthenaGamePhase::SafeZones)
        && (!Settings.bArena || Settings.bLateGame) && Settings.TeamSize <= 2)
    {
        for (auto& [Address, Player] : TrackedPlayers)
        {
            if (!Player.bInitialized || Player.bEliminated || Player.bAwaitingLateGameDrop || Player.AircraftAddress ||
                Player.Landing.Shown || Player.Landing.Attempts >= 3 || Player.AccountId.empty()) continue;
            const AFortPlayerControllerAthena PC(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));
            if (!PC || PC.IsDisconnecting()) continue;
            const auto Pawn = PC.GetPawn();
            if (!Pawn || Pawn.GetHealth() <= 0) continue;
            const auto Object = Pawn.GetObject();
            const auto Movement = Object.GetObjectProperty("CharacterMovement");
            if (!Movement) continue;
            const auto Mode = static_cast<EMovementMode>(Movement.GetProperty<uint8>("MovementMode"));
            const bool Grounded = Mode == EMovementMode::Walking || Mode == EMovementMode::Swimming ||
                (Mode == EMovementMode::Custom && Movement.GetProperty<uint8>("CustomMovementMode") == 10);
            if (Player.Landing.Observe(Object.GetBoolProperty("bIsSkydiving") || Object.GetBoolProperty("bIsParachuteOpen"), Grounded))
            {
                const auto& Ids = PlayerBootstrap.CosmeticsFor(PC).Ids;
                const auto Character = Ids.find("Character");
                if (Character != Ids.end() && Character->second == "CID_776_Athena_Commando_M_ProfessorPup")
                {
                    FeatReports[Player.AccountId]["land_kit_obj0"] = Player.FeatCounts["land_kit_obj0"] = 1;
                    QuestHud.ShowUpdate(PC.GetObject(), {
                        "/Game/Athena/Items/Quests/Feats/Season13/quest_s13_feat_land_kit.quest_s13_feat_land_kit",
                        "quest_s13_feat_land_kit_obj0", 1, 1, true, true});
                }
                if (std::find(Settings.LandingFeats.begin(), Settings.LandingFeats.end(), Player.AccountId) == Settings.LandingFeats.end())
                {
                    Player.Landing.Shown = true;
                    continue;
                }
                LandedAccounts.push_back(Player.AccountId);
            }
            if (!Player.Landing.Landed) continue;
            static const FortQuests::FObjectiveUpdate Update{
                "/Game/Athena/Items/Quests/Feats/Season13/quest_s13_feat_land_firsttime.quest_s13_feat_land_firsttime",
                "quest_s13_feat_land_firsttime_obj0", 1, 1, true, true};
            ++Player.Landing.Attempts;
            Player.Landing.Shown = QuestHud.ShowUpdate(PC.GetObject(), Update);
        }
    }
    if (!Quests.IsEmpty())
    {
        const auto LocalController = HostController();
        // The quest list on the left and each counted objective, as a game server reports them to the player's quest manager.
        if (LocalController && bMatchStarted) QuestHud.ShowList(LocalController);
        for (const auto& Update : Quests.TakeUpdates())
            if (LocalController) QuestHud.ShowUpdate(LocalController, Update);
        for (const auto& [Path, Xp] : std::exchange(CompletedQuests, {}))
            if (LocalController) XPEvents.AwardQuest(LocalController, Path, Xp);
    }
    const AFortGameStateAthena GameState = GetGameState();
    if (!bMatchStarted || bMatchEnded || CurrentPhase == EAthenaGamePhase::EndGame || !GameState) return;
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    for (const auto& Search : Searched)
        if (const auto Pawn = Runtime.ResolveWeakObjectReference(Search.Pawn))
        {
            const auto Controller = Pawn.GetObjectProperty("Controller");
            XPEvents.RecordSearch(Controller, Search.Source, Search.bLlama);
            if (Search.Source == EFortPickupSource::Chest || Search.Source == EFortPickupSource::AmmoBox)
            {
                FortQuests::FEvent Event;
                Event.Stat = Search.Source == EFortPickupSource::Chest ? FortQuests::EStat::Chest : FortQuests::EStat::AmmoBox;
                RecordQuestEvent(Controller, Event);
            }
        }

    std::vector<FObjectHandle> Alive;
    for (const auto& [Address, Player] : TrackedPlayers)
        if (Player.bInitialized && !Player.bEliminated) Alive.push_back(Runtime.MakeHandle(Address));
    // SafeZonePhase moves to the next circle once the previous one has closed in.
    const int32 StormPhase = GameState.GetObject().GetProperty<uint8>("SafeZonePhase");
    if (StormPhase > LastXPStormPhase)
    {
        if (LastXPStormPhase >= 1)
            for (const auto& Player : Alive)
            {
                XPEvents.RecordStormCircle(Player);
                FortQuests::FEvent Event;
                Event.Stat = FortQuests::EStat::Storm;
                RecordQuestEvent(Player, Event);
            }
        LastXPStormPhase = StormPhase;
    }
    const int32 PlayersLeft = GetAlivePlayerCount() + GetAliveBotCount();
    if (LastXPPlayersLeft != InvalidIndex && PlayersLeft < LastXPPlayersLeft)
        for (const auto& Player : Alive) XPEvents.RecordPlayersLeft(Player, LastXPPlayersLeft, PlayersLeft);
    LastXPPlayersLeft = PlayersLeft;
    LocalPlayerRewards.Xp = XPEvents.GetMatchXp(HostController());
}

void FFortAthenaMatch::RecordQuestEvent(const FObjectHandle& Controller, const FortQuests::FEvent& Event)
{
    if (Quests.IsEmpty() || !bMatchStarted || bMatchEnded || CurrentPhase == EAthenaGamePhase::EndGame || !Controller) return;
    const auto LocalController = HostController();
    if (!LocalController || Controller != LocalController) return;
    // Shown from TickXPEvents: harvesting reports from inside its native hook, where loading the quest's definition must not run.
    for (const auto* Quest : Quests.Record(Event))
    {
        UE_LOG_DISPLAY("Quests", "The host player completed " + Quest->Path);
        CompletedQuests.push_back({Quest->Path, Quest->Xp});
    }
}

void FFortAthenaMatch::RemoveFromNativeAlivePlayers(const AFortPlayerControllerAthena& Controller) const
{
#if FORT_PLATFORM_MAC
    const auto GameMode = GetGameMode().GetObject();
    if (GameMode && RemoveAliveController(GameMode.GetRuntime().GetMemory(), GameMode.GetPropertyAddress("AlivePlayers"), Controller.GetAddress()))
        GameMode.SetProperty<int32>("TeamAlivePlayers", TeamRoster.GetAliveTeamCount());
#endif
}

FObjectHandle FFortAthenaMatch::GetReportedKiller(const FObjectHandle& Controller) const
{
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    const auto Report = Controller.GetPropertyAddress("PlayerDeathReport");
    if (Report == InvalidRemoteAddress) return {};
    // Only reuse the type. Read the actual killer from this controller on every call.
    auto ReportStruct = Runtime.ResolveWeakObjectReference(DeathReportType);
    if (!ReportStruct)
    {
        ReportStruct = Runtime.FindObject("ScriptStruct FortniteGame.FortPlayerDeathReport");
        if (ReportStruct) DeathReportType = Runtime.ReadWeakObjectReference(ReportStruct);
    }
    const auto KillerField = ReportStruct ? Runtime.FindPropertyInStruct(ReportStruct.GetAddress(), "KillerPlayerState") : FPropertyInfo();
    return Report && KillerField.IsValid() ? Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Report + KillerField.Offset)) : FObjectHandle();
}

void FFortAthenaMatch::TrackPawn(FTrackedPlayer& Player, const FObjectHandle& Pawn) const
{
    Player.EquippedAmmo = {};
    Player.NextHitMeshCheck = 0;
    Player.PawnAddress = Pawn.GetAddress();
    Player.PawnReference = Pawn ? EngineRuntime->GetUnrealRuntime().ReadWeakObjectReference(Pawn) : FWeakObjectPtrView{};
}

FObjectHandle FFortAthenaMatch::GetTrackedPawn(const FTrackedPlayer& Player) const
{
    if (Player.PawnAddress == InvalidRemoteAddress || Player.PawnReference.ObjectIndex < 0) return {};
    const auto Pawn = EngineRuntime->GetUnrealRuntime().ResolveWeakObjectReference(Player.PawnReference);
    return Pawn && Pawn.GetAddress() == Player.PawnAddress ? Pawn : FObjectHandle();
}

void FFortAthenaMatch::RefreshSpectatingPlayers()
{
    if (!Settings.bAllowSpectateAfterDeath || bMatchEnded || bReturnToLobbyRequested) return;
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    TFortSpectatorTargets<FObjectHandle> Targets;
    const auto Scan = [&](auto Add) {
        for (const auto& [Address, Candidate] : TrackedPlayers)
        {
            if (Candidate.bEliminated) continue;
            const AFortPlayerControllerAthena Controller(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));
            const auto Pawn = Controller.GetPawn();
            if (Pawn && Pawn.GetHealth() > 0.0f) Add(Candidate.TeamIndex, Controller.GetPlayerState().GetObject());
        }
    };
    for (auto& [Address, Player] : TrackedPlayers)
    {
        if (!Player.bEliminated || !Player.SpectatorRefresh.IsDue(Now, SpectatorRosterRevision)) continue;
        AFortPlayerControllerAthena Controller(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));
        if (!Controller || Controller.IsDisconnecting()) continue;
        const auto State = Controller.GetPlayerState().GetObject();
        if (!State) continue;
        const auto Finisher = [&]() -> FObjectHandle {
            const auto Killer = GetReportedKiller(Controller.GetObject());
            if (!Killer || Killer == State) return {};
            const AFortPlayerPawnAthena Pawn(Killer.GetObjectProperty("PawnPrivate"));
            return Pawn && Pawn.GetHealth() > 0.0f ? Killer : FObjectHandle{};
        };
        // ServerSpectateActor updates SpectatingTarget when the viewer cycles players.
        const auto Current = State.GetObjectProperty("SpectatingTarget");
        const auto Target = Targets.Select(Player.TeamIndex, Scan, Finisher,
            Settings.bLateGame ? Current : FObjectHandle{});
        const bool bNativeSwitch = Settings.bLateGame && Current && Current == Target;
        const bool bRemote = Player.ConnectionAddress != InvalidRemoteAddress;
        const bool bServerSpectating = Controller.GetObject().GetNameProperty("StateName") == "Spectating" &&
            Current == Target;
        // Repair missing membership even when the camera already follows this player.
        // A guest's reliable ClientGotoState only needs to run on a transition.
        const bool bChangeCamera = !bServerSpectating &&
            Player.SpectatorRefresh.NeedsApply(Target.GetAddress(), bRemote, bServerSpectating, bNativeSwitch);
        const bool bSucceeded = bChangeCamera ? Controller.EnterSpectating(Target)
            : AFortPlayerStateAthena(State).EnsureSpectatingTarget(Target);
        Player.SpectatorRefresh.Record(Now, SpectatorRosterRevision, Target.GetAddress(), bSucceeded);
        if (!bSucceeded && Player.SpectatorRefresh.ShouldWarn(Now))
            UE_LOG_WARNING("Match", "Could not enter spectator mode for " + Player.PlayerName);
    }
}

int32 FFortAthenaMatch::CountPlayersStillJoining(float WarmupElapsedSeconds) const
{
    // A connected guest has no pawn until its game has loaded the world and settled 3 s (GuestLoading), so
    // CountPlayersStillLoading does not see it. A LateGame plan also names the players the VPS seated who have not connected
    // yet: wait for them a minute at most. A match that starts without them sends them back to the lobby.
    int32 Joining = static_cast<int32>(GuestLoading.size());
    if (Settings.bLateGame)
    {
        int32 Missing = 0;
        for (const auto& [AccountId, Plan] : Settings.LateGamePlan.Players)
        {
            const auto Seated = SeatedAt.find(AccountId);
            const float Since = Seated == SeatedAt.end() ? 0.0f : Seated->second;
            if (!SeenAccounts.contains(AccountId) && WarmupElapsedSeconds - Since < FortLateGame::JoinWaitSeconds) ++Missing;
        }
        Joining = std::max(Joining, Missing);
    }
    return Joining;
}

int32 FFortAthenaMatch::CountPlayersStillLoading() const
{
    int32 Loading = 0;
    for (const auto& [Address, Player] : TrackedPlayers)
    {
        // ServerLoadingScreenDropped sets this when the client hides its loading screen.
        const FObjectHandle Controller = EngineRuntime->GetUnrealRuntime().MakeHandle(Address);
        if (Player.bInitialized && !Player.bEliminated && Controller.HasProperty("bLoadingScreenDropped") &&
            !Controller.GetBoolProperty("bLoadingScreenDropped"))
        {
            ++Loading;
        }
    }
    return Loading;
}

bool FFortAthenaMatch::UpdateLateGameRoster(const FAthenaMatchSettings& Updated, bool bClosed)
{
    if (!Settings.bLateGame || !bMatchPrepared || CurrentPhase != EAthenaGamePhase::Warmup || bMatchStarted || bLateGameDropping || bLateGameDropped) return false;
    const float Now = GetMatchTimeSeconds();
    std::map<std::string, int32> Teams;
    for (const auto& [AccountId, Player] : Updated.LateGamePlan.Players)
    {
        Teams[AccountId] = Player.Team;
        // Seated again after leaving: they come back through their loading screen like anyone new.
        if (!Settings.LateGamePlan.Players.contains(AccountId))
        {
            SeatedAt[AccountId] = LastRosterChangeTime = Now;
            SeenAccounts.erase(AccountId);
        }
    }
    Settings.LateGamePlan = Updated.LateGamePlan;
    Settings.LandingFeats = Updated.LandingFeats;
    Settings.ReservedPlayers = Updated.ReservedPlayers;
    Settings.PlayerSettings.PlayerCosmetics = Updated.PlayerSettings.PlayerCosmetics;
    PlayerBootstrap.SetSettings(Settings.PlayerSettings);
    TeamRoster.SetPlannedTeams(Teams);
    LateGame.UpdatePlan(Settings.LateGamePlan);
    // Their weapons load now rather than in the drop.
    LateGame.PreloadItems();
    if (bClosed) Boarding.Close();
    UE_LOG_DISPLAY("LateGame", "The match now seats " + std::to_string(Teams.size()) + " players" + (bClosed ? "; nobody else joins" : ""));
    return true;
}

void FFortAthenaMatch::SetWarmupCountdown(float Elapsed, float Seconds)
{
    // The HUD and the game mode compare these with the server world clock, not ours.
    AFortGameStateAthena GameState = GetGameState();
    if (!GameState) return;
    const float WorldTime = GameState.GetServerWorldTimeSeconds();
    GameState.SetWarmupCountdownStartTime(WorldTime - Elapsed);
    GameState.SetWarmupCountdownEndTime(Settings.NativeWarmupEndTime(WorldTime, Elapsed, Seconds));
}

void FFortAthenaMatch::UpdateWarmupPhase(float CurrentTime)
{
    const int32 ConnectedPlayers = GetConnectedPlayerCount();
    if (Settings.bArena && !CanStartWithHumans(GetConnectedHumanCount()))
    {
        // No elapsed-time or console override can satisfy a missing human.
        // Clear both clocks if a player disconnects during the countdown.
        bWarmupCountdownStarted = false;
        bForceStartRequested = false;
        PhaseStartTime = CurrentTime;
        auto State = GetGameState();
        State.SetWarmupCountdownStartTime(State.GetServerWorldTimeSeconds());
        State.SetWarmupCountdownEndTime(State.GetServerWorldTimeSeconds() + 86400.0f);
        if (CurrentTime - LastHumanWaitLogTime >= 10.0f)
        {
            LastHumanWaitLogTime = CurrentTime;
            UE_LOG_DISPLAY("Arena", "Waiting for two distinct connected human players; no bots or timeout fallback");
        }
        return;
    }

    if (!bForceStartRequested && ConnectedPlayers + GetAliveBotCount() < Settings.MinimumPlayersToStart)
    {
        PhaseStartTime = CurrentTime;
        return;
    }

    // A two-Mac test: bots already fill the minimum, so wait for the remote humans themselves, within a limit.
    if (!Settings.bArena && !bForceStartRequested && !bWarmupCountdownStarted && ConnectedPlayers < Settings.ExpectedHumanPlayers &&
        CurrentTime < Settings.ExpectedHumanWaitSeconds)
    {
        if (CurrentTime - LastHumanWaitLogTime >= 10.0f)
        {
            LastHumanWaitLogTime = CurrentTime;
            UE_LOG_DISPLAY("Match", "Waiting for human players: " + std::to_string(ConnectedPlayers) + "/" + std::to_string(Settings.ExpectedHumanPlayers) +
                " connected, " + std::to_string(static_cast<int32>(Settings.ExpectedHumanWaitSeconds - CurrentTime)) + " s left");
        }
        PhaseStartTime = CurrentTime;
        return;
    }

    const float Countdown = Settings.bLateGame ? Boarding.CountdownSeconds(Settings.WarmupCountdownSeconds) : Settings.WarmupCountdownSeconds;
    // Each player who joins a LateGame late gets their own time to load.
    const float LoadingWaitEnd = SeatedAt.empty() ? Settings.MaximumLoadingWaitSeconds
        : std::max(Settings.MaximumLoadingWaitSeconds, LastRosterChangeTime + FortLateGame::JoinWaitSeconds);
    // CurrentTime counts from the start of warmup.
    if (!bWarmupCountdownStarted)
    {
        const int32 Loading = CountPlayersStillLoading() + CountPlayersStillJoining(CurrentTime);
#if FORT_PLATFORM_MAC
        // Keep asset loading and original spawner initialization in warmup.
        if ((!MapPopulation.IsReady() || AIDirector.IsSpawning()) && CurrentTime < Settings.MaximumLoadingWaitSeconds)
        {
            PhaseStartTime = CurrentTime;
            return;
        }
#endif
        if (!bForceStartRequested && ShouldHoldWarmupForLoading(Loading, CurrentTime, LoadingWaitEnd))
        {
            PhaseStartTime = CurrentTime;
            // A player who joined late is loading: the countdown stays at its last seconds, so the game mode starts nothing itself.
            if (Boarding.IsWindowOver()) SetWarmupCountdown(0.0f, FortLateGame::LatePlayerCountdownSeconds);
            return;
        }
        bWarmupCountdownStarted = true;
        UE_LOG_DISPLAY("Match", (Loading > 0 ? "Stopped waiting for " + std::to_string(Loading) + " players still loading" :
            std::string("Every player finished loading")) + " after " + std::to_string(static_cast<int32>(CurrentTime)) +
            (Settings.bLateGame ? " s; the drop starts in " : " s; the bus leaves in ") + std::to_string(static_cast<int32>(Countdown)) + " s");
    }

    const float Elapsed = CurrentTime - PhaseStartTime;
    SetWarmupCountdown(Elapsed, Countdown);
    if (Settings.bLateGame && Boarding.ShouldAskToClose(Elapsed, Countdown, CurrentTime)) bBoardingRequested = true;
    if (Elapsed < Countdown) return;
    if (Settings.bLateGame && Boarding.HoldForAnswer(CurrentTime)) return;

    // A player who connected during the countdown would be refused once the match starts: wait for it, then count down again
    // (LateGame: only 3 s), within the same loading limit.
    if (!bForceStartRequested && CurrentTime < LoadingWaitEnd &&
        CountPlayersStillJoining(CurrentTime) + (Settings.bLateGame ? CountPlayersStillLoading() : 0) > 0)
    {
        bWarmupCountdownStarted = false;
        PhaseStartTime = CurrentTime;
        if (Settings.bLateGame) SetWarmupCountdown(0.0f, FortLateGame::LatePlayerCountdownSeconds);
        return;
    }

    if (Settings.bArena)
    {
        // The LateGame drop froze the game 0.8 s in all, 0.3 s of it in the drop itself; split the rest.
        FTickSectionTimer Timer("Arena start held the game thread");
        if (!CanStartWithHumans(GetConnectedHumanCount())) return;
        // LateGame never scans the streamed MANG spawner class (FortMapPopulation.h; it crashed a LateGame client).
        MapPopulation.SuppressAI(EngineRuntime->GetWorld(), Settings.bLateGame);
        Timer.Mark("SuppressAI");
        if (MapPopulation.HasLiveAI(EngineRuntime->GetWorld()))
        {
            UE_LOG_ERROR("Arena", "An AI controller could not be removed; arena start refused");
            return;
        }
        Timer.Mark("HasLiveAI");
        // Purge invokes native functions; sample the connections again immediately
        // before native readiness changes rather than using the earlier snapshot.
        if (!CanStartWithHumans(GetConnectedHumanCount())) return;
        auto GameMode = GetGameMode();
        // StartMatch can enter the native aircraft phase before StartStorm gets control.
        if (Settings.bLateGame) GetGameState().SetSkipAircraft(true);
        if (!GameMode.GetObject().SetBoolProperty("bWorldIsReady", true)) return;
        GameMode.StartMatch();
        Timer.Mark("StartMatch");
        Timer.Report(false);
#if FORT_PLATFORM_MAC
        if (GameMode.GetMatchState() != FMatchStateNames::InProgress)
        {
            UE_LOG_ERROR("Arena", "Native StartMatch did not enter InProgress; keeping the arena in warmup");
            return;
        }
#endif
        ArenaStartingHumans = GetConnectedHumanCount();
    }
    bMatchStarted = true;
    bForceStartRequested = false;

#if !FORT_PLATFORM_MAC
    if (Settings.bPlayerBotsEnabled && Settings.PlayerBotCount > 0)
    {
        const int32 FirstBotTeam = TeamRoster.GetFirstTeamIndex() + std::max(TeamRoster.GetAssignedPlayerCount(), 0);
        AIDirector.SpawnPlayerBots(Settings.PlayerBotCount, FirstBotTeam);
    }
    if (Settings.bBossesEnabled)
    {
        AIDirector.SpawnBosses();
    }
#endif

    bHadOpponents = TeamRoster.GetAliveTeamCount() > 1 || GetAliveBotCount() > 0;

    if (Settings.bLateGame)
    {
        StartLateGameDrop();
        return;
    }

    for (const auto& [Address, Player] : TrackedPlayers)
        if (Player.bInitialized && !Player.bEliminated)
            PlayerBootstrap.ResetForAircraft(AFortPlayerControllerAthena(EngineRuntime->GetUnrealRuntime().MakeHandle(Address)));

    SoloBotMaterials.Start(Settings.PlaylistPath, Settings.bArena || Settings.bLateGame,
        GetConnectedHumanCount(), GetAliveBotCount());
    RefreshSoloBotMaterials();

    if (!AircraftDirector.StartNative(GetGameMode().GetObject(), CurrentTime))
    {
        UE_LOG_WARNING("Aircraft", "Falling back to dropping players along a computed flight path");
        std::optional<std::pair<float, float>> PlannedLine;
        if (Settings.BattleRoyalePlan && !Settings.bArena) PlannedLine = std::make_pair(Settings.BattleRoyalePlan->BusHeadingDegrees, Settings.BattleRoyalePlan->BusOffset);
        AircraftDirector.SpawnFlightPath(FVector(0.0f, 0.0f, 0.0f), GetActiveBuildProfile().MapRadius, PlannedLine);
        if (PlannedLine) UE_LOG_DISPLAY("BRPlan", "Fallback bus line from the plan: heading " + std::to_string(static_cast<int32>(PlannedLine->first)));
        AircraftDirector.Start(Settings.AircraftFlightSeconds, CurrentTime);
    }
    else ApplyBattleRoyaleBusPlan();

    for (const auto& Entry : TrackedPlayers)
    {
        const AFortPlayerControllerAthena Controller(EngineRuntime->GetUnrealRuntime().MakeHandle(Entry.first));
        AFortPlayerPawnAthena Pawn = Controller.GetPawn();

        if (Pawn)
        {
            Pawn.SetCanBeDamaged(true);
        }
    }

    TransitionToPhase(EAthenaGamePhase::Aircraft, CurrentTime);
}

void FFortAthenaMatch::GrantWarmupLoadout(const AFortPlayerControllerAthena& Controller, FTrackedPlayer& Player)
{
    const bool bWaitForPossession = Settings.bLateGame && CurrentPhase == EAthenaGamePhase::Warmup &&
        Player.ConnectionAddress != InvalidRemoteAddress;
    if (bWaitForPossession) Player.NextWarmupPickaxeAttempt = FPlatformMisc::GetTimeMilliseconds();
    if (!PlayerBootstrap.ApplyStartingLoadout(Controller, !bWaitForPossession))
        UE_LOG_WARNING("Match", "The player's starting inventory is incomplete");
    if (Settings.bLateGame && CurrentPhase == EAthenaGamePhase::Warmup && !bLateGameDropping && !bLateGameDropped)
        GrantLateGameWarmupMaterials(Controller);
}

void FFortAthenaMatch::GrantLateGameWarmupMaterials(const AFortPlayerControllerAthena& Controller)
{
    // Warmup building is free: the server never charges a piece (bBuildFree), and the HUD shows full stacks so the client
    // never thinks it cannot afford one. The drop clears them and sets the plan's own materials (DropLateGamePlayer).
    SetBuildFree(Controller, true);
    const FFortInventory Inventory(Controller);
    if (!Inventory.IsValid()) return;
    bool bComplete = true;
    for (const auto Type : {EFortResourceType::Wood, EFortResourceType::Stone, EFortResourceType::Metal})
    {
        const int32 Missing = LateGameWarmupMaterials - Inventory.GetResourceCount(Type);
        if (Missing <= 0) continue;
        const auto Definition = Inventory.GetResourceDefinition(Type);
        if (!Definition || !Inventory.GiveItem(Definition, Missing, 1)) bComplete = false;
    }
    Inventory.Update();
    if (!bComplete) UE_LOG_WARNING("LateGame", "Could not show full materials during the warmup");
}

void FFortAthenaMatch::SetBuildFree(const AFortPlayerControllerAthena& Controller, bool bEnabled)
{
    if (!Controller || Controller.GetObject().GetBoolProperty("bBuildFree") == bEnabled) return;
    if (Controller.GetObject().SetBoolProperty("bBuildFree", bEnabled)) AActor(Controller.GetObject()).ForceNetUpdate();
}

void FFortAthenaMatch::EquipWarmupPickaxes()
{
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    for (auto& [Address, Player] : TrackedPlayers)
    {
        if (!Player.NextWarmupPickaxeAttempt || Now < Player.NextWarmupPickaxeAttempt || Player.bEliminated) continue;
        const AFortPlayerControllerAthena Controller(Runtime.MakeHandle(Address));
        const auto Pawn = Controller.GetPawn().GetObject();
        if (!Pawn || Pawn.GetAddress() != Player.PawnAddress || !Controller.HasAcknowledgedPawn()) continue;

        // The guest can now use its replicated inventory. Equipping before ClientRestart has finished can leave it unarmed.
        const FFortInventory Inventory(Controller);
        const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
        if (Weapon && !Weapon.GetBoolProperty("bActorIsBeingDestroyed") &&
            Inventory.FindItemByGuid(Weapon.GetProperty<FGuid>("ItemEntryGuid")).IsValid())
        {
            Player.NextWarmupPickaxeAttempt = 0;
            continue;
        }
        Player.NextWarmupPickaxeAttempt = Now + 1000;
        if (Inventory.IsValid())
        {
            if (!Inventory.FindFirstItemOfClass("FortniteGame.FortWeaponMeleeItemDefinition").IsValid())
                PlayerBootstrap.ApplyStartingLoadout(Controller, false);
            if (PlayerBootstrap.EquipStartingPickaxe(Controller))
            {
                Player.NextWarmupPickaxeAttempt = 0;
                UE_LOG_DISPLAY("LateGame", "Warmup pickaxe equipped for " + Player.PlayerName);
            }
        }
        // Give each tick one equipment attempt, even when many clients finish loading together.
        return;
    }
}

bool FFortAthenaMatch::CanStartWithHumans(int32 Humans) const
{
    return Settings.bLateGame ? Humans >= Settings.MinimumPlayersToStart : FortArena::CanStart(Humans);
}

void FFortAthenaMatch::StartLateGameDrop()
{
    FTickSectionTimer Timer("LateGame drop held the game thread");
    if (!LateGame.PreloadItems()) UE_LOG_ERROR("LateGame", "Some planned items are missing: inventories will be incomplete");
    Timer.Mark("PreloadItems");
    // The drop replaces every inventory: a warmup loadout still waiting must not land on top of the planned one.
    std::erase_if(PendingLoadouts, [](const FPendingLoadout& Pending) { return Pending.Kind == EPendingLoadout::Starting; });
    PendingDrops.clear();
    for (auto& [Address, Player] : TrackedPlayers)
    {
        if (!Player.bInitialized || Player.bEliminated) continue;
        PendingDrops.push_back({Address, Player.AccountId});
        Player.bAwaitingLateGameDrop = true;
    }
    // The game mode's phase takes every player out of their warmup pawn, as for boarding a bus: open it first, in the tick
    // that started the match, so the game mode never runs its own bus. The players then wait a frame or a few each, pawnless
    // as on a bus, while the drop gives them their pawns (ContinueLateGameDrop) instead of freezing the game for all of them
    // (about 20 ms per player: 1 s for 50).
    LateGame.StartStorm(GetGameMode(), GetGameState(), static_cast<int32>(PendingDrops.size()));
    Timer.Mark("StartStorm");
    // Their warmup pawns are gone: nothing may read them as the players' pawns any more.
    for (const auto& Pending : PendingDrops)
        if (const auto Found = TrackedPlayers.find(Pending.ControllerAddress); Found != TrackedPlayers.end()) TrackPawn(Found->second, {});
    if (Settings.bDedicated)
    {
        // Opening the bus phase above forced a garbage collection at the end of this frame: not before the drop (FortGarbageCollection.h).
        const auto Viewport = EngineRuntime->GetGameViewportClient();
        if (!Viewport || !UWorld(Viewport).ExecuteConsoleCommand(FortGarbageCollection::AfterDropCommand()))
            UE_LOG_WARNING("LateGame", "The garbage collection before the drop could not be put off");
        Timer.Mark("GarbageCollection");
    }
    bLateGameDropping = true;
    LateGameDropStartTimestamp = FPlatformMisc::GetTimeMilliseconds();
    LateGameDropFrames = 0;
    LateGameDroppedPlayers = 0;
    LateGameDropLongestFrame = 0;
    Timer.Report(false);
}

void FFortAthenaMatch::ContinueLateGameDrop(uint64 BudgetMilliseconds)
{
    if (!Settings.bLateGame || !bLateGameDropping) return;
    // Something else moved the match on (an ended match): the players left in the queue are not dropped any more.
    if (CurrentPhase != EAthenaGamePhase::Warmup || bMatchEnded)
    {
        FinishLateGameDrop(false);
        return;
    }
    FTickSectionTimer Timer("LateGame drop held the game thread");
    const uint64 Started = FPlatformMisc::GetTimeMilliseconds();
    size_t Done = 0;
    while (Done < PendingDrops.size() && (Done == 0 || FPlatformMisc::GetTimeMilliseconds() - Started < BudgetMilliseconds))
    {
        const FPendingDrop Pending = std::move(PendingDrops[Done++]);
        FTrackedPlayer* Player = FindQueuedPlayer(Pending.ControllerAddress, Pending.AccountId);
        if (Player == nullptr) continue;
        DropLateGamePlayer(*Player, AFortPlayerControllerAthena(EngineRuntime->GetUnrealRuntime().MakeHandle(Pending.ControllerAddress)));
        Timer.Mark("Player");
    }
    PendingDrops.erase(PendingDrops.begin(), PendingDrops.begin() + static_cast<std::ptrdiff_t>(Done));
    ++LateGameDropFrames;
    LateGameDropLongestFrame = std::max(LateGameDropLongestFrame, FPlatformMisc::GetTimeMilliseconds() - Started);
    if (PendingDrops.empty()) FinishLateGameDrop(true);
    Timer.Mark("Phase");
    Timer.Report(false);
}

void FFortAthenaMatch::DropLateGamePlayer(FTrackedPlayer& Player, const AFortPlayerControllerAthena& Controller)
{
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    Player.bAwaitingLateGameDrop = false;
    const auto Location = LateGame.GetDropLocation(EngineRuntime->GetWorld().GetObject(), Player.AccountId);
    if (!Location || !PlayerBootstrap.SpawnSkydiving(Controller, *Location))
    {
        UE_LOG_WARNING("LateGame", Player.PlayerName + " could not be dropped");
        return;
    }
    struct { FRemoteAddress ReturnValue = InvalidRemoteAddress; } Component;
    // The bus exit's own step, so the camera and the HUD follow the new pawn.
    if (Controller.GetObject().InvokeFunction("GetAircraftComponent", &Component, sizeof(Component)))
        if (const auto Aircraft = Runtime.MakeHandle(Component.ReturnValue)) Aircraft.InvokeFunction("ClientExitAircraft");
    TrackPawn(Player, Controller.GetPawn().GetObject());
    // Warmup building was free: from the drop on, pieces cost the plan's materials again.
    SetBuildFree(Controller, false);
    // The warmup pickaxe keeps its GUID: each client re-equips it as soon as it gets its new pawn, before the
    // inventory reaches it, and a new GUID was refused as missing (one or two per player at every drop).
    PlayerBootstrap.ResetForAircraft(Controller, true);
    // The reset gave the battle royale's 0 shield: LateGame starts full.
    if (auto Pawn = Controller.GetPawn())
    {
        Pawn.SetShield(LateGame.GetPlan().StartingShield);
        // A player can die before the next once-a-second pass. Remember the controller while possessed.
        if (Settings.bDedicated && Pawn.GetObject().IsA("FortPlayerPawnAthena")) PawnDeaths.Watch(Pawn.GetObject());
    }
    LateGame.OpenGlider(Controller);
    ++LateGameDroppedPlayers;
    // The planned inventory (a third of each player's cost) follows once everyone has a pawn, while they are still high in
    // the air.
    PendingLoadouts.push_back({Controller.GetAddress(), Player.AccountId, EPendingLoadout::LateGame});
}

void FFortAthenaMatch::FinishLateGameDrop(bool bCompleted)
{
    bLateGameDropping = false;
    PendingDrops.clear();
    for (auto& [Address, Player] : TrackedPlayers) Player.bAwaitingLateGameDrop = false;
    bLateGameDropped = true;
    UE_LOG_DISPLAY("LateGame", "Dropped " + std::to_string(LateGameDroppedPlayers) + " players over " + std::to_string(LateGameDropFrames) +
        " frames in " + std::to_string(FPlatformMisc::GetTimeMilliseconds() - LateGameDropStartTimestamp) + " ms (longest frame " +
        std::to_string(LateGameDropLongestFrame) + " ms)" + (bCompleted ? "" : "; the match moved on before the end of the drop"));
    if (!bCompleted) return;
    // A teammate that joined in the last seconds of the warmup, after the previous republication.
    GameMembersRepublishAt = FPlatformMisc::GetTimeMilliseconds() + 1000;
    LocalVehicleHUD.Refresh(HostController());
    TransitionToPhase(EAthenaGamePhase::SafeZones, GetMatchTimeSeconds());
}

FTrackedPlayer* FFortAthenaMatch::FindQueuedPlayer(FRemoteAddress ControllerAddress, const std::string& AccountId)
{
    const auto Found = TrackedPlayers.find(ControllerAddress);
    if (Found == TrackedPlayers.end() || Found->second.AccountId != AccountId || !Found->second.bInitialized || Found->second.bEliminated)
        return nullptr;
    // The controller may have left since the tick that queued it. A new controller can still lack a weak serial: then its
    // spawn name identifies it, as for the Arena's player list.
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    FTrackedPlayer& Tracked = Found->second;
    const AFortPlayerControllerAthena Controller(Runtime.MakeHandle(ControllerAddress));
    if (!Controller || Controller.IsDisconnecting()) return nullptr;
    const bool bSameController = Tracked.ControllerReference.ObjectIndex >= 0
        ? Runtime.ResolveWeakObjectReference(Tracked.ControllerReference) == Controller.GetObject()
        : Controller.GetObject().GetFName() == Tracked.ControllerName;
    return bSameController ? &Tracked : nullptr;
}

void FFortAthenaMatch::RefreshDedicatedPlayers()
{
    if (bMatchEnded) { PlayerUpkeep = {}; return; }
    PlayerUpkeep.Run(TrackedPlayers, [] { return FPlatformMisc::GetTimeMilliseconds(); },
        [&](FRemoteAddress Address, const FTrackedPlayer& Player) {
            if (!FindQueuedPlayer(Address, Player.AccountId)) return;
            const auto Controller = EngineRuntime->GetUnrealRuntime().MakeHandle(Address);
            ServerGameplay.RefreshPlayer(Controller);
            MapDiscovery.Reveal({Controller}, FPlatformMisc::GetTimeMilliseconds());
        });
}

void FFortAthenaMatch::TickFrameWork()
{
    if (!bInitialized || EngineRuntime == nullptr) return;
    // The drop's pawns first: the inventories wait for the last one.
    if (bLateGameDropping)
    {
        ContinueLateGameDrop(LateGameDropBudgetMilliseconds);
        return;
    }
    if (PendingLoadouts.empty())
    {
        if (PlayerUpkeep.Pending()) RefreshDedicatedPlayers();
        return;
    }
    FTickSectionTimer Timer("Inventories held the game thread");
    GrantPendingLoadouts(10);
    Timer.Mark("Loadouts");
    Timer.Report(false);
}

void FFortAthenaMatch::GrantPendingLoadouts(uint64 BudgetMilliseconds)
{
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    const uint64 Started = FPlatformMisc::GetTimeMilliseconds();
    size_t Done = 0;
    while (Done < PendingLoadouts.size() && (Done == 0 || FPlatformMisc::GetTimeMilliseconds() - Started < BudgetMilliseconds))
    {
        const FPendingLoadout Pending = std::move(PendingLoadouts[Done++]);
        FTrackedPlayer* Tracked = FindQueuedPlayer(Pending.ControllerAddress, Pending.AccountId);
        if (Tracked == nullptr) continue;
        const AFortPlayerControllerAthena Controller(Runtime.MakeHandle(Pending.ControllerAddress));
        if (Settings.bLateGame && Pending.Kind == EPendingLoadout::LateGame) LateGame.GrantInventory(Controller, Pending.AccountId);
        else GrantWarmupLoadout(Controller, *Tracked);
    }
    PendingLoadouts.erase(PendingLoadouts.begin(), PendingLoadouts.begin() + static_cast<std::ptrdiff_t>(Done));
}

void FFortAthenaMatch::TickLateGame()
{
    if (!bLateGameDropped) return;
    const auto State = GetGameState();
    LateGame.Tick(GetGameMode(), State);
    if (CurrentPhase != EAthenaGamePhase::SafeZones && CurrentPhase != EAthenaGamePhase::EndGame) return;
    std::vector<FFortLateGame::FLivePlayer> Alive;
    Alive.reserve(TrackedPlayers.size());
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    for (const auto& [Address, Player] : TrackedPlayers)
    {
        if (!Player.bInitialized || Player.bEliminated) continue;
        Alive.push_back({AFortPlayerControllerAthena(Runtime.MakeHandle(Address)), Player.AccountId});
    }
    // Also in the tick that ended the match: a team that left in it gets its place before the final table goes out.
    LateGame.UpdatePlaces(Alive);
    if (CurrentPhase == EAthenaGamePhase::SafeZones) LateGame.SampleDamage(Alive);
    LateGame.TickSurge(Alive, State, CurrentPhase == EAthenaGamePhase::EndGame);
}

void FFortAthenaMatch::UpdateAircraftPhase(float CurrentTime)
{
    TickBattleRoyaleStorm();
    AircraftDirector.Tick(CurrentTime);
    TickBotAircraft(!AircraftDirector.IsFlying());

    if (AircraftDirector.IsFlying())
    {
        return;
    }

    // Players on the native bus jump or are ejected by the game mode itself.
    if (!AircraftDirector.IsNative())
    {
        for (const auto& Entry : TrackedPlayers)
        {
            const AFortPlayerControllerAthena Controller(EngineRuntime->GetUnrealRuntime().MakeHandle(Entry.first));
            DropPlayerFromAircraft(Controller, CurrentTime);
        }
    }

    // With its phase timings restored, the native game mode runs every zone itself;
    // the director would overwrite its SafeZonePhase.
    if (!SafeZoneTiming.IsInstalled())
    {
        SafeZoneDirector.Start(CurrentTime + Settings.SafeZoneStartDelaySeconds);
    }
    TransitionToPhase(EAthenaGamePhase::SafeZones, CurrentTime);
}

void FFortAthenaMatch::TickBotAircraft(bool bFlightOver)
{
    const auto Aircraft = AircraftDirector.GetAircraft();
    const auto GameState = GetGameState();
    if (!GameState) return;
    const float WorldTime = GameState.GetServerWorldTimeSeconds();
    if (!bBotsBoarded && Aircraft && !bFlightOver)
    {
        bBotsBoarded = true;
        // The bus's drop window, in the same server world clock.
        float DropStart = 0.0f, DropEnd = 0.0f;
        Aircraft.InvokeFunction("GetDropStartTime", &DropStart, sizeof(DropStart));
        Aircraft.InvokeFunction("GetDropEndTime", &DropEnd, sizeof(DropEnd));
        if (!std::isfinite(DropStart) || !std::isfinite(DropEnd) || DropEnd <= DropStart || DropEnd < WorldTime)
        {
            DropStart = WorldTime + 5.0f;
            DropEnd = WorldTime + Settings.AircraftFlightSeconds;
        }
        FVector FlightStart = AircraftDirector.GetFlightStart();
        FVector FlightEnd = AircraftDirector.GetFlightEnd();
        // Native flight end is not filled by the external director. Read the
        // shipped flight info rather than planning against the world origin.
        const auto& Runtime = Aircraft.GetRuntime();
        const auto InfoType = Runtime.FindObject("/Script/FortniteGame.AircraftFlightInfo");
        const auto Info = Aircraft.GetPropertyAddress("FlightInfo");
        if (InfoType && Info)
        {
            const auto Speed = Runtime.FindPropertyInStruct(InfoType.GetAddress(), "FlightSpeed");
            const auto Rotation = Runtime.FindPropertyInStruct(InfoType.GetAddress(), "FlightStartRotation");
            if (Speed.IsValid() && Rotation.IsValid())
            {
                const float FlightSpeed = Runtime.GetMemory().Read<float>(Info + Speed.Offset);
                const auto Direction = RotateVector(Runtime.GetMemory().Read<FRotator>(Info + Rotation.Offset), FVector(1, 0, 0));
                FlightStart = AActor(Aircraft).GetActorLocation();
                FlightEnd = FlightStart + Direction * FlightSpeed * std::max(DropEnd - WorldTime, 1.0f);
            }
        }
        const int32 Boarded = AIDirector.BoardAircraft(WorldTime, DropStart, DropEnd, FlightStart, FlightEnd);
        UE_LOG_DISPLAY("Aircraft", std::to_string(Boarded) + " player bots boarded the bus; they jump between " +
            std::to_string(static_cast<int32>(DropStart - WorldTime)) + " and " + std::to_string(static_cast<int32>(DropEnd - WorldTime)) + " s");
    }
    AIDirector.TickAircraft(Aircraft, WorldTime, bFlightOver);
}

void FFortAthenaMatch::KeepWeaponScopesToOwner(const UWorld& World)
{
    // On a listen server an AI controller counts as locally controlled, so a bot's scope
    // could draw on the host's screen. Equipping restricts it already; this catches the
    // rest (guests, natively spawned weapons). A weapon actor never changes owner, so
    // one that is settled costs a single read afterwards instead of seven per second.
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    std::unordered_map<FRemoteAddress, int32> Settled;
    for (const auto& Weapon : World.GetAllActorsOfClass(Runtime.FindClass("FortWeaponRanged")))
    {
        const int32 Index = Weapon.GetInternalIndex();
        const auto Previous = SettledWeaponScopes.find(Weapon.GetAddress());
        if ((Previous != SettledWeaponScopes.end() && Previous->second == Index) || RestrictWeaponScopeToOwner(Weapon))
            Settled.emplace(Weapon.GetAddress(), Index);
    }
    SettledWeaponScopes = std::move(Settled);
}

// The host's side of a guest's movement: when it last accepted a move from the
// guest's game, acknowledged one and corrected the guest. Moves without acks
// leave the guest predicting alone (its saved moves overflow, it drifts or falls).
static std::string DescribeServerMovement(const FUnrealRuntime& Runtime, const UWorld& World, const FObjectHandle& Movement)
{
    // FNetworkPredictionData_Server::ServerTimeStamp, after its vtable.
    constexpr int32 ServerTimeStamp = 0x8;
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    if (!World || !Movement || Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID || Offsets.WorldTimeSeconds < 0 ||
        Offsets.MovementServerPredictionData < 0 || Offsets.MovementLastGoodMoveAckTime < 0 || Offsets.MovementLastAdjustmentTime < 0)
        return "server movement unknown";
    const auto& Memory = Runtime.GetMemory();
    const float Now = Memory.Read<float>(World.GetAddress() + Offsets.WorldTimeSeconds);
    const FRemoteAddress ServerData = Memory.ReadPointer(Movement.GetAddress() + Offsets.MovementServerPredictionData);
    const auto Ago = [Now](float Then) {
        if (!std::isfinite(Then) || Then <= 0.0f) return std::string("never");
        char Text[32];
        std::snprintf(Text, sizeof(Text), "%.1f s ago", std::max(Now - Then, 0.0f));
        return std::string(Text);
    };
    return "last move " + Ago(ServerData ? Memory.Read<float>(ServerData + ServerTimeStamp) : 0.0f) +
        ", ack " + Ago(Memory.Read<float>(Movement.GetAddress() + Offsets.MovementLastGoodMoveAckTime)) +
        ", correction " + Ago(Memory.Read<float>(Movement.GetAddress() + Offsets.MovementLastAdjustmentTime));
}

void FFortAthenaMatch::LogGuestStates()
{
    // A guest that walks on its own screen but stands still here means the host drops
    // its movement; a dressed, visible pawn near the host's own means the host's view is wrong.
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (Now - LastGuestLogTimestamp < 5000) return;
    LastGuestLogTimestamp = Now;
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    const auto LocalPawn = HostController().GetObjectProperty("Pawn");
    const auto Centimeters = [](const FVector& From, const FVector& To) {
        const float X = To.X - From.X, Y = To.Y - From.Y, Z = To.Z - From.Z;
        return static_cast<int32>(std::sqrt(X * X + Y * Y + Z * Z));
    };
    for (auto& [Address, Player] : TrackedPlayers)
    {
        if (!Player.ConnectionAddress || !Player.bInitialized || Player.bEliminated) continue;
        const std::string Who = Player.AccountId.empty() ? Player.PlayerName : Player.AccountId;
        const auto Controller = Runtime.MakeHandle(Address);
        const auto Pawn = Controller ? Controller.GetObjectProperty("Pawn") : FObjectHandle();
        if (!Pawn)
        {
            UE_LOG_WARNING("Guests", Who + " has no pawn on the host");
            Player.bHasLoggedLocation = false;
            continue;
        }
        int32 OutfitMeshes = 0;
        const auto Meshes = Pawn.FindProperty("CharacterPartSkeletalMeshComponents");
        if (Meshes.IsValid() && Meshes.ElementSize == sizeof(FRemoteAddress))
            for (int32 Index = 0; Index < std::min(Meshes.ArrayDim, 16); ++Index)
                if (const auto Mesh = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Pawn.GetAddress() + Meshes.Offset + Index * Meshes.ElementSize)))
                    OutfitMeshes += Mesh.GetObjectProperty("SkeletalMesh") ? 1 : 0;
        const auto Movement = Pawn.GetObjectProperty("CharacterMovement");
        const FVector Location = AActor(Pawn).GetActorLocation();
        std::string Line = Who + ": " + Pawn.GetName() + " at " + std::to_string(static_cast<int32>(Location.X)) + "," +
            std::to_string(static_cast<int32>(Location.Y)) + "," + std::to_string(static_cast<int32>(Location.Z));
        if (Player.bHasLoggedLocation) Line += ", moved " + std::to_string(Centimeters(Player.LastLoggedLocation, Location)) + " cm in 5 s";
        Line += ", movement mode " + std::to_string(Movement ? Movement.GetProperty<uint8>("MovementMode") : 0) + ", " +
            FortGuestSmoothing::Describe(Movement) + ", " +
            std::to_string(OutfitMeshes) + " outfit meshes, " + (Pawn.GetBoolProperty("bHidden") ? "hidden" : "visible");
        if (LocalPawn) Line += ", " + std::to_string(Centimeters(AActor(LocalPawn).GetActorLocation(), Location) / 100) + " m from the host";
        // The host's bullets need this; report it if the pawn lost it since its spawn.
        if (FortAI::EnableWeaponHits(Pawn)) Line += ", weapon hits restored";
        // Outfit parts arrive after the spawn, and significance can turn update-rate optimisation back on.
        const auto Animation = FortGuestSmoothing::ApplyAnimation(Pawn);
        Line += ", animated by its moves (" + std::to_string(Animation.Meshes) + " meshes" +
            (Animation.Changed ? ", " + std::to_string(Animation.Changed) + " taken off the animation budget" : std::string()) + ")";
        // Until its game acknowledges the pawn, the server ignores the guest's moves.
        // The engine resends ClientRestart when the guest asks; resend it from here
        // too if the guest stays silent (at most 6 times, every 5 s).
        const AFortPlayerControllerAthena Guest(Controller);
        if (Guest.HasAcknowledgedPawn())
        {
            Line += ", pawn acknowledged, " + DescribeServerMovement(Runtime, EngineRuntime->GetWorld(), Movement);
        }
        else
        {
            Line += ", pawn not acknowledged by its game yet";
            if (Now - Player.SpawnTimeMilliseconds >= 10000 && Player.PossessionRetries < 6)
            {
                ++Player.PossessionRetries;
                Guest.RetryClientRestart();
                Line += " (ClientRestart resent)";
            }
        }
        UE_LOG_DISPLAY("Guests", Line);
        Player.LastLoggedLocation = Location;
        Player.bHasLoggedLocation = true;
    }
}

void FFortAthenaMatch::DropPlayerFromAircraft(const AFortPlayerControllerAthena& Controller, float CurrentTime) const
{
    if (!Controller)
    {
        return;
    }

    AFortPlayerPawnAthena Pawn = Controller.GetPawn();
    if (!Pawn)
    {
        return;
    }

    FVector DropLocation = AircraftDirector.GetPositionAtTime(CurrentTime);
    DropLocation.Z = GetActiveBuildProfile().SkydiveDropHeight;

    Pawn.TeleportTo(DropLocation, FRotator());
    Pawn.SetMovementMode(EMovementMode::Falling, 0);
}

void FFortAthenaMatch::ReportArenaPlacementPoints()
{
    if (!Settings.bArena || !bMatchStarted || bMatchEnded) return;
    const int32 Remaining = GetAlivePlayerCount();
    for (size_t Index = 0; Index < FortArena::PlacementAwards.size(); ++Index)
    {
        const auto Award = FortArena::PlacementAwards[Index];
        if ((ArenaPlacementMask & (1u << Index)) || !FortArena::EarnedPlacement(ArenaStartingHumans, Remaining, Award.Rank)) continue;
        ArenaPlacementMask |= static_cast<uint8>(1u << Index);
        for (const auto& [Address, Player] : TrackedPlayers)
            if (Player.bInitialized && !Player.bEliminated)
                FortArena::NotifyPlacement(EngineRuntime->GetUnrealRuntime().MakeHandle(Address), Award.Rank, Award.Points);
    }
}

void FFortAthenaMatch::UpdateSafeZonePhase(float CurrentTime)
{
    TickBattleRoyaleStorm();
    SafeZoneDirector.Tick(CurrentTime);
    ReportArenaPlacementPoints();

    if (GetAlivePlayerCount() == 0 && GetAliveBotCount() == 0)
    {
        TransitionToPhase(EAthenaGamePhase::EndGame, CurrentTime);
        return;
    }

    // Alone from the start, there is nobody to outlast: keep playing instead of
    // announcing a victory the moment the bus empties.
    if (!bHadOpponents)
    {
        return;
    }

    if ((TeamRoster.GetAliveTeamCount() <= 1 && GetAliveBotCount() == 0) || (GetAlivePlayerCount() <= 1 && GetAliveBotCount() == 0))
    {
        WinningTeam = TeamRoster.GetLastStandingTeam();
        if (Settings.bLateGame && WinningTeam != InvalidIndex)
        {
            // Solo keeps the engine's team numbers. The scoreboard uses the VPS plan's IDs.
            for (const auto& [Address, Player] : TrackedPlayers)
            {
                if (Player.TeamIndex != WinningTeam || Player.bEliminated) continue;
                LateGame.MarkWinners(LateGame.GetTeamOf(Player.AccountId));
                break;
            }
        }
        AnnounceVictory(WinningTeam, true);
        TransitionToPhase(EAthenaGamePhase::EndGame, CurrentTime);
    }
}

void FFortAthenaMatch::UpdateEndGamePhase(float CurrentTime)
{
    if (bMatchEnded)
    {
        return;
    }

    const bool Ending = CurrentTime - PhaseStartTime >= Settings.EndOfMatchDelaySeconds;
    for (auto& [Address, Player] : TrackedPlayers)
    {
        const int Total = Player.FeatWindow.Take(CurrentTime, Ending);
        if (!Total) continue;
        AFortPlayerControllerAthena PC(EngineRuntime->GetUnrealRuntime().MakeHandle(Address));
        if (PC && !PC.IsDisconnecting() && PC.GetPlayerState() && PC.GetPlayerState().GetAccountId() == Player.AccountId)
            PC.SendMatchResult(1, Total, true);
    }
    if (!Ending) return;

    AFortGameModeAthena GameMode = GetGameMode();
    if (GameMode)
    {
        GameMode.EndMatch();
    }

    bMatchEnded = true;
    UE_LOG_DISPLAY("Match", "Match finished");
}

void FFortAthenaMatch::AnnounceVictory(int32 InWinningTeam, bool bGrantRewards)
{
    for (auto& Entry : TrackedPlayers)
    {
        // A connected duo/squad teammate shares the win even when eliminated.
        if (InWinningTeam == InvalidIndex || Entry.second.TeamIndex != InWinningTeam || Entry.second.bMatchResultSent)
        {
            continue;
        }

        const AFortPlayerControllerAthena Controller(EngineRuntime->GetUnrealRuntime().MakeHandle(Entry.first));
        if (!Controller)
        {
            continue;
        }

        AFortPlayerStateAthena PlayerState = Controller.GetPlayerState();
        if (PlayerState)
        {
            PlayerState.SetPlace(1);
        }

        const int Total = GetConnectedPlayerCount() + AIDirector.GetSpawnedCount();
        if (!bGrantRewards || !Entry.second.FeatWindow.Defer(GetMatchTimeSeconds(), Total))
        {
            AFortPlayerControllerAthena MutableController = Controller;
            MutableController.SendMatchResult(1, Total, true);
        }
        // Reserve a deferred win too, so a subsequent elimination cannot replace it.
        Entry.second.bMatchResultSent = true;

        // Console-forced endings and a diagnostic world without opponents do
        // not grant a win reward. Only the regular last-team-standing path does.
        if (bGrantRewards && bMatchStarted && !bMatchEnded && bHadOpponents && CurrentPhase == EAthenaGamePhase::SafeZones)
        {
            XPEvents.RecordVictory(Controller.GetObject());
            if ((!Settings.bArena || Settings.bLateGame) && Settings.TeamSize <= 2 && !Entry.second.AccountId.empty())
            {
                const int32 Kills = Controller.GetObject().GetObjectProperty("PlayerState").GetProperty<int32>("KillScore");
                if (!Settings.bLateGame && Controller.GetObject() != HostController())
                    FeatReports[Entry.second.AccountId]["win"] = 1 + std::clamp(Kills, 0, 1000);
                const std::string Prefix = Settings.TeamSize == 2 ? "athenarank_duo_" : "athenarank_solo_";
                std::vector<FortQuests::FObjectiveUpdate> Updates;
                FFortQuestHud::ReadFeats(Controller.GetObject(), [&](const std::string& Key, int32 Saved, int32 Current, int32 Goal, bool) {
                    if (!Key.starts_with(Prefix) || Current >= Goal || Current != Saved || (Key == "athenarank_solo_10elims_obj0" && Kills < 10)) return;
                    const auto Name = "quest_s13_feat_" + Key.substr(0, Key.rfind("_obj"));
                    Updates.push_back({"/Game/Athena/Items/Quests/Feats/Season13/" + Name + "." + Name,
                        "quest_s13_feat_" + Key, Current + 1, 1, Current + 1 == Goal, Current + 1 == Goal});
                });
                for (const auto& Update : Updates) QuestHud.ShowUpdate(Controller.GetObject(), Update);
            }
            if (Controller.GetObject() == HostController())
            {
                LocalPlayerRewards.bVictory = true;
                LocalPlayerRewards.Xp = XPEvents.GetMatchXp(Controller.GetObject());
            }
        }

        UE_LOG_DISPLAY("Match", Entry.second.PlayerName + " won the match on team " + std::to_string(InWinningTeam));
    }
}

void FFortAthenaMatch::ForceStartMatch()
{
    if (Settings.bArena || CurrentPhase != EAthenaGamePhase::Warmup)
    {
        return;
    }

    PhaseStartTime = GetMatchTimeSeconds() - Settings.WarmupCountdownSeconds;
    bForceStartRequested = true;
    UE_LOG_DISPLAY("Match", "Warmup skipped by request");
}

void FFortAthenaMatch::ForceEndMatch()
{
    WinningTeam = TeamRoster.GetLastStandingTeam();
    AnnounceVictory(WinningTeam, false);

    TransitionToPhase(EAthenaGamePhase::EndGame, GetMatchTimeSeconds());
    PhaseStartTime -= Settings.EndOfMatchDelaySeconds;
}

void FFortAthenaMatch::SeedFromBattleRoyalePlan()
{
    if (!Settings.BattleRoyalePlan || Settings.bArena) return;
    using namespace FortBattleRoyale;
    const FPlan& Plan = *Settings.BattleRoyalePlan;
    // Loot rolls, bot looks, landings and behaviour: the host no longer chooses any of them.
    ServerGameplay.GetLoot().SetSeed(StreamSeed(Plan.Seed, ToUnderlying(EStream::Loot)));
    AIDirector.SetSeed(StreamSeed(Plan.Seed, ToUnderlying(EStream::BotDirector)), StreamSeed(Plan.Seed, ToUnderlying(EStream::BotBehavior)));
    SafeZoneDirector.SetSeed(StreamSeed(Plan.Seed, ToUnderlying(EStream::Storm)));
    AircraftDirector.SetSeed(StreamSeed(Plan.Seed, ToUnderlying(EStream::Bus)));
    UE_LOG_DISPLAY("BRPlan", "Following the VPS plan " + Plan.PlanHash.substr(0, 12) + ": " + std::to_string(Settings.PlayerBotCount) + " bots, " +
        std::to_string(Plan.Centers.size()) + " storm centres, bus heading " + std::to_string(static_cast<int32>(Plan.BusHeadingDegrees)));
}

void FFortAthenaMatch::ApplyBattleRoyaleBusPlan()
{
#if FORT_PLATFORM_MAC
    if (!Settings.BattleRoyalePlan || Settings.bArena || !AircraftDirector.IsNative()) return;
    const auto& Plan = *Settings.BattleRoyalePlan;
    const auto Aircraft = AircraftDirector.GetAircraft();
    const auto GameState = GetGameState();
    if (!Aircraft || !GameState) return;
    const auto& Runtime = Aircraft.GetRuntime();
    const auto InfoType = Runtime.FindObject("/Script/FortniteGame.AircraftFlightInfo");
    const FRemoteAddress Info = Aircraft.GetPropertyAddress("FlightInfo");
    if (!InfoType || !Info)
    {
        UE_LOG_WARNING("BRPlan", "The bus has no flight info: the game's own line stays");
        return;
    }
    const auto Location = Runtime.FindPropertyInStruct(InfoType.GetAddress(), "FlightStartLocation");
    const auto Rotation = Runtime.FindPropertyInStruct(InfoType.GetAddress(), "FlightStartRotation");
    const auto Speed = Runtime.FindPropertyInStruct(InfoType.GetAddress(), "FlightSpeed");
    const auto Duration = Runtime.FindPropertyInStruct(InfoType.GetAddress(), "TimeTillFlightEnd");
    if (!Location.IsValid() || !Rotation.IsValid() || !Speed.IsValid() || !Duration.IsValid())
    {
        UE_LOG_WARNING("BRPlan", "The bus flight info lacks a field: the game's own line stays");
        return;
    }
    const auto& Memory = Runtime.GetMemory();
    const FVector NativeStart = Memory.Read<FVector>(Info + Location.Offset);
    const FRotator NativeRotation = Memory.Read<FRotator>(Info + Rotation.Offset);
    const float Length = Memory.Read<float>(Info + Speed.Offset) * Memory.Read<float>(Info + Duration.Offset);
    // The drop zone the game draws the line across (UseAircraftDropZoneBox).
    FObjectHandle MapInfo = GameState.GetMapInfo();
    const FBox2DView Zone = MapInfo ? MapInfo.GetProperty<FBox2DView>("AircraftDropZone") : FBox2DView{};
    if (!std::isfinite(Length) || Length <= 0.0f || !Zone.bIsValid || Zone.Min.X >= Zone.Max.X || Zone.Min.Y >= Zone.Max.Y)
    {
        UE_LOG_WARNING("BRPlan", "No usable drop zone or flight length: the game's own bus line stays");
        return;
    }
    const FortBattleRoyale::FPoint Center{(Zone.Min.X + Zone.Max.X) / 2.0f, (Zone.Min.Y + Zone.Max.Y) / 2.0f};
    const float HalfSize = std::min(Zone.Max.X - Zone.Min.X, Zone.Max.Y - Zone.Min.Y) / 2.0f;
    const auto Line = FortBattleRoyale::PlanBusLine(Center, HalfSize, Length, Plan.BusHeadingDegrees, Plan.BusOffset);
    const FVector Start(Line.Start.X, Line.Start.Y, NativeStart.Z);
    FRotator Rotator = NativeRotation;
    Rotator.Yaw = Line.YawDegrees;
    // The bus flies from its flight info; its actor and the drop window follow from the same fields.
    Memory.Write<FVector>(Info + Location.Offset, Start);
    Memory.Write<FRotator>(Info + Rotation.Offset, Rotator);
    AActor(Aircraft).SetActorLocation(Start);
    struct { FRotator NewRotation; uint8 bTeleportPhysics = 1; uint8 ReturnValue = 0; uint8 Padding[2] = {}; } Turn{Rotator};
    Aircraft.InvokeFunction("K2_SetActorRotation", &Turn, sizeof(Turn));
    AircraftDirector.SetFlightStart(Start);
    UE_LOG_DISPLAY("BRPlan", "Bus line from the plan: " + std::to_string(static_cast<int32>(Start.X)) + "," + std::to_string(static_cast<int32>(Start.Y)) +
        " heading " + std::to_string(static_cast<int32>(Line.YawDegrees)) + " (game's: " + std::to_string(static_cast<int32>(NativeStart.X)) + "," +
        std::to_string(static_cast<int32>(NativeStart.Y)) + " heading " + std::to_string(static_cast<int32>(NativeRotation.Yaw)) + "), " +
        std::to_string(GameState.GetObject().GetArrayProperty("TeamFlightPaths").ArrayNum) + " team flight paths");
#endif
}

void FFortAthenaMatch::TickBattleRoyaleStorm()
{
    if (!Settings.BattleRoyalePlan || Settings.bArena) return;
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (Now < NextPlannedStormCheck) return;
    NextPlannedStormCheck = Now + 100;
    const auto Mode = GetGameMode().GetObject();
    const auto Indicator = Mode ? Mode.GetObjectProperty("SafeZoneIndicator") : FObjectHandle();
    if (!Indicator) return;
    const int32 ModePhase = Mode.GetProperty<int32>("SafeZonePhase", InvalidIndex);
    const float NextRadius = Indicator.GetProperty<float>("NextRadius", -1.0f);
    if (ModePhase == PlannedStormModePhase && NextRadius == PlannedStormNextRadius)
    {
        // Same phase: keep the planned centre if the game wrote its own back.
        if (!bPlannedStormCenterApplied) return;
        const FVector Current = Indicator.GetProperty<FVector>("NextCenter");
        if (std::abs(Current.X - PlannedStormCenter.X) <= 1.0f && std::abs(Current.Y - PlannedStormCenter.Y) <= 1.0f) return;
        Indicator.SetProperty<FVector>("NextCenter", FVector(PlannedStormCenter.X, PlannedStormCenter.Y, Current.Z));
        UE_LOG_WARNING("BRPlan", "The game moved storm phase " + std::to_string(ModePhase) + " back to " + std::to_string(static_cast<int32>(Current.X)) + "," +
            std::to_string(static_cast<int32>(Current.Y)) + "; the planned centre is restored");
        return;
    }
    bPlannedStormCenterApplied = false;
    PlannedStormModePhase = ModePhase;
    PlannedStormNextRadius = NextRadius;
    if (!bLoggedStormLocations)
    {
        bLoggedStormLocations = true;
        UE_LOG_DISPLAY("BRPlan", "Native storm: " + std::to_string(Mode.GetArrayProperty("SafeZoneLocations").ArrayNum) + " locations, phase " + std::to_string(ModePhase));
    }
    const auto& Plan = *Settings.BattleRoyalePlan;
    // The game mode numbers its circles from 1 as it reaches them (13.40: 10 SafeZoneLocations, the first closing to 80000 uu).
    const int32 Index = FortBattleRoyale::PlanIndexForPhase(ModePhase, static_cast<int32>(Plan.Centers.size()));
    if (Index < 0)
    {
        UE_LOG_DISPLAY("BRPlan", "Storm phase " + std::to_string(ModePhase) + " closes to " + std::to_string(static_cast<int32>(NextRadius)) + ": no planned centre, the game's stays");
        return;
    }
    const FVector Last = Indicator.GetProperty<FVector>("LastCenter");
    const float LastRadius = Indicator.GetProperty<float>("LastRadius", 0.0f);
    const FVector NativeNext = Indicator.GetProperty<FVector>("NextCenter");
    const auto& Planned = Plan.Centers[static_cast<size_t>(Index)];
    const auto Next = FortBattleRoyale::ClampCenter({Last.X, Last.Y}, LastRadius, {Planned.X, Planned.Y}, NextRadius);
    Indicator.SetProperty<FVector>("NextCenter", FVector(Next.X, Next.Y, NativeNext.Z));
    const float NextNextRadius = Indicator.GetProperty<float>("NextNextRadius", -1.0f);
    if (NextNextRadius >= 0.0f && Index + 1 < static_cast<int32>(Plan.Centers.size()))
    {
        const auto& After = Plan.Centers[static_cast<size_t>(Index) + 1];
        const auto NextNext = FortBattleRoyale::ClampCenter(Next, NextRadius, {After.X, After.Y}, NextNextRadius);
        Indicator.SetProperty<FVector>("NextNextCenter", FVector(NextNext.X, NextNext.Y, NativeNext.Z));
    }
    PlannedStormNextRadius = NextRadius;
    PlannedStormCenter = Next;
    bPlannedStormCenterApplied = true;
    UE_LOG_DISPLAY("BRPlan", "Storm phase " + std::to_string(ModePhase) + " from " + std::to_string(static_cast<int32>(Last.X)) + "," +
        std::to_string(static_cast<int32>(Last.Y)) + " (radius " + std::to_string(static_cast<int32>(LastRadius)) + " -> " +
        std::to_string(static_cast<int32>(NextRadius)) + ", then " + std::to_string(static_cast<int32>(NextNextRadius)) +
        "): centre " + std::to_string(static_cast<int32>(Next.X)) + "," + std::to_string(static_cast<int32>(Next.Y)) + " instead of " +
        std::to_string(static_cast<int32>(NativeNext.X)) + "," + std::to_string(static_cast<int32>(NativeNext.Y)));
}

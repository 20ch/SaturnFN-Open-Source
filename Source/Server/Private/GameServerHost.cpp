#include "Server/Public/GameServerHost.h"

#include <fstream>
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Core/Public/Misc/Paths.h"
#include "Server/Public/Configuration.h"
#include "Runtime/Engine/Public/Engine/MacLobbyURL.h"
#include "FortniteGame/Public/Gameplay/FortSessionAdmission.h"
#include "FortniteGame/Public/Gameplay/FortMoveCadence.h"
#include "FortniteGame/Public/Gameplay/FortGarbageCollection.h"

#include <cmath>
#include <cstring>
#include <cstdio>
#if FORT_PLATFORM_MAC
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>
#endif

namespace
{
    constexpr size_t CodeArenaBytes = 0x100000;
    constexpr int32 BootObjectCountThreshold = 40000;
    constexpr uint64 BootTimeoutMilliseconds = 600000;
    constexpr uint64 MainMenuTimeoutMilliseconds = 300000;
    constexpr uint64 AthenaWorldTimeoutMilliseconds = 300000;
    // A preloading server's first load had no player waiting and took 4 min 50 s: up to 9 min, under the VPS's 10 min.
    constexpr uint64 PreloadWorldTimeoutMilliseconds = 540000;
    // A parked, preloaded world only waits: a few frames a second keep it alive at a fraction of the CPU.
    constexpr const char* ParkedMaxFpsCommand = "t.MaxFPS 10";
    constexpr uint64 ParkedStateCheckMilliseconds = 30000;
    constexpr uint64 StatusIntervalMilliseconds = 15000;
    constexpr uint64 PumpWarmupTimeoutMilliseconds = 60000;
    constexpr uint64 AttachTimeoutMilliseconds = 180000;
    constexpr uint64 FrameTickIntervalMilliseconds = 100;
    constexpr uint64 ImageReadyTimeoutMilliseconds = 120000;
    constexpr size_t MinimumExecutablePopulationPercent = 98;
}

FGameServerHost::~FGameServerHost()
{
    // Also restore hooks when startup fails after installing the tick pump.
    if (Process.IsAlive()) Match.Shutdown();
    Bridge.Shutdown();
    NetworkHooks.Uninstall();
#if FORT_PLATFORM_MAC
    if (ClientLock >= 0) ::close(ClientLock);
#endif
}

FObjectLayout FGameServerHost::MakeObjectLayoutFromProfile()
{
    const FObjectLayoutProfile& Source = GetActiveBuildProfile().ObjectLayout;

    FObjectLayout Layout;
    Layout.UObject_Class = Source.UObjectClass;
    Layout.UObject_Name = Source.UObjectName;
    Layout.UObject_Outer = Source.UObjectOuter;
    Layout.UField_Next = Source.UFieldNext;
    Layout.UStruct_SuperStruct = Source.UStructSuperStruct;
    Layout.UStruct_Children = Source.UStructChildren;
    Layout.UStruct_ChildProperties = Source.UStructChildProperties;
    Layout.UStruct_PropertiesSize = Source.UStructPropertiesSize;
    Layout.UFunction_FunctionFlags = Source.UFunctionFlags;
    Layout.UFunction_ExecFunction = Source.UFunctionExec;
    Layout.UProperty_ArrayDim = Source.UPropertyElementSize - sizeof(int32);
    Layout.UProperty_ElementSize = Source.UPropertyElementSize;
    Layout.UProperty_PropertyFlags = Source.UPropertyFlags;
    Layout.UProperty_Offset_Internal = Source.UPropertyOffsetInternal;
    Layout.UBoolProperty_FieldMask = Source.UBoolPropertyFieldMask;
    Layout.FField_Next = Source.FFieldNext;
    Layout.FField_Name = Source.FFieldName;
    Layout.ObjectItemStride = Source.ObjectItemStride;
    Layout.ObjectsPerChunk = Source.ObjectsPerChunk;
    Layout.bChunkedObjectArray = Source.bChunkedObjectArray;
    return Layout;
}

bool FGameServerHost::IsStopRequested() const
{
#if FORT_PLATFORM_MAC
    extern bool IsLaunchStopRequested();
    return bStopRequested || IsLaunchStopRequested();
#else
    return bStopRequested;
#endif
}

bool FGameServerHost::ResolveBuildRoot()
{
    const std::wstring ExecutableDirectory = FPaths::GetExecutableDirectory();

    const std::wstring SearchDirectory = BuildRoot.empty() ? ExecutableDirectory : BuildRoot;
    BuildRoot = FPaths::FindBuildRoot(SearchDirectory);

    if (BuildRoot.empty())
    {
        UE_LOG_ERROR("Host", "Pass --build-root with the folder containing FortniteGame and Engine");
        return false;
    }

    UE_LOG_DISPLAY("Host", "Build root resolved to " + FStringConv::ToNarrow(BuildRoot));
    UE_LOG_DISPLAY("Host", std::string("Host platform ") + FPlatformMisc::GetPlatformName());
    return true;
}

bool FGameServerHost::AttachToGameProcess()
{
    Stage = EHostStage::AttachingToProcess;

    FProcessAttachment::PreparePrivileges();

    const std::wstring ExecutablePath = Settings.GetGameExecutablePath(BuildRoot);
    const std::wstring ExecutableName = Settings.GetGameExecutableName();

    if (Settings.ShouldAttachToRunningProcess())
    {
        if (!Process.AttachToRunning(ExecutableName, AttachTimeoutMilliseconds, FConfiguration::ExpectedClientPid)) return false;
        if (FConfiguration::ExpectedClientPid != 0 && Process.GetProcessId() != FConfiguration::ExpectedClientPid) {
            UE_LOG_ERROR("Host", "The attached client PID does not match the local launcher");
            return false;
        }
        return true;
    }

    if (!FPaths::FileExists(ExecutablePath))
    {
        UE_LOG_ERROR("Host", "The game executable was not found at " + FStringConv::ToNarrow(ExecutablePath));
        return false;
    }

    const std::wstring WorkingDirectory = FPaths::GetParentDirectory(ExecutablePath);
    const std::wstring Arguments = FStringConv::ToWide(Settings.BuildLaunchArguments());

    if (!Process.LaunchAndAttach(ExecutablePath, Arguments, WorkingDirectory))
    {
        return false;
    }

    return true;
}

bool FGameServerHost::LoadPrimaryModuleImage()
{
    Memory.Initialize(&Process);

    const uint64 Deadline = FPlatformMisc::GetTimeMilliseconds() + BootTimeoutMilliseconds;

    const FRemoteModuleInfo* PrimaryModule = nullptr;

    while (FPlatformMisc::GetTimeMilliseconds() < Deadline && !IsStopRequested())
    {
        if (!Process.IsAlive())
        {
            UE_LOG_ERROR("Host", "The game process exited before it finished booting");
            return false;
        }

        if (Process.RefreshModules())
        {
            PrimaryModule = Process.GetPrimaryModule();
            if (PrimaryModule != nullptr && PrimaryModule->ImageSize > 0)
            {
                break;
            }
        }

        FPlatformMisc::SleepMilliseconds(500);
    }

    if (PrimaryModule == nullptr)
    {
        UE_LOG_ERROR("Host", "The game module never appeared in the target process");
        return false;
    }

    UE_LOG_DISPLAY("Host", "Game module at " + FStringConv::ToHex(PrimaryModule->BaseAddress) + " size " + std::to_string(PrimaryModule->ImageSize));

    const uint64 ImageDeadline = FPlatformMisc::GetTimeMilliseconds() + ImageReadyTimeoutMilliseconds;

    while (FPlatformMisc::GetTimeMilliseconds() < ImageDeadline && !IsStopRequested())
    {
        if (!Process.IsAlive())
        {
            UE_LOG_ERROR("Host", "The game process exited while its image was being read");
            return false;
        }

        Memory.InvalidateCache();

        if (!ModuleImage.Load(Memory, *PrimaryModule))
        {
            UE_LOG_ERROR("Host", "Failed to read the game module image");
            return false;
        }

        if (ModuleImage.IsExecutableImagePopulated(MinimumExecutablePopulationPercent))
        {
            UE_LOG_DISPLAY("Host", "Game module image is fully mapped");
            return true;
        }

        UE_LOG_DISPLAY("Host", "Waiting for the game module image to finish mapping");
        FPlatformMisc::SleepMilliseconds(500);
    }

    UE_LOG_ERROR("Host", "The game module image never became fully readable");
    return false;
}

bool FGameServerHost::InitialiseRemoteRuntime()
{
    Stage = EHostStage::ResolvingEngine;
    const FEngineOffsetProfile& ProfileOffsets = GetActiveBuildProfile().EngineOffsets;

#if FORT_PLATFORM_MAC
    if (ModuleImage.GetBuildIdentifier() != ProfileOffsets.MachObjectUUID)
    {
        UE_LOG_ERROR("Host", "Mac executable UUID does not match the verified build profile");
        return false;
    }
    const uint8 UnsupportedListen[] = {0x55, 0x48, 0x89, 0xe5, 0x31, 0xc0, 0x5d, 0xc3};
    const auto* Listen = ModuleImage.GetLocalPointer(ModuleImage.GetBaseAddress() + ProfileOffsets.WorldListen);
    if (Listen && std::memcmp(Listen, UnsupportedListen, sizeof(UnsupportedListen)) == 0)
    {
        UE_LOG_ERROR("Host", "Start the Mac client with Tools/Lobby/launch.js --experimental-match to install the verified Listen replacement");
        return false;
    }
    const uint8 JumpPrefix[] = {0xff, 0x25, 0, 0, 0, 0};
    FRemoteAddress ListenTarget = 0;
    if (Listen) std::memcpy(&ListenTarget, Listen + sizeof(JumpPrefix), sizeof(ListenTarget));
    const auto* Redirect = Process.FindModule(L"LocalServiceRedirect.dylib");
    if (!Listen || std::memcmp(Listen, JumpPrefix, sizeof(JumpPrefix)) || Listen[14] != 0x90 || Listen[15] != 0x90 ||
        !Redirect || ListenTarget < Redirect->BaseAddress || ListenTarget - Redirect->BaseAddress >= Redirect->ImageSize) {
        UE_LOG_ERROR("Host", "Mac Listen is not the expected local replacement");
        return false;
    }
#endif

    if (!CodeArena.Reserve(Process, Memory, ModuleImage.GetBaseAddress(), CodeArenaBytes)) return false;
    if (!Bridge.Initialize(Memory, CodeArena))
    {
        UE_LOG_ERROR("Host", "Failed to initialise the game thread bridge");
        return false;
    }

    FUnrealGlobals Overrides;
    Overrides.ObjectArray = ProfileOffsets.ObjectArray;
    Overrides.StaticFindObject = ProfileOffsets.StaticFindObject;
    Overrides.StaticLoadObject = ProfileOffsets.StaticLoadObject;
    Overrides.NameConstructor = ProfileOffsets.NameConstructor;
    Overrides.NameToString = ProfileOffsets.NameToString;
    Overrides.NamePool = ProfileOffsets.NamePool;
    Overrides.ProcessEvent = ProfileOffsets.ProcessEvent;
    Overrides.MemoryRealloc = ProfileOffsets.MemoryRealloc;
    Overrides.SpawnActor = ProfileOffsets.SpawnActor;
    Overrides.ProcessEventVirtualIndex = ProfileOffsets.ProcessEventVirtualIndex;

    UnrealRuntime.SetOffsetOverrides(Overrides);

    if (!UnrealRuntime.Initialize(Bridge, ModuleImage, MakeObjectLayoutFromProfile()))
    {
        return false;
    }

    UE_LOG_DISPLAY("Host", "Waiting for the object array to populate");

    if (!UnrealRuntime.WaitForObjectArray(BootObjectCountThreshold, BootTimeoutMilliseconds))
    {
        UE_LOG_ERROR("Host", "The game never populated its object array");
        return false;
    }

    if (!EngineRuntime.Initialize(UnrealRuntime, !FORT_PLATFORM_MAC))
    {
        return false;
    }

    return true;
}

bool FGameServerHost::VerifyBuildVersion()
{
    if (!UnrealRuntime.RefreshVersionInfo())
    {
        UE_LOG_WARNING("Host", "The engine version string could not be read from the game");
        return !Settings.ShouldEnforceVersionMatch();
    }

    const FEngineVersionInfo& VersionInfo = UnrealRuntime.GetVersionInfo();
    const int32 ExpectedChangelist = GetActiveBuildProfile().Changelist;

    UE_LOG_DISPLAY("Host", "Detected changelist " + std::to_string(VersionInfo.Changelist) + " on engine " + std::to_string(VersionInfo.EngineVersion));

    if (!Settings.ShouldEnforceVersionMatch())
    {
        return true;
    }

    if (VersionInfo.Changelist != 0 && VersionInfo.Changelist != ExpectedChangelist)
    {
        UE_LOG_ERROR("Host", "This build reports changelist " + std::to_string(VersionInfo.Changelist) + " but the server targets " + std::to_string(ExpectedChangelist));
        UE_LOG_ERROR("Host", "Set bSkipVersionCheck in Configuration.h to run anyway");
        return false;
    }

    return true;
}

bool FGameServerHost::InstallHooks()
{
    Stage = EHostStage::InstallingHooks;

    NetworkHooks.SetFrameTickDelegate([this]() { OnGameThreadTick(); });
    NetworkHooks.SetFrameWorkDelegate([this]() { OnGameThreadFrame(); });
    NetworkHooks.SetFrameTickInterval(FrameTickIntervalMilliseconds);

    if (!NetworkHooks.SetReservedPlayers(Settings.GetMatch().ReservedPlayers, Settings.GetMatch().bDedicated)) {
        UE_LOG_ERROR("Host", "Invalid SaturnFN session reservations");
        return false;
    }

    if (!NetworkHooks.Install(EngineRuntime))
    {
        return false;
    }

    UE_LOG_DISPLAY("Host", "Waiting for the game thread to reach the bridge pump");

    if (!Bridge.WaitForGameThreadPump(PumpWarmupTimeoutMilliseconds))
    {
        UE_LOG_ERROR("Host", "The game thread never reached the bridge pump, the net driver tick hook is not firing");
        return false;
    }

    UE_LOG_DISPLAY("Host", "Game thread pump is live");
    return true;
}

bool FGameServerHost::InstallObserverPump()
{
#if FORT_PLATFORM_MAC
    // Queries such as GetAllActorsOfClass still run on the game's thread. Install only that pump: a guest must not
    // install the listen host's admission, net-mode or gameplay hooks.
    Stage = EHostStage::InstallingHooks;
    const auto& Profile = GetActiveBuildProfile().EngineOffsets;
    const auto Base = ModuleImage.GetBaseAddress();
    const auto Deadline = FPlatformMisc::GetTimeMilliseconds() + AttachTimeoutMilliseconds;
    while (!IsStopRequested() && Process.IsAlive() && FPlatformMisc::GetTimeMilliseconds() < Deadline)
    {
        const auto Engine = Memory.ReadPointer(Base + Profile.GlobalEngine);
        const auto Slot = Engine ? Memory.ReadPointer(Engine) + Profile.EngineTickVirtualIndex * sizeof(FRemoteAddress) : 0;
        if (Slot && Memory.ReadPointer(Slot) == Base + Profile.EngineTick)
        {
            if (Bridge.InstallPointerHook(Slot, EHookDispatchMode::Blocking, [this](const FHookInvocation&) {
                const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
                if (Stage == EHostStage::RunningMatch && !Bridge.IsCallInProgress() && Now - LastObserverTick >= FrameTickIntervalMilliseconds)
                {
                    LastObserverTick = Now;
                    TickObservedPawns();
                }
                return FHookResponse::ContinueToOriginal();
            }) == InvalidIndex) return false;
            return Bridge.WaitForGameThreadPump(PumpWarmupTimeoutMilliseconds);
        }
        FPlatformMisc::SleepMilliseconds(100);
    }
#endif
    UE_LOG_ERROR("AntiCheat", "The verified observer tick pump is unavailable");
    return false;
}

void FGameServerHost::TickObservedPawns()
{
    Memory.InvalidateCache();
    UnrealRuntime.ReleaseTransientAllocations();
    const auto World = EngineRuntime.GetWorld();
    if (!World) { ObserverAntiCheat.Reset(); return; }
    if (World.GetObject().GetName() != Settings.GetMatch().MapName)
    {
        ObserverAntiCheat.Reset();
        if (bObservedMatch) Stop();
        return;
    }
    if (ObservedWorld != World.GetAddress())
    {
        ObservedWorld = World.GetAddress();
        ObserverAntiCheat.Reset();
        const int32 Applied = FortMoveCadence::ApplyGuestCadence(UnrealRuntime);
        if (Applied == static_cast<int32>(std::size(FortMoveCadence::GuestSettings)))
            UE_LOG_DISPLAY("Movement", "This guest sends its moves to the host 60 times a second");
        else
            UE_LOG_WARNING("Movement", "Only " + std::to_string(Applied) + " move cadence settings could be applied");
        ApplyGarbageCollectionInterval();
    }
    const auto State = World.GetGameState();
    if (!State || !World.GetNetDriver()) { ObserverAntiCheat.Reset(); return; }
    bObservedMatch = true;
    const auto Phase = AFortGameStateAthena(State).GetGamePhase();
    const bool bActive = Phase == EAthenaGamePhase::Aircraft || Phase == EAthenaGamePhase::SafeZones;
    std::vector<FAntiCheatPawn> Pawns;
    if (bActive)
    {
        const auto PawnClass = UnrealRuntime.FindClass("FortPlayerPawnAthena");
        const auto LocalController = EngineRuntime.GetLocalPlayer().GetObjectProperty("PlayerController");
        const auto LocalPawn = LocalController.GetObjectProperty("Pawn");
        for (const auto& Pawn : World.GetAllActorsOfClass(PawnClass))
        {
            // Remote players do not have a PlayerController on this Mac. Their replicated PlayerState holds the ID.
            const auto PlayerState = Pawn.GetObjectProperty("PlayerState");
            if (!PlayerState || PlayerState.GetBoolProperty("bIsABot")) continue;
            const auto Account = AFortPlayerStateAthena(PlayerState).GetAccountId();
            if (!FortSessionAdmission::IsAccountId(Account) ||
                (!FConfiguration::ReservedPlayers.empty() && !FortSessionAdmission::IsReserved(FConfiguration::ReservedPlayers, Account))) continue;
            Pawns.push_back({FObjectHandle(), Pawn, AFortPlayerStateAthena(PlayerState).GetTeamIndex(), true, Pawn == LocalPawn, PlayerState});
        }
    }
    ObserverAntiCheat.Tick(Pawns, bActive, true);
    ReportAntiCheat();
    // A LateGame guest of another player's Mac only: the engine players install never sees one (SATURN_PLAYER_ENGINE).
    if (!SATURN_PLAYER_ENGINE && FConfiguration::LateGamePlan && FConfiguration::bLobbyManaged)
    {
        if (!bLateGameObserverReady)
        {
            LateGameObserver.Initialize(EngineRuntime, *FConfiguration::LateGamePlan);
            bLateGameObserverReady = true;
        }
        if (const auto Report = LateGameObserver.Tick(AFortGameStateAthena(State), EngineRuntime.GetLocalPlayer().GetObjectProperty("PlayerController")))
        {
            std::printf("FORT_LOBBY_EVENT %s\n", Report->c_str());
            std::fflush(stdout);
        }
    }
}

bool FGameServerHost::WaitForMainMenu()
{
    const uint64 Deadline = FPlatformMisc::GetTimeMilliseconds() + MainMenuTimeoutMilliseconds;

    while (FPlatformMisc::GetTimeMilliseconds() < Deadline && !IsStopRequested())
    {
        if (!Process.IsAlive())
        {
            return false;
        }

        Bridge.ServicePendingHooks();
        UnrealRuntime.ReleaseTransientAllocations();

        const FObjectHandle LocalPlayer = EngineRuntime.GetLocalPlayer(0);
        if (LocalPlayer && LocalPlayer.GetObjectProperty("PlayerController"))
        {
            UE_LOG_DISPLAY("Host", "The game reached the front end");
            return true;
        }

        ServiceHooksFor(500);
    }

    UE_LOG_ERROR("Host", "The game never produced a local player controller");
    return false;
}

// Explicit host --client-cvar overrides. The launcher only passes the GC interval here: graphics defaults
// are applied once by the injected client at startup, so match travel cannot overwrite lobby/menu choices.
// Keep the second pass for diagnostic overrides whose values Fortnite changes during travel, but avoid
// replaying sg. groups (each one reapplies its entire scalability section).
void FGameServerHost::ApplyClientConsoleVariables(bool bMatchWorld)
{
    const auto& Variables = FConfiguration::ClientConsoleVariables;
    const bool bLateGameServer = bMatchWorld && Settings.GetMatch().bDedicated && Settings.GetMatch().bLateGame;
    if (Variables.empty() && !bLateGameServer) return;
    const auto Viewport = EngineRuntime.GetGameViewportClient();
    size_t Applied = 0, Requested = 0;
    for (const auto& [Name, Value] : Variables) {
        if (bMatchWorld && Name.starts_with("sg.")) continue;
        if (bLateGameServer && Name == "t.MaxFPS") continue;
        ++Requested;
        Applied += Viewport && UWorld(Viewport).ExecuteConsoleCommand(Name + " " + Value);
    }
    // Only after assignment: the agent starts at 30 fps and a preloaded world waits at 10.
    if (bLateGameServer)
    {
        const std::string Command = "t.MaxFPS " + std::to_string(Settings.GetMaxTickRate());
        ++Requested;
        if (Viewport && UWorld(Viewport).ExecuteConsoleCommand(Command)) ++Applied;
        else UE_LOG_WARNING("Host", "Could not apply " + Command);
    }
    UE_LOG_DISPLAY("Host", std::string("Client console overrides") + (bMatchWorld ? " in the match: " : ": ") + std::to_string(Applied) + " of " +
        std::to_string(Requested) + " client settings applied");
    // A new material quality reloads every shader map at the end of this frame: about 5 s in the front end on an
    // M1 (40 s in a match), once per Fortnite launch. Later calls would otherwise reach their 10 s timeout.
    if (!bMatchWorld && Applied && !Bridge.WaitForGameThreadPump(120000))
        UE_LOG_WARNING("Host", "The game thread is still busy after the potato mode settings");
}

// On request (--csv-profile), a dedicated server measures its match: Unreal's CSV profiler records every frame's timings,
// written to Saved/Profiling/CSV in the game's Darling prefix. Off by default: its writes held the game thread up to 210 ms.
void FGameServerHost::SetMatchProfiling(bool bEnabled)
{
    if (!Settings.GetMatch().bDedicated || !FConfiguration::bCsvProfile) return;
    const auto Viewport = EngineRuntime.GetGameViewportClient();
    if (Viewport && UWorld(Viewport).ExecuteConsoleCommand(bEnabled ? "CsvProfile Start" : "CsvProfile Stop"))
        UE_LOG_DISPLAY("Host", bEnabled ? "Match frame profile started" : "Match frame profile written");
    else
        UE_LOG_WARNING("Host", "The match frame profile could not be " + std::string(bEnabled ? "started" : "written"));
}

// In the match world, after explicit client overrides (whose interval this overrides in LateGame). The guest observer applies
// the same interval to the guest's own Fortnite when it enters the match world.
void FGameServerHost::ApplyGarbageCollectionInterval()
{
    std::string_view Configured;
    if (!FConfiguration::bAntiCheatObserver)
        for (const auto& [Name, Value] : FConfiguration::ClientConsoleVariables)
            if (Name == FortGarbageCollection::IntervalVariable) Configured = Value;
    const bool bLateGame = Settings.GetMatch().bLateGame;
    const auto Viewport = EngineRuntime.GetGameViewportClient();
    if (Viewport && UWorld(Viewport).ExecuteConsoleCommand(FortGarbageCollection::IntervalCommand(bLateGame, Configured)))
        UE_LOG_DISPLAY("Host", "Garbage collection every " + FortGarbageCollection::IntervalSeconds(bLateGame, Configured) + " s in this match");
    else
        UE_LOG_WARNING("Host", "The garbage collection interval could not be set");
}

void FGameServerHost::ServiceHooksFor(uint32 Milliseconds, bool bIdle)
{
    const auto Deadline = FPlatformMisc::GetTimeMilliseconds() + Milliseconds;
    while (!IsStopRequested() && Process.IsAlive() && FPlatformMisc::GetTimeMilliseconds() < Deadline) {
        Bridge.ServicePendingHooks();
        if (bIdle) FPlatformMisc::WaitForIdleHooks();
        else FPlatformMisc::WaitForHooks();
    }
}

bool FGameServerHost::BeginTravel()
{
    Stage = EHostStage::TravellingToAthena;

    Match.Initialize(EngineRuntime, NetworkHooks, Settings.GetMatch());

    return Match.TravelToAthena();
}

void FGameServerHost::ReportLobbyState(const char* State, const std::string& PlanHash) const
{
    if (!FConfiguration::bLobbyManaged) return;
    if (PlanHash.empty()) std::printf("FORT_LOBBY_EVENT {\"state\":\"%s\"}\n", State);
    else std::printf("FORT_LOBBY_EVENT {\"state\":\"%s\",\"planHash\":\"%s\"}\n", State, PlanHash.c_str());
    std::fflush(stdout);
}

void FGameServerHost::ReportMatchRewards()
{
    if (!FConfiguration::bLobbyManaged) return;
    const auto& Rewards = Match.GetLocalPlayerRewards();
    if (Rewards.Kills == ReportedRewards.Kills && Rewards.bVictory == ReportedRewards.bVictory && Rewards.Xp == ReportedRewards.Xp) return;
    std::printf("FORT_LOBBY_EVENT {\"state\":\"rewards\",\"kills\":%d,\"victory\":%s,\"xp\":%d}\n",
        Rewards.Kills, Rewards.bVictory ? "true" : "false", Rewards.Xp);
    std::fflush(stdout);
    ReportedRewards = Rewards;
}

void FGameServerHost::ReportQuests()
{
    for (const auto& [Id, Counts] : Match.TakeFeats())
    {
        if (!FConfiguration::bLobbyManaged || !FortSessionAdmission::IsAccountId(Id)) continue;
        for (const auto& [Key, Count] : Counts)
        {
            std::printf("FORT_LOBBY_EVENT {\"state\":\"quests\",\"objectives\":{\"legacy_%s_%s\":%d}}\n", Id.c_str(), Key.c_str(), Count);
            std::fflush(stdout);
        }
    }
    for (const auto& Id : Match.TakeLandings())
        if (FConfiguration::bLobbyManaged && FortSessionAdmission::IsAccountId(Id))
        {
            std::printf("FORT_LOBBY_EVENT {\"state\":\"quests\",\"objectives\":{\"feat_land_%s\":1}}\n", Id.c_str());
            std::fflush(stdout);
        }
    const auto Report = Match.TakeQuestReport();
    if (!Report || !FConfiguration::bLobbyManaged) return;
    std::printf("FORT_LOBBY_EVENT %s\n", Report->c_str());
    std::fflush(stdout);
}

void FGameServerHost::ReportAntiCheat()
{
    const auto Json = [](const std::string& Text) {
        std::string Out = "\"";
        for (const unsigned char Character : Text)
        {
            if (Character == '"' || Character == '\\') { Out += '\\'; Out += static_cast<char>(Character); }
            else if (Character < 0x20) { char Escape[8]; std::snprintf(Escape, sizeof(Escape), "\\u%04x", Character); Out += Escape; }
            else Out += static_cast<char>(Character);
        }
        return Out + "\"";
    };
    const auto Reports = FConfiguration::bAntiCheatObserver ? ObserverAntiCheat.TakeReports() : Match.TakeAntiCheatReports();
    for (const auto& Report : Reports)
    {
        // The launcher relays it to the VPS, which bans or asks the admin (Server/Multiplayer/anti-cheat.js).
        if (!FConfiguration::bLobbyManaged) continue;
        std::string Evidence;
        for (const auto& [Key, Value] : Report.Finding.Evidence)
        {
            if (!std::isfinite(Value)) continue;
            char Number[32];
            std::snprintf(Number, sizeof(Number), "%.2f", Value);
            Evidence += (Evidence.empty() ? "" : ",") + Json(Key) + ":" + Number;
        }
        std::printf("FORT_LOBBY_EVENT {\"state\":\"anticheat\",\"account\":%s,\"check\":%s,\"verdict\":\"%s\",\"detail\":%s,\"evidence\":{%s}}\n",
            Json(Report.AccountId).c_str(), Json(FortAntiCheat::CheckName(Report.Finding.Check)).c_str(), Report.Finding.bCheat ? "cheat" : "suspect",
            Json(Report.Finding.Detail).c_str(), Evidence.c_str());
        std::fflush(stdout);
    }
}

bool FGameServerHost::WaitForLobbyTravel()
{
#if FORT_PLATFORM_MAC
    Stage = EHostStage::WaitingForLobbyTravel;
    Match.Initialize(EngineRuntime, NetworkHooks, Settings.GetMatch());
    const auto Engine = EngineRuntime.GetEngine();
    const auto Slot = Memory.ReadPointer(Engine.GetAddress()) + 137 * sizeof(FRemoteAddress);
    // UEngine::Browse: UUID-verified, FURL is the invisible-reference argument RDX.
    if (!Engine || Memory.ReadPointer(Slot) != ModuleImage.GetBaseAddress() + 0x7046c20) {
        UE_LOG_ERROR("Host", "The verified Mac Browse slot is unavailable");
        return false;
    }
    const auto Channel = Bridge.InstallPointerHook(Slot, EHookDispatchMode::Blocking,
        [this](const FHookInvocation& Invocation) {
            if (bLobbyTravelReceived || IsStopRequested() || Invocation.IntegerArguments[0] != EngineRuntime.GetEngine().GetAddress())
                return FHookResponse::ContinueToOriginal();
            const auto World = EngineRuntime.GetWorld();
            if (!World || World.GetObject().GetName() == Settings.GetMatch().MapName ||
                Memory.ReadPointer(Invocation.IntegerArguments[1] + 0x280) != World.GetAddress())
                return FHookResponse::ContinueToOriginal();
            const auto Allocator = UnrealRuntime.GetGlobals().MemoryRealloc;
            const auto Result = ConvertMacLobbyURL(Invocation.IntegerArguments[2],
                [this](auto Address, void* Data, size_t Size) { return Memory.ReadRaw(Address, Data, Size); },
                [this](auto Address, const void* Data, size_t Size) { return Memory.WriteRaw(Address, Data, Size); },
                [this, Allocator](size_t Size) {
                    const auto Address = Bridge.CallFunction(Allocator, {0, Size, 16});
                    return Bridge.WasLastCallSuccessful() ? Address : FRemoteAddress(0);
                },
                [this, Allocator](auto Address) { Bridge.CallFunction(Allocator, {Address, 0, 0}); }, FConfiguration::bDedicated,
                Settings.GetPort());
            if (Result == EMacLobbyURLResult::Converted) {
                bLobbyTravelReceived = true;
                Stage = EHostStage::TravellingToAthena;
                ReportLobbyState("travelling");
                UE_LOG_DISPLAY("Host", "Lobby Play is loading Apollo as the local listen world");
            } else if (Result == EMacLobbyURLResult::Failed) {
                UE_LOG_ERROR("Host", "The local lobby URL could not be converted");
                ReportLobbyState("failed");
                Stop();
                return FHookResponse::OverrideWith(0); // EBrowseReturnVal::Failure
            }
            return FHookResponse::ContinueToOriginal();
        });
    if (Channel == InvalidIndex) return false;
    ReportLobbyState("ready");
    const auto Deadline = FPlatformMisc::GetTimeMilliseconds() + 120000;
    while (!bLobbyTravelReceived && !IsStopRequested() && Process.IsAlive() && FPlatformMisc::GetTimeMilliseconds() < Deadline) {
        Bridge.ServicePendingHooks();
        FPlatformMisc::WaitForHooks();
    }
    return bLobbyTravelReceived && !IsStopRequested();
#else
    return false;
#endif
}

bool FGameServerHost::WaitForAthenaWorld()
{
    Stage = EHostStage::PreparingMatch;

    // Only a Linux match server preloads (--preload, absent from the engine players install).
    const bool bPreloading = !SATURN_PLAYER_ENGINE && !FConfiguration::PreloadConfigPath.empty();
    uint64 Deadline = FPlatformMisc::GetTimeMilliseconds() + (bPreloading ? PreloadWorldTimeoutMilliseconds : AthenaWorldTimeoutMilliseconds);
    bool bLoggedLive = false;
    FRemoteAddress PreloadedWorld = InvalidRemoteAddress;
    uint64 NextParkedStateCheck = 0;

    while (FPlatformMisc::GetTimeMilliseconds() < Deadline && !IsStopRequested())
    {
        if (!Process.IsAlive())
        {
            return false;
        }
        // A preloaded server waits for its match as long as it takes, its world loaded. It only takes the game thread once
        // the agent has written the match's file, and checks the world never starts a match of its own meanwhile.
        if (bPreloading && bPreloadReported && !bPreloadApplied)
        {
            Deadline = FPlatformMisc::GetTimeMilliseconds() + AthenaWorldTimeoutMilliseconds;
            if (::access(FConfiguration::PreloadConfigPath.c_str(), R_OK) != 0)
            {
                if (const uint64 Now = FPlatformMisc::GetTimeMilliseconds(); Now >= NextParkedStateCheck)
                {
                    NextParkedStateCheck = Now + ParkedStateCheckMilliseconds;
                    if (const std::string State = Match.GetNativeMatchState(); State == FMatchStateNames::InProgress)
                    {
                        UE_LOG_ERROR("Host", "The preloaded world started a match of its own; this server reloads its map");
                        ReportLobbyState("failed");
                        Stop();
                        return false;
                    }
                }
                ServiceHooksFor(500, true);
                continue;
            }
        }

        Bridge.ServicePendingHooks();
        UnrealRuntime.ReleaseTransientAllocations();

        EngineRuntime.InvalidateCachedEngine();

        const UWorld World = EngineRuntime.GetWorld();
#if FORT_PLATFORM_MAC
        if (World && World.GetObject().GetName() == Settings.GetMatch().MapName && World.GetAuthorityGameMode())
            World.RestoreListenNetDriver();
#endif
#if FORT_PLATFORM_MAC
        const auto LocalPlayer = EngineRuntime.GetLocalPlayer();
        const auto Controller = LocalPlayer.GetObjectProperty("PlayerController");
        const auto& Runtime = EngineRuntime.GetUnrealRuntime();
        // A dedicated server's own player logs in as Fortnite's spectator controller (BP_ReplayPC_Athena).
        const bool PlayerReady = Controller &&
            (FConfiguration::bDedicated || (Controller.IsA("FortPlayerControllerAthena") && Controller.GetObjectProperty("PlayerState"))) &&
            Runtime.FindClass(GetActiveBuildProfile().AssetPaths.PlayerPawnClassPath) &&
            Runtime.FindObject(Settings.GetMatch().PlaylistPath, Runtime.FindClass("FortPlaylistAthena"));
#else
        const bool PlayerReady = true;
#endif
        if (World && World.GetObject().GetName() == Settings.GetMatch().MapName &&
            World.GetAuthorityGameMode() && World.GetGameState() && World.GetNetDriver() && PlayerReady)
        {
            if (!bLoggedLive)
            {
                bLoggedLive = true;
                UE_LOG_DISPLAY("Host", "Athena world is live");
            }
            // The world's initial streaming flushes block the game thread for
            // several seconds while the warmup island loads; retry, don't abort.
            FGameThreadHoldScope Hold(Bridge);
            if (Hold.IsHeld() && bPreloading && !bPreloadApplied)
            {
                // The map and its warmup island load before any player is known; the match's own settings come later.
                if (!bPreloadReported && Match.PrepareWarmupIsland())
                {
                    Match.PreloadWorldHooks(World);
                    PreloadedWorld = World.GetAddress();
                    bPreloadReported = true;
                    UE_LOG_DISPLAY("Host", "The map and the warmup island are loaded; waiting for this server's match");
                    // The match world's client overrides (ApplyClientConsoleVariables) set its own frame rate back.
                    const auto Viewport = EngineRuntime.GetGameViewportClient();
                    if (!Viewport || !UWorld(Viewport).ExecuteConsoleCommand(ParkedMaxFpsCommand))
                        UE_LOG_WARNING("Host", "The parked world's frame rate could not be lowered");
                    ReportLobbyState("preloaded");
                    continue;
                }
                if (bPreloadReported && ApplyPreloadedMatch(World.GetAddress() == PreloadedWorld))
                {
                    bPreloadApplied = true;
                    Deadline = FPlatformMisc::GetTimeMilliseconds() + AthenaWorldTimeoutMilliseconds;
                }
            }
            else if (Hold.IsHeld() && Match.PrepareMatch()) return true;
        }

        ServiceHooksFor(500);
    }

    UE_LOG_ERROR("Host", "The Athena world never finished loading");
    return false;
}

bool FGameServerHost::ApplyPreloadedMatch(bool bSameWorld)
{
    std::ifstream File(FConfiguration::PreloadConfigPath);
    if (!File) return false;
    std::vector<std::string> Arguments;
    for (std::string Line; std::getline(File, Line);)
        Arguments.push_back(Line); // An empty line can be the value of an unequipped cosmetic slot.
    // The agent writes the file whole, then renames it into place: an empty one is never this match's.
    if (Arguments.empty()) return false;
    if (!FConfiguration::ApplyLateArguments || !FConfiguration::ApplyLateArguments(Arguments))
    {
        UE_LOG_ERROR("Host", "The preloaded match's arguments are invalid");
        ReportLobbyState("failed");
        Stop();
        return false;
    }
    Settings.Resolve();
    // Keep world discovery when assignment only changes the playlist and reservations.
    Match.Shutdown(bSameWorld);
    if (!Match.Initialize(EngineRuntime, NetworkHooks, Settings.GetMatch()) ||
        !NetworkHooks.UpdateReservedPlayers(Settings.GetMatch().ReservedPlayers))
    {
        UE_LOG_ERROR("Host", "The preloaded match could not be set up");
        ReportLobbyState("failed");
        Stop();
        return false;
    }
    UE_LOG_DISPLAY("Host", "Match received after preloading: " + Settings.GetMatch().PlaylistPath + " for " +
        std::to_string(Settings.GetMatch().ReservedPlayers.size()) + " accounts");
    return true;
}

void FGameServerHost::ApplyRosterUpdate()
{
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (SATURN_PLAYER_ENGINE || FConfiguration::RosterUpdatesPath.empty() || Match.HasMatchStarted() || Now - LastRosterCheck < 200) return;
    LastRosterCheck = Now;
    std::ifstream File(FConfiguration::RosterUpdatesPath);
    std::string Line;
    if (!File || !std::getline(File, Line)) return;
    const auto Update = FortLateGame::ReadRosterHeader(Line);
    if (!Update || Update->Number <= LastRosterUpdate) return;
    LastRosterUpdate = Update->Number;
    std::vector<std::string> Arguments;
    while (std::getline(File, Line)) Arguments.push_back(Line);
    // These arguments name the players only: where to read the next update stays.
    const std::string Path = FConfiguration::RosterUpdatesPath;
    const bool bValid = FConfiguration::ApplyLateArguments && FConfiguration::ApplyLateArguments(Arguments);
    FConfiguration::RosterUpdatesPath = Path;
    if (!bValid)
    {
        UE_LOG_ERROR("Host", "Roster update " + std::to_string(Update->Number) + " is invalid; the match keeps its players");
        return;
    }
    Settings.Resolve();
    if (!Match.UpdateLateGameRoster(Settings.GetMatch(), Update->bClosed) || !NetworkHooks.UpdateReservedPlayers(Settings.GetMatch().ReservedPlayers))
        UE_LOG_WARNING("Host", "Roster update " + std::to_string(Update->Number) + " came too late");
}

void FGameServerHost::OnGameThreadFrame()
{
    // No remote access unless the match has queued work: this runs on almost every frame.
    if (Stage != EHostStage::RunningMatch || Bridge.IsCallInProgress() || !Match.HasFrameWork()) return;
    UnrealRuntime.ReleaseTransientAllocations();
    Match.TickFrameWork();
}

void FGameServerHost::OnGameThreadTick()
{
    if (Stage == EHostStage::RunningMatch && !Bridge.IsCallInProgress())
    {
        UnrealRuntime.ReleaseTransientAllocations();
        const auto World = EngineRuntime.GetWorld();
        if (World && World.GetObject().GetName() != Settings.GetMatch().MapName) {
            UE_LOG_DISPLAY("Host", "The client left Apollo; stopping the match host");
            Stop();
            return;
        }
        ApplyRosterUpdate();
        Match.Tick();
        if (Match.TakeBoardingRequest()) ReportLobbyState("boarding");
        if (Settings.GetMatch().bArena && Match.HasMatchStarted() && !bArenaRunningReported)
        {
            bArenaRunningReported = true;
            ReportLobbyState("running", Settings.GetMatch().bLateGame ? Match.GetSettings().LateGamePlan.PlanHash : std::string());
        }
        if (FConfiguration::bLobbyManaged)
            if (const auto Frame = Match.TakeReplayFrame())
            {
                std::printf("FORT_LOBBY_EVENT %s\n", Frame->c_str());
                std::fflush(stdout);
            }
        ReportMatchRewards();
        ReportQuests();
        ReportAntiCheat();
        if (const auto Report = Match.TakeLateGameReport(); Report && FConfiguration::bLobbyManaged)
        {
            std::printf("FORT_LOBBY_EVENT %s\n", Report->c_str());
            std::fflush(stdout);
        }
        // After the end of the match (its final table already sent above, and the victory screen shown for
        // EndOfMatchDelaySeconds), a dedicated server sends the players still there back to the lobby, then stops once every
        // player has left, or 20 s later at the latest: a winner idling on the victory screen no longer holds the server.
        if (Settings.GetMatch().bDedicated && Match.HasMatchEnded())
        {
            const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
            if (DedicatedMatchEndedAt == 0) DedicatedMatchEndedAt = Now;
            const uint64 Elapsed = Now - DedicatedMatchEndedAt;
            if (Elapsed >= 5000 && !bDedicatedPlayersReturned && Match.GetConnectedPlayerCount() > 0)
            {
                bDedicatedPlayersReturned = true;
                const int32 Returned = Match.ReturnRemainingPlayersToLobby();
                UE_LOG_DISPLAY("Host", "Sent " + std::to_string(Returned) + " remaining player(s) back to the lobby");
            }
            if ((Elapsed >= 5000 && Match.GetConnectedPlayerCount() == 0) || Elapsed >= 20000)
            {
                UE_LOG_DISPLAY("Host", "The match is over on this dedicated server; stopping its host");
                SetMatchProfiling(false);
                Stop();
                return;
            }
        }
    }
}

bool FGameServerHost::Start(const std::wstring& RequestedBuildRoot)
{
    BuildRoot = RequestedBuildRoot;
    if (!ResolveBuildRoot())
    {
        return false;
    }

    Settings.Resolve();

    FServerLog::Initialize(FPaths::Combine(FPaths::GetExecutableDirectory(), Settings.GetLogFileRelativePath()), Settings.GetLogVerbosity());

    FPlatformMisc::SetConsoleTitleText(L"FortExternalServer");

    Settings.LogResolvedConfiguration();

    if (Settings.GetMatch().PlaylistPath.empty())
    {
        UE_LOG_ERROR("Host", "Only Solo, Duo, Squad, Season 13 Arena and LateGame Arena playlists are supported");
        return false;
    }

    if (!AttachToGameProcess())
    {
        return false;
    }
#if FORT_PLATFORM_MAC
    const auto LockPath = std::string("/tmp/fort-match-") + std::to_string(::getuid()) + "-" + std::to_string(Process.GetProcessId()) + ".lock";
    ClientLock = ::open(LockPath.c_str(), O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (ClientLock < 0 || ::flock(ClientLock, LOCK_EX | LOCK_NB) != 0) {
        UE_LOG_ERROR("Host", "Another match host already owns this client");
        return false;
    }
#endif

    if (!LoadPrimaryModuleImage())
    {
        return false;
    }

    if (!InitialiseRemoteRuntime())
    {
        return false;
    }

    if (FConfiguration::bAntiCheatObserver)
    {
        if (!InstallObserverPump() || !VerifyBuildVersion()) return false;
        ObserverAntiCheat.Initialize(EngineRuntime);
        ObserverAntiCheat.Reset();
        Stage = EHostStage::RunningMatch;
        ReportLobbyState("observer_ready");
        UE_LOG_DISPLAY("AntiCheat", "Guest observer is watching replicated players");
        return true;
    }

    if (!InstallHooks())
    {
        return false;
    }

    if (!VerifyBuildVersion())
    {
        return false;
    }

    if (!WaitForMainMenu())
    {
        return false;
    }

    ApplyClientConsoleVariables(false);

    if (!(FConfiguration::bLobbyManaged ? WaitForLobbyTravel() : BeginTravel()))
    {
        return false;
    }

    if (!WaitForAthenaWorld())
    {
        return false;
    }

    ApplyClientConsoleVariables(true);
    ApplyGarbageCollectionInterval();
    SetMatchProfiling(true);

    const UNetDriver NetDriver = EngineRuntime.GetWorld().GetNetDriver();
    if (NetDriver && Settings.GetMaxTickRate() > 0)
    {
        UNetDriver MutableNetDriver = NetDriver;
        MutableNetDriver.SetNetServerMaxTickRate(Settings.GetMaxTickRate());
        UE_LOG_DISPLAY("Host", "Match NetServerMaxTickRate " + std::to_string(NetDriver.GetObject().GetProperty<int32>("NetServerMaxTickRate")));
    }

    Stage = EHostStage::RunningMatch;
    ReportLobbyState(Settings.GetMatch().bArena ? "listening" : "running");
    UE_LOG_DISPLAY("Host", "Server is running, press H for the command list");
    return true;
}

void FGameServerHost::RunUntilStopped()
{
    LastStatusTimestamp = FPlatformMisc::GetTimeMilliseconds();

    while (!IsStopRequested())
    {
        if (!Process.IsAlive())
        {
            UE_LOG_ERROR("Host", "The game process exited");
            break;
        }

        Bridge.ServicePendingHooks();
        ProcessConsoleInput();

        const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
        if (Now - LastStatusTimestamp >= StatusIntervalMilliseconds)
        {
            LastStatusTimestamp = Now;
            PrintStatus();
        }

        FPlatformMisc::WaitForHooks();
    }

    Stage = EHostStage::Stopped;
    ReportLobbyState("stopped");
    // The inventory lookup and other match hooks must be restored before the next host reuses the code arena.
    if (Process.IsAlive()) Match.Shutdown();
    Bridge.Shutdown();
    NetworkHooks.Uninstall();
    FServerLog::Shutdown();
}

void FGameServerHost::Stop()
{
    bStopRequested = true;
}

EHostStage FGameServerHost::GetStage() const
{
    return Stage;
}

const FServerSettings& FGameServerHost::GetSettings() const
{
    return Settings;
}

FFortAthenaMatch& FGameServerHost::GetMatch()
{
    return Match;
}

const FProcessAttachment& FGameServerHost::GetProcess() const
{
    return Process;
}

std::string FGameServerHost::DescribeStage() const
{
    switch (Stage)
    {
    case EHostStage::AttachingToProcess:
        return "Attaching to the game process";
    case EHostStage::ResolvingEngine:
        return "Resolving engine globals";
    case EHostStage::InstallingHooks:
        return "Installing listen server hooks";
    case EHostStage::WaitingForLobbyTravel:
        return "Waiting for the lobby Play action";
    case EHostStage::TravellingToAthena:
        return "Travelling to Athena";
    case EHostStage::PreparingMatch:
        return "Preparing the match";
    case EHostStage::RunningMatch:
        return "Running";
    case EHostStage::Stopped:
        return "Stopped";
    default:
        return "Idle";
    }
}

void FGameServerHost::PrintStatus() const
{
    if (Stage != EHostStage::RunningMatch)
    {
        return;
    }

    UE_LOG_VERBOSE("Host", "Players " + std::to_string(Match.GetConnectedPlayerCount()) + ", alive " + std::to_string(Match.GetAlivePlayerCount()) + ", phase " +
        std::to_string(ToUnderlying(Match.GetGamePhase())));
}

void FGameServerHost::ProcessConsoleInput()
{
    if (!Settings.AreConsoleCommandsEnabled() || !FPlatformMisc::IsKeyPressed())
    {
        return;
    }

    const int Key = FPlatformMisc::ReadKey();

    switch (Key)
    {
    case 'h':
    case 'H':
        UE_LOG_DISPLAY("Console", "S status, P players, B start match now, E end match, D dump objects, Q quit");
        break;

    case 's':
    case 'S':
        UE_LOG_DISPLAY("Console", DescribeStage() + ", players " + std::to_string(Match.GetConnectedPlayerCount()) + ", alive " +
            std::to_string(Match.GetAlivePlayerCount()) + ", phase " + std::to_string(ToUnderlying(Match.GetGamePhase())));
        break;

    case 'p':
    case 'P':
    {
        const std::vector<FTrackedPlayer> Players = Match.GetTrackedPlayers();
        UE_LOG_DISPLAY("Console", std::to_string(Players.size()) + " connected players");

        for (const FTrackedPlayer& Player : Players)
        {
            UE_LOG_DISPLAY("Console", Player.PlayerName + " team " + std::to_string(Player.TeamIndex) + (Player.bEliminated ? " eliminated" : " alive"));
        }

        break;
    }

    case 'b':
    case 'B':
        Match.ForceStartMatch();
        break;

    case 'e':
    case 'E':
        Match.ForceEndMatch();
        break;

    case 'd':
    case 'D':
        UnrealRuntime.DumpObjectsToFile(FPaths::Combine(BuildRoot, L"Saved\\ObjectDump.txt"));
        break;

    case 'q':
    case 'Q':
        UE_LOG_DISPLAY("Console", "Shutting down");
        Stop();
        break;

    default:
        break;
    }
}

#pragma once

#include "FortniteGame/Public/Athena/FortAthenaMatch.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include "Runtime/Engine/Public/Engine/NetworkHooks.h"
#include "Runtime/RemoteProcess/Public/GameThreadBridge.h"
#include "Runtime/RemoteProcess/Public/ProcessAttachment.h"
#include "Runtime/RemoteProcess/Public/RemoteAllocation.h"
#include "Server/Public/ServerSettings.h"

enum class EHostStage : uint8
{
    Idle,
    AttachingToProcess,
    ResolvingEngine,
    InstallingHooks,
    WaitingForLobbyTravel,
    TravellingToAthena,
    PreparingMatch,
    RunningMatch,
    Stopped
};

class FGameServerHost
{
public:
    ~FGameServerHost();

    bool Start(const std::wstring& RequestedBuildRoot = {});

    void RunUntilStopped();

    void Stop();

    EHostStage GetStage() const;

    const FServerSettings& GetSettings() const;

    FFortAthenaMatch& GetMatch();

    const FProcessAttachment& GetProcess() const;

    std::string DescribeStage() const;

private:
    static FObjectLayout MakeObjectLayoutFromProfile();

    bool ResolveBuildRoot();

    bool IsStopRequested() const;

    bool AttachToGameProcess();

    bool LoadPrimaryModuleImage();

    bool InitialiseRemoteRuntime();

    bool VerifyBuildVersion();

    bool InstallHooks();
    bool InstallObserverPump();
    void TickObservedPawns();

    bool WaitForMainMenu();
    void ApplyClientConsoleVariables(bool bMatchWorld);
    void ApplyGarbageCollectionInterval();
    void SetMatchProfiling(bool bEnabled);

    bool BeginTravel();
    bool WaitForLobbyTravel();
    void ReportLobbyState(const char* State, const std::string& PlanHash = {}) const;
    void ReportMatchRewards();
    // The host player's quest counts per objective, when they changed (FFortAthenaMatch::TakeQuestReport).
    void ReportQuests();
    void ReportAntiCheat();
    // bIdle: nobody can be waiting on a hook (a parked server), so the host looks at its channels less often.
    void ServiceHooksFor(uint32 Milliseconds, bool bIdle = false);

    bool WaitForAthenaWorld();
    // --preload: the match's arguments, once its file exists. False while it does not; a bad file stops the host.
    bool ApplyPreloadedMatch(bool bSameWorld);
    // --roster-updates: the players who joined or left since the last one, while the bus waits.
    void ApplyRosterUpdate();

    void OnGameThreadTick();
    // The frames between two ticks: only the match's spread-out work (FFortAthenaMatch::TickFrameWork), when it has some.
    void OnGameThreadFrame();

    void ProcessConsoleInput();

    void PrintStatus() const;

    FServerSettings Settings;
    std::wstring BuildRoot;

    FProcessAttachment Process;
    FRemoteMemory Memory;
    FModuleImage ModuleImage;
    FRemoteAllocation CodeArena;
    FGameThreadBridge Bridge;

    FUnrealRuntime UnrealRuntime;
    FEngineRuntime EngineRuntime;
    FNetworkHooks NetworkHooks;
    FFortAthenaMatch Match;
    FFortAntiCheat ObserverAntiCheat;
    FFortLateGameObserver LateGameObserver;
    bool bLateGameObserverReady = false;
    FRemoteAddress ObservedWorld = InvalidRemoteAddress;
    uint64 LastObserverTick = 0;
    bool bObservedMatch = false;
    FAthenaMatchRewards ReportedRewards;

    EHostStage Stage = EHostStage::Idle;
    bool bStopRequested = false;
    bool bLobbyTravelReceived = false;
    bool bArenaRunningReported = false;
    // A dedicated server's end of match (milliseconds): it stops once its players have left, its slot free for the next match.
    uint64 DedicatedMatchEndedAt = 0;
    bool bDedicatedPlayersReturned = false;
    bool bPreloadReported = false;
    bool bPreloadApplied = false;
    int32 LastRosterUpdate = 0;
    uint64 LastRosterCheck = 0;
    int ClientLock = -1;
    uint64 LastStatusTimestamp = 0;
};

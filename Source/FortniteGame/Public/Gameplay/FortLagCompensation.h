#pragma once

#include "FortniteGame/Public/Gameplay/FortLagCompensationRules.h"
#include "FortniteGame/Public/Gameplay/FortServerFunctionHook.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

#include <map>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

// One connected player this tick, for the history and the network report.
struct FLagCompensationPlayer
{
    FObjectHandle Controller;
    FObjectHandle PlayerState;
    std::string Name;
};

// The server's side of lag compensation (FortLagCompensationRules.h): where each player pawn was over the last second, the
// judgement of every pawn hit a shooter's game sends, and a network report every minute (pings, hits, the time the
// building and editing handlers hold the game thread).
class FFortLagCompensation
{
public:
    void Initialize(FEngineRuntime& InEngine, FortLagCompensation::EMode InMode, bool bInDedicated);
    void Reset();

    FortLagCompensation::EMode GetMode() const { return Mode; }
    bool InspectsHits() const { return Mode != FortLagCompensation::EMode::Off; }

    // `bActive`: the match is under way (history is only kept and hits only judged then).
    void Tick(const std::vector<FLagCompensationPlayer>& Players, bool bActive);

    // UAbilitySystemComponent::ServerSetReplicatedTargetData: judges each pawn hit; in enforce mode a too-late hit loses its
    // target. Always returns false: the game's own handler applies the target data.
    bool InspectTargetData(const FServerFunctionCall& Call);

    // The time a server function's handler took (FFortServerGameplay), for the report.
    void RecordHandler(std::string_view Name, uint64 Microseconds);

private:
    struct FPawnTrack
    {
        FRemoteAddress Root = InvalidRemoteAddress;
        FortLagCompensation::FHistory History;
        uint64 LastSeen = 0;
    };
    struct FPlayerTrack
    {
        std::string Name;
        uint32 Ping = 0;
        FortLagCompensation::FNetStats Stats;
        uint64 LastSeen = 0;
    };
    struct FHitLayout
    {
        bool bResolved = false, bUsable = false;
        int32 HitResultOffset = 8, HitResultSize = 0;
        int32 ImpactPoint = -1, TraceStart = -1, TraceEnd = -1, Actor = -1, Component = -1;
    };

    bool ResolveLayout();
    bool ReadRootLocation(FRemoteAddress Pawn, FPawnTrack& Track, FortLagCompensation::FVec& Location);
    uint32 ReadPing(const FObjectHandle& PlayerState) const;
    void Report(uint64 Now);

    FEngineRuntime* Engine = nullptr;
    FortLagCompensation::EMode Mode = FortLagCompensation::EMode::Observe;
    FortLagCompensation::FSettings Settings;
    bool bDedicated = false;
    bool bActive = false;
    FHitLayout Layout;
    int32 RelativeLocationOffset = -1;
    uint64 SampleInterval = 33;
    uint64 LastSample = 0, LastPingSample = 0, NextReport = 0, LastRefusalLog = 0;
    std::unordered_map<FRemoteAddress, FPawnTrack> Pawns;
    // By player state, the shooter's ability system component owner.
    std::unordered_map<FRemoteAddress, FPlayerTrack> Players;
    std::map<std::string, FortLagCompensation::FHandlerTiming> Handlers;
    uint32 UnreadableCalls = 0;
};

#pragma once

#include "FortniteGame/Public/Gameplay/FortAntiCheatRules.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include "Runtime/Engine/Public/Engine/World.h"

#include <map>
#include <set>
#include <string>
#include <vector>

// A finding about one human player, for the lobby event the launcher relays to the VPS (FGameServerHost::ReportAntiCheat).
struct FAntiCheatReport
{
    std::string AccountId;
    FortAntiCheat::FFinding Finding;
};

// One pawn of the match this tick: humans are judged, every pawn is an aim target for the other teams.
struct FAntiCheatPawn
{
    FObjectHandle Controller;
    FObjectHandle Pawn;
    int32 TeamIndex = InvalidIndex;
    bool bHuman = false;
    bool bLocal = false;
    // Replicated on guests, where another player's controller is deliberately unavailable.
    FObjectHandle PlayerState;
};

// The host and each guest independently sample visible human pawns. Reports never directly move or kick a player:
// the VPS validates independent witnesses before deciding sanctions. Guest observation reads replicated memory and queries ground traces.
class FFortAntiCheat
{
public:
    void Initialize(FEngineRuntime& InEngine) { Engine = &InEngine; }

    // A dedicated server samples movement every 250 ms (teleports need 30 m within 500 ms, a sprint covers 1.7 m): half
    // the reads of the check that most often held its game thread in a fight. Aim keeps its own pace.
    void SetMovementSampleInterval(uint64 Milliseconds) { MovementSampleInterval = Milliseconds; }

    void Reset();

    // The GameNetworkManager settings that make the server correct a client's clock and refuse its positions.
    void HardenMovement(const UWorld& World, bool bDedicatedServer = false);

    // `bActive`: the bus has left and the match is not over (warmup respawns and the end screen move pawns legitimately).
    void Tick(const std::vector<FAntiCheatPawn>& Pawns, bool bActive, bool bObserver = false);

    std::vector<FAntiCheatReport> TakeReports();

private:
    struct FWatchedPlayer
    {
        FRemoteAddress Pawn = InvalidRemoteAddress;
        std::string AccountId;
        bool bAccountRead = false;
        bool bAuthorityLogged = false;
        uint64 LastMovementSample = 0, LastAimSample = 0;
        float LastReplicatedTransformTime = 0.0f;
        uint64 LastReplicationAdvance = 0;
        bool bHasReplicationTime = false;
        FortAntiCheat::FMovementMonitor Movement;
        FortAntiCheat::FAimMonitor Aim;
        std::map<std::string, uint64> Reported;
    };

    bool ReadMovement(const FObjectHandle& Pawn, uint64 Now, FortAntiCheat::FMovementSample& Sample, FWatchedPlayer& Player,
        bool bAlive, bool bObserver) const;
    void Handle(const FAntiCheatPawn& Entry, FWatchedPlayer& Player, const FortAntiCheat::FFinding& Finding, uint64 Now);

    FEngineRuntime* Engine = nullptr;
    std::map<FRemoteAddress, FWatchedPlayer> Players;
    std::vector<FAntiCheatReport> Reports;
    FRemoteAddress HardenedWorld = InvalidRemoteAddress;
    uint64 MovementSampleInterval = 100;
};

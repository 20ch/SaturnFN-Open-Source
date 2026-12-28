#pragma once

#include <optional>
#include <utility>

#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "Runtime/Core/Public/Math/RandomStream.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

class FFortAircraftDirector
{
public:
    void Initialize(FEngineRuntime& InEngineRuntime, const AFortGameStateAthena& InGameState);

    void Reset();

    void SetSeed(uint64 Seed) { RandomStream = FRandomStream(Seed); }

    // With a planned heading (degrees) and offset (share of MapRadius), the line is the VPS plan's instead of a random one.
    bool SpawnFlightPath(const FVector& MapCenter, float MapRadius, std::optional<std::pair<float, float>> Planned = std::nullopt);

    void Start(float FlightDurationSeconds, float CurrentTimeSeconds);

    // Runs the game mode's own aircraft phase, which spawns the real battle bus.
    bool StartNative(const FObjectHandle& GameMode, float CurrentTimeSeconds);

    bool IsNative() const;

    void Tick(float CurrentTimeSeconds);

    bool IsFlying() const;

    bool HasLanded() const;

    FObjectHandle GetAircraft() const;

    FVector GetFlightStart() const;

    // The VPS plan moved the native bus (FFortAthenaMatch::ApplyBattleRoyaleBusPlan).
    void SetFlightStart(const FVector& Start) { FlightStart = Start; }

    FVector GetFlightEnd() const;

    FVector GetPositionAtTime(float CurrentTimeSeconds) const;

private:
    FEngineRuntime* EngineRuntime = nullptr;
    AFortGameStateAthena GameState;
    FObjectHandle Aircraft;
    FRandomStream RandomStream;

    FVector FlightStart;
    FVector FlightEnd;

    float FlightStartTime = 0.0f;
    float FlightEndTime = 0.0f;
    bool bFlying = false;
    bool bNative = false;
};

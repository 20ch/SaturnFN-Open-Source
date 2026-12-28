#include "FortniteGame/Public/Gameplay/FortAircraft.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"

#include <algorithm>
#include <cmath>

namespace
{
    constexpr float TwoPi = 6.28318530717958647692f;
    // Upper bound for the native flight; the game normally ends it much sooner.
    constexpr float NativeFlightTimeoutSeconds = 240.0f;
}

void FFortAircraftDirector::Initialize(FEngineRuntime& InEngineRuntime, const AFortGameStateAthena& InGameState)
{
    EngineRuntime = &InEngineRuntime;
    GameState = InGameState;
    Reset();
}

void FFortAircraftDirector::Reset()
{
    Aircraft = FObjectHandle();
    FlightStart = FVector();
    FlightEnd = FVector();
    FlightStartTime = 0.0f;
    FlightEndTime = 0.0f;
    bFlying = false;
    bNative = false;
}

bool FFortAircraftDirector::SpawnFlightPath(const FVector& MapCenter, float MapRadius, std::optional<std::pair<float, float>> Planned)
{
    if (EngineRuntime == nullptr)
    {
        return false;
    }

    const float Angle = Planned ? Planned->first * TwoPi / 360.0f : RandomStream.RandomFloat() * TwoPi;
    const float Offset = Planned ? Planned->second * MapRadius : RandomStream.RandomFloatRange(-MapRadius * 0.25f, MapRadius * 0.25f);

    const FVector Direction(std::cos(Angle), std::sin(Angle), 0.0f);
    const FVector Perpendicular(-Direction.Y, Direction.X, 0.0f);

    const FVector PathCenter = MapCenter + Perpendicular * Offset;

    FlightStart = PathCenter - Direction * MapRadius;
    FlightEnd = PathCenter + Direction * MapRadius;

    FlightStart.Z = GetActiveBuildProfile().AircraftAltitude;
    FlightEnd.Z = GetActiveBuildProfile().AircraftAltitude;

    const UWorld World = EngineRuntime->GetWorld();
    if (!World)
    {
        return false;
    }

    const std::vector<FObjectHandle> ExistingAircraft = World.GetAllActorsOfClass(EngineRuntime->GetUnrealRuntime().FindClass(GetActiveBuildProfile().AssetPaths.AircraftClass));

    if (!ExistingAircraft.empty())
    {
        Aircraft = ExistingAircraft.front();

        AActor AircraftActor(Aircraft);
        AircraftActor.SetActorLocation(FlightStart);

        UE_LOG_DISPLAY("Aircraft", "Using the existing battle bus actor for the flight path");
        return true;
    }

    UE_LOG_WARNING("Aircraft", "No battle bus actor is present, players will be dropped from the flight path directly");
    return true;
}

void FFortAircraftDirector::Start(float FlightDurationSeconds, float CurrentTimeSeconds)
{
    FlightStartTime = CurrentTimeSeconds;
    FlightEndTime = CurrentTimeSeconds + std::max(FlightDurationSeconds, 1.0f);
    bFlying = true;

    if (GameState)
    {
        AFortGameStateAthena MutableGameState = GameState;
        MutableGameState.SetAircraftStartTime(FlightStartTime);
        MutableGameState.SetSkipAircraft(false);
        MutableGameState.ForceNetUpdate();
    }

    UE_LOG_DISPLAY("Aircraft", "Battle bus launched for " + std::to_string(static_cast<int32>(FlightDurationSeconds)) + " seconds");
}

bool FFortAircraftDirector::StartNative(const FObjectHandle& GameMode, float CurrentTimeSeconds)
{
    const uint32 StartAircraftPhase = GetActiveBuildProfile().EngineOffsets.StartAircraftPhase;
    if (EngineRuntime == nullptr || !GameMode || !GameState || StartAircraftPhase == 0)
    {
        return false;
    }

    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();
    if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID)
    {
        return false;
    }

    AFortGameStateAthena MutableGameState = GameState;
    MutableGameState.SetSkipAircraft(false);

    // bDoNotSpawnAircraft = false, as the game's own STARTAIRCRAFT command passes.
    FGameThreadBridge& Bridge = Runtime.GetBridge();
    Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + StartAircraftPhase, { GameMode.GetAddress(), 0 });
    if (!Bridge.WasLastCallSuccessful())
    {
        UE_LOG_ERROR("Aircraft", "The native aircraft phase call did not complete");
        return false;
    }

    Aircraft = GameState.GetObject().GetArrayElementAsObject("Aircrafts", 0);
    if (!Aircraft || GameState.GetGamePhase() != EAthenaGamePhase::Aircraft)
    {
        UE_LOG_WARNING("Aircraft", "The game mode did not spawn a battle bus (phase " + std::to_string(ToUnderlying(GameState.GetGamePhase())) + ")");
        Aircraft = FObjectHandle();
        return false;
    }

    FlightStart = AActor(Aircraft).GetActorLocation();
    FlightStartTime = CurrentTimeSeconds;
    FlightEndTime = CurrentTimeSeconds + NativeFlightTimeoutSeconds;
    bFlying = true;
    bNative = true;

    UE_LOG_DISPLAY("Aircraft", "Battle bus " + Aircraft.GetName() + " launched from " + std::to_string(static_cast<int32>(FlightStart.X)) + "," +
        std::to_string(static_cast<int32>(FlightStart.Y)) + "," + std::to_string(static_cast<int32>(FlightStart.Z)));
    return true;
}

bool FFortAircraftDirector::IsNative() const
{
    return bNative;
}

void FFortAircraftDirector::Tick(float CurrentTimeSeconds)
{
    if (!bFlying)
    {
        return;
    }

    if (bNative)
    {
        // The game mode drives the bus, the jumps and the end of the phase.
        if (GameState.GetGamePhase() != EAthenaGamePhase::Aircraft || CurrentTimeSeconds >= FlightEndTime)
        {
            bFlying = false;
            UE_LOG_DISPLAY("Aircraft", "Battle bus phase ended");
        }
        return;
    }

    if (CurrentTimeSeconds >= FlightEndTime)
    {
        bFlying = false;
        UE_LOG_DISPLAY("Aircraft", "Battle bus flight finished");
        return;
    }

    if (!Aircraft)
    {
        return;
    }

    AActor AircraftActor(Aircraft);
    AircraftActor.SetActorLocation(GetPositionAtTime(CurrentTimeSeconds));
}

bool FFortAircraftDirector::IsFlying() const
{
    return bFlying;
}

bool FFortAircraftDirector::HasLanded() const
{
    return !bFlying && FlightEndTime > 0.0f;
}

FObjectHandle FFortAircraftDirector::GetAircraft() const
{
    return Aircraft;
}

FVector FFortAircraftDirector::GetFlightStart() const
{
    return FlightStart;
}

FVector FFortAircraftDirector::GetFlightEnd() const
{
    return FlightEnd;
}

FVector FFortAircraftDirector::GetPositionAtTime(float CurrentTimeSeconds) const
{
    const float Duration = std::max(FlightEndTime - FlightStartTime, 0.001f);
    const float Alpha = std::clamp((CurrentTimeSeconds - FlightStartTime) / Duration, 0.0f, 1.0f);

    return FlightStart + (FlightEnd - FlightStart) * Alpha;
}

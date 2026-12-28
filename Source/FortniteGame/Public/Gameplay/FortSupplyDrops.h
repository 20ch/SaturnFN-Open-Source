#pragma once

#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/AI/FortAIWorldQuery.h"
#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Core/Public/Math/RandomStream.h"

// The client retains supply-drop waves but omits the map's initial llama pass.
// Use the map's class and scalable quantities, without replacing native actors.
class FFortSupplyDrops
{
public:
    void Reset() { TargetCount = -1; Complete = false; NextAttempt = 0; }

    void Tick(FEngineRuntime& Engine, float WorldTime)
    {
#if FORT_PLATFORM_MAC
        if (Complete || WorldTime < NextAttempt) return;
        const auto World = Engine.GetWorld();
        const auto& Runtime = Engine.GetUnrealRuntime();
        if (!World || Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
        const AFortGameStateAthena State(World.GetGameState());
        if (State.GetGamePhase() != EAthenaGamePhase::SafeZones) return;
        NextAttempt = WorldTime + 1;
        auto Info = State.GetObject().GetObjectProperty("MapInfo");
        if (!Info) for (const auto& Actor : World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaMapInfo"))) { Info = Actor; break; }
        const auto Class = Info.GetObjectProperty("LlamaClass");
        const auto Pawn = Engine.GetLocalPlayer().GetObjectProperty("PlayerController").GetObjectProperty("Pawn");
        if (!Info || !Class || !Pawn) return;
        if (TargetCount < 0)
        {
            const float Min = FortAssets::EvaluateScalableFloat(Runtime, Info.GetPropertyAddress("LlamaQuantityMin"));
            const float Max = FortAssets::EvaluateScalableFloat(Runtime, Info.GetPropertyAddress("LlamaQuantityMax"));
            if (!std::isfinite(Min) || !std::isfinite(Max) || Min < 0 || Max < Min || Max > 100) return;
            TargetCount = Random.RandomRange(static_cast<int32>(Min), static_cast<int32>(Max) + 1);
        }
        auto Existing = World.GetAllActorsOfClass(Class);
        if (static_cast<int32>(Existing.size()) >= TargetCount) { Complete = true; return; }
        struct FPlayableBounds { FVector Origin, BoxExtent; float SphereRadius; };
        const auto Bounds = Info.GetProperty<FPlayableBounds>("CachedPlayableBoundsForClients");
        const auto Center = FortAI::IsFinite(Bounds.Origin) ? Bounds.Origin : FVector();
        const float Radius = GetActiveBuildProfile().MapRadius * 0.8f;
        for (int Attempt = 0; Attempt < 8; ++Attempt)
        {
            const auto Point = Random.RandomPointInCircle(Center, Radius);
            if (std::any_of(Existing.begin(), Existing.end(), [&](const auto& Actor) {
                return FVector::Distance2D(AActor(Actor).GetActorLocation(), Point) < 2000;
            })) continue;
            const auto Floor = FortAI::Trace(Pawn, FVector(Point.X, Point.Y, 25000), FVector(Point.X, Point.Y, -25000));
            if (!Floor.bValid || !Floor.bBlocking || Floor.Normal.Z < 0.75f || Floor.Actor.IsA("BuildingSMActor")) continue;
            const auto Llama = World.SpawnActor(Class, FTransform::FromLocation(Floor.Point + FVector(0,0,20)), {});
            if (!Llama) continue;
            AActor(Llama).ForceNetUpdate();
            UE_LOG_DISPLAY("SupplyDrops", "Spawned map llama " + std::to_string(Existing.size() + 1) + "/" + std::to_string(TargetCount));
            if (static_cast<int32>(Existing.size() + 1) >= TargetCount) Complete = true;
            break;
        }
#endif
    }

private:
    FRandomStream Random;
    int32 TargetCount = -1;
    bool Complete = false;
    float NextAttempt = 0;
};

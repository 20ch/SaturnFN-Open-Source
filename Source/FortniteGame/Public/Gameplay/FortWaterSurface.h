#pragma once

#include "FortniteGame/Public/AI/FortAIWorldQuery.h"

namespace FortWater
{
    inline bool AboveFloor(const FortAI::FTraceResult& Floor, float Height, float MinimumDepth)
    {
        if (!Floor.bValid) return MinimumDepth == 0;
        return !Floor.bBlocking || Height - Floor.Point.Z > MinimumDepth;
    }

    inline FortAI::FTraceResult TraceSurface(const FObjectHandle& Context, const FVector& Start, const FVector& End,
        float MinimumDepth = 0)
    {
        const auto Floor = FortAI::Trace(Context, Start, End);
        // Pickups can land on the floor. A deep-water query has no fallback.
        const auto Support = MinimumDepth > 0 ? FortAI::FTraceResult{} : Floor;
        // Season 13 DefaultEngine.ini maps FCC_Trace_WaterVolume to TraceTypeQuery11.
        // Water bodies ignore visibility and expose simple volume collision only.
        constexpr uint8 WaterVolumeTrace = 11;
        const auto Water = FortAI::Trace(Context, Start, End, 0, WaterVolumeTrace, false);
        if (!Water.bValid || !Water.bBlocking || !Water.Actor.IsA("FortWaterBodyActor")) return Support;

        const auto& Runtime = Context.GetRuntime();
        const auto Function = Water.Actor.FindFunction("GetWaterSurfaceInfo");
        if (!Function) return Support;
        auto Parameters = FortAssets::MakeParameters(Runtime, Function);
        const auto Query = Runtime.FindPropertyInStruct(Function.GetAddress(), "QueryLocation");
        const auto Surface = Runtime.FindPropertyInStruct(Function.GetAddress(), "WaterSurfacePosition");
        if (!FortAssets::FitsIn(Parameters, Query, sizeof(FVector)) ||
            !FortAssets::FitsIn(Parameters, Surface, sizeof(FVector))) return Support;
        // Leave waves disabled so the support height stays stable between checks.
        std::memcpy(Parameters.data() + Query.Offset, &Start, sizeof(Start));
        if (!Water.Actor.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size())) return Support;
        FVector Position;
        std::memcpy(&Position, Parameters.data() + Surface.Offset, sizeof(Position));
        if (std::fabs(Position.Z - Start.Z) < 0.01f)
        {
            // Exclusion volumes echo the query height instead of a water surface.
            // A real surface stays at the same height when queried one cm higher.
            const FVector RaisedQuery = Start + FVector(0, 0, 1);
            std::memcpy(Parameters.data() + Query.Offset, &RaisedQuery, sizeof(RaisedQuery));
            if (!Water.Actor.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size())) return Support;
            std::memcpy(&Position, Parameters.data() + Surface.Offset, sizeof(Position));
            if (std::fabs(Position.Z - RaisedQuery.Z) < 0.01f) return Support;
        }
        if (!FortAI::IsFinite(Position) || Position.Z < End.Z || (MinimumDepth > 0 && Position.Z > Start.Z) ||
            !AboveFloor(Floor, Position.Z, MinimumDepth)) return Support;

        // A trace starting inside water can have no upward impact normal; its
        // actual surface, rather than that volume hit, is what supports the loot.
        return {true, true, FVector(Start.X, Start.Y, Position.Z), FVector(0, 0, 1), Water.Actor};
    }
}

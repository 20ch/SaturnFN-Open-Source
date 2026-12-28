#pragma once

#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "Runtime/Engine/Public/Engine/World.h"
#include <chrono>

namespace FortAI
{
    inline bool IsFinite(const FVector& Point)
    {
        return std::isfinite(Point.X) && std::isfinite(Point.Y) && std::isfinite(Point.Z);
    }

    inline FVector PositionOf(const FObjectHandle& Actor)
    {
        const auto Root = Actor.GetObjectProperty("RootComponent");
        // An unattached root's relative location is its world location.
        if (Root && !Root.GetObjectProperty("AttachParent"))
        {
            const auto Position = Root.GetProperty<FVector>("RelativeLocation");
            if (IsFinite(Position)) return Position;
        }
        return AActor(Actor).GetActorLocation();
    }

    // Trace with the live build's reflected layout, including its FHitResult.
    // A failed query is distinct from a clear line: never shoot on query failure.
    struct FTraceResult
    {
        bool bValid = false;
        bool bBlocking = false;
        FVector Point;
        FVector Normal;
        FObjectHandle Actor;
    };

    // Every trace is a remote call on the blocked game thread: counted and
    // timed to attribute slow AI decisions.
    inline uint64 TraceCalls = 0;
    inline uint64 TraceMicroseconds = 0;

    inline FTraceResult Trace(const FObjectHandle& Context, const FVector& Start, const FVector& End, float Radius = 0,
        uint8 TraceChannel = 0, bool bTraceComplex = true)
    {
        ++TraceCalls;
        struct FTimer
        {
            std::chrono::steady_clock::time_point Start = std::chrono::steady_clock::now();
            ~FTimer() { TraceMicroseconds += std::chrono::duration_cast<std::chrono::microseconds>(std::chrono::steady_clock::now() - Start).count(); }
        } Timer;
        FTraceResult Result;
        if (!Context || !IsFinite(Start) || !IsFinite(End)) return Result;
        const auto& Runtime = Context.GetRuntime();
        const auto Library = Runtime.GetClassDefaultObject("KismetSystemLibrary");
        const auto Function = Library.FindFunction(Radius > 0 ? "SphereTraceSingle" : "LineTraceSingle");
        if (!Function) return Result;
        auto Parameters = FortAssets::MakeParameters(Runtime, Function);
        const auto Put = [&](std::string_view Name, const auto& Value) {
            const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
            if (!FortAssets::FitsIn(Parameters, Field, sizeof(Value))) return false;
            std::memcpy(Parameters.data() + Field.Offset, &Value, sizeof(Value));
            return true;
        };
        const uint8 True = 1, Complex = bTraceComplex ? 1 : 0;
        if (!Put("WorldContextObject", Context.GetAddress()) || !Put("Start", Start) || !Put("End", End) ||
            !Put("TraceChannel", TraceChannel) || !Put("bTraceComplex", Complex) || !Put("bIgnoreSelf", True)) return Result;
        if (Radius > 0 && !Put("Radius", Radius)) return Result;
        const auto Out = Runtime.FindPropertyInStruct(Function.GetAddress(), "OutHit");
        const auto Return = Runtime.FindPropertyInStruct(Function.GetAddress(), "ReturnValue");
        const auto HitType = Runtime.FindObject("/Script/Engine.HitResult");
        if (!HitType || !Out.IsValid() || Out.Offset < 0 || Out.Offset + Out.ElementSize > static_cast<int32>(Parameters.size()) ||
            !FortAssets::FitsIn(Parameters, Return, 1) || !Library.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size())) return Result;
        const auto Read = [&](std::string_view Name, auto& Value) {
            const auto Field = Runtime.FindPropertyInStruct(HitType.GetAddress(), Name);
            if (!Field.IsValid() || Field.ElementSize != sizeof(Value) || Field.Offset < 0 || Field.Offset + static_cast<int32>(sizeof(Value)) > Out.ElementSize) return false;
            std::memcpy(&Value, Parameters.data() + Out.Offset + Field.Offset, sizeof(Value));
            return true;
        };
        Result.bValid = true;
        Result.bBlocking = Parameters[Return.Offset] != 0;
        if (Result.bBlocking)
        {
            FWeakObjectPtrView Actor;
            Result.bValid = Read("ImpactPoint", Result.Point) && Read("ImpactNormal", Result.Normal) && Read("Actor", Actor);
            Result.Actor = Runtime.ResolveWeakObjectReference(Actor);
        }
        return Result;
    }

    inline float FlightFraction(const FVector& Destination, const FVector& Start, const FVector& End)
    {
        const FVector Route(End.X - Start.X, End.Y - Start.Y, 0);
        if (!IsFinite(Destination) || !IsFinite(Start) || !IsFinite(End) || Route.SizeSquared() < 1) return 0.5f;
        const FVector Offset = Destination - Start;
        return std::clamp((Offset.X * Route.X + Offset.Y * Route.Y) / Route.SizeSquared(), 0.0f, 1.0f);
    }

    inline FVector CombatDirection(const FVector& Position, const FVector& Target, float PreferredRange, float Strafe)
    {
        const FVector Delta(Target.X - Position.X, Target.Y - Position.Y, 0);
        const float Distance = Delta.Size2D();
        const FVector Forward = Delta.GetSafeNormal();
        const float Approach = Distance > PreferredRange * 1.2f ? 1.0f : Distance < PreferredRange * 0.6f ? -1.0f : 0.0f;
        return (Forward * Approach + FVector(-Forward.Y, Forward.X, 0) * Strafe).GetSafeNormal();
    }
}

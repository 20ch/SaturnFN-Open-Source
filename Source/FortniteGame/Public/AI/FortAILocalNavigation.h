#pragma once

#include "Runtime/Core/Public/Math/Vector.h"
#include <array>
#include <algorithm>
#include <cmath>

namespace FortAI
{
    inline bool FriendlyBuild(int32 OwnTeam, int32 BuildingTeam)
    {
        return OwnTeam > 0 && OwnTeam < 255 && OwnTeam == BuildingTeam;
    }

    // Keep a useful detour. A sideways or backwards escape from a box
    // shouldn't take priority over opening a wall towards the objective.
    inline bool ShouldBreakThrough(bool PlayerPlaced, bool Pursuing, bool HasRoute, float ForwardProgress)
    {
        if (!HasRoute) return true;
        return PlayerPlaced && (Pursuing || ForwardProgress <= 0.1f);
    }

    inline constexpr float PickaxeReach = 190.0f;

    inline FVector RotateHeading(const FVector& Direction, float Degrees)
    {
        const float Radians = Degrees * 0.0174532925f;
        return {Direction.X * std::cos(Radians) - Direction.Y * std::sin(Radians),
            Direction.X * std::sin(Radians) + Direction.Y * std::cos(Radians), 0};
    }

    inline float CheckedSegmentRemaining(const FVector& Start, const FVector& Direction, float Length, const FVector& Position)
    {
        const auto Offset = Position - Start;
        const float Along = Offset.X * Direction.X + Offset.Y * Direction.Y;
        const float Across = Offset.X * Direction.Y - Offset.Y * Direction.X;
        if (Along < -20 || std::fabs(Across) > 35 || std::fabs(Offset.Z) > 100) return 0;
        return std::max(Length - std::max(Along, 0.0f) - 60, 0.0f);
    }

    // Keep following one side of an obstacle until there is a clear route past
    // it. A short clear heading alone does not mean the corner has been passed.
    // The caller supplies capsule clearance and ground support, including cliffs.
    struct FLocalRoute
    {
        FVector Goal, Heading, ProgressPosition;
        float ContactDistance = 0, ProgressTime = 0, NextTrailSample = 0;
        float Side = 1;
        bool Following = false, Initialized = false;
        struct FVisit { FVector Position; float Time = -1000; };
        std::array<FVisit, 12> Trail{};
        size_t TrailCursor = 0;

        void Reset() { *this = {}; }

        template<typename FProbe>
        bool Steer(const FVector& Position, const FVector& Destination, float Time, float LookAhead,
            FProbe&& Clear, FVector& Direction)
        {
            const float Distance = FVector::Distance2D(Position, Destination);
            const FVector Direct = FVector(Destination.X - Position.X, Destination.Y - Position.Y, 0).GetSafeNormal();
            if (Direct.SizeSquared() < 0.1f) { Following = false; Direction = {}; return true; }
            if (!Initialized || FVector::Distance2D(Goal, Destination) > 900)
            {
                Reset(); Initialized = true; ProgressPosition = Position; ProgressTime = Time;
            }
            if (Following)
                ContactDistance += Distance - FVector::Distance2D(Position, Goal);
            Goal = Destination;
            bool Loop = false;
            if (Time >= NextTrailSample)
            {
                for (const auto& Visit : Trail)
                    if (Time - Visit.Time > 6 && Time - Visit.Time < 24 &&
                        FVector::Distance2D(Visit.Position, Position) < 160) Loop = true;
                Trail[TrailCursor++ % Trail.size()] = {Position, Time};
                NextTrailSample = Time + 1;
            }
            if (FVector::Distance2D(ProgressPosition, Position) > 100)
            { ProgressPosition = Position; ProgressTime = Time; }
            const bool Stalled = Time - ProgressTime > 2.5f;
            if (Following && (Loop || Stalled))
            {
                Side = -Side; Heading = RotateHeading(Heading, 90 * -Side);
                // Permit leaving a cul-de-sac by moving away from the goal.
                ContactDistance = Distance + 500;
                ProgressPosition = Position; ProgressTime = Time;
                for (auto& Visit : Trail) Visit.Time = -1000;
            }
            const float DirectLength = std::min(LookAhead, Distance);
            if ((!Following || Distance < ContactDistance - 120) && Clear(Direct, DirectLength))
            {
                Following = false; Heading = Direction = Direct; return true;
            }
            if (!Following)
            {
                ContactDistance = Distance; Heading = Direct;
                // Choose a side once, considering both sides before making a
                // larger turn. Subsequent decisions retain this choice.
                for (const float Angle : {45.0f, -45.0f, 90.0f, -90.0f, 135.0f, -135.0f, 180.0f})
                {
                    const auto Candidate = RotateHeading(Direct, Angle);
                    if (!Clear(Candidate, LookAhead)) continue;
                    Side = Angle > 0 ? 1 : -1; Following = true;
                    Heading = Direction = Candidate; return true;
                }
            }
            else
            {
                // Turn back towards the obstacle gently; turn away if blocked.
                // This also follows a shoreline or a cliff instead of bouncing
                // between unrelated perpendicular headings every decision.
                for (const float Angle : {-30.0f, 0.0f, 45.0f, 90.0f, 135.0f, 180.0f})
                {
                    const auto Candidate = RotateHeading(Heading, Angle * Side);
                    if (!Clear(Candidate, LookAhead)) continue;
                    Heading = Direction = Candidate; return true;
                }
            }
            Direction = {}; return false;
        }
    };
}

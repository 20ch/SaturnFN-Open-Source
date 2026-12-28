#pragma once

#include "Runtime/Core/Public/Math/Vector.h"
#include "FortniteGame/Public/AI/FortAICombatRules.h"
#include <algorithm>
#include <limits>
#include <vector>

namespace FortAI
{
    struct FPlayerThreat
    {
        float Health = 100, Shield = 0;
        float Distance = 0;
        int32 Enemies = 1;
        bool HasGun = true, HasAmmo = true, RecentlyHit = false;
        float Courage = 1;
        float EnemyDurability = 200;
    };

    inline bool ShouldRetreat(const FPlayerThreat& Threat)
    {
        if (Threat.Enemies <= 0 || !std::isfinite(Threat.Distance) || Threat.Distance > 5000) return false;
        const float Durability = std::max(Threat.Health, 0.0f) + std::max(Threat.Shield, 0.0f) * 0.5f;
        const float Courage = std::clamp(Threat.Courage, 0.7f, 1.3f);
        const bool CanFinishFight = Threat.HasGun && Threat.HasAmmo && Threat.Enemies == 1 &&
            Threat.EnemyDurability < 35 && Durability > 30;
        if (CanFinishFight) return false;
        return ((!Threat.HasGun || !Threat.HasAmmo) && Threat.Distance < 3500) ||
            Durability * Courage < 38 || (Threat.Enemies >= 2 && Durability * Courage < 90) ||
            (Threat.RecentlyHit && Threat.Enemies >= 3);
    }

    // Horizontal acceleration is bounded independently of the decision cadence.
    // Native character movement retains collision, gravity and animation.
    inline FVector SmoothPlayerVelocity(const FVector& Current, const FVector& Desired, float Seconds)
    {
        const float Step = std::clamp(Seconds, 0.0f, 0.1f);
        const FVector Delta(Desired.X - Current.X, Desired.Y - Current.Y, 0);
        const float Limit = (Desired.Size2D() < Current.Size2D() ? 2400.0f : 1600.0f) * Step;
        const auto Change = Delta.GetSafeNormal() * std::min(Delta.Size2D(), Limit);
        return {Current.X + Change.X, Current.Y + Change.Y, Current.Z};
    }

    inline bool AimAligned(const FRotator& Current, const FRotator& Desired, float Distance)
    {
        const float Tolerance = std::clamp(3.0f + 1600.0f / std::max(Distance, 100.0f), 3.0f, 10.0f);
        return std::fabs(std::remainder(Desired.Yaw - Current.Yaw, 360.0f)) <= Tolerance &&
            std::fabs(std::remainder(Desired.Pitch - Current.Pitch, 360.0f)) <= Tolerance;
    }

    inline int ReloadRounds(int Capacity, int Loaded, int Reserve)
    {
        return std::min(std::max(std::clamp(Capacity, 0, 1000) - std::max(Loaded, 0), 0), std::max(Reserve, 0));
    }

    inline float StormMargin(float Radius)
    {
        return std::min(std::clamp(Radius * 0.12f, 100.0f, 1500.0f), Radius * 0.35f);
    }

    inline bool NeedsStormEscape(const FVector& Position, const FVector& Center, float Radius)
    {
        return std::isfinite(Radius) && Radius > 1 &&
            FVector::Distance2D(Position, Center) > Radius - StormMargin(Radius);
    }

    // Enter the nearest safe interior rather than sending every bot to the centre.
    inline FVector SafeInterior(const FVector& Position, const FVector& Center, float Radius)
    {
        if (!std::isfinite(Radius) || Radius <= 1) return Position;
        const FVector Offset(Position.X - Center.X, Position.Y - Center.Y, 0);
        const float Distance = Offset.Size2D();
        const float InteriorRadius = std::max(Radius - StormMargin(Radius) * 1.8f, 0.0f);
        if (Distance <= InteriorRadius) return Position;
        const auto Goal = Center + Offset.GetSafeNormal() * InteriorRadius;
        return FVector(Goal.X, Goal.Y, Position.Z);
    }

    inline bool ShouldRotateToNextZone(const FVector& Position, const FVector& Center, float Radius,
        float ShrinkStart, float Now, float TravelSpeed)
    {
        if (!std::isfinite(Radius) || Radius <= 1 || !std::isfinite(ShrinkStart) || ShrinkStart <= 0 ||
            !std::isfinite(Center.X) || !std::isfinite(Center.Y)) return false;
        const float Distance = FVector::Distance2D(Position, SafeInterior(Position, Center, Radius));
        // Roads, houses and swimming make travel slower than a straight sprint.
        // Reserve time for one blocked route, rather than leaving at the edge.
        const float TravelSeconds = Distance * 1.6f / std::clamp(TravelSpeed, 180.0f, 450.0f);
        return Distance > 100 && Now + TravelSeconds + 35 >= ShrinkStart;
    }

    // Spread landings by taking an unused point with the greatest separation.
    // A seeded starting index randomises equally good choices without replacement.
    inline size_t ChooseLanding(const std::vector<FVector>& Points, const std::vector<FVector>& Occupied, size_t Seed)
    {
        if (Points.empty()) return 0;
        size_t Best = Seed % Points.size();
        float BestDistance = -1;
        for (size_t I = 0; I < Points.size(); ++I)
        {
            const size_t Index = (Seed + I) % Points.size();
            float Nearest = std::numeric_limits<float>::max();
            for (const auto& Taken : Occupied) Nearest = std::min(Nearest, FVector::Distance2D(Points[Index], Taken));
            if (Nearest > BestDistance) { BestDistance = Nearest; Best = Index; }
        }
        return Best;
    }

    inline size_t ChooseDuoLanding(const std::vector<FVector>& Points, const std::vector<FVector>& Occupied, const FVector& Teammate)
    {
        size_t Best = Points.size();
        float BestDistance = 2800;
        for (size_t Index = 0; Index < Points.size(); ++Index)
        {
            const auto& Point = Points[Index];
            const float Distance = FVector::Distance2D(Point, Teammate);
            if (Distance < 650 || Distance >= BestDistance || std::fabs(Point.Z - Teammate.Z) > 500) continue;
            if (std::any_of(Occupied.begin(), Occupied.end(), [&](const auto& Taken) {
                return FVector::Distance2D(Point, Taken) < 650;
            })) continue;
            Best = Index;
            BestDistance = Distance;
        }
        return Best;
    }

    // A player commits to a fight against a weakened enemy instead of trading
    // shots at their weapon's ideal range.
    inline bool ShouldPush(float Health, float Shield, float EnemyDurability, float Distance, bool HasAmmo, float Courage)
    {
        if (!HasAmmo || !std::isfinite(Distance) || Distance > 3500) return false;
        const float Durability = std::max(Health, 0.0f) + std::max(Shield, 0.0f);
        return EnemyDurability <= 75 && Durability * std::clamp(Courage, 0.7f, 1.3f) >= EnemyDurability + 40;
    }

    // Camera turns like a mouse: a fast flick for large corrections, then a
    // slower settle onto the target, rather than one constant turn rate.
    inline float SmoothTurn(float Current, float Desired, float Seconds, float Skill = 1)
    {
        const float Delta = std::remainder(Desired - Current, 360.0f);
        const float Rate = std::clamp(std::fabs(Delta) * 5.0f + 25.0f, 40.0f, 420.0f) * std::clamp(Skill, 0.5f, 1.5f);
        const float Step = Rate * std::clamp(Seconds, 0.0f, 0.25f);
        return std::remainder(Current + std::clamp(Delta, -Step, Step), 360.0f);
    }

    // Seconds before the next side change. Close fights are ADAD spam; at
    // range a player holds a direction, or stands still to shoot accurately.
    inline float StrafeInterval(float Distance, float Random01)
    {
        const float Unit = std::clamp(Random01, 0.0f, 1.0f);
        if (Distance < 1200) return 0.3f + Unit * 0.5f;
        if (Distance < 3000) return 0.7f + Unit * 0.9f;
        return 1.4f + Unit * 1.6f;
    }

    // Aim error in degrees. It starts wide when a target is acquired and
    // settles while the bot keeps tracking it; moving spoils it again.
    inline float TrackingAimError(float Distance, float TrackingSeconds, float Skill, bool bMoving)
    {
        const float Base = AimErrorDegrees(false, Distance);
        const float Settle = 1.0f + 1.5f * std::exp(-std::max(TrackingSeconds, 0.0f) * 1.6f);
        return Base * Settle * (bMoving ? 1.3f : 1.0f) / std::clamp(Skill, 0.5f, 1.5f);
    }

    // Seconds between seeing an enemy and the first shot.
    inline float ReactionSeconds(float Skill, float Random01)
    {
        return (0.42f + std::clamp(Random01, 0.0f, 1.0f) * 0.30f) / std::clamp(Skill, 0.5f, 1.5f);
    }

    // Running speed toward a destination: sprint far away, run near it and
    // slow down only for the last steps instead of creeping up to an item.
    inline float TravelSpeed(float Distance, bool bUrgent)
    {
        if (!std::isfinite(Distance)) return 0;
        const float Speed = bUrgent || Distance > 1200 ? 550.0f : 410.0f;
        return Speed * std::clamp(Distance / 250.0f, 0.35f, 1.0f);
    }

    enum class ENoiseResponse { Ignore, Investigate, Avoid, Assist };

    // What a player does on hearing gunfire: third-party a fight when ready
    // for it, keep away when unarmed or hurt, and help a teammate under fire.
    inline ENoiseResponse RespondToNoise(float Distance, bool bTeammate, bool bArmed, float Durability, float Courage)
    {
        if (!std::isfinite(Distance)) return ENoiseResponse::Ignore;
        if (bTeammate) return bArmed && Distance < 8000 && Distance > 1200 ? ENoiseResponse::Assist : ENoiseResponse::Ignore;
        if (Distance > 7000) return ENoiseResponse::Ignore;
        if (!bArmed) return Distance < 3500 ? ENoiseResponse::Avoid : ENoiseResponse::Ignore;
        if (Durability < 70) return Distance < 2500 ? ENoiseResponse::Avoid : ENoiseResponse::Ignore;
        return Distance < 3500 + 2500 * std::clamp(Courage - 0.7f, 0.0f, 0.6f) / 0.6f ? ENoiseResponse::Investigate : ENoiseResponse::Ignore;
    }

    // The four walls of the 512 cm building cell around a position, for a
    // player who boxes up to heal. Empty when the position is too close to a
    // cell edge: the wall there would be placed into its own capsule.
    struct FWallSlot { FVector Location; float Yaw = 0; bool bRamp = false; };
    inline std::vector<FWallSlot> BoxWalls(const FVector& Position, float GroundZ)
    {
        const float X = std::round(Position.X / 512.0f) * 512.0f;
        const float Y = std::round(Position.Y / 512.0f) * 512.0f;
        if (std::fabs(Position.X - X) > 180 || std::fabs(Position.Y - Y) > 180) return {};
        return {{FVector(X + 256, Y, GroundZ), 90}, {FVector(X - 256, Y, GroundZ), 90},
            {FVector(X, Y + 256, GroundZ), 0}, {FVector(X, Y - 256, GroundZ), 0}};
    }

    inline FVector CoverPosition(const FVector& Position, const FVector& Threat, float GroundZ, float& Yaw)
    {
        const auto Direction = Threat - Position;
        const float X = std::round(Position.X / 512.0f) * 512.0f;
        const float Y = std::round(Position.Y / 512.0f) * 512.0f;
        FVector Point(X, Y, GroundZ);
        if (std::fabs(Direction.X) > std::fabs(Direction.Y))
        {
            const float Sign = Direction.X >= 0 ? 1.0f : -1.0f;
            Point.X += Sign * 256; Yaw = 90;
            if (std::fabs(Point.X - Position.X) < 100) Point.X += Sign * 512;
        }
        else
        {
            const float Sign = Direction.Y >= 0 ? 1.0f : -1.0f;
            Point.Y += Sign * 256; Yaw = 0;
            if (std::fabs(Point.Y - Position.Y) < 100) Point.Y += Sign * 512;
        }
        return Point;
    }

    // A ramp's pivot is the middle of its high edge, and the ramp covers the
    // cell on its local +Y side: at yaw 0 the high end faces -Y. Yaw 90 makes
    // it rise toward +X (measured with the test-ai-ramp probe).
    inline constexpr float RampRiseYaw = 90.0f;

    inline FVector RampRise(const FWallSlot& Ramp)
    {
        const float Radians = (Ramp.Yaw - RampRiseYaw) * 0.0174532925f;
        return {std::cos(Radians), std::sin(Radians), 0};
    }

    inline FVector RampCellCenter(const FWallSlot& Ramp)
    {
        return Ramp.Location - RampRise(Ramp) * 256;
    }

    // The ramp of a "wall and ramp": in the cell on the bot's side of a cover
    // wall, its high edge against that wall, so the bot gains height behind cover.
    inline FWallSlot RampBehindWall(const FWallSlot& Wall, const FVector& Position)
    {
        // A yaw 90 wall stands on an X edge of its cell, a yaw 0 wall on a Y edge.
        const bool XEdge = std::fabs(std::remainder(Wall.Yaw - 90.0f, 180.0f)) < 1;
        const float Sign = (XEdge ? Wall.Location.X - Position.X : Wall.Location.Y - Position.Y) >= 0 ? 1.0f : -1.0f;
        const float Rise = XEdge ? (Sign > 0 ? 0.0f : 180.0f) : (Sign > 0 ? 90.0f : -90.0f);
        FWallSlot Ramp;
        Ramp.Location = Wall.Location;
        Ramp.Yaw = std::remainder(Rise + RampRiseYaw, 360.0f);
        Ramp.bRamp = true;
        return Ramp;
    }

    // A player boxes up in the middle of a fight he is losing, then heals
    // inside, instead of trading shots down to his last hit points.
    inline bool ShouldBoxUp(float Health, float Shield, float Distance, int32 Materials, bool bCanHeal)
    {
        return bCanHeal && Materials >= 40 && Health + Shield < 55 && std::isfinite(Distance) && Distance < 3000;
    }

    // How long a bot holds the trigger, then waits. Single-shot weapons tap;
    // automatic weapons spray up close and tap at range to stay accurate.
    struct FFireBurst { float Hold = 0, Pause = 0; };
    inline FFireBurst FireBurst(bool bSingleShot, float Distance, float Random01, float Random02)
    {
        const float A = std::clamp(Random01, 0.0f, 1.0f), B = std::clamp(Random02, 0.0f, 1.0f);
        if (bSingleShot) return {0.15f + 0.1f * A, 0.35f + 0.30f * B};
        if (Distance > 3500) return {0.18f + 0.12f * A, 0.55f + 0.35f * B};
        return {0.35f + 0.25f * A, 0.35f + 0.30f * B};
    }

    // Running footsteps carry about fifteen metres: a player turns to an enemy
    // that close even when looking elsewhere.
    inline constexpr float HearingRadius = 1500.0f;

    // Decisions share a small time budget per server tick. Bots in a fight
    // decide first, then whoever has waited the longest.
    inline bool ThinksBefore(bool bUrgentA, float NextThinkA, bool bUrgentB, float NextThinkB)
    {
        return bUrgentA != bUrgentB ? bUrgentA : NextThinkA < NextThinkB;
    }
}

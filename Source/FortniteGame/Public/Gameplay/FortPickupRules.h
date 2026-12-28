#pragma once

#include "Runtime/Core/Public/Math/Vector.h"
#include <algorithm>
#include <cmath>

namespace FortPickup
{
    inline bool InAutoPickupRange(const FVector& Pawn, const FVector& Pickup)
    {
        const auto Delta = Pickup - Pawn;
        return std::isfinite(Delta.X) && std::isfinite(Delta.Y) && std::isfinite(Delta.Z) &&
            Delta.X * Delta.X + Delta.Y * Delta.Y <= 135.0f * 135.0f && std::fabs(Delta.Z) <= 140.0f;
    }

    // Distinct landing targets prevent chest/death drops sharing a single point.
    inline FVector ScatterOffset(int32 Index, int32 Count)
    {
        if (Count <= 1) return {};
        const int32 Ring = Index / 8;
        const int32 Slots = std::min(Count - Ring * 8, 8);
        const float Angle = 6.28318530718f * (Index % 8) / std::max(Slots, 1) + Ring * 0.4f;
        const float Radius = 110.0f + Ring * 90.0f;
        return FVector(std::cos(Angle) * Radius, std::sin(Angle) * Radius, 0);
    }

    // Ground pickups only need work within 120 m of a player: toss, fall and auto pickup.
    // A pickup read less than a second ago and farther than that plus 50 m (more than a
    // second of the fastest travel) from every player can wait for a later tick unread.
    constexpr float ActiveRadius = 12000.0f;
    constexpr float CachedPositionMargin = 5000.0f;
    constexpr uint64 CachedPositionMilliseconds = 1000;

    template<class TPlayers>
    bool IsCachedFarFromPlayers(const FVector& Cached, uint64 ReadAt, uint64 Now, const TPlayers& Players)
    {
        if (!ReadAt || Now < ReadAt || Now - ReadAt >= CachedPositionMilliseconds ||
            !std::isfinite(Cached.X) || !std::isfinite(Cached.Y) || !std::isfinite(Cached.Z)) return false;
        constexpr float Radius = ActiveRadius + CachedPositionMargin;
        return std::none_of(Players.begin(), Players.end(), [&](const auto& Player) {
            return (Player.second - Cached).SizeSquared() < Radius * Radius;
        });
    }
}

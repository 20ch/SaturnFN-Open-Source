#pragma once

#include "Runtime/Core/Public/CoreTypes.h"

#include <algorithm>
#include <cmath>
#include <istream>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

// The plan of a Solo, Duo or Squads match: what the VPS drew (Server/Multiplayer/br-plan.js) instead of this host's own chance,
// written by the launcher (Tools/Match/native-config.js). The seed feeds every random stream of the host (loot, bots), the bot count
// replaces the Mac default, the centres move the game's own storm and the heading/offset place the game's own bus. Nothing here
// needs the game, so it is tested alone (Tests/MacRuntimeTests.cpp).
namespace FortBattleRoyale
{
    struct FCenter { int32 Phase = 0; float X = 0.0f, Y = 0.0f; };

    struct FPlan
    {
        std::string PlanHash;
        uint64 Seed = 0;
        int32 Bots = 0;
        std::vector<FCenter> Centers;
        float BusHeadingDegrees = 0.0f;
        // Signed share of the drop zone's smaller half-size between its centre and the bus line.
        float BusOffset = 0.0f;
        bool bBus = false;
    };

    inline bool IsLowerHex(const std::string& Value, size_t Length)
    {
        return Value.size() == Length && std::all_of(Value.begin(), Value.end(), [](char C) { return (C >= '0' && C <= '9') || (C >= 'a' && C <= 'f'); });
    }

    // Line by line: anything unexpected refuses the whole plan, so a host never half-follows it.
    inline std::optional<FPlan> ReadPlan(std::istream& File)
    {
        FPlan Plan;
        std::string Line;
        bool bHeader = false, bSeed = false, bBots = false;
        int32 Lines = 0;
        while (std::getline(File, Line))
        {
            if (Line.empty()) continue;
            if (++Lines > 64) return std::nullopt;
            std::istringstream Fields(Line);
            std::string Kind;
            Fields >> Kind;
            bool bValid = false;
            if (Kind == "brplan") { int32 Version = 0; bValid = !bHeader && static_cast<bool>(Fields >> Version) && Version == 1; bHeader = bValid; }
            else if (!bHeader) return std::nullopt;
            else if (Kind == "hash") bValid = Plan.PlanHash.empty() && static_cast<bool>(Fields >> Plan.PlanHash) && IsLowerHex(Plan.PlanHash, 64);
            else if (Kind == "seed")
            {
                std::string Hex;
                bValid = !bSeed && static_cast<bool>(Fields >> Hex) && IsLowerHex(Hex, 16);
                if (bValid) { Plan.Seed = std::stoull(Hex, nullptr, 16); bSeed = true; }
            }
            else if (Kind == "bots") { bValid = !bBots && static_cast<bool>(Fields >> Plan.Bots) && Plan.Bots >= 0 && Plan.Bots <= 99; bBots = bValid; }
            else if (Kind == "center")
            {
                FCenter Center;
                bValid = static_cast<bool>(Fields >> Center.Phase >> Center.X >> Center.Y) && Center.Phase == static_cast<int32>(Plan.Centers.size()) + 1 &&
                    Plan.Centers.size() < 32 && std::isfinite(Center.X) && std::isfinite(Center.Y) && std::abs(Center.X) <= 1e6f && std::abs(Center.Y) <= 1e6f;
                if (bValid) Plan.Centers.push_back(Center);
            }
            else if (Kind == "bus")
            {
                bValid = !Plan.bBus && static_cast<bool>(Fields >> Plan.BusHeadingDegrees >> Plan.BusOffset) && std::isfinite(Plan.BusHeadingDegrees) &&
                    Plan.BusHeadingDegrees >= 0.0f && Plan.BusHeadingDegrees < 360.0f && std::isfinite(Plan.BusOffset) && std::abs(Plan.BusOffset) <= 0.5f;
                Plan.bBus = bValid;
            }
            if (!bValid) return std::nullopt;
            std::string Extra;
            if (Fields >> Extra) return std::nullopt;
        }
        if (!bHeader || !IsLowerHex(Plan.PlanHash, 64) || !bSeed || !bBots || Plan.Centers.empty() || !Plan.bBus) return std::nullopt;
        return Plan;
    }

    // One stream's seed: SplitMix64 of the plan's seed and the stream's salt, so loot and bots never share a sequence.
    inline uint64 StreamSeed(uint64 Seed, uint64 Salt)
    {
        uint64 Value = Seed + Salt * 0x9E3779B97F4A7C15ull;
        Value = (Value ^ (Value >> 30)) * 0xBF58476D1CE4E5B9ull;
        Value = (Value ^ (Value >> 27)) * 0x94D049BB133111EBull;
        Value ^= Value >> 31;
        return Value ? Value : 1;
    }
    enum class EStream : uint64 { Loot = 1, BotDirector = 2, BotBehavior = 3, Storm = 4, Bus = 5 };

    struct FPoint { float X = 0.0f, Y = 0.0f; };

    // Where the planned centre may go: like the game's own storm, the next circle stays inside the current one.
    inline FPoint ClampCenter(FPoint Current, float CurrentRadius, FPoint Planned, float NextRadius)
    {
        const float Reach = std::max(CurrentRadius - NextRadius, 0.0f);
        const float DX = Planned.X - Current.X, DY = Planned.Y - Current.Y, Distance = std::hypot(DX, DY);
        if (Distance <= Reach) return Planned;
        if (Distance <= 0.0f) return Current;
        return {Current.X + DX / Distance * Reach, Current.Y + DY / Distance * Reach};
    }

    // The planned centre of the game mode's storm phase (1 for the first circle): a 0-based index into the plan's centres, or -1
    // before the first circle and past the planned ones. The host clamps it to the radii the game really uses.
    inline int32 PlanIndexForPhase(int32 ModePhase, int32 PlannedCenters)
    {
        return ModePhase >= 1 && ModePhase <= PlannedCenters ? ModePhase - 1 : -1;
    }

    struct FBusLine { FPoint Start; float YawDegrees = 0.0f; };

    // The planned bus line across the drop zone: the game's length, a new heading and a new offset from the zone's centre.
    inline FBusLine PlanBusLine(FPoint ZoneCenter, float ZoneHalfSize, float LengthUu, float HeadingDegrees, float Offset)
    {
        const float Radians = HeadingDegrees * 3.14159265358979323846f / 180.0f;
        const FPoint Direction{std::cos(Radians), std::sin(Radians)};
        const FPoint Middle{ZoneCenter.X - Direction.Y * Offset * ZoneHalfSize, ZoneCenter.Y + Direction.X * Offset * ZoneHalfSize};
        return {{Middle.X - Direction.X * LengthUu / 2.0f, Middle.Y - Direction.Y * LengthUu / 2.0f}, HeadingDegrees};
    }
}

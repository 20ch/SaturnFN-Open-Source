#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <deque>
#include <string>
#include <string_view>
#include <vector>

// Lag compensation, the way Fortnite 13.40 already does it and the way SaturnFN bounds it.
//
// The shooter's own game decides a hit: a hitscan weapon traces on the shooter's machine and sends the hits to the server
// in the ability's target data (UAbilitySystemComponent::ServerSetReplicatedTargetData), and the server applies them. The
// shooter aimed at where its game drew the target: the server's position of that target one round trip plus the client's
// smoothing ago. That is lag compensation without any limit: with a 400 ms round trip, a player who reached cover half a
// second ago still takes the shot.
//
// Here the server keeps where every player pawn was over the last second and checks each hit against it. A hit is fair
// when the target was at the impact point within the shooter's own delay (round trip + smoothing), capped at
// MaxRewindMilliseconds. A hit that only matches an older position than that is "too late": in enforce mode it hits nothing.
namespace FortLagCompensation
{
struct FVec
{
    float X = 0, Y = 0, Z = 0;
};

inline bool IsFinite(const FVec& V) { return std::isfinite(V.X) && std::isfinite(V.Y) && std::isfinite(V.Z); }

enum class EMode : uint8_t
{
    Off,      // No hook, no history: only the network report.
    Observe,  // Every hit is judged and counted; none is changed.
    Enforce,  // A "too late" hit loses its target.
};

inline const char* ModeName(EMode Mode)
{
    switch (Mode)
    {
    case EMode::Off: return "off";
    case EMode::Observe: return "observe";
    case EMode::Enforce: return "enforce";
    }
    return "?";
}

inline bool ParseMode(std::string_view Text, EMode& Mode)
{
    if (Text == "off") Mode = EMode::Off;
    else if (Text == "observe") Mode = EMode::Observe;
    else if (Text == "enforce") Mode = EMode::Enforce;
    else return false;
    return true;
}

struct FSettings
{
    // The longest delay compensated, the client's smoothing included: a 200 ms round trip plus 100 ms of smoothing.
    uint32_t MaxRewindMilliseconds = 300;
    // How long after the server's position a client draws another player (NetworkSimulatedSmoothLocationTime, 0.1 s).
    uint32_t SmoothingMilliseconds = 100;
    // Jitter, the server's frame and the sampling period.
    uint32_t SlackMilliseconds = 75;
    // How much history is kept: enough to tell a late hit from one that matches nowhere.
    uint32_t HistoryMilliseconds = 1000;
    // Where an impact can be around the capsule centre (the pawn's root): an ellipsoid, wide enough for arms, the head,
    // a crouch and a knocked pawn. Generous on purpose: only a target that moved well away is refused.
    float HorizontalCentimeters = 100.0f;
    float VerticalCentimeters = 140.0f;
    // Two samples farther apart than this were a teleport (drop, launch, respawn), not a straight move.
    float TeleportCentimeters = 1500.0f;
};

struct FSample
{
    uint64_t TimeMs = 0;
    FVec Location;
};

// Where one pawn was, oldest first.
class FHistory
{
public:
    void Add(uint64_t TimeMs, const FVec& Location, uint32_t KeepMilliseconds)
    {
        if (!IsFinite(Location)) return;
        if (!Samples.empty() && TimeMs <= Samples.back().TimeMs) { Samples.back().Location = Location; return; }
        Samples.push_back({TimeMs, Location});
        while (Samples.size() > 2 && TimeMs - Samples[1].TimeMs > KeepMilliseconds) Samples.pop_front();
    }

    void Reset() { Samples.clear(); }
    bool IsEmpty() const { return Samples.empty(); }
    const std::deque<FSample>& Get() const { return Samples; }

private:
    std::deque<FSample> Samples;
};

enum class EVerdict : uint8_t
{
    Fair,       // The target was there within the shooter's delay.
    NoHistory,  // Nothing to compare with (a bot, a pawn that just spawned): accepted.
    TooLate,    // The target was there, but longer ago than the cap allows.
    Elsewhere,  // The target was nowhere near the impact in the whole history (counted, never refused: see Judge).
};

inline const char* VerdictName(EVerdict Verdict)
{
    switch (Verdict)
    {
    case EVerdict::Fair: return "fair";
    case EVerdict::NoHistory: return "no-history";
    case EVerdict::TooLate: return "too-late";
    case EVerdict::Elsewhere: return "elsewhere";
    }
    return "?";
}

// The shooter's own delay: round trip plus smoothing. An unknown ping (0) is given the whole cap.
inline uint32_t RewindMilliseconds(uint32_t PingMilliseconds, const FSettings& Settings)
{
    return PingMilliseconds ? PingMilliseconds + Settings.SmoothingMilliseconds : Settings.MaxRewindMilliseconds;
}

// How far back a hit may match: the shooter's delay, never more than the cap, plus the slack.
inline uint32_t AllowedRewindMilliseconds(uint32_t PingMilliseconds, const FSettings& Settings)
{
    return std::min(RewindMilliseconds(PingMilliseconds, Settings), Settings.MaxRewindMilliseconds) + Settings.SlackMilliseconds;
}

// The impact's distance from the path a pawn followed between two samples, in "capsules" (1: on the edge of the ellipsoid).
inline float CapsuleDistance(const FVec& Impact, const FVec& From, const FVec& To, const FSettings& Settings)
{
    const float Scale = Settings.HorizontalCentimeters / Settings.VerticalCentimeters;
    const float DX = To.X - From.X, DY = To.Y - From.Y, DZ = (To.Z - From.Z) * Scale;
    const float PX = Impact.X - From.X, PY = Impact.Y - From.Y, PZ = (Impact.Z - From.Z) * Scale;
    const float Length = DX * DX + DY * DY + DZ * DZ;
    const float T = Length > 0 ? std::clamp((PX * DX + PY * DY + PZ * DZ) / Length, 0.0f, 1.0f) : 0.0f;
    const float EX = PX - T * DX, EY = PY - T * DY, EZ = PZ - T * DZ;
    return std::sqrt(EX * EX + EY * EY + EZ * EZ) / Settings.HorizontalCentimeters;
}

inline FVec Lerp(const FVec& A, const FVec& B, float T) { return {A.X + (B.X - A.X) * T, A.Y + (B.Y - A.Y) * T, A.Z + (B.Z - A.Z) * T}; }

// Was the pawn at Impact at some time in [FromMs, now]? Consecutive samples are joined unless they are a teleport apart.
inline bool WasNear(const std::deque<FSample>& Samples, const FVec& Impact, uint64_t FromMs, const FSettings& Settings)
{
    if (Samples.empty()) return false;
    const float Teleport2 = Settings.TeleportCentimeters * Settings.TeleportCentimeters;
    for (size_t Index = 0; Index < Samples.size(); ++Index)
    {
        const auto& Sample = Samples[Index];
        const bool bLast = Index + 1 == Samples.size();
        if (bLast)
        {
            if (Sample.TimeMs >= FromMs && CapsuleDistance(Impact, Sample.Location, Sample.Location, Settings) <= 1.0f) return true;
            continue;
        }
        const auto& Next = Samples[Index + 1];
        if (Next.TimeMs < FromMs) continue;
        const float DX = Next.Location.X - Sample.Location.X, DY = Next.Location.Y - Sample.Location.Y, DZ = Next.Location.Z - Sample.Location.Z;
        FVec From = Sample.Location;
        if (DX * DX + DY * DY + DZ * DZ > Teleport2)
        {
            if (Sample.TimeMs >= FromMs && CapsuleDistance(Impact, From, From, Settings) <= 1.0f) return true;
            continue;
        }
        if (Sample.TimeMs < FromMs && Next.TimeMs > Sample.TimeMs)
            From = Lerp(Sample.Location, Next.Location, static_cast<float>(FromMs - Sample.TimeMs) / static_cast<float>(Next.TimeMs - Sample.TimeMs));
        if (CapsuleDistance(Impact, From, Next.Location, Settings) <= 1.0f) return true;
    }
    return false;
}

struct FJudgement
{
    EVerdict Verdict = EVerdict::NoHistory;
    uint32_t AllowedRewindMs = 0;
};

// `Samples`: the target's history, its live position last. `NowMs`: when the hit reached the server.
inline FJudgement Judge(const std::deque<FSample>& Samples, const FVec& Impact, uint64_t NowMs, uint32_t PingMilliseconds,
    const FSettings& Settings)
{
    FJudgement Result;
    Result.AllowedRewindMs = AllowedRewindMilliseconds(PingMilliseconds, Settings);
    if (Samples.empty() || !IsFinite(Impact)) return Result;
    const uint64_t FromMs = NowMs > Result.AllowedRewindMs ? NowMs - Result.AllowedRewindMs : 0;
    if (WasNear(Samples, Impact, FromMs, Settings)) Result.Verdict = EVerdict::Fair;
    // The whole history: the target was there, only too long ago. Otherwise nowhere near: a hitbox this check does not
    // model (a vehicle seat, an animation) or a forged hit. That one is only counted: refusing it would trust this model
    // more than the game's own.
    else Result.Verdict = WasNear(Samples, Impact, 0, Settings) ? EVerdict::TooLate : EVerdict::Elsewhere;
    return Result;
}

inline bool ShouldRefuse(EMode Mode, EVerdict Verdict) { return Mode == EMode::Enforce && Verdict == EVerdict::TooLate; }

// A hit as the shooter's game sent it. The impact must lie on the shot's own trace, or the bytes were not a hit result.
inline bool IsPlausibleHit(const FVec& TraceStart, const FVec& TraceEnd, const FVec& Impact)
{
    if (!IsFinite(TraceStart) || !IsFinite(TraceEnd) || !IsFinite(Impact)) return false;
    const float DX = TraceEnd.X - TraceStart.X, DY = TraceEnd.Y - TraceStart.Y, DZ = TraceEnd.Z - TraceStart.Z;
    const float Length2 = DX * DX + DY * DY + DZ * DZ;
    if (Length2 < 1.0f || Length2 > 1e12f) return false;
    const float PX = Impact.X - TraceStart.X, PY = Impact.Y - TraceStart.Y, PZ = Impact.Z - TraceStart.Z;
    const float T = (PX * DX + PY * DY + PZ * DZ) / Length2;
    if (T < -0.01f || T > 1.01f) return false;
    const float EX = PX - T * DX, EY = PY - T * DY, EZ = PZ - T * DZ;
    // A few centimetres: the impact point is on the target's surface, the trace's line goes through it.
    return EX * EX + EY * EY + EZ * EZ <= 50.0f * 50.0f;
}

// One player's network over a report period.
struct FNetStats
{
    uint32_t PingSamples = 0;
    uint64_t PingTotal = 0;
    uint32_t PingMax = 0, PingLast = 0;
    uint64_t JitterTotal = 0;
    uint32_t Hits = 0, Fair = 0, TooLate = 0, Elsewhere = 0, NoHistory = 0, Refused = 0;

    void AddPing(uint32_t Ping)
    {
        if (!Ping) return;
        if (PingSamples) JitterTotal += Ping > PingLast ? Ping - PingLast : PingLast - Ping;
        ++PingSamples; PingTotal += Ping; PingMax = std::max(PingMax, Ping); PingLast = Ping;
    }

    void AddHit(EVerdict Verdict, bool bRefused)
    {
        ++Hits;
        switch (Verdict)
        {
        case EVerdict::Fair: ++Fair; break;
        case EVerdict::NoHistory: ++NoHistory; break;
        case EVerdict::TooLate: ++TooLate; break;
        case EVerdict::Elsewhere: ++Elsewhere; break;
        }
        if (bRefused) ++Refused;
    }

    uint32_t AveragePing() const { return PingSamples ? static_cast<uint32_t>(PingTotal / PingSamples) : 0; }
    uint32_t AverageJitter() const { return PingSamples > 1 ? static_cast<uint32_t>(JitterTotal / (PingSamples - 1)) : 0; }
    // Worth a line of its own in the report.
    bool IsNotable(uint32_t HighPing) const { return AveragePing() >= HighPing || PingMax >= HighPing * 2 || TooLate || Elsewhere; }

    // Keeps the last ping so the next period's jitter continues from it.
    void ResetPeriod() { const uint32_t Last = PingLast; *this = FNetStats(); PingLast = Last; }
};

inline std::string Describe(const FNetStats& Stats)
{
    std::string Text = "ping " + std::to_string(Stats.AveragePing()) + " ms (max " + std::to_string(Stats.PingMax) +
        ", jitter " + std::to_string(Stats.AverageJitter()) + ")";
    if (Stats.Hits)
        Text += ", hits " + std::to_string(Stats.Hits) + " (fair " + std::to_string(Stats.Fair) + ", too-late " +
            std::to_string(Stats.TooLate) + ", elsewhere " + std::to_string(Stats.Elsewhere) + ", no-history " +
            std::to_string(Stats.NoHistory) + ", refused " + std::to_string(Stats.Refused) + ")";
    return Text;
}

// The time a server function's handler held the game thread, over a report period.
struct FHandlerTiming
{
    uint32_t Calls = 0;
    uint64_t TotalMicroseconds = 0;
    uint64_t MaxMicroseconds = 0;

    void Add(uint64_t Microseconds) { ++Calls; TotalMicroseconds += Microseconds; MaxMicroseconds = std::max(MaxMicroseconds, Microseconds); }
    uint64_t AverageMicroseconds() const { return Calls ? TotalMicroseconds / Calls : 0; }
};
}

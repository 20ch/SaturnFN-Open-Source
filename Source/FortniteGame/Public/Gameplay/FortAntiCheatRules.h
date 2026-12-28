#pragma once

#include "Runtime/Core/Public/CoreMinimal.h"

#include <algorithm>
#include <cmath>
#include <deque>
#include <functional>
#include <string>
#include <utility>
#include <vector>

// Movement and aim observations shared by the host and read-only peer observers. A finding is evidence only: the VPS
// (Server/Multiplayer/anti-cheat.js) requires independent confirmations before applying movement sanctions.
namespace FortAntiCheat
{
    enum class ECheck : uint8 { Fly, Speed, Teleport, AimSnap, AimLock };

    inline const char* CheckName(ECheck Check)
    {
        switch (Check)
        {
        case ECheck::Fly: return "fly";
        case ECheck::Speed: return "speed";
        case ECheck::Teleport: return "teleport";
        case ECheck::AimSnap: return "aim_snap";
        case ECheck::AimLock: return "aim_lock";
        }
        return "unknown";
    }

    struct FFinding
    {
        ECheck Check = ECheck::Fly;
        // Strong evidence requires independent confirmation; isolated anomalies remain suspicions.
        bool bCheat = false;
        std::string Detail;
        std::vector<std::pair<std::string, float>> Evidence;
    };

    // EMovementMode values of the pawn's CharacterMovement.
    inline constexpr uint8 MoveWalking = 1, MoveNavWalking = 2, MoveFalling = 3, MoveFlying = 5;
    inline constexpr float Gravity = 980.0f;

    struct FMovementSample
    {
        uint64 TimeMs = 0;
        FVector Location;
        uint8 Mode = 0;
        float MaxWalkSpeed = 0.0f;
        float GravityScale = 1.0f;
        // Bus, vehicle, zipline, carried, skydiving, gliding, swimming, custom movement, dead: the rules do not apply.
        bool bExempt = false;
        // A peer may prove sustained airborne behavior only while server transform replication is advancing.
        bool bReplicationFresh = true;
    };

    struct FMovementLimits
    {
        // Ground speed is averaged over windows this long; a lag burst fills one window, a speedhack every one.
        uint64 SpeedWindowMs = 2000;
        float SpeedRatio = 1.6f;
        float SpeedSlackCmPerSecond = 150.0f;
        int32 SpeedWindowsForCheat = 3;
        // Repeated ground steps this far, after steady movement. A single replication correction is only a suspicion.
        float TeleportCm = 3000.0f;
        uint64 TeleportGapMs = 500;
        int32 TeleportsForCheat = 3;
        uint64 TeleportWindowMs = 10000;
        // Airborne this long while its height range stays a fraction of what gravity alone would make it fall.
        uint64 HoverMs = 3000;
        float HoverRangeFraction = 0.2f;
        uint64 HoverCheatMs = 6000;
        uint64 HoverReportMs = 5000;
        // After leaving an exempt state (landing, leaving a vehicle), the pawn gets this long before the rules apply.
        uint64 GraceMs = 2000;
    };

    // One pawn's movement. Ground limits do not apply to launch-pad impulses, falling or vehicle physics.
    class FMovementMonitor
    {
    public:
        explicit FMovementMonitor(FMovementLimits InLimits = {}) : Limits(InLimits) {}

        // Called by the host when it moves the pawn itself (rubber band, respawn): the jump is not the player's.
        void Reset(uint64 NowMs)
        {
            Clear();
            GraceUntil = NowMs + Limits.GraceMs;
        }

        bool HasLastValid() const { return bHasLastValid; }
        const FVector& LastValid() const { return LastValidLocation; }

        std::vector<FFinding> Add(const FMovementSample& Sample)
        {
            std::vector<FFinding> Findings;
            const bool bGround = Sample.Mode == MoveWalking || Sample.Mode == MoveNavWalking;
            const bool bAir = Sample.Mode == MoveFalling || Sample.Mode == MoveFlying;
            if (!std::isfinite(Sample.Location.X) || !std::isfinite(Sample.Location.Y) || !std::isfinite(Sample.Location.Z) ||
                !std::isfinite(Sample.MaxWalkSpeed) || !std::isfinite(Sample.GravityScale) || Sample.GravityScale <= 0 ||
                Sample.bExempt || (!bGround && !bAir))
            {
                Reset(Sample.TimeMs);
                return Findings;
            }
            // Missing updates, respawn and an observer's replication pause break the evidence window.
            if (!Samples.empty() && (Sample.TimeMs <= Samples.back().TimeMs ||
                Sample.TimeMs - Samples.back().TimeMs > Limits.TeleportGapMs)) Reset(Sample.TimeMs);
            // Landing after a bounce, glider or vehicle ejection can retain the previous horizontal impulse.
            if (bGround && !Samples.empty() && Samples.back().Mode != MoveWalking && Samples.back().Mode != MoveNavWalking)
                Reset(Sample.TimeMs);
            const bool bGrace = Sample.TimeMs < GraceUntil;
            if (!bGrace && bGround && !Samples.empty()) CheckTeleport(Sample, Findings);
            Samples.push_back(Sample);
            while (Samples.size() > 1 && Sample.TimeMs - Samples.front().TimeMs > 4 * Limits.SpeedWindowMs) Samples.pop_front();
            if (bGround) { bHasLastValid = true; LastValidLocation = Sample.Location; }
            if (bGrace) { WindowStart = 0; Airborne.clear(); HoverLevel = 0; return Findings; }
            if (bGround) CheckSpeed(Sample, Findings);
            else { WindowStart = 0; FastWindows = 0; }
            CheckHover(Sample, bAir, Findings);
            return Findings;
        }

    private:
        static float Seconds(uint64 Milliseconds) { return static_cast<float>(Milliseconds) / 1000.0f; }

        void Clear() { Samples.clear(); Airborne.clear(); HoverLevel = 0; LastHoverReport = 0; WindowStart = 0; FastWindows = 0; Teleports.clear(); bHasLastValid = false; }

        void CheckTeleport(const FMovementSample& Sample, std::vector<FFinding>& Findings)
        {
            const auto& Previous = Samples.back();
            const uint64 Gap = Sample.TimeMs - Previous.TimeMs;
            const float Step = FVector::Distance(Previous.Location, Sample.Location);
            if (Gap == 0 || Gap > Limits.TeleportGapMs || Step < Limits.TeleportCm || Samples.size() < 5) return;
            // Only from steady movement: after a stall the server applies the late moves at once, a legitimate jump.
            for (size_t Index = Samples.size() - 4; Index < Samples.size(); ++Index)
            {
                const auto& Before = Samples[Index - 1], &After = Samples[Index];
                if ((Before.Mode != MoveWalking && Before.Mode != MoveNavWalking) ||
                    (After.Mode != MoveWalking && After.Mode != MoveNavWalking) ||
                    After.TimeMs - Before.TimeMs > Limits.TeleportGapMs || FVector::Distance2D(Before.Location, After.Location) < 5.0f) return;
            }
            while (!Teleports.empty() && Sample.TimeMs - Teleports.front() > Limits.TeleportWindowMs) Teleports.pop_front();
            Teleports.push_back(Sample.TimeMs);
            Findings.push_back({ECheck::Teleport, static_cast<int32>(Teleports.size()) >= Limits.TeleportsForCheat, "déplacé de " + std::to_string(static_cast<int32>(Step / 100)) + " m en " +
                std::to_string(Gap) + " ms", {{"stepCm", Step}, {"gapMs", static_cast<float>(Gap)}, {"teleports", static_cast<float>(Teleports.size())}}});
        }

        void CheckSpeed(const FMovementSample& Sample, std::vector<FFinding>& Findings)
        {
            if (WindowStart == 0) { WindowStart = Sample.TimeMs; WindowFrom = Sample.Location; WindowMaxSpeed = Sample.MaxWalkSpeed; return; }
            WindowMaxSpeed = std::max(WindowMaxSpeed, Sample.MaxWalkSpeed);
            const uint64 Elapsed = Sample.TimeMs - WindowStart;
            if (Elapsed < Limits.SpeedWindowMs) return;
            const float Speed = FVector::Distance2D(WindowFrom, Sample.Location) / Seconds(Elapsed);
            const float Allowed = WindowMaxSpeed * Limits.SpeedRatio + Limits.SpeedSlackCmPerSecond;
            const bool bFast = WindowMaxSpeed >= 100.0f && Speed > Allowed;
            FastWindows = bFast ? FastWindows + 1 : 0;
            if (bFast)
            {
                const bool bCheat = FastWindows >= Limits.SpeedWindowsForCheat;
                Findings.push_back({ECheck::Speed, bCheat, std::to_string(static_cast<int32>(Speed)) + " cm/s au sol pendant " +
                    std::to_string(FastWindows * Limits.SpeedWindowMs / 1000) + " s (max " + std::to_string(static_cast<int32>(WindowMaxSpeed)) + ")",
                    {{"speedCmS", Speed}, {"maxWalkSpeed", WindowMaxSpeed}, {"windows", static_cast<float>(FastWindows)}}});
            }
            WindowStart = Sample.TimeMs; WindowFrom = Sample.Location; WindowMaxSpeed = Sample.MaxWalkSpeed;
        }

        void CheckHover(const FMovementSample& Sample, bool bAir, std::vector<FFinding>& Findings)
        {
            if (!bAir || !Sample.bReplicationFresh)
            {
                // Polling a frozen replicated transform is not fresh evidence of hovering. Restart the entire proof
                // window after replication resumes, including a previously confirmed flight's refresh cadence.
                Airborne.clear(); HoverLevel = 0; LastHoverReport = 0;
                return;
            }
            Airborne.push_back(Sample);
            const uint64 Duration = Sample.TimeMs - Airborne.front().TimeMs;
            if (Duration < Limits.HoverMs) return;
            // Over the last HoverMs a body in free fall drops at least g·(T/2)², even around the top of a jump.
            float Low = Sample.Location.Z, High = Sample.Location.Z;
            for (const auto& Entry : Airborne)
                if (Sample.TimeMs - Entry.TimeMs <= Limits.HoverMs) { Low = std::min(Low, Entry.Location.Z); High = std::max(High, Entry.Location.Z); }
            const float Half = Seconds(Limits.HoverMs) / 2;
            const float Expected = Gravity * std::max(Sample.GravityScale, 0.1f) * Half * Half;
            if (High - Low >= Expected * Limits.HoverRangeFraction) return;
            // Refresh sustained evidence so a peer whose replication arrives later can corroborate it.
            const int32 Level = Duration >= Limits.HoverCheatMs ? 2 : 1;
            if (Level <= HoverLevel && Sample.TimeMs - LastHoverReport < Limits.HoverReportMs) return;
            HoverLevel = Level; LastHoverReport = Sample.TimeMs;
            Findings.push_back({ECheck::Fly, Level == 2, "en l’air sans tomber depuis " + std::to_string(Duration / 1000) +
                " s (écart de hauteur " + std::to_string(static_cast<int32>(High - Low)) + " cm)",
                {{"airborneMs", static_cast<float>(Duration)}, {"heightRangeCm", High - Low}, {"gravityScale", Sample.GravityScale},
                 {"flyingMode", Sample.Mode == MoveFlying ? 1.0f : 0.0f}}});
        }

        FMovementLimits Limits;
        std::deque<FMovementSample> Samples;
        std::vector<FMovementSample> Airborne;
        int32 HoverLevel = 0;
        uint64 GraceUntil = 0;
        uint64 WindowStart = 0;
        FVector WindowFrom;
        float WindowMaxSpeed = 0.0f;
        int32 FastWindows = 0;
        std::deque<uint64> Teleports;
        uint64 LastHoverReport = 0;
        bool bHasLastValid = false;
        FVector LastValidLocation;
    };

    // ---- aim
    inline constexpr float DegreesPerRadian = 57.2957795f;

    inline FVector AimDirection(const FRotator& Rotation)
    {
        const float Pitch = Rotation.Pitch / DegreesPerRadian, Yaw = Rotation.Yaw / DegreesPerRadian;
        return FVector(std::cos(Pitch) * std::cos(Yaw), std::cos(Pitch) * std::sin(Yaw), std::sin(Pitch));
    }

    inline float AngleDegrees(const FVector& A, const FVector& B)
    {
        const FVector U = A.GetSafeNormal(), V = B.GetSafeNormal();
        const float Dot = std::clamp(U.X * V.X + U.Y * V.Y + U.Z * V.Z, -1.0f, 1.0f);
        return std::acos(Dot) * DegreesPerRadian;
    }

    // The game aims from a third-person camera over the shoulder: seen from the pawn's eyes, a perfect aim misses by up to
    // that offset. The allowance shrinks with distance.
    inline float AimAllowanceDegrees(float DistanceCm, float Base = 1.0f, float CameraOffsetCm = 70.0f)
    {
        return Base + std::atan2(CameraOffsetCm, std::max(DistanceCm, 1.0f)) * DegreesPerRadian;
    }

    struct FAimTarget
    {
        uint64 Id = 0;
        FVector Point;
    };

    struct FAimSample
    {
        uint64 TimeMs = 0;
        FRotator Aim;
        FVector Eye;
        std::vector<FAimTarget> Targets;
    };

    struct FAimLimits
    {
        float SnapDegrees = 25.0f;
        uint64 SnapGapMs = 70;
        float SnapStopDegrees = 1.5f;
        float MinDistanceCm = 800.0f, MaxDistanceCm = 12000.0f;
        int32 SnapSuspect = 6, SnapCheat = 15;
        float SnapSuspectShare = 0.4f, SnapCheatShare = 0.6f;
        // Locked on a target crossing fast enough that a hand-held mouse visibly wobbles around it.
        float LockTargetDegreesPerSecond = 40.0f;
        float LockSpreadDegrees = 0.3f, LockMarginDegrees = 0.6f;
        int32 LockSamples = 12;
        uint64 LockMinMs = 400;
        int32 LockSuspect = 4, LockCheat = 10;
    };

    // One player's aim over a match. `Visible(target)` traces from the eye; it is called only for a candidate.
    class FAimMonitor
    {
    public:
        using FVisibility = std::function<bool(const FAimTarget&)>;

        explicit FAimMonitor(FAimLimits InLimits = {}) : Limits(InLimits) {}

        int32 GetSnaps() const { return Snaps; }
        int32 GetFlicks() const { return Flicks; }
        int32 GetLocks() const { return Locks; }

        std::vector<FFinding> Add(const FAimSample& Sample, const FVisibility& Visible)
        {
            std::vector<FFinding> Findings;
            const FVector Direction = AimDirection(Sample.Aim);
            if (bHasPrevious && Sample.TimeMs > PreviousTime)
            {
                const float Turn = AngleDegrees(PreviousDirection, Direction);
                // The sample after a landed snap: a hand overshoots or corrects, a program stops dead.
                if (bPendingSnap)
                {
                    bPendingSnap = false;
                    if (Turn <= Limits.SnapStopDegrees) { ++Snaps; Report(Findings); }
                }
                if (Turn >= Limits.SnapDegrees && Sample.TimeMs - PreviousTime <= Limits.SnapGapMs)
                {
                    ++Flicks;
                    const FAimTarget* Target = Closest(Sample, Direction, Limits.MinDistanceCm, 1.0f);
                    if (Target && Visible(*Target)) bPendingSnap = true;
                }
                TrackLock(Sample, Direction, Visible, Findings);
            }
            else TrackLock(Sample, Direction, Visible, Findings);
            bHasPrevious = true; PreviousDirection = Direction; PreviousTime = Sample.TimeMs;
            return Findings;
        }

    private:
        // The target the aim rests on, within the distance and camera allowance; null when none.
        const FAimTarget* Closest(const FAimSample& Sample, const FVector& Direction, float MinDistance, float Base,
            float* Error = nullptr, float* Distance = nullptr) const
        {
            const FAimTarget* Best = nullptr;
            float BestExcess = 0.0f;
            for (const auto& Target : Sample.Targets)
            {
                const FVector Offset = Target.Point - Sample.Eye;
                const float Range = Offset.Size();
                if (Range < MinDistance || Range > Limits.MaxDistanceCm) continue;
                const float Angle = AngleDegrees(Direction, Offset), Excess = Angle - AimAllowanceDegrees(Range, Base);
                if (Excess > 0 || (Best && Excess >= BestExcess)) continue;
                Best = &Target; BestExcess = Excess;
                if (Error) *Error = Angle;
                if (Distance) *Distance = Range;
            }
            return Best;
        }

        void TrackLock(const FAimSample& Sample, const FVector& Direction, const FVisibility& Visible, std::vector<FFinding>& Findings)
        {
            float Error = 0, Distance = 0;
            const FAimTarget* Target = Closest(Sample, Direction, 500.0f, Limits.LockMarginDegrees, &Error, &Distance);
            float Crossing = 0;
            if (Target && bHasPrevious && Sample.TimeMs > PreviousTime)
                for (const auto& [Id, Point] : LastTargets)
                    if (Id == Target->Id)
                        Crossing = AngleDegrees(Point - LastEye, Target->Point - Sample.Eye) / (static_cast<float>(Sample.TimeMs - PreviousTime) / 1000.0f);
            LastTargets.clear(); LastEye = Sample.Eye;
            for (const auto& Entry : Sample.Targets) LastTargets.emplace_back(Entry.Id, Entry.Point);
            if (!Target || Crossing < Limits.LockTargetDegreesPerSecond || (LockTarget != 0 && LockTarget != Target->Id))
            {
                LockErrors.clear(); LockTarget = 0;
                return;
            }
            if (LockErrors.empty()) { LockStart = Sample.TimeMs; LockTarget = Target->Id; }
            LockErrors.push_back(Error);
            if (static_cast<int32>(LockErrors.size()) < Limits.LockSamples || Sample.TimeMs - LockStart < Limits.LockMinMs) return;
            float Mean = 0, Spread = 0;
            for (const float Value : LockErrors) Mean += Value;
            Mean /= static_cast<float>(LockErrors.size());
            for (const float Value : LockErrors) Spread += (Value - Mean) * (Value - Mean);
            Spread = std::sqrt(Spread / static_cast<float>(LockErrors.size()));
            if (Spread <= Limits.LockSpreadDegrees && Visible(*Target)) { ++Locks; LastLockSpread = Spread; Report(Findings); }
            LockErrors.clear(); LockTarget = 0;
        }

        void Report(std::vector<FFinding>& Findings)
        {
            const float Share = Flicks ? static_cast<float>(Snaps) / static_cast<float>(Flicks) : 0.0f;
            const int32 Snap = Snaps >= Limits.SnapCheat && Share >= Limits.SnapCheatShare ? 2
                : Snaps >= Limits.SnapSuspect && Share >= Limits.SnapSuspectShare ? 1 : 0;
            if (Snap > SnapLevel)
            {
                SnapLevel = Snap;
                Findings.push_back({ECheck::AimSnap, Snap == 2, std::to_string(Snaps) + " visées arrêtées net sur une cible, sur " + std::to_string(Flicks) +
                    " grands mouvements", {{"snaps", static_cast<float>(Snaps)}, {"flicks", static_cast<float>(Flicks)}, {"share", Share}}});
            }
            const int32 Lock = Locks >= Limits.LockCheat ? 2 : Locks >= Limits.LockSuspect ? 1 : 0;
            if (Lock > LockLevel)
            {
                LockLevel = Lock;
                Findings.push_back({ECheck::AimLock, Lock == 2, std::to_string(Locks) + " suivis de cible rapide sans le moindre tremblement",
                    {{"locks", static_cast<float>(Locks)}, {"spreadDeg", LastLockSpread}}});
            }
        }

        FAimLimits Limits;
        bool bHasPrevious = false;
        FVector PreviousDirection;
        uint64 PreviousTime = 0;
        bool bPendingSnap = false;
        int32 Snaps = 0, Flicks = 0, Locks = 0;
        int32 SnapLevel = 0, LockLevel = 0;
        std::vector<std::pair<uint64, FVector>> LastTargets;
        FVector LastEye;
        uint64 LockTarget = 0, LockStart = 0;
        std::vector<float> LockErrors;
        float LastLockSpread = 0.0f;
    };
}

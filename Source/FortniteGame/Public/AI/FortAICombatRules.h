#pragma once

#include "Runtime/Core/Public/Math/Rotator.h"
#include <algorithm>
#include <cmath>

namespace FortAI
{
    struct FGuardAwareness
    {
        float Suspicion = 0;
        float UnseenSeconds = 0;
        bool bAlerted = false;

        void Update(float Seconds, bool bVisible, float Distance, bool bCombatEnabled)
        {
            if (!bCombatEnabled) { *this = {}; return; }
            const float Step = std::clamp(Seconds, 0.0f, 0.5f);
            if (bVisible)
            {
                UnseenSeconds = 0;
                // Two seconds at close range, up to four at the edge of sight.
                const float DetectionTime = 2.0f + 2.0f * std::clamp(Distance / 4500.0f, 0.0f, 1.0f);
                Suspicion = std::min(1.0f, Suspicion + Step / DetectionTime);
                if (Suspicion >= 1.0f) bAlerted = true;
            }
            else
            {
                UnseenSeconds += Step;
                // Retain the alert while searching the last seen position, but
                // require detection again once the enemy has escaped.
                if (bAlerted && UnseenSeconds >= 4.0f) bAlerted = false;
                if (!bAlerted) Suspicion = std::max(0.0f, Suspicion - Step / 2.0f);
            }
        }
    };

    inline float TurnTowards(float Current, float Desired, float MaximumStep)
    {
        const float Delta = std::remainder(Desired - Current, 360.0f);
        return std::remainder(Current + std::clamp(Delta, -MaximumStep, MaximumStep), 360.0f);
    }

    inline FRotator TrackAim(const FRotator& Current, const FRotator& Desired, float Seconds)
    {
        const float Step = 90.0f * std::clamp(Seconds, 0.0f, 0.35f);
        return {TurnTowards(Current.Pitch, Desired.Pitch, Step), TurnTowards(Current.Yaw, Desired.Yaw, Step), 0};
    }

    inline float AimErrorDegrees(bool bGuard, float Distance)
    {
        // Keep some lateral error even up close, where a small angular
        // deviation would still put every shot inside the torso.
        const float Range = std::clamp(Distance / 4500.0f, 0.0f, 1.0f);
        const float Close = std::clamp(1.0f - Distance / 1000.0f, 0.0f, 1.0f);
        return (bGuard ? 4.5f : 2.1f) + 1.8f * Range + 4.0f * Close;
    }

    inline bool NeedsReaction(bool SameTarget, float SightUntil, float Now)
    {
        // Allow a slightly late decision, but never carry a lock through cover.
        return !SameTarget || SightUntil <= 0 || Now > SightUntil + 0.2f;
    }
}

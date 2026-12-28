#pragma once

#include "Runtime/Core/Public/Math/Rotator.h"

namespace FortChugSplash
{
    // Control pitch can wrap to 275 degrees for a player looking down at -85.
    // Leave normal arc compensation and throws aimed at other players alone.
    inline FVector CorrectionNormal(float ViewPitch, FRotator Launch)
    {
        const float Pitch = std::remainder(ViewPitch, 360.f);
        if (!(Pitch >= -90 && Pitch <= -75 && Launch.Pitch > -60 && Launch.Pitch <= 10) ||
            !std::isfinite(Launch.Yaw)) return {};

        // Remove the sideways launch impulse. For a nearly level throw, tilt
        // the plane slightly so some of the impulse still carries it down.
        return FRotator(Launch.Pitch > -10 ? 20.f : 0.f, Launch.Yaw, 0).ToDirection();
    }
}

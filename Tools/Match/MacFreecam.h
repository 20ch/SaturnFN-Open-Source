#pragma once
#include <cmath>
#include <cstdint>
#include <cstring>

// Temporary filming camera for three SaturnFN accounts in LateGame Arena: Shift+P
// detaches the local view from the player. Only the local client's view moves;
// the server, the pawn and the other players are untouched.
namespace SaturnFreecam {
// Account IDs, not display names: /pseudo lets a name change hands.
inline constexpr const char* Accounts[] = {
    "c4c1705e187a0dd9bf6196b39189d5a9", // atomic
    "179ab34b8db378991109fb303cb4cdd2", // rizin
    "402a7ce1827c92050503e9f8f49fd683", // Outputz
};
// 19 December 2026, 18:00 Europe/Zurich (17:00 UTC). Off afterwards, even mid-match.
inline constexpr int64_t ExpiresAtUnix = 1797699600;

inline bool AccountAllowed(const char* AccountId) {
    if (!AccountId) return false;
    for (const char* Allowed : Accounts)
        if (std::strcmp(AccountId, Allowed) == 0) return true;
    return false;
}
inline bool Allowed(const char* AccountId, int64_t NowUnix) {
    return NowUnix < ExpiresAtUnix && AccountAllowed(AccountId);
}

struct Vec { float X = 0, Y = 0, Z = 0; };
struct Rot { float Pitch = 0, Yaw = 0, Roll = 0; };
struct Input {
    float Forward = 0, Right = 0, Up = 0; // each -1, 0 or 1
    bool Fast = false, Slow = false;
    float MouseX = 0, MouseY = 0;
};

inline constexpr float Speed = 1200.f, FastFactor = 3.f, SlowFactor = 0.25f, LookDegreesPerUnit = 2.5f;

/** Mouse look: pitch limited to ±89°, yaw kept in [0, 360). */
inline Rot Look(Rot View, float MouseX, float MouseY) {
    View.Pitch = std::fmax(-89.f, std::fmin(89.f, View.Pitch + MouseY * LookDegreesPerUnit));
    View.Yaw = std::fmod(View.Yaw + MouseX * LookDegreesPerUnit, 360.f);
    if (View.Yaw < 0) View.Yaw += 360.f;
    View.Roll = 0;
    return View;
}

/** Flies along the view direction (W/S), sideways (A/D) and straight up or down (Space/C). */
inline Vec Move(Vec At, Rot View, const Input& In, float Seconds) {
    if (!(Seconds > 0) || Seconds > 0.25f) Seconds = 1.f / 60.f;
    const float Pi = 3.14159265f, P = View.Pitch * Pi / 180.f, Y = View.Yaw * Pi / 180.f;
    const Vec Forward{std::cos(P) * std::cos(Y), std::cos(P) * std::sin(Y), std::sin(P)};
    const Vec Right{-std::sin(Y), std::cos(Y), 0};
    const float Step = Speed * (In.Fast ? FastFactor : 1.f) * (In.Slow ? SlowFactor : 1.f) * Seconds;
    At.X += (Forward.X * In.Forward + Right.X * In.Right) * Step;
    At.Y += (Forward.Y * In.Forward + Right.Y * In.Right) * Step;
    At.Z += (Forward.Z * In.Forward + In.Up) * Step;
    return At;
}
}

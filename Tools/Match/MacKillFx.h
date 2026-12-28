#pragma once
#include <cmath>
#include <cstring>

// Easter egg: when the account below scores a kill in LateGame Arena, every client in
// the match plays a firework and lightning show in the sky above that player.
// Purely visual and client-side: the server, damage and other players are untouched.
namespace SaturnKillFx {
// Turned off on the founder's request (18 Dec 2026). Set back to true to bring the show back.
inline constexpr bool Enabled = false;
// An account ID, not a display name: /pseudo lets a name change hands.
inline constexpr const char* Account = "c4c1705e187a0dd9bf6196b39189d5a9"; // atomic

inline bool IsStar(const char* AccountId) { return Enabled && AccountId && std::strcmp(AccountId, Account) == 0; }

/** New kills since the last replicated score. A lower score is a new round or match: no show. */
inline int NewKills(int Previous, int Current) {
    if (Previous < 0 || Current <= Previous) return 0;
    return Current - Previous;
}

enum class Kind { Lightning, SkyFirework, Burst };
struct Shot {
    float Delay;            // seconds after the kill
    Kind What;
    float Radius, Angle;    // ring around the player, degrees
    float Height;           // above the player
    float Scale;
    bool Sound;
};

// About 3 seconds: a strike on the player, then a ring of fireworks climbing into the sky.
// Internal linkage (not inline): the dylib exports no new symbols (Launcher/scripts/check-native.sh).
constexpr Shot Show[] = {
    {0.00f, Kind::Lightning, 0, 0, 0, 1.5f, true},
    {0.15f, Kind::SkyFirework, 0, 0, 3500, 2.5f, true},
    {0.45f, Kind::Burst, 1400, 0, 2600, 4.0f, false},
    {0.70f, Kind::Burst, 1400, 90, 2900, 4.0f, true},
    {0.95f, Kind::Burst, 1400, 180, 2600, 4.0f, false},
    {1.20f, Kind::Burst, 1400, 270, 2900, 4.0f, true},
    {1.50f, Kind::SkyFirework, 1800, 45, 4200, 2.5f, false},
    {1.80f, Kind::SkyFirework, 1800, 225, 4200, 2.5f, true},
    {2.10f, Kind::Burst, 900, 135, 3600, 5.0f, false},
    {2.35f, Kind::Burst, 900, 315, 3600, 5.0f, true},
    {2.70f, Kind::SkyFirework, 0, 0, 5000, 3.5f, true},
};
inline constexpr int ShowSize = int(sizeof(Show) / sizeof(Show[0]));
// Two kills in a row restart the show rather than stacking dozens of emitters.
inline constexpr float ShowSeconds = 3.0f;

struct Vec { float X = 0, Y = 0, Z = 0; };

inline Vec Where(const Shot& S, Vec Player) {
    const float A = S.Angle * 3.14159265f / 180.f;
    return {Player.X + S.Radius * std::cos(A), Player.Y + S.Radius * std::sin(A), Player.Z + S.Height};
}

/** The shots whose delay falls in (Before, Now]: each fires once as the show time advances.
 *  A show starts with Before = -1 so the shots at 0 fire on the first frame. */
inline bool Due(const Shot& S, float Before, float Now) { return S.Delay > Before && S.Delay <= Now; }
}

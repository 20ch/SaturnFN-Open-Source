#pragma once

// Cmd+Q in the 13.40 Mac client (MacQuitGuard.mm): from the keyboard, the game quits only on a second
// Cmd+Q within ConfirmSeconds. Every other quit (menu bar, Dock, logout, another app) goes through at once.
namespace FortMacQuit {
inline constexpr double ConfirmSeconds = 2.0;
inline constexpr double MaxEventAge = 1.0;

struct FShortcutGuard {
    // Timestamp of the Cmd+Q waiting for its second press, negative when none waits.
    double PendingSince = -1.0;

    void Reset() { PendingSince = -1.0; }

    bool AllowPress(double PressedAt, double Now, bool bRepeat)
    {
        if (PressedAt > Now || Now - PressedAt > MaxEventAge) {
            Reset();
            return false;
        }
        if (bRepeat || PressedAt == PendingSince) return false;
        if (PendingSince >= 0.0 && PressedAt > PendingSince && PressedAt - PendingSince <= ConfirmSeconds) {
            Reset();
            return true;
        }
        PendingSince = PressedAt;
        return false;
    }
};
}

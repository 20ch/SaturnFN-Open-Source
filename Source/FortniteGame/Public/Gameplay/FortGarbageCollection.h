#pragma once

#include <string>
#include <string_view>

// How often the game collects garbage in a match. Fortnite's 13.40 client does it every 61.1 s (Performance mode:
// 180 s) and freezes until the mark finishes. Measured on an 8 GB M1 (2026-11-08): a hosted LateGame holds about
// 630,000 objects, so each collection froze the host's game 0.9 to 3.8 s; a guest's ~300,000 took 0.1 to 0.2 s. The
// drop forces one collection anyway, and the fight after it lasts about five minutes: ten minutes keeps the timer's
// collections out of the fight. Other matches get the usual interval back, since the console value outlives the match.
namespace FortGarbageCollection
{
inline constexpr std::string_view IntervalVariable = "gc.TimeBetweenPurgingPendingKillObjects";
inline constexpr std::string_view LateGameIntervalSeconds = "600";
// Fortnite forces a collection when the bus phase opens, by setting the time since the last one to the interval plus one second.
// On the Linux match server it ran in the very frame before the LateGame drop (58 ms) and threw away what only the warmup pawns
// used: the first player dropped in each outfit paid for loading it again (up to 212 ms, everyone frozen). A longer interval,
// set in that same frame, leaves the forced time short of it; the return to the menu collects everything anyway.
inline constexpr std::string_view AfterDropIntervalSeconds = "1800";
// [/Script/Engine.GarbageCollectionSettings] of the 13.40 DefaultEngine.ini, as the client logs it at startup.
inline constexpr std::string_view DefaultIntervalSeconds = "61.1";

// ConfiguredSeconds: a value the launcher already asked for (Performance mode), kept outside LateGame.
inline std::string IntervalSeconds(bool bLateGame, std::string_view ConfiguredSeconds = {})
{
    if (bLateGame) return std::string(LateGameIntervalSeconds);
    return std::string(ConfiguredSeconds.empty() ? DefaultIntervalSeconds : ConfiguredSeconds);
}

inline std::string AfterDropCommand() { return std::string(IntervalVariable) + " " + std::string(AfterDropIntervalSeconds); }

inline std::string IntervalCommand(bool bLateGame, std::string_view ConfiguredSeconds = {})
{
    return std::string(IntervalVariable) + " " + IntervalSeconds(bLateGame, ConfiguredSeconds);
}
}

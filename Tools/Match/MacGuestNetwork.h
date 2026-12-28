#pragma once

#include <cstddef>
#include <string>
#include <string_view>

// What a guest's own game needs in a match, applied by the injected client on the game thread (MacSaturnBanners.cpp's
// engine tick). Until 2026-12-04 the guest observer (FortExternalServer --anticheat-observer, attached to the guest's
// Fortnite) set these; attaching takes the game's task port, so macOS asked for the player's password before every
// LateGame. A SaturnFN match server's guests no longer start that observer (Tools/Match/host.js dedicatedHost).
namespace FortMacGuestNetwork
{
struct FSetting
{
    const char16_t* Property;
    float Seconds;
};

// The engine's own BaseGame.ini cadence rather than Fortnite's dedicated-server one (20, 15 and 12 moves a second):
// the same values as Source/FortniteGame/Public/Gameplay/FortMoveCadence.h GuestSettings, set on the GameNetworkManager
// class default object, which the movement component reads for every move it sends.
inline constexpr FSetting MoveCadence[] = {
    {u"ClientNetSendMoveDeltaTime", 1.0f / 60.0f},
    {u"ClientNetSendMoveDeltaTimeThrottled", 1.0f / 45.0f},
    {u"ClientNetSendMoveDeltaTimeStationary", 1.0f / 60.0f},
};

// Source/FortniteGame/Public/Gameplay/FortGarbageCollection.h: ten minutes keeps the timer's collections out of a
// LateGame fight; other worlds get the launch value back (Performance mode's, else Fortnite's 61.1 s).
inline constexpr char16_t GarbageCollectionVariable[] = u"gc.TimeBetweenPurgingPendingKillObjects";
inline constexpr char16_t LateGameSeconds[] = u"600";
inline constexpr char16_t DefaultSeconds[] = u"61.1";

inline bool IsSeconds(std::string_view Text)
{
    if (Text.empty() || Text.size() > 16) return false;
    bool Dot = false, Digit = false;
    for (const char Character : Text)
    {
        if (Character == '.' && !Dot) Dot = true;
        else if (Character >= '0' && Character <= '9') Digit = true;
        else return false;
    }
    return Digit && Text.back() != '.';
}

// The interval this game started with: the Performance preset's value (SATURN_PERFORMANCE_CVARS, "name=value" lines),
// else Fortnite's own.
inline std::u16string RestoredSeconds(const char* PerformancePreset)
{
    constexpr std::string_view Name = "gc.TimeBetweenPurgingPendingKillObjects=";
    const std::string_view Preset = PerformancePreset ? PerformancePreset : "";
    for (size_t Start = 0; Start < Preset.size();)
    {
        size_t End = Preset.find('\n', Start);
        if (End == std::string_view::npos) End = Preset.size();
        std::string_view Line = Preset.substr(Start, End - Start);
        if (!Line.empty() && Line.back() == '\r') Line.remove_suffix(1);
        if (Line.substr(0, Name.size()) == Name && IsSeconds(Line.substr(Name.size())))
        {
            const auto Value = Line.substr(Name.size());
            return std::u16string(Value.begin(), Value.end());
        }
        Start = End + 1;
    }
    return DefaultSeconds;
}

enum class EGarbageCollection { Keep, LateGame, Restore };

struct FDecision
{
    bool bApplyCadence = false;
    EGarbageCollection GarbageCollection = EGarbageCollection::Keep;
};

// A guest can stay on the loading screen until ReturnToMainMenuTimeout reports a lost
// connection after 10 s. Give the normal leave a second to finish. Only arm on a live
// controller seen playing first, never on one already disconnecting when it appeared.
struct FLobbyReturn
{
    const void* PlayingController = nullptr;
    float SinceCheck = 0;
    unsigned LeavingSamples = 0;
    bool bRequested = false;

    bool ShouldCheck(float DeltaSeconds)
    {
        if (bRequested || !(DeltaSeconds > 0)) return false;
        SinceCheck += DeltaSeconds;
        if (SinceCheck < 0.25f) return false;
        SinceCheck = 0;
        return true;
    }

    bool Check(const void* ConnectedController, bool bDisconnecting)
    {
        if (!ConnectedController || !bDisconnecting || ConnectedController != PlayingController)
        {
            PlayingController = bDisconnecting ? nullptr : ConnectedController;
            LeavingSamples = 0;
            return false;
        }
        // Four full intervals after the first observation, even if the loading screen stalled a frame.
        if (bRequested || ++LeavingSamples < 5) return false;
        bRequested = true;
        return true;
    }
};

// One per game. World: the game viewport's world. bGuest: that world's net driver has a server connection.
// LateGame: -1 while its playlist has not replicated yet, else 0 or 1.
struct FState
{
    const void* World = nullptr;
    bool bCadence = false, bDecided = false, bLateGameInterval = false;
    FLobbyReturn LobbyReturn;

    bool ShouldCheckLobbyReturn(float DeltaSeconds)
    {
        return World && bDecided && bLateGameInterval && LobbyReturn.ShouldCheck(DeltaSeconds);
    }

    FDecision Tick(const void* NewWorld, bool bGuest, int LateGame)
    {
        FDecision Decision;
        if (NewWorld != World) { World = NewWorld; bCadence = bDecided = false; LobbyReturn = {}; }
        if (!World || bDecided) return Decision;
        if (bGuest && !bCadence) { bCadence = true; Decision.bApplyCadence = true; }
        // The front end, a hosted match and a guest match outside LateGame all get the launch interval back.
        if (bGuest && LateGame < 0) return Decision;
        bDecided = true;
        const bool bWanted = bGuest && LateGame == 1;
        if (bWanted && !bLateGameInterval) { bLateGameInterval = true; Decision.GarbageCollection = EGarbageCollection::LateGame; }
        else if (!bWanted && bLateGameInterval) { bLateGameInterval = false; Decision.GarbageCollection = EGarbageCollection::Restore; }
        return Decision;
    }
};
}

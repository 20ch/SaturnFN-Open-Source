#pragma once

#include "Runtime/CoreUObject/Public/UObject/UnrealRuntime.h"

#include <string_view>

// How often a guest's game sends its moves to the host. Fortnite's DefaultGame.ini
// is sized for dedicated servers: 20 moves a second, 15 in a full match and 12
// standing still. A listen server draws each guest from those moves, because
// ACharacter::PossessedBy lets only the guest's moves tick its pawn's animation:
// the host saw guests walk at 20 images a second and dance at 12. Guests send at
// the engine's own defaults (BaseGame.ini) instead: 60 a second, 45 in a full match.
namespace FortMoveCadence
{
struct FSetting
{
    std::string_view Property;
    float Seconds;
};

inline constexpr FSetting GuestSettings[] = {
    {"ClientNetSendMoveDeltaTime", 1.0f / 60.0f},
    {"ClientNetSendMoveDeltaTimeThrottled", 1.0f / 45.0f},
    {"ClientNetSendMoveDeltaTimeStationary", 1.0f / 60.0f},
};

// The movement component reads these from the GameNetworkManager class default
// object for every move it sends. Returns how many settings were applied.
inline int32 ApplyGuestCadence(const FUnrealRuntime& Runtime)
{
    const auto Manager = Runtime.GetClassDefaultObject("GameNetworkManager");
    int32 Applied = 0;
    for (const auto& Setting : GuestSettings)
        if (Manager && Manager.HasProperty(Setting.Property) && Manager.SetProperty<float>(Setting.Property, Setting.Seconds)) ++Applied;
    return Applied;
}
}

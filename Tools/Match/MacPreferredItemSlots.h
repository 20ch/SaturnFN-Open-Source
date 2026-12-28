#pragma once

#include <array>
#include <cstddef>
#include <string_view>

namespace FortMacPreferredSlots
{
constexpr std::size_t SlotCount = 5;

enum class ECategory { Any, Assault, Shotgun, SMG, Sniper, Pistol, Explosive, Healing, Utility };

struct FPreferences
{
    bool Enabled = false;
    std::array<ECategory, SlotCount> Slots{};
};

struct FItem
{
    bool Occupied = false;
    ECategory Category = ECategory::Any;
};

// This is a private launcher-to-client value, not a game setting. A missing,
// partial or malformed value disables sorting rather than guessing a layout.
inline FPreferences Parse(const char* Text)
{
    if (!Text || !*Text) return {};
    constexpr std::array<std::string_view, 9> Names{
        "any", "assault", "shotgun", "smg", "sniper", "pistol", "explosive", "healing", "utility"};
    FPreferences Result;
    std::string_view Remaining(Text);
    for (std::size_t Slot = 0; Slot < SlotCount; ++Slot)
    {
        const auto Comma = Remaining.find(',');
        if ((Slot + 1 < SlotCount) != (Comma != std::string_view::npos)) return {};
        const auto Token = Remaining.substr(0, Comma);
        std::size_t Category = 0;
        while (Category < Names.size() && Names[Category] != Token) ++Category;
        if (Category == Names.size()) return {};
        Result.Slots[Slot] = static_cast<ECategory>(Category);
        if (Comma != std::string_view::npos) Remaining.remove_prefix(Comma + 1);
    }
    Result.Enabled = true;
    return Result;
}

// A plan only moves existing slot contents: each occupied source occurs once,
// and -1 represents an empty slot. The caller performs native swaps, keeping
// GUIDs, stacks, ammo and the equipped item under the game's ownership.
inline std::array<int, SlotCount> Plan(const std::array<FItem, SlotCount>& Items, const FPreferences& Preferences)
{
    std::array<int, SlotCount> Result{};
    Result.fill(-1);
    if (!Preferences.Enabled)
    {
        for (std::size_t Slot = 0; Slot < SlotCount; ++Slot)
            if (Items[Slot].Occupied) Result[Slot] = static_cast<int>(Slot);
        return Result;
    }

    std::array<bool, SlotCount> Used{};
    // Correctly placed preferred items win over an earlier duplicate category.
    for (std::size_t Slot = 0; Slot < SlotCount; ++Slot)
    {
        if (Preferences.Slots[Slot] != ECategory::Any && Items[Slot].Occupied &&
            Items[Slot].Category == Preferences.Slots[Slot])
        {
            Result[Slot] = static_cast<int>(Slot);
            Used[Slot] = true;
        }
    }
    for (std::size_t Slot = 0; Slot < SlotCount; ++Slot)
    {
        if (Result[Slot] >= 0 || Preferences.Slots[Slot] == ECategory::Any) continue;
        for (std::size_t Source = 0; Source < SlotCount; ++Source)
        {
            if (!Used[Source] && Items[Source].Occupied && Items[Source].Category == Preferences.Slots[Slot])
            {
                Result[Slot] = static_cast<int>(Source);
                Used[Source] = true;
                break;
            }
        }
    }
    // An unavailable preference does not evict its existing item unnecessarily.
    for (std::size_t Slot = 0; Slot < SlotCount; ++Slot)
    {
        if (Result[Slot] < 0 && !Used[Slot] && Items[Slot].Occupied)
        {
            Result[Slot] = static_cast<int>(Slot);
            Used[Slot] = true;
        }
    }
    for (std::size_t Slot = 0; Slot < SlotCount; ++Slot)
    {
        if (Result[Slot] >= 0) continue;
        for (std::size_t Source = 0; Source < SlotCount; ++Source)
        {
            if (!Used[Source] && Items[Source].Occupied)
            {
                Result[Slot] = static_cast<int>(Source);
                Used[Source] = true;
                break;
            }
        }
    }
    return Result;
}
}

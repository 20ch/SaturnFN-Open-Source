#pragma once

#include <algorithm>
#include <string_view>

namespace FortAI
{
    enum class EWeaponRole { Rifle, Shotgun, SMG, Sniper, Pistol, Other };

    inline bool WeaponLootContainer(std::string_view Name)
    {
        for (const auto Token : {"Ammo", "Llama", "Cooler", "Food", "FishingRod"})
            if (Name.find(Token) != Name.npos) return false;
        return true;
    }

    inline EWeaponRole WeaponRole(std::string_view Name)
    {
        if (Name.find("Shotgun") != Name.npos) return EWeaponRole::Shotgun;
        if (Name.find("SMG") != Name.npos || Name.find("Pistol_Auto") != Name.npos) return EWeaponRole::SMG;
        if (Name.find("Sniper") != Name.npos) return EWeaponRole::Sniper;
        if (Name.find("Assault") != Name.npos || Name.find("LMG") != Name.npos) return EWeaponRole::Rifle;
        if (Name.find("Pistol") != Name.npos) return EWeaponRole::Pistol;
        return EWeaponRole::Other;
    }

    inline float PreferredWeaponRange(std::string_view Name)
    {
        switch (WeaponRole(Name))
        {
        case EWeaponRole::Shotgun: return 750;
        case EWeaponRole::SMG: return 1250;
        case EWeaponRole::Sniper: return 4800;
        case EWeaponRole::Pistol: return 1500;
        default: return 2400;
        }
    }
    struct FConsumableUse
    {
        float Health = 0, Shield = 0, HealthLimit = 100, ShieldLimit = 100, Seconds = 0;
        bool Useful(float CurrentHealth, float CurrentShield) const
        {
            return Seconds > 0 && ((Health > 0 && CurrentHealth < HealthLimit) || (Shield > 0 && CurrentShield < ShieldLimit));
        }
    };

    // Season 13 consumables. Unsupported gadgets are never treated as healing.
    inline FConsumableUse ConsumableUse(std::string_view Name, float Health)
    {
        if (Name.find("ShieldSmall") != Name.npos) return {0, 25, 100, 50, 2};
        if (Name.find("Shields") != Name.npos) return {0, 50, 100, 100, 5};
        if (Name.find("Medkit") != Name.npos || Name.find("MedKit") != Name.npos) return {100, 0, 100, 100, 10};
        if (Name.find("Bandage") != Name.npos && Name.find("Gun") == Name.npos) return {15, 0, 75, 100, 3.5f};
        if (Name.find("Flopper") != Name.npos) return {40, 0, 100, 100, 1};
        if (Name.find("SmallFry") != Name.npos) return {25, 0, 75, 100, 1};
        if (Name.find("SlurpFish") != Name.npos || Name.find("Slurpfish") != Name.npos)
            return Health < 100 ? FConsumableUse{50, 0, 100, 100, 1} : FConsumableUse{0, 50, 100, 100, 1};
        if (Name.find("ChugJug") != Name.npos) return {100, 100, 100, 100, 15};
        return {};
    }

    inline float WeaponPreference(std::string_view Name, float Distance)
    {
        if (Name.find("Shotgun") != Name.npos) return Distance < 1100 ? 90 : Distance < 2000 ? 50 : 5;
        if (Name.find("SMG") != Name.npos || Name.find("Pistol_Auto") != Name.npos) return Distance < 2000 ? 75 : 25;
        if (Name.find("Sniper") != Name.npos) return Distance > 3500 ? 85 : 15;
        if (Name.find("Assault") != Name.npos || Name.find("LMG") != Name.npos) return Distance >= 1500 ? 80 : 60;
        if (Name.find("Pistol") != Name.npos) return 35;
        return 20;
    }

    inline float WeaponSelectionScore(std::string_view Name, float Distance, int Rarity, int Loaded, int Reserve, bool Held)
    {
        if (Loaded <= 0 && Reserve <= 0) return -1;
        // A loaded backup wins over an empty magazine when a player is close.
        return WeaponPreference(Name, Distance) + std::clamp(Rarity, 0, 6) * 3 +
            (Loaded > 0 ? (Distance < 1800 ? 65.0f : 20.0f) : 0.0f) + (Held ? 8.0f : 0.0f);
    }

    inline float GunLoadoutValue(std::string_view Name, int Rarity, bool Usable, bool DuplicateRole)
    {
        const float Versatility = WeaponRole(Name) == EWeaponRole::Rifle ? 100.0f : 80.0f;
        return (Usable ? Versatility : 25.0f) + std::clamp(Rarity, 0, 6) * 8 - (DuplicateRole ? 45.0f : 0.0f);
    }
}

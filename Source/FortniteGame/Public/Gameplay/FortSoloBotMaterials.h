#pragma once

#include "Runtime/Core/Public/CoreTypes.h"
#include <string_view>

// A solo bot match stays eligible after its bots die. Seeing another human,
// including a guest still loading, disqualifies the whole session until reset.
class FFortSoloBotMaterials
{
public:
    void ObserveHumans(int32 HumanCount, bool bHasRemoteConnections)
    {
        if (HumanCount > 1 || bHasRemoteConnections)
        {
            bHadOtherHumans = true;
            bEnabled = false;
        }
    }

    void Start(std::string_view PlaylistPath, bool bCompetitive, int32 HumanCount, int32 BotCount)
    {
        if (bStarted) return;
        bStarted = true;
        ObserveHumans(HumanCount, false);
        bEnabled = !bHadOtherHumans && !bCompetitive && HumanCount == 1 && BotCount > 0 && IsNormalBRPlaylist(PlaylistPath);
    }

    bool IsEnabled() const { return bEnabled; }

    void Reset()
    {
        bStarted = bHadOtherHumans = bEnabled = false;
    }

private:
    static bool IsNormalBRPlaylist(std::string_view Path)
    {
        constexpr std::string_view ClassPrefix = "FortPlaylistAthena ";
        constexpr std::string_view PackagePrefix = "/Game/Athena/Playlists/";
        if (Path.starts_with(ClassPrefix)) Path.remove_prefix(ClassPrefix.size());
        const bool bPackagePath = Path.starts_with(PackagePrefix);
        if (bPackagePath) Path.remove_prefix(PackagePrefix.size());
        constexpr std::string_view Names[] = {"Playlist_DefaultSolo", "Playlist_DefaultDuo", "Playlist_DefaultSquad"};
        for (const std::string_view Name : Names)
        {
            if (!bPackagePath && Path == Name) return true;
            if (Path.size() == Name.size() * 2 + 1 && Path.substr(0, Name.size()) == Name &&
                Path[Name.size()] == '.' && Path.substr(Name.size() + 1) == Name) return true;
        }
        return false;
    }

    bool bStarted = false;
    bool bHadOtherHumans = false;
    bool bEnabled = false;
};

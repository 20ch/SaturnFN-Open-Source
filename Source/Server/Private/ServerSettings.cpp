#include "Server/Public/ServerSettings.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Core/Public/Misc/Paths.h"
#include "Server/Public/Configuration.h"
#include "FortniteGame/Public/Gameplay/FortArena.h"

namespace
{
#if FORT_PLATFORM_MAC
    constexpr std::wstring_view GameExecutableRelativePath = L"FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping";
    // Relative to Binaries/Mac: the engine root's Saved, which the launcher's file check leaves to the player.
    constexpr std::wstring_view LogFileRelativePath = L"../../Saved/Logs/FortExternalServer.log";
#else
    constexpr std::wstring_view GameExecutableRelativePath = L"FortniteGame/Binaries/Win64/FortniteClient-Win64-Shipping.exe";
    constexpr std::wstring_view LogFileRelativePath = L"Saved/Logs/FortExternalServer.log";
#endif

    constexpr std::string_view LaunchArguments =
        "-AUTH_LOGIN=unused -AUTH_PASSWORD=unused -AUTH_TYPE=epic -epicapp=Fortnite -epicenv=Prod -epiclocale=en-us -epicportal -nosplash -log";

    std::vector<std::string> SplitLoadout(std::string_view Value)
    {
        std::vector<std::string> Entries;

        for (const std::string& Raw : FStringConv::SplitBy(Value, ','))
        {
            const std::string Trimmed = FStringConv::TrimWhitespace(Raw);
            if (!Trimmed.empty())
            {
                Entries.push_back(Trimmed);
            }
        }

        return Entries;
    }

    std::string DescribeBool(bool Value)
    {
        return Value ? "true" : "false";
    }
}

void FServerSettings::Resolve()
{
    const FFortBuildProfile& Profile = GetActiveBuildProfile();

    Match.PlaylistPath = Profile.ResolvePlaylistPath(FConfiguration::Playlist);
    // LateGame is an arena for every gate that keeps bots out and waits for real players.
#if !SATURN_PLAYER_ENGINE
    Match.bLateGame = FortLateGame::IsLateGamePlaylist(Match.PlaylistPath);
#endif
    Match.bArena = FortArena::IsArenaPlaylist(Match.PlaylistPath) || Match.bLateGame;
    if (Match.bLateGame && FConfiguration::LateGamePlan) Match.LateGamePlan = *FConfiguration::LateGamePlan;
    Match.MapName = FConfiguration::MapToLoad;
    Match.GameModeClassPath = Profile.AssetPaths.GameModeClassPath;

    Match.MaxPlayers = FConfiguration::MaxPlayers;
    Match.TeamSize = FConfiguration::TeamSize;
    if (Match.PlaylistPath.find("Playlist_DefaultSolo") != std::string::npos) Match.TeamSize = 1;
    else if (Match.PlaylistPath.find("Playlist_DefaultDuo") != std::string::npos) Match.TeamSize = 2;
    else if (Match.PlaylistPath.find("Playlist_DefaultSquad") != std::string::npos) Match.TeamSize = 4;
    Match.MinimumPlayersToStart = FConfiguration::MinimumPlayers;
    Match.WarmupCountdownSeconds = static_cast<float>(FConfiguration::WarmupTime);
    Match.ExpectedHumanPlayers = FConfiguration::ExpectedHumans;
    Match.ExpectedHumanWaitSeconds = static_cast<float>(FConfiguration::ExpectedHumansWaitSeconds);
#if !SATURN_PLAYER_ENGINE
    Match.bDedicated = FConfiguration::bDedicated;
#endif

    Match.AircraftFlightSeconds = Profile.AircraftFlightSeconds;
    Match.SafeZoneStartDelaySeconds = Profile.SafeZoneStartDelaySeconds;
    Match.EndOfMatchDelaySeconds = Profile.EndOfMatchDelaySeconds;

    Match.LagCompensationMode = FConfiguration::LagCompensationMode;
    Match.bAllowJoinInProgress = FConfiguration::bJoinInProgress;
    Match.bAllowSpectateAfterDeath = FConfiguration::bSpectateAfterDeath;
    Match.bFriendlyFireEnabled = FConfiguration::bFriendlyFire;
    Match.bUseGameSessions = FConfiguration::bSessions;
    Match.LandingFeats = FConfiguration::LandingFeats;
    Match.ReservedPlayers = FConfiguration::ReservedPlayers;
    Match.bPlayerBotsEnabled = FConfiguration::bPlayerBots;
    Match.PlayerBotCount = FConfiguration::PlayerBotCount;
    // The VPS's plan decides the bots of a Battle Royale match; arena rules below still remove them.
    if (FConfiguration::BattleRoyalePlan && !Match.bArena)
    {
        Match.BattleRoyalePlan = FConfiguration::BattleRoyalePlan;
        Match.PlayerBotCount = FConfiguration::BattleRoyalePlan->Bots;
        Match.bPlayerBotsEnabled = Match.PlayerBotCount > 0;
    }
    Match.bBossesEnabled = FConfiguration::bBosses;
    Match.Quests = FConfiguration::PlayerQuests;

    Match.PlayerSettings.StartingHealth = Profile.StartingHealth;
    Match.PlayerSettings.StartingShield = Profile.StartingShield;
    Match.PlayerSettings.MaxHealth = Profile.MaxHealth;
    Match.PlayerSettings.MaxShield = Profile.MaxShield;
    Match.PlayerSettings.BackpackSize = Profile.BackpackSize;
    Match.PlayerSettings.bHealthRegenEnabled = FConfiguration::bHealthRegen;
    Match.PlayerSettings.StartingLoadout = SplitLoadout(FConfiguration::StartingLoadout);
    Match.PlayerSettings.Cosmetics = FConfiguration::HostCosmetics;
    Match.PlayerSettings.PlayerCosmetics = FConfiguration::PlayerCosmetics;
    Match.PlayerSettings.BotCosmeticPaths = FConfiguration::BotCosmeticPaths;
    if (Match.bArena)
    {
        Match.TeamSize = Match.bLateGame ? Match.LateGamePlan.TeamSize : 1;
        const int32 Minimum = Match.bLateGame ? Match.LateGamePlan.MinHumans : 2;
        Match.MinimumPlayersToStart = Minimum;
        Match.ExpectedHumanPlayers = std::max(Match.ExpectedHumanPlayers, Minimum);
        if (Match.bLateGame) Match.WarmupCountdownSeconds = FortLateGame::WarmupSeconds;
        Match.bRosterUpdates = Match.bLateGame && !FConfiguration::RosterUpdatesPath.empty();
        Match.bPlayerBotsEnabled = false;
        Match.PlayerBotCount = 0;
        Match.bBossesEnabled = false;
        Match.PlayerSettings.BotCosmeticPaths.clear();
        Match.Quests.clear();
    }
}

void FServerSettings::LogResolvedConfiguration() const
{
    UE_LOG_DISPLAY("Config", "Target build " + GetActiveBuildProfile().Describe());
    UE_LOG_DISPLAY("Config", "Playlist " + Match.PlaylistPath);
    UE_LOG_DISPLAY("Config", "MapToLoad " + Match.MapName);
    UE_LOG_DISPLAY("Config", "Port " + std::to_string(GetPort()) + ", MaxTickRate " + std::to_string(GetMaxTickRate()));
    UE_LOG_DISPLAY("Config", "MaxPlayers " + std::to_string(Match.MaxPlayers) + ", TeamSize " + std::to_string(Match.TeamSize) + ", MinimumPlayers " +
        std::to_string(Match.MinimumPlayersToStart) + ", WarmupTime " + std::to_string(static_cast<int32>(Match.WarmupCountdownSeconds)) +
        ", ExpectedHumans " + std::to_string(Match.ExpectedHumanPlayers));
    UE_LOG_DISPLAY("Config", "bSessions " + DescribeBool(Match.bUseGameSessions) + ", bJoinInProgress " + DescribeBool(Match.bAllowJoinInProgress) +
        ", bFriendlyFire " + DescribeBool(Match.bFriendlyFireEnabled));
    UE_LOG_DISPLAY("Config", "bHealthRegen " + DescribeBool(Match.PlayerSettings.bHealthRegenEnabled) + ", bSpectateAfterDeath " +
        DescribeBool(Match.bAllowSpectateAfterDeath) + ", bSkipVersionCheck " + DescribeBool(FConfiguration::bSkipVersionCheck));

    UE_LOG_DISPLAY("Config", "bPlayerBots " + DescribeBool(Match.bPlayerBotsEnabled) + " x" + std::to_string(Match.PlayerBotCount) + ", bBosses " +
        DescribeBool(Match.bBossesEnabled));

    for (const std::string& Entry : Match.PlayerSettings.StartingLoadout)
    {
        UE_LOG_DISPLAY("Config", "StartingLoadout " + Entry);
    }
}

const FAthenaMatchSettings& FServerSettings::GetMatch() const
{
    return Match;
}

uint16 FServerSettings::GetPort() const
{
    return static_cast<uint16>(FConfiguration::Port);
}

int32 FServerSettings::GetMaxTickRate() const
{
    // The preloaded Solo world can become LateGame after the server has started.
    return Match.bLateGame ? 60 : FConfiguration::MaxTickRate;
}

bool FServerSettings::ShouldAttachToRunningProcess() const
{
    return FConfiguration::bAttachToRunningProcess;
}

bool FServerSettings::ShouldEnforceVersionMatch() const
{
    return !FConfiguration::bSkipVersionCheck;
}

bool FServerSettings::AreConsoleCommandsEnabled() const
{
    return FConfiguration::bEnableConsole && !FConfiguration::bLobbyManaged && !Match.bArena;
}

ELogVerbosity FServerSettings::GetLogVerbosity() const
{
    return FConfiguration::bVerboseLogs ? ELogVerbosity::Verbose : ELogVerbosity::Display;
}

std::wstring FServerSettings::GetLogFileRelativePath() const
{
    return std::wstring(LogFileRelativePath);
}

std::wstring FServerSettings::GetGameExecutablePath(const std::wstring& BuildRoot) const
{
    return FPaths::Combine(BuildRoot, std::wstring(GameExecutableRelativePath));
}

std::wstring FServerSettings::GetGameExecutableName() const
{
    const std::wstring Normalized = FPaths::NormalizeSeparators(std::wstring(GameExecutableRelativePath));

    const size_t Separator = Normalized.find_last_of(L"/\\");
    return Separator == std::wstring::npos ? Normalized : Normalized.substr(Separator + 1);
}

std::string FServerSettings::BuildLaunchArguments() const
{
    return std::string(LaunchArguments) + " -port=" + std::to_string(GetPort());
}

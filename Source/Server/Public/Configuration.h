#pragma once

#include <functional>
#include <string>
#include <vector>

#include "FortniteGame/Public/Gameplay/FortBattleRoyalePlan.h"
#include "FortniteGame/Public/Gameplay/FortLateGamePlan.h"
#include "FortniteGame/Public/Gameplay/FortLagCompensationRules.h"
#include "FortniteGame/Public/Gameplay/FortQuests.h"
#include "FortniteGame/Public/Player/FortPlayerCosmetics.h"
#include <map>
#include <optional>
#include <string>
#include <utility>
#include <vector>

struct FConfiguration
{
    static inline auto Playlist = "Playlist_DefaultSolo";
    static inline auto MapToLoad = "Apollo_Terrain";
    static inline auto StartingLoadout = "WID_Harvest_Pickaxe_Athena_C_T01";
    static inline auto Port = 7777;
    static inline auto MaxTickRate = 30;
    static inline auto MaxPlayers = 100;
    static inline auto TeamSize = 1;
    static inline auto MinimumPlayers = 2;
    static inline auto WarmupTime = 120;
    // Two-Mac tests (--expect-humans): the warmup waits for this many human players, bots aside, at most this long.
    static inline auto ExpectedHumans = 0;
    static inline auto ExpectedHumansWaitSeconds = 180;
#if FORT_PLATFORM_MAC
    static inline auto bPlayerBots = true;
    static inline auto PlayerBotCount = 15;
#else
    static inline auto bPlayerBots = false;
    static inline auto PlayerBotCount = 0;
#endif
    static inline auto bBosses = false;
    static inline auto bSessions = false;
    static inline auto bJoinInProgress = false;
    static inline auto bFriendlyFire = false;
    static inline auto bHealthRegen = false;
    static inline auto bSpectateAfterDeath = true;
    static inline auto bAttachToRunningProcess = false;
    static inline auto bSkipVersionCheck = false;
    static inline unsigned ExpectedClientPid = 0;
    static inline bool bLobbyManaged = false;
    // A Linux match server: its own player joins as a spectator only and takes no part in the match. Never in the engine players
    // install (SATURN_PLAYER_ENGINE), which has no --dedicated, --preload or --csv-profile.
#if SATURN_PLAYER_ENGINE
    static constexpr bool bDedicated = false;
#else
    static inline bool bDedicated = false;
#endif
    // --csv-profile: a dedicated server records each match with Unreal's CSV profiler (its writes cost frames).
    static inline bool bCsvProfile = false;
    // --preload FILE: a Linux match server loads the map while it waits for a match, then reads that match's arguments
    // (participants, plans, lockers) from FILE, one per line. ApplyLateArguments applies them (set by main).
    static inline std::string PreloadConfigPath;
    // --roster-updates FILE: a LateGame match whose players the VPS may still change before the bus leaves. FILE holds "N open" or
    // "N closed", then the match's arguments with those players, replaced whole at each change.
    static inline std::string RosterUpdatesPath;
    static inline std::function<bool(const std::vector<std::string>&)> ApplyLateArguments;
    // A guest only samples replicated pawns; it must never prepare a listen server or change their movement.
    static inline bool bAntiCheatObserver = false;
    // --lag-compensation off|observe|enforce: how the server checks hits against where their target was.
    static inline FortLagCompensation::EMode LagCompensationMode = FortLagCompensation::EMode::Observe;
    static inline std::vector<std::string> LandingFeats;
    static inline std::vector<std::string> ReservedPlayers;
    // The LateGame Arena plan the VPS drew (--lategame-plan). A guest's copy holds only its own inventory.
    static inline std::optional<FortLateGame::FPlan> LateGamePlan;
    // The Solo/Duo/Squads plan the VPS drew (--br-plan): seed, bots, storm centres, bus line.
    static inline std::optional<FortBattleRoyale::FPlan> BattleRoyalePlan;
    // The host's own locker (--character, --dance, --cosmetic-path...).
    static inline FPlayerCosmetics HostCosmetics;
    // Every SaturnFN participant's locker by account ID (--player-cosmetics).
    static inline std::map<std::string, FPlayerCosmetics> PlayerCosmetics;
    static inline std::map<std::string, std::vector<std::string>> BotCosmeticPaths;
    // The host player's active quests (--player-quests): counted in the match, shown when completed, reported to the VPS.
    static inline std::vector<FortQuests::FQuest> PlayerQuests;
    // Console variables (name, numeric value) set in the client before the map loads: the launcher's Performance mode.
    static inline std::vector<std::pair<std::string, std::string>> ClientConsoleVariables;
    static inline constexpr auto bEnableConsole = true;
    static inline constexpr auto bVerboseLogs = false;
};

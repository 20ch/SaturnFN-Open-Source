#include "Launch/Public/LaunchServer.h"
#include "Server/Public/GameServerHost.h"

#include <cctype>
#include <cstdio>
#include <csignal>
#include <charconv>
#include <fstream>
#include <algorithm>
#include "Server/Public/Configuration.h"
#include "FortniteGame/Public/Gameplay/FortSessionAdmission.h"
#if FORT_PLATFORM_MAC
#include <mach/mach.h>
#endif

namespace
{
    FGameServerHost* GActiveHost = nullptr;

    #if FORT_PLATFORM_WINDOWS
    BOOL WINAPI HandleConsoleControlEvent(DWORD ControlType)
    {
        switch (ControlType)
        {
        case CTRL_C_EVENT:
        case CTRL_CLOSE_EVENT:
        case CTRL_BREAK_EVENT:
        case CTRL_SHUTDOWN_EVENT:
            if (GActiveHost != nullptr)
            {
                GActiveHost->Stop();
            }

            return TRUE;

        default:
            return FALSE;
        }
    }
    #else
    volatile std::sig_atomic_t GStopSignal = 0;
    void HandleStopSignal(int)
    {
        GStopSignal = 1;
    }
    #endif
}

namespace FLaunchServer
{
    void PrintBanner()
    {
        FPlatformMisc::EnableVirtualTerminalProcessing();

        std::printf("\x1b[96m");
        std::printf("FortExternalServer\n");
        std::printf("External Fortnite 13.40 Chapter 2 Season 3 game server\n");
        std::printf("\x1b[0m\n");
    }

    int Run(const std::wstring& BuildRoot)
    {
        PrintBanner();

        FGameServerHost Host;
        GActiveHost = &Host;

        #if FORT_PLATFORM_WINDOWS
        ::SetConsoleCtrlHandler(HandleConsoleControlEvent, TRUE);
        #else
        std::signal(SIGINT, HandleStopSignal);
        std::signal(SIGTERM, HandleStopSignal);
        #endif

        if (!Host.Start(BuildRoot))
        {
            UE_LOG_FATAL("Launch", "The server failed to start during stage " + Host.DescribeStage());
            FServerLog::Shutdown();



            GActiveHost = nullptr;
            return 1;
        }

        Host.RunUntilStopped();

        GActiveHost = nullptr;
        return 0;
    }
}

// Polled outside the signal handler so cleanup uses normal C++ code.
#if FORT_PLATFORM_MAC
bool IsLaunchStopRequested() { return GStopSignal != 0; }
// Every command-line option into FConfiguration: -1 to go on, otherwise the process's exit code (help: 0, errors: 2).
int ParseServerArguments(int ArgumentCount, char** Arguments, std::wstring& BuildRoot)
{
    for (int Index = 1; Index < ArgumentCount; ++Index)
    {
        const std::string Argument = Arguments[Index];
        if (Argument == "--help" || Argument == "-h")
        {
            std::printf("Usage: FortExternalServer [--attach] [--lobby-managed] [--expected-pid PID] [--playlist solo|duo|squad|arena] --build-root <folder>\n"
                "Locker: --character ID --backpack ID --pickaxe ID --glider ID --contrail ID\n"
                "        --dance SLOT:ID (slots 0-5) --wrap SLOT:ID (slots 0-6)\n"
                "        --cosmetic-path MEMBER:/Game/Path.Asset\n"
                "        --cosmetic-variant MEMBER:CHANNEL:ACTIVE\n");
#if !SATURN_PLAYER_ENGINE
            std::printf("Players: --expect-humans 1..16 (warmup waits up to 180 s for that many human players, the host included)\n");
            std::printf("         --reserved-player ACCOUNT_ID (repeat for each SaturnFN session participant, maximum 16; LateGame 101)\n");
            std::printf("Server:  --dedicated (a Linux match server: its own player only spectates and never takes part)\n");
            std::printf("         --listen-port 1024..65535 (the lobby match's UDP port; default 7777)\n");
            std::printf("         --preload FILE (load the map first, then read the match's own arguments from FILE, one per line)\n");
            std::printf("         --player-cosmetics FILE (each participant's locker: \"<account> item|path|style <Member> ...\" lines)\n");
            std::printf("Population: --bots 0..99 (Mac default: 15; BR map NPCs and vehicles restored; arena forbids all AI)\n"
                "            --bot-cosmetics FILE (\"<Member> /Game/Path.Asset\" lines player bots pick from)\n");
            std::printf("Client: --client-cvar NAME=NUMBER (set in Fortnite before the map loads, repeat up to 64 times)\n");
            std::printf("Anti-cheat: --anticheat-observer --attach --lobby-managed --expected-pid PID (observe a guest's replicated players)\n");
            std::printf("Hits: --lag-compensation off|observe|enforce (default observe: hits on a target that left more than\n"
                "      300 ms ago are counted; enforce makes them miss)\n");
#endif
            return 0;
        }
        if (Argument == "--attach")
        {
            FConfiguration::bAttachToRunningProcess = true;
            continue;
        }
        if (Argument == "--lag-compensation" && Index + 1 < ArgumentCount) {
            if (!FortLagCompensation::ParseMode(Arguments[++Index], FConfiguration::LagCompensationMode)) {
                std::fprintf(stderr, "--lag-compensation must be off, observe or enforce\n"); return 2;
            }
            continue;
        }
        if (Argument == "--anticheat-observer") {
            FConfiguration::bAntiCheatObserver = true;
            continue;
        }
#if !SATURN_PLAYER_ENGINE
        if (Argument == "--dedicated") {
            FConfiguration::bDedicated = true;
            continue;
        }
        if (Argument == "--preload" && Index + 1 < ArgumentCount) {
            FConfiguration::PreloadConfigPath = Arguments[++Index];
            continue;
        }
        if (Argument == "--roster-updates" && Index + 1 < ArgumentCount) {
            FConfiguration::RosterUpdatesPath = Arguments[++Index];
            continue;
        }
        if (Argument == "--csv-profile") {
            FConfiguration::bCsvProfile = true;
            continue;
        }
#endif
        if (Argument == "--listen-port" && Index + 1 < ArgumentCount) {
            const std::string Value = Arguments[++Index];
            int Port = 0;
            const auto Result = std::from_chars(Value.data(), Value.data() + Value.size(), Port);
            if (Result.ec != std::errc() || Result.ptr != Value.data() + Value.size() || Port < 1024 || Port > 65535) {
                std::fprintf(stderr, "The listen port must be between 1024 and 65535\n"); return 2;
            }
            FConfiguration::Port = Port;
            continue;
        }
        if (Argument == "--lobby-managed") {
            FConfiguration::bLobbyManaged = true;
            FConfiguration::MinimumPlayers = 1;
            FConfiguration::WarmupTime = 15;
            continue;
        }
        if (Argument == "--expected-pid" && Index + 1 < ArgumentCount) {
            const std::string Value = Arguments[++Index];
            unsigned Pid = 0;
            const auto Result = std::from_chars(Value.data(), Value.data() + Value.size(), Pid);
            if (Result.ec != std::errc() || Result.ptr != Value.data() + Value.size() || Pid == 0) {
                std::fprintf(stderr, "Invalid client PID\n"); return 2;
            }
            FConfiguration::ExpectedClientPid = Pid;
            continue;
        }
        if (Argument == "--landing-feat" && Index + 1 < ArgumentCount) {
            const std::string Account = Arguments[++Index];
            if (!FortSessionAdmission::IsAccountId(Account) || std::find(FConfiguration::ReservedPlayers.begin(), FConfiguration::ReservedPlayers.end(), Account) == FConfiguration::ReservedPlayers.end() ||
                FConfiguration::LandingFeats.size() >= FConfiguration::ReservedPlayers.size() ||
                std::find(FConfiguration::LandingFeats.begin(), FConfiguration::LandingFeats.end(), Account) != FConfiguration::LandingFeats.end()) return 2;
            FConfiguration::LandingFeats.push_back(Account);
            continue;
        }
        if (Argument == "--reserved-player" && Index + 1 < ArgumentCount) {
            const std::string Value = Arguments[++Index];
            if (!FortSessionAdmission::IsAccountId(Value) || static_cast<int32>(FConfiguration::ReservedPlayers.size()) >= (FortLateGame::IsLateGamePlaylist(FConfiguration::Playlist) ? FortLateGame::MaxReservations : 16) ||
                std::find(FConfiguration::ReservedPlayers.begin(), FConfiguration::ReservedPlayers.end(), Value) != FConfiguration::ReservedPlayers.end()) {
                std::fprintf(stderr, "Invalid or duplicate reserved account\n"); return 2;
            }
            FConfiguration::ReservedPlayers.push_back(Value);
            continue;
        }
        if ((Argument == "--dance" || Argument == "--wrap") && Index + 1 < ArgumentCount) {
            const std::string Value = Arguments[++Index];
            const std::string Member = (Argument == "--dance" ? "Dance" : "Wrap") + Value.substr(0, 1);
            if (Value.size() < 3 || Value[1] != ':' || !FortPlayerCosmetics::IsMember(Member)) return 2;
            const std::string Identifier = Value.substr(2);
            if (!FortPlayerCosmetics::IsItemIdentifier(Identifier)) return 2;
            FConfiguration::HostCosmetics.Ids[Member] = Identifier;
            continue;
        }
        if ((Argument == "--cosmetic-path" || Argument == "--cosmetic-variant") && Index + 1 < ArgumentCount) {
            const std::string Value = Arguments[++Index];
            const auto Colon = Value.find(':');
            const std::string Member = Value.substr(0, Colon), Data = Colon == std::string::npos ? std::string() : Value.substr(Colon + 1);
            if (!FortPlayerCosmetics::IsMember(Member)) return 2;
            if (Argument == "--cosmetic-path") {
                if (!FortPlayerCosmetics::IsAssetPath(Data)) return 2;
                FConfiguration::HostCosmetics.Paths[Member] = Data;
            } else {
                const auto Separator = Data.find(':');
                const std::string Channel = Data.substr(0, Separator), Active = Separator == std::string::npos ? std::string() : Data.substr(Separator + 1);
                if (!FortPlayerCosmetics::IsStyleTag(Channel) || !FortPlayerCosmetics::IsStyleTag(Active)) return 2;
                FConfiguration::HostCosmetics.Variants[Member][Channel] = Active;
            }
            continue;
        }
        const std::map<std::string, std::string> CosmeticOptions = {
            {"--character", "Character"}, {"--backpack", "Backpack"}, {"--pickaxe", "Pickaxe"},
            {"--glider", "Glider"}, {"--contrail", "SkyDiveContrail"},
        };
        if (const auto Option = CosmeticOptions.find(Argument); Option != CosmeticOptions.end() && Index + 1 < ArgumentCount) {
            const std::string Value = Arguments[++Index];
            // Only the outfit is mandatory: an empty identifier clears any other slot.
            if (Value.empty() ? Option->second == "Character" : !FortPlayerCosmetics::IsItemIdentifier(Value)) {
                std::fprintf(stderr, "Invalid locker item identifier\n"); return 2;
            }
            FConfiguration::HostCosmetics.Ids[Option->second] = Value;
            continue;
        }
#if !SATURN_PLAYER_ENGINE
        if (Argument == "--lategame-plan" && Index + 1 < ArgumentCount) {
            // The plan the VPS drew, written by the launcher. A plan that does not read whole starts no match.
            std::ifstream File(Arguments[++Index]);
            FConfiguration::LateGamePlan = File ? FortLateGame::ReadPlan(File) : std::nullopt;
            if (!FConfiguration::LateGamePlan) { std::fprintf(stderr, "Invalid LateGame plan file\n"); return 2; }
            continue;
        }
#endif
        if (Argument == "--br-plan" && Index + 1 < ArgumentCount) {
            // The Battle Royale plan the VPS drew, written by the launcher. A plan that does not read whole starts no match.
            std::ifstream File(Arguments[++Index]);
            FConfiguration::BattleRoyalePlan = File ? FortBattleRoyale::ReadPlan(File) : std::nullopt;
            if (!FConfiguration::BattleRoyalePlan) { std::fprintf(stderr, "Invalid Battle Royale plan file\n"); return 2; }
            continue;
        }
        if (Argument == "--player-cosmetics" && Index + 1 < ArgumentCount) {
            // Every SaturnFN participant's locker, written by the launcher from the server's data.
            std::ifstream File(Arguments[++Index]);
            if (!File || !FortPlayerCosmetics::ReadPlayers(File, FConfiguration::PlayerCosmetics)) {
                std::fprintf(stderr, "Invalid player cosmetics file\n"); return 2;
            }
            continue;
        }
        if (Argument == "--player-quests" && Index + 1 < ArgumentCount) {
            // The host player's active quests, written by the launcher from the server's data.
            std::ifstream File(Arguments[++Index]);
            if (!File || !FortQuests::ReadQuests(File, FConfiguration::PlayerQuests)) {
                std::fprintf(stderr, "Invalid player quests file\n"); return 2;
            }
            continue;
        }
        if (Argument == "--bot-cosmetics" && Index + 1 < ArgumentCount) {
            // One "<Member> /Game/Path.Asset" per line, written by the launcher.
            std::ifstream File(Arguments[++Index]);
            if (!File) { std::fprintf(stderr, "Unreadable bot cosmetics file\n"); return 2; }
            for (std::string Line; std::getline(File, Line);) {
                const auto Space = Line.find(' ');
                if (Line.empty() || Space == std::string::npos) continue;
                const std::string Member = Line.substr(0, Space), Data = Line.substr(Space + 1);
                if (!FortPlayerCosmetics::IsLoadoutMember(Member) || !FortPlayerCosmetics::IsAssetPath(Data)) {
                    std::fprintf(stderr, "Invalid bot cosmetic entry\n"); return 2;
                }
                if (FConfiguration::BotCosmeticPaths[Member].size() < 4096) FConfiguration::BotCosmeticPaths[Member].push_back(Data);
            }
            continue;
        }
        if (Argument == "--expect-humans" && Index + 1 < ArgumentCount) {
            const std::string Value = Arguments[++Index];
            int Count = 0;
            const auto Result = std::from_chars(Value.data(), Value.data() + Value.size(), Count);
            if (Result.ec != std::errc() || Result.ptr != Value.data() + Value.size() || Count < 1 || Count > 16) {
                std::fprintf(stderr, "Expected human players must be between 1 and 16\n"); return 2;
            }
            FConfiguration::ExpectedHumans = Count;
            continue;
        }
        if (Argument == "--client-cvar" && Index + 1 < ArgumentCount) {
            // Only "name value" console commands: a dotted variable name (r., gc., sg.) and a plain number. Commands
            // such as open or exit have no dot, so they can never be formed here.
            const std::string Value = Arguments[++Index];
            const auto Separator = Value.find('=');
            const std::string Name = Value.substr(0, Separator), Number = Separator == std::string::npos ? "" : Value.substr(Separator + 1);
            const bool ValidName = !Name.empty() && Name.size() <= 96 && std::isalpha(static_cast<unsigned char>(Name[0])) &&
                Name.find('.') != std::string::npos && Name.back() != '.' &&
                std::all_of(Name.begin(), Name.end(), [](unsigned char C) { return std::isalnum(C) || C == '.' || C == '_'; });
            const bool ValidNumber = !Number.empty() && Number.size() <= 16 && Number.find_first_not_of("0123456789.-") == std::string::npos &&
                Number.find('-', 1) == std::string::npos && std::count(Number.begin(), Number.end(), '.') <= 1 && std::isdigit(static_cast<unsigned char>(Number.back()));
            if (!ValidName || !ValidNumber || FConfiguration::ClientConsoleVariables.size() >= 64) {
                std::fprintf(stderr, "Invalid client console variable\n"); return 2;
            }
            FConfiguration::ClientConsoleVariables.emplace_back(Name, Number);
            continue;
        }
        if (Argument == "--bots" && Index + 1 < ArgumentCount) {
            const std::string Count = Arguments[++Index];
            if (Count.empty() || Count.size() > 2 || !std::all_of(Count.begin(), Count.end(), [](unsigned char C) { return C >= '0' && C <= '9'; })) {
                std::fprintf(stderr, "Bot count must be between 0 and 99\n"); return 2;
            }
            FConfiguration::PlayerBotCount = std::stoi(Count);
            FConfiguration::bPlayerBots = FConfiguration::PlayerBotCount > 0;
            continue;
        }
        if (Argument == "--playlist" && Index + 1 < ArgumentCount) {
            const std::string Playlist = Arguments[++Index];
            if (Playlist == "solo") FConfiguration::Playlist = "Playlist_DefaultSolo";
            else if (Playlist == "duo") FConfiguration::Playlist = "Playlist_DefaultDuo";
            else if (Playlist == "squad") FConfiguration::Playlist = "Playlist_DefaultSquad";
            else if (Playlist == "arena") FConfiguration::Playlist = "Playlist_ShowdownAlt_Solo";
#if SATURN_PLAYER_ENGINE
            else { std::fprintf(stderr, "Supported playlists: solo, duo, squad, arena\n"); return 2; }
#else
            else if (Playlist == "lategame_solo") { FConfiguration::Playlist = "Playlist_Showdown_Solo"; FConfiguration::TeamSize = 1; }
            else if (Playlist == "lategame_duo") { FConfiguration::Playlist = "Playlist_Showdown_Duos"; FConfiguration::TeamSize = 2; }
            else { std::fprintf(stderr, "Supported playlists: solo, duo, squad, arena, lategame_solo, lategame_duo\n"); return 2; }
#endif
            continue;
        }
        if (Argument == "--build-root" && Index + 1 < ArgumentCount)
        {
            BuildRoot = FStringConv::ToWide(Arguments[++Index]);
        }
        else
        {
            std::fprintf(stderr, "Unknown or incomplete argument: %s\n", Arguments[Index]);
            return 2;
        }
    }
    return -1;
}

// The checks that need every option at once: -1 when the configuration holds, otherwise 2.
int ValidateServerConfiguration()
{
    const bool bLateGame = !SATURN_PLAYER_ENGINE && FortLateGame::IsLateGamePlaylist(FConfiguration::Playlist);
    if (!SATURN_PLAYER_ENGINE && bLateGame != FConfiguration::LateGamePlan.has_value())
    {
        std::fprintf(stderr, "A LateGame playlist needs a --lategame-plan, and only it\n");
        return 2;
    }
    if (bLateGame)
    {
        // Every reservation and every planned seat must agree: the plan names the accounts this host accepts.
        FortSessionAdmission::RosterLimit = FortLateGame::MaxReservations;
        if (FConfiguration::LateGamePlan->IsGuestCopy() != FConfiguration::bAntiCheatObserver)
        {
            std::fprintf(stderr, "A LateGame host needs the whole plan, a guest only its own copy\n");
            return 2;
        }
        if (!FConfiguration::LateGamePlan->IsGuestCopy())
            for (const auto& [AccountId, Player] : FConfiguration::LateGamePlan->Players)
                if (!FConfiguration::ReservedPlayers.empty() && !FortSessionAdmission::IsReserved(FConfiguration::ReservedPlayers, AccountId))
                {
                    std::fprintf(stderr, "A planned player has no reservation\n");
                    return 2;
                }
    }
    if (FConfiguration::bAntiCheatObserver && (!FConfiguration::bAttachToRunningProcess ||
        !FConfiguration::bLobbyManaged || FConfiguration::ExpectedClientPid == 0)) {
        std::fprintf(stderr, "Anti-cheat observers require --attach --lobby-managed --expected-pid PID\n");
        return 2;
    }
    // Lockers are worn by reserved accounts only, whatever the argument order.
    for (const auto& [AccountId, Locker] : FConfiguration::PlayerCosmetics)
    {
        if (!FortSessionAdmission::IsReserved(FConfiguration::ReservedPlayers, AccountId))
        {
            std::fprintf(stderr, "A player locker belongs to no reserved account\n");
            return 2;
        }
    }
    // Apply arena invariants after every option, so --lobby-managed and --bots
    // cannot override them by argument order.
    if (std::string_view(FConfiguration::Playlist) == "Playlist_ShowdownAlt_Solo" || bLateGame)
    {
        FConfiguration::bPlayerBots = false;
        FConfiguration::PlayerBotCount = 0;
        FConfiguration::bBosses = false;
        FConfiguration::BotCosmeticPaths.clear();
        const int32 Minimum = bLateGame ? FConfiguration::LateGamePlan->MinHumans : 2;
        FConfiguration::MinimumPlayers = Minimum;
        FConfiguration::ExpectedHumans = std::max(FConfiguration::ExpectedHumans, Minimum);
    }
    return -1;
}

#if !SATURN_PLAYER_ENGINE
// A preloading match server's arguments of its match (--preload): they replace the participants, plans, lockers and quests.
bool ApplyLateServerArguments(const std::vector<std::string>& Late)
{
    FConfiguration::RosterUpdatesPath.clear();
    FConfiguration::LandingFeats.clear();
    FConfiguration::ReservedPlayers.clear();
    FConfiguration::LateGamePlan.reset();
    FConfiguration::BattleRoyalePlan.reset();
    FConfiguration::HostCosmetics = {};
    FConfiguration::PlayerCosmetics.clear();
    FConfiguration::BotCosmeticPaths.clear();
    FConfiguration::PlayerQuests.clear();
    std::vector<std::string> Storage{"FortExternalServer"};
    Storage.insert(Storage.end(), Late.begin(), Late.end());
    std::vector<char*> Pointers;
    for (auto& Argument : Storage) Pointers.push_back(Argument.data());
    std::wstring IgnoredBuildRoot;
    return ParseServerArguments(static_cast<int>(Pointers.size()), Pointers.data(), IgnoredBuildRoot) == -1 && ValidateServerConfiguration() == -1;
}
#endif

int main(int ArgumentCount, char** Arguments)
{
    std::wstring BuildRoot;
    if (const int Code = ParseServerArguments(ArgumentCount, Arguments, BuildRoot); Code >= 0) return Code;
    if (const int Code = ValidateServerConfiguration(); Code >= 0) return Code;
#if !SATURN_PLAYER_ENGINE
    FConfiguration::ApplyLateArguments = ApplyLateServerArguments;
#endif
    // The client's game thread waits for this thread through every match
    // tick. At the default priority (31) a busy client's render and worker
    // threads (45-47) preempted it: a 0.1 ms remote call waited 5-40 ms for
    // the host to run again. Run at the game thread's priority, 47. A QoS
    // class does not raise it when the launching app clamps its children.
    thread_precedence_policy_data_t Precedence{16};
    const mach_port_t Thread = mach_thread_self();
    thread_policy_set(Thread, THREAD_PRECEDENCE_POLICY, reinterpret_cast<thread_policy_t>(&Precedence), THREAD_PRECEDENCE_POLICY_COUNT);
    thread_extended_info_data_t Info{};
    mach_msg_type_number_t InfoCount = THREAD_EXTENDED_INFO_COUNT;
    if (thread_info(Thread, THREAD_EXTENDED_INFO, reinterpret_cast<thread_info_t>(&Info), &InfoCount) == KERN_SUCCESS)
        UE_LOG_DISPLAY("Launch", "Host thread priority " + std::to_string(Info.pth_priority));
    mach_port_deallocate(mach_task_self(), Thread);
    return FLaunchServer::Run(BuildRoot);
}
#else
int wmain(int ArgumentCount, wchar_t** Arguments)
{
    return FLaunchServer::Run();
}

#endif

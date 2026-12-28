#pragma once

#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include <array>
#include <cstring>
#include <optional>
#include <set>
#include <map>
#include <string>
#include "Runtime/Core/Public/Containers/StringConv.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

// SaturnFN's S13 arena rules. Persistent rank is settled only by the VPS's
// trusted result authority; these native notifications are display feedback.
namespace FortArena
{
    inline constexpr int32 MinimumHumans = 2;
    inline constexpr int32 EliminationPoints = 20;
    struct FPlacementAward { int32 Rank; int32 Points; };
    inline constexpr std::array<FPlacementAward, 4> PlacementAwards{{{25, 60}, {15, 30}, {5, 30}, {1, 60}}};

    inline bool IsArenaPlaylist(std::string_view Path)
    {
        return Path == "Playlist_ShowdownAlt_Solo" || Path == "Playlist_ShowdownAlt_Solo.Playlist_ShowdownAlt_Solo" ||
            Path == "FortPlaylistAthena Playlist_ShowdownAlt_Solo.Playlist_ShowdownAlt_Solo" ||
            Path == "/Game/Athena/Playlists/Showdown/Playlist_ShowdownAlt_Solo.Playlist_ShowdownAlt_Solo";
    }

    struct FHumanConnection
    {
        FRemoteAddress Controller = 0, PlayerState = 0, Connection = 0, ConnectionController = 0;
        bool bLocal = false, bEligible = false;
    };

    // Runtime code supplies only live initialized human controllers. Deduplicate
    // their state, controller and actual net connection before applying the gate.
    inline int32 CountConnectedHumans(const std::vector<FHumanConnection>& Players)
    {
        std::set<FRemoteAddress> Controllers, States, Connections;
        bool LocalCounted = false;
        int32 Humans = 0;
        for (const auto& Player : Players)
        {
            if (!Player.bEligible || !Player.Controller || !Player.PlayerState ||
                Controllers.contains(Player.Controller) || States.contains(Player.PlayerState)) continue;
            if (Player.bLocal)
            {
                if (LocalCounted || Player.Connection) continue;
                LocalCounted = true;
            }
            else
            {
                if (!Player.Connection || Player.ConnectionController != Player.Controller || Connections.contains(Player.Connection)) continue;
                Connections.insert(Player.Connection);
            }
            Controllers.insert(Player.Controller);
            States.insert(Player.PlayerState);
            ++Humans;
        }
        return Humans;
    }

    inline constexpr bool CanStart(int32 ConnectedHumans) { return ConnectedHumans >= MinimumHumans; }
    inline constexpr bool EarnedPlacement(int32 StartingHumans, int32 RemainingHumans, int32 Rank)
    {
        return StartingHumans >= MinimumHumans && StartingHumans > Rank && RemainingHumans > 0 && RemainingHumans <= Rank;
    }

    // Block the known reflected/Blueprint entry points before they can create
    // a bot. Native C++ calls that bypass UFunction dispatch still need the
    // world purge below and must be exercised in the two-client validation.
    class FAISpawnBlocker
    {
    public:
        void Initialize(FEngineRuntime& InEngine) { Engine = &InEngine; }
        void Reset()
        {
            if (Engine) for (const auto& [Slot, Channel] : Hooks) Engine->GetUnrealRuntime().GetBridge().RemoveHook(Channel);
            Hooks.clear(); Engine = nullptr;
        }
        bool Refresh()
        {
            if (!Engine) return false;
            const auto& Runtime = Engine->GetUnrealRuntime();
            if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return false;
            bool Complete = true;
            if (const auto Spawner = Runtime.GetClassDefaultObject("BP_MANG_Spawner_C"))
                for (const char* Function : {"SpawnAndConfigureAI", "TrySpawnAI"})
                    if (const auto Entry = Spawner.FindFunction(Function)) Complete = BlockFunction(Entry) && Complete;
            return Complete;
        }
    private:
        bool BlockFunction(const FObjectHandle& Function)
        {
            if (!Function) return false;
            const auto& Runtime = Engine->GetUnrealRuntime();
            // These two Blueprint bodies have no input/output parameters.
            // Their caller has already built the child frame before invoking
            // ProcessInternal. Never skip a native exec thunk: it still needs
            // to consume the caller's bytecode arguments (P_GET/P_FINISH).
            const uint32 Flags = Runtime.GetMemory().Read<uint32>(Function.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags);
            if ((Flags & FUnrealLayout::FunctionFlag_Native) != 0) return false;
            const auto Slot = Function.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction;
            if (Hooks.contains(Slot)) return true;
            if (!Runtime.GetMemory().ReadPointer(Slot)) return false;
            const int32 Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
                [](const FHookInvocation&) { return FHookResponse::OverrideWith(0); });
            if (Channel == InvalidIndex) return false;
            Hooks.emplace(Slot, Channel);
            return true;
        }
        FEngineRuntime* Engine = nullptr;
        std::map<FRemoteAddress, int32> Hooks;
    };

    // The ranked event a player's client is told it entered, with the lobby's ids (Tools/Lobby/arena.js,
    // lategame.js). The client keeps it as its active event: AthenaHUD adds its Arena scoring widgets
    // (ArenaTournamentUIExtensions: ArenaScoringHUD) only when that event's windows carry a division.
    struct FCompetitiveEvent { std::string EventId, WindowId, GroupId; };
    inline std::optional<FCompetitiveEvent> CompetitiveEventFor(bool bLateGame, std::string_view LateGameFormat)
    {
        if (!bLateGame) return FCompetitiveEvent{"epicgames_Arena_S13_Solo", "Arena_S13_Division1_Solo", "Arena_S13"};
        if (LateGameFormat != "solo" && LateGameFormat != "duo") return std::nullopt;
        const std::string Format = LateGameFormat == "duo" ? "Duo" : "Solo";
        return FCompetitiveEvent{"saturnfn_LateGame_S13_" + Format, "LateGame_S13_" + Format + "_Division1", "LateGame_S13_" + Format};
    }

    // AFortPlayerStateAthena::ClientNotifyMatchEntered, the client RPC Epic's servers sent at join. Its client
    // side stores the event in the game instance's events service; nothing else sets it in this build.
    inline bool NotifyMatchEntered(const FObjectHandle& PlayerState, const FCompetitiveEvent& Event)
    {
        if (!PlayerState) return false;
        const auto& Runtime = PlayerState.GetRuntime();
        struct FStringParameter { FRemoteAddress Data = InvalidRemoteAddress; int32 Num = 0; int32 Max = 0; };
        struct { FStringParameter EventId, EventWindowId, EventGroupId; } Parameters;
        static_assert(sizeof(Parameters) == 0x30);
        for (const auto& [Field, Text] : {std::pair{&Parameters.EventId, &Event.EventId}, std::pair{&Parameters.EventWindowId, &Event.WindowId},
            std::pair{&Parameters.EventGroupId, &Event.GroupId}})
        {
            Field->Data = Runtime.AllocateTransientWideString(FStringConv::ToWide(*Text));
            if (!Field->Data) return false;
            Field->Num = Field->Max = static_cast<int32>(Text->size() + 1);
        }
        return PlayerState.InvokeFunction("ClientNotifyMatchEntered", &Parameters, sizeof(Parameters));
    }

    inline bool NotifyPlacement(const FObjectHandle& Controller, int32 Rank, int32 Points)
    {
        struct { int32 Placement; int32 PointsEarned; } Parameters{Rank, Points};
        return Controller && Controller.InvokeFunction("ClientReportTournamentPlacementPointsScored", &Parameters, sizeof(Parameters));
    }
}

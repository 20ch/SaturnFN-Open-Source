#pragma once

#include "FortniteGame/Public/Gameplay/FortSessionAdmission.h"

#include <algorithm>
#include <climits>
#include <cmath>
#include <map>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

// The plan of a LateGame Arena match: data the VPS drew (Server/Multiplayer/lategame-manager.js), written to a file by the launcher
// (Tools/Match/native-config.js) and applied by this host. Nothing here is random and nothing runs without the game, so it is tested alone.
namespace FortLateGame
{
    inline constexpr int32 MaxPlayers = 100;
    // Every planned player, and the dedicated server's own spectator account.
    inline constexpr int32 MaxReservations = MaxPlayers + 1;

    inline bool IsLateGamePlaylist(std::string_view Path)
    {
        for (const std::string_view Name : {std::string_view("Playlist_Showdown_Solo"), std::string_view("Playlist_Showdown_Duos")})
        {
            if (Path == Name) return true;
            const std::string Full = std::string(Name) + '.' + std::string(Name);
            if (Path == Full || Path == "FortPlaylistAthena " + Full || Path == "/Game/Athena/Playlists/Showdown/" + Full) return true;
        }
        return false;
    }

    struct FItem { std::string Path; int32 Count = 0; };

    struct FPlayerPlan
    {
        std::string AccountId;
        int32 Team = 0;
        float X = 0.0f, Y = 0.0f;
        std::string Loadout;
        int32 Wood = 0, Stone = 0, Metal = 0;
        std::vector<FItem> Items, Ammo;
        int32 SeasonLevel = 0;
    };

    struct FCircle { int32 Phase = 0; float Radius = 0.0f, X = 0.0f, Y = 0.0f, HoldSeconds = 0.0f, ShrinkSeconds = 0.0f, Damage = 0.0f; };
    struct FSurgeRule { int32 FromPhase = 0; int32 MaxAlivePercent = 100; };

    struct FPlan
    {
        std::string PlanHash;
        std::string Format;
        int32 TeamSize = 1;
        int32 MinHumans = 2;
        float HeightCm = 10000.0f;
        float GraceSeconds = 20.0f;
        float SiphonAmount = 50.0f;
        // Every dropped player starts with full health and this much shield.
        float StartingShield = 100.0f;
        float SurgeIntervalSeconds = 15.0f, SurgeDamage = 50.0f;
        std::vector<FSurgeRule> SurgeRules;
        std::vector<FCircle> Circles;
        std::map<std::string, FPlayerPlan> Players;
        // A guest's copy: only its own inventory, by item name, and the fingerprint. Empty on the host.
        std::string GuestAccountId;
        std::vector<FItem> GuestItems;

        bool IsGuestCopy() const { return !GuestAccountId.empty(); }
        int32 TeamCount() const
        {
            std::vector<int32> Teams;
            for (const auto& [Account, Player] : Players)
                if (std::find(Teams.begin(), Teams.end(), Player.Team) == Teams.end()) Teams.push_back(Player.Team);
            return static_cast<int32>(Teams.size());
        }
    };

    inline bool IsAssetPath(const std::string& Path)
    {
        if (Path.size() < 7 || Path.size() > 512 || Path.rfind("/Game/", 0) != 0 || Path.find("..") != std::string::npos) return false;
        return std::all_of(Path.begin(), Path.end(), [](char C) {
            return (C >= 'a' && C <= 'z') || (C >= 'A' && C <= 'Z') || (C >= '0' && C <= '9') || C == '_' || C == '/' || C == '.' || C == '-';
        });
    }
    inline bool IsItemName(const std::string& Name)
    {
        return !Name.empty() && Name.size() <= 128 && std::all_of(Name.begin(), Name.end(), [](char C) {
            return (C >= 'a' && C <= 'z') || (C >= 'A' && C <= 'Z') || (C >= '0' && C <= '9') || C == '_'; });
    }
    inline bool IsHash(const std::string& Value)
    {
        return Value.size() == 64 && std::all_of(Value.begin(), Value.end(), [](char C) { return (C >= '0' && C <= '9') || (C >= 'a' && C <= 'f'); });
    }

    // Line by line: anything unexpected refuses the whole plan, so a partial match never starts.
    inline std::optional<FPlan> ReadPlan(std::istream& File)
    {
        FPlan Plan;
        std::string Line;
        bool bHeader = false;
        int32 Lines = 0;
        const auto Finite = [](float Value) { return std::isfinite(Value); };
        while (std::getline(File, Line))
        {
            if (Line.empty()) continue;
            if (++Lines > 4096) return std::nullopt;
            std::istringstream Fields(Line);
            std::string Kind;
            Fields >> Kind;
            bool bValid = false;
            if (Kind == "lategame") { int32 Version = 0; bValid = static_cast<bool>(Fields >> Version) && Version == 1; bHeader = bValid; }
            else if (!bHeader) return std::nullopt;
            else if (Kind == "hash") bValid = static_cast<bool>(Fields >> Plan.PlanHash) && IsHash(Plan.PlanHash);
            else if (Kind == "format") bValid = static_cast<bool>(Fields >> Plan.Format) && (Plan.Format == "solo" || Plan.Format == "duo");
            else if (Kind == "teamsize") bValid = static_cast<bool>(Fields >> Plan.TeamSize) && (Plan.TeamSize == 1 || Plan.TeamSize == 2);
            else if (Kind == "minhumans") bValid = static_cast<bool>(Fields >> Plan.MinHumans) && Plan.MinHumans >= 1 && Plan.MinHumans <= MaxPlayers;
            else if (Kind == "height") bValid = static_cast<bool>(Fields >> Plan.HeightCm) && Finite(Plan.HeightCm) && Plan.HeightCm > 0.0f && Plan.HeightCm <= 100000.0f;
            else if (Kind == "grace") bValid = static_cast<bool>(Fields >> Plan.GraceSeconds) && Finite(Plan.GraceSeconds) && Plan.GraceSeconds >= 0.0f;
            else if (Kind == "siphon") bValid = static_cast<bool>(Fields >> Plan.SiphonAmount) && Finite(Plan.SiphonAmount) && Plan.SiphonAmount >= 0.0f && Plan.SiphonAmount <= 200.0f;
            else if (Kind == "surge") bValid = static_cast<bool>(Fields >> Plan.SurgeIntervalSeconds >> Plan.SurgeDamage) && Plan.SurgeIntervalSeconds > 0.0f && Plan.SurgeDamage > 0.0f;
            else if (Kind == "surgerule")
            {
                FSurgeRule Rule;
                bValid = static_cast<bool>(Fields >> Rule.FromPhase >> Rule.MaxAlivePercent) && Rule.MaxAlivePercent >= 1 && Rule.MaxAlivePercent <= 100;
                if (bValid) Plan.SurgeRules.push_back(Rule);
            }
            else if (Kind == "circle")
            {
                FCircle Circle;
                bValid = static_cast<bool>(Fields >> Circle.Phase >> Circle.Radius >> Circle.X >> Circle.Y >> Circle.HoldSeconds >> Circle.ShrinkSeconds >> Circle.Damage) &&
                    Circle.Phase >= 0 && Circle.Phase < 64 && Finite(Circle.Radius) && Finite(Circle.X) && Finite(Circle.Y) && Circle.Radius >= 0.0f &&
                    Finite(Circle.HoldSeconds) && Finite(Circle.ShrinkSeconds) && Finite(Circle.Damage) && Circle.HoldSeconds >= 0.0f && Circle.ShrinkSeconds > 0.0f && Circle.Damage >= 0.0f &&
                    (Plan.Circles.empty() || Circle.Radius < Plan.Circles.back().Radius);
                if (bValid) Plan.Circles.push_back(Circle);
            }
            else if (Kind == "player")
            {
                FPlayerPlan Player;
                bValid = static_cast<bool>(Fields >> Player.AccountId >> Player.Team >> Player.X >> Player.Y >> Player.Loadout >> Player.Wood >> Player.Stone >> Player.Metal) &&
                    FortSessionAdmission::IsAccountId(Player.AccountId) && Player.Team >= 0 && Player.Team < MaxPlayers && Finite(Player.X) && Finite(Player.Y) && IsItemName(Player.Loadout) &&
                    Player.Wood >= 0 && Player.Wood <= 999 && Player.Stone >= 0 && Player.Stone <= 999 && Player.Metal >= 0 && Player.Metal <= 999 &&
                    !Plan.Players.contains(Player.AccountId) && static_cast<int32>(Plan.Players.size()) < MaxPlayers;
                if (bValid) Plan.Players.emplace(Player.AccountId, Player);
            }
            else if (Kind == "level")
            {
                std::string Account;
                int32 Level = 0;
                bValid = static_cast<bool>(Fields >> Account >> Level) && Plan.Format == "duo" &&
                    Level >= 1 && Level <= 200 && Plan.Players.contains(Account) && !Plan.Players.at(Account).SeasonLevel;
                if (bValid) Plan.Players.at(Account).SeasonLevel = Level;
            }
            else if (Kind == "item" || Kind == "ammo")
            {
                std::string Account;
                FItem Item;
                bValid = static_cast<bool>(Fields >> Account >> Item.Count >> Item.Path) && Plan.Players.contains(Account) && Item.Count >= 1 && Item.Count <= 999 && IsAssetPath(Item.Path);
                if (bValid) (Kind == "item" ? Plan.Players[Account].Items : Plan.Players[Account].Ammo).push_back(Item);
            }
            else if (Kind == "guest") bValid = static_cast<bool>(Fields >> Plan.GuestAccountId) && FortSessionAdmission::IsAccountId(Plan.GuestAccountId);
            else if (Kind == "guestitem")
            {
                FItem Item;
                bValid = static_cast<bool>(Fields >> Item.Count >> Item.Path) && !Plan.GuestAccountId.empty() && Item.Count >= 1 && Item.Count <= 999 && IsItemName(Item.Path);
                if (bValid) Plan.GuestItems.push_back(Item);
            }
            if (!bValid) return std::nullopt;
            std::string Extra;
            if (Fields >> Extra) return std::nullopt;
        }
        if (!bHeader || !IsHash(Plan.PlanHash) || Plan.Format.empty()) return std::nullopt;
        if ((Plan.Format == "duo") != (Plan.TeamSize == 2)) return std::nullopt;
        if (Plan.IsGuestCopy()) return Plan;
        if (Plan.Circles.size() < 2 || Plan.Players.empty()) return std::nullopt;
        for (const auto& [Account, Player] : Plan.Players)
            if (Player.Items.empty() || Player.Items.size() > 5) return std::nullopt;
        return Plan;
    }

    // The warmup before the bus, counted once every player's loading screen has dropped. Others may still join during it.
    inline constexpr float WarmupSeconds = 15.0f;
    // After it, a player who joined late finishes loading, then this much for their loading screen to clear.
    inline constexpr float LatePlayerCountdownSeconds = 3.0f;
    // How long the bus waits for one seated player who never connects.
    inline constexpr float JoinWaitSeconds = 60.0f;

    // Whether the bus may leave. The VPS adds players to this match until the host asks it to stop (the "boarding" event): the
    // host asks just before the end of the countdown and waits for the answer, so nobody is let into a match that has left.
    class FBoarding
    {
    public:
        void Reset(bool bInRosterUpdates) { *this = FBoarding(); bRosterUpdates = bInRosterUpdates; }
        float CountdownSeconds(float FirstCountdown) const { return bWindowOver ? LatePlayerCountdownSeconds : FirstCountdown; }
        bool IsWindowOver() const { return bWindowOver; }

        // Each tick of a running countdown. True once, when the VPS must close the match.
        bool ShouldAskToClose(float Elapsed, float Countdown, float Now)
        {
            if (!bRosterUpdates || bAsked || bClosed || Elapsed < Countdown - AskAheadSeconds) return false;
            bAsked = true;
            AskedAt = Now;
            return true;
        }
        // The countdown ended. True while the VPS's answer may still bring a player; it never holds the bus for long.
        bool HoldForAnswer(float Now)
        {
            bWindowOver = true;
            return bRosterUpdates && !bClosed && bAsked && Now - AskedAt < AnswerWaitSeconds;
        }
        void Close() { bClosed = true; }

    private:
        static constexpr float AskAheadSeconds = 0.5f, AnswerWaitSeconds = 10.0f;
        bool bRosterUpdates = false, bAsked = false, bClosed = false, bWindowOver = false;
        float AskedAt = 0.0f;
    };

    // A roster update's first line: its number, and whether the VPS still lets players in.
    struct FRosterUpdate { int32 Number = 0; bool bClosed = false; };
    inline std::optional<FRosterUpdate> ReadRosterHeader(const std::string& Line)
    {
        std::istringstream Fields(Line);
        FRosterUpdate Update;
        std::string State, Extra;
        if (!(Fields >> Update.Number >> State) || Update.Number < 1 || (State != "open" && State != "closed") || (Fields >> Extra)) return std::nullopt;
        Update.bClosed = State == "closed";
        return Update;
    }

    // Teammates revive each other in every team mode. LateGame has no Reboot Vans: a player brought back could be eliminated twice,
    // and the VPS refuses a table with more eliminations than its players allow (lategame-scoring.js finalTable).
    inline constexpr bool UsesRebootVans(int32 TeamSize, bool bLateGame) { return TeamSize > 1 && !bLateGame; }

    struct FVitals { float Health = 0.0f, Shield = 0.0f; };

    // Siphon: an elimination heals its author first, the rest goes to the shield.
    inline FVitals ApplySiphon(FVitals Current, float Amount, float MaxHealth, float MaxShield)
    {
        const float Healed = std::min(Current.Health + Amount, MaxHealth);
        const float Rest = Amount - (Healed - Current.Health);
        return {Healed, std::min(Current.Shield + std::max(Rest, 0.0f), MaxShield)};
    }

    // Storm Surge: the shield absorbs first. Health at or under zero means the surge eliminates this player.
    inline FVitals ApplySurge(FVitals Current, float Damage)
    {
        const float Absorbed = std::min(Current.Shield, Damage);
        return {Current.Health - (Damage - Absorbed), Current.Shield - Absorbed};
    }

    // How many players may stay alive in this phase: the latest rule that has started, as a share of the starters, rounded up. INT_MAX before any rule.
    inline int32 SurgeAllowedAlive(const std::vector<FSurgeRule>& Rules, int32 Phase, int32 Starters)
    {
        const FSurgeRule* Current = nullptr;
        for (const auto& Rule : Rules)
            if (Rule.FromPhase <= Phase && (!Current || Rule.FromPhase >= Current->FromPhase)) Current = &Rule;
        if (!Current) return INT_MAX;
        return std::max(static_cast<int32>(std::ceil(static_cast<double>(Starters) * Current->MaxAlivePercent / 100.0)), 1);
    }

    // These are local states. The actual network values are looked up in the live game.
    enum class ESurgeDisplay { Clear, Warning, Damaging };

    inline ESurgeDisplay SurgeDisplay(ESurgeDisplay Previous, int32 Alive, int32 Allowed,
        int32 NextAllowed, float SecondsToNextCircle, bool bDamageDue)
    {
        if (Alive > Allowed)
            return bDamageDue || Previous == ESurgeDisplay::Damaging ? ESurgeDisplay::Damaging : ESurgeDisplay::Warning;
        // The first tick can coincide with a circle change. Warn before it, without advancing damage.
        if (Alive > NextAllowed && SecondsToNextCircle <= 10.0f) return ESurgeDisplay::Warning;
        return ESurgeDisplay::Clear;
    }

    // The surge's targets: those who dealt the least damage, as many as exceed the allowance. Indices into Damage, stable on ties.
    inline std::vector<size_t> SurgeTargets(const std::vector<float>& Damage, int32 Allowed)
    {
        if (static_cast<int64>(Damage.size()) <= Allowed) return {};
        std::vector<size_t> Order(Damage.size());
        for (size_t Index = 0; Index < Order.size(); ++Index) Order[Index] = Index;
        std::stable_sort(Order.begin(), Order.end(), [&](size_t A, size_t B) { return Damage[A] < Damage[B]; });
        Order.resize(Damage.size() - static_cast<size_t>(Allowed));
        return Order;
    }

    // StormCapDamageThresholdInfo in 13.40. The client compares its integer score
    // to Floor, then subtracts Floor when above or subtracts its score from Ceiling.
    struct FSurgeThreshold
    {
        float Floor = 0, Ceiling = 0;
        bool operator==(const FSurgeThreshold&) const = default;
    };
    static_assert(sizeof(FSurgeThreshold) == 8);

    inline uint16 SurgeScore(float Damage)
    {
        return std::isfinite(Damage) ? static_cast<uint16>(std::clamp(Damage, 0.0f, 65535.0f)) : 0;
    }

    inline FSurgeThreshold SurgeThreshold(const std::vector<float>& Damage, int32 Allowed)
    {
        if (Allowed < 1 || Damage.size() <= static_cast<size_t>(Allowed)) return {};
        auto Sorted = Damage;
        std::sort(Sorted.begin(), Sorted.end());
        const size_t FirstSafe = Sorted.size() - Allowed;
        return {static_cast<float>(SurgeScore(Sorted[FirstSafe - 1])), static_cast<float>(SurgeScore(Sorted[FirstSafe]))};
    }

    inline std::vector<uint16> SurgeDisplayScores(const std::vector<float>& Damage, int32 Cap, FSurgeThreshold Bounds)
    {
        std::vector<uint16> Scores;
        Scores.reserve(Damage.size());
        for (float Value : Damage) Scores.push_back(SurgeScore(Value));
        if (Cap < 1 || static_cast<size_t>(Cap) >= Scores.size() || Bounds.Floor != Bounds.Ceiling) return Scores;
        // The HUD has no tie state. Keep the stable ranking, using the minimum
        // positive display margin for safe players only. Never change actual damage.
        std::vector<bool> Below(Scores.size());
        for (size_t I : SurgeTargets(Damage, Cap)) Below[I] = true;
        for (size_t I = 0; I < Scores.size(); ++I)
            if (!Below[I] && Scores[I] == Bounds.Floor && Scores[I] < 65535) ++Scores[I];
        return Scores;
    }

    // Cache only the pure HUD calculation. Recheck native fields every tick, even
    // when another player takes the same slot with the same damage.
    struct FSurgeDisplayCache
    {
        FSurgeThreshold Bounds;
        std::vector<uint16> Scores;

        bool Refresh(const std::vector<float>& Damage, int32 Cap)
        {
            if (LastCap == Cap && LastDamage == Damage) return false;
            LastCap = Cap;
            LastDamage = Damage;
            Bounds = SurgeThreshold(Damage, Cap);
            Scores = SurgeDisplayScores(Damage, Cap, Bounds);
            return true;
        }
    private:
        std::optional<int32> LastCap;
        std::vector<float> LastDamage;
    };

    struct FScoreRow { std::string AccountId; int32 Team = 0; int32 Kills = 0; int32 Place = 0; };

    // The host's table between two changes: each one is an HTTP request of its launcher, and the guests sample every 2 s too.
    inline constexpr uint64 ReportIntervalMilliseconds = 2000;

    // Checking an unchanged table every frame must not rebuild its JSON. Changes within the interval are coalesced;
    // the final table bypasses the interval so an immediate departure cannot lose the result.
    class FScoreReportCadence
    {
    public:
        void MarkChanged() { bChanged = true; }
        bool IsDue(uint64 Now, bool bFinal) const
        {
            return !bFinalReported && (bFinal || (bChanged && (!bReported || Now - LastReport >= ReportIntervalMilliseconds)));
        }
        void DidReport(uint64 Now, bool bFinal)
        {
            LastReport = Now;
            bReported = true;
            bChanged = false;
            bFinalReported = bFinal;
        }

    private:
        uint64 LastReport = 0;
        bool bChanged = true, bReported = false, bFinalReported = false;
    };

    // A team out with `AliveTeams` left ends just behind them.
    inline constexpr int32 PlaceOfEliminatedTeam(int32 AliveTeams) { return std::max(AliveTeams, 1) + 1; }

    // Inventory: "ok" once everything the plan gave this guest arrived, "mismatch" if something else came instead.
    inline std::string ScoreboardJson(const std::string& PlanHash, bool bFinal, std::string_view Inventory, const std::vector<FScoreRow>& Rows)
    {
        std::string Json = "{\"state\":\"lategame\",\"planHash\":\"" + PlanHash + "\",\"final\":" + (bFinal ? "true" : "false") +
            ",\"inventory\":\"" + std::string(Inventory) + "\",\"players\":[";
        bool bFirst = true;
        for (const auto& Row : Rows)
        {
            if (!FortSessionAdmission::IsAccountId(Row.AccountId)) continue;
            Json += (bFirst ? "" : ",");
            Json += "{\"account\":\"" + Row.AccountId + "\",\"kills\":" + std::to_string(std::max(Row.Kills, 0)) + ",\"place\":" + std::to_string(std::max(Row.Place, 0)) + "}";
            bFirst = false;
        }
        return Json + "]}";
    }
}

#pragma once

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstdlib>
#include <istream>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

// The host player's quests in this match: the dailies and Season 13 challenges the VPS sent (--player-quests, written by
// Tools/Match/native-config.js from Tools/Lobby/quests.js trackedQuests). The host counts each objective from what it sees
// (eliminations with the weapon, rarity and distance, searched chests and ammo boxes, harvested materials, storm circles),
// shows a quest's completion in the HUD and reports the counts to the VPS, which keeps the progress and gives the XP.
namespace FortQuests
{
    // A warmup spawn, a free fall or glider closure alone is not a landing.
    struct FLanding
    {
        bool Airborne = false, Landed = false, Shown = false;
        int Attempts = 0;
        bool Observe(bool Dropping, bool Grounded)
        {
            if (Landed) return false;
            Airborne |= Dropping;
            if (!Airborne || Dropping || !Grounded) return false;
            Landed = true;
            return true;
        }
    };

    enum class EStat : std::uint8_t { Kill, Chest, AmmoBox, Harvest, Storm };

    struct FObjective
    {
        std::string Name;
        std::int32_t Progress = 0;
        std::int32_t Count = 1;
        EStat Stat = EStat::Kill;
        // Empty: any. Weapon: shotgun, assault, sniper, pistol, smg, pickaxe, explosive. Rarity: common … legendary.
        // Resource: wood, stone, metal. Distances in metres, negative: none.
        std::string Weapon, Rarity, Resource;
        std::int32_t MinDistance = -1, MaxDistance = -1;
    };

    struct FQuest
    {
        std::string Id;
        std::int32_t Xp = 0;
        std::string Path;
        std::vector<FObjective> Objectives;
        bool bCompleted = false;
    };

    // What the host saw: one event of a stat, with what the rules may ask about it.
    struct FEvent
    {
        EStat Stat = EStat::Kill;
        std::int32_t Amount = 1;
        std::string Weapon, Rarity, Resource;
        float DistanceMeters = 0.0f;
    };

    inline bool IsName(std::string_view Text, size_t Max)
    {
        return !Text.empty() && Text.size() <= Max && std::all_of(Text.begin(), Text.end(), [](char C) {
            return (C >= 'a' && C <= 'z') || (C >= '0' && C <= '9') || C == '_';
        });
    }

    inline bool ParseCount(const std::string& Text, std::int32_t Min, std::int32_t Max, std::int32_t& Value)
    {
        if (Text.empty() || Text.size() > 9 || !std::all_of(Text.begin(), Text.end(), [](char C) { return C >= '0' && C <= '9'; })) return false;
        const long Parsed = std::strtol(Text.c_str(), nullptr, 10);
        if (Parsed < Min || Parsed > Max) return false;
        Value = static_cast<std::int32_t>(Parsed);
        return true;
    }

    inline bool ParseStat(std::string_view Text, EStat& Stat)
    {
        static const std::pair<std::string_view, EStat> Stats[] = {{"kill", EStat::Kill}, {"chest", EStat::Chest},
            {"ammobox", EStat::AmmoBox}, {"harvest", EStat::Harvest}, {"storm", EStat::Storm}};
        for (const auto& [Name, Value] : Stats) if (Text == Name) { Stat = Value; return true; }
        return false;
    }

    // "quest <id> <xp> <path>" then "objective <id> <name> <progress> <count> <stat> [key=value ...]".
    // Replaces Quests only when the whole file reads and every quest has an objective.
    inline bool ReadQuests(std::istream& Input, std::vector<FQuest>& Quests)
    {
        std::vector<FQuest> Read;
        std::map<std::string, size_t> Index;
        for (std::string Line; std::getline(Input, Line);)
        {
            if (Line.empty()) continue;
            std::istringstream Stream(Line);
            std::vector<std::string> Words;
            for (std::string Word; Stream >> Word;) Words.push_back(Word);
            if (Words.size() == 4 && Words[0] == "quest")
            {
                FQuest Quest;
                Quest.Id = Words[1];
                Quest.Path = Words[3];
                if (Quest.Id.empty() || Quest.Id.size() > 64 || Index.contains(Quest.Id) || !ParseCount(Words[2], 0, 1000000, Quest.Xp) ||
                    !Quest.Path.starts_with("/Game/") || Quest.Path.size() > 1024 || Read.size() >= 64) return false;
                Index[Quest.Id] = Read.size();
                Read.push_back(std::move(Quest));
                continue;
            }
            if (Words.size() < 6 || Words[0] != "objective") return false;
            const auto Found = Index.find(Words[1]);
            FObjective Objective;
            Objective.Name = Words[2];
            if (Found == Index.end() || !IsName(Objective.Name, 96) || !ParseCount(Words[4], 1, 1000000, Objective.Count) ||
                !ParseCount(Words[3], 0, Objective.Count, Objective.Progress) || !ParseStat(Words[5], Objective.Stat) ||
                Read[Found->second].Objectives.size() >= 16) return false;
            for (size_t Word = 6; Word < Words.size(); ++Word)
            {
                const auto Equals = Words[Word].find('=');
                if (Equals == std::string::npos) return false;
                const std::string Key = Words[Word].substr(0, Equals), Value = Words[Word].substr(Equals + 1);
                if (Key == "weapon" && IsName(Value, 16)) Objective.Weapon = Value;
                else if (Key == "rarity" && IsName(Value, 16)) Objective.Rarity = Value;
                else if (Key == "resource" && IsName(Value, 16)) Objective.Resource = Value;
                else if (Key == "minDistance" && ParseCount(Value, 0, 10000, Objective.MinDistance)) {}
                else if (Key == "maxDistance" && ParseCount(Value, 0, 10000, Objective.MaxDistance)) {}
                else return false;
            }
            Read[Found->second].Objectives.push_back(std::move(Objective));
        }
        if (std::any_of(Read.begin(), Read.end(), [](const FQuest& Quest) { return Quest.Objectives.empty(); })) return false;
        Quests = std::move(Read);
        return true;
    }

    // A weapon definition's family, from its name (WID_Shotgun_…, WID_Pistol_AutoHeavyPDW_… is an SMG); empty when unknown.
    inline std::string WeaponCategory(std::string_view DefinitionName)
    {
        std::string Name(DefinitionName);
        std::transform(Name.begin(), Name.end(), Name.begin(), [](unsigned char C) { return static_cast<char>(std::tolower(C)); });
        const auto Has = [&](std::string_view Part) { return Name.find(Part) != std::string::npos; };
        if (Has("pickaxe") || Name.starts_with("wid_harvest")) return "pickaxe";
        if (Has("launcher") || Has("grenade") || Has("rocket") || Has("_c4") || Has("explosive") || Has("dynamite")) return "explosive";
        if (Has("shotgun")) return "shotgun";
        if (Has("sniper")) return "sniper";
        if (Has("smg") || Has("pdw") || Has("autoheavy")) return "smg";
        if (Has("pistol") || Has("revolver")) return "pistol";
        if (Has("assault") || Has("_rifle")) return "assault";
        return {};
    }

    // The rarity a weapon definition's name carries (…_UC_…, …_SR_…); empty when it has none.
    inline std::string WeaponRarity(std::string_view DefinitionName)
    {
        static const std::pair<std::string_view, std::string_view> Rarities[] = {{"C", "common"}, {"UC", "uncommon"}, {"R", "rare"},
            {"VR", "epic"}, {"SR", "legendary"}};
        std::vector<std::string_view> Parts;
        for (size_t Start = 0;;)
        {
            const auto End = DefinitionName.find('_', Start);
            Parts.push_back(DefinitionName.substr(Start, End == std::string_view::npos ? std::string_view::npos : End - Start));
            if (End == std::string_view::npos) break;
            Start = End + 1;
        }
        for (auto Part = Parts.rbegin(); Part != Parts.rend(); ++Part)
            for (const auto& [Code, Rarity] : Rarities) if (*Part == Code) return std::string(Rarity);
        return {};
    }

    inline bool Matches(const FObjective& Objective, const FEvent& Event)
    {
        if (Objective.Stat != Event.Stat || Event.Amount <= 0) return false;
        if (!Objective.Weapon.empty() && Objective.Weapon != Event.Weapon) return false;
        if (!Objective.Rarity.empty() && Objective.Rarity != Event.Rarity) return false;
        if (!Objective.Resource.empty() && Objective.Resource != Event.Resource) return false;
        if (Objective.MinDistance >= 0 && Event.DistanceMeters < static_cast<float>(Objective.MinDistance)) return false;
        if (Objective.MaxDistance >= 0 && Event.DistanceMeters > static_cast<float>(Objective.MaxDistance)) return false;
        return true;
    }

    // One objective of a quest that moved, for the HUD (UFortQuestManager::HandleQuestUpdated): its new total, what this event
    // added and whether it finished the objective or the whole quest.
    struct FObjectiveUpdate
    {
        std::string QuestPath;
        std::string Objective;
        std::int32_t Count = 0;
        std::int32_t Delta = 0;
        bool bObjectiveCompleted = false;
        bool bQuestCompleted = false;
    };

    // 13.40 Client_DisplayQuestUpdate: FFortUpdatedObjectiveStat followed by two player states.
    template<class Address, class Name>
    struct TDisplayQuestUpdate
    {
        Address Quest;
        Name BackendName;
        std::int32_t StatValue, ShadowStatValue, StatDelta, CurrentStage;
        Address QuestOwner, AssistingPlayer;
    };

    // A final elimination can complete a feat in the same frame that opens the results screen.
    // Keep settlement immediate. Only hold that player's results within the existing end phase.
    struct FFeatWindow
    {
        float Until = 0;
        int PendingTotal = 0;
        void Sent(float Now) { Until = Now + 4.0f; }
        bool Defer(float Now, int Total)
        {
            if (Now >= Until || Total <= 0) return false;
            PendingTotal = Total;
            return true;
        }
        int Take(float Now, bool Ending)
        {
            if (!Ending && Now < Until) return 0;
            return std::exchange(PendingTotal, 0);
        }
    };

    // Counts the match's events per objective name (several quests can share one, like a punch card's tiers).
    class FProgress
    {
    public:
        void Reset(std::vector<FQuest> InQuests)
        {
            Quests = std::move(InQuests);
            Counts.clear();
            Updates.clear();
            Revision = ReportedRevision = 0;
        }

        bool IsEmpty() const { return Quests.empty(); }

        // Adds the event to every objective it matches; returns the quests it completed.
        std::vector<const FQuest*> Record(const FEvent& Event)
        {
            std::set<std::string> Counted;
            std::map<std::string, std::int32_t> Before;
            for (const auto& Quest : Quests)
                for (const auto& Objective : Quest.Objectives)
                    if (Matches(Objective, Event) && Counted.insert(Objective.Name).second)
                    {
                        Before[Objective.Name] = GetCount(Objective.Name);
                        Counts[Objective.Name] = std::min(Counts[Objective.Name] + Event.Amount, 1000000);
                    }
            if (Counted.empty()) return {};
            ++Revision;
            std::vector<const FQuest*> Completed;
            for (auto& Quest : Quests)
            {
                const bool bWasCompleted = Quest.bCompleted;
                Quest.bCompleted = bWasCompleted || std::all_of(Quest.Objectives.begin(), Quest.Objectives.end(),
                    [this](const FObjective& Objective) { return Objective.Progress + GetCount(Objective.Name) >= Objective.Count; });
                if (bWasCompleted) continue;
                if (Quest.bCompleted) Completed.push_back(&Quest);
                for (const auto& Objective : Quest.Objectives)
                {
                    const auto Previous = Before.find(Objective.Name);
                    if (Previous == Before.end()) continue;
                    const std::int32_t From = std::min(Objective.Progress + Previous->second, Objective.Count);
                    const std::int32_t To = std::min(Objective.Progress + GetCount(Objective.Name), Objective.Count);
                    if (To <= From) continue;
                    if (Updates.size() >= 256) Updates.erase(Updates.begin());
                    Updates.push_back({Quest.Path, Objective.Name, To, To - From, To >= Objective.Count, Quest.bCompleted});
                }
            }
            return Completed;
        }

        // The objectives that moved since the last call, oldest first.
        std::vector<FObjectiveUpdate> TakeUpdates() { return std::exchange(Updates, {}); }

        // The counts as the lobby event's JSON ({"state":"quests","objectives":{…}}), once per change.
        std::optional<std::string> TakeReport()
        {
            if (Revision == ReportedRevision || Counts.empty()) return std::nullopt;
            ReportedRevision = Revision;
            std::string Json = "{\"state\":\"quests\",\"objectives\":{";
            bool bFirst = true;
            for (const auto& [Name, Count] : Counts)
            {
                Json += (bFirst ? "\"" : ",\"") + Name + "\":" + std::to_string(Count);
                bFirst = false;
            }
            return Json + "}}";
        }

        std::int32_t GetCount(const std::string& Name) const
        {
            const auto Found = Counts.find(Name);
            return Found == Counts.end() ? 0 : Found->second;
        }

    private:
        std::vector<FQuest> Quests;
        std::map<std::string, std::int32_t> Counts;
        std::vector<FObjectiveUpdate> Updates;
        std::uint64_t Revision = 0, ReportedRevision = 0;
    };
}

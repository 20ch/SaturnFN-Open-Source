#pragma once

#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Gameplay/FortLoot.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include <algorithm>
#include <cstring>
#include <map>
#include <set>
#include <string>

// In-match XP: the "+XP" pops near the reticle, the accolades at the top of the
// screen, the medals and the level bar's progress. A server reports each gain to
// the player's UFortPlayerControllerAthenaXPComponent with OnXPEvent (0x29899d0),
// which only writes the replicated EventArray; on the client,
// FXPEventEntry::PostReplicatedAdd (0x29874c0) runs the component's handler
// (0x29875f0). That handler adds the XP to PlayerXp, broadcasts the event the HUD
// widgets bind to (+0x220) and counts the accolade in PlayerAccolades. Nothing on
// this client awards accolades, and the listen player never receives its own
// array. The host sends the HighPrioXPEvent client RPC instead: it runs the same
// handler, locally for the listen player and over the network for a guest.
class FFortXPEvents
{
public:
    void Initialize(FEngineRuntime& InEngine) { Engine = &InEngine; }

    void Reset()
    {
        Players.clear();
        Accolades.clear();
        bEmptyTextResolved = bFirstElimination = bFirstChest = bFirstSupplyDrop = false;
    }

    // Each credited elimination, with the killer's controller when a player made
    // it and none for a bot, which still takes the match's first elimination.
    void RecordElimination(const FObjectHandle& Killer)
    {
        const bool bFirst = !bFirstElimination;
        bFirstElimination = true;
        if (!IsRewarded(Killer)) return;
        const int32 Eliminations = ++Players[Killer.GetAddress()].Eliminations;
        Award(Killer, "AccoladeId_012_Elimination", ECategory::Combat);
        if (bFirst) Award(Killer, "AccoladeId_017_First_Elimination", ECategory::Combat);
        // The medals' descriptions: 1, 4 and 8 eliminations in the match.
        if (Eliminations == 1) Award(Killer, "AccoladeId_014_Elimination_Bronze", ECategory::Medal);
        if (Eliminations == 4) Award(Killer, "AccoladeId_015_Elimination_Silver", ECategory::Medal);
        if (Eliminations == 8) Award(Killer, "AccoladeId_016_Elimination_Gold", ECategory::Medal);
        if (Eliminations == 6) Award(Killer, "AccoladeID_TotalElims_0", ECategory::Combat);
        if (Eliminations == 10) Award(Killer, "AccoladeID_TotalElims_1", ECategory::Combat);
    }

    // A searched chest, ammo box, supply drop or llama; Searcher is the pawn's
    // controller, a bot's included: the first chest of the match is anyone's.
    void RecordSearch(const FObjectHandle& Searcher, EFortPickupSource Source, bool bLlama)
    {
        const bool bSupplyDrop = Source == EFortPickupSource::SupplyDrop && !bLlama;
        const bool bFirstOfMatch = Source == EFortPickupSource::Chest ? !bFirstChest : bSupplyDrop && !bFirstSupplyDrop;
        if (Source == EFortPickupSource::Chest) bFirstChest = true;
        if (bSupplyDrop) bFirstSupplyDrop = true;
        if (!IsRewarded(Searcher)) return;
        if (Source == EFortPickupSource::AmmoBox)
        {
            Award(Searcher, "AccoladeId_011_SearchAmmoBox", ECategory::Match);
            return;
        }
        if (Source != EFortPickupSource::Chest && Source != EFortPickupSource::SupplyDrop) return;
        Award(Searcher, Source == EFortPickupSource::Chest ? "AccoladeId_007_SearchChests" :
            bLlama ? "AccoladeId_020_SearchLlama" : "AccoladeId_019_SearchSupplyDrop", ECategory::Match);
        if (bFirstOfMatch) Award(Searcher, Source == EFortPickupSource::Chest ? "AccoladeId_069_FirstSearchedChest" :
            "AccoladeId_070_FirstSearchedSupplyDrop", ECategory::Match);
        // "4, 7 and 12 chests, llamas or supply drops searched".
        const int32 Searches = ++Players[Searcher.GetAddress()].Searches;
        if (Searches == 4) Award(Searcher, "AccoladeId_008_SearchChests_Bronze", ECategory::Medal);
        if (Searches == 7) Award(Searcher, "AccoladeId_009_SearchChests_Silver", ECategory::Medal);
        if (Searches == 12) Award(Searcher, "AccoladeId_010_SearchChests_Gold", ECategory::Medal);
    }

    // A player still in the match when the storm moves on to its next circle.
    void RecordStormCircle(const FObjectHandle& Player)
    {
        if (IsRewarded(Player)) Award(Player, "AccoladeID_SurviveStormCircle", ECategory::Survival);
    }

    // A player still in the match when the players left fall from Previous to PlayersLeft:
    // "50, 25 and 10 players left", only once the count crosses them (a smaller match skips the first ones).
    void RecordPlayersLeft(const FObjectHandle& Player, int32 Previous, int32 PlayersLeft)
    {
        if (!IsRewarded(Player)) return;
        for (const auto& [Threshold, Name] : {std::pair{50, "AccoladeId_026_Survival_Default_Bronze"},
            {25, "AccoladeId_027_Survival_Default_Silver"}, {10, "AccoladeId_028_Survival_Default_Gold"}})
        {
            if (Previous > Threshold && PlayersLeft <= Threshold && Players[Player.GetAddress()].Awarded.insert(Name).second)
                Award(Player, Name, ECategory::Survival);
        }
    }

    void RecordVictory(const FObjectHandle& Player)
    {
        if (IsRewarded(Player) && Players[Player.GetAddress()].Awarded.insert("Victory").second)
            Award(Player, "AccoladeId_001_Victory", ECategory::Survival);
    }

    // A completed quest of the host player: the HUD's challenge XP notification for the quest's definition. The VPS gives that XP
    // itself when the host reports the quest's objectives (Tools/Lobby/quests.js), so it stays out of GetMatchXp.
    void AwardQuest(const FObjectHandle& Controller, const std::string& QuestPath, int32 Xp)
    {
        if (!Engine || !IsRewarded(Controller)) return;
        const auto& Runtime = Controller.GetRuntime();
        const auto XPComponent = Controller.GetObjectProperty("XPComponent");
        const auto Definition = FortAssets::LoadAssetPath(Runtime, QuestPath, Runtime.FindClass("FortQuestItemDefinition"));
        if (!Definition)
        {
            UE_LOG_WARNING("XP", "Quest " + QuestPath + " is not available");
            return;
        }
        if (!XPComponent || !ResolveEmptyText(Runtime)) return;
        auto& Player = Players[Controller.GetAddress()];
        FXPEventEntryView Entry;
        std::memcpy(Entry.SimulatedXpEvent, EmptyText, sizeof(EmptyText));
        Entry.QuestDef = Definition.GetAddress();
        const auto GameState = AFortGameStateAthena(Engine->GetWorld().GetGameState());
        Entry.Time = std::max(GameState ? GameState.GetServerWorldTimeSeconds() : 0.0f, 0.001f);
        Entry.EventXpValue = std::max(Xp, 0);
        Entry.TotalXpEarnedInMatch = Player.Xp + Player.QuestXp + Entry.EventXpValue;
        if (!XPComponent.InvokeFunction("HighPrioXPEvent", &Entry, sizeof(Entry))) return;
        Player.QuestXp += Entry.EventXpValue;
        FXpTotalsView Totals;
        Totals.Challenge = Totals.Total = Entry.EventXpValue;
        XPComponent.InvokeFunction("OnXpUpdated", &Totals, sizeof(Totals));
        UE_LOG_DISPLAY("XP", Controller.GetName() + " completed " + Definition.GetName() + " (+" + std::to_string(Entry.EventXpValue) + " XP)");
    }

    // The XP this match gave the player, as its HUD counted it.
    int32 GetMatchXp(const FObjectHandle& Player) const
    {
        const auto Found = Players.find(Player.GetAddress());
        return Found == Players.end() ? 0 : Found->second.Xp;
    }

private:
    // OnXpUpdated's totals, which the end-of-match XP screen reads.
    enum class ECategory : uint8 { Combat, Survival, Medal, Match };

    // FXPEventEntry (0x50): FFastArraySerializerItem, SimulatedXpEvent, QuestDef,
    // Accolade (FPrimaryAssetId), Time, EventXpValue, TotalXpEarnedInMatch.
    struct FXPEventEntryView
    {
        int32 ReplicationID = -1, ReplicationKey = -1, MostRecentArrayReplicationKey = -1;
        uint8 Padding0[4] = {};
        uint8 SimulatedXpEvent[0x18] = {};
        FRemoteAddress QuestDef = InvalidRemoteAddress;
        FName AccoladeType, AccoladeName;
        float Time = 0.0f;
        int32 EventXpValue = 0;
        int32 TotalXpEarnedInMatch = 0;
        uint8 Padding1[4] = {};
    };
    static_assert(sizeof(FXPEventEntryView) == 0x50);

    // OnXpUpdated(InCombatXp, InServivalXp, InBonusMedalXp, InChallengeXp, InMatchXp, InTotalXp) adds to each total.
    struct FXpTotalsView
    {
        int32 Combat = 0, Survival = 0, BonusMedal = 0, Challenge = 0, Match = 0, Total = 0;
    };

    struct FAccolade
    {
        FName Type, Name;
        int32 Xp = 0;
    };

    struct FPlayer
    {
        int32 Xp = 0;
        int32 Eliminations = 0;
        int32 Searches = 0;
        // Completed quests' XP, shown in the HUD's total but given by the VPS.
        int32 QuestXp = 0;
        std::set<std::string> Awarded;
    };

    // Only players' controllers have an XP component; the host registers it with
    // the quest manager only in playlists that award XP.
    static bool IsRewarded(const FObjectHandle& Controller)
    {
        if (!Controller || !Controller.IsA("FortPlayerControllerAthena")) return false;
        const auto XPComponent = Controller.GetObjectProperty("XPComponent");
        return XPComponent && XPComponent.GetBoolProperty("bRegisteredWithQuestManager");
    }

    // The definition's own XP (GetAccoladeXpValue reads its curve table) and asset id.
    const FAccolade* ResolveAccolade(const FUnrealRuntime& Runtime, const std::string& Name)
    {
        if (const auto Found = Accolades.find(Name); Found != Accolades.end()) return Found->second.Name.IsNone() ? nullptr : &Found->second;
        auto& Accolade = Accolades[Name];
        const auto Definition = FortAssets::LoadAssetPath(Runtime, "/Game/Athena/Items/Accolades/" + Name + "." + Name,
            Runtime.FindClass("FortAccoladeItemDefinition"));
        const auto SystemLibrary = Runtime.GetClassDefaultObject("KismetSystemLibrary");
        struct { FRemoteAddress Object; FName Type, Name; } Id{Definition.GetAddress(), {}, {}};
        int32 Xp = 0;
        if (!Definition || !SystemLibrary || !SystemLibrary.InvokeFunction("GetPrimaryAssetIdFromObject", &Id, sizeof(Id)) || Id.Name.IsNone() ||
            !Definition.InvokeFunction("GetAccoladeXpValue", &Xp, sizeof(Xp)))
        {
            UE_LOG_WARNING("XP", "Accolade " + Name + " is not available");
            return nullptr;
        }
        Accolade = {Id.Type, Id.Name, std::max(Xp, 0)};
        return &Accolade;
    }

    // A zeroed FText has no text data, and the handler reads it.
    bool ResolveEmptyText(const FUnrealRuntime& Runtime)
    {
        if (!bEmptyTextResolved)
        {
            const auto TextLibrary = Runtime.GetClassDefaultObject("KismetTextLibrary");
            bEmptyTextResolved = TextLibrary && TextLibrary.InvokeFunction("GetEmptyText", EmptyText, sizeof(EmptyText));
        }
        return bEmptyTextResolved;
    }

    void Award(const FObjectHandle& Controller, const std::string& Name, ECategory Category)
    {
        const auto& Runtime = Controller.GetRuntime();
        const auto XPComponent = Controller.GetObjectProperty("XPComponent");
        const auto* Accolade = ResolveAccolade(Runtime, Name);
        if (!Engine || !XPComponent || !Accolade || !ResolveEmptyText(Runtime)) return;

        auto& Player = Players[Controller.GetAddress()];
        FXPEventEntryView Entry;
        std::memcpy(Entry.SimulatedXpEvent, EmptyText, sizeof(EmptyText));
        Entry.AccoladeType = Accolade->Type;
        Entry.AccoladeName = Accolade->Name;
        // The handler ignores an entry without a positive time.
        const auto GameState = AFortGameStateAthena(Engine->GetWorld().GetGameState());
        Entry.Time = std::max(GameState ? GameState.GetServerWorldTimeSeconds() : 0.0f, 0.001f);
        Entry.EventXpValue = Accolade->Xp;
        Entry.TotalXpEarnedInMatch = Player.Xp + Player.QuestXp + Accolade->Xp;
        if (!XPComponent.InvokeFunction("HighPrioXPEvent", &Entry, sizeof(Entry))) return;
        Player.Xp += Accolade->Xp;

        FXpTotalsView Totals;
        (Category == ECategory::Combat ? Totals.Combat : Category == ECategory::Survival ? Totals.Survival :
            Category == ECategory::Medal ? Totals.BonusMedal : Totals.Match) = Accolade->Xp;
        Totals.Total = Accolade->Xp;
        XPComponent.InvokeFunction("OnXpUpdated", &Totals, sizeof(Totals));
        UE_LOG_DISPLAY("XP", Controller.GetName() + " earned " + Name + " (+" + std::to_string(Accolade->Xp) + " XP, " +
            std::to_string(Player.Xp) + " this match)");
    }

    FEngineRuntime* Engine = nullptr;
    std::map<std::string, FAccolade> Accolades;
    std::map<FRemoteAddress, FPlayer> Players;
    uint8 EmptyText[0x18] = {};
    bool bEmptyTextResolved = false;
    bool bFirstElimination = false;
    bool bFirstChest = false;
    bool bFirstSupplyDrop = false;
};

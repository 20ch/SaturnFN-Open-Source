#pragma once

#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Gameplay/FortQuests.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include <map>
#include <string>

// The host player's quests in the HUD: the quest list on the left and each objective's progress and completion.
// The client's UFortQuestManager (GetQuestManager) holds the quests of the player's profile (CurrentQuests, +0x248) and
// the HUD only follows it: FortQuestTrackerList binds the manager's OnQuestsUpdated (+0x28) to HandleQuestsUpdated and
// shows what its blueprint picks from those quests. A game server reports a counted objective with the manager's
// HandleQuestUpdated (impl 0x3ad82d0): it writes the objective's AchievedCount (UFortQuestObjectiveInfo +0x98) and sends
// the owner's Client_DisplayQuestUpdate (0x2959a10), whose handler shows the progress and the completion. Nothing on the
// listen host ever did either, so the list never refreshed and no update or completion was shown.
class FFortQuestHud
{
public:
    void Reset()
    {
        Definitions.clear();
        bListShown = false;
    }

    // Once the local player has its controller in the match: the quest list reads the manager's quests.
    void ShowList(const FObjectHandle& Controller)
    {
        if (bListShown) return;
        const auto QuestManager = GetQuestManager(Controller);
        if (!QuestManager) return;
        bListShown = true;
        const int32 Count = QuestManager.GetArrayProperty("CurrentQuests").ArrayNum;
        QuestManager.InvokeFunction("ForceTriggerQuestsUpdated");
        UE_LOG_DISPLAY("Quests", "The quest list shows the host player's " + std::to_string(Count) + " quests");
    }

    // An objective of the host player's quest that the host counted.
    bool ShowUpdate(const FObjectHandle& Controller, const FortQuests::FObjectiveUpdate& Update)
    {
        if (!Controller) return false;
        const auto& Runtime = Controller.GetRuntime();
        const auto Definition = LoadDefinition(Runtime, Update.QuestPath);
        if (!Definition) return false;

        // HandleQuestUpdated returns before its RPC when CurrentQuests lacks this definition.
        // For network players use the original owning-client RPC instead, never both paths.
        if (Update.Objective.starts_with("quest_s13_feat_") && Controller.GetObjectProperty("NetConnection"))
        {
            const auto State = Controller.GetObjectProperty("PlayerState");
            if (!State || State.GetBoolProperty("bIsABot")) return false;
            using FDisplay = FortQuests::TDisplayQuestUpdate<FRemoteAddress, FName>;
            static_assert(sizeof(FDisplay) == 48 && offsetof(FDisplay, BackendName) == 8 &&
                offsetof(FDisplay, StatValue) == 16 && offsetof(FDisplay, StatDelta) == 24 &&
                offsetof(FDisplay, QuestOwner) == 32 && offsetof(FDisplay, AssistingPlayer) == 40);
            FDisplay Params{Definition.GetAddress(), Runtime.CreateName(Update.Objective),
                Update.Count, 0, Update.Delta, 0, State.GetAddress(), InvalidRemoteAddress};
            if (Params.BackendName.IsNone() || !Controller.InvokeFunction("Client_DisplayQuestUpdate", &Params, sizeof(Params)))
            {
                UE_LOG_WARNING("Quests", "Failed to dispatch client feat " + Update.Objective);
                return false;
            }
            UE_LOG_DISPLAY("Quests", "Dispatched Client_DisplayQuestUpdate for " + Update.Objective);
            return true;
        }
        const auto QuestManager = GetQuestManager(Controller);
        if (!QuestManager) return false;

        // UFortQuestManager::HandleQuestUpdated(QuestOwner, QuestDef, BackendName, CompletionCount, DeltaChange,
        // AssistingPlayer, ObjectiveCompleted, QuestCompleted).
        struct
        {
            FRemoteAddress QuestOwner = InvalidRemoteAddress;
            FRemoteAddress QuestDef = InvalidRemoteAddress;
            FName BackendName;
            int32 CompletionCount = 0;
            int32 DeltaChange = 0;
            FRemoteAddress AssistingPlayer = InvalidRemoteAddress;
            bool bObjectiveCompleted = false;
            bool bQuestCompleted = false;
            uint8 Padding[6] = {};
        } Parameters;
        static_assert(sizeof(Parameters) == 0x30);
        Parameters.QuestOwner = Controller.GetAddress();
        Parameters.QuestDef = Definition.GetAddress();
        Parameters.BackendName = Runtime.CreateName(Update.Objective);
        Parameters.CompletionCount = Update.Count;
        Parameters.DeltaChange = Update.Delta;
        Parameters.bObjectiveCompleted = Update.bObjectiveCompleted;
        Parameters.bQuestCompleted = Update.bQuestCompleted;
        if (Parameters.BackendName.IsNone() || !QuestManager.InvokeFunction("HandleQuestUpdated", &Parameters, sizeof(Parameters)))
        {
            UE_LOG_WARNING("Quests", "The HUD did not take " + Update.Objective + " " + std::to_string(Update.Count));
            return false;
        }
        // The list on the left re-reads the quests (and drops a completed one).
        QuestManager.InvokeFunction("ForceTriggerQuestsUpdated");
        if (Update.bQuestCompleted || Update.bObjectiveCompleted)
            UE_LOG_DISPLAY("Quests", "HUD: " + Update.Objective + " reached " + std::to_string(Update.Count) +
                (Update.bQuestCompleted ? ", quest completed" : ", objective completed"));
        return true;
    }

    // Read only the owning controller's native Season 13 objective counters. No asset loading here.
    template<class Visitor>
    static void ReadFeats(const FObjectHandle& Controller, Visitor Visit, int32* Cursor = nullptr)
    {
        const auto Manager = GetQuestManager(Controller);
        FRemoteAddress Owner = InvalidRemoteAddress;
        if (!Manager || !Manager.InvokeFunction("GetPlayerControllerBP", &Owner, sizeof(Owner)) || Owner != Controller.GetAddress()) return;
        const auto N = Manager.GetArrayProperty("CurrentQuests").ArrayNum;
        if (N > 2048) return;
        const int32 Start = Cursor ? *Cursor : 0;
        const int32 End = Cursor ? std::min(N, Start + 16) : N;
        if (Cursor) *Cursor = End < N ? End : 0;
        for (int32 I = Start; I < End; ++I)
        {
            const auto Quest = Manager.GetArrayElementAsObject("CurrentQuests", I);
            if (!Quest) continue;
            const auto M = Quest.GetArrayProperty("Objectives").ArrayNum;
            if (M > 16) continue;
            for (int32 J = 0; J < M; ++J)
            {
                const auto Obj = Quest.GetArrayElementAsObject("Objectives", J);
                if (!Obj || Obj.GetBoolProperty("bIsHelper")) continue;
                auto Name = Obj.GetNameProperty("BackendName");
                std::transform(Name.begin(), Name.end(), Name.begin(), [](unsigned char C){ return std::tolower(C); });
                if (!Name.starts_with("quest_s13_feat_") || Name.size() > 70 || Name.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_") != std::string::npos) continue;
                const auto Total = Obj.GetProperty<int32>("RequiredCount"), Current = Obj.GetProperty<int32>("AchievedCount");
                const auto Saved = Obj.GetProperty<int32>("LastKnownMCPCount");
                if (Total > 0 && Total <= 1000000 && Saved >= 0 && Current >= Saved && Current <= Total)
                    Visit(Name.substr(15), Saved, Current, Total, Current == Total && Saved < Total &&
                        Obj.GetProperty<int32>("LastNotifiedCount") < Total && (M == 1 || Quest.GetBoolProperty("bAllObjectivesComplete")));
            }
        }
    }

private:
    // AFortPlayerController::GetQuestManager(ESubGame): the HUD's own widgets ask for ESubGame::Invalid (2), which resolves
    // to the current game's manager; Athena (1) is the same one in a Battle Royale match.
    static FObjectHandle GetQuestManager(const FObjectHandle& Controller)
    {
        if (!Controller || !Controller.IsA("FortPlayerController")) return {};
        for (const uint8 SubGame : {uint8(2), uint8(1)})
        {
            struct { uint8 SubGame = 0; uint8 Padding[7] = {}; FRemoteAddress ReturnValue = InvalidRemoteAddress; } Parameters;
            Parameters.SubGame = SubGame;
            if (Controller.InvokeFunction("GetQuestManager", &Parameters, sizeof(Parameters)) && Parameters.ReturnValue != InvalidRemoteAddress)
                return FObjectHandle(&Controller.GetRuntime(), Parameters.ReturnValue);
        }
        return {};
    }

    FObjectHandle LoadDefinition(const FUnrealRuntime& Runtime, const std::string& Path)
    {
        if (const auto Found = Definitions.find(Path); Found != Definitions.end()) return Found->second;
        const auto Definition = FortAssets::LoadAssetPath(Runtime, Path, Runtime.FindClass("FortQuestItemDefinition"));
        if (!Definition) UE_LOG_WARNING("Quests", "Quest " + Path + " is not available");
        Definitions[Path] = Definition;
        return Definition;
    }

    std::map<std::string, FObjectHandle> Definitions;
    bool bListShown = false;
};

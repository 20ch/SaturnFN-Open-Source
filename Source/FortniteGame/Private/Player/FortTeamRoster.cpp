#include "FortniteGame/Public/Player/FortTeamRoster.h"

#include <algorithm>

void FFortTeamRoster::Initialize(int32 InTeamSize, int32 InTeamCount, bool bInUseGameSessions, bool bInUseNativeSoloTeams)
{
    TeamSize = std::max(InTeamSize, 1);
    TeamCount = std::max(InTeamCount, 1);
    bUseGameSessions = bInUseGameSessions;
    bUseNativeSoloTeams = bInUseNativeSoloTeams;
    Reset();
}

void FFortTeamRoster::Reset()
{
    ControllerToTeam.clear();
    TeamToControllers.clear();
    EliminatedControllers.clear();
}

void FFortTeamRoster::SetFirstTeamIndex(int32 InFirstTeamIndex)
{
    FirstPlayerTeamIndex = InFirstTeamIndex;
}

int32 FFortTeamRoster::GetFirstTeamIndex() const
{
    return FirstPlayerTeamIndex;
}

int32 FFortTeamRoster::FindTeamWithSpace() const
{
    for (int32 Team = FirstPlayerTeamIndex; Team < FirstPlayerTeamIndex + TeamCount; ++Team)
    {
        const auto Existing = TeamToControllers.find(Team);
        if (Existing == TeamToControllers.end() || static_cast<int32>(Existing->second.size()) < TeamSize)
        {
            return Team;
        }
    }

    return InvalidIndex;
}

int32 FFortTeamRoster::AssignPlayer(const AFortPlayerControllerAthena& Controller, const AFortGameModeAthena& GameMode)
{
    if (!Controller)
    {
        return InvalidIndex;
    }

    const FRemoteAddress Key = Controller.GetAddress();

    const auto Existing = ControllerToTeam.find(Key);
    if (Existing != ControllerToTeam.end())
    {
        return Existing->second;
    }

    AFortPlayerStateAthena ExistingState = Controller.GetPlayerState();
    const int32 NativeTeam = ExistingState ? ExistingState.GetTeamIndex() : InvalidIndex;

    if (bUseGameSessions && !bUseNativeSoloTeams && NativeTeam >= FirstPlayerTeamIndex)
    {
        ControllerToTeam[Key] = NativeTeam;
        TeamToControllers[NativeTeam].push_back(Key);
        EliminatedControllers[Key] = false;

        UE_LOG_DISPLAY("Teams", "Keeping the game session team " + std::to_string(NativeTeam));
        return NativeTeam;
    }

    int32 Team = InvalidIndex;
    if (bUseNativeSoloTeams)
    {
        if (!ExistingState) return InvalidIndex;

        // Solo players already have individual teams from PickTeam. Swapping them to
        // plan order can fail while guests arrive, leaving the native team actors shared.
        const bool bNativeTeamAvailable = NativeTeam >= FirstPlayerTeamIndex && NativeTeam < FirstPlayerTeamIndex + TeamCount &&
            GetTeamMemberCount(NativeTeam) == 0;
        Team = bNativeTeamAvailable ? NativeTeam : FindTeamWithSpace();
    }
    else
    {
        Team = FindTeamWithSpace();
        if (ExistingState)
        {
            if (const auto Planned = PlannedTeams.find(ExistingState.GetAccountId()); Planned != PlannedTeams.end())
                Team = FirstPlayerTeamIndex + Planned->second;
        }
    }
    if (Team == InvalidIndex)
    {
        UE_LOG_WARNING("Teams", "No team slot remains for the joining player");
        return InvalidIndex;
    }

    if (bUseNativeSoloTeams)
    {
        if (NativeTeam != Team && (!GameMode.ChangeTeam(Controller, static_cast<uint8>(Team)) || ExistingState.GetTeamIndex() != Team))
        {
            UE_LOG_WARNING("Teams", "Waiting for the game mode to seat the Solo player on team " + std::to_string(Team));
            return InvalidIndex;
        }
        if (ExistingState.GetObject().GetProperty<uint8>("SquadId", 255) != Team)
        {
            ExistingState.SetSquadId(static_cast<uint8>(Team));
            ExistingState.ForceNetUpdate();
        }
    }
    else if (ExistingState)
    {
        // PickTeam seated the controller alone. A duo guest whose TeamIndex alone moved
        // kept the picked team's actors: its host's team never listed it, so neither
        // map placed the other. The game mode returns false when it is already there.
        GameMode.ChangeTeam(Controller, static_cast<uint8>(Team));
        if (ExistingState.GetTeamIndex() != Team)
        {
            UE_LOG_WARNING("Teams", "The game mode could not seat the player on team " + std::to_string(Team) + "; only its team index moves");
        }
        ExistingState.SetTeamIndex(Team, !bUseGameSessions);
    }

    ControllerToTeam[Key] = Team;
    TeamToControllers[Team].push_back(Key);
    EliminatedControllers[Key] = false;

    UE_LOG_DISPLAY("Teams", "Assigned player to team " + std::to_string(Team));
    return Team;
}

void FFortTeamRoster::RemovePlayer(const AFortPlayerControllerAthena& Controller)
{
    if (!Controller)
    {
        return;
    }

    const FRemoteAddress Key = Controller.GetAddress();

    const auto Existing = ControllerToTeam.find(Key);
    if (Existing == ControllerToTeam.end())
    {
        return;
    }

    std::vector<FRemoteAddress>& Members = TeamToControllers[Existing->second];
    Members.erase(std::remove(Members.begin(), Members.end(), Key), Members.end());

    ControllerToTeam.erase(Existing);
    EliminatedControllers.erase(Key);
}

int32 FFortTeamRoster::GetTeamOf(const AFortPlayerControllerAthena& Controller) const
{
    if (!Controller)
    {
        return InvalidIndex;
    }

    const auto Existing = ControllerToTeam.find(Controller.GetAddress());
    return Existing != ControllerToTeam.end() ? Existing->second : InvalidIndex;
}

int32 FFortTeamRoster::GetTeamMemberCount(int32 TeamIndex) const
{
    const auto Existing = TeamToControllers.find(TeamIndex);
    return Existing != TeamToControllers.end() ? static_cast<int32>(Existing->second.size()) : 0;
}

std::vector<FRemoteAddress> FFortTeamRoster::GetTeamMembers(int32 TeamIndex) const
{
    const auto Existing = TeamToControllers.find(TeamIndex);
    return Existing != TeamToControllers.end() ? Existing->second : std::vector<FRemoteAddress>();
}

int32 FFortTeamRoster::GetAssignedPlayerCount() const
{
    return static_cast<int32>(ControllerToTeam.size());
}

void FFortTeamRoster::SetPlayerEliminated(const AFortPlayerControllerAthena& Controller, bool bEliminated)
{
    if (!Controller)
    {
        return;
    }

    EliminatedControllers[Controller.GetAddress()] = bEliminated;
}

bool FFortTeamRoster::IsTeamEliminated(int32 TeamIndex) const
{
    const std::vector<FRemoteAddress> Members = GetTeamMembers(TeamIndex);
    if (Members.empty())
    {
        return true;
    }

    for (const FRemoteAddress Member : Members)
    {
        const auto Eliminated = EliminatedControllers.find(Member);
        if (Eliminated == EliminatedControllers.end() || !Eliminated->second)
        {
            return false;
        }
    }

    return true;
}

int32 FFortTeamRoster::GetAliveTeamCount() const
{
    int32 Alive = 0;

    for (const auto& Entry : TeamToControllers)
    {
        if (!Entry.second.empty() && !IsTeamEliminated(Entry.first))
        {
            ++Alive;
        }
    }

    return Alive;
}

int32 FFortTeamRoster::GetLastStandingTeam() const
{
    int32 LastTeam = InvalidIndex;
    int32 Alive = 0;

    for (const auto& Entry : TeamToControllers)
    {
        if (!Entry.second.empty() && !IsTeamEliminated(Entry.first))
        {
            LastTeam = Entry.first;
            ++Alive;
        }
    }

    return Alive == 1 ? LastTeam : InvalidIndex;
}

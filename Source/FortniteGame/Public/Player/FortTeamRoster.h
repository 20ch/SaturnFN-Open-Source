#pragma once

#include "FortniteGame/Public/Athena/FortGameModeAthena.h"
#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"

#include <map>
#include <string>

// Where a team's next player spawns once a teammate stands at TeammateStart:
// beside it, two capsule widths apart, so a duo or squad starts the warmup
// together. The first four ring the start; later ones form a wider ring.
inline FVector SpawnBesideTeammate(const FVector& TeammateStart, int32 TeammatesPlaced)
{
    constexpr float Spacing = 130.0f;
    constexpr float Directions[4][2] = {{1.0f, 0.0f}, {-1.0f, 0.0f}, {0.0f, 1.0f}, {0.0f, -1.0f}};
    const int32 Index = TeammatesPlaced < 0 ? 0 : TeammatesPlaced;
    const float Distance = Spacing * static_cast<float>(1 + Index / 4);
    const auto& Direction = Directions[Index % 4];
    return FVector(TeammateStart.X + Direction[0] * Distance, TeammateStart.Y + Direction[1] * Distance, TeammateStart.Z);
}

class FFortTeamRoster
{
public:
    void Initialize(int32 InTeamSize, int32 InTeamCount, bool bInUseGameSessions, bool bInUseNativeSoloTeams);

    void Reset();

    // Seats the controller on a team with room, through the game mode so that its
    // team actors (PlayerTeam, PlayerTeamPrivate) follow its team index.
    int32 AssignPlayer(const AFortPlayerControllerAthena& Controller, const AFortGameModeAthena& GameMode);

    void RemovePlayer(const AFortPlayerControllerAthena& Controller);

    int32 GetTeamOf(const AFortPlayerControllerAthena& Controller) const;

    int32 GetTeamMemberCount(int32 TeamIndex) const;

    int32 GetAliveTeamCount() const;

    int32 GetAssignedPlayerCount() const;

    std::vector<FRemoteAddress> GetTeamMembers(int32 TeamIndex) const;

    void SetPlayerEliminated(const AFortPlayerControllerAthena& Controller, bool bEliminated);

    bool IsTeamEliminated(int32 TeamIndex) const;

    int32 GetLastStandingTeam() const;

    // LateGame Arena: the VPS's teams, by account, instead of the first team with room.
    void SetPlannedTeams(const std::map<std::string, int32>& InPlannedTeams) { PlannedTeams = InPlannedTeams; }

    // The playlist's first PvP team; the game rejects lower teams as non-PvP.
    void SetFirstTeamIndex(int32 InFirstTeamIndex);

    int32 GetFirstTeamIndex() const;

private:
    int32 FindTeamWithSpace() const;

    int32 FirstPlayerTeamIndex = 3;

    int32 TeamSize = 1;
    int32 TeamCount = 100;
    bool bUseGameSessions = false;
    bool bUseNativeSoloTeams = false;

    std::map<std::string, int32> PlannedTeams;
    std::map<FRemoteAddress, int32> ControllerToTeam;
    std::map<int32, std::vector<FRemoteAddress>> TeamToControllers;
    std::map<FRemoteAddress, bool> EliminatedControllers;
};

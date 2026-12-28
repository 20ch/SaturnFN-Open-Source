#pragma once

#include "Runtime/Core/Public/CoreTypes.h"
#include <map>
#include <vector>

// Only eliminated players request a target, so no live candidate is the spectator.
// Share the first live state per team for this refresh only, in roster order.
template<class TState>
class TFortSpectatorTargets
{
public:
    template<class TScan, class TFinisher>
    TState Select(int32 Team, TScan Scan, TFinisher Finisher, TState Current = {})
    {
        if (!bScanned)
        {
            Scan([this](int32 CandidateTeam, const TState& State) {
                if (!State) return;
                Survivors.emplace_back(CandidateTeam, State);
                Teammates.try_emplace(CandidateTeam, State);
                if (!First) First = State;
            });
            bScanned = true;
        }
        const auto Teammate = Teammates.find(Team);
        if (Current)
        {
            for (const auto& [CandidateTeam, State] : Survivors)
                if (State == Current && (CandidateTeam == Team || Teammate == Teammates.end()))
                    return State;
        }
        if (Teammate != Teammates.end()) return Teammate->second;
        if (const auto Killer = Finisher()) return Killer;
        return First;
    }

private:
    bool bScanned = false;
    TState First{};
    std::map<int32, TState> Teammates;
    std::vector<std::pair<int32, TState>> Survivors;
};

// Mac CL 14190742. AFortPlayerStateAthena::ReplicateSubobjects (0x29d0970)
// checks the viewer in the target's Spectators.SpectatorArray before sending
// the ability system and its HealthSet. CurrentHealth on PlayerState is owner-only.
namespace FortSpectating
{
constexpr uint32 SpectatorArrayOffset = 0x108;
struct FZoneItem
{
    uint8 SerializerItem[0x10];
    FRemoteAddress PlayerState;
};
static_assert(sizeof(FZoneItem) == 0x18);

template<class TMemory, class TArray>
bool ContainsViewer(const TMemory& Memory, const TArray& Array, FRemoteAddress Viewer)
{
    FZoneItem Items[128]; // Up to 100 players, including the spectator's own entry.
    if (!Viewer || !Array.Data || Array.ArrayNum <= 0 || Array.ArrayNum > Array.ArrayMax ||
        Array.ArrayNum > 128 || !Memory.ReadRaw(Array.Data, Items, Array.ArrayNum * sizeof(FZoneItem))) return false;
    for (int32 Index = 0; Index < Array.ArrayNum; ++Index)
        if (Items[Index].PlayerState == Viewer) return true;
    return false;
}
}

// ClientGotoState is a reliable RPC for guests. Their local state changes on
// their own Mac; the host's copy of StateName need not become Spectating.
inline bool DidEnterSpectating(bool bRemote, bool bPrepared, bool bServerSpectating)
{
    return bPrepared && (bRemote || bServerSpectating);
}

class FFortSpectatorRefresh
{
public:
    static constexpr uint64 RefreshIntervalMilliseconds = 1000;
    static constexpr uint64 WarningIntervalMilliseconds = 10000;

    bool IsDue(uint64 Now, uint64 RosterRevision) const
    {
        return Now >= NextRefresh || RosterRevision != LastRosterRevision;
    }

    bool NeedsApply(uint64 Target, bool bRemote, bool bServerSpectating, bool bNativeSwitch = false) const
    {
        return !bApplied || (Target != LastTarget && !bNativeSwitch) || (!bRemote && !bServerSpectating);
    }

    void Record(uint64 Now, uint64 RosterRevision, uint64 Target, bool bSucceeded)
    {
        NextRefresh = Now + RefreshIntervalMilliseconds;
        LastRosterRevision = RosterRevision;
        LastTarget = Target;
        bApplied = bSucceeded;
    }

    bool ShouldWarn(uint64 Now)
    {
        if (bWarned && Now < NextWarning) return false;
        bWarned = true;
        NextWarning = Now + WarningIntervalMilliseconds;
        return true;
    }

private:
    uint64 NextRefresh = 0, NextWarning = 0;
    uint64 LastRosterRevision = 0, LastTarget = 0;
    bool bApplied = false, bWarned = false;
};

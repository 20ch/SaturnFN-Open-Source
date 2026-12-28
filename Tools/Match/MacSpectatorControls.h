#pragma once
#include <algorithm>
#include <vector>

namespace SaturnSpectator {
// Place is assigned after the last teammate dies. A knocked or rebootable
// player must not be able to scout the other teams.
inline bool CanChoose(int Place, bool Spectating, bool HasPawn) {
    return Place >= 2 && Spectating && !HasPawn;
}

template<class T>
T Cycle(const std::vector<T>& Players, T Current, int Direction) {
    if (Players.empty() || (Direction != 1 && Direction != -1)) return {};
    auto It = std::find(Players.begin(), Players.end(), Current);
    if (It == Players.end()) return Direction > 0 ? Players.front() : Players.back();
    if (Players.size() == 1) return {};
    if (Direction > 0) return ++It == Players.end() ? Players.front() : *It;
    return It == Players.begin() ? Players.back() : *--It;
}
}

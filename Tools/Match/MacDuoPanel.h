#pragma once
#include <cstdint>

namespace SaturnDuo {
struct Member {
    void* State = nullptr;
    uint8_t Team = 0, Squad = 0;
    int32_t Level = 0;

    bool Matches(const Member& Other) const {
        return State && Other.State && State != Other.State && Team >= 3 && Team != 255 &&
            Squad != 255 && Team == Other.Team && Squad == Other.Squad;
    }
    bool Same(const Member& Other) const {
        return State == Other.State && Team == Other.Team && Squad == Other.Squad && Level == Other.Level;
    }
};

struct Display {
    void* Panel = nullptr;
    Member Self, Mate;
    bool NeedsRefresh(const Display& Last) const {
        return Panel && Self.State && (Panel != Last.Panel || !Self.Same(Last.Self) || !Mate.Same(Last.Mate));
    }
};
}

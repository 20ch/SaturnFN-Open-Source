#pragma once

#include "FortniteGame/Public/Inventory/FortInventory.h"
#include <cstring>

namespace FortDuoMarkers
{
constexpr int32 Size = 0x100, Id = 0xc, Type = 0x20, IncludeSquad = 0x88;
constexpr int32 Limit = 16;

inline bool SameTeam(int32 Team, int32 Other)
{
    return Team >= 3 && Team < 255 && Team == Other;
}

// Only server-built markers with empty custom display info enter this stream.
// A new location supersedes the previous one, even if its cancel arrives late.
template<class Grow>
bool Update(const FRemoteMemory& Memory, FRemoteAddress List, FRemoteAddress Key,
    uint64 MarkerId, const uint8* Incoming, Grow Resize)
{
    if (!List || !Key) return false;
    FScriptArrayView Array{};
    if (!Memory.ReadRaw(List, &Array, sizeof(Array)) || Array.ArrayNum < 0 ||
        Array.ArrayNum > Limit || Array.ArrayMax < Array.ArrayNum || (Array.ArrayMax && !Array.Data)) return false;
    int32 Slot = Array.ArrayNum;
    uint8 Entry[Size]{};
    for (int32 i = 0; i < Array.ArrayNum; ++i)
    {
        if (!Memory.ReadRaw(Array.Data + i * Size, Entry, Size)) return false;
        uint64 Existing;
        std::memcpy(&Existing, Entry + Id, sizeof(Existing));
        if (Existing == MarkerId || (Incoming && Incoming[Type] == 1 && Entry[Type] == 1 &&
            static_cast<uint32>(Existing) == static_cast<uint32>(MarkerId)))
        {
            Slot = i;
            break;
        }
    }
    if (!Incoming)
    {
        if (Slot == Array.ArrayNum) return true;
        --Array.ArrayNum;
        if (Slot != Array.ArrayNum && (!Memory.ReadRaw(Array.Data + Array.ArrayNum * Size, Entry, Size) ||
            !Memory.WriteRaw(Array.Data + Slot * Size, Entry, Size))) return false;
    }
    else
    {
        if (Slot == Limit) return false;
        if (Slot == Array.ArrayMax)
        {
            const int32 Capacity = std::min(Limit, Slot + 4);
            const auto Data = Resize(Array.Data, Capacity * Size);
            if (!Data) return false;
            Array.Data = Data;
            Array.ArrayMax = Capacity;
            if (!Memory.Write(List, Array)) return false;
        }
        std::memcpy(Entry, Incoming, Size);
        std::memset(Entry, 0xff, Id); // new fast-array identity, including replacements
        Entry[IncludeSquad] = 1;
        if (!Memory.WriteRaw(Array.Data + Slot * Size, Entry, Size)) return false;
        if (Slot == Array.ArrayNum) ++Array.ArrayNum;
    }
    return Memory.Write(List, Array) && MarkFastArrayDirty(Memory, Key);
}
}

#pragma once

#include "MacMapWidget.h"
#include <cstdint>

namespace FortMacReplication
{
// Verified UNetDriver / UReplicationGraph layout in Mac CL 14190742.
constexpr uintptr_t TickFlushRVA = 0x6c71790;             // UNetDriver::TickFlush
constexpr uintptr_t ServerReplicateActorsRVA = 0x1a1cc10; // UReplicationGraph::ServerReplicateActors
constexpr unsigned TickFlushSlot = 97, IsServerSlot = 111, ServerReplicateActorsSlot = 94;
constexpr uintptr_t ClientConnectionCountOffset = 0x98;   // ClientConnections.Num()
constexpr uintptr_t NetDriverNameOffset = 0x190;
constexpr uintptr_t ReplicationDriverOffset = 0x6e8;

// AFortPlayerControllerAthena overrides this server RPC with an empty body.
// Its inherited exec still validates the client's pawn before calling slot 277.
constexpr uintptr_t AthenaControllerVTableRVA = 0xab72438;
constexpr unsigned AcknowledgePossessionSlot = 277;
constexpr uintptr_t AthenaAcknowledgePossessionRVA = 0x22c8340;
constexpr uintptr_t PlayerAcknowledgePossessionRVA = 0x6de4670;

inline bool RouteAcknowledgePossession(void** Table, uintptr_t Base)
{
    void* Implementation = reinterpret_cast<void*>(Base + PlayerAcknowledgePossessionRVA);
    if (Table[AcknowledgePossessionSlot] == Implementation) return true;
    if (Table[AcknowledgePossessionSlot] != reinterpret_cast<void*>(Base + AthenaAcknowledgePossessionRVA)) return false;
    Table[AcknowledgePossessionSlot] = Implementation;
    return true;
}

template<class T> T Virtual(void* Object, unsigned Slot)
{
    return reinterpret_cast<T>(FortMacMap::Field<void**>(Object, 0)[Slot]);
}

// The replication graph a server build runs at the start of this driver's flush
// (TickFlush's WITH_SERVER_CODE block), or null: only the match's own game
// driver, while it is the server and has at least one guest connected.
inline void* GraphToReplicate(void* Driver, uint64_t GameNetDriverName)
{
    if (FortMacMap::Field<uint64_t>(Driver, NetDriverNameOffset) != GameNetDriverName) return nullptr;
    if (FortMacMap::Field<int32_t>(Driver, ClientConnectionCountOffset) <= 0) return nullptr;
    if (!Virtual<bool(*)(void*)>(Driver, IsServerSlot)(Driver)) return nullptr;
    return FortMacMap::Field<void*>(Driver, ReplicationDriverOffset);
}

// Points the driver class's TickFlush at Replacement, once the flush and the graph's
// ServerReplicateActors are the verified functions. The vtable lives in __DATA and
// is shared by every driver of that class, so later matches keep the route.
inline bool RouteTickFlush(void* Driver, uintptr_t Base, void* Replacement)
{
    void** Table = FortMacMap::Field<void**>(Driver, 0);
    if (Table[TickFlushSlot] == Replacement) return true;
    void* Graph = FortMacMap::Field<void*>(Driver, ReplicationDriverOffset);
    if (!Graph || Table[TickFlushSlot] != reinterpret_cast<void*>(Base + TickFlushRVA) ||
        FortMacMap::Field<void**>(Graph, 0)[ServerReplicateActorsSlot] != reinterpret_cast<void*>(Base + ServerReplicateActorsRVA))
        return false;
    Table[TickFlushSlot] = Replacement;
    return true;
}
}

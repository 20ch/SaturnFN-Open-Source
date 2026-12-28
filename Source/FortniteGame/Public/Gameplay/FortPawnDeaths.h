#pragma once

#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

#include <unordered_map>

class FFortLoot;

// Native server code tears a dead pawn off (bTearOff), and only a remote client
// then plays the death in AActor::TornOff: death animation, dissolve and a short
// lifespan. The listen host's own copy stood frozen until its 10 s lifespan ran
// out. The server's inventory drop on death is compiled out on this client too.
// Both halves are played here for players, player bots, guards and bosses.
class FFortPawnDeaths
{
public:
    void Reset();

    // In dedicated LateGame all combatants are already visited by RefreshPlayerPawns.
    bool NeedsDiscovery(uint64 Now) const { return Now >= NextDiscoveryTimestamp; }
    void Watch(const FObjectHandle& Pawn);
    void Tick(FEngineRuntime& Engine, FFortLoot& Loot, uint64 Now, bool bRosterVisited);

private:
    struct FWatchedPawn
    {
        FWeakObjectPtrView Pawn;
        // A dying pawn is already unpossessed: keep the controller holding its items.
        FWeakObjectPtrView Controller;
        bool bHandled = false;
    };

    // Tosses what the victim carried, the way the server's death drop would.
    int32 DropInventory(FEngineRuntime& Engine, FFortLoot& Loot, const FObjectHandle& Pawn, const FObjectHandle& Controller) const;

    std::unordered_map<FRemoteAddress, FWatchedPawn> Pawns;
    FPropertyInfo DyingField;
    uint64 NextDiscoveryTimestamp = 0;
};

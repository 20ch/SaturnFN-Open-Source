#pragma once

#include "FortniteGame/Public/Gameplay/FortAbilitySet.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"
#include "FortniteGame/Public/Player/FortPlayerCosmetics.h"
#include "Runtime/Core/Public/Math/RandomStream.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

#include <map>

struct FPlayerBootstrapSettings
{
    float StartingHealth = 100.0f;
    float StartingShield = 0.0f;
    float MaxHealth = 100.0f;
    float MaxShield = 100.0f;
    int32 BackpackSize = 5;
    bool bHealthRegenEnabled = false;
    std::vector<std::string> StartingLoadout;
    // The host's own locker, from its command line. Bots wear a copy with their own pickaxe.
    FPlayerCosmetics Cosmetics;
    // Every SaturnFN participant's own locker by account ID, the host's included.
    std::map<std::string, FPlayerCosmetics> PlayerCosmetics;
    // Asset paths per FortAthenaLoadout member that player bots pick a random combo from.
    std::map<std::string, std::vector<std::string>> BotCosmeticPaths;
};

class FFortPlayerBootstrap
{
public:
    bool ApplyGameplayAbilities(const AFortPlayerPawnAthena& Pawn) const;
    void Initialize(FEngineRuntime& InEngineRuntime, const FPlayerBootstrapSettings& InSettings);

    bool SpawnAndPossess(const AFortPlayerControllerAthena& Controller, const FVector& SpawnLocation) const;

    // A pawn that starts skydiving, as after a jump from the battle bus.
    bool SpawnSkydiving(const AFortPlayerControllerAthena& Controller, const FVector& SpawnLocation) const;

    // The locker this player wears: its account's own, or this bootstrap's for bots and developer sessions.
    const FPlayerCosmetics& CosmeticsFor(const AFortPlayerControllerAthena& Controller) const;

    bool ApplyCosmetics(const AFortPlayerControllerAthena& Controller) const;

    static bool ApplyNPCCharacter(const FObjectHandle& Pawn, const FObjectHandle& Character, const FObjectHandle& Backpack = {});

    bool ApplyStartingLoadout(const AFortPlayerControllerAthena& Controller, bool bEquipPickaxe = true) const;
    bool EquipStartingPickaxe(const AFortPlayerControllerAthena& Controller) const;

    bool PrepareWarmupIsland() const;
    bool ResetForAircraft(const AFortPlayerControllerAthena& Controller, bool bKeepPermanentItems = false) const;

    // bFoundStart is false when no player start exists and the fallback location is used.
    FVector ChooseWarmupSpawnLocation(bool* bFoundStart = nullptr) const;

    FVector ChooseSpawnLocation(const AFortPlayerControllerAthena& Controller, bool* bFoundStart = nullptr) const;

    void SetSettings(const FPlayerBootstrapSettings& InSettings);

    const FPlayerBootstrapSettings& GetSettings() const;

    FObjectHandle GetPlayerPawnClass() const;

private:
    FEngineRuntime* EngineRuntime = nullptr;
    FFortAbilityGrantor AbilityGrantor;
    FPlayerBootstrapSettings Settings;
    mutable FRandomStream RandomStream;
    mutable FWeakObjectPtrView WarmupWorld;
    mutable bool bWarmupIslandRequested = false;
};

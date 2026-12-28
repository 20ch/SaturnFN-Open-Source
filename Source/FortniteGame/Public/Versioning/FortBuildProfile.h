#pragma once

#include "FortniteGame/Public/Gameplay/FortAthenaTypes.h"

struct FFortAIDefinition
{
    std::string DisplayName;
    std::vector<std::string> Loadout;
    float Health = 100.0f;
    float Shield = 0.0f;
    FVector SpawnLocation = FVector();
    bool bIsBoss = false;

    bool HasExplicitSpawnLocation() const;
};

struct FAIProfile
{
    std::string BotPawnClassPath;
    std::string BotControllerClassPath;
    std::string AIDirectorClassPath;
    std::string ServerBotManagerClassPath;
    std::string BotMutatorClassPath;
    std::vector<std::string> BotLoadout;
    std::vector<FFortAIDefinition> Bosses;

    bool IsSupported() const;
};

struct FObjectLayoutProfile
{
    int32 UObjectSize = 0x28;
    int32 UObjectClass = 0x10;
    int32 UObjectName = 0x18;
    int32 UObjectOuter = 0x20;
    int32 UFieldNext = 0x28;
    int32 UStructSuperStruct = 0x30;
    int32 UStructChildren = 0x38;
    int32 UStructPropertiesSize = 0x40;
    int32 UFunctionFlags = 0x88;
    int32 UFunctionExec = 0xB0;
    int32 UPropertyElementSize = 0x34;
    int32 UPropertyFlags = 0x38;
    int32 UPropertyOffsetInternal = 0x44;
    int32 UBoolPropertyFieldMask = 0x73;
    int32 ObjectItemStride = 0x18;
    int32 UStructChildProperties = InvalidIndex;
    int32 FFieldNext = 0x20;
    int32 FFieldName = 0x28;
    bool bChunkedObjectArray = false;
    int32 ObjectsPerChunk = 65536;

    bool UsesFieldProperties() const;
};

struct FAssetPathProfile
{
    std::string MapName;
    std::string GameModeClassPath;
    std::string PlayerPawnClassPath;
    std::string PlayerPawnFallbackClass;
    std::string WarmupPlayerStartClass;
    std::string WarmupIslandLevel;
    std::string AircraftClass;
    std::string DefaultHeadPart;
    std::string DefaultBodyPart;
    std::string DefaultPickaxe;
    std::string WoodResource;
    std::string StoneResource;
    std::string MetalResource;
    std::string ItemListStructPath;
    std::string ItemEntryStructPath;
};

// The native exec thunk of a server RPC whose implementation the client ships empty.
struct FServerFunctionExec
{
    std::string ClassName;
    std::string FunctionName;
    uint32 Exec = 0;
    int32 ImplementationVirtualIndex = InvalidIndex;
    uint32 Implementation = 0;
};

struct FEngineOffsetProfile
{
    std::string MachObjectUUID;
    uint32 ObjectArray = 0;
    uint32 StaticFindObject = 0;
    uint32 StaticLoadObject = 0;
    uint32 NameConstructor = 0;
    uint32 NameToString = 0;
    uint32 NamePool = 0;
    uint32 ProcessEvent = 0;
    uint32 MemoryRealloc = 0;
    uint32 SpawnActor = 0;
    uint32 EngineTick = 0;
    uint32 GlobalEngine = 0;
    uint32 WorldListen = 0;
    uint32 StartAircraftPhase = 0;
    uint32 AddToAlivePlayers = 0;
    uint32 GameplayAbilitySpecConstructor = 0;
    uint32 AbilitySystemGiveAbility = 0;
    uint32 AbilitySystemClearAbility = 0;
    int32 HarvestResourceVirtualIndex = InvalidIndex;
    uint32 HarvestResourceStub = 0;
    uint32 BuildingResourceCount = 0;
    uint32 SafeZoneHoldDurationStub = 0;
    uint32 SafeZoneShrinkDurationStub = 0;
    uint32 AircraftJumpImplementation = 0;
    int32 AircraftJumpVirtualIndex = InvalidIndex;
    int32 EngineTickVirtualIndex = InvalidIndex;
    int32 ProcessEventVirtualIndex = InvalidIndex;
    uint32 ReplaceBuildingActor = 0;
    int32 BuildingDeathVirtualIndex = InvalidIndex;
    uint32 BuildingSMDeath = 0;
    uint32 BuildingWallDeath = 0;
    uint32 BuildingInstantDeathCueExec = 0;
    uint32 NotifyZiplineState = 0;
    uint32 ContainerSpawnLoot = 0;
    int32 ContainerSpawnLootVirtualIndex = InvalidIndex;
    uint32 TrapSupportBuildingSpawn = 0;
    uint32 CanAffordBuilding = 0;
    int32 CanAffordBuildingVirtualIndex = InvalidIndex;
    uint32 EnterBuildMode = 0;
    int32 EnterBuildModeVirtualIndex = InvalidIndex;
    uint32 ExitBuildMode = 0;
    int32 PlayerControllerInputStack = InvalidIndex;
    int32 PlayerControllerBuildingContext = InvalidIndex;
    uint32 SetBuildingContext = 0;
    uint32 RemoveInventoryItem = 0;
    int32 RemoveInventoryItemVirtualIndex = InvalidIndex;
    uint32 InventoryOwnerRemoveInventoryItem = 0;
    int32 InventoryOwnerRemoveInventoryItemVirtualIndex = InvalidIndex;
    int32 InventoryOwnerInterfaceOffset = InvalidIndex;
    uint32 GameStateClientMapSetup = 0;
    uint32 WaterFloodSetMinimapData = 0;
    int32 LODActorDrawDistanceReset = InvalidIndex;
    uint32 ToDeathCause = 0;
    int32 PawnDeathTags = InvalidIndex;
    int32 PawnDeathInstigator = InvalidIndex;
    int32 PawnTornOffVirtualIndex = InvalidIndex;
    uint32 NotifyGameMemberAdded = 0;
    uint32 SetSpectatingTarget = 0;
    uint32 GameModeAttemptChangeTeam = 0;
    int32 GameModeAttemptChangeTeamVirtualIndex = InvalidIndex;
    // Server-side movement bookkeeping of a remote player's pawn (not reflected).
    int32 WorldTimeSeconds = InvalidIndex;
    int32 MovementServerPredictionData = InvalidIndex;
    int32 MovementLastGoodMoveAckTime = InvalidIndex;
    int32 MovementLastAdjustmentTime = InvalidIndex;
    std::vector<FServerFunctionExec> ServerFunctionExecs;
};

struct FFortBuildProfile
{
    std::string DisplayName;
    double FortniteVersion = 0.0;
    double EngineVersion = 0.0;
    int32 Changelist = 0;

    FObjectLayoutProfile ObjectLayout;
    FAssetPathProfile AssetPaths;
    FAIProfile AI;
    FEngineOffsetProfile EngineOffsets;

    std::vector<std::string> AbilitySets;
    std::vector<FSafeZonePhaseDefinition> SafeZonePhases;
    std::vector<std::string> KnownPlaylists;

    FVector FallbackSpawnLocation = FVector();
    float MapRadius = 0.0f;
    float AircraftAltitude = 0.0f;
    float SkydiveDropHeight = 0.0f;

    float AircraftFlightSeconds = 45.0f;
    float SafeZoneStartDelaySeconds = 30.0f;
    float EndOfMatchDelaySeconds = 15.0f;

    float StartingHealth = 100.0f;
    float StartingShield = 0.0f;
    float MaxHealth = 100.0f;
    float MaxShield = 100.0f;
    int32 BackpackSize = 5;

    std::string ResolvePlaylistPath(std::string_view Identifier) const;

    std::string Describe() const;
};

const FFortBuildProfile& GetActiveBuildProfile();

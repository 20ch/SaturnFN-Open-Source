#pragma once

#include "FortniteGame/Public/Athena/FortGameModeAthena.h"
#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "FortniteGame/Public/Gameplay/FortLateGamePlan.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

#include <map>
#include <optional>
#include <string>
#include <vector>

// Applies a LateGame Arena plan on the host: inventories, the drop, the storm's circles, siphon, Storm Surge and the final table.
// It never draws anything: everything comes from the plan the VPS wrote.
class FFortLateGame
{
public:
    void Initialize(FEngineRuntime& InEngine, const FortLateGame::FPlan& InPlan);
    void Reset();
    // The same match with other players, before the drop: loaded items stay loaded.
    void UpdatePlan(const FortLateGame::FPlan& InPlan);

    const FortLateGame::FPlan& GetPlan() const { return Plan; }
    int32 GetTeamOf(const std::string& AccountId) const;

    // Loads every planned item once, before the drop, so nobody's inventory waits on a disk read.
    bool PreloadItems();

    // Adds the plan's items, ammunition and materials to the inventory.
    bool GrantInventory(const AFortPlayerControllerAthena& Controller, const std::string& AccountId);
    // In the air over the plan's spawn, measured from the ground below it.
    std::optional<FVector> GetDropLocation(const FObjectHandle& WorldContext, const std::string& AccountId) const;
    void OpenGlider(const AFortPlayerControllerAthena& Controller) const;

    void StartStorm(const AFortGameModeAthena& GameMode, const AFortGameStateAthena& GameState, int32 StartingPlayers);
    void Tick(const AFortGameModeAthena& GameMode, const AFortGameStateAthena& GameState);

    // The durations native storm code asks for: the plan's, for the circle in progress.
    bool GetPlannedTiming(int32 NativePhase, float& HoldSeconds, float& ShrinkSeconds) const;

    struct FLivePlayer { AFortPlayerControllerAthena Controller; std::string AccountId; };
    void TickSurge(const std::vector<FLivePlayer>& Alive, const AFortGameStateAthena& State, bool bEnded);
    void SampleDamage(const std::vector<FLivePlayer>& Alive);

    void OnElimination(const FObjectHandle& KillerState);
    void SetPlace(const std::string& AccountId, int32 Place);
    void MarkWinners(int32 PlanTeam);
    // Places every team whose members are all gone, given who is still alive.
    void UpdatePlaces(const std::vector<FLivePlayer>& Alive);

    // The next line for the launcher: the table whenever it changed (at most every few seconds), then the final one, once.
    std::optional<std::string> TakeReport(bool bFinal);

private:
    FObjectHandle ResolveDefinition(const std::string& Path);
    void ApplyCurrentCircle(const AFortGameModeAthena& GameMode, const AFortGameStateAthena& GameState);
    void LogStorm(const AFortGameModeAthena& GameMode, const AFortGameStateAthena& GameState);

    FEngineRuntime* Engine = nullptr;
    FortLateGame::FPlan Plan;
    struct FLoadedDefinition { FObjectHandle Object; FWeakObjectPtrView Reference; };
    std::map<std::string, FLoadedDefinition> Definitions;
    std::map<std::string, FortLateGame::FScoreRow> Scoreboard;
    std::optional<std::vector<std::string>> LastPlacementRoster;
    FortLateGame::FSurgeDisplayCache SurgeHUD;
    std::vector<float> SurgeDamageValues;
    // Damage by controller. Keep a separate estimate for worlds without native damage tracking.
    std::map<FRemoteAddress, float> EstimatedDamage;
    std::map<FRemoteAddress, float> DamageDealt;
    std::map<FRemoteAddress, float> LastVitals;
    int32 CircleIndex = 0;
    int32 StartingPlayers = 0;
    float CircleHoldEnd = 0.0f, CircleShrinkEnd = 0.0f, NextSurgeTime = 0.0f;
    struct FStormCapValues { uint8 Clear, Warning, Damaging; };
    std::optional<FStormCapValues> StormCap;
    FortLateGame::ESurgeDisplay Display = FortLateGame::ESurgeDisplay::Clear;
    void BindStormCap(const FObjectHandle& State);
    void UpdateStormCap(const FObjectHandle& State, FortLateGame::ESurgeDisplay Next);
    uint64 LastStormLog = 0;
    FortLateGame::FScoreReportCadence ReportCadence;
    bool bStormStarted = false, bFirstCircleApplied = false;
};

// A guest's own view, for the VPS to compare with the host's table: what its game received by replication.
class FFortLateGameObserver
{
public:
    void Initialize(FEngineRuntime& InEngine, const FortLateGame::FPlan& InPlan);
    // The line to report when something changed since the last one.
    std::optional<std::string> Tick(const AFortGameStateAthena& GameState, const FObjectHandle& LocalController);

private:
    FEngineRuntime* Engine = nullptr;
    FortLateGame::FPlan Plan;
    std::string Inventory = "unknown", LastReport;
    uint64 LastSample = 0, InventorySeen = 0;
};

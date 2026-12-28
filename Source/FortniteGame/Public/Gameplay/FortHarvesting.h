#pragma once

#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include <algorithm>
#include <cmath>
#include <cstring>
#include <functional>
#include <map>
#include <unordered_set>

inline int32 CalculateHarvestReward(float Damage, float MaxHealth, int32 ResourcePool, int32 Consumed)
{
    if (!std::isfinite(Damage) || !std::isfinite(MaxHealth) || Damage <= 0 || MaxHealth <= 0 || ResourcePool <= 0 || Consumed < 0) return 0;
    const auto Remaining = std::max(ResourcePool - Consumed, 0);
    return std::min(Remaining, static_cast<int32>(std::ceil(std::min(Damage / MaxHealth, 1.0f) * ResourcePool)));
}

// Each actor scan holds the game thread. Keep the 1 s cadence while streaming
// adds building actors, then back off once the loaded map stops changing.
class FHarvestScanSchedule
{
public:
    static constexpr uint64 MinimumIntervalMilliseconds = 1000;
    static constexpr uint64 MaximumIntervalMilliseconds = 8000;

    bool IsDue(uint64 Now) const { return Now >= NextScan; }

    void Record(uint64 Now, bool bFoundNewActors)
    {
        Interval = bFoundNewActors ? MinimumIntervalMilliseconds : std::min(Interval * 2, MaximumIntervalMilliseconds);
        NextScan = Now + Interval;
    }

private:
    uint64 Interval = MinimumIntervalMilliseconds;
    uint64 NextScan = 0;
};

// Mac's validated native melee-damage path calls a resource award stub. Replace
// only that empty implementation; damage, weak spots and destruction stay native.
class FFortHarvesting
{
public:
    void Initialize(FEngineRuntime& InEngine) { Engine = &InEngine; }

    // Called with the controller, the resource type (wood, stone, metal) and the amount each hit granted.
    void SetResourcesGranted(std::function<void(const FObjectHandle&, int32, int32)> Callback) { OnResourcesGranted = std::move(Callback); }

    void Shutdown()
    {
        if (Engine) for (const auto& [Slot, Channel] : Hooks) Engine->GetUnrealRuntime().GetBridge().RemoveHook(Channel);
        Hooks.clear(); Pools.clear(); Schedule = {};
    }

    void RefreshHooks(const UWorld& World, bool bNewLevels = false)
    {
#if FORT_PLATFORM_MAC
        const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
        if (!Engine || (!bNewLevels && !Schedule.IsDue(Now)) || !World || !World.GetAuthorityGameMode() || World.GetObject().GetName() != "Apollo_Terrain") return;
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
        const auto& Image = Runtime.GetImage();
        const auto Stub = Image.GetBaseAddress() + Offsets.HarvestResourceStub;
        const auto Count = Image.GetBaseAddress() + Offsets.BuildingResourceCount;
        if (Image.GetBuildIdentifier() != Offsets.MachObjectUUID || Offsets.HarvestResourceVirtualIndex < 0 ||
            !Offsets.HarvestResourceStub || !Offsets.BuildingResourceCount ||
            Image.FindDeclaredFunctionStart(Stub) != Stub || Image.FindDeclaredFunctionStart(Count) != Count) return;
        bool bFoundNewActors = false;
        for (const auto Table : World.GetActorVTables(Runtime.FindClass("BuildingSMActor"))) {
            const auto Slot = Table + Offsets.HarvestResourceVirtualIndex * sizeof(FRemoteAddress);
            if (Hooks.contains(Slot) || Runtime.GetMemory().ReadPointer(Slot) != Stub) continue;
            const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
                [this](const FHookInvocation& Hit) { Award(Hit); return FHookResponse::ContinueToOriginal(); });
            if (Channel != InvalidIndex) { Hooks.emplace(Slot, Channel); bFoundNewActors = true; }
        }
        Schedule.Record(Now, bFoundNewActors);
#endif
    }

    void AwardHit(const FObjectHandle& Building, const FObjectHandle& Pawn, float Damage, bool WeakSpot = false)
    {
#if FORT_PLATFORM_MAC
        if (!Engine) return;
        const auto& Runtime = Engine->GetUnrealRuntime();
        const AFortPlayerControllerAthena Controller(Pawn.GetObjectProperty("Controller"));
        const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
        const auto Type = Building.GetProperty<uint8>("ResourceType");
        if (!Building.IsA("BuildingSMActor") || !Pawn.IsA("FortPlayerPawnAthena") ||
            (!Controller.GetObject().IsA("FortPlayerControllerAthena") && !Controller.GetObject().IsA("FortAthenaAIBotController")) || Type > 2 ||
            Building.GetBoolProperty("bPlayerPlaced") || !Building.GetBoolProperty("bAllowResourceDrop") ||
            !Weapon.GetObjectProperty("WeaponData").IsA("FortWeaponMeleeItemDefinition") || !std::isfinite(Damage) || Damage <= 0) return;
        float MaxHealth = 0;
        if (!Building.InvokeFunction("GetMaxHealth", &MaxHealth, sizeof(MaxHealth)) || MaxHealth <= 0) return;

        auto& Pool = Pools[Building.GetAddress()];
        const auto Name = Runtime.GetMemory().Read<FName>(Building.GetAddress() + Runtime.GetLayout().UObject_Name);
        if (!Pool.Initialized || std::memcmp(&Pool.Name, &Name, sizeof(Name)) != 0) {
            auto& Bridge = Runtime.GetBridge();
            Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + GetActiveBuildProfile().EngineOffsets.BuildingResourceCount, {Building.GetAddress(), 0});
            const float Count = Bridge.GetLastFloatResult();
            if (!Bridge.WasLastCallSuccessful() || !std::isfinite(Count) || Count <= 0 || Count > 10000) return;
            Pool = {Name, static_cast<int32>(Count), 0, true};
            const int32 Maximum = Building.GetProperty<int32>("MaxResourcesToSpawn");
            if (Maximum >= 0) Pool.Total = std::min(Pool.Total, Maximum);
        }
        const int32 Count = CalculateHarvestReward(Damage, MaxHealth, Pool.Total, Pool.Consumed);
        if (Count <= 0) return;
        const FFortInventory Inventory(Controller);
        int32 AddedCount = 0;
        if (!Inventory.AddResource(static_cast<EFortResourceType>(Type), Count, &AddedCount)) return;
        Pool.Consumed += Count;
        if (OnResourcesGranted && AddedCount > 0) OnResourcesGranted(Controller.GetObject(), Type, AddedCount);
        struct {
            FRemoteAddress Building; uint8 Type; uint8 Padding[3]; int32 Count;
            uint8 Destroyed; uint8 WeakSpot; uint8 Tail[6];
        } Report{Building.GetAddress(), Type, {}, AddedCount, static_cast<uint8>(Building.GetBoolProperty("bDestroyed")), static_cast<uint8>(WeakSpot), {}};
        if (Controller.GetObject().IsA("FortPlayerControllerAthena"))
            Controller.GetObject().InvokeFunction("ClientReportDamagedResourceBuilding", &Report, sizeof(Report));
        UE_LOG_DISPLAY("Harvesting", "Granted " + std::to_string(AddedCount) + " resource type " + std::to_string(Type));
#endif
    }

private:
    struct FResourcePool { FName Name; int32 Total = 0; int32 Consumed = 0; bool Initialized = false; };
    std::function<void(const FObjectHandle&, int32, int32)> OnResourcesGranted;
    void Award(const FHookInvocation& Hit)
    {
        const auto& Runtime = Engine->GetUnrealRuntime();
        AwardHit(Runtime.MakeHandle(Hit.IntegerArguments[0]), Runtime.MakeHandle(Hit.IntegerArguments[1]), Hit.GetFloatArgument(0), Hit.IntegerArguments[2] != 0);
    }

    FEngineRuntime* Engine = nullptr;
    std::map<FRemoteAddress, int32> Hooks;
    std::map<FRemoteAddress, FResourcePool> Pools;
    FHarvestScanSchedule Schedule;
};

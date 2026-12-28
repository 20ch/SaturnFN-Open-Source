#include "Runtime/Core/Public/CoreMinimal.h"
#include "Runtime/RemoteProcess/Public/RemoteAllocation.h"
#include "Runtime/RemoteProcess/Public/RemoteDetour.h"
#include "Runtime/RemoteProcess/Public/RemoteMemory.h"
#include "Runtime/RemoteProcess/Public/X64Emitter.h"
#include <functional>
#include "Runtime/RemoteProcess/Public/ModuleImage.h"
#include "Runtime/RemoteProcess/Public/SignatureScanner.h"
#include "Runtime/RemoteProcess/Public/InstructionDecoder.h"
// Exercise the emitted bridge directly, without detouring or suspending this test process.
#define private public
#include "Runtime/RemoteProcess/Public/GameThreadBridge.h"
#include "Runtime/CoreUObject/Public/UObject/UnrealRuntime.h"
#undef private
#include <cassert>
#include <cstring>
#include <cstdio>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "FortniteGame/Public/Gameplay/FortBuildMode.h"
#include "FortniteGame/Public/Gameplay/FortBuildingGrid.h"
#include "FortniteGame/Public/Gameplay/FortArena.h"
#include "FortniteGame/Public/Gameplay/FortSoloBotMaterials.h"
#include "FortniteGame/Public/Gameplay/FortBattleRoyalePlan.h"
#include "FortniteGame/Public/Gameplay/FortLateGamePlan.h"
#include "Server/Public/Configuration.h"
#include "Server/Public/ServerSettings.h"
#include "FortniteGame/Public/Gameplay/FortGarbageCollection.h"
#include "FortniteGame/Public/Gameplay/FortSessionAdmission.h"
#include "FortniteGame/Public/Gameplay/FortHarvesting.h"
#include "FortniteGame/Public/Gameplay/FortMapRendering.h"
#include "../Tools/Match/MacMapWidget.h"
#include "../Tools/Match/MacFoundationState.h"
#include "../Tools/Match/MacServerReplication.h"
#include "../Tools/Match/MacAbilityActivation.h"
#include "../Tools/Match/MacDamageNumbers.h"
#include "../Tools/Match/MacProjectileHits.h"
#include "../Tools/Match/MacGroupEmote.h"
#include "../Tools/Match/MacTeamMap.h"
#include "../Tools/Match/MacJoinGuard.h"
#include "../Tools/Match/MacWeaponTrace.h"
#include "FortniteGame/Public/Gameplay/FortGuestSmoothing.h"
#include "FortniteGame/Public/Gameplay/FortHitCollision.h"
#include "FortniteGame/Public/Gameplay/FortWeaponVisuals.h"
#include "FortniteGame/Public/Gameplay/FortLootSelection.h"
#include "FortniteGame/Public/Gameplay/FortChugSplash.h"
#include "FortniteGame/Public/Gameplay/FortPickupRules.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Inventory/FortInventoryEntries.h"
#include "FortniteGame/Public/AI/FortAIInventoryRules.h"
#include "FortniteGame/Public/Gameplay/FortSafeZoneTiming.h"
#include "FortniteGame/Public/Player/FortPlayerLifecycle.h"
#include "Runtime/Engine/Public/Engine/MacLobbyURL.h"
#include "FortniteGame/Public/AI/FortAIWorldQuery.h"
#include "FortniteGame/Public/AI/FortAICombatRules.h"
#include "FortniteGame/Public/AI/FortAIPlayerRules.h"
#include "FortniteGame/Public/AI/FortAILocalNavigation.h"
#include "FortniteGame/Public/AI/FortAIWorkSlice.h"
#include "FortniteGame/Public/AI/FortAISpatialGrid.h"
#include "FortniteGame/Public/Gameplay/FortAntiCheatRules.h"
#include "FortniteGame/Public/Gameplay/FortLagCompensationRules.h"
#include "FortniteGame/Public/Player/FortPlayerCosmetics.h"
#include "FortniteGame/Public/Gameplay/FortLootSharks.h"
#include "FortniteGame/Public/Gameplay/FortQuests.h"
#include "FortniteGame/Public/Player/FortTeamRoster.h"
#include "FortniteGame/Public/Gameplay/FortDuoMarkers.h"
#include "FortniteGame/Public/Athena/FortGameMembers.h"
#include <atomic>
#include <cstdlib>
#include <limits>
#include <set>
#include <sstream>
#include <thread>
#include <random>

static void TestInventoryBulkRead()
{
    using namespace FortInventory;
    // Deliberately unaligned reflected fields: the reader must not assume a Windows struct layout.
    const FEntryLayout Layout{112, 2, 7, 32, 99};
    struct FMemory
    {
        std::vector<uint8> Data;
        mutable size_t Reads = 0;
        bool bReadable = true;
        FRemoteAddress Address() const { return reinterpret_cast<FRemoteAddress>(Data.data()); }
        bool ReadRaw(FRemoteAddress Address, void* Destination, size_t Size) const
        {
            ++Reads;
            if (!bReadable || Address != this->Address() || Size > Data.size()) return false;
            std::memcpy(Destination, Data.data(), Size);
            return true;
        }
    } Memory{std::vector<uint8>(3 * Layout.EntryStride)};
    const auto Put = [&](size_t Index, int32 Offset, const auto& Value) {
        std::memcpy(Memory.Data.data() + Index * Layout.EntryStride + Offset, &Value, sizeof(Value));
    };
    for (size_t Index = 0; Index < 3; ++Index)
    {
        Put(Index, Layout.EntryDefinitionOffset, FRemoteAddress(0x10000 + Index));
        Put(Index, Layout.EntryGuidOffset, FGuid{1, 2, 3, static_cast<uint32>(Index + 1)});
        Put(Index, Layout.EntryCountOffset, int32(Index * 10));
        Put(Index, Layout.EntryLoadedAmmoOffset, int32(Index + 5));
    }
    const auto Items = ReadEntries(Memory, {Memory.Address(), 3, 8}, Layout);
    assert(Items.size() == 3 && Memory.Reads == 1);
    for (size_t Index = 0; Index < Items.size(); ++Index)
    {
        assert(Items[Index].Address == Memory.Address() + Index * Layout.EntryStride);
        assert(Items[Index].Definition == 0x10000 + Index && Items[Index].Guid.D == Index + 1);
        assert(Items[Index].Count == static_cast<int32>(Index * 10) && Items[Index].LoadedAmmo == static_cast<int32>(Index + 5));
    }
    // A changed stack and a reallocated native array must be read fresh, even with the same item count.
    Put(1, Layout.EntryCountOffset, int32(99));
    auto Moved = Memory.Data;
    Memory.Data.swap(Moved);
    assert(ReadEntries(Memory, {Memory.Address(), 3, 3}, Layout)[1].Count == 99);
    assert(Items[1].Count == 10 && Items[1].Address != Memory.Address() + Layout.EntryStride);
    auto WithoutAmmo = Layout; WithoutAmmo.EntryLoadedAmmoOffset = 111;
    assert(ReadEntries(Memory, {Memory.Address(), 3, 3}, WithoutAmmo)[2].LoadedAmmo == 0);
    const auto Reads = Memory.Reads;
    for (const auto Array : {FScriptArrayView{}, FScriptArrayView{Memory.Address(), -1, 3},
        FScriptArrayView{Memory.Address(), 4, 3}, FScriptArrayView{Memory.Address(), 4097, 4097},
        FScriptArrayView{std::numeric_limits<FRemoteAddress>::max() - 4, 3, 3}})
        assert(ReadEntries(Memory, Array, Layout).empty());
    auto Bad = Layout; Bad.EntryDefinitionOffset = 110;
    assert(ReadEntries(Memory, {Memory.Address(), 3, 3}, Bad).empty());
    Bad = Layout; Bad.EntryGuidOffset = -1;
    assert(ReadEntries(Memory, {Memory.Address(), 3, 3}, Bad).empty());
    Bad = Layout; Bad.EntryStride = 4097;
    assert(ReadEntries(Memory, {Memory.Address(), 3, 3}, Bad).empty());
    assert(Memory.Reads == Reads);
    Memory.bReadable = false;
    assert(ReadEntries(Memory, {Memory.Address(), 3, 3}, Layout).empty());
}

static void TestLootSpatialGrid()
{
    FortAI::FSpatialGrid Grid;
    std::vector<FVector> Loot{{0, 0, 0}, {-4096, -4096, 0}, {-0.01f, 4096, 0}, {4096, 4096, 0},
        {6500, 0, 0}, {11000, 0, 0}, {0, 0, 1000}};
    std::mt19937 Random(1340);
    std::uniform_real_distribution<float> Coordinate(-200000, 200000), Height(-2000, 2000);
    for (size_t Index = 0; Index < 12000; ++Index) Loot.emplace_back(Coordinate(Random), Coordinate(Random), Height(Random));
    for (size_t Index = 0; Index < Loot.size(); ++Index) Grid.Insert(Loot[Index], Index);
    std::vector<size_t> Nearby;
    size_t Visited = 0;
    for (int32 Query = 0; Query < 400; ++Query)
    {
        const FVector Position = Query < 7 ? Loot[Query] : FVector(Coordinate(Random), Coordinate(Random), Height(Random));
        const float Radius = Query == 0 ? 0 : Query % 2 ? 6500 : 11000;
        Grid.Query(Position, Radius, Nearby);
        Visited += Nearby.size();
        assert(std::is_sorted(Nearby.begin(), Nearby.end()) && std::adjacent_find(Nearby.begin(), Nearby.end()) == Nearby.end());
        const auto InRange = [&](size_t Index) {
            const auto Delta = Loot[Index] - Position;
            return Delta.X * Delta.X + Delta.Y * Delta.Y <= Radius * Radius && std::fabs(Delta.Z) <= 900;
        };
        std::vector<size_t> Expected, Actual;
        for (size_t Index = 0; Index < Loot.size(); ++Index) if (InRange(Index)) Expected.push_back(Index);
        for (const size_t Index : Nearby) if (InRange(Index)) Actual.push_back(Index);
        assert(Actual == Expected); // Same candidates as the old full-map scan, including borders/negative cells.
    }
    assert(Visited < Loot.size() * 400 / 50);
    Grid.Clear();
    Grid.Query({}, 11000, Nearby); assert(Nearby.empty());
    Grid.Insert({1, -1, 0}, 42); // A pickup spawned between discovery passes appears immediately.
    Grid.Query({}, 1, Nearby); assert((Nearby == std::vector<size_t>{42}));
    Grid.Query({}, 1e9f, Nearby); assert((Nearby == std::vector<size_t>{42}));
    Grid.Query({}, -1, Nearby); assert(Nearby.empty());
    Grid.Query({}, std::numeric_limits<float>::infinity(), Nearby); assert(Nearby.empty());
    Grid.Insert({std::numeric_limits<float>::quiet_NaN(), 0, 0}, 43);
    Grid.Query({}, 11000, Nearby); assert((Nearby == std::vector<size_t>{42}));
}

static int TracerLocalControllerQueries = 0;
static bool TracerLocalControllerResult = false;
static bool TracerIsLocalController(void*)
{
    ++TracerLocalControllerQueries;
    return TracerLocalControllerResult;
}

static void TestLocalHumanTracerOwner()
{
    using namespace FortMacWeaponTrace;
    alignas(void*) uint8_t Pawn[0x260]{};
    alignas(void*) uint8_t Controller[0x298]{};
    void* Table[IsLocalControllerSlot + 1]{};
    void** TablePointer = Table;
    void* ControllerPointer = Controller;
    Table[IsLocalControllerSlot] = reinterpret_cast<void*>(&TracerIsLocalController);
    std::memcpy(Controller, &TablePointer, sizeof(TablePointer));
    TracerLocalControllerQueries = 0;
    TracerLocalControllerResult = true;
    assert(!IsLocalHumanPawn(nullptr));
    assert(!IsLocalHumanPawn(Pawn));
    std::memcpy(Pawn + PawnControllerOffset, &ControllerPointer, sizeof(ControllerPointer));
    // A server-local AI controller would answer true, but must never be queried.
    Controller[ControllerFlagsOffset] = 0xfd;
    assert(!IsLocalHumanPawn(Pawn) && TracerLocalControllerQueries == 0);
    Controller[ControllerFlagsOffset] |= PlayerControllerBit;
    TracerLocalControllerResult = false;
    assert(!IsLocalHumanPawn(Pawn) && TracerLocalControllerQueries == 1);
    TracerLocalControllerResult = true;
    assert(IsLocalHumanPawn(Pawn) && TracerLocalControllerQueries == 2);
    // Missing optional native lookup data cannot classify the owner as local.
    Table[IsLocalControllerSlot] = nullptr;
    assert(!IsLocalHumanPawn(Pawn) && TracerLocalControllerQueries == 2);
}

// Repeated camera impacts behind the barrel must never draw backwards tracers.
static void TestWeaponTracerDirection()
{
    using FTraceVector = FortMacWeaponTrace::FVector;
    using FortMacWeaponTrace::ShouldSpawnTracer;
    const FTraceVector Muzzle{-172459.0f, -177263.0f, -999.0f};
    const auto Offset = [Muzzle](FTraceVector Delta) {
        return FTraceVector{Muzzle.X + Delta.X, Muzzle.Y + Delta.Y, Muzzle.Z + Delta.Z};
    };
    // The camera sits behind the barrel: an impact between them points backward.
    assert(!ShouldSpawnTracer(Muzzle, Offset({-25, 0, 0}), {1, 0, 0}));
    assert(!ShouldSpawnTracer(Muzzle, Muzzle, {1, 0, 0}));
    assert(!ShouldSpawnTracer(Muzzle, Offset({0, 25, 0}), {1, 0, 0}));
    // Keep close forward impacts and broad native spread without redirecting either.
    assert(ShouldSpawnTracer(Muzzle, Offset({0.125f, 0, 0}), {1, 0, 0}));
    assert(ShouldSpawnTracer(Muzzle, Offset({1, 1000, -1000}), {1, 0, 0}));
    assert(ShouldSpawnTracer(Muzzle, Offset({10000, 240, -170}), {1, 0, 0}));
    // Arbitrary headings, elevation and non-unit aim vectors use the same hemisphere.
    assert(ShouldSpawnTracer(Muzzle, Offset({-600, 800, 500}), {-0.6f, 0.8f, 0.5f}));
    assert(!ShouldSpawnTracer(Muzzle, Offset({600, -800, -500}), {-0.6f, 0.8f, 0.5f}));
    assert(ShouldSpawnTracer(Muzzle, Offset({30, -50, -700}), {0, 0, -3}));
    assert(!ShouldSpawnTracer(Muzzle, Offset({30, -50, 700}), {0, 0, -3}));
    // A whole SCAR magazine, with changing yaw/elevation and occasional bad endpoints.
    for (int Shot = 0; Shot < 30; ++Shot)
    {
        const float Yaw = float(Shot) * 0.37f, Pitch = float(Shot % 9 - 4) * 0.12f;
        const FTraceVector Aim{std::cos(Yaw) * std::cos(Pitch), std::sin(Yaw) * std::cos(Pitch), std::sin(Pitch)};
        const FTraceVector Side{-Aim.Y, Aim.X, 0};
        const float Spread = float(Shot % 7 - 3) * 25.0f;
        const auto Forward = Offset({Aim.X * 10000 + Side.X * Spread, Aim.Y * 10000 + Side.Y * Spread, Aim.Z * 10000});
        const auto Backward = Offset({-Aim.X * 40, -Aim.Y * 40, -Aim.Z * 40});
        assert(ShouldSpawnTracer(Muzzle, Forward, Aim));
        assert(!ShouldSpawnTracer(Muzzle, Backward, Aim));
    }
    // Unknown/invalid geometry retains native rendering, rather than inventing an aim.
    const float NaN = std::numeric_limits<float>::quiet_NaN();
    const float Infinity = std::numeric_limits<float>::infinity();
    assert(ShouldSpawnTracer(Muzzle, Offset({-25, 0, 0}), {0, 0, 0}));
    assert(ShouldSpawnTracer(Muzzle, Offset({-25, 0, 0}), {NaN, 0, 0}));
    assert(ShouldSpawnTracer(Muzzle, Offset({-25, 0, 0}), {1, Infinity, 0}));
    assert(ShouldSpawnTracer({NaN, 0, 0}, {0, 0, 0}, {1, 0, 0}));
    assert(ShouldSpawnTracer(Muzzle, {0, 0, Infinity}, {1, 0, 0}));
    // Finite float extremes remain classifiable without overflowing the projection.
    const float Largest = std::numeric_limits<float>::max();
    assert(ShouldSpawnTracer({-Largest, 0, 0}, {Largest, 0, 0}, {Largest, 0, 0}));
    assert(!ShouldSpawnTracer({Largest, 0, 0}, {-Largest, 0, 0}, {Largest, 0, 0}));
}

// The host's anti-cheat must catch movement no physics allows, and must not punish a lag burst, a jump or a fall.
static void TestAntiCheatMovement()
{
    using namespace FortAntiCheat;
    const auto Walk = [](FMovementMonitor& Monitor, uint64& Time, FVector& Where, float SpeedCmS, int32 Samples, uint8 Mode = MoveWalking) {
        std::vector<FFinding> All;
        for (int32 Index = 0; Index < Samples; ++Index)
        {
            Time += 100; Where.X += SpeedCmS / 10;
            for (auto& Finding : Monitor.Add({Time, Where, Mode, 600.0f, 1.0f, false})) All.push_back(Finding);
        }
        return All;
    };
    {
        FMovementMonitor Honest; uint64 Time = 1000; FVector Where(0, 0, 100);
        assert(Walk(Honest, Time, Where, 600, 200).empty() && Honest.HasLastValid());
    }
    {
        // A speedhack fills every window: two suspicions, then the third window is a cheat.
        FMovementMonitor Fast; uint64 Time = 1000; FVector Where;
        const auto Found = Walk(Fast, Time, Where, 1500, 80);
        assert(Found.size() >= 3 && Found[0].Check == ECheck::Speed && !Found[0].bCheat && !Found[1].bCheat && Found[2].bCheat);
    }
    {
        // A 5 s network stall then the late moves at once: one fast window at most, never a cheat or a teleport.
        FMovementMonitor Lag; uint64 Time = 1000; FVector Where;
        Walk(Lag, Time, Where, 600, 30);
        auto Found = Walk(Lag, Time, Where, 0, 50);
        Time += 100; Where.X += 3000;
        for (auto& Finding : Lag.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false})) Found.push_back(Finding);
        for (auto& Finding : Walk(Lag, Time, Where, 600, 60)) Found.push_back(Finding);
        assert(Found.size() <= 1);
        for (const auto& Finding : Found) assert(Finding.Check == ECheck::Speed && !Finding.bCheat);
    }
    {
        // A single 50 m correction is suspicious; only repeated ground teleports are cheat evidence.
        FMovementMonitor Jump; uint64 Time = 1000; FVector Where;
        Walk(Jump, Time, Where, 600, 30);
        Time += 100; Where.Y += 5000;
        const auto Found = Jump.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false});
        assert(Found.size() == 1 && Found[0].Check == ECheck::Teleport && !Found[0].bCheat);
        Walk(Jump, Time, Where, 600, 10);
        Time += 100; Where.Y += 5000;
        const auto Second = Jump.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false});
        bool bSecondTeleport = false;
        for (const auto& Finding : Second) if (Finding.Check == ECheck::Teleport) { assert(!Finding.bCheat); bSecondTeleport = true; }
        assert(bSecondTeleport);
        Walk(Jump, Time, Where, 600, 10);
        Time += 100; Where.Y += 5000;
        const auto Third = Jump.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false});
        bool bThirdTeleport = false;
        for (const auto& Finding : Third) if (Finding.Check == ECheck::Teleport) { assert(Finding.bCheat); bThirdTeleport = true; }
        assert(bThirdTeleport);
    }
    {
        // Unrelated replication corrections minutes apart must not accumulate into a teleport conviction.
        FMovementMonitor Corrections; uint64 Time = 1000; FVector Where;
        for (int32 Index = 0; Index < 4; ++Index)
        {
            Walk(Corrections, Time, Where, 600, 120);
            Time += 100; Where.Y += 5000;
            bool bTeleport = false;
            for (const auto& Finding : Corrections.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false}))
                if (Finding.Check == ECheck::Teleport) { bTeleport = true; assert(!Finding.bCheat); }
            assert(bTeleport);
        }
    }
    {
        // Hovering: suspicion after 3 s in the air without falling, cheat after 6 s. A real jump or fall is not flying.
        FMovementMonitor Hover; uint64 Time = 1000; FVector Where(0, 0, 5000);
        Walk(Hover, Time, Where, 600, 30);
        const auto Found = Walk(Hover, Time, Where, 300, 70, MoveFalling);
        assert(Found.size() == 2 && Found[0].Check == ECheck::Fly && !Found[0].bCheat && Found[1].bCheat);
        assert(Hover.LastValid().Z == 5000);
        const auto Sustained = Walk(Hover, Time, Where, 300, 70, MoveFalling);
        assert(Sustained.size() >= 1 && Sustained.back().Check == ECheck::Fly && Sustained.back().bCheat);
        FMovementMonitor Fall; Time = 1000; Where = FVector(0, 0, 50000);
        Walk(Fall, Time, Where, 600, 30);
        for (int32 Index = 1; Index <= 80; ++Index)
        {
            const float Seconds = Index / 10.0f;
            assert(Fall.Add({Time + Index * 100, FVector(0, 0, 50000 + 420 * Seconds - 0.5f * Gravity * Seconds * Seconds), MoveFalling, 600.0f, 1.0f, false}).empty());
        }
        // Low gravity still falls far more than the hover threshold.
        FMovementMonitor Floaty; Time = 1000; Where = FVector(0, 0, 50000);
        for (int32 Index = 1; Index <= 80; ++Index)
        {
            const float Seconds = Index / 10.0f;
            assert(Floaty.Add({Time + Index * 100, FVector(0, 0, 50000 - 0.5f * Gravity * 0.3f * Seconds * Seconds), MoveFalling, 600.0f, 0.3f, false}).empty());
        }
    }
    {
        // Repeatedly polling a frozen remote falling pawn is not independent evidence that the player is hovering.
        FMovementMonitor Proxy; uint64 Time = 1000;
        for (int32 Index = 0; Index < 100; ++Index)
        {
            Time += 100;
            assert(Proxy.Add({Time, FVector(0, 0, 5000), MoveFalling, 600.0f, 1.0f, false, false}).empty());
        }
        // A truly advancing replicated flight can confirm after a full fresh window.
        std::vector<FFinding> Fresh;
        for (int32 Index = 0; Index < 70; ++Index)
        {
            Time += 100;
            for (const auto& Finding : Proxy.Add({Time, FVector(Index * 30, 0, 5000), MoveFalling, 600.0f, 1.0f, false, true})) Fresh.push_back(Finding);
        }
        assert(Fresh.size() == 2 && Fresh.back().Check == ECheck::Fly && Fresh.back().bCheat);
        // Losing replication after confirmation must never refresh that cached cheat report.
        for (int32 Index = 0; Index < 100; ++Index)
        {
            Time += 100;
            assert(Proxy.Add({Time, FVector(2100, 0, 5000), MoveFalling, 600.0f, 1.0f, false, false}).empty());
        }
        // Resumption starts a new proof window; one fresh packet cannot inherit the frozen interval.
        for (int32 Index = 0; Index < 25; ++Index)
        {
            Time += 100;
            assert(Proxy.Add({Time, FVector(2100 + Index * 30, 0, 5000), MoveFalling, 600.0f, 1.0f, false, true}).empty());
        }
    }
    {
        // Skydiving or a vehicle is exempt, and the pawn gets a grace period once it lands.
        FMovementMonitor Landing; uint64 Time = 1000; FVector Where(0, 0, 20000);
        for (int32 Index = 0; Index < 100; ++Index) { Time += 100; Where.X += 2500; assert(Landing.Add({Time, Where, MoveFalling, 600.0f, 1.0f, true}).empty()); }
        Time += 100; Where.Y += 8000;
        assert(Landing.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false}).empty());
        Landing.Reset(Time);
        Time += 100; Where.Y += 8000;
        assert(Landing.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false}).empty());
    }
    {
        // A launch/bounce pad retains high horizontal speed through a long ballistic flight, well above MaxWalkSpeed.
        // It must not produce speed/teleport evidence, including when crossing a speed-window boundary and landing.
        FMovementMonitor Bounce; uint64 Time = 1000; FVector Where;
        assert(Walk(Bounce, Time, Where, 600, 35).empty());
        const float StartX = Where.X;
        for (int32 Index = 1; Index <= 80; ++Index)
        {
            const float Seconds = Index / 10.0f;
            Where = FVector(StartX + 4500 * Seconds, 0, 3900 * Seconds - 0.5f * Gravity * Seconds * Seconds);
            Time += 100;
            assert(Bounce.Add({Time, Where, MoveFalling, 600.0f, 1.0f, false}).empty());
        }
        Time += 100; Where.X += 5000; Where.Z = 0;
        assert(Bounce.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false}).empty());
        assert(Walk(Bounce, Time, Where, 600, 70).empty());
        // Ground checks resume after settling; a speedhack cannot retain a permanent launch-pad exemption.
        bool bGroundCheat = false;
        for (const auto& Finding : Walk(Bounce, Time, Where, 1500, 90)) if (Finding.Check == ECheck::Speed && Finding.bCheat) bGroundCheat = true;
        assert(bGroundCheat);
    }
    {
        // Vehicle attachment changes coordinates, then ejection can move the pawn again before on-foot replication settles.
        FMovementMonitor Vehicle; uint64 Time = 1000; FVector Where;
        assert(Walk(Vehicle, Time, Where, 600, 35).empty());
        for (int32 Index = 0; Index < 100; ++Index)
        {
            Time += 100; Where.X += 5000;
            assert(Vehicle.Add({Time, Where, MoveWalking, 600.0f, 1.0f, true}).empty());
        }
        assert(!Vehicle.HasLastValid());
        Time += 100; Where.Y += 12000;
        assert(Vehicle.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false}).empty());
        assert(Walk(Vehicle, Time, Where, 600, 70).empty());
    }
    {
        // Swimming/custom movement also clears stale speed windows and grants transition grace.
        FMovementMonitor Custom; uint64 Time = 1000; FVector Where;
        assert(Walk(Custom, Time, Where, 600, 35).empty());
        Time += 100; Where.X += 50000;
        assert(Custom.Add({Time, Where, 6, 600.0f, 1.0f, false}).empty());
        Time += 100; Where.X += 50000;
        assert(Custom.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false}).empty());
        assert(Walk(Custom, Time, Where, 600, 70).empty());
    }
    {
        // Observer hitches, backwards clocks and bad samples do not create evidence from disconnected histories.
        FMovementMonitor Paused; uint64 Time = 1000; FVector Where;
        assert(Walk(Paused, Time, Where, 600, 35).empty());
        Time += 5000; Where.X += 90000;
        assert(Paused.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false}).empty());
        Time -= 100; Where.X += 90000;
        assert(Paused.Add({Time, Where, MoveWalking, 600.0f, 1.0f, false}).empty());
        assert(Walk(Paused, Time, Where, 600, 70).empty());
        Time += 100;
        assert(Paused.Add({Time, FVector(std::numeric_limits<float>::quiet_NaN(), 0, 0), MoveWalking, 600.0f, 1.0f, false}).empty());
        assert(!Paused.HasLastValid());
        assert(Walk(Paused, Time, Where, 600, 70).empty());
    }

}

static void TestAntiCheatAim()
{
    using namespace FortAntiCheat;
    const auto Toward = [](const FVector& From, const FVector& To) {
        const FVector D = To - From;
        return FRotator(std::atan2(D.Z, D.Size2D()) * DegreesPerRadian, std::atan2(D.Y, D.X) * DegreesPerRadian, 0);
    };
    const auto Always = [](const FAimTarget&) { return true; };
    const FVector Eye(0, 0, 164);
    {
        // An aimbot snaps 60° onto a target 30 m away and stops dead, every time.
        FAimMonitor Bot;
        uint64 Time = 1000;
        std::vector<FFinding> Found;
        for (int32 Snap = 0; Snap < 16; ++Snap)
        {
            const FVector Target(3000 * std::cos(Snap * 0.7f), 3000 * std::sin(Snap * 0.7f), 150);
            const FAimSample Away{Time, FRotator(0, Toward(Eye, Target).Yaw + 60, 0), Eye, {{7, Target}}};
            const FAimSample On{Time + 33, Toward(Eye, Target), Eye, {{7, Target}}};
            const FAimSample Still{Time + 66, Toward(Eye, Target), Eye, {{7, Target}}};
            for (const auto* Sample : {&Away, &On, &Still}) for (auto& Finding : Bot.Add(*Sample, Always)) Found.push_back(Finding);
            Time += 2000;
        }
        assert(Bot.GetSnaps() == 16 && Bot.GetFlicks() == 16);
        assert(Found.size() == 2 && Found[0].Check == ECheck::AimSnap && !Found[0].bCheat && Found[1].bCheat);
    }
    {
        // A player flicks as fast, lands a few degrees off and corrects: no finding. Nor through a wall.
        FAimMonitor Human, Blind;
        uint64 Time = 1000;
        for (int32 Snap = 0; Snap < 30; ++Snap)
        {
            const FVector Target(3000, 0, 150);
            const float Yaw = Toward(Eye, Target).Yaw;
            const FAimSample Away{Time, FRotator(0, Yaw + 60, 0), Eye, {{7, Target}}};
            const FAimSample Near{Time + 33, FRotator(0, Yaw + (Snap % 2 ? 4.0f : -0.5f), 0), Eye, {{7, Target}}};
            const FAimSample Fix{Time + 66, FRotator(0, Yaw - 2.5f, 0), Eye, {{7, Target}}};
            for (const auto* Sample : {&Away, &Near, &Fix})
            {
                assert(Human.Add(*Sample, Always).empty());
                assert(Blind.Add(*Sample, [](const FAimTarget&) { return false; }).empty());
            }
            Time += 2000;
        }
        assert(Human.GetSnaps() == 0 && Blind.GetSnaps() == 0);
    }
    {
        // Glued to a target crossing at 90°/s, 20 m away, without the slightest wobble: locks. With a hand's wobble: none.
        FAimMonitor Locked, Steady;
        uint64 Time = 1000;
        std::vector<FFinding> Found;
        for (int32 Window = 0; Window < 10; ++Window)
            for (int32 Step = 0; Step < 30; ++Step)
            {
                Time += 33;
                const float Angle = (Window * 30 + Step) * 0.0523f;
                const FVector Target(2000 * std::cos(Angle), 2000 * std::sin(Angle), 150);
                for (auto& Finding : Locked.Add({Time, Toward(Eye, Target), Eye, {{9, Target}}}, Always)) Found.push_back(Finding);
                const FRotator Wobble(0, Toward(Eye, Target).Yaw + ((Step * 7) % 5 - 2) * 0.6f, 0);
                assert(Steady.Add({Time, Wobble, Eye, {{9, Target}}}, Always).empty());
            }
        assert(Locked.GetLocks() >= 10 && Steady.GetLocks() == 0);
        assert(Found.size() == 2 && Found[0].Check == ECheck::AimLock && !Found[0].bCheat && Found[1].bCheat);
    }
}

static void TestSessionAdmission()
{
    using namespace FortSessionAdmission;
    assert(IsPlayerAuthType(0) && IsPlayerAuthType(0xdeadbeef12340000));
    assert(!IsPlayerAuthType(2) && !IsPlayerAuthType(0xdeadbeef12340001));
    const std::string Host(32, 'a'), Guest(32, 'b'), Stranger(32, 'c');
    assert(IsValidRoster({Host, Guest}));
    assert(IsReserved({Host, Guest}, Host) && IsReserved({Host, Guest}, Guest));
    assert(!IsReserved({Host, Guest}, Stranger));
    assert(!IsValidRoster({}) && !IsValidRoster({Host, Host}));
    assert(!IsReserved({Host, "invalid"}, Host));
    assert(!IsAccountId(std::string(32, 'A')) && !IsAccountId(std::string(31, 'a')));
    std::vector<std::string> Full;
    for (char Digit : std::string("0123456789abcdef")) Full.emplace_back(32, Digit);
    assert(IsValidRoster(Full));
    Full.push_back(Host);
    assert(!IsValidRoster(Full));

    // Model the verified native wrapper with distinct fake addresses. The
    // callbacks check register argument order, including FString's hidden
    // return pointer, and distinguish ToString from truncated debug strings.
    constexpr FRemoteAddress Base = 0x1000, Repl = Base, Id = Base + 0x40, Table = Base + 0x80;
    constexpr FRemoteAddress Storage = Base + 0x100, Data = Base + 0x140;
    constexpr FRemoteAddress TypeFn = 0x2000, ValidFn = 0x2010, StringFn = 0x2020, ReallocFn = 0x2030;
    std::array<uint8, 512> Bytes{};
    const auto Write = [&](auto Address, const auto& Value) { std::memcpy(Bytes.data() + Address - Base, &Value, sizeof(Value)); };
    Write(Repl + 8, Id); Write(Id, Table);
    Write(Table + 0x18, TypeFn); Write(Table + 0x30, ValidFn); Write(Table + 0x38, StringFn);
    bool Valid = true, MCP = true, Executable = true, ReadData = true, Freed = false;
    int32 Num = 33, Max = 33, Calls = 0;
    std::array<char16_t, 33> Text{};
    Text.fill(u'b'); Text.back() = 0;
    FNativeIdAccess Access;
    Access.Read = [&](FRemoteAddress Address, void* Output, size_t Size) {
        if ((!ReadData && Address == Data) || Address < Base || Address - Base > Bytes.size() || Size > Bytes.size() - (Address - Base)) return false;
        std::memcpy(Output, Bytes.data() + Address - Base, Size); return true;
    };
    Access.IsExecutable = [&](auto Address) { return Executable && (Address == TypeFn || Address == ValidFn || Address == StringFn || Address == ReallocFn); };
    Access.Scratch = [&](size_t Size) { assert(Size == 16); return Storage; };
    Access.NameString = [&](uint64 Name) { assert(Name == 77); return MCP ? "MCP" : "STEAM"; };
    Access.MemoryRealloc = ReallocFn;
    Access.Call = [&](auto Function, const std::vector<uint64>& Arguments, uint64& Result) {
        ++Calls;
        if (Function == ValidFn || Function == TypeFn)
        {
            assert(Arguments == std::vector<uint64>{Id});
            Result = Function == ValidFn ? Valid : 77; return true;
        }
        if (Function == StringFn)
        {
            assert((Arguments == std::vector<uint64>{Storage, Id}));
            struct FText { FRemoteAddress Data; int32 Num, Max; } Value{Data, Num, Max};
            Write(Storage, Value);
            std::memcpy(Bytes.data() + Data - Base, Text.data(), sizeof(Text));
            Result = Storage; return true;
        }
        assert(Function == ReallocFn && (Arguments == std::vector<uint64>{Data, 0, 0}));
        assert(!Freed); Freed = true; Result = 0; return true;
    };
    const auto Read = [&] { Calls = 0; Freed = false; return ReadAccountId(Access, Repl); };
    assert(Read() == Guest && Freed && Calls == 4);
    // Reused native allocations must be read afresh on each admission.
    Text.fill(u'a'); Text.back() = 0;
    assert(Read() == Host && Freed);
    Valid = false;
    assert(Read().empty() && !Freed && Calls == 1); Valid = true;
    MCP = false;
    assert(Read().empty() && !Freed && Calls == 2); MCP = true;
    Executable = false;
    assert(Read().empty() && !Freed && Calls == 0); Executable = true;
    Num = 34;
    assert(Read().empty() && Freed); Num = 33;
    Max = 32;
    assert(Read().empty() && Freed); Max = 33;
    Text.back() = u'a';
    assert(Read().empty() && Freed); Text.back() = 0;
    Text[0] = u'g';
    assert(Read().empty() && Freed);
    Text[0] = 0xff11;
    assert(Read().empty() && Freed); Text[0] = u'a';
    ReadData = false;
    assert(Read().empty() && Freed); ReadData = true;
    Write(Repl + 8, FRemoteAddress(0));
    assert(Read().empty() && !Freed && Calls == 0);
    assert(ReadAccountId(Access, Repl + 1).empty());

    // The client module's routed entry: jmp *0(%rip) to a thunk, jmp *disp32(%rip)
    // through a slot whose default is a copy of the original prologue.
    constexpr uint8 Prologue[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x53,0x50,0x49,0x89,0xf6,0x49,0x89,0xff};
    constexpr FRemoteAddress Image = 0x10000, Entry = Image, ThunkCode = Image + 0x100, Slot = Image + 0x200, Original = Image + 0x300;
    std::array<uint8, 0x400> Module{};
    const auto Put = [&](FRemoteAddress Address, const void* Data, size_t Size) { std::memcpy(Module.data() + Address - Image, Data, Size); };
    const uint8 Jump[6] = {0xff, 0x25, 0, 0, 0, 0};
    Put(Entry, Jump, sizeof(Jump)); Put(Entry + 6, &ThunkCode, sizeof(ThunkCode));
    const int32 Displacement = static_cast<int32>(Slot - (ThunkCode + 6));
    const uint8 ThunkJump[2] = {0xff, 0x25};
    Put(ThunkCode, ThunkJump, sizeof(ThunkJump)); Put(ThunkCode + 2, &Displacement, sizeof(Displacement));
    Put(Slot, &Original, sizeof(Original)); Put(Original, Prologue, sizeof(Prologue));
    const auto ReadModule = [&](FRemoteAddress Address, void* Output, size_t Size) {
        if (Address < Image || Address - Image > Module.size() || Size > Module.size() - (Address - Image)) return false;
        std::memcpy(Output, Module.data() + Address - Image, Size); return true;
    };
    assert(FindRoutedSlot(ReadModule, Entry, Prologue, sizeof(Prologue)) == Slot);
    // A stale module that never routed the entry keeps its native prologue.
    assert(!FindRoutedSlot(ReadModule, Original, Prologue, sizeof(Prologue)));
    // A slot still pointing at a previous host's stub is refused, never chained.
    const FRemoteAddress Stale = Image + 0x380;
    Put(Slot, &Stale, sizeof(Stale));
    assert(!FindRoutedSlot(ReadModule, Entry, Prologue, sizeof(Prologue)));
    Put(Slot, &Original, sizeof(Original));
    assert(!FindRoutedSlot(ReadModule, Entry, Prologue, 13));
    assert(!FindRoutedSlot({}, Entry, Prologue, sizeof(Prologue)));
}

static void TestAIWorkSlices()
{
    uint64 Time = 0;
    std::vector<size_t> Visited;
    const auto Now = [&]() { return Time; };
    const auto SlowItem = [&](size_t Index) { Visited.push_back(Index); Time += 20; };
    // One expensive remote item finishes, then the rest resume on another tick.
    size_t Cursor = FortAI::RunWorkSlice(0, 5, 128, 3, Now, SlowItem);
    assert(Cursor == 1 && Visited == std::vector<size_t>{0});
    while (Cursor < 5) Cursor += FortAI::RunWorkSlice(Cursor, 5, 128, 3, Now, SlowItem);
    assert((Visited == std::vector<size_t>{0, 1, 2, 3, 4}));
    assert(FortAI::RunWorkSlice(Cursor, 5, 128, 3, Now, SlowItem) == 0);
    // A clock with millisecond granularity still respects the item ceiling.
    Visited.clear();
    assert(FortAI::RunWorkSlice(0, 1000, 128, 3, Now, [&](size_t Index) { Visited.push_back(Index); }) == 128);
    assert(Visited.size() == 128);
    // Round-robin scheduling must advance by completed items, even when the
    // first agent alone exhausts the budget. Every agent eventually gets a turn.
    Visited.clear(); Cursor = 0;
    for (size_t Tick = 0; Tick < 11; ++Tick)
    {
        const size_t Done = FortAI::RunWorkSlice(0, 4, 4, 6, Now, [&](size_t Offset) { SlowItem((Cursor + Offset) % 11); });
        Cursor = (Cursor + Done) % 11;
    }
    assert(Visited.size() == 11);
    for (size_t Index = 0; Index < 11; ++Index) assert(Visited[Index] == Index);
}

static void TestAIDecisions()
{
    const FVector Start(-1000, 100, 80000), End(1000, 100, 80000);
    assert(std::fabs(FortAI::FlightFraction(FVector(0, 5000, 0), Start, End) - 0.5f) < 0.001f);
    assert(FortAI::FlightFraction(FVector(-4000, 100, 0), Start, End) == 0);
    assert(FortAI::FlightFraction(FVector(4000, 100, 0), Start, End) == 1);
    assert(FortAI::FlightFraction(FVector(), Start, Start) == 0.5f);
    assert(FortAI::FlightFraction(FVector(NAN, 0, 0), Start, End) == 0.5f);
    // Close targets cause retreat; distant targets cause pursuit. At a useful
    // firing range, movement is lateral, not a run straight into the enemy.
    assert(FortAI::CombatDirection({}, FVector(100, 0, 0), 1000, 0).X < -0.9f);
    assert(FortAI::CombatDirection({}, FVector(3000, 0, 0), 1000, 0).X > 0.9f);
    const auto Strafe = FortAI::CombatDirection({}, FVector(1000, 0, 0), 1000, 0.5f);
    assert(std::fabs(Strafe.X) < 0.001f && Strafe.Y > 0.9f);
    assert(FortAI::CombatDirection({}, {}, 1000, 0).SizeSquared() == 0);
    FortAI::FGuardAwareness Guard;
    // A single sighting cannot trigger fire. Sustained close-range sight fills
    // the question mark before alerting; distance slows detection.
    Guard.Update(0.5f, true, 0, true);
    assert(Guard.Suspicion > 0 && Guard.Suspicion < 1 && !Guard.bAlerted);
    for (int I = 0; I < 3; ++I) Guard.Update(0.5f, true, 0, true);
    assert(Guard.bAlerted && Guard.Suspicion == 1);
    Guard.Update(0.5f, false, 0, true);
    assert(Guard.bAlerted);
    for (int I = 0; I < 11; ++I) Guard.Update(0.5f, false, 0, true);
    assert(!Guard.bAlerted && Guard.Suspicion == 0);
    for (int I = 0; I < 4; ++I) Guard.Update(0.5f, true, 4500, true);
    assert(!Guard.bAlerted && Guard.Suspicion == 0.5f);
    Guard.Update(0.5f, false, 0, true);
    assert(Guard.Suspicion < 0.5f);
    Guard.Update(0.5f, true, 0, false);
    assert(Guard.Suspicion == 0 && !Guard.bAlerted);
    // Tracking is bounded and takes the shortest turn across +/-180 degrees.
    const auto Aim = FortAI::TrackAim({0, 179, 0}, {80, -179, 0}, 0.1f);
    assert(std::fabs(Aim.Yaw + 179) < 0.001f && Aim.Pitch > 8.99f && Aim.Pitch <= 9.01f);
    assert(FortAI::AimErrorDegrees(true, 4000) > FortAI::AimErrorDegrees(true, 1000));
    assert(FortAI::AimErrorDegrees(true, 500) >= 6);
    assert(FortAI::AimErrorDegrees(true, 2000) >= 5);
    // Even when the same enemy peeks again, losing sight resets reaction.
    assert(FortAI::NeedsReaction(true, 0, 10));
    assert(FortAI::NeedsReaction(false, 10.4f, 10));
    assert(FortAI::NeedsReaction(true, 9.5f, 10));
    assert(!FortAI::NeedsReaction(true, 10.4f, 10));
    assert(!FortAI::NeedsReaction(true, 9.95f, 10));
    const auto Mini = FortAI::ConsumableUse("Athena_ShieldSmall", 100);
    assert(Mini.Useful(100, 25) && !Mini.Useful(100, 50) && Mini.ShieldLimit == 50 && Mini.Seconds == 2);
    const auto Bandage = FortAI::ConsumableUse("Athena_Bandage", 74);
    assert(Bandage.Useful(74, 0) && !Bandage.Useful(75, 0));
    assert(!FortAI::ConsumableUse("Athena_Medkit", 100).Useful(100, 0));
    assert(!FortAI::ConsumableUse("WID_Assault_Auto", 10).Useful(10, 0));
    assert(FortAI::WeaponPreference("WID_Shotgun_Standard", 600) > FortAI::WeaponPreference("WID_Assault_Auto", 600));
    assert(FortAI::WeaponPreference("WID_Assault_Auto", 3000) > FortAI::WeaponPreference("WID_Shotgun_Standard", 3000));
}

static void TestPlayerBotRules()
{
    assert(!FortAI::ShouldRetreat({100, 100, 1000, 1, true, true, false, 1}));
    assert(FortAI::ShouldRetreat({30, 0, 1000, 1, true, true, false, 1}));
    assert(FortAI::ShouldRetreat({100, 0, 1500, 1, false, false, false, 1}));
    assert(FortAI::ShouldRetreat({100, 0, 2000, 3, true, true, true, 1}));
    assert(!FortAI::ShouldRetreat({20, 0, 7000, 1, true, true, false, 1}));
    // Healthy players can fight a duo; a wounded opponent is worth finishing.
    assert(!FortAI::ShouldRetreat({100, 100, 2000, 2, true, true, true, 1}));
    assert(!FortAI::ShouldRetreat({35, 0, 700, 1, true, true, true, 1, 20}));
    assert(FortAI::ShouldRetreat({25, 0, 700, 1, true, true, true, 1, 20}));
    assert(FortAI::ShouldRetreat({100, 100, 700, 1, true, false, false, 1}));
    assert(!FortAI::NeedsStormEscape({}, {}, 0));
    assert(FortAI::NeedsStormEscape(FVector(950, 0, 0), {}, 1000));
    assert(FortAI::NeedsStormEscape(FVector(45, 0, 0), {}, 50)); // final tiny circles still matter
    const auto Safe = FortAI::SafeInterior(FVector(2000, 0, 100), {}, 1000);
    assert(Safe.X > 500 && Safe.X < 880 && Safe.Z == 100);
    assert(!FortAI::NeedsStormEscape(Safe, {}, 1000));
    const std::vector<FVector> Houses{{0, 0, 0}, {3000, 0, 0}, {0, 3000, 0}, {3000, 3000, 0}};
    std::vector<FVector> Assigned;
    for (int I = 0; I < 4; ++I) {
        const auto House = Houses[FortAI::ChooseLanding(Houses, Assigned, 1)];
        for (const auto& Other : Assigned) assert(FVector::Distance2D(House, Other) >= 3000);
        Assigned.push_back(House);
    }
    const std::vector<FVector> Nearby{{0, 0, 0}, {800, 0, 700}, {1200, 0, 0}, {2200, 0, 0}, {4000, 0, 0}};
    assert(FortAI::ChooseDuoLanding(Nearby, {{0, 0, 0}}, {}) == 2);
    assert(FortAI::ChooseDuoLanding(Nearby, {{0, 0, 0}, {1200, 0, 0}}, {}) == 3);
    assert(FortAI::ChooseDuoLanding(Nearby, {{1200, 0, 0}, {2200, 0, 0}}, {}) == Nearby.size());
    float Yaw = 0;
    const auto Wall = FortAI::CoverPosition({}, FVector(1000, 0, 0), 30, Yaw);
    assert(Wall.X == 256 && Wall.Z == 30 && Yaw == 90);
    const auto Edge = FortAI::CoverPosition(FVector(250, 0, 0), FVector(1000, 0, 0), 30, Yaw);
    assert(Edge.X - 250 > 100); // cover cannot spawn through the bot's capsule
}

static void TestPlayerBotBrain()
{
    // Push a weakened enemy at close range; never with no ammo or far away.
    assert(FortAI::ShouldPush(100, 50, 40, 1500, true, 1));
    assert(!FortAI::ShouldPush(100, 50, 40, 1500, false, 1));
    assert(!FortAI::ShouldPush(100, 50, 40, 5000, true, 1));
    assert(!FortAI::ShouldPush(60, 0, 150, 800, true, 1));
    // The camera flicks for a big correction and settles for a small one.
    const float Flick = std::fabs(FortAI::SmoothTurn(0, 90, 0.1f));
    const float Settle = std::fabs(FortAI::SmoothTurn(0, 2, 0.1f));
    assert(Flick > 40 && Flick <= 45 && Settle > 0 && Settle <= 2);
    assert(std::fabs(std::remainder(FortAI::SmoothTurn(179, -179, 0.1f) - 180.0f, 360.0f)) < 1.5f); // shortest way round
    assert(FortAI::SmoothTurn(10, 10, 0.1f) == 10);
    // ADAD up close, held strafes at range.
    assert(FortAI::StrafeInterval(800, 1) < FortAI::StrafeInterval(2000, 0) + 0.2f);
    assert(FortAI::StrafeInterval(800, 1) <= 0.8f && FortAI::StrafeInterval(5000, 0) >= 1.4f);
    // Aim starts wide on a new target and settles while tracking it.
    assert(FortAI::TrackingAimError(1500, 0, 1, false) > FortAI::TrackingAimError(1500, 2, 1, false) * 2);
    assert(FortAI::TrackingAimError(1500, 2, 1, true) > FortAI::TrackingAimError(1500, 2, 1, false));
    assert(FortAI::TrackingAimError(1500, 2, 1.25f, false) < FortAI::TrackingAimError(1500, 2, 0.75f, false));
    assert(FortAI::ReactionSeconds(1.25f, 0) >= 0.33f && FortAI::ReactionSeconds(0.75f, 1) < 1);
    assert(FortAI::ReactionSeconds(1, 0) >= 0.4f && FortAI::ReactionSeconds(1, 1) >= 0.7f);
    // At 20 m even the best fully settled bot can miss by over 70 cm.
    const float Error = FortAI::TrackingAimError(2000, 10, 1.25f, false);
    assert(2000 * std::tan(Error * 0.0174532925f) > 70);
    assert(FortAI::TrackingAimError(500, 10, 1, false) >= 4);
    // Sprint far away, run near the goal, never creep at a crawl.
    assert(FortAI::TravelSpeed(5000, false) == 550 && FortAI::TravelSpeed(800, false) == 410);
    assert(FortAI::TravelSpeed(800, true) == 550 && FortAI::TravelSpeed(20, false) >= 140);
    // Gunfire: third-party when ready, avoid when unarmed or hurt, help a mate.
    using FortAI::ENoiseResponse;
    assert(FortAI::RespondToNoise(3000, false, true, 200, 1) == ENoiseResponse::Investigate);
    assert(FortAI::RespondToNoise(3000, false, false, 200, 1) == ENoiseResponse::Avoid);
    assert(FortAI::RespondToNoise(2000, false, true, 40, 1) == ENoiseResponse::Avoid);
    assert(FortAI::RespondToNoise(9000, false, true, 200, 1) == ENoiseResponse::Ignore);
    assert(FortAI::RespondToNoise(5000, false, true, 200, 0.75f) == ENoiseResponse::Ignore);
    assert(FortAI::RespondToNoise(5000, false, true, 200, 1.25f) == ENoiseResponse::Investigate);
    assert(FortAI::RespondToNoise(4000, true, true, 50, 1) == ENoiseResponse::Assist);
    assert(FortAI::RespondToNoise(300, true, true, 200, 1) == ENoiseResponse::Ignore); // its own shots
    // A box fits the cell around the bot; no wall inside its capsule.
    const auto Box = FortAI::BoxWalls(FVector(530, -20, 0), 15);
    assert(Box.size() == 4);
    for (const auto& Wall : Box)
        assert(Wall.Location.Z == 15 && FVector::Distance2D(Wall.Location, FVector(530, -20, 0)) > 60);
    assert(FortAI::BoxWalls(FVector(256, 0, 0), 0).empty());
    // Wall and ramp: the ramp fills the cell between the bot and its wall,
    // and rises toward that wall on either axis and side.
    float WallYaw = 0;
    const FVector Bot(40, -30, 0);
    for (const FVector Threat : {FVector(2000, 0, 0), FVector(-2000, 0, 0), FVector(0, 2000, 0), FVector(0, -2000, 0)})
    {
        const FortAI::FWallSlot Cover{FortAI::CoverPosition(Bot, Threat, 0, WallYaw), WallYaw};
        const auto Ramp = FortAI::RampBehindWall(Cover, Bot);
        const auto Cell = FortAI::RampCellCenter(Ramp), Up = FortAI::RampRise(Ramp);
        const auto ToWall = (Cover.Location - Cell).GetSafeNormal();
        // The pivot is the high edge: on the wall, the cell on the bot's side.
        assert(Ramp.bRamp && FVector::Distance2D(Ramp.Location, Cover.Location) < 0.01f);
        assert(std::fabs(FVector::Distance2D(Cell, Cover.Location) - 256) < 0.01f);
        assert(Up.X * ToWall.X + Up.Y * ToWall.Y > 0.99f);
        assert(FVector::Distance2D(Cell, Bot) < FVector::Distance2D(Cover.Location, Bot));
    }
    // Box up mid-fight only when losing, close, healable and with materials.
    assert(FortAI::ShouldBoxUp(30, 0, 1500, 60, true));
    assert(!FortAI::ShouldBoxUp(30, 0, 1500, 60, false) && !FortAI::ShouldBoxUp(30, 0, 1500, 30, true));
    assert(!FortAI::ShouldBoxUp(80, 20, 1500, 60, true) && !FortAI::ShouldBoxUp(30, 0, 6000, 60, true));
    // Taps for single-shot weapons, sprays up close, short taps at range.
    const auto Tap = FortAI::FireBurst(true, 800, 1, 1), Spray = FortAI::FireBurst(false, 800, 0, 0), Range = FortAI::FireBurst(false, 5000, 1, 1);
    assert(Tap.Hold <= 0.25f && Spray.Hold >= 0.3f && Range.Hold < Spray.Hold);
    assert(FortAI::FireBurst(false, 800, 1, 1).Hold <= 0.61f);
    assert(Tap.Pause >= 0.35f && Spray.Pause >= 0.35f && Range.Pause > Spray.Pause);
    // Fighting bots decide first; otherwise the longest overdue goes first.
    assert(FortAI::ThinksBefore(true, 5, false, 1) && !FortAI::ThinksBefore(false, 1, true, 5));
    assert(FortAI::ThinksBefore(false, 1, false, 2) && !FortAI::ThinksBefore(true, 3, true, 2));
}

static void TestPlayerBotTactics()
{
    assert(FortAI::WeaponLootContainer("Tiered_Chest_Athena_C"));
    assert(FortAI::WeaponLootContainer("FortAthenaSupplyDrop"));
    assert(!FortAI::WeaponLootContainer("Tiered_Ammo_Athena_C"));
    assert(!FortAI::WeaponLootContainer("Athena_Llama_C"));
    assert(!FortAI::WeaponLootContainer("Athena_Cooler_C"));
    assert(!FortAI::WeaponLootContainer("Athena_FishingRodBarrel_C"));
    // A loaded close-range backup beats an empty high-rarity rifle with reserve.
    const float EmptyRifle = FortAI::WeaponSelectionScore("WID_Assault_Auto", 900, 5, 0, 90, true);
    const float ReadySMG = FortAI::WeaponSelectionScore("WID_SMG", 900, 1, 25, 0, false);
    assert(ReadySMG > EmptyRifle);
    assert(FortAI::WeaponSelectionScore("WID_Assault_Auto", 2500, 5, 0, 0, true) < 0);
    assert(FortAI::WeaponSelectionScore("WID_Shotgun", 500, 1, 5, 20, false) >
        FortAI::WeaponSelectionScore("WID_Assault_Auto", 500, 3, 30, 90, true));
    assert(FortAI::WeaponSelectionScore("WID_Assault_Auto", 4000, 2, 30, 90, false) >
        FortAI::WeaponSelectionScore("WID_Shotgun", 4000, 5, 5, 20, true));
    assert(FortAI::PreferredWeaponRange("WID_Shotgun") < FortAI::PreferredWeaponRange("WID_SMG"));
    assert(FortAI::PreferredWeaponRange("WID_SMG") < FortAI::PreferredWeaponRange("WID_Assault_Auto"));
    assert(FortAI::PreferredWeaponRange("WID_Sniper") > FortAI::PreferredWeaponRange("WID_Assault_Auto"));
    // A balanced loadout favours a usable new role over a redundant luxury gun.
    assert(FortAI::GunLoadoutValue("WID_Shotgun", 1, true, false) >
        FortAI::GunLoadoutValue("WID_Assault_Auto", 3, true, true));
    assert(FortAI::GunLoadoutValue("WID_Assault_Auto", 1, true, false) >
        FortAI::GunLoadoutValue("WID_Assault_Auto", 5, false, false));
    // Reserve accounting supports both partial top-ups and empty magazines.
    assert(FortAI::ReloadRounds(30, 12, 100) == 18);
    assert(FortAI::ReloadRounds(30, 0, 7) == 7);
    assert(FortAI::ReloadRounds(30, 30, 90) == 0);
    assert(FortAI::ReloadRounds(30, 0, 0) == 0);
    assert(FortAI::ReloadRounds(30, 0, -5) == 0);
    // Crossing +/-180 is a small aim correction; looking away cannot fire.
    assert(FortAI::AimAligned({0, 179, 0}, {0, -179, 0}, 4000));
    assert(!FortAI::AimAligned({0, 90, 0}, {0, 0, 0}, 900));
    assert(!FortAI::AimAligned({45, 0, 0}, {0, 0, 0}, 2000));
    // Simulate starting, turning and stopping while retaining native gravity.
    FVector Velocity(0, 0, -380);
    for (int I = 0; I < 60; ++I)
    {
        const auto Before = Velocity;
        Velocity = FortAI::SmoothPlayerVelocity(Velocity, FVector(550, 0, 0), 1.0f / 60);
        assert((Velocity - Before).Size2D() <= 1600.0f / 60 + 0.01f);
        assert(Velocity.X >= Before.X && Velocity.X <= 550 && Velocity.Z == -380);
    }
    assert(std::fabs(Velocity.X - 550) < 0.01f);
    const auto Turn = FortAI::SmoothPlayerVelocity(Velocity, FVector(0, 550, 0), 0.016f);
    assert(Turn.X > 500 && Turn.Y > 0 && Turn.Y < 30 && Turn.Z == -380);
    for (int I = 0; I < 60; ++I) Velocity = FortAI::SmoothPlayerVelocity(Velocity, {}, 1.0f / 60);
    assert(Velocity.Size2D() < 0.01f && Velocity.Z == -380);
    const auto Delayed = FortAI::SmoothPlayerVelocity({}, FVector(550, 0, 0), 2);
    assert(Delayed.X <= 160.01f); // a delayed brain tick cannot snap to sprint speed
    assert(FortAI::SmoothPlayerVelocity(FVector(550, 0, 0), {}, -1).X == 550);
}

static void TestBotNavigation()
{
    const FVector Heading(1, 0, 0);
    assert(FortAI::CheckedSegmentRemaining({}, Heading, 600, {100, 0, 0}) == 440);
    assert(FortAI::CheckedSegmentRemaining({}, Heading, 600, {545, 0, 0}) == 0);
    assert(FortAI::CheckedSegmentRemaining({}, Heading, 600, {100, 40, 0}) == 0);
    assert(FortAI::CheckedSegmentRemaining({}, Heading, 600, {100, 0, -150}) == 0);

    // A boxed bot can turn back, but should open an enemy wall instead.
    FortAI::FLocalRoute Box;
    FVector Escape;
    const bool Found = Box.Steer({}, {800, 0, 0}, 1, 400,
        [](const FVector& Direction, float) { return Direction.X < -0.9f; }, Escape);
    assert(Found && Box.Following && Escape.X < -0.9f);
    assert(FortAI::ShouldBreakThrough(true, false, Found, Escape.X));
    assert(!FortAI::ShouldBreakThrough(false, false, Found, Escape.X)); // walk around scenery
    assert(!FortAI::ShouldBreakThrough(true, false, true, 0.7f)); // short forward detour
    assert(FortAI::ShouldBreakThrough(true, true, true, 0.7f)); // pursue behind cover
    assert(FortAI::ShouldBreakThrough(false, false, false, 0)); // trapped on a valuable route
    assert(FortAI::FriendlyBuild(9, 9) && !FortAI::FriendlyBuild(9, 8));
    assert(!FortAI::FriendlyBuild(255, 255));

    // Do not wait for a straight-line sprint deadline. A long trip needs time
    // for terrain and detours, and swimming starts the same trip earlier.
    const FVector Far(60000, 0, 100);
    assert(!FortAI::ShouldRotateToNextZone(Far, {}, 10000, 1000, 100, 350));
    assert(FortAI::ShouldRotateToNextZone(Far, {}, 10000, 370, 100, 350));
    assert(!FortAI::ShouldRotateToNextZone(Far, {}, 10000, 430, 100, 450));
    assert(FortAI::ShouldRotateToNextZone(Far, {}, 10000, 430, 100, 250));
    assert(!FortAI::ShouldRotateToNextZone({}, {}, 10000, 120, 100, 350));
    assert(!FortAI::ShouldRotateToNextZone(Far, {}, 0, 120, 100, 350));
    assert(!FortAI::ShouldRotateToNextZone(Far, {NAN, 0, 0}, 10000, 120, 100, 350));
    // The same collision/support query represents a wall, a cliff, or a gap.
    // Run full routes with acceleration; accepting a single side-step is not
    // enough to prove a bot can actually get around the obstruction.
    struct FBlock { float Left, Right, Bottom, Top; };
    const auto Run = [](const char* Name, const std::vector<FBlock>& Blocks, FVector Position, FVector Goal, bool MovingGoal = false)
    {
        FortAI::FLocalRoute Route;
        FVector Velocity;
        for (int Tick = 0; Tick < 1200 && FVector::Distance2D(Position, Goal) > 120; ++Tick)
        {
            int Queries = 0;
            const auto Clear = [&](const FVector& Heading, float Length)
            {
                ++Queries;
                for (int Step = 1; Step <= 32; ++Step)
                {
                    const auto Point = Position + Heading * (Length * Step / 32);
                    for (const auto& Block : Blocks)
                        if (Point.X > Block.Left - 42 && Point.X < Block.Right + 42 &&
                            Point.Y > Block.Bottom - 42 && Point.Y < Block.Top + 42) return false;
                }
                return true;
            };
            FVector Direction;
            const auto Destination = MovingGoal ? Position + (Goal - Position).GetSafeNormal() * 2000 : Goal;
            const bool Found = Route.Steer(Position, Destination, Tick * 0.1f, 500, Clear, Direction);
            assert(Queries <= 8);
            Velocity = FortAI::SmoothPlayerVelocity(Velocity, Found ? Direction * 550 : FVector(), 0.1f);
            const auto Step = Velocity * 0.1f;
            if (Step.Size2D() > 0 && Clear(Step.GetSafeNormal(), Step.Size2D())) Position = Position + Step;
            else Velocity = {};
        }
        std::printf("Bot route %s: remaining %.1f cm\n", Name, FVector::Distance2D(Position, Goal));
        assert(FVector::Distance2D(Position, Goal) <= 120);
    };
    Run("open", {}, {}, {3000, 0, 0});
    Run("wide wall", {{600, 900, -1800, 1800}}, {}, {3000, 0, 0});
    Run("moving combat goal", {{600, 900, -1800, 1800}}, {}, {3000, 0, 0}, true);
    Run("staggered obstacles", {{600, 900, -1800, 1000}, {1700, 2000, -800, 1800}}, {}, {3500, 0, 0});
    Run("cliff", {{600, 1600, -2200, 2200}}, {}, {3500, 0, 0});
    Run("cul-de-sac", {{600, 900, -1600, 1600}, {-1200, 900, 1300, 1600}, {-1200, 900, -1600, -1300}}, {}, {3000, 0, 0});
}

static void TestLagCompensation()
{
    using namespace FortLagCompensation;
    const FSettings Settings;
    // A target running along X at 600 cm/s, sampled every 50 ms for a second: at time T ms it is at X = 0.6 * T.
    FHistory History;
    for (uint64_t Time = 0; Time <= 1000; Time += 50) History.Add(Time, {0.6f * Time, 0, 0}, Settings.HistoryMilliseconds);
    const uint64_t Now = 1000;
    const auto At = [](uint64_t Time) { return FVec{0.6f * Time, 0, 50}; };

    // The shooter's delay: round trip + smoothing, capped, plus slack. Unknown ping gets the cap.
    assert(RewindMilliseconds(60, Settings) == 160);
    assert(AllowedRewindMilliseconds(60, Settings) == 235);
    assert(AllowedRewindMilliseconds(500, Settings) == 375);
    assert(AllowedRewindMilliseconds(0, Settings) == 375);

    // 60 ms of ping: where it saw the target (160 ms ago) is fair; where the target was 700 ms ago is too late.
    assert(Judge(History.Get(), At(Now - 160), Now, 60, Settings).Verdict == EVerdict::Fair);
    assert(Judge(History.Get(), At(Now), Now, 60, Settings).Verdict == EVerdict::Fair);
    assert(Judge(History.Get(), At(Now - 700), Now, 60, Settings).Verdict == EVerdict::TooLate);
    // 500 ms of ping: its view (600 ms ago) is beyond the 300 ms cap (375 ms with slack, then 1 m of capsule: about 170 ms
    // more at a run): refused in enforce mode only.
    const auto Late = Judge(History.Get(), At(Now - 600), Now, 500, Settings);
    assert(Late.Verdict == EVerdict::TooLate);
    assert(ShouldRefuse(EMode::Enforce, Late.Verdict) && !ShouldRefuse(EMode::Observe, Late.Verdict) && !ShouldRefuse(EMode::Off, Late.Verdict));
    // Within the capsule's margin of the window's start is still fair: 300 ms + 75 ms slack, then 1 m of capsule.
    assert(Judge(History.Get(), At(Now - 380), Now, 400, Settings).Verdict == EVerdict::Fair);
    // An impact nowhere near the path is "elsewhere", which is never refused.
    const auto Nowhere = Judge(History.Get(), {300, 2000, 50}, Now, 60, Settings);
    assert(Nowhere.Verdict == EVerdict::Elsewhere && !ShouldRefuse(EMode::Enforce, Nowhere.Verdict));
    // The head is in, far above the capsule is not.
    assert(Judge(History.Get(), {600, 0, 120}, Now, 60, Settings).Verdict == EVerdict::Fair);
    assert(Judge(History.Get(), {600, 0, 400}, Now, 60, Settings).Verdict == EVerdict::Elsewhere);
    // Nothing to compare with: accepted.
    assert(Judge({}, At(Now), Now, 60, Settings).Verdict == EVerdict::NoHistory);

    // A teleport (the LateGame drop) is not a path: the space between the two places is not swept.
    FHistory Dropped;
    Dropped.Add(0, {0, 0, 0}, 1000);
    Dropped.Add(50, {50000, 0, 0}, 1000);
    assert(Judge(Dropped.Get(), {25000, 0, 0}, 50, 60, Settings).Verdict == EVerdict::Elsewhere);
    assert(Judge(Dropped.Get(), {50000, 0, 0}, 50, 60, Settings).Verdict == EVerdict::Fair);

    // History keeps about a second, and ignores samples that do not move time forward or are not finite.
    FHistory Kept;
    for (uint64_t Time = 0; Time <= 5000; Time += 50) Kept.Add(Time, {0, 0, 0}, 1000);
    assert(Kept.Get().front().TimeMs >= 3950 && Kept.Get().back().TimeMs == 5000);
    Kept.Add(5000, {10, 0, 0}, 1000);
    Kept.Add(4000, {20, 0, 0}, 1000);
    Kept.Add(5050, {NAN, 0, 0}, 1000);
    assert(Kept.Get().back().TimeMs == 5000 && Kept.Get().back().Location.X == 20);

    // A hit result's impact lies on its own trace.
    assert(IsPlausibleHit({0, 0, 0}, {10000, 0, 0}, {5000, 10, 0}));
    assert(!IsPlausibleHit({0, 0, 0}, {10000, 0, 0}, {5000, 500, 0}));
    assert(!IsPlausibleHit({0, 0, 0}, {10000, 0, 0}, {20000, 0, 0}));
    assert(!IsPlausibleHit({0, 0, 0}, {0, 0, 0}, {0, 0, 0}));
    assert(!IsPlausibleHit({0, 0, 0}, {NAN, 0, 0}, {0, 0, 0}));

    EMode Mode = EMode::Off;
    assert(ParseMode("enforce", Mode) && Mode == EMode::Enforce && !ParseMode("on", Mode) && Mode == EMode::Enforce);

    FNetStats Stats;
    for (uint32_t Ping : {40u, 60u, 0u, 50u}) Stats.AddPing(Ping);
    assert(Stats.AveragePing() == 50 && Stats.PingMax == 60 && Stats.AverageJitter() == 15);
    Stats.AddHit(EVerdict::TooLate, true);
    Stats.AddHit(EVerdict::Fair, false);
    assert(Stats.Hits == 2 && Stats.TooLate == 1 && Stats.Refused == 1 && Stats.IsNotable(120));
    Stats.ResetPeriod();
    assert(!Stats.Hits && !Stats.PingSamples && Stats.PingLast == 50 && !Stats.IsNotable(120));
}

static void TestChugSplash()
{
    using FortChugSplash::CorrectionNormal;
    assert(CorrectionNormal(-85, {-83, 0, 0}) == FVector());
    assert(CorrectionNormal(-25, {-23, 90, 0}) == FVector());
    assert(CorrectionNormal(-85, {45, 0, 0}) == FVector());
    assert(CorrectionNormal(-85, {0, 90, 0}).Z > 0);
    assert(CorrectionNormal(NAN, {-23, 90, 0}) == FVector());
    for (float Yaw : {0.f, 90.f, 141.2f, -120.f})
    {
        const FRotator Launch(-30, Yaw, 0);
        const auto Normal = CorrectionNormal(275, Launch);
        assert(Normal == CorrectionNormal(-85, Launch));
        const auto V = Launch.ToDirection() * 4000;
        const auto Projected = V - Normal * (V.X * Normal.X + V.Y * Normal.Y + V.Z * Normal.Z);
        assert(Projected.Size2D() < 0.01f && Projected.Z < -1900);
    }
}

static void TestPickupRules()
{
    // Walking over ground loot includes the pawn capsule's vertical offset;
    // upstairs/adjacent loot and invalid coordinates are excluded.
    assert(FortPickup::InAutoPickupRange(FVector(0, 0, 96), FVector(100, 0, 30)));
    assert(!FortPickup::InAutoPickupRange(FVector(), FVector(136, 0, 0)));
    assert(!FortPickup::InAutoPickupRange(FVector(), FVector(0, 0, 141)));
    assert(!FortPickup::InAutoPickupRange(FVector(), FVector(NAN, 0, 0)));
    assert(FortPickup::ScatterOffset(0, 1) == FVector());
    for (int32 Count : {2, 3, 8, 12, 24}) for (int32 I = 0; I < Count; ++I)
        for (int32 J = 0; J < I; ++J)
            assert(FVector::Distance2D(FortPickup::ScatterOffset(I, Count), FortPickup::ScatterOffset(J, Count)) > 75);

    // A pickup read recently and far beyond the active radius of every player is skipped unread.
    const std::vector<std::pair<int32, FVector>> Players{{1, FVector()}, {2, FVector(50000, 0, 0)}};
    const FVector Far(0, 30000, 0);
    assert(FortPickup::IsCachedFarFromPlayers(Far, 1000, 1999, Players));
    assert(!FortPickup::IsCachedFarFromPlayers(Far, 1000, 2000, Players));    // Expired: read it again.
    assert(!FortPickup::IsCachedFarFromPlayers(Far, 0, 500, Players));        // Never read.
    assert(!FortPickup::IsCachedFarFromPlayers(Far, 1000, 999, Players));     // Clock went back.
    assert(!FortPickup::IsCachedFarFromPlayers(FVector(0, 16000, 0), 1000, 1500, Players)); // Inside the margin.
    assert(!FortPickup::IsCachedFarFromPlayers(FVector(NAN, 0, 0), 1000, 1500, Players));
    assert(FortPickup::IsCachedFarFromPlayers(Far, 1000, 1500, std::vector<std::pair<int32, FVector>>{}));
}

static int32 CountOf(const std::vector<FLootDrop>& Drops, uint64 Item)
{
    for (const auto& Drop : Drops) if (Drop.Item == Item) return Drop.Count;
    return 0;
}

static void TestLootSelection()
{
    constexpr uint64 Chest = 1, Unused = 2, ChestPackage = 10, Consumables = 11, Rifle = 100, Ammo = 101, Bandage = 102, Shield = 103;
    FRandomStream Random(42);
    FLootTables Tables;
    // One weapon, its ammo and a consumable call rolled twice; the zero-weight tier never wins.
    Tables.Reset({{Chest, 0.0f, Unused, 9.0f, {1, 1, 1}, {1, 1, 1}, {1, 1, 1}}, {Chest, 1.0f, ChestPackage, 3.0f, {1, 1, 1}, {1, 1, 1}, {1, 1, 1}}},
        {{ChestPackage, 1.0f, 1, 0, 0, Rifle}, {ChestPackage, 1.0f, 30, 1, 0, Ammo}, {ChestPackage, 1.0f, 2, 2, Consumables, 0},
            {Consumables, 1.0f, 5, 0, 0, Bandage}});
    for (int32 Roll = 0; Roll < 20; ++Roll)
    {
        const auto Drops = Tables.PickLootDrops(Chest, Random);
        assert(Drops.size() == 3 && CountOf(Drops, Rifle) == 1 && CountOf(Drops, Ammo) == 30 && CountOf(Drops, Bandage) == 10);
    }
    assert(Tables.PickLootDrops(Unused, Random).empty());

    // Minimums stop at the drop count; extra drops go by weight up to each maximum.
    Tables.Reset({{Chest, 1.0f, ChestPackage, 1.0f, {1, 1}, {1, 1}, {1, 1}}}, {{ChestPackage, 1.0f, 1, 0, 0, Rifle}, {ChestPackage, 1.0f, 1, 1, 0, Shield}});
    auto Drops = Tables.PickLootDrops(Chest, Random);
    assert(Drops.size() == 1 && CountOf(Drops, Rifle) == 1);
    Tables.Reset({{Chest, 1.0f, ChestPackage, 3.0f, {1, 1}, {1, 0}, {1, -1}}}, {{ChestPackage, 1.0f, 1, 0, 0, Rifle}, {ChestPackage, 1.0f, 1, 1, 0, Shield}});
    Drops = Tables.PickLootDrops(Chest, Random);
    assert(CountOf(Drops, Rifle) == 1 && CountOf(Drops, Shield) == 2);

    // A package calling itself ends at the depth limit.
    Tables.Reset({{Chest, 1.0f, ChestPackage, 1.0f, {}, {}, {}}}, {{ChestPackage, 1.0f, 1, 0, ChestPackage, 0}});
    assert(Tables.PickLootDrops(Chest, Random).empty());

    assert(CalculateStackSpace(5, 10, 6) == 1 && CalculateStackSpace(0, 3, 1) == 1 && CalculateStackSpace(0, 3, 0) == 3);
    assert(CalculateStackSpace(10, 1, 5) == 0 && CalculateStackSpace(0, -1, 5) == 0);
    // RemoveInventoryItem: a negative count takes the whole stack, and a stack never goes below zero.
    assert(CalculateRemainingStackCount(5, 1) == 4 && CalculateRemainingStackCount(5, 5) == 0);
    assert(CalculateRemainingStackCount(5, 9) == 0 && CalculateRemainingStackCount(5, -1) == 0 && CalculateRemainingStackCount(5, 0) == 5);
    const FVector Turned = RotateVector(FRotator(0.0f, 90.0f, 0.0f), FVector(100.0f, 0.0f, 50.0f));
    assert(std::fabs(Turned.X) < 0.01f && std::fabs(Turned.Y - 100.0f) < 0.01f && std::fabs(Turned.Z - 50.0f) < 0.01f);
}

// APlayerController::CurrentInputStack entries are TWeakObjectPtr {ObjectIndex, SerialNumber}.
static void TestWeakObjectArray(const FRemoteMemory& Memory)
{
    const int32 Entries[] = {7, 1, 42, 3, 5, 9};
    const FScriptArrayView Stack{reinterpret_cast<FRemoteAddress>(Entries), 2, 3};
    const auto Address = reinterpret_cast<FRemoteAddress>(&Stack);
    assert(IsObjectInWeakObjectArray(Memory, Address, 7) && IsObjectInWeakObjectArray(Memory, Address, 42));
    // Serial numbers and slack past ArrayNum are not object indices.
    assert(!IsObjectInWeakObjectArray(Memory, Address, 1) && !IsObjectInWeakObjectArray(Memory, Address, 5));
    assert(!IsObjectInWeakObjectArray(Memory, Address, InvalidIndex));
    const FScriptArrayView Empty{reinterpret_cast<FRemoteAddress>(Entries), 0, 3};
    assert(!IsObjectInWeakObjectArray(Memory, reinterpret_cast<FRemoteAddress>(&Empty), 7));
    const FScriptArrayView Corrupt{reinterpret_cast<FRemoteAddress>(Entries), -4, 3};
    assert(!IsObjectInWeakObjectArray(Memory, reinterpret_cast<FRemoteAddress>(&Corrupt), 7));
}

static void TestPlayerUpkeep()
{
    std::map<FRemoteAddress, int> Roster;
    for (int I = 1; I <= 100; ++I) Roster[I] = I;
    FFortPlayerUpkeep Work;
    uint64 Time = 0;
    std::vector<int> Visited;
    const auto Run = [&](uint64 Cost) {
        Work.Run(Roster, [&] { return Time; }, [&](FRemoteAddress, int Player) {
            Visited.push_back(Player);
            Time += Cost;
        });
    };
    Run(0);
    assert(Visited.empty());
    Work.Begin();
    for (int Frame = 1; Frame <= 25; ++Frame)
    {
        Run(0);
        assert(Visited.size() == size_t(Frame * 4) && Work.Pending() == (Frame < 25));
    }
    for (int I = 0; I < 100; ++I) assert(Visited[I] == I + 1);
    Visited.clear();
    Work.Begin();
    Run(3);
    assert(Visited.size() == 1);
    Roster.erase(1);
    Roster.erase(2);
    Work.Begin(); // A slow pass must keep its place even across the next periodic tick.
    Run(1);
    assert((Visited == std::vector<int>{1, 3, 4}));
    Roster.clear();
    Run(0);
    assert(!Work.Pending());
}

static void TestAliveControllers(const FRemoteMemory& Memory)
{
    FRemoteAddress Players[101];
    for (size_t I = 0; I < 101; ++I) Players[I] = I + 1;
    FScriptArrayView Alive{reinterpret_cast<FRemoteAddress>(Players), 100, 101};
    const auto Address = reinterpret_cast<FRemoteAddress>(&Alive);
    assert(!RemoveAliveController(Memory, Address, 101));
    const auto Before = FRemoteTraffic::Get();
    assert(RemoveAliveController(Memory, Address, 1));
    assert(FRemoteTraffic::Get().Reads - Before.Reads == 2 && FRemoteTraffic::Get().Writes - Before.Writes == 2);
    assert(Alive.ArrayNum == 99 && Alive.ArrayMax == 101 && Players[99] == 0 && Players[100] == 101);
    for (size_t I = 0; I < 99; ++I) assert(Players[I] == I + 2);
    assert(RemoveAliveController(Memory, Address, 52) && Players[49] == 51 && Players[50] == 53);
    assert(RemoveAliveController(Memory, Address, 100) && Players[96] == 99 && Players[97] == 0);
    Alive.ArrayNum = 102;
    assert(!RemoveAliveController(Memory, Address, 2) && Players[0] == 2);
}

// A remote owner receives FFortItemList changes only when the host moves its keys.
static void TestDuoMarkers(const FRemoteMemory& Memory)
{
    using namespace FortDuoMarkers;
    assert(SameTeam(3, 3) && !SameTeam(3, 4) && !SameTeam(0, 0) && !SameTeam(255, 255));
    uint8 Storage[Size * Limit]{}, Marker[Size]{};
    FScriptArrayView Array{};
    int32 Key = 0;
    auto Apply = [&](uint64 Value, uint8 Kind) {
        std::memcpy(Marker + Id, &Value, sizeof(Value));
        Marker[Type] = Kind;
        return Update(Memory, reinterpret_cast<FRemoteAddress>(&Array), reinterpret_cast<FRemoteAddress>(&Key),
            Value, Kind ? Marker : nullptr, [&](FRemoteAddress, int32 Bytes) {
                assert(Bytes <= static_cast<int32>(sizeof(Storage)));
                return reinterpret_cast<FRemoteAddress>(Storage);
            });
    };
    const uint64 First = 262, Next = First + (1ULL << 32);
    assert(Apply(First, 1) && Array.ArrayNum == 1 && Key == 1);
    assert(Storage[IncludeSquad] && Storage[0] == 255 && !Marker[IncludeSquad]);
    assert(Apply(Next, 1) && Array.ArrayNum == 1 && Key == 2);
    assert(Apply(First, 0) && Key == 2 && Array.ArrayNum == 1);
    assert(Apply(Next + 1, 2) && Array.ArrayNum == 2);
    assert(Apply(Next, 0) && Array.ArrayNum == 1 && Storage[Type] == 2);
    assert(Apply(Next + 1, 0) && Array.ArrayNum == 0 && Key == 5);
    for (int i = 0; i < Limit; ++i) assert(Apply(First + i, 3));
    assert(!Apply(999, 3) && Array.ArrayNum == Limit);
    assert(Apply(First, 0) && Apply(999, 3));
}

static void TestFastArrayDirty(const FRemoteMemory& Memory)
{
    int32 ArrayKey = 0, EntryKey = InvalidIndex;
    const auto Array = reinterpret_cast<FRemoteAddress>(&ArrayKey), Entry = reinterpret_cast<FRemoteAddress>(&EntryKey);
    // Added or removed entry: only the list's key moves; the server's writer gives a new entry its ID.
    assert(MarkFastArrayDirty(Memory, Array) && ArrayKey == 1 && EntryKey == InvalidIndex);
    // Entry changed in place (count, loaded ammo): its key and the list's key.
    assert(MarkFastArrayDirty(Memory, Array, Entry) && ArrayKey == 2 && EntryKey == 0);
    assert(MarkFastArrayDirty(Memory, Array, Entry) && ArrayKey == 3 && EntryKey == 1);
    // INDEX_NONE means "never sent" in a connection's base state: the list's key skips it, entry keys simply wrap.
    ArrayKey = -2;
    assert(MarkFastArrayDirty(Memory, Array) && ArrayKey == 0);
    ArrayKey = std::numeric_limits<int32>::max(); EntryKey = std::numeric_limits<int32>::max();
    assert(MarkFastArrayDirty(Memory, Array, Entry) && ArrayKey == std::numeric_limits<int32>::min() &&
        EntryKey == std::numeric_limits<int32>::min());
    assert(!MarkFastArrayDirty(Memory, InvalidRemoteAddress, Entry) && EntryKey == std::numeric_limits<int32>::min());
}

static void TestLobbyURL()
{
    std::set<FRemoteAddress> Owned;
    const auto Allocate = [&](size_t Size) {
        const auto Address = reinterpret_cast<FRemoteAddress>(std::malloc(Size));
        if (Address) Owned.insert(Address);
        return Address;
    };
    const auto Free = [&](FRemoteAddress Address) { assert(Owned.erase(Address) == 1); std::free(reinterpret_cast<void*>(Address)); };
    const auto Read = [](FRemoteAddress Address, void* Data, size_t Size) { std::memcpy(Data, reinterpret_cast<void*>(Address), Size); return true; };
    const auto Write = [](FRemoteAddress Address, const void* Data, size_t Size) { std::memcpy(reinterpret_cast<void*>(Address), Data, Size); return true; };
    const auto Text = [&](const std::u16string& Value) {
        auto Data = Allocate((Value.size() + 1) * 2);
        Write(Data, Value.c_str(), (Value.size() + 1) * 2);
        return FMacURLString{Data, int32(Value.size() + 1), int32(Value.size() + 1)};
    };
    FMacLobbyURL URL;
    URL.Host = Text(u"127.0.0.1"); URL.Map = Text(u"/Game/Maps/Frontend"); URL.Port = 7777; URL.Valid = 1;
    const auto ExistingOption = Text(u"EncryptionToken=local");
    URL.Options = Allocate(sizeof(ExistingOption)); URL.OptionNum = URL.OptionMax = 1;
    Write(URL.Options, &ExistingOption, sizeof(ExistingOption));
    const auto Address = reinterpret_cast<FRemoteAddress>(&URL);
    const auto Original = URL;
    URL.Port = 8888;
    assert(ConvertMacLobbyURL(Address, Read, Write, Allocate, Free) == EMacLobbyURLResult::Unchanged);
    URL.Port = 7777;
    URL.OptionNum = 33;
    assert(ConvertMacLobbyURL(Address, Read, Write, Allocate, Free) == EMacLobbyURLResult::Failed);
    URL = Original;
    unsigned AllocationCount = 0;
    assert(ConvertMacLobbyURL(Address, Read, Write, [&](size_t Size) {
        return ++AllocationCount == 3 ? FRemoteAddress(0) : Allocate(Size);
    }, Free) == EMacLobbyURLResult::Failed);
    assert(std::memcmp(&URL, &Original, sizeof(URL)) == 0 && Owned.size() == 4);
    assert(ConvertMacLobbyURL(Address, Read, Write, Allocate, Free) == EMacLobbyURLResult::Converted);
    assert(URL.Host.Data == 0 && URL.Host.Num == 0 && URL.Valid == 1 && URL.Port == 7777);
    assert(std::u16string(reinterpret_cast<char16_t*>(URL.Map.Data)) == u"/Game/Athena/Apollo/Maps/Apollo_Terrain");
    const auto* Options = reinterpret_cast<FMacURLString*>(URL.Options);
    assert(URL.OptionNum == 2 && Options[0].Data == ExistingOption.Data);
    assert(std::u16string(reinterpret_cast<char16_t*>(Options[1].Data)) == u"listen");
    Free(URL.Map.Data); Free(Options[0].Data); Free(Options[1].Data); Free(URL.Options);
    assert(Owned.empty());

    // A dedicated server's player also asks to log in as a spectator only.
    FMacLobbyURL Dedicated;
    Dedicated.Host = Text(u"127.0.0.1"); Dedicated.Map = Text(u"/Game/Maps/Frontend"); Dedicated.Port = 7777; Dedicated.Valid = 1;
    const auto DedicatedAddress = reinterpret_cast<FRemoteAddress>(&Dedicated);
    assert(ConvertMacLobbyURL(DedicatedAddress, Read, Write, Allocate, Free, true) == EMacLobbyURLResult::Converted);
    const auto* DedicatedOptions = reinterpret_cast<FMacURLString*>(Dedicated.Options);
    assert(Dedicated.Port == 7777);
    assert(Dedicated.OptionNum == 2 && std::u16string(reinterpret_cast<char16_t*>(DedicatedOptions[0].Data)) == u"listen" &&
        std::u16string(reinterpret_cast<char16_t*>(DedicatedOptions[1].Data)) == u"SpectatorOnly=1");
    Free(Dedicated.Map.Data); Free(DedicatedOptions[0].Data); Free(DedicatedOptions[1].Data); Free(Dedicated.Options);
    assert(Owned.empty());

    // A second server slot listens on its own port; a port below 1024 is refused.
    FMacLobbyURL Slot;
    Slot.Host = Text(u"127.0.0.1"); Slot.Map = Text(u"/Game/Maps/Frontend"); Slot.Port = 7777; Slot.Valid = 1;
    const auto SlotAddress = reinterpret_cast<FRemoteAddress>(&Slot);
    assert(ConvertMacLobbyURL(SlotAddress, Read, Write, Allocate, Free, true, 80) == EMacLobbyURLResult::Failed);
    assert(ConvertMacLobbyURL(SlotAddress, Read, Write, Allocate, Free, true, 7778) == EMacLobbyURLResult::Converted && Slot.Port == 7778);
    const auto* SlotOptions = reinterpret_cast<FMacURLString*>(Slot.Options);
    Free(Slot.Map.Data); Free(SlotOptions[0].Data); Free(SlotOptions[1].Data); Free(Slot.Options);
    assert(Owned.empty());
}

static const char16_t TestLiteral[] = u"FortMacRuntimeLiteral✓";

// The flood Blueprint enables and moves the season's water-level POIs through two
// empty Mac stubs; their replacements must store the replicated server state.
static void TestDynamicFoundations()
{
    using namespace FortMacFoundation;
    alignas(16) uint8 Foundation[0xe90]{};
    ApplyEnabled(Foundation, true);
    assert(Foundation[EnabledStateOffset] == Enabled && Foundation[RepDataOffset + 0x18] == Enabled);
    ApplyEnabled(Foundation, false);
    assert(Foundation[EnabledStateOffset] == Disabled && Foundation[RepDataOffset + 0x18] == Disabled);
    // Enabling must not invent a transform: an all-zero payload keeps the authored placement.
    for (int Index = 0; Index < 0x18; ++Index) assert(Foundation[RepDataOffset + Index] == 0);

    // Yaw 90 at (100, -200, 300): FQuat(0, 0, sin 45, cos 45).
    const float Half = std::sqrt(0.5f);
    const FTransformData Moved{{0.0f, 0.0f, Half, Half}, {100.0f, -200.0f, 300.0f}, 0.0f, {1.0f, 1.0f, 1.0f}, 0.0f};
    ApplyTransform(Foundation, Moved);
    assert(!std::memcmp(Foundation + TransformOffset, &Moved, sizeof(Moved)));
    const auto& Data = FortMacMap::Field<FRepData>(Foundation, RepDataOffset);
    assert(std::fabs(Data.Yaw - 90.0f) < 0.01f && std::fabs(Data.Pitch) < 0.01f && std::fabs(Data.Roll) < 0.01f);
    assert(Data.Translation[0] == 100.0f && Data.Translation[1] == -200.0f && Data.Translation[2] == 300.0f);
    assert(Foundation[EnabledStateOffset] == Disabled); // a move alone keeps the enable state

    // FRotator(30, 0, 45).Quaternion() converts back to pitch 30, roll 45.
    const FRepData Tilted = RotatorFromQuat(-0.3696438f, -0.2391176f, -0.0990458f, 0.8923991f);
    assert(std::fabs(Tilted.Pitch - 30.0f) < 0.01f && std::fabs(Tilted.Yaw) < 0.01f && std::fabs(Tilted.Roll - 45.0f) < 0.01f);
}

// The shipped TickFlush never replicates actors: guests stayed on the loading screen
// with only RPC channels. The host's flush must run the graph for its own server driver only.
static bool FakeIsServer(void* Driver) { return FortMacMap::Field<void*>(Driver, 0x88) == nullptr; }

static void TestServerReplication()
{
    using namespace FortMacReplication;
    constexpr uintptr_t Base = 0x100000000;
    constexpr uint64_t GameName = 0x11a, BeaconName = 0x2b4;
    void* DriverTable[TickFlushSlot + IsServerSlot]{};
    void* GraphTable[ServerReplicateActorsSlot + 1]{};
    DriverTable[TickFlushSlot] = reinterpret_cast<void*>(Base + TickFlushRVA);
    DriverTable[IsServerSlot] = reinterpret_cast<void*>(&FakeIsServer);
    GraphTable[ServerReplicateActorsSlot] = reinterpret_cast<void*>(Base + ServerReplicateActorsRVA);
    alignas(16) uint8 Driver[0x6f0]{}, Graph[0x40]{}, Connection[0x10]{};
    FortMacMap::Field<void**>(Driver, 0) = DriverTable;
    FortMacMap::Field<void**>(Graph, 0) = GraphTable;
    FortMacMap::Field<uint64_t>(Driver, NetDriverNameOffset) = GameName;
    FortMacMap::Field<void*>(Driver, ReplicationDriverOffset) = Graph;

    // Alone in the match: no guest to replicate to yet.
    assert(GraphToReplicate(Driver, GameName) == nullptr);
    FortMacMap::Field<int32_t>(Driver, ClientConnectionCountOffset) = 1;
    assert(GraphToReplicate(Driver, GameName) == Graph);
    // A beacon or a demo driver shares the flush but is not the match's game driver.
    assert(GraphToReplicate(Driver, BeaconName) == nullptr);
    // The same Mac later joining someone else: its game driver is a client.
    FortMacMap::Field<void*>(Driver, 0x88) = Connection;
    assert(GraphToReplicate(Driver, GameName) == nullptr);
    FortMacMap::Field<void*>(Driver, 0x88) = nullptr;
    FortMacMap::Field<void*>(Driver, ReplicationDriverOffset) = nullptr;
    assert(GraphToReplicate(Driver, GameName) == nullptr);

    // The flush is only rerouted over the verified engine functions, and only once.
    int Replacement = 0;
    assert(!RouteTickFlush(Driver, Base, &Replacement)); // no replication graph
    FortMacMap::Field<void*>(Driver, ReplicationDriverOffset) = Graph;
    GraphTable[ServerReplicateActorsSlot] = reinterpret_cast<void*>(Base + 0x1a23bc0);
    assert(!RouteTickFlush(Driver, Base, &Replacement) && DriverTable[TickFlushSlot] == reinterpret_cast<void*>(Base + TickFlushRVA));
    GraphTable[ServerReplicateActorsSlot] = reinterpret_cast<void*>(Base + ServerReplicateActorsRVA);
    assert(!RouteTickFlush(Driver, Base + 0x1000, &Replacement)); // another executable layout
    assert(RouteTickFlush(Driver, Base, &Replacement) && DriverTable[TickFlushSlot] == &Replacement);
    assert(RouteTickFlush(Driver, Base, &Replacement) && DriverTable[TickFlushSlot] == &Replacement);
}

struct FTestPossessionController
{
    void** VTable;
    void* Pawn;
    void* AcknowledgedPawn;
    unsigned Acknowledgements = 0;
};

static bool FakeValidatePossession(void* Controller, void* Pawn)
{
    return !Pawn || static_cast<FTestPossessionController*>(Controller)->Pawn == Pawn;
}

static void FakeRetainedAcknowledgePossession(void* Controller, void* Pawn)
{
    auto& State = *static_cast<FTestPossessionController*>(Controller);
    State.AcknowledgedPawn = Pawn;
    ++State.Acknowledgements;
}

// A guest's validated RPC must reach the retained PlayerController method.
// Routing its Athena override must not acknowledge a pawn before that RPC arrives.
static void TestGuestPossessionAcknowledgement()
{
    using namespace FortMacReplication;
    const uintptr_t Base = reinterpret_cast<uintptr_t>(&FakeRetainedAcknowledgePossession) - PlayerAcknowledgePossessionRVA;
    void* Table[AcknowledgePossessionSlot + 2]{};
    int Pawn = 1, PreviousPawn = 2, OtherPawn = 3, NextSlot = 4;
    Table[AcknowledgePossessionSlot - 1] = reinterpret_cast<void*>(&FakeValidatePossession);
    Table[AcknowledgePossessionSlot] = reinterpret_cast<void*>(Base + AthenaAcknowledgePossessionRVA);
    Table[AcknowledgePossessionSlot + 1] = &NextSlot;
    FTestPossessionController Controller{Table, &Pawn, &PreviousPawn};
    FTestPossessionController OtherController{Table, &OtherPawn, nullptr};

    assert(RouteAcknowledgePossession(Table, Base));
    assert(Controller.Pawn == &Pawn && Controller.AcknowledgedPawn == &PreviousPawn && Controller.Acknowledgements == 0);
    assert(Table[AcknowledgePossessionSlot - 1] == reinterpret_cast<void*>(&FakeValidatePossession));
    assert(Table[AcknowledgePossessionSlot + 1] == &NextSlot);
    assert(Virtual<bool(*)(void*, void*)>(&Controller, AcknowledgePossessionSlot - 1)(&Controller, &Pawn));
    assert(!Virtual<bool(*)(void*, void*)>(&Controller, AcknowledgePossessionSlot - 1)(&Controller, &OtherPawn));

    Virtual<void(*)(void*, void*)>(&Controller, AcknowledgePossessionSlot)(&Controller, &Pawn);
    assert(Controller.AcknowledgedPawn == &Pawn && Controller.Pawn == &Pawn && Controller.Acknowledgements == 1);
    assert(OtherController.AcknowledgedPawn == nullptr && OtherController.Pawn == &OtherPawn && OtherController.Acknowledgements == 0);
    Virtual<void(*)(void*, void*)>(&OtherController, AcknowledgePossessionSlot)(&OtherController, &OtherPawn);
    assert(OtherController.AcknowledgedPawn == &OtherPawn && OtherController.Acknowledgements == 1);
    assert(Controller.AcknowledgedPawn == &Pawn && Controller.Acknowledgements == 1);

    // Reinstalling across matches keeps the route without firing it.
    assert(RouteAcknowledgePossession(Table, Base));
    assert(Controller.Acknowledgements == 1 && OtherController.Acknowledgements == 1);
    assert(Table[AcknowledgePossessionSlot] == reinterpret_cast<void*>(&FakeRetainedAcknowledgePossession));

    // The native method also clears the acknowledgement on a validated null pawn.
    assert(Virtual<bool(*)(void*, void*)>(&Controller, AcknowledgePossessionSlot - 1)(&Controller, nullptr));
    Virtual<void(*)(void*, void*)>(&Controller, AcknowledgePossessionSlot)(&Controller, nullptr);
    assert(Controller.AcknowledgedPawn == nullptr && Controller.Pawn == &Pawn && Controller.Acknowledgements == 2);
    assert(OtherController.AcknowledgedPawn == &OtherPawn && OtherController.Acknowledgements == 1);

    // A different executable layout or an unexpected override is left intact.
    assert(!RouteAcknowledgePossession(Table, Base + 0x1000));
    assert(Table[AcknowledgePossessionSlot] == reinterpret_cast<void*>(&FakeRetainedAcknowledgePossession));
    void* Unexpected = reinterpret_cast<void*>(Base + AthenaAcknowledgePossessionRVA + 1);
    Table[AcknowledgePossessionSlot] = Unexpected;
    assert(!RouteAcknowledgePossession(Table, Base));
    assert(Table[AcknowledgePossessionSlot] == Unexpected);
    assert(Table[AcknowledgePossessionSlot - 1] == reinterpret_cast<void*>(&FakeValidatePossession));
    assert(Table[AcknowledgePossessionSlot + 1] == &NextSlot);
}

// The host's side of a guest's ability request: the engine body that this client
// compiled out, driven here against a fake ability system component.
struct FTestAbilityCalls
{
    int32_t ActivatedHandle = -1, RejectedHandle = -1;
    int16_t ActivatedKey = 0, RejectedKey = 0;
    const void* TriggerEventData = nullptr;
    uint8_t InputFlagsDuringActivation = 0, RetriggerDuringActivation = 0;
    bool bSucceed = true;
    unsigned Activations = 0, Rejections = 0;
    void* RefusedAbility = nullptr;
    int16_t RefusedKey = 0;
};
static FTestAbilityCalls AbilityCalls;
static uint8_t* AbilitySpecs = nullptr;

static bool FakeTryActivateAbility(void*, int32_t Handle, FortMacAbilities::FPredictionKey Key, void** OutInstance, void* OnEnded,
    const void* TriggerEventData)
{
    ++AbilityCalls.Activations;
    AbilityCalls.ActivatedHandle = Handle;
    AbilityCalls.ActivatedKey = Key.Current;
    AbilityCalls.TriggerEventData = TriggerEventData;
    AbilityCalls.InputFlagsDuringActivation = FortMacMap::Field<uint8_t>(FortMacAbilities::FindSpec(AbilitySpecs - FortMacAbilities::ActivatableItemsOffset, Handle),
        FortMacAbilities::SpecInputFlagsOffset);
    void* Ability = FortMacMap::Field<void*>(FortMacAbilities::FindSpec(AbilitySpecs - FortMacAbilities::ActivatableItemsOffset, Handle),
        FortMacAbilities::SpecAbilityOffset);
    AbilityCalls.RetriggerDuringActivation = FortMacMap::Field<uint8_t>(Ability, FortMacAbilities::AbilityRetriggerOffset);
    assert(OutInstance && !OnEnded);
    return AbilityCalls.bSucceed;
}

static void FakeRejectAbility(void*, int32_t Handle, int16_t PredictionKey)
{
    ++AbilityCalls.Rejections;
    AbilityCalls.RejectedHandle = Handle;
    AbilityCalls.RejectedKey = PredictionKey;
}

static void TestAbilityActivation()
{
    using namespace FortMacAbilities;
    const FNatives Natives{&FakeTryActivateAbility, &FakeRejectAbility,
        [](void* System, void* Ability, int16_t Key, bool bActive) {
            assert(System == AbilitySpecs - ActivatableItemsOffset && !bActive);
            AbilityCalls.RefusedAbility = Ability;
            AbilityCalls.RefusedKey = Key;
        }};
    alignas(16) uint8_t AbilitySystem[ActivatableItemsOffset + 0x10]{};
    alignas(16) uint8_t Specs[3 * SpecStride]{};
    alignas(16) uint8_t PickaxeAbility[0x200]{}, ServerOnlyAbility[0x200]{};
    AbilitySpecs = AbilitySystem + ActivatableItemsOffset;
    FortMacMap::Field<uint8_t*>(AbilitySystem, ActivatableItemsOffset) = Specs;
    FortMacMap::Field<int32_t>(AbilitySystem, ActivatableItemsOffset + sizeof(void*)) = 3;
    const int32_t Handles[] = {11, 12, 13};
    for (int Index = 0; Index < 3; ++Index) FortMacMap::Field<int32_t>(Specs + Index * SpecStride, SpecHandleOffset) = Handles[Index];
    FortMacMap::Field<void*>(Specs, SpecAbilityOffset) = PickaxeAbility;
    FortMacMap::Field<void*>(Specs + SpecStride, SpecAbilityOffset) = ServerOnlyAbility;
    PickaxeAbility[AbilityNetSecurityPolicyOffset] = ClientOrServer;
    ServerOnlyAbility[AbilityNetSecurityPolicyOffset] = ServerOnlyExecution;
    Specs[SpecInputFlagsOffset] = 0x4; // PendingRemove, which activation must keep
    FPredictionKey Key{};
    Key.Current = 37;
    int TriggerEventData = 0;

    // A granted ability runs on the host with the guest's own prediction key, input held.
    assert(FindSpec(AbilitySystem, 12) == Specs + SpecStride && FindSpec(AbilitySystem, 99) == nullptr);
    ServerTryActivateAbility(AbilitySystem, 11, Key, &TriggerEventData, Natives);
    assert(AbilityCalls.Activations == 1 && AbilityCalls.Rejections == 0);
    assert(AbilityCalls.ActivatedHandle == 11 && AbilityCalls.ActivatedKey == 37 && AbilityCalls.TriggerEventData == &TriggerEventData);
    assert(AbilityCalls.InputFlagsDuringActivation == (0x4 | SpecInputPressedBit) && Specs[SpecInputFlagsOffset] == (0x4 | SpecInputPressedBit));

    // A refused activation is answered with the same key and releases the input.
    AbilityCalls.bSucceed = false;
    Key.Current = 38;
    ServerTryActivateAbility(AbilitySystem, 11, Key, nullptr, Natives);
    assert(AbilityCalls.Activations == 2 && AbilityCalls.Rejections == 1);
    assert(AbilityCalls.RefusedAbility == PickaxeAbility && AbilityCalls.RefusedKey == Key.Current);
    assert(AbilityCalls.RejectedHandle == 11 && AbilityCalls.RejectedKey == 38 && Specs[SpecInputFlagsOffset] == 0x4);

    // Server-only abilities, unknown handles and empty specs never run for a client.
    AbilityCalls.bSucceed = true;
    ServerTryActivateAbility(AbilitySystem, 12, Key, nullptr, Natives);
    assert(AbilityCalls.Activations == 2 && AbilityCalls.Rejections == 2 && AbilityCalls.RejectedHandle == 12);
    ServerOnlyAbility[AbilityNetSecurityPolicyOffset] = ServerOnly;
    ServerTryActivateAbility(AbilitySystem, 12, Key, nullptr, Natives);
    ServerTryActivateAbility(AbilitySystem, 13, Key, nullptr, Natives);
    ServerTryActivateAbility(AbilitySystem, 99, Key, nullptr, Natives);
    assert(AbilityCalls.Activations == 2 && AbilityCalls.Rejections == 5 && AbilityCalls.RejectedHandle == 99);
    assert(Specs[SpecStride + SpecInputFlagsOffset] == 0 && Specs[2 * SpecStride + SpecInputFlagsOffset] == 0);

    // A spec that only terminates on the server may still be started by its client.
    ServerOnlyAbility[AbilityNetSecurityPolicyOffset] = ServerOnlyTermination;
    ServerTryActivateAbility(AbilitySystem, 12, Key, nullptr, Natives);
    assert(AbilityCalls.Activations == 3 && AbilityCalls.ActivatedHandle == 12 && AbilityCalls.Rejections == 5);

    // The guest's next shot while the server's instance still runs: the engine ends that instance and starts the new one.
    PickaxeAbility[AbilityInstancingPolicyOffset] = InstancedPerActor;
    PickaxeAbility[AbilityRetriggerOffset] = 0;
    Specs[SpecActiveCountOffset] = 1;
    ServerTryActivateAbility(AbilitySystem, 11, Key, nullptr, Natives);
    assert(AbilityCalls.Activations == 4 && AbilityCalls.ActivatedHandle == 11 && AbilityCalls.RetriggerDuringActivation == 1);
    assert(PickaxeAbility[AbilityRetriggerOffset] == 0 && AbilityCalls.Rejections == 5);
    // An idle spec activates as it always did, and the ability's own setting is kept.
    Specs[SpecActiveCountOffset] = 0;
    ServerTryActivateAbility(AbilitySystem, 11, Key, nullptr, Natives);
    assert(AbilityCalls.Activations == 5 && AbilityCalls.RetriggerDuringActivation == 0 && PickaxeAbility[AbilityRetriggerOffset] == 0);

    // A shot the server's longer weapon swap blocked: the swap ends and the same key fires once more.
    static unsigned Swaps = 0;
    FNatives SwapNatives = Natives;
    SwapNatives.FinishWeaponSwap = [](void* System) {
        assert(System == AbilitySpecs - ActivatableItemsOffset);
        ++Swaps;
        AbilityCalls.bSucceed = true;
        return true;
    };
    AbilityCalls.bSucceed = false;
    Key.Current = 41;
    ServerTryActivateAbility(AbilitySystem, 11, Key, nullptr, SwapNatives);
    assert(Swaps == 1 && AbilityCalls.Activations == 7 && AbilityCalls.ActivatedKey == 41 && AbilityCalls.Rejections == 5);
    assert(Specs[SpecInputFlagsOffset] & SpecInputPressedBit);
    // Nothing to finish: refused and answered as before, with a single attempt.
    SwapNatives.FinishWeaponSwap = [](void*) { ++Swaps; return false; };
    AbilityCalls.bSucceed = false;
    Key.Current = 42;
    ServerTryActivateAbility(AbilitySystem, 11, Key, nullptr, SwapNatives);
    assert(Swaps == 2 && AbilityCalls.Activations == 8 && AbilityCalls.Rejections == 6 && AbilityCalls.RejectedKey == 42);
    AbilityCalls.bSucceed = true;
}

static void TestPickaxeAttachment()
{
    constexpr FRemoteAddress Pickaxe = 0x100000, Previous = 0x200000;
    // A native attach and a fast switch back must never replay the pickaxe notification.
    static_assert(GetPickaxeAttachment(Pickaxe, Pickaxe, Pickaxe, false) == EPickaxeAttachment::Attached);
    static_assert(GetPickaxeAttachment(Pickaxe, Previous, Pickaxe, false) == EPickaxeAttachment::Stale);
    static_assert(GetPickaxeAttachment(Pickaxe, Pickaxe, Pickaxe, true) == EPickaxeAttachment::Stale);
    static_assert(GetPickaxeAttachment(0, 0, 0, false) == EPickaxeAttachment::Stale);
    // Retain the fallback if the pawn selected the pickaxe but hasn't attached it yet.
    static_assert(GetPickaxeAttachment(Pickaxe, Pickaxe, Previous, false) == EPickaxeAttachment::NeedsNotify);
    static_assert(GetPickaxeAttachment(Pickaxe, Pickaxe, 0, false) == EPickaxeAttachment::NeedsNotify);
}

struct FTestHitMesh
{
    mutable uint8 Mode = 0, Visibility = 2;
    mutable int Writes = 0;
    bool bReadable = true, bValid = true;
    explicit operator bool() const { return bValid; }
    bool IsA(std::string_view) const { return false; }
    bool HasProperty(std::string_view) const { return false; }
    bool SetBoolProperty(std::string_view, bool) const { assert(false); return false; }
    bool GetBoolProperty(std::string_view) const { return false; }
    template<class T> T GetProperty(std::string_view Name) const { assert(Name == "VisibilityBasedAnimTickOption"); return Visibility; }
    void SetProperty(std::string_view Name, uint8 Value) const { assert(Name == "VisibilityBasedAnimTickOption"); Visibility = Value; }
    bool InvokeFunction(std::string_view Name, void* Value, size_t Size) const
    {
        assert(Size == 1);
        if (Name == "GetCollisionEnabled") { *static_cast<uint8*>(Value) = Mode; return bReadable; }
        assert(Name == "SetCollisionEnabled");
        Mode = *static_cast<uint8*>(Value);
        ++Writes;
        return true;
    }
};

static void TestProjectileHits()
{
    using namespace FortMacProjectileHits;
    static_assert(sizeof(TouchSignature) == 37 && sizeof(BeginPlaySignature) == 37);
    static_assert(TouchSlot == 215 && BeginPlaySlot == 102 && IsLocallyControlledSlot == 219 && SetCollisionProfileNameSlot == 201);
    // BeginPlay of the listen player's shot (flags seen live: 0x90) gets the bot's server detection.
    assert(ShouldDetectOwnHits(Authority, 0x90, false, true));
    // Guests' shots wait for their report; bots' shots and predicted copies already have their path.
    assert(!ShouldDetectOwnHits(Authority, 0x90, false, false));
    assert(!ShouldDetectOwnHits(Authority, 0xb0, false, true));
    assert(!ShouldDetectOwnHits(Authority, 0x90, true, true));
    assert(!ShouldDetectOwnHits(1, 0x90, false, true));
    // Its touches then play the shooter's part: blocking hits (walls) and pawn overlaps. A
    // PlayableBoundsVolume overlap seen live used up the shot and the bot behind it took nothing.
    assert(ClassifyTouch(Authority, 0xb0, true, true, PawnChannel) == ETouch::Report);
    assert(ClassifyTouch(Authority, 0xb0, true, false, 0) == ETouch::Report);
    assert(ClassifyTouch(Authority, 0xb0, true, false, PawnChannel) == ETouch::Report);
    assert(ClassifyTouch(Authority, 0xb0, true, true, 1) == ETouch::Ignore);
    assert(ClassifyTouch(Authority, 0xb0, true, true, 0xff) == ETouch::Ignore);
    // Already marked or mid-hit: the shipped handler decides.
    assert(ClassifyTouch(Authority, 0xb1, true, true, PawnChannel) == ETouch::Shipped);
    assert(ClassifyTouch(Authority, 0xb2, true, false, 0) == ETouch::Shipped);
    // A guest's shot on the host, its own copy on the guest, and a shot that waits for a report.
    assert(ClassifyTouch(Authority, 0xb0, false, true, 1) == ETouch::Shipped);
    assert(ClassifyTouch(1, 0xb1, true, true, 1) == ETouch::Shipped);
    assert(ClassifyTouch(Authority, 0x90, true, true, PawnChannel) == ETouch::Shipped);
}

static void TestDamageNumbers()
{
    using namespace FortMacDamageNumbers;
    using FortMacMap::Field;
    alignas(16) uint8_t Shooter[0xf70]{}, First[0xc20]{}, Second[0xc20]{}, Set[0x90]{}, OtherSet[0x90]{};
    Shooter[Role] = First[Role] = Second[Role] = Authority;
    Field<void*>(First, HealthSet) = Set;
    Field<void*>(Second, HealthSet) = OtherSet;
    float& HP = Field<float>(Set, Health);
    float& Armor = Field<float>(Set, Shield);
    float& Number = Field<float>(Shooter, Magnitude);
    void*& Hit = Field<void*>(Shooter, HitActor);
    FBatch Batch{};
    auto Begin = [&] {
        Shooter[Pending] = 1;
        Hit = First;
        Number = 200;
        Batch.Check(Shooter, BeginRPC, true);
        Batch.Remember(FTarget::Capture(First));
    };
    auto Flush = [&] { return Batch.Check(Shooter, FlushRPC, true); };

    HP = Armor = 100;
    Begin();
    Armor -= 40;
    Batch.Remember(FTarget::Capture(First));
    Armor -= 30;
    assert(Flush() && Number == 70 && HP == 100 && Armor == 30);
    assert(!Flush());

    // No cap on a real 200. A genuine fractional hit also keeps native rounding.
    Begin();
    Number = 10.5f;
    Armor -= 10.5f;
    assert(!Flush() && Number == 10.5f);
    HP = Armor = 100;
    Begin();
    HP = Armor = 0;
    assert(!Flush() && Number == 200);

    // Two targets in one batch. Use only the retained target's loss,
    // including the part of the hit which went through the shield.
    HP = 100;
    Armor = 30;
    Field<float>(OtherSet, Health) = 100;
    Begin();
    Batch.Remember(FTarget::Capture(Second));
    Field<float>(OtherSet, Health) -= 75;
    Armor = 0;
    HP -= 40;
    assert(Flush() && Number == 70);
    Begin();
    assert(Flush() && Number == 0);
    Begin();
    Number = 10;
    HP -= 15;
    assert(Flush() && Number == 15);
    Begin();
    HP = 100;
    First[DownedFlags] = DownedBit;
    assert(Flush() && Number == 45);
    Begin();
    HP = 0;
    assert(Flush() && Number == 100);

    // No samples may carry over to a later shot or to an unrelated cue.
    HP = 100;
    Begin();
    Hit = Second;
    assert(!Flush() && Number == 200);
    Begin();
    Shooter[Pending] = 0;
    assert(!Flush() && Number == 200);
    Begin();
    Field<void*>(First, HealthSet) = OtherSet;
    assert(!Flush() && Number == 200);
    Field<void*>(First, HealthSet) = Set;
    Begin();
    HP = NAN;
    assert(!Flush() && Number == 200);
    HP = 100;
    Begin();
    Batch.Check(Shooter, UnwindRPC, true);
    assert(!Flush() && Number == 200);
    Batch.Check(Shooter, BeginRPC, false);
    Batch.Remember(FTarget::Capture(First));
    assert(!Flush() && Number == 200);
    Begin();
    assert(!Batch.Check(Shooter, 0, true));
    assert(!Batch.Check(Second, FlushRPC, true) && !Flush());
    Shooter[Role] = 2;
    Begin();
    HP = 30;
    assert(!Flush() && Number == 200);
}

static void TestQueuedDamageNumbers()
{
    using namespace FortMacDamageNumbers;
    using FortMacMap::Field;
    alignas(16) uint8_t Shooter[0xf70]{}, Pawn[0xc20]{}, Set[0x90]{}, Cue[0x168]{};
    alignas(16) uint8_t Items[2 * AttributeStride]{}, Property[0x30]{};
    constexpr FDamageNames Names{11, 12, 13, 14};
    Shooter[Role] = Pawn[Role] = Authority;
    Shooter[Pending] = 1;
    Field<void*>(Pawn, HealthSet) = Set;
    float& HP = Field<float>(Set, Health);
    float& Armor = Field<float>(Set, Shield);
    float& Raw = Field<float>(Cue, RawMagnitude);
    float& Display = Field<float>(Shooter, Magnitude);
    float& Other = Field<float>(Shooter, OtherMagnitude);
    void*& Hit = Field<void*>(Shooter, HitActor);
    void*& OtherHit = Field<void*>(Shooter, OtherHitActor);
    int System, Unrelated;
    FBatch Queue{};

    // A direct hit outside ServerAbilityRPCBatch, including shield break.
    HP = 100;
    Armor = 8;
    FEffect Direct{&System, FTarget::Capture(Pawn)};
    HP -= 12;
    Armor = 0;
    Field<uint64_t>(Cue, 0) = Names.Shielded;
    Field<int32_t>(Cue, 0x10) = 1;
    Raw = 70;
    Field<void*>(Cue, CueSystem) = &Unrelated;
    Direct.OnCue(Cue, Names, Queue);
    assert(Raw == 70 && !Queue.Count);
    Field<void*>(Cue, CueSystem) = &System;
    Direct.OnCue(Cue, Names, Queue);
    assert(Raw == 20 && Queue.Count == 1 && HP == 88 && Armor == 0);
    Raw = 70;
    Direct.OnCue(Cue, Names, Queue);
    assert(Raw == 0); // duplicate cue, no further health loss

    // Local cue batching starts only NOW. The native merge can overwrite
    // the first slot with the second one just before sending the number.
    Hit = OtherHit = Pawn;
    Display = Other = 200;
    Queue.Check(Shooter, BeginCues, true);
    assert(Queue.Check(Shooter, FlushCues, true) && Other == 20);
    Other = 200;
    Queue.Check(Shooter, BeginCues, true);
    assert(!Queue.Check(Shooter, FlushCues, true) && Other == 200);
    Queue.Remember(FTarget::Capture(Pawn));
    HP -= 20;
    Display = 20;
    Other = 0;
    Queue.Check(Shooter, BeginCues, true);
    assert(Queue.Check(Shooter, FlushCues, true) && Other == 20);
    Display = Other = 200;

    // Only the Damage attribute on the cosmetic spec is adjusted. Two
    // effects in one queue contribute 7 + 13, not the two raw magnitudes.
    Cue[CueType] = 1;
    Field<uint8_t*>(Cue, ModifiedAttributes) = Items;
    Field<int32_t>(Cue, ModifiedAttributes + 8) = 2;
    Field<void*>(Items + AttributeStride, 0x10) = Property;
    Field<uint64_t>(Property, 0x28) = Names.Attribute;
    float& Damage = Field<float>(Items + AttributeStride, AttributeMagnitude);
    Field<float>(Items, AttributeMagnitude) = 42;
    for (float Loss : {7.f, 13.f})
    {
        FEffect Effect{&System, FTarget::Capture(Pawn)};
        HP -= Loss;
        Damage = 200;
        Effect.OnCue(Cue, Names, Queue);
        assert(Damage == Loss && Field<float>(Items, AttributeMagnitude) == 42);
    }
    OtherHit = &Unrelated;
    Queue.Check(Shooter, BeginCues, true);
    assert(Queue.Check(Shooter, FlushCues, true) && Display == 20 && Other == 200);

    // A lethal hit on 20 HP may occupy only the second slot. A separate
    // non-damage cue in the same effect must not consume the sample.
    HP = 20;
    FEffect Lethal{&System, FTarget::Capture(Pawn)};
    HP = 0;
    uint64_t Tags[]{77, 78};
    Cue[CueType] = 0;
    Field<uint64_t*>(Cue, 8) = Tags;
    Field<int32_t>(Cue, 0x10) = 2;
    Raw = 200;
    Lethal.OnCue(Cue, Names, Queue);
    assert(Raw == 200 && !Queue.Count);
    Tags[1] = Names.Physical;
    Lethal.OnCue(Cue, Names, Queue);
    assert(Raw == 20);
    Hit = nullptr;
    OtherHit = Pawn;
    Queue.Check(Shooter, BeginCues, true);
    assert(Queue.Check(Shooter, FlushCues, true) && Other == 20);

    // A delayed flush must not include a separate hit or a heal after
    // the last damage cue. Exercise both native output slots.
    for (float Loss : {40.f, 180.f})
    {
        HP = Armor = 100;
        FEffect Shot{&System, FTarget::Capture(Pawn)};
        Armor = Loss == 40 ? 60 : 0;
        HP = Loss == 40 ? 100 : 20;
        Raw = 200;
        FBatch RPC{};
        RPC.Check(Shooter, BeginRPC, true);
        RPC.Remember(Shot.Target);
        Shot.OnCue(Cue, Names, Queue, &RPC);
        assert(Raw == Loss);
        HP = Loss == 40 ? 0 : 100;
        Armor = Loss == 40 ? 0 : 60;
        Hit = Pawn;
        OtherHit = Loss == 40 ? nullptr : Pawn;
        Display = Other = Raw;
        Queue.Check(Shooter, BeginCues, true);
        Queue.Check(Shooter, FlushCues, true);
        assert((OtherHit ? Other : Display) == Loss);
        Display = Other = 99;
        assert(RPC.Check(Shooter, FlushRPC, true));
        assert((OtherHit ? Other : Display) == Loss);
    }

    // An unrelated shooter flushing a different victim must not evict
    // this victim's anonymous sample from the same manager queue.
    HP = Armor = 100;
    FEffect Anonymous{&System, FTarget::Capture(Pawn)};
    Armor -= 40;
    Raw = 200;
    Anonymous.OnCue(Cue, Names, Queue);
    alignas(16) uint8_t Bystander[0xf70]{};
    Bystander[Role] = Authority;
    Bystander[Pending] = 1;
    Field<void*>(Bystander, HitActor) = &Unrelated;
    Field<float>(Bystander, Magnitude) = 55;
    Queue.Check(Bystander, BeginCues, true);
    assert(!Queue.Check(Bystander, FlushCues, true));
    assert(Field<float>(Bystander, Magnitude) == 55);
    // An inactive secondary slot can retain a victim pointer.
    Field<void*>(Bystander, OtherHitActor) = Pawn;
    Field<float>(Bystander, OtherMagnitude) = 0;
    Queue.Check(Bystander, BeginCues, true);
    assert(!Queue.Check(Bystander, FlushCues, true));
    assert(Queue.Count == 1);
    Field<void*>(Bystander, HitActor) = Pawn;
    Field<float>(Bystander, Magnitude) = 0;
    Field<void*>(Bystander, OtherHitActor) = &Unrelated;
    Field<float>(Bystander, OtherMagnitude) = 55;
    Queue.Check(Bystander, BeginCues, true);
    assert(!Queue.Check(Bystander, FlushCues, true));
    assert(Queue.Count == 1);
    Hit = Pawn;
    OtherHit = nullptr;
    Display = 200;
    Queue.Check(Shooter, BeginCues, true);
    Queue.Check(Shooter, FlushCues, true);
    assert(Display == 40 && Queue.Count == 0);

    // Anonymous cues, two active RPC sources, or one RPC with two pellets.
    alignas(16) uint8_t Guest[0xf70]{};
    Guest[Role] = Authority;
    for (int Mode : {0, 1, 2, 3})
    {
        HP = Armor = 100;
        Hit = Pawn;
        OtherHit = nullptr;
        FBatch A{}, B{};
        A.Check(Shooter, BeginRPC, true);
        B.Check(Guest, BeginRPC, true);
        auto Apply = [&](FBatch* Source, float HealthAfter, float ShieldAfter) {
            FEffect Shot{&System, FTarget::Capture(Pawn)};
            if (Source) Source->Remember(Shot.Target);
            HP = HealthAfter;
            Armor = ShieldAfter;
            Raw = 200;
            Shot.OnCue(Cue, Names, Queue, Source);
        };
        const bool Pellets = Mode == 2;
        Apply(Mode ? &A : nullptr, 100, Pellets ? 93 : 60);
        Display = Raw;
        Apply(Pellets ? &A : Mode == 1 ? &B : nullptr, Pellets ? 100 : 0, Pellets ? 80 : 0);
        if (Mode == 1) Display = 200;
        Queue.Check(Shooter, BeginCues, true);
        Queue.Check(Shooter, FlushCues, true);
        assert(Display == (Pellets ? 20 : 40));
        if (Mode == 1)
        {
            Guest[Pending] = 1;
            Field<void*>(Guest, HitActor) = Pawn;
            Field<float>(Guest, Magnitude) = 200;
            Queue.Check(Guest, BeginCues, true);
            assert(Queue.Check(Guest, FlushCues, true));
            assert(Field<float>(Guest, Magnitude) == 160);
        }
    }

    // One inner hit, with or without separate outer losses before and after.
    for (bool EarlyInner : {false, true})
    for (float LateOuter : {0.f, 20.f})
    for (float Extra : {0.f, 10.f})
    {
        FBatch RPC{}, PendingQueue{};
        RPC.Check(Shooter, BeginRPC, true);
        HP = 100;
        Armor = 0;
        FEffect Outer{&System, FTarget::Capture(Pawn)};
        HP -= Extra;
        FEffect Middle{&System, FTarget::Capture(Pawn), &Outer};
        FEffect Inner{&System, FTarget::Capture(Pawn), &Middle};
        if (!EarlyInner) HP -= 40;
        Raw = 200;
        Inner.OnCue(Cue, Names, PendingQueue, &RPC);
        assert(Raw == (EarlyInner ? 0 : 40));
        if (EarlyInner) HP -= 40;
        Inner.Finish(PendingQueue, RPC);
        Raw = 200;
        Middle.OnCue(Cue, Names, PendingQueue, &RPC);
        assert(Raw == 0);
        Middle.Finish(PendingQueue, RPC);
        HP -= Extra;
        Raw = 200;
        Outer.OnCue(Cue, Names, PendingQueue, &RPC);
        assert(Raw == 2 * Extra);
        // Only an outer cue with no independent damage can be resolved late.
        if (!Extra) HP -= LateOuter;
        Outer.Finish(PendingQueue, RPC);
        const float Expected = 40 + (Extra ? 2 * Extra : LateOuter);
        Hit = Pawn;
        OtherHit = nullptr;
        Display = 200;
        RPC.Check(Shooter, FlushRPC, true);
        assert(Display == Expected);
        Display = 200;
        PendingQueue.Check(Shooter, BeginCues, true);
        PendingQueue.Check(Shooter, FlushCues, true);
        assert(Display == Expected);
    }

    // An early cue can be zero when copied into either native slot.
    for (bool Second : {false, true})
    for (float Initial : {0.f, 200.f})
    for (int Mode : {0, 1, 2, 3, 4})
    {
        FBatch RPC{}, PendingQueue{};
        RPC.Check(Shooter, BeginRPC, true);
        HP = Armor = 100;
        auto Fire = [&](float Loss, bool Early, bool Duplicate) {
            FEffect Shot{&System, FTarget::Capture(Pawn)};
            RPC.Remember(Shot.Target);
            if (!Early) Armor -= Loss;
            Raw = 200;
            Shot.OnCue(Cue, Names, PendingQueue, &RPC);
            assert(Raw == (Early ? 0 : Loss));
            if (Early) Armor -= Loss;
            if (Duplicate)
            {
                Raw = 200;
                Shot.OnCue(Cue, Names, PendingQueue, &RPC);
            }
            Shot.Finish(PendingQueue, RPC);
        };
        if (Mode == 3) { Fire(7, true, false); Fire(13, false, false); }
        else Fire(Mode == 1 ? 0 : 40, Mode != 2, Mode == 2 || Mode == 4);
        Armor = 0; // unrelated loss after the effect
        Hit = Second ? nullptr : Pawn;
        OtherHit = Second ? Pawn : nullptr;
        float& Slot = Second ? Other : Display;
        for (bool Manager : {false, true})
        {
            Slot = Mode == 2 || Mode == 4 ? 200 : Initial;
            if (Manager) PendingQueue.Check(Shooter, BeginCues, true);
            (Manager ? PendingQueue : RPC).Check(Shooter, Manager ? FlushCues : FlushRPC, true);
            assert(Slot == (Mode == 1 ? 0 : Mode == 3 ? 20 : 40));
        }
    }
}

static void TestDamageWithoutCue()
{
    using namespace FortMacDamageNumbers;
    using FortMacMap::Field;
    alignas(16) uint8_t Shooter[0xf70]{}, Pawn[0xc20]{}, Set[0x90]{};
    Shooter[Role] = Pawn[Role] = Authority;
    Shooter[Pending] = 1;
    Field<void*>(Pawn, HealthSet) = Set;
    auto& HP = Field<float>(Set, Health);
    auto& Armor = Field<float>(Set, Shield);
    int System;
    for (bool Second : {false, true})
    for (float Expected : {0.f, 40.f, 63.f, 110.f, 180.f, 200.f})
    {
        FBatch RPC{}, Queue{};
        HP = Armor = 100;
        RPC.Check(Shooter, BeginRPC, true);
        Field<void*>(Shooter, Second ? OtherHitActor : HitActor) = Pawn;
        Field<void*>(Shooter, Second ? HitActor : OtherHitActor) = nullptr;
        auto& Number = Field<float>(Shooter, Second ? OtherMagnitude : Magnitude);
        Number = Expected == 180 ? 40 : 200;
        for (int i = 0; i < 2; ++i)
        {
            FEffect Shot{&System, FTarget::Capture(Pawn)};
            RPC.Remember(Shot.Target);
            const float Loss = Expected / 2;
            HP -= Loss > Armor ? Loss - Armor : 0;
            Armor = Armor > Loss ? Armor - Loss : 0;
            Shot.Finish(Queue, RPC);
        }
        // A different event changes vitals before the native slot is sent.
        HP = Expected == 180 ? 100 : 0;
        Armor = Expected == 180 ? 60 : 0;
        RPC.Check(Shooter, FlushRPC, true);
        assert(Number == Expected);
        assert(!Queue.Count);
    }
    // Consecutive bursts on one pawn. Only one hit per burst lands.
    // The next hit crosses the shield, leaving 27 HP.
    HP = Armor = 100;
    FBatch RPC{}, Queue{};
    Field<void*>(Shooter, HitActor) = Pawn;
    Field<void*>(Shooter, OtherHitActor) = nullptr;
    auto& Display = Field<float>(Shooter, Magnitude);
    for (int i = 0; i < 4; ++i)
    {
        RPC.Check(Shooter, BeginRPC, true);
        Display = i < 3 ? 63 : 200;
        FEffect Outer{&System, FTarget::Capture(Pawn)};
        RPC.Remember(Outer.Target);
        FEffect Hit{&System, FTarget::Capture(Pawn), &Outer};
        RPC.Remember(Hit.Target);
        if (i < 3) Armor -= 21;
        else { HP -= 110 - Armor; Armor = 0; }
        Hit.Finish(Queue, RPC);
        Outer.Finish(Queue, RPC);
        assert(RPC.Check(Shooter, FlushRPC, true));
        assert(Display == (i < 3 ? 21 : 110));
        assert(!RPC.Count && !Queue.Count);
    }
    assert(Armor == 0 && HP == 27);

}

static void TestGuestHitCollision()
{
    using FortHitCollision::RefreshGuest;
    struct FTestPawn
    {
        FTestHitMesh Mesh;
        bool bHidden = false, bDying = false, bDestroying = false, bDamage = true, bCollision = true;
        const FTestHitMesh& GetObjectProperty(std::string_view Name) const { assert(Name == "Mesh"); return Mesh; }
        bool GetBoolProperty(std::string_view Name) const
        {
            if (Name == "bHidden") return bHidden;
            if (Name == "bIsDying") return bDying;
            if (Name == "bActorIsBeingDestroyed") return bDestroying;
            if (Name == "bCanBeDamaged") return bDamage;
            if (Name == "bActorEnableCollision") return bCollision;
            assert(false);
            return false;
        }
    } Pawn{};
    auto& Mesh = Pawn.Mesh;
    assert(RefreshGuest(Pawn) && Mesh.Mode == 1 && Mesh.Visibility == 0);
    for (int I = 0; I < 10; ++I) assert(!RefreshGuest(Pawn));
    assert(Mesh.Writes == 1);
    Mesh.Mode = 0; // collision lost after possession
    assert(RefreshGuest(Pawn) && Mesh.Mode == 1 && Mesh.Writes == 2);
    Mesh.Mode = 2;
    assert(RefreshGuest(Pawn) && Mesh.Mode == 3 && !RefreshGuest(Pawn));
    Mesh.Mode = 0;
    Mesh.bReadable = false;
    assert(!RefreshGuest(Pawn));
    Mesh.bReadable = true;
    for (auto* Flag : {&Pawn.bHidden, &Pawn.bDying, &Pawn.bDestroying, &Pawn.bDamage, &Pawn.bCollision, &Mesh.bValid})
    {
        *Flag = !*Flag;
        assert(!RefreshGuest(Pawn));
        *Flag = !*Flag;
    }
    assert(Mesh.Mode == 0 && Mesh.Writes == 3);
}

static void TestGuestSmoothing()
{
    using namespace FortGuestSmoothing;
    // The host draws a guest over the time a guest's game draws the host: 0.1 s and 0.05 s,
    // not the listen-server 0.04 s and 0.033 s that a frame of 40 ms already cancels.
    static_assert(ListenServerSeconds(0.1f, 0.04f, DefaultLocationSeconds) == 0.1f);
    static_assert(ListenServerSeconds(0.05f, 0.033f, DefaultRotationSeconds) == 0.05f);
    // Values Fortnite tuned stay theirs; a longer listen-server time is never shortened.
    static_assert(ListenServerSeconds(0.12f, 0.04f, DefaultLocationSeconds) == 0.12f);
    static_assert(ListenServerSeconds(0.1f, 0.2f, DefaultLocationSeconds) == 0.2f);
    // An unreadable or absurd simulated-proxy time falls back to the engine default.
    static_assert(ListenServerSeconds(0.0f, 0.04f, DefaultLocationSeconds) == DefaultLocationSeconds);
    static_assert(ListenServerSeconds(-1.0f, 0.0f, DefaultRotationSeconds) == DefaultRotationSeconds);
    static_assert(ListenServerSeconds(30.0f, 0.04f, DefaultLocationSeconds) == DefaultLocationSeconds);
    static_assert(ListenServerSeconds(0.1f, 30.0f, DefaultLocationSeconds) == 0.1f);
    assert(ListenServerSeconds(std::nanf(""), 0.04f, DefaultLocationSeconds) == DefaultLocationSeconds);
    assert(ListenServerSeconds(0.1f, std::nanf(""), DefaultLocationSeconds) == 0.1f);
    // Only a disabled smoothing mode changes, and only to the engine's exponential default.
    static_assert(SmoothingMode(ENetworkSmoothing::Disabled) == ENetworkSmoothing::Exponential);
    static_assert(SmoothingMode(ENetworkSmoothing::Linear) == ENetworkSmoothing::Linear);
    static_assert(SmoothingMode(ENetworkSmoothing::Exponential) == ENetworkSmoothing::Exponential);
    static_assert(SmoothingMode(ENetworkSmoothing::Replay) == ENetworkSmoothing::Replay);
}

// The host's maps draw each squad member at its latent CurrentLocation/CurrentYaw.
// The host fills only those from the pawns; the replicated fields stay the server's.
static bool FakeInitConnect() { return true; }
static bool FakeJoinGuard() { return false; }

static void TestJoinGuard()
{
    using namespace FortMacJoinGuard;
    // The relay the launcher opens, and the rest of 127.0.0.0/8.
    static_assert(IsLoopbackHost(u"127.0.0.1") && IsLoopbackHost(u"127.255.0.9") && IsLoopbackHost(u"127.0.0.0"));
    // A host's own address, a LAN or a name: the redirect that would show it the guest's IP.
    static_assert(!IsLoopbackHost(u"203.0.113.7") && !IsLoopbackHost(u"192.168.1.20") && !IsLoopbackHost(u"10.0.0.1"));
    static_assert(!IsLoopbackHost(u"evil.example") && !IsLoopbackHost(u"localhost") && !IsLoopbackHost(u""));
    // Spellings a resolver reads as another address: octal (0127 = 87), shortened, hex, bare number.
    static_assert(!IsLoopbackHost(u"0127.0.0.1") && !IsLoopbackHost(u"127.0.0.01") && !IsLoopbackHost(u"127.1"));
    static_assert(!IsLoopbackHost(u"0x7f.0.0.1") && !IsLoopbackHost(u"2130706433") && !IsLoopbackHost(u"127.0.0.1.evil.example"));
    static_assert(!IsLoopbackHost(u"127.0.0.256") && !IsLoopbackHost(u"127.0.0.") && !IsLoopbackHost(u".127.0.0.1"));
    static_assert(!IsLoopbackHost(u"127..0.1") && !IsLoopbackHost(u"127.0.0.1.") && !IsLoopbackHost(u" 127.0.0.1"));
    static_assert(!IsLoopbackHost(u"[::1]") && !IsLoopbackHost(u"::1") && !IsLoopbackHost(u"127.0.0.1:7777"));
    // The guard reads FString.Num characters, so an embedded terminator cannot hide a suffix.
    static_assert(!IsLoopbackHost(std::u16string_view(u"127.0.0.1\0evil", 14)));

    // Both IpNetDriver tables are routed together, or neither when one does not hold the shipped function.
    const uintptr_t Base = reinterpret_cast<uintptr_t>(&FakeInitConnect) - InitConnectRVA;
    void* Guard = reinterpret_cast<void*>(&FakeJoinGuard);
    void* First[InitConnectSlot + 2]{}, *Second[InitConnectSlot + 2]{};
    int Neighbour = 0;
    First[InitConnectSlot] = Second[InitConnectSlot] = reinterpret_cast<void*>(&FakeInitConnect);
    First[InitConnectSlot + 1] = Second[InitConnectSlot - 1] = &Neighbour;
    void** Unknown[] = {First, nullptr};
    assert(!RouteInitConnect(Unknown, 2, Base, Guard) && First[InitConnectSlot] == reinterpret_cast<void*>(&FakeInitConnect));
    Second[InitConnectSlot] = &Neighbour;
    void** Tables[] = {First, Second};
    assert(!RouteInitConnect(Tables, 2, Base, Guard) && First[InitConnectSlot] == reinterpret_cast<void*>(&FakeInitConnect));
    Second[InitConnectSlot] = reinterpret_cast<void*>(&FakeInitConnect);
    assert(RouteInitConnect(Tables, 2, Base, Guard));
    assert(First[InitConnectSlot] == Guard && Second[InitConnectSlot] == Guard);
    assert(First[InitConnectSlot + 1] == &Neighbour && Second[InitConnectSlot - 1] == &Neighbour);
    assert(RouteInitConnect(Tables, 2, Base, Guard)); // a second install keeps the guard
    assert(First[InitConnectSlot] == Guard && Second[InitConnectSlot] == Guard);
}

// A guest's join after a match this game hosted: the host's own join binding is
// still on OnPendingNetGameConnectionCreated and would close the new connection.
static void TestStaleJoinHandlers()
{
    using namespace FortMacJoinGuard;
    constexpr uintptr_t Handler = 0x13161ce0, Other = 0x1234;
    struct FFakeInstance { alignas(16) uint8_t Bytes[0x60]{}; uint64_t Handle = 0; void* User = nullptr; bool bDestroyed = false; };
    alignas(16) uint8_t GameInstance[GameInstanceJoinHandleOffset + 8]{};
    auto Make = [&](FFakeInstance& Instance, uintptr_t Method, uintptr_t Adjustment, uint64_t Handle, void* User) {
        std::memcpy(Instance.Bytes + InstanceMethodOffset, &Method, sizeof(Method));
        std::memcpy(Instance.Bytes + InstanceAdjustmentOffset, &Adjustment, sizeof(Adjustment));
        Instance.Handle = Handle; Instance.User = User;
    };
    FFakeInstance HostedJoin, CurrentJoin, OtherListener, Adjusted, Orphan;
    Make(HostedJoin, Handler, 0, 7, GameInstance);      // bound when this game hosted
    Make(OtherListener, Other, 0, 8, GameInstance);     // another system's listener
    Make(Adjusted, Handler, 8, 9, GameInstance);        // not the game instance method itself
    Make(Orphan, Handler, 0, 10, nullptr);              // its game instance is gone
    Make(CurrentJoin, Handler, 0, 11, GameInstance);    // this join
    const uint64_t Current = 11;
    std::memcpy(GameInstance + GameInstanceJoinHandleOffset, &Current, sizeof(Current));
    FFakeInstance* All[] = {&HostedJoin, &OtherListener, &Adjusted, &Orphan, &CurrentJoin};
    alignas(16) uint8_t Small[0x10]{}; // a one-unit binding: its memory ends before any method pointer
    FDelegateSlot Slots[7]{};
    for (int Index = 0; Index < 5; ++Index) Slots[Index] = {All[Index]->Bytes, InstanceUnits, 0};
    Slots[5] = {nullptr, 0, 0}; // an emptied slot awaiting compaction
    Slots[6] = {Small, 1, 0};
    FInvocationList List{Slots, 7, 7, 0, 0};
    struct FOps {
        FFakeInstance** All; int Compacted = 0;
        FFakeInstance* Find(void* Bytes) { for (int Index = 0; Index < 5; ++Index) if (All[Index]->Bytes == Bytes) return All[Index]; return nullptr; }
        void* User(void* Instance) { return Find(Instance)->User; }
        uint64_t Handle(void* Instance) { return Find(Instance)->Handle; }
        uint64_t CurrentHandle(void* Owner) { uint64_t Value; std::memcpy(&Value, static_cast<uint8_t*>(Owner) + GameInstanceJoinHandleOffset, 8); return Value; }
        void Unbind(FDelegateSlot& Slot) { Find(Slot.Instance)->bDestroyed = true; Slot.Instance = nullptr; Slot.Size = 0; }
        void Compact(FInvocationList&) { ++Compacted; }
    } Ops{All};

    // Never during a broadcast: the engine compacts after it, and the lock forbids removals.
    List.LockCount = 1;
    assert(PruneStaleJoinHandlers(List, Handler, Ops) == 0 && !HostedJoin.bDestroyed && Ops.Compacted == 0);
    List.LockCount = 0;
    assert(PruneStaleJoinHandlers(List, Handler, Ops) == 2);
    assert(HostedJoin.bDestroyed && Orphan.bDestroyed);
    assert(!CurrentJoin.bDestroyed && !OtherListener.bDestroyed && !Adjusted.bDestroyed);
    assert(Slots[0].Size == 0 && Slots[3].Size == 0 && Slots[4].Size == 6 && Ops.Compacted == 1);
    // A first join (nothing hosted before) leaves everything bound and compacts nothing.
    assert(PruneStaleJoinHandlers(List, Handler, Ops) == 0 && Ops.Compacted == 1);
    FInvocationList Empty{nullptr, 0, 0, 0, 0};
    assert(PruneStaleJoinHandlers(Empty, Handler, Ops) == 0);
}

static void* GroupEmoteController = nullptr;
static void* GroupEmoteAsset = nullptr;
static float GroupEmoteRandom = 0;
static int GroupEmoteRequests = 0;

static void TestGroupEmote()
{
    using namespace FortMacGroupEmote;
    using namespace FortMacWeaponTrace;
    alignas(16) uint8_t Pawn[EmoteRandomNumOffset + 0x10]{}, Controller[ControllerFlagsOffset + 0x10]{};
    uint8_t Asset = 0;
    static bool bLocal;
    bLocal = false;
    void* Table[ServerPlayEmoteItemSlot + 1]{};
    Table[ServerPlayEmoteItemSlot] = reinterpret_cast<void*>(+[](void* InController, void* InAsset, float Random) {
        GroupEmoteController = InController; GroupEmoteAsset = InAsset; GroupEmoteRandom = Random; ++GroupEmoteRequests;
    });
    Table[IsLocalControllerSlot] = reinterpret_cast<void*>(+[](void*) { return bLocal; });
    void** TablePointer = Table;
    std::memcpy(Controller, &TablePointer, sizeof(TablePointer));
    const float Random = 0.25f;
    std::memcpy(Pawn + EmoteRandomNumOffset, &Random, sizeof(Random));
    Pawn[ActorRoleOffset] = RoleAuthority;

    PlayGroupEmote(nullptr, &Asset);
    PlayGroupEmote(Pawn, &Asset); // no controller
    void* ControllerPointer = Controller;
    std::memcpy(Pawn + PawnControllerOffset, &ControllerPointer, sizeof(ControllerPointer));
    PlayGroupEmote(Pawn, &Asset); // an AI controller
    assert(GroupEmoteRequests == 0);
    Controller[ControllerFlagsOffset] = PlayerControllerBit;
    PlayGroupEmote(Pawn, nullptr);
    Pawn[ActorRoleOffset] = RoleAutonomousProxy;
    PlayGroupEmote(Pawn, &Asset); // a client's copy of the ability
    assert(GroupEmoteRequests == 0);
    Pawn[ActorRoleOffset] = RoleAuthority;
    PlayGroupEmote(Pawn, &Asset);
    assert(GroupEmoteRequests == 1 && GroupEmoteController == Controller && GroupEmoteAsset == &Asset && GroupEmoteRandom == Random);

    // Only the listen player's own authority pawn walks to its partner as a client's does.
    assert(FollowerRole(Pawn) == RoleAuthority);
    bLocal = true;
    assert(FollowerRole(Pawn) == RoleAutonomousProxy);
    Pawn[ActorRoleOffset] = 1;
    assert(FollowerRole(Pawn) == 1);
}

static void TestTeamMapLocations()
{
    using namespace FortMacTeamMap;
    using FortMacMap::Field;
    alignas(16) uint8_t TeamPrivateInfo[MembersOffset + 0x10]{};
    alignas(16) uint8_t Members[3 * MemberStride]{};
    alignas(16) uint8_t Guest[0x100]{}, Leaving[0x100]{};
    Field<uint8_t*>(TeamPrivateInfo, MembersOffset) = Members;
    Field<int32_t>(TeamPrivateInfo, MembersOffset + sizeof(void*)) = 3;
    Leaving[ActorDestroyingOffset] = ActorDestroyingBit;
    void* Pawns[3] = {Guest, nullptr, Leaving};
    for (int Index = 0; Index < 3; ++Index)
    {
        uint8_t* Member = Members + Index * MemberStride;
        Field<FVector3>(Member, LastRepLocationOffset) = {100.0f * Index, -50.0f, 7.0f};
        Field<float>(Member, LastRepYawOffset) = 10.0f * Index;
        Field<uint8_t>(Member, PawnIsRelevantOffset) = 1;
    }
    const auto MemberPawn = [&](uint8_t* Member) { return Pawns[(Member - Members) / MemberStride]; };
    const auto LocationOf = [&](void* Pawn) { assert(Pawn == Guest); return FVector3{1250.0f, -3400.0f, 480.0f}; };
    const auto YawOf = [&](void* Pawn) { assert(Pawn == Guest); return 135.0f; };
    RefreshDrawnLocations(TeamPrivateInfo, MemberPawn, LocationOf, YawOf);

    // A member with a pawn is drawn where its pawn stands, facing where it faces.
    const auto& Drawn = Field<FVector3>(Members, CurrentLocationOffset);
    assert(Drawn.X == 1250.0f && Drawn.Y == -3400.0f && Drawn.Z == 480.0f);
    assert(Field<float>(Members, CurrentYawOffset) == 135.0f && Members[PawnIsRelevantOffset] == 1);
    // Without a live pawn (none yet, or being destroyed) it stays at its last replicated place.
    for (int Index = 1; Index < 3; ++Index)
    {
        uint8_t* Member = Members + Index * MemberStride;
        const auto& Kept = Field<FVector3>(Member, CurrentLocationOffset);
        assert(Kept.X == 100.0f * Index && Kept.Y == -50.0f && Kept.Z == 7.0f);
        assert(Field<float>(Member, CurrentYawOffset) == 10.0f * Index && Member[PawnIsRelevantOffset] == 0);
    }
    // The replicated fields the server update compares are never written.
    for (int Index = 0; Index < 3; ++Index)
    {
        const auto& Replicated = Field<FVector3>(Members + Index * MemberStride, LastRepLocationOffset);
        assert(Replicated.X == 100.0f * Index && Field<float>(Members + Index * MemberStride, LastRepYawOffset) == 10.0f * Index);
    }
}

// A squad entry the host adds: no replication ID yet, the member's squad and
// team, its id shared, and its own replication bytes in place of the source's.
static void TestGameMemberEntry()
{
    using namespace FortGameMembers;
    FPanelRegistration Registration;
    Registration.Start(true, 2, false);
    assert(Registration.Pending());
    Registration.Record(false);
    assert(Registration.Pending());
    Registration.Record(true);
    assert(!Registration.Pending());
    Registration.Start(true, 2, false);
    for (int i = 0; i < 3; ++i) Registration.Record(false);
    assert(!Registration.Pending());
    Registration.Start(true, 2, true);
    assert(!Registration.Pending());
    Registration.Start(true, 1, false);
    assert(!Registration.Pending());
    Registration.Start(false, 2, false);
    assert(!Registration.Pending());
    const FLayout Layout{0x38, 0xc, 0xd, 0x10};
    assert(Layout.IsValid());
    assert(!FLayout({0x30, 0xc, 0xd, 0x10}).IsValid());
    assert(!FLayout({0x38, 0x4, 0xd, 0x10}).IsValid());
    FUniqueIdBytes Id{};
    for (size_t Index = 0; Index < Id.size(); ++Index) Id[Index] = static_cast<uint8>(0x40 + Index);
    assert(ReadAddress(Id, UniqueIdObject) == 0x4f4e4d4c4b4a4948ull);
    const FScriptArrayView Bytes{0x123450, 7, 7};
    const auto Entry = MakeEntry(Layout, 3, 4, Id, Bytes);
    assert(Entry.size() == 0x38);
    for (int32 Index = 0; Index < SerializerItemSize; ++Index) assert(Entry[Index] == 0xff);
    assert(Entry[0xc] == 3 && Entry[0xd] == 4 && Entry[0xe] == 0 && Entry[0xf] == 0);
    assert(std::memcmp(Entry.data() + 0x10, Id.data(), UniqueIdReplicationBytes) == 0);
    FScriptArrayView Copied;
    std::memcpy(&Copied, Entry.data() + 0x10 + UniqueIdReplicationBytes, sizeof(Copied));
    assert(Copied.Data == Bytes.Data && Copied.ArrayNum == 7 && Copied.ArrayMax == 7);
}

// A duo or squad starts together: each teammate beside the first, never on it.
static void TestTeammateSpawn()
{
    const FVector Start(1000.0f, -2000.0f, -3360.0f);
    std::set<std::pair<int32, int32>> Seen;
    for (int32 Placed = 0; Placed < 8; ++Placed)
    {
        const FVector Spot = SpawnBesideTeammate(Start, Placed);
        assert(Spot.Z == Start.Z);
        const float Distance = std::hypot(Spot.X - Start.X, Spot.Y - Start.Y);
        assert(Distance >= 129.0f && Distance <= 261.0f);
        assert(Seen.insert({static_cast<int32>(Spot.X), static_cast<int32>(Spot.Y)}).second);
    }
    assert(SpawnBesideTeammate(Start, -1).X == SpawnBesideTeammate(Start, 0).X);
}

// The host player's quests: the launcher's file reads whole or not at all, each event counts once per objective name,
// a quest completes once its objectives reach their targets, and the report carries the match's counts.
static void TestPlayerQuests()
{
    FortQuests::FFeatWindow winner, teammate;
    assert(!winner.Defer(8, 5));
    winner.Sent(10);
    assert(winner.Defer(10, 5) && !teammate.Defer(10, 5));
    assert(!winner.Take(13.9f, false));
    assert(winner.Take(14, false) == 5 && !winner.Take(15, true));
    assert(!winner.Defer(20, 5));
    winner.Sent(21);
    assert(winner.Defer(22, 7) && winner.Take(22, true) == 7 && !winner.Take(26, true));
    FortQuests::FLanding first, second;
    assert(!first.Observe(false, true));
    assert(!first.Observe(true, false));
    assert(!first.Observe(false, false));
    assert(first.Observe(false, true));
    assert(!first.Observe(false, true) && !second.Observe(false, true));
    assert(!second.Observe(true, true) && second.Observe(false, true));
    using namespace FortQuests;
    std::istringstream File(
        "quest daily-1 31000 /Game/Athena/Items/Quests/DailyQuests/Quests/Quest_S12_Daily_Elim_Shotgun.Quest_S12_Daily_Elim_Shotgun\n"
        "objective daily-1 quest_s12_daily_elim_shotgun 1 3 kill weapon=shotgun\n"
        "quest card-1 14000 /Game/Athena/Items/Quests/PunchCards/Quest_S13_PunchCard_Elim_01.Quest_S13_PunchCard_Elim_01\n"
        "objective card-1 quest_s13_punchcard_elim 0 5 kill\n"
        "quest card-2 14000 /Game/Athena/Items/Quests/PunchCards/Quest_S13_PunchCard_Elim_02.Quest_S13_PunchCard_Elim_02\n"
        "objective card-2 quest_s13_punchcard_elim 0 25 kill\n"
        "quest far 31000 /Game/Far.Far\n"
        "objective far quest_far 0 1 kill minDistance=50\n"
        "quest wood 31000 /Game/Wood.Wood\n"
        "objective wood quest_wood 990 1000 harvest resource=wood\n");
    std::vector<FQuest> Quests;
    assert(ReadQuests(File, Quests) && Quests.size() == 5 && Quests[0].Xp == 31000 && Quests[0].Objectives[0].Progress == 1);
    assert(Quests[3].Objectives[0].MinDistance == 50 && Quests[4].Objectives[0].Resource == "wood");
    for (const char* Bad : {"objective nobody quest_x 0 1 kill\n", "quest a 1 /Engine/X.X\n", "quest a 1 /Game/X.X\nobjective a Quest_Upper 0 1 kill\n",
        "quest a 1 /Game/X.X\nobjective a quest_x 2 1 kill\n", "quest a 1 /Game/X.X\nobjective a quest_x 0 1 dance\n",
        "quest a 1 /Game/X.X\nobjective a quest_x 0 1 kill colour=red\n", "quest a 1 /Game/X.X\n"}) {
        std::istringstream Input(Bad);
        std::vector<FQuest> Kept(1);
        assert(!ReadQuests(Input, Kept) && Kept.size() == 1);
    }
    assert(WeaponCategory("WID_Shotgun_Standard_Athena_UC_Ore_T03") == "shotgun" && WeaponCategory("WID_Pistol_AutoHeavyPDW_Athena_R_Ore_T03") == "smg");
    assert(WeaponCategory("WID_Harvest_Pickaxe_Athena_C_T01") == "pickaxe" && WeaponCategory("WID_Launcher_Rocket_Athena_R_Ore_T03") == "explosive");
    assert(WeaponCategory("WID_Assault_AutoHigh_Athena_SR_Ore_T03") == "assault" && WeaponCategory("WID_Sniper_BoltAction_Scope_Athena_VR_Ore_T03") == "sniper");
    assert(WeaponRarity("WID_Shotgun_Standard_Athena_UC_Ore_T03") == "uncommon" && WeaponRarity("WID_Assault_AutoHigh_Athena_SR_Ore_T03") == "legendary");
    assert(WeaponRarity("WID_Harvest_Pickaxe_Athena_C_T01") == "common" && WeaponRarity("WID_Unknown").empty());

    FProgress Progress;
    Progress.Reset(Quests);
    FEvent Kill;
    Kill.Stat = EStat::Kill;
    Kill.Weapon = "shotgun";
    Kill.DistanceMeters = 10.0f;
    assert(Progress.Record(Kill).empty() && Progress.GetCount("quest_s13_punchcard_elim") == 1 && Progress.GetCount("quest_s12_daily_elim_shotgun") == 1);
    const auto Completed = Progress.Record(Kill);
    assert(Completed.size() == 1 && Completed[0]->Id == "daily-1" && Progress.Record(Kill).empty());
    Kill.Weapon = "sniper";
    Kill.DistanceMeters = 80.0f;
    const auto Far = Progress.Record(Kill);
    assert(Far.size() == 1 && Far[0]->Id == "far" && Progress.GetCount("quest_s12_daily_elim_shotgun") == 3);
    FEvent Harvest;
    Harvest.Stat = EStat::Harvest;
    Harvest.Resource = "stone";
    Harvest.Amount = 50;
    assert(Progress.Record(Harvest).empty() && Progress.GetCount("quest_wood") == 0);
    Harvest.Resource = "wood";
    assert(Progress.Record(Harvest).size() == 1);
    const auto Report = Progress.TakeReport();
    assert(Report && *Report == "{\"state\":\"quests\",\"objectives\":{\"quest_far\":1,\"quest_s12_daily_elim_shotgun\":3,\"quest_s13_punchcard_elim\":4,\"quest_wood\":50}}");
    assert(!Progress.TakeReport());
}

static void TestLootSharkRules()
{
    using namespace FortSharks;
    const FVector Center(10000, -2000, -1200);
    FortAI::FTraceResult Floor{};
    assert(!FortWater::AboveFloor(Floor, Center.Z, 250));
    Floor.bValid = Floor.bBlocking = true;
    Floor.Point.Z = Center.Z - 100;
    assert(FortWater::AboveFloor(Floor, Center.Z, 0)); // A pickup floats here.
    assert(!FortWater::AboveFloor(Floor, Center.Z, 250)); // Too shallow for a shark.
    Floor.Point.Z -= 200;
    assert(FortWater::AboveFloor(Floor, Center.Z, 250));
    assert(CanSpawnAt(Center, {}));
    assert(!CanSpawnAt(Center, {Center + FVector(4999, 0, 900)}));
    assert(!CanSpawnAt(Center, std::vector<FVector>(MaxSharks)));
    assert(!CanSpawnAt(FVector(NAN, 0, 0), {}));
    assert(InRange(Center, Center + FVector(1000, 0, 20), LureRadius));
    assert(!InRange(Center, Center + FVector(1000, 0, 20), 800));
    assert(!InRange(Center, Center + FVector(100, 0, 300), LureRadius));
    assert(!InRange(Center, Center + FVector(2501, 0, 0), LureRadius));
    assert(!InRange(Center, Center + FVector(300, 0, 0), BiteRadius));
    assert(InRange(Center, Center + FVector(180, 0, 40), BiteRadius));
}

// Every SaturnFN participant wears its own locker: the launcher's file must
// describe exactly the members it names, and a malformed one changes nothing.
static void TestPlayerCosmetics()
{
    using namespace FortPlayerCosmetics;
    const std::string Host(32, '1'), Guest(32, '2');
    std::istringstream File(
        Host + " item Character CID_Host\n" +
        Guest + " item Character CID_Guest\n" +
        Guest + " path Character /Game/Athena/Items/Cosmetics/Characters/CID_Guest.CID_Guest\n" +
        Guest + " style Character Parts Stage3\n" +
        Guest + " item Pickaxe Pickaxe_Guest\n" +
        "\n" +
        Guest + " item Wrap6 Wrap_Ice\n" +
        Guest + " path Wrap6 /Game/Wrap_Ice.Wrap_Ice\n" +
        Guest + " item Dance0 EID_Guest\n");
    std::map<std::string, FPlayerCosmetics> Players;
    assert(ReadPlayers(File, Players) && Players.size() == 2);
    const FPlayerCosmetics& Visitor = Players.at(Guest);
    assert(Visitor.Ids.at("Character") == "CID_Guest" && Visitor.Ids.at("Pickaxe") == "Pickaxe_Guest");
    assert(Visitor.Ids.at("Dance0") == "EID_Guest");
    assert(Visitor.Ids.at("Wrap6") == "Wrap_Ice" && Visitor.Paths.at("Wrap6") == "/Game/Wrap_Ice.Wrap_Ice");
    assert(!Players.at(Host).Ids.contains("Wrap6") && !Visitor.Ids.contains("Wrap0"));
    // Unnamed loadout members are empty, never inherited from another locker.
    assert(Visitor.Ids.at("Backpack").empty() && Visitor.Ids.at("Glider").empty() && Visitor.Ids.at("SkyDiveContrail").empty());
    assert(Visitor.Paths.at("Character") == "/Game/Athena/Items/Cosmetics/Characters/CID_Guest.CID_Guest");
    assert(Visitor.Variants.at("Character").at("Parts") == "Stage3");
    assert(Players.at(Host).Ids.at("Character") == "CID_Host" && Players.at(Host).Ids.at("Pickaxe").empty());

    const std::string Valid = Guest + " item Character CID_Guest\n";
    for (const std::string& Bad : {
        Guest + " item Wrap7 Wrap_Ice\n", Guest + " item Wrap00 Wrap_Ice\n", Guest + " item Wrap-1 Wrap_Ice\n",
        Guest + " item Character CID Guest\n", Guest + "  item Character CID_Guest\n", Guest + " item Character\n",
        Guest + " item Shoes CID_Guest\n", Guest + " item Dance6 EID_Guest\n", std::string(32, 'G') + " item Character CID_Guest\n",
        Guest + " path Character /Game/../Private.Private\n", Guest + " path Character /Engine/Private.Private\n",
        Guest + " style Character Parts\n", Guest + " style Character Parts Stage 3\n", Guest + " skin Character CID_Guest\n",
    }) {
        std::istringstream Input(Valid + Bad);
        std::map<std::string, FPlayerCosmetics> Kept{{Host, {}}};
        assert(!ReadPlayers(Input, Kept) && Kept.size() == 1 && Kept.contains(Host));
    }
    // A locker without its outfit, and more lockers than the largest (LateGame) cohort, are refused.
    std::istringstream NoOutfit(Guest + " item Backpack BID_Guest\n");
    assert(!ReadPlayers(NoOutfit, Players));
    std::string Cohort;
    for (int Index = 0; Index <= static_cast<int>(FortPlayerCosmetics::MaxPlayers); ++Index) {
        char Account[33];
        std::snprintf(Account, sizeof(Account), "%032x", static_cast<unsigned>(Index));
        Cohort += std::string(Account) + " item Character CID_Player\n";
    }
    std::istringstream Crowd(Cohort);
    assert(!ReadPlayers(Crowd, Players) && Players.size() == 2);

    assert(IsMember("SkyDiveContrail") && IsMember("Dance5") && !IsMember("Dance") && !IsMember("character"));
    assert(IsItemIdentifier("CID_434_Athena_Commando_F") && !IsItemIdentifier("") && !IsItemIdentifier("--bots"));
    assert(IsStyleTag("Mat2") && IsStyleTag("Particle.Stage3") && !IsStyleTag("Mat:2") && !IsStyleTag(""));
}


// Assets preloaded during warmup can be collected before the drop. A reused address must not validate the old cache.
static void TestPreloadedAssetLifetime(FGameThreadBridge& Bridge)
{
    FUnrealRuntime Runtime;
    Runtime.Bridge = &Bridge;
    const auto& Memory = Bridge.GetMemory();
    Runtime.Layout.bChunkedObjectArray = false;
    Runtime.Layout.ObjectItemStride = 24;
    alignas(8) uint8 Object[0x30]{};
    alignas(8) uint8 Item[24]{};
    alignas(8) uint8 ObjectArray[0x30]{};
    Runtime.Globals.ObjectArray = reinterpret_cast<FRemoteAddress>(ObjectArray);
    const auto ObjectAddress = reinterpret_cast<FRemoteAddress>(Object);
    const auto ItemAddress = reinterpret_cast<FRemoteAddress>(Item);
    assert(Memory.Write<FRemoteAddress>(Runtime.Globals.ObjectArray, ItemAddress));
    assert(Memory.Write<int32>(Runtime.Globals.ObjectArray + Runtime.Layout.GetObjectCountOffset(), 1));
    assert(Memory.Write<int32>(ObjectAddress + Runtime.Layout.UObject_InternalIndex, 0));
    assert(Memory.Write<FRemoteAddress>(ItemAddress, ObjectAddress));
    assert(Memory.Write<int32>(ItemAddress + 0x10, 17));
    const auto Cached = Runtime.MakeHandle(ObjectAddress);
    const auto Reference = Runtime.ReadWeakObjectReference(Cached);
    assert(Reference.ObjectIndex == 0 && Reference.ObjectSerialNumber == 17);
    assert(Runtime.ResolveWeakObjectReference(Reference) == Cached);
    auto BeforeReads = FRemoteTraffic::Get().Reads;
    const auto Batch = Runtime.ReadWeakObjectReferences({Cached, {}, Cached});
    assert(Batch.size() == 3 && Batch[0].ObjectIndex == 0 && Batch[0].ObjectSerialNumber == 17 &&
        Batch[1].ObjectIndex == InvalidIndex && Batch[2].ObjectSerialNumber == 17);
    assert(FRemoteTraffic::Get().Reads - BeforeReads == 6); // Two table reads plus two reads per live object.
    assert(Memory.Write<int32>(ItemAddress + 0x10, 18)); // Same index AND address, different object generation.
    assert(!Runtime.ResolveWeakObjectReference(Reference));
    const auto Reloaded = Runtime.ReadWeakObjectReference(Cached);
    assert(Runtime.ResolveWeakObjectReference(Reloaded) == Cached);
    assert(Memory.Write<FRemoteAddress>(ItemAddress, InvalidRemoteAddress));
    assert(!Runtime.ResolveWeakObjectReference(Reloaded));
    assert(Memory.Write<FRemoteAddress>(ItemAddress, ObjectAddress));
    assert(Memory.Write<int32>(ItemAddress + 0x10, 0)); // No assigned serial: re-resolve the asset rather than trust its address.
    assert(Runtime.ReadWeakObjectReference(Cached).ObjectIndex == InvalidIndex);
    assert(Runtime.ReadWeakObjectReferences({Cached})[0].ObjectIndex == InvalidIndex);

    // A chunk allocated after the persistent page cache was filled must be visible in the next batch.
    Runtime.Layout.bChunkedObjectArray = true;
    Runtime.Layout.ObjectsPerChunk = 1;
    alignas(8) uint8 SecondObject[0x30]{}, SecondItem[24]{};
    FRemoteAddress Chunks[2]{ItemAddress, InvalidRemoteAddress};
    const auto SecondAddress = reinterpret_cast<FRemoteAddress>(SecondObject);
    const auto SecondItemAddress = reinterpret_cast<FRemoteAddress>(SecondItem);
    assert(Memory.Write<int32>(ObjectAddress + Runtime.Layout.UObject_InternalIndex, 0));
    assert(Memory.Write<int32>(SecondAddress + Runtime.Layout.UObject_InternalIndex, 1));
    assert(Memory.Write<int32>(ItemAddress + 0x10, 18));
    assert(Memory.Write<FRemoteAddress>(SecondItemAddress, SecondAddress));
    assert(Memory.Write<int32>(SecondItemAddress + 0x10, 29));
    assert(Memory.Write<FRemoteAddress>(Runtime.Globals.ObjectArray, reinterpret_cast<FRemoteAddress>(Chunks)));
    assert(Memory.Write<int32>(Runtime.Globals.ObjectArray + Runtime.Layout.GetObjectCountOffset(), 2));
    Memory.InvalidateCache();
    assert(!Memory.ReadCachedPointer(reinterpret_cast<FRemoteAddress>(&Chunks[1])));
    const auto Second = Runtime.MakeHandle(SecondAddress);
    assert(Runtime.ReadWeakObjectReferences({Second})[0].ObjectIndex == InvalidIndex);
    Chunks[1] = SecondItemAddress;
    BeforeReads = FRemoteTraffic::Get().Reads;
    const auto NewChunk = Runtime.ReadWeakObjectReferences({Cached, Second, Second});
    assert(NewChunk[0].ObjectSerialNumber == 18 && NewChunk[1].ObjectSerialNumber == 29 && NewChunk[2].ObjectIndex == 1);
    assert(FRemoteTraffic::Get().Reads - BeforeReads == 10); // Each chunk pointer is read only once.
    assert(Runtime.ResolveWeakObjectReference(NewChunk[1]) == Second);
    assert(Memory.Write<int32>(SecondItemAddress + 0x10, 30));
    assert(!Runtime.ResolveWeakObjectReference(NewChunk[1]));
    Memory.InvalidateCache();
}

// Model a barrel inheriting the placement flag from a parent prop. Exercise
// the same reflected reads as the server using only this test process.
static void TestPlacementProps(FGameThreadBridge& Bridge)
{
    FUnrealRuntime Runtime;
    Runtime.Bridge = &Bridge;
    const auto& Layout = Runtime.GetLayout();
    const auto& Memory = Bridge.GetMemory();
    alignas(8) uint8 Parent[128]{}, Child[128]{}, Object[128]{}, Fields[7][128]{};
    const auto ParentClass = reinterpret_cast<FRemoteAddress>(Parent);
    const auto ChildClass = reinterpret_cast<FRemoteAddress>(Child);
    const auto Prop = Runtime.MakeHandle(reinterpret_cast<FRemoteAddress>(Object));
    Runtime.ClassLookupCache["BuildingProp"] = Runtime.MakeHandle(ParentClass);
    Runtime.ClassLookupCache["BuildingContainer"] = Runtime.MakeHandle(ParentClass + 8);
    assert(Memory.Write(Prop.GetAddress() + Layout.UObject_Class, ChildClass));
    assert(Memory.Write(ChildClass + Layout.UStruct_SuperStruct, ParentClass));
    const char* Names[] = {"Role", "bDestroyOnPlayerBuildingPlacement", "bCanBeDamaged", "bPlayerPlaced",
        "bDestroyed", "bActorIsBeingDestroyed", "AttachedBuildingActors"};
    FRemoteAddress Next = 0;
    for (int32 I = 0; I < 7; ++I)
    {
        const auto Field = reinterpret_cast<FRemoteAddress>(Fields[I]);
        const FName Name{I + 1, 0};
        Runtime.NameLookupCache[Names[I]] = Name;
        assert(Memory.Write(Field + Layout.GetPropertyNameOffset(), Name));
        assert(Memory.Write(Field + Layout.GetPropertyNextOffset(), Next));
        assert(Memory.Write<int32>(Field + Layout.UProperty_Offset_Internal, 64 + 8 * I));
        Next = Field;
    }
    assert(Memory.Write(ParentClass + Layout.GetPropertyListOffset(), Next));
    assert(Prop.SetProperty<uint8>("Role", 3));
    assert(Prop.SetBoolProperty("bCanBeDamaged", true));
    assert(!CanBreakPropOnPlacement(Prop)); // A damageable tank that opts out.
    assert(Prop.SetBoolProperty("bDestroyOnPlayerBuildingPlacement", true));
    assert(CanBreakPropOnPlacement(Prop));
    for (const auto Flag : {"bCanBeDamaged", "bPlayerPlaced", "bDestroyed", "bActorIsBeingDestroyed"})
    {
        const bool Before = Prop.GetBoolProperty(Flag);
        assert(Prop.SetBoolProperty(Flag, !Before));
        assert(!CanBreakPropOnPlacement(Prop));
        assert(Prop.SetBoolProperty(Flag, Before));
    }
    assert(Prop.SetProperty<uint8>("Role", 1));
    assert(!CanBreakPropOnPlacement(Prop));
    assert(Prop.SetProperty<uint8>("Role", 3));
    assert(Prop.SetProperty<FScriptArrayView>("AttachedBuildingActors", {0, 1, 1}));
    assert(!CanBreakPropOnPlacement(Prop));
    assert(Prop.SetProperty<FScriptArrayView>("AttachedBuildingActors", {}));
    assert(CanBreakPropOnPlacement(Prop));
    Runtime.ClassLookupCache["BuildingContainer"] = Runtime.MakeHandle(ChildClass);
    assert(!CanBreakPropOnPlacement(Prop));
}

static void TestGarbageCollectionInterval()
{
    using namespace FortGarbageCollection;
    // LateGame overrides even Performance mode's interval; other matches restore what was asked, else the ini value.
    assert(IntervalCommand(true) == "gc.TimeBetweenPurgingPendingKillObjects 600");
    assert(IntervalCommand(true, "180") == "gc.TimeBetweenPurgingPendingKillObjects 600");
    assert(IntervalCommand(false, "180") == "gc.TimeBetweenPurgingPendingKillObjects 180");
    assert(IntervalCommand(false) == "gc.TimeBetweenPurgingPendingKillObjects 61.1");
    assert(IntervalSeconds(false, {}) == "61.1" && IntervalSeconds(true, "61.1") == "600");
    // The bus phase sets the time since the last collection to the interval plus 1 s: the new interval must stay well beyond it.
    assert(AfterDropCommand() == "gc.TimeBetweenPurgingPendingKillObjects 1800");
    assert(std::stof(std::string(AfterDropIntervalSeconds)) > std::stof(std::string(LateGameIntervalSeconds)) + 600.0f);
}

static void TestLateGameBoarding()
{
    using namespace FortLateGame;
    // Ask the VPS to close just before the drop. Its answer can arrive after the countdown.
    FBoarding Boarding;
    Boarding.Reset(true);
    assert(Boarding.CountdownSeconds(WarmupSeconds) == 15.0f);
    assert(!Boarding.ShouldAskToClose(14.0f, 15.0f, 40.0f));
    assert(Boarding.ShouldAskToClose(14.6f, 15.0f, 40.6f) && !Boarding.ShouldAskToClose(14.7f, 15.0f, 40.7f));
    assert(Boarding.HoldForAnswer(41.0f));
    Boarding.Close();
    assert(!Boarding.HoldForAnswer(41.2f));
    // A player let in at the last moment: after they load, only 3 s more, without asking again.
    assert(Boarding.CountdownSeconds(WarmupSeconds) == 3.0f && !Boarding.ShouldAskToClose(3.0f, 3.0f, 60.0f) && !Boarding.HoldForAnswer(60.0f));
    // No answer: the drop starts after 10 s all the same.
    Boarding.Reset(true);
    assert(!Boarding.IsWindowOver() && Boarding.ShouldAskToClose(15.0f, 15.0f, 20.0f));
    assert(Boarding.HoldForAnswer(29.0f) && !Boarding.HoldForAnswer(30.5f));
    // A match without roster updates asks nothing and waits for nothing.
    Boarding.Reset(false);
    assert(!Boarding.ShouldAskToClose(15.0f, 15.0f, 20.0f) && !Boarding.HoldForAnswer(20.0f));

    // Reboot Vans in Duo and Squads, never in LateGame nor alone.
    static_assert(UsesRebootVans(2, false) && UsesRebootVans(4, false) && !UsesRebootVans(3, true) && !UsesRebootVans(1, false) && !UsesRebootVans(1, true));

    const auto Open = ReadRosterHeader("1 open"), Closed = ReadRosterHeader("12 closed");
    assert(Open && Open->Number == 1 && !Open->bClosed && Closed && Closed->Number == 12 && Closed->bClosed);
    for (const char* Bad : {"", "open", "0 open", "-1 closed", "1", "1 maybe", "1 open now"}) assert(!ReadRosterHeader(Bad));
}

static void TestBattleRoyalePlan()
{
    using namespace FortBattleRoyale;
    const std::string Hash(64, 'a');
    const std::string Good = "brplan 1\nhash " + Hash + "\nseed 0123456789abcdef\nbots 15\ncenter 1 -12669 40693\ncenter 2 -22759 76206\nbus 183.5 -0.146\n";
    std::istringstream File(Good);
    const auto Plan = ReadPlan(File);
    assert(Plan && Plan->PlanHash == Hash && Plan->Seed == 0x0123456789abcdefull && Plan->Bots == 15 && Plan->Centers.size() == 2);
    assert(Plan->Centers[1].Phase == 2 && Plan->Centers[1].X == -22759.0f && Plan->bBus && std::abs(Plan->BusOffset + 0.146f) < 1e-6f);
    // Anything off refuses the whole plan: a skipped phase, a missing bus, an extra field, an uppercase seed, too many bots.
    for (const std::string Bad : {
             "brplan 1\nhash " + Hash + "\nseed 0123456789abcdef\nbots 15\ncenter 2 0 0\nbus 0 0\n",
             "brplan 1\nhash " + Hash + "\nseed 0123456789abcdef\nbots 15\ncenter 1 0 0\n",
             "brplan 1\nhash " + Hash + "\nseed 0123456789abcdef\nbots 15\ncenter 1 0 0 9\nbus 0 0\n",
             "brplan 1\nhash " + Hash + "\nseed 0123456789ABCDEF\nbots 15\ncenter 1 0 0\nbus 0 0\n",
             "brplan 1\nhash " + Hash + "\nseed 0123456789abcdef\nbots 100\ncenter 1 0 0\nbus 0 0\n",
             "brplan 1\nhash " + Hash + "\nseed 0123456789abcdef\nbots 15\ncenter 1 0 0\nbus 360 0\n",
             "hash " + Hash + "\nbrplan 1\nseed 0123456789abcdef\nbots 15\ncenter 1 0 0\nbus 0 0\n" })
    {
        std::istringstream Broken(Bad);
        assert(!ReadPlan(Broken));
    }
    // Streams never share a sequence and never get the zero seed.
    assert(StreamSeed(1, 1) != StreamSeed(1, 2) && StreamSeed(1, 1) == StreamSeed(1, 1) && StreamSeed(0, 0) != 0);
    // A planned centre too far for the next circle slides back onto the reachable edge.
    const auto Inside = ClampCenter({0, 0}, 1000, {300, 0}, 500);
    assert(Inside.X == 300.0f && Inside.Y == 0.0f);
    const auto Clamped = ClampCenter({0, 0}, 1000, {0, 2000}, 500);
    assert(std::abs(Clamped.X) < 1e-3f && std::abs(Clamped.Y - 500.0f) < 1e-3f);
    // The game mode's phases count from 1; nothing before the first circle or past the plan.
    assert(PlanIndexForPhase(1, 10) == 0 && PlanIndexForPhase(10, 10) == 9 && PlanIndexForPhase(0, 10) == -1 && PlanIndexForPhase(11, 10) == -1);
    // The bus keeps the game's length; heading 0 flies along +X through the offset line.
    const auto Line = PlanBusLine({100, 200}, 1000, 4000, 0, 0.25f);
    assert(std::abs(Line.Start.X - (100 - 2000)) < 1e-3f && std::abs(Line.Start.Y - (200 + 250)) < 1e-3f && Line.YawDegrees == 0.0f);
    const auto North = PlanBusLine({0, 0}, 1000, 4000, 90, 0);
    assert(std::abs(North.Start.X) < 1e-2f && std::abs(North.Start.Y + 2000) < 1e-2f);
}

static void TestLateGameMatchSettings()
{
    const auto Previous = FConfiguration::Playlist;
    FServerSettings Settings;
    // Reuse the same settings as the host does when assigning a preloaded Solo world.
    for (const auto* Playlist : {"Playlist_DefaultSolo", "Playlist_Showdown_Solo", "Playlist_Showdown_Duos",
                                 "Playlist_ShowdownAlt_Solo", "Playlist_DefaultDuo", "Playlist_DefaultSquad"})
    {
        FConfiguration::Playlist = Playlist;
        Settings.Resolve();
        const std::string_view Name(Playlist);
        const bool LateGame = Name == "Playlist_Showdown_Solo" || Name == "Playlist_Showdown_Duos";
        assert(Settings.GetMaxTickRate() == (LateGame ? 60 : 30));
        const auto& Match = Settings.GetMatch();
        assert(Match.bLateGame == LateGame);
        // The normal countdown and the shorter one after a late join both keep the native
        // bus timer ahead of the server clock, even on a delayed tick or a roster timeout.
        for (const float Seconds : {FortLateGame::WarmupSeconds, FortLateGame::LatePlayerCountdownSeconds})
        {
            assert(Match.NativeWarmupEndTime(100.0f, 0.0f, Seconds) == 100.0f + Seconds);
            for (const float Offset : {-0.25f, 0.0f, 0.25f, 10.0f})
                assert(Match.NativeWarmupEndTime(100.0f, Seconds + Offset, Seconds) == (LateGame ? 101.0f : 100.0f - Offset));
        }
    }
    FConfiguration::Playlist = Previous;
}

static void TestLateGamePlan()
{
    using namespace FortLateGame;
    const std::string Hash(64, 'a'), Account(32, '1');
    const std::string Valid = "lategame 1\nhash " + Hash + "\nformat solo\nteamsize 1\nminhumans 2\nheight 10000\ngrace 20\nsiphon 50\nsurge 15 50\nsurgerule 5 75\n"
        "circle 4 14750 100 -200 30 45 5\ncircle 5 7375 300 400 20 40 8\n"
        "player " + Account + " 0 150 -250 balanced 999 999 999\nitem " + Account + " 1 /Game/Athena/Items/Weapons/WID_A.WID_A\nammo " + Account + " 30 /Game/Athena/Items/Ammo/A.A\n";
    const auto Read = [](const std::string& Text) { std::istringstream File(Text); return ReadPlan(File); };
    const auto Plan = Read(Valid);
    assert(Plan && Plan->Circles.size() == 2 && Plan->Circles[1].Radius == 7375.0f && Plan->Players.at(Account).Loadout == "balanced");
    assert(Plan->Players.at(Account).Wood == 999 && Plan->Players.at(Account).Stone == 999 && Plan->Players.at(Account).Metal == 999);
    assert(Plan->Players.at(Account).Items.size() == 1 && Plan->Players.at(Account).Ammo[0].Count == 30);
    assert(Plan->SurgeRules[0].FromPhase == 5 && !Plan->IsGuestCopy() && Plan->TeamCount() == 1);
    assert(Plan->Players.at(Account).SeasonLevel == 0);
    std::string Duo = Valid;
    Duo.replace(Duo.find("format solo"), 23, "format duo\nteamsize 2\n");
    const std::string Level = "level " + Account + " 137\n";
    const auto WithLevel = Read(Duo + Level);
    assert(WithLevel && WithLevel->Players.at(Account).SeasonLevel == 137);
    assert(!Read(Valid + Level) && !Read(Duo + Level + Level));
    assert(!Read(Duo + "level " + Account + " 201\n") && !Read(Duo + "level " + Hash + " 5\n"));
    // Anything unexpected refuses the whole plan.
    assert(!Read("hash " + Hash + "\n"));
    assert(!Read(Valid + "unknown 1\n"));
    std::string TooManyMaterials = Valid;
    TooManyMaterials.replace(TooManyMaterials.find("999 999 999"), 11, "1000 999 999");
    assert(!Read(TooManyMaterials));
    assert(!Read(Valid + "player " + Account + " 1 0 0 x 0 0 0\n"));
    assert(!Read(Valid + "circle 6 8000 0 0 1 1 1\n"));
    assert(!Read(Valid + "item " + Account + " 1 /Tmp/Evil\n"));
    assert(!Read(Valid + "item " + std::string(32, '2') + " 1 /Game/A.A\n"));
    assert(!Read("lategame 1\nhash short\nformat solo\nteamsize 1\n"));
    assert(!Read("lategame 1\nhash " + Hash + "\nformat duo\nteamsize 1\n"));
    assert(!Read("lategame 1\nhash " + Hash + "\nformat trio\nteamsize 3\nguest " + Account + "\nguestitem 3 Athena_Medkit\n"));
    const auto Guest = Read("lategame 1\nhash " + Hash + "\nformat duo\nteamsize 2\nguest " + Account + "\nguestitem 3 Athena_Medkit\n");
    assert(Guest && Guest->IsGuestCopy() && Guest->GuestItems[0].Path == "Athena_Medkit" && Guest->GuestItems[0].Count == 3);

    assert(IsLateGamePlaylist("Playlist_Showdown_Solo") && IsLateGamePlaylist("Playlist_Showdown_Duos") && !IsLateGamePlaylist("Playlist_ShowdownAlt_Solo") && !IsLateGamePlaylist("Playlist_DefaultSolo"));

    // Siphon: health first, the rest to the shield, nothing above the maximum.
    auto Vitals = ApplySiphon({70.0f, 0.0f}, 50.0f, 100.0f, 100.0f);
    assert(Vitals.Health == 100.0f && Vitals.Shield == 20.0f);
    Vitals = ApplySiphon({100.0f, 90.0f}, 50.0f, 100.0f, 100.0f);
    assert(Vitals.Health == 100.0f && Vitals.Shield == 100.0f);
    // Surge: the shield absorbs first; health at zero means elimination.
    Vitals = ApplySurge({100.0f, 30.0f}, 50.0f);
    assert(Vitals.Health == 80.0f && Vitals.Shield == 0.0f);
    assert(ApplySurge({20.0f, 0.0f}, 50.0f).Health <= 0.0f);
    const std::vector<FSurgeRule> Rules{{5, 75}, {6, 50}, {7, 30}};
    assert(SurgeAllowedAlive(Rules, 4, 16) == INT_MAX && SurgeAllowedAlive(Rules, 5, 16) == 12 && SurgeAllowedAlive(Rules, 8, 16) == 5 && SurgeAllowedAlive(Rules, 7, 2) == 1);
    using HUD = ESurgeDisplay;
    assert(SurgeDisplay(HUD::Clear, 2, 2, 1, 11, false) == HUD::Clear);
    assert(SurgeDisplay(HUD::Clear, 2, 2, 1, 10, true) == HUD::Warning);
    assert(SurgeDisplay(HUD::Warning, 1, 2, 1, 5, false) == HUD::Clear);
    assert(SurgeDisplay(HUD::Warning, 2, 1, 1, 40, true) == HUD::Damaging);
    assert(SurgeDisplay(HUD::Damaging, 2, 1, 1, 35, false) == HUD::Damaging);
    assert(SurgeDisplay(HUD::Damaging, 1, 1, INT_MAX, 0, false) == HUD::Clear);
    assert(SurgeDisplay(HUD::Clear, 4, 3, 2, 50, false) == HUD::Warning);
    assert(SurgeTargets({5.0f, 1.0f, 3.0f}, 3).empty());
    assert(SurgeThreshold({0, 140}, 2) == FSurgeThreshold{});
    assert(SurgeThreshold({0, 140}, 1).Ceiling == 140);
    assert(SurgeThreshold({60, 140}, 1).Ceiling - SurgeScore(60) == 80);
    const auto Passed = SurgeThreshold({141, 140}, 1);
    assert(SurgeScore(141) > Passed.Floor && Passed.Ceiling == 141);
    assert(SurgeTargets({141, 140}, 1) == std::vector<size_t>{1});
    assert(SurgeThreshold({0, 0}, 1).Floor == 0);
    assert((SurgeDisplayScores({0, 0}, 1, {}) == std::vector<uint16>{0, 1}));
    assert((SurgeDisplayScores({140, 140, 200}, 2, {140, 140}) == std::vector<uint16>{140, 141, 200}));
    assert((SurgeDisplayScores({60, 140}, 1, {60, 140}) == std::vector<uint16>{60, 140}));
    assert(SurgeThreshold({1, 0}, 1).Floor < SurgeScore(1));
    assert(SurgeThreshold({50, 180, 120, 40}, 2).Ceiling == 120);
    assert(SurgeScore(70000) == 65535 && SurgeScore(-1) == 0 && SurgeScore(40.8f) == 40);
    assert((SurgeTargets({5.0f, 1.0f, 3.0f, 1.0f}, 2) == std::vector<size_t>{1, 3}));
    FSurgeDisplayCache Cache;
    assert(Cache.Refresh({}, 1) && Cache.Scores.empty());
    assert(Cache.Refresh({140, 140, 200}, 2));
    assert((Cache.Scores == std::vector<uint16>{140, 141, 200}));
    assert(!Cache.Refresh({140, 140, 200}, 2));
    assert(Cache.Refresh({140, 140, 200}, 1) && Cache.Bounds.Ceiling == 200);
    assert(Cache.Refresh({200, 140, 140}, 1) && Cache.Scores.front() == 200);
    assert(Cache.Refresh({200}, 1) && Cache.Bounds == FSurgeThreshold{});
    assert(PlaceOfEliminatedTeam(1) == 2 && PlaceOfEliminatedTeam(4) == 5 && PlaceOfEliminatedTeam(0) == 2);
    const auto Json = ScoreboardJson(Hash, true, "ok", {{Account, 0, 2, 1}, {"bad", 0, 9, 9}});
    assert(Json == "{\"state\":\"lategame\",\"planHash\":\"" + Hash + "\",\"final\":true,\"inventory\":\"ok\",\"players\":[{\"account\":\"" + Account + "\",\"kills\":2,\"place\":1}]}");
    FScoreReportCadence Reports;
    assert(Reports.IsDue(0, false));
    Reports.DidReport(0, false);
    // No JSON work in any unchanged frame, even after the report interval expired.
    for (uint64 Time = 1; Time <= 10000; ++Time) assert(!Reports.IsDue(Time, false));
    Reports.MarkChanged();
    assert(Reports.IsDue(10000, false));
    Reports.DidReport(10000, false);
    Reports.MarkChanged(); // Kill, placement and winner changes coalesce into the next report.
    Reports.MarkChanged();
    assert(!Reports.IsDue(11999, false) && Reports.IsDue(12000, false));
    Reports.DidReport(12000, false);
    assert(!Reports.IsDue(12001, false) && Reports.IsDue(12001, true));
    Reports.DidReport(12001, true);
    Reports.MarkChanged();
    assert(!Reports.IsDue(14001, false) && !Reports.IsDue(14001, true));
    Reports = {};
    assert(Reports.IsDue(15000, false)); // A new match starts fresh.
    // The other modes keep their 16 reserved players; only a LateGame host raises the limit.
    std::vector<std::string> Roster;
    for (int32 Index = 0; Index < 17; ++Index) { char Id[33]; std::snprintf(Id, sizeof(Id), "%032x", Index + 1); Roster.emplace_back(Id); }
    assert(FortSessionAdmission::RosterLimit == 16 && !FortSessionAdmission::IsValidRoster(Roster));
}

// Material privileges belong to a whole solo bot session, never its last surviving human.
static void TestSoloBotMaterials()
{
    FFortSoloBotMaterials Solo;
    assert(!Solo.IsEnabled());
    Solo.ObserveHumans(0, false); // The host has not loaded yet.
    Solo.ObserveHumans(1, false);
    assert(!Solo.IsEnabled()); // Warmup has not classified the match.
    Solo.Start("Playlist_DefaultSolo", false, 1, 99);
    assert(Solo.IsEnabled());
    Solo.ObserveHumans(1, false); // Normal play after the bus leaves.
    Solo.Start("Playlist_DefaultSolo", false, 1, 0); // Last bot dies: no reclassification.
    assert(Solo.IsEnabled());

    FFortSoloBotMaterials Multiplayer;
    Multiplayer.ObserveHumans(2, false);
    Multiplayer.ObserveHumans(1, false); // The other human leaves before departure.
    Multiplayer.Start("Playlist_DefaultSolo", false, 1, 98);
    assert(!Multiplayer.IsEnabled());
    Multiplayer.Start("Playlist_DefaultSolo", false, 1, 98);
    assert(!Multiplayer.IsEnabled()); // Neither death nor departure turns multiplayer into practice.

    FFortSoloBotMaterials LoadingGuest;
    LoadingGuest.ObserveHumans(1, true); // The net connection exists before the guest's pawn.
    LoadingGuest.ObserveHumans(1, false); // Even if that guest subsequently disconnects.
    LoadingGuest.Start("Playlist_DefaultSolo", false, 1, 99);
    assert(!LoadingGuest.IsEnabled());

    Solo.ObserveHumans(1, true); // A late guest is still loading, but must revoke free building now.
    assert(!Solo.IsEnabled());
    Solo.ObserveHumans(2, true);
    Solo.ObserveHumans(1, false);
    Solo.Start("Playlist_DefaultSolo", false, 1, 99);
    assert(!Solo.IsEnabled());
    Solo.Reset(); // Returning to the lobby permits a fresh solo bot match.
    assert(!Solo.IsEnabled());
    Solo.ObserveHumans(1, false);
    Solo.Start("Playlist_DefaultSolo", false, 1, 99);
    assert(Solo.IsEnabled());

    // Accept only the standard BR playlists, in the forms used by configuration/reflection.
    for (const std::string Name : {"Playlist_DefaultSolo", "Playlist_DefaultDuo", "Playlist_DefaultSquad"})
    {
        const std::string Object = Name + "." + Name;
        for (const std::string& Path : {Name, Object, "FortPlaylistAthena " + Object,
            "/Game/Athena/Playlists/" + Object, "FortPlaylistAthena /Game/Athena/Playlists/" + Object})
        {
            FFortSoloBotMaterials NormalBR;
            NormalBR.Start(Path, false, 1, 1);
            assert(NormalBR.IsEnabled());
        }
    }
    for (const auto* Playlist : {"Playlist_ShowdownAlt_Solo", "Playlist_Showdown_Solo", "Playlist_Showdown_Duos",
        "Playlist_PlaygroundV2", "Playlist_DefaultSolo_LTM", "Unrelated_Playlist_DefaultSolo",
        "/Game/Creative/Playlist_DefaultSolo.Playlist_DefaultSolo", "Playlist_DefaultSolo.Playlist_DefaultDuo", ""})
    {
        FFortSoloBotMaterials OtherMode;
        OtherMode.Start(Playlist, false, 1, 99);
        assert(!OtherMode.IsEnabled());
    }
    for (const int32 Humans : {0, 2, 100})
    {
        FFortSoloBotMaterials WrongPopulation;
        WrongPopulation.Start("Playlist_DefaultSolo", false, Humans, 99);
        assert(!WrongPopulation.IsEnabled());
    }
    for (const int32 Bots : {0, -1})
    {
        FFortSoloBotMaterials NoBots;
        NoBots.Start("Playlist_DefaultSolo", false, 1, Bots);
        assert(!NoBots.IsEnabled());
        NoBots.Start("Playlist_DefaultSolo", false, 1, 99);
        assert(!NoBots.IsEnabled()); // Bots arriving after classification do not change the session.
    }
    FFortSoloBotMaterials Competitive;
    Competitive.Start("Playlist_DefaultSolo", true, 1, 99);
    assert(!Competitive.IsEnabled());
}

// A guest whose game had not yet received a piece asked for the same grid spot:
// the host refuses only an occupied spot and leaves the other preview checks
// to the placing player.
static void TestBuildingGridRefusal()
{
    FRecentBuilds Recent;
    const FVector Spot(512, 512, 384);
    const auto Live = [](FWeakObjectPtrView Ref) { return Ref.ObjectSerialNumber == 42; };
    assert(!Recent.Occupied(Spot, 0, Recent.Wall, Live));
    Recent.Remember({Spot, 0, Recent.Wall, {7, 42}});
    assert(Recent.Occupied(Spot, 0, Recent.Wall, Live));
    assert(Recent.Occupied(Spot + FVector(1, 0, 0), -180, Recent.Wall, Live));
    assert(!Recent.Occupied(Spot, 90, Recent.Wall, Live));
    assert(!Recent.Occupied(Spot, 0, Recent.Floor, Live));
    assert(!Recent.Occupied(Spot + FVector(0, 0, 384), 0, Recent.Wall, Live));
    assert(!Recent.Occupied(Spot, 0, Recent.Wall, [](auto) { return false; }));
    Recent.Remember({Spot, 0, Recent.Stairs, {8, 42}});
    assert(Recent.Occupied(Spot, 90, Recent.Stairs, Live));
    assert(!Recent.Occupied(Spot, 0, Recent.Roof, Live));
    const auto Answer = [](EFortStructuralGridQuery Result) { return FFortGridPlacementQuery{true, static_cast<uint8>(Result), 0}; };
    auto Predicted = Answer(EFortStructuralGridQuery::ExistingActor);
    assert(!IsGridSpotTaken(Predicted, true));
    Predicted.bOtherThanPrediction = true;
    assert(IsGridSpotTaken(Predicted, true));
    assert(IsGridSpotTaken(Answer(EFortStructuralGridQuery::ExistingActor)));
    for (const auto Result : {EFortStructuralGridQuery::CanAdd, EFortStructuralGridQuery::Obstructed, EFortStructuralGridQuery::NoStructuralSupport,
        EFortStructuralGridQuery::InvalidActor, EFortStructuralGridQuery::ReachedLimit, EFortStructuralGridQuery::NoEditPermission})
        assert(!IsGridSpotTaken(Answer(Result)));
    // A query the game could not answer never blocks a build.
    assert(!IsGridSpotTaken(FFortGridPlacementQuery{false, static_cast<uint8>(EFortStructuralGridQuery::ExistingActor), 1}));
}

int main()
{
    TestInventoryBulkRead();
    TestLootSpatialGrid();
    TestBuildingGridRefusal();
    TestGarbageCollectionInterval();
    TestLateGameBoarding();
    TestLateGameMatchSettings();
    TestLateGamePlan();
    TestBattleRoyalePlan();
    TestSoloBotMaterials();
    TestLocalHumanTracerOwner();
    TestWeaponTracerDirection();
    // Opening M while the playlist is loading must retry construction safely.
    alignas(16) uint8 MapWidget[0x460]{};
    alignas(16) uint8 MapChild[0x3b0]{};
    int Constructs = 0, Invalidations = 0, ZoomReads = 0;
    bool Ready = false;
    float Zoom = 2.0f;
    auto Construct = [&](void* Widget) {
        ++Constructs;
        if (Ready) FortMacMap::Field<void*>(Widget, 0x448) = MapChild;
    };
    auto ReadZoom = [&](void*) { ++ZoomReads; return Zoom; };
    auto Invalidate = [&](void* Map) { assert(Map == MapChild); ++Invalidations; };
    FortMacMap::RefreshWidget(MapWidget, Construct, ReadZoom, Invalidate);
    FortMacMap::RefreshWidget(MapWidget, Construct, ReadZoom, Invalidate);
    assert(Constructs == 2 && ZoomReads == 0 && Invalidations == 0);
    Ready = true;
    // Also repair a zoom change already consumed by the old failing tick.
    FortMacMap::Field<float>(MapWidget, 0x458) = Zoom;
    FortMacMap::RefreshWidget(MapWidget, Construct, ReadZoom, Invalidate);
    assert(Constructs == 3 && Invalidations == 1 && FortMacMap::Field<float>(MapChild, 0x3a0) == Zoom);
    FortMacMap::RefreshWidget(MapWidget, Construct, ReadZoom, Invalidate);
    assert(Constructs == 3 && Invalidations == 1);
    Zoom = 3.0f;
    FortMacMap::RefreshWidget(MapWidget, Construct, ReadZoom, Invalidate);
    assert(Invalidations == 2 && FortMacMap::Field<float>(MapChild, 0x3a0) == Zoom);
    // A map built before the map manager existed has size 0: size it once known, once.
    int MapSize = 0, SizeSets = 0;
    auto ReadSize = [&](void*) { return MapSize; };
    auto SetSize = [&](void* Widget, int32_t Size) { ++SizeSets; FortMacMap::Field<int32_t>(Widget, 0x428) = Size; };
    assert(!FortMacMap::EnsureMapSize(MapWidget, ReadSize, SetSize) && SizeSets == 0);
    MapSize = 896;
    assert(FortMacMap::EnsureMapSize(MapWidget, ReadSize, SetSize) && SizeSets == 1);
    assert(!FortMacMap::EnsureMapSize(MapWidget, ReadSize, SetSize) && SizeSets == 1 && FortMacMap::Field<int32_t>(MapWidget, 0x428) == 896);
    TestAIDecisions();
    TestAntiCheatMovement();
    TestAntiCheatAim();
    TestSessionAdmission();
    TestPlayerCosmetics();
    TestLootSharkRules();
    TestPlayerQuests();
    TestGameMemberEntry();
    TestTeammateSpawn();
    TestAIWorkSlices();
    TestPlayerBotRules();
    TestPlayerBotBrain();
    TestPlayerBotTactics();
    TestBotNavigation();
    TestDynamicFoundations();
    TestServerReplication();
    TestGuestPossessionAcknowledgement();
    TestAbilityActivation();
    TestGroupEmote();
    TestTeamMapLocations();
    TestJoinGuard();
    TestStaleJoinHandlers();
    TestPickaxeAttachment();
    TestGuestSmoothing();
    TestDamageNumbers();
    TestQueuedDamageNumbers();
    TestDamageWithoutCue();
    TestProjectileHits();
    TestGuestHitCollision();
    FFortLoadedLevelTracker Levels;
    assert(!Levels.Update({}));
    assert(Levels.Update({0x10000, 0x20000}));
    assert(!Levels.Update({0x20000, 0x10000}));
    assert(Levels.Update({0x10000, 0x30000})); // same count, new level
    assert(!Levels.Update({})); // failed/empty observation keeps the last set
    assert(!Levels.Update({0x10000, 0x30000}));
    Levels.Reset();
    assert(Levels.Update({0x10000, 0x30000}));
    // Bus seating and streaming can leave no possessed pawn without a death.
    assert(!IsFinalPlayerDeath(false, 0.0f, false, false));
    // Native death unpossesses before the host samples health on its next tick.
    assert(IsFinalPlayerDeath(false, 0.0f, false, true));
    assert(IsFinalPlayerDeath(true, 0.0f, false, false));
    assert(!IsFinalPlayerDeath(true, 0.0f, true, true));
    // A respawn with a healthy pawn must not reuse an old death notification.
    assert(!IsFinalPlayerDeath(true, 100.0f, false, true));
    assert(!IsFinalPlayerDeath(true, std::numeric_limits<float>::quiet_NaN(), false, false));
    // A guest's controller on the host: unpossessed, no client notification, only its dying pawn tells.
    assert(IsFinalPlayerDeath(false, 0.0f, false, false, true));
    assert(!IsFinalPlayerDeath(false, 0.0f, true, false, true));
    // A controller that owns a live pawn is alive, whatever an older pawn of its says.
    assert(!IsFinalPlayerDeath(true, 100.0f, false, false, true));
    // The warmup countdown is time on the island: hold it while a player still
    // sees the loading screen, but never past the loading wait limit.
    assert(ShouldHoldWarmupForLoading(1, 10.0f, 120.0f));
    assert(!ShouldHoldWarmupForLoading(0, 10.0f, 120.0f));
    assert(!ShouldHoldWarmupForLoading(2, 120.0f, 120.0f));
    assert(!ShouldHoldWarmupForLoading(1, std::numeric_limits<float>::quiet_NaN(), 120.0f));
    assert(CalculateHarvestReward(50, 200, 12, 0) == 3);
    assert(CalculateHarvestReward(100, 200, 12, 0) == 6);
    assert(CalculateHarvestReward(500, 200, 12, 10) == 2);
    assert(CalculateHarvestReward(50, 200, 12, 12) == 0);
    assert(CalculateHarvestReward(-50, 200, 12, 0) == 0);
    assert(CalculateHarvestReward(50, 0, 12, 0) == 0);
    assert(CalculateHarvestReward(std::numeric_limits<float>::quiet_NaN(), 200, 12, 0) == 0);
    // Streaming adds building actors every second; a settled map backs off to 8 s.
    FHarvestScanSchedule Schedule;
    assert(Schedule.IsDue(0));
    Schedule.Record(0, true);
    assert(!Schedule.IsDue(999) && Schedule.IsDue(1000));
    Schedule.Record(1000, false);
    assert(!Schedule.IsDue(2999) && Schedule.IsDue(3000));
    Schedule.Record(3000, false);
    Schedule.Record(7000, false);
    Schedule.Record(15000, false);
    assert(!Schedule.IsDue(22999) && Schedule.IsDue(23000));
    Schedule.Record(23000, true);
    assert(Schedule.IsDue(24000));
    // Native callers pass storm durations; the game mode compares absolute server times.
    assert(CalculateSafeZoneStartShrinkTime(100.0f, 60.0f) == 160.0f);
    assert(CalculateSafeZoneStartShrinkTime(100.0f, -5.0f) == 100.0f);
    assert(CalculateSafeZoneStartShrinkTime(100.0f, std::numeric_limits<float>::quiet_NaN()) == 100.0f);
    assert(CalculateSafeZoneFinishShrinkTime(160.0f, 90.0f) == 250.0f);
    assert(CalculateSafeZoneFinishShrinkTime(160.0f, -1.0f) == 160.0f);
    const uint8 EmptyStub[] = {0x55, 0x48, 0x89, 0xe5, 0x5d, 0xc3};
    const uint8 RealPrologue[] = {0x55, 0x48, 0x89, 0xe5, 0x41, 0x57};
    assert(IsEmptyMacFunctionStub(EmptyStub) && !IsEmptyMacFunctionStub(RealPrologue) && !IsEmptyMacFunctionStub(nullptr));
    // The shipped setter bytes, padding included: a 5-byte detour relocates push/mov/pop.
    const uint8 ShippedSetter[] = {0x55, 0x48, 0x89, 0xe5, 0x5d, 0xc3, 0x66, 0x2e, 0x0f, 0x1f, 0x84, 0, 0, 0, 0, 0};
    assert(FInstructionDecoder::MeasurePrologue(ShippedSetter, sizeof(ShippedSetter), 5) == 5);
    TestLobbyURL();
    TestLootSelection();
    TestChugSplash();
    TestLagCompensation();
    TestPickupRules();
    const std::string Utf8 = "Genève / 😀";
    const std::wstring Wide = FStringConv::ToWide(Utf8);
    const std::u16string GameText = FStringConv::ToGameString(Wide);
    assert(FStringConv::ToNarrow(FStringConv::FromGameString(GameText)) == Utf8);
    assert(GameText.back() == 0xDE00 && GameText[GameText.size() - 2] == 0xD83D);
    assert(FStringConv::ToGameString(L"Apollo_Terrain").size() == 14);

    FProcessAttachment Process;
    assert(Process.AttachToRunning(L"MacRuntimeTests", 1000));
    const uint32 ProcessId = Process.GetProcessId();
    assert(FProcessAttachment::FindProcessIdByImageName(L"OtherProcess", ProcessId) == 0);
    assert(Process.AttachToRunning(L"MacRuntimeTests", 1000, ProcessId));
    assert(Process.RefreshModules());
    const auto* PrimaryModule = Process.GetPrimaryModule();
    assert(PrimaryModule != nullptr && PrimaryModule->ImageSize > 0 && PrimaryModule->ImageSize < 0x10000000);
    FRemoteMemory Memory;
    Memory.Initialize(&Process);
    TestWeakObjectArray(Memory);
    TestAliveControllers(Memory);
    TestPlayerUpkeep();
    TestDuoMarkers(Memory);
    TestFastArrayDirty(Memory);
    FModuleImage Image;
    assert(Image.Load(Memory, *PrimaryModule));
    assert(Image.IsLoaded() && Image.FindSection("__TEXT,__text") != nullptr);
    assert(Image.GetBuildIdentifier().size() == 32);
    FSignatureScanner Scanner(Image);
    assert(Scanner.FindWideStringLiteral(L"FortMacRuntimeLiteral✓") == reinterpret_cast<FRemoteAddress>(TestLiteral));
    assert(Scanner.FindFunctionStart(reinterpret_cast<FRemoteAddress>(&main) + 1, 0x1000) == reinterpret_cast<FRemoteAddress>(&main));
    assert(Scanner.FindFunctionStart(reinterpret_cast<FRemoteAddress>(TestLiteral), 0x1000) == InvalidRemoteAddress);
    FRemoteAllocation Arena;
    assert(Arena.Reserve(Process, Memory, reinterpret_cast<uint64>(&main), 0x10000));
    FGameThreadBridge Bridge;
    assert(Bridge.Initialize(Memory, Arena));
    TestPreloadedAssetLifetime(Bridge);
    TestPlacementProps(Bridge);
    // Execute the new batched collector, including nulls, duplicate objects,
    // an empty array and a canary after the requested range.
    FX64Emitter Collector;
    Collector.EmitObjectVTableCollector(FX64AbiLayout::GetSystemV());
    assert(Collector.Finalize());
    const auto CollectAddress = Arena.AllocateAndWrite(Collector.GetBytes().data(), Collector.GetSize(), 16);
    assert(CollectAddress);
    Memory.FlushInstructionCacheRange(CollectAddress, Collector.GetSize());
    auto Collect = reinterpret_cast<void(*)(FRemoteAddress*, uint64)>(CollectAddress);
    FRemoteAddress ObjectA[] = {0x12345678}, ObjectB[] = {0xabcdef12};
    FRemoteAddress Objects[] = {reinterpret_cast<FRemoteAddress>(ObjectA), 0,
        reinterpret_cast<FRemoteAddress>(ObjectB), reinterpret_cast<FRemoteAddress>(ObjectA), 0xfeed};
    Collect(Objects, 0);
    assert(Objects[0] == reinterpret_cast<FRemoteAddress>(ObjectA));
    Collect(nullptr, 0);
    Collect(Objects, 4);
    assert(Objects[0] == ObjectA[0] && Objects[1] == 0 && Objects[2] == ObjectB[0] && Objects[3] == ObjectA[0] && Objects[4] == 0xfeed);
    // The inventory getter executes inside native equip/cost calls, including
    // calls made while another server hook is running. It needs no bridge wait.
    FX64Emitter LookupCode;
    LookupCode.EmitInventoryGuidLookup(16, 8);
    assert(LookupCode.Finalize());
    const auto LookupAddress = Arena.AllocateAndWrite(LookupCode.GetBytes().data(), LookupCode.GetSize(), 16);
    assert(LookupAddress);
    Memory.FlushInstructionCacheRange(LookupAddress, LookupCode.GetSize());
    struct FLookupItem { uint64 Padding = 0; uint64 Guid[2]; } ItemA{0, {11, 22}}, ItemB{0, {11, 33}};
    FLookupItem* Items[] = {&ItemA, nullptr, &ItemB};
    struct FLookupInventory { uint64 Padding[2]{}; FLookupItem** Data; int32 Num, Max; } LookupInventory{{}, Items, 3, 3};
    using FLookup = FLookupItem*(*)(FLookupInventory*, uint64, uint64);
    const auto Lookup = reinterpret_cast<FLookup>(LookupAddress);
    assert(Lookup(&LookupInventory, 11, 22) == &ItemA);
    assert(Lookup(&LookupInventory, 11, 33) == &ItemB);
    assert(!Lookup(&LookupInventory, 11, 44));
    ItemA.Guid[0] = ItemA.Guid[1] = 0;
    assert(!Lookup(&LookupInventory, 0, 0));
    ItemA.Guid[0] = 11; ItemA.Guid[1] = 22;
    LookupInventory.Num = 0; assert(!Lookup(&LookupInventory, 11, 22));
    LookupInventory.Num = -1; assert(!Lookup(&LookupInventory, 11, 22));
    LookupInventory.Num = 4097; assert(!Lookup(&LookupInventory, 11, 22));
    LookupInventory.Num = 3; LookupInventory.Data = nullptr; assert(!Lookup(&LookupInventory, 11, 22));
    assert(AlignDown<FRemoteAddress>(Bridge.PumpRoutineAddress, 0x4000) != AlignDown<FRemoteAddress>(Bridge.ControlBlockAddress, 0x4000));
    assert(!Memory.IsExecutable(Bridge.ControlBlockAddress));

    // A tiny storm setter can be reached through a 14-byte absolute jump.
    // Preparing it leaves the body intact and preserves a complete trampoline.
    const auto EmptyBody = Arena.AllocateAndWrite(ShippedSetter, sizeof(ShippedSetter), 16);
    FRemoteDetour Padded;
    assert(Padded.PreparePaddedStub(Memory, Arena, EmptyBody));
    uint8 Restored[sizeof(ShippedSetter)]{};
    assert(Memory.ReadRaw(EmptyBody, Restored, sizeof(Restored)));
    assert(std::memcmp(Restored, ShippedSetter, sizeof(Restored)) == 0);
    assert(Memory.ReadRaw(Padded.GetTrampolineAddress(), Restored, sizeof(Restored)));
    assert(std::memcmp(Restored, ShippedSetter, sizeof(Restored)) == 0);
    assert(Memory.Write<uint8>(EmptyBody + 15, 0xcc));
    FRemoteDetour ChangedPadding;
    assert(!ChangedPadding.PreparePaddedStub(Memory, Arena, EmptyBody));

    // The auto-building helper returns nullptr in the shipped client. Preserve
    // that complete body too, and refuse a changed instruction or padding byte.
    const uint8 NullStub[] = {0x55, 0x48, 0x89, 0xe5, 0x31, 0xc0, 0x5d, 0xc3, 0x0f, 0x1f, 0x84, 0, 0, 0, 0, 0};
    const auto NullBody = Arena.AllocateAndWrite(NullStub, sizeof(NullStub), 16);
    FRemoteDetour NullDetour;
    assert(NullDetour.PreparePaddedStub(Memory, Arena, NullBody));
    assert(Memory.ReadRaw(NullDetour.GetTrampolineAddress(), Restored, sizeof(Restored)));
    assert(std::memcmp(Restored, NullStub, sizeof(NullStub)) == 0);
    assert(reinterpret_cast<void*(*)()>(NullDetour.GetTrampolineAddress())() == nullptr);
    assert(Memory.Write<uint8>(NullBody + 4, 0x90));
    FRemoteDetour ChangedNullBody;
    assert(!ChangedNullBody.PreparePaddedStub(Memory, Arena, NullBody));

    // Sum all eight System V integer arguments, including R8/R9 and stack arguments.
    const uint8 SumCode[] = {
        0x48,0x89,0xF8, 0x48,0x01,0xF0, 0x48,0x01,0xD0, 0x48,0x01,0xC8,
        0x4C,0x01,0xC0, 0x4C,0x01,0xC8, 0x48,0x03,0x44,0x24,0x08,
        0x48,0x03,0x44,0x24,0x10, 0xC3
    };
    const auto SumAddress = Arena.AllocateAndWrite(SumCode, sizeof(SumCode), 16);
    const auto Stub = Arena.AllocateZeroed(FBridgeLayout::ReservedStubSize, 16);
    assert(Bridge.EmitHookStub(0, EHookDispatchMode::PumpOnly, Stub, SumAddress));
    const uint64 CommandArguments[] = {10,20,30,40,50,60,70,80};
    assert(Memory.WriteRaw(Bridge.ControlBlockAddress + FBridgeLayout::CommandArgument0, CommandArguments, sizeof(CommandArguments)));
    assert(Memory.Write<uint64>(Bridge.ControlBlockAddress + FBridgeLayout::CommandTarget, SumAddress));
    assert(Memory.Write<uint64>(Bridge.ControlBlockAddress + FBridgeLayout::CommandDoorbell, 1));
    using FSum = uint64(*)(uint64,uint64,uint64,uint64,uint64,uint64,uint64,uint64);
    assert(reinterpret_cast<FSum>(Stub)(1,2,3,4,5,6,7,8) == 36);
    assert(Memory.Read<uint64>(Bridge.ControlBlockAddress + FBridgeLayout::CommandResult) == 360);
    assert(Bridge.GetPumpSequence() == 1);
    const uint8 ReturnFloatCode[] = {0xB8, 0x00, 0x00, 0xE8, 0x40, 0x66, 0x0F, 0x6E, 0xC0, 0xC3}; // xmm0 = 7.25f
    const auto ReturnFloat = Arena.AllocateAndWrite(ReturnFloatCode, sizeof(ReturnFloatCode), 16);
    assert(Memory.Write<uint64>(Bridge.ControlBlockAddress + FBridgeLayout::CommandTarget, ReturnFloat));
    assert(Memory.Write<uint64>(Bridge.ControlBlockAddress + FBridgeLayout::CommandDoorbell, 2));
    reinterpret_cast<FSum>(Stub)(1,2,3,4,5,6,7,8);
    Bridge.bLastCallSuccessful = true;
    assert(Bridge.GetLastFloatResult() == 7.25f);
    Bridge.bLastCallSuccessful = false;
    assert(Bridge.GetLastFloatResult() == 0.0f);
    assert(Memory.Write<uint64>(Bridge.ControlBlockAddress + FBridgeLayout::CommandTarget, SumAddress));
    for (int Index = 0; Index < 6; ++Index)
        assert(Memory.Read<uint64>(Bridge.ChannelArrayAddress + FBridgeLayout::ChannelIntegerArgument0 + Index * 8) == static_cast<uint64>(Index + 1));

    const auto OriginalStack = Memory.Read<FRemoteAddress>(Bridge.ChannelArrayAddress + FBridgeLayout::ChannelStackPointer);
    assert(OriginalStack != InvalidRemoteAddress);
    // Preserve all eight floating argument registers while the pump clobbers XMM0..5.
    FX64Emitter FloatCode;
    for (uint8 Index = 1; Index < 8; ++Index) FloatCode.EmitBytes({0xF2,0x0F,0x58,static_cast<uint8>(0xC0 + Index)});
    FloatCode.EmitReturn();
    const auto FloatAddress = Arena.AllocateAndWrite(FloatCode.GetBytes().data(), FloatCode.GetSize(), 16);
    const auto FloatStub = Arena.AllocateZeroed(FBridgeLayout::ReservedStubSize, 16);
    assert(Bridge.EmitHookStub(1, EHookDispatchMode::PumpOnly, FloatStub, FloatAddress));
    assert(Memory.Write<uint64>(Bridge.ControlBlockAddress + FBridgeLayout::CommandDoorbell, 1));
    using FFloatSum = double(*)(double,double,double,double,double,double,double,double);
    assert(reinterpret_cast<FFloatSum>(FloatStub)(1,2,3,4,5,6,7,8) == 36.0);
    assert(Memory.Read<uint64>(Bridge.ControlBlockAddress + FBridgeLayout::CommandResult) == 360);
    for (int32 Index = 0; Index < FBridgeLayout::FloatArgumentCount; ++Index) {
        const double Expected = Index + 1.0;
        uint64 Bits; std::memcpy(&Bits, &Expected, sizeof(Bits));
        assert(Memory.Read<uint64>(Bridge.GetChannelAddress(1) + FBridgeLayout::ChannelFloatArgument1 + Index * 8) == Bits);
    }
    // A trap's support helper takes FVector and FRotator by value: XY/Z in
    // XMM0/1, Pitch+Yaw/Roll in XMM2/3. Capture every lane without changing it.
    const FVector TrapLocation(123.25f, -456.5f, 789.75f);
    const FRotator TrapRotation(12.0f, 90.0f, -3.0f);
    const uint8 ReturnCode[] = {0xc3};
    const auto ReturnAddress = Arena.AllocateAndWrite(ReturnCode, sizeof(ReturnCode), 16);
    const auto TransformStub = Arena.AllocateZeroed(FBridgeLayout::ReservedStubSize, 16);
    assert(Bridge.EmitHookStub(5, EHookDispatchMode::PumpOnly, TransformStub, ReturnAddress));
    using FTransformCall = void(*)(FVector, FRotator);
    reinterpret_cast<FTransformCall>(TransformStub)(TrapLocation, TrapRotation);
    FVector CapturedLocation;
    FRotator CapturedRotation;
    const auto TransformChannel = Bridge.GetChannelAddress(5) + FBridgeLayout::ChannelFloatArgument1;
    const uint64 Captured[] = {Memory.Read<uint64>(TransformChannel), Memory.Read<uint64>(TransformChannel + 8),
        Memory.Read<uint64>(TransformChannel + 16), Memory.Read<uint64>(TransformChannel + 24)};
    std::memcpy(&CapturedLocation.X, &Captured[0], 8); std::memcpy(&CapturedLocation.Z, &Captured[1], 4);
    std::memcpy(&CapturedRotation.Pitch, &Captured[2], 8); std::memcpy(&CapturedRotation.Roll, &Captured[3], 4);
    assert(CapturedLocation == TrapLocation && CapturedRotation.Pitch == TrapRotation.Pitch &&
        CapturedRotation.Yaw == TrapRotation.Yaw && CapturedRotation.Roll == TrapRotation.Roll);

    // An uninstalled blocking hook must return through the original function
    // without waiting for an external acknowledgement that will never arrive.
    const auto CancelledStub = Arena.AllocateZeroed(FBridgeLayout::ReservedStubSize, 16);
    assert(Bridge.EmitHookStub(2, EHookDispatchMode::Blocking, CancelledStub, SumAddress));
    assert(Memory.Write<uint64>(Bridge.GetChannelAddress(2) + FBridgeLayout::ChannelEnabled, 0));
    assert(reinterpret_cast<FSum>(CancelledStub)(1,2,3,4,5,6,7,8) == 36);

    // A handler's own remote call reaches another hooked function on the game thread.
    // That hook cannot be serviced until the handler returns, so it must run natively
    // instead of stalling, and its request must not reach the handler afterwards.
    const auto OuterStub = Arena.AllocateZeroed(FBridgeLayout::ReservedStubSize, 16);
    const auto InnerStub = Arena.AllocateZeroed(FBridgeLayout::ReservedStubSize, 16);
    for (const auto& [Channel, StubAddress] : {std::pair{3, OuterStub}, std::pair{4, InnerStub}})
    {
        assert(Bridge.EmitHookStub(Channel, EHookDispatchMode::Blocking, StubAddress, SumAddress));
        auto& Registration = Bridge.Hooks[static_cast<size_t>(Channel)];
        Registration.bActive = true;
        Registration.Mode = EHookDispatchMode::Blocking;
        Registration.ChannelAddress = Bridge.GetChannelAddress(Channel);
        assert(Memory.Write<uint64>(Registration.ChannelAddress + FBridgeLayout::ChannelEnabled, 1));
    }
    int32 InnerHandled = 0;
    Bridge.Hooks[4].Handler = [&](const FHookInvocation&) { ++InnerHandled; return FHookResponse::OverrideWith(99); };
    Bridge.Hooks[3].Handler = [&](const FHookInvocation& Hit) {
        assert(Memory.Read<uint64>(Hit.StackPointer + 8) == 7);
        assert(Memory.Read<uint64>(Hit.StackPointer + 16) == 8);
        const uint64 Inner = Bridge.CallFunction(InnerStub, {1, 2, 3, 4, 5, 6, 7, 8}, 2000);
        return FHookResponse::OverrideWith(Bridge.WasLastCallSuccessful() ? Inner + 1 : 0);
    };
    assert(Bridge.SetPassThroughWhileServicing(4, true));
    const auto RunOnGameThread = [&](FRemoteAddress Function) {
        std::atomic<bool> bDone = false;
        uint64 Result = 0;
        std::thread Game([&] { Result = reinterpret_cast<FSum>(Function)(1,2,3,4,5,6,7,8); bDone = true; });
        while (!bDone) Bridge.ServicePendingHooks();
        Game.join();
        Bridge.ServicePendingHooks();
        return Result;
    };
    assert(RunOnGameThread(OuterStub) == 37 && InnerHandled == 0);
    assert(RunOnGameThread(InnerStub) == 99 && InnerHandled == 1);
    // A remote command that itself enters a hook must run only once, even
    // though that hook recursively pumps while waiting for its verdict.
    assert(Memory.Write<uint64>(Bridge.ControlBlockAddress + FBridgeLayout::PumpHoldRequest, 1));
    std::atomic<bool> CommandDone = false;
    std::thread CommandPump([&] {
        while (!CommandDone) {
            reinterpret_cast<void(*)()>(Bridge.PumpRoutineAddress)();
            std::this_thread::yield();
        }
    });
    const auto HookedResult = Bridge.CallFunction(InnerStub, {1,2,3,4,5,6,7,8}, 2000);
    const bool CommandSucceeded = Bridge.WasLastCallSuccessful();
    // A handler issues a nested remote command. Its completion/result must
    // not be mistaken for the still-running outer command's result.
    const auto OuterResult = Bridge.CallFunction(OuterStub, {1,2,3,4,5,6,7,8}, 2000);
    const bool OuterSucceeded = Bridge.WasLastCallSuccessful();
    assert(Memory.Write<uint64>(Bridge.ControlBlockAddress + FBridgeLayout::PumpHoldRequest, 0));
    CommandDone = true;
    CommandPump.join();
    assert(CommandSucceeded && HookedResult == 99 && InnerHandled == 2);
    assert(OuterSucceeded && OuterResult == 37);
    assert(Memory.Read<uint64>(Bridge.ControlBlockAddress + FBridgeLayout::PumpDepth) == 0);
    // A stripped void RPC emitted while another handler equips an item must
    // still be handled afterwards. Captured registers remain valid; the stack
    // of the completed nested call must never be consulted.
    Bridge.Hooks[4].Handler = [&](const FHookInvocation& Hit) {
        ++InnerHandled;
        for (int32 Index = 0; Index < 6; ++Index) assert(Hit.IntegerArguments[Index] == static_cast<uint64>(Index + 1));
        return FHookResponse::OverrideWith(0);
    };
    assert(Bridge.SetPassThroughWhileServicing(4, true, true));
    assert(RunOnGameThread(OuterStub) == 37 && InnerHandled == 3);
    Bridge.ServicePendingHooks();
    assert(InnerHandled == 3);
    // A handler that makes no remote call leaves the pass-through hooks enabled; one that does finds them suspended during
    // its call and enabled again after it returns.
    {
        const auto InnerEnabled = Bridge.GetChannelAddress(4) + FBridgeLayout::ChannelEnabled;
        Bridge.Hooks[3].Handler = [&](const FHookInvocation&) {
            assert(Memory.Read<uint64>(InnerEnabled) == 1 && !Bridge.bPassThroughSuspended);
            return FHookResponse::OverrideWith(5);
        };
        assert(RunOnGameThread(OuterStub) == 5 && Memory.Read<uint64>(InnerEnabled) == 1);
        Bridge.Hooks[3].Handler = [&](const FHookInvocation&) {
            Bridge.CallFunction(SumAddress, {1, 2, 3, 4, 5, 6, 7, 8}, 2000);
            assert(Memory.Read<uint64>(InnerEnabled) == 0 && Bridge.bPassThroughSuspended);
            return FHookResponse::OverrideWith(6);
        };
        assert(RunOnGameThread(OuterStub) == 6 && Memory.Read<uint64>(InnerEnabled) == 1 && !Bridge.bPassThroughSuspended);
    }
    // The host reads every channel in use at once, then a requested channel's arguments in one block. A blocking hook past an
    // unused channel still receives its float arguments and stack pointer, and its verdict reaches the game thread.
    {
        const auto FloatHookStub = Arena.AllocateZeroed(FBridgeLayout::ReservedStubSize, 16);
        assert(Bridge.EmitHookStub(7, EHookDispatchMode::Blocking, FloatHookStub, FloatAddress));
        auto& Registration = Bridge.Hooks[7];
        Registration.bActive = true;
        Registration.Mode = EHookDispatchMode::Blocking;
        Registration.ChannelAddress = Bridge.GetChannelAddress(7);
        assert(Memory.Write<uint64>(Registration.ChannelAddress + FBridgeLayout::ChannelEnabled, 1));
        int32 FloatHandled = 0;
        Registration.Handler = [&](const FHookInvocation& Hit) {
            ++FloatHandled;
            for (int32 Index = 0; Index < FBridgeLayout::FloatArgumentCount; ++Index) {
                const double Expected = Index + 1.0;
                uint64 Bits; std::memcpy(&Bits, &Expected, sizeof(Bits));
                assert(Hit.FloatArgumentBits[Index] == Bits);
            }
            assert(Hit.StackPointer != InvalidRemoteAddress);
            return FloatHandled == 1 ? FHookResponse::ContinueToOriginal() : FHookResponse::OverrideWith(0);
        };
        const auto RunFloatHook = [&] {
            std::atomic<bool> bDone = false;
            double Result = 0;
            std::thread Game([&] { Result = reinterpret_cast<FFloatSum>(FloatHookStub)(1,2,3,4,5,6,7,8); bDone = true; });
            while (!bDone) Bridge.ServicePendingHooks();
            Game.join();
            return Result;
        };
        assert(RunFloatHook() == 36.0 && FloatHandled == 1);
        assert(RunFloatHook() == 0.0 && FloatHandled == 2);
        Bridge.ServicePendingHooks();
        assert(FloatHandled == 2);
        Registration = {};
        assert(Memory.Write<uint64>(Bridge.GetChannelAddress(7) + FBridgeLayout::ChannelEnabled, 0));
    }
    for (const int32 Channel : {3, 4})
    {
        Bridge.Hooks[static_cast<size_t>(Channel)] = {};
        assert(Memory.Write<uint64>(Bridge.GetChannelAddress(Channel) + FBridgeLayout::ChannelEnabled, 0));
    }

    const auto TextAddress = Arena.AllocateWideString(Wide);
    Memory.InvalidateCache();
    assert(FStringConv::ToNarrow(Memory.ReadWideString(TextAddress, GameText.size() + 1)) == Utf8);
    const auto ProtectedAddress = Process.AllocateMemory(0, 0x2000);
    assert(ProtectedAddress != 0);
    assert(Process.ProtectMemory(ProtectedAddress, 0x1000, ERemoteProtection::ReadOnly));
    assert(Memory.Write<uint64>(ProtectedAddress, 0x1234));
    assert(Memory.Read<uint64>(ProtectedAddress) == 0x1234);
    mach_vm_address_t RegionAddress = ProtectedAddress;
    mach_vm_size_t RegionSize = 0;
    vm_region_basic_info_data_64_t RegionInfo = {};
    mach_msg_type_number_t InfoCount = VM_REGION_BASIC_INFO_COUNT_64;
    mach_port_t ObjectName = MACH_PORT_NULL;
    assert(mach_vm_region(mach_task_self(), &RegionAddress, &RegionSize, VM_REGION_BASIC_INFO_64,
        reinterpret_cast<vm_region_info_t>(&RegionInfo), &InfoCount, &ObjectName) == KERN_SUCCESS);
    if (ObjectName != MACH_PORT_NULL) mach_port_deallocate(mach_task_self(), ObjectName);
    assert(RegionInfo.protection == VM_PROT_READ);
    const uint64 AcrossRegions[] = {0x5678, 0x9abc};
    assert(Memory.WriteRaw(ProtectedAddress + 0xff8, AcrossRegions, sizeof(AcrossRegions)));
    assert(Memory.Read<uint64>(ProtectedAddress + 0xff8) == AcrossRegions[0]);
    assert(Memory.Read<uint64>(ProtectedAddress + 0x1000) == AcrossRegions[1]);
    assert(Process.FreeMemory(ProtectedAddress, 0x2000));

    // FString allocations can reuse an address whose old page was already cached.
    FUnrealRuntime Runtime;
    Runtime.Bridge = &Bridge;
    Runtime.ScratchArenaSize = 0x1000;
    Runtime.ScratchArena = Arena.AllocateZeroed(Runtime.ScratchArenaSize, 16);
    // A failed name lookup during travel must not poison reflection caches.
    // The bridge rejects the unavailable constructor without executing a command.
    assert(Runtime.FindName("TravelPendingName").ComparisonIndex == 0);
    assert(Runtime.NameLookupCache.count("TravelPendingName") == 0);
    assert(Runtime.CreateName("TravelPendingName").ComparisonIndex == 0);
    assert(Runtime.NameLookupCache.count("TravelPendingName") == 0);
    assert(!Runtime.FindPropertyInStruct(EmptyBody, "TravelPendingProperty").IsValid());
    assert(Runtime.PropertyCache.empty());
    assert(Runtime.FindFunctionInClass(EmptyBody, "TravelPendingFunction") == InvalidRemoteAddress);
    assert(Runtime.FunctionCache.empty());
    assert(Runtime.GetNameString(FName{777, 0}).empty());
    assert(Runtime.NameStringCache.empty());
    // A stale FName read from a freed object must never reach NameToString,
    // which indexes the pool's blocks without bounds checks.
    const auto NamePool = Arena.AllocateZeroed(FUnrealLayout::NamePool_Blocks + 4 * sizeof(FRemoteAddress), 16);
    assert(Memory.Write<uint32>(NamePool + FUnrealLayout::NamePool_CurrentBlock, 1));
    assert(Memory.Write<uint32>(NamePool + FUnrealLayout::NamePool_CurrentByteCursor, 0x40));
    assert(Memory.Write<FRemoteAddress>(NamePool + FUnrealLayout::NamePool_Blocks, NamePool));
    assert(Memory.Write<FRemoteAddress>(NamePool + FUnrealLayout::NamePool_Blocks + sizeof(FRemoteAddress), NamePool));
    Memory.InvalidateCache();
    Runtime.Globals.NamePool = NamePool;
    assert(Runtime.IsNameEntryReadable(FName{0xfff0, 0}));
    assert(Runtime.IsNameEntryReadable(FName{(1 << 16) | 0x1f, 0}));
    assert(!Runtime.IsNameEntryReadable(FName{(1 << 16) | 0x20, 0}));
    assert(!Runtime.IsNameEntryReadable(FName{2 << 16, 0}));
    assert(!Runtime.IsNameEntryReadable(FName{static_cast<int32>(0xa000d28au), 0}));
    assert(Runtime.GetNameString(FName{2 << 16, 0}).empty() && Runtime.NameStringCache.empty());
    Runtime.Globals.NamePool = InvalidRemoteAddress;
    // A missing rep-notify parameter block must be rejected before it reaches
    // the game thread. ProcessEvent would otherwise memcpy from address zero.
    const auto FakeFunction = Arena.AllocateZeroed(0x100, 16);
    assert(Memory.Write<uint16>(FakeFunction + Runtime.Layout.UFunction_FunctionFlags + 6, 4));
    const auto SequenceBeforeInvalidCall = Bridge.GetPumpSequence();
    uint8 ShortParameters = 0;
    assert(!Runtime.CallProcessEvent(FakeFunction, FakeFunction, nullptr, 0));
    assert(!Runtime.CallProcessEvent(FakeFunction, FakeFunction, &ShortParameters, 1));
    assert(!Runtime.CallProcessEvent(FakeFunction, FakeFunction, nullptr, 4));
    assert(Bridge.GetPumpSequence() == SequenceBeforeInvalidCall);
    const char16_t OldName[] = u"Object", NewName[] = u"Engine";
    const auto ReusedData = Arena.AllocateAndWrite(OldName, sizeof(OldName), 16);
    struct FStringStorage { FRemoteAddress Data; int32 Num; int32 Max; } Storage{ReusedData, 7, 7};
    const auto FStringAddress = Arena.AllocateAndWrite(&Storage, sizeof(Storage), 16);
    Memory.InvalidateCache();
    assert(Memory.ReadWideString(ReusedData, 7) == L"Object");
    assert(Memory.WriteRaw(ReusedData, NewName, sizeof(NewName)));
    assert(Runtime.ReadUnrealString(FStringAddress) == L"Engine");

    // A packed boolean shares its byte with other flags. ByteMask is not the
    // ByteOffset, and the Mac ElementSize precedes RepIndex at +0x3c.
    const auto& Profile = GetActiveBuildProfile();
    Runtime.Layout.UStruct_SuperStruct = Profile.ObjectLayout.UStructSuperStruct;
    Runtime.Layout.UStruct_ChildProperties = Profile.ObjectLayout.UStructChildProperties;
    Runtime.Layout.UProperty_ElementSize = Profile.ObjectLayout.UPropertyElementSize;
    Runtime.Layout.UProperty_ArrayDim = Profile.ObjectLayout.UPropertyElementSize - 4;
    Runtime.Layout.UProperty_Offset_Internal = Profile.ObjectLayout.UPropertyOffsetInternal;
    Runtime.Layout.UProperty_PropertyFlags = Profile.ObjectLayout.UPropertyFlags;
    Runtime.Layout.UBoolProperty_FieldMask = Profile.ObjectLayout.UBoolPropertyFieldMask;
    Runtime.NameLookupCache["bIsDisconnecting"] = FName{123, 0};
    Runtime.NameStringCache[uint64(456) << 32] = "BoolProperty";
    const auto OwnerStruct = Arena.AllocateZeroed(0x80, 16);
    const auto Property = Arena.AllocateZeroed(0x90, 16);
    const FName PropertyName{123, 0}, ClassName{456, 0};
    const auto FieldClass = Arena.AllocateAndWrite(&ClassName, sizeof(ClassName), 16);
    const auto Object = Arena.AllocateZeroed(0x80, 16);
    assert(Memory.Write<FRemoteAddress>(OwnerStruct + 0x50, Property));
    assert(Memory.Write<FRemoteAddress>(Property + 8, FieldClass));
    assert(Memory.Write<FName>(Property + 0x28, PropertyName));
    assert(Memory.Write<int32>(Property + 0x34, 1));
    assert(Memory.Write<int32>(Property + 0x38, 1));
    assert(Memory.Write<int32>(Property + 0x3c, 77)); // different RepIndex
    assert(Memory.Write<int32>(Property + 0x4c, 0x60));
    const uint8 BoolMetadata[] = {1, 0, 0x08, 0x08};
    assert(Memory.WriteRaw(Property + 0x78, BoolMetadata, sizeof(BoolMetadata)));
    assert(Memory.Write<FRemoteAddress>(Object + 0x10, OwnerStruct));
    assert(Memory.Write<uint8>(Object + 0x60, 0xa8));
    assert(Memory.Write<uint8>(Object + 0x68, 0xcc));
    const auto Reflected = Runtime.FindPropertyInStruct(OwnerStruct, "bIsDisconnecting");
    assert(Reflected.ElementSize == 1 && Reflected.ByteOffset == 0 && Reflected.FieldMask == 8);
    const auto Handle = Runtime.MakeHandle(Object);
    assert(Handle.GetBoolProperty("bIsDisconnecting"));
    assert(Handle.SetBoolProperty("bIsDisconnecting", false));
    assert(Memory.Read<uint8>(Object + 0x60) == 0xa0);
    assert(Memory.Read<uint8>(Object + 0x68) == 0xcc);
    assert(Handle.SetBoolProperty("bIsDisconnecting", true));
    assert(Memory.Read<uint8>(Object + 0x60) == 0xa8);

    assert(Profile.ResolvePlaylistPath("Playlist_DefaultSolo") == "Playlist_DefaultSolo");
    assert(Profile.ResolvePlaylistPath("Playlist_DefaultDuo") == "Playlist_DefaultDuo");
    assert(Profile.ResolvePlaylistPath("Playlist_DefaultSquad") == "Playlist_DefaultSquad");
    assert(Profile.ResolvePlaylistPath("Playlist_PlaygroundV2").empty());
    assert(Profile.ResolvePlaylistPath("Playlist_ShowdownAlt_Solo") == "Playlist_ShowdownAlt_Solo");
    assert(!FortArena::CanStart(0) && !FortArena::CanStart(1) && FortArena::CanStart(2));
    for (const auto* Name : {"Playlist_ShowdownAlt_Solo", "Playlist_ShowdownAlt_Solo.Playlist_ShowdownAlt_Solo",
        "FortPlaylistAthena Playlist_ShowdownAlt_Solo.Playlist_ShowdownAlt_Solo"}) assert(FortArena::IsArenaPlaylist(Name));
    assert(!FortArena::IsArenaPlaylist("Playlist_DefaultSolo"));
    using FHuman = FortArena::FHumanConnection;
    const FHuman Host{1, 11, 0, 0, true, true}, Guest{2, 22, 100, 2, false, true};
    assert(FortArena::CountConnectedHumans({Host}) == 1);
    assert(FortArena::CountConnectedHumans({Host, Guest}) == 2);
    assert(FortArena::CountConnectedHumans({Host, Host, Guest, Guest}) == 2);
    auto Bad = Guest; Bad.bEligible = false; // bot, spectator, disconnecting, stale weak ref
    assert(FortArena::CountConnectedHumans({Host, Bad}) == 1);
    Bad = Guest; Bad.ConnectionController = 999; // connection recycled for someone else
    assert(FortArena::CountConnectedHumans({Host, Bad}) == 1);
    assert(FortArena::CountConnectedHumans({Host, Bad, Guest}) == 2); // stale entry cannot consume a live state
    Bad = Guest; Bad.Connection = 0;
    assert(FortArena::CountConnectedHumans({Host, Bad}) == 1);
    Bad = Guest; Bad.PlayerState = Host.PlayerState;
    assert(FortArena::CountConnectedHumans({Host, Bad}) == 1);
    Bad = Guest; Bad.Controller = 3; Bad.PlayerState = 33; Bad.ConnectionController = 3;
    assert(FortArena::CountConnectedHumans({Host, Guest, Bad}) == 2); // duplicate net connection
    assert(FortArena::CanStart(FortArena::CountConnectedHumans({Host, Guest})));
    assert(!FortArena::CanStart(FortArena::CountConnectedHumans({Host})));
    // A two-player match only earns the win; it cannot farm lobby-size tiers.
    for (int Rank : {25, 15, 5}) assert(!FortArena::EarnedPlacement(2, 1, Rank));
    assert(FortArena::EarnedPlacement(2, 1, 1));
    assert(!FortArena::EarnedPlacement(1, 1, 1));
    assert(!FortArena::EarnedPlacement(100, 0, 1));
    assert(!FortArena::EarnedPlacement(25, 25, 25));
    assert(FortArena::EarnedPlacement(26, 25, 25));
    assert(!FortArena::EarnedPlacement(26, 26, 25));
    // The event each client is told it entered: the lobby's ids (Tools/Lobby/arena.js, lategame.js).
    const auto ArenaEvent = FortArena::CompetitiveEventFor(false, "");
    assert(ArenaEvent && ArenaEvent->EventId == "epicgames_Arena_S13_Solo" && ArenaEvent->WindowId == "Arena_S13_Division1_Solo" &&
        ArenaEvent->GroupId == "Arena_S13");
    const auto LateSolo = FortArena::CompetitiveEventFor(true, "solo");
    assert(LateSolo && LateSolo->EventId == "saturnfn_LateGame_S13_Solo" && LateSolo->WindowId == "LateGame_S13_Solo_Division1" &&
        LateSolo->GroupId == "LateGame_S13_Solo");
    const auto LateDuo = FortArena::CompetitiveEventFor(true, "duo");
    assert(LateDuo && LateDuo->EventId == "saturnfn_LateGame_S13_Duo" && LateDuo->WindowId == "LateGame_S13_Duo_Division1" &&
        LateDuo->GroupId == "LateGame_S13_Duo");
    assert(!FortArena::CompetitiveEventFor(true, "trio"));
    assert(!FortArena::CompetitiveEventFor(true, "squad") && !FortArena::CompetitiveEventFor(true, ""));
    Bridge.Shutdown();
    std::puts("PASS: Mach-O/UUID, UTF-16, System V bridge, fresh FString, Mac property flags, BR playlists and owned lobby travel URL");
}

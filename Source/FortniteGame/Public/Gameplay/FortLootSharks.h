#pragma once

#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "FortniteGame/Public/Gameplay/FortWaterSurface.h"
#include "FortniteGame/Public/Gameplay/FortAbilitySet.h"
#include "Runtime/Core/Public/Math/RandomStream.h"
#include <algorithm>
#include <set>

namespace FortSharks
{
    // Unreal distances are centimetres. A cast can attract a shark, but the
    // native fishing projectile must actually reach it before it may tether.
    constexpr size_t MaxSharks = 12;
    constexpr float LureRadius = 2500.f, BiteRadius = 220.f;
    inline bool CanSpawnAt(const FVector& Point, const std::vector<FVector>& Occupied)
    {
        return FortAI::IsFinite(Point) && Occupied.size() < MaxSharks &&
            std::none_of(Occupied.begin(), Occupied.end(), [&](const auto& Other) { return FVector::Distance2D(Point, Other) < 5000.f; });
    }

    inline bool InRange(const FVector& Shark, const FVector& Lure, float BestDistance)
    {
        return std::fabs(Shark.Z - Lure.Z) < 250.f && FVector::Distance(Shark, Lure) < BestDistance;
    }
}

// In 13.40 Mac the wildlife overlay's volumes have null BrushComponent
// and RootComponent. Collect the boat spawner locations before the spawners
// destroy themselves. The water trace below uses the current flood height.
class FFortLootSharks
{
public:
    void AddBoatSite(const FObjectHandle& Spawner)
    {
        if (bInitialized) return;
        const auto Point = AActor(Spawner).GetActorLocation();
        if (!FortAI::IsFinite(Point) || Point == FVector()) return;
        Sites.push_back(Point);
        const auto Size = static_cast<int32>(Sites.size());
        std::swap(Sites.back(), Sites[Random.RandomRange(0, Size)]);
    }

    void Tick(FEngineRuntime& Engine, const UWorld& World)
    {
        if (Sites.empty() && Occupied.empty()) return;
        const auto Now = FPlatformMisc::GetTimeMilliseconds();
        if (Now < NextCheck) return;
        NextCheck = Now + 200;
        const auto& Runtime = World.GetObject().GetRuntime();
        if (!bRequested)
        {
            FortAssets::RequestAsyncLoad(Runtime, World.GetObject(), Runtime.CreateName(PawnPath), true, -72001);
            bRequested = true;
        }
        // The aircraft transition clears warmup AI. Populate once afterwards,
        // without replacing sharks that players have already eliminated.
        const auto Phase = AFortGameStateAthena(World.GetGameState()).GetGamePhase();
        if (Phase != EAthenaGamePhase::Aircraft && Phase != EAthenaGamePhase::SafeZones) return;
        if (!bInitialized)
        {
            const auto Class = FortAssets::LoadAssetPath(Runtime, PawnPath, Runtime.FindClass("Class"));
            if (!Class) { Sites.clear(); UE_LOG_WARNING("Sharks", "SpicySake pawn unavailable"); return; }
            // A class can be visible while its dependencies are still streaming.
            if (Class.ReadField<uint32>(Runtime.GetLayout().UObject_ObjectFlags) & (0x400 | 0x1000)) return;
            for (const auto& Shark : World.GetAllActorsOfClass(Class)) Occupied.push_back(FortAI::PositionOf(Shark));
            bInitialized = true;
        }
        if (!Sites.empty() && Occupied.size() < FortSharks::MaxSharks)
        {
            TrySpawn(Engine, World);
            if (Sites.empty() || Occupied.size() >= FortSharks::MaxSharks)
                UE_LOG_DISPLAY("Sharks", "Populated " + std::to_string(Occupied.size()) + " wildlife sites");
        }
        if (!Occupied.empty()) CheckFishingLines(World);
    }

private:
    static constexpr auto PawnPath = "/SpicySake/Pawns/NPC_Pawn_SpicySake_Parent.NPC_Pawn_SpicySake_Parent_C";
    static constexpr auto PawnName = "NPC_Pawn_SpicySake_Parent_C";

    void TrySpawn(FEngineRuntime& Engine, const UWorld& World)
    {
        const auto& Runtime = World.GetObject().GetRuntime();
        const auto Site = Sites.back();
        Sites.pop_back();
        const float Angle = Random.RandomFloatRange(0.f, 6.2831853f);
        for (int Attempt = 0; Attempt < 4; ++Attempt)
        {
            const float Heading = Angle + Attempt * 1.5707963f;
            const FVector Point = Site + FVector(std::cos(Heading), std::sin(Heading), 0) * Random.RandomFloatRange(1200, 3500);
            if (!FortSharks::CanSpawnAt(Point, Occupied)) continue;
            const auto Surface = FortWater::TraceSurface(World.GetGameState(), {Point.X, Point.Y, 25000}, {Point.X, Point.Y, -25000}, 250);
            if (!Surface.bValid || !Surface.bBlocking || !Surface.Actor.IsA("FortWaterBodyActor")) continue;
            const auto Class = Runtime.FindClass(PawnName);
            const auto Shark = World.SpawnActor(Class, FTransform::FromLocation(Surface.Point), {});
            if (!Shark) continue;
            if (!Shark.GetObjectProperty("Controller")) Shark.InvokeFunction("SpawnDefaultController");
            if (!Shark.GetObjectProperty("Controller"))
            {
                // SpawnDefaultController can be a no-op in the client build.
                const auto Controller = World.SpawnActor(Shark.GetObjectProperty("AIControllerClass"),
                    FTransform::FromLocation(Surface.Point), {});
                auto Pawn = Shark.GetAddress();
                if (Controller) Controller.InvokeFunction("Possess", &Pawn, sizeof(Pawn));
                if (!Controller || Shark.GetObjectProperty("Controller") != Controller)
                {
                    if (Controller) AActor(Controller).DestroyActor();
                    AActor(Shark).DestroyActor();
                    UE_LOG_WARNING("Sharks", "SpicySake controller unavailable");
                    return;
                }
            }
            // This client can omit the server attribute effects and default
            // abilities. Restore them only at creation (NPCWildlifeShark).
            AFortPlayerPawnAthena NPC(Shark);
            if (NPC.GetHealth() <= 0)
            {
                NPC.SetMaxHealth(2000.f);
                NPC.SetHealth(2000.f);
            }
            const auto ASC = NPC.GetAbilitySystemComponent();
            const auto Container = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpecContainer");
            const auto Items = Runtime.FindPropertyInStruct(Container.GetAddress(), "Items");
            const auto Specs = ASC.GetPropertyAddress("ActivatableAbilities");
            if (Specs && Items.IsValid() && Runtime.GetMemory().Read<FScriptArrayView>(Specs + Items.Offset).ArrayNum == 0)
            {
                FFortAbilityGrantor Grantor;
                Grantor.Initialize(Engine);
                Grantor.GrantAbilitySet(NPC, "/SpicySake/Abilities/GAS_SpicySake.GAS_SpicySake");
            }
            AActor(Shark).SetReplicates(true);
            AActor(Shark).ForceNetUpdate();
            Occupied.push_back(Surface.Point);
            UE_LOG_DISPLAY("Sharks", Shark.GetName() + " at " + std::to_string(Point.X) + ", " + std::to_string(Point.Y));
            return;
        }
    }

    static void CheckFishingLines(const UWorld& World)
    {
        const auto& Runtime = World.GetObject().GetRuntime();
        const auto Lines = World.GetAllActorsOfClass(Runtime.FindClass("Prj_Athena_FloppingRabbit_C"));
        if (Lines.empty()) return;
        const auto Sharks = World.GetAllActorsOfClass(Runtime.FindClass(PawnName));
        std::set<FRemoteAddress> Claimed;
        for (const auto& Line : Lines)
        {
            if (Line.GetBoolProperty("bActorIsBeingDestroyed") || Line.GetBoolProperty("bProjectileGone") ||
                Line.GetBoolProperty("bDummyProjectile") || !Line.GetBoolProperty("bStartedFishingSession")) continue;
            const auto Player = Line.GetObjectProperty("Instigator");
            if (!Player || !Player.GetObjectProperty("Controller").IsA("PlayerController") || Player.GetBoolProperty("bIsDBNO") ||
                Player.GetBoolProperty("bIsHiddenForDeath") || Player.GetObjectProperty("TetherComponent").GetObjectProperty("TetherPawn") ||
                !Player.GetObjectProperty("CurrentWeapon").IsA("B_FloppingRabbit_Weap_Athena_C")) continue;
            if (Claimed.contains(Player.GetAddress())) continue;
            const auto Bobber = FortAI::PositionOf(Line);
            FObjectHandle Closest;
            float Distance = FortSharks::LureRadius;
            for (const auto& Shark : Sharks)
            {
                if (Claimed.contains(Shark.GetAddress()) || Shark.GetBoolProperty("bActorIsBeingDestroyed") ||
                    Shark.GetBoolProperty("bIsHiddenForDeath") || Shark.GetObjectProperty("TetheredFollower")) continue;
                const auto Position = FortAI::PositionOf(Shark);
                if (!FortSharks::InRange(Position, Bobber, Distance) || AFortPlayerPawnAthena(Shark).GetHealth() <= 0) continue;
                Closest = Shark;
                Distance = FVector::Distance(Position, Bobber);
            }
            if (!Closest) continue;
            const auto Position = FortAI::PositionOf(Closest);
            const auto Path = FortAI::Trace(Closest, Position, Bobber);
            if (!Path.bValid || (Path.bBlocking && Path.Actor != Line && Path.Actor != Player)) continue;
            Claimed.insert(Player.GetAddress());
            Claimed.insert(Closest.GetAddress());
            if (Distance <= FortSharks::BiteRadius)
            {
                // AttemptTether checks NPC.Tetherable, attaches the bobber and
                // dispatches the game's own rider and follower events.
                struct { FRemoteAddress HitActor; uint8 Tethered = 0; } Args{Closest.GetAddress()};
                if (Line.InvokeFunction("AttemptTether", &Args, sizeof(Args)) && Args.Tethered)
                    UE_LOG_DISPLAY("Sharks", "Fishing line attached to " + Closest.GetName());
                continue;
            }
            // The server navigation mesh is absent. Guide the untethered pawn
            // to the float, leaving vertical motion and rider input to the game.
            const auto Movement = Closest.GetObjectProperty("CharacterMovement");
            const FVector Heading = FVector(Bobber.X - Position.X, Bobber.Y - Position.Y, 0).GetSafeNormal();
            const auto Velocity = Movement.GetProperty<FVector>("Velocity");
            Movement.SetProperty("Velocity", Heading * 800.f + FVector(0, 0, Velocity.Z));
        }
    }

    FRandomStream Random;
    std::vector<FVector> Sites, Occupied;
    uint64 NextCheck = 0;
    bool bRequested = false, bInitialized = false;
};

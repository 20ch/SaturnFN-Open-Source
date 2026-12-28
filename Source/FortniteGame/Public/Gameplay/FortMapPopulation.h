#pragma once

#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include "Runtime/Engine/Public/Engine/World.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Gameplay/FortLoot.h"
#include "FortniteGame/Public/Gameplay/FortLootSharks.h"
#include "FortniteGame/Public/Gameplay/FortWeaponVisuals.h"
#include "FortniteGame/Public/Player/FortPlayerBootstrap.h"
#include "FortniteGame/Public/AI/FortAIPresentation.h"
#include <deque>
#include <set>
#include "Runtime/Core/Public/Math/RandomStream.h"

// Restore the actors authored into Apollo, using the shipped Blueprint spawn
// logic, vehicle definitions, patrol routes and bot customization data.
class FFortMapPopulation
{
public:
    void Reset() { Sharks = {}; Pending.clear(); PendingEquipment.clear(); Seen.clear(); AircraftRestored.clear(); Vehicles = Guards = 0; bNothingToDiscover = false; VehicleAssets.clear(); VehicleAssetsDeadline = 0; bVehicleAssetsLogged = false; }
    bool IsReady() const { return Pending.empty() && PendingEquipment.empty() && (!Seen.empty() || bNothingToDiscover); }

    static bool InitializeVehicleFuel(const FObjectHandle& Vehicle)
    {
        if (!Vehicle || !Vehicle.IsA("FortDagwoodVehicle")) return true;
        float Fuel = 0, Capacity = 0;
        if (!Vehicle.InvokeFunction("GetFuel", &Fuel, sizeof(Fuel)) || Fuel > 0) return true;
        if (!Vehicle.InvokeFunction("GetFuelCapacity", &Capacity, sizeof(Capacity)) || !std::isfinite(Capacity) || Capacity <= 0) return false;
        const auto Config = Vehicle.GetObjectProperty("FortDagwoodVehicleConfigs");
        float Minimum = Config.GetProperty<float>("MinStartingFuel"), Maximum = Config.GetProperty<float>("MaxStartingFuel");
        const auto& Runtime = Vehicle.GetRuntime();
        const auto Attribute = Runtime.FindObject("/Script/GameplayAbilities.GameplayAttributeData");
        const auto Current = Attribute ? Runtime.FindPropertyInStruct(Attribute.GetAddress(), "CurrentValue") : FPropertyInfo();
        const auto FuelSet = Vehicle.GetObjectProperty("VehicleFuelSet");
        if (Maximum <= 0 && FuelSet && Current.IsValid())
        {
            const auto Min = FuelSet.FindProperty("MinFuelAtSpawn"), Max = FuelSet.FindProperty("MaxFuelAtSpawn");
            if (Min.IsValid() && Max.IsValid())
            {
                Minimum = Runtime.GetMemory().Read<float>(FuelSet.GetAddress() + Min.Offset + Current.Offset);
                Maximum = Runtime.GetMemory().Read<float>(FuelSet.GetAddress() + Max.Offset + Current.Offset);
            }
        }
        if (Maximum > 0 && Maximum <= 1 && Capacity > 1) { Minimum *= Capacity; Maximum *= Capacity; }
        // Some client configurations omit the server's starting range. Preserve
        // the native tank capacity, using a full tank when no range is supplied.
        if (!std::isfinite(Minimum) || !std::isfinite(Maximum) || Maximum <= 0 || Minimum > Maximum) Minimum = Maximum = Capacity;
        static FRandomStream Random;
        Fuel = std::clamp(Random.RandomFloatRange(Minimum, Maximum), 0.0f, Capacity);
        if (!Vehicle.InvokeFunction("SetFuel", &Fuel, sizeof(Fuel))) return false;
        Vehicle.InvokeFunction("OnRep_ServerFuel");
        float Applied = 0;
        return Vehicle.InvokeFunction("GetFuel", &Applied, sizeof(Applied)) && Applied > 0;
    }

    static bool RepairBotEquipment(FEngineRuntime& Engine, const UWorld& World, const FObjectHandle& Controller, bool bInitializeVitals = false)
    {
        if (!Controller || !Controller.IsA("FortAthenaAIBotController") || Controller.GetBoolProperty("bActorIsBeingDestroyed")) return false;
        const auto& Runtime = Engine.GetUnrealRuntime();
        const auto Pawn = Controller.GetObjectProperty("Pawn");
        const auto Data = Controller.GetObjectProperty("BotData");
        if (!Pawn || !Data || Pawn.GetBoolProperty("bActorIsBeingDestroyed") || Pawn.GetBoolProperty("bIsHiddenForDeath")) return false;
        if (FortAI::IsGuard(Pawn))
        {
            if (const auto State = Controller.GetObjectProperty("PlayerState")) AFortPlayerStateAthena(State).SetTeamIndex(1, true);
            Pawn.SetProperty<uint8>("Team", 1);
        }
        // SpawnAndConfigureAI's server attribute effects leave MANG pawns at
        // zero health in this client. Initialize once while processing their
        // spawner; equipment repairs during play must never heal an NPC.
        if (bInitializeVitals && !Pawn.GetBoolProperty("bIsHiddenForDeath"))
        {
            AFortPlayerPawnAthena NPC(Pawn);
            float Maximum = 0;
            Pawn.InvokeFunction("GetMaxHealth", &Maximum, sizeof(Maximum));
            // Native spawns can have valid vitals with a nonzero minimum or
            // invulnerability left by warmup. Remove those for every new NPC.
            NPC.RemoveMinimumClamps();
            NPC.SetCanBeDamaged(true);
            Pawn.SetBoolProperty("bIsInvulnerable", false);
            if (NPC.GetHealth() <= 0 || Maximum <= 0)
            {
                const bool Boss = Controller.IsA("BP_MangPlayerController_Boss_C");
                const float Health = Boss ? 400.0f : 100.0f;
                const float Shield = Boss ? 400.0f : 100.0f;
                NPC.RemoveMinimumClamps();
                NPC.SetMaxHealth(Health); NPC.SetHealth(Health);
                NPC.SetMaxShield(Shield); NPC.SetShield(Shield);
                NPC.SetCanBeDamaged(true);
                UE_LOG_DISPLAY("MapPopulation", Controller.GetName() + ": initialized health " + std::to_string(static_cast<int32>(NPC.GetHealth())));
            }
        }
        auto Inventory = Controller.GetObjectProperty("Inventory");
        if (!Inventory)
        {
            Inventory = World.SpawnActor(Runtime.FindClass("FortInventory"), FTransform(), Controller);
            if (!Inventory || !Controller.SetObjectProperty("Inventory", Inventory)) return false;
        }
        const FFortInventory Items{AFortPlayerControllerAthena(Controller)};
        const auto Startup = Data.GetObjectProperty("StartupInventory");
        const auto Array = Startup.GetArrayProperty("Items");
        const auto Type = Runtime.FindObject("/Script/FortniteGame.ItemAndCount");
        const int32 Stride = Type ? Runtime.GetMemory().Read<int32>(Type.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize) : 0;
        const auto Item = Type ? Runtime.FindPropertyInStruct(Type.GetAddress(), "Item") : FPropertyInfo();
        const auto Count = Type ? Runtime.FindPropertyInStruct(Type.GetAddress(), "Count") : FPropertyInfo();
        bool Complete = Stride > 0 && Stride <= 256 && Item.IsValid() && Count.IsValid() &&
            Item.Offset + 8 <= Stride && Count.Offset + 4 <= Stride && Array.ArrayNum > 0 && Array.ArrayNum <= 128 && Array.Data;
        FGuid Weapon;
        if (Complete) for (int32 Index = 0; Index < Array.ArrayNum; ++Index)
        {
            const auto Entry = Array.Data + Index * Stride;
            const auto Definition = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Entry + Item.Offset));
            const int32 Quantity = Runtime.GetMemory().Read<int32>(Entry + Count.Offset);
            if (!Definition || Quantity <= 0) continue;
            auto Existing = Items.FindItemByDefinition(Definition);
            if (!Existing.IsValid())
            {
                const int32 Clip = FFortLoot::GetClipSize(Definition);
                Complete = Items.AddItem(Definition, Quantity, std::max(Clip, 0)) == Quantity && Complete;
                Existing = Items.FindItemByDefinition(Definition);
            }
            if (!Weapon.IsValid() && Definition.IsA("FortWeaponRangedItemDefinition")) Weapon = Existing.ItemGuid;
        }
        if (Weapon.IsValid() && !Pawn.GetObjectProperty("CurrentWeapon")) Complete = Items.EquipItem(Weapon) && Complete;
        const auto Held = Pawn.GetObjectProperty("CurrentWeapon");
        RestrictWeaponScopeToOwner(Held);
        int32 Magazine = 0;
        // GetClipSize is not a reflected function on the item definition. The
        // equipped weapon reads its actual native stat row via GetBulletsPerClip.
        if (Held && Held.InvokeFunction("GetBulletsPerClip", &Magazine, sizeof(Magazine)) && Magazine > 0 && Magazine <= 1000)
        {
            const int32 Previous = Held.GetProperty<int32>("AmmoCount");
            if (Previous <= 0)
            {
                Held.SetProperty("AmmoCount", Magazine);
                int32 Old = Previous;
                Held.InvokeFunction("OnRep_AmmoCount", &Old, sizeof(Old));
                const auto Entry = Items.FindItemByDefinition(Held.GetObjectProperty("WeaponData"));
                if (Entry.IsValid()) Items.SetItemLoadedAmmo(Entry.ItemGuid, Magazine);
            }
            FRemoteAddress Ammo = 0;
            if (Held.InvokeFunction("GetWeaponDataAmmoWorldItemDefinition", &Ammo, sizeof(Ammo)) && Ammo)
            {
                const auto Definition = Runtime.MakeHandle(Ammo);
                if (!Items.FindItemByDefinition(Definition).IsValid()) Items.AddItem(Definition, std::max(Magazine * 6, 30));
            }
        }
        const auto Customization = Data.GetObjectProperty("CharacterCustomization");
        const auto Source = Customization.GetPropertyAddress("CustomizationLoadout");
        const auto Target = Pawn.GetPropertyAddress("CosmeticLoadout");
        const auto Loadout = Runtime.FindObject("/Script/FortniteGame.FortAthenaLoadout");
        FObjectHandle Character;
        if (Source && Target && Loadout) for (const char* Member : {"Character", "Backpack", "Pickaxe", "Glider", "SkyDiveContrail"})
        {
            const auto Field = Runtime.FindPropertyInStruct(Loadout.GetAddress(), Member);
            if (!Field.IsValid() || Field.ElementSize != sizeof(FRemoteAddress)) continue;
            const auto Object = Runtime.GetMemory().ReadPointer(Source + Field.Offset);
            Runtime.GetMemory().Write<FRemoteAddress>(Target + Field.Offset, Object);
            if (std::string_view(Member) == "Character") Character = Runtime.MakeHandle(Object);
        }
        // Library mode's CustomizationLoadout is only a fallback (a default
        // Ramirez on MANG guards). Use the spawner's chosen faction set instead.
        if (FortAI::IsGuard(Pawn) && Data.GetProperty<uint8>("OverrideCosmeticMode") == 1)
        {
            Character = ResolveGuardCharacter(World, Controller, Data);
            const auto Field = Runtime.FindPropertyInStruct(Loadout.GetAddress(), "Character");
            if (Character && Target && Field.IsValid() && Field.ElementSize == sizeof(FRemoteAddress))
                Runtime.GetMemory().Write<FRemoteAddress>(Target + Field.Offset, Character.GetAddress());
            else
            {
                Complete = false;
                UE_LOG_WARNING("MapPopulation", "Could not resolve the faction costume for " + Controller.GetName());
            }
        }
        if (Character) Complete = FFortPlayerBootstrap::ApplyNPCCharacter(Pawn, Character) && Complete;
        // Listen-server NPCs do not receive their own cosmetic/visibility reps.
        // Restore both the main mesh and each character part (a fixed UObject
        // array, not a TArray), preserving the boss's authored character.
        AActor(Pawn).SetActorHiddenInGame(false);
        AActor(Pawn).SetNetCullDistanceSquared(40000000000.0f);
        const auto ShowMesh = [](const FObjectHandle& Mesh) {
            if (!Mesh) return;
            struct { bool Hidden = false; bool Propagate = true; } Hidden;
            struct { bool Visible = true; bool Propagate = true; } Visible;
            float Distance = 200000;
            Mesh.InvokeFunction("SetHiddenInGame", &Hidden, sizeof(Hidden));
            Mesh.InvokeFunction("SetVisibility", &Visible, sizeof(Visible));
            Mesh.InvokeFunction("SetCullDistance", &Distance, sizeof(Distance));
        };
        ShowMesh(Pawn.GetObjectProperty("Mesh"));
        const auto Parts = Pawn.FindProperty("CharacterPartSkeletalMeshComponents");
        if (Parts.IsValid() && Parts.ElementSize == sizeof(FRemoteAddress))
            for (int32 Index = 0; Index < std::min(Parts.ArrayDim, 16); ++Index)
                ShowMesh(Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Pawn.GetAddress() + Parts.Offset + Index * Parts.ElementSize)));
        FortAI::RestoreAnimations(Pawn);
        FortAI::EnableWeaponHits(Pawn);
        AActor(Pawn).ForceNetUpdate();
        UE_LOG_DISPLAY("MapPopulation", Controller.GetName() + ": " + std::to_string(Items.GetItemCount()) +
            " inventory entries, equipment " + (Complete ? "ready" : "incomplete"));
        return Complete;
    }

    static FObjectHandle EnsureBotManager(FEngineRuntime& Engine, const UWorld& World)
    {
        const auto& Runtime = Engine.GetUnrealRuntime();
        const auto GameMode = World.GetAuthorityGameMode();
        if (!GameMode) return {};
        auto Manager = GameMode.GetObjectProperty("ServerBotManager");
        if (Manager) return Manager;
        const auto Class = Runtime.FindClass("FortServerBotManagerAthena");
        if (!Class) return {};
        Manager = Engine.SpawnObject(Class, GameMode);
        if (!Manager || !Manager.SetObjectProperty("CachedGameMode", GameMode) ||
            !Manager.SetObjectProperty("CachedGameState", World.GetGameState())) return {};
        const auto MutatorClass = Runtime.FindClass("FortAthenaMutator_Bots");
        if (MutatorClass)
        {
            const auto Mutator = World.SpawnActor(MutatorClass, FTransform(), GameMode);
            if (Mutator)
            {
                Mutator.SetObjectProperty("CachedGameMode", GameMode);
                Mutator.SetObjectProperty("CachedGameState", World.GetGameState());
                Mutator.SetObjectProperty("ServerBotManagerClass", Class);
                Manager.SetObjectProperty("CachedBotMutator", Mutator);
            }
        }
        GameMode.SetObjectProperty("ServerBotManagerClass", Class);
        if (!GameMode.SetObjectProperty("ServerBotManager", Manager)) return {};
        UE_LOG_DISPLAY("MapPopulation", "Native bot manager ready for Apollo's guards and bosses");
        return Manager;
    }

    // Remove authored AI spawners and controllers spawned by native level startup.
    // Vehicles keep their regular population path.
    static bool HasLiveAI(const UWorld& World)
    {
        if (!World) return true;
        const auto Class = World.GetObject().GetRuntime().FindClass("AIController");
        if (!Class) return true;
        for (const auto& Controller : World.GetAllActorsOfClass(Class))
            if (!Controller.GetBoolProperty("bActorIsBeingDestroyed")) return true;
        return false;
    }

    // bNativeOnly: leaves out the streamed spawner Blueprint, whose class comes and goes with its level.
    static void SuppressAI(const UWorld& World, bool bNativeOnly = false)
    {
        if (!World) return;
        const auto& Runtime = World.GetObject().GetRuntime();
        const auto GameMode = World.GetAuthorityGameMode();
        // These object properties are used by EnsureBotManager above. Clearing
        // the class and cached instance also prevents native recreation through
        // the game mode after a streamed spawner has been disabled.
        if (GameMode.HasProperty("ServerBotManagerClass")) GameMode.SetObjectProperty("ServerBotManagerClass", {});
        if (GameMode.HasProperty("ServerBotManager")) GameMode.SetObjectProperty("ServerBotManager", {});
        for (const char* Class : {"BP_MANG_Spawner_C", "FortAthenaAIBotSpawner", "AIController"})
            for (const auto& Actor : bNativeOnly && std::string_view(Class) == "BP_MANG_Spawner_C" ? std::vector<FObjectHandle>{} : World.GetAllActorsOfClass(Runtime.FindClass(Class)))
            {
                if (Actor.GetBoolProperty("bActorIsBeingDestroyed")) continue;
                // Names/types verified by this build's spawner reflection logs.
                if (Actor.IsA("BP_MANG_Spawner_C"))
                {
                    Actor.SetBoolProperty("SpawnBossAtThisPOI", false);
                    Actor.SetBoolProperty("DebugRespawnOnQuickTimerWhenHenchmenAreDepleted", false);
                    Actor.SetProperty<int32>("NumberOfAIWeAreAllowedToSpawn", 0);
                    Actor.SetObjectProperty("ServerBotManager", {});
                }
                AActor(Actor).SetActorTickEnabled(false);
                if (Actor.IsA("AIController"))
                    if (const auto Pawn = Actor.GetObjectProperty("Pawn")) AActor(Pawn).DestroyActor();
                AActor(Actor).DestroyActor();
            }
    }

    // bAllowVehicles: LateGame leaves the map's vehicles out. Spawning Apollo's 637 vehicle spawners one per tick held
    // the game thread 30 ms to 3 s per vehicle (synchronous asset loads) for the whole warmup, and the warmup countdown
    // waits for IsReady: about 90 s of freezes on the island for vehicles nobody drives in a five-minute endgame.
    void Discover(const UWorld& World, bool bAllowAI = true, bool bAllowVehicles = true)
    {
#if FORT_PLATFORM_MAC
        if (!World || World.GetObject().GetName() != "Apollo_Terrain" || !World.GetAuthorityGameMode()) return;
        const auto& Runtime = World.GetObject().GetRuntime();
        if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
        if (!bAllowAI && !bAllowVehicles) { bNothingToDiscover = true; return; }
        // Guards first; vehicles can keep filling in while the player boards the bus.
        for (const auto& [ClassName, bAI] : {std::pair{"BP_MANG_Spawner_C", true}, std::pair{"FortAthenaVehicleSpawner", false}})
        {
            if (bAI ? !bAllowAI : !bAllowVehicles) continue;
            for (const auto& Actor : World.GetAllActorsOfClass(Runtime.FindClass(ClassName)))
            {
                if (!Seen.insert(Actor.GetAddress()).second) continue;
                Pending.push_back({Actor, Actor.GetFName(), bAI});
                if (!bAI)
                {
                    QueueVehicleDefinitions(Actor);
                    if (bAllowAI && Actor.IsA("Athena_Meatball_L_Spawner_C")) Sharks.AddBoatSite(Actor);
                }
            }
        }
        const size_t Known = VehicleAssets.size();
        RequestVehicleAssets(World);
        if (Known > 0 && !bVehicleAssetsLogged)
        {
            const auto Resident = std::count_if(VehicleAssets.begin(), VehicleAssets.end(), [](const FVehicleAsset& Asset) { return Asset.bResident; });
            UE_LOG_DISPLAY("MapPopulation", std::to_string(Known) + " vehicle definitions on the map, " + std::to_string(VehicleAssets.size()) +
                " assets with their Blueprints, " + std::to_string(Resident) + " already loaded; streaming the others");
        }
#endif
    }

    // Native aircraft startup deletes the warmup AI actors, including MANG.
    // During that startup window only, restore spawners whose entire original
    // population was destroyed. Never respawn a boss eliminated during play.
    void RestoreAircraftGuards(const UWorld& World)
    {
#if FORT_PLATFORM_MAC
        const auto& Runtime = World.GetObject().GetRuntime();
        std::set<FRemoteAddress> ControllersInWorld;
        for (const auto& Controller : World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController")))
            ControllersInWorld.insert(Controller.GetAddress());
        for (const auto& Spawner : World.GetAllActorsOfClass(Runtime.FindClass("BP_MANG_Spawner_C")))
        {
            if (AircraftRestored.contains(Spawner.GetAddress())) continue;
            const auto Bots = Spawner.GetArrayProperty("Spawned Bots Array");
            if (Bots.ArrayNum <= 0 || Bots.ArrayNum > 128) continue;
            bool HasActor = false;
            for (int32 Index = 0; Index < Bots.ArrayNum; ++Index)
            {
                const auto Controller = Spawner.GetArrayElementAsObject("Spawned Bots Array", Index);
                if (!ControllersInWorld.contains(Controller.GetAddress())) continue;
                const auto Live = Runtime.ResolveWeakObjectReference(Runtime.ReadWeakObjectReference(Controller));
                if (!Live || Live.GetBoolProperty("bActorIsBeingDestroyed")) continue;
                const auto Pawn = Live.GetObjectProperty("Pawn");
                if (Pawn && !Pawn.GetBoolProperty("bActorIsBeingDestroyed")) { HasActor = true; break; }
            }
            if (HasActor) continue;
            const auto Address = Spawner.GetPropertyAddress("Spawned Bots Array");
            if (!Address || !Runtime.GetMemory().Write<int32>(Address + FUnrealLayout::FScriptArray_ArrayNum, 0)) continue;
            AircraftRestored.insert(Spawner.GetAddress());
            Pending.push_back({Spawner, Spawner.GetFName(), true});
            UE_LOG_DISPLAY("MapPopulation", "Restoring " + Spawner.GetName() + " after native aircraft cleanup");
        }
#endif
    }

    void Tick(FEngineRuntime& Engine, const UWorld& World)
    {
#if FORT_PLATFORM_MAC
        if (!World || !World.GetAuthorityGameMode()) return;
        Sharks.Tick(Engine, World);
        if (!PendingEquipment.empty())
        {
            RepairBotEquipment(Engine, World, PendingEquipment.front(), true);
            PendingEquipment.pop_front();
            return;
        }
        if (Pending.empty()) return;
        const auto Job = Pending.front();
        const auto CurrentName = Job.Actor.GetFName();
        if (CurrentName.ComparisonIndex != Job.Name.ComparisonIndex || CurrentName.Number != Job.Name.Number ||
            Job.Actor.GetBoolProperty("bActorIsBeingDestroyed")) { Pending.pop_front(); return; }
        if (Job.bAI)
        {
            const int32 ExistingBots = Job.Actor.GetArrayProperty("Spawned Bots Array").ArrayNum;
            if (ExistingBots > 0)
            {
                for (int32 Index = 0; Index < std::min(ExistingBots, 128); ++Index)
                    PendingEquipment.push_back(Job.Actor.GetArrayElementAsObject("Spawned Bots Array", Index));
                Guards += ExistingBots;
                Pending.pop_front();
                return;
            }
            const auto Manager = EnsureBotManager(Engine, World);
            if (!Manager || Job.Actor.GetArrayProperty("FinalPrioritizedSpawnList").ArrayNum == 0) return;
            Job.Actor.SetObjectProperty("ServerBotManager", Manager);
            // The original list has already selected this POI's boss and patrols.
            // TrySpawnAI waits forever for the server nav mesh in the Mac client.
            if (Job.Actor.InvokeFunction("SpawnAndConfigureAI"))
            {
                const int32 Count = Job.Actor.GetArrayProperty("Spawned Bots Array").ArrayNum;
                Guards += Count;
                for (int32 Index = 0; Index < std::min(Count, 128); ++Index)
                    PendingEquipment.push_back(Job.Actor.GetArrayElementAsObject("Spawned Bots Array", Index));
                UE_LOG_DISPLAY("MapPopulation", Job.Actor.GetName() + ": " + std::to_string(Count) + " native guards/bosses");
            }
        }
        else if (!VehicleAssetsReady(World)) return;
        else if (!Job.Actor.GetObjectProperty("SpawnedVehicle"))
        {
            if (Job.Actor.InvokeFunction("SpawnVehicle"))
            {
                ++Vehicles;
                if (!InitializeVehicleFuel(Job.Actor.GetObjectProperty("SpawnedVehicle")))
                    UE_LOG_WARNING("MapPopulation", "Vehicle fuel could not be initialized for " + Job.Actor.GetName());
            }
        }
        Pending.pop_front();
        if (Pending.empty()) UE_LOG_DISPLAY("MapPopulation", "Processed original spawners: " + std::to_string(Vehicles) +
            " vehicle rolls, " + std::to_string(Guards) + " guards/bosses");
#endif
    }

private:
    static FObjectHandle ResolveGuardCharacter(const UWorld& World, const FObjectHandle& Controller, const FObjectHandle& Data)
    {
        const auto& Runtime = Controller.GetRuntime();
        FName Faction;
        for (const auto& Spawner : World.GetAllActorsOfClass(Runtime.FindClass("BP_MANG_Spawner_C")))
        {
            const auto Bots = Spawner.GetArrayProperty("Spawned Bots Array");
            for (int32 Index = 0; Index < std::min(Bots.ArrayNum, 128); ++Index)
                if (Spawner.GetArrayElementAsObject("Spawned Bots Array", Index) == Controller)
                    Faction = Spawner.GetProperty<FName>("SpawnerFactionTag");
            if (!Faction.IsNone()) break;
        }
        if (Faction.IsNone()) return {};
        const auto Reference = Data.GetPropertyAddress("CosmeticCustomizationLibrary");
        const auto Library = Reference ? FortAssets::ResolveSoftObject(Runtime, Reference, Runtime.FindClass("FortAthenaAIBotCosmeticLibraryData")) : FObjectHandle();
        const auto TableReference = Library.GetPropertyAddress("PredefineSetsDataTable");
        const auto Table = TableReference ? FortAssets::ResolveSoftObject(Runtime, TableReference, Runtime.FindClass("DataTable")) : FObjectHandle();
        const auto Type = Table.GetObjectProperty("RowStruct");
        if (!Type || Type.GetName() != "FortBotCosmeticItemSetDataTableRow") return {};
        const int32 Size = Runtime.GetMemory().Read<int32>(Type.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        const auto Tag = Runtime.FindPropertyInStruct(Type.GetAddress(), "SetTag");
        const auto Asset = Runtime.FindPropertyInStruct(Type.GetAddress(), "CharacterAssetId");
        const auto Weight = Runtime.FindPropertyInStruct(Type.GetAddress(), "Weight");
        if (!Tag.IsValid() || Tag.ElementSize != sizeof(FName) || !Asset.IsValid() || Asset.ElementSize != 16 ||
            !Weight.IsValid() || Weight.ElementSize != sizeof(float) || Tag.Offset + 8 > Size || Asset.Offset + 16 > Size || Weight.Offset + 4 > Size) return {};
        static FRandomStream Random;
        FName Selected;
        float Total = 0;
        for (const auto& Row : FortAssets::ReadDataTableRows(Table))
        {
            const auto RowTag = Runtime.GetMemory().Read<FName>(Row.Data + Tag.Offset);
            if (RowTag.ComparisonIndex != Faction.ComparisonIndex || RowTag.Number != Faction.Number) continue;
            const float Value = Runtime.GetMemory().Read<float>(Row.Data + Weight.Offset);
            const auto Name = Runtime.GetMemory().Read<FName>(Row.Data + Asset.Offset + sizeof(FName));
            if (!std::isfinite(Value) || Value <= 0 || Name.IsNone()) continue;
            Total += Value;
            if (Random.RandomFloatRange(0, Total) < Value) Selected = Name;
        }
        if (Selected.IsNone()) return {};
        const auto Name = Runtime.GetNameString(Selected);
        const auto Path = "/Game/Athena/Items/Cosmetics/Characters/" + Name + "." + Name;
        return FortAssets::LoadAssetPath(Runtime, Path, Runtime.FindClass("AthenaCharacterItemDefinition"));
    }

    // SpawnVehicle loads the spawner's vehicle definition, then the definition's vehicle Blueprint, with blocking loads:
    // 0.4 to 2.4 s for each new vehicle type, on the island during warmup (Solo/Duo host logs, 2026-12-05). Discover asks the
    // engine to stream both in the background first; vehicle spawns wait until they are resident, for VehicleAssetsWaitMs
    // at most (then SpawnVehicle loads whatever is missing itself, as before). Guards spawn meanwhile.
    struct FVehicleAsset { FName Path; bool bClass = false; bool bRequested = false; bool bResident = false; };
    static constexpr uint64 VehicleAssetsWaitMs = 30000;
    static constexpr int32 VehicleAssetsFirstUUID = -71000;

    void AddVehicleAsset(FName Path, bool bClass)
    {
        if (Path.IsNone()) return;
        for (const auto& Asset : VehicleAssets) if (Asset.Path == Path) return;
        VehicleAssets.push_back({Path, bClass});
    }

    void QueueVehicleDefinitions(const FObjectHandle& Spawner)
    {
        const auto& Runtime = Spawner.GetRuntime();
        const auto& Memory = Runtime.GetMemory();
        const auto Definition = Spawner.FindProperty("FortVehicleItemDef");
        if (Definition.IsValid() && Definition.ElementSize == FortAssets::SoftObjectPtrSize)
            AddVehicleAsset(Memory.Read<FName>(Spawner.GetAddress() + Definition.Offset + FortAssets::SoftObjectPathOffset), false);
        const auto Variants = Spawner.GetArrayProperty("FortVehicleItemDefVariants");
        if (Variants.ArrayNum <= 0 || Variants.ArrayNum > 32 || !Variants.Data) return;
        // VehicleWeightedDef: the definition's soft pointer first, then its weight.
        static int32 Stride = 0;
        if (Stride == 0)
            if (const auto Struct = Runtime.FindObject("/Script/FortniteGame.VehicleWeightedDef"))
                Stride = Memory.Read<int32>(Struct.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        if (Stride < FortAssets::SoftObjectPtrSize || Stride > 256) return;
        for (int32 Index = 0; Index < Variants.ArrayNum; ++Index)
            AddVehicleAsset(Memory.Read<FName>(Variants.Data + static_cast<uint64>(Index) * Stride + FortAssets::SoftObjectPathOffset), false);
    }

    void AddVehicleClass(const FObjectHandle& Definition)
    {
        const auto Class = Definition.FindProperty("VehicleActorClass");
        if (Class.IsValid() && Class.ElementSize == FortAssets::SoftObjectPtrSize)
            AddVehicleAsset(Definition.GetRuntime().GetMemory().Read<FName>(Definition.GetAddress() + Class.Offset + FortAssets::SoftObjectPathOffset), true);
    }

    // "/Game/A/B.B_C" -> "B_C": the resident object, as FortAssets::ResolveAssetPath finds it. The async loader creates
    // objects before it has read them: one still marked RF_NeedLoad (0x400) or RF_NeedPostLoad (0x1000) is not ready.
    static FObjectHandle FindResident(const FUnrealRuntime& Runtime, FName Path)
    {
        const std::string Text = Runtime.GetNameString(Path);
        const size_t Dot = Text.find_last_of('.');
        const auto Object = Dot == std::string::npos ? FObjectHandle() : Runtime.FindObject(Text.substr(Dot + 1));
        return Object && !(Object.ReadField<uint32>(Runtime.GetLayout().UObject_ObjectFlags) & (0x400 | 0x1000)) ? Object : FObjectHandle();
    }

    void RequestVehicleAssets(const UWorld& World)
    {
        const auto& Runtime = World.GetObject().GetRuntime();
        bool bRequested = false;
        for (size_t Index = 0; Index < VehicleAssets.size(); ++Index)
        {
            auto& Asset = VehicleAssets[Index];
            if (Asset.bRequested) continue;
            Asset.bRequested = true;
            if (const auto Resident = FindResident(Runtime, Asset.Path))
            {
                // A definition already in memory still points at a Blueprint that may not be.
                Asset.bResident = true;
                if (!Asset.bClass) AddVehicleClass(Resident);
                continue;
            }
            if (!FortAssets::RequestAsyncLoad(Runtime, World.GetObject(), Asset.Path, Asset.bClass, VehicleAssetsFirstUUID - static_cast<int32>(Index)))
            {
                // Nothing to wait for: SpawnVehicle loads it itself.
                Asset.bResident = true;
                UE_LOG_WARNING("MapPopulation", "Could not stream " + Runtime.GetNameString(Asset.Path) + " in the background");
                continue;
            }
            bRequested = true;
        }
        if (bRequested) VehicleAssetsDeadline = FPlatformMisc::GetTimeMilliseconds() + VehicleAssetsWaitMs;
    }

    // Each resident definition adds its vehicle Blueprint. Checked once per tick, before the next vehicle spawn.
    bool VehicleAssetsReady(const UWorld& World)
    {
        if (VehicleAssetsDeadline == 0 && bVehicleAssetsLogged) return true;
        const auto& Runtime = World.GetObject().GetRuntime();
        bool bWaiting = false;
        for (size_t Index = 0; Index < VehicleAssets.size(); ++Index)
        {
            if (VehicleAssets[Index].bResident) continue;
            const auto Resident = FindResident(Runtime, VehicleAssets[Index].Path);
            if (!Resident) { bWaiting = true; continue; }
            VehicleAssets[Index].bResident = true;
            if (!VehicleAssets[Index].bClass) AddVehicleClass(Resident);
        }
        const size_t Before = VehicleAssets.size();
        RequestVehicleAssets(World);
        if (VehicleAssets.size() != Before || std::any_of(VehicleAssets.begin(), VehicleAssets.end(), [](const FVehicleAsset& Asset) { return !Asset.bResident; }))
            bWaiting = true;
        const bool bTimedOut = VehicleAssetsDeadline == 0 || FPlatformMisc::GetTimeMilliseconds() >= VehicleAssetsDeadline;
        if (bWaiting && !bTimedOut) return false;
        if (!bVehicleAssetsLogged)
        {
            bVehicleAssetsLogged = true;
            const auto Resident = std::count_if(VehicleAssets.begin(), VehicleAssets.end(), [](const FVehicleAsset& Asset) { return Asset.bResident; });
            UE_LOG_DISPLAY("MapPopulation", std::to_string(Resident) + " of " + std::to_string(VehicleAssets.size()) +
                " vehicle definitions and Blueprints streamed in before the first vehicle" + (bWaiting ? " (stopped waiting)" : ""));
        }
        VehicleAssetsDeadline = 0;
        return true;
    }

    struct FJob { FObjectHandle Actor; FName Name; bool bAI; };
    FFortLootSharks Sharks;
    std::deque<FJob> Pending;
    std::deque<FObjectHandle> PendingEquipment;
    std::set<FRemoteAddress> Seen;
    std::set<FRemoteAddress> AircraftRestored;
    int32 Vehicles = 0, Guards = 0;
    // The world was checked with neither guards nor vehicles to restore: nothing will fill Seen.
    bool bNothingToDiscover = false;
    std::vector<FVehicleAsset> VehicleAssets;
    uint64 VehicleAssetsDeadline = 0;
    bool bVehicleAssetsLogged = false;
};

#pragma once

#include "FortniteGame/Public/AI/FortAIWorldQuery.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"

namespace FortAI
{
    inline bool CanBreakObstacle(const FObjectHandle& Actor)
    {
        return Actor.IsA("BuildingSMActor") && !Actor.IsA("BuildingContainer") &&
            !Actor.GetBoolProperty("bDestroyed") && !Actor.GetBoolProperty("bActorIsBeingDestroyed") && Actor.GetBoolProperty("bCanBeDamaged");
    }

    // Apply an authoritative melee hit, including the client build's stripped
    // building-health path. It never destroys the building: the host runs inside
    // the blocking TickFlush hook, and native death drops the loot of attached
    // containers through a hooked SpawnLoot that cannot be serviced until the
    // tick returns. That deadlock froze the game for the 10 s call timeout.
    // The final blow is left to a native melee hit, which runs on the game thread.
    inline float DamageObstacle(const FObjectHandle& Pawn, const FObjectHandle& Building, float Damage)
    {
        if (!Pawn || !CanBreakObstacle(Building) || !std::isfinite(Damage) || Damage <= 0) return 0;
        const auto& Runtime = Pawn.GetRuntime();
        if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return 0;
        const auto Controller = Pawn.GetObjectProperty("Controller");
        const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
        if (!Controller.IsA("FortAthenaAIBotController") || !Weapon.GetObjectProperty("WeaponData").IsA("FortWeaponMeleeItemDefinition")) return 0;
        float Before = 0;
        if (!Building.InvokeFunction("GetHealth", &Before, sizeof(Before)) || Before <= 0) return 0;
        const auto Library = Runtime.GetClassDefaultObject("GameplayStatics");
        const auto Function = Library.FindFunction("ApplyDamage");
        if (!Function) return 0;
        auto Buffer = FortAssets::MakeParameters(Runtime, Function);
        const auto Put = [&](const char* Name, const auto& Value) {
            const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
            if (!FortAssets::FitsIn(Buffer, Field, sizeof(Value))) return false;
            std::memcpy(Buffer.data() + Field.Offset, &Value, sizeof(Value)); return true;
        };
        if (!Put("DamagedActor", Building.GetAddress()) || !Put("BaseDamage", Damage) ||
            !Put("EventInstigator", Controller.GetAddress()) || !Put("DamageCauser", Weapon.GetAddress()) ||
            !Put("DamageTypeClass", Runtime.FindClass("DamageType").GetAddress())) return 0;
        const auto Address = Function.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags;
        const uint32 Flags = Runtime.GetMemory().Read<uint32>(Address);
        if (!Runtime.GetMemory().Write<uint32>(Address, Flags & ~4u)) return 0;
        const bool Called = Library.InvokeFunctionHandle(Function, Buffer.data(), Buffer.size());
        Runtime.GetMemory().Write<uint32>(Address, Flags);
        const auto Return = Runtime.FindPropertyInStruct(Function.GetAddress(), "ReturnValue");
        float Applied = 0;
        if (Called && FortAssets::FitsIn(Buffer, Return, sizeof(Applied))) std::memcpy(&Applied, Buffer.data() + Return.Offset, sizeof(Applied));
        float After = Before;
        Building.InvokeFunction("GetHealth", &After, sizeof(After));
        if (After >= Before && Applied > 0)
        {
            // TakeDamage reports the hit but does not change building attributes
            // in this client. Use its native health setter, then native OnDeath.
            const auto HealthFunction = Building.FindFunction("ForceBuildingHealth");
            if (!HealthFunction || Runtime.GetMemory().ReadPointer(HealthFunction.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction) !=
                Runtime.GetImage().GetBaseAddress() + 0x3fd3d20) return 0;
            const auto HealthFlags = HealthFunction.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags;
            const uint32 OriginalFlags = Runtime.GetMemory().Read<uint32>(HealthFlags);
            After = std::max(Before - Damage, 1.0f);
            if (After >= Before) return 0;
            if (!Runtime.GetMemory().Write<uint32>(HealthFlags, OriginalFlags & ~4u)) return 0;
            const bool Changed = Building.InvokeFunctionHandle(HealthFunction, &After, sizeof(After));
            Runtime.GetMemory().Write<uint32>(HealthFlags, OriginalFlags);
            if (!Changed) return 0;
            float Verified = Before; Building.InvokeFunction("GetHealth", &Verified, sizeof(Verified));
            if (Verified >= Before) return 0;
            After = Verified;
            Building.SetProperty<float>("LastDamageAmount", Before - After);
        }
        return std::isfinite(After) ? std::max(Before - After, 0.0f) : 0;
    }

    inline FObjectHandle PlaceBotBuilding(const UWorld& World, const FObjectHandle& Controller, const FObjectHandle& Class,
        const FVector& Location, const FRotator& Rotation)
    {
        if (!World || !Controller.IsA("FortAthenaAIBotController") || !Class || !IsFinite(Location)) return {};
        const auto& Runtime = Controller.GetRuntime();
        if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return {};
        const auto Default = Runtime.FindObject("Default__" + Class.GetName(), Class);
        const auto Type = Default.GetProperty<uint8>("ResourceType", 255);
        const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
        if (Type > 2 || !(Default.IsA("BuildingWall") || Default.IsA("BuildingStairs")) ||
            Inventory.GetResourceCount(static_cast<EFortResourceType>(Type)) < 10) return {};
        const auto Transform = FTransform::FromLocationAndRotation(Location, Rotation);
        const auto Building = World.BeginDeferredSpawnActor(Class, Transform);
        if (!Building) return {};
        Building.SetBoolProperty("bPlayerPlaced", true);
        AActor(Building).SetActorHiddenInGame(true);
        const auto Function = Building.FindFunction("InitializeKismetSpawnedBuildingActor");
        auto Parameters = Function ? FortAssets::MakeParameters(Runtime, Function) : std::vector<uint8>();
        const auto Owner = Runtime.FindPropertyInStruct(Function.GetAddress(), "BuildingOwner");
        const auto Animations = Runtime.FindPropertyInStruct(Function.GetAddress(), "bUsePlayerBuildAnimations");
        if (!World.FinishSpawningActor(Building, Transform) || !FortAssets::FitsIn(Parameters, Owner, sizeof(FRemoteAddress)) ||
            !Animations.IsValid() || Animations.Offset + Animations.ByteOffset >= static_cast<int32>(Parameters.size()))
        { AActor(Building).DestroyActor(); return {}; }
        const auto Address = Building.GetAddress();
        std::memcpy(Parameters.data() + Owner.Offset, &Address, sizeof(Address));
        // Phoebe inherits AIController, not FortPlayerController. Leave that typed
        // parameter null and assign its actual player state/team after native init.
        Parameters[Animations.Offset + Animations.ByteOffset] |= Animations.FieldMask;
        const auto FlagsAddress = Function.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags;
        const uint32 Flags = Runtime.GetMemory().Read<uint32>(FlagsAddress);
        if (!Runtime.GetMemory().Write<uint32>(FlagsAddress, Flags & ~4u)) { AActor(Building).DestroyActor(); return {}; }
        const bool Initialized = Building.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
        Runtime.GetMemory().Write<uint32>(FlagsAddress, Flags);
        if (!Initialized || !Inventory.ConsumeResource(static_cast<EFortResourceType>(Type), 10))
        { AActor(Building).DestroyActor(); return {}; }
        const auto State = Controller.GetObjectProperty("PlayerState");
        Building.SetProperty<uint8>("Team", State.GetProperty<uint8>("TeamIndex", 255));
        Building.SetProperty<uint8>("TeamIndex", State.GetProperty<uint8>("TeamIndex", 255));
        Building.SetObjectProperty("OwningPlayerState", State);
        Building.SetObjectProperty("Owner", Controller);
        Building.SetObjectProperty("Instigator", Controller.GetObjectProperty("Pawn"));
        Building.InvokeFunction("OnRep_Team");
        Building.InvokeFunction("OnRep_BuildingAnimation");
        AActor(Building).SetActorHiddenInGame(false);
        AActor(Building).ForceNetUpdate();
        return Building;
    }
}

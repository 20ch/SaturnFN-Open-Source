#pragma once

#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

#include <vector>

// Authority-only dispatch still consults client-mode checks in this executable.
// These gameplay functions are absorbed even in an Apollo listen world.
// Restore only the verified functions while the host owns it; keep
// all their other flags and restore the originals when the host shuts down.
class FFortNativeGameplayFunctions
{
public:
    void Install(FEngineRuntime& Engine)
    {
#if FORT_PLATFORM_MAC
        if (!Entries.empty()) return;
        const auto& Runtime = Engine.GetUnrealRuntime();
        const auto& Profile = GetActiveBuildProfile();
        const auto Driver = Engine.GetWorld().GetObject().GetObjectProperty("NetDriver");
        if (Runtime.GetImage().GetBuildIdentifier() != Profile.EngineOffsets.MachObjectUUID || !Driver ||
            !(Runtime.GetBridge().CallFunction(Driver.GetVirtualFunction(111), {Driver.GetAddress()}) & 0xff) ||
            !Runtime.GetBridge().WasLastCallSuccessful()) return;
        struct FNativeFunction { const char* Class; const char* Name; uint32 Exec; };
        const FNativeFunction Functions[] = {
            {"FortKismetLibrary", "SpawnProjectile", 0x44f1020},
            {"FortKismetLibrary", "K2_RemoveItemFromPlayer", 0x44f7820},
            {"FortKismetLibrary", "K2_RemoveItemFromPlayerByGuid", 0x44f7510},
            {"FortKismetLibrary", "GiveItemToInventoryOwner", 0x44f7e60},
            {"BGA_Athena_Lock_Parent_C", "BlueprintOnInteract", 0x4e973d0},
            {"BuildingContainer", "BP_SpawnLoot", 0x3fdc720},
            {"BuildingActor", "BlueprintDie", 0x3fd3180},
            {"FortKismetLibrary", "OpenActor", 0x44e5610},
            {"FortIndicatedActorManagementLibrary", "AddActorsToIndicatedList", 0x44b5720},
            {"FortIndicatedActorManagementLibrary", "AddActorsToStenciledList", 0x44b4e70},
            {"FortIndicatedActorManagementLibrary", "AddActorsInRadiusToIndicatedList", 0x44b5480},
            {"FortIndicatedActorManagementLibrary", "AddActorsInRadiusToStenciledList", 0x44b4bd0},
            {"FortIndicatedActorManagementLibrary", "RemoveGroupFromIndicatedList", 0x44b5220},
            {"FortIndicatedActorManagementLibrary", "RemoveGroupFromStenciledList", 0x44b4970},
            {"FortIndicatedActorManagementLibrary", "RemoveActorFromIndicatedList", 0x44b5370},
            {"FortIndicatedActorManagementLibrary", "RemoveActorFromStenciledList", 0x44b4ac0},
        };
        for (const auto& Expected : Functions)
        {
            const auto Function = Runtime.GetClassDefaultObject(Expected.Class).FindFunction(Expected.Name);
            if (!Function || Runtime.GetMemory().ReadPointer(Function.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction) !=
                Runtime.GetImage().GetBaseAddress() + Expected.Exec) continue;
            const auto Address = Function.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags;
            const auto Flags = Runtime.GetMemory().Read<uint32>(Address);
            if ((Flags & 4u) && Runtime.GetMemory().Write<uint32>(Address, Flags & ~4u))
                Entries.push_back({Function, Flags});
        }
        UE_LOG_DISPLAY("Gameplay", "Restored " + std::to_string(Entries.size()) + " gameplay authority functions");
#endif
    }

    void Shutdown()
    {
        for (const auto& Entry : Entries)
            Entry.Function.GetRuntime().GetMemory().Write<uint32>(Entry.Function.GetAddress() +
                Entry.Function.GetRuntime().GetLayout().UFunction_FunctionFlags, Entry.Flags);
        Entries.clear();
    }

private:
    struct FEntry { FObjectHandle Function; uint32 Flags; };
    std::vector<FEntry> Entries;
};

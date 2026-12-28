#pragma once

#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include "Runtime/RemoteProcess/Public/RemoteDetour.h"

#include <cstring>
#include <unordered_map>

// The native GUID lookup uses a server-only TMap which never receives items in
// this client. Ability cost checks need the real item instance even when the
// cost is zero. Read the inventory's live instance list, which owns those items.
class FFortInventoryLookup
{
public:
    void Initialize(FEngineRuntime& InEngine) { Engine = &InEngine; }
    void Refresh(const FObjectHandle& Inventory)
    {
#if FORT_PLATFORM_MAC
        if (!Engine || !Inventory) return;
        const auto& Runtime = Engine->GetUnrealRuntime();
        if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
        const auto Slot = Runtime.GetMemory().ReadPointer(Inventory.GetAddress()) + 200 * sizeof(FRemoteAddress);
        if (Channels.contains(Slot) || Runtime.GetMemory().ReadPointer(Slot) != Runtime.GetImage().GetBaseAddress() + 0x3421040) return;
        const auto List = Inventory.FindProperty("Inventory");
        const auto Type = Runtime.FindObject("/Script/FortniteGame.FortItemList");
        const auto Entries = Type ? Runtime.FindPropertyInStruct(Type.GetAddress(), "ItemInstances") : FPropertyInfo();
        const auto Item = Runtime.GetClassDefaultObject("FortWorldItem");
        const auto Entry = Item.FindProperty("ItemEntry");
        const auto EntryType = Runtime.FindObject("/Script/FortniteGame.FortItemEntry");
        const auto Guid = EntryType ? Runtime.FindPropertyInStruct(EntryType.GetAddress(), "ItemGuid") : FPropertyInfo();
        if (!List.IsValid() || !Entries.IsValid() || !Entry.IsValid() || !Guid.IsValid()) {
            UE_LOG_WARNING("Inventory", "Lookup layout missing: " + std::to_string(List.Offset) + "," +
                std::to_string(Entries.Offset) + "," + std::to_string(Entry.Offset) + "," + std::to_string(Guid.Offset));
            return;
        }
        FX64Emitter Code;
        Code.EmitInventoryGuidLookup(List.Offset + Entries.Offset, Entry.Offset + Guid.Offset);
        if (!Code.Finalize()) return;
        const auto Routine = Runtime.GetBridge().GetArena().AllocateAndWrite(Code.GetBytes().data(), Code.GetSize(), 16);
        if (!Routine) return;
        Runtime.GetMemory().FlushInstructionCacheRange(Routine, Code.GetSize());
        FRemoteDetour Detour;
        if (Detour.PreparePointer(Runtime.GetMemory(), Slot) && Detour.Activate(Runtime.GetMemory(), Routine))
        {
            Channels.emplace(Slot, std::move(Detour));
            UE_LOG_DISPLAY("Inventory", "GUID lookup restored: array " + std::to_string(List.Offset + Entries.Offset) +
                ", guid " + std::to_string(Entry.Offset + Guid.Offset));
        }
#endif
    }
    void Shutdown()
    {
        if (Engine) for (auto& [Slot, Detour] : Channels) Detour.Uninstall(Engine->GetUnrealRuntime().GetMemory());
        Channels.clear();
    }
private:
    FEngineRuntime* Engine = nullptr;
    std::unordered_map<FRemoteAddress, FRemoteDetour> Channels;
};

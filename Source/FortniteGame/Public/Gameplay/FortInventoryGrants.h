#pragma once

#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

#include <cstring>

// Retain the booth's native ability, timing and faction choice. Only its empty
// GiveItemToInventoryOwner body needs a real transfer into the owner's inventory.
// Blueprint removals by definition, such as the disguise removal ability's, end
// in an empty body too.
class FFortInventoryGrants
{
public:
    void Install(FEngineRuntime& InEngine)
    {
#if FORT_PLATFORM_MAC
        if (Channel >= 0) return;
        Engine = &InEngine;
        const auto& Runtime = Engine->GetUnrealRuntime();
        if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
        Channel = Runtime.GetBridge().InstallPaddedStubHook(Runtime.GetImage().GetBaseAddress() + 0x3241b00,
            EHookDispatchMode::Blocking, [this](const FHookInvocation& Hit) {
                const auto& Runtime = Engine->GetUnrealRuntime();
                const auto Owner = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Hit.IntegerArguments[0]));
                const auto Definition = Runtime.MakeHandle(Hit.IntegerArguments[1]);
                const int32 Count = static_cast<int32>(Hit.IntegerArguments[2]);
                GrantItem(Owner, Definition, Count);
                return FHookResponse::OverrideWith(0);
            });
        // K2_RemoveItemFromPlayer (0x3241680) tail-calls an empty removal by
        // definition (0x39e9bf0) returning 0. The client's module routes it at
        // load through jmp *slot(%rip) (Rosetta had already translated it): hook
        // that slot. Serve the reflected calls, which return to the exec thunk;
        // the other native callers keep the stripped result.
        const auto Base = Runtime.GetImage().GetBaseAddress();
        uint8 Entry[16]{}, Thunk[6]{}, Default[3]{};
        FRemoteAddress Target = 0, Slot = 0;
        if (Runtime.GetMemory().ReadRaw(Base + 0x39e9bf0, Entry, sizeof(Entry)) && Entry[0] == 0xff && Entry[1] == 0x25 &&
            !Entry[2] && !Entry[3] && !Entry[4] && !Entry[5]) std::memcpy(&Target, Entry + 6, sizeof(Target));
        if (Target && Runtime.GetMemory().ReadRaw(Target, Thunk, sizeof(Thunk)) && Thunk[0] == 0xff && Thunk[1] == 0x25) {
            int32 Displacement; std::memcpy(&Displacement, Thunk + 2, sizeof(Displacement));
            Slot = Target + sizeof(Thunk) + Displacement;
        }
        const auto Original = Slot ? Runtime.GetMemory().ReadPointer(Slot) : 0;
        if (!Original || !Runtime.GetMemory().ReadRaw(Original, Default, sizeof(Default)) || Default[0] != 0x31 || Default[1] != 0xc0 || Default[2] != 0xc3) {
            UE_LOG_WARNING("Inventory", "Blueprint item removals need the current client module: restart the client");
            return;
        }
        RemovalChannel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking, [this](const FHookInvocation& Hit) {
            const auto& Runtime = Engine->GetUnrealRuntime();
            if (!Hit.StackPointer || Runtime.GetMemory().ReadPointer(Hit.StackPointer) != Runtime.GetImage().GetBaseAddress() + 0x44f7994)
                return FHookResponse::OverrideWith(0);
            return FHookResponse::OverrideWith(static_cast<uint32>(RemoveItem(Runtime.MakeHandle(Hit.IntegerArguments[0]),
                Runtime.MakeHandle(Hit.IntegerArguments[1]), static_cast<int32>(Hit.IntegerArguments[2]), (Hit.IntegerArguments[3] & 0xff) != 0)));
        });
#endif
    }

    static int32 GrantItem(const FObjectHandle& Owner, const FObjectHandle& Definition, int32 Count)
    {
        if (!(Owner.IsA("FortPlayerControllerAthena") || Owner.IsA("FortAthenaAIBotController")) ||
            !Definition.IsA("FortWorldItemDefinition") || Count <= 0 || Count > 10000) return 0;
        const FFortInventory Inventory{AFortPlayerControllerAthena(Owner)};
        if (Definition.GetName().starts_with("AGID_Disguise_"))
            for (int I=Inventory.GetItemCount()-1;I>=0;--I) {
                const auto Item = Inventory.GetItemAt(I);
                if (Item.ItemDefinition.GetName().starts_with("AGID_Disguise_")) Inventory.RemoveItem(Item.ItemGuid);
            }
        return Inventory.AddItem(Definition, Count);
    }

    // The count removed. A negative count removes the whole stack.
    static int32 RemoveItem(const FObjectHandle& Controller, const FObjectHandle& Definition, int32 Count, bool bForceRemoval)
    {
        if (!(Controller.IsA("FortPlayerControllerAthena") || Controller.IsA("FortAthenaAIBotController")) ||
            !Definition.IsA("FortWorldItemDefinition")) return 0;
        const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
        const auto Item = Inventory.FindItemByDefinition(Definition);
        if (!Item.IsValid() || Item.Count <= 0) return 0;
        const int32 Removed = Item.Count - CalculateRemainingStackCount(Item.Count, Count);
        return Inventory.RemoveItemCount(Item.ItemGuid, Count, bForceRemoval) ? Removed : 0;
    }

    void Shutdown()
    {
        if (Engine && Channel >= 0) Engine->GetUnrealRuntime().GetBridge().RemoveHook(Channel);
        if (Engine && RemovalChannel >= 0) Engine->GetUnrealRuntime().GetBridge().RemoveHook(RemovalChannel);
        Channel = RemovalChannel = -1; Engine = nullptr;
    }

private:
    FEngineRuntime* Engine = nullptr;
    int32 Channel = -1;
    int32 RemovalChannel = -1;
};

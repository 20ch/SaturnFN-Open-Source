#pragma once

#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

#include <chrono>
#include <unordered_map>
#include <utility>
#include <vector>

// Held objects, such as the gas pump nozzle. FortHeldObjectComponent's server
// bodies are empty in this client, so the pump spawned its nozzle and nothing
// came into the player's hands. Picking one up grants and equips the
// component's weapon (the nozzle that refuels cars) and attaches the object to
// the pawn. Dropping it takes the weapon back and detaches the object.
class FFortHeldObjects
{
public:
    enum EHeldObjectState : uint8 { Unheld = 0, Held = 1, Thrown = 2, Placed = 3, Dropped = 4 };

    void Install(FEngineRuntime& InEngine)
    {
#if FORT_PLATFORM_MAC
        if (PickupChannel >= 0) return;
        Engine = &InEngine;
        const auto& Runtime = Engine->GetUnrealRuntime();
        if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
        const auto Base = Runtime.GetImage().GetBaseAddress();
        auto& Bridge = Runtime.GetBridge();
        // UFortHeldObjectComponent::PickupHeldObject(AFortPlayerPawn*) and DropHeldObject().
        PickupChannel = Bridge.InstallPaddedStubHook(Base + 0x2ea7860, EHookDispatchMode::Blocking, [this](const FHookInvocation& Hit) {
            const auto& Runtime = Engine->GetUnrealRuntime();
            Pickup(Runtime.MakeHandle(Hit.IntegerArguments[0]), Runtime.MakeHandle(Hit.IntegerArguments[1]));
            return FHookResponse::OverrideWith(0);
        });
        DropChannel = Bridge.InstallPaddedStubHook(Base + 0x2ea7880, EHookDispatchMode::Blocking, [this](const FHookInvocation& Hit) {
            Release(Engine->GetUnrealRuntime().MakeHandle(Hit.IntegerArguments[0]), Dropped);
            return FHookResponse::OverrideWith(0);
        });
        if (PickupChannel < 0 || DropChannel < 0)
            UE_LOG_WARNING("HeldObjects", "Held objects (gas pumps) need a fresh client: restart it");
#endif
    }

    // The weapon goes back when the object is gone or the player switched
    // away from it without the object handling the holster itself.
    void Tick()
    {
        if (!Engine || (HeldObjects.empty() && Pumps.empty() && PumpResets.empty())) return;
        const uint64 Now = NowMs();
        if (Now - LastPoll < 250) return;
        LastPoll = Now;
        const auto& Runtime = Engine->GetUnrealRuntime();
        std::vector<FHeld> Gone;
        std::vector<FObjectHandle> Switched, PutBack;
        for (auto It = HeldObjects.begin(); It != HeldObjects.end();) {
            const auto Component = Runtime.ResolveWeakObjectReference(It->second.Component);
            const auto Pawn = Runtime.ResolveWeakObjectReference(It->second.Pawn);
            const auto Owner = Component ? Component.GetOuter() : FObjectHandle();
            if (!Component || !Pawn || !Owner || Owner.GetBoolProperty("bActorIsBeingDestroyed") ||
                Runtime.GetMemory().Read<uint8>(Component.GetPropertyAddress("HeldObjectState")) != Held) {
                Gone.push_back(It->second);
                It = HeldObjects.erase(It);
                continue;
            }
            // The gas pump's "put back" interaction frees the pump without
            // telling the nozzle: once the pump has served this pawn, a pump
            // no longer held by it takes the nozzle back.
            if (const auto Pump = Owner.GetPropertyAddress("Pump") ? Owner.GetObjectProperty("Pump") : FObjectHandle()) {
                const bool bServing = Pump.GetObjectProperty("PlayerPawnHoldingPumpHandle") == Pawn &&
                    Pump.GetObjectProperty("HeldPetrolPump") == Owner;
                if (bServing) It->second.bPumpServed = true;
                else if (It->second.bPumpServed) { PutBack.push_back(Component); ++It; continue; }
            }
            // The first equip of a weapon can respawn its actor once its
            // class has loaded: compare what is held, not the actor.
            const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
            if (Weapon && Weapon.GetObjectProperty("WeaponData") == It->second.Definition) It->second.Weapon = Weapon.GetAddress();
            else if (Now - It->second.PickedUpAt > SettleMs) Switched.push_back(Component);
            ++It;
        }
        for (const auto& Entry : Gone) {
            TakeWeapon(Entry);
            QueuePumpReset(Entry);
        }
        for (const auto& Component : PutBack) {
            UE_LOG_DISPLAY("HeldObjects", Component.GetOuter().GetName() + " was put back on its pump");
            Release(Component, Dropped);
            if (!Component.GetOuter().GetBoolProperty("bActorIsBeingDestroyed")) Component.GetOuter().InvokeFunction("K2_DestroyActor");
        }
        for (const auto& Component : Switched) {
            UE_LOG_DISPLAY("HeldObjects", "Weapon switched away from " + Component.GetOuter().GetName() + ": putting it back");
            Release(Component, Dropped);
            ReturnToSource(Component);
        }
        // A nozzle that left the hand by itself (out of the hose's reach,
        // destroyed, owner dead) leaves its pump in use: free it unless the
        // pump has already moved on to another nozzle.
        for (const auto& [PumpReference, Nozzle] : std::exchange(PumpResets, {})) {
            const auto Pump = Runtime.ResolveWeakObjectReference(PumpReference);
            if (!Pump || !Pump.GetBoolProperty("PumpHandleInUse") || Pump.GetObjectProperty("HeldPetrolPump").GetAddress() != Nozzle) continue;
            UE_LOG_DISPLAY("HeldObjects", "Freeing " + Pump.GetName() + " after its nozzle left the hand");
            Pump.InvokeFunction("RemovePumpHandleAndDetachCable");
        }
        for (auto It = Pumps.begin(); It != Pumps.end();) {
            const auto Pump = Runtime.ResolveWeakObjectReference(It->second.Pump);
            const bool bAttached = Pump && ShowHose(Pump);
            if (bAttached) It->second.Until = Now + 5000;
            if (!Pump || (!bAttached && Now > It->second.Until)) It = Pumps.erase(It);
            else ++It;
        }
    }

    // Right after a pickup the owner's quickbar asks to equip its selected slot
    // again (the held weapon has no slot): the nozzle stays in hand meanwhile.
    bool IsSettling(const FObjectHandle& Controller, const FObjectHandle& Definition) const
    {
        if (!Engine || HeldObjects.empty()) return false;
        const auto& Runtime = Engine->GetUnrealRuntime();
        const uint64 Now = NowMs();
        for (const auto& [Address, Entry] : HeldObjects)
            if (Now - Entry.PickedUpAt < SettleMs && Entry.Definition != Definition &&
                Runtime.ResolveWeakObjectReference(Entry.Controller) == Controller) return true;
        return false;
    }

    void Shutdown()
    {
        if (Engine && PickupChannel >= 0) Engine->GetUnrealRuntime().GetBridge().RemoveHook(PickupChannel);
        if (Engine && DropChannel >= 0) Engine->GetUnrealRuntime().GetBridge().RemoveHook(DropChannel);
        PickupChannel = DropChannel = -1;
        HeldObjects.clear();
        Pumps.clear();
        PumpResets.clear();
        Engine = nullptr;
    }

private:
    struct FHeld
    {
        FWeakObjectPtrView Component;
        FWeakObjectPtrView Pawn;
        FWeakObjectPtrView Controller;
        FObjectHandle Definition;
        FGuid ItemGuid;
        FRemoteAddress Weapon = InvalidRemoteAddress;
        uint64 PickedUpAt = 0;
        bool bPumpServed = false;
        FWeakObjectPtrView Pump;
        FRemoteAddress Owner = InvalidRemoteAddress;
    };

    void QueuePumpReset(const FHeld& Entry)
    {
        if (Entry.Owner != InvalidRemoteAddress && Engine->GetUnrealRuntime().ResolveWeakObjectReference(Entry.Pump))
            PumpResets.emplace_back(Entry.Pump, Entry.Owner);
    }

    static uint64 NowMs()
    {
        return static_cast<uint64>(std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now().time_since_epoch()).count());
    }

    void WriteWeak(const FObjectHandle& Component, std::string_view Property, const FObjectHandle& Value) const
    {
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto Address = Component.GetPropertyAddress(Property);
        if (Address) Runtime.GetMemory().Write<FWeakObjectPtrView>(Address,
            Value ? Runtime.ReadWeakObjectReference(Value) : FWeakObjectPtrView{});
    }

    bool Pickup(const FObjectHandle& Component, const FObjectHandle& Pawn)
    {
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto& Memory = Runtime.GetMemory();
        if (!Component.IsA("FortHeldObjectComponent") || !Pawn.IsA("FortPlayerPawn")) return false;
        const auto StateAddress = Component.GetPropertyAddress("HeldObjectState");
        if (!StateAddress || Memory.Read<uint8>(StateAddress) == Held) return false;
        const auto Controller = Pawn.GetObjectProperty("Controller");
        if (!Controller.IsA("FortPlayerControllerAthena")) return false;
        const auto Reference = Component.GetPropertyAddress("EquippedWeaponItemDefinition");
        const auto Definition = Reference ? FortAssets::ResolveSoftObject(Runtime, Reference, Runtime.FindClass("FortWeaponItemDefinition")) : FObjectHandle();
        if (!Definition) {
            UE_LOG_WARNING("HeldObjects", "No weapon to hold for " + Component.GetOuter().GetName());
            return false;
        }
        const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
        auto Entry = Inventory.FindItemByDefinition(Definition);
        if (!Entry.IsValid() && Inventory.AddItem(Definition, 1) > 0) Entry = Inventory.FindItemByDefinition(Definition);
        if (!Entry.IsValid()) {
            UE_LOG_WARNING("HeldObjects", "Could not give " + Definition.GetName() + " to " + Controller.GetName());
            return false;
        }
        WriteWeak(Component, "OwningPawn", Pawn);
        WriteWeak(Component, "PreviousOwningPawn", Pawn);
        Memory.Write<uint8>(StateAddress, Held);
        Inventory.EquipItem(Entry.ItemGuid);
        const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
        // A full clip: the nozzle's ammo is the fuel it pours, and an empty
        // weapon is switched away from at once.
        int32 Clip = 0;
        if (Weapon && Weapon.InvokeFunction("GetBulletsPerClip", &Clip, sizeof(Clip)) && Clip > 0) {
            Inventory.SetItemLoadedAmmo(Entry.ItemGuid, Clip);
            Weapon.SetProperty<int32>("AmmoCount", Clip);
        }
        WriteWeak(Component, "GrantedWeapon", Weapon);
        WriteWeak(Component, "GrantedWeaponItem", FFortInventory::FindItemInstance(Inventory.GetInventoryComponent(), Entry.ItemGuid));
        // Attach to the hand: replicated clients run this from OwningPawn.
        Component.InvokeFunction("OnRep_OwningPawn");
        FHeld Held{Runtime.ReadWeakObjectReference(Component), Runtime.ReadWeakObjectReference(Pawn),
            Runtime.ReadWeakObjectReference(Controller), Definition, Entry.ItemGuid, Weapon.GetAddress(), NowMs()};
        if (Component.GetOuter().GetPropertyAddress("Pump"))
            if (const auto Pump = Component.GetOuter().GetObjectProperty("Pump")) {
                Pumps[Pump.GetAddress()] = FWatchedPump{Runtime.ReadWeakObjectReference(Pump), NowMs() + 5000};
                Held.Pump = Runtime.ReadWeakObjectReference(Pump);
                Held.Owner = Component.GetOuter().GetAddress();
            }
        HeldObjects[Component.GetAddress()] = Held;
        UE_LOG_DISPLAY("HeldObjects", Controller.GetName() + " picked up " + Component.GetOuter().GetName() + " (" + Definition.GetName() +
            (Weapon && Weapon.GetObjectProperty("WeaponData") == Definition ? ", equipped, " : ", not equipped, ") + std::to_string(Clip) + " fuel)");
        return true;
    }

    void Release(const FObjectHandle& Component, EHeldObjectState State)
    {
        const auto& Runtime = Engine->GetUnrealRuntime();
        if (!Component.IsA("FortHeldObjectComponent")) return;
        const auto StateAddress = Component.GetPropertyAddress("HeldObjectState");
        if (!StateAddress || Runtime.GetMemory().Read<uint8>(StateAddress) != Held) return;
        Runtime.GetMemory().Write<uint8>(StateAddress, State);
        WriteWeak(Component, "OwningPawn", FObjectHandle());
        WriteWeak(Component, "GrantedWeapon", FObjectHandle());
        WriteWeak(Component, "GrantedWeaponItem", FObjectHandle());
        Component.InvokeFunction("OnRep_OwningPawn");
        if (const auto Found = HeldObjects.find(Component.GetAddress()); Found != HeldObjects.end()) {
            const FHeld Entry = Found->second;
            HeldObjects.erase(Found);
            TakeWeapon(Entry);
            QueuePumpReset(Entry);
        }
    }

    // Takes the held weapon out of the inventory and, when it is still in
    // hand, puts the pickaxe there instead.
    void TakeWeapon(const FHeld& Entry) const
    {
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto Controller = Runtime.ResolveWeakObjectReference(Entry.Controller);
        if (!Controller) return;
        const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
        if (Inventory.FindItemByGuid(Entry.ItemGuid).IsValid()) Inventory.RemoveItem(Entry.ItemGuid);
        const auto Pawn = Runtime.ResolveWeakObjectReference(Entry.Pawn);
        const auto Weapon = Pawn ? Pawn.GetObjectProperty("CurrentWeapon") : FObjectHandle();
        if (Weapon && Weapon.GetObjectProperty("WeaponData") == Entry.Definition) {
            const auto Pickaxe = Inventory.FindFirstItemOfClass("FortniteGame.FortWeaponMeleeItemDefinition");
            if (Pickaxe.IsValid()) Inventory.EquipItem(Pickaxe.ItemGuid);
        }
        UE_LOG_DISPLAY("HeldObjects", "Took " + Entry.Definition.GetName() + " back from " + Controller.GetName());
    }

    // The pump draws its hose only where it lacks authority, for remote
    // players: the host's own view needs it shown from the pump to the nozzle
    // in hand, and hidden again once the nozzle is back. Returns whether the
    // hose is attached.
    static bool ShowHose(const FObjectHandle& Pump)
    {
        const auto Cable = Pump.GetObjectProperty("Cable");
        if (!Cable) return false;
        const auto Holder = Pump.GetObjectProperty("PlayerPawnHoldingPumpHandle");
        const auto Weapon = Holder ? Holder.GetObjectProperty("CurrentWeapon") : FObjectHandle();
        const bool bAttached = Pump.GetBoolProperty("bCableAttached") && Weapon && Weapon.IsA("B_Petrol_Pump_Handle_C");
        const bool bVisible = Cable.GetBoolProperty("bVisible");
        const auto& Runtime = Pump.GetRuntime();
        const auto EndTo = Cable.GetPropertyAddress("AttachEndTo");
        const auto Current = EndTo ? Runtime.GetMemory().ReadPointer(EndTo) : InvalidRemoteAddress;
        if (bAttached && (!bVisible || Current != Weapon.GetAddress())) {
            struct { FRemoteAddress Actor; FName ComponentProperty; FName SocketName; } Parameters{Weapon.GetAddress(), {},
                Runtime.GetMemory().Read<FName>(Pump.GetPropertyAddress("SocketName_CableAttachEnd"))};
            Cable.InvokeFunction("SetAttachEndTo", &Parameters, sizeof(Parameters));
            Cable.SetProperty<bool>("bAttachEnd", true);
        }
        if (bAttached != bVisible) {
            uint8 Visibility[2] = {static_cast<uint8>(bAttached), 0};
            Cable.InvokeFunction("SetVisibility", Visibility, sizeof(Visibility));
        }
        return bAttached;
    }

    // The gas pump takes its nozzle back and reels the cable in; the nozzle
    // goes away with it, as when the pump sees its weapon holstered.
    static void ReturnToSource(const FObjectHandle& Component)
    {
        const auto Owner = Component.GetOuter();
        if (!Owner.GetPropertyAddress("Pump")) return;
        if (const auto Pump = Owner.GetObjectProperty("Pump"))
            Pump.InvokeFunction("RemovePumpHandleAndDetachCable");
        if (!Owner.GetBoolProperty("bActorIsBeingDestroyed")) Owner.InvokeFunction("K2_DestroyActor");
    }

    static constexpr uint64 SettleMs = 1500;
    FEngineRuntime* Engine = nullptr;
    int32 PickupChannel = -1;
    int32 DropChannel = -1;
    std::unordered_map<FRemoteAddress, FHeld> HeldObjects;
    struct FWatchedPump { FWeakObjectPtrView Pump; uint64 Until = 0; };
    std::unordered_map<FRemoteAddress, FWatchedPump> Pumps;
    std::vector<std::pair<FWeakObjectPtrView, FRemoteAddress>> PumpResets;
    uint64 LastPoll = 0;
};

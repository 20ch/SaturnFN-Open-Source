#pragma once

#include "Runtime/Core/Public/HAL/PlatformMisc.h"
#include "Runtime/CoreUObject/Public/UObject/UnrealRuntime.h"

#include <algorithm>
#include <cmath>
#include <vector>

// Periodic repairs must not hold one network frame for the whole lobby. Keep only
// a sort key between frames, never an iterator or a controller to dereference.
class FFortPlayerUpkeep
{
public:
    void Begin() { if (!bPending) { Last = InvalidRemoteAddress; bPending = true; } }
    bool Pending() const { return bPending; }

    template<class TRoster, class TClock, class TRefresh>
    void Run(const TRoster& Roster, TClock Now, TRefresh Refresh)
    {
        if (!bPending) return;
        const uint64 Start = Now();
        // Always advance even if one player alone takes the whole budget.
        for (int Count = 0; Count < 4; ++Count)
        {
            const auto It = Roster.upper_bound(Last);
            if (It == Roster.end()) { bPending = false; return; }
            Last = It->first;
            Refresh(It->first, It->second);
            if (Now() - Start >= 2) break;
        }
        bPending = Roster.upper_bound(Last) != Roster.end();
    }

private:
    FRemoteAddress Last = InvalidRemoteAddress;
    bool bPending = false;
};

// The game thread is held throughout. Read its pointer array once and write only the
// changed suffix, including the cleared tail. Never touch spare capacity or reallocate.
inline bool RemoveAliveController(const FRemoteMemory& Memory, FRemoteAddress ArrayAddress, FRemoteAddress Controller)
{
    if (!ArrayAddress || !Controller) return false;
    const auto Array = Memory.Read<FScriptArrayView>(ArrayAddress);
    if (!Array.Data || Array.ArrayNum <= 0 || Array.ArrayNum > Array.ArrayMax || Array.ArrayMax > 10000) return false;
    std::vector<FRemoteAddress> Players(Array.ArrayNum);
    if (!Memory.ReadRaw(Array.Data, Players.data(), Players.size() * sizeof(FRemoteAddress))) return false;
    const auto Found = std::find(Players.begin(), Players.end(), Controller);
    if (Found == Players.end()) return false;
    std::move(Found + 1, Players.end(), Found);
    Players.back() = InvalidRemoteAddress;
    const auto Start = Array.Data + (Found - Players.begin()) * sizeof(FRemoteAddress);
    if (!Memory.WriteRaw(Start, &*Found, (Players.end() - Found) * sizeof(FRemoteAddress))) return false;
    return Memory.Write<int32>(ArrayAddress + FUnrealLayout::FScriptArray_ArrayNum, Array.ArrayNum - 1);
}

// A missing pawn is normal while seated in the bus. After death the server unpossesses
// the pawn in the same frame. The listen player's own controller keeps the client
// notification; a guest's controller never gets it on the host (ClientOnPawnDied runs
// on the guest's Mac), but the pawn it last controlled still says it is dying.
inline bool IsFinalPlayerDeath(bool bHasPawn, float Health, bool bIsDBNO, bool bPawnDiedNotification, bool bLastPawnDying = false)
{
    if (bIsDBNO) return false;
    return bHasPawn ? std::isfinite(Health) && Health <= 0.0f : bPawnDiedNotification || bLastPawnDying;
}

// The Apollo loading screen here takes 30-60 s after the map loads, longer than
// the lobby warmup. Count that warmup down on the island, once every player's
// loading screen has dropped, but do not wait on a stuck player forever.
inline bool ShouldHoldWarmupForLoading(int32 PlayersStillLoading, float WarmupElapsedSeconds, float MaximumWaitSeconds)
{
    return PlayersStillLoading > 0 && std::isfinite(WarmupElapsedSeconds) && WarmupElapsedSeconds < MaximumWaitSeconds;
}

// The Valet widget starts HitTestInvisible (visible), even with no vehicle and
// bIsWidgetShowing=false. SetupVehicleFuelWidget alone does not fix that state.
inline bool SynchronizeVehicleFuelWidget(const FObjectHandle& Widget, const FObjectHandle& ViewedPawn)
{
    if (!Widget) return false;
    FRemoteAddress VehicleAddress = InvalidRemoteAddress;
    if (ViewedPawn && ViewedPawn.IsA("FortPlayerPawn"))
    {
        // VehicleStateLocal is the retained local state backing GetVehicleActor.
        const auto State = ViewedPawn.GetPropertyAddress("VehicleStateLocal");
        if (State) VehicleAddress = ViewedPawn.GetRuntime().GetMemory().ReadPointer(State);
        else if (!ViewedPawn.InvokeFunction("GetVehicleActor", &VehicleAddress, sizeof(VehicleAddress))) return false;
    }
    // Fuel/RPM belongs to Valet cars; boats and other vehicles use their own HUD.
    if (VehicleAddress && !Widget.GetRuntime().MakeHandle(VehicleAddress).IsA("FortDagwoodVehicle")) VehicleAddress = InvalidRemoteAddress;
    const bool bShow = VehicleAddress != InvalidRemoteAddress;
    if (Widget.GetObjectProperty("CurrentVehicleActor").GetAddress() != VehicleAddress ||
        Widget.GetBoolProperty("bIsWidgetShowing") != bShow)
    {
        struct
        {
            FRemoteAddress NewVehicle;
            bool bRequestShowWidget;
            uint8 Padding[7] = {};
        } Parameters{VehicleAddress, bShow};
        if (!Widget.InvokeFunction("SetupVehicleFuelWidget", &Parameters, sizeof(Parameters))) return false;
    }
    // Let the native widget manage vehicle fuel/boost visibility while driving.
    if (!bShow && Widget.GetProperty<uint8>("Visibility", 1) != 1)
    {
        uint8 Collapsed = 1;
        return Widget.InvokeFunction("SetVisibility", &Collapsed, sizeof(Collapsed));
    }
    return true;
}

// A bot's AI controller is a local controller on the listen server, so the glider
// Blueprint of each bot pawn pushes its input component onto the first player
// controller: the listen player's. Stacked above the player's own components they
// swallow the vehicle and glider keys. The same goes for a glider left over once
// the player is back on foot. Pop both.
class FFortLocalInputStack
{
public:
    void Reset() { LastCount = InvalidIndex; LastScanTimestamp = 0; }

    int32 Release(const FObjectHandle& Controller, int32 StackOffset)
    {
#if FORT_PLATFORM_MAC
        if (!Controller || StackOffset < 0) return 0;
        const auto& Runtime = Controller.GetRuntime();
        const auto& Memory = Runtime.GetMemory();
        const auto Stack = Memory.Read<FScriptArrayView>(Controller.GetAddress() + StackOffset);
        const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
        if ((Stack.ArrayNum == LastCount && Now - LastScanTimestamp < 1000) || !Stack.Data || Stack.ArrayNum <= 0 || Stack.ArrayNum > 256)
            return 0;
        LastScanTimestamp = Now;
        const auto Pawn = Controller.GetObjectProperty("Pawn");
        const bool bAirborne = Pawn && (Pawn.GetBoolProperty("bIsSkydiving") || Pawn.GetBoolProperty("bIsParachuteOpen"));
        std::vector<FObjectHandle> Gliders;
        for (int32 Index = 0; Index < Stack.ArrayNum; ++Index)
        {
            const auto Weak = Memory.Read<FWeakObjectPtrView>(Stack.Data + Index * sizeof(FWeakObjectPtrView));
            const auto Component = Runtime.ResolveWeakObjectReference(Weak);
            if (!Component) continue;
            const auto Owner = Component.GetOuter();
            if (Owner && Owner.IsA("FortPlayerParachute") && (!bAirborne || Owner.GetObjectProperty("PlayerPawn") != Pawn))
                Gliders.push_back(Owner);
        }
        FRemoteAddress Address = Controller.GetAddress();
        for (const auto& Glider : Gliders) Glider.InvokeFunction("DisableInput", &Address, sizeof(Address));
        LastCount = Memory.Read<FScriptArrayView>(Controller.GetAddress() + StackOffset).ArrayNum;
        return static_cast<int32>(Gliders.size());
#else
        return 0;
#endif
    }

private:
    int32 LastCount = InvalidIndex;
    uint64 LastScanTimestamp = 0;
};

class FFortLocalVehicleHUD
{
public:
    void Reset() { Widget = FObjectHandle(); }

    bool Refresh(const FObjectHandle& Controller)
    {
#if FORT_PLATFORM_MAC
        if (!Controller) return false;
        const auto& Runtime = Controller.GetRuntime();
        if (!Widget)
        {
            // The widget binds its setup callback to this controller delegate.
            // Read its weak object reference rather than scanning all UObjects
            // every second while the HUD is still loading.
            struct FWidgetDelegate { int32 ObjectIndex; int32 SerialNumber; FName FunctionName; };
            static_assert(sizeof(FWidgetDelegate) == 16);
            const auto Bindings = Controller.GetArrayProperty("TriggerSetupVehicleFuelWidget");
            for (int32 Index = 0; Bindings.Data && Bindings.ArrayNum <= 32 && Index < Bindings.ArrayNum; ++Index)
            {
                const auto Binding = Runtime.GetMemory().Read<FWidgetDelegate>(Bindings.Data + Index * sizeof(FWidgetDelegate));
                const auto Candidate = Runtime.GetObjectByIndex(Binding.ObjectIndex);
                if (!Candidate || !Candidate.IsA("FortAthenaVehicleFuelWidget")) continue;
                FRemoteAddress Owner = InvalidRemoteAddress;
                if (Candidate.InvokeFunction("GetOwningPlayer", &Owner, sizeof(Owner)) && Owner == Controller.GetAddress())
                {
                    Widget = Candidate;
                    break;
                }
            }
        }
        if (!Widget) return false;
        // In spectator mode use the viewed player's pawn, including its vehicle.
        FRemoteAddress ViewTarget = InvalidRemoteAddress;
        Controller.InvokeFunction("GetViewTarget", &ViewTarget, sizeof(ViewTarget));
        auto ViewedPawn = Runtime.MakeHandle(ViewTarget);
        if (ViewedPawn && ViewedPawn.IsA("PlayerState")) ViewedPawn = ViewedPawn.GetObjectProperty("PawnPrivate");
        return SynchronizeVehicleFuelWidget(Widget, ViewedPawn);
#else
        return false;
#endif
    }

private:
    FObjectHandle Widget;
};

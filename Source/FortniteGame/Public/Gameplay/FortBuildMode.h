#pragma once

#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include <cstdio>
#include <vector>

// APlayerController::CurrentInputStack holds TWeakObjectPtr<UInputComponent>
// entries, {ObjectIndex, SerialNumber}; the index identifies the component.
inline bool IsObjectInWeakObjectArray(const FRemoteMemory& Memory, FRemoteAddress ArrayAddress, int32 ObjectIndex)
{
    const auto Array = Memory.Read<FScriptArrayView>(ArrayAddress);
    if (ObjectIndex < 0 || !Array.Data || Array.ArrayNum <= 0 || Array.ArrayNum > 256) return false;
    std::vector<int32> Entries(static_cast<size_t>(Array.ArrayNum) * 2);
    if (!Memory.ReadRaw(Array.Data, Entries.data(), Entries.size() * sizeof(int32))) return false;
    for (size_t Index = 0; Index < Entries.size(); Index += 2)
        if (Entries[Index] == ObjectIndex) return true;
    return false;
}

// When the quickbar focus moves to the building bar, the client enters build
// mode, which pushes BuildPreviewModeInputComponent and its BuildConfirm (the
// placement click) binding. The quickbar does that only as a client or
// standalone game, so the listen-server player sees the preview and its click
// never places anything. Enter and leave that mode for the local player.
class FFortLocalBuildMode
{
public:
    void Initialize(FEngineRuntime& InEngine) { Engine = &InEngine; }

    void Reset() { bLogged = false; }

    void Sync(const AFortPlayerControllerAthena& Controller, bool bBuilding)
    {
#if FORT_PLATFORM_MAC
        if (!Engine || !Controller) return;
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
        const auto& Image = Runtime.GetImage();
        if (Image.GetBuildIdentifier() != Offsets.MachObjectUUID || !Offsets.EnterBuildMode || !Offsets.ExitBuildMode ||
            Offsets.EnterBuildModeVirtualIndex < 0 || Offsets.PlayerControllerInputStack < 0) return;
        // Remote clients enter build mode on their own machine.
        const FObjectHandle& Object = Controller.GetObject();
        if (Object != Engine->GetLocalPlayer().GetObjectProperty("PlayerController")) return;
        const FObjectHandle Component = Object.GetObjectProperty("BuildPreviewModeInputComponent");
        if (!Component) return;
        const bool bActive = IsObjectInWeakObjectArray(Runtime.GetMemory(), Controller.GetAddress() + Offsets.PlayerControllerInputStack,
            Component.GetInternalIndex());
        if (bActive == bBuilding) return;

        const FRemoteAddress Enter = Image.GetBaseAddress() + Offsets.EnterBuildMode;
        const FRemoteAddress Exit = Image.GetBaseAddress() + Offsets.ExitBuildMode;
        const FRemoteAddress Function = bBuilding ? Enter : Exit;
        const FRemoteAddress Slot = Object.GetVirtualFunction(Offsets.EnterBuildModeVirtualIndex);
        if (Slot != Enter || Image.FindDeclaredFunctionStart(Function) != Function)
        {
            char Found[32];
            std::snprintf(Found, sizeof(Found), "0x%llx", static_cast<unsigned long long>(Slot - Image.GetBaseAddress()));
            UE_LOG_WARNING("Building", std::string("The build mode functions are not the verified native ones (entry slot at RVA ") + Found + ")");
            return;
        }
        auto& Bridge = Runtime.GetBridge();
        Bridge.CallFunction(Function, {Controller.GetAddress()});
        if (!Bridge.WasLastCallSuccessful())
        {
            UE_LOG_WARNING("Building", std::string("Could not ") + (bBuilding ? "enter" : "leave") + " build mode");
            return;
        }
        if (bBuilding && !bLogged)
        {
            bLogged = true;
            UE_LOG_DISPLAY("Building", "Bound the listen-server player's placement click");
        }
#endif
    }

private:
    FEngineRuntime* Engine = nullptr;
    bool bLogged = false;
};

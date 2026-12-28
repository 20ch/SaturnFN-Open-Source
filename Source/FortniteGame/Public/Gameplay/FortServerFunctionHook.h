#pragma once

#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

#include <functional>
#include <map>
#include <set>
#include <cstring>

// A server RPC as the engine dispatches it. ProcessEvent calls the native exec
// thunk with the target object and an FFrame whose Locals hold the reflected
// parameters, both for the listen-server player's own calls and for RPCs that
// remote clients send.
struct FServerFunctionCall
{
    FObjectHandle Context;
    FObjectHandle Function;
    FRemoteAddress Parameters = InvalidRemoteAddress;

    FPropertyInfo FindParameter(std::string_view Name) const
    {
        return Function ? Function.GetRuntime().FindPropertyInStruct(Function.GetAddress(), Name) : FPropertyInfo();
    }

    FRemoteAddress GetParameterAddress(std::string_view Name) const
    {
        const auto Parameter = FindParameter(Name);
        return Parameter.IsValid() && Parameters ? Parameters + Parameter.Offset : InvalidRemoteAddress;
    }

    template<typename ValueType>
    ValueType Read(std::string_view Name, ValueType DefaultValue = ValueType()) const
    {
        const auto Address = GetParameterAddress(Name);
        return Address ? Function.GetRuntime().GetMemory().Read<ValueType>(Address) : DefaultValue;
    }

    bool ReadBool(std::string_view Name) const
    {
        const auto Parameter = FindParameter(Name);
        if (!Parameter.IsValid() || !Parameters) return false;
        return (Function.GetRuntime().GetMemory().Read<uint8>(Parameters + Parameter.Offset + Parameter.ByteOffset) & Parameter.FieldMask) != 0;
    }

    FObjectHandle ReadObject(std::string_view Name) const
    {
        return Function.GetRuntime().MakeHandle(Read<FRemoteAddress>(Name));
    }
};

// Returns true when the call was handled and the native body must not run.
using FServerFunctionHandler = std::function<bool(const FServerFunctionCall&)>;

// The local listen player calls _Implementation directly. Hook that verified
// vtable entry so native, reflected and Blueprint calls all reach the same path.
class FServerFunctionHooks
{
public:
    void Initialize(FEngineRuntime& InEngine) { Engine = &InEngine; }
    bool IsInstalled(std::string_view Name) const { return Handlers.contains(std::string(Name)); }

    bool Install(std::string_view Name, FServerFunctionHandler Handler)
    {
#if FORT_PLATFORM_MAC
        if (!Engine) return false;
        if (IsInstalled(Name)) return true;
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
        if (Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID) return false;
        for (const auto& Expected : Offsets.ServerFunctionExecs) {
            if (Expected.FunctionName != Name || Expected.ImplementationVirtualIndex < 0 || !Expected.Implementation) continue;
            const auto Default = Runtime.GetClassDefaultObject(Expected.ClassName);
            const auto Function = Default ? Default.FindFunction(Name) : FObjectHandle();
            if (!Function || Runtime.GetMemory().ReadPointer(Function.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction) !=
                Runtime.GetImage().GetBaseAddress() + Expected.Exec || Default.GetVirtualFunction(Expected.ImplementationVirtualIndex) !=
                Runtime.GetImage().GetBaseAddress() + Expected.Implementation) return false;
            Handlers.emplace(std::string(Name), FEntry{Expected, Function, std::move(Handler), Default.GetClass()});
            InspectedVTables.clear();
            RefreshContext(Default);
            return true;
        }
#endif
        return false;
    }

    void RefreshContext(const FObjectHandle& Context)
    {
#if FORT_PLATFORM_MAC
        if (!Engine || !Context) return;
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto Table = Runtime.GetMemory().ReadPointer(Context.GetAddress());
        if (!Table || InspectedVTables.contains(Table)) return;
        bool Complete = true;
        for (const auto& [Name, Entry] : Handlers) {
            if (!Context.IsA(Entry.Class)) continue;
            const auto Slot = Table + Entry.Expected.ImplementationVirtualIndex * sizeof(FRemoteAddress);
            if (Channels.contains(Slot) || Runtime.GetMemory().ReadPointer(Slot) != Runtime.GetImage().GetBaseAddress() + Entry.Expected.Implementation) continue;
            const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
                [this, Entry](const FHookInvocation& Hit) { return Dispatch(Entry, Hit); });
            if (Channel == InvalidIndex) { Complete = false; continue; }
            // Unequipping during inventory execution can emit the edit and end
            // RPCs inside that handler. Their stripped bodies do nothing; retain
            // the register-only request until inventory execution has returned.
            const bool DeferredEdit = Name == "ServerEditBuildingActor" || Name == "ServerEndEditingBuildingActor";
            Runtime.GetBridge().SetPassThroughWhileServicing(Channel, true, DeferredEdit);
            Channels.emplace(Slot, Channel);
        }
        if (Complete) InspectedVTables.insert(Table);
#endif
    }

    void Shutdown()
    {
        if (Engine) for (const auto& [Slot, Channel] : Channels) Engine->GetUnrealRuntime().GetBridge().RemoveHook(Channel);
        Channels.clear(); Handlers.clear(); InspectedVTables.clear();
    }

private:
    struct FEntry { FServerFunctionExec Expected; FObjectHandle Function; FServerFunctionHandler Handler; FObjectHandle Class; };

    FHookResponse Dispatch(const FEntry& Entry, const FHookInvocation& Hit)
    {
#if FORT_PLATFORM_MAC
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto& Memory = Runtime.GetMemory();
        const auto Context = Runtime.MakeHandle(Hit.IntegerArguments[0]);
        const int32 Size = Memory.Read<int32>(Entry.Function.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        if (!Context || Size <= 0 || Size > 512) return FHookResponse::ContinueToOriginal();
        const auto Storage = Runtime.AcquireScratch(Size);
        if (!Storage) return FHookResponse::ContinueToOriginal();
        std::vector<uint8> Zero(Size, 0);
        if (!Memory.WriteRaw(Storage, Zero.data(), Zero.size())) return FHookResponse::ContinueToOriginal();
        const FServerFunctionCall Call{Context, Entry.Function, Storage};
        bool Valid = true;
        const auto Put = [&](std::string_view Name, const auto& Value) {
            const auto Field = Call.FindParameter(Name);
            if (!Field.IsValid() || Field.ElementSize != sizeof(Value)) { Valid = false; return; }
            Valid = Memory.WriteRaw(Storage + Field.Offset, &Value, sizeof(Value)) && Valid;
        };
        const auto CopyStack = [&](std::string_view Name) {
            const auto Field = Call.FindParameter(Name);
            std::vector<uint8> Bytes(Field.IsValid() ? Field.ElementSize : 0);
            if (Bytes.empty() || !Hit.StackPointer || !Memory.ReadRaw(Hit.StackPointer + sizeof(FRemoteAddress), Bytes.data(), Bytes.size())) { Valid = false; return; }
            Valid = Memory.WriteRaw(Storage + Field.Offset, Bytes.data(), Bytes.size()) && Valid;
        };
        const auto CopyReference = [&](std::string_view Name, FRemoteAddress Address) {
            const auto Field = Call.FindParameter(Name);
            std::vector<uint8> Bytes(Field.IsValid() && Field.ElementSize <= Size ? Field.ElementSize : 0);
            if (Bytes.empty() || !Address || !Memory.ReadRaw(Address, Bytes.data(), Bytes.size())) { Valid = false; return; }
            Valid = Memory.WriteRaw(Storage + Field.Offset, Bytes.data(), Bytes.size()) && Valid;
        };
        const auto& A = Hit.IntegerArguments;
        const auto& Name = Entry.Expected.FunctionName;
        if (Name == "ServerCreateBuildingActor") CopyStack("CreateBuildingData");
        else if (Name == "ServerExecuteInventoryItem") {
            const uint64 GuidWords[] = {A[1], A[2]};
            FGuid Guid; std::memcpy(&Guid, GuidWords, sizeof(Guid)); Put("ItemGuid", Guid);
        } else if (Name == "ServerEditBuildingActor") {
            Put("BuildingActorToEdit", A[1]); Put("NewBuildingClass", A[2]);
            Put("RotationIterations", static_cast<uint8>(A[3])); Put("bMirrored", static_cast<uint8>(A[4] != 0));
        } else if (Name == "ServerAttemptInventoryDrop") {
            const uint64 GuidWords[] = {A[1], A[2]};
            FGuid Guid; std::memcpy(&Guid, GuidWords, sizeof(Guid)); Put("ItemGuid", Guid);
            Put("Count", static_cast<int32>(A[3])); Put("bTrash", static_cast<uint8>((A[4] & 0xff) != 0));
        } else if (Name == "ServerBeginEditingBuildingActor") Put("BuildingActorToEdit", A[1]);
        else if (Name == "ServerEndEditingBuildingActor") Put("BuildingActorToStopEditing", A[1]);
        else if (Name == "ServerSendZiplineState") CopyReference("InZiplineState", A[1]);
        else if (Name == "ServerDBNOReviveStarted" || Name == "ServerDBNOReviveInterrupted") Put("DBNOPawn", A[1]);
        else if (Name == "ServerReviveFromDBNO") Put("EventInstigator", A[1]);
        else if (Name == "ServerHandlePickupInfo") { Put("Pickup", A[1]); CopyStack("Params"); }
        else if (Name == "ServerAttemptInteract") {
            Put("ReceivingActor", A[1]); Put("InteractComponent", A[2]); Put("InteractType", static_cast<uint8>(A[3]));
            Put("OptionalObjectData", A[4]); Put("InteractionBeingAttempted", static_cast<uint8>(A[5]));
            Put("RequestID", Memory.Read<int32>(Hit.StackPointer + sizeof(FRemoteAddress)));
        } else if (Name == "ServerPlayEmoteItem") { Put("EmoteAsset", A[1]); Put("EmoteRandomNumber", Hit.GetFloatArgument(0)); }
        else if (Name == "PlayEmoteItem") Put("EmoteAsset", A[1]);
        else if (Name == "EmoteStopped") Put("MontageItemDef", A[1]);
        else if (Name == "ServerAddMapMarker") CopyStack("MarkerRequest");
        else if (Name == "ServerRemoveMapMarker") { Put("MarkerID", static_cast<uint64>(A[1])); Put("CancelReason", static_cast<uint32>(A[2])); }
        // (this, AbilityHandle, AbilityOriginalPredictionKey in two registers, const& ReplicatedTargetDataHandle, ApplicationTag,
        // CurrentPredictionKey on the stack): only the hits are read (FFortLagCompensation).
        else if (Name == "ServerSetReplicatedTargetData") CopyReference("ReplicatedTargetDataHandle", A[4]);
        else return FHookResponse::ContinueToOriginal();
        return Valid && Entry.Handler(Call) ? FHookResponse::OverrideWith(0) : FHookResponse::ContinueToOriginal();
#else
        return FHookResponse::ContinueToOriginal();
#endif
    }

    FEngineRuntime* Engine = nullptr;
    std::map<std::string, FEntry> Handlers;
    std::map<FRemoteAddress, int32> Channels;
    std::set<FRemoteAddress> InspectedVTables;
};

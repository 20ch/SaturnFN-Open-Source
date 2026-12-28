#pragma once

#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "Runtime/Engine/Public/Engine/World.h"

inline bool TryNativeVehicleInteraction(const FObjectHandle& Vehicle, const FObjectHandle& Controller,
    const FObjectHandle& Pawn, const FObjectHandle& Component, uint8 InteractionType, uint8 Attempt, const FObjectHandle& OptionalData = {})
{
    if (!Vehicle || !Controller || !Pawn) return false;
    const auto& Runtime = Vehicle.GetRuntime();
    const auto Type = Runtime.FindObject("/Script/FortniteGame.InteractionType");
    const auto Function = Vehicle.FindFunction("ServerOnAttemptInteract");
    if (!Type || !Function) return false;
    auto Parameters = FortAssets::MakeParameters(Runtime, Function);
    const auto StructField = Runtime.FindPropertyInStruct(Function.GetAddress(), "InteractType");
    const auto Return = Runtime.FindPropertyInStruct(Function.GetAddress(), "ReturnValue");
    if (!StructField.IsValid() || StructField.Offset < 0 || StructField.Offset + StructField.ElementSize > static_cast<int32>(Parameters.size()) ||
        !FortAssets::FitsIn(Parameters, Return, 1)) return false;
    const auto Put = [&](std::string_view Name, const auto& Value) {
        const auto Field = Runtime.FindPropertyInStruct(Type.GetAddress(), Name);
        if (!Field.IsValid() || Field.ElementSize != sizeof(Value) || Field.Offset < 0 || Field.Offset + static_cast<int32>(sizeof(Value)) > StructField.ElementSize) return false;
        std::memcpy(Parameters.data() + StructField.Offset + Field.Offset, &Value, sizeof(Value));
        return true;
    };
    const auto PawnRef = Runtime.ReadWeakObjectReference(Pawn);
    const auto ControllerRef = Runtime.ReadWeakObjectReference(Controller);
    if (PawnRef.ObjectIndex < 0 || ControllerRef.ObjectIndex < 0) return false;
    if (!Put("InteractionType", InteractionType) || !Put("InteractionBeingAttempted", Attempt) ||
        !Put("RequestingPawn", PawnRef) || !Put("RequestingPlayerController", ControllerRef) ||
        !Put("InteractComponent", Runtime.ReadWeakObjectReference(Component)) ||
        !Put("OptionalObjectData", Runtime.ReadWeakObjectReference(OptionalData)) ||
        !Put("InteractPoint", AActor(Pawn).GetActorLocation())) return false;
    return Vehicle.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size()) && Parameters[Return.Offset] != 0;
}

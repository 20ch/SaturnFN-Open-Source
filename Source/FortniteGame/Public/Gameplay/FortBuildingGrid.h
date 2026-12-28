#pragma once

#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "Runtime/CoreUObject/Public/UObject/UnrealRuntime.h"
#include <cstring>
#include <array>
#include <cmath>

// Cover the gap between spawning and grid registration. Keep only weak
// references so destruction immediately frees the slot for a retake.
struct FRecentBuilds
{
    struct FSlot
    {
        FVector Location;
        float Yaw;
        FRemoteAddress Family;
        FWeakObjectPtrView Actor;
    };
    std::array<FSlot, 128> Slots{};
    size_t Next = 0;

    void Remember(FSlot Slot)
    {
        if (Slot.Family && Slot.Actor.ObjectSerialNumber > 0)
            Slots[Next++ % Slots.size()] = Slot;
    }

    void Record(const FVector& Location, float Yaw, FRemoteAddress Family, const FObjectHandle& Building);
    bool HasLivePiece(const FUnrealRuntime& Runtime, const FVector& Location, float Yaw, FRemoteAddress Family) const;

    template<class IsLive>
    bool Occupied(const FVector& Location, float Yaw, FRemoteAddress Family, IsLive Live) const
    {
        if (!Family) return false;
        for (const auto& Slot : Slots)
        {
            if (Slot.Family != Family || (Slot.Location - Location).SizeSquared() > 4.f) continue;
            // Opposite faces share a wall, perpendicular edges do not.
            if (Family == Wall && std::abs(std::remainder(Yaw - Slot.Yaw, 180.f)) > 1.f) continue;
            if (Live(Slot.Actor)) return true;
        }
        return false;
    }

    // Class addresses are aligned. Reserve small tags for material-independent families.
    static constexpr FRemoteAddress Wall = 1, Floor = 2, Stairs = 3, Roof = 4;
};

// EFortStructuralGridQueryResults, in the order the 13.40 binary declares it.
enum class EFortStructuralGridQuery : uint8
{
    CanAdd = 0,
    ExistingActor = 1,
    Obstructed = 2,
    NoStructuralSupport = 3,
    InvalidActor = 4,
    ReachedLimit = 5,
    NoEditPermission = 6,
};

struct FFortGridPlacementQuery
{
    bool bAnswered = false;
    uint8 Result = 0;
    int32 ExistingBuildings = 0;
    bool bOtherThanPrediction = false;
};

// The native ServerCreateBuildingActor asks the structural grid before it
// spawns; on the Mac binary that code is compiled out. Only the placing
// player's preview checked the grid, against its own copy of the world, so a
// guest who had not yet received a piece (or two players placing at once)
// put a second piece on the same grid spot. Refuse only an occupied spot: the
// preview already judged support and obstruction, and a host-side difference
// there would silently cancel a valid build.
inline bool IsGridSpotTaken(const FFortGridPlacementQuery& Query, bool bPredicted = false)
{
    return Query.bAnswered && (!bPredicted || Query.bOtherThanPrediction) && Query.Result == static_cast<uint8>(EFortStructuralGridQuery::ExistingActor);
}

// The Slurp barrel inherits this flag from its reactive prop parent. Large
// Slurp tanks opt out. A prop supporting other actors could also drop loot
// through the blocking container hook, so leave those supports intact.
inline bool CanBreakPropOnPlacement(const FObjectHandle& Prop)
{
    return Prop.IsA("BuildingProp") && Prop.GetBoolProperty("bDestroyOnPlayerBuildingPlacement") &&
        Prop.GetProperty<uint8>("Role") == 3 && Prop.GetBoolProperty("bCanBeDamaged") &&
        !Prop.GetBoolProperty("bPlayerPlaced", true) && !Prop.GetBoolProperty("bDestroyed", true) &&
        !Prop.GetBoolProperty("bActorIsBeingDestroyed", true) && !Prop.IsA("BuildingContainer") &&
        Prop.GetProperty<FScriptArrayView>("AttachedBuildingActors", {0, -1, 0}).ArrayNum == 0;
}

// UBuildingStructuralSupportSystem::CanAddBuildingActorClassToGrid for a piece
// of Class at this transform.
inline FFortGridPlacementQuery QueryGridPlacement(const FUnrealRuntime& Runtime, const FObjectHandle& WorldContext,
    const FObjectHandle& Class, const FVector& Location, const FRotator& Rotation, bool bMirrored, FRemoteAddress Prediction = 0)
{
    FFortGridPlacementQuery Query;
    const FObjectHandle Library = Runtime.GetClassDefaultObject("FortKismetLibrary");
    const FObjectHandle GetSystem = Library ? Library.FindFunction("GetBuildingStructuralSupportSystem") : FObjectHandle();
    if (!WorldContext || !Class || !GetSystem) return Query;

    auto SystemParameters = FortAssets::MakeParameters(Runtime, GetSystem);
    const FPropertyInfo SystemContext = Runtime.FindPropertyInStruct(GetSystem.GetAddress(), "WorldContextObject");
    // An out parameter, not a return value.
    const FPropertyInfo SystemResult = Runtime.FindPropertyInStruct(GetSystem.GetAddress(), "BuildingStructuralSupportSystem");
    if (!FortAssets::FitsIn(SystemParameters, SystemContext, sizeof(FRemoteAddress)) ||
        !FortAssets::FitsIn(SystemParameters, SystemResult, sizeof(FRemoteAddress))) return Query;
    const FRemoteAddress ContextAddress = WorldContext.GetAddress();
    std::memcpy(SystemParameters.data() + SystemContext.Offset, &ContextAddress, sizeof(ContextAddress));
    if (!Library.InvokeFunctionHandle(GetSystem, SystemParameters.data(), SystemParameters.size())) return Query;
    FRemoteAddress SystemAddress = InvalidRemoteAddress;
    std::memcpy(&SystemAddress, SystemParameters.data() + SystemResult.Offset, sizeof(SystemAddress));
    const FObjectHandle System = Runtime.MakeHandle(SystemAddress);
    const FObjectHandle CanAdd = System ? System.FindFunction("CanAddBuildingActorClassToGrid") : FObjectHandle();
    if (!CanAdd) return Query;

    auto Parameters = FortAssets::MakeParameters(Runtime, CanAdd);
    const auto Field = [&](std::string_view Name) { return Runtime.FindPropertyInStruct(CanAdd.GetAddress(), Name); };
    const FPropertyInfo Context = Field("WorldContextObject");
    const FPropertyInfo ClassField = Field("BuildingSMActorClassToCheck");
    const FPropertyInfo LocationField = Field("Location");
    const FPropertyInfo RotationField = Field("Rotation");
    const FPropertyInfo MirroredField = Field("bMirrored");
    const FPropertyInfo Existing = Field("ExistingBuildings");
    const FPropertyInfo Result = Field("ReturnValue");
    if (!FortAssets::FitsIn(Parameters, Context, sizeof(FRemoteAddress)) ||
        !FortAssets::FitsIn(Parameters, ClassField, sizeof(FRemoteAddress)) ||
        !FortAssets::FitsIn(Parameters, LocationField, sizeof(FVector)) ||
        !FortAssets::FitsIn(Parameters, RotationField, sizeof(FRotator)) ||
        !FortAssets::FitsIn(Parameters, Existing, sizeof(FScriptArrayView)) ||
        !FortAssets::FitsIn(Parameters, Result, 1) ||
        !MirroredField.IsValid() || MirroredField.Offset + MirroredField.ByteOffset >= static_cast<int32>(Parameters.size())) return Query;

    const FRemoteAddress ClassAddress = Class.GetAddress();
    std::memcpy(Parameters.data() + Context.Offset, &ContextAddress, sizeof(ContextAddress));
    std::memcpy(Parameters.data() + ClassField.Offset, &ClassAddress, sizeof(ClassAddress));
    std::memcpy(Parameters.data() + LocationField.Offset, &Location, sizeof(Location));
    std::memcpy(Parameters.data() + RotationField.Offset, &Rotation, sizeof(Rotation));
    if (bMirrored) Parameters[static_cast<size_t>(MirroredField.Offset + MirroredField.ByteOffset)] |= MirroredField.FieldMask;
    if (!System.InvokeFunctionHandle(CanAdd, Parameters.data(), Parameters.size())) return Query;

    FScriptArrayView Buildings;
    std::memcpy(&Buildings, Parameters.data() + Existing.Offset, sizeof(Buildings));
    // A predicted actor can occupy its own slot. Only a different, live
    // player piece in the native conflict list should block that request.
    if (Prediction && Buildings.Data && Buildings.ArrayNum > 0 && Buildings.ArrayNum <= 64 &&
        Buildings.ArrayNum <= Buildings.ArrayMax)
    {
        for (int32 Index = 0; Index < Buildings.ArrayNum; ++Index)
        {
            const auto Address = Runtime.GetMemory().ReadPointer(Buildings.Data + Index * sizeof(FRemoteAddress));
            if (!Address || Address == Prediction) continue;
            const auto Other = Runtime.MakeHandle(Address);
            if (Other && Other.GetBoolProperty("bPlayerPlaced") && !Other.GetBoolProperty("bDestroyed") &&
                !Other.GetBoolProperty("bActorIsBeingDestroyed"))
            {
                Query.bOtherThanPrediction = true;
                break;
            }
        }
    }
    // The out array was allocated in the game; give it back.
    if (Buildings.Data != InvalidRemoteAddress && Runtime.GetGlobals().MemoryRealloc != InvalidRemoteAddress)
        Runtime.GetBridge().CallFunction(Runtime.GetGlobals().MemoryRealloc, {Buildings.Data, 0, 0});
    Query.bAnswered = true;
    Query.Result = Parameters[static_cast<size_t>(Result.Offset)];
    Query.ExistingBuildings = Buildings.ArrayNum;
    return Query;
}

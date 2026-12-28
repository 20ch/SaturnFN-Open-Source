#pragma once

#include "Runtime/CoreUObject/Public/UObject/UnrealRuntime.h"

#include <cstring>
#include <cmath>
#include <string>
#include <vector>

namespace FortAssets
{
    struct FDataTableRow { FName Name; FRemoteAddress Data; };

    // UDataTable's TMap<FName, uint8*> follows RowStruct in the Mac layout.
    // Respect sparse allocation flags; freed entries are not valid rows.
    inline std::vector<FDataTableRow> ReadDataTableRows(const FObjectHandle& Table)
    {
        std::vector<FDataTableRow> Rows;
        if (!Table) return Rows;
        const auto Field = Table.FindProperty("RowStruct");
        if (!Field.IsValid() || Field.ElementSize != sizeof(FRemoteAddress)) return Rows;
        struct FSparseArray
        {
            FRemoteAddress Data; int32 Num, Max; uint32 InlineFlags[4];
            FRemoteAddress SecondaryFlags; int32 NumBits, MaxBits, FirstFree, NumFree;
        };
        static_assert(sizeof(FSparseArray) == 0x38);
        const auto& Memory = Table.GetRuntime().GetMemory();
        const auto Array = Memory.Read<FSparseArray>(Table.GetAddress() + Field.Offset + sizeof(FRemoteAddress));
        if (!Array.Data || Array.Num <= 0 || Array.Num > 4096 || Array.Num > Array.Max || Array.NumBits < Array.Num) return Rows;
        std::vector<uint32> Flags((Array.Num + 31) / 32);
        if (Array.SecondaryFlags)
        {
            if (!Memory.ReadRaw(Array.SecondaryFlags, Flags.data(), Flags.size() * sizeof(uint32))) return Rows;
        }
        else if (Flags.size() <= 4) std::memcpy(Flags.data(), Array.InlineFlags, Flags.size() * sizeof(uint32));
        else return Rows;
        for (int32 Index = 0; Index < Array.Num; ++Index)
        {
            if (!(Flags[Index / 32] & (1u << (Index % 32)))) continue;
            const auto Pair = Array.Data + static_cast<uint64>(Index) * 24;
            const auto Data = Memory.ReadPointer(Pair + sizeof(FName));
            if (Data) Rows.push_back({Memory.Read<FName>(Pair), Data});
        }
        return Rows;
    }

    // TSoftObjectPtr: FWeakObjectPtr and TagAtLastTest, then FSoftObjectPath.
    inline constexpr int32 SoftObjectPtrSize = 0x28;
    inline constexpr int32 SoftObjectPathOffset = 0x10;

    inline std::vector<uint8> MakeParameters(const FUnrealRuntime& Runtime, const FObjectHandle& Function)
    {
        const int32 Size = Runtime.GetMemory().Read<int32>(Function.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        return std::vector<uint8>(Size > 0 && Size <= 512 ? static_cast<size_t>(Size) : 0);
    }

    inline bool FitsIn(const std::vector<uint8>& Parameters, const FPropertyInfo& Property, int32 Size)
    {
        return Property.IsValid() && Property.ElementSize == Size && Property.Offset + Size <= static_cast<int32>(Parameters.size());
    }

    inline float EvaluateScalableFloat(const FUnrealRuntime& Runtime, FRemoteAddress Address, float Level = 0.0f)
    {
        const auto& Memory = Runtime.GetMemory();
        const float Base = Memory.Read<float>(Address);
        const auto Table = Memory.ReadPointer(Address + 8);
        const auto Row = Memory.Read<FName>(Address + 16);
        if (!Table || Row.IsNone()) return Base;
        // FScalableFloat multiplies Value by the curve row; the raw Value is
        // commonly 1 for consumables whose stack limit lives in a curve table.
        struct { FRemoteAddress Table; FName Row; float X; float Y = 0; uint64 Context[2]{}; uint8 Result = 0; uint8 Pad[7]{}; }
            Parameters{Table, Row, Level};
        const auto Library = Runtime.GetClassDefaultObject("FortKismetLibrary");
        if (!Library.InvokeFunction("EvaluateCurveTableRow", &Parameters, sizeof(Parameters)) || !Parameters.Result || !std::isfinite(Parameters.Y)) return Base;
        return Base * Parameters.Y;
    }

    // Loads an asset the way a blueprint's LoadAsset_Blocking does: only the asset
    // path, with no resolved weak pointer and no sub-path string to own.
    inline FObjectHandle LoadAssetBlocking(const FUnrealRuntime& Runtime, FName AssetPath, const FObjectHandle& Class)
    {
        const FObjectHandle Library = Runtime.GetClassDefaultObject("KismetSystemLibrary");
        const FObjectHandle Function = Library ? Library.FindFunction("LoadAsset_Blocking") : FObjectHandle();
        if (!Function || AssetPath.IsNone())
        {
            return FObjectHandle();
        }

        std::vector<uint8> Parameters = MakeParameters(Runtime, Function);
        const FPropertyInfo Asset = Runtime.FindPropertyInStruct(Function.GetAddress(), "Asset");
        const FPropertyInfo Result = Runtime.FindPropertyInStruct(Function.GetAddress(), "ReturnValue");
        if (!FitsIn(Parameters, Asset, SoftObjectPtrSize) || !FitsIn(Parameters, Result, sizeof(FRemoteAddress)))
        {
            return FObjectHandle();
        }

        const int32 NoObjectIndex = InvalidIndex;
        std::memcpy(Parameters.data() + Asset.Offset, &NoObjectIndex, sizeof(NoObjectIndex));
        std::memcpy(Parameters.data() + Asset.Offset + SoftObjectPathOffset, &AssetPath, sizeof(AssetPath));
        if (!Library.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size()))
        {
            return FObjectHandle();
        }

        FRemoteAddress Address = InvalidRemoteAddress;
        std::memcpy(&Address, Parameters.data() + Result.Offset, sizeof(Address));
        const FObjectHandle Object = Runtime.MakeHandle(Address);
        return Object && (!Class || Object.IsA(Class)) ? Object : FObjectHandle();
    }

    // Starts an asynchronous load with Kismet's latent LoadAsset or LoadAssetClass, attached to WorldContext and with no
    // continuation (linkage -1, no execution function, unbound delegate): the streamable manager loads the asset and its
    // hard dependencies without holding the game thread. UUIDs identify the latent action per world: keep them distinct.
    inline bool RequestAsyncLoad(const FUnrealRuntime& Runtime, const FObjectHandle& WorldContext, FName AssetPath, bool bClass, int32 UUID)
    {
        const FObjectHandle Library = Runtime.GetClassDefaultObject("KismetSystemLibrary");
        const FObjectHandle Function = Library ? Library.FindFunction(bClass ? "LoadAssetClass" : "LoadAsset") : FObjectHandle();
        if (!Function || !WorldContext || AssetPath.IsNone()) return false;
        struct FLatentActionInfo { int32 Linkage; int32 UUID; FName ExecutionFunction; FRemoteAddress CallbackTarget; };
        static_assert(sizeof(FLatentActionInfo) == 24);
        std::vector<uint8> Parameters = MakeParameters(Runtime, Function);
        const FPropertyInfo Context = Runtime.FindPropertyInStruct(Function.GetAddress(), "WorldContextObject");
        const FPropertyInfo Asset = Runtime.FindPropertyInStruct(Function.GetAddress(), bClass ? "AssetClass" : "Asset");
        const FPropertyInfo Latent = Runtime.FindPropertyInStruct(Function.GetAddress(), "LatentInfo");
        if (!FitsIn(Parameters, Context, sizeof(FRemoteAddress)) || !FitsIn(Parameters, Asset, SoftObjectPtrSize) ||
            !FitsIn(Parameters, Latent, sizeof(FLatentActionInfo)))
        {
            return false;
        }
        const FRemoteAddress Target = WorldContext.GetAddress();
        const int32 NoObjectIndex = InvalidIndex;
        const FLatentActionInfo Info{-1, UUID, FName(), Target};
        std::memcpy(Parameters.data() + Context.Offset, &Target, sizeof(Target));
        std::memcpy(Parameters.data() + Asset.Offset, &NoObjectIndex, sizeof(NoObjectIndex));
        std::memcpy(Parameters.data() + Asset.Offset + SoftObjectPathOffset, &AssetPath, sizeof(AssetPath));
        std::memcpy(Parameters.data() + Latent.Offset, &Info, sizeof(Info));
        return Library.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
    }

    // Soft references are usually not resident after the travel to Apollo: find
    // the asset by its object name first, then load it.
    inline FObjectHandle ResolveAssetPath(const FUnrealRuntime& Runtime, FName AssetPath, const FObjectHandle& Class)
    {
        if (AssetPath.IsNone())
        {
            return FObjectHandle();
        }

        const std::string Path = Runtime.GetNameString(AssetPath);
        const size_t Dot = Path.find_last_of('.');
        if (const FObjectHandle Loaded = Runtime.FindObject(Dot == std::string::npos ? Path : Path.substr(Dot + 1), Class))
        {
            return Loaded;
        }

        return LoadAssetBlocking(Runtime, AssetPath, Class);
    }

    inline FObjectHandle ResolveSoftObject(const FUnrealRuntime& Runtime, FRemoteAddress SoftObject, const FObjectHandle& Class)
    {
        return ResolveAssetPath(Runtime, Runtime.GetMemory().Read<FName>(SoftObject + SoftObjectPathOffset), Class);
    }

    // "/Game/Path/Asset.Asset"
    inline FObjectHandle LoadAssetPath(const FUnrealRuntime& Runtime, std::string_view Path, const FObjectHandle& Class)
    {
        return ResolveAssetPath(Runtime, Runtime.CreateName(Path), Class);
    }
}

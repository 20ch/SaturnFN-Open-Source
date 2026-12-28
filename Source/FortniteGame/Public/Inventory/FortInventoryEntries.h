#pragma once

#include "Runtime/CoreUObject/Public/UObject/UnrealTypes.h"
#include "Runtime/Core/Public/Misc/Guid.h"

#include <cstring>
#include <limits>
#include <vector>

namespace FortInventory
{
    struct FEntryLayout
    {
        int32 EntryStride = 0;
        int32 EntryCountOffset = InvalidIndex;
        int32 EntryDefinitionOffset = InvalidIndex;
        int32 EntryGuidOffset = InvalidIndex;
        int32 EntryLoadedAmmoOffset = InvalidIndex;

        bool IsValid() const
        {
            return EntryStride > 0 && EntryStride <= 4096 &&
                EntryDefinitionOffset >= 0 && EntryDefinitionOffset <= EntryStride - static_cast<int32>(sizeof(FRemoteAddress)) &&
                EntryGuidOffset >= 0 && EntryGuidOffset <= EntryStride - static_cast<int32>(sizeof(FGuid)) &&
                EntryCountOffset >= 0 && EntryCountOffset <= EntryStride - static_cast<int32>(sizeof(int32));
        }
    };

    struct FEntry
    {
        FRemoteAddress Address = InvalidRemoteAddress;
        FRemoteAddress Definition = InvalidRemoteAddress;
        FGuid Guid;
        int32 Count = 0;
        int32 LoadedAmmo = 0;
    };

    // A fresh, bounded copy of the whole list. No cached entry address survives a mutation:
    // adding/removing an item may reallocate the native TArray, including during ProcessEvent.
    template<typename MemoryType>
    std::vector<FEntry> ReadEntries(const MemoryType& Memory, const FScriptArrayView& Array, const FEntryLayout& Layout)
    {
        if (!Layout.IsValid() || !Array.Data || Array.ArrayNum <= 0 || Array.ArrayNum > 4096 || Array.ArrayMax < Array.ArrayNum) return {};
        const size_t Bytes = static_cast<size_t>(Array.ArrayNum) * static_cast<size_t>(Layout.EntryStride);
        if (Array.Data > std::numeric_limits<FRemoteAddress>::max() - Bytes) return {};
        std::vector<uint8> Buffer(Bytes);
        if (!Memory.ReadRaw(Array.Data, Buffer.data(), Buffer.size())) return {};
        std::vector<FEntry> Result(static_cast<size_t>(Array.ArrayNum));
        for (size_t Index = 0; Index < Result.size(); ++Index)
        {
            auto& Entry = Result[Index];
            const auto* Data = Buffer.data() + Index * static_cast<size_t>(Layout.EntryStride);
            Entry.Address = Array.Data + Index * static_cast<size_t>(Layout.EntryStride);
            std::memcpy(&Entry.Definition, Data + Layout.EntryDefinitionOffset, sizeof(Entry.Definition));
            std::memcpy(&Entry.Guid, Data + Layout.EntryGuidOffset, sizeof(Entry.Guid));
            std::memcpy(&Entry.Count, Data + Layout.EntryCountOffset, sizeof(Entry.Count));
            if (Layout.EntryLoadedAmmoOffset >= 0 && Layout.EntryLoadedAmmoOffset <= Layout.EntryStride - static_cast<int32>(sizeof(int32)))
                std::memcpy(&Entry.LoadedAmmo, Data + Layout.EntryLoadedAmmoOffset, sizeof(Entry.LoadedAmmo));
        }
        return Result;
    }
}

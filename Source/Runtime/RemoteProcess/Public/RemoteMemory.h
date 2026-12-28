#pragma once

#include "Runtime/Core/Public/CoreMinimal.h"
#include "Runtime/RemoteProcess/Public/ProcessAttachment.h"

#include <array>
#include <chrono>
#include <unordered_map>

// Cross-process traffic, to attribute a slow host tick to memory reads,
// writes or remote calls. The match host drives the client from one thread.
struct FRemoteTraffic
{
    uint64 Reads = 0, ReadMicroseconds = 0;
    uint64 Writes = 0, WriteMicroseconds = 0;
    uint64 Calls = 0, CallMicroseconds = 0;
    // The slowest remote call since a caller last cleared it: its target and,
    // for ProcessEvent, the UFunction it ran.
    uint64 SlowestCallMicroseconds = 0;
    FRemoteAddress SlowestCallTarget = InvalidRemoteAddress, SlowestCallFunction = InvalidRemoteAddress;
    // How often the host looked for that call's completion, and the longest
    // time between two looks: one long gap means the host was not running.
    uint64 SlowestCallPolls = 0, SlowestCallPollGap = 0;
    // Set by a ProcessEvent caller for the next remote call only.
    FRemoteAddress NextCallFunction = InvalidRemoteAddress;

    static FRemoteTraffic& Get()
    {
        static FRemoteTraffic Traffic;
        return Traffic;
    }

    static uint64 NowMicroseconds()
    {
        return static_cast<uint64>(std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::steady_clock::now().time_since_epoch()).count());
    }
};

class FRemoteMemory
{
public:
    static constexpr size_t CachePageSize = 0x10000;

    void Initialize(const FProcessAttachment* InProcess);

    bool IsValid() const;

    const FProcessAttachment* GetProcess() const;

    bool ReadRaw(FRemoteAddress Address, void* Destination, size_t Size) const;

    bool WriteRaw(FRemoteAddress Address, const void* Source, size_t Size) const;

    bool ReadCachedRaw(FRemoteAddress Address, void* Destination, size_t Size) const;

    void InvalidateCache() const;

    bool IsCommitted(FRemoteAddress Address) const;

    bool IsExecutable(FRemoteAddress Address) const;

    bool ProtectRange(FRemoteAddress Address, size_t Size, ERemoteProtection Protection) const;

    bool FlushInstructionCacheRange(FRemoteAddress Address, size_t Size) const;

    std::string ReadAnsiString(FRemoteAddress Address, size_t MaximumLength) const;

    std::wstring ReadWideString(FRemoteAddress Address, size_t MaximumLength) const;

    template<typename ValueType>
    ValueType Read(FRemoteAddress Address) const
    {
        ValueType Value = {};
        ReadRaw(Address, &Value, sizeof(ValueType));
        return Value;
    }

    template<typename ValueType>
    ValueType ReadCached(FRemoteAddress Address) const
    {
        ValueType Value = {};
        ReadCachedRaw(Address, &Value, sizeof(ValueType));
        return Value;
    }

    template<typename ValueType>
    bool Write(FRemoteAddress Address, const ValueType& Value) const
    {
        return WriteRaw(Address, &Value, sizeof(ValueType));
    }

    FRemoteAddress ReadPointer(FRemoteAddress Address) const;

    FRemoteAddress ReadCachedPointer(FRemoteAddress Address) const;

    FRemoteAddress ResolveRelativeAddress(FRemoteAddress InstructionAddress, uint32 OperandOffset, uint32 InstructionLength) const;

private:
    struct FCachePage
    {
        std::array<uint8, CachePageSize> Bytes = {};
        bool bValid = false;
    };

    const FCachePage* AcquirePage(FRemoteAddress PageBase) const;

    const FProcessAttachment* Process = nullptr;
    mutable std::unordered_map<FRemoteAddress, FCachePage> PageCache;
};

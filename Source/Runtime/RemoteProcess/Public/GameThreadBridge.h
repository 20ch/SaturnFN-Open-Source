#pragma once

#include "Runtime/Core/Public/CoreMinimal.h"
#include "Runtime/RemoteProcess/Public/RemoteAllocation.h"
#include "Runtime/RemoteProcess/Public/RemoteDetour.h"
#include "Runtime/RemoteProcess/Public/RemoteMemory.h"

#include "Runtime/RemoteProcess/Public/X64Emitter.h"

#include <functional>

namespace FBridgeLayout
{
    inline constexpr int32 PumpSequence = 0x00;
    inline constexpr int32 CommandDoorbell = 0x08;
    inline constexpr int32 CommandTarget = 0x10;
    inline constexpr int32 CommandArgument0 = 0x18;
    inline constexpr int32 CommandResult = 0x58;
    inline constexpr int32 CommandResultFloat = 0x60;
    inline constexpr int32 CommandCompletion = 0x68;
    inline constexpr int32 PumpHoldRequest = 0x70;
    inline constexpr int32 PumpDepth = 0x78;
    inline constexpr int32 CommandSequence = 0x80;
    inline constexpr int32 ControlBlockSize = 0x90;

    inline constexpr int32 ChannelRequestSequence = 0x00;
    inline constexpr int32 ChannelAckSequence = 0x08;
    inline constexpr int32 ChannelIntegerArgument0 = 0x10;
#if FORT_PLATFORM_MAC
    inline constexpr int32 IntegerArgumentCount = 6;
#else
    inline constexpr int32 IntegerArgumentCount = 4;
#endif
    inline constexpr int32 ChannelFloatArgument1 = ChannelIntegerArgument0 + IntegerArgumentCount * 8;
    inline constexpr int32 ChannelFloatArgument2 = ChannelFloatArgument1 + 8;
#if FORT_PLATFORM_MAC
    // Two FVector/FRotator values use XMM0..3 in the System V ABI.
    inline constexpr int32 FloatArgumentCount = 4;
#else
    inline constexpr int32 FloatArgumentCount = 2;
#endif
    inline constexpr int32 ChannelReturnValue = ChannelFloatArgument1 + FloatArgumentCount * 8;
    inline constexpr int32 ChannelVerdict = ChannelReturnValue + 8;
    inline constexpr int32 ChannelEnabled = ChannelVerdict + 8;
    inline constexpr int32 ChannelStackPointer = ChannelEnabled + 8;
    inline constexpr int32 ChannelSize = ChannelEnabled + 16;

    // Harvesting hooks one channel per building vtable, and the server RPCs need
    // their own. Classic Solo/Duo filled all 64 before the bus, which left the
    // aircraft jump hook without a channel; 96 channels still fit the Mac mailbox page.
    inline constexpr int32 MaximumChannels = 96;
    inline constexpr int32 MaximumCommandArguments = 8;
    inline constexpr size_t ReservedStubSize = 512;
}

enum class EHookDispatchMode : uint8
{
    PumpOnly,
    Blocking
};

struct FHookInvocation
{
    int32 ChannelIndex = InvalidIndex;
    uint64 IntegerArguments[FBridgeLayout::IntegerArgumentCount] = {};
    uint64 FloatArgumentBits[FBridgeLayout::FloatArgumentCount] = {};
    FRemoteAddress StackPointer = InvalidRemoteAddress;

    float GetFloatArgument(int32 Index) const;
};

struct FHookResponse
{
    bool bSkipOriginal = false;
    uint64 ReturnValue = 0;

    static FHookResponse ContinueToOriginal();

    static FHookResponse OverrideWith(uint64 Value);
};

using FHookHandler = std::function<FHookResponse(const FHookInvocation&)>;

class FGameThreadBridge
{
public:
    bool Initialize(const FRemoteMemory& InMemory, FRemoteAllocation& InArena);

    void Shutdown();

    bool IsInitialized() const;

    int32 InstallHook(FRemoteAddress TargetFunction, EHookDispatchMode Mode, FHookHandler Handler);

    int32 InstallPointerHook(FRemoteAddress FunctionPointer, EHookDispatchMode Mode, FHookHandler Handler);

    int32 InstallPaddedStubHook(FRemoteAddress TargetFunction, EHookDispatchMode Mode, FHookHandler Handler);

    bool InstallConstantHook(FRemoteAddress TargetFunction, uint64 ReturnValue);

    bool RewriteHookArgument(int32 ChannelIndex, int32 ArgumentIndex, uint64 Value) const;

    // While the host services another hook, a call to this function cannot be
    // handled until that handler returns: run it natively instead of waiting. The
    // host's own remote calls can reach game functions that are hooked as well.
    // Register-only, void notifications can retain their latest nested call
    // for service after the current handler returns (no expired stack data).
    bool SetPassThroughWhileServicing(int32 ChannelIndex, bool bPassThrough, bool bServiceAfterPassThrough = false);

    bool RemoveHook(int32 ChannelIndex);

    void RemoveAllHooks();

    bool WaitForGameThreadPump(uint64 TimeoutMilliseconds);

    uint64 GetPumpSequence() const;

    void ServicePendingHooks();

    bool BeginGameThreadHold(uint64 TimeoutMilliseconds);

    void EndGameThreadHold();

    uint64 CallFunction(FRemoteAddress Function, const std::vector<uint64>& Arguments, uint64 TimeoutMilliseconds = 10000);

    bool WasLastCallSuccessful() const { return bLastCallSuccessful; }
    float GetLastFloatResult() const { return bLastCallSuccessful ? Memory->Read<float>(ControlBlockAddress + FBridgeLayout::CommandResultFloat) : 0.0f; }
    bool IsCallInProgress() const { return ActiveCallDepth != 0; }

    FRemoteAllocation& GetArena() const;

    bool CollectObjectVTables(FRemoteAddress OwnedArray, int32 Count);

    const FRemoteMemory& GetMemory() const;

private:
    bool bLastCallSuccessful = false;
    uint32 ActiveCallDepth = 0;
    uint64 NextCommandSequence = 0;
    int32 InstallHookInternal(FRemoteAddress Target, EHookDispatchMode Mode, FHookHandler Handler, bool bPointer, bool bPaddedStub = false);

    struct FHookRegistration
    {
        bool bActive = false;
        EHookDispatchMode Mode = EHookDispatchMode::PumpOnly;
        FHookHandler Handler;
        FRemoteDetour Detour;
        FRemoteAddress ChannelAddress = InvalidRemoteAddress;
        FRemoteAddress StubAddress = InvalidRemoteAddress;
        uint64 LastHandledSequence = 0;
        bool bPassThroughWhileServicing = false;
        bool bServiceAfterPassThrough = false;
    };

    void SuspendPassThroughHooks(const FHookRegistration* Serviced, bool bSuspend);

    // Before a remote call from a handler: suspend the pass-through hooks once for that handler.
    void SuspendPassThroughForCall();

    bool EmitPumpRoutine();

    bool EmitHookStub(int32 ChannelIndex, EHookDispatchMode Mode, FRemoteAddress StubAddress, FRemoteAddress TrampolineAddress);

    void EmitCommandDispatch(FX64Emitter& Emitter, size_t LoopLabel) const;

    FRemoteAddress GetChannelAddress(int32 ChannelIndex) const;

    const FRemoteMemory* Memory = nullptr;
    FRemoteAllocation* Arena = nullptr;
    FRemoteAddress ControlBlockAddress = InvalidRemoteAddress;
    FRemoteAddress ChannelArrayAddress = InvalidRemoteAddress;
    FRemoteAddress PumpRoutineAddress = InvalidRemoteAddress;
    FRemoteAddress ObjectVTableCollector = InvalidRemoteAddress;
    std::vector<FHookRegistration> Hooks;
    FX64AbiLayout Abi;
    std::vector<FRemoteDetour> ConstantHooks;
    uint64 HoldDepth = 0;
    bool bServicingHooks = false;
    // The hook whose handler runs, and whether its pass-through hooks are suspended (after its first remote call).
    FHookRegistration* ServicingRegistration = nullptr;
    bool bPassThroughSuspended = false;
};

class FGameThreadHoldScope
{
public:
    explicit FGameThreadHoldScope(FGameThreadBridge& InBridge, uint64 TimeoutMilliseconds = 5000);

    ~FGameThreadHoldScope();

    FGameThreadHoldScope(const FGameThreadHoldScope&) = delete;
    FGameThreadHoldScope& operator=(const FGameThreadHoldScope&) = delete;

    bool IsHeld() const;

private:
    FGameThreadBridge& Bridge;
    bool bHeld = false;
};

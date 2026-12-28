#include "Runtime/RemoteProcess/Public/GameThreadBridge.h"

bool FGameThreadBridge::CollectObjectVTables(FRemoteAddress OwnedArray, int32 Count)
{
    if (!IsInitialized() || Count < 0 || Count > 1000000 || (Count > 0 && !OwnedArray)) return false;
    if (Count == 0) return true;
    if (!ObjectVTableCollector)
    {
        FX64Emitter Code;
        Code.EmitObjectVTableCollector(Abi);
        if (!Code.Finalize()) return false;
        const auto Address = Arena->Allocate(Code.GetSize(), 16);
        if (!Address || !Memory->WriteRaw(Address, Code.GetBytes().data(), Code.GetSize())) return false;
        Memory->FlushInstructionCacheRange(Address, Code.GetSize());
        ObjectVTableCollector = Address;
    }
    CallFunction(ObjectVTableCollector, {OwnedArray, static_cast<uint64>(Count)});
    return WasLastCallSuccessful();
}
#include "Runtime/RemoteProcess/Public/X64Emitter.h"

#include <cstring>
#include <algorithm>

namespace
{
#if FORT_PLATFORM_MAC
    constexpr int32 SavedXmmCount = 8;
    constexpr int32 StubSavedXmm0 = 0x60;
    constexpr int32 StubFrameSize = 0xE8;
#else
    constexpr int32 SavedXmmCount = 4;
    constexpr int32 StubSavedXmm0 = 0x40;
    constexpr int32 StubFrameSize = 0x88;
#endif
    constexpr int32 StubSavedIntegerArgument0 = 0x20;
    constexpr int32 PumpFrameSize = 0x58;
    // Above all stack arguments, including the Windows ABI shadow space.
    constexpr int32 PumpSavedCommandSequence = 0x40;

}

float FHookInvocation::GetFloatArgument(int32 Index) const
{
    const uint64 Bits = FloatArgumentBits[Index];
    float Value = 0.0f;
    std::memcpy(&Value, &Bits, sizeof(Value));
    return Value;
}

FHookResponse FHookResponse::ContinueToOriginal()
{
    return FHookResponse();
}

FHookResponse FHookResponse::OverrideWith(uint64 Value)
{
    FHookResponse Response;
    Response.bSkipOriginal = true;
    Response.ReturnValue = Value;
    return Response;
}

bool FGameThreadBridge::Initialize(const FRemoteMemory& InMemory, FRemoteAllocation& InArena)
{
    Shutdown();

    Memory = &InMemory;
    Arena = &InArena;
    Abi = FX64AbiLayout::GetHostAbi();

#if FORT_PLATFORM_MAC
    // Apple Silicon uses 16 KiB pages, including when running Intel code.
    // Writable mailboxes must not invalidate Rosetta's translated pump page.
    constexpr size_t MailboxPageBytes = 0x4000;
    static_assert(FBridgeLayout::ControlBlockSize + FBridgeLayout::ChannelSize * FBridgeLayout::MaximumChannels <= MailboxPageBytes);
    ControlBlockAddress = Arena->AllocateZeroed(MailboxPageBytes, MailboxPageBytes);
    ChannelArrayAddress = ControlBlockAddress ? ControlBlockAddress + FBridgeLayout::ControlBlockSize : 0;
    if (ControlBlockAddress && !Memory->ProtectRange(ControlBlockAddress, MailboxPageBytes, ERemoteProtection::ReadWrite)) return false;
#else
    ControlBlockAddress = Arena->AllocateZeroed(FBridgeLayout::ControlBlockSize, 64);
    ChannelArrayAddress = Arena->AllocateZeroed(static_cast<size_t>(FBridgeLayout::ChannelSize) * FBridgeLayout::MaximumChannels, 64);
#endif

    if (ControlBlockAddress == InvalidRemoteAddress || ChannelArrayAddress == InvalidRemoteAddress)
    {
        return false;
    }

    if (!EmitPumpRoutine())
    {
        UE_LOG_ERROR("Bridge", "Failed to emit the game thread pump routine");
        return false;
    }

    Hooks.resize(FBridgeLayout::MaximumChannels);

    UE_LOG_DISPLAY("Bridge", "Control block at " + FStringConv::ToHex(ControlBlockAddress) + ", pump routine at " + FStringConv::ToHex(PumpRoutineAddress));
    return true;
}

void FGameThreadBridge::Shutdown()
{
    const bool HadActiveHooks = !ConstantHooks.empty() || std::any_of(Hooks.begin(), Hooks.end(), [](const auto& Hook) { return Hook.bActive; });
    if (Memory != nullptr)
    {
        if (ControlBlockAddress) {
            Memory->Write<uint64>(ControlBlockAddress + FBridgeLayout::CommandDoorbell, 0);
            Memory->Write<uint64>(ControlBlockAddress + FBridgeLayout::PumpHoldRequest, 0);
        }
        RemoveAllHooks();
    }
    // Restoring a vtable stops new calls; a call already in flight can still
    // return through its pump. Keep its code/data mapped until client exit.
    if (HadActiveHooks && Arena) Arena->Abandon();

    Hooks.clear();
    ControlBlockAddress = InvalidRemoteAddress;
    ChannelArrayAddress = InvalidRemoteAddress;
    PumpRoutineAddress = InvalidRemoteAddress;
    ObjectVTableCollector = InvalidRemoteAddress;
    HoldDepth = 0;
    NextCommandSequence = 0;
    Memory = nullptr;
    Arena = nullptr;
}

bool FGameThreadBridge::IsInitialized() const
{
    return Memory != nullptr && Arena != nullptr && PumpRoutineAddress != InvalidRemoteAddress;
}

FRemoteAllocation& FGameThreadBridge::GetArena() const
{
    return *Arena;
}

const FRemoteMemory& FGameThreadBridge::GetMemory() const
{
    return *Memory;
}

FRemoteAddress FGameThreadBridge::GetChannelAddress(int32 ChannelIndex) const
{
    return ChannelArrayAddress + static_cast<uint64>(ChannelIndex) * FBridgeLayout::ChannelSize;
}

void FGameThreadBridge::EmitCommandDispatch(FX64Emitter& Emitter, size_t LoopLabel) const
{
    Emitter.MoveRegisterImmediate(EX64Register::Rax, ControlBlockAddress);
    Emitter.LoadRegisterFromMemory(EX64Register::R10, EX64Register::Rax, FBridgeLayout::CommandTarget);

    Emitter.LoadRegisterFromMemory(EX64Register::R11, EX64Register::Rax, FBridgeLayout::CommandSequence);
    Emitter.StoreRegisterToMemory(EX64Register::Rsp, PumpSavedCommandSequence, EX64Register::R11);

    // A called function can enter another hook and pump recursively. Consume
    // the command first so that nested pump does not execute it a second time.
    Emitter.XorRegisterRegister(EX64Register::R11, EX64Register::R11);
    Emitter.StoreRegisterToMemory(EX64Register::Rax, FBridgeLayout::CommandDoorbell, EX64Register::R11);

    for (int32 Index = 0; Index < Abi.IntegerArgumentCount; ++Index)
    {
        const int32 Displacement = FBridgeLayout::CommandArgument0 + Index * 8;
        Emitter.LoadXmmQwordFromMemory(static_cast<uint8>(Index), EX64Register::Rax, Displacement);
        Emitter.LoadRegisterFromMemory(Abi.IntegerArgumentRegisters[Index], EX64Register::Rax, Displacement);
    }

    for (int32 Index = Abi.IntegerArgumentCount; Index < FBridgeLayout::MaximumCommandArguments; ++Index)
    {
        Emitter.LoadRegisterFromMemory(EX64Register::R11, EX64Register::Rax, FBridgeLayout::CommandArgument0 + Index * 8);
        Emitter.StoreRegisterToMemory(EX64Register::Rsp, Abi.ShadowSpaceBytes + (Index - Abi.IntegerArgumentCount) * 8, EX64Register::R11);
    }

    Emitter.CallRegister(EX64Register::R10);

    Emitter.MoveRegisterImmediate(EX64Register::R10, ControlBlockAddress);
    Emitter.StoreRegisterToMemory(EX64Register::R10, FBridgeLayout::CommandResult, EX64Register::Rax);
    Emitter.StoreXmmQwordToMemory(EX64Register::R10, FBridgeLayout::CommandResultFloat, 0);
    Emitter.LoadRegisterFromMemory(EX64Register::Rax, EX64Register::Rsp, PumpSavedCommandSequence);
    Emitter.StoreRegisterToMemory(EX64Register::R10, FBridgeLayout::CommandCompletion, EX64Register::Rax);
    Emitter.JumpToLabel(LoopLabel);
}

bool FGameThreadBridge::EmitPumpRoutine()
{
    FX64Emitter Emitter;

    const FX64Emitter::FLabelId LabelLoop = Emitter.CreateLabel();
    const FX64Emitter::FLabelId LabelCheckHold = Emitter.CreateLabel();
    const FX64Emitter::FLabelId LabelExit = Emitter.CreateLabel();

    Emitter.SubRegisterImmediate(EX64Register::Rsp, PumpFrameSize);
    Emitter.MoveRegisterImmediate(EX64Register::Rax, ControlBlockAddress);
    Emitter.IncrementMemory(EX64Register::Rax, FBridgeLayout::PumpDepth);

    Emitter.BindLabel(LabelLoop);
    Emitter.MoveRegisterImmediate(EX64Register::Rax, ControlBlockAddress);
    Emitter.LoadRegisterFromMemory(EX64Register::Rcx, EX64Register::Rax, FBridgeLayout::CommandDoorbell);
    Emitter.TestRegisterRegister(EX64Register::Rcx, EX64Register::Rcx);
    Emitter.JumpConditionalToLabel(EX64Condition::Zero, LabelCheckHold);

    EmitCommandDispatch(Emitter, LabelLoop);

    Emitter.BindLabel(LabelCheckHold);
    Emitter.MoveRegisterImmediate(EX64Register::Rax, ControlBlockAddress);
    // A hook entered by a command must return to that command even while
    // the outer pump holds the game thread for an atomic operation.
    Emitter.CompareMemoryImmediate(EX64Register::Rax, FBridgeLayout::PumpDepth, 1);
    Emitter.JumpConditionalToLabel(EX64Condition::NotEqual, LabelExit);
    Emitter.LoadRegisterFromMemory(EX64Register::Rcx, EX64Register::Rax, FBridgeLayout::PumpHoldRequest);
    Emitter.TestRegisterRegister(EX64Register::Rcx, EX64Register::Rcx);
    Emitter.JumpConditionalToLabel(EX64Condition::Zero, LabelExit);
    Emitter.EmitPause();
    Emitter.JumpToLabel(LabelLoop);

    Emitter.BindLabel(LabelExit);
    Emitter.MoveRegisterImmediate(EX64Register::Rax, ControlBlockAddress);
    Emitter.LoadRegisterFromMemory(EX64Register::Rcx, EX64Register::Rax, FBridgeLayout::PumpDepth);
    Emitter.SubRegisterImmediate(EX64Register::Rcx, 1);
    Emitter.StoreRegisterToMemory(EX64Register::Rax, FBridgeLayout::PumpDepth, EX64Register::Rcx);
    Emitter.IncrementMemory(EX64Register::Rax, FBridgeLayout::PumpSequence);
    Emitter.AddRegisterImmediate(EX64Register::Rsp, PumpFrameSize);
    Emitter.EmitReturn();

    if (!Emitter.Finalize())
    {
        return false;
    }

    PumpRoutineAddress = Arena->AllocateAndWrite(Emitter.GetBytes().data(), Emitter.GetBytes().size(), 16);
    return PumpRoutineAddress != InvalidRemoteAddress;
}

bool FGameThreadBridge::EmitHookStub(int32 ChannelIndex, EHookDispatchMode Mode, FRemoteAddress StubAddress, FRemoteAddress TrampolineAddress)
{
    const FRemoteAddress ChannelAddress = GetChannelAddress(ChannelIndex);

    FX64Emitter Emitter;

    const FX64Emitter::FLabelId LabelWait = Emitter.CreateLabel();
    const FX64Emitter::FLabelId LabelOverride = Emitter.CreateLabel();
    const FX64Emitter::FLabelId LabelContinue = Emitter.CreateLabel();

    Emitter.SubRegisterImmediate(EX64Register::Rsp, StubFrameSize);

    for (int32 Index = 0; Index < FBridgeLayout::IntegerArgumentCount; ++Index)
    {
        Emitter.StoreRegisterToMemory(EX64Register::Rsp, StubSavedIntegerArgument0 + Index * 8, Abi.IntegerArgumentRegisters[Index]);
    }

    for (int32 Index = 0; Index < SavedXmmCount; ++Index)
        Emitter.SaveXmmToMemory(static_cast<uint8>(Index), EX64Register::Rsp, StubSavedXmm0 + Index * 16);

    Emitter.MoveRegisterImmediate(EX64Register::Rax, ChannelAddress);

    for (int32 Index = 0; Index < FBridgeLayout::IntegerArgumentCount; ++Index)
    {
        Emitter.StoreRegisterToMemory(EX64Register::Rax, FBridgeLayout::ChannelIntegerArgument0 + Index * 8, Abi.IntegerArgumentRegisters[Index]);
    }
    const uint8 FirstFloatRegister = Abi.Convention == EX64CallingConvention::SystemV ? 0 : 1;
    for (int32 Index = 0; Index < FBridgeLayout::FloatArgumentCount; ++Index)
        Emitter.StoreXmmQwordToMemory(EX64Register::Rax, FBridgeLayout::ChannelFloatArgument1 + Index * 8, FirstFloatRegister + Index);
    Emitter.MoveRegisterRegister(EX64Register::Rcx, EX64Register::Rsp);
    Emitter.AddRegisterImmediate(EX64Register::Rcx, StubFrameSize);
    Emitter.StoreRegisterToMemory(EX64Register::Rax, FBridgeLayout::ChannelStackPointer, EX64Register::Rcx);

    Emitter.XorRegisterRegister(EX64Register::Rcx, EX64Register::Rcx);
    Emitter.StoreRegisterToMemory(EX64Register::Rax, FBridgeLayout::ChannelVerdict, EX64Register::Rcx);
    Emitter.IncrementMemory(EX64Register::Rax, FBridgeLayout::ChannelRequestSequence);

    Emitter.BindLabel(LabelWait);
    if (Mode == EHookDispatchMode::Blocking) {
        Emitter.MoveRegisterImmediate(EX64Register::Rax, ChannelAddress);
        Emitter.LoadRegisterFromMemory(EX64Register::Rcx, EX64Register::Rax, FBridgeLayout::ChannelEnabled);
        Emitter.TestRegisterRegister(EX64Register::Rcx, EX64Register::Rcx);
        Emitter.JumpConditionalToLabel(EX64Condition::Zero, LabelContinue);
    }
    Emitter.MoveRegisterImmediate(EX64Register::Rax, PumpRoutineAddress);
    Emitter.CallRegister(EX64Register::Rax);

    if (Mode == EHookDispatchMode::Blocking)
    {
        Emitter.MoveRegisterImmediate(EX64Register::Rax, ChannelAddress);
        Emitter.LoadRegisterFromMemory(EX64Register::Rcx, EX64Register::Rax, FBridgeLayout::ChannelRequestSequence);
        Emitter.LoadRegisterFromMemory(EX64Register::Rdx, EX64Register::Rax, FBridgeLayout::ChannelAckSequence);
        Emitter.CompareRegisterRegister(EX64Register::Rcx, EX64Register::Rdx);
        Emitter.JumpConditionalToLabel(EX64Condition::NotEqual, LabelWait);

        Emitter.LoadRegisterFromMemory(EX64Register::Rcx, EX64Register::Rax, FBridgeLayout::ChannelVerdict);
        Emitter.TestRegisterRegister(EX64Register::Rcx, EX64Register::Rcx);
        Emitter.JumpConditionalToLabel(EX64Condition::NotZero, LabelOverride);
    }

    Emitter.BindLabel(LabelContinue);
    Emitter.MoveRegisterImmediate(EX64Register::Rax, ChannelAddress);

    for (int32 Index = 0; Index < FBridgeLayout::IntegerArgumentCount; ++Index)
    {
        Emitter.LoadRegisterFromMemory(Abi.IntegerArgumentRegisters[Index], EX64Register::Rax, FBridgeLayout::ChannelIntegerArgument0 + Index * 8);
    }

    for (int32 Index = 0; Index < SavedXmmCount; ++Index)
        Emitter.LoadXmmFromMemory(static_cast<uint8>(Index), EX64Register::Rsp, StubSavedXmm0 + Index * 16);
    Emitter.AddRegisterImmediate(EX64Register::Rsp, StubFrameSize);
    Emitter.JumpAbsolute(TrampolineAddress);

    if (Mode == EHookDispatchMode::Blocking)
    {
        Emitter.BindLabel(LabelOverride);
        Emitter.MoveRegisterImmediate(EX64Register::R10, ChannelAddress);
        Emitter.LoadXmmQwordFromMemory(0, EX64Register::R10, FBridgeLayout::ChannelReturnValue);
        Emitter.LoadRegisterFromMemory(EX64Register::Rax, EX64Register::R10, FBridgeLayout::ChannelReturnValue);
        Emitter.AddRegisterImmediate(EX64Register::Rsp, StubFrameSize);
        Emitter.EmitReturn();
    }

    if (!Emitter.Finalize())
    {
        return false;
    }

    if (Emitter.GetSize() > FBridgeLayout::ReservedStubSize)
    {
        UE_LOG_ERROR("Bridge", "Hook stub exceeds the reserved slot size");
        return false;
    }

    return Memory->WriteRaw(StubAddress, Emitter.GetBytes().data(), Emitter.GetBytes().size());
}

bool FGameThreadBridge::InstallConstantHook(FRemoteAddress TargetFunction, uint64 ReturnValue)
{
    if (!IsInitialized() || TargetFunction == InvalidRemoteAddress)
    {
        return false;
    }

    const FRemoteAddress StubAddress = Arena->AllocateZeroed(FBridgeLayout::ReservedStubSize, 16);
    if (StubAddress == InvalidRemoteAddress)
    {
        return false;
    }

    FX64Emitter Emitter;
    Emitter.MoveRegisterImmediate(EX64Register::Rax, ReturnValue);
    Emitter.EmitReturn();

    if (!Emitter.Finalize() || !Memory->WriteRaw(StubAddress, Emitter.GetBytes().data(), Emitter.GetBytes().size()))
    {
        return false;
    }

    FRemoteDetour Detour;
    if (!Detour.Install(*Memory, *Arena, TargetFunction, StubAddress))
    {
        UE_LOG_ERROR("Bridge", "Failed to detour " + FStringConv::ToHex(TargetFunction) + " with a constant return");
        return false;
    }

    Memory->FlushInstructionCacheRange(StubAddress, Emitter.GetBytes().size());
    ConstantHooks.push_back(std::move(Detour));

    UE_LOG_DISPLAY("Bridge", "Installed constant return hook on " + FStringConv::ToHex(TargetFunction));
    return true;
}

int32 FGameThreadBridge::InstallHook(FRemoteAddress TargetFunction, EHookDispatchMode Mode, FHookHandler Handler)
{
    return InstallHookInternal(TargetFunction, Mode, std::move(Handler), false);
}

int32 FGameThreadBridge::InstallPointerHook(FRemoteAddress FunctionPointer, EHookDispatchMode Mode, FHookHandler Handler)
{
    return InstallHookInternal(FunctionPointer, Mode, std::move(Handler), true);
}

int32 FGameThreadBridge::InstallPaddedStubHook(FRemoteAddress TargetFunction, EHookDispatchMode Mode, FHookHandler Handler)
{
    return InstallHookInternal(TargetFunction, Mode, std::move(Handler), false, true);
}

int32 FGameThreadBridge::InstallHookInternal(FRemoteAddress TargetFunction, EHookDispatchMode Mode, FHookHandler Handler, bool bPointer, bool bPaddedStub)
{
    if (!IsInitialized() || TargetFunction == InvalidRemoteAddress)
    {
        return InvalidIndex;
    }

    int32 ChannelIndex = InvalidIndex;
    for (int32 Index = 0; Index < static_cast<int32>(Hooks.size()); ++Index)
    {
        if (!Hooks[static_cast<size_t>(Index)].bActive)
        {
            ChannelIndex = Index;
            break;
        }
    }

    if (ChannelIndex == InvalidIndex)
    {
        UE_LOG_ERROR("Bridge", "No free hook channels remain for " + FStringConv::ToHex(TargetFunction));
        return InvalidIndex;
    }

    const FRemoteAddress StubAddress = Arena->AllocateZeroed(FBridgeLayout::ReservedStubSize, 16);
    if (StubAddress == InvalidRemoteAddress)
    {
        return InvalidIndex;
    }

    FHookRegistration& Registration = Hooks[static_cast<size_t>(ChannelIndex)];

    if (!(bPointer ? Registration.Detour.PreparePointer(*Memory, TargetFunction) : bPaddedStub ?
        Registration.Detour.PreparePaddedStub(*Memory, *Arena, TargetFunction) : Registration.Detour.Prepare(*Memory, *Arena, TargetFunction)))
    {
        UE_LOG_ERROR("Bridge", "Failed to prepare a detour for " + FStringConv::ToHex(TargetFunction));
        return InvalidIndex;
    }

    if (!EmitHookStub(ChannelIndex, Mode, StubAddress, Registration.Detour.GetTrampolineAddress()))
    {
        UE_LOG_ERROR("Bridge", "Failed to emit or write hook stub at " + FStringConv::ToHex(StubAddress));
        return InvalidIndex;
    }

    Memory->FlushInstructionCacheRange(StubAddress, FBridgeLayout::ReservedStubSize);

    const FRemoteAddress ChannelAddress = GetChannelAddress(ChannelIndex);
    Memory->Write<uint64>(ChannelAddress + FBridgeLayout::ChannelRequestSequence, 0);
    Memory->Write<uint64>(ChannelAddress + FBridgeLayout::ChannelAckSequence, 0);
    Memory->Write<uint64>(ChannelAddress + FBridgeLayout::ChannelVerdict, 0);
    Memory->Write<uint64>(ChannelAddress + FBridgeLayout::ChannelEnabled, 1);

    if (!Registration.Detour.Activate(*Memory, StubAddress))
    {
        UE_LOG_ERROR("Bridge", "Failed to detour " + FStringConv::ToHex(TargetFunction));
        return InvalidIndex;
    }

    Registration.bActive = true;
    Registration.Mode = Mode;
    Registration.Handler = std::move(Handler);
    Registration.ChannelAddress = ChannelAddress;
    Registration.StubAddress = StubAddress;
    Registration.LastHandledSequence = 0;
    Registration.bPassThroughWhileServicing = false;
    Registration.bServiceAfterPassThrough = false;

    UE_LOG_DISPLAY("Bridge", "Installed hook channel " + std::to_string(ChannelIndex) + " on " + FStringConv::ToHex(TargetFunction));
    return ChannelIndex;
}

bool FGameThreadBridge::RemoveHook(int32 ChannelIndex)
{
    if (ChannelIndex < 0 || ChannelIndex >= static_cast<int32>(Hooks.size()))
    {
        return false;
    }

    FHookRegistration& Registration = Hooks[static_cast<size_t>(ChannelIndex)];
    if (!Registration.bActive)
    {
        return false;
    }

    Memory->Write<uint64>(Registration.ChannelAddress + FBridgeLayout::ChannelEnabled, 0);
    Registration.Detour.Uninstall(*Memory);

    Registration.bActive = false;
    Registration.Handler = nullptr;
    Registration.ChannelAddress = InvalidRemoteAddress;
    Registration.StubAddress = InvalidRemoteAddress;
    return true;
}

void FGameThreadBridge::RemoveAllHooks()
{
    for (int32 Index = 0; Index < static_cast<int32>(Hooks.size()); ++Index)
    {
        RemoveHook(Index);
    }

    for (FRemoteDetour& Detour : ConstantHooks)
    {
        Detour.Uninstall(*Memory);
    }

    ConstantHooks.clear();
}

bool FGameThreadBridge::RewriteHookArgument(int32 ChannelIndex, int32 ArgumentIndex, uint64 Value) const
{
    if (!IsInitialized() || ChannelIndex < 0 || ChannelIndex >= static_cast<int32>(Hooks.size()))
    {
        return false;
    }

    if (ArgumentIndex < 0 || ArgumentIndex >= FBridgeLayout::IntegerArgumentCount)
    {
        return false;
    }

    return Memory->Write<uint64>(GetChannelAddress(ChannelIndex) + FBridgeLayout::ChannelIntegerArgument0 + ArgumentIndex * 8, Value);
}

uint64 FGameThreadBridge::GetPumpSequence() const
{
    if (!IsInitialized())
    {
        return 0;
    }

    return Memory->Read<uint64>(ControlBlockAddress + FBridgeLayout::PumpSequence);
}

bool FGameThreadBridge::WaitForGameThreadPump(uint64 TimeoutMilliseconds)
{
    const uint64 StartSequence = GetPumpSequence();
    const uint64 Deadline = FPlatformMisc::GetTimeMilliseconds() + TimeoutMilliseconds;

    while (FPlatformMisc::GetTimeMilliseconds() < Deadline)
    {
        ServicePendingHooks();

        if (GetPumpSequence() != StartSequence)
        {
            return true;
        }

        FPlatformMisc::WaitForHooks();
    }

    return false;
}

void FGameThreadBridge::ServicePendingHooks()
{
    if (!IsInitialized() || bServicingHooks)
    {
        return;
    }

    bServicingHooks = true;

    size_t ChannelCount = 0;
    for (size_t Index = Hooks.size(); Index > 0; --Index)
        if (Hooks[Index - 1].bActive && Hooks[Index - 1].Handler) { ChannelCount = Index; break; }

    // One read of every channel in use instead of one per channel: 1.5 µs for 52 channels under Darling, against 98 µs.
    // The snapshot only says which channels may have a request; a candidate's sequence is read again on its own before
    // its arguments, so they are never older than the request they belong to.
    static_assert(FBridgeLayout::ChannelRequestSequence == 0 && FBridgeLayout::ChannelIntegerArgument0 == 0x10 &&
        FBridgeLayout::ChannelVerdict == FBridgeLayout::ChannelReturnValue + 8);
    alignas(8) uint8 Snapshot[static_cast<size_t>(FBridgeLayout::MaximumChannels) * FBridgeLayout::ChannelSize];
    const auto TakeSnapshot = [&] {
        return ChannelCount && Memory->ReadRaw(ChannelArrayAddress, Snapshot, ChannelCount * FBridgeLayout::ChannelSize);
    };
    bool bSnapshotValid = TakeSnapshot();

    for (size_t Index = 0; Index < ChannelCount; ++Index)
    {
        FHookRegistration& Registration = Hooks[Index];
        if (!Registration.bActive || !Registration.Handler)
        {
            continue;
        }

        if (bSnapshotValid)
        {
            uint64 SnapshotSequence;
            std::memcpy(&SnapshotSequence, Snapshot + Index * FBridgeLayout::ChannelSize + FBridgeLayout::ChannelRequestSequence, sizeof(SnapshotSequence));
            if (SnapshotSequence == Registration.LastHandledSequence) continue;
        }

        const uint64 RequestSequence = Memory->Read<uint64>(Registration.ChannelAddress + FBridgeLayout::ChannelRequestSequence);
        if (RequestSequence == Registration.LastHandledSequence)
        {
            continue;
        }

        // Integer arguments, float arguments, return value, verdict, enabled flag and stack pointer, in one read.
        constexpr int32 ArgumentBlockSize = FBridgeLayout::ChannelSize - FBridgeLayout::ChannelIntegerArgument0;
        alignas(8) uint8 Arguments[ArgumentBlockSize] = {};
        if (!Memory->ReadRaw(Registration.ChannelAddress + FBridgeLayout::ChannelIntegerArgument0, Arguments, sizeof(Arguments)))
            std::memset(Arguments, 0, sizeof(Arguments));
        const auto Field = [&Arguments](int32 ChannelOffset) {
            uint64 Value;
            std::memcpy(&Value, Arguments + (ChannelOffset - FBridgeLayout::ChannelIntegerArgument0), sizeof(Value));
            return Value;
        };

        FHookInvocation Invocation;
        Invocation.ChannelIndex = static_cast<int32>(Index);

        for (int32 ArgumentIndex = 0; ArgumentIndex < FBridgeLayout::IntegerArgumentCount; ++ArgumentIndex)
        {
            Invocation.IntegerArguments[ArgumentIndex] = Field(FBridgeLayout::ChannelIntegerArgument0 + ArgumentIndex * 8);
        }

        for (int32 ArgumentIndex = 0; ArgumentIndex < FBridgeLayout::FloatArgumentCount; ++ArgumentIndex)
            Invocation.FloatArgumentBits[ArgumentIndex] = Field(FBridgeLayout::ChannelFloatArgument1 + ArgumentIndex * 8);
        Invocation.StackPointer = Field(FBridgeLayout::ChannelStackPointer);

        Registration.LastHandledSequence = RequestSequence;

        // The game thread runs other code during a handler only for the handler's own remote calls: the pass-through hooks
        // are suspended at the first one (CallFunction). The net driver's tick hook enters every frame and usually calls
        // nothing; suspending and resuming some fifteen hooks around it took about 48 accesses each frame.
        ServicingRegistration = &Registration;
        bPassThroughSuspended = false;
        const FHookResponse Response = Registration.Handler(Invocation);
        if (bPassThroughSuspended) SuspendPassThroughHooks(&Registration, false);
        ServicingRegistration = nullptr;
        bPassThroughSuspended = false;

        if (Registration.Mode == EHookDispatchMode::Blocking)
        {
            // The stub reads the verdict and return value once it sees its acknowledgement: write those first.
            const uint64 Verdict[] = {Response.ReturnValue, Response.bSkipOriginal ? 1ull : 0ull};
            Memory->WriteRaw(Registration.ChannelAddress + FBridgeLayout::ChannelReturnValue, Verdict, sizeof(Verdict));
            Memory->Write<uint64>(Registration.ChannelAddress + FBridgeLayout::ChannelAckSequence, RequestSequence);
        }

        // The handler took time, and the game thread may have entered later channels since.
        bSnapshotValid = TakeSnapshot();
    }

    bServicingHooks = false;
}

bool FGameThreadBridge::SetPassThroughWhileServicing(int32 ChannelIndex, bool bPassThrough, bool bServiceAfterPassThrough)
{
    if (!IsInitialized() || ChannelIndex < 0 || ChannelIndex >= static_cast<int32>(Hooks.size()) || !Hooks[static_cast<size_t>(ChannelIndex)].bActive)
    {
        return false;
    }

    FHookRegistration& Registration = Hooks[static_cast<size_t>(ChannelIndex)];
    Registration.bPassThroughWhileServicing = bPassThrough;
    Registration.bServiceAfterPassThrough = bPassThrough && bServiceAfterPassThrough;
    // Installed from inside a handler that already made a remote call: start suspended until that handler returns. Before its
    // first call, the hook is suspended with the others then.
    if (bPassThrough && bServicingHooks && bPassThroughSuspended)
    {
        Memory->Write<uint64>(Registration.ChannelAddress + FBridgeLayout::ChannelEnabled, 0);
    }
    return true;
}

void FGameThreadBridge::SuspendPassThroughForCall()
{
    if (!ServicingRegistration || bPassThroughSuspended) return;
    bPassThroughSuspended = true;
    SuspendPassThroughHooks(ServicingRegistration, true);
}

void FGameThreadBridge::SuspendPassThroughHooks(const FHookRegistration* Serviced, bool bSuspend)
{
    for (FHookRegistration& Other : Hooks)
    {
        // The serviced stub re-reads its enabled flag while it waits for the verdict.
        if (!Other.bActive || !Other.bPassThroughWhileServicing || &Other == Serviced)
        {
            continue;
        }

        // Most native calls have returned and may reference expired stack data.
        // Opted-in void notifications use only captured register values and
        // still need their external implementation after the parent returns.
        if (!bSuspend && !Other.bServiceAfterPassThrough)
        {
            Other.LastHandledSequence = Memory->Read<uint64>(Other.ChannelAddress + FBridgeLayout::ChannelRequestSequence);
        }
        Memory->Write<uint64>(Other.ChannelAddress + FBridgeLayout::ChannelEnabled, bSuspend ? 0 : 1);
    }
}

bool FGameThreadBridge::BeginGameThreadHold(uint64 TimeoutMilliseconds)
{
    if (!IsInitialized())
    {
        return false;
    }

    if (HoldDepth > 0)
    {
        ++HoldDepth;
        return true;
    }

    const bool bGameThreadDrivingPump = WaitForGameThreadPump(TimeoutMilliseconds);

    Memory->Write<uint64>(ControlBlockAddress + FBridgeLayout::PumpHoldRequest, 1);
    HoldDepth = 1;

    return bGameThreadDrivingPump;
}

FGameThreadHoldScope::FGameThreadHoldScope(FGameThreadBridge& InBridge, uint64 TimeoutMilliseconds)
    : Bridge(InBridge)
{
    bHeld = Bridge.BeginGameThreadHold(TimeoutMilliseconds);
}

FGameThreadHoldScope::~FGameThreadHoldScope()
{
    Bridge.EndGameThreadHold();
}

bool FGameThreadHoldScope::IsHeld() const
{
    return bHeld;
}

void FGameThreadBridge::EndGameThreadHold()
{
    if (!IsInitialized() || HoldDepth == 0)
    {
        return;
    }

    --HoldDepth;

    if (HoldDepth == 0)
    {
        Memory->Write<uint64>(ControlBlockAddress + FBridgeLayout::PumpHoldRequest, 0);
    }
}

uint64 FGameThreadBridge::CallFunction(FRemoteAddress Function, const std::vector<uint64>& Arguments, uint64 TimeoutMilliseconds)
{
    struct FCallScope {
        uint32& Depth;
        explicit FCallScope(uint32& InDepth) : Depth(InDepth) { ++Depth; }
        ~FCallScope() { --Depth; }
    } Scope(ActiveCallDepth);
    // Time every call, including its argument writes, for slow-tick reports.
    struct FCallTimer {
        FRemoteAddress Target, Function;
        uint64 Start = FRemoteTraffic::NowMicroseconds();
        uint64 Polls = 0, LastPoll = Start, PollGap = 0;
        void Poll()
        {
            const uint64 Now = FRemoteTraffic::NowMicroseconds();
            ++Polls; PollGap = std::max(PollGap, Now - LastPoll); LastPoll = Now;
        }
        ~FCallTimer()
        {
            auto& Traffic = FRemoteTraffic::Get();
            const uint64 Spent = FRemoteTraffic::NowMicroseconds() - Start;
            ++Traffic.Calls; Traffic.CallMicroseconds += Spent;
            if (Spent < Traffic.SlowestCallMicroseconds) return;
            Traffic.SlowestCallMicroseconds = Spent; Traffic.SlowestCallTarget = Target; Traffic.SlowestCallFunction = Function;
            Traffic.SlowestCallPolls = Polls; Traffic.SlowestCallPollGap = PollGap;
        }
    } Timer{Function, std::exchange(FRemoteTraffic::Get().NextCallFunction, InvalidRemoteAddress)};
    bLastCallSuccessful = false;
    if (!IsInitialized() || Function == InvalidRemoteAddress)
    {
        return 0;
    }

    if (Arguments.size() > static_cast<size_t>(FBridgeLayout::MaximumCommandArguments))
    {
        UE_LOG_ERROR("Bridge", "Remote call exceeds the supported argument count");
        return 0;
    }

    // The game thread may run hooked code for this call: the running handler's pass-through hooks must run natively.
    SuspendPassThroughForCall();

    // The target and its eight arguments are adjacent: one write instead of nine. The doorbell still goes last.
    static_assert(FBridgeLayout::CommandArgument0 == FBridgeLayout::CommandTarget + 8);
    uint64 Command[1 + FBridgeLayout::MaximumCommandArguments] = {Function};
    for (size_t Index = 0; Index < Arguments.size(); ++Index) Command[1 + Index] = Arguments[Index];
    if (!Memory->WriteRaw(ControlBlockAddress + FBridgeLayout::CommandTarget, Command, sizeof(Command))) return 0;

    // Nested handler calls finish before the command that entered the hook.
    // Match this command's identity rather than accepting any completion.
    const uint64 CommandSequence = ++NextCommandSequence;
    if (!Memory->Write<uint64>(ControlBlockAddress + FBridgeLayout::CommandSequence, CommandSequence) ||
        !Memory->Write<uint64>(ControlBlockAddress + FBridgeLayout::CommandDoorbell, 1)) return 0;

    const uint64 Deadline = FPlatformMisc::GetTimeMilliseconds() + TimeoutMilliseconds;

    while (FPlatformMisc::GetTimeMilliseconds() < Deadline)
    {
        uint64 Completion = 0;
        Timer.Poll();
        if (!Memory->ReadRaw(ControlBlockAddress + FBridgeLayout::CommandCompletion, &Completion, sizeof(Completion))) {
            UE_LOG_ERROR("Bridge", "Client became inaccessible during remote call to " + FStringConv::ToHex(Function));
            return 0;
        }
        if (Completion == CommandSequence)
        {
            uint64 Result = 0;
            bLastCallSuccessful = Memory->ReadRaw(ControlBlockAddress + FBridgeLayout::CommandResult, &Result, sizeof(Result));
            return Result;
        }

        ServicePendingHooks();
        FPlatformMisc::YieldThread();
    }

    Memory->Write<uint64>(ControlBlockAddress + FBridgeLayout::CommandDoorbell, 0);
    UE_LOG_ERROR("Bridge", "Remote call to " + FStringConv::ToHex(Function) + " timed out");
    return 0;
}

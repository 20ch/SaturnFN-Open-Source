#include "Runtime/RemoteProcess/Public/RemoteDetour.h"
#include "Runtime/RemoteProcess/Public/InstructionDecoder.h"
#include "Runtime/RemoteProcess/Public/X64Emitter.h"

#include <cstring>

namespace
{
    constexpr size_t RelativeJumpSize = 5;
    constexpr size_t MaximumPrologueSize = 32;
    constexpr uint32 PatchSuspendAttempts = 64;
}

bool FRemoteDetour::RelocatePrologue(std::vector<uint8>& PrologueBytes, FRemoteAddress OriginalAddress, FRemoteAddress RelocatedAddress)
{
    size_t Cursor = 0;

    while (Cursor < PrologueBytes.size())
    {
        const FDecodedInstruction Instruction = FInstructionDecoder::Decode(PrologueBytes.data() + Cursor, PrologueBytes.size() - Cursor);
        if (!Instruction.bValid)
        {
            return false;
        }

        if (Instruction.bHasRelativeBranch)
        {
            if (Instruction.RelativeOperandSize != sizeof(int32))
            {
                return false;
            }

            int32 Displacement = 0;
            std::memcpy(&Displacement, PrologueBytes.data() + Cursor + Instruction.RelativeOperandOffset, sizeof(Displacement));

            const FRemoteAddress BranchTarget = OriginalAddress + Cursor + Instruction.Length + static_cast<int64>(Displacement);
            const int64 NewDisplacement = static_cast<int64>(BranchTarget) - static_cast<int64>(RelocatedAddress + Cursor + Instruction.Length);

            if (NewDisplacement < INT32_MIN || NewDisplacement > INT32_MAX)
            {
                return false;
            }

            const int32 NarrowedDisplacement = static_cast<int32>(NewDisplacement);
            std::memcpy(PrologueBytes.data() + Cursor + Instruction.RelativeOperandOffset, &NarrowedDisplacement, sizeof(NarrowedDisplacement));
        }

        if (Instruction.bHasRipRelativeOperand)
        {
            int32 Displacement = 0;
            std::memcpy(&Displacement, PrologueBytes.data() + Cursor + Instruction.RipDisplacementOffset, sizeof(Displacement));

            const FRemoteAddress OperandTarget = OriginalAddress + Cursor + Instruction.Length + static_cast<int64>(Displacement);
            const int64 NewDisplacement = static_cast<int64>(OperandTarget) - static_cast<int64>(RelocatedAddress + Cursor + Instruction.Length);

            if (NewDisplacement < INT32_MIN || NewDisplacement > INT32_MAX)
            {
                return false;
            }

            const int32 NarrowedDisplacement = static_cast<int32>(NewDisplacement);
            std::memcpy(PrologueBytes.data() + Cursor + Instruction.RipDisplacementOffset, &NarrowedDisplacement, sizeof(NarrowedDisplacement));
        }

        Cursor += Instruction.Length;
    }

    return true;
}

bool FRemoteDetour::Prepare(const FRemoteMemory& Memory, FRemoteAllocation& Arena, FRemoteAddress TargetFunction)
{
    if (IsInstalled() || IsPrepared() || TargetFunction == InvalidRemoteAddress)
    {
        return false;
    }

    if (!Arena.IsWithinBranchRange(TargetFunction))
    {
        UE_LOG_ERROR("RemoteDetour", "Code arena is not within branch range of " + FStringConv::ToHex(TargetFunction));
        return false;
    }
    bPointerEntry = false;
    bAbsoluteEntry = false;

    std::vector<uint8> Prologue(MaximumPrologueSize);
    if (!Memory.ReadRaw(TargetFunction, Prologue.data(), Prologue.size()))
    {
        UE_LOG_ERROR("RemoteDetour", "Failed to read prologue at " + FStringConv::ToHex(TargetFunction));
        return false;
    }

    const uint32 PrologueLength = FInstructionDecoder::MeasurePrologue(Prologue.data(), Prologue.size(), static_cast<uint32>(RelativeJumpSize));
    if (PrologueLength == 0)
    {
        UE_LOG_ERROR("RemoteDetour", "Unable to measure a safe prologue at " + FStringConv::ToHex(TargetFunction));
        return false;
    }

    Prologue.resize(PrologueLength);

    const size_t TrampolineSize = PrologueLength + FX64Emitter::GetAbsoluteJumpSize();
    const FRemoteAddress Trampoline = Arena.Allocate(TrampolineSize, 16);
    if (Trampoline == InvalidRemoteAddress)
    {
        return false;
    }

    std::vector<uint8> RelocatedPrologue = Prologue;
    if (!RelocatePrologue(RelocatedPrologue, TargetFunction, Trampoline))
    {
        UE_LOG_ERROR("RemoteDetour", "Prologue at " + FStringConv::ToHex(TargetFunction) + " cannot be relocated");
        return false;
    }

    std::vector<uint8> TrampolineBytes = RelocatedPrologue;
    FX64Emitter::WriteAbsoluteJump(TrampolineBytes, TargetFunction + PrologueLength);

    if (!Memory.WriteRaw(Trampoline, TrampolineBytes.data(), TrampolineBytes.size()))
    {
        UE_LOG_ERROR("RemoteDetour", "Failed to write trampoline for " + FStringConv::ToHex(TargetFunction));
        return false;
    }

    Memory.FlushInstructionCacheRange(Trampoline, TrampolineBytes.size());

    TrampolineAddress = Trampoline;
    PreparedTarget = TargetFunction;
    PreparedPrologueLength = PrologueLength;
    OriginalBytes = std::move(Prologue);

    return true;
}

bool FRemoteDetour::PreparePointer(const FRemoteMemory& Memory, FRemoteAddress FunctionPointer)
{
    if (IsInstalled() || IsPrepared() || !FunctionPointer || (FunctionPointer & 7)) return false;
    const auto Original = Memory.ReadPointer(FunctionPointer);
    if (!Original || !Memory.IsExecutable(Original)) return false;
    OriginalBytes.resize(sizeof(Original));
    if (!Memory.ReadRaw(FunctionPointer, OriginalBytes.data(), OriginalBytes.size())) return false;
    TrampolineAddress = Original;
    PreparedTarget = FunctionPointer;
    PreparedPrologueLength = sizeof(Original);
    bPointerEntry = true;
    bAbsoluteEntry = false;
    return true;
}

bool FRemoteDetour::PreparePaddedStub(const FRemoteMemory& Memory, FRemoteAllocation& Arena, FRemoteAddress TargetFunction)
{
    // A complete empty body and its alignment padding: an absolute jump fits
    // without touching the next function, even with an arena outside +/-2 GB.
    static constexpr uint8 Expected[] = {0x55, 0x48, 0x89, 0xe5, 0x5d, 0xc3, 0x66, 0x2e, 0x0f, 0x1f, 0x84, 0, 0, 0, 0, 0};
    static constexpr uint8 ExpectedNull[] = {0x55, 0x48, 0x89, 0xe5, 0x31, 0xc0, 0x5d, 0xc3, 0x0f, 0x1f, 0x84, 0, 0, 0, 0, 0};
    uint8 Actual[sizeof(Expected)] = {};
    if (IsInstalled() || IsPrepared() || !TargetFunction || !Memory.ReadRaw(TargetFunction, Actual, sizeof(Actual)) ||
        (std::memcmp(Actual, Expected, sizeof(Expected)) != 0 && std::memcmp(Actual, ExpectedNull, sizeof(ExpectedNull)) != 0)) return false;
    const FRemoteAddress Trampoline = Arena.Allocate(sizeof(Expected), 16);
    if (!Trampoline || !Memory.WriteRaw(Trampoline, Actual, sizeof(Actual))) return false;
    Memory.FlushInstructionCacheRange(Trampoline, sizeof(Expected));
    OriginalBytes.assign(std::begin(Actual), std::end(Actual));
    PreparedTarget = TargetFunction;
    PreparedPrologueLength = sizeof(Expected);
    TrampolineAddress = Trampoline;
    bPointerEntry = false;
    bAbsoluteEntry = true;
    return true;
}

bool FRemoteDetour::Activate(const FRemoteMemory& Memory, FRemoteAddress DetourFunction)
{
    if (IsInstalled() || !IsPrepared() || DetourFunction == InvalidRemoteAddress)
    {
        return false;
    }

    std::vector<uint8> PatchBytes(PreparedPrologueLength, 0x90);
    const int64 Displacement = static_cast<int64>(DetourFunction) - static_cast<int64>(PreparedTarget + RelativeJumpSize);

    if (!bPointerEntry && !bAbsoluteEntry && (Displacement < INT32_MIN || Displacement > INT32_MAX))
    {
        UE_LOG_ERROR("RemoteDetour", "Detour target is out of relative branch range for " + FStringConv::ToHex(PreparedTarget));
        return false;
    }

    if (bPointerEntry)
        std::memcpy(PatchBytes.data(), &DetourFunction, sizeof(DetourFunction));
    else if (bAbsoluteEntry) {
        std::vector<uint8> Jump;
        FX64Emitter::WriteAbsoluteJump(Jump, DetourFunction);
        std::copy(Jump.begin(), Jump.end(), PatchBytes.begin());
    } else FX64Emitter::WriteRelativeJump(PatchBytes.data(), static_cast<int32>(Displacement));

    FProcessAttachment* const Process = const_cast<FProcessAttachment*>(Memory.GetProcess());
    const bool bSuspended = Process != nullptr && Process->SuspendOtherThreads(PreparedTarget, PreparedPrologueLength, PatchSuspendAttempts);

    bool bPatched = false;
    if (bSuspended || bPointerEntry || PatchBytes.size() <= 2)
    {
        bPatched = Memory.WriteRaw(PreparedTarget, PatchBytes.data(), PatchBytes.size());
    }
    else
    {
        // Threads could not be suspended (Darling): park any thread entering the
        // prologue on a 2-byte self-jump while the rest of the jump is written,
        // then publish its first two bytes in one store.
        const uint8 SelfJump[2] = {0xeb, 0xfe};
        bPatched = Memory.WriteRaw(PreparedTarget, SelfJump, sizeof(SelfJump));
        Memory.FlushInstructionCacheRange(PreparedTarget, sizeof(SelfJump));
        bPatched = bPatched && Memory.WriteRaw(PreparedTarget + 2, PatchBytes.data() + 2, PatchBytes.size() - 2);
        Memory.FlushInstructionCacheRange(PreparedTarget + 2, PatchBytes.size() - 2);
        bPatched = bPatched && Memory.WriteRaw(PreparedTarget, PatchBytes.data(), 2);
    }
    Memory.FlushInstructionCacheRange(PreparedTarget, PatchBytes.size());

    if (bSuspended)
    {
        Process->ResumeSuspendedThreads();
    }

    if (!bPatched)
    {
        UE_LOG_ERROR("RemoteDetour", "Failed to patch entry point at " + FStringConv::ToHex(PreparedTarget));
        return false;
    }

    TargetAddress = PreparedTarget;
    PreparedTarget = InvalidRemoteAddress;
    PreparedPrologueLength = 0;

    UE_LOG_VERBOSE("RemoteDetour", "Hooked " + FStringConv::ToHex(TargetAddress) + " with trampoline at " + FStringConv::ToHex(TrampolineAddress));
    return true;
}

bool FRemoteDetour::Install(const FRemoteMemory& Memory, FRemoteAllocation& Arena, FRemoteAddress TargetFunction, FRemoteAddress DetourFunction)
{
    return Prepare(Memory, Arena, TargetFunction) && Activate(Memory, DetourFunction);
}

bool FRemoteDetour::Uninstall(const FRemoteMemory& Memory)
{
    if (!IsInstalled())
    {
        return false;
    }

    // The reverse of Activate. A pointer entry is one aligned 8-byte store; code is only rewritten whole while the game's
    // other threads are suspended. Without suspension (Darling), a thread could run a half-restored prologue: the host's
    // exit corrupted the engine tick's registers (a null engine) through AActor::GetNetMode, hot on every thread. Park any
    // thread reaching the entry on a 2-byte self-jump, restore the tail, then publish the original first two bytes.
    FProcessAttachment* const Process = const_cast<FProcessAttachment*>(Memory.GetProcess());
    const bool bCode = !bPointerEntry && OriginalBytes.size() > 2;
    const bool bSuspended = bCode && Process != nullptr && Process->SuspendOtherThreads(TargetAddress, OriginalBytes.size(), PatchSuspendAttempts);
    bool bRestored = false;
    if (!bCode || bSuspended)
    {
        bRestored = Memory.WriteRaw(TargetAddress, OriginalBytes.data(), OriginalBytes.size());
    }
    else
    {
        const uint8 SelfJump[2] = {0xeb, 0xfe};
        bRestored = Memory.WriteRaw(TargetAddress, SelfJump, sizeof(SelfJump));
        Memory.FlushInstructionCacheRange(TargetAddress, sizeof(SelfJump));
        bRestored = bRestored && Memory.WriteRaw(TargetAddress + 2, OriginalBytes.data() + 2, OriginalBytes.size() - 2);
        Memory.FlushInstructionCacheRange(TargetAddress + 2, OriginalBytes.size() - 2);
        bRestored = bRestored && Memory.WriteRaw(TargetAddress, OriginalBytes.data(), 2);
    }
    Memory.FlushInstructionCacheRange(TargetAddress, OriginalBytes.size());
    if (bSuspended)
    {
        Process->ResumeSuspendedThreads();
    }

    TargetAddress = InvalidRemoteAddress;
    TrampolineAddress = InvalidRemoteAddress;
    PreparedTarget = InvalidRemoteAddress;
    PreparedPrologueLength = 0;
    OriginalBytes.clear();

    return bRestored;
}

bool FRemoteDetour::IsPrepared() const
{
    return PreparedTarget != InvalidRemoteAddress;
}

bool FRemoteDetour::IsInstalled() const
{
    return TargetAddress != InvalidRemoteAddress;
}

FRemoteAddress FRemoteDetour::GetTargetAddress() const
{
    return TargetAddress;
}

FRemoteAddress FRemoteDetour::GetTrampolineAddress() const
{
    return TrampolineAddress;
}

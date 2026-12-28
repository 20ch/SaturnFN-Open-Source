#include "Runtime/RemoteProcess/Public/X64Emitter.h"

void FX64Emitter::EmitObjectVTableCollector(const FX64AbiLayout& Abi)
{
    const auto Loop = CreateLabel(), Store = CreateLabel(), Done = CreateLabel();
    MoveRegisterRegister(EX64Register::R10, Abi.IntegerArgumentRegisters[0]);
    MoveRegisterRegister(EX64Register::R11, Abi.IntegerArgumentRegisters[1]);
    TestRegisterRegister(EX64Register::R10, EX64Register::R10);
    JumpConditionalToLabel(EX64Condition::Zero, Done);
    TestRegisterRegister(EX64Register::R11, EX64Register::R11);
    JumpConditionalToLabel(EX64Condition::Zero, Done);
    BindLabel(Loop);
    LoadRegisterFromMemory(EX64Register::Rax, EX64Register::R10, 0);
    TestRegisterRegister(EX64Register::Rax, EX64Register::Rax);
    JumpConditionalToLabel(EX64Condition::Zero, Store);
    LoadRegisterFromMemory(EX64Register::Rax, EX64Register::Rax, 0);
    BindLabel(Store);
    StoreRegisterToMemory(EX64Register::R10, 0, EX64Register::Rax);
    AddRegisterImmediate(EX64Register::R10, 8);
    SubRegisterImmediate(EX64Register::R11, 1);
    JumpConditionalToLabel(EX64Condition::NotZero, Loop);
    BindLabel(Done);
    EmitReturn();
}

#include <cstring>

namespace
{
    constexpr size_t InvalidLabelOffset = static_cast<size_t>(-1);

    uint8 RegisterIndex(EX64Register Register)
    {
        return static_cast<uint8>(ToUnderlying(Register) & 0x7);
    }

    bool RegisterNeedsExtension(EX64Register Register)
    {
        return ToUnderlying(Register) >= 8;
    }
}

FX64AbiLayout FX64AbiLayout::GetMicrosoftX64()
{
    FX64AbiLayout Layout;
    Layout.Convention = EX64CallingConvention::MicrosoftX64;
    Layout.IntegerArgumentRegisters[0] = EX64Register::Rcx;
    Layout.IntegerArgumentRegisters[1] = EX64Register::Rdx;
    Layout.IntegerArgumentRegisters[2] = EX64Register::R8;
    Layout.IntegerArgumentRegisters[3] = EX64Register::R9;
    Layout.IntegerArgumentRegisters[4] = EX64Register::Rax;
    Layout.IntegerArgumentRegisters[5] = EX64Register::Rax;
    Layout.IntegerArgumentCount = 4;
    Layout.ShadowSpaceBytes = 32;
    return Layout;
}

FX64AbiLayout FX64AbiLayout::GetSystemV()
{
    FX64AbiLayout Layout;
    Layout.Convention = EX64CallingConvention::SystemV;
    Layout.IntegerArgumentRegisters[0] = EX64Register::Rdi;
    Layout.IntegerArgumentRegisters[1] = EX64Register::Rsi;
    Layout.IntegerArgumentRegisters[2] = EX64Register::Rdx;
    Layout.IntegerArgumentRegisters[3] = EX64Register::Rcx;
    Layout.IntegerArgumentRegisters[4] = EX64Register::R8;
    Layout.IntegerArgumentRegisters[5] = EX64Register::R9;
    Layout.IntegerArgumentCount = 6;
    Layout.ShadowSpaceBytes = 0;
    return Layout;
}

FX64AbiLayout FX64AbiLayout::GetHostAbi()
{
#if FORT_PLATFORM_WINDOWS
    return GetMicrosoftX64();
#else
    return GetSystemV();
#endif
}

void FX64Emitter::Reset()
{
    Bytes.clear();
    Labels.clear();
    Fixups.clear();
}

size_t FX64Emitter::GetSize() const
{
    return Bytes.size();
}

const std::vector<uint8>& FX64Emitter::GetBytes() const
{
    return Bytes;
}

FX64Emitter::FLabelId FX64Emitter::CreateLabel()
{
    Labels.push_back(InvalidLabelOffset);
    return Labels.size() - 1;
}

void FX64Emitter::BindLabel(FLabelId Label)
{
    Labels[Label] = Bytes.size();
}

void FX64Emitter::EmitBytes(std::initializer_list<uint8> InBytes)
{
    Bytes.insert(Bytes.end(), InBytes.begin(), InBytes.end());
}

void FX64Emitter::EmitRaw(const uint8* InBytes, size_t Count)
{
    Bytes.insert(Bytes.end(), InBytes, InBytes + Count);
}

void FX64Emitter::EmitU8(uint8 Value)
{
    Bytes.push_back(Value);
}

void FX64Emitter::EmitU32(uint32 Value)
{
    for (int Shift = 0; Shift < 32; Shift += 8)
    {
        Bytes.push_back(static_cast<uint8>((Value >> Shift) & 0xFF));
    }
}

void FX64Emitter::EmitU64(uint64 Value)
{
    for (int Shift = 0; Shift < 64; Shift += 8)
    {
        Bytes.push_back(static_cast<uint8>((Value >> Shift) & 0xFF));
    }
}

void FX64Emitter::PushRegister(EX64Register Register)
{
    if (RegisterNeedsExtension(Register))
    {
        EmitU8(0x41);
    }

    EmitU8(static_cast<uint8>(0x50 + RegisterIndex(Register)));
}

void FX64Emitter::PopRegister(EX64Register Register)
{
    if (RegisterNeedsExtension(Register))
    {
        EmitU8(0x41);
    }

    EmitU8(static_cast<uint8>(0x58 + RegisterIndex(Register)));
}

void FX64Emitter::MoveRegisterImmediate(EX64Register Destination, uint64 Value)
{
    EmitU8(static_cast<uint8>(0x48 | (RegisterNeedsExtension(Destination) ? 0x1 : 0x0)));
    EmitU8(static_cast<uint8>(0xB8 + RegisterIndex(Destination)));
    EmitU64(Value);
}

void FX64Emitter::MoveRegisterRegister(EX64Register Destination, EX64Register Source)
{
    uint8 Rex = 0x48;
    if (RegisterNeedsExtension(Source))
    {
        Rex |= 0x4;
    }

    if (RegisterNeedsExtension(Destination))
    {
        Rex |= 0x1;
    }

    EmitU8(Rex);
    EmitU8(0x89);
    EmitU8(static_cast<uint8>(0xC0 | (RegisterIndex(Source) << 3) | RegisterIndex(Destination)));
}

void FX64Emitter::EmitRexForRegisterMemory(EX64Register Register, EX64Register Base)
{
    uint8 Rex = 0x48;
    if (RegisterNeedsExtension(Register))
    {
        Rex |= 0x4;
    }

    if (RegisterNeedsExtension(Base))
    {
        Rex |= 0x1;
    }

    EmitU8(Rex);
}

void FX64Emitter::EmitModRmWithDisplacement(EX64Register Register, EX64Register Base, int32 Displacement)
{
    const uint8 BaseIndex = RegisterIndex(Base);
    const uint8 RegisterField = static_cast<uint8>(RegisterIndex(Register) << 3);

    uint8 Mode = 0x80;
    if (Displacement == 0 && BaseIndex != 0x5)
    {
        Mode = 0x00;
    }
    else if (Displacement >= -128 && Displacement <= 127)
    {
        Mode = 0x40;
    }

    EmitU8(static_cast<uint8>(Mode | RegisterField | BaseIndex));

    if (BaseIndex == 0x4)
    {
        EmitU8(0x24);
    }

    if (Mode == 0x40)
    {
        EmitU8(static_cast<uint8>(static_cast<int8>(Displacement)));
    }
    else if (Mode == 0x80)
    {
        EmitU32(static_cast<uint32>(Displacement));
    }
}

void FX64Emitter::LoadRegisterFromMemory(EX64Register Destination, EX64Register Base, int32 Displacement)
{
    EmitRexForRegisterMemory(Destination, Base);
    EmitU8(0x8B);
    EmitModRmWithDisplacement(Destination, Base, Displacement);
}

void FX64Emitter::StoreRegisterToMemory(EX64Register Base, int32 Displacement, EX64Register Source)
{
    EmitRexForRegisterMemory(Source, Base);
    EmitU8(0x89);
    EmitModRmWithDisplacement(Source, Base, Displacement);
}

void FX64Emitter::StoreImmediateToMemory(EX64Register Base, int32 Displacement, uint32 Value)
{
    EmitRexForRegisterMemory(EX64Register::Rax, Base);
    EmitU8(0xC7);
    EmitModRmWithDisplacement(EX64Register::Rax, Base, Displacement);
    EmitU32(Value);
}

void FX64Emitter::AddRegisterImmediate(EX64Register Destination, int32 Value)
{
    EmitU8(static_cast<uint8>(0x48 | (RegisterNeedsExtension(Destination) ? 0x1 : 0x0)));
    EmitU8(0x81);
    EmitU8(static_cast<uint8>(0xC0 | RegisterIndex(Destination)));
    EmitU32(static_cast<uint32>(Value));
}

void FX64Emitter::SubRegisterImmediate(EX64Register Destination, int32 Value)
{
    EmitU8(static_cast<uint8>(0x48 | (RegisterNeedsExtension(Destination) ? 0x1 : 0x0)));
    EmitU8(0x81);
    EmitU8(static_cast<uint8>(0xE8 | RegisterIndex(Destination)));
    EmitU32(static_cast<uint32>(Value));
}

void FX64Emitter::CompareMemoryImmediate(EX64Register Base, int32 Displacement, uint32 Value)
{
    EmitRexForRegisterMemory(EX64Register::Rax, Base);
    EmitU8(0x81);
    EmitModRmWithDisplacement(EX64Register::Rdi, Base, Displacement);
    EmitU32(Value);
}

void FX64Emitter::TestRegisterRegister(EX64Register Left, EX64Register Right)
{
    uint8 Rex = 0x48;
    if (RegisterNeedsExtension(Right))
    {
        Rex |= 0x4;
    }

    if (RegisterNeedsExtension(Left))
    {
        Rex |= 0x1;
    }

    EmitU8(Rex);
    EmitU8(0x85);
    EmitU8(static_cast<uint8>(0xC0 | (RegisterIndex(Right) << 3) | RegisterIndex(Left)));
}

void FX64Emitter::CompareRegisterRegister(EX64Register Left, EX64Register Right)
{
    uint8 Rex = 0x48;
    if (RegisterNeedsExtension(Right))
    {
        Rex |= 0x4;
    }

    if (RegisterNeedsExtension(Left))
    {
        Rex |= 0x1;
    }

    EmitU8(Rex);
    EmitU8(0x39);
    EmitU8(static_cast<uint8>(0xC0 | (RegisterIndex(Right) << 3) | RegisterIndex(Left)));
}

void FX64Emitter::SaveXmmToMemory(uint8 XmmIndex, EX64Register Base, int32 Displacement)
{
    const uint8 Rex = 0x40 | (XmmIndex >= 8 ? 0x4 : 0) | (RegisterNeedsExtension(Base) ? 0x1 : 0);
    if (Rex != 0x40) EmitU8(Rex);
    EmitBytes({ 0x0F, 0x11 });
    EmitModRmWithDisplacement(static_cast<EX64Register>(XmmIndex), Base, Displacement);
}

void FX64Emitter::LoadXmmFromMemory(uint8 XmmIndex, EX64Register Base, int32 Displacement)
{
    const uint8 Rex = 0x40 | (XmmIndex >= 8 ? 0x4 : 0) | (RegisterNeedsExtension(Base) ? 0x1 : 0);
    if (Rex != 0x40) EmitU8(Rex);
    EmitBytes({ 0x0F, 0x10 });
    EmitModRmWithDisplacement(static_cast<EX64Register>(XmmIndex), Base, Displacement);
}

void FX64Emitter::LoadXmmQwordFromMemory(uint8 XmmIndex, EX64Register Base, int32 Displacement)
{
    EmitU8(0xF3);
    const uint8 Rex = 0x40 | (XmmIndex >= 8 ? 0x4 : 0) | (RegisterNeedsExtension(Base) ? 0x1 : 0);
    if (Rex != 0x40) EmitU8(Rex);
    EmitBytes({ 0x0F, 0x7E });
    EmitModRmWithDisplacement(static_cast<EX64Register>(XmmIndex), Base, Displacement);
}

void FX64Emitter::StoreXmmQwordToMemory(EX64Register Base, int32 Displacement, uint8 XmmIndex)
{
    EmitU8(0x66);
    const uint8 Rex = 0x40 | (XmmIndex >= 8 ? 0x4 : 0) | (RegisterNeedsExtension(Base) ? 0x1 : 0);
    if (Rex != 0x40) EmitU8(Rex);
    EmitBytes({ 0x0F, 0xD6 });
    EmitModRmWithDisplacement(static_cast<EX64Register>(XmmIndex), Base, Displacement);
}

void FX64Emitter::XorRegisterRegister(EX64Register Destination, EX64Register Source)
{
    uint8 Rex = 0x48;
    if (RegisterNeedsExtension(Source))
    {
        Rex |= 0x4;
    }

    if (RegisterNeedsExtension(Destination))
    {
        Rex |= 0x1;
    }

    EmitU8(Rex);
    EmitU8(0x31);
    EmitU8(static_cast<uint8>(0xC0 | (RegisterIndex(Source) << 3) | RegisterIndex(Destination)));
}

void FX64Emitter::IncrementMemory(EX64Register Base, int32 Displacement)
{
    EmitRexForRegisterMemory(EX64Register::Rax, Base);
    EmitU8(0xFF);
    EmitModRmWithDisplacement(EX64Register::Rax, Base, Displacement);
}

void FX64Emitter::CallRegister(EX64Register Register)
{
    if (RegisterNeedsExtension(Register))
    {
        EmitU8(0x41);
    }

    EmitU8(0xFF);
    EmitU8(static_cast<uint8>(0xD0 | RegisterIndex(Register)));
}

void FX64Emitter::JumpToLabel(FLabelId Label)
{
    EmitU8(0xE9);

    FLabelFixup Fixup;
    Fixup.Label = Label;
    Fixup.PatchOffset = Bytes.size();
    Fixup.InstructionEnd = Bytes.size() + sizeof(int32);

    EmitU32(0);
    Fixups.push_back(Fixup);
}

void FX64Emitter::JumpConditionalToLabel(EX64Condition Condition, FLabelId Label)
{
    EmitU8(0x0F);
    EmitU8(ToUnderlying(Condition));

    FLabelFixup Fixup;
    Fixup.Label = Label;
    Fixup.PatchOffset = Bytes.size();
    Fixup.InstructionEnd = Bytes.size() + sizeof(int32);

    EmitU32(0);
    Fixups.push_back(Fixup);
}

void FX64Emitter::JumpAbsolute(uint64 TargetAddress)
{
    EmitBytes({ 0xFF, 0x25, 0x00, 0x00, 0x00, 0x00 });
    EmitU64(TargetAddress);
}

void FX64Emitter::EmitPause()
{
    EmitBytes({ 0xF3, 0x90 });
}

void FX64Emitter::EmitReturn()
{
    EmitU8(0xC3);
}

void FX64Emitter::EmitBreakpoint()
{
    EmitU8(0xCC);
}

bool FX64Emitter::Finalize()
{
    for (const FLabelFixup& Fixup : Fixups)
    {
        const size_t TargetOffset = Labels[Fixup.Label];
        if (TargetOffset == InvalidLabelOffset)
        {
            return false;
        }

        const int32 Displacement = static_cast<int32>(static_cast<int64>(TargetOffset) - static_cast<int64>(Fixup.InstructionEnd));
        std::memcpy(Bytes.data() + Fixup.PatchOffset, &Displacement, sizeof(Displacement));
    }

    Fixups.clear();
    return true;
}

void FX64Emitter::WriteRelativeJump(uint8* Destination, int32 Displacement)
{
    Destination[0] = 0xE9;
    std::memcpy(Destination + 1, &Displacement, sizeof(Displacement));
}

size_t FX64Emitter::GetAbsoluteJumpSize()
{
    return 14;
}

void FX64Emitter::EmitInventoryGuidLookup(int32 InstanceArrayOffset, int32 GuidOffset)
{
    const auto Loop = CreateLabel(), Next = CreateLabel(), Missing = CreateLabel(), Found = CreateLabel();
    MoveRegisterRegister(EX64Register::Rax, EX64Register::Rsi);
    EmitBytes({0x48, 0x09, 0xd0}); // or rax, rdx: an empty GUID is never an item
    JumpConditionalToLabel(EX64Condition::Zero, Missing);
    LoadRegisterFromMemory(EX64Register::R8, EX64Register::Rdi, InstanceArrayOffset);
    EmitBytes({0x8b, 0x8f}); EmitU32(InstanceArrayOffset + 8); // mov ecx, [rdi + Num]
    TestRegisterRegister(EX64Register::Rcx, EX64Register::Rcx);
    JumpConditionalToLabel(EX64Condition::Zero, Missing);
    EmitBytes({0x81, 0xf9}); EmitU32(4097); // cmp ecx, 4097; negative counts fail too
    JumpConditionalToLabel(EX64Condition::AboveOrEqual, Missing);
    TestRegisterRegister(EX64Register::R8, EX64Register::R8);
    JumpConditionalToLabel(EX64Condition::Zero, Missing);
    BindLabel(Loop);
    LoadRegisterFromMemory(EX64Register::Rax, EX64Register::R8, 0);
    TestRegisterRegister(EX64Register::Rax, EX64Register::Rax);
    JumpConditionalToLabel(EX64Condition::Zero, Next);
    LoadRegisterFromMemory(EX64Register::R9, EX64Register::Rax, GuidOffset);
    CompareRegisterRegister(EX64Register::R9, EX64Register::Rsi);
    JumpConditionalToLabel(EX64Condition::NotEqual, Next);
    LoadRegisterFromMemory(EX64Register::R9, EX64Register::Rax, GuidOffset + 8);
    CompareRegisterRegister(EX64Register::R9, EX64Register::Rdx);
    JumpConditionalToLabel(EX64Condition::Equal, Found);
    BindLabel(Next);
    AddRegisterImmediate(EX64Register::R8, 8);
    SubRegisterImmediate(EX64Register::Rcx, 1);
    JumpConditionalToLabel(EX64Condition::NotZero, Loop);
    BindLabel(Missing);
    XorRegisterRegister(EX64Register::Rax, EX64Register::Rax);
    BindLabel(Found);
    EmitReturn();
}

void FX64Emitter::WriteAbsoluteJump(std::vector<uint8>& Destination, uint64 TargetAddress)
{
    Destination.push_back(0xFF);
    Destination.push_back(0x25);
    Destination.push_back(0x00);
    Destination.push_back(0x00);
    Destination.push_back(0x00);
    Destination.push_back(0x00);

    for (int Shift = 0; Shift < 64; Shift += 8)
    {
        Destination.push_back(static_cast<uint8>((TargetAddress >> Shift) & 0xFF));
    }
}

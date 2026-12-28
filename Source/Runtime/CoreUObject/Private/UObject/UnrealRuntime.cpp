#include "Runtime/CoreUObject/Public/UObject/UnrealRuntime.h"
#include "Runtime/CoreUObject/Public/UObject/CoreUObjectSignatures.h"

#include "Runtime/Core/Public/HAL/PlatformDetection.h"

#if FORT_PLATFORM_WINDOWS
#include <filesystem>
#endif
#include <fstream>

namespace
{
    constexpr size_t ScratchArenaBytes = 0x20000;
    constexpr int32 FieldClassOffset = 0x08;

    struct FObjectItemIdentity
    {
        FRemoteAddress Object = InvalidRemoteAddress;
        int32 Flags = 0;
        int32 ClusterRootIndex = 0;
        int32 Serial = 0;
    };
    static_assert(offsetof(FObjectItemIdentity, Serial) == 0x10);
    constexpr int32 ObjectItemIdentityBytes = 0x14;

    uint64 MakeCacheKey(FRemoteAddress OwnerAddress, std::string_view Name)
    {
        uint64 Hash = 0xCBF29CE484222325ull ^ OwnerAddress;

        for (const char Character : Name)
        {
            Hash ^= static_cast<uint64>(static_cast<uint8>(Character));
            Hash *= 0x100000001B3ull;
        }

        return Hash;
    }

    uint64 MakeNameKey(FName Name)
    {
        return (static_cast<uint64>(static_cast<uint32>(Name.ComparisonIndex)) << 32) | static_cast<uint32>(Name.Number);
    }
}

bool FUnrealGlobals::IsComplete() const
{
    return ObjectArray != InvalidRemoteAddress && StaticFindObject != InvalidRemoteAddress && NameConstructor != InvalidRemoteAddress &&
        NameToString != InvalidRemoteAddress && ProcessEvent != InvalidRemoteAddress && MemoryRealloc != InvalidRemoteAddress;
}

void FUnrealRuntime::SetOffsetOverrides(const FUnrealGlobals& Overrides)
{
    OffsetOverrides = Overrides;
}

bool FUnrealRuntime::Initialize(FGameThreadBridge& InBridge, const FModuleImage& InImage, const FObjectLayout& InLayout)
{
    Bridge = &InBridge;
    Image = &InImage;
    Layout = InLayout;
    ClassLookupCache.clear();
    DefaultObjectCache.clear();
    ScriptObjectCache.clear();

#if FORT_PLATFORM_MAC
    ScratchArena = Bridge->GetArena().AllocateZeroed(ScratchArenaBytes, 0x4000);
    if (ScratchArena && !Bridge->GetMemory().ProtectRange(ScratchArena, ScratchArenaBytes, ERemoteProtection::ReadWrite)) return false;
#else
    ScratchArena = Bridge->GetArena().AllocateZeroed(ScratchArenaBytes, 16);
#endif
    ScratchArenaSize = ScratchArena != InvalidRemoteAddress ? ScratchArenaBytes : 0;
    ScratchCursor = 0;

    if (ScratchArena == InvalidRemoteAddress)
    {
        UE_LOG_ERROR("CoreUObject", "Failed to reserve the remote scratch arena");
        return false;
    }

    if (!ResolveGlobals())
    {
        return false;
    }

    UE_LOG_DISPLAY("CoreUObject", "Object array at " + FStringConv::ToHex(Globals.ObjectArray) + " holding " + std::to_string(GetObjectCount()) + " objects");
    return true;
}

bool FUnrealRuntime::WaitForObjectArray(int32 MinimumObjectCount, uint64 TimeoutMilliseconds) const
{
    const uint64 Deadline = FPlatformMisc::GetTimeMilliseconds() + TimeoutMilliseconds;

    while (FPlatformMisc::GetTimeMilliseconds() < Deadline)
    {
        if (GetObjectCount() >= MinimumObjectCount)
        {
            return true;
        }

        FPlatformMisc::SleepMilliseconds(250);
    }

    return false;
}

bool FUnrealRuntime::IsInitialized() const
{
    return Bridge != nullptr && Image != nullptr && Globals.IsComplete();
}

const FObjectLayout& FUnrealRuntime::GetLayout() const
{
    return Layout;
}

const FUnrealGlobals& FUnrealRuntime::GetGlobals() const
{
    return Globals;
}

const FEngineVersionInfo& FUnrealRuntime::GetVersionInfo() const
{
    return VersionInfo;
}

const FRemoteMemory& FUnrealRuntime::GetMemory() const
{
    return Bridge->GetMemory();
}

FGameThreadBridge& FUnrealRuntime::GetBridge() const
{
    return *Bridge;
}

const FModuleImage& FUnrealRuntime::GetImage() const
{
    return *Image;
}

bool FUnrealRuntime::ResolveGlobals()
{
#if FORT_PLATFORM_MAC
    // Windows byte patterns and cold logging helpers are unsafe Mac fallbacks.
    ApplyOffsetOverrides();
    if (!Globals.IsComplete())
    {
        UE_LOG_ERROR("CoreUObject", "A verified Mac build profile is required");
        return false;
    }
    return true;
#else
    const FSignatureScanner Scanner(*Image);

    FRemoteAddress ObjectArrayReference = Scanner.FindPattern(FCoreUObjectSignatures::ObjectArrayReference);
    if (ObjectArrayReference == InvalidRemoteAddress)
    {
        ObjectArrayReference = Scanner.FindPattern(FCoreUObjectSignatures::ObjectArrayReferenceAlternate);
    }

    if (ObjectArrayReference != InvalidRemoteAddress)
    {
        Globals.ObjectArray = Scanner.ResolveRelativeOperand(ObjectArrayReference, 3, 7);
    }

    Globals.StaticFindObject = Scanner.FindFirstAvailable({ FCoreUObjectSignatures::StaticFindObject, FCoreUObjectSignatures::StaticFindObjectAlternate });

    if (Globals.StaticFindObject == InvalidRemoteAddress)
    {
        const FRemoteAddress FindObjectAnchor = Scanner.FindWideStringReference(FCoreUObjectSignatures::StaticFindObjectAnchor);
        if (FindObjectAnchor != InvalidRemoteAddress)
        {
            Globals.StaticFindObject = Scanner.FindFunctionStart(FindObjectAnchor, FCoreUObjectSignatures::FunctionStartBacktrack);
        }
    }
    Globals.MemoryRealloc = Scanner.FindPattern(FCoreUObjectSignatures::MemoryRealloc);
    Globals.NameToString = Scanner.FindPattern(FCoreUObjectSignatures::NameToString);

    const FRemoteAddress LoadObjectAnchor = Scanner.FindWideStringReference(FCoreUObjectSignatures::StaticLoadObjectAnchor);
    if (LoadObjectAnchor != InvalidRemoteAddress)
    {
        Globals.StaticLoadObject = Scanner.FindFunctionStart(LoadObjectAnchor, FCoreUObjectSignatures::FunctionStartBacktrack);
    }

    const FRemoteAddress SpawnActorAnchor = Scanner.FindWideStringReference(FCoreUObjectSignatures::SpawnActorAnchor);
    if (SpawnActorAnchor != InvalidRemoteAddress)
    {
        Globals.SpawnActor = Scanner.ScanForSignature(SpawnActorAnchor, "4C 8B DC", false, 0, FCoreUObjectSignatures::AnchorScanRange);
    }

    ResolveNameConstructor(Scanner);
    ResolveProcessEvent(Scanner);

    ApplyOffsetOverrides();

    if (!Globals.IsComplete())
    {
        UE_LOG_ERROR("CoreUObject", "Failed to resolve every required engine global");
        UE_LOG_ERROR("CoreUObject", "ObjectArray " + FStringConv::ToHex(Globals.ObjectArray) + " StaticFindObject " + FStringConv::ToHex(Globals.StaticFindObject));
        UE_LOG_ERROR("CoreUObject", "NameConstructor " + FStringConv::ToHex(Globals.NameConstructor) + " NameToString " + FStringConv::ToHex(Globals.NameToString));
        UE_LOG_ERROR("CoreUObject", "ProcessEvent " + FStringConv::ToHex(Globals.ProcessEvent) + " Realloc " + FStringConv::ToHex(Globals.MemoryRealloc));
        ReportResolutionFailure(Scanner);
        return false;
    }

    return true;
#endif
}

void FUnrealRuntime::ApplyOffsetOverrides()
{
    const auto Apply = [this](FRemoteAddress& Target, FRemoteAddress Override, const char* Label) {
        if (Override == InvalidRemoteAddress || Override == 0)
        {
            return;
        }

        Target = Image->GetBaseAddress() + Override;
        UE_LOG_DISPLAY("CoreUObject", std::string(Label) + " taken from the build profile at " + FStringConv::ToHex(Target));
    };

    Apply(Globals.ObjectArray, OffsetOverrides.ObjectArray, "ObjectArray");
    Apply(Globals.StaticFindObject, OffsetOverrides.StaticFindObject, "StaticFindObject");
    Apply(Globals.StaticLoadObject, OffsetOverrides.StaticLoadObject, "StaticLoadObject");
    Apply(Globals.NameConstructor, OffsetOverrides.NameConstructor, "NameConstructor");
    Apply(Globals.NameToString, OffsetOverrides.NameToString, "NameToString");
    Apply(Globals.NamePool, OffsetOverrides.NamePool, "NamePool");
    Apply(Globals.ProcessEvent, OffsetOverrides.ProcessEvent, "ProcessEvent");
    Apply(Globals.MemoryRealloc, OffsetOverrides.MemoryRealloc, "MemoryRealloc");
    Apply(Globals.SpawnActor, OffsetOverrides.SpawnActor, "SpawnActor");
    if (OffsetOverrides.ProcessEventVirtualIndex != InvalidIndex)
        Globals.ProcessEventVirtualIndex = OffsetOverrides.ProcessEventVirtualIndex;
}

void FUnrealRuntime::ReportResolutionFailure(const FSignatureScanner& Scanner) const
{
    UE_LOG_ERROR("CoreUObject", "Image report for " + FStringConv::ToHex(Image->GetBaseAddress()) + " size " + std::to_string(Image->GetImageSize()));

    const std::vector<uint8>& Bytes = Image->GetBytes();

    for (const FImageSection& Section : Image->GetSections())
    {
        const size_t Start = Image->AddressToOffset(Section.VirtualAddress);
        const size_t End = std::min<size_t>(Start + Section.VirtualSize, Bytes.size());

        size_t NonZero = 0;
        for (size_t Offset = Start; Offset < End; Offset += 64)
        {
            if (Bytes[Offset] != 0)
            {
                ++NonZero;
            }
        }

        const size_t Sampled = End > Start ? (End - Start + 63) / 64 : 0;
        const size_t Percent = Sampled != 0 ? NonZero * 100 / Sampled : 0;

        UE_LOG_ERROR("CoreUObject", "Section " + Section.Name + " rva " + FStringConv::ToHex(Section.VirtualAddress - Image->GetBaseAddress()) + " size " +
            std::to_string(Section.VirtualSize) + " executable " + (Section.IsExecutable() ? "yes" : "no") + " populated " + std::to_string(Percent) + "%");
    }

    const std::vector<std::pair<std::wstring_view, const char*>> Anchors = {
        { FCoreUObjectSignatures::NameConstructorAnchor, "NameConstructorAnchor" },
        { FCoreUObjectSignatures::ProcessEventAnchor, "ProcessEventAnchor" },
        { FCoreUObjectSignatures::StaticLoadObjectAnchor, "StaticLoadObjectAnchor" },
        { FCoreUObjectSignatures::SpawnActorAnchor, "SpawnActorAnchor" }
    };

    for (const auto& Anchor : Anchors)
    {
        const FRemoteAddress Literal = Scanner.FindWideStringLiteral(Anchor.first);
        const FRemoteAddress Reference = Literal != InvalidRemoteAddress ? Scanner.FindWideStringReference(Anchor.first) : InvalidRemoteAddress;

        UE_LOG_ERROR("CoreUObject", std::string(Anchor.second) + " literal " + FStringConv::ToHex(Literal) + " reference " + FStringConv::ToHex(Reference));
    }

    UE_LOG_ERROR("CoreUObject", "Set the EngineOffsets block in the build profile to run this build without a signature scan");
}

bool FUnrealRuntime::ResolveNameConstructor(const FSignatureScanner& Scanner)
{
    const FRemoteAddress Anchor = Scanner.FindWideStringReference(FCoreUObjectSignatures::NameConstructorAnchor);
    if (Anchor == InvalidRemoteAddress)
    {
        return false;
    }

    for (size_t Offset = 0; Offset < FCoreUObjectSignatures::NameConstructorScanRange; ++Offset)
    {
        const uint8* Local = Image->GetLocalPointer(Anchor + Offset);
        if (Local == nullptr)
        {
            break;
        }

        if (Local[0] != 0x48 || Local[1] != 0x8D)
        {
            continue;
        }

        const uint8 BranchOpcode = Local[7];
        if (BranchOpcode != 0xE8 && BranchOpcode != 0xE9)
        {
            continue;
        }

        const FRemoteAddress Target = Scanner.ResolveRelativeOperand(Anchor + Offset + 7, 1, 5);
        if (Image->ContainsAddress(Target))
        {
            Globals.NameConstructor = Target;
            return true;
        }
    }

    return false;
}

bool FUnrealRuntime::ResolveProcessEvent(const FSignatureScanner& Scanner)
{
    const FRemoteAddress Anchor = Scanner.FindWideStringReference(FCoreUObjectSignatures::ProcessEventAnchor);
    if (Anchor == InvalidRemoteAddress)
    {
        return false;
    }

    std::vector<FRemoteAddress> Candidates;

    const FRemoteAddress BackwardStart = Scanner.FindFunctionStart(Anchor, FCoreUObjectSignatures::FunctionStartBacktrack);
    if (BackwardStart != InvalidRemoteAddress)
    {
        Candidates.push_back(BackwardStart);
    }

    const FRemoteAddress ForwardStart = Scanner.ScanForSignature(Anchor, "40 55", true, 0, FCoreUObjectSignatures::AnchorScanRange);
    if (ForwardStart != InvalidRemoteAddress)
    {
        Candidates.push_back(ForwardStart);
    }

    const FRemoteAddress BackwardPrologue = Scanner.ScanForSignature(Anchor, "40 55", false, 0, FCoreUObjectSignatures::FunctionStartBacktrack);
    if (BackwardPrologue != InvalidRemoteAddress)
    {
        Candidates.push_back(BackwardPrologue);
    }

    const FRemoteAddress ProbeObject = GetMemory().ReadPointer(GetObjectItemArray() + FUnrealLayout::FUObjectItem_Object);
    if (ProbeObject == InvalidRemoteAddress)
    {
        return false;
    }

    const FRemoteAddress VirtualTable = GetMemory().ReadPointer(ProbeObject + Layout.UObject_VirtualTable);
    if (VirtualTable == InvalidRemoteAddress)
    {
        return false;
    }

    for (int32 Index = 0; Index < FCoreUObjectSignatures::VirtualTableProbeCount; ++Index)
    {
        const FRemoteAddress Entry = GetMemory().ReadPointer(VirtualTable + static_cast<uint64>(Index) * sizeof(FRemoteAddress));

        for (const FRemoteAddress Candidate : Candidates)
        {
            if (Entry == Candidate)
            {
                Globals.ProcessEvent = Candidate;
                Globals.ProcessEventVirtualIndex = Index;
                UE_LOG_DISPLAY("CoreUObject", "ProcessEvent at " + FStringConv::ToHex(Candidate) + " virtual index " + std::to_string(Index));
                return true;
            }
        }
    }

    if (!Candidates.empty())
    {
        Globals.ProcessEvent = Candidates.front();
        UE_LOG_WARNING("CoreUObject", "ProcessEvent virtual index was not confirmed, falling back to a direct call");
        return true;
    }

    return false;
}

bool FUnrealRuntime::RefreshVersionInfo()
{
    const FObjectHandle DefaultObject = GetClassDefaultObject("KismetSystemLibrary");
    if (!DefaultObject)
    {
        return false;
    }

    struct FGetEngineVersionParameters
    {
        FRemoteAddress ReturnValueData = InvalidRemoteAddress;
        int32 ReturnValueNum = 0;
        int32 ReturnValueMax = 0;
    } Parameters;

    if (!DefaultObject.InvokeFunction("GetEngineVersion", &Parameters, sizeof(Parameters)))
    {
        return false;
    }

    std::u16string VersionText;
    if (Parameters.ReturnValueData && Parameters.ReturnValueNum > 0 && Parameters.ReturnValueNum <= 4096)
    {
        VersionText.resize(static_cast<size_t>(Parameters.ReturnValueNum));
        if (!GetMemory().ReadRaw(Parameters.ReturnValueData, VersionText.data(), VersionText.size() * sizeof(char16_t))) VersionText.clear();
        const auto Terminator = VersionText.find(u'\0');
        if (Terminator != std::u16string::npos) VersionText.resize(Terminator);
        Bridge->CallFunction(Globals.MemoryRealloc, {Parameters.ReturnValueData, 0, 0});
    }
    if (VersionText.empty()) return false;
    VersionInfo.VersionString = FStringConv::ToNarrow(FStringConv::FromGameString(VersionText));

    const size_t FirstDash = VersionInfo.VersionString.find('-');
    const size_t FirstPlus = VersionInfo.VersionString.find('+');

    if (FirstDash != std::string::npos && FirstPlus != std::string::npos && FirstPlus > FirstDash)
    {
        std::string EngineText = VersionInfo.VersionString.substr(0, FirstDash);
        if (EngineText.find('.') != EngineText.rfind('.'))
        {
            EngineText = EngineText.substr(0, EngineText.rfind('.'));
        }

        VersionInfo.EngineVersion = FStringConv::ParseDouble(EngineText, 0.0);
        VersionInfo.Changelist = static_cast<int32>(FStringConv::ParseInt(VersionInfo.VersionString.substr(FirstDash + 1, FirstPlus - FirstDash - 1), 0));
    }

    const size_t ReleaseMarker = VersionInfo.VersionString.rfind("Release-");
    if (ReleaseMarker != std::string::npos)
    {
        VersionInfo.FortniteVersion = FStringConv::ParseDouble(VersionInfo.VersionString.substr(ReleaseMarker + 8), 0.0);
    }

    UE_LOG_DISPLAY("CoreUObject", "Engine version string " + VersionInfo.VersionString);
    return true;
}

FRemoteAddress FUnrealRuntime::GetObjectItemArray() const
{
    return GetMemory().ReadPointer(Globals.ObjectArray + FUnrealLayout::TUObjectArray_Objects);
}

int32 FUnrealRuntime::GetObjectCount() const
{
    return GetMemory().Read<int32>(Globals.ObjectArray + Layout.GetObjectCountOffset());
}

FRemoteAddress FUnrealRuntime::GetObjectItemAddress(int32 Index) const
{
    const FRemoteAddress ItemArray = GetObjectItemArray();
    if (ItemArray == InvalidRemoteAddress)
    {
        return InvalidRemoteAddress;
    }

    if (!Layout.bChunkedObjectArray)
    {
        return ItemArray + static_cast<uint64>(Index) * Layout.ObjectItemStride;
    }

    const int32 ChunkIndex = Index / Layout.ObjectsPerChunk;
    const int32 IndexWithinChunk = Index % Layout.ObjectsPerChunk;

    const FRemoteAddress Chunk = GetMemory().ReadCachedPointer(ItemArray + static_cast<uint64>(ChunkIndex) * sizeof(FRemoteAddress));
    if (Chunk == InvalidRemoteAddress)
    {
        return InvalidRemoteAddress;
    }

    return Chunk + static_cast<uint64>(IndexWithinChunk) * Layout.ObjectItemStride;
}

FRemoteAddress FUnrealRuntime::ReadObjectItemAddress(int32 Index) const
{
    // GetObjectItemAddress reads chunk pointers through the page cache, which
    // misses chunks allocated after it was filled.
    const FRemoteAddress ItemArray = GetObjectItemArray();
    if (ItemArray == InvalidRemoteAddress || Index < 0) return InvalidRemoteAddress;
    if (!Layout.bChunkedObjectArray) return ItemArray + static_cast<uint64>(Index) * Layout.ObjectItemStride;
    const FRemoteAddress Chunk = GetMemory().ReadPointer(ItemArray + static_cast<uint64>(Index / Layout.ObjectsPerChunk) * sizeof(FRemoteAddress));
    return Chunk ? Chunk + static_cast<uint64>(Index % Layout.ObjectsPerChunk) * Layout.ObjectItemStride : InvalidRemoteAddress;
}

FWeakObjectPtrView FUnrealRuntime::ReadWeakObjectReference(const FObjectHandle& Object) const
{
    FWeakObjectPtrView Result;
    if (!Object || Layout.ObjectItemStride < 20) return Result;
    const int32 Index = Object.GetInternalIndex();
    if (Index < 0 || Index >= GetObjectCount()) return Result;
    const auto Item = ReadObjectItemAddress(Index);
    FObjectItemIdentity Identity;
    if (Item && GetMemory().ReadRaw(Item, &Identity, ObjectItemIdentityBytes) && Identity.Object == Object.GetAddress() && Identity.Serial > 0)
        Result = {Index, Identity.Serial};
    return Result;
}

std::vector<FWeakObjectPtrView> FUnrealRuntime::ReadWeakObjectReferences(const std::vector<FObjectHandle>& Objects) const
{
    std::vector<FWeakObjectPtrView> Result(Objects.size());
    if (Objects.empty() || Layout.ObjectItemStride < ObjectItemIdentityBytes || (Layout.bChunkedObjectArray && Layout.ObjectsPerChunk <= 0)) return Result;
    const int32 Count = GetObjectCount();
    const auto ItemArray = GetObjectItemArray();
    if (Count <= 0 || !ItemArray) return Result;
    // A newly allocated chunk must be read live, rather than through the long-lived page cache.
    std::unordered_map<int32, FRemoteAddress> Chunks;
    for (size_t Position = 0; Position < Objects.size(); ++Position)
    {
        const auto& Object = Objects[Position];
        if (!Object) continue;
        const int32 Index = Object.GetInternalIndex();
        if (Index < 0 || Index >= Count) continue;
        auto Chunk = ItemArray;
        int32 Offset = Index;
        if (Layout.bChunkedObjectArray)
        {
            const int32 ChunkIndex = Index / Layout.ObjectsPerChunk;
            auto [It, Inserted] = Chunks.try_emplace(ChunkIndex, InvalidRemoteAddress);
            if (Inserted) It->second = GetMemory().ReadPointer(ItemArray + static_cast<uint64>(ChunkIndex) * sizeof(FRemoteAddress));
            Chunk = It->second;
            Offset = Index % Layout.ObjectsPerChunk;
        }
        FObjectItemIdentity Identity;
        if (Chunk && GetMemory().ReadRaw(Chunk + static_cast<uint64>(Offset) * Layout.ObjectItemStride, &Identity, ObjectItemIdentityBytes) &&
            Identity.Object == Object.GetAddress() && Identity.Serial > 0) Result[Position] = {Index, Identity.Serial};
    }
    return Result;
}

FObjectHandle FUnrealRuntime::ResolveWeakObjectReference(const FWeakObjectPtrView& Reference) const
{
    const int32 Index = Reference.ObjectIndex;
    if (Index < 0 || Index >= GetObjectCount() || Reference.ObjectSerialNumber <= 0 || Layout.ObjectItemStride < 20)
    {
        return FObjectHandle();
    }

    // FUObjectItem's serial follows Object*, Flags and ClusterRootIndex.
    const FRemoteAddress Item = ReadObjectItemAddress(Index);
    FObjectItemIdentity Identity;
    if (Item == InvalidRemoteAddress || !GetMemory().ReadRaw(Item, &Identity, ObjectItemIdentityBytes) || Identity.Serial != Reference.ObjectSerialNumber)
    {
        return FObjectHandle();
    }

    return MakeHandle(Identity.Object);
}

FObjectHandle FUnrealRuntime::GetObjectByIndex(int32 Index) const
{
    if (Index < 0 || Index >= GetObjectCount())
    {
        return FObjectHandle();
    }

    const FRemoteAddress ItemAddress = GetObjectItemAddress(Index);
    if (ItemAddress == InvalidRemoteAddress)
    {
        return FObjectHandle();
    }

    return MakeHandle(GetMemory().ReadCachedPointer(ItemAddress + FUnrealLayout::FUObjectItem_Object));
}

FObjectHandle FUnrealRuntime::MakeHandle(FRemoteAddress Address) const
{
    return FObjectHandle(this, Address);
}

FRemoteAddress FUnrealRuntime::AcquireScratch(size_t Size) const
{
    if (ScratchArena == InvalidRemoteAddress || Size == 0 || Size > ScratchArenaSize)
    {
        UE_LOG_ERROR("Runtime", "Scratch request of " + std::to_string(Size) + " bytes cannot be served");
        return InvalidRemoteAddress;
    }

    size_t AlignedCursor = AlignUp<size_t>(ScratchCursor, 16);
    if (AlignedCursor + Size > ScratchArenaSize)
    {
        AlignedCursor = 0;
    }

    ScratchCursor = AlignedCursor + Size;

    const FRemoteAddress Address = ScratchArena + AlignedCursor;

    const std::vector<uint8> ZeroFill(Size, 0);
    if (!GetMemory().WriteRaw(Address, ZeroFill.data(), ZeroFill.size()))
    {
        return InvalidRemoteAddress;
    }

    return Address;
}

void FUnrealRuntime::ReleaseScratch() const
{
    ScratchCursor = 0;
}

void FUnrealRuntime::ReleaseTransientAllocations() const
{
    ReleaseScratch();
}

FRemoteAddress FUnrealRuntime::AllocateTransientWideString(const std::wstring& Value) const
{
    const std::u16string Text = FStringConv::ToGameString(Value);
    const size_t Size = (Text.size() + 1) * sizeof(char16_t);
    const FRemoteAddress Address = AcquireScratch(Size);

    if (Address == InvalidRemoteAddress)
    {
        return InvalidRemoteAddress;
    }

    if (!GetMemory().WriteRaw(Address, Text.c_str(), Size)) return InvalidRemoteAddress;
    return Address;
}

std::wstring FUnrealRuntime::ReadUnrealString(FRemoteAddress StringAddress) const
{
    const FRemoteAddress Data = GetMemory().ReadPointer(StringAddress + FUnrealLayout::FScriptArray_Data);
    const int32 Length = GetMemory().Read<int32>(StringAddress + FUnrealLayout::FScriptArray_ArrayNum);

    if (Data == InvalidRemoteAddress || Length <= 0 || Length > 1024 * 1024)
    {
        return std::wstring();
    }

    // Native FString buffers are freed and reused between calls. A cached heap
    // page can return a previous object's name at the same allocation address.
    std::u16string Text(static_cast<size_t>(Length), 0);
    if (!GetMemory().ReadRaw(Data, Text.data(), Text.size() * sizeof(char16_t))) return {};
    const auto Terminator = Text.find(u'\0');
    if (Terminator != std::u16string::npos) Text.resize(Terminator);
    return FStringConv::FromGameString(Text);
}

FName FUnrealRuntime::FindName(std::string_view Value) const
{
    const std::string Key(Value);

    const auto Cached = NameLookupCache.find(Key);
    if (Cached != NameLookupCache.end())
    {
        return Cached->second;
    }

    const FRemoteAddress NameStorage = AcquireScratch(sizeof(FName));
    const FRemoteAddress TextStorage = AllocateTransientWideString(FStringConv::ToWide(Value));

    if (NameStorage == InvalidRemoteAddress || TextStorage == InvalidRemoteAddress)
    {
        return FName();
    }

    Bridge->CallFunction(Globals.NameConstructor, { NameStorage, TextStorage, static_cast<uint64>(FUnrealLayout::FindNameMode) });
    if (!Bridge->WasLastCallSuccessful()) return FName();

    // Keep the number too: "Name_2" is the base name with Number 3, not the base name.
    const FName Result = GetMemory().Read<FName>(NameStorage);
    if (Result.ComparisonIndex != 0) NameLookupCache[Key] = Result;

    return Result;
}

FName FUnrealRuntime::CreateName(std::string_view Value) const
{
    const FRemoteAddress NameStorage = AcquireScratch(sizeof(FName));
    const FRemoteAddress TextStorage = AllocateTransientWideString(FStringConv::ToWide(Value));

    if (NameStorage == InvalidRemoteAddress || TextStorage == InvalidRemoteAddress)
    {
        return FName();
    }

    Bridge->CallFunction(Globals.NameConstructor, { NameStorage, TextStorage, static_cast<uint64>(FUnrealLayout::AddNameMode) });
    if (!Bridge->WasLastCallSuccessful()) return FName();

    const FName Result = GetMemory().Read<FName>(NameStorage);
    if (Result.ComparisonIndex != 0) NameLookupCache[std::string(Value)] = Result;

    return Result;
}

std::string FUnrealRuntime::GetNameString(FName Name) const
{
    if (Name.ComparisonIndex == 0)
    {
        return "None";
    }

    const uint64 Key = MakeNameKey(Name);

    const auto Cached = NameStringCache.find(Key);
    if (Cached != NameStringCache.end())
    {
        return Cached->second;
    }

    if (!IsNameEntryReadable(Name))
    {
        UE_LOG_WARNING("CoreUObject", "Ignoring an FName outside the name pool: " + FStringConv::ToHex(static_cast<uint32>(Name.ComparisonIndex)));
        return std::string();
    }

    const FRemoteAddress NameStorage = AcquireScratch(sizeof(FName));
    const FRemoteAddress StringStorage = AcquireScratch(FUnrealLayout::FScriptArray_Size);

    if (NameStorage == InvalidRemoteAddress || StringStorage == InvalidRemoteAddress)
    {
        return std::string();
    }

    GetMemory().Write<FName>(NameStorage, Name);

    Bridge->CallFunction(Globals.NameToString, { NameStorage, StringStorage });
    if (!Bridge->WasLastCallSuccessful()) return std::string();

    const std::wstring Wide = ReadUnrealString(StringStorage);
    const std::string Result = FStringConv::ToNarrow(Wide);

    const FRemoteAddress Buffer = GetMemory().ReadPointer(StringStorage + FUnrealLayout::FScriptArray_Data);
    if (Buffer != InvalidRemoteAddress)
    {
        Bridge->CallFunction(Globals.MemoryRealloc, { Buffer, 0, 0 });
    }

    NameStringCache[Key] = Result;
    return Result;
}

// NameToString indexes Blocks[Id >> 16] + (Id & 0xffff) * 2 without bounds checks.
// The host reads FNames from objects the game thread may be freeing (LoadMap's GC),
// so a stale name must never reach it: the client would crash on the lookup.
bool FUnrealRuntime::IsNameEntryReadable(FName Name) const
{
    if (Globals.NamePool == InvalidRemoteAddress)
    {
        return true;
    }

    const uint32 CurrentBlock = GetMemory().Read<uint32>(Globals.NamePool + FUnrealLayout::NamePool_CurrentBlock);
    const uint32 CurrentCursor = GetMemory().Read<uint32>(Globals.NamePool + FUnrealLayout::NamePool_CurrentByteCursor);
    const uint32 BlockSize = FUnrealLayout::NamePool_EntryStride << FUnrealLayout::NamePool_BlockOffsetBits;
    if (CurrentBlock >= FUnrealLayout::NamePool_MaxBlocks || CurrentCursor > BlockSize)
    {
        return true; // Unexpected pool layout: keep the unchecked behavior.
    }

    const uint32 Id = static_cast<uint32>(Name.ComparisonIndex);
    const uint32 Block = Id >> FUnrealLayout::NamePool_BlockOffsetBits;
    const uint32 Offset = (Id & ((1u << FUnrealLayout::NamePool_BlockOffsetBits) - 1)) * FUnrealLayout::NamePool_EntryStride;
    if (Block > CurrentBlock || (Block == CurrentBlock && Offset >= CurrentCursor))
    {
        return false;
    }

    return GetMemory().ReadPointer(Globals.NamePool + FUnrealLayout::NamePool_Blocks + Block * sizeof(FRemoteAddress)) != InvalidRemoteAddress;
}

FObjectHandle FUnrealRuntime::FindObject(std::string_view ObjectPath, const FObjectHandle& ClassHandle) const
{
    const bool bNativeScriptObject = ObjectPath.starts_with("/Script/");
    const auto Key = bNativeScriptObject ? std::string(ObjectPath) + ":" + std::to_string(ClassHandle.GetAddress()) : std::string();
    if (bNativeScriptObject) if (const auto Found = ScriptObjectCache.find(Key); Found != ScriptObjectCache.end()) return Found->second;
    const FRemoteAddress TextStorage = AllocateTransientWideString(FStringConv::ToWide(ObjectPath));
    if (TextStorage == InvalidRemoteAddress)
    {
        return FObjectHandle();
    }

    const uint64 ClassArgument = ClassHandle.IsValid() ? ClassHandle.GetAddress() : 0;
    const uint64 PackageArgument = static_cast<uint64>(static_cast<int64>(FUnrealLayout::AnyPackageSentinel));

    const uint64 Result = Bridge->CallFunction(Globals.StaticFindObject, { ClassArgument, PackageArgument, TextStorage, 0 });
    const auto Object = MakeHandle(Result);
    if (bNativeScriptObject && Object) ScriptObjectCache.emplace(Key, Object);
    return Object;
}

FObjectHandle FUnrealRuntime::FindClass(std::string_view ClassPath) const
{
    static const std::string ClassPrefix = "Class ";

    if (FStringConv::StartsWithIgnoreCase(ClassPath, ClassPrefix)) ClassPath.remove_prefix(ClassPrefix.size());
    const std::string Key(ClassPath);
    if (const auto Found = ClassLookupCache.find(Key); Found != ClassLookupCache.end()) return Found->second;
    const auto Class = FindObject(ClassPath);
    // Missing Blueprint classes can arrive with streaming; never cache a miss.
    if (Class) ClassLookupCache.emplace(Key, Class);
    return Class;
}

FObjectHandle FUnrealRuntime::LoadObject(std::string_view ObjectPath, const FObjectHandle& ClassHandle) const
{
    if (Globals.StaticLoadObject == InvalidRemoteAddress)
    {
        return FObjectHandle();
    }

    const FRemoteAddress TextStorage = AllocateTransientWideString(FStringConv::ToWide(ObjectPath));
    if (TextStorage == InvalidRemoteAddress)
    {
        return FObjectHandle();
    }

    const uint64 ClassArgument = ClassHandle.IsValid() ? ClassHandle.GetAddress() : 0;

    const uint64 Result = Bridge->CallFunction(Globals.StaticLoadObject, { ClassArgument, 0, TextStorage, 0, 0, 0, 0 });
    return MakeHandle(Result);
}

FObjectHandle FUnrealRuntime::FindOrLoadObject(std::string_view ObjectPath, const FObjectHandle& ClassHandle) const
{
    const FObjectHandle Existing = FindObject(ObjectPath, ClassHandle);
    if (Existing)
    {
        return Existing;
    }

    return LoadObject(ObjectPath, ClassHandle);
}

FObjectHandle FUnrealRuntime::GetClassDefaultObject(std::string_view ClassName) const
{
    const std::string Key(ClassName);
    if (const auto Found = DefaultObjectCache.find(Key); Found != DefaultObjectCache.end()) return Found->second;
    const auto Default = FindObject("Default__" + Key);
    if (Default) DefaultObjectCache.emplace(Key, Default);
    return Default;
}

std::vector<FObjectHandle> FUnrealRuntime::FindObjectsOfClass(const FObjectHandle& ClassHandle, int32 Limit) const
{
    std::vector<FObjectHandle> Results;

    if (!ClassHandle)
    {
        return Results;
    }

    const int32 Count = GetObjectCount();

    GetMemory().InvalidateCache();

    for (int32 Index = 0; Index < Count; ++Index)
    {
        const FRemoteAddress ItemAddress = GetObjectItemAddress(Index);
        if (ItemAddress == InvalidRemoteAddress)
        {
            continue;
        }

        const FRemoteAddress ObjectAddress = GetMemory().ReadCachedPointer(ItemAddress + FUnrealLayout::FUObjectItem_Object);
        if (ObjectAddress == InvalidRemoteAddress)
        {
            continue;
        }

        const FObjectHandle Candidate = MakeHandle(ObjectAddress);
        // A class's default object is a template, not a live engine/actor instance.
        if (Candidate.ReadField<uint32>(Layout.UObject_ObjectFlags) & 0x10) continue; // RF_ClassDefaultObject
        if (!Candidate.IsA(ClassHandle))
        {
            continue;
        }

        Results.push_back(Candidate);
        if (Limit > 0 && static_cast<int32>(Results.size()) >= Limit)
        {
            break;
        }
    }

    return Results;
}

std::vector<FObjectHandle> FUnrealRuntime::FindObjectsByNamePrefix(std::string_view Prefix, int32 Limit) const
{
    std::vector<FObjectHandle> Results;

    const int32 Count = GetObjectCount();

    GetMemory().InvalidateCache();

    for (int32 Index = 0; Index < Count; ++Index)
    {
        const FRemoteAddress ItemAddress = GetObjectItemAddress(Index);
        if (ItemAddress == InvalidRemoteAddress)
        {
            continue;
        }

        const FRemoteAddress ObjectAddress = GetMemory().ReadCachedPointer(ItemAddress + FUnrealLayout::FUObjectItem_Object);
        if (ObjectAddress == InvalidRemoteAddress)
        {
            continue;
        }

        const FObjectHandle Candidate = MakeHandle(ObjectAddress);
        if (!FStringConv::StartsWithIgnoreCase(Candidate.GetName(), Prefix))
        {
            continue;
        }

        Results.push_back(Candidate);
        if (Limit > 0 && static_cast<int32>(Results.size()) >= Limit)
        {
            break;
        }
    }

    return Results;
}

FPropertyInfo FUnrealRuntime::FindPropertyInStruct(FRemoteAddress StructAddress, std::string_view PropertyName) const
{
    FPropertyInfo Info;

    if (StructAddress == InvalidRemoteAddress)
    {
        return Info;
    }

    const uint64 CacheKey = MakeCacheKey(StructAddress, PropertyName);

    const auto Cached = PropertyCache.find(CacheKey);
    if (Cached != PropertyCache.end())
    {
        return Cached->second;
    }

    const FName TargetName = FindName(PropertyName);
    if (TargetName.ComparisonIndex == 0)
    {
        return Info;
    }

    const int32 PropertyListOffset = Layout.GetPropertyListOffset();
    const int32 PropertyNextOffset = Layout.GetPropertyNextOffset();
    const int32 PropertyNameOffset = Layout.GetPropertyNameOffset();

    for (FRemoteAddress CurrentStruct = StructAddress; CurrentStruct != InvalidRemoteAddress;
         CurrentStruct = GetMemory().ReadPointer(CurrentStruct + Layout.UStruct_SuperStruct))
    {
        for (FRemoteAddress Field = GetMemory().ReadPointer(CurrentStruct + PropertyListOffset); Field != InvalidRemoteAddress;
             Field = GetMemory().ReadPointer(Field + PropertyNextOffset))
        {
            const FName FieldName = GetMemory().Read<FName>(Field + PropertyNameOffset);
            if (FieldName.ComparisonIndex != TargetName.ComparisonIndex)
            {
                continue;
            }

            Info.PropertyAddress = Field;
            Info.Offset = GetMemory().Read<int32>(Field + Layout.UProperty_Offset_Internal);
            Info.ElementSize = GetMemory().Read<int32>(Field + Layout.UProperty_ElementSize);
            Info.ArrayDim = GetMemory().Read<int32>(Field + Layout.UProperty_ArrayDim);
            Info.PropertyFlags = GetMemory().Read<uint64>(Field + Layout.UProperty_PropertyFlags);

            if (IsBooleanProperty(Field))
            {
                Info.bIsBitfield = true;
                // FBoolProperty stores FieldSize, ByteOffset, ByteMask, FieldMask.
                Info.ByteOffset = GetMemory().Read<uint8>(Field + Layout.UBoolProperty_FieldMask - 2);
                Info.FieldMask = GetMemory().Read<uint8>(Field + Layout.UBoolProperty_FieldMask);
            }

            PropertyCache[CacheKey] = Info;
            return Info;
        }
    }

    PropertyCache[CacheKey] = Info;
    return Info;
}

bool FUnrealRuntime::IsBooleanProperty(FRemoteAddress PropertyAddress) const
{
    if (!Layout.UsesFieldProperties())
    {
        const FObjectHandle PropertyClass = MakeHandle(GetMemory().ReadPointer(PropertyAddress + Layout.UObject_Class));
        return PropertyClass && PropertyClass.GetName() == "BoolProperty";
    }

    const FRemoteAddress FieldClass = GetMemory().ReadPointer(PropertyAddress + FieldClassOffset);
    if (FieldClass == InvalidRemoteAddress)
    {
        return false;
    }

    const FName FieldClassName = GetMemory().Read<FName>(FieldClass);
    return GetNameString(FieldClassName) == "BoolProperty";
}

FRemoteAddress FUnrealRuntime::FindFunctionInClass(FRemoteAddress ClassAddress, std::string_view FunctionName) const
{
    if (ClassAddress == InvalidRemoteAddress)
    {
        return InvalidRemoteAddress;
    }

    const uint64 CacheKey = MakeCacheKey(ClassAddress, FunctionName);

    const auto Cached = FunctionCache.find(CacheKey);
    if (Cached != FunctionCache.end())
    {
        return Cached->second;
    }

    const FName TargetName = FindName(FunctionName);
    if (TargetName.ComparisonIndex == 0)
    {
        return InvalidRemoteAddress;
    }

    for (FRemoteAddress CurrentStruct = ClassAddress; CurrentStruct != InvalidRemoteAddress;
         CurrentStruct = GetMemory().ReadPointer(CurrentStruct + Layout.UStruct_SuperStruct))
    {
        for (FRemoteAddress Field = GetMemory().ReadPointer(CurrentStruct + Layout.UStruct_Children); Field != InvalidRemoteAddress;
             Field = GetMemory().ReadPointer(Field + Layout.UField_Next))
        {
            const FName FieldName = GetMemory().Read<FName>(Field + Layout.UObject_Name);
            if (FieldName.ComparisonIndex != TargetName.ComparisonIndex)
            {
                continue;
            }

            const FObjectHandle FieldClass = MakeHandle(GetMemory().ReadPointer(Field + Layout.UObject_Class));
            if (!FieldClass || FieldClass.GetName() != "Function")
            {
                continue;
            }

            FunctionCache[CacheKey] = Field;
            return Field;
        }
    }

    FunctionCache[CacheKey] = InvalidRemoteAddress;
    return InvalidRemoteAddress;
}

bool FUnrealRuntime::CallProcessEvent(FRemoteAddress ObjectAddress, FRemoteAddress FunctionAddress, void* Parameters, size_t ParametersSize) const
{
    if (ObjectAddress == InvalidRemoteAddress || FunctionAddress == InvalidRemoteAddress)
    {
        return false;
    }

#if FORT_PLATFORM_MAC
    // This UUID's ProcessEvent copies UFunction::ParmsSize bytes (flags + 6).
    // Calling a rep-notify with a null/short parameter block crashes the client.
    const auto RequiredSize = GetMemory().Read<uint16>(FunctionAddress + Layout.UFunction_FunctionFlags + 6);
    if (RequiredSize > ParametersSize || (RequiredSize && Parameters == nullptr)) {
        UE_LOG_ERROR("CoreUObject", "Refusing undersized parameters for " + MakeHandle(FunctionAddress).GetName() +
            ": expected " + std::to_string(RequiredSize) + ", supplied " + std::to_string(ParametersSize));
        return false;
    }
#endif

    FRemoteAddress ProcessEventAddress = Globals.ProcessEvent;

    if (Globals.ProcessEventVirtualIndex != InvalidIndex)
    {
        const FRemoteAddress VirtualTable = GetMemory().ReadPointer(ObjectAddress + Layout.UObject_VirtualTable);
        if (VirtualTable != InvalidRemoteAddress)
        {
            const FRemoteAddress Entry = GetMemory().ReadPointer(VirtualTable + static_cast<uint64>(Globals.ProcessEventVirtualIndex) * sizeof(FRemoteAddress));
            if (Entry != InvalidRemoteAddress)
            {
                ProcessEventAddress = Entry;
            }
        }
    }

    if (ParametersSize == 0)
    {
        FRemoteTraffic::Get().NextCallFunction = FunctionAddress;
        Bridge->CallFunction(ProcessEventAddress, { ObjectAddress, FunctionAddress, 0 });
        return Bridge->WasLastCallSuccessful();
    }

    const FRemoteAddress ParameterStorage = AcquireScratch(ParametersSize);
    if (ParameterStorage == InvalidRemoteAddress)
    {
        return false;
    }

    if (Parameters != nullptr && !GetMemory().WriteRaw(ParameterStorage, Parameters, ParametersSize))
    {
        return false;
    }

    FRemoteTraffic::Get().NextCallFunction = FunctionAddress;
    Bridge->CallFunction(ProcessEventAddress, { ObjectAddress, FunctionAddress, ParameterStorage });
    if (!Bridge->WasLastCallSuccessful()) return false;

    if (Parameters != nullptr)
    {
        if (!GetMemory().ReadRaw(ParameterStorage, Parameters, ParametersSize)) return false;
    }

    return true;
}

std::string FUnrealRuntime::DescribeRemoteCall(FRemoteAddress Target, FRemoteAddress Function) const
{
    if (Function != InvalidRemoteAddress) return MakeHandle(Function).GetName();
    const std::pair<FRemoteAddress, const char*> Known[] = {{Globals.StaticFindObject, "StaticFindObject"},
        {Globals.StaticLoadObject, "StaticLoadObject"}, {Globals.NameConstructor, "FName"}, {Globals.NameToString, "NameToString"},
        {Globals.MemoryRealloc, "Realloc"}, {Globals.SpawnActor, "SpawnActor"}, {Globals.ProcessEvent, "ProcessEvent"}};
    for (const auto& [Address, Name] : Known)
        if (Address != InvalidRemoteAddress && Address == Target) return Name;
    return FStringConv::ToHex(Target);
}

bool FUnrealRuntime::DumpObjectsToFile(const std::wstring& FilePath) const
{
#if FORT_PLATFORM_WINDOWS
    std::ofstream Stream{ std::filesystem::path(FilePath) };
#else
    std::ofstream Stream{ FStringConv::ToNarrow(FilePath) };
#endif
    if (!Stream.is_open())
    {
        return false;
    }

    const int32 Count = GetObjectCount();

    for (int32 Index = 0; Index < Count; ++Index)
    {
        const FObjectHandle Object = GetObjectByIndex(Index);
        if (!Object)
        {
            continue;
        }

        Stream << '[' << Index << "] " << Object.GetFullName() << '\n';
    }

    UE_LOG_DISPLAY("CoreUObject", "Dumped " + std::to_string(Count) + " objects");
    return true;
}

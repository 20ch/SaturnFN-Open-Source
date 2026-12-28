#include "FortniteGame/Public/Gameplay/FortAbilitySet.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"

#if !FORT_PLATFORM_MAC
namespace
{
    constexpr int32 GameplayAbilitySpecSize = 0x80;
    constexpr int32 GameplayAbilitySpecAbilityOffset = 0x08;
    constexpr int32 GameplayAbilitySpecLevelOffset = 0x10;
    constexpr int32 GameplayAbilitySpecInputIdOffset = 0x14;
    constexpr int32 GameplayAbilitySpecSourceObjectOffset = 0x18;
}
#endif

void FFortAbilityGrantor::Initialize(FEngineRuntime& InEngineRuntime)
{
    EngineRuntime = &InEngineRuntime;
}

const std::vector<std::string>& FFortAbilityGrantor::GetProfileAbilitySets()
{
    return GetActiveBuildProfile().AbilitySets;
}

bool FFortAbilityGrantor::GrantSingleAbility(const FObjectHandle& AbilitySystemComponent, const FObjectHandle& AbilityClass, const FObjectHandle& SourceObject) const
{
    if (!AbilitySystemComponent || !AbilityClass || EngineRuntime == nullptr)
    {
        return false;
    }

    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();
#if FORT_PLATFORM_MAC
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    const auto& Image = Runtime.GetImage();
    const auto SpecType = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpec");
    const auto ContainerType = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpecContainer");
    if (Image.GetBuildIdentifier() != Offsets.MachObjectUUID || !SpecType || !ContainerType) return false;
    const auto Size = Runtime.GetMemory().Read<int32>(SpecType.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
    const auto Ability = Runtime.FindPropertyInStruct(SpecType.GetAddress(), "Ability");
    const auto Handle = Runtime.FindPropertyInStruct(SpecType.GetAddress(), "Handle");
    const auto Source = Runtime.FindPropertyInStruct(SpecType.GetAddress(), "SourceObject");
    const auto Items = Runtime.FindPropertyInStruct(ContainerType.GetAddress(), "Items");
    const auto Container = AbilitySystemComponent.GetPropertyAddress("ActivatableAbilities");
    if (Size != 0xc0 || !Ability.IsValid() || !Handle.IsValid() || !Items.IsValid() || !Container) return false;
    const auto ReadItems = [&]() { return Runtime.GetMemory().Read<FScriptArrayView>(Container + Items.Offset); };
    FRemoteAddress PreparedSpec = 0;
    const auto Contains = [&](int32 ExpectedHandle) {
        const auto Array = ReadItems();
        if (Array.ArrayNum < 0 || Array.ArrayNum > 4096) return false;
        for (int32 Index = 0; Index < Array.ArrayNum; ++Index) {
            const auto Entry = Array.Data + static_cast<uint64>(Index) * Size;
            const auto CDO = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Entry + Ability.Offset));
            if (CDO.GetClass() == AbilityClass && (ExpectedHandle < 0 || Runtime.GetMemory().Read<int32>(Entry + Handle.Offset) == ExpectedHandle)) {
                if (SourceObject && Source.IsValid() && PreparedSpec) return Runtime.GetMemory().Write<uint64>(Entry + Source.Offset,
                    Runtime.GetMemory().Read<uint64>(PreparedSpec + Source.Offset));
                return true;
            }
        }
        return false;
    };
    const auto Constructor = Image.GetBaseAddress() + Offsets.GameplayAbilitySpecConstructor;
    const auto Give = Image.GetBaseAddress() + Offsets.AbilitySystemGiveAbility;
    if (Image.FindDeclaredFunctionStart(Constructor) != Constructor || Image.FindDeclaredFunctionStart(Give) != Give) return false;
    const auto Spec = Runtime.AcquireScratch(Size);
    if (!Spec) return false;
    auto& Bridge = Runtime.GetBridge();
    Bridge.CallFunction(Constructor, {Spec, AbilityClass.GetAddress(), 1, static_cast<uint64>(InvalidIndex),
        SourceObject ? SourceObject.GetAddress() : AbilitySystemComponent.GetAddress()});
    if (!Bridge.WasLastCallSuccessful()) return false;
    PreparedSpec = Spec; // the constructor also encodes SourceObject's weak reference
    if (Contains(InvalidIndex)) return true;
    const auto GrantedHandle = static_cast<int32>(Bridge.CallFunction(Give, {AbilitySystemComponent.GetAddress(), Spec}));
    return Bridge.WasLastCallSuccessful() && GrantedHandle >= 0 && Contains(GrantedHandle);
#else
    const FRemoteAddress GiveAbility = EngineRuntime->GetFunctions().AbilitySystemGiveAbility;

    if (GiveAbility == InvalidRemoteAddress)
    {
        return false;
    }

    const FRemoteAddress SpecStorage = Runtime.AcquireScratch(GameplayAbilitySpecSize);
    const FRemoteAddress HandleStorage = Runtime.AcquireScratch(sizeof(int32) * 2);

    if (SpecStorage == InvalidRemoteAddress || HandleStorage == InvalidRemoteAddress)
    {
        return false;
    }

    Runtime.GetMemory().Write<FRemoteAddress>(SpecStorage + GameplayAbilitySpecAbilityOffset, AbilityClass.GetAddress());
    Runtime.GetMemory().Write<int32>(SpecStorage + GameplayAbilitySpecLevelOffset, 1);
    Runtime.GetMemory().Write<int32>(SpecStorage + GameplayAbilitySpecInputIdOffset, InvalidIndex);
    Runtime.GetMemory().Write<FRemoteAddress>(SpecStorage + GameplayAbilitySpecSourceObjectOffset, AbilitySystemComponent.GetAddress());

    Runtime.GetBridge().CallFunction(GiveAbility, { AbilitySystemComponent.GetAddress(), HandleStorage, SpecStorage });
    return true;
#endif
}

bool FFortAbilityGrantor::ClearAbility(const FObjectHandle& AbilitySystemComponent, const FObjectHandle& AbilityClass, bool bForce) const
{
    if (!AbilitySystemComponent || !AbilityClass || EngineRuntime == nullptr)
    {
        return false;
    }

#if FORT_PLATFORM_MAC
    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    const auto& Image = Runtime.GetImage();
    const auto SpecType = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpec");
    const auto ContainerType = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpecContainer");
    if (Image.GetBuildIdentifier() != Offsets.MachObjectUUID || !Offsets.AbilitySystemClearAbility || !SpecType || !ContainerType) return false;
    const auto Size = Runtime.GetMemory().Read<int32>(SpecType.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
    const auto Ability = Runtime.FindPropertyInStruct(SpecType.GetAddress(), "Ability");
    const auto Handle = Runtime.FindPropertyInStruct(SpecType.GetAddress(), "Handle");
    const auto Active = Runtime.FindPropertyInStruct(SpecType.GetAddress(), "ActiveCount");
    const auto Items = Runtime.FindPropertyInStruct(ContainerType.GetAddress(), "Items");
    const auto Container = AbilitySystemComponent.GetPropertyAddress("ActivatableAbilities");
    if (Size != 0xc0 || !Ability.IsValid() || !Handle.IsValid() || !Active.IsValid() || !Items.IsValid() || !Container) return false;
    const auto Clear = Image.GetBaseAddress() + Offsets.AbilitySystemClearAbility;
    if (Image.FindDeclaredFunctionStart(Clear) != Clear) return false;
    // Collect the handles first: ClearAbility moves the last spec into the slot
    // of the one it removes.
    const auto Array = Runtime.GetMemory().Read<FScriptArrayView>(Container + Items.Offset);
    if (Array.ArrayNum < 0 || Array.ArrayNum > 4096) return false;
    std::vector<int32> Handles;
    bool bKept = false;
    for (int32 Index = 0; Index < Array.ArrayNum; ++Index)
    {
        const auto Entry = Array.Data + static_cast<uint64>(Index) * Size;
        if (Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Entry + Ability.Offset)).GetClass() != AbilityClass) continue;
        if (!bForce && Runtime.GetMemory().Read<uint8>(Entry + Active.Offset)) { bKept = true; continue; }
        Handles.push_back(Runtime.GetMemory().Read<int32>(Entry + Handle.Offset));
    }
    if (Handles.empty()) return !bKept;
    const auto HandleStorage = Runtime.AcquireScratch(sizeof(int32));
    if (!HandleStorage) return false;
    auto& Bridge = Runtime.GetBridge();
    for (const int32 Value : Handles)
    {
        if (!Runtime.GetMemory().Write<int32>(HandleStorage, Value)) return false;
        Bridge.CallFunction(Clear, {AbilitySystemComponent.GetAddress(), HandleStorage});
        if (!Bridge.WasLastCallSuccessful()) return false;
    }
    return !bKept;
#else
    (void)bForce;
    return false;
#endif
}

bool FFortAbilityGrantor::GrantAbilitySet(const AFortPlayerPawnAthena& Pawn, std::string_view AbilitySetPath) const
{
    if (!Pawn || EngineRuntime == nullptr)
    {
        return false;
    }

    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();

    const FObjectHandle AbilitySet = Runtime.FindOrLoadObject(AbilitySetPath);
    if (!AbilitySet)
    {
        return false;
    }

    const FObjectHandle AbilitySystemComponent = Pawn.GetAbilitySystemComponent();
    if (!AbilitySystemComponent)
    {
        return false;
    }

    const FScriptArrayView GrantedAbilities = AbilitySet.GetArrayProperty("GameplayAbilities");

    int32 GrantedCount = 0;

    for (int32 Index = 0; Index < GrantedAbilities.ArrayNum; ++Index)
    {
        const FObjectHandle AbilityClass = AbilitySet.GetArrayElementAsObject("GameplayAbilities", Index);
        if (!AbilityClass)
        {
            continue;
        }

        if (GrantSingleAbility(AbilitySystemComponent, AbilityClass))
        {
            ++GrantedCount;
        }
    }

    return GrantedCount > 0;
}

bool FFortAbilityGrantor::ApplyAthenaAbilities(const AFortPlayerPawnAthena& Pawn) const
{
    if (!Pawn || EngineRuntime == nullptr)
    {
        return false;
    }

    int32 AppliedSets = 0;

    for (const std::string& AbilitySetPath : GetProfileAbilitySets())
    {
        if (GrantAbilitySet(Pawn, AbilitySetPath))
        {
            ++AppliedSets;
        }
    }

    UE_LOG_DISPLAY("Abilities", "Applied " + std::to_string(AppliedSets) + " ability sets to " + Pawn.GetObject().GetName());
    return AppliedSets > 0;
}

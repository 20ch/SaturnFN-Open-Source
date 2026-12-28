#include "FortniteGame/Public/Player/FortPlayerBootstrap.h"
#include "FortniteGame/Public/AI/FortAIPresentation.h"
#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Gameplay/FortGuestSmoothing.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"

#include <cstring>
#include <algorithm>

#if FORT_PLATFORM_MAC
namespace
{
    using namespace FortAssets;

    constexpr int32 MaxSoftArrayElements = 32;

    std::vector<FObjectHandle> CollectCharacterParts(const FUnrealRuntime& Runtime, const FObjectHandle& Character)
    {
        std::vector<FObjectHandle> Parts;
        const auto Direct = Character.GetArrayProperty("CharacterParts");
        for (int32 Index = 0; Index < Direct.ArrayNum && Index < MaxSoftArrayElements; ++Index) {
            const auto Part = Character.GetArrayElementAsObject("CharacterParts", Index);
            if (Part.IsA("CustomCharacterPart")) Parts.push_back(Part);
        }
        const FObjectHandle Hero = Character.GetObjectProperty("HeroDefinition");
        const FObjectHandle SpecializationClass = Runtime.FindClass("FortHeroSpecialization");
        const FObjectHandle PartClass = Runtime.FindClass("CustomCharacterPart");
        if (!Hero || !SpecializationClass || !PartClass)
        {
            return Parts;
        }

        const FScriptArrayView Specializations = Hero.GetArrayProperty("Specializations");
        for (int32 Index = 0; Index < Specializations.ArrayNum && Index < MaxSoftArrayElements; ++Index)
        {
            const FObjectHandle Specialization = ResolveSoftObject(Runtime, Specializations.Data + Index * SoftObjectPtrSize, SpecializationClass);
            if (!Specialization)
            {
                continue;
            }

            const FScriptArrayView CharacterParts = Specialization.GetArrayProperty("CharacterParts");
            for (int32 PartIndex = 0; PartIndex < CharacterParts.ArrayNum && PartIndex < MaxSoftArrayElements; ++PartIndex)
            {
                if (const FObjectHandle Part = ResolveSoftObject(Runtime, CharacterParts.Data + PartIndex * SoftObjectPtrSize, PartClass))
                {
                    Parts.push_back(Part);
                }
            }
        }

        return Parts;
    }

    void ApplyPartVariants(const FUnrealRuntime& Runtime, const FObjectHandle& Definition,
        const std::map<std::string, std::string>& Selections, std::vector<FObjectHandle>& Parts)
    {
        const auto Type = Runtime.FindObject("/Script/FortniteGame.PartVariantDef");
        if (!Type) return;
        const int32 Stride = Runtime.GetMemory().Read<int32>(Type.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        const auto Tag = Runtime.FindPropertyInStruct(Type.GetAddress(), "CustomizationVariantTag");
        const auto List = Runtime.FindPropertyInStruct(Type.GetAddress(), "VariantParts");
        if (Stride <= 0 || !Tag.IsValid() || !List.IsValid()) return;
        const auto Variants = Definition.GetArrayProperty("ItemVariants");
        for (int32 Index = 0; Index < Variants.ArrayNum && Index < 32; ++Index) {
            const auto Variant = Definition.GetArrayElementAsObject("ItemVariants", Index);
            if (!Variant.IsA("FortCosmeticCharacterPartVariant")) continue;
            const auto Channel = Runtime.GetNameString(Variant.GetProperty<FName>("VariantChannelTag"));
            for (const auto& [SelectedChannel, SelectedTag] : Selections) {
                if (Channel != "Cosmetics.Variant.Channel." + SelectedChannel) continue;
                const auto Options = Variant.GetArrayProperty("PartOptions");
                for (int32 Option = 0; Options.Data && Option < Options.ArrayNum && Option < 256; ++Option) {
                    const auto Address = Options.Data + static_cast<uint64>(Option) * Stride;
                    if (Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Address + Tag.Offset)) != "Cosmetics.Variant.Property." + SelectedTag) continue;
                    const auto Replacements = Runtime.GetMemory().Read<FScriptArrayView>(Address + List.Offset);
                    for (int32 P = 0; Replacements.Data && P < Replacements.ArrayNum && P < MaxSoftArrayElements; ++P) {
                        const auto Part = ResolveSoftObject(Runtime, Replacements.Data + P * SoftObjectPtrSize, Runtime.FindClass("CustomCharacterPart"));
                        if (!Part) continue;
                        const auto PartType = Part.GetProperty<uint8>("CharacterPartType");
                        std::erase_if(Parts, [&](const FObjectHandle& Existing) { return Existing.GetProperty<uint8>("CharacterPartType") == PartType; });
                        Parts.push_back(Part);
                    }
                }
            }
        }
    }

    // Storage retained by a native TArray must use the game's allocator.
    bool SetPlainArray(const FUnrealRuntime& Runtime, FRemoteAddress Address, const std::vector<uint8>& Bytes, int32 Count)
    {
        if (!Address || Count < 0) return false;
        auto Array = Runtime.GetMemory().Read<FScriptArrayView>(Address);
        if (Count == 0) return Array.ArrayNum == 0;
        if (Array.ArrayNum < 0 || Array.ArrayMax < Array.ArrayNum || (Array.ArrayMax && !Array.Data)) return false;
        if (Array.ArrayMax < Count) {
            auto& Bridge = Runtime.GetBridge();
            Array.Data = Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + GetActiveBuildProfile().EngineOffsets.MemoryRealloc, {Array.Data, Bytes.size(), 16});
            if (!Bridge.WasLastCallSuccessful() || !Array.Data) return false;
            Array.ArrayMax = Count;
        }
        Array.ArrayNum = Count;
        return Runtime.GetMemory().WriteRaw(Array.Data, Bytes.data(), Bytes.size()) && Runtime.GetMemory().Write(Address, Array);
    }

    bool ApplyVariantChannels(const FUnrealRuntime& Runtime, const FObjectHandle& Target, const FObjectHandle& LoadoutType,
        const std::map<std::string, FObjectHandle>& Definitions, const FPlayerCosmetics& Cosmetics)
    {
        const auto Type = Runtime.FindObject("/Script/FortniteGame.McpVariantChannelInfo");
        if (!Type) return false;
        const int32 Stride = Runtime.GetMemory().Read<int32>(Type.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        const auto Channel = Runtime.FindPropertyInStruct(Type.GetAddress(), "VariantChannelTag");
        const auto Active = Runtime.FindPropertyInStruct(Type.GetAddress(), "ActiveVariantTag");
        const auto Item = Runtime.FindPropertyInStruct(Type.GetAddress(), "ItemVariantIsUsedFor");
        if (Stride <= 0 || !Channel.IsValid() || !Active.IsValid() || !Item.IsValid()) return false;
        std::vector<uint8> Bytes;
        for (const auto& [Member, Selections] : Cosmetics.Variants) {
            const auto Found = Definitions.find(Member);
            if (Found == Definitions.end() || !Found->second) continue;
            for (const auto& [ChannelName, ActiveName] : Selections) {
                const size_t Base = Bytes.size(); Bytes.resize(Base + Stride, 0);
                const FName ChannelTag = Runtime.CreateName("Cosmetics.Variant.Channel." + ChannelName);
                const FName ActiveTag = Runtime.CreateName("Cosmetics.Variant.Property." + ActiveName);
                const auto Definition = Found->second.GetAddress();
                std::memcpy(Bytes.data() + Base + Channel.Offset, &ChannelTag, sizeof(ChannelTag));
                std::memcpy(Bytes.data() + Base + Active.Offset, &ActiveTag, sizeof(ActiveTag));
                std::memcpy(Bytes.data() + Base + Item.Offset, &Definition, sizeof(Definition));
            }
        }
        const auto Loadout = Target.GetPropertyAddress(Target.IsA("FortPlayerPawn") ? "CosmeticLoadout" : "CosmeticLoadoutPC");
        const auto Field = Runtime.FindPropertyInStruct(LoadoutType.GetAddress(), "CharacterVariantChannels");
        if (!Loadout || !Field.IsValid()) return false;
        // Existing entries may own strings. Only fill an empty array, or update
        // its plain tag/object fields while keeping the rest of every entry.
        const auto Existing = Runtime.GetMemory().Read<FScriptArrayView>(Loadout + Field.Offset);
        if (Existing.ArrayNum > 0) {
            const int32 Count = static_cast<int32>(Bytes.size() / Stride);
            if (Existing.ArrayNum != Count) return false;
            for (int32 Index = 0; Index < Count; ++Index) for (const auto& Plain : {Channel, Active, Item})
                if (!Runtime.GetMemory().WriteRaw(Existing.Data + Index * Stride + Plain.Offset, Bytes.data() + Index * Stride + Plain.Offset, Plain.ElementSize)) return false;
            return true;
        }
        return SetPlainArray(Runtime, Loadout + Field.Offset, Bytes, static_cast<int32>(Bytes.size() / Stride));
    }

    // UFortKismetLibrary::ApplyCharacterCosmetics fills the player state's
    // replicated CharacterData, which is what dresses the Athena pawn.
    bool ApplyCharacterCosmetics(const FUnrealRuntime& Runtime, const FObjectHandle& WorldContext, const FObjectHandle& PlayerState,
        const std::vector<FObjectHandle>& Parts)
    {
        const FObjectHandle Library = Runtime.GetClassDefaultObject("FortKismetLibrary");
        const FObjectHandle Function = Library ? Library.FindFunction("ApplyCharacterCosmetics") : FObjectHandle();
        if (!Function || Parts.empty())
        {
            return false;
        }

        std::vector<uint8> Parameters = MakeParameters(Runtime, Function);
        const FPropertyInfo Context = Runtime.FindPropertyInStruct(Function.GetAddress(), "WorldContextObject");
        const FPropertyInfo List = Runtime.FindPropertyInStruct(Function.GetAddress(), "CharacterParts");
        const FPropertyInfo State = Runtime.FindPropertyInStruct(Function.GetAddress(), "PlayerState");
        const FPropertyInfo Applied = Runtime.FindPropertyInStruct(Function.GetAddress(), "bSuccess");
        if (!FitsIn(Parameters, Context, sizeof(FRemoteAddress)) || !FitsIn(Parameters, List, FUnrealLayout::FScriptArray_Size) ||
            !FitsIn(Parameters, State, sizeof(FRemoteAddress)))
        {
            UE_LOG_WARNING("PlayerBootstrap", "Unsupported ApplyCharacterCosmetics parameters");
            return false;
        }

        // The call copies the array; its storage only has to outlive the call.
        const FRemoteAddress Storage = Runtime.AcquireScratch(Parts.size() * sizeof(FRemoteAddress));
        if (Storage == InvalidRemoteAddress)
        {
            return false;
        }

        for (size_t Index = 0; Index < Parts.size(); ++Index)
        {
            Runtime.GetMemory().Write<FRemoteAddress>(Storage + Index * sizeof(FRemoteAddress), Parts[Index].GetAddress());
        }

        const FRemoteAddress ContextAddress = WorldContext.GetAddress();
        const FRemoteAddress StateAddress = PlayerState.GetAddress();
        const FScriptArrayView Array{ Storage, static_cast<int32>(Parts.size()), static_cast<int32>(Parts.size()) };
        std::memcpy(Parameters.data() + Context.Offset, &ContextAddress, sizeof(ContextAddress));
        std::memcpy(Parameters.data() + List.Offset, &Array.Data, sizeof(Array.Data));
        std::memcpy(Parameters.data() + List.Offset + FUnrealLayout::FScriptArray_ArrayNum, &Array.ArrayNum, sizeof(Array.ArrayNum));
        std::memcpy(Parameters.data() + List.Offset + FUnrealLayout::FScriptArray_ArrayMax, &Array.ArrayMax, sizeof(Array.ArrayMax));
        std::memcpy(Parameters.data() + State.Offset, &StateAddress, sizeof(StateAddress));
        if (!Library.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size()))
        {
            return false;
        }

        const bool bReportedSuccess = !Applied.IsValid() || Applied.Offset + Applied.ByteOffset >= static_cast<int32>(Parameters.size()) ||
            (Parameters[Applied.Offset + Applied.ByteOffset] & Applied.FieldMask) != 0;
        // A listen server does not run OnRep for itself.
        PlayerState.InvokeFunction("OnRep_CharacterData");
        return bReportedSuccess;
    }

    // The building pieces and the edit tool. The host bypasses the native login that
    // hands out the game mode's StartingItems; Athena's tool assets back them up.
    bool GrantStartingItems(const FUnrealRuntime& Runtime, const FObjectHandle& GameMode, const FFortInventory& Inventory)
    {
        std::vector<std::pair<FObjectHandle, int32>> Items;
        const FObjectHandle ItemType = Runtime.FindObject("/Script/FortniteGame.ItemAndCount");
        const FScriptArrayView Starting = GameMode ? GameMode.GetArrayProperty("StartingItems") : FScriptArrayView();
        if (ItemType && Starting.Data && Starting.ArrayNum > 0 && Starting.ArrayNum <= 64)
        {
            const int32 Stride = Runtime.GetMemory().Read<int32>(ItemType.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
            const FPropertyInfo Item = Runtime.FindPropertyInStruct(ItemType.GetAddress(), "Item");
            const FPropertyInfo Count = Runtime.FindPropertyInStruct(ItemType.GetAddress(), "Count");
            for (int32 Index = 0; Stride > 0 && Item.IsValid() && Count.IsValid() && Index < Starting.ArrayNum; ++Index)
            {
                const FRemoteAddress Element = Starting.Data + static_cast<uint64>(Index) * Stride;
                Items.emplace_back(Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Element + Item.Offset)), Runtime.GetMemory().Read<int32>(Element + Count.Offset));
            }
        }

        const FObjectHandle DefinitionClass = Runtime.FindClass("FortItemDefinition");
        for (const std::string_view Path : {"/Game/Items/Weapons/BuildingTools/BuildingItemData_Wall.BuildingItemData_Wall",
                 "/Game/Items/Weapons/BuildingTools/BuildingItemData_Floor.BuildingItemData_Floor",
                 "/Game/Items/Weapons/BuildingTools/BuildingItemData_Stair_W.BuildingItemData_Stair_W",
                 "/Game/Items/Weapons/BuildingTools/BuildingItemData_RoofS.BuildingItemData_RoofS",
                 "/Game/Items/Weapons/BuildingTools/EditTool.EditTool"})
        {
            if (const FObjectHandle Definition = FortAssets::LoadAssetPath(Runtime, Path, DefinitionClass))
            {
                Items.emplace_back(Definition, 1);
            }
        }

        bool Success = true;
        for (const auto& [Definition, Count] : Items)
        {
            // The locker pickaxe is granted separately.
            if (!Definition || Count <= 0 || !Definition.IsA("FortItemDefinition") || Definition.IsA("FortWeaponMeleeItemDefinition") ||
                Inventory.FindItemByDefinition(Definition).IsValid())
            {
                continue;
            }
            Success = Inventory.GiveItem(Definition, Count, 1) && Success;
        }
        return Success;
    }

    void ChooseCharacterParts(const FObjectHandle& Pawn, const std::vector<FObjectHandle>& Parts)
    {
        struct FServerChoosePartParameters
        {
            uint8 Part = 0;
            uint8 Padding[7] = {};
            FRemoteAddress ChosenCharacterPart = InvalidRemoteAddress;
        } Parameters;

        for (const FObjectHandle& Part : Parts)
        {
            Parameters.Part = Part.GetProperty<uint8>("CharacterPartType", 0);
            Parameters.ChosenCharacterPart = Part.GetAddress();
            Pawn.InvokeFunction("ServerChoosePart", &Parameters, sizeof(Parameters));
        }
    }
}
#endif

void FFortPlayerBootstrap::Initialize(FEngineRuntime& InEngineRuntime, const FPlayerBootstrapSettings& InSettings)
{
    EngineRuntime = &InEngineRuntime;
    Settings = InSettings;

    AbilityGrantor.Initialize(InEngineRuntime);
}

bool FFortPlayerBootstrap::ApplyNPCCharacter(const FObjectHandle& Pawn, const FObjectHandle& Character, const FObjectHandle& Backpack)
{
#if FORT_PLATFORM_MAC
    if (!Pawn || !Character) return false;
    auto Parts = CollectCharacterParts(Pawn.GetRuntime(), Character);
    if (Parts.empty()) return false;
    if (Backpack) for (const auto& Part : CollectCharacterParts(Pawn.GetRuntime(), Backpack)) {
        const auto PartType = Part.GetProperty<uint8>("CharacterPartType");
        std::erase_if(Parts, [&](const FObjectHandle& Existing) { return Existing.GetProperty<uint8>("CharacterPartType") == PartType; });
        Parts.push_back(Part);
    }
    AFortPlayerStateAthena State(Pawn.GetObjectProperty("Controller").GetObjectProperty("PlayerState"));
    if (State) State.SetHeroType(Character.GetObjectProperty("HeroDefinition"));
    ChooseCharacterParts(Pawn, Parts);
    // ServerChoosePart only fills the player state's CharacterData. The part
    // meshes are built by its OnRep, which a listen server never runs for itself.
    if (State) State.GetObject().InvokeFunction("OnRep_CharacterData");
    Pawn.InvokeFunction("OnRep_CosmeticLoadout");
    return Pawn.InvokeFunction("ApplyCosmeticLoadout");
#else
    return false;
#endif
}

void FFortPlayerBootstrap::SetSettings(const FPlayerBootstrapSettings& InSettings)
{
    Settings = InSettings;
}

const FPlayerBootstrapSettings& FFortPlayerBootstrap::GetSettings() const
{
    return Settings;
}

FObjectHandle FFortPlayerBootstrap::GetPlayerPawnClass() const
{
    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();

    const FObjectHandle BlueprintClass = Runtime.FindClass(GetActiveBuildProfile().AssetPaths.PlayerPawnClassPath);
    if (BlueprintClass)
    {
        return BlueprintClass;
    }

#if FORT_PLATFORM_MAC
    return {}; // Wait for the real Athena blueprint, rather than spawning a base pawn.
#else
    return Runtime.FindClass(GetActiveBuildProfile().AssetPaths.PlayerPawnFallbackClass);
#endif
}

bool FFortPlayerBootstrap::PrepareWarmupIsland() const
{
    if (!EngineRuntime || !EngineRuntime->GetWorld()) return false;
    const auto World = EngineRuntime->GetWorld();
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    if (!World.GetAllActorsOfClass(Runtime.FindClass(GetActiveBuildProfile().AssetPaths.WarmupPlayerStartClass)).empty()) return true;
#if FORT_PLATFORM_MAC
    const auto Reference = Runtime.ReadWeakObjectReference(World.GetObject());
    if (WarmupWorld.ObjectIndex != Reference.ObjectIndex || WarmupWorld.ObjectSerialNumber != Reference.ObjectSerialNumber)
    {
        WarmupWorld = Reference; bWarmupIslandRequested = false;
    }
    if (!bWarmupIslandRequested) for (const auto& Foundation : World.GetAllActorsOfClass(Runtime.FindClass("BuildingFoundation")))
    {
        if (Foundation.GetName() != "Lobby_Foundation") continue;
        // The client module restores SetDynamicFoundationEnabled, so the flood
        // Blueprint enables this foundation and the engine streams the island
        // with its buildings. Wait for its starts instead of loading a copy.
        if (Foundation.GetObjectProperty("LevelStreamInfo"))
        {
            bWarmupIslandRequested = true;
            UE_LOG_DISPLAY("PlayerBootstrap", "Waiting for the LobbyIsland that the flood Blueprint streams in");
            break;
        }
        // Without that module, the setter is a return-only server stub. Supply
        // the replication payload that its client OnRep still implements. Keep
        // the authored transform: the disabled actor's payload is all zeroes.
        const auto Type = Runtime.FindObject("/Script/FortniteGame.DynamicBuildingFoundationRepData");
        const auto Data = Foundation.GetPropertyAddress("DynamicFoundationRepData");
        const auto Enabled = Runtime.FindPropertyInStruct(Type.GetAddress(), "EnabledState");
        const auto Location = Runtime.FindPropertyInStruct(Type.GetAddress(), "Translation");
        const auto Rotation = Runtime.FindPropertyInStruct(Type.GetAddress(), "Rotation");
        if (!Type || !Data || !Enabled.IsValid() || !Location.IsValid() || !Rotation.IsValid()) continue;
        Runtime.GetMemory().Write<FVector>(Data + Location.Offset, AActor(Foundation).GetActorLocation());
        Runtime.GetMemory().Write<FRotator>(Data + Rotation.Offset, AActor(Foundation).GetActorRotation());
        Runtime.GetMemory().Write<uint8>(Data + Enabled.Offset, 1);
        Foundation.SetProperty<uint8>("FoundationEnabledState", 1);
        // The server's POI package selection is stripped too. The authored
        // transform belongs to the season-13 LobbyIsland sublevel.
        const auto& Package = GetActiveBuildProfile().AssetPaths.WarmupIslandLevel;
        Foundation.SetProperty<FName>("LevelToStream", Runtime.CreateName(Package));
        const auto WidePackage = FStringConv::ToWide(Package);
        const int32 Length = static_cast<int32>(FStringConv::ToGameString(WidePackage).size() + 1);
        struct FLoadLevelParameters
        {
            FRemoteAddress World;
            FScriptArrayView LevelName;
            FVector Location;
            FRotator Rotation;
            uint8 Success = 0;
            uint8 Padding[7]{};
            FScriptArrayView Override;
            FRemoteAddress ReturnValue = 0;
        } Parameters{World.GetAddress(), {Runtime.AllocateTransientWideString(WidePackage), Length, Length},
            AActor(Foundation).GetActorLocation(), AActor(Foundation).GetActorRotation(), 0, {}, {}, 0};
        static_assert(sizeof(FLoadLevelParameters) == 80);
        const auto Library = Runtime.GetClassDefaultObject("LevelStreamingDynamic");
        if (!Library.InvokeFunction("LoadLevelInstance", &Parameters, sizeof(Parameters)) || !Parameters.Success || !Parameters.ReturnValue) continue;
        Foundation.SetObjectProperty("LevelStreamInfo", Runtime.MakeHandle(Parameters.ReturnValue));
        if (!Foundation.InvokeFunction("OnRep_DynamicFoundationRepData")) continue;
        bWarmupIslandRequested = true;
        UE_LOG_DISPLAY("PlayerBootstrap", "Requested the native LobbyIsland foundation for warmup");
        break;
    }
#endif
    return false;
}

FVector FFortPlayerBootstrap::ChooseWarmupSpawnLocation(bool* bFoundStart) const
{
    if (bFoundStart != nullptr)
    {
        *bFoundStart = false;
    }

    if (EngineRuntime == nullptr)
    {
        return GetActiveBuildProfile().FallbackSpawnLocation;
    }

    const UWorld World = EngineRuntime->GetWorld();
    if (!World)
    {
        return GetActiveBuildProfile().FallbackSpawnLocation;
    }

    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();
    std::vector<FObjectHandle> Starts = World.GetAllActorsOfClass(Runtime.FindClass(GetActiveBuildProfile().AssetPaths.WarmupPlayerStartClass));
    if (Starts.empty())
    {
        PrepareWarmupIsland();
        return GetActiveBuildProfile().FallbackSpawnLocation;
    }

    const int32 ChosenIndex = RandomStream.RandomRange(0, static_cast<int32>(Starts.size()));
    const AActor ChosenStart(Starts[static_cast<size_t>(ChosenIndex)]);
    const FVector Location = ChosenStart.GetActorLocation();

    UE_LOG_DISPLAY("PlayerBootstrap", "Spawning at " + ChosenStart.GetObject().GetName() + " (" + std::to_string(Starts.size()) + " starts) " +
        std::to_string(static_cast<int32>(Location.X)) + "," + std::to_string(static_cast<int32>(Location.Y)) + "," + std::to_string(static_cast<int32>(Location.Z)));
    if (bFoundStart != nullptr)
    {
        *bFoundStart = true;
    }
    return Location;
}

FVector FFortPlayerBootstrap::ChooseSpawnLocation(const AFortPlayerControllerAthena& Controller, bool* bFoundStart) const
{
    const UWorld World = EngineRuntime != nullptr ? EngineRuntime->GetWorld() : UWorld();
    const FObjectHandle GameMode = World ? World.GetAuthorityGameMode() : FObjectHandle();

    // The game mode's own choice: a warmup start during warmup, as in a real match.
    struct FChoosePlayerStartParameters
    {
        FRemoteAddress Player = InvalidRemoteAddress;
        FRemoteAddress ReturnValue = InvalidRemoteAddress;
    } Parameters;

    Parameters.Player = Controller.GetAddress();
    if (GameMode && Controller && GameMode.InvokeFunction("ChoosePlayerStart", &Parameters, sizeof(Parameters)) &&
        Parameters.ReturnValue != InvalidRemoteAddress)
    {
        const AActor Start(EngineRuntime->GetUnrealRuntime().MakeHandle(Parameters.ReturnValue));
        if (!Start.GetObject().IsA(GetActiveBuildProfile().AssetPaths.WarmupPlayerStartClass))
            return ChooseWarmupSpawnLocation(bFoundStart);
        const FVector Location = Start.GetActorLocation();
        UE_LOG_DISPLAY("PlayerBootstrap", "Game mode chose " + Start.GetObject().GetName() + " at " + std::to_string(static_cast<int32>(Location.X)) + "," +
            std::to_string(static_cast<int32>(Location.Y)) + "," + std::to_string(static_cast<int32>(Location.Z)));
        if (bFoundStart != nullptr)
        {
            *bFoundStart = true;
        }
        return Location;
    }

    return ChooseWarmupSpawnLocation(bFoundStart);
}

bool FFortPlayerBootstrap::ApplyGameplayAbilities(const AFortPlayerPawnAthena& Pawn) const
{
    const bool Applied = AbilityGrantor.ApplyAthenaAbilities(Pawn);
    if (!Applied) UE_LOG_WARNING("PlayerBootstrap", "The pawn has no Athena ability set");
    return Applied;
}

bool FFortPlayerBootstrap::SpawnAndPossess(const AFortPlayerControllerAthena& Controller, const FVector& SpawnLocation) const
{
    if (!Controller || EngineRuntime == nullptr)
    {
        return false;
    }

    const UWorld World = EngineRuntime->GetWorld();
    if (!World)
    {
        return false;
    }

    const FObjectHandle PawnClass = GetPlayerPawnClass();
    if (!PawnClass)
    {
        UE_LOG_ERROR("PlayerBootstrap", "The Athena player pawn class could not be resolved");
        return false;
    }

    AFortPlayerControllerAthena MutableController = Controller;

    AFortPlayerPawnAthena ExistingPawn = Controller.GetPawn();
    if (ExistingPawn)
    {
        ExistingPawn.DestroyActor();
    }

    const FTransform SpawnTransform = FTransform::FromLocation(SpawnLocation);
    const FObjectHandle SpawnedPawn = World.SpawnActor(PawnClass, SpawnTransform, Controller.GetObject());

    if (!SpawnedPawn)
    {
        UE_LOG_ERROR("PlayerBootstrap", "Failed to spawn the player pawn");
        return false;
    }

    AFortPlayerPawnAthena Pawn(SpawnedPawn);
    Pawn.SetOwner(AActor(Controller.GetObject()));
    Pawn.SetNetCullDistanceSquared(0.0f);

    // Possess sends a guest its ClientRestart. The guest's game defers it until its
    // quickbars have replicated, asks the server to resend it meanwhile, then
    // acknowledges the pawn; the server accepts its moves and corrections from then
    // on. Marking the pawn acknowledged here would stop those resends.
    const bool bGuest = Controller.IsRemote();
    // Before Possess: the pawn's prediction data copies these at the guest's first move.
    if (bGuest && !FortGuestSmoothing::Apply(SpawnedPawn))
        UE_LOG_WARNING("PlayerBootstrap", "The host could not smooth this guest's movement");
    MutableController.Possess(Pawn);
    if (MutableController.GetPawn().GetObject() != SpawnedPawn) {
        Pawn.DestroyActor();
        UE_LOG_ERROR("PlayerBootstrap", "The controller did not possess the Athena pawn");
        return false;
    }
    if (!bGuest) MutableController.SetPawn(Pawn);
    else
    {
        FortAI::EnableWeaponHits(SpawnedPawn);
        // The host advances a guest's animation by its moves; the animation budget would drop them.
        FortGuestSmoothing::ApplyAnimation(SpawnedPawn);
    }
    MutableController.SetOverriddenBackpackSize(Settings.BackpackSize);

    Pawn.RemoveMinimumClamps();
    Pawn.SetMaxHealth(Settings.MaxHealth);
    Pawn.SetMaxShield(Settings.MaxShield);
    Pawn.SetHealth(Settings.StartingHealth);
    Pawn.SetShield(Settings.StartingShield);

    if (!Settings.bHealthRegenEnabled)
    {
        Pawn.DisableHealthRegeneration();
    }

    AFortPlayerStateAthena PlayerState = Controller.GetPlayerState();
    if (PlayerState)
    {
        PlayerState.SetHasFinishedLoading(true);
        PlayerState.SetHasStartedPlaying(true);
    }

    ApplyGameplayAbilities(Pawn);
    MutableController.MarkLoadingComplete();
#if FORT_PLATFORM_MAC
    Pawn.SetMovementMode(EMovementMode::Walking, 0);
    Pawn.SetActorHiddenInGame(false);
    ApplyCosmetics(Controller);
    if (!bGuest) {
        auto PawnAddress = Pawn.GetAddress();
        Controller.GetObject().InvokeFunction("ClientRestart", &PawnAddress, sizeof(PawnAddress));
    }
    Controller.GetObject().InvokeFunction("ClientOnPawnSpawned");
#endif

    UE_LOG_DISPLAY("PlayerBootstrap", "Spawned pawn for " + (PlayerState ? PlayerState.GetPlayerName() : std::string("unknown player")));
    return true;
}

bool FFortPlayerBootstrap::SpawnSkydiving(const AFortPlayerControllerAthena& Controller, const FVector& SpawnLocation) const
{
    if (!SpawnAndPossess(Controller, SpawnLocation))
    {
        return false;
    }

    AFortPlayerPawnAthena Pawn = Controller.GetPawn();
    Pawn.SetMovementMode(EMovementMode::Falling, 0);

    struct FBeginSkydivingParameters
    {
        bool bFromBus = true;
    } Parameters;

    return Pawn.GetObject().InvokeFunction("BeginSkydiving", &Parameters, sizeof(Parameters));
}

const FPlayerCosmetics& FFortPlayerBootstrap::CosmeticsFor(const AFortPlayerControllerAthena& Controller) const
{
    // Only human players have an account; bots (AI controllers) wear this bootstrap's locker.
    if (Settings.PlayerCosmetics.empty() || !Controller || !Controller.GetObject().IsA("PlayerController")) return Settings.Cosmetics;
    const std::string AccountId = Controller.GetPlayerState().GetAccountId();
    if (const auto Locker = Settings.PlayerCosmetics.find(AccountId); Locker != Settings.PlayerCosmetics.end()) return Locker->second;
    UE_LOG_WARNING("PlayerBootstrap", "No SaturnFN locker for account " + (AccountId.empty() ? std::string("(unreadable)") : AccountId) +
        "; it wears the host's");
    return Settings.Cosmetics;
}

bool FFortPlayerBootstrap::ApplyCosmetics(const AFortPlayerControllerAthena& Controller) const
{
    if (!Controller || EngineRuntime == nullptr)
    {
        return false;
    }

    AFortPlayerStateAthena PlayerState = Controller.GetPlayerState();
    if (!PlayerState)
    {
        return false;
    }

    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();

#if FORT_PLATFORM_MAC
    // The Mac pawn uses FortAthenaLoadout. CharacterParts is a component
    // pointer on this build, not the six-element inline array used elsewhere.
    const auto LoadoutType = Runtime.FindObject("/Script/FortniteGame.FortAthenaLoadout");
    if (!LoadoutType) return false;
    const std::map<std::string, std::string> Classes = {
        {"Character", "AthenaCharacterItemDefinition"},
        {"Backpack", "AthenaBackpackItemDefinition"},
        {"Pickaxe", "AthenaPickaxeItemDefinition"},
        {"Glider", "AthenaGliderItemDefinition"},
        {"SkyDiveContrail", "AthenaSkyDiveContrailItemDefinition"},
    };
    const auto Pawn = Controller.GetPawn().GetObject();
    const FPlayerCosmetics& Cosmetics = CosmeticsFor(Controller);
    bool Success = true;
    bool CharacterAssigned = false;
    FObjectHandle Character;
    std::map<std::string, FObjectHandle> Definitions;
    std::vector<FRemoteAddress> Dances(6, InvalidRemoteAddress);
    std::vector<FRemoteAddress> Wraps(FortPlayerCosmetics::WrapCount, InvalidRemoteAddress);
    for (const auto& [MemberName, Identifier] : Cosmetics.Ids) {
        const auto Class = Classes.find(MemberName);
        const bool IsDance = FortPlayerCosmetics::IsDanceMember(MemberName);
        const bool IsWrap = FortPlayerCosmetics::IsWrapMember(MemberName);
        if (Class == Classes.end() && !IsDance && !IsWrap) return false;
        FObjectHandle Definition;
        if (!Identifier.empty()) {
            const auto DefinitionClass = Runtime.FindClass(IsDance ? "FortMontageItemDefinitionBase" :
                IsWrap ? "AthenaItemWrapDefinition" : Class->second);
            if (!DefinitionClass) { Success = false; continue; }
            Definition = Runtime.FindObject(Identifier, DefinitionClass);
            if (!Definition) {
                if (const auto Path = Cosmetics.Paths.find(MemberName); Path != Cosmetics.Paths.end())
                    Definition = LoadAssetPath(Runtime, Path->second, DefinitionClass);
            }
            if (!Definition) {
                UE_LOG_WARNING("PlayerBootstrap", "Locker asset is not loaded: " + Identifier);
                Success = false;
                continue;
            }
        }
        Definitions[MemberName] = Definition;
        if (IsWrap) { Wraps[MemberName.back() - '0'] = Definition.GetAddress(); continue; }
        if (IsDance) { Dances[MemberName.back() - '0'] = Definition.GetAddress(); continue; }
        const auto Member = Runtime.FindPropertyInStruct(LoadoutType.GetAddress(), MemberName);
        if (!Member.IsValid() || Member.ElementSize != sizeof(FRemoteAddress)) return false;
        if (MemberName == "Character" && Definition) {
            CharacterAssigned = true;
            Character = Definition;
            const auto Hero = Definition.GetObjectProperty("HeroDefinition");
            if (Hero && Hero.IsA("FortHeroType")) PlayerState.SetHeroType(Hero);
        }
        for (const auto& Target : {Controller.GetObject(), Pawn}) {
            if (!Target) continue;
            const auto Loadout = Target.FindProperty(Target == Pawn ? "CosmeticLoadout" : "CosmeticLoadoutPC");
            if (!Loadout.IsValid() || Member.Offset + Member.ElementSize > Loadout.ElementSize) {
                Success = false;
                continue;
            }
            // Write only the object member; never shallow-copy FString/TArray ownership.
            Success = Runtime.GetMemory().Write<FRemoteAddress>(
                Target.GetAddress() + Loadout.Offset + Member.Offset, Definition.GetAddress()) && Success;
        }
    }
    for (const auto& Target : {Controller.GetObject(), Pawn}) {
        if (!Target) continue;
        Success = ApplyVariantChannels(Runtime, Target, LoadoutType, Definitions, Cosmetics) && Success;
        const auto Loadout = Target.GetPropertyAddress(Target == Pawn ? "CosmeticLoadout" : "CosmeticLoadoutPC");
        // Both targets own their arrays. Keep the seven locker indices, including
        // empty slots, so a new weapon picks its category on every equip.
        const auto SetSlots = [&](const char* Name, const std::vector<FRemoteAddress>& Slots) {
            const auto Field = Runtime.FindPropertyInStruct(LoadoutType.GetAddress(), Name);
            if (!Loadout || !Field.IsValid() || Field.ElementSize != sizeof(FScriptArrayView)) return false;
            std::vector<uint8> Bytes(Slots.size() * sizeof(FRemoteAddress));
            std::memcpy(Bytes.data(), Slots.data(), Bytes.size());
            return SetPlainArray(Runtime, Loadout + Field.Offset, Bytes, static_cast<int32>(Slots.size()));
        };
        Success = SetSlots("Dances", Dances) && Success;
        Success = SetSlots("ItemWraps", Wraps) && Success;
    }
    if (CharacterAssigned) {
        const auto Flag = Runtime.FindPropertyInStruct(LoadoutType.GetAddress(), "bIsDefaultCharacter");
        for (const auto& Target : {Controller.GetObject(), Pawn}) {
            if (!Target || !Flag.IsValid() || Flag.ElementSize != 1) continue;
            const auto Loadout = Target.FindProperty(Target == Pawn ? "CosmeticLoadout" : "CosmeticLoadoutPC");
            if (!Loadout.IsValid() || Flag.Offset + Flag.ByteOffset >= Loadout.ElementSize) { Success = false; continue; }
            const auto Address = Target.GetAddress() + Loadout.Offset + Flag.Offset + Flag.ByteOffset;
            uint8 Byte = 0;
            if (!Runtime.GetMemory().ReadRaw(Address, &Byte, sizeof(Byte))) { Success = false; continue; }
            Byte &= ~Flag.FieldMask;
            Success = Runtime.GetMemory().Write<uint8>(Address, Byte) && Success;
        }
    }
    if (Pawn) {
        Success = Pawn.InvokeFunction("OnRep_CosmeticLoadout") && Success;
    }
    // The loadout only covers the pickaxe, glider and the like; the outfit itself
    // is the hero's character parts.
    if (Character) {
        auto Parts = CollectCharacterParts(Runtime, Character);
        if (const auto Selected = Cosmetics.Variants.find("Character"); Selected != Cosmetics.Variants.end())
            ApplyPartVariants(Runtime, Character, Selected->second, Parts);
        if (const auto Backpack = Definitions.find("Backpack"); Backpack != Definitions.end() && Backpack->second) {
            auto BackpackParts = CollectCharacterParts(Runtime, Backpack->second);
            if (const auto Selected = Cosmetics.Variants.find("Backpack"); Selected != Cosmetics.Variants.end())
                ApplyPartVariants(Runtime, Backpack->second, Selected->second, BackpackParts);
            for (const auto& Part : BackpackParts) {
                const auto PartType = Part.GetProperty<uint8>("CharacterPartType");
                std::erase_if(Parts, [&](const FObjectHandle& Existing) { return Existing.GetProperty<uint8>("CharacterPartType") == PartType; });
                Parts.push_back(Part);
            }
        }
        const auto World = EngineRuntime->GetWorld();
        bool Dressed = ApplyCharacterCosmetics(Runtime, World.GetObject(), PlayerState.GetObject(), Parts);
        if (!Dressed && Pawn && !Parts.empty()) {
            ChooseCharacterParts(Pawn, Parts);
            Dressed = true;
        }
        if (Pawn) UE_LOG_DISPLAY("PlayerBootstrap", Character.GetName() + ": " + std::to_string(Parts.size()) + " character parts, " +
            (Dressed ? "applied" : "not applied"));
        Success = Dressed && Success;
    }
    if (Pawn) Success = Pawn.InvokeFunction("ApplyCosmeticLoadout") && Success;
    return Success;
#else
    const FObjectHandle GameInstance = EngineRuntime->GetGameInstance();
    if (GameInstance)
    {
        const FObjectHandle RegisteredPlayer = GameInstance.GetArrayElementAsObject("RegisteredPlayers", 0);
        if (RegisteredPlayer)
        {
            const FObjectHandle MenuHero = RegisteredPlayer.GetObjectProperty("AthenaMenuHeroDef");
            if (MenuHero)
            {
                struct FGetHeroTypeParameters
                {
                    FRemoteAddress ReturnValue = InvalidRemoteAddress;
                } Parameters;

                if (MenuHero.InvokeFunction("GetHeroTypeBP", &Parameters, sizeof(Parameters)))
                {
                    PlayerState.SetHeroType(Runtime.MakeHandle(Parameters.ReturnValue));
                }
            }
        }
    }

    const FObjectHandle HeadPart = Runtime.FindOrLoadObject(GetActiveBuildProfile().AssetPaths.DefaultHeadPart);
    const FObjectHandle BodyPart = Runtime.FindOrLoadObject(GetActiveBuildProfile().AssetPaths.DefaultBodyPart);

    if (HeadPart)
    {
        PlayerState.SetCharacterPart(EFortCustomPartType::Head, HeadPart);
    }

    if (BodyPart)
    {
        PlayerState.SetCharacterPart(EFortCustomPartType::Body, BodyPart);
    }

    PlayerState.ApplyCharacterParts();
    return true;
#endif
}

bool FFortPlayerBootstrap::ResetForAircraft(const AFortPlayerControllerAthena& Controller, bool bKeepPermanentItems) const
{
    const FFortInventory Inventory(Controller);
    if (!Inventory.IsValid()) return false;
    uint8 Mode = 0;
    const auto Pawn = Controller.GetPawn();
    if (Pawn) Pawn.GetObject().InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
    Inventory.ClearInventory(bKeepPermanentItems);
    if (Pawn)
    {
        auto PlayerPawn = Pawn;
        PlayerPawn.SetHealth(Settings.StartingHealth);
        PlayerPawn.SetShield(Settings.StartingShield);
    }
    return ApplyStartingLoadout(Controller);
}

bool FFortPlayerBootstrap::ApplyStartingLoadout(const AFortPlayerControllerAthena& Controller, bool bEquipPickaxe) const
{
    if (!Controller)
    {
        return false;
    }

    const FFortInventory Inventory(Controller);
    if (!Inventory.IsValid())
    {
        UE_LOG_WARNING("PlayerBootstrap", "The joining player has no world inventory component");
        return false;
    }

    std::vector<std::string> Loadout = Settings.StartingLoadout;
    if (Loadout.empty())
    {
        Loadout.push_back(GetActiveBuildProfile().AssetPaths.DefaultPickaxe);
    }

    bool Success = true;
#if FORT_PLATFORM_MAC
    const FPlayerCosmetics& Cosmetics = CosmeticsFor(Controller);
    if (const auto Selected = Cosmetics.Ids.find("Pickaxe"); Selected != Cosmetics.Ids.end() && !Selected->second.empty()) {
        const auto& Runtime = Controller.GetRuntime();
        const auto Cosmetic = Runtime.FindObject(Selected->second, Runtime.FindClass("AthenaPickaxeItemDefinition"));
        const auto Weapon = Cosmetic.GetObjectProperty("WeaponDefinition");
        if (Weapon && Weapon.IsA("FortWeaponMeleeItemDefinition")) {
            // Replace the generic harvesting tool with the selected one, but keep
            // it when the selected one cannot be granted.
            if (Inventory.FindItemByDefinition(Weapon).IsValid() || Inventory.GiveItem(Weapon, 1, 1))
                std::erase(Loadout, GetActiveBuildProfile().AssetPaths.DefaultPickaxe);
            else
                UE_LOG_WARNING("PlayerBootstrap", "Keeping the default pickaxe because " + Weapon.GetName() + " was not granted");
        } else {
            UE_LOG_WARNING("PlayerBootstrap", "The locker pickaxe " + Selected->second + " has no melee weapon definition");
        }
    }
#endif
    Success = Inventory.ApplyDefaultLoadout(Loadout) && Success;
#if FORT_PLATFORM_MAC
    if (EngineRuntime != nullptr)
    {
        Success = GrantStartingItems(Controller.GetRuntime(), EngineRuntime->GetWorld().GetAuthorityGameMode(), Inventory) && Success;
    }
#endif

    return (!bEquipPickaxe || EquipStartingPickaxe(Controller)) && Success;
}

bool FFortPlayerBootstrap::EquipStartingPickaxe(const AFortPlayerControllerAthena& Controller) const
{
    const FFortInventory Inventory(Controller);
    const FFortItemEntryView Pickaxe = Inventory.FindFirstItemOfClass("FortniteGame.FortWeaponMeleeItemDefinition");
    if (!Pickaxe.IsValid())
    {
        UE_LOG_WARNING("PlayerBootstrap", "No pickaxe is in the inventory (" + std::to_string(Inventory.GetItemCount()) + " entries)");
        return false;
    }

    if (!Inventory.EquipItem(Pickaxe.ItemGuid)) return false;
    if (!Controller.GetObject().IsA("FortAthenaAIBotController"))
    {
        AFortPlayerControllerAthena MutableController = Controller;
        MutableController.ActivateQuickBarSlot(EFortQuickBars::Primary, 0);
    }

    return true;
}

#include "FortniteGame/Public/Gameplay/FortLoot.h"
#include "FortniteGame/Public/Gameplay/FortChugSplash.h"
#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Gameplay/FortPickupRules.h"
#include "FortniteGame/Public/Gameplay/FortWaterSurface.h"
#include "Runtime/Core/Public/Containers/StringConv.h"

#include <cstring>
#include <iterator>

namespace
{
    // A request without a usable flight time gets a short one; the landed pickup
    // lingers this long before it is destroyed.
    constexpr float DefaultPickupFlyTime = 0.4f;
    constexpr float PickupLandingDelay = 0.25f;
    constexpr float PickupTossFlyTime = 0.7f;

    // What the server answers to a pickup request. OnRep_PickupLocationData flies
    // the pickup to its target and, for the local pawn, starts the pickup
    // animation. PickupGuid stays empty: the inventory is updated by the host.
    // Returns the flight time.
    float StartPickupFlight(const FUnrealRuntime& Runtime, const FObjectHandle& Pickup, const FObjectHandle& Pawn, FRemoteAddress Request)
    {
        const FRemoteMemory& Memory = Runtime.GetMemory();
        const FObjectHandle RequestType = Runtime.FindObject("/Script/FortniteGame.FortPickupRequestInfo");
        const FObjectHandle LocationType = Runtime.FindObject("/Script/FortniteGame.FortPickupLocationData");
        const FRemoteAddress Location = Pickup.GetPropertyAddress("PickupLocationData");
        const auto RequestField = [&](std::string_view Name) { return RequestType ? Runtime.FindPropertyInStruct(RequestType.GetAddress(), Name) : FPropertyInfo(); };
        const auto LocationField = [&](std::string_view Name) { return LocationType ? Runtime.FindPropertyInStruct(LocationType.GetAddress(), Name) : FPropertyInfo(); };

        const FPropertyInfo RequestFlyTime = RequestField("FlyTime");
        const FPropertyInfo RequestDirection = RequestField("Direction");
        const FPropertyInfo RequestSound = RequestField("bPlayPickupSound");
        float FlyTime = Request && RequestFlyTime.IsValid() ? Memory.Read<float>(Request + RequestFlyTime.Offset) : 0.0f;
        if (!std::isfinite(FlyTime) || FlyTime <= 0.0f || FlyTime > 2.0f) FlyTime = DefaultPickupFlyTime;
        const FVector Direction = Request && RequestDirection.IsValid() ? Memory.Read<FVector>(Request + RequestDirection.Offset) : FVector();
        const bool bPlaySound = !Request || (RequestSound.IsValid() &&
            (Memory.Read<uint8>(Request + RequestSound.Offset + RequestSound.ByteOffset) & RequestSound.FieldMask) != 0);

        const FPropertyInfo Target = LocationField("PickupTarget");
        const FPropertyInfo Owner = LocationField("ItemOwner");
        const FPropertyInfo Time = LocationField("FlyTime");
        const FPropertyInfo StartDirection = LocationField("StartDirection");
        const FPropertyInfo Sound = LocationField("bPlayPickupSound");
        if (!Location || !Target.IsValid() || !Owner.IsValid() || !Time.IsValid())
        {
            return FlyTime;
        }

        Memory.Write<FRemoteAddress>(Location + Target.Offset, Pawn.GetAddress());
        Memory.Write<FRemoteAddress>(Location + Owner.Offset, Pawn.GetAddress());
        Memory.Write<float>(Location + Time.Offset, FlyTime);
        if (StartDirection.IsValid() && std::isfinite(Direction.X) && std::isfinite(Direction.Y) && std::isfinite(Direction.Z))
        {
            Memory.Write<FVector>(Location + StartDirection.Offset, Direction);
        }
        if (Sound.IsValid())
        {
            const FRemoteAddress Flags = Location + Sound.Offset + Sound.ByteOffset;
            const uint8 Value = Memory.Read<uint8>(Flags);
            Memory.Write<uint8>(Flags, bPlaySound ? (Value | Sound.FieldMask) : (Value & ~Sound.FieldMask));
        }
        Pickup.InvokeFunction("OnRep_PickupLocationData");
        return FlyTime;
    }

    // FStructProperty::Struct on the Mac FProperty layout.
    constexpr int32 StructPropertyTypeOffset = 0x78;

    uint64 NameKey(FName Name)
    {
        return (static_cast<uint64>(static_cast<uint32>(Name.ComparisonIndex)) << 32) | static_cast<uint32>(Name.Number);
    }

    // The TSparseArray behind TSet and TMap: element data, then an allocation bit
    // array that keeps four inline words until it outgrows 128 elements.
    struct FSparseArrayView
    {
        FRemoteAddress Data = InvalidRemoteAddress;
        int32 Num = 0;
        int32 Max = 0;
        uint32 InlineFlags[4] = {};
        FRemoteAddress SecondaryFlags = InvalidRemoteAddress;
        int32 NumBits = 0;
        int32 MaxBits = 0;
        int32 FirstFreeIndex = 0;
        int32 NumFreeIndices = 0;
    };
    static_assert(sizeof(FSparseArrayView) == 0x38);

    // Allocated elements of a TMap whose pair and hash links take 24 bytes: an FName
    // key with an FName or pointer value.
    std::vector<FRemoteAddress> ReadMapElements(const FRemoteMemory& Memory, FRemoteAddress Map)
    {
        constexpr int32 ElementSize = 24;
        std::vector<FRemoteAddress> Elements;
        const auto Array = Memory.Read<FSparseArrayView>(Map);
        if (!Array.Data || Array.Num <= 0 || Array.Num > 200000 || Array.Num > Array.Max || Array.NumBits < Array.Num)
        {
            return Elements;
        }

        std::vector<uint32> Flags(static_cast<size_t>((Array.Num + 31) / 32));
        if (Array.SecondaryFlags)
        {
            if (!Memory.ReadRaw(Array.SecondaryFlags, Flags.data(), Flags.size() * sizeof(uint32))) return Elements;
        }
        else if (Flags.size() <= 4)
        {
            std::memcpy(Flags.data(), Array.InlineFlags, Flags.size() * sizeof(uint32));
        }
        else
        {
            return Elements;
        }

        for (int32 Index = 0; Index < Array.Num; ++Index)
        {
            if ((Flags[static_cast<size_t>(Index / 32)] >> (Index % 32)) & 1u)
            {
                Elements.push_back(Array.Data + static_cast<uint64>(Index) * ElementSize);
            }
        }
        return Elements;
    }

    struct FDataTableRows
    {
        FRemoteAddress RowStruct = InvalidRemoteAddress;
        int32 RowSize = 0;
        std::vector<FRemoteAddress> Rows;
    };

    // UDataTable::RowMap, a TMap<FName, uint8*>, directly follows the reflected RowStruct.
    FDataTableRows ReadDataTableRows(const FObjectHandle& Table, std::string_view ExpectedRowStruct)
    {
        FDataTableRows Result;
        const FUnrealRuntime& Runtime = Table.GetRuntime();
        const FPropertyInfo Property = Table.FindProperty("RowStruct");
        if (!Property.IsValid())
        {
            return Result;
        }

        Result.RowStruct = Runtime.GetMemory().ReadPointer(Table.GetAddress() + Property.Offset);
        const FObjectHandle Struct = Runtime.MakeHandle(Result.RowStruct);
        if (!Struct || Struct.GetName() != ExpectedRowStruct)
        {
            UE_LOG_WARNING("Loot", Table.GetName() + " does not hold " + std::string(ExpectedRowStruct) + " rows");
            return Result;
        }

        Result.RowSize = Runtime.GetMemory().Read<int32>(Result.RowStruct + Runtime.GetLayout().UStruct_PropertiesSize);
        if (Result.RowSize <= 0 || Result.RowSize > 4096)
        {
            return Result;
        }

        for (const FRemoteAddress Element : ReadMapElements(Runtime.GetMemory(), Table.GetAddress() + Property.Offset + sizeof(FRemoteAddress)))
        {
            if (const FRemoteAddress Row = Runtime.GetMemory().ReadPointer(Element + sizeof(FName)))
            {
                Result.Rows.push_back(Row);
            }
        }
        return Result;
    }

    template<typename ValueType>
    ValueType ReadField(const std::vector<uint8>& Row, int32 Offset)
    {
        ValueType Value{};
        if (Offset >= 0 && static_cast<size_t>(Offset) + sizeof(ValueType) <= Row.size())
        {
            std::memcpy(&Value, Row.data() + Offset, sizeof(ValueType));
        }
        return Value;
    }

    template<typename ValueType>
    std::vector<ValueType> ReadArrayField(const FRemoteMemory& Memory, const std::vector<uint8>& Row, int32 Offset)
    {
        const auto View = ReadField<FScriptArrayView>(Row, Offset);
        std::vector<ValueType> Values;
        if (!View.Data || View.ArrayNum <= 0 || View.ArrayNum > 64)
        {
            return Values;
        }

        Values.resize(static_cast<size_t>(View.ArrayNum));
        if (!Memory.ReadRaw(View.Data, Values.data(), Values.size() * sizeof(ValueType)))
        {
            Values.clear();
        }
        return Values;
    }
}

void FFortLoot::Reset(bool bKeepWorldHooks)
{
    if (!bKeepWorldHooks)
    {
        if (Engine)
        {
            const auto& Runtime = Engine->GetUnrealRuntime();
            for (const auto& [Slot, Channel] : ContainerHooks) Runtime.GetBridge().RemoveHook(Channel);
            for (const auto& Hook : LootFunctionHooks)
            {
                Runtime.GetBridge().RemoveHook(Hook.Channel);
                Runtime.GetMemory().Write<uint32>(Hook.Function.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags, Hook.Flags);
            }
        }
        LootFunctionHooks.clear();
        ContainerHooks.clear();
        ScanSchedule = {};
        FloorSpawns.clear();
        KnownFloorSpawns.clear();
    }
    LootedContainers.clear();
    Tables.Reset({}, {});
    bTablesLoaded = false;
    ItemPaths.clear();
    Items.clear();
    TierGroupRedirects.clear();
    FloorPlayerPositions.clear(); FloorCursor = 0; NextFloorPlayerScan = 0;
    GroundPickups.clear(); PickupPlayers.clear(); NextPickupScan = NextPickupTick = 0;
    LastProcessedPickup = InvalidRemoteAddress;
    PendingPickupDiscovery.clear();
    SpawnedPickups.clear();
    SearchedContainers.clear();
}

void FFortLoot::InstallChugSplash()
{
#if FORT_PLATFORM_MAC
    if (!Engine) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
    const auto Class = Runtime.FindOrLoadObject("/Game/Athena/Items/Consumables/ChillBronco/B_Prj_Athena_ChillBronco.B_Prj_Athena_ChillBronco_C");
    const auto Default = Class ? Runtime.FindObject("Default__B_Prj_Athena_ChillBronco_C", Class) : FObjectHandle();
    const auto Function = Default.FindFunction("ReceiveBeginPlay");
    if (!Function || std::any_of(LootFunctionHooks.begin(), LootFunctionHooks.end(), [&](const auto& Hook) { return Hook.Function == Function; })) return;
    const auto Slot = Function.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction;
    if (Runtime.GetMemory().ReadPointer(Slot) != Runtime.GetImage().GetBaseAddress() + 0x4e973d0) return;

    const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
        [this, Class](const FHookInvocation& Hit) {
            const auto Splash = Engine->GetUnrealRuntime().MakeHandle(Hit.IntegerArguments[0]);
            if (!Splash.IsA(Class) || Splash.GetProperty<uint8>("Role") != 3 || Splash.GetBoolProperty("bDummyProjectile"))
                return FHookResponse::ContinueToOriginal();
            const auto Controller = Splash.GetObjectProperty("Instigator").GetObjectProperty("Controller");
            const auto Movement = Splash.GetObjectProperty("ProjectileMovementComponent");
            FRotator View;
            if (Movement && !Movement.GetBoolProperty("bConstrainToPlane") && Controller.IsA("PlayerController") &&
                Controller.InvokeFunction("GetControlRotation", &View, sizeof(View)))
            {
                // Velocity is still zero at BeginPlay. The movement component applies
                // this constraint when the engine supplies the actual launch velocity.
                const auto Normal = FortChugSplash::CorrectionNormal(View.Pitch, AActor(Splash).GetActorRotation());
                if (Normal.SizeSquared() > 0 && Movement.SetProperty("PlaneConstraintNormal", Normal))
                    Movement.SetBoolProperty("bConstrainToPlane", true);
            }
            return FHookResponse::ContinueToOriginal();
        });
    if (Channel != InvalidIndex)
        LootFunctionHooks.push_back({Function, Runtime.GetMemory().Read<uint32>(Function.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags), Channel});
#endif
}

void FFortLoot::InstallThrownConsumablePickup()
{
#if FORT_PLATFORM_MAC
    if (!Engine) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
    const auto Class = Runtime.FindOrLoadObject("/Game/Athena/Items/Consumables/Parents/B_Prj_Athena_Consumable_Thrown.B_Prj_Athena_Consumable_Thrown_C");
    const auto Default = Class ? Runtime.FindObject("Default__B_Prj_Athena_Consumable_Thrown_C", Class) : FObjectHandle();
    const auto Function = Default.FindFunction("OnStop");
    if (!Function || std::any_of(LootFunctionHooks.begin(), LootFunctionHooks.end(), [&](const auto& Hook) { return Hook.Function == Function; })) return;
    const auto Slot = Function.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction;
    if (Runtime.GetMemory().ReadPointer(Slot) != Runtime.GetImage().GetBaseAddress() + 0x4e973d0) return;

    // The projectile stops and plays its effects on Mac, but the Blueprint's
    // world-pickup path does not produce an item in the host world.
    const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
        [this, Class](const FHookInvocation& Hit) {
            const auto& Runtime = Engine->GetUnrealRuntime();
            const auto Projectile = Runtime.MakeHandle(Hit.IntegerArguments[0]);
            if (!Projectile.IsA(Class) || Projectile.GetProperty<uint8>("Role") != 3 ||
                Projectile.GetBoolProperty("bDummyProjectile") || Projectile.GetObjectProperty("Pickup"))
                return FHookResponse::ContinueToOriginal();
            const auto Definition = Projectile.GetObjectProperty("ItemDefinition");
            const auto Position = AActor(Projectile).GetActorLocation() + Projectile.GetProperty<FVector>("SpawnPositionOffset");
            if (Definition.IsA("FortWorldItemDefinition") && FortAI::IsFinite(Position))
            {
                const auto Pickup = SpawnPickup(Definition, 1, 0, Position, Projectile.GetObjectProperty("Instigator"), EFortPickupSource::Player);
                if (Pickup) Projectile.SetObjectProperty("Pickup", Pickup);
            }
            return FHookResponse::ContinueToOriginal();
        });
    if (Channel == InvalidIndex) return;
    const uint32 Flags = Runtime.GetMemory().Read<uint32>(Function.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags);
    LootFunctionHooks.push_back({Function, Flags, Channel});
#endif
}

void FFortLoot::InstallLootEvent(const FObjectHandle& Function, FLootEvent Handler)
{
#if FORT_PLATFORM_MAC
    if (!Function || std::any_of(LootFunctionHooks.begin(), LootFunctionHooks.end(), [&](const auto& Hook) { return Hook.Function == Function; })) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto Slot = Function.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction;
    const auto FlagsAddress = Function.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags;
    const auto Flags = Runtime.GetMemory().Read<uint32>(FlagsAddress);
    if (Runtime.GetMemory().ReadPointer(Slot) != Runtime.GetImage().GetBaseAddress() + 0x4e973d0 ||
        Runtime.GetMemory().Read<uint16>(FlagsAddress + 6) != 0) return;

    const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
        [this, Handler](const FHookInvocation& Hit) {
            const auto& Runtime = Engine->GetUnrealRuntime();
            // A parameterless native exec still consumes EX_EndFunctionParms
            // when the caller is Blueprint bytecode instead of ProcessEvent.
            const auto CodeAddress = Hit.IntegerArguments[1] + 0x20;
            const auto Code = Runtime.GetMemory().ReadPointer(CodeAddress);
            if (Code && Runtime.GetMemory().Read<uint8>(Code) == 0x16)
                Runtime.GetMemory().Write<FRemoteAddress>(CodeAddress, Code + 1);
            (this->*Handler)(Runtime.MakeHandle(Hit.IntegerArguments[0]));
            return FHookResponse::OverrideWith(0);
        });
    if (Channel == InvalidIndex) return;
    if (!Runtime.GetMemory().Write<uint32>(FlagsAddress, Flags | FUnrealLayout::FunctionFlag_Native))
    {
        Runtime.GetBridge().RemoveHook(Channel);
        return;
    }
    LootFunctionHooks.push_back({Function, Flags, Channel});
#endif
}

void FFortLoot::InstallFishing()
{
#if FORT_PLATFORM_MAC
    if (!Engine) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
    const auto Class = Runtime.FindOrLoadObject("/Game/Athena/Items/Consumables/FloppingRabbit/Prj_Athena_FloppingRabbit.Prj_Athena_FloppingRabbit_C");
    if (Class) InstallLootEvent(Runtime.FindObject("Default__Prj_Athena_FloppingRabbit_C", Class).FindFunction("TryCatch"), &FFortLoot::TryCatch);
#endif
}

void FFortLoot::TryCatch(const FObjectHandle& Line)
{
    // Keep the rod's own water detection, bite timer and player input. Only
    // the authoritative bobber can redeem the catch, never its predicted copy.
    if (!Line || Line.GetProperty<uint8>("Role") != 3 || Line.GetBoolProperty("bDummyProjectile") ||
        Line.GetBoolProperty("bActorIsBeingDestroyed") || Line.GetBoolProperty("bProjectileGone") ||
        Line.GetBoolProperty("SpawnedItem")) return;

    if (!SpawnFishingLoot(Line))
    {
        Line.InvokeFunction("HideAndKill");
        return;
    }
    Line.SetBoolProperty("SpawnedItem", true);
    Line.InvokeFunction("ReelIn");
}

bool FFortLoot::SpawnFishingLoot(const FObjectHandle& Line)
{
    if (!Line.GetBoolProperty("CanCatch") || !Line.GetBoolProperty("bStartedFishingSession") ||
        !Line.GetBoolProperty("InWater") || !Line.GetObjectProperty("Wire")) return false;

    const auto Player = Line.GetObjectProperty("Instigator");
    if (!Player || Player != Line.GetObjectProperty("PlayerPawn") || !Player.GetObjectProperty("Controller").IsA("PlayerController") ||
        Player.GetBoolProperty("bIsDBNO") || Player.GetBoolProperty("bIsHiddenForDeath") ||
        Player.GetObjectProperty("TetherComponent").GetObjectProperty("TetherPawn") ||
        !Player.GetObjectProperty("CurrentWeapon").IsA("B_FloppingRabbit_Weap_Athena_C")) return false;

    const auto Spawner = Line.GetObjectProperty("Spawner");
    if (!Spawner.IsA("BGA_Athena_FlopperSpawn_Parent_C") || Spawner.GetBoolProperty("bActorIsBeingDestroyed") ||
        Spawner.GetBoolProperty("MaxUses")) return false;

    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto Start = FortAI::PositionOf(Line);
    const auto End = FortAI::PositionOf(Player);
    if (!FortAI::IsFinite(Start) || !FortAI::IsFinite(End)) return false;
    // Close the bite window before calling back into the game.
    if (!Line.SetBoolProperty("CanCatch", false)) return false;

    // GetLootTier selects the biome and pool for a regular rod (both
    // IsExplosion and IsProFishingRod are false). PickLootDrops is stripped.
    FName Group;
    if (const auto Function = Spawner.FindFunction("GetLootTier"))
    {
        auto Parameters = FortAssets::MakeParameters(Runtime, Function);
        const auto Output = Runtime.FindPropertyInStruct(Function.GetAddress(), "Output_Get");
        if (FortAssets::FitsIn(Parameters, Output, sizeof(Group)) &&
            Spawner.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size()))
            std::memcpy(&Group, Parameters.data() + Output.Offset, sizeof(Group));
    }
    const auto Fallback = Spawner.GetBoolProperty("IsWorldSpawner") ? "Loot_AthenaFlopper_High" : "Loot_AthenaFlopper_Default";
    const auto Drops = RollLoot(Group.IsNone() ? Fallback : Runtime.GetNameString(Group));
    const auto TowardLine = FVector(Start.X - End.X, Start.Y - End.Y, 0);
    const auto Destination = End + TowardLine.GetSafeNormal() * std::min(100.f, TowardLine.Size());
    bool bSpawned = false;
    for (const auto& [Definition, Count] : Drops)
        if (SpawnPickup(Definition, Count, GetClipSize(Definition), Start, {}, EFortPickupSource::Player, &Destination))
            bSpawned = true;
    if (bSpawned) Spawner.InvokeFunction("HandleUseTracking");
    return bSpawned;
}

void FFortLoot::TakeSpawnedPickups(std::vector<FSpawnedPickup>& Out)
{
    Out.insert(Out.end(), SpawnedPickups.begin(), SpawnedPickups.end());
    SpawnedPickups.clear();
}

void FFortLoot::TakeSearchedContainers(std::vector<FSearchedContainer>& Out)
{
    Out.insert(Out.end(), SearchedContainers.begin(), SearchedContainers.end());
    SearchedContainers.clear();
}

void FFortLoot::AddWeaponAmmo(std::vector<std::pair<FObjectHandle, int32>>& Resolved) const
{
    // Athena's weapon package expects the server to add that weapon's reserve
    // ammo. It is not a separate random category in the chest's client table.
    const size_t PackageItems = Resolved.size();
    for (size_t Index = 0; Index < PackageItems; ++Index)
    {
        const auto Definition = Resolved[Index].first;
        if (!Definition.IsA("FortWeaponItemDefinition")) continue;
        const auto Ammo = GetAmmoDefinition(Definition);
        if (!Ammo.IsA("FortAmmoItemDefinition")) continue;
        const int32 Count = GetAmmoDropCount(Ammo);
        const auto Existing = std::find_if(Resolved.begin(), Resolved.end(), [&](const auto& Item) { return Item.first == Ammo; });
        if (Existing != Resolved.end()) Existing->second = std::max(Existing->second, Count);
        else if (Count > 0) Resolved.emplace_back(Ammo, Count);
    }
}

std::vector<std::pair<FObjectHandle, int32>> FFortLoot::RollLoot(std::string_view TierGroup)
{
    std::vector<std::pair<FObjectHandle, int32>> Resolved;
    if (!Engine || !LoadTables()) return Resolved;
    const FName Group = Engine->GetUnrealRuntime().FindName(TierGroup);
    if (Group.IsNone()) return Resolved;
    for (const FLootDrop& Drop : Tables.PickLootDrops(RedirectTierGroup(NameKey(Group)), Random))
        if (const FObjectHandle Definition = ResolveItem(Drop.Item)) Resolved.emplace_back(Definition, Drop.Count);
    AddWeaponAmmo(Resolved);
    return Resolved;
}

bool FFortLoot::LoadTables()
{
    if (bTablesLoaded || !Engine)
    {
        return bTablesLoaded;
    }

    const FUnrealRuntime& Runtime = Engine->GetUnrealRuntime();
    const FRemoteMemory& Memory = Runtime.GetMemory();
    const UWorld World = Engine->GetWorld();
    const FObjectHandle Playlist = AFortGameStateAthena(World.GetGameState()).GetCurrentPlaylist().GetObject();
    const FObjectHandle TableClass = Runtime.FindClass("DataTable");

    // The playlist names its tables as soft references; Athena's client tables otherwise.
    const auto LoadTable = [&](std::string_view Property, std::string_view DefaultPath) {
        const FRemoteAddress Address = Playlist ? Playlist.GetPropertyAddress(Property) : InvalidRemoteAddress;
        const FObjectHandle Table = Address ? FortAssets::ResolveSoftObject(Runtime, Address, TableClass) : FObjectHandle();
        return Table ? Table : FortAssets::LoadAssetPath(Runtime, DefaultPath, TableClass);
    };
    const FObjectHandle TierTable = LoadTable("LootTierData", "/Game/Items/Datatables/AthenaLootTierData_Client.AthenaLootTierData_Client");
    const FObjectHandle PackageTable = LoadTable("LootPackages", "/Game/Items/Datatables/AthenaLootPackages_Client.AthenaLootPackages_Client");
    if (!TierTable || !PackageTable)
    {
        UE_LOG_WARNING("Loot", "The playlist's loot tables could not be loaded");
        return false;
    }

    const auto Offset = [&](FRemoteAddress Struct, std::string_view Name) { return Runtime.FindPropertyInStruct(Struct, Name).Offset; };

    std::vector<FLootTierRow> Tiers;
    const FDataTableRows TierRows = ReadDataTableRows(TierTable, "FortLootTierData");
    if (!TierRows.Rows.empty())
    {
        const int32 GroupOffset = Offset(TierRows.RowStruct, "TierGroup");
        const int32 WeightOffset = Offset(TierRows.RowStruct, "Weight");
        const int32 PackageOffset = Offset(TierRows.RowStruct, "LootPackage");
        const int32 DropsOffset = Offset(TierRows.RowStruct, "NumLootPackageDrops");
        const int32 CategoryWeightsOffset = Offset(TierRows.RowStruct, "LootPackageCategoryWeightArray");
        const int32 CategoryMinimumsOffset = Offset(TierRows.RowStruct, "LootPackageCategoryMinArray");
        const int32 CategoryMaximumsOffset = Offset(TierRows.RowStruct, "LootPackageCategoryMaxArray");
        std::vector<uint8> Row(static_cast<size_t>(TierRows.RowSize));
        for (const FRemoteAddress Address : TierRows.Rows)
        {
            if (!Memory.ReadRaw(Address, Row.data(), Row.size())) continue;
            FLootTierRow Tier;
            Tier.TierGroup = NameKey(ReadField<FName>(Row, GroupOffset));
            Tier.Weight = ReadField<float>(Row, WeightOffset);
            Tier.LootPackage = NameKey(ReadField<FName>(Row, PackageOffset));
            Tier.NumLootPackageDrops = ReadField<float>(Row, DropsOffset);
            Tier.CategoryWeights = ReadArrayField<float>(Memory, Row, CategoryWeightsOffset);
            Tier.CategoryMinimums = ReadArrayField<int32>(Memory, Row, CategoryMinimumsOffset);
            Tier.CategoryMaximums = ReadArrayField<int32>(Memory, Row, CategoryMaximumsOffset);
            Tiers.push_back(std::move(Tier));
        }
    }

    std::vector<FLootPackageRow> Packages;
    const FDataTableRows PackageRows = ReadDataTableRows(PackageTable, "FortLootPackageData");
    if (!PackageRows.Rows.empty())
    {
        const int32 IdOffset = Offset(PackageRows.RowStruct, "LootPackageID");
        const int32 WeightOffset = Offset(PackageRows.RowStruct, "Weight");
        const int32 CountOffset = Offset(PackageRows.RowStruct, "Count");
        const int32 CategoryOffset = Offset(PackageRows.RowStruct, "LootPackageCategory");
        const int32 CallOffset = Offset(PackageRows.RowStruct, "LootPackageCall");
        const int32 ItemOffset = Offset(PackageRows.RowStruct, "ItemDefinition");
        std::vector<uint8> Row(static_cast<size_t>(PackageRows.RowSize));
        for (const FRemoteAddress Address : PackageRows.Rows)
        {
            if (!Memory.ReadRaw(Address, Row.data(), Row.size())) continue;
            FLootPackageRow Package;
            Package.PackageId = NameKey(ReadField<FName>(Row, IdOffset));
            Package.Weight = ReadField<float>(Row, WeightOffset);
            Package.Count = ReadField<int32>(Row, CountOffset);
            Package.Category = ReadField<int32>(Row, CategoryOffset);
            // A package call names another package as a string.
            if (CallOffset >= 0 && ReadField<FScriptArrayView>(Row, CallOffset).ArrayNum > 1)
            {
                const std::string Call = FStringConv::ToNarrow(Runtime.ReadUnrealString(Address + CallOffset));
                Package.PackageCall = Call.empty() ? 0 : NameKey(Runtime.FindName(Call));
            }
            const FName ItemPath = ReadField<FName>(Row, ItemOffset + FortAssets::SoftObjectPathOffset);
            if (ItemOffset >= 0 && !ItemPath.IsNone())
            {
                Package.Item = NameKey(ItemPath);
                ItemPaths[Package.Item] = ItemPath;
            }
            Packages.push_back(Package);
        }
    }

    // Generic container groups map to Athena ones (Loot_Treasure to Loot_AthenaTreasure).
    const FObjectHandle GameMode = World.GetAuthorityGameMode();
    const FRemoteAddress Redirects = GameMode ? GameMode.GetPropertyAddress("RedirectAthenaLootTierGroups") : InvalidRemoteAddress;
    if (Redirects)
    {
        for (const FRemoteAddress Element : ReadMapElements(Memory, Redirects))
        {
            TierGroupRedirects[NameKey(Memory.Read<FName>(Element))] = NameKey(Memory.Read<FName>(Element + sizeof(FName)));
        }
    }

    Tables.Reset(std::move(Tiers), std::move(Packages));
    bTablesLoaded = !Tables.IsEmpty();
    UE_LOG_DISPLAY("Loot", TierTable.GetName() + ": " + std::to_string(Tables.GetTierCount()) + " tier rows, " + PackageTable.GetName() + ": " +
        std::to_string(Tables.GetPackageCount()) + " package rows, " + std::to_string(TierGroupRedirects.size()) + " group redirects");
    return bTablesLoaded;
}

uint64 FFortLoot::RedirectTierGroup(uint64 TierGroup) const
{
    const auto Redirect = TierGroupRedirects.find(TierGroup);
    return Redirect != TierGroupRedirects.end() && Tables.HasTierGroup(Redirect->second) ? Redirect->second : TierGroup;
}

FObjectHandle FFortLoot::ResolveItem(uint64 Item)
{
    const FUnrealRuntime& Runtime = Engine->GetUnrealRuntime();
    // The loot cache lives outside Unreal's GC, just like the Late Game loadout cache.
    if (const auto Found = Items.find(Item); Found != Items.end())
    {
        if (const auto Definition = Runtime.ResolveWeakObjectReference(Found->second)) return Definition;
        Items.erase(Found);
    }
    const auto Path = ItemPaths.find(Item);
    const FObjectHandle Definition = Path == ItemPaths.end() ? FObjectHandle() :
        FortAssets::ResolveAssetPath(Runtime, Path->second, Runtime.FindClass("FortItemDefinition"));
    if (!Definition && Path != ItemPaths.end())
    {
        UE_LOG_WARNING("Loot", "Loot item " + Runtime.GetNameString(Path->second) + " could not be loaded");
    }

    if (Definition) Items[Item] = Runtime.ReadWeakObjectReference(Definition);
    return Definition;
}

void FFortLoot::RefreshHooks(const UWorld& World, bool bNewLevels)
{
#if FORT_PLATFORM_MAC
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (!Engine || !World || (!bNewLevels && !ScanSchedule.IsDue(Now))) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    if (Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID || Offsets.ContainerSpawnLootVirtualIndex < 0) return;
    RefreshSupplyDropHooks(World);
    bool New = false;
    for (const auto Table : World.GetActorVTables(Runtime.FindClass("BuildingContainer"))) {
        const auto Slot = Table + Offsets.ContainerSpawnLootVirtualIndex * sizeof(FRemoteAddress);
        if (ContainerHooks.contains(Slot) || Runtime.GetMemory().ReadPointer(Slot) != Runtime.GetImage().GetBaseAddress() + Offsets.ContainerSpawnLoot) continue;
        const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
            [this](const FHookInvocation& Hit) {
                const auto& Runtime = Engine->GetUnrealRuntime();
                return FHookResponse::OverrideWith(SpawnContainerLoot(Runtime.MakeHandle(Hit.IntegerArguments[0]), Runtime.MakeHandle(Hit.IntegerArguments[1])) ? 1 : 0);
            });
        if (Channel != InvalidIndex) { ContainerHooks.emplace(Slot, Channel); New = true; }
    }
    ScanSchedule.Record(Now, New);
#endif
}

void FFortLoot::DiscoverFloorSpawns(const UWorld& World)
{
#if FORT_PLATFORM_MAC
    if (!Engine || !World) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    std::unordered_map<FRemoteAddress, bool> FloorClasses;
    for (const auto& Container : World.GetAllActorsOfClass(Runtime.FindClass("BuildingContainer")))
    {
        const auto Class = Container.GetClass();
        if (!Class) continue;
        const auto [It, bNewClass] = FloorClasses.try_emplace(Class.GetAddress(), false);
        if (bNewClass) It->second = Class.GetName().find("FloorLoot") != std::string::npos;
        if (!It->second) continue;
        const auto Reference = Runtime.ReadWeakObjectReference(Container);
        const auto Found = KnownFloorSpawns.find(Container.GetAddress());
        if (Found != KnownFloorSpawns.end() && Found->second.ObjectIndex == Reference.ObjectIndex &&
            Found->second.ObjectSerialNumber == Reference.ObjectSerialNumber) continue;
        KnownFloorSpawns[Container.GetAddress()] = Reference;
        FloorSpawns.push_back({Reference, AActor(Container).GetActorLocation()});
    }
#endif
}

void FFortLoot::RefreshSupplyDropHooks(const UWorld& World)
{
#if FORT_PLATFORM_MAC
    if (!Engine || !World) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
    std::vector<FObjectHandle> Targets = World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaSupplyDrop"));
    for (const char* Name : {"AthenaSupplyDrop_C", "AthenaSupplyDrop_Llama_C"})
        if (const auto Default = Runtime.GetClassDefaultObject(Name)) Targets.push_back(Default);
    for (const auto& Target : Targets) InstallLootEvent(Target.FindFunction("SpawnLoot"), &FFortLoot::OpenSupplyDrop);
#endif
}

void FFortLoot::OpenSupplyDrop(const FObjectHandle& Actor)
{
    const auto Controller = Actor.GetObjectProperty("ControllerWhoOpenedLlama");
    DropContainerLoot(Actor, Controller.GetObjectProperty("Pawn"), true);
}

void FFortLoot::TickFloorLoot(const UWorld& World, const std::vector<FWeakObjectPtrView>* TrackedPawns)
{
#if FORT_PLATFORM_MAC
    if (!Engine || !World || FloorSpawns.empty()) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto State = AFortGameStateAthena(World.GetGameState());
    if (!State || State.GetGamePhase() >= EAthenaGamePhase::EndGame) return;
    const auto Now = FPlatformMisc::GetTimeMilliseconds();
    if (Now >= NextFloorPlayerScan)
    {
        NextFloorPlayerScan = Now + 1000; FloorPlayerPositions.clear();
        const auto RecordPosition = [&](const FObjectHandle& Pawn)
        {
            if (!Pawn || Pawn.GetBoolProperty("bHidden") || AFortPlayerPawnAthena(Pawn).GetHealth() <= 0) return;
            const auto Root = Pawn.GetObjectProperty("RootComponent");
            FloorPlayerPositions.push_back(Root && !Root.GetObjectProperty("AttachParent") ? Root.GetProperty<FVector>("RelativeLocation") : AActor(Pawn).GetActorLocation());
        };
        if (TrackedPawns)
            for (const auto& Ref : *TrackedPawns) RecordPosition(Runtime.ResolveWeakObjectReference(Ref));
        else
            for (const auto& Pawn : World.GetAllActorsOfClass(Runtime.FindClass("FortPlayerPawnAthena"))) RecordPosition(Pawn);
    }
    // Populate nearby authored floor spawns gradually, including newly streamed
    // POIs. The native client already attempted these before our hook was installed.
    // Compare squared distances: this loop can visit 64 spawns times every live
    // player each tick, and taking a square root per player buys nothing here.
    constexpr float FloorSpawnRangeCm = 12000.0f;
    constexpr float FloorSpawnRangeSquared = FloorSpawnRangeCm * FloorSpawnRangeCm;
    for (size_t Attempt = 0; Attempt < std::min<size_t>(64, FloorSpawns.size()); ++Attempt)
    {
        auto& Spawn = FloorSpawns[FloorCursor++ % FloorSpawns.size()];
        if (Spawn.Actor.ObjectIndex < 0 || std::none_of(FloorPlayerPositions.begin(), FloorPlayerPositions.end(),
            [&](const FVector& Point) {
                const float DX = Point.X - Spawn.Position.X, DY = Point.Y - Spawn.Position.Y;
                return DX * DX + DY * DY < FloorSpawnRangeSquared;
            })) continue;
        const auto Container = Runtime.ResolveWeakObjectReference(Spawn.Actor);
        if (!Container || Container.GetBoolProperty("bActorIsBeingDestroyed") || Container.GetBoolProperty("bAlreadySearched")) { Spawn.Actor = {}; continue; }
        if (!DropContainerLoot(Container, {})) continue;
        Container.SetBoolProperty("bAlreadySearched", true);
        AActor(Container).SetActorHiddenInGame(true);
        Spawn.Actor = {};
        break;
    }
#endif
}

bool FFortLoot::StartPickupToss(const FObjectHandle& Pickup, FGroundPickup& Watched, const FVector& Position, uint64 Now) const
{
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto LocationType = Runtime.FindObject("/Script/FortniteGame.FortPickupLocationData");
    const auto Data = Pickup.GetPropertyAddress("PickupLocationData");
    const auto Field = [&](const char* Name) {
        return LocationType ? Runtime.FindPropertyInStruct(LocationType.GetAddress(), Name) : FPropertyInfo();
    };
    const auto Initial = Field("LootInitialPosition");
    const auto Final = Field("LootFinalPosition");
    if (!Data || !Initial.IsValid() || Initial.ElementSize != sizeof(FVector) ||
        !Final.IsValid() || Final.ElementSize != sizeof(FVector)) return false;
    FVector Target = Runtime.GetMemory().Read<FVector>(Data + Final.Offset);
    if (!FortAI::IsFinite(Position) || !FortAI::IsFinite(Target)) return false;

    float Height = 30;
    Pickup.InvokeFunction("GetMovementCapsuleHalfHeight", &Height, sizeof(Height));
    if (!std::isfinite(Height) || Height <= 0 || Height > 100) Height = 30;
    const auto Ground = FortWater::TraceSurface(Pickup, Target + FVector(0, 0, 30), Target - FVector(0, 0, 15000));
    if (Ground.bValid && Ground.bBlocking && Ground.Normal.Z > 0.3f) Target = Ground.Point + FVector(0, 0, Height);
    Runtime.GetMemory().Write(Data + Initial.Offset, Position);
    Runtime.GetMemory().Write(Data + Final.Offset, Target);
    const auto Time = Field("FlyTime");
    if (Time.IsValid() && Time.ElementSize == sizeof(float)) Runtime.GetMemory().Write<float>(Data + Time.Offset, PickupTossFlyTime);
    const auto Movement = Pickup.GetObjectProperty("MovementComponent");
    uint8 Disabled = 0;
    if (Movement) Movement.InvokeFunction("SetComponentTickEnabled", &Disabled, sizeof(Disabled));

    Watched.TossStartedAt = Now;
    Watched.TossStart = Position;
    Watched.TossTarget = Target;
    Watched.bOwnsToss = true;
    return true;
}

void FFortLoot::DiscoverDedicatedPickups(const UWorld& World, uint64 Now)
{
    const auto& Runtime = Engine->GetUnrealRuntime();
    if (PendingPickupDiscovery.empty() && Now >= NextPickupScan)
    {
        NextPickupScan = Now + 2500;
        // Take identities while the game thread is held. The following ticks can then consume the snapshot
        // without dereferencing actor addresses that may already have been recycled.
        const auto Actors = World.GetAllActorsOfClass(Runtime.FindClass("FortPickup"));
        const auto References = Runtime.ReadWeakObjectReferences(Actors);
        PendingPickupDiscovery.reserve(Actors.size());
        for (size_t Index = 0; Index < Actors.size(); ++Index)
            if (References[Index].ObjectSerialNumber > 0)
                PendingPickupDiscovery.emplace_back(Actors[Index].GetAddress(), References[Index]);
    }

    const uint64 SliceStarted = FPlatformMisc::GetTimeMilliseconds();
    while (!PendingPickupDiscovery.empty() && FPlatformMisc::GetTimeMilliseconds() - SliceStarted < 2)
    {
        const auto [Address, Reference] = PendingPickupDiscovery.back();
        PendingPickupDiscovery.pop_back();
        const auto Found = GroundPickups.find(Address);
        if (Found == GroundPickups.end())
        {
            GroundPickups.emplace(Address, FGroundPickup{Reference, Now});
        }
        else if ((Found->second.Actor.ObjectIndex != Reference.ObjectIndex ||
                  Found->second.Actor.ObjectSerialNumber != Reference.ObjectSerialNumber) &&
                 Runtime.ResolveWeakObjectReference(Reference).GetAddress() == Address)
        {
            Found->second = FGroundPickup{Reference, Now};
        }
    }
}

void FFortLoot::TickPickups(const UWorld& World, int32 BackpackSize, const std::vector<FWeakObjectPtrView>* TrackedPawns)
{
#if FORT_PLATFORM_MAC
    if (!Engine || !World || (TrackedPawns && TrackedPawns->empty())) return;
    const auto State = AFortGameStateAthena(World.GetGameState());
    if (!State || State.GetGamePhase() >= EAthenaGamePhase::EndGame) return;
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (Now < NextPickupTick) return;
    NextPickupTick = Now + 100;
    const auto& Runtime = Engine->GetUnrealRuntime();
    if (TrackedPawns)
    {
        DiscoverDedicatedPickups(World, Now);
    }
    else if (Now >= NextPickupScan)
    {
        NextPickupScan = Now + 1000;
        PickupPlayers.clear();
        for (const auto& PC : World.GetAllActorsOfClass(Runtime.FindClass("FortPlayerControllerAthena")))
            if (const auto Pawn = PC.GetObjectProperty("Pawn")) PickupPlayers.push_back(Runtime.ReadWeakObjectReference(Pawn));

        std::map<FRemoteAddress, FGroundPickup> Current;
        const auto Pickups = World.GetAllActorsOfClass(Runtime.FindClass("FortPickup"));
        const auto References = Runtime.ReadWeakObjectReferences(Pickups);
        for (size_t Index = 0; Index < Pickups.size(); ++Index)
        {
            const auto& Pickup = Pickups[Index];
            if (Pickup.GetBoolProperty("bPickedUp") || Pickup.GetBoolProperty("bActorIsBeingDestroyed")) continue;
            const auto Ref = References[Index];
            const auto Old = GroundPickups.find(Pickup.GetAddress());
            Current.emplace(Pickup.GetAddress(), Old != GroundPickups.end() && Old->second.Actor.ObjectIndex == Ref.ObjectIndex &&
                Old->second.Actor.ObjectSerialNumber == Ref.ObjectSerialNumber ? Old->second : FGroundPickup{Ref, Now});
        }
        GroundPickups = std::move(Current);
    }
    const auto PositionOf = [](const FObjectHandle& Actor) {
        const auto Root = Actor.GetObjectProperty("RootComponent");
        return Root && !Root.GetObjectProperty("AttachParent") ? Root.GetProperty<FVector>("RelativeLocation") : AActor(Actor).GetActorLocation();
    };
    std::vector<std::pair<FObjectHandle, FVector>> Players;
    for (const auto& Ref : TrackedPawns ? *TrackedPawns : PickupPlayers)
    {
        const auto Pawn = Runtime.ResolveWeakObjectReference(Ref);
        if (!Pawn || Pawn.GetBoolProperty("bIsDying") || Pawn.GetBoolProperty("bIsDBNO") || Pawn.GetBoolProperty("bHidden")) continue;
        Players.emplace_back(Pawn, PositionOf(Pawn));
    }
    if (Players.empty() || GroundPickups.empty()) return;
    const auto LocationType = Runtime.FindObject("/Script/FortniteGame.FortPickupLocationData");
    const auto TossState = LocationType ? Runtime.FindPropertyInStruct(LocationType.GetAddress(), "TossState") : FPropertyInfo();
    size_t Checks = 0;
    const size_t Count = GroundPickups.size();
    auto NextPickup = TrackedPawns ? GroundPickups.upper_bound(LastProcessedPickup) : GroundPickups.begin();
    const uint64 SliceStarted = FPlatformMisc::GetTimeMilliseconds();
    for (size_t Visited = 0; Visited < Count; ++Visited)
    {
        // A native call in one pickup can itself run long. Resume with the next pickup on the following tick.
        if (TrackedPawns && Visited && FPlatformMisc::GetTimeMilliseconds() - SliceStarted >= 5) break;
        if (NextPickup == GroundPickups.end()) NextPickup = GroundPickups.begin();
        if (NextPickup == GroundPickups.end()) break;
        const auto Current = NextPickup++;
        auto& Watched = Current->second;
        if (TrackedPawns) LastProcessedPickup = Current->first;
        // Most of the map's pickups lie far from every player. About eight reads each, ten times a second, held the
        // listen host's game thread for several milliseconds; they are read again once the cache expires.
        if (FortPickup::IsCachedFarFromPlayers(Watched.Position, Watched.PositionReadAt, Now, Players))
        {
            // No dropper can stand in auto-pickup range that far away.
            Watched.DropperToClear = InvalidRemoteAddress;
            continue;
        }
        const auto Pickup = Runtime.ResolveWeakObjectReference(Watched.Actor);
        if (!Pickup || Pickup.GetBoolProperty("bPickedUp") || Pickup.GetBoolProperty("bActorIsBeingDestroyed"))
        {
            if (TrackedPawns) GroundPickups.erase(Current);
            continue;
        }
        const auto Position = PositionOf(Pickup);
        Watched.Position = Position;
        Watched.PositionReadAt = Now;
        // Manual drops start at the player's feet. Require the dropper to move
        // away before this pickup can refill their stack automatically.
        if (Watched.DropperToClear && std::none_of(Players.begin(), Players.end(), [&](const auto& Player) {
            return Player.first.GetAddress() == Watched.DropperToClear && FortPickup::InAutoPickupRange(Player.second, Position);
        })) Watched.DropperToClear = InvalidRemoteAddress;
        if (!FortAI::IsFinite(Position) || std::none_of(Players.begin(), Players.end(), [&](const auto& Player) {
            return (Player.second - Position).SizeSquared() < FortPickup::ActiveRadius * FortPickup::ActiveRadius;
        })) continue;
        bool Collected = false;
        // Most pickups are nowhere near a pawn. Resolve their entry and definition only
        // when auto-pickup could actually run, rather than for every item within 120 metres.
        if (std::any_of(Players.begin(), Players.end(), [&](const auto& Player) { return FortPickup::InAutoPickupRange(Player.second, Position); }))
        {
            const auto Entry = ReadPickup(Pickup);
            const bool bAuto = Entry.IsValid() && (Entry.ItemDefinition.IsA("FortAmmoItemDefinition") ||
                Entry.ItemDefinition.IsA("FortResourceItemDefinition") || Entry.ItemDefinition.GetBoolProperty("bForceAutoPickup"));
            const bool bStackOnly = !bAuto && Entry.IsValid() && FFortInventory::GetMaxStackSize(Entry.ItemDefinition) > 1;
            if (bAuto || bStackOnly) for (const auto& [Pawn, PawnPosition] : Players)
            {
                if (!FortPickup::InAutoPickupRange(PawnPosition, Position) ||
                    Watched.DropperToClear == Pawn.GetAddress() ||
                    (Pickup.GetObjectProperty("PawnWhoDroppedPickup") == Pawn && Now - Watched.FirstSeen < 2000)) continue;
                // Do not collect through a floor or wall, or swap a weapon for materials.
                const auto Sight = FortAI::Trace(Pawn, PawnPosition, Position);
                if (Sight.bValid && (!Sight.bBlocking || Sight.Actor == Pickup))
                    Collected = CollectPickup(Pawn, Pickup, BackpackSize, 0, bStackOnly ? EPickupMode::ExistingStackOnly : EPickupMode::NoSwap);
                if (Collected) break;
            }
        }
        if (Collected) continue;
        const auto Data = Pickup.GetPropertyAddress("PickupLocationData");
        if (!Data || !TossState.IsValid()) continue;
        const uint8 Motion = Runtime.GetMemory().Read<uint8>(Data + TossState.Offset);
        const auto PutPosition = [&](const char* Name, const FVector& Point) {
            const auto Field = Runtime.FindPropertyInStruct(LocationType.GetAddress(), Name);
            if (Field.IsValid() && Field.ElementSize == sizeof(FVector)) Runtime.GetMemory().Write(Data + Field.Offset, Point);
        };
        // The client creates a projectile component, but its authority simulation
        // does not advance. Drive the native toss endpoints with collision, then
        // keep checking the resting pickup's support after buildings are broken.
        if (Motion == 1)
        {
            if (!Watched.bOwnsToss && !StartPickupToss(Pickup, Watched, Position, Now)) continue;
            const float Alpha = std::clamp((Now - Watched.TossStartedAt) / (1000.0f * PickupTossFlyTime), 0.0f, 1.0f);
            FVector Destination = Watched.TossStart + (Watched.TossTarget - Watched.TossStart) * Alpha +
                FVector(0, 0, std::sin(Alpha * 3.14159265359f) * 100.0f);
            const auto Hit = FortAI::Trace(Pickup, Position, Destination);
            if (!Hit.bValid) continue;
            if (Hit.bBlocking) Destination = Position;
            if (!AActor(Pickup).SetActorLocation(Destination, true)) continue;
            if (Alpha >= 1 || Hit.bBlocking)
            {
                Runtime.GetMemory().Write<uint8>(Data + TossState.Offset, 2);
                PutPosition("LootFinalPosition", Destination);
                PutPosition("FinalTossRestLocation", Destination);
                Pickup.SetBoolProperty("bServerStoppedSimulation", true);
                Watched.NextSupportCheck = 0;
            }
            AActor(Pickup).ForceNetUpdate();
            continue;
        }
        if (Motion != 2 || (!Watched.FallSpeed && Now < Watched.NextSupportCheck)) continue;
        if (!Watched.FallSpeed && Checks >= 8) continue;
        ++Checks;
        Watched.NextSupportCheck = Now + 500;
        float HalfHeight = 0;
        if (!Pickup.InvokeFunction("GetMovementCapsuleHalfHeight", &HalfHeight, sizeof(HalfHeight)) ||
            !std::isfinite(HalfHeight) || HalfHeight <= 0 || HalfHeight > 100) HalfHeight = 30;
        const float Delta = Watched.LastFallUpdate ? std::clamp((Now - Watched.LastFallUpdate) / 1000.0f, 0.0f, 0.25f) : 0.1f;
        const float Speed = std::min(Watched.FallSpeed + 980.0f * Delta, 3500.0f);
        const float Distance = (Watched.FallSpeed + Speed) * 0.5f * Delta;
        const auto Floor = FortWater::TraceSurface(Pickup, Position, Position - FVector(0, 0, HalfHeight + std::max(Distance, 8.0f)));
        if (!Floor.bValid) continue;
        const bool Landed = Floor.bBlocking && Floor.Normal.Z > 0.3f;
        const FVector Destination = Landed ? Floor.Point + FVector(0, 0, HalfHeight) : Position - FVector(0, 0, Distance);
        if (Landed && !Watched.FallSpeed && (!Floor.Actor.IsA("FortWaterBodyActor") || std::fabs(Destination.Z - Position.Z) < 1.0f)) continue;
        if (!AActor(Pickup).SetActorLocation(Destination, true)) continue;
        Watched.FallSpeed = Landed ? 0 : Speed;
        Watched.LastFallUpdate = Landed ? 0 : Now;
        PutPosition("LootFinalPosition", Destination);
        PutPosition("FinalTossRestLocation", Destination);
        AActor(Pickup).ForceNetUpdate();
    }
#endif
}

bool FFortLoot::IsLootContainer(const FObjectHandle& Actor)
{
    return Actor.IsA("BuildingContainer") || Actor.IsA("FortAthenaSupplyDrop");
}

bool FFortLoot::IsContainerSearched(const FObjectHandle& Actor)
{
    return Actor.GetBoolProperty("bAlreadySearched") || Actor.GetBoolProperty("Opened") || Actor.GetBoolProperty("Looted");
}

bool FFortLoot::SearchContainer(const FObjectHandle& Container, const FObjectHandle& Pawn)
{
    if (!Engine || !IsLootContainer(Container) || IsContainerSearched(Container) || Container.GetBoolProperty("bActorIsBeingDestroyed"))
    {
        return false;
    }

    // Search requests belong to a living pawn near this container. In a listen
    // match an invalid component owner must never turn into the host's pawn.
    if (!Pawn || !Pawn.IsA("FortPlayerPawn") || Pawn.GetBoolProperty("bIsDying") ||
        AFortPlayerPawnAthena(Pawn).GetHealth() <= 0.0f) return false;
    const FVector PawnLocation = AActor(Pawn).GetActorLocation();
    const FVector ContainerLocation = AActor(Container).GetActorLocation();
    constexpr float MaximumSearchDistance = 1000.0f;
    if (!FortAI::IsFinite(PawnLocation) || !FortAI::IsFinite(ContainerLocation) ||
        (PawnLocation - ContainerLocation).SizeSquared() > MaximumSearchDistance * MaximumSearchDistance) return false;

    const FUnrealRuntime& Runtime = Engine->GetUnrealRuntime();

    // Faction scanners enable their parent's interaction only after a valid
    // scan. Respect that authored gate, including the native unlock transition.
    if (Container.HasProperty("bAllowInteract") && !Container.GetBoolProperty("bAllowInteract")) return false;
    if (!DropContainerLoot(Container, Pawn)) return false;
    if (Container.IsA("FortAthenaSupplyDrop"))
    {
        if (Container.HasProperty("Looted"))
        {
            Container.SetObjectProperty("ControllerWhoOpenedLlama", Pawn.GetObjectProperty("Controller"));
            Container.SetBoolProperty("Looted", true);
            Container.InvokeFunction("OnRep_Looted");
        }
        else if (Container.HasProperty("Opened"))
        {
            Container.SetBoolProperty("Opened", true);
            Container.InvokeFunction("OnRep_Opened");
        }
        AActor(Container).ForceNetUpdate();
        return true;
    }
    // A listen server does not run OnRep for itself: open the lid here too.
    Container.SetBoolProperty("bAlreadySearched", true);
    Container.InvokeFunction("OnRep_bAlreadySearched");
    const FPropertyInfo Bounce = Container.FindProperty("SearchBounceData");
    if (Bounce.IsValid())
    {
        const FRemoteAddress BounceType = Runtime.GetMemory().ReadPointer(Bounce.PropertyAddress + StructPropertyTypeOffset);
        const FPropertyInfo Count = Runtime.FindPropertyInStruct(BounceType, "SearchAnimationCount");
        if (Count.IsValid())
        {
            const FRemoteAddress Address = Container.GetAddress() + Bounce.Offset + Count.Offset;
            Runtime.GetMemory().Write<uint32>(Address, Runtime.GetMemory().Read<uint32>(Address) + 1);
        }
    }
    Container.InvokeFunction("BounceContainer");
    AActor(Container).ForceNetUpdate();
    return true;
}

bool FFortLoot::SpawnContainerLoot(const FObjectHandle& Container, const FObjectHandle& Pawn)
{
    const bool Dropped = DropContainerLoot(Container, Pawn, true);
    // Scanner auto-open calls BP_SpawnLoot, but OpenActor does not mark the
    // chest searched on this client. Replicate the completed search locally.
    if (Dropped && Container.IsA("Tiered_Chest_Athena_FactionChest_C") && !Container.GetBoolProperty("bActorIsBeingDestroyed")) {
        Container.SetBoolProperty("bAlreadySearched", true);
        Container.InvokeFunction("OnRep_bAlreadySearched");
        AActor(Container).ForceNetUpdate();
    }
    return Dropped;
}

bool FFortLoot::DropContainerLoot(const FObjectHandle& Container, const FObjectHandle& Pawn, bool bNativeOpen)
{
    if (!Engine || !IsLootContainer(Container) || (!bNativeOpen && IsContainerSearched(Container))) return false;
    const auto State = AFortGameStateAthena(Engine->GetWorld().GetGameState());
    // Unloading Apollo destroys its containers too. A finished match must not
    // generate loot while the old level and its actor classes are being torn down.
    if (!State || State.GetGamePhase() >= EAthenaGamePhase::EndGame) return false;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto Name = Runtime.GetMemory().Read<FName>(Container.GetAddress() + Runtime.GetLayout().UObject_Name);
    if (const auto Found = LootedContainers.find(Container.GetAddress()); Found != LootedContainers.end() &&
        std::memcmp(&Found->second, &Name, sizeof(Name)) == 0) return false;

    if (!LoadTables())
    {
        return false;
    }

    FName Group;
    Container.InvokeFunction("GetLootTierGroupOverride", &Group, sizeof(Group));
    if (Group.IsNone()) for (const char* Field : {"LootTableNameOverride", "LootTableNameToUse", "SearchLootTierGroup", "LootTableName"})
    {
        const auto Candidate = Container.GetProperty<FName>(Field);
        if (!Candidate.IsNone() && Tables.HasTierGroup(RedirectTierGroup(NameKey(Candidate)))) { Group = Candidate; break; }
    }
    const std::string GroupName = Runtime.GetNameString(Group);
    const std::vector<FLootDrop> Drops = Tables.PickLootDrops(RedirectTierGroup(NameKey(Group)), Random);
    if (Drops.empty()) { UE_LOG_WARNING("Loot", "No drops for container group " + GroupName); return false; }
    LootedContainers[Container.GetAddress()] = Name;
    const AActor Actor(Container);
    const bool SupplyDrop = Container.IsA("FortAthenaSupplyDrop");
    const FVector Location = Actor.GetActorLocation() + RotateVector(Actor.GetActorRotation(), Container.GetProperty<FVector>(SupplyDrop ? "LootSpawnOffset" : "LootSpawnLocation_Athena"));
    const EFortPickupSource Source = SupplyDrop ? EFortPickupSource::SupplyDrop : Container.GetClass().GetName().find("FloorLoot") != std::string::npos ? EFortPickupSource::Floor :
        GroupName.find("Ammo") != std::string::npos ? EFortPickupSource::AmmoBox : EFortPickupSource::Chest;

    std::vector<std::pair<FObjectHandle, int32>> Resolved;
    for (const FLootDrop& Drop : Drops)
    {
        const FObjectHandle Definition = ResolveItem(Drop.Item);
        if (Definition) Resolved.emplace_back(Definition, Drop.Count);
    }
    AddWeaponAmmo(Resolved);

    int32 Spawned = 0;
    for (const auto& [Definition, Count] : Resolved)
    {
        const FVector Destination = Location + (Source == EFortPickupSource::Floor ? FVector() :
            RotateVector(Actor.GetActorRotation(), FortPickup::ScatterOffset(Spawned, static_cast<int32>(Resolved.size()))));
        if (SpawnPickup(Definition, Count, GetClipSize(Definition), Location, FObjectHandle(), Source, &Destination))
        {
            ++Spawned;
        }
    }

    UE_LOG_DISPLAY("Loot", Container.GetName() + " dropped (" + GroupName + "): " + std::to_string(Spawned) + "/" + std::to_string(Resolved.size()) + " pickups");
    if (Spawned == 0) LootedContainers.erase(Container.GetAddress());
    else if (Pawn && Source != EFortPickupSource::Floor && SearchedContainers.size() < 64)
        SearchedContainers.push_back({Runtime.ReadWeakObjectReference(Pawn), Source, Container.IsA("AthenaSupplyDrop_Llama_C")});
    return Spawned > 0;
}

FObjectHandle FFortLoot::SpawnPickup(const FObjectHandle& ItemDefinition, int32 Count, int32 LoadedAmmo, const FVector& Location,
    const FObjectHandle& ItemOwner, EFortPickupSource Source, const FVector* TossDestination)
{
    if (!Engine || !ItemDefinition || Count <= 0)
    {
        return FObjectHandle();
    }

    const FUnrealRuntime& Runtime = Engine->GetUnrealRuntime();
    const UWorld World = Engine->GetWorld();
    const FObjectHandle EntryType = Runtime.FindObject("/Script/FortniteGame.FortItemEntry");
    const FTransform Transform = FTransform::FromLocation(Location);
    const FObjectHandle Pickup = EntryType ? World.BeginDeferredSpawnActor(Runtime.FindClass("FortPickupAthena"), Transform) : FObjectHandle();
    const FRemoteAddress Entry = Pickup ? Pickup.GetPropertyAddress("PrimaryPickupItemEntry") : InvalidRemoteAddress;
    if (!Entry)
    {
        if (Pickup) AActor(Pickup).DestroyActor();
        UE_LOG_WARNING("Loot", "No pickup could be spawned for " + ItemDefinition.GetName());
        return FObjectHandle();
    }

    // Only plain fields of the default entry: no FString or TArray ownership changes.
    const auto WriteEntry = [&](std::string_view Name, const auto& Value) {
        const FPropertyInfo Field = Runtime.FindPropertyInStruct(EntryType.GetAddress(), Name);
        return Field.IsValid() && Field.ElementSize == static_cast<int32>(sizeof(Value)) && Runtime.GetMemory().Write(Entry + Field.Offset, Value);
    };
    if (!WriteEntry("ItemDefinition", ItemDefinition.GetAddress()) || !WriteEntry("Count", Count) || !WriteEntry("LoadedAmmo", LoadedAmmo))
    {
        AActor(Pickup).DestroyActor();
        return {};
    }
    if (ItemOwner)
    {
        Pickup.SetObjectProperty("PawnWhoDroppedPickup", ItemOwner);
    }

    if (!World.FinishSpawningActor(Pickup, Transform))
    {
        AActor(Pickup).DestroyActor();
        return FObjectHandle();
    }

    Pickup.InvokeFunction("OnRep_PrimaryPickupItemEntry");
    if (Source == EFortPickupSource::Chest || Source == EFortPickupSource::AmmoBox || Source == EFortPickupSource::SupplyDrop)
    {
        Pickup.SetBoolProperty("bTossedFromContainer", true);
        Pickup.InvokeFunction("OnRep_TossedFromContainer");
    }

    // TossPickup(FinalLocation, ItemOwner, OverrideMaxStackCount, bToss,
    // bShouldCombinePickupsWhenTossCompletes, InPickupSourceTypeFlags, InPickupSpawnSource)
    const FObjectHandle Toss = Pickup.FindFunction("TossPickup");
    std::vector<uint8> Parameters = Toss ? FortAssets::MakeParameters(Runtime, Toss) : std::vector<uint8>();
    const auto Set = [&](std::string_view Name, const auto& Value) {
        const FPropertyInfo Property = Runtime.FindPropertyInStruct(Toss.GetAddress(), Name);
        if (!FortAssets::FitsIn(Parameters, Property, sizeof(Value))) return false;
        std::memcpy(Parameters.data() + Property.Offset, &Value, sizeof(Value));
        return true;
    };
    const auto SetBool = [&](std::string_view Name, bool Value) {
        const FPropertyInfo Property = Runtime.FindPropertyInStruct(Toss.GetAddress(), Name);
        if (!Property.IsValid() || Property.Offset + Property.ByteOffset >= static_cast<int32>(Parameters.size())) return false;
        auto& Flags = Parameters[static_cast<size_t>(Property.Offset + Property.ByteOffset)];
        Flags = Value ? (Flags | Property.FieldMask) : (Flags & ~Property.FieldMask);
        return true;
    };
    // EFortPickupSourceTypeFlag: Player 1, Container 4. EFortPickupSpawnSource: Unset 0, Chest 2, AmmoBox 4.
    const uint8 SourceFlags = Source == EFortPickupSource::Player ? 1 : Source == EFortPickupSource::Floor ? 2 : 4;
    const uint8 SpawnSource = Source == EFortPickupSource::Chest ? 2 : Source == EFortPickupSource::SupplyDrop ? 3 : Source == EFortPickupSource::AmmoBox ? 4 : 0;
    // Explicit targets retain the spread of eliminated players' loot. Manual
    // inventory drops and weapon swaps do not use the container toss animation.
    const bool bAnimateToss = Source != EFortPickupSource::Floor && (Source != EFortPickupSource::Player || TossDestination);
    const FRemoteAddress OwnerAddress = ItemOwner.GetAddress();
    const bool bValid = Toss && !Parameters.empty() && Set("FinalLocation", TossDestination ? *TossDestination : Location) && Set("ItemOwner", OwnerAddress) &&
        Set("OverrideMaxStackCount", static_cast<int32>(-1)) && SetBool("bToss", bAnimateToss) && SetBool("bShouldCombinePickupsWhenTossCompletes", true) &&
        Set("InPickupSourceTypeFlags", SourceFlags) && Set("InPickupSpawnSource", SpawnSource);
    // World::GetNetMode is deliberately left on the client streaming path on Mac.
    // Its callspace absorbs BlueprintAuthorityOnly, even though this pickup has
    // ROLE_Authority. Invoke the retained toss locally, restoring its flags immediately.
    const auto FlagAddress = Toss ? Toss.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags : 0;
    const uint32 Flags = FlagAddress ? Runtime.GetMemory().Read<uint32>(FlagAddress) : 0;
#if FORT_PLATFORM_MAC
    const bool bRestoreFlags = bValid && Runtime.GetImage().GetBuildIdentifier() == GetActiveBuildProfile().EngineOffsets.MachObjectUUID &&
        Runtime.GetMemory().ReadPointer(Toss.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction) ==
            Runtime.GetImage().GetBaseAddress() + 0x465f890 && (Flags & 4u) && Runtime.GetMemory().Write<uint32>(FlagAddress, Flags & ~4u);
#else
    const bool bRestoreFlags = false;
#endif
    const bool bTossed = bValid && Pickup.InvokeFunctionHandle(Toss, Parameters.data(), Parameters.size());
    if (bRestoreFlags) Runtime.GetMemory().Write<uint32>(FlagAddress, Flags);
    if (!bTossed)
    {
        UE_LOG_WARNING("Loot", "The pickup of " + ItemDefinition.GetName() + " was spawned but not tossed");
    }
    const auto Reference = Runtime.ReadWeakObjectReference(Pickup);
#if FORT_PLATFORM_MAC
    // Start host-spawned loot now; the one-second world scan only discovers
    // pickups created by other paths and must not delay a chest's opening arc.
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    FGroundPickup Watched{Reference, Now};
    if (Source == EFortPickupSource::Player && !TossDestination) Watched.DropperToClear = ItemOwner.GetAddress();
    if (bTossed && bAnimateToss) StartPickupToss(Pickup, Watched, AActor(Pickup).GetActorLocation(), Now);
    if (!bAnimateToss)
    {
        // This client's native bToss=false still leaves TossState at 1. Finish
        // that state now so the host only applies gravity, never an upward arc.
        const auto LocationType = Runtime.FindObject("/Script/FortniteGame.FortPickupLocationData");
        const auto Data = Pickup.GetPropertyAddress("PickupLocationData");
        const auto TossState = LocationType ? Runtime.FindPropertyInStruct(LocationType.GetAddress(), "TossState") : FPropertyInfo();
        if (Data && TossState.IsValid())
        {
            const FVector Position = AActor(Pickup).GetActorLocation();
            for (const char* Name : {"LootInitialPosition", "LootFinalPosition", "FinalTossRestLocation"})
            {
                const auto Field = Runtime.FindPropertyInStruct(LocationType.GetAddress(), Name);
                if (Field.IsValid() && Field.ElementSize == sizeof(FVector)) Runtime.GetMemory().Write(Data + Field.Offset, Position);
            }
            Runtime.GetMemory().Write<uint8>(Data + TossState.Offset, 2);
            const auto Movement = Pickup.GetObjectProperty("MovementComponent");
            uint8 Disabled = 0;
            if (Movement) Movement.InvokeFunction("SetComponentTickEnabled", &Disabled, sizeof(Disabled));
            Pickup.SetBoolProperty("bServerStoppedSimulation", true);
            AActor(Pickup).ForceNetUpdate();
        }
    }
    GroundPickups[Pickup.GetAddress()] = Watched;
#endif
    // Bounded: nothing consumes the journal while no AI is ticking.
    if (SpawnedPickups.size() < 512)
        SpawnedPickups.push_back({Reference, bTossed && TossDestination ? *TossDestination : Location});
    return Pickup;
}

int32 FFortLoot::GetClipSize(const FObjectHandle& ItemDefinition)
{
    if (!ItemDefinition.IsA("FortWeaponRangedItemDefinition"))
    {
        return 0;
    }

    struct FCachedClip { const FUnrealRuntime* Runtime; FWeakObjectPtrView Definition; int32 Count; };
    static std::unordered_map<FRemoteAddress, FCachedClip> Cache;
    const auto& Runtime = ItemDefinition.GetRuntime();
    const auto Reference = Runtime.ReadWeakObjectReference(ItemDefinition);
    if (const auto Found = Cache.find(ItemDefinition.GetAddress()); Found != Cache.end() && Found->second.Runtime == &Runtime &&
        Found->second.Definition.ObjectIndex == Reference.ObjectIndex && Found->second.Definition.ObjectSerialNumber == Reference.ObjectSerialNumber)
        return Found->second.Count;
    const auto Remember = [&](int32 Count) {
        if (Cache.size() > 4096) Cache.clear();
        Cache[ItemDefinition.GetAddress()] = {&Runtime, Reference, Count};
        return Count;
    };
    struct FGetClipSizeParameters
    {
        int32 ReturnValue = 0;
    } Parameters;

    if (ItemDefinition.FindFunction("GetClipSize") && ItemDefinition.InvokeFunction("GetClipSize", &Parameters, sizeof(Parameters)))
        return Remember(std::clamp(Parameters.ReturnValue, 0, 1000));

    // This Mac build exposes GetBulletsPerClip on the weapon actor, but no
    // GetClipSize on the definition. Read its actual weapon-stat row instead of
    // spawning/equipping an actor merely to initialize a pickup.
    const auto HandleType = Runtime.FindObject("/Script/Engine.DataTableRowHandle");
    const auto Handle = ItemDefinition.GetPropertyAddress("WeaponStatHandle");
    if (!HandleType || !Handle) return 0;
    const auto TableField = Runtime.FindPropertyInStruct(HandleType.GetAddress(), "DataTable");
    const auto NameField = Runtime.FindPropertyInStruct(HandleType.GetAddress(), "RowName");
    if (!TableField.IsValid() || !NameField.IsValid()) return 0;
    const auto Table = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Handle + TableField.Offset));
    const FName Name = Runtime.GetMemory().Read<FName>(Handle + NameField.Offset);
    const auto RowStruct = Table.GetObjectProperty("RowStruct");
    const auto Clip = Runtime.FindPropertyInStruct(RowStruct.GetAddress(), "ClipSize");
    const auto RowProperty = Table.FindProperty("RowStruct");
    if (!Table || !RowStruct || !Clip.IsValid() || !RowProperty.IsValid()) return 0;
    for (const auto Element : ReadMapElements(Runtime.GetMemory(), Table.GetAddress() + RowProperty.Offset + sizeof(FRemoteAddress)))
    {
        if (NameKey(Runtime.GetMemory().Read<FName>(Element)) != NameKey(Name)) continue;
        const auto Row = Runtime.GetMemory().ReadPointer(Element + sizeof(FName));
        return Row ? Remember(std::clamp(Runtime.GetMemory().Read<int32>(Row + Clip.Offset), 0, 1000)) : 0;
    }
    return 0;
}

FObjectHandle FFortLoot::GetAmmoDefinition(const FObjectHandle& ItemDefinition)
{
    if (!ItemDefinition.IsA("FortWeaponItemDefinition")) return {};
    // A weapon's ammo never changes, but asking is a remote call, and bots
    // ask for every gun they carry several times per decision.
    struct FCachedAmmo { const FUnrealRuntime* Runtime; FWeakObjectPtrView Definition, Ammo; };
    static std::unordered_map<FRemoteAddress, FCachedAmmo> Cache;
    const auto& Runtime = ItemDefinition.GetRuntime();
    const auto Reference = Runtime.ReadWeakObjectReference(ItemDefinition);
    if (const auto Found = Cache.find(ItemDefinition.GetAddress()); Found != Cache.end() && Found->second.Runtime == &Runtime &&
        Found->second.Definition.ObjectIndex == Reference.ObjectIndex && Found->second.Definition.ObjectSerialNumber == Reference.ObjectSerialNumber)
        if (const auto Ammo = Runtime.ResolveWeakObjectReference(Found->second.Ammo)) return Ammo;
    FRemoteAddress Address = 0;
    ItemDefinition.InvokeFunction("GetAmmoWorldItemDefinition_BP", &Address, sizeof(Address));
    auto Ammo = Runtime.MakeHandle(Address);
    if (!Ammo && ItemDefinition.GetPropertyAddress("AmmoData"))
        Ammo = FortAssets::ResolveSoftObject(Runtime, ItemDefinition.GetPropertyAddress("AmmoData"), Runtime.FindClass("FortWorldItemDefinition"));
    // A missing answer may be an asset still loading: ask again next time.
    if (!Ammo) return Ammo;
    if (Cache.size() > 4096) Cache.clear();
    Cache[ItemDefinition.GetAddress()] = {&Runtime, Reference, Runtime.ReadWeakObjectReference(Ammo)};
    return Ammo;
}

int32 FFortLoot::GetAmmoDropCount(const FObjectHandle& AmmoDefinition)
{
    if (!AmmoDefinition.IsA("FortAmmoItemDefinition")) return 0;
    const auto Name = AmmoDefinition.GetName();
    if (Name.find("Medium") != std::string::npos) return 30;
    if (Name.find("Light") != std::string::npos) return 40;
    if (Name.find("Shells") != std::string::npos) return 8;
    return std::clamp(AmmoDefinition.GetProperty<int32>("DropCount"), 0, 100000);
}

bool FFortLoot::CollectPickup(const FObjectHandle& Pawn, const FObjectHandle& Pickup, int32 BackpackSize, FRemoteAddress Request, EPickupMode Mode)
{
    if (!Engine || !Pawn || !Pickup || Pickup.GetBoolProperty("bActorIsBeingDestroyed")) return false;
    const FUnrealRuntime& Runtime = Engine->GetUnrealRuntime();
    const AFortPlayerControllerAthena Controller(Pawn.GetObjectProperty("Controller"));
    const FObjectHandle EntryType = Runtime.FindObject("/Script/FortniteGame.FortItemEntry");
    if (!Pickup || !Pickup.IsA("FortPickup") || (!Controller.GetObject().IsA("FortPlayerControllerAthena") && !Controller.GetObject().IsA("FortAthenaAIBotController")) || !EntryType ||
        Pickup.GetBoolProperty("bPickedUp"))
    {
        return false;
    }

    const FRemoteAddress Entry = Pickup.GetPropertyAddress("PrimaryPickupItemEntry");
    const auto EntryField = [&](std::string_view Name) {
        const FPropertyInfo Field = Runtime.FindPropertyInStruct(EntryType.GetAddress(), Name);
        return Field.IsValid() && Entry ? Entry + Field.Offset : InvalidRemoteAddress;
    };
    const FRemoteAddress CountAddress = EntryField("Count");
    const FObjectHandle Definition = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(EntryField("ItemDefinition")));
    const int32 Count = CountAddress ? Runtime.GetMemory().Read<int32>(CountAddress) : 0;
    const int32 LoadedAmmo = Runtime.GetMemory().Read<int32>(EntryField("LoadedAmmo"));
    if (!Definition || Count <= 0)
    {
        return false;
    }

    // A full quickbar swaps the held item for the pickup, unless the pickaxe is out.
    const FFortInventory Inventory(Controller);
    const bool bStackOnly = Mode == EPickupMode::ExistingStackOnly;
    bool bSwapped = false;
    if (!bStackOnly && FFortInventory::OccupiesQuickbarSlot(Definition) && Inventory.CountQuickbarItems() >= BackpackSize)
    {
        const int32 MaxStackSize = FFortInventory::GetMaxStackSize(Definition);
        bool bFitsExistingStack = false;
        if (MaxStackSize > 1) for (const auto& Item : Inventory.GetItems())
            if (Item.ItemDefinition == Definition && Item.Count < MaxStackSize) { bFitsExistingStack = true; break; }
        if (!bFitsExistingStack)
        {
            if (Mode != EPickupMode::AllowSwap) return false;
            const auto Held = Inventory.FindItemByGuid(Pawn.GetObjectProperty("CurrentWeapon").GetProperty<FGuid>("ItemEntryGuid"));
            if (!Held.IsValid() || !FFortInventory::OccupiesQuickbarSlot(Held.ItemDefinition)) return false;
            const auto Dropped = SpawnPickup(Held.ItemDefinition, Held.Count, Held.LoadedAmmo, AActor(Pawn).GetActorLocation(), Pawn, EFortPickupSource::Player);
            if (!Dropped) return false;
            if (!Inventory.RemoveItem(Held.ItemGuid))
            {
                AActor(Dropped).DestroyActor();
                return false;
            }
            bSwapped = true;
        }
    }

    const int32 Added = Inventory.AddItem(Definition, Count, LoadedAmmo, bStackOnly);
    if (Added <= 0)
    {
        return false;
    }

    if (Added < Count)
    {
        // Whatever did not fit stays on the ground.
        Runtime.GetMemory().Write<int32>(CountAddress, Count - Added);
        Pickup.InvokeFunction("OnRep_PrimaryPickupItemEntry");
        AActor(Pickup).ForceNetUpdate();
        return true;
    }

    const float FlyTime = StartPickupFlight(Runtime, Pickup, Pawn, Request);
    Pickup.SetBoolProperty("bPickedUp", true);
    Pickup.InvokeFunction("OnRep_bPickedUp");
    // Destroyed once it has reached the pawn rather than mid-flight.
    float LifeSpan = FlyTime + PickupLandingDelay;
    if (!Pickup.InvokeFunction("SetLifeSpan", &LifeSpan, sizeof(LifeSpan)))
    {
        AActor(Pickup).DestroyActor();
    }

    if (bSwapped)
    {
        FGuid NewGuid;
        for (const auto& Item : Inventory.GetItems())
        {
            if (Item.IsValid() && Item.ItemDefinition == Definition) NewGuid = Item.ItemGuid;
        }
        if (NewGuid.IsValid()) Inventory.EquipItem(NewGuid);
    }
    return true;
}

FFortItemEntryView FFortLoot::ReadPickup(const FObjectHandle& Pickup)
{
    FFortItemEntryView Result;
    if (!Pickup.IsA("FortPickup") || Pickup.GetBoolProperty("bPickedUp") || Pickup.GetBoolProperty("bActorIsBeingDestroyed")) return Result;
    const auto& Runtime = Pickup.GetRuntime();
    const auto Type = Runtime.FindObject("/Script/FortniteGame.FortItemEntry");
    const auto Entry = Pickup.GetPropertyAddress("PrimaryPickupItemEntry");
    if (!Type || !Entry) return Result;
    const auto Definition = Runtime.FindPropertyInStruct(Type.GetAddress(), "ItemDefinition");
    const auto Count = Runtime.FindPropertyInStruct(Type.GetAddress(), "Count");
    const auto Loaded = Runtime.FindPropertyInStruct(Type.GetAddress(), "LoadedAmmo");
    if (!Definition.IsValid() || !Count.IsValid() || !Loaded.IsValid()) return Result;
    Result.ItemDefinition = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Entry + Definition.Offset));
    Result.Count = Runtime.GetMemory().Read<int32>(Entry + Count.Offset);
    Result.LoadedAmmo = Runtime.GetMemory().Read<int32>(Entry + Loaded.Offset);
    if (Result.ItemDefinition && Result.Count > 0) Result.EntryAddress = Entry;
    return Result;
}

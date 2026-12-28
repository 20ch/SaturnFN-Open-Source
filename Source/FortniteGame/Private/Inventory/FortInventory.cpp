#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Inventory/FortInventoryEntries.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Gameplay/FortWeaponVisuals.h"
#include "FortniteGame/Public/Gameplay/FortGuestSmoothing.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <functional>

namespace
{

    struct FItemListLayout : FortInventory::FEntryLayout
    {
        int32 ReplicatedEntriesOffset = InvalidIndex;
        int32 ItemInstancesOffset = InvalidIndex;
        FPropertyInfo EntryDirty;
        // FFastArraySerializer::ArrayReplicationKey in the list, FFastArraySerializerItem::ReplicationKey in an entry.
        int32 ArrayReplicationKeyOffset = InvalidIndex;
        int32 EntryReplicationKeyOffset = InvalidIndex;

        bool IsValid() const
        {
            return ReplicatedEntriesOffset >= 0 && FortInventory::FEntryLayout::IsValid();
        }

        bool CanMarkReplicationDirty() const
        {
            return ArrayReplicationKeyOffset >= 0 && ArrayReplicationKeyOffset <= ReplicatedEntriesOffset - 4 &&
                EntryReplicationKeyOffset >= 0 && EntryReplicationKeyOffset <= EntryStride - 4;
        }
    };

    const FItemListLayout& ResolveItemListLayout(const FUnrealRuntime& Runtime)
    {
        static FItemListLayout Layout;
        static bool bResolved = false;

        if (bResolved)
        {
            return Layout;
        }

        const FObjectHandle ItemListStruct = Runtime.FindObject("/Script/FortniteGame.FortItemList");
        const FObjectHandle ItemEntryStruct = Runtime.FindObject("/Script/FortniteGame.FortItemEntry");

        if (!ItemListStruct || !ItemEntryStruct)
        {
            UE_LOG_ERROR("Inventory", "Failed to resolve the inventory struct layout");
            return Layout;
        }

        const FPropertyInfo ReplicatedEntries = Runtime.FindPropertyInStruct(ItemListStruct.GetAddress(), "ReplicatedEntries");
        const FPropertyInfo ItemInstances = Runtime.FindPropertyInStruct(ItemListStruct.GetAddress(), "ItemInstances");

        Layout.ReplicatedEntriesOffset = ReplicatedEntries.Offset;
        Layout.ItemInstancesOffset = ItemInstances.Offset;
        Layout.EntryStride = Runtime.GetMemory().Read<int32>(ItemEntryStruct.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);

        Layout.EntryDefinitionOffset = Runtime.FindPropertyInStruct(ItemEntryStruct.GetAddress(), "ItemDefinition").Offset;
        Layout.EntryCountOffset = Runtime.FindPropertyInStruct(ItemEntryStruct.GetAddress(), "Count").Offset;
        Layout.EntryGuidOffset = Runtime.FindPropertyInStruct(ItemEntryStruct.GetAddress(), "ItemGuid").Offset;
        Layout.EntryLoadedAmmoOffset = Runtime.FindPropertyInStruct(ItemEntryStruct.GetAddress(), "LoadedAmmo").Offset;
        Layout.EntryDirty =Runtime.FindPropertyInStruct(ItemEntryStruct.GetAddress(), "bIsDirty");
        Layout.ArrayReplicationKeyOffset = Runtime.FindPropertyInStruct(ItemListStruct.GetAddress(), "ArrayReplicationKey").Offset;
        Layout.EntryReplicationKeyOffset = Runtime.FindPropertyInStruct(ItemEntryStruct.GetAddress(), "ReplicationKey").Offset;

        bResolved = Layout.IsValid();
        UE_LOG_DISPLAY("Inventory", "Item entry stride " + std::to_string(Layout.EntryStride) + ", definition offset " + std::to_string(Layout.EntryDefinitionOffset));
        if (bResolved && !Layout.CanMarkReplicationDirty())
        {
            UE_LOG_WARNING("Inventory", "The replication keys of the inventory list are not reflected: other Macs' players will not receive their items");
        }
        return Layout;
    }

#if FORT_PLATFORM_MAC
    constexpr int32 FieldClassOffset = 0x08;
    constexpr int32 InnerPropertyOffset = 0x78;
    constexpr int32 MaxStructDepth = 4;

    std::string GetFieldClassName(const FUnrealRuntime& Runtime, FRemoteAddress Field)
    {
        const FRemoteAddress FieldClass = Runtime.GetMemory().ReadPointer(Field + FieldClassOffset);
        return FieldClass != InvalidRemoteAddress ? Runtime.GetNameString(Runtime.GetMemory().Read<FName>(FieldClass)) : std::string();
    }

    // True when the struct value holds no heap allocation, so its bytes can be
    // duplicated without two owners freeing the same memory later.
    bool OwnsNoHeapMemory(const FUnrealRuntime& Runtime, FRemoteAddress Struct, FRemoteAddress Value, int32 Depth = 0)
    {
        const FObjectLayout& Layout = Runtime.GetLayout();
        const FRemoteMemory& Memory = Runtime.GetMemory();
        for (FRemoteAddress Current = Struct; Current != InvalidRemoteAddress; Current = Memory.ReadPointer(Current + Layout.UStruct_SuperStruct))
        {
            for (FRemoteAddress Field = Memory.ReadPointer(Current + Layout.UStruct_ChildProperties); Field != InvalidRemoteAddress;
                 Field = Memory.ReadPointer(Field + Layout.FField_Next))
            {
                const std::string Type = GetFieldClassName(Runtime, Field);
                const FRemoteAddress Address = Value + Memory.Read<int32>(Field + Layout.UProperty_Offset_Internal);
                if (Type == "ArrayProperty" || Type == "StrProperty")
                {
                    if (Memory.ReadPointer(Address + FUnrealLayout::FScriptArray_Data) != InvalidRemoteAddress) return false;
                }
                else if (Type == "StructProperty")
                {
                    if (Depth >= MaxStructDepth || !OwnsNoHeapMemory(Runtime, Memory.ReadPointer(Field + InnerPropertyOffset), Address, Depth + 1)) return false;
                }
                else if (Type == "MapProperty" || Type == "SetProperty" || Type == "TextProperty")
                {
                    return false;
                }
            }
        }
        return true;
    }

    // Appends one element to a remote TArray, growing it with the engine allocator.
    bool AppendToScriptArray(const FUnrealRuntime& Runtime, FRemoteAddress Array, const void* Element, int32 ElementSize)
    {
        const FRemoteMemory& Memory = Runtime.GetMemory();
        FRemoteAddress Data = Memory.ReadPointer(Array + FUnrealLayout::FScriptArray_Data);
        const int32 Num = Memory.Read<int32>(Array + FUnrealLayout::FScriptArray_ArrayNum);
        const int32 Max = Memory.Read<int32>(Array + FUnrealLayout::FScriptArray_ArrayMax);
        if (Num < 0 || Max < Num || Num >= 4096)
        {
            return false;
        }

        if (Num == Max)
        {
            const int32 NewMax = std::max(Max * 2, 4);
            Data = Runtime.GetBridge().CallFunction(Runtime.GetGlobals().MemoryRealloc, { Data, static_cast<uint64>(NewMax) * ElementSize, 0 });
            if (!Runtime.GetBridge().WasLastCallSuccessful() || Data == InvalidRemoteAddress)
            {
                return false;
            }
            Memory.Write<FRemoteAddress>(Array + FUnrealLayout::FScriptArray_Data, Data);
            Memory.Write<int32>(Array + FUnrealLayout::FScriptArray_ArrayMax, NewMax);
        }

        return Memory.WriteRaw(Data + static_cast<uint64>(Num) * ElementSize, Element, ElementSize) &&
            Memory.Write<int32>(Array + FUnrealLayout::FScriptArray_ArrayNum, Num + 1);
    }
#endif

    std::string ResourceTypeToPath(EFortResourceType ResourceType)
    {
        switch (ResourceType)
        {
        case EFortResourceType::Wood:
            return GetActiveBuildProfile().AssetPaths.WoodResource;
        case EFortResourceType::Stone:
            return GetActiveBuildProfile().AssetPaths.StoneResource;
        case EFortResourceType::Metal:
            return GetActiveBuildProfile().AssetPaths.MetalResource;
        default:
            return std::string();
        }
    }
}

FFortInventory::FFortInventory(const AFortPlayerControllerAthena& InController)
    : Controller(InController)
{
    bBotController = Controller && Controller.GetObject().IsA("FortAthenaAIBotController");
}

bool FFortInventory::IsValid() const
{
    return Controller.IsValid() && GetInventoryComponent().IsValid();
}

FObjectHandle FFortInventory::GetInventoryComponent() const
{
    return bBotController ? Controller.GetObject().GetObjectProperty("Inventory") : Controller.GetWorldInventory();
}

int32 FFortInventory::GetItemCount() const
{
    const FObjectHandle Component = GetInventoryComponent();
    if (!Component)
    {
        return 0;
    }

    const FItemListLayout& Layout = ResolveItemListLayout(Component.GetRuntime());
    if (!Layout.IsValid())
    {
        return 0;
    }

    const FRemoteAddress InventoryAddress = Component.GetPropertyAddress("Inventory");
    if (InventoryAddress == InvalidRemoteAddress)
    {
        return 0;
    }

    const FRemoteAddress EntriesAddress = InventoryAddress + static_cast<uint64>(Layout.ReplicatedEntriesOffset);
    const auto Count = Component.GetRuntime().GetMemory().Read<int32>(EntriesAddress + FUnrealLayout::FScriptArray_ArrayNum);
    return Count >= 0 && Count <= 4096 ? Count : 0;
}

FFortItemEntryView FFortInventory::GetItemAt(int32 Index) const
{
    FFortItemEntryView View;

    const FObjectHandle Component = GetInventoryComponent();
    if (!Component || Index < 0)
    {
        return View;
    }

    const FUnrealRuntime& Runtime = Component.GetRuntime();
    const FItemListLayout& Layout = ResolveItemListLayout(Runtime);

    if (!Layout.IsValid())
    {
        return View;
    }

    const FRemoteAddress InventoryAddress = Component.GetPropertyAddress("Inventory");
    if (InventoryAddress == InvalidRemoteAddress)
    {
        return View;
    }

    const FRemoteAddress EntriesAddress = InventoryAddress + static_cast<uint64>(Layout.ReplicatedEntriesOffset);
    const FRemoteAddress EntriesData = Runtime.GetMemory().ReadPointer(EntriesAddress + FUnrealLayout::FScriptArray_Data);
    const int32 EntriesNum = Runtime.GetMemory().Read<int32>(EntriesAddress + FUnrealLayout::FScriptArray_ArrayNum);

    if (EntriesData == InvalidRemoteAddress || EntriesNum < 0 || EntriesNum > 4096 || Index >= EntriesNum)
    {
        return View;
    }

    View.EntryAddress = EntriesData + static_cast<uint64>(Index) * static_cast<uint64>(Layout.EntryStride);
    View.ItemDefinition = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(View.EntryAddress + Layout.EntryDefinitionOffset));
    View.ItemGuid = Runtime.GetMemory().Read<FGuid>(View.EntryAddress + Layout.EntryGuidOffset);

    if (Layout.EntryCountOffset >= 0)
    {
        View.Count = Runtime.GetMemory().Read<int32>(View.EntryAddress + Layout.EntryCountOffset);
    }

    if (Layout.EntryLoadedAmmoOffset >= 0 && Layout.EntryLoadedAmmoOffset <= Layout.EntryStride - 4)
    {
        View.LoadedAmmo = Runtime.GetMemory().Read<int32>(View.EntryAddress + Layout.EntryLoadedAmmoOffset);
    }

    return View;
}

std::vector<FFortItemEntryView> FFortInventory::GetItems() const
{
    const auto Component = GetInventoryComponent();
    if (!Component) return {};
    const auto& Runtime = Component.GetRuntime();
    const auto& Layout = ResolveItemListLayout(Runtime);
    if (!Layout.IsValid()) return {};
    const auto InventoryAddress = Component.GetPropertyAddress("Inventory");
    if (!InventoryAddress) return {};
    FScriptArrayView Array;
    if (!Runtime.GetMemory().ReadRaw(InventoryAddress + Layout.ReplicatedEntriesOffset, &Array, sizeof(Array))) return {};
    const auto Entries = FortInventory::ReadEntries(Runtime.GetMemory(), Array, Layout);
    std::vector<FFortItemEntryView> Result;
    Result.reserve(Entries.size());
    for (const auto& Entry : Entries)
        Result.push_back({Entry.Address, Runtime.MakeHandle(Entry.Definition), Entry.Guid, Entry.Count, Entry.LoadedAmmo});
    return Result;
}

FFortItemEntryView FFortInventory::FindItemByDefinition(const FObjectHandle& ItemDefinition) const
{
    if (!ItemDefinition) return {};
    for (const auto& Entry : GetItems())
    {
        if (Entry.IsValid() && Entry.ItemDefinition == ItemDefinition)
        {
            return Entry;
        }
    }

    return FFortItemEntryView();
}

FFortItemEntryView FFortInventory::FindItemByGuid(const FGuid& ItemGuid) const
{
    for (const auto& Entry : GetItems())
    {
        if (Entry.IsValid() && Entry.ItemGuid == ItemGuid)
        {
            return Entry;
        }
    }

    return FFortItemEntryView();
}

FFortItemEntryView FFortInventory::FindFirstItemOfClass(std::string_view ItemDefinitionClassPath) const
{
    const FObjectHandle TargetClass = Controller.GetRuntime().FindClass(ItemDefinitionClassPath);
    if (!TargetClass)
    {
        return FFortItemEntryView();
    }

    for (const auto& Entry : GetItems())
    {
        if (Entry.IsValid() && Entry.ItemDefinition.IsA(TargetClass))
        {
            return Entry;
        }
    }

    return FFortItemEntryView();
}

FObjectHandle FFortInventory::FindItemDefinition(std::string_view Identifier) const
{
    const FUnrealRuntime& Runtime = Controller.GetRuntime();

    const auto DefinitionClass = Runtime.FindClass("FortItemDefinition");
    if (!DefinitionClass) return {};
    const auto Space = Identifier.find_last_of(' ');
    if (Space != std::string_view::npos) Identifier.remove_prefix(Space + 1);
    if (const auto Direct = Runtime.FindObject(Identifier, DefinitionClass)) return Direct;
    const auto Dot = Identifier.find_last_of('.');
    return Dot != std::string_view::npos ? Runtime.FindObject(Identifier.substr(Dot + 1), DefinitionClass) : FObjectHandle{};
}

bool FFortInventory::GiveItem(const FObjectHandle& ItemDefinition, int32 Count, int32 Level) const
{
    if (!ItemDefinition || !Controller || Count <= 0) return false;
    const auto& Runtime = Controller.GetRuntime();
    if (!ItemDefinition.IsA("FortItemDefinition")) return false;
#if FORT_PLATFORM_MAC
    // K2_GiveItemToPlayer is compiled out of this client (its body only returns).
    return AddItemInstance(ItemDefinition, Count, Level);
#endif
    const auto Quantity = [&]() {
        int64 Total = 0;
        for (const auto& Entry : GetItems()) {
            if (Entry.ItemDefinition == ItemDefinition && Entry.Count > 0) Total += Entry.Count;
        }
        return Total;
    };
    const auto PreviousCount = Quantity();
    bool NativeChanged = false;

    // Build parameter storage from the reflected UFunction, including the Mac
    // property sizes. A dispatched call alone does not prove that an item exists.
    const auto InvokeGive = [&](const FObjectHandle& Target, std::string_view FunctionName, bool IsLibrary) {
        if (!Target) return false;
        const auto Function = Target.FindFunction(FunctionName);
        if (!Function) return false;
        const auto Size = Runtime.GetMemory().Read<int32>(Function.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        if (Size <= 0 || Size > 256) return false;
        std::vector<uint8> Parameters(static_cast<size_t>(Size));
        const auto Set = [&](std::string_view Name, const auto& Value) {
            const auto Property = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
            if (!Property.IsValid() || Property.ElementSize != sizeof(Value) ||
                Property.Offset > Size - static_cast<int32>(sizeof(Value))) return false;
            std::memcpy(Parameters.data() + Property.Offset, &Value, sizeof(Value));
            return true;
        };
        const auto DefinitionAddress = ItemDefinition.GetAddress();
        bool Valid = Set("ItemDefinition", DefinitionAddress) && Set("NumberToGive", Count);
        if (IsLibrary) {
            const auto ControllerAddress = Controller.GetAddress();
            Valid = Set("PlayerController", ControllerAddress) && Valid;
            const auto Notify = Runtime.FindPropertyInStruct(Function.GetAddress(), "bNotifyPlayer");
            if (!Notify.IsValid() || Notify.Offset + Notify.ByteOffset >= Size) Valid = false;
            else Parameters[Notify.Offset + Notify.ByteOffset] = Notify.FieldMask;
        } else Valid = Set("LevelToGive", Level) && Valid;
        if (!Valid) {
            UE_LOG_WARNING("Inventory", "Unsupported reflected parameters for " + std::string(FunctionName));
            return false;
        }
        if (!Target.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size())) return false;
        Update();
        const auto AddedCount = Quantity();
        NativeChanged = AddedCount > PreviousCount;
        return AddedCount >= PreviousCount + Count;
    };
    if (InvokeGive(Runtime.GetClassDefaultObject("FortKismetLibrary"), "K2_GiveItemToPlayer", true)) return true;
    if (!NativeChanged && InvokeGive(Controller.GetObject().GetObjectProperty("CheatManager"), "GiveItem", false)) return true;
    UE_LOG_WARNING("Inventory", "Native item grant did not create " + ItemDefinition.GetName() + " (count " + std::to_string(PreviousCount) +
        " -> " + std::to_string(Quantity()) + ", " + std::to_string(GetItemCount()) + " entries in " + GetInventoryComponent().GetName() + ")");
    return false;
}

bool FFortInventory::AddItemInstance(const FObjectHandle& ItemDefinition, int32 Count, int32 Level, int32 LoadedAmmo) const
{
#if FORT_PLATFORM_MAC
    // What the server's own grant does: a temporary item owned by the controller,
    // listed both as an instance and as a replicated entry of the world inventory.
    const FObjectHandle Component = GetInventoryComponent();
    const FUnrealRuntime& Runtime = Controller.GetRuntime();
    const FItemListLayout& Layout = ResolveItemListLayout(Runtime);
    const FRemoteAddress List = Component ? Component.GetPropertyAddress("Inventory") : InvalidRemoteAddress;
    const FObjectHandle EntryStruct = Runtime.FindObject("/Script/FortniteGame.FortItemEntry");
    if (!Layout.IsValid() || Layout.ItemInstancesOffset < 0 || List == InvalidRemoteAddress || !EntryStruct)
    {
        return false;
    }

    struct FCreateTemporaryItemInstanceParameters
    {
        int32 Count = 0;
        int32 Level = 0;
        FRemoteAddress ReturnValue = InvalidRemoteAddress;
    } Parameters{ Count, Level };

    if (!ItemDefinition.InvokeFunction("CreateTemporaryItemInstanceBP", &Parameters, sizeof(Parameters)) ||
        Parameters.ReturnValue == InvalidRemoteAddress)
    {
        UE_LOG_WARNING("Inventory", "The game did not create an item instance of " + ItemDefinition.GetName());
        return false;
    }

    const FObjectHandle Item = Runtime.MakeHandle(Parameters.ReturnValue);
    FRemoteAddress Owner = Controller.GetAddress();
    if (bBotController) Item.SetObjectProperty("OwnerInventory", Component);
    else Item.InvokeFunction("SetOwningControllerForTemporaryItem", &Owner, sizeof(Owner));

    const FRemoteAddress Entry = Item.GetPropertyAddress("ItemEntry");
    if (Entry == InvalidRemoteAddress || !OwnsNoHeapMemory(Runtime, EntryStruct.GetAddress(), Entry))
    {
        UE_LOG_WARNING("Inventory", "The item entry of " + ItemDefinition.GetName() + " cannot be copied into the inventory");
        return false;
    }

    if (LoadedAmmo > 0 && Layout.EntryLoadedAmmoOffset >= 0)
    {
        Runtime.GetMemory().Write<int32>(Entry + Layout.EntryLoadedAmmoOffset, LoadedAmmo);
    }

    std::vector<uint8> EntryBytes(static_cast<size_t>(Layout.EntryStride));
    const FRemoteAddress ItemAddress = Item.GetAddress();
    if (!Runtime.GetMemory().ReadRaw(Entry, EntryBytes.data(), EntryBytes.size()) ||
        !AppendToScriptArray(Runtime, List + Layout.ItemInstancesOffset, &ItemAddress, sizeof(ItemAddress)) ||
        !AppendToScriptArray(Runtime, List + Layout.ReplicatedEntriesOffset, EntryBytes.data(), Layout.EntryStride))
    {
        UE_LOG_WARNING("Inventory", "The inventory lists could not hold " + ItemDefinition.GetName());
        return false;
    }

    MarkReplicatedEntriesDirty();
    Update();
    UE_LOG_DISPLAY("Inventory", "Added " + std::to_string(Count) + " " + ItemDefinition.GetName());
    return true;
#else
    return false;
#endif
}

bool FFortInventory::RemoveItem(const FGuid& ItemGuid) const
{
    const FObjectHandle Component = GetInventoryComponent();
    if (!Component)
    {
        return false;
    }

#if FORT_PLATFORM_MAC
    // The controller's native removal is an empty stub on this client. Drop the
    // instance and compact the replicated entries in place: each later entry moves
    // together with the allocations it owns, and the removed one is never freed twice.
    const FUnrealRuntime& Runtime = Controller.GetRuntime();
    const FRemoteMemory& Memory = Runtime.GetMemory();
    const FItemListLayout& Layout = ResolveItemListLayout(Runtime);
    const FRemoteAddress List = Component.GetPropertyAddress("Inventory");
    if (!Layout.IsValid() || Layout.ItemInstancesOffset < 0 || List == InvalidRemoteAddress)
    {
        return false;
    }

    const auto RemoveAt = [&](FRemoteAddress Array, int32 Stride, const std::function<bool(const uint8*)>& Matches) {
        const auto View = Memory.Read<FScriptArrayView>(Array);
        if (View.Data == InvalidRemoteAddress || View.ArrayNum <= 0 || View.ArrayNum > 4096) return false;
        std::vector<uint8> Bytes(static_cast<size_t>(View.ArrayNum) * Stride);
        if (!Memory.ReadRaw(View.Data, Bytes.data(), Bytes.size())) return false;
        for (int32 Index = 0; Index < View.ArrayNum; ++Index)
        {
            if (!Matches(Bytes.data() + static_cast<size_t>(Index) * Stride)) continue;
            const size_t Tail = static_cast<size_t>(View.ArrayNum - 1 - Index) * Stride;
            return (Tail == 0 || Memory.WriteRaw(View.Data + static_cast<uint64>(Index) * Stride, Bytes.data() + static_cast<size_t>(Index + 1) * Stride, Tail)) &&
                Memory.Write<int32>(Array + FUnrealLayout::FScriptArray_ArrayNum, View.ArrayNum - 1);
        }
        return false;
    };

    const FObjectHandle Instance = FindItemInstance(Component, ItemGuid);
    const bool bRemovedEntry = RemoveAt(List + Layout.ReplicatedEntriesOffset, Layout.EntryStride, [&](const uint8* Entry) {
        return std::memcmp(Entry + Layout.EntryGuidOffset, &ItemGuid, sizeof(FGuid)) == 0;
    });
    const bool bRemovedInstance = RemoveAt(List + Layout.ItemInstancesOffset, sizeof(FRemoteAddress), [&](const uint8* Pointer) {
        FRemoteAddress Address = InvalidRemoteAddress;
        std::memcpy(&Address, Pointer, sizeof(Address));
        const FRemoteAddress Entry = Runtime.MakeHandle(Address).GetPropertyAddress("ItemEntry");
        return Entry != InvalidRemoteAddress && Memory.Read<FGuid>(Entry + Layout.EntryGuidOffset) == ItemGuid;
    });
    // The local update hands RecentlyRemoved to the owner, which revokes the ability
    // set the item granted when it was added (the crash pad's jump prompt passive),
    // then empties the list. Without it that passive outlived the item.
    const FRemoteAddress RecentlyRemoved = Component.GetPropertyAddress("RecentlyRemoved");
    if (bRemovedInstance && Instance && RecentlyRemoved != InvalidRemoteAddress)
    {
        const FRemoteAddress InstanceAddress = Instance.GetAddress();
        AppendToScriptArray(Runtime, RecentlyRemoved, &InstanceAddress, sizeof(InstanceAddress));
    }
    if (bRemovedEntry)
    {
        MarkReplicatedEntriesDirty();
    }
    if (bRemovedEntry || bRemovedInstance)
    {
        Update();
    }
    return bRemovedEntry;
#endif

    struct FRemoveInventoryItemParameters
    {
        FGuid ItemGuid;
        int32 Count = -1;
        bool bForceRemoveFromQuickBars = true;
        uint8 Padding[3] = {};
    } Parameters;

    Parameters.ItemGuid = ItemGuid;

    if (!Component.InvokeFunction("RemoveInventoryItem", &Parameters, sizeof(Parameters)))
    {
        return false;
    }

    Update();
    return true;
}

bool FFortInventory::EquipItem(const FGuid& ItemGuid, bool bLateGame) const
{
    if (!Controller)
    {
        return false;
    }

#if FORT_PLATFORM_MAC
    // Equip through the pawn, as the server does for a weapon item.
    SyncEquippedAmmo();
    const FFortItemEntryView Entry = FindItemByGuid(ItemGuid);
    const FObjectHandle Pawn = Controller.GetPawn().GetObject();
    FObjectHandle WeaponDefinition = Entry.ItemDefinition;
    if (Entry.IsValid() && WeaponDefinition.IsA("FortGadgetItemDefinition"))
    {
        // Keycards and other gadgets expose the actual held weapon separately.
        // Keep the gadget's inventory GUID so the native abilities can find it.
        const auto Address = WeaponDefinition.GetPropertyAddress("WeaponItemDefinition");
        WeaponDefinition = Address ? FortAssets::ResolveSoftObject(Controller.GetRuntime(), Address,
            Controller.GetRuntime().FindClass("FortWeaponItemDefinition")) : FObjectHandle();
    }
    if (Entry.IsValid() && Entry.Count > 0 && Pawn && WeaponDefinition.IsA("FortWeaponItemDefinition"))
    {
        // Native equip only uses resolved soft references when it grants the
        // weapon abilities. An unloaded utility ability falls back to generic
        // bullet damage, so the actor appears but cannot throw or grapple.
        const auto& Runtime = Controller.GetRuntime();
        FObjectHandle ProjectileClass;
        for (const auto& [Name, ClassName] : {std::pair{"WeaponActorClass", "Class"}, {"PrimaryFireAbility", "Class"},
            {"SecondaryFireAbility", "Class"}, {"ReloadAbility", "Class"}, {"OnHitAbility", "Class"},
            {"ProjectileTemplate", "Class"}, {"AbilitySet", "FortAbilitySet"}, {"EquippedAbilitySet", "FortAbilitySet"}})
        {
            const auto Address = WeaponDefinition.GetPropertyAddress(Name);
            if (!Address || Runtime.GetMemory().Read<FName>(Address + FortAssets::SoftObjectPathOffset).IsNone()) continue;
            const auto Asset = FortAssets::ResolveSoftObject(Runtime, Address, Runtime.FindClass(ClassName));
            if (!Asset)
            {
                UE_LOG_WARNING("Inventory", "Cannot load " + std::string(Name) + " for " + WeaponDefinition.GetName());
                return false;
            }
            if (std::string_view(Name) == "ProjectileTemplate") ProjectileClass = Asset;
        }
        const auto EquippedAbilities = WeaponDefinition.GetArrayProperty("EquippedAbilities");
        if (EquippedAbilities.ArrayNum < 0 || EquippedAbilities.ArrayNum > 64) return false;
        for (int32 I = 0; I < EquippedAbilities.ArrayNum; ++I)
        {
            const auto Address = EquippedAbilities.Data + static_cast<uint64>(I) * FortAssets::SoftObjectPtrSize;
            if (!FortAssets::ResolveSoftObject(Runtime, Address, Runtime.FindClass("Class"))) return false;
        }
        struct FEquipWeaponDefinitionParameters
        {
            FRemoteAddress WeaponData = InvalidRemoteAddress;
            FGuid ItemEntryGuid;
            FRemoteAddress ReturnValue = InvalidRemoteAddress;
        } Equip;
        static_assert(sizeof(FEquipWeaponDefinitionParameters) == 32);

        Equip.WeaponData = WeaponDefinition.GetAddress();
        Equip.ItemEntryGuid = ItemGuid;
        const bool bGuestPickaxe = bLateGame && WeaponDefinition.IsA("FortWeaponMeleeItemDefinition") && Controller.IsRemote();
        // Significance can re-enable animation throttling after spawn. Dedicated matches
        // skip the listen host's periodic refresh, so check the pose before the montage starts.
        if (bGuestPickaxe) FortGuestSmoothing::ApplyMeshAnimation(Pawn.GetObjectProperty("Mesh"));
        const auto PreviousWeapon = Pawn.GetObjectProperty("CurrentWeapon");
        bool bEquipped = false;
        if (IsTrap(Entry.ItemDefinition))
        {
            // A trap needs AFortPawn::PickUpActor (0x1038f0120), the server's own
            // deco path: it equips the tool and then hands it the deco definition
            // (vtable +0xb78). EquipWeaponDefinition alone leaves the tool without
            // a definition, so it only played its equip sound: no preview, no placement.
            struct FPickUpActorParameters
            {
                FRemoteAddress PickupTarget = InvalidRemoteAddress;
                FRemoteAddress PlacementDecoItemDefinition = InvalidRemoteAddress;
                uint8 ReturnValue = 0;
                uint8 Pad[7]{};
            } PickUp;
            static_assert(sizeof(FPickUpActorParameters) == 24);
            PickUp.PlacementDecoItemDefinition = Entry.ItemDefinition.GetAddress();
            const auto Tool = Pawn.InvokeFunction("PickUpActor", &PickUp, sizeof(PickUp)) && PickUp.ReturnValue ?
                Pawn.GetObjectProperty("CurrentWeapon") : FObjectHandle();
            if (Tool.IsA("FortDecoTool"))
            {
                // PickUpActor equips with a placeholder GUID; consumption looks the stack up by it.
                Tool.SetProperty<FGuid>("ItemEntryGuid", ItemGuid);
                if (Tool.IsA("FortDecoTool_ContextTrap"))
                {
                    FRemoteAddress Definition = Entry.ItemDefinition.GetAddress();
                    if (!Tool.InvokeFunction("SetContextTrapItemDefinition", &Definition, sizeof(Definition)))
                        Tool.SetObjectProperty("ContextTrapItemDefinition", Entry.ItemDefinition);
                }
                Equip.ReturnValue = Tool.GetAddress();
                bEquipped = true;
            }
            else UE_LOG_WARNING("Inventory", "PickUpActor did not give a trap tool for " + Entry.ItemDefinition.GetName());
        }
        if (!bEquipped)
            bEquipped = Pawn.InvokeFunction("EquipWeaponDefinition", &Equip, sizeof(Equip)) && Equip.ReturnValue != InvalidRemoteAddress;
        if (!bEquipped)
        {
            UE_LOG_WARNING("Inventory", "The pawn did not equip " + Entry.ItemDefinition.GetName());
        }
        else
        {
            const auto Weapon = Runtime.MakeHandle(Equip.ReturnValue);
            // The item's projectile is a soft class. Keep the resolved class on
            // the equipped ranged actor when native equip left its template empty.
            if (ProjectileClass && Weapon.IsA("FortWeaponRanged") && !Weapon.GetObjectProperty("ProjectileTemplate"))
                Weapon.SetObjectProperty("ProjectileTemplate", ProjectileClass);
            RestrictWeaponScopeToOwner(Weapon);
            // Replaying OnRep after attachment overwrites PreviousWeapon with the pickaxe.
            const auto Attachment = bGuestPickaxe ? GetPickaxeAttachment(Weapon.GetAddress(),
                Pawn.GetObjectProperty("CurrentWeapon").GetAddress(), Pawn.GetObjectProperty("CurrentlyAttachedWeapon").GetAddress(),
                Weapon.GetBoolProperty("bActorIsBeingDestroyed")) : EPickaxeAttachment::NeedsNotify;
            if (Attachment == EPickaxeAttachment::Stale) return false;
            if (Attachment == EPickaxeAttachment::NeedsNotify)
            {
                FRemoteAddress OldWeapon = PreviousWeapon && !PreviousWeapon.GetBoolProperty("bActorIsBeingDestroyed") ? PreviousWeapon.GetAddress() : 0;
                Pawn.InvokeFunction("OnRep_CurrentWeapon", &OldWeapon, sizeof(OldWeapon));
            }
            if (bGuestPickaxe)
            {
                AActor(Weapon).ForceNetUpdate();
                AActor(Pawn).ForceNetUpdate();
                return true;
            }
            // EquipWeaponDefinition's server inventory lookup is stripped. The
            // actor otherwise always starts empty, even for a loaded pickup.
            const int32 Before = Weapon.GetProperty<int32>("AmmoCount");
            int32 Capacity = 0;
            if (Weapon.InvokeFunction("GetBulletsPerClip", &Capacity, sizeof(Capacity)) && Capacity > 0)
            {
                Weapon.SetProperty<int32>("AmmoCount", std::clamp(Entry.LoadedAmmo, 0, Capacity));
                int32 Old = Before;
                Weapon.InvokeFunction("OnRep_AmmoCount", &Old, sizeof(Old));
            }
        }
        return bEquipped;
    }
    // ServerExecuteInventoryItem is an empty stub here that the host itself
    // implements with this function; never route back through it.
    return false;
#endif

    struct FServerExecuteInventoryItemParameters
    {
        FGuid ItemGuid;
    } Parameters;

    Parameters.ItemGuid = ItemGuid;

    return Controller.GetObject().InvokeFunction("ServerExecuteInventoryItem", &Parameters, sizeof(Parameters));
}

bool FFortInventory::AddResource(EFortResourceType ResourceType, int32 Count, int32* AddedCount) const
{
    if (AddedCount) *AddedCount = 0;
    if (Count <= 0) return false;
    const std::string Path = ResourceTypeToPath(ResourceType);
    if (Path.empty())
    {
        return false;
    }

    const FObjectHandle Definition = FindItemDefinition(Path);
    if (!Definition)
    {
        return false;
    }
#if FORT_PLATFORM_MAC
    const auto& Runtime = Controller.GetRuntime();
    struct { FRemoteAddress Controller; uint8 Type; uint8 Padding[3]; int32 Max; } Limit{Controller.GetAddress(), ToUnderlying(ResourceType), {}, 0};
    // The native limit makes FortPlayerController virtual calls. An AI bot's
    // controller is an AIController: passing one crashes the client.
    if (Controller.GetObject().IsA("FortPlayerController"))
        Runtime.GetClassDefaultObject("FortKismetLibrary").InvokeFunction("GetResourceMaxStackSize", &Limit, sizeof(Limit));
    const int32 MaxCount = Limit.Max > 0 ? Limit.Max : 999;
    const auto Existing = FindItemByDefinition(Definition);
    if (Existing.IsValid()) {
        const int32 NewCount = static_cast<int32>(std::min<int64>(static_cast<int64>(Existing.Count) + Count, MaxCount));
        if (NewCount <= Existing.Count || !SetEntryCount(Existing, NewCount)) return false;
        const int32 ActualAdded = FindItemByDefinition(Definition).Count - Existing.Count;
        if (AddedCount) *AddedCount = std::max(ActualAdded, 0);
        return ActualAdded > 0;
    }
    Count = std::min(Count, MaxCount);
    const auto Before = FindItemByDefinition(Definition).Count;
    if (!GiveItem(Definition, Count, 1)) return false;
    const int32 ActualAdded = FindItemByDefinition(Definition).Count - Before;
    if (AddedCount) *AddedCount = std::max(ActualAdded, 0);
    return ActualAdded > 0;
#else
    const bool Granted = GiveItem(Definition, Count, 1);
    if (Granted && AddedCount) *AddedCount = Count;
    return Granted;
#endif
}

FObjectHandle FFortInventory::FindItemInstance(const FObjectHandle& Component, const FGuid& ItemGuid)
{
    if (!Component)
    {
        return {};
    }

    const FUnrealRuntime& Runtime = Component.GetRuntime();
    const FItemListLayout& Layout = ResolveItemListLayout(Runtime);
    const FRemoteAddress List = Component.GetPropertyAddress("Inventory");
    if (!Layout.IsValid() || Layout.ItemInstancesOffset < 0 || List == InvalidRemoteAddress)
    {
        return {};
    }

    const auto Instances = Runtime.GetMemory().Read<FScriptArrayView>(List + Layout.ItemInstancesOffset);
    if (Instances.Data == InvalidRemoteAddress || Instances.ArrayNum < 0 || Instances.ArrayNum > 4096)
    {
        return {};
    }

    for (int32 Index = 0; Index < Instances.ArrayNum; ++Index)
    {
        const FObjectHandle Item = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Instances.Data + Index * sizeof(FRemoteAddress)));
        const FRemoteAddress Entry = Item.GetPropertyAddress("ItemEntry");
        if (Entry != InvalidRemoteAddress && Runtime.GetMemory().Read<FGuid>(Entry + Layout.EntryGuidOffset) == ItemGuid)
        {
            return Item;
        }
    }

    return {};
}

FRemoteAddress FFortInventory::FindInstanceEntry(const FGuid& ItemGuid) const
{
    return FindItemInstance(GetInventoryComponent(), ItemGuid).GetPropertyAddress("ItemEntry");
}

bool FFortInventory::SetEntryCount(const FFortItemEntryView& Entry, int32 Count) const
{
#if FORT_PLATFORM_MAC
    const FUnrealRuntime& Runtime = Controller.GetRuntime();
    const FItemListLayout& Layout = ResolveItemListLayout(Runtime);
    if (!Entry.IsValid() || !Layout.IsValid() || !Layout.EntryDirty.IsValid() || Layout.EntryDirty.Offset + Layout.EntryDirty.ByteOffset >= Layout.EntryStride)
    {
        return false;
    }

    const FRemoteAddress Instance = FindInstanceEntry(Entry.ItemGuid);
    if (Instance == InvalidRemoteAddress || !Runtime.GetMemory().Write<int32>(Entry.EntryAddress + Layout.EntryCountOffset, Count))
    {
        return false;
    }

    // The native local update broadcasts OnItemChanged only for dirty replicated
    // entries; changing Count alone leaves the HUD cached.
    const FRemoteAddress DirtyAddress = Entry.EntryAddress + Layout.EntryDirty.Offset + Layout.EntryDirty.ByteOffset;
    const uint8 Dirty = Runtime.GetMemory().Read<uint8>(DirtyAddress) | Layout.EntryDirty.FieldMask;
    if (!Runtime.GetMemory().Write<uint8>(DirtyAddress, Dirty))
    {
        return false;
    }

    MarkReplicatedEntriesDirty(Entry.EntryAddress);
    Update();
    return Runtime.GetMemory().Read<int32>(Instance + Layout.EntryCountOffset) == Count;
#else
    return false;
#endif
}

bool FFortInventory::SetItemLoadedAmmo(const FGuid& ItemGuid, int32 LoadedAmmo) const
{
    return Controller && LoadedAmmo >= 0 && SetEntryLoadedAmmo(FindItemByGuid(ItemGuid), LoadedAmmo);
}

bool FFortInventory::SetEntryLoadedAmmo(const FFortItemEntryView& Entry, int32 LoadedAmmo) const
{
    if (!Entry.IsValid()) return false;
    const auto& Runtime = Controller.GetRuntime();
    const auto& Layout = ResolveItemListLayout(Runtime);
    if (Layout.EntryLoadedAmmoOffset < 0 || Layout.EntryLoadedAmmoOffset + 4 > Layout.EntryStride ||
        !Layout.EntryDirty.IsValid() || Layout.EntryDirty.Offset + Layout.EntryDirty.ByteOffset >= Layout.EntryStride) return false;
    const auto Instance = FindInstanceEntry(Entry.ItemGuid);
    if (!Instance) return false;
    const auto& Memory = Runtime.GetMemory();
    if (!Memory.Write<int32>(Entry.EntryAddress + Layout.EntryLoadedAmmoOffset, LoadedAmmo) ||
        !Memory.Write<int32>(Instance + Layout.EntryLoadedAmmoOffset, LoadedAmmo)) return false;
    const auto DirtyAddress = Entry.EntryAddress + Layout.EntryDirty.Offset + Layout.EntryDirty.ByteOffset;
    if (!Memory.Write<uint8>(DirtyAddress, Memory.Read<uint8>(DirtyAddress) | Layout.EntryDirty.FieldMask)) return false;
    MarkReplicatedEntriesDirty(Entry.EntryAddress);
    Update();
    const auto Updated = FindItemByGuid(Entry.ItemGuid);
    return Updated.IsValid() && Updated.LoadedAmmo == LoadedAmmo;
}

void FFortInventory::SyncEquippedAmmo(FEquippedAmmoSample* Sample) const
{
#if FORT_PLATFORM_MAC
    if (!Controller) return;
    const auto Weapon = Controller.GetPawn().GetObject().GetObjectProperty("CurrentWeapon");
    if (!Weapon || Weapon.GetBoolProperty("bActorIsBeingDestroyed"))
    {
        if (Sample) *Sample = {};
        return;
    }

    const auto Guid = Weapon.GetProperty<FGuid>("ItemEntryGuid");
    const int32 Ammo = Weapon.GetProperty<int32>("AmmoCount", -1);
    if (!Guid.IsValid() || Ammo < 0) return;
    const uint64 Now = Sample ? FPlatformMisc::GetTimeMilliseconds() : 0;
    // Recheck unchanged magazines periodically in case another inventory operation changed the entry.
    if (Sample && Sample->Weapon == Weapon.GetAddress() && Sample->ItemGuid == Guid &&
        Sample->Ammo == Ammo && Now < Sample->VerifyAfter) return;

    const auto Entry = FindItemByGuid(Guid);
    if (!Entry.IsValid()) return;
    if (Entry.LoadedAmmo != Ammo)
    {
        if (!SetEntryLoadedAmmo(Entry, Ammo)) return;
        // A local authority does not receive replication callbacks. This native
        // notification updates the HUD's cached magazine/reserve and delegates.
        int32 Old = Entry.LoadedAmmo;
        Weapon.InvokeFunction("OnRep_AmmoCount", &Old, sizeof(Old));
    }
    if (Sample) *Sample = {Weapon.GetAddress(), Guid, Ammo, Now + 500};
#endif
}

bool FFortInventory::SetItemCount(const FGuid& ItemGuid, int32 Count) const
{
    const FFortItemEntryView Entry = FindItemByGuid(ItemGuid);
    if (!Entry.IsValid())
    {
        return false;
    }

    return Count <= 0 ? RemoveItem(ItemGuid) : SetEntryCount(Entry, Count);
}

bool FFortInventory::RemoveItemCount(const FGuid& ItemGuid, int32 Count, bool bForceRemoval) const
{
    if (Count == 0)
    {
        return true;
    }

    const FFortItemEntryView Entry = FindItemByGuid(ItemGuid);
    if (!Entry.IsValid())
    {
        return false;
    }

    const int32 Remaining = CalculateRemainingStackCount(Entry.Count, Count);
    const bool bRemoved = Remaining > 0 || (!bForceRemoval && Entry.ItemDefinition.GetBoolProperty("bPersistInInventoryWhenFinalStackEmpty")) ?
        SetEntryCount(Entry, Remaining) : RemoveItem(ItemGuid);
    if (bRemoved)
    {
        UE_LOG_DISPLAY("Inventory", "Removed " + std::to_string(Entry.Count - Remaining) + " " + Entry.ItemDefinition.GetName());
    }
    return bRemoved;
}

FObjectHandle FFortInventory::GetResourceDefinition(EFortResourceType ResourceType) const
{
    const std::string Path = ResourceTypeToPath(ResourceType);
    return Path.empty() ? FObjectHandle() : FindItemDefinition(Path);
}

int32 FFortInventory::GetResourceCount(EFortResourceType ResourceType) const
{
    const FObjectHandle Definition = GetResourceDefinition(ResourceType);
    const FFortItemEntryView Entry = Definition ? FindItemByDefinition(Definition) : FFortItemEntryView();
    return Entry.IsValid() ? std::max(Entry.Count, 0) : 0;
}

bool FFortInventory::ConsumeResource(EFortResourceType ResourceType, int32 Count) const
{
    const FObjectHandle Definition = GetResourceDefinition(ResourceType);
    const FFortItemEntryView Entry = Definition ? FindItemByDefinition(Definition) : FFortItemEntryView();
    // An empty resource stack stays listed, as the HUD shows a zero count.
    return Count > 0 && Entry.IsValid() && Entry.Count >= Count && SetEntryCount(Entry, Entry.Count - Count);
}

bool FFortInventory::IsTrap(const FObjectHandle& ItemDefinition)
{
    // FortTrapItemDefinition derives from the deco definition.
    return ItemDefinition && ItemDefinition.IsA("FortDecoItemDefinition");
}

bool FFortInventory::OccupiesQuickbarSlot(const FObjectHandle& ItemDefinition)
{
    // The deco definition derives from the weapon definition, so traps are ruled
    // out before the weapon test below.
    if (!ItemDefinition || ItemDefinition.IsA("FortWeaponMeleeItemDefinition") || ItemDefinition.IsA("FortBuildingItemDefinition") ||
        ItemDefinition.IsA("FortEditToolItemDefinition") || IsTrap(ItemDefinition))
    {
        return false;
    }

    return ItemDefinition.IsA("FortWeaponItemDefinition") || ItemDefinition.IsA("FortConsumableItemDefinition") ||
        ItemDefinition.IsA("FortGadgetItemDefinition");
}

int32 FFortInventory::CountQuickbarItems() const
{
    int32 Count = 0;
    for (const auto& Entry : GetItems())
    {
        if (Entry.IsValid() && OccupiesQuickbarSlot(Entry.ItemDefinition))
        {
            ++Count;
        }
    }
    return Count;
}

int32 FFortInventory::GetMaxStackSize(const FObjectHandle& ItemDefinition)
{
    const FPropertyInfo Property = ItemDefinition ? ItemDefinition.FindProperty("MaxStackSize") : FPropertyInfo();
    if (!Property.IsValid())
    {
        return 1;
    }

    // An FScalableFloat on this build, whose Value comes first; an int32 elsewhere.
    const FRemoteAddress Address = ItemDefinition.GetAddress() + Property.Offset;
    const FRemoteMemory& Memory = ItemDefinition.GetRuntime().GetMemory();
    const float Value = Property.ElementSize == sizeof(int32) ? static_cast<float>(Memory.Read<int32>(Address)) : FortAssets::EvaluateScalableFloat(ItemDefinition.GetRuntime(), Address);
    return std::isfinite(Value) && Value >= 1.0f ? static_cast<int32>(std::min(Value, 100000.0f)) : 1;
}

int32 FFortInventory::AddItem(const FObjectHandle& ItemDefinition, int32 Count, int32 LoadedAmmo, bool bStackOnly) const
{
    if (!ItemDefinition || Count <= 0 || !ItemDefinition.IsA("FortItemDefinition"))
    {
        return 0;
    }

    if (!bStackOnly && ItemDefinition.IsA("FortResourceItemDefinition"))
    {
        for (const EFortResourceType Type : {EFortResourceType::Wood, EFortResourceType::Stone, EFortResourceType::Metal})
        {
            if (GetResourceDefinition(Type) != ItemDefinition) continue;
            int32 Added = 0;
            AddResource(Type, Count, &Added);
            return Added;
        }
    }

    const int32 MaxStackSize = GetMaxStackSize(ItemDefinition);
    bool HasStack = false;
    for (const auto& Existing : GetItems())
    {
        if (Existing.ItemDefinition != ItemDefinition) continue;
        HasStack = true;
        if (MaxStackSize <= 1 || Existing.Count >= MaxStackSize || (bStackOnly && Existing.Count <= 0)) continue;
        const int32 Space = CalculateStackSpace(Existing.Count, Count, MaxStackSize);
        return Space > 0 && SetEntryCount(Existing, Existing.Count + Space) ? Space : 0;
    }
    if (bStackOnly || (HasStack && MaxStackSize > 1 && !ItemDefinition.GetBoolProperty("bAllowMultipleStacks"))) return 0;

    const int32 Stack = std::min(Count, MaxStackSize);
    return AddItemInstance(ItemDefinition, Stack, 1, LoadedAmmo) ? Stack : 0;
}

void FFortInventory::ClearInventory(bool bKeepPermanentItems) const
{
    auto Items = GetItems();
    for (auto Entry = Items.rbegin(); Entry != Items.rend(); ++Entry)
    {
        const FObjectHandle& Definition = Entry->ItemDefinition;
        if (bKeepPermanentItems && Definition && (Definition.IsA("FortWeaponMeleeItemDefinition") ||
            Definition.IsA("FortBuildingItemDefinition") || Definition.IsA("FortEditToolItemDefinition")))
        {
            continue;
        }
        if (Entry->IsValid())
        {
            RemoveItem(Entry->ItemGuid);
        }
    }
}

bool FFortInventory::ApplyDefaultLoadout(const std::vector<std::string>& WeaponIdentifiers) const
{
    bool Success = true;
    for (const std::string& Identifier : WeaponIdentifiers)
    {
        const FObjectHandle Definition = FindItemDefinition(Identifier);
        if (!Definition)
        {
            UE_LOG_WARNING("Inventory", "Loadout entry " + Identifier + " could not be resolved");
            Success = false;
            continue;
        }

        Success = (FindItemByDefinition(Definition).IsValid() || GiveItem(Definition, 1, 1)) && Success;
    }

    Update();
    return Success;
}

bool FFortInventory::MarkReplicatedEntriesDirty(FRemoteAddress ChangedEntry) const
{
    const FObjectHandle Component = GetInventoryComponent();
    const FRemoteAddress List = Component ? Component.GetPropertyAddress("Inventory") : InvalidRemoteAddress;
    if (List == InvalidRemoteAddress)
    {
        return false;
    }

    // The list's ItemMap is left as it is: the server rebuilds it when the entry
    // count changes, and its writer resets it when it gives a new entry its ID.
    const FUnrealRuntime& Runtime = Component.GetRuntime();
    const FItemListLayout& Layout = ResolveItemListLayout(Runtime);
    return Layout.CanMarkReplicationDirty() && MarkFastArrayDirty(Runtime.GetMemory(), List + Layout.ArrayReplicationKeyOffset,
        ChangedEntry != InvalidRemoteAddress ? ChangedEntry + Layout.EntryReplicationKeyOffset : InvalidRemoteAddress);
}

void FFortInventory::Update() const
{
    const FObjectHandle Component = GetInventoryComponent();
    if (!Component || !Controller)
    {
        return;
    }

    // Despite its name, this also rebuilds the native GUID-to-entry and
    // GUID-to-instance maps. Guests and bots need those authoritative lookups
    // before replication or equipment/cost checks, just like the local player.
    Component.SetBoolProperty("bRequiresLocalUpdate", true);
    Component.InvokeFunction("HandleInventoryLocalUpdate");
    Component.InvokeFunction("ForceNetUpdate");
    const FObjectHandle QuickBars = Controller.GetQuickBars();
    if (QuickBars) QuickBars.InvokeFunction("ForceNetUpdate");

    if (bBotController) return;

    AFortPlayerControllerAthena MutableController = Controller;
    MutableController.ForceUpdateQuickBar(EFortQuickBars::Primary);
    MutableController.ForceUpdateQuickBar(EFortQuickBars::Secondary);

    // Every controller lives in the listen host's process, but only a controller
    // backed by a LocalPlayer owns its UI. The guests receive the inventory and
    // quickbars through replication and refresh their UI on their own Macs.
    if (!Controller.GetObject().GetObjectProperty("Player").IsA("LocalPlayer")) return;

    const auto Weapon = Controller.GetPawn().GetObject().GetObjectProperty("CurrentWeapon");
    if (Weapon && !Weapon.GetBoolProperty("bActorIsBeingDestroyed")) Weapon.InvokeFunction("OnRep_PhantomReserveAmmo");

    MutableController.HandleWorldInventoryLocalUpdate();

    if (QuickBars)
    {
        QuickBars.InvokeFunction("OnRep_PrimaryQuickBar");
        QuickBars.InvokeFunction("OnRep_SecondaryQuickBar");
    }

}

#pragma once

#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"

#include <algorithm>

// How much of an incoming stack an existing inventory stack can take.
inline int32 CalculateStackSpace(int32 Existing, int32 Incoming, int32 MaxStackSize)
{
    if (Incoming <= 0) return 0;
    if (MaxStackSize <= 0) return Incoming;
    return std::clamp(MaxStackSize - std::max(Existing, 0), 0, Incoming);
}

// What RemoveInventoryItem leaves of a stack: a negative count takes all of it.
inline int32 CalculateRemainingStackCount(int32 Current, int32 Count)
{
    return Count < 0 ? 0 : std::max(Current - Count, 0);
}

// FFastArraySerializer::IncrementArrayReplicationKey: the key wraps and never takes
// INDEX_NONE, which a connection's base state uses for "never sent".
inline int32 NextArrayReplicationKey(int32 Key)
{
    const int32 Next = static_cast<int32>(static_cast<uint32>(Key) + 1u);
    return Next == InvalidIndex ? 0 : Next;
}

// FFastArraySerializer::MarkItemDirty/MarkArrayDirty are inlined in the client.
// The server's writer skips a list whose ArrayReplicationKey has not moved since a
// connection's last state, then resends the entries whose ReplicationKey moved; an
// entry still at ReplicationID INDEX_NONE gets its ID from the writer. Moves the
// list's key, and first the changed entry's key when there is one.
inline bool MarkFastArrayDirty(const FRemoteMemory& Memory, FRemoteAddress ArrayKey, FRemoteAddress EntryKey = InvalidRemoteAddress)
{
    if (ArrayKey == InvalidRemoteAddress) return false;
    if (EntryKey != InvalidRemoteAddress &&
        !Memory.Write<int32>(EntryKey, static_cast<int32>(static_cast<uint32>(Memory.Read<int32>(EntryKey)) + 1u))) return false;
    return Memory.Write<int32>(ArrayKey, NextArrayReplicationKey(Memory.Read<int32>(ArrayKey)));
}

struct FFortItemEntryView
{
    FRemoteAddress EntryAddress = InvalidRemoteAddress;
    FObjectHandle ItemDefinition;
    FGuid ItemGuid;
    int32 Count = 0;
    int32 LoadedAmmo = 0;

    bool IsValid() const
    {
        return EntryAddress != InvalidRemoteAddress;
    }
};

class FFortInventory
{
public:
    FFortInventory() = default;

    explicit FFortInventory(const AFortPlayerControllerAthena& InController);

    bool IsValid() const;

    FObjectHandle GetInventoryComponent() const;

    int32 GetItemCount() const;

    FFortItemEntryView GetItemAt(int32 Index) const;

    // Use one fresh bulk read when inspecting several items. Take a new snapshot after inventory mutations.
    std::vector<FFortItemEntryView> GetItems() const;

    FFortItemEntryView FindItemByDefinition(const FObjectHandle& ItemDefinition) const;

    FFortItemEntryView FindItemByGuid(const FGuid& ItemGuid) const;

    static FObjectHandle FindItemInstance(const FObjectHandle& Inventory, const FGuid& ItemGuid);

    FFortItemEntryView FindFirstItemOfClass(std::string_view ItemDefinitionClassPath) const;

    bool GiveItem(const FObjectHandle& ItemDefinition, int32 Count, int32 Level) const;

    bool RemoveItem(const FGuid& ItemGuid) const;

    bool EquipItem(const FGuid& ItemGuid, bool bLateGame = false) const;

    bool AddResource(EFortResourceType ResourceType, int32 Count, int32* AddedCount = nullptr) const;

    // Adds what a pickup holds: onto an existing stack up to the definition's maximum
    // (resources use their native limit), otherwise as a new entry. Stack-only
    // transfers require a nonempty stack. Returns the count added.
    int32 AddItem(const FObjectHandle& ItemDefinition, int32 Count, int32 LoadedAmmo = 0, bool bStackOnly = false) const;

    // A count of zero or less removes the entry.
    bool SetItemCount(const FGuid& ItemGuid, int32 Count) const;
    bool SetItemLoadedAmmo(const FGuid& ItemGuid, int32 LoadedAmmo) const;
    struct FEquippedAmmoSample
    {
        FRemoteAddress Weapon = InvalidRemoteAddress;
        FGuid ItemGuid;
        int32 Ammo = -1;
        uint64 VerifyAfter = 0;
    };
    void SyncEquippedAmmo(FEquippedAmmoSample* Sample = nullptr) const;

    // IFortInventoryOwnerInterface::RemoveInventoryItem: ammo, consumables and thrown
    // items. An emptied stack whose definition persists when empty stays listed.
    bool RemoveItemCount(const FGuid& ItemGuid, int32 Count, bool bForceRemoval) const;

    int32 GetResourceCount(EFortResourceType ResourceType) const;

    bool ConsumeResource(EFortResourceType ResourceType, int32 Count) const;

    FObjectHandle GetResourceDefinition(EFortResourceType ResourceType) const;

    // Weapons, consumables and gadgets take one of the backpack's five quickbar
    // slots; the pickaxe, building pieces, the edit tool, traps (launch pad,
    // campfire: they sit in the building bar), ammo and resources do not.
    static bool OccupiesQuickbarSlot(const FObjectHandle& ItemDefinition);

    static bool IsTrap(const FObjectHandle& ItemDefinition);

    int32 CountQuickbarItems() const;

    static int32 GetMaxStackSize(const FObjectHandle& ItemDefinition);

    // bKeepPermanentItems keeps the pickaxe, the building pieces and the edit tool with their GUIDs:
    // a client that re-equips its pickaxe right after a respawn still names an item the server knows.
    void ClearInventory(bool bKeepPermanentItems = false) const;

    bool ApplyDefaultLoadout(const std::vector<std::string>& WeaponIdentifiers) const;

    void Update() const;

private:
    FObjectHandle FindItemDefinition(std::string_view Identifier) const;

    bool AddItemInstance(const FObjectHandle& ItemDefinition, int32 Count, int32 Level, int32 LoadedAmmo = 0) const;

    // Sends a change of the replicated entries to the owner's client: the list
    // after an entry was added or removed, or one entry changed in place.
    bool MarkReplicatedEntriesDirty(FRemoteAddress ChangedEntry = InvalidRemoteAddress) const;

    // The ItemEntry of the item instance listed with this guid.
    FRemoteAddress FindInstanceEntry(const FGuid& ItemGuid) const;

    bool SetEntryCount(const FFortItemEntryView& Entry, int32 Count) const;
    bool SetEntryLoadedAmmo(const FFortItemEntryView& Entry, int32 LoadedAmmo) const;

    AFortPlayerControllerAthena Controller;
    bool bBotController = false;
};

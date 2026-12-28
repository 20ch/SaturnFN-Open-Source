#pragma once

#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

#include <array>
#include <cstring>
#include <vector>

// The squad panel at the top left lists the players that AFortGameStateAthena's
// GameMemberInfoArray puts in the local player's squad. Every game builds its squads
// from that list: FGameMemberInfo::PostReplicatedAdd calls NotifyGameMemberAdded,
// which fills the team and squad maps GetSquadMemberPlayerStates reads. A server's
// game mode lists each player it seats; the Mac client compiled that out, and
// OnRep_SquadId registers nothing outside NM_Client. The host lists each human
// itself: the entry replicates to the guests, and the host notifies its own game.
namespace FortGameMembers
{
// A missing entry cannot be recovered by resending the existing array.
struct FPanelRegistration
{
    int32 AttemptsLeft = 0;
    void Start(bool LateGame, int32 TeamSize, bool Listed)
    {
        AttemptsLeft = LateGame && TeamSize == 2 && !Listed ? 3 : 0;
    }
    bool Pending() const { return AttemptsLeft > 0; }
    void Record(bool Listed)
    {
        AttemptsLeft = Listed || !Pending() ? 0 : AttemptsLeft - 1;
    }
};

// FUniqueNetIdRepl: vtable, TSharedPtr<const FUniqueNetId> (the id, then its
// reference controller) and the TArray<uint8> ReplicationBytes cache.
constexpr int32 UniqueIdSize = 0x28;
constexpr int32 UniqueIdObject = 0x8;
constexpr int32 UniqueIdReferenceController = 0x10;
constexpr int32 UniqueIdReplicationBytes = 0x18;
// FReferenceControllerBase: vtable, then the shared reference count.
constexpr int32 SharedReferenceCount = 0x8;
// FFastArraySerializerItem: ReplicationID, ReplicationKey, MostRecentArrayReplicationKey.
constexpr int32 SerializerItemSize = 0xc;

using FUniqueIdBytes = std::array<uint8, UniqueIdSize>;

// FGameMemberInfo: the serializer item, then SquadId, TeamIndex and MemberUniqueId.
struct FLayout
{
    int32 Size = 0;
    int32 SquadId = InvalidIndex;
    int32 TeamIndex = InvalidIndex;
    int32 MemberUniqueId = InvalidIndex;

    bool IsValid() const
    {
        return SquadId >= SerializerItemSize && SquadId < Size && TeamIndex >= SerializerItemSize && TeamIndex < Size &&
            MemberUniqueId >= SerializerItemSize && MemberUniqueId + UniqueIdSize <= Size;
    }
};

inline FRemoteAddress ReadAddress(const FUniqueIdBytes& Id, int32 Offset)
{
    FRemoteAddress Value = InvalidRemoteAddress;
    std::memcpy(&Value, Id.data() + Offset, sizeof(Value));
    return Value;
}

// A new entry has no replication ID yet: the server's writer assigns one. Its id
// shares the member's FUniqueNetId, and ReplicationBytes is the entry's own copy.
inline std::vector<uint8> MakeEntry(const FLayout& Layout, uint8 SquadId, uint8 TeamIndex, const FUniqueIdBytes& UniqueId,
    const FScriptArrayView& ReplicationBytes)
{
    std::vector<uint8> Entry(static_cast<size_t>(Layout.Size), 0);
    const int32 Unassigned = InvalidIndex;
    for (const int32 Offset : {0, 4, 8}) std::memcpy(Entry.data() + Offset, &Unassigned, sizeof(Unassigned));
    Entry[Layout.SquadId] = SquadId;
    Entry[Layout.TeamIndex] = TeamIndex;
    std::memcpy(Entry.data() + Layout.MemberUniqueId, UniqueId.data(), UniqueId.size());
    std::memcpy(Entry.data() + Layout.MemberUniqueId + UniqueIdReplicationBytes, &ReplicationBytes, sizeof(ReplicationBytes));
    return Entry;
}
}

class FFortGameMembers
{
public:
    void Initialize(FEngineRuntime& InEngine) { Engine = &InEngine; }

    // Lists a human player in its squad, for the host's game and every guest's, once.
    bool Add(const AFortGameStateAthena& GameState, const AFortPlayerStateAthena& PlayerState) const
    {
#if FORT_PLATFORM_MAC
        using namespace FortGameMembers;
        if (!Engine || !GameState || !PlayerState) return false;
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto& Memory = Runtime.GetMemory();
        const auto& Image = Runtime.GetImage();
        const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
        const auto Notify = Image.GetBaseAddress() + Offsets.NotifyGameMemberAdded;
        if (Image.GetBuildIdentifier() != Offsets.MachObjectUUID || !Offsets.NotifyGameMemberAdded ||
            Image.FindDeclaredFunctionStart(Notify) != Notify) return false;

        const auto EntryType = Runtime.FindObject("/Script/FortniteGame.GameMemberInfo");
        const auto ListType = Runtime.FindObject("/Script/FortniteGame.GameMemberInfoArray");
        const auto IdType = Runtime.FindObject("/Script/Engine.UniqueNetIdRepl");
        if (!EntryType || !ListType || !IdType) return false;
        const int32 PropertiesSize = Runtime.GetLayout().UStruct_PropertiesSize;
        FLayout Layout;
        Layout.Size = Memory.Read<int32>(EntryType.GetAddress() + PropertiesSize);
        Layout.SquadId = Runtime.FindPropertyInStruct(EntryType.GetAddress(), "SquadId").Offset;
        Layout.TeamIndex = Runtime.FindPropertyInStruct(EntryType.GetAddress(), "TeamIndex").Offset;
        Layout.MemberUniqueId = Runtime.FindPropertyInStruct(EntryType.GetAddress(), "MemberUniqueId").Offset;
        const auto Members = Runtime.FindPropertyInStruct(ListType.GetAddress(), "Members");
        const auto ListKey = Runtime.FindPropertyInStruct(ListType.GetAddress(), "ArrayReplicationKey");
        const auto List = GameState.GetObject().GetPropertyAddress("GameMemberInfoArray");
        const auto IdAddress = PlayerState.GetObject().GetPropertyAddress("UniqueId");
        if (!Layout.IsValid() || Memory.Read<int32>(IdType.GetAddress() + PropertiesSize) != UniqueIdSize ||
            !Members.IsValid() || !ListKey.IsValid() || !List || !IdAddress)
        {
            UE_LOG_WARNING("Squads", "The game member list does not have the expected layout");
            return false;
        }

        FUniqueIdBytes Id{};
        if (!Memory.ReadRaw(IdAddress, Id.data(), Id.size())) return false;
        const FRemoteAddress Object = ReadAddress(Id, UniqueIdObject);
        const FRemoteAddress References = ReadAddress(Id, UniqueIdReferenceController);
        const int32 ReferenceCount = References ? Memory.Read<int32>(References + SharedReferenceCount) : 0;
        if (!Object || ReferenceCount <= 0 || ReferenceCount > (1 << 20))
        {
            UE_LOG_WARNING("Squads", PlayerState.GetPlayerName() + " has no network id; the squad panel cannot list it");
            return false;
        }

        FScriptArrayView Array = Memory.Read<FScriptArrayView>(List + Members.Offset);
        if (Array.ArrayNum < 0 || Array.ArrayNum > 256 || (Array.ArrayNum > 0 && !Array.Data)) return false;
        for (int32 Index = 0; Index < Array.ArrayNum; ++Index)
            if (Memory.ReadPointer(Array.Data + static_cast<uint64>(Index) * Layout.Size + Layout.MemberUniqueId + UniqueIdObject) == Object)
                return true;

        // Storage a native TArray keeps must come from the game's allocator.
        auto& Bridge = Runtime.GetBridge();
        const auto Realloc = Image.GetBaseAddress() + Offsets.MemoryRealloc;
        FScriptArrayView Bytes = Memory.Read<FScriptArrayView>(IdAddress + UniqueIdReplicationBytes);
        if (Bytes.ArrayNum < 0 || Bytes.ArrayNum > 1024 || (Bytes.ArrayNum > 0 && !Bytes.Data)) return false;
        if (Bytes.ArrayNum > 0)
        {
            std::vector<uint8> Copy(static_cast<size_t>(Bytes.ArrayNum));
            if (!Memory.ReadRaw(Bytes.Data, Copy.data(), Copy.size())) return false;
            const FRemoteAddress Storage = Bridge.CallFunction(Realloc, {0, Copy.size(), 16});
            if (!Bridge.WasLastCallSuccessful() || !Storage || !Memory.WriteRaw(Storage, Copy.data(), Copy.size())) return false;
            Bytes = {Storage, Bytes.ArrayNum, Bytes.ArrayNum};
        }
        const FRemoteAddress Data = Bridge.CallFunction(Realloc, {Array.Data, static_cast<uint64>(Array.ArrayNum + 1) * Layout.Size, 16});
        if (!Bridge.WasLastCallSuccessful() || !Data) return false;

        const uint8 SquadId = PlayerState.GetObject().GetProperty<uint8>("SquadId");
        const uint8 TeamIndex = static_cast<uint8>(PlayerState.GetTeamIndex());
        const auto Entry = MakeEntry(Layout, SquadId, TeamIndex, Id, Bytes);
        const FRemoteAddress EntryAddress = Data + static_cast<uint64>(Array.ArrayNum) * Layout.Size;
        if (!Memory.WriteRaw(EntryAddress, Entry.data(), Entry.size())) return false;
        // The entry's id holds its own reference, which its destructor releases.
        Memory.Write<int32>(References + SharedReferenceCount, ReferenceCount + 1);
        Memory.Write(List + Members.Offset, FScriptArrayView{Data, Array.ArrayNum + 1, Array.ArrayNum + 1});
        MarkFastArrayDirty(Memory, List + ListKey.Offset);

        // The host's game never receives its own entry: run what PostReplicatedAdd runs.
        Bridge.CallFunction(Notify, {GameState.GetAddress(), SquadId, TeamIndex, EntryAddress + Layout.MemberUniqueId});
        UE_LOG_DISPLAY("Squads", "Listed " + PlayerState.GetPlayerName() + " in squad " + std::to_string(SquadId) +
            " (team " + std::to_string(TeamIndex) + ")");
        return Bridge.WasLastCallSuccessful();
#else
        (void)GameState;
        (void)PlayerState;
        return false;
#endif
    }

    // A guest's game looks the new member's player state up the moment the entry arrives
    // (NotifyGameMemberAdded 0x28bb040) and never again: an entry that came before the
    // player state left that teammate out of the squad panel for the whole match, while
    // the guest's own entry always found its own state. Hands every entry a new ID, so each
    // game drops the old one and adds it again, now that the player states are there.
    // Returns the number of entries republished.
    int32 Republish(const AFortGameStateAthena& GameState) const
    {
#if FORT_PLATFORM_MAC
        using namespace FortGameMembers;
        if (!Engine || !GameState) return 0;
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto& Memory = Runtime.GetMemory();
        const auto EntryType = Runtime.FindObject("/Script/FortniteGame.GameMemberInfo");
        const auto ListType = Runtime.FindObject("/Script/FortniteGame.GameMemberInfoArray");
        if (!EntryType || !ListType) return 0;
        const int32 Size = Memory.Read<int32>(EntryType.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        const auto Members = Runtime.FindPropertyInStruct(ListType.GetAddress(), "Members");
        const auto ListKey = Runtime.FindPropertyInStruct(ListType.GetAddress(), "ArrayReplicationKey");
        const auto List = GameState.GetObject().GetPropertyAddress("GameMemberInfoArray");
        if (Size < SerializerItemSize || !Members.IsValid() || !ListKey.IsValid() || !List) return 0;
        const FScriptArrayView Array = Memory.Read<FScriptArrayView>(List + Members.Offset);
        if (Array.ArrayNum <= 0 || Array.ArrayNum > 256 || !Array.Data) return 0;
        for (int32 Index = 0; Index < Array.ArrayNum; ++Index)
            Memory.Write<int32>(Array.Data + static_cast<uint64>(Index) * Size, InvalidIndex);
        return MarkFastArrayDirty(Memory, List + ListKey.Offset) ? Array.ArrayNum : 0;
#else
        (void)GameState;
        return 0;
#endif
    }

private:
    FEngineRuntime* Engine = nullptr;
};

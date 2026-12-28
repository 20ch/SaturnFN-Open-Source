#pragma once

#include "MacWeaponTrace.h"

namespace FortMacGroupEmote
{
// Synced emotes (High Five, Secret Handshake, Aura Transfer) run in the native
// GAB_GroupEmoteRequest: the leader waits, a second player interacts, then the
// ability pairs both pawns and calls AFortPlayerPawn::PlayGroupEmote on each. That
// server function is an empty body in this client, so neither half ever started.
// Verified layout of Mac CL 14190742.
constexpr uintptr_t PlayGroupEmoteRVA = 0x3941040;   // called only by its exec thunk (0x46e3190)
constexpr unsigned ServerPlayEmoteItemSlot = 465;    // ServerPlayEmoteItem_Implementation, which the host serves
constexpr size_t ActorRoleOffset = 0xf0, EmoteRandomNumOffset = 0x15e8;
constexpr uint8_t RoleAutonomousProxy = 2, RoleAuthority = 3;

// The follower's walk to GroupEmotePositionOffset (0x393c1d0, every pawn tick): an
// autonomous proxy adds movement input, the authority only moves the emote leash.
constexpr uintptr_t FollowerRoleRVA = 0x393c52d;      // mov role,%al; cmp $3; je; cmp $2
constexpr uintptr_t FollowerRoleResumeRVA = 0x393c53b; // jne return, on the flags of cmp $2
constexpr uintptr_t FollowerAuthorityRVA = 0x393c59f;

template<class T> T Read(const void* Object, size_t Offset)
{
    T Value;
    std::memcpy(&Value, static_cast<const uint8_t*>(Object) + Offset, sizeof(Value));
    return Value;
}

// Each half goes through its own player's emote request, as if they had chosen it.
inline void PlayGroupEmote(void* Pawn, void* EmoteAsset)
{
    using namespace FortMacWeaponTrace;
    if (!Pawn || !EmoteAsset || Read<uint8_t>(Pawn, ActorRoleOffset) != RoleAuthority) return;
    void* Controller = Read<void*>(Pawn, PawnControllerOffset);
    // An AI controller's vtable holds something else in this slot.
    if (!Controller || !(Read<uint8_t>(Controller, ControllerFlagsOffset) & PlayerControllerBit)) return;
    reinterpret_cast<void(*)(void*, void*, float)>(Read<void**>(Controller, 0)[ServerPlayEmoteItemSlot])(
        Controller, EmoteAsset, Read<float>(Pawn, EmoteRandomNumOffset));
}

// The listen player is the authority of the pawn they control: they walk as a client does.
inline uint8_t FollowerRole(void* Pawn)
{
    const uint8_t Role = Read<uint8_t>(Pawn, ActorRoleOffset);
    return Role == RoleAuthority && FortMacWeaponTrace::IsLocalHumanPawn(Pawn) ? RoleAutonomousProxy : Role;
}
}

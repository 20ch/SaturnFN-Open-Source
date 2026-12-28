#pragma once

#include "MacMapWidget.h"
#include <cstdint>

namespace FortMacTeamMap
{
// Where the minimap and the full map draw a squad member: AFortPlayerStateAthena::
// GetLocation (0x29be930) returns its LatentRepPlayerData.CurrentLocation from its
// FortTeamPrivateInfo, and its CurrentYaw for the arrow. Only clients compute
// those: AFortGameStateAthena's tick calls the local controller's latent update
// (vtable slot 716, 0x296d190) below ROLE_Authority, so the host drew every
// teammate at the origin. That update cannot simply run on the host either: it
// also rewrites the replicated LastRepLocation, which the server's own update
// (0x3a7c7b0) compares with the pawn before marking a member for replication, and
// guests would stop receiving their distant teammates.
// Verified layout of Mac CL 14190742.
constexpr uintptr_t GameStateTickGateRVA = 0x28d9004;  // ja past the latent update when Role > AutonomousProxy
constexpr uintptr_t AthenaControllerVTableRVA = 0xab72438;
constexpr unsigned UpdateLatentTeamDataSlot = 716;
constexpr uintptr_t UpdateLatentTeamDataRVA = 0x296d190;
constexpr uintptr_t MemberPawnRVA = 0x3a7c6f0;         // LatentRepPlayerData -> its live pawn, or null
constexpr uintptr_t GetActorLocationRVA = 0x38e9050;
constexpr unsigned PawnYawSlot = 706;                  // the yaw the server update replicates
constexpr uintptr_t ControllerRoleOffset = 0xf0, ControllerPlayerStateOffset = 0x228;
constexpr uintptr_t PlayerTeamPrivateOffset = 0x648;
constexpr uintptr_t MembersOffset = 0x4b0;             // LatentTeamRepData (+0x3a8).PlayerData (+0x108)
constexpr uintptr_t MemberStride = 0x78;
constexpr uintptr_t PawnIsRelevantOffset = 0x1c, CurrentLocationOffset = 0x20, CurrentYawOffset = 0x2c;
constexpr uintptr_t LastRepLocationOffset = 0x38, LastRepYawOffset = 0x64;
constexpr uintptr_t ActorDestroyingOffset = 0x5c;
constexpr uint8_t ActorDestroyingBit = 0x8;            // bActorIsBeingDestroyed
constexpr uint8_t RoleAuthority = 3;

struct FVector3 { float X, Y, Z; };

// The host's own version of the client lerp: each member's drawn position and yaw
// follow its pawn, or stay at the last replicated ones while it has none. The
// replicated fields are left to the server update.
template<class FMemberPawn, class FLocationOf, class FYawOf>
void RefreshDrawnLocations(void* TeamPrivateInfo, FMemberPawn MemberPawn, FLocationOf LocationOf, FYawOf YawOf)
{
    using FortMacMap::Field;
    auto* Members = Field<uint8_t*>(TeamPrivateInfo, MembersOffset);
    const int32_t Count = Field<int32_t>(TeamPrivateInfo, MembersOffset + sizeof(void*));
    for (int32_t Index = 0; Members && Index < Count; ++Index)
    {
        uint8_t* Member = Members + Index * MemberStride;
        void* Pawn = MemberPawn(Member);
        const bool bDrawn = Pawn && !(Field<uint8_t>(Pawn, ActorDestroyingOffset) & ActorDestroyingBit);
        Field<uint8_t>(Member, PawnIsRelevantOffset) = bDrawn;
        Field<FVector3>(Member, CurrentLocationOffset) = bDrawn ? LocationOf(Pawn) : Field<FVector3>(Member, LastRepLocationOffset);
        Field<float>(Member, CurrentYawOffset) = bDrawn ? YawOf(Pawn) : Field<float>(Member, LastRepYawOffset);
    }
}
}

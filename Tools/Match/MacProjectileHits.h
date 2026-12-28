#pragma once

#include <cstdint>

namespace FortMacProjectileHits
{
// Mac 13.40, CL 14190742. FortProjectileAthena (sniper and other bullet
// projectiles) BeginPlay (0x29e35b0) on the authority detects pawn hits itself
// only when a FortAthenaAIBotController shot it: it then sets bProcessLocalHits
// and the capsule profile FortProjectileHitAllPawns. A player's shot instead
// gets SetCollisionEnabled(NoCollision) and waits for the shooter's machine:
// its copy marks itself the local shooter (0x29e4440, from the replication
// paths), and its touch handler, vtable slot 0x6b8 (0x29e2d10), reports each hit
// (pawns and buildings) through ServerNotifyPawnHit. The listen player shoots the
// authority copy and never receives one, so the bullet flew through players, bots
// and walls without damage. Give that shot the bot's server path.
constexpr uintptr_t ProjectileVTableRVA = 0xab7fef8; // FortProjectileAthena, shared by its blueprints
constexpr unsigned BeginPlaySlot = 0x330 / 8;
constexpr uintptr_t BeginPlayRVA = 0x29e35b0;
// push rbp; mov rbp,rsp; push r15..rbx; sub rsp,0x148; mov r13,rdi; mov rax,[rip+__stack_chk_guard]; mov rax,[rax]; mov [rbp-0x30],rax
constexpr uint8_t BeginPlaySignature[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,
    0x48,0x81,0xec,0x48,0x01,0x00,0x00,0x49,0x89,0xfd,0x48,0x8b,0x05,0x0a,0xe1,0xd7,0x07,0x48,0x8b,0x00,
    0x48,0x89,0x45,0xd0};
constexpr unsigned TouchSlot = 0x6b8 / 8;
constexpr uintptr_t TouchRVA = 0x29e2d10;
// push rbp; mov rbp,rsp; push r15..rbx; sub rsp,0xb8; mov [rbp-0x38],r8; mov [rbp-0x2c],esi;
// mov al,[rdi+0x904]; and al,0x23; cmp al,0x21
constexpr uint8_t TouchSignature[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,
    0x48,0x81,0xec,0xb8,0x00,0x00,0x00,0x4c,0x89,0x45,0xc8,0x89,0x75,0xd4,0x8a,0x87,0x04,0x09,0x00,0x00,
    0x24,0x23,0x3c,0x21};

constexpr uintptr_t RoleOffset = 0xf0, InstigatorOffset = 0x118, HitFlagsOffset = 0x904;
constexpr uintptr_t CapsuleOffset = 0x638, PredictedOffset = 0x65a; // CapsuleComponent, bIsPredictedProjectile
constexpr unsigned SetCollisionProfileNameSlot = 0x648 / 8; // UPrimitiveComponent (FName, bUpdateOverlaps)
constexpr char16_t HitAllPawnsProfile[] = u"FortProjectileHitAllPawns";
constexpr uint8_t Authority = 3;
// HitFlagsOffset bits: the local shooter's copy, a hit being applied, bProcessLocalHits.
constexpr uint8_t LocalShooter = 0x01, ApplyingHit = 0x02, ProcessLocalHits = 0x20;
constexpr unsigned IsLocallyControlledSlot = 0x6d8 / 8; // APawn::IsLocallyControlled

/** True when BeginPlay left a shot of this machine's player waiting for a remote report. */
inline bool ShouldDetectOwnHits(uint8_t Role, uint8_t HitFlags, bool bPredicted, bool bInstigatorLocallyControlled)
{
    return Role == Authority && !bPredicted && !(HitFlags & ProcessLocalHits) && bInstigatorLocallyControlled;
}

constexpr unsigned GetCollisionObjectTypeSlot = 0x500 / 8; // UPrimitiveComponent, ECollisionChannel
constexpr uint8_t PawnChannel = 2; // ECC_Pawn: player, bot and guard capsules and meshes

enum class ETouch { Shipped, Ignore, Report };

/**
 * What a touch of this machine's own authority shot does. The shooter's copy
 * reports every blocking hit (walls and other buildings take their damage from
 * it) and its pawn overlaps; the authority profile also overlaps volumes (seen
 * live: a PlayableBoundsVolume), which would otherwise be taken as the shot's
 * one hit. Remote shooters' shots and shots that wait for a report keep the
 * shipped path.
 */
inline ETouch ClassifyTouch(uint8_t Role, uint8_t HitFlags, bool bInstigatorLocallyControlled, bool bIsOverlap, uint8_t OtherObjectType)
{
    if (Role != Authority || !(HitFlags & ProcessLocalHits) || !bInstigatorLocallyControlled) return ETouch::Shipped;
    if (bIsOverlap && OtherObjectType != PawnChannel) return ETouch::Ignore;
    return HitFlags & (LocalShooter | ApplyingHit) ? ETouch::Shipped : ETouch::Report;
}
}

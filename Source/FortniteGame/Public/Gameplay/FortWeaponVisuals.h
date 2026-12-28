#pragma once

#include "Runtime/CoreUObject/Public/UObject/ObjectHandle.h"

// EquipWeaponDefinition can return the spawned actor even when the pawn refused
// the switch. A completed attachment has already run the native equip callbacks.
enum class EPickaxeAttachment { Stale, NeedsNotify, Attached };

constexpr EPickaxeAttachment GetPickaxeAttachment(FRemoteAddress Pickaxe, FRemoteAddress Current, FRemoteAddress Attached, bool bDestroying)
{
    if (!Pickaxe || Pickaxe != Current || bDestroying) return EPickaxeAttachment::Stale;
    return Attached == Pickaxe ? EPickaxeAttachment::Attached : EPickaxeAttachment::NeedsNotify;
}

// B_Ranged_Generic's first-person scope is also present on ordinary NPC guns.
// In the Mac listen world those components can start visible without targeting.
// Restrict scopes belonging to NPCs and guests to their owner. Applying the
// same render flag to the local player's weapon can hide its sniper scope in
// the listen-server camera; leave its visibility to the targeting Blueprint.
// Returns whether the weapon is settled: no scope, or its visibility now suits the
// owner. Not yet when the owner has no controller or the native call failed.
inline bool RestrictWeaponScopeToOwner(const FObjectHandle& Weapon)
{
#if FORT_PLATFORM_MAC
    if (!Weapon) return false;
    const auto Scope = Weapon.GetObjectProperty("ScopeMesh1P");
    if (!Scope) return true;
    const auto Pawn = Weapon.GetObjectProperty("Owner");
    const auto Controller = Pawn.GetObjectProperty("Controller");
    if (!Controller) return false;
    const bool bOnlyOwner = !Controller.GetBoolProperty("bIsLocalPlayerController");
    if (Scope.GetBoolProperty("bOnlyOwnerSee") == bOnlyOwner) return true;
    uint8 OnlyOwner = bOnlyOwner ? 1 : 0;
    return Scope.InvokeFunction("SetOnlyOwnerSee", &OnlyOwner, sizeof(OnlyOwner));
#else
    return true;
#endif
}

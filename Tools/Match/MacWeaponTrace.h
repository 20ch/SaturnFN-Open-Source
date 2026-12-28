#pragma once

#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace FortMacWeaponTrace
{
// Verified native entry points and virtual slots for Mac CL 14190742.
constexpr uintptr_t SpawnTracerRVA = 0x3ef5130;
constexpr uintptr_t InstigatorRVA = 0x6701ed0;
constexpr unsigned AimSlot = 218;
constexpr unsigned IsProjectileSlot = 361;
constexpr size_t PawnControllerOffset = 0x258;
constexpr size_t ControllerFlagsOffset = 0x294;
constexpr uint8_t PlayerControllerBit = 0x2;
constexpr unsigned IsLocalControllerSlot = 215;

// APawn::IsLocallyControlled also accepts server-owned AI. Match the native
// IsLocalPlayerController predicate, which first requires a player controller.
inline bool IsLocalHumanPawn(void* Pawn)
{
    if (!Pawn) return false;
    void* Controller = nullptr;
    std::memcpy(&Controller, static_cast<const uint8_t*>(Pawn) + PawnControllerOffset, sizeof(Controller));
    if (!Controller) return false;
    uint8_t Flags = 0;
    std::memcpy(&Flags, static_cast<const uint8_t*>(Controller) + ControllerFlagsOffset, sizeof(Flags));
    if (!(Flags & PlayerControllerBit)) return false;
    void** Table = nullptr;
    std::memcpy(&Table, Controller, sizeof(Table));
    return Table && Table[IsLocalControllerSlot] &&
        reinterpret_cast<bool(*)(void*)>(Table[IsLocalControllerSlot])(Controller);
}

struct FVector
{
    float X, Y, Z;
};
static_assert(sizeof(FVector) == 12 && alignof(FVector) == 4);

inline bool IsFinite(const FVector& Value)
{
    return std::isfinite(Value.X) && std::isfinite(Value.Y) && std::isfinite(Value.Z);
}

// A camera impact can lie behind the muzzle. Rendering a tracer from that
// muzzle back to the impact creates a backwards streak during automatic fire.
// Keep every forward endpoint, including close hits and native weapon spread;
// an invalid aim cannot classify the tracer, so leave it to the native path.
inline bool ShouldSpawnTracer(const FVector& Start, const FVector& End, const FVector& Aim)
{
    if (!IsFinite(Start) || !IsFinite(End) || !IsFinite(Aim) ||
        (Aim.X == 0.0f && Aim.Y == 0.0f && Aim.Z == 0.0f)) return true;
    // Promote before subtraction: large but finite coordinates must not
    // overflow into infinity or lose the sign of the forward projection.
    const double Forward = (double(End.X) - Start.X) * Aim.X +
        (double(End.Y) - Start.Y) * Aim.Y + (double(End.Z) - Start.Z) * Aim.Z;
    return Forward > 0.0;
}
}

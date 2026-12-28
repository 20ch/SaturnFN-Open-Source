#pragma once

#include "MacMapWidget.h"
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>

namespace FortMacFoundation
{
// Verified ABuildingFoundation fields in Mac CL 14190742.
constexpr uintptr_t EnabledStateOffset = 0xb92;   // FoundationEnabledState
constexpr uintptr_t RepDataOffset = 0xe3c;        // DynamicFoundationRepData
constexpr uintptr_t TransformOffset = 0xe60;      // DynamicFoundationTransform
constexpr uint8_t Enabled = 1, Disabled = 2;      // EDynamicFoundationEnabledState

// DynamicBuildingFoundationRepData: Rotation, Translation, EnabledState.
struct FRepData { float Pitch, Yaw, Roll; float Translation[3]; uint8_t EnabledState; };
static_assert(offsetof(FRepData, Translation) == 0xc && offsetof(FRepData, EnabledState) == 0x18);

// FTransform: FQuat Rotation, then 16-byte aligned Translation and Scale3D.
struct FTransformData { float Rotation[4]; float Translation[3]; float Pad0; float Scale[3]; float Pad1; };
static_assert(sizeof(FTransformData) == 0x30);

inline float NormalizeAxis(float Angle)
{
    Angle = std::fmod(Angle, 360.0f);
    if (Angle < 0.0f) Angle += 360.0f;
    return Angle > 180.0f ? Angle - 360.0f : Angle;
}

// FQuat::Rotator, so remote clients rebuild the same placement from the replicated rotator.
inline FRepData RotatorFromQuat(float X, float Y, float Z, float W)
{
    constexpr float RadToDeg = 180.0f / 3.14159265358979f, Singularity = 0.4999995f;
    const float Test = Z * X - W * Y;
    const float Yaw = std::atan2(2.0f * (W * Z + X * Y), 1.0f - 2.0f * (Y * Y + Z * Z)) * RadToDeg;
    FRepData Result{};
    Result.Yaw = Yaw;
    if (Test < -Singularity) { Result.Pitch = -90.0f; Result.Roll = NormalizeAxis(-Yaw - 2.0f * std::atan2(X, W) * RadToDeg); }
    else if (Test > Singularity) { Result.Pitch = 90.0f; Result.Roll = NormalizeAxis(Yaw - 2.0f * std::atan2(X, W) * RadToDeg); }
    else
    {
        Result.Pitch = std::asin(2.0f * Test) * RadToDeg;
        Result.Roll = std::atan2(-2.0f * (W * X + Y * Z), 1.0f - 2.0f * (X * X + Y * Y)) * RadToDeg;
    }
    return Result;
}

// SetDynamicFoundationEnabled's server body: only the replicated enable state changes.
inline void ApplyEnabled(void* Foundation, bool bEnabled)
{
    const uint8_t State = bEnabled ? Enabled : Disabled;
    FortMacMap::Field<uint8_t>(Foundation, EnabledStateOffset) = State;
    FortMacMap::Field<FRepData>(Foundation, RepDataOffset).EnabledState = State;
}

// SetDynamicFoundationTransform's server body: the transform OnRep applies, and its replicated form.
inline void ApplyTransform(void* Foundation, const FTransformData& Transform)
{
    FortMacMap::Field<FTransformData>(Foundation, TransformOffset) = Transform;
    auto& Data = FortMacMap::Field<FRepData>(Foundation, RepDataOffset);
    const auto Rotation = RotatorFromQuat(Transform.Rotation[0], Transform.Rotation[1], Transform.Rotation[2], Transform.Rotation[3]);
    Data.Pitch = Rotation.Pitch; Data.Yaw = Rotation.Yaw; Data.Roll = Rotation.Roll;
    std::memcpy(Data.Translation, Transform.Translation, sizeof(Data.Translation));
}
}

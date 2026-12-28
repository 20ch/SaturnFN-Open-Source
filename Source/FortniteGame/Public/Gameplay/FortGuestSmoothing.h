#pragma once

#include "Runtime/CoreUObject/Public/UObject/UnrealRuntime.h"

#include <algorithm>
#include <cstdio>
#include <string>

// How the host draws a guest between two of the guest's moves.
//
// A guest's game draws every other player over NetworkSimulatedSmoothLocationTime
// (0.1 s) and NetworkSimulatedSmoothRotationTime (0.05 s). A listen server draws a
// remote player over ListenServerNetworkSimulatedSmoothLocationTime (0.04 s) and
// ...RotationTime (0.033 s), values meant for a server running well above the move
// rate. UCharacterMovementComponent::SmoothClientPosition_Interpolate drops the
// whole offset on any frame at least that long: a Mac host runs 35-75 FPS with
// hitches in a match (2026-11-07 LateGame log), so it drew each guest jumping from
// move to move while the guests saw the host smoothly. The host now uses the guests'
// own times. FNetworkPredictionData_Client_Character copies them when the pawn's
// first move arrives, so they must be set before the pawn is possessed.
namespace FortGuestSmoothing
{
inline constexpr float DefaultLocationSeconds = 0.1f;
inline constexpr float DefaultRotationSeconds = 0.05f;
inline constexpr float MaximumSeconds = 0.5f;

// ENetworkSmoothingMode (Engine/EngineTypes.h).
enum class ENetworkSmoothing : uint8
{
    Disabled = 0,
    Linear = 1,
    Exponential = 2,
    Replay = 3,
};

constexpr bool IsUsableSeconds(float Seconds)
{
    // NaN fails both comparisons.
    return Seconds > 0.0f && Seconds <= MaximumSeconds;
}

// The listen-server time to use: the simulated-proxy time when it is usable, the
// engine default otherwise, never shorter than the listen-server time already set.
constexpr float ListenServerSeconds(float SimulatedProxySeconds, float CurrentSeconds, float DefaultSeconds)
{
    const float Target = IsUsableSeconds(SimulatedProxySeconds) ? SimulatedProxySeconds : DefaultSeconds;
    return IsUsableSeconds(CurrentSeconds) && CurrentSeconds > Target ? CurrentSeconds : Target;
}

// Without smoothing the host would draw the guest only where its moves put it.
constexpr ENetworkSmoothing SmoothingMode(ENetworkSmoothing Current)
{
    return Current == ENetworkSmoothing::Disabled ? ENetworkSmoothing::Exponential : Current;
}

inline const char* DescribeMode(uint8 Mode)
{
    switch (static_cast<ENetworkSmoothing>(Mode))
    {
    case ENetworkSmoothing::Disabled: return "disabled";
    case ENetworkSmoothing::Linear: return "linear";
    case ENetworkSmoothing::Exponential: return "exponential";
    case ENetworkSmoothing::Replay: return "replay";
    }
    return "unknown";
}

inline bool HasField(const FObjectHandle& Movement, std::string_view Name, int32 Size)
{
    const auto Property = Movement.FindProperty(Name);
    return Property.IsValid() && Property.ElementSize == Size;
}

// Applies the guests' smoothing to a guest pawn on the host. Returns false when the
// pawn has no movement component with these fields.
inline bool Apply(const FObjectHandle& Pawn)
{
    const auto Movement = Pawn ? Pawn.GetObjectProperty("CharacterMovement") : FObjectHandle();
    if (!Movement) return false;
    for (const char* Name : {"NetworkSimulatedSmoothLocationTime", "NetworkSimulatedSmoothRotationTime",
            "ListenServerNetworkSimulatedSmoothLocationTime", "ListenServerNetworkSimulatedSmoothRotationTime"})
        if (!HasField(Movement, Name, sizeof(float))) return false;
    const float Location = ListenServerSeconds(Movement.GetProperty<float>("NetworkSimulatedSmoothLocationTime"),
        Movement.GetProperty<float>("ListenServerNetworkSimulatedSmoothLocationTime"), DefaultLocationSeconds);
    const float Rotation = ListenServerSeconds(Movement.GetProperty<float>("NetworkSimulatedSmoothRotationTime"),
        Movement.GetProperty<float>("ListenServerNetworkSimulatedSmoothRotationTime"), DefaultRotationSeconds);
    bool bApplied = Movement.SetProperty<float>("ListenServerNetworkSimulatedSmoothLocationTime", Location) &&
        Movement.SetProperty<float>("ListenServerNetworkSimulatedSmoothRotationTime", Rotation);
    if (HasField(Movement, "NetworkSmoothingMode", sizeof(uint8)))
    {
        const auto Current = static_cast<ENetworkSmoothing>(Movement.GetProperty<uint8>("NetworkSmoothingMode"));
        if (SmoothingMode(Current) != Current)
            bApplied = Movement.SetProperty<uint8>("NetworkSmoothingMode", static_cast<uint8>(SmoothingMode(Current))) && bApplied;
    }
    return bApplied;
}

// How the host animates a guest.
//
// ACharacter::PossessedBy sets bOnlyAllowAutonomousTickPose on a remotely controlled
// pawn's mesh: the host advances the guest's animation only while it replays the
// guest's moves (MoveAutonomous -> TickCharacterPose, by each move's DeltaTime).
// Fortnite's player meshes are SkeletalMeshComponentBudgeted, and on a budgeted mesh
// USkeletalMeshComponent::TickPose ignores the move's DeltaTime: it ticks only on the
// frames the animation budget allocator picked (bExternalUpdate) and then by the
// allocator's ExternalDeltaTime. A move arriving on a skipped frame loses its time;
// an allocator frame without a move loses its time too. Under Rosetta the 1.5 ms
// budget (1.0 ms in the old performance mode) skips most frames, so the host played
// guests' emotes in slow motion and their walk in jerks. Update-rate optimisation
// (Fortnite's significance URO rates) drops moves the same way. Without both, each
// move advances the guest's animation by exactly the guest's own time.
struct FGuestAnimationResult
{
    int32 Meshes = 0;
    int32 Changed = 0;
};

template<class TMesh>
bool ApplyMeshAnimation(const TMesh& Mesh)
{
    if (!Mesh) return false;
    bool bChanged = false;
    if (Mesh.IsA("SkeletalMeshComponentBudgeted") && Mesh.GetBoolProperty("bAutoRegisterWithBudgetAllocator"))
    {
        // Unregisters the mesh from the allocator.
        uint8 Automatic = 0;
        bChanged = Mesh.InvokeFunction("SetAutoRegisterWithBudgetAllocator", &Automatic, sizeof(Automatic)) || bChanged;
        // A mesh the allocator had paused stays paused once unregistered (bots, FortAIPresentation.h).
        uint8 Enabled = 1;
        Mesh.InvokeFunction("SetComponentTickEnabled", &Enabled, sizeof(Enabled));
    }
    if (Mesh.HasProperty("bEnableUpdateRateOptimizations") && Mesh.GetBoolProperty("bEnableUpdateRateOptimizations"))
        bChanged = Mesh.SetBoolProperty("bEnableUpdateRateOptimizations", false) || bChanged;
    return bChanged;
}

inline FGuestAnimationResult ApplyAnimation(const FObjectHandle& Pawn)
{
    FGuestAnimationResult Result;
    if (!Pawn) return Result;
    const auto Apply = [&Result](const FObjectHandle& Mesh) {
        if (!Mesh) return;
        ++Result.Meshes;
        Result.Changed += ApplyMeshAnimation(Mesh) ? 1 : 0;
    };
    Apply(Pawn.GetObjectProperty("Mesh"));
    const auto Parts = Pawn.FindProperty("CharacterPartSkeletalMeshComponents");
    if (Parts.IsValid() && Parts.ElementSize == sizeof(FRemoteAddress))
    {
        const auto& Runtime = Pawn.GetRuntime();
        for (int32 Index = 0; Index < std::min(Parts.ArrayDim, 16); ++Index)
            Apply(Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Pawn.GetAddress() + Parts.Offset + Index * Parts.ElementSize)));
    }
    return Result;
}

// "smoothing 0.10/0.05 s exponential", for the host's [Guests] lines.
inline std::string Describe(const FObjectHandle& Movement)
{
    if (!Movement || !HasField(Movement, "ListenServerNetworkSimulatedSmoothLocationTime", sizeof(float))) return "smoothing unknown";
    char Text[64];
    std::snprintf(Text, sizeof(Text), "smoothing %.2f/%.2f s %s",
        Movement.GetProperty<float>("ListenServerNetworkSimulatedSmoothLocationTime"),
        Movement.GetProperty<float>("ListenServerNetworkSimulatedSmoothRotationTime"),
        DescribeMode(Movement.GetProperty<uint8>("NetworkSmoothingMode", 0xff)));
    return Text;
}
}

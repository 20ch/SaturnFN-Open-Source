#pragma once

#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include <algorithm>
#include <cmath>
#include <cstring>

// Native callers pass hold and shrink durations; the indicator stores the
// absolute server world times that the game mode compares to end a phase.
inline float CalculateSafeZoneStartShrinkTime(float ServerTime, float HoldSeconds)
{
    return ServerTime + (std::isfinite(HoldSeconds) ? std::max(HoldSeconds, 0.0f) : 0.0f);
}

inline float CalculateSafeZoneFinishShrinkTime(float StartShrinkTime, float ShrinkSeconds)
{
    return StartShrinkTime + (std::isfinite(ShrinkSeconds) ? std::max(ShrinkSeconds, 0.0f) : 0.0f);
}

// push rbp; mov rbp, rsp; pop rbp; ret
inline bool IsEmptyMacFunctionStub(const uint8* Bytes)
{
    static constexpr uint8 EmptyStub[] = {0x55, 0x48, 0x89, 0xe5, 0x5d, 0xc3};
    return Bytes && std::memcmp(Bytes, EmptyStub, sizeof(EmptyStub)) == 0;
}

// The Mac client ships AFortSafeZoneIndicator's hold and shrink duration setters
// as empty stubs. Each phase then ends at time zero and the game mode starts the
// next one on the following frame, closing every zone at once. Implement only
// those two setters; zone sizes, centres and storm damage stay native.
class FFortSafeZoneTiming
{
public:
    void Initialize(FEngineRuntime& InEngine) { Engine = &InEngine; }

    bool IsInstalled() const { return HoldChannel != InvalidIndex && ShrinkChannel != InvalidIndex; }

    void Install()
    {
#if FORT_PLATFORM_MAC
        if (!Engine || IsInstalled()) return;
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
        const auto& Image = Runtime.GetImage();
        if (Image.GetBuildIdentifier() != Offsets.MachObjectUUID || !Offsets.SafeZoneHoldDurationStub || !Offsets.SafeZoneShrinkDurationStub) return;
        const auto Hold = Image.GetBaseAddress() + Offsets.SafeZoneHoldDurationStub;
        const auto Shrink = Image.GetBaseAddress() + Offsets.SafeZoneShrinkDurationStub;
        if (!IsVerifiedStub(Hold) || !IsVerifiedStub(Shrink))
        {
            UE_LOG_WARNING("SafeZone", "The storm duration setters are not the verified empty stubs");
            return;
        }
        auto& Bridge = Runtime.GetBridge();
        HoldChannel = Bridge.InstallPaddedStubHook(Hold, EHookDispatchMode::Blocking,
            [this](const FHookInvocation& Call) { SetHoldDuration(Call); return FHookResponse::ContinueToOriginal(); });
        ShrinkChannel = Bridge.InstallPaddedStubHook(Shrink, EHookDispatchMode::Blocking,
            [this](const FHookInvocation& Call) { SetShrinkDuration(Call); return FHookResponse::ContinueToOriginal(); });
        if (!IsInstalled())
        {
            Shutdown();
            UE_LOG_WARNING("SafeZone", "Could not hook the storm duration setters");
            return;
        }
        UE_LOG_DISPLAY("SafeZone", "The host now sets native storm phase timings");
#endif
    }

    void Shutdown()
    {
        for (int32* Channel : {&HoldChannel, &ShrinkChannel})
        {
            if (Engine && *Channel != InvalidIndex) Engine->GetUnrealRuntime().GetBridge().RemoveHook(*Channel);
            *Channel = InvalidIndex;
        }
    }

private:
    bool IsVerifiedStub(FRemoteAddress Address) const
    {
        const auto& Image = Engine->GetUnrealRuntime().GetImage();
        return Image.FindDeclaredFunctionStart(Address) == Address && IsEmptyMacFunctionStub(Image.GetLocalPointer(Address));
    }

    void SetHoldDuration(const FHookInvocation& Call)
    {
        const auto Indicator = Engine->GetUnrealRuntime().MakeHandle(Call.IntegerArguments[0]);
        const AFortGameStateAthena GameState(Engine->GetWorld().GetGameState());
        if (!Indicator || !GameState) return;
        HoldSeconds = Call.GetFloatArgument(0);
        Indicator.SetProperty<float>("SafeZoneStartShrinkTime", CalculateSafeZoneStartShrinkTime(GameState.GetServerWorldTimeSeconds(), HoldSeconds));
    }

    // Native callers always set the hold first, then the shrink from that start.
    void SetShrinkDuration(const FHookInvocation& Call)
    {
        const auto Indicator = Engine->GetUnrealRuntime().MakeHandle(Call.IntegerArguments[0]);
        if (!Indicator) return;
        const float ShrinkSeconds = Call.GetFloatArgument(0);
        const float Start = Indicator.GetProperty<float>("SafeZoneStartShrinkTime", 0.0f);
        Indicator.SetProperty<float>("SafeZoneFinishShrinkTime", CalculateSafeZoneFinishShrinkTime(Start, ShrinkSeconds));
        const int32 Phase = Engine->GetWorld().GetAuthorityGameMode().GetProperty<int32>("SafeZonePhase", InvalidIndex);
        UE_LOG_DISPLAY("SafeZone", "Native storm phase " + std::to_string(Phase) + " holds " + std::to_string(static_cast<int32>(HoldSeconds)) +
            " s, then shrinks over " + std::to_string(static_cast<int32>(ShrinkSeconds)) + " s");
    }

    FEngineRuntime* Engine = nullptr;
    int32 HoldChannel = InvalidIndex;
    int32 ShrinkChannel = InvalidIndex;
    float HoldSeconds = 0.0f;
};

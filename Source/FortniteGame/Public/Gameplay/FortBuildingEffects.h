#pragma once

#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include <map>
#include <cmath>
#include <cstring>
#include <vector>

// A listen-server building runs authoritative damage/death but does not receive
// the client's replicated death cue. Run that cosmetic cue after native death,
// retaining the native damage, collision, ownership and lifetime handling.
class FFortBuildingEffects
{
public:
    void Initialize(FEngineRuntime& InEngine) { Engine = &InEngine; }

    void RefreshHooks()
    {
#if FORT_PLATFORM_MAC
        if (!Engine || Channels.size() == 2) return;
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto& Image = Runtime.GetImage();
        const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
        if (Image.GetBuildIdentifier() != Offsets.MachObjectUUID || Offsets.BuildingDeathVirtualIndex < 0 || !Offsets.BuildingInstantDeathCueExec) return;
        const auto Default = Runtime.GetClassDefaultObject("BuildingSMActor");
        const auto Cue = Default.FindFunction("GameplayCue_InstantDeath");
        if (!Cue || Runtime.GetMemory().ReadPointer(Cue.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction) !=
            Image.GetBaseAddress() + Offsets.BuildingInstantDeathCueExec) return;
        for (const auto& [Name, Expected] : std::vector<std::pair<std::string_view, uint32>>{
            {"BuildingSMActor", Offsets.BuildingSMDeath}, {"BuildingWall", Offsets.BuildingWallDeath}})
        {
            const auto Actor = Runtime.GetClassDefaultObject(Name);
            if (!Actor || !Expected) continue;
            const auto Slot = Runtime.GetMemory().ReadPointer(Actor.GetAddress()) + Offsets.BuildingDeathVirtualIndex * sizeof(FRemoteAddress);
            const auto Original = Image.GetBaseAddress() + Expected;
            if (Channels.contains(Slot) || Runtime.GetMemory().ReadPointer(Slot) != Original || Image.FindDeclaredFunctionStart(Original) != Original) continue;
            auto& Bridge = Runtime.GetBridge();
            const auto Damage = Bridge.GetArena().AllocateZeroed(sizeof(uint64));
            FX64Emitter Code;
            Code.MoveRegisterImmediate(EX64Register::Rax, Damage);
            Code.LoadXmmQwordFromMemory(0, EX64Register::Rax, 0);
            Code.JumpAbsolute(Original);
            const auto Forward = Damage ? Bridge.GetArena().AllocateAndWrite(Code.GetBytes().data(), Code.GetSize()) : 0;
            if (!Forward) continue;
            Runtime.GetMemory().FlushInstructionCacheRange(Forward, Code.GetSize());
            const auto Channel = Bridge.InstallPointerHook(Slot, EHookDispatchMode::Blocking,
                [this, Damage, Forward](const FHookInvocation& Hit) { return OnDeath(Hit, Damage, Forward); });
            if (Channel == InvalidIndex) continue;
            Bridge.SetPassThroughWhileServicing(Channel, true);
            Channels.emplace(Slot, Channel);
        }
#endif
    }

    void Shutdown()
    {
        if (Engine) for (const auto& [Slot, Channel] : Channels) Engine->GetUnrealRuntime().GetBridge().RemoveHook(Channel);
        Channels.clear();
    }

private:
    FHookResponse OnDeath(const FHookInvocation& Hit, FRemoteAddress Damage, FRemoteAddress Forward)
    {
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto Building = Runtime.MakeHandle(Hit.IntegerArguments[0]);
        const float Value = Hit.GetFloatArgument(0);
        // Instant deaths keep their native behavior, among them a piece an edit
        // replaces (slot 280 flags it). BuildingReplacementType is no such test:
        // it stays set on the new piece, which must still play its death when
        // broken later. Remote client proxies already receive the normal cue.
        if (!std::isfinite(Value) || Value <= 0 || !Building || Building.GetProperty<uint8>("Role") != 3 || !Building.GetBoolProperty("bPlayerPlaced") ||
            Building.GetBoolProperty("bInstantDeath") || !Hit.StackPointer)
            return FHookResponse::ContinueToOriginal();
        const auto Context = Runtime.GetMemory().ReadPointer(Hit.StackPointer + sizeof(FRemoteAddress));
        if (!Context || !Runtime.GetMemory().Write<uint64>(Damage, Hit.FloatArgumentBits[0])) return FHookResponse::ContinueToOriginal();
        const auto Reference = Runtime.ReadWeakObjectReference(Building);
        auto& Bridge = Runtime.GetBridge();
        Bridge.CallFunction(Forward, {Hit.IntegerArguments[0], Hit.IntegerArguments[1], Hit.IntegerArguments[2],
            Hit.IntegerArguments[3], Hit.IntegerArguments[4], Hit.IntegerArguments[5], Context});
        if (!Bridge.WasLastCallSuccessful()) return FHookResponse::OverrideWith(0);
        const auto Live = Runtime.ResolveWeakObjectReference(Reference);
        if (!Live || !Live.GetBoolProperty("bDestroyed") || Live.GetBoolProperty("bActorIsBeingDestroyed")) return FHookResponse::OverrideWith(0);
        const auto Function = Live.FindFunction("GameplayCue_InstantDeath");
        auto Parameters = FortAssets::MakeParameters(Runtime, Function);
        const auto Event = Runtime.FindPropertyInStruct(Function.GetAddress(), "EventType");
        const auto Cue = Runtime.FindPropertyInStruct(Function.GetAddress(), "Parameters");
        const auto Type = Runtime.FindObject("/Script/GameplayAbilities.GameplayCueParameters");
        const auto Magnitude = Runtime.FindPropertyInStruct(Type.GetAddress(), "RawMagnitude");
        if (!FortAssets::FitsIn(Parameters, Event, sizeof(uint8)) || !Cue.IsValid() || !Magnitude.IsValid() ||
            Cue.Offset + Magnitude.Offset + sizeof(float) > Parameters.size()) return FHookResponse::OverrideWith(0);
        Parameters[Event.Offset] = 2; // EGameplayCueEvent::Executed, verified for this build.
        std::memcpy(Parameters.data() + Cue.Offset + Magnitude.Offset, &Value, sizeof(Value));
        Live.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
        return FHookResponse::OverrideWith(0);
    }

    FEngineRuntime* Engine = nullptr;
    std::map<FRemoteAddress, int32> Channels;
};

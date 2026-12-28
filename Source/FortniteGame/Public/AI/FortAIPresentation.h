#pragma once

#include "FortniteGame/Public/AI/FortAICombatRules.h"
#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Gameplay/FortHitCollision.h"
#include "Runtime/Engine/Public/Engine/World.h"

namespace FortAI
{
    inline bool IsGuard(const FObjectHandle& Pawn)
    {
        // MANG controllers inherit Phoebe too. Testing the controller's Phoebe
        // ancestry incorrectly treats henchmen as ordinary BR participants.
        return Pawn.IsA("BP_MangPlayerPawn_Parent_C");
    }

    inline void RestoreAnimations(const FObjectHandle& Pawn)
    {
#if FORT_PLATFORM_MAC
        if (!Pawn) return;
        const auto Enable = [](const FObjectHandle& Mesh) {
            if (!Mesh) return;
            // The base skeleton does not render geometry. Its parts still need
            // its pose when the renderer considers the base mesh invisible.
            Mesh.SetProperty<uint8>("VisibilityBasedAnimTickOption", 0);
            Mesh.SetBoolProperty("bPauseAnims", false);
            Mesh.SetBoolProperty("bNoSkeletonUpdate", false);
            Mesh.SetBoolProperty("bOnlyAllowAutonomousTickPose", false);
            const auto Anim = Mesh.GetObjectProperty("AnimScriptInstance");
            Anim.SetBoolProperty("bShouldProcessFullAnimUpdate", true);
            Anim.SetBoolProperty("bUpdateAllPawnProperties", true);
            if (Mesh.IsA("SkeletalMeshComponentBudgeted") && Mesh.GetBoolProperty("bAutoRegisterWithBudgetAllocator"))
            {
                uint8 Automatic = 0;
                Mesh.InvokeFunction("SetAutoRegisterWithBudgetAllocator", &Automatic, sizeof(Automatic));
            }
            uint8 Enabled = 1;
            Mesh.InvokeFunction("SetComponentTickEnabled", &Enabled, sizeof(Enabled));
        };
        Enable(Pawn.GetObjectProperty("Mesh"));
        const auto Parts = Pawn.FindProperty("CharacterPartSkeletalMeshComponents");
        if (Parts.IsValid() && Parts.ElementSize == sizeof(FRemoteAddress))
            for (int32 Index = 0; Index < std::min(Parts.ArrayDim, 16); ++Index)
                Enable(Pawn.GetRuntime().MakeHandle(Pawn.GetRuntime().GetMemory().ReadPointer(Pawn.GetAddress() + Parts.Offset + Index * Parts.ElementSize)));
        Pawn.SetBoolProperty("bShouldDoFullAnimationUpdate", true);
#endif
    }

    // True when the pawn had no hit collision until now.
    inline bool EnableWeaponHits(const FObjectHandle& Pawn)
    {
#if FORT_PLATFORM_MAC
        // Shots trace the mesh's physics bodies on the weapon channel. The
        // listen server's authoritative meshes have NoCollision, a bot's as a
        // guest's, so every bullet of the host passed through them while melee
        // sweeps still hit the capsule. Query collision is enough for traces.
        const auto Mesh = Pawn ? Pawn.GetObjectProperty("Mesh") : FObjectHandle();
        return Mesh && FortHitCollision::EnableMeshQueries(Mesh);
#else
        return false;
#endif
    }

    inline void SyncAwareness(const FObjectHandle& Controller, const FObjectHandle& Pawn,
        const FGuardAwareness& Awareness, bool bVisible, float WorldTime)
    {
        // EAlertLevel: Unaware=0, Alerted=1 (question mark), LKP=2,
        // Threatened=3 (red exclamation mark). Use the shipped MANG effects.
        const uint8 Level = Awareness.bAlerted ? (bVisible ? 3 : 2) : Awareness.Suspicion > 0 ? 1 : 0;
        const uint8 Previous = Controller.GetProperty<uint8>("CurrentAlertLevel");
        const uint8 PawnPrevious = Pawn.GetProperty<uint8>("AlertLevel");
        if (Previous != Level)
        {
            Controller.SetProperty("CurrentAlertLevel", Level);
            struct { uint8 Old, New; } Change{Previous, Level};
            Controller.InvokeFunction("OnAlertLevelChanged", &Change, sizeof(Change));
        }
        if (Previous != Level || PawnPrevious != Level)
        {
            // Even when the controller Blueprint assigns AlertLevel, the listen
            // server still needs the pawn's local rep-notify to display its cue.
            Pawn.SetProperty("OldAlertLevel", PawnPrevious);
            Pawn.SetProperty("AlertLevel", Level);
            Pawn.InvokeFunction("OnRep_AlertLevel");
            AActor(Pawn).ForceNetUpdate();
        }
        // Replicated Blueprint data feeds the same indicator on other clients.
        // The struct is found once: an uncached lookup is a remote call, and a
        // guard decides twice a second.
        const auto& Runtime = Pawn.GetRuntime();
        static FObjectHandle Type;
        if (!Type || &Type.GetRuntime() != &Runtime || Type.GetName() != "Structure_MANG_StealthMeter")
            Type = Runtime.FindObject("Structure_MANG_StealthMeter");
        const auto Meter = Pawn.FindProperty("StealthMeterPawn");
        FPropertyInfo Target, Time;
        if (Meter.IsValid() && Type)
        {
            Target = Runtime.FindPropertyInStruct(Type.GetAddress(), "StealthMeterTarget_4_A61BD65840C63E1798329EAE84F4B5C7");
            Time = Runtime.FindPropertyInStruct(Type.GetAddress(), "StealthMeterTargetTime_5_627E99734167FD2903748490D5FC2A57");
        }
        const bool bMirrored = Target.IsValid() && Time.IsValid() && Target.ElementSize == 4 && Time.ElementSize == 4 &&
            Target.Offset + 4 <= Meter.ElementSize && Time.Offset + 4 <= Meter.ElementSize;
        float Progress = Awareness.Suspicion;
        // A calm or steady guard already shows this progress: no remote call.
        if (bMirrored && std::fabs(Runtime.GetMemory().Read<float>(Pawn.GetAddress() + Meter.Offset + Target.Offset) - Progress) < 0.001f)
            return;
        const auto Alert = Pawn.GetObjectProperty("FortAthenaAlertState");
        Alert.InvokeFunction("SetStealthMeterTarget", &Progress, sizeof(Progress));
        Alert.InvokeFunction("SetStealthMeterTargetTime", &WorldTime, sizeof(WorldTime));
        if (bMirrored)
        {
            Runtime.GetMemory().Write<float>(Pawn.GetAddress() + Meter.Offset + Target.Offset, Progress);
            Runtime.GetMemory().Write<float>(Pawn.GetAddress() + Meter.Offset + Time.Offset, WorldTime);
        }
    }
}

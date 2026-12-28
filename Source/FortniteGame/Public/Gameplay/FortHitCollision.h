#pragma once

#include "FortniteGame/Public/Gameplay/FortGuestSmoothing.h"

namespace FortHitCollision
{
    // Traces query the skeletal bodies. Keep any existing physics simulation.
    template<class TMesh>
    bool EnableMeshQueries(const TMesh& Mesh)
    {
        uint8 Mode = 0;
        if (!Mesh.InvokeFunction("GetCollisionEnabled", &Mode, sizeof(Mode))) return false;
        // ECollisionEnabled: NoCollision -> QueryOnly, PhysicsOnly -> QueryAndPhysics.
        if (Mode != 0 && Mode != 2) return false;
        ++Mode;
        return Mesh.InvokeFunction("SetCollisionEnabled", &Mode, sizeof(Mode));
    }

    // LogGuestStates maintains listen hosts only. A dedicated host never renders the
    // base mesh, but its bone transforms still position the bodies that traces hit.
    // Keep autonomous pose updates driven by moves and leave outfit parts alone.
    template<class TPawn>
    bool RefreshGuest(const TPawn& Pawn)
    {
        if (!Pawn.GetBoolProperty("bCanBeDamaged") || !Pawn.GetBoolProperty("bActorEnableCollision") ||
            Pawn.GetBoolProperty("bHidden") || Pawn.GetBoolProperty("bIsDying") || Pawn.GetBoolProperty("bActorIsBeingDestroyed"))
            return false;
        const auto& Mesh = Pawn.GetObjectProperty("Mesh");
        if (!Mesh) return false;
        FortGuestSmoothing::ApplyMeshAnimation(Mesh);
        constexpr uint8 AlwaysTickPoseAndRefreshBones = 0;
        if (Mesh.template GetProperty<uint8>("VisibilityBasedAnimTickOption") != AlwaysTickPoseAndRefreshBones)
            Mesh.SetProperty("VisibilityBasedAnimTickOption", AlwaysTickPoseAndRefreshBones);
        return EnableMeshQueries(Mesh);
    }
}

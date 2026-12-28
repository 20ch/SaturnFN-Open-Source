#pragma once

#include <cstdint>

namespace FortMacPreEdit
{
// Mac 13.40, CL 14190742. Pre-edit is pressing Edit in build mode while no real
// building is aimed at: AFortPlayerController's TargetedBuilding (+0x12e8) then
// falls back to its BuildPreviewMarker (setter 0x39b7b70), and the marker's edit
// interaction (interaction type 3) calls the controller's own begin of an edit
// at 0x39bf9d0 with the marker as target. That function enters edit mode locally
// on the preview (0x39b7220), without ServerBeginEditingBuildingActor: the piece
// is then placed already edited. Every keyboard, mouse and controller edit goes
// through 0x39bf9d0; only the mobile touch picker calls 0x39b7220 directly.
// Refusing the marker there leaves edits of real buildings, the preview and
// every other state untouched, exactly as the function's own early return for
// a missing target does.
constexpr uintptr_t BeginEditRVA = 0x39bf9d0;
constexpr uintptr_t BuildPreviewMarkerOffset = 0x11e0;
// push rbp; mov rbp,rsp; push r15; push r14; push r13; push r12; push rbx; sub rsp,0xb8
constexpr uint8_t BeginEditPrologue[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,
    0x48,0x81,0xec,0xb8,0x00,0x00,0x00};

/** True when Target is this controller's build preview, i.e. the edit would be a pre-edit. */
inline bool IsPreEdit(const void* Controller, const void* Target)
{
    if (!Controller || !Target) return false;
    const void* Marker = *reinterpret_cast<const void* const*>(reinterpret_cast<uintptr_t>(Controller) + BuildPreviewMarkerOffset);
    return Marker == Target;
}
}

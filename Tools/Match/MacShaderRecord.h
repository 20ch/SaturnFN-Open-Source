#pragma once

// The shaders a match needed for the first time, kept for the next launch. The 13.40 Mac client records every pipeline state it
// had to build in play and can write them to its user pipeline cache, which the next launch opens and compiles before the menu.
// Shipping builds never write that file by themselves (r.ShaderPipelineCache.SaveAfterPSOsLogged is 0), so each session met the
// same shaders again in the middle of a fight. Verified in the lobby on 2026-12-07: of 7 shaders met in one session, none was new
// in the next one. The variable at 1 makes the engine add what it recorded (incremental: nothing is dropped, about 75 ms); the
// console command r.ShaderPipelineCache.Save instead keeps only what this session drew.
namespace FortMacShaderRecord
{
inline constexpr char16_t SaveVariable[] = u"r.ShaderPipelineCache.SaveAfterPSOsLogged";

enum class EAction { None, Save, Stop };

// One per game, on the game thread. bMatch: the viewport's world is a match. After one, the save happens as the menu's world
// appears, behind its loading screen, then stops: the menu's own new shaders must not write the file again and again.
class FState
{
public:
    EAction Tick(const void* World, bool bMatch, float DeltaSeconds)
    {
        if (bMatch)
        {
            bPlayed = true;
            if (!bSaving) return EAction::None;
            bSaving = false;
            return EAction::Stop;
        }
        if (bSaving)
        {
            SavingSeconds += DeltaSeconds;
            if (SavingSeconds < 2.0f) return EAction::None;
            bSaving = false;
            return EAction::Stop;
        }
        if (!World || !bPlayed) return EAction::None;
        bPlayed = false;
        bSaving = true;
        SavingSeconds = 0.0f;
        return EAction::Save;
    }

private:
    bool bPlayed = false, bSaving = false;
    float SavingSeconds = 0.0f;
};
}

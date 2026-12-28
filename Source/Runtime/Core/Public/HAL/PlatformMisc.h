#pragma once

#include "Runtime/Core/Public/CoreTypes.h"
#include "Runtime/Core/Public/HAL/PlatformDetection.h"

#include <string>

namespace FPlatformMisc
{
    std::wstring GetErrorText(uint32 ErrorCode);

    std::wstring GetLastErrorText();

    void SetConsoleTitleText(const std::wstring& Title);

    void EnableVirtualTerminalProcessing();

    uint64 GetTimeMilliseconds();

    void SleepMilliseconds(uint32 Milliseconds);

    void YieldThread();

    // The host's pause between two looks at the game's hook channels: a game thread that called a blocking hook waits for it.
    void WaitForHooks();

    // The same pause while no player can be waiting on a hook (a preloaded server parked for its match).
    void WaitForIdleHooks();

    // A Linux match server runs the host under Darling, where a Mach trap is a darlingserver round trip and
    // clock_gettime is a real system call.
    bool IsUnderDarling();

    bool IsKeyPressed();

    int ReadKey();

    std::wstring GetExecutablePath();

    const char* GetPlatformName();
}

#include <mach-o/dyld.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

// Fortnite 13.40-CL-14190742-Mac. Under Darling the engine's cached
// command-line statics read as false, so a -nullrhi -nosound launch still loads
// MetalRHI and CoreAudio (whose AUGraph API Darling lacks). The headless host
// never renders nor plays sound: mark those statics initialized and true.
struct CachedSwitch {
    const char *name;
    uintptr_t flagRVA;   // function-local static bool
    uintptr_t guardRVA;  // its __cxa_guard
};
static const struct CachedSwitch Switches[] = {
    {"nullrhi", 0xbf22080, 0xbf5d130},  // FApp::CanEverRender
    {"nosound", 0xbf63c10, 0xbf5cb80},  // nosound && !enablesound
};

__attribute__((constructor))
static void forceHeadlessSwitches(void) {
    const char *name = _dyld_get_image_name(0);
    if (!name || !strstr(name, "FortniteClient-Mac-Shipping")) return;
    uint8_t *image = (uint8_t *)_dyld_get_image_header(0);
    for (size_t i = 0; i < sizeof(Switches) / sizeof(Switches[0]); ++i) {
        uint8_t *flag = image + Switches[i].flagRVA, *guard = image + Switches[i].guardRVA;
        if (*guard || *flag) {
            fprintf(stderr, "[Saturn headless] -%s static already set (guard %u, flag %u)\n", Switches[i].name, *guard, *flag);
            continue;
        }
        *flag = 1;
        *guard = 1;
        fprintf(stderr, "[Saturn headless] -%s forced for the host\n", Switches[i].name);
    }
}

// Vivox starts its own threads during vx_initialize3; under Darling one of them
// crashes in CoreFoundation, and its uninitialize blocks the game thread. The
// host needs no voice chat: report an initialization failure (VxErrorInternalError),
// which FVivoxVoiceChat::Initialize treats as voice chat being unavailable.
int vx_initialize3(void *Config, size_t ConfigSize) {
    (void)Config;
    (void)ConfigSize;
    fprintf(stderr, "[Saturn headless] Vivox voice chat disabled for the host\n");
    return 1000;
}

// The host reads and writes the game with Linux process_vm_readv/writev
// (SATURN_LINUX_TARGET_PID). Yama's ptrace_scope=1 only allows that from an
// ancestor: let any process of the same user in, like PR_SET_PTRACER_ANY.
__attribute__((constructor))
static void allowHostMemoryAccess(void) {
    long Result;
    __asm__ volatile("syscall"
                     : "=a"(Result)
                     : "0"(157L), "D"(0x59616d61L), "S"(-1L) // prctl(PR_SET_PTRACER, PR_SET_PTRACER_ANY)
                     : "rcx", "r11", "memory");
    fprintf(stderr, "[Saturn headless] Host memory access %s\n", Result == 0 ? "allowed" : "not allowed");
}

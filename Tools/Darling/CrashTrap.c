// Fatal signal handling for the headless host under Darling, built into
// SaturnDarlingCompatibility.dylib.
//
// The game's PLCrashReporter handler suspends every other thread with
// thread_suspend, which never returns under Darling: a crash then leaves a
// frozen process instead of an exit. This library keeps the game from replacing
// the fatal signal handlers, writes the fault and a frame-pointer backtrace to
// standard error, and exits so a supervisor can start a new match server.
#include <dlfcn.h>
#include <mach/mach.h>
#include <mach-o/dyld.h>
#include <signal.h>
#include <stdint.h>
#include <string.h>
#include <sys/ucontext.h>
#include <unistd.h>

static void WriteText(const char *Text) { write(2, Text, strlen(Text)); }

static void WriteHex(uint64_t Value) {
    char Buffer[19] = "0x";
    for (int Index = 0; Index < 16; ++Index)
        Buffer[2 + Index] = "0123456789abcdef"[(Value >> (60 - 4 * Index)) & 15];
    Buffer[18] = 0;
    WriteText(Buffer);
}

// Prints an address as image+offset when it lies in a loaded image.
static void WriteLocation(uint64_t Address) {
    WriteHex(Address);
    const uint32_t Count = _dyld_image_count();
    uint64_t BestBase = 0;
    const char *BestName = NULL;
    for (uint32_t Index = 0; Index < Count; ++Index) {
        const uint64_t Base = (uint64_t)(uintptr_t)_dyld_get_image_header(Index);
        if (Base <= Address && Base > BestBase) { BestBase = Base; BestName = _dyld_get_image_name(Index); }
    }
    if (BestName && Address - BestBase < 0x10000000) {
        const char *Short = strrchr(BestName, '/');
        WriteText(" ");
        WriteText(Short ? Short + 1 : BestName);
        WriteText("+");
        WriteHex(Address - BestBase);
    }
    WriteText("\n");
}

static void FatalSignal(int Signal, siginfo_t *Info, void *Context) {
    const ucontext_t *Machine = Context;
    WriteText("[Saturn crash] fatal signal ");
    WriteHex((uint64_t)Signal);
    WriteText(" fault address ");
    WriteHex((uint64_t)(uintptr_t)(Info ? Info->si_addr : 0));
    WriteText("\n[Saturn crash] rip ");
    if (Machine && Machine->uc_mcontext) {
        WriteLocation(Machine->uc_mcontext->__ss.__rip);
        uint64_t Frame = Machine->uc_mcontext->__ss.__rbp;
        for (int Depth = 0; Depth < 32 && Frame && (Frame & 7) == 0; ++Depth) {
            const uint64_t *Record = (const uint64_t *)(uintptr_t)Frame;
            WriteText("[Saturn crash]   from ");
            WriteLocation(Record[1]);
            if (Record[0] <= Frame) break;
            Frame = Record[0];
        }
    } else {
        WriteText("unknown\n");
    }
    _exit(128 + Signal);
}

static int IsFatal(int Signal) {
    return Signal == SIGSEGV || Signal == SIGBUS || Signal == SIGILL || Signal == SIGFPE || Signal == SIGABRT || Signal == SIGTRAP;
}

static int (*OriginalSigaction)(int, const struct sigaction *, struct sigaction *);

static int InstallFatal(int Signal) {
    struct sigaction Action;
    memset(&Action, 0, sizeof(Action));
    Action.sa_sigaction = FatalSignal;
    Action.sa_flags = SA_SIGINFO | SA_ONSTACK;
    sigemptyset(&Action.sa_mask);
    return OriginalSigaction(Signal, &Action, NULL);
}

// Keeps our fatal handlers: a request to replace one only reports the previous action.
int sigaction(int Signal, const struct sigaction *Action, struct sigaction *Previous) {
    if (!OriginalSigaction) OriginalSigaction = (int (*)(int, const struct sigaction *, struct sigaction *))dlsym(RTLD_NEXT, "sigaction");
    if (IsFatal(Signal) && Action) return OriginalSigaction(Signal, NULL, Previous);
    return OriginalSigaction(Signal, Action, Previous);
}

__attribute__((constructor))
static void InstallFatalSignalHandlers(void) {
    if (!OriginalSigaction) OriginalSigaction = (int (*)(int, const struct sigaction *, struct sigaction *))dlsym(RTLD_NEXT, "sigaction");
    const int Signals[] = {SIGSEGV, SIGBUS, SIGILL, SIGFPE, SIGABRT, SIGTRAP};
    for (unsigned Index = 0; Index < sizeof(Signals) / sizeof(Signals[0]); ++Index) InstallFatal(Signals[Index]);
}

// Unreal's hitch detector captures the game thread's stack through a signal
// whose PLCrashReporter handler suspends threads; thread_suspend never returns
// under Darling and the game thread stays in the handler for good. Fail at once
// instead: the stack capture gives up and the game thread carries on.
kern_return_t thread_suspend(thread_act_t Thread) {
    (void)Thread;
    return KERN_FAILURE;
}

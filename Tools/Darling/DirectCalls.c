// Direct calls for Fortnite under Darling, built into SaturnDarlingCompatibility.dylib.
//
// darlingserver answers Darling's Mach calls on a single thread, and many libc calls go through it: a sleep is a
// semaphore_timedwait there, sched_yield and mach_wait_until are Mach traps, every read, write, recv, send, select, poll
// or close first asks it whether the thread was cancelled, and the game reads its memory statistics (mach_host_self,
// host_statistics, task_info: three calls) about 70 times a second. Unreal's idle threads sleep in 10 ms loops, so a
// match server made about 1,500 such calls a second: the game thread waited 1 to 99 ms behind them for each of its own
// (its packet reads included), and the server ran at 8 to 12 frames a second.
//
// Here, for calls made by the game's own code only, sleeps and yields are Linux system calls, input and output take
// Darling's non-cancellable path (Unreal never cancels a thread), and memory statistics are read at most every 500 ms.
// During login and for Darling's own libraries, use the original calls. The match agent signals when matchmaking starts.
// Needs DYLD_FORCE_FLAT_NAMESPACE: these definitions replace libSystem's for every image.
#include <dlfcn.h>
#include <errno.h>
#include <mach-o/dyld.h>
#include <mach-o/loader.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/uio.h>
#include <time.h>
#include <unistd.h>

enum {
    LinuxSchedYield = 24,
    LinuxNanosleep = 35,
    LinuxClockGettime = 228,
    LinuxClockMonotonic = 1,
    StatisticsLifetimeNanoseconds = 500000000,
    CacheSlots = 8,
    CacheWords = 128,
};

struct LinuxTimespec {
    long Seconds;
    long Nanoseconds;
};

static long LinuxCall(long Number, long First, long Second) {
    long Result;
    __asm__ volatile("syscall" : "=a"(Result) : "0"(Number), "D"(First), "S"(Second) : "rcx", "r11", "memory");
    return Result;
}

static uint64_t MonotonicNanoseconds(void) {
    struct LinuxTimespec Now = {0, 0};
    if (LinuxCall(LinuxClockGettime, LinuxClockMonotonic, (long)&Now) != 0) return 0;
    return (uint64_t)Now.Seconds * 1000000000ull + (uint64_t)Now.Nanoseconds;
}

// ---- The game's own code: the main executable's __TEXT.

static uintptr_t GameTextStart, GameTextEnd;
static atomic_bool DirectCallsEnabled;

static void *WaitForDirectCallsFlag(void *Context) {
    char *Flag = Context;
    while (access(Flag, F_OK) != 0) {
        struct timespec Delay = {1, 0};
        while (nanosleep(&Delay, &Delay) != 0) {
            if (errno == EINTR) continue;
            free(Flag);
            return NULL;
        }
    }
    free(Flag);
    atomic_store_explicit(&DirectCallsEnabled, true, memory_order_release);
    fputs("[Saturn Darling] Direct calls enabled.\n", stderr);
    return NULL;
}

__attribute__((constructor))
static void FindGameText(void) {
    const struct mach_header_64 *Header = (const struct mach_header_64 *)_dyld_get_image_header(0);
    if (Header == NULL || Header->magic != MH_MAGIC_64) return;
    const intptr_t Slide = _dyld_get_image_vmaddr_slide(0);
    const struct load_command *Command = (const struct load_command *)(Header + 1);
    for (uint32_t Index = 0; Index < Header->ncmds; ++Index) {
        if (Command->cmd == LC_SEGMENT_64) {
            const struct segment_command_64 *Segment = (const struct segment_command_64 *)Command;
            if (strncmp(Segment->segname, SEG_TEXT, sizeof(Segment->segname)) == 0) {
                GameTextStart = (uintptr_t)(Segment->vmaddr + Slide);
                GameTextEnd = GameTextStart + (uintptr_t)Segment->vmsize;
                break;
            }
        }
        Command = (const struct load_command *)((const char *)Command + Command->cmdsize);
    }
    const char *Path = getenv("SATURN_DIRECT_CALLS_FLAG");
    if (GameTextStart == GameTextEnd || Path == NULL || *Path == '\0') return;
    char *Flag = strdup(Path);
    if (Flag == NULL) return;
    pthread_attr_t Attributes;
    if (pthread_attr_init(&Attributes) != 0) {
        free(Flag);
        return;
    }
    pthread_t Thread;
    if (pthread_attr_setdetachstate(&Attributes, PTHREAD_CREATE_DETACHED) != 0 ||
        pthread_create(&Thread, &Attributes, WaitForDirectCallsFlag, Flag) != 0)
        free(Flag);
    pthread_attr_destroy(&Attributes);
}

static bool UseDirectCalls(const void *Return) {
    return atomic_load_explicit(&DirectCallsEnabled, memory_order_acquire) &&
        (uintptr_t)Return >= GameTextStart && (uintptr_t)Return < GameTextEnd;
}

// The real definition another image would have reached: Darling's libraries keep it.
static void *NextDefinition(const char *Name) { return dlsym(RTLD_NEXT, Name); }

#define REAL(Type, Symbol) ({ static _Atomic(__typeof__(Type)) Cached; __typeof__(Type) Found = atomic_load_explicit(&Cached, memory_order_acquire); \
    if (Found == NULL) { Found = (__typeof__(Type))NextDefinition(Symbol); atomic_store_explicit(&Cached, Found, memory_order_release); } Found; })
#define USE_DIRECT_CALLS UseDirectCalls(__builtin_return_address(0))

// ---- Sleeps and yields: Linux's own, never darlingserver's.

static int LinuxNanosleepCall(const struct timespec *Request, struct timespec *Remaining) {
    if (Request == NULL || Request->tv_sec < 0 || Request->tv_nsec < 0 || Request->tv_nsec >= 1000000000L) {
        errno = EINVAL;
        return -1;
    }
    struct LinuxTimespec In = {Request->tv_sec, Request->tv_nsec}, Out = {0, 0};
    const long Result = LinuxCall(LinuxNanosleep, (long)&In, (long)&Out);
    if (Result == 0) return 0;
    if (Remaining != NULL) {
        Remaining->tv_sec = Out.Seconds;
        Remaining->tv_nsec = Out.Nanoseconds;
    }
    errno = (int)-Result; // EINTR, EINVAL and EFAULT have the same numbers on Linux and Darwin.
    return -1;
}

int nanosleep(const struct timespec *Request, struct timespec *Remaining) {
    if (!USE_DIRECT_CALLS) return REAL(int (*)(const struct timespec *, struct timespec *), "nanosleep")(Request, Remaining);
    return LinuxNanosleepCall(Request, Remaining);
}

int usleep(useconds_t Microseconds) {
    if (!USE_DIRECT_CALLS) return REAL(int (*)(useconds_t), "usleep")(Microseconds);
    const struct timespec Request = {Microseconds / 1000000, (long)(Microseconds % 1000000) * 1000};
    return LinuxNanosleepCall(&Request, NULL);
}

unsigned int sleep(unsigned int Seconds) {
    if (!USE_DIRECT_CALLS) return REAL(unsigned int (*)(unsigned int), "sleep")(Seconds);
    const struct timespec Request = {Seconds, 0};
    struct timespec Remaining = {0, 0};
    if (LinuxNanosleepCall(&Request, &Remaining) == 0) return 0;
    return (unsigned int)Remaining.tv_sec + (Remaining.tv_nsec > 0 ? 1 : 0);
}

int sched_yield(void) {
    if (!USE_DIRECT_CALLS) return REAL(int (*)(void), "sched_yield")();
    (void)LinuxCall(LinuxSchedYield, 0, 0);
    return 0;
}

kern_return_t mach_wait_until(uint64_t Deadline) {
    if (!USE_DIRECT_CALLS) return REAL(kern_return_t (*)(uint64_t), "mach_wait_until")(Deadline);
    static mach_timebase_info_data_t Timebase;
    if (Timebase.denom == 0 && (mach_timebase_info(&Timebase) != KERN_SUCCESS || Timebase.denom == 0))
        Timebase = (mach_timebase_info_data_t){1, 1};
    const uint64_t Now = mach_absolute_time();
    if (Deadline <= Now) return KERN_SUCCESS;
    const unsigned __int128 Nanoseconds = (unsigned __int128)(Deadline - Now) * Timebase.numer / Timebase.denom;
    const uint64_t Clamped = Nanoseconds > 86400ull * 1000000000ull ? 86400ull * 1000000000ull : (uint64_t)Nanoseconds;
    const struct timespec Request = {(time_t)(Clamped / 1000000000ull), (long)(Clamped % 1000000000ull)};
    return LinuxNanosleepCall(&Request, NULL) == 0 ? KERN_SUCCESS : KERN_ABORTED;
}

// ---- Input and output without darlingserver's cancellation check. The $NOCANCEL entry points are libSystem's own
// implementations minus that check; recv and send are recvfrom and sendto, as in Libc.

extern ssize_t ReadNoCancel(int, void *, size_t) __asm__("_read$NOCANCEL");
extern ssize_t WriteNoCancel(int, const void *, size_t) __asm__("_write$NOCANCEL");
extern ssize_t PreadNoCancel(int, void *, size_t, off_t) __asm__("_pread$NOCANCEL");
extern ssize_t PwriteNoCancel(int, const void *, size_t, off_t) __asm__("_pwrite$NOCANCEL");
extern ssize_t ReadvNoCancel(int, const struct iovec *, int) __asm__("_readv$NOCANCEL");
extern ssize_t WritevNoCancel(int, const struct iovec *, int) __asm__("_writev$NOCANCEL");
extern ssize_t RecvfromNoCancel(int, void *, size_t, int, struct sockaddr *, socklen_t *) __asm__("_recvfrom$NOCANCEL");
extern ssize_t SendtoNoCancel(int, const void *, size_t, int, const struct sockaddr *, socklen_t) __asm__("_sendto$NOCANCEL");
extern ssize_t RecvmsgNoCancel(int, struct msghdr *, int) __asm__("_recvmsg$NOCANCEL");
extern ssize_t SendmsgNoCancel(int, const struct msghdr *, int) __asm__("_sendmsg$NOCANCEL");
extern int PollNoCancel(struct pollfd *, nfds_t, int) __asm__("_poll$NOCANCEL");
extern int SelectNoCancel(int, fd_set *, fd_set *, fd_set *, struct timeval *) __asm__("_select$NOCANCEL");
extern int CloseNoCancel(int) __asm__("_close$NOCANCEL");
extern int ConnectNoCancel(int, const struct sockaddr *, socklen_t) __asm__("_connect$NOCANCEL");
extern int AcceptNoCancel(int, struct sockaddr *, socklen_t *) __asm__("_accept$NOCANCEL");

ssize_t read(int File, void *Buffer, size_t Size) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, void *, size_t), "read")(File, Buffer, Size);
    return ReadNoCancel(File, Buffer, Size);
}
ssize_t write(int File, const void *Buffer, size_t Size) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, const void *, size_t), "write")(File, Buffer, Size);
    return WriteNoCancel(File, Buffer, Size);
}
ssize_t pread(int File, void *Buffer, size_t Size, off_t Offset) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, void *, size_t, off_t), "pread")(File, Buffer, Size, Offset);
    return PreadNoCancel(File, Buffer, Size, Offset);
}
ssize_t pwrite(int File, const void *Buffer, size_t Size, off_t Offset) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, const void *, size_t, off_t), "pwrite")(File, Buffer, Size, Offset);
    return PwriteNoCancel(File, Buffer, Size, Offset);
}
ssize_t readv(int File, const struct iovec *Vectors, int Count) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, const struct iovec *, int), "readv")(File, Vectors, Count);
    return ReadvNoCancel(File, Vectors, Count);
}
ssize_t writev(int File, const struct iovec *Vectors, int Count) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, const struct iovec *, int), "writev")(File, Vectors, Count);
    return WritevNoCancel(File, Vectors, Count);
}

ssize_t recvfrom(int Socket, void *Buffer, size_t Size, int Flags, struct sockaddr *From, socklen_t *FromSize) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, void *, size_t, int, struct sockaddr *, socklen_t *), "recvfrom")(Socket, Buffer, Size, Flags, From, FromSize);
    return RecvfromNoCancel(Socket, Buffer, Size, Flags, From, FromSize);
}

ssize_t sendto(int Socket, const void *Buffer, size_t Size, int Flags, const struct sockaddr *To, socklen_t ToSize) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, const void *, size_t, int, const struct sockaddr *, socklen_t), "sendto")(Socket, Buffer, Size, Flags, To, ToSize);
    return SendtoNoCancel(Socket, Buffer, Size, Flags, To, ToSize);
}

ssize_t recv(int Socket, void *Buffer, size_t Size, int Flags) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, void *, size_t, int), "recv")(Socket, Buffer, Size, Flags);
    return RecvfromNoCancel(Socket, Buffer, Size, Flags, NULL, NULL);
}
ssize_t send(int Socket, const void *Buffer, size_t Size, int Flags) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, const void *, size_t, int), "send")(Socket, Buffer, Size, Flags);
    return SendtoNoCancel(Socket, Buffer, Size, Flags, NULL, 0);
}
ssize_t recvmsg(int Socket, struct msghdr *Message, int Flags) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, struct msghdr *, int), "recvmsg")(Socket, Message, Flags);
    return RecvmsgNoCancel(Socket, Message, Flags);
}
ssize_t sendmsg(int Socket, const struct msghdr *Message, int Flags) {
    if (!USE_DIRECT_CALLS) return REAL(ssize_t (*)(int, const struct msghdr *, int), "sendmsg")(Socket, Message, Flags);
    return SendmsgNoCancel(Socket, Message, Flags);
}
int poll(struct pollfd *Files, nfds_t Count, int Timeout) {
    if (!USE_DIRECT_CALLS) return REAL(int (*)(struct pollfd *, nfds_t, int), "poll")(Files, Count, Timeout);
    return PollNoCancel(Files, Count, Timeout);
}
int close(int File) {
    if (!USE_DIRECT_CALLS) return REAL(int (*)(int), "close")(File);
    return CloseNoCancel(File);
}
int connect(int Socket, const struct sockaddr *Address, socklen_t Size) {
    if (!USE_DIRECT_CALLS) return REAL(int (*)(int, const struct sockaddr *, socklen_t), "connect")(Socket, Address, Size);
    return ConnectNoCancel(Socket, Address, Size);
}
int accept(int Socket, struct sockaddr *Address, socklen_t *Size) {
    if (!USE_DIRECT_CALLS) return REAL(int (*)(int, struct sockaddr *, socklen_t *), "accept")(Socket, Address, Size);
    return AcceptNoCancel(Socket, Address, Size);
}

// select is the 10.5 variant here (select$1050), the one the game imports. CoreFoundation's select$DARWIN_EXTSN stays real.
int select(int Count, fd_set *Read, fd_set *Write, fd_set *Error, struct timeval *Timeout) {
    if (!USE_DIRECT_CALLS) return REAL(int (*)(int, fd_set *, fd_set *, fd_set *, struct timeval *), "select$1050")(Count, Read, Write, Error, Timeout);
    return SelectNoCancel(Count, Read, Write, Error, Timeout);
}

// ---- Memory statistics the game itself asks for (other images keep their own port references).

struct CachedInfo {
    int Kind; // 0: free, 1: task_info, 2: host_statistics
    int Flavor;
    mach_port_t Port;
    mach_msg_type_number_t Capacity;
    mach_msg_type_number_t Count;
    kern_return_t Result;
    uint64_t Time;
    integer_t Data[CacheWords];
};

static struct CachedInfo Cache[CacheSlots];
static atomic_flag CacheLock = ATOMIC_FLAG_INIT;

static void LockCache(void) {
    while (atomic_flag_test_and_set_explicit(&CacheLock, memory_order_acquire)) (void)LinuxCall(LinuxSchedYield, 0, 0);
}

static void UnlockCache(void) { atomic_flag_clear_explicit(&CacheLock, memory_order_release); }

static struct CachedInfo *FindCached(int Kind, int Flavor, mach_port_t Port, mach_msg_type_number_t Capacity) {
    struct CachedInfo *Free = NULL;
    for (int Index = 0; Index < CacheSlots; ++Index) {
        struct CachedInfo *Entry = &Cache[Index];
        if (Entry->Kind == Kind && Entry->Flavor == Flavor && Entry->Port == Port && Entry->Capacity == Capacity) return Entry;
        if (Entry->Kind == 0 && Free == NULL) Free = Entry;
    }
    if (Free != NULL) {
        Free->Kind = Kind;
        Free->Flavor = Flavor;
        Free->Port = Port;
        Free->Capacity = Capacity;
        Free->Time = 0;
    }
    return Free;
}

typedef kern_return_t (*InfoCall)(mach_port_t, int, integer_t *, mach_msg_type_number_t *);

static kern_return_t CachedCall(int Kind, InfoCall Original, mach_port_t Port, int Flavor, integer_t *Out, mach_msg_type_number_t *Count) {
    if (Out == NULL || Count == NULL || *Count > CacheWords) return Original(Port, Flavor, Out, Count);
    const uint64_t Now = MonotonicNanoseconds();
    LockCache();
    struct CachedInfo *Entry = FindCached(Kind, Flavor, Port, *Count);
    if (Entry != NULL && Entry->Time != 0 && Now - Entry->Time < StatisticsLifetimeNanoseconds) {
        memcpy(Out, Entry->Data, Entry->Count * sizeof(integer_t));
        *Count = Entry->Count;
        const kern_return_t Result = Entry->Result;
        UnlockCache();
        return Result;
    }
    UnlockCache();
    const mach_msg_type_number_t Capacity = *Count;
    const kern_return_t Result = Original(Port, Flavor, Out, Count);
    if (Entry != NULL && *Count <= CacheWords) {
        LockCache();
        if (Entry->Kind == Kind && Entry->Flavor == Flavor && Entry->Port == Port && Entry->Capacity == Capacity) {
            memcpy(Entry->Data, Out, *Count * sizeof(integer_t));
            Entry->Count = *Count;
            Entry->Result = Result;
            Entry->Time = Now != 0 ? Now : 1;
        }
        UnlockCache();
    }
    return Result;
}

kern_return_t task_info(task_name_t Task, task_flavor_t Flavor, task_info_t Out, mach_msg_type_number_t *Count) {
    static _Atomic(InfoCall) Original;
    InfoCall Call = atomic_load_explicit(&Original, memory_order_acquire);
    if (Call == NULL) {
        Call = (InfoCall)NextDefinition("task_info");
        atomic_store_explicit(&Original, Call, memory_order_release);
    }
    if (!USE_DIRECT_CALLS || Task != mach_task_self()) return Call(Task, (int)Flavor, Out, Count);
    return CachedCall(1, Call, Task, (int)Flavor, Out, Count);
}

static _Atomic(InfoCall) HostStatisticsOriginal;

// Darling refuses HOST_VM_INFO with a larger buffer than vm_statistics_data_t, as callers pass: ask for that record.
static kern_return_t HostStatisticsFixed(mach_port_t Host, int Flavor, integer_t *Out, mach_msg_type_number_t *Count) {
    InfoCall Call = atomic_load_explicit(&HostStatisticsOriginal, memory_order_acquire);
    if (Call == NULL) {
        Call = (InfoCall)NextDefinition("host_statistics");
        if (Call == NULL) return KERN_FAILURE;
        atomic_store_explicit(&HostStatisticsOriginal, Call, memory_order_release);
    }
    if (Flavor != HOST_VM_INFO || Count == NULL || *Count <= HOST_VM_INFO_COUNT) return Call(Host, Flavor, Out, Count);
    mach_msg_type_number_t Available = HOST_VM_INFO_COUNT;
    const kern_return_t Result = Call(Host, Flavor, Out, &Available);
    if (Result == KERN_SUCCESS) *Count = Available;
    return Result;
}

kern_return_t host_statistics(host_t Host, host_flavor_t Flavor, host_info_t Out, mach_msg_type_number_t *Count) {
    if (!USE_DIRECT_CALLS) return HostStatisticsFixed(Host, Flavor, Out, Count);
    return CachedCall(2, HostStatisticsFixed, Host, Flavor, Out, Count);
}

// The game never releases the host port it gets: one reference, kept for the whole process, serves all its calls.
mach_port_t mach_host_self(void) {
    typedef mach_port_t (*HostSelf)(void);
    static _Atomic(HostSelf) Original;
    static _Atomic mach_port_t GameHost;
    HostSelf Call = atomic_load_explicit(&Original, memory_order_acquire);
    if (Call == NULL) {
        Call = (HostSelf)NextDefinition("mach_host_self");
        atomic_store_explicit(&Original, Call, memory_order_release);
    }
    if (!USE_DIRECT_CALLS) return Call();
    mach_port_t Port = atomic_load_explicit(&GameHost, memory_order_acquire);
    if (Port != MACH_PORT_NULL) return Port;
    Port = Call();
    mach_port_t Expected = MACH_PORT_NULL;
    if (!atomic_compare_exchange_strong_explicit(&GameHost, &Expected, Port, memory_order_acq_rel, memory_order_acquire))
        return Expected;
    return Port;
}

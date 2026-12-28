// Mach semaphores for Fortnite under Darling, built into SaturnDarlingCompatibility.dylib.
//
// darlingserver can lose a semaphore_signal: Unreal's MainThreadCall then waits
// forever in dispatch_semaphore_wait although the main thread ran the block.
// semaphore_create still makes a real semaphore (its port name stays unique and
// valid for semaphore_destroy), but waits and signals on semaphores created here
// use a futex-backed counter instead. Semaphores this library did not create keep
// the original implementation. Needs DYLD_FORCE_FLAT_NAMESPACE.
#include <dlfcn.h>
#include <mach/mach.h>
#include <stdatomic.h>
#include <stdint.h>
#include <time.h>

enum {
    LinuxFutex = 202,
    LinuxClockGettime = 228,
    LinuxClockMonotonic = 1,
    FutexWaitPrivate = 0 | 128,
    FutexWakePrivate = 1 | 128,
    TableSize = 1 << 16,
};

struct LinuxTimespec {
    long Seconds;
    long Nanoseconds;
};

static long LinuxFutexCall(_Atomic int32_t *Word, int Operation, int32_t Value, const struct LinuxTimespec *Timeout) {
    long Result;
    register const struct LinuxTimespec *R10 __asm__("r10") = Timeout;
    __asm__ volatile("syscall"
                     : "=a"(Result)
                     : "0"((long)LinuxFutex), "D"(Word), "S"((long)Operation), "d"((long)Value), "r"(R10)
                     : "rcx", "r11", "memory");
    return Result;
}

// Linux's own CLOCK_MONOTONIC in nanoseconds. Darling's Darwin CLOCK_MONOTONIC steps
// back almost a second at each second boundary, which stretched timed waits.
static uint64_t MonotonicNanoseconds(void) {
    struct LinuxTimespec Now = {0, 0};
    long Result;
    __asm__ volatile("syscall"
                     : "=a"(Result)
                     : "0"((long)LinuxClockGettime), "D"((long)LinuxClockMonotonic), "S"(&Now)
                     : "rcx", "r11", "memory");
    if (Result != 0) return 0;
    return (uint64_t)Now.Seconds * 1000000000ull + (uint64_t)Now.Nanoseconds;
}

struct Semaphore {
    _Atomic uint32_t Name; // 0: never used, UINT32_MAX: destroyed
    _Atomic int32_t Count;
    _Atomic int32_t Waiters;
};

static struct Semaphore Table[TableSize];

static struct Semaphore *Find(semaphore_t Name) {
    if (Name == MACH_PORT_NULL) return NULL;
    for (uint32_t Probe = 0; Probe < TableSize; ++Probe) {
        struct Semaphore *Slot = &Table[(Name * 2654435761u + Probe) & (TableSize - 1)];
        const uint32_t Current = atomic_load_explicit(&Slot->Name, memory_order_acquire);
        if (Current == Name) return Slot;
        if (Current == 0) return NULL;
    }
    return NULL;
}

static void Insert(semaphore_t Name, int Value) {
    for (uint32_t Probe = 0; Probe < TableSize; ++Probe) {
        struct Semaphore *Slot = &Table[(Name * 2654435761u + Probe) & (TableSize - 1)];
        uint32_t Current = atomic_load_explicit(&Slot->Name, memory_order_acquire);
        if (Current == 0 || Current == UINT32_MAX) {
            atomic_store_explicit(&Slot->Count, Value, memory_order_relaxed);
            atomic_store_explicit(&Slot->Waiters, 0, memory_order_relaxed);
            if (atomic_compare_exchange_strong_explicit(&Slot->Name, &Current, Name, memory_order_release, memory_order_relaxed))
                return;
        }
    }
}

#define ORIGINAL(Type, Name) ((Type)dlsym(RTLD_NEXT, Name))

kern_return_t semaphore_create(task_t Task, semaphore_t *Semaphore, int Policy, int Value) {
    typedef kern_return_t (*Create)(task_t, semaphore_t *, int, int);
    static Create Original;
    if (!Original) Original = ORIGINAL(Create, "semaphore_create");
    const kern_return_t Result = Original(Task, Semaphore, Policy, Value);
    if (Result == KERN_SUCCESS && Task == mach_task_self()) Insert(*Semaphore, Value);
    return Result;
}

kern_return_t semaphore_destroy(task_t Task, semaphore_t Semaphore) {
    typedef kern_return_t (*Destroy)(task_t, semaphore_t);
    static Destroy Original;
    if (!Original) Original = ORIGINAL(Destroy, "semaphore_destroy");
    struct Semaphore *Slot = Find(Semaphore);
    if (Slot) atomic_store_explicit(&Slot->Name, UINT32_MAX, memory_order_release);
    return Original(Task, Semaphore);
}

static void Signal(struct Semaphore *Slot) {
    atomic_fetch_add_explicit(&Slot->Count, 1, memory_order_release);
    LinuxFutexCall(&Slot->Count, FutexWakePrivate, 1, NULL);
}

// Takes one unit; Deadline is MonotonicNanoseconds() time, or 0 for no limit.
static kern_return_t Wait(struct Semaphore *Slot, uint64_t Deadline) {
    atomic_fetch_add_explicit(&Slot->Waiters, 1, memory_order_relaxed);
    kern_return_t Result = KERN_SUCCESS;
    for (;;) {
        int32_t Value = atomic_load_explicit(&Slot->Count, memory_order_acquire);
        if (Value > 0) {
            if (atomic_compare_exchange_weak_explicit(&Slot->Count, &Value, Value - 1, memory_order_acquire, memory_order_relaxed))
                break;
            continue;
        }
        struct LinuxTimespec Timeout, *Limit = NULL;
        if (Deadline) {
            const uint64_t Current = MonotonicNanoseconds();
            if (Current >= Deadline) { Result = KERN_OPERATION_TIMED_OUT; break; }
            Timeout.Seconds = (long)((Deadline - Current) / 1000000000ull);
            Timeout.Nanoseconds = (long)((Deadline - Current) % 1000000000ull);
            Limit = &Timeout;
        }
        // Returns at once if Count changed since it was read: no lost signal.
        LinuxFutexCall(&Slot->Count, FutexWaitPrivate, Value, Limit);
    }
    atomic_fetch_sub_explicit(&Slot->Waiters, 1, memory_order_relaxed);
    return Result;
}

static uint64_t DeadlineAfter(mach_timespec_t Interval) {
    const uint64_t Delay = (uint64_t)Interval.tv_sec * 1000000000ull + (uint64_t)(Interval.tv_nsec > 0 ? Interval.tv_nsec : 0);
    return MonotonicNanoseconds() + (Delay ? Delay : 1);
}

kern_return_t semaphore_signal(semaphore_t Semaphore) {
    struct Semaphore *Slot = Find(Semaphore);
    if (!Slot) return ORIGINAL(kern_return_t (*)(semaphore_t), "semaphore_signal")(Semaphore);
    Signal(Slot);
    return KERN_SUCCESS;
}

kern_return_t semaphore_signal_all(semaphore_t Semaphore) {
    struct Semaphore *Slot = Find(Semaphore);
    if (!Slot) return ORIGINAL(kern_return_t (*)(semaphore_t), "semaphore_signal_all")(Semaphore);
    const int32_t Waiters = atomic_load_explicit(&Slot->Waiters, memory_order_acquire);
    if (Waiters > 0) {
        atomic_fetch_add_explicit(&Slot->Count, Waiters, memory_order_release);
        LinuxFutexCall(&Slot->Count, FutexWakePrivate, INT32_MAX, NULL);
    }
    return KERN_SUCCESS;
}

kern_return_t semaphore_signal_thread(semaphore_t Semaphore, thread_t Thread) {
    struct Semaphore *Slot = Find(Semaphore);
    if (!Slot) return ORIGINAL(kern_return_t (*)(semaphore_t, thread_t), "semaphore_signal_thread")(Semaphore, Thread);
    Signal(Slot);
    return KERN_SUCCESS;
}

kern_return_t semaphore_wait(semaphore_t Semaphore) {
    struct Semaphore *Slot = Find(Semaphore);
    if (!Slot) return ORIGINAL(kern_return_t (*)(semaphore_t), "semaphore_wait")(Semaphore);
    return Wait(Slot, 0);
}

kern_return_t semaphore_timedwait(semaphore_t Semaphore, mach_timespec_t Interval) {
    struct Semaphore *Slot = Find(Semaphore);
    if (!Slot) return ORIGINAL(kern_return_t (*)(semaphore_t, mach_timespec_t), "semaphore_timedwait")(Semaphore, Interval);
    return Wait(Slot, DeadlineAfter(Interval));
}

kern_return_t semaphore_wait_signal(semaphore_t WaitSemaphore, semaphore_t SignalSemaphore) {
    struct Semaphore *WaitSlot = Find(WaitSemaphore), *SignalSlot = Find(SignalSemaphore);
    if (!WaitSlot || !SignalSlot)
        return ORIGINAL(kern_return_t (*)(semaphore_t, semaphore_t), "semaphore_wait_signal")(WaitSemaphore, SignalSemaphore);
    Signal(SignalSlot);
    return Wait(WaitSlot, 0);
}

kern_return_t semaphore_timedwait_signal(semaphore_t WaitSemaphore, semaphore_t SignalSemaphore, mach_timespec_t Interval) {
    struct Semaphore *WaitSlot = Find(WaitSemaphore), *SignalSlot = Find(SignalSemaphore);
    if (!WaitSlot || !SignalSlot)
        return ORIGINAL(kern_return_t (*)(semaphore_t, semaphore_t, mach_timespec_t), "semaphore_timedwait_signal")(WaitSemaphore, SignalSemaphore, Interval);
    Signal(SignalSlot);
    return Wait(WaitSlot, DeadlineAfter(Interval));
}

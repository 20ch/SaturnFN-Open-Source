// Condition variables for Fortnite under Darling, built into SaturnDarlingCompatibility.dylib.
//
// Darling's psynch condition variables go through darlingserver, which rejects
// waits with "psync_cvwait; invalid sequence numbers" under Fortnite's load: the
// waiting thread spins and the matching wakeup is lost, so the async loading and
// game threads stop for good. These replacements keep a sequence number inside the
// pthread_cond_t and block on it with the Linux futex system call directly. They
// take effect through DYLD_FORCE_FLAT_NAMESPACE, for every image in the process,
// so all condition variable operations use the same representation.
#include <errno.h>
#include <limits.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <string.h>
#include <time.h>

enum {
    LinuxFutex = 202,
    FutexWaitPrivate = 0 | 128,
    FutexWakePrivate = 1 | 128,
    FutexWaitBitsetRealtimePrivate = 9 | 128 | 256,
    LinuxETIMEDOUT = 110,
};

struct LinuxTimespec {
    long Seconds;
    long Nanoseconds;
};

static long LinuxFutexCall(_Atomic uint32_t *Word, int Operation, uint32_t Value,
                           const struct LinuxTimespec *Timeout, uint32_t Mask) {
    long Result;
    register const struct LinuxTimespec *R10 __asm__("r10") = Timeout;
    register void *R8 __asm__("r8") = NULL;
    register long R9 __asm__("r9") = (long)Mask;
    __asm__ volatile("syscall"
                     : "=a"(Result)
                     : "0"((long)LinuxFutex), "D"(Word), "S"((long)Operation), "d"((long)Value),
                       "r"(R10), "r"(R8), "r"(R9)
                     : "rcx", "r11", "memory");
    return Result;
}

// pthread_cond_t is { long __sig; char __opaque[40]; } on x86-64 macOS.
static _Atomic uint32_t *Sequence(pthread_cond_t *Condition) {
    return (_Atomic uint32_t *)((char *)Condition + sizeof(long));
}

static int Wait(pthread_cond_t *Condition, pthread_mutex_t *Mutex, int Operation,
                const struct timespec *Time) {
    _Atomic uint32_t *Word = Sequence(Condition);
    struct LinuxTimespec Timeout;
    if (Time) {
        if (Time->tv_nsec < 0 || Time->tv_nsec >= 1000000000L)
            return EINVAL;
        Timeout.Seconds = Time->tv_sec;
        Timeout.Nanoseconds = Time->tv_nsec;
    }
    // Read under the mutex: a signal after this point changes the word, and
    // the futex wait then returns at once instead of losing the wakeup.
    const uint32_t Seen = atomic_load_explicit(Word, memory_order_acquire);
    pthread_mutex_unlock(Mutex);
    const long Result = LinuxFutexCall(Word, Operation, Seen, Time ? &Timeout : NULL, UINT32_MAX);
    pthread_mutex_lock(Mutex);
    // EAGAIN (signalled before we slept) and EINTR are allowed spurious wakeups.
    return Result == -LinuxETIMEDOUT ? ETIMEDOUT : 0;
}

static void Wake(pthread_cond_t *Condition, uint32_t Count) {
    _Atomic uint32_t *Word = Sequence(Condition);
    atomic_fetch_add_explicit(Word, 1, memory_order_release);
    LinuxFutexCall(Word, FutexWakePrivate, Count, NULL, 0);
}

int pthread_cond_init(pthread_cond_t *Condition, const pthread_condattr_t *Attributes) {
    (void)Attributes;
    memset(Condition, 0, sizeof(*Condition));
    Condition->__sig = 0x434f4e44; // _PTHREAD_COND_SIG
    return 0;
}

int pthread_cond_destroy(pthread_cond_t *Condition) {
    Condition->__sig = 0;
    return 0;
}

int pthread_cond_wait(pthread_cond_t *Condition, pthread_mutex_t *Mutex) {
    return Wait(Condition, Mutex, FutexWaitPrivate, NULL);
}

int SaturnCondWaitNoCancel(pthread_cond_t *Condition, pthread_mutex_t *Mutex) __asm__("_pthread_cond_wait$NOCANCEL");
int SaturnCondWaitNoCancel(pthread_cond_t *Condition, pthread_mutex_t *Mutex) {
    return Wait(Condition, Mutex, FutexWaitPrivate, NULL);
}

// The deadline is CLOCK_REALTIME, as FUTEX_WAIT_BITSET with FUTEX_CLOCK_REALTIME expects.
int pthread_cond_timedwait(pthread_cond_t *Condition, pthread_mutex_t *Mutex, const struct timespec *Deadline) {
    return Wait(Condition, Mutex, FutexWaitBitsetRealtimePrivate, Deadline);
}

int SaturnCondTimedWaitNoCancel(pthread_cond_t *Condition, pthread_mutex_t *Mutex, const struct timespec *Deadline)
    __asm__("_pthread_cond_timedwait$NOCANCEL");
int SaturnCondTimedWaitNoCancel(pthread_cond_t *Condition, pthread_mutex_t *Mutex, const struct timespec *Deadline) {
    return Wait(Condition, Mutex, FutexWaitBitsetRealtimePrivate, Deadline);
}

int pthread_cond_timedwait_relative_np(pthread_cond_t *Condition, pthread_mutex_t *Mutex, const struct timespec *Interval) {
    return Wait(Condition, Mutex, FutexWaitPrivate, Interval);
}

int pthread_cond_signal(pthread_cond_t *Condition) {
    Wake(Condition, 1);
    return 0;
}

int pthread_cond_broadcast(pthread_cond_t *Condition) {
    Wake(Condition, INT_MAX);
    return 0;
}

// Waking one specific thread is not expressible with a shared futex: wake all, which
// condition variable callers must tolerate as spurious wakeups.
int pthread_cond_signal_thread_np(pthread_cond_t *Condition, pthread_t Thread) {
    (void)Thread;
    Wake(Condition, INT_MAX);
    return 0;
}

#import <DiskArbitration/DiskArbitration.h>
#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#include <dlfcn.h>
#include <mach/mach.h>
#include <pthread.h>
#include <stdatomic.h>
#include <unistd.h>

// Values checked against the macOS x86-64 frameworks. Keep this library
// scoped to the Darling 0.1.20260609 compatibility experiment.
NSString *const NSViewDidUpdateTrackingAreasNotification = @"NSViewDidUpdateTrackingAreasNotification";
NSString *const NSGlyphInfoAttributeName = @"NSGlyphInfo";
const CFStringRef kLSItemQuarantineProperties = CFSTR("LSItemQuarantineProperties");
const int kCIFormatRGBA8 = 264;
NSString *const kCWSSIDDidChangeNotification = @"com.apple.coreWLAN.notification.ssid.legacy";
NSString *const ICDownloadsDirectoryURL = @"ICDownloadsDirectoryURL";
NSString *const ICOverwrite = @"ICOverwrite";
NSString *const ICSaveAsFilename = @"ICSaveAsFilename";
NSString *const ICSavedFilename = @"ICSavedFilename";
NSString *const ICTransportTypeMassStorage = @"ICTransportTypeMassStorage";
NSString *const AVMediaTypeClosedCaption = @"clcp";
NSString *const AVMediaTypeSubtitle = @"sbtl";
NSString *const AVMediaTypeText = @"text";
NSString *const AVMediaTypeTimecode = @"tmcd";
const CFStringRef kCMFormatDescriptionExtension_FullRangeVideo = CFSTR("FullRangeVideo");

CFDictionaryRef kDADiskDescriptionMatchVolumeMountable;
CFArrayRef kDADiskDescriptionWatchVolumePath;

__attribute__((constructor))
static void initializeDiskDescriptionConstants(void) {
    const void *matchKey = kDADiskDescriptionVolumeMountableKey;
    const void *matchValue = kCFBooleanTrue;
    kDADiskDescriptionMatchVolumeMountable = CFDictionaryCreate(
        kCFAllocatorDefault, &matchKey, &matchValue, 1,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);

    const void *volumePathKey = kDADiskDescriptionVolumePathKey;
    kDADiskDescriptionWatchVolumePath = CFArrayCreate(
        kCFAllocatorDefault, &volumePathKey, 1, &kCFTypeArrayCallBacks);
}

static void keepNormalTermination(id info, SEL selector) {
    (void)info;
    (void)selector;
    // Keep the default of requiring normal termination. These hints have no
    // effect on how Darling's launcher shuts down the process.
}

static id beginActivityWithoutPowerManagement(id info, SEL selector, NSActivityOptions options, NSString *reason) {
    (void)info;
    (void)selector;
    (void)options;
    (void)reason;
    // Darling does not use macOS App Nap. Provide a token for begin/end pairing.
    return [[NSObject new] autorelease];
}

static void endActivityWithoutPowerManagement(id info, SEL selector, id activity) {
    (void)info;
    (void)selector;
    (void)activity;
}

__attribute__((constructor))
static void installProcessInfoActivityMethods(void) {
    Class processInfo = objc_lookUpClass("NSProcessInfo");
    if (!processInfo)
        return;

    SEL selectors[] = {@selector(disableSuddenTermination), @selector(enableSuddenTermination)};
    for (unsigned index = 0; index < sizeof(selectors) / sizeof(selectors[0]); ++index) {
        SEL selector = selectors[index];
        if (!class_getInstanceMethod(processInfo, selector))
            class_addMethod(processInfo, selector, (IMP)keepNormalTermination, "v@:");
    }
    SEL begin = @selector(beginActivityWithOptions:reason:);
    if (!class_getInstanceMethod(processInfo, begin))
        class_addMethod(processInfo, begin, (IMP)beginActivityWithoutPowerManagement, "@@:Q@");
    SEL end = @selector(endActivity:);
    if (!class_getInstanceMethod(processInfo, end))
        class_addMethod(processInfo, end, (IMP)endActivityWithoutPowerManagement, "v@:@");
}

static CGFloat screenBackingScaleFactor(id screen, SEL selector) {
    (void)screen;
    (void)selector;
    // Xvfb supplies an unscaled framebuffer for this experiment.
    return 1.0;
}

__attribute__((constructor))
static void installScreenBackingScaleFactor(void) {
    Class screen = objc_lookUpClass("NSScreen");
    SEL selector = sel_registerName("backingScaleFactor");
    if (screen && !class_getInstanceMethod(screen, selector))
        class_addMethod(screen, selector, (IMP)screenBackingScaleFactor, "d@:");
}

static BOOL (*originalBundleLoad)(NSBundle *, SEL);

static BOOL loadWindowServerBundle(NSBundle *bundle, SEL selector) {
    if ([bundle.bundlePath isEqualToString:@"/System/Library/Frameworks/AppKit.framework/Resources/Backends/X11.backend"] &&
        bundle.isLoaded)
        return YES;
    return originalBundleLoad(bundle, selector);
}

__attribute__((constructor))
static void allowAlreadyLoadedX11Backend(void) {
    Method method = class_getInstanceMethod([NSBundle class], @selector(load));
    if (!method)
        return;
    originalBundleLoad = (BOOL (*)(NSBundle *, SEL))method_getImplementation(method);
    method_setImplementation(method, (IMP)loadWindowServerBundle);
}

static id unavailableGlobalEventMonitor(id eventClass, SEL selector, NSUInteger mask, void (^handler)(id)) {
    (void)eventClass;
    (void)selector;
    (void)mask;
    (void)handler;
    // The isolated Xvfb session supplies local input. A global monitor can fail.
    return nil;
}

__attribute__((constructor))
static void installGlobalEventMonitorFallback(void) {
    Class event = objc_lookUpClass("NSEvent");
    SEL selector = sel_registerName("addGlobalMonitorForEventsMatchingMask:handler:");
    if (event && !class_getClassMethod(event, selector))
        class_addMethod(object_getClass(event), selector, (IMP)unavailableGlobalEventMonitor, "@@:Q@?");
}

static BOOL voiceOverIsDisabled(id workspace, SEL selector) {
    (void)workspace;
    (void)selector;
    return NO;
}

__attribute__((constructor))
static void installVoiceOverStatusFallback(void) {
    Class workspace = objc_lookUpClass("NSWorkspace");
    SEL selector = sel_registerName("isVoiceOverEnabled");
    if (workspace && !class_getInstanceMethod(workspace, selector))
        class_addMethod(workspace, selector, (IMP)voiceOverIsDisabled, "c@:");
}

// The main loop's pause below ends as soon as another thread wakes the main run loop (Unreal's MainThreadCall calls
// CFRunLoopWakeUp after queuing its block): a Linux futex on a wake counter, which Darling cannot lose. A match server's
// game thread waits for each such call, so a blind 5 ms sleep cost it up to 5 ms per call.
static _Atomic int32_t mainRunLoopWakeups;
static _Atomic int32_t mainQueueSyncWaiters;

static void wakeMainRunLoopWaiter(void) {
    atomic_fetch_add_explicit(&mainRunLoopWakeups, 1, memory_order_release);
    long result;
    __asm__ volatile("syscall" : "=a"(result) : "0"(202L), "D"(&mainRunLoopWakeups), "S"(1L | 128L), "d"(1L) : "rcx", "r11", "memory");
    (void)result;
}

static void waitForMainRunLoopWakeup(int32_t seen, long nanoseconds) {
    struct { long seconds, nanoseconds; } timeout = { 0, nanoseconds };
    long result;
    register void *r10 __asm__("r10") = &timeout;
    __asm__ volatile("syscall" : "=a"(result) : "0"(202L), "D"(&mainRunLoopWakeups), "S"(0L | 128L), "d"((long)seen), "r"(r10)
                     : "rcx", "r11", "memory");
    (void)result;
}

void CFRunLoopWakeUp(CFRunLoopRef runLoop) {
    typedef void (*WakeUp)(CFRunLoopRef);
    static WakeUp original;
    if (original == NULL)
        original = (WakeUp)dlsym(RTLD_NEXT, "CFRunLoopWakeUp");
    original(runLoop);
    if (runLoop == CFRunLoopGetMain())
        wakeMainRunLoopWaiter();
}

SInt32 CFRunLoopRunInMode(CFRunLoopMode mode, CFTimeInterval seconds, Boolean returnAfterSourceHandled) {
    typedef SInt32 (*RunInMode)(CFRunLoopMode, CFTimeInterval, Boolean);
    static RunInMode original;
    if (original == NULL)
        original = (RunInMode)dlsym(RTLD_NEXT, "CFRunLoopRunInMode");
    // Darling can lose the Mach message that wakes a sleeping main run loop
    // (its own timeout timer included), so Unreal's MainThreadCall blocks
    // queued from the game thread never run: game thread in
    // dispatch_semaphore_wait, main thread asleep in AppKit. The main thread
    // polls instead: one non-blocking pass, then at most 5 ms of sleep.
    // Needs the flat namespace.
    if (!pthread_main_np() || seconds <= 0)
        return original(mode, seconds, returnAfterSourceHandled);
    const int32_t seen = atomic_load_explicit(&mainRunLoopWakeups, memory_order_acquire);
    SInt32 result = original(mode, 0, returnAfterSourceHandled);
    // Work for the main thread wakes the futex (CFRunLoopWakeUp, the main dispatch queue below); 1 ms while another
    // thread waits in dispatch_sync on it. Some wakeups still bypass these (Foundation's own main-thread calls): with a
    // 20 ms pause, the start-up's main-thread calls held the game thread 19 s at frame 0 and its login timed out.
    const long pause = atomic_load_explicit(&mainQueueSyncWaiters, memory_order_acquire) > 0 ? 1000000L : 5000000L;
    if (result == kCFRunLoopRunTimedOut || result == kCFRunLoopRunFinished)
        waitForMainRunLoopWakeup(seen, seconds < pause / 1e9 ? (long)(seconds * 1e9) : pause);
    return result;
}

// libdispatch hands work to the main queue with a Mach message, which no futex sees: wake the pause above too.
static bool isMainQueue(dispatch_queue_t queue) { return queue == dispatch_get_main_queue(); }

static void *nextDispatchFunction(const char *name) { return dlsym(RTLD_NEXT, name); }

void dispatch_async(dispatch_queue_t queue, dispatch_block_t block) {
    static void (*original)(dispatch_queue_t, dispatch_block_t);
    if (original == NULL) original = (void (*)(dispatch_queue_t, dispatch_block_t))nextDispatchFunction("dispatch_async");
    original(queue, block);
    if (isMainQueue(queue)) wakeMainRunLoopWaiter();
}

void dispatch_async_f(dispatch_queue_t queue, void *context, dispatch_function_t work) {
    static void (*original)(dispatch_queue_t, void *, dispatch_function_t);
    if (original == NULL) original = (void (*)(dispatch_queue_t, void *, dispatch_function_t))nextDispatchFunction("dispatch_async_f");
    original(queue, context, work);
    if (isMainQueue(queue)) wakeMainRunLoopWaiter();
}

void dispatch_sync(dispatch_queue_t queue, DISPATCH_NOESCAPE dispatch_block_t block) {
    static void (*original)(dispatch_queue_t, dispatch_block_t);
    if (original == NULL) original = (void (*)(dispatch_queue_t, dispatch_block_t))nextDispatchFunction("dispatch_sync");
    if (!isMainQueue(queue) || pthread_main_np()) {
        original(queue, block);
        return;
    }
    atomic_fetch_add_explicit(&mainQueueSyncWaiters, 1, memory_order_acq_rel);
    wakeMainRunLoopWaiter();
    original(queue, block);
    atomic_fetch_sub_explicit(&mainQueueSyncWaiters, 1, memory_order_acq_rel);
}

void dispatch_sync_f(dispatch_queue_t queue, void *context, dispatch_function_t work) {
    static void (*original)(dispatch_queue_t, void *, dispatch_function_t);
    if (original == NULL) original = (void (*)(dispatch_queue_t, void *, dispatch_function_t))nextDispatchFunction("dispatch_sync_f");
    if (!isMainQueue(queue) || pthread_main_np()) {
        original(queue, context, work);
        return;
    }
    atomic_fetch_add_explicit(&mainQueueSyncWaiters, 1, memory_order_acq_rel);
    wakeMainRunLoopWaiter();
    original(queue, context, work);
    atomic_fetch_sub_explicit(&mainQueueSyncWaiters, 1, memory_order_acq_rel);
}

static NSInteger answerAlertWithDefault(id alert, SEL selector) {
    (void)selector;
    // A headless host has nobody to click. Log the text and take the default
    // button. Darling's modal run loop also deadlocks with the game thread.
    NSString *message = [alert valueForKey:@"messageText"];
    NSString *details = [alert valueForKey:@"informativeText"];
    fprintf(stderr, "[Saturn alert] %s | %s\n", message.UTF8String ?: "", details.UTF8String ?: "");
    fflush(stderr);
    return 1000; // NSAlertFirstButtonReturn
}

__attribute__((constructor))
static void installHeadlessAlertAnswer(void) {
    Class alert = objc_lookUpClass("NSAlert");
    Method method = alert ? class_getInstanceMethod(alert, @selector(runModal)) : NULL;
    if (method)
        method_setImplementation(method, (IMP)answerAlertWithDefault);
}

// Fortnite turns any uncaught Objective-C exception into an abort without its reason. Under Darling these are
// missing AppKit/Foundation pieces: name the exception on stderr before it is thrown.
void objc_exception_throw(id exception) {
    typedef void (*Throw)(id);
    static Throw original;
    if (!original) original = (Throw)dlsym(RTLD_NEXT, "objc_exception_throw");
    @autoreleasepool {
        if ([exception respondsToSelector:@selector(name)] && [exception respondsToSelector:@selector(reason)]) {
            NSString *name = [(NSException *)exception name], *reason = [(NSException *)exception reason];
            fprintf(stderr, "[Saturn exception] %s: %s\n", name.UTF8String ?: "?", reason.UTF8String ?: "");
            fflush(stderr);
        }
    }
    original(exception);
    __builtin_unreachable();
}

// In a match, Fortnite reads its standard input through -[NSFileHandle availableData]. Darling's file handle raises
// NSFileHandleOperationException ("No such file or directory") on the headless game's input, and Fortnite aborts on it.
// Answer "no data" instead; the short pause keeps a polling loop from spinning.
static NSData *(*originalAvailableData)(id, SEL);
static NSData *availableDataOrNothing(id handle, SEL selector) {
    @try {
        return originalAvailableData(handle, selector);
    } @catch (NSException *exception) {
        if (![exception.name isEqualToString:NSFileHandleOperationException]) @throw;
        usleep(50000);
        return [NSData data];
    }
}

__attribute__((constructor))
static void installAvailableDataFallback(void) {
    Class handle = objc_lookUpClass("NSConcreteFileHandle") ?: [NSFileHandle class];
    Method method = class_getInstanceMethod(handle, @selector(availableData));
    if (method) originalAvailableData = (NSData *(*)(id, SEL))method_setImplementation(method, (IMP)availableDataOrNothing);
}

// Fortnite toggles mouse-event coalescing when it captures the mouse in a match; Darling's NSEvent lacks both class
// methods ("unrecognized selector"). A headless game has no mouse: accept the setting and report coalescing on.
static void ignoreMouseCoalescing(id eventClass, SEL selector, BOOL enabled) {
    (void)eventClass; (void)selector; (void)enabled;
}
static BOOL mouseCoalescingEnabled(id eventClass, SEL selector) {
    (void)eventClass; (void)selector;
    return YES;
}

__attribute__((constructor))
static void installMouseCoalescingMethods(void) {
    Class event = objc_lookUpClass("NSEvent");
    if (!event) return;
    if (!class_getClassMethod(event, sel_registerName("setMouseCoalescingEnabled:")))
        class_addMethod(object_getClass(event), sel_registerName("setMouseCoalescingEnabled:"), (IMP)ignoreMouseCoalescing, "v@:c");
    if (!class_getClassMethod(event, sel_registerName("isMouseCoalescingEnabled")))
        class_addMethod(object_getClass(event), sel_registerName("isMouseCoalescingEnabled"), (IMP)mouseCoalescingEnabled, "c@:");
}

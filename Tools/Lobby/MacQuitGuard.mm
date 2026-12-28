#import <AppKit/AppKit.h>
#import <objc/runtime.h>
#include <cstdio>
#include "MacQuitGuard.h"

// Cmd+Q in the 13.40 Mac client is the Quit item of UE4AppDelegate's menu, which ends in -requestQuit:
// (also reached from -applicationShouldTerminate: and -handleQuitEvent:withReplyEvent:): it queues the
// engine's EXIT command at once ("Closing by request" in FortniteGame.log). On 2026-11-08 one stray press in
// a fight closed a LateGame host's game, and the match with it, for every player. From the keyboard it now
// takes a second Cmd+Q within 2 s; the first one beeps. Track the actual menu key equivalent during
// its dispatch: a delayed Cmd+Q must still be recognized and must not quit after a freeze.
namespace {
FortMacQuit::FShortcutGuard Guard; // main thread only: AppKit sends menu actions and quit requests there
NSEvent* DispatchingQuitShortcut;
bool bQuitApproved = false;        // -applicationShouldTerminate: let this quit through to -requestQuit:
BOOL (*OriginalKeyEquivalent)(NSMenu*, SEL, NSEvent*);
void (*OriginalRequestQuit)(id, SEL, id);
NSApplicationTerminateReply (*OriginalShouldTerminate)(id, SEL, NSApplication*);

BOOL GuardedKeyEquivalent(NSMenu* Menu, SEL Selector, NSEvent* Event)
{
    constexpr auto Modifiers = NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagShift;
    const bool bCommandQ = Event.type == NSEventTypeKeyDown && (Event.modifierFlags & Modifiers) == NSEventModifierFlagCommand &&
        [Event.charactersIgnoringModifiers.lowercaseString isEqualToString:@"q"];
    NSEvent* Previous = DispatchingQuitShortcut;
    DispatchingQuitShortcut = bCommandQ ? Event : nil;
    @try { return OriginalKeyEquivalent(Menu, Selector, Event); }
    @finally { DispatchingQuitShortcut = Previous; }
}

bool AllowQuit()
{
    NSEvent* Event = DispatchingQuitShortcut;
    if (!Event) { Guard.Reset(); return true; }
    if (Guard.AllowPress(Event.timestamp, NSProcessInfo.processInfo.systemUptime, Event.isARepeat)) return true;
    if (!Event.isARepeat) {
        NSBeep();
        std::fprintf(stderr, "[LocalLobby] Cmd+Q ignored: use two presses within %.0f s to quit\n", FortMacQuit::ConfirmSeconds);
    }
    return false;
}

void GuardedRequestQuit(id Self, SEL Selector, id Sender)
{
    if (bQuitApproved || AllowQuit()) OriginalRequestQuit(Self, Selector, Sender);
}

// A Quit item wired to -terminate: asks here first. An ignored press must answer Cancel: the original
// answers TerminateLater after -requestQuit:, and AppKit would then wait for a reply that never comes.
NSApplicationTerminateReply GuardedShouldTerminate(id Self, SEL Selector, NSApplication* Sender)
{
    if (!AllowQuit()) return NSTerminateCancel;
    bQuitApproved = true;
    const NSApplicationTerminateReply Reply = OriginalShouldTerminate(Self, Selector, Sender);
    bQuitApproved = false;
    return Reply;
}

template<class T> bool Replace(Class Delegate, SEL Selector, T& Original, IMP Replacement)
{
    Method Found = class_getInstanceMethod(Delegate, Selector);
    if (Found) Original = reinterpret_cast<T>(method_setImplementation(Found, Replacement));
    return Found;
}
}

__attribute__((constructor)) static void InstallQuitGuard()
{
    Class Delegate = objc_getClass("UE4AppDelegate");
    if (!Delegate) return;
    Class Menu = objc_getClass("NSMenu");
    // Both or neither: the terminate path relies on the requestQuit hook to let its approved quit through.
    if (!class_getInstanceMethod(Menu, @selector(performKeyEquivalent:)) ||
        !class_getInstanceMethod(Delegate, @selector(requestQuit:)) || !class_getInstanceMethod(Delegate, @selector(applicationShouldTerminate:))) {
        std::fprintf(stderr, "[LocalLobby] Unknown app menu or delegate: Cmd+Q quits at once\n");
        return;
    }
    Replace(Menu, @selector(performKeyEquivalent:), OriginalKeyEquivalent, reinterpret_cast<IMP>(GuardedKeyEquivalent));
    Replace(Delegate, @selector(requestQuit:), OriginalRequestQuit, reinterpret_cast<IMP>(GuardedRequestQuit));
    Replace(Delegate, @selector(applicationShouldTerminate:), OriginalShouldTerminate, reinterpret_cast<IMP>(GuardedShouldTerminate));
    std::fprintf(stderr, "[LocalLobby] Cmd+Q quits after a second press within %.0f s\n", FortMacQuit::ConfirmSeconds);
}

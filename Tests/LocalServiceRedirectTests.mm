#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#include <cassert>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>
#include "../Tools/Lobby/MacControllerState.h"
#include "../Tools/Lobby/MacQuitGuard.h"

// The 13.40 client's app delegate, as MacQuitGuard.mm finds it: its Quit menu item (Cmd+Q) and
// -applicationShouldTerminate: both end in -requestQuit:, which queues the engine's EXIT command.
static int QuitRequests = 0;
static NSApplicationTerminateReply TerminateReply;
@interface UE4AppDelegate : NSObject
- (void)requestQuit:(id)Sender;
- (void)requestTermination:(id)Sender;
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication*)Sender;
@end
@implementation UE4AppDelegate
- (void)requestQuit:(id)Sender { ++QuitRequests; }
- (void)requestTermination:(id)Sender { TerminateReply = [self applicationShouldTerminate:NSApp]; }
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication*)Sender
{
    [self requestQuit:self];
    return NSTerminateLater;
}
@end

namespace {
using namespace FortMacController;

void TestQuitShortcut()
{
    FortMacQuit::FShortcutGuard Guard;
    assert(!Guard.AllowPress(20.0, 20.1, false));
    assert(!Guard.AllowPress(20.0, 20.2, false)); // the same event dispatched twice
    assert(!Guard.AllowPress(21.0, 21.1, true));  // held Q
    assert(Guard.AllowPress(21.5, 21.6, false));
    assert(!Guard.AllowPress(30.0, 30.1, false));
    assert(!Guard.AllowPress(32.5, 32.6, false)); // too late: a new first press
    assert(Guard.AllowPress(33.0, 33.1, false));
    assert(!Guard.AllowPress(40.0, 68.5, false)); // delivered after a freeze
    assert(!Guard.AllowPress(40.5, 68.5, false)); // also queued during the freeze
    assert(!Guard.AllowPress(68.5, 68.6, false));
    assert(Guard.AllowPress(69.0, 69.1, false));
}

// Exercise the actual AppKit menu dispatch and the two quit paths of the legacy app delegate.
void TestQuitGuardInstalled()
{
    NSApplication* App = [NSApplication sharedApplication];
    UE4AppDelegate* Delegate = [UE4AppDelegate new];
    NSMenu* Menu = [[NSMenu alloc] initWithTitle:@"Fortnite"];
    Menu.autoenablesItems = NO;
    NSMenuItem* Quit = [Menu addItemWithTitle:@"Quit" action:@selector(requestQuit:) keyEquivalent:@"q"];
    Quit.target = Delegate;
    Quit.enabled = YES;
    const auto CommandQ = [](NSTimeInterval Age, BOOL Repeat = NO) {
        return [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:NSEventModifierFlagCommand
            timestamp:NSProcessInfo.processInfo.systemUptime - Age windowNumber:0 context:nil characters:@"q" charactersIgnoringModifiers:@"q"
            isARepeat:Repeat keyCode:12];
    };
    [Menu performKeyEquivalent:CommandQ(28.5)];
    [Menu performKeyEquivalent:CommandQ(28.0)];
    assert(QuitRequests == 0);
    NSEvent* First = CommandQ(0.1);
    [Menu performKeyEquivalent:First];
    [Menu performKeyEquivalent:First];
    [Menu performKeyEquivalent:CommandQ(0.05, YES)];
    assert(QuitRequests == 0);
    [Menu performKeyEquivalent:CommandQ(0)];
    assert(QuitRequests == 1);

    // Quit item wired to -terminate:, which asks the delegate first: the first press is cancelled, never left
    // waiting (NSTerminateLater with no reply would hold AppKit), the second one quits through -requestQuit:.
    Quit.action = @selector(requestTermination:);
    [Menu performKeyEquivalent:CommandQ(0.1)];
    assert(TerminateReply == NSTerminateCancel);
    assert(QuitRequests == 1);
    [Menu performKeyEquivalent:CommandQ(0)];
    assert(TerminateReply == NSTerminateLater);
    assert(QuitRequests == 2);

    // A mouse click on Quit or a system quit can go through even when a Cmd+Q is waiting for confirmation.
    [Menu performKeyEquivalent:CommandQ(0.1)];
    assert(TerminateReply == NSTerminateCancel);
    [Delegate requestQuit:nil];
    assert(QuitRequests == 3);
    [Menu performKeyEquivalent:CommandQ(0)];
    assert(TerminateReply == NSTerminateCancel);
    assert([Delegate applicationShouldTerminate:App] == NSTerminateLater);
    assert(QuitRequests == 4);
}

struct FRecorder {
    std::vector<std::string> Events;
    void Analog(EAxis Axis, float Value) { Events.push_back("axis " + std::to_string(Axis) + " " + std::to_string(Value)); }
    void Pressed(EButton Button, bool bRepeat) { Events.push_back((bRepeat ? "repeat " : "press ") + std::to_string(Button)); }
    void Released(EButton Button) { Events.push_back("release " + std::to_string(Button)); }
    bool Has(const std::string& Event) const
    {
        for (const auto& Each : Events) if (Each == Event) return true;
        return false;
    }
};

void TestControllerDevices()
{
    assert(IsGameController(1, 5, false));  // DualSense, DualShock 4, Xbox: gamepad
    assert(IsGameController(1, 4, false));  // Switch Pro and flight sticks: joystick
    assert(!IsGameController(1, 6, false)); // Keychron K2 HE: keyboard with a joystick collection
    assert(!IsGameController(1, 8, false)); // 3D mouse: multi-axis controller
    assert(!IsGameController(1, 4, true));  // joystick listed first on a keyboard
    assert(!IsGameController(12, 1, false));
}

void TestControllerEvents()
{
    FState State;
    FRecorder Sink;
    FInput Input;
    State.Update(Input, 0.0, 0.2, 0.1, Sink);
    assert(Sink.Events.empty());

    Input.Buttons[FaceButtonBottom] = true;
    Input.Axes[LeftY] = 0.5f;
    Input.Axes[RightTrigger] = 0.05f;
    State.Update(Input, 1.0, 0.2, 0.1, Sink);
    assert(Sink.Has("axis 1 0.500000") && Sink.Has("axis 5 0.050000"));
    assert(Sink.Has("press 0") && Sink.Has("press 16"));
    assert(!Sink.Has("press 11")); // under the trigger threshold

    Sink.Events.clear();
    State.Update(Input, 1.1, 0.2, 0.1, Sink);
    assert(Sink.Events.empty()); // held, no change, before the first repeat
    State.Update(Input, 1.21, 0.2, 0.1, Sink);
    assert(Sink.Has("repeat 0") && Sink.Has("repeat 16") && Sink.Events.size() == 2);
    Sink.Events.clear();
    State.Update(Input, 1.25, 0.2, 0.1, Sink);
    assert(Sink.Events.empty());
    State.Update(Input, 1.32, 0.2, 0.1, Sink);
    assert(Sink.Has("repeat 0"));

    Sink.Events.clear();
    Input.Buttons[FaceButtonBottom] = false;
    Input.Axes[LeftY] = -0.5f;
    Input.Axes[RightTrigger] = 1.0f;
    State.Update(Input, 1.4, 0.2, 0.1, Sink);
    assert(Sink.Has("release 0") && Sink.Has("release 16") && Sink.Has("press 17") && Sink.Has("press 11"));

    Sink.Events.clear();
    State.Reset(Sink);
    assert(Sink.Has("release 17") && Sink.Has("release 11") && Sink.Has("axis 1 0.000000") && Sink.Has("axis 5 0.000000"));
    Sink.Events.clear();
    State.Reset(Sink);
    assert(Sink.Events.empty());
}
}

int main()
{
    @autoreleasepool {
        // Run without SATURNFN_SERVICE_URL (the repo's offline lobby), with https://saturnfn.example.org, and with a plain http
        // address on the network, which is ignored (Makefile.mac test-lobby).
        const char* Service = std::getenv("SATURNFN_SERVICE_URL");
        bool Server = Service && std::strncmp(Service, "https://", 8) == 0;
        NSURL* URL = [NSURL URLWithString:@"https://fortnite-public-service-prod11.ol.epicgames.com/fortnite/api/v2/versioncheck/Mac?version=13.40"];
        assert([URL.host isEqualToString:Server ? @"saturnfn.example.org" : @"127.0.0.1"]);
        assert(Server ? URL.port == nil : URL.port.intValue == 3551);
        assert([URL.scheme isEqualToString:Server ? @"https" : @"http"]);
        assert([URL.path isEqualToString:@"/fortnite/api/v2/versioncheck/Mac"]);
        assert([URL.query isEqualToString:@"version=13.40"]);
        NSURL* Other = [NSURL URLWithString:@"https://example.org/test"];
        assert([Other.host isEqualToString:@"example.org"]);
        NSURL* Xmpp = [NSURL URLWithString:@"wss://xmpp-service-prod.ol.epicgames.com"];
        assert([Xmpp.scheme isEqualToString:Server ? @"wss" : @"ws"]);
        TestControllerDevices();
        TestControllerEvents();
        TestQuitShortcut();
        TestQuitGuardInstalled();
        puts(Server ? "SaturnFN server URL redirection tests passed" : "Local Mac URL redirection tests passed");
    }
}

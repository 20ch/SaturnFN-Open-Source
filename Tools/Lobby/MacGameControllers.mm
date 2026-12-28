#import <Foundation/Foundation.h>
#import <GameController/GameController.h>
#import <IOKit/hid/IOHIDManager.h>
#import <IOKit/hid/IOHIDKeys.h>
#include <mach-o/dyld.h>
#include <mach-o/getsect.h>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <os/lock.h>
#include <time.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include "MacControllerState.h"

bool IsLegacyMacBuild();

// Game controllers in the 13.40 Mac client. Its only controller code is UE 4.26's
// HIDInputInterface, which reads raw IOKit HID values with layouts for a few 2020
// controllers: a Bluetooth Xbox controller got wrong buttons and no triggers.
// Controllers that Apple's GameController framework knows are read through it
// instead and sent to the engine exactly as its HID path sends them; that path
// keeps the others, without the keyboards that pose as joysticks.
namespace {
using namespace FortMacController;

// FMacApplication's vtable (RVA 0xb50cc10): PollGameDeviceState, slot 4, polls the
// HIDInputInterface it owns at +0x148, on the game thread, every Slate tick.
constexpr uintptr_t MacApplicationVTableRVA = 0xb50cc10, PollGameDeviceStateRVA = 0x4f31200;
constexpr unsigned PollGameDeviceStateSlot = 4;
constexpr uintptr_t HIDInputOffset = 0x148;
// HIDInputInterface: the 24 button FNames at +0; four controller states of 0x138
// bytes whose IOHIDDeviceRef is at +0x1b8; repeat delays in seconds at +0x5a0 and
// +0x5a4; bIsGamepadAttached at +0x5a8; its message handler (Slate) at +0x5b8.
constexpr uintptr_t EngineDeviceOffset = 0x1b8, EngineDeviceStride = 0x138;
constexpr uintptr_t InitialRepeatOffset = 0x5a0, RepeatOffset = 0x5a4, AttachedOffset = 0x5a8, HandlerOffset = 0x5b8;
// FGamepadKeyNames::LeftAnalogX to RightTriggerAnalog, in EAxis order.
constexpr uintptr_t AnalogNamesRVA = 0xc3d6540;
// FGenericApplicationMessageHandler::OnControllerAnalog, OnControllerButtonPressed, OnControllerButtonReleased.
constexpr unsigned AnalogSlot = 18, PressedSlot = 19, ReleasedSlot = 20;
constexpr int MaxControllers = 4;

uintptr_t Base;
bool bControllers, bBridge;
void (*OriginalPoll)(void*, float);

template<class T> T& Field(void* Object, uintptr_t Offset) { return *reinterpret_cast<T*>(reinterpret_cast<uintptr_t>(Object) + Offset); }
template<class T> T Virtual(void* Object, unsigned Slot) { return reinterpret_cast<T>(Field<void**>(Object, 0)[Slot]); }

// Connected controllers by player: written on the main thread, read by the game thread.
os_unfair_lock SlotsLock = OS_UNFAIR_LOCK_INIT;
GCController* Slots[MaxControllers];

void Connect(GCController* Controller)
{
    if (!Controller.extendedGamepad) return;
    int Player = -1;
    os_unfair_lock_lock(&SlotsLock);
    bool bKnown = false;
    for (int Index = 0; Index < MaxControllers; ++Index) {
        bKnown |= Slots[Index] == Controller;
        if (!Slots[Index] && Player < 0) Player = Index;
    }
    if (!bKnown && Player >= 0) Slots[Player] = Controller;
    os_unfair_lock_unlock(&SlotsLock);
    if (bKnown || Player < 0) return;
    Controller.playerIndex = GCControllerPlayerIndex(Player);
    std::fprintf(stderr, "[LocalLobby] Controller %d connected: %s\n", Player + 1, Controller.vendorName.UTF8String ?: "unnamed");
}

void Disconnect(GCController* Controller)
{
    os_unfair_lock_lock(&SlotsLock);
    for (int Index = 0; Index < MaxControllers; ++Index)
        if (Slots[Index] == Controller) Slots[Index] = nil;
    os_unfair_lock_unlock(&SlotsLock);
    std::fprintf(stderr, "[LocalLobby] Controller disconnected: %s\n", Controller.vendorName.UTF8String ?: "unnamed");
}

void WatchControllers()
{
    NSNotificationCenter* Center = NSNotificationCenter.defaultCenter;
    [Center addObserverForName:GCControllerDidConnectNotification object:nil queue:NSOperationQueue.mainQueue
                    usingBlock:^(NSNotification* Notification) { Connect(Notification.object); }];
    [Center addObserverForName:GCControllerDidDisconnectNotification object:nil queue:NSOperationQueue.mainQueue
                    usingBlock:^(NSNotification* Notification) { Disconnect(Notification.object); }];
    for (GCController* Controller in GCController.controllers) Connect(Controller);
}

FInput Read(GCExtendedGamepad* Gamepad)
{
    FInput Input;
    bool* Buttons = Input.Buttons;
    Buttons[FaceButtonBottom] = Gamepad.buttonA.pressed;
    Buttons[FaceButtonRight] = Gamepad.buttonB.pressed;
    Buttons[FaceButtonLeft] = Gamepad.buttonX.pressed;
    Buttons[FaceButtonTop] = Gamepad.buttonY.pressed;
    Buttons[LeftShoulder] = Gamepad.leftShoulder.pressed;
    Buttons[RightShoulder] = Gamepad.rightShoulder.pressed;
    Buttons[SpecialRight] = Gamepad.buttonMenu.pressed;
    // View, Share or Create; a PlayStation touchpad also opens the map, as on a PlayStation.
    Buttons[SpecialLeft] = Gamepad.buttonOptions.pressed;
    if ([Gamepad isKindOfClass:GCDualSenseGamepad.class])
        Buttons[SpecialLeft] = Buttons[SpecialLeft] || ((GCDualSenseGamepad*)Gamepad).touchpadButton.pressed;
    else if ([Gamepad isKindOfClass:GCDualShockGamepad.class])
        Buttons[SpecialLeft] = Buttons[SpecialLeft] || ((GCDualShockGamepad*)Gamepad).touchpadButton.pressed;
    Buttons[LeftThumb] = Gamepad.leftThumbstickButton.pressed;
    Buttons[RightThumb] = Gamepad.rightThumbstickButton.pressed;
    Buttons[DPadUp] = Gamepad.dpad.up.pressed;
    Buttons[DPadDown] = Gamepad.dpad.down.pressed;
    Buttons[DPadLeft] = Gamepad.dpad.left.pressed;
    Buttons[DPadRight] = Gamepad.dpad.right.pressed;
    Input.Axes[LeftX] = Gamepad.leftThumbstick.xAxis.value;
    Input.Axes[LeftY] = Gamepad.leftThumbstick.yAxis.value;
    Input.Axes[RightX] = Gamepad.rightThumbstick.xAxis.value;
    Input.Axes[RightY] = Gamepad.rightThumbstick.yAxis.value;
    Input.Axes[LeftTrigger] = Gamepad.leftTrigger.value;
    Input.Axes[RightTrigger] = Gamepad.rightTrigger.value;
    return Input;
}

// Sends one controller's events to Slate under the engine's own key names.
struct FEngineSink {
    void* HID;
    void* Handler;
    int32_t ControllerId;
    void Analog(EAxis Axis, float Value)
    {
        const uint64_t Name = reinterpret_cast<const uint64_t*>(Base + AnalogNamesRVA)[Axis];
        Virtual<bool(*)(void*, uint64_t, int32_t, float)>(Handler, AnalogSlot)(Handler, Name, ControllerId, Value);
    }
    void Pressed(EButton Button, bool bRepeat)
    {
        Virtual<bool(*)(void*, uint64_t, int32_t, bool)>(Handler, PressedSlot)(Handler, Field<uint64_t>(HID, Button * 8), ControllerId, bRepeat);
    }
    void Released(EButton Button)
    {
        Virtual<bool(*)(void*, uint64_t, int32_t, bool)>(Handler, ReleasedSlot)(Handler, Field<uint64_t>(HID, Button * 8), ControllerId, false);
    }
};

struct FPad {
    GCController* Controller;
    FState State;
};
FPad Pads[MaxControllers]; // game thread only

void PollGameDeviceState(void* Application, float DeltaTime)
{
    OriginalPoll(Application, DeltaTime);
    void* HID = Field<void*>(Application, HIDInputOffset);
    void* Handler = HID ? Field<void*>(HID, HandlerOffset) : nullptr;
    if (!Handler) return;
    @autoreleasepool {
        GCController* Current[MaxControllers];
        os_unfair_lock_lock(&SlotsLock);
        for (int Index = 0; Index < MaxControllers; ++Index) Current[Index] = Slots[Index];
        os_unfair_lock_unlock(&SlotsLock);
        const double Now = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) * 1e-9;
        bool bAttached = false;
        for (int Index = 0; Index < MaxControllers; ++Index) {
            FPad& Pad = Pads[Index];
            FEngineSink Sink{HID, Handler, Index};
            if (Pad.Controller != Current[Index]) {
                Pad.State.Reset(Sink);
                Pad.Controller = Current[Index];
            }
            GCExtendedGamepad* Gamepad = Pad.Controller.extendedGamepad;
            if (!Gamepad) continue;
            bAttached = true;
            Pad.State.Update(Read(Gamepad), Now, Field<float>(HID, InitialRepeatOffset), Field<float>(HID, RepeatOffset), Sink);
        }
        for (int Index = 0; Index < MaxControllers; ++Index)
            bAttached |= Field<void*>(HID, EngineDeviceOffset + Index * EngineDeviceStride) != nullptr;
        Field<uint8_t>(HID, AttachedOffset) = bAttached;
    }
}

uint32_t HIDNumber(CFTypeRef Value)
{
    int32_t Number = 0;
    if (Value && CFGetTypeID(Value) == CFNumberGetTypeID())
        CFNumberGetValue(static_cast<CFNumberRef>(Value), kCFNumberSInt32Type, &Number);
    return static_cast<uint32_t>(Number);
}

bool HasKeyboardOrMouse(IOHIDDeviceRef Device)
{
    CFTypeRef Pairs = IOHIDDeviceGetProperty(Device, CFSTR(kIOHIDDeviceUsagePairsKey));
    if (!Pairs || CFGetTypeID(Pairs) != CFArrayGetTypeID()) return false;
    for (CFIndex Index = 0; Index < CFArrayGetCount(static_cast<CFArrayRef>(Pairs)); ++Index) {
        CFTypeRef Pair = CFArrayGetValueAtIndex(static_cast<CFArrayRef>(Pairs), Index);
        if (CFGetTypeID(Pair) != CFDictionaryGetTypeID()) continue;
        const uint32_t Page = HIDNumber(CFDictionaryGetValue(static_cast<CFDictionaryRef>(Pair), CFSTR(kIOHIDDeviceUsagePageKey)));
        const uint32_t Usage = HIDNumber(CFDictionaryGetValue(static_cast<CFDictionaryRef>(Pair), CFSTR(kIOHIDDeviceUsageKey)));
        if (Page == 1 && (Usage == 2 || Usage == 6 || Usage == 7)) return true; // mouse, keyboard, keypad
    }
    return false;
}

struct FMatchCallback {
    IOHIDDeviceCallback Callback;
    void* Context;
};

void EngineDeviceMatched(void* Context, IOReturn Result, void* Sender, IOHIDDeviceRef Device)
{
    if (!bControllers) return;
    NSString* Product = (__bridge NSString*)IOHIDDeviceGetProperty(Device, CFSTR(kIOHIDProductKey));
    const char* Name = [Product isKindOfClass:NSString.class] ? Product.UTF8String : "unnamed";
    if (!IsGameController(HIDNumber(IOHIDDeviceGetProperty(Device, CFSTR(kIOHIDPrimaryUsagePageKey))),
                          HIDNumber(IOHIDDeviceGetProperty(Device, CFSTR(kIOHIDPrimaryUsageKey))), HasKeyboardOrMouse(Device))) {
        std::fprintf(stderr, "[LocalLobby] Ignoring the controller collection of %s\n", Name);
        return;
    }
    // The bridge reads it; the engine would read its raw reports a second time.
    // (GameController also claims keyboards, hence the controller test first.)
    if (bBridge && [GCController supportsHIDDevice:Device]) return;
    std::fprintf(stderr, "[LocalLobby] Controller read by the engine's HID path: %s\n", Name);
    auto* Entry = static_cast<FMatchCallback*>(Context);
    Entry->Callback(Entry->Context, Result, Sender, Device);
}

bool CalledByGame(const void* ReturnAddress)
{
    const auto* Game = reinterpret_cast<const mach_header_64*>(_dyld_get_image_header(0));
    unsigned long Size = 0;
    const uint8_t* Text = getsegmentdata(Game, "__TEXT", &Size);
    return Text && reinterpret_cast<uintptr_t>(ReturnAddress) - reinterpret_cast<uintptr_t>(Text) < Size;
}

// Only the engine's HIDInputInterface goes through the filter; GameController and
// other frameworks keep their own device matching.
void RegisterDeviceMatching(IOHIDManagerRef Manager, IOHIDDeviceCallback Callback, void* Context)
{
    if (!Callback || !CalledByGame(__builtin_return_address(0))) {
        IOHIDManagerRegisterDeviceMatchingCallback(Manager, Callback, Context);
        return;
    }
    // Registrations live for the client process, just like its HID manager.
    IOHIDManagerRegisterDeviceMatchingCallback(Manager, EngineDeviceMatched, new FMatchCallback{Callback, Context});
}

__attribute__((used, section("__DATA,__interpose"))) const struct {
    const void* Replacement; const void* Original;
} DeviceMatchingInterpose = {
    reinterpret_cast<const void*>(RegisterDeviceMatching),
    reinterpret_cast<const void*>(IOHIDManagerRegisterDeviceMatchingCallback)
};

bool InstallBridge()
{
    if (!IsLegacyMacBuild()) return false;
    Base = reinterpret_cast<uintptr_t>(_dyld_get_image_header(0));
    auto** Entry = reinterpret_cast<void**>(Base + MacApplicationVTableRVA) + PollGameDeviceStateSlot;
    if (*Entry != reinterpret_cast<void*>(Base + PollGameDeviceStateRVA)) return false;
    const uintptr_t PageMask = uintptr_t(vm_page_size) - 1;
    if (mach_vm_protect(mach_task_self(), reinterpret_cast<uintptr_t>(Entry) & ~PageMask, vm_page_size, false,
                        VM_PROT_READ | VM_PROT_WRITE) != KERN_SUCCESS) return false;
    OriginalPoll = reinterpret_cast<decltype(OriginalPoll)>(*Entry);
    *Entry = reinterpret_cast<void*>(&PollGameDeviceState);
    return true;
}
}

__attribute__((constructor)) static void InstallControllers()
{
    bControllers = !std::getenv("FORT_LOBBY_DISABLE_GAMEPAD");
    if (!bControllers) {
        std::fprintf(stderr, "[LocalLobby] Keyboard/mouse mode: controllers disabled for this process\n");
        return;
    }
    bBridge = InstallBridge();
    if (!bBridge) {
        std::fprintf(stderr, "[LocalLobby] Unknown client build: controllers stay on the engine's HID path\n");
        return;
    }
    // GameController posts its connections on the main thread, once AppKit runs.
    dispatch_async(dispatch_get_main_queue(), ^{ WatchControllers(); });
    std::fprintf(stderr, "[LocalLobby] Game controllers read through GameController\n");
}

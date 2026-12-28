#pragma once

#include <cstdint>

// Game controller input as the 13.40 Mac client's HIDInputInterface sends it:
// its 24 buttons in the order of its Buttons array (FGamepadKeyNames copied by
// the constructor at RVA 0x4f2d3f7) and its six analog keys.
namespace FortMacController
{
enum EButton : int {
    FaceButtonBottom, FaceButtonRight, FaceButtonLeft, FaceButtonTop, LeftShoulder, RightShoulder,
    SpecialRight, SpecialLeft, LeftThumb, RightThumb, LeftTriggerThreshold, RightTriggerThreshold,
    DPadUp, DPadDown, DPadLeft, DPadRight,
    LeftStickUp, LeftStickDown, LeftStickLeft, LeftStickRight,
    RightStickUp, RightStickDown, RightStickLeft, RightStickRight,
    ButtonCount
};
enum EAxis : int { LeftX, LeftY, RightX, RightY, LeftTrigger, RightTrigger, AxisCount };

// One poll of a controller: its own buttons, sticks with up positive, triggers in
// [0, 1]. The trigger and stick entries of Buttons are derived from Axes.
struct FInput {
    bool Buttons[ButtonCount]{};
    float Axes[AxisCount]{};
};

constexpr float TriggerThreshold = 30.0f / 255.0f; // XInput's trigger threshold
constexpr float StickThreshold = 0.2f;             // the engine's HID stick directions

// Whether the engine's own HID path may read a device it matched. It asks IOKit
// for joysticks, gamepads and multi-axis controllers, which also matches any
// device with such a secondary collection: the Keychron HE keyboards expose their
// analog keys as a joystick, and their idle axes kept switching the game to
// controller mode. Only a device that is first of all a joystick or a gamepad
// counts, never one that is also a keyboard or a mouse.
inline bool IsGameController(uint32_t PrimaryPage, uint32_t PrimaryUsage, bool bAlsoKeyboardOrMouse)
{
    return PrimaryPage == 1 && (PrimaryUsage == 4 || PrimaryUsage == 5) && !bAlsoKeyboardOrMouse;
}

// Turns successive polls into the engine's messages, as SendControllerEvents
// does: analog keys when they change; buttons pressed, repeated while held,
// released.
struct FState
{
    bool Pressed[ButtonCount]{};
    double NextRepeat[ButtonCount]{};
    float Axes[AxisCount]{};

    template<class FSink> void Update(const FInput& Input, double Now, double InitialDelay, double RepeatDelay, FSink& Sink)
    {
        for (int Axis = 0; Axis < AxisCount; ++Axis)
            if (Input.Axes[Axis] != Axes[Axis]) Sink.Analog(EAxis(Axis), Axes[Axis] = Input.Axes[Axis]);
        bool Down[ButtonCount];
        for (int Button = 0; Button < ButtonCount; ++Button) Down[Button] = Input.Buttons[Button];
        Down[LeftTriggerThreshold] = Input.Axes[LeftTrigger] > TriggerThreshold;
        Down[RightTriggerThreshold] = Input.Axes[RightTrigger] > TriggerThreshold;
        Down[LeftStickUp] = Input.Axes[LeftY] > StickThreshold;
        Down[LeftStickDown] = Input.Axes[LeftY] < -StickThreshold;
        Down[LeftStickLeft] = Input.Axes[LeftX] < -StickThreshold;
        Down[LeftStickRight] = Input.Axes[LeftX] > StickThreshold;
        Down[RightStickUp] = Input.Axes[RightY] > StickThreshold;
        Down[RightStickDown] = Input.Axes[RightY] < -StickThreshold;
        Down[RightStickLeft] = Input.Axes[RightX] < -StickThreshold;
        Down[RightStickRight] = Input.Axes[RightX] > StickThreshold;
        for (int Button = 0; Button < ButtonCount; ++Button) {
            if (Down[Button] != Pressed[Button]) {
                Pressed[Button] = Down[Button];
                if (Down[Button]) {
                    Sink.Pressed(EButton(Button), false);
                    NextRepeat[Button] = Now + InitialDelay;
                } else {
                    Sink.Released(EButton(Button));
                }
            } else if (Down[Button] && Now >= NextRepeat[Button]) {
                Sink.Pressed(EButton(Button), true);
                NextRepeat[Button] = Now + RepeatDelay;
            }
        }
    }

    // Releases what is held and recenters the sticks of a controller that left.
    template<class FSink> void Reset(FSink& Sink) { Update(FInput{}, 0.0, 0.0, 0.0, Sink); }
};
}

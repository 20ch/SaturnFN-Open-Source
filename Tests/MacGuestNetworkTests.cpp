#include "../Tools/Match/MacGuestNetwork.h"
#include "../Tools/Match/MacShaderRecord.h"
#include <cassert>
#include <cmath>
#include <cstdio>
#include <iterator>

using namespace FortMacGuestNetwork;

static void TestLateGameLobbyReturn()
{
    int FirstWorld = 0, NextWorld = 0, Player = 0, Replacement = 0;
    FState Guest;
    const auto Sample = [&](const void* Controller, bool Leaving, float Delta = 0.25f) {
        return Guest.ShouldCheckLobbyReturn(Delta) && Guest.LobbyReturn.Check(Controller, Leaving);
    };

    Guest.Tick(&FirstWorld, true, -1);
    assert(!Guest.ShouldCheckLobbyReturn(2));
    Guest.Tick(&FirstWorld, true, 1);
    // A controller already disconnecting at load must never trigger a return.
    for (int i = 0; i < 8; ++i) assert(!Sample(&Player, true));
    assert(!Sample(&Player, false));
    // A slow loading frame cannot count as a whole second of confirmed departure.
    assert(!Sample(&Player, true, 2));
    assert(!Sample(&Player, false));
    for (int i = 0; i < 4; ++i) assert(!Sample(&Player, true));
    assert(!Sample(nullptr, false)); // connection lost
    for (int i = 0; i < 6; ++i) assert(!Sample(&Player, true));
    assert(!Sample(&Player, false));
    for (int i = 0; i < 4; ++i) assert(!Sample(&Player, true));
    for (int i = 0; i < 6; ++i) assert(!Sample(&Replacement, true));

    // An ordinary return, including from spectator mode, needs only the controller.
    assert(!Sample(&Replacement, false));
    for (int i = 0; i < 4; ++i) assert(!Sample(&Replacement, true));
    assert(!Sample(&Replacement, true, 0.125f));
    assert(Sample(&Replacement, true, 0.125f));
    assert(!Guest.ShouldCheckLobbyReturn(10));

    // The next match can also return, even when the GC interval was already set.
    Guest.Tick(&NextWorld, true, -1);
    assert(!Guest.ShouldCheckLobbyReturn(2));
    Guest.Tick(&NextWorld, true, 1);
    assert(!Sample(&Player, false));
    for (int i = 0; i < 4; ++i) assert(!Sample(&Player, true));
    assert(Sample(&Player, true));
    Guest.Tick(nullptr, false, -1);
    assert(!Guest.ShouldCheckLobbyReturn(2));
    Guest.Tick(&FirstWorld, true, 0);
    assert(!Guest.ShouldCheckLobbyReturn(2));
    Guest.Tick(&NextWorld, false, 1);
    assert(!Guest.ShouldCheckLobbyReturn(2));
}

int main()
{
    TestLateGameLobbyReturn();
    // The observer's cadence (FortMoveCadence.h GuestSettings): 60 moves a second, 45 in a full match.
    static_assert(std::size(MoveCadence) == 3);
    assert(std::fabs(MoveCadence[0].Seconds - 1.0f / 60.0f) < 1e-6f && std::u16string(MoveCadence[0].Property) == u"ClientNetSendMoveDeltaTime");
    assert(std::fabs(MoveCadence[1].Seconds - 1.0f / 45.0f) < 1e-6f && std::u16string(MoveCadence[1].Property) == u"ClientNetSendMoveDeltaTimeThrottled");
    assert(std::fabs(MoveCadence[2].Seconds - 1.0f / 60.0f) < 1e-6f && std::u16string(MoveCadence[2].Property) == u"ClientNetSendMoveDeltaTimeStationary");

    // The launch interval: Performance mode's own, else Fortnite's.
    assert(RestoredSeconds(nullptr) == u"61.1");
    assert(RestoredSeconds("") == u"61.1");
    assert(RestoredSeconds("sg.ShadowQuality=0\ngc.TimeBetweenPurgingPendingKillObjects=180\nr.VSync=0") == u"180");
    assert(RestoredSeconds("gc.TimeBetweenPurgingPendingKillObjects=180\r\n") == u"180");
    assert(RestoredSeconds("gc.TimeBetweenPurgingPendingKillObjects=-1") == u"61.1");
    assert(RestoredSeconds("gc.TimeBetweenPurgingPendingKillObjects=1;quit") == u"61.1");
    assert(RestoredSeconds("xgc.TimeBetweenPurgingPendingKillObjects=5") == u"61.1");

    int A = 0, B = 0, C = 0, D = 0;
    FState State;
    // The front end: nothing to do.
    FDecision Decision = State.Tick(&A, false, -1);
    assert(!Decision.bApplyCadence && Decision.GarbageCollection == EGarbageCollection::Keep);
    // A LateGame on a match server: the cadence at once, the interval once its playlist has replicated, each only once.
    Decision = State.Tick(&B, true, -1);
    assert(Decision.bApplyCadence && Decision.GarbageCollection == EGarbageCollection::Keep);
    Decision = State.Tick(&B, true, -1);
    assert(!Decision.bApplyCadence && Decision.GarbageCollection == EGarbageCollection::Keep);
    Decision = State.Tick(&B, true, 1);
    assert(!Decision.bApplyCadence && Decision.GarbageCollection == EGarbageCollection::LateGame);
    Decision = State.Tick(&B, true, 1);
    assert(Decision.GarbageCollection == EGarbageCollection::Keep);
    // Back in the front end: the launch interval comes back.
    Decision = State.Tick(&C, false, -1);
    assert(!Decision.bApplyCadence && Decision.GarbageCollection == EGarbageCollection::Restore);
    Decision = State.Tick(&C, false, -1);
    assert(Decision.GarbageCollection == EGarbageCollection::Keep);
    // A guest of another Mac outside LateGame keeps Fortnite's interval; hosting changes nothing here (the host sets its own).
    Decision = State.Tick(&D, true, 0);
    assert(Decision.bApplyCadence && Decision.GarbageCollection == EGarbageCollection::Keep);
    Decision = State.Tick(&A, false, 0);
    assert(!Decision.bApplyCadence && Decision.GarbageCollection == EGarbageCollection::Keep);
    // A LateGame straight after another one (a new world) keeps the long interval without setting it twice.
    State.Tick(&B, true, 1);
    Decision = State.Tick(&D, true, 1);
    assert(Decision.bApplyCadence && Decision.GarbageCollection == EGarbageCollection::Keep);
    // No world while travelling: nothing, then the next world is judged afresh.
    Decision = State.Tick(nullptr, false, -1);
    assert(!Decision.bApplyCadence && Decision.GarbageCollection == EGarbageCollection::Keep);
    Decision = State.Tick(&C, false, -1);
    assert(Decision.GarbageCollection == EGarbageCollection::Restore);

    // New shaders are written once, in the menu after a match, never during one nor before any.
    using FortMacShaderRecord::EAction;
    FortMacShaderRecord::FState Record;
    assert(Record.Tick(&A, false, 1.0f) == EAction::None);
    assert(Record.Tick(&B, true, 0.1f) == EAction::None && Record.Tick(&B, true, 0.1f) == EAction::None);
    assert(Record.Tick(nullptr, false, 0.1f) == EAction::None);
    assert(Record.Tick(&A, false, 0.1f) == EAction::Save);
    assert(Record.Tick(&A, false, 1.0f) == EAction::None);
    assert(Record.Tick(&A, false, 1.5f) == EAction::Stop);
    assert(Record.Tick(&A, false, 9.0f) == EAction::None);
    // Straight into another match while saving: it stops at once.
    Record.Tick(&B, true, 0.1f);
    assert(Record.Tick(&A, false, 0.1f) == EAction::Save);
    assert(Record.Tick(&B, true, 0.1f) == EAction::Stop && Record.Tick(&B, true, 0.1f) == EAction::None);
    assert(Record.Tick(&A, false, 0.1f) == EAction::Save);

    std::puts("MacGuestNetworkTests passed");
    return 0;
}

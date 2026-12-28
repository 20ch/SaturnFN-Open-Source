#include "../Tools/Match/MacDuoPanel.h"
#include "../Source/FortniteGame/Public/Player/FortSpectating.h"

#include "../Tools/Match/MacSpectatorControls.h"
#include "../Tools/Match/MacFreecam.h"
#include "../Tools/Match/MacKillFx.h"
#include <cmath>
#include <cassert>
#include <cstdio>
#include <cstring>

struct FRosterMemory
{
    // FFastArraySerializerItem and padding followed by the player state.
    uint64 Entries[3][3] = {{1, 0, 111}, {2, 0, 222}, {3, 0, 333}};
    bool ReadRaw(FRemoteAddress Address, void* Out, size_t Size) const
    {
        if (Address != 0x100000 || Size > sizeof(Entries)) return false;
        std::memcpy(Out, Entries, Size);
        return true;
    }
};

int main()
{
    using namespace SaturnSpectator;
    int Panel, Self, Mate;
    SaturnDuo::Display Duo{&Panel, {&Self, 3, 3, 0}, {}};
    assert(Duo.NeedsRefresh({}) && !Duo.NeedsRefresh(Duo));
    assert(!Duo.Self.Matches(Duo.Self));
    assert(!Duo.Self.Matches({&Mate, 4, 3, 20}));
    assert(!Duo.Self.Matches({&Mate, 3, 4, 20}));
    auto Initial = Duo;
    Duo.Mate = {&Mate, 3, 3, 20};
    assert(Duo.Self.Matches(Duo.Mate) && Duo.NeedsRefresh(Initial));
    Initial = Duo;
    Duo.Self.Level = 137;
    assert(Duo.NeedsRefresh(Initial) && !Duo.NeedsRefresh(Duo));
    assert(CanChoose(2, true, false));
    assert(!CanChoose(0, true, false)); // Duo teammate still playing
    assert(!CanChoose(1, true, false));
    assert(!CanChoose(4, true, true));
    assert(!CanChoose(4, false, false));
    const std::vector<int> Alive{12, 17, 33};
    assert(Cycle(Alive, 12, -1) == 33 && Cycle(Alive, 33, 1) == 12);
    assert(Cycle(Alive, 17, 1) == 33 && Cycle(Alive, 17, -1) == 12);
    assert(Cycle(Alive, 999, 1) == 12 && Cycle(Alive, 999, -1) == 33);
    assert(!Cycle(Alive, 12, 0) && !Cycle({12}, 12, 1) && !Cycle({}, 0, -1));

    // 50 spectators, 50 survivors: read each survivor once, even on a roster change.
    int Reads = 0, Finishers = 0;
    const auto Scan = [&](auto Add) {
        for (int Team = 1; Team <= 50; ++Team) { ++Reads; Add(Team, Team * 10); }
    };
    TFortSpectatorTargets<int> Targets;
    for (int Team = 51; Team <= 100; ++Team)
        assert(Targets.Select(Team, Scan, [&] { ++Finishers; return Team == 51 ? 80 : 0; }) == (Team == 51 ? 80 : 10));
    assert(Reads == 50 && Finishers == 50);
    assert(Targets.Select(3, Scan, [&] { ++Finishers; return 80; }) == 30);
    assert(Reads == 50 && Finishers == 50);
    // Keep a native choice across refreshes, but fall back when it disappears.
    const auto Killer = [] { return 80; };
    assert(Targets.Select(51, Scan, Killer, 20) == 20);
    assert(Targets.Select(51, Scan, Killer, 999) == 80);
    assert(Reads == 50);
    TFortSpectatorTargets<int> Squad;
    const auto SquadScan = [](auto Add) { Add(1, 11); Add(1, 12); Add(2, 80); };
    assert(Squad.Select(1, SquadScan, Killer, 12) == 12);
    assert(Squad.Select(1, SquadScan, Killer, 80) == 11);
    assert(Squad.Select(1, SquadScan, Killer, 13) == 11);
    TFortSpectatorTargets<int> NextRefresh;
    int Scans = 0;
    for (int Team : {3, 51})
        assert(NextRefresh.Select(Team, [&](auto) { ++Scans; }, [] { return 0; }) == 0);
    assert(Scans == 1);

    // The host's StateName stays Playing after a guest's reliable ClientGotoState.
    // A prepared guest must count as successful; the local player still needs
    // its actual state transition, and failed preparation must remain retryable.
    assert(DidEnterSpectating(true, true, false));
    assert(DidEnterSpectating(false, true, true));
    assert(!DidEnterSpectating(false, true, false));
    assert(!DidEnterSpectating(true, false, true));

    // A matching SpectatingTarget alone left the guest with the pawn's 1 HP fallback.
    // Other spectators and unoccupied capacity must never count as this guest.
    using FortSpectating::ContainsViewer;
    FRosterMemory Roster;
    struct FArray { FRemoteAddress Data; int32 ArrayNum, ArrayMax; };
    FArray List{0x100000, 2, 3};
    assert(!ContainsViewer(Roster, List, 333));
    assert(!ContainsViewer(Roster, List, 2));
    ++List.ArrayNum;
    assert(ContainsViewer(Roster, List, 333));
    assert(ContainsViewer(Roster, List, 111));
    Roster.Entries[2][2] = 0;
    assert(!ContainsViewer(Roster, List, 333));
    assert(!ContainsViewer(Roster, List, 0));
    assert(!ContainsViewer(Roster, FArray{0x100000, 3, 2}, 111));
    assert(!ContainsViewer(Roster, FArray{0x100000, 129, 129}, 111));
    assert(!ContainsViewer(Roster, FArray{0x123456, 2, 3}, 111));

    FFortSpectatorRefresh Guest;
    int Checks = 0, RPCs = 0;
    for (uint64 Now = 0; Now < 10000; Now += 100)
    {
        if (!Guest.IsDue(Now, 1)) continue;
        ++Checks;
        if (Guest.NeedsApply(123, true, false)) ++RPCs;
        Guest.Record(Now, 1, 123, DidEnterSpectating(true, true, false));
    }
    assert(Checks == 10 && RPCs == 1);
    assert(!Guest.NeedsApply(321, true, false, true));
    assert(FFortSpectatorRefresh{}.NeedsApply(321, true, false, true));
    assert(!Guest.IsDue(9900, 1));
    // An elimination or disconnect triggers an immediate target refresh,
    // including when the new target is free spectating (no live pawn).
    assert(Guest.IsDue(9900, 2));
    assert(Guest.NeedsApply(456, true, false));
    Guest.Record(9900, 2, 456, true);
    assert(!Guest.NeedsApply(456, true, false));
    assert(Guest.NeedsApply(0, true, false));
    Guest.Record(10000, 3, 0, true);
    assert(!Guest.NeedsApply(0, true, false));
    // A new player at a recycled controller address gets a fresh policy.
    FFortSpectatorRefresh Reconnected;
    assert(Reconnected.IsDue(10000, 3) && Reconnected.NeedsApply(0, true, false));

    FFortSpectatorRefresh Failed;
    int Attempts = 0, Warnings = 0;
    for (uint64 Now = 0; Now < 20000; Now += 100)
    {
        if (!Failed.IsDue(Now, 1)) continue;
        assert(Failed.NeedsApply(123, true, false));
        ++Attempts;
        Failed.Record(Now, 1, 123, false);
        Warnings += Failed.ShouldWarn(Now);
    }
    assert(Attempts == 20 && Warnings == 2);

    FFortSpectatorRefresh Local;
    Local.Record(0, 1, 123, true);
    assert(!Local.NeedsApply(123, false, true));
    assert(Local.NeedsApply(123, false, false));
    {
        using namespace SaturnFreecam;
        const char* Atomic = "c4c1705e187a0dd9bf6196b39189d5a9";
        const char* Rizin = "179ab34b8db378991109fb303cb4cdd2";
        const char* Outputz = "402a7ce1827c92050503e9f8f49fd683";
        assert(Allowed(Outputz, ExpiresAtUnix - 1));
        assert(!Allowed(Outputz, ExpiresAtUnix));
        assert(!Allowed(Outputz, ExpiresAtUnix + 1));
        assert(Allowed(Atomic, ExpiresAtUnix - 1) && Allowed(Rizin, ExpiresAtUnix - 1));
        assert(!Allowed(Atomic, ExpiresAtUnix) && !Allowed(Rizin, ExpiresAtUnix + 3600));
        assert(ExpiresAtUnix == 1797699600); // 2026-12-19 18:00 Europe/Zurich
        assert(!Allowed("00000000000000000000000000000000", 0) && !Allowed(nullptr, 0) && !Allowed("c4c1705e", 0));
        const Rot Up = Look({80, 350, 5}, 20, 20);
        assert(Up.Pitch == 89.f && Up.Roll == 0 && std::fabs(Up.Yaw - 40.f) < 0.01f);
        assert(Look({-80, 10, 0}, -20, -20).Pitch == -89.f && std::fabs(Look({0, 10, 0}, -20, 0).Yaw - 320.f) < 0.01f);
        Input Fwd; Fwd.Forward = 1;
        const Vec A = Move({}, {0, 90, 0}, Fwd, 0.2f);
        assert(std::fabs(A.X) < 0.01f && std::fabs(A.Y - 240.f) < 0.01f && A.Z == 0);
        Input Side; Side.Right = 1; Side.Up = -1; Side.Fast = true;
        const Vec B = Move({}, {0, 0, 0}, Side, 0.1f);
        assert(std::fabs(B.Y - 360.f) < 0.01f && std::fabs(B.Z + 360.f) < 0.01f);
        Input Still; assert(Move({1, 2, 3}, {}, Still, 99.f).X == 1); // stalls do not teleport
    }
    {
        using namespace SaturnKillFx;
        assert(IsStar("c4c1705e187a0dd9bf6196b39189d5a9") == Enabled && !IsStar("179ab34b8db378991109fb303cb4cdd2") && !IsStar(nullptr));
        assert(NewKills(-1, 3) == 0 && NewKills(2, 2) == 0 && NewKills(4, 0) == 0); // join, no change, new round
        assert(NewKills(0, 1) == 1 && NewKills(1, 3) == 2);
        // Every shot fires exactly once across uneven frames, and the show ends in time.
        int Fired[ShowSize] = {};
        float Before = -1;
        for (float Now = 0; Now <= ShowSeconds + 0.05f; Before = Now, Now += (Now < 1 ? 0.016f : 0.2f))
            for (int i = 0; i < ShowSize; ++i) Fired[i] += Due(Show[i], Before, Now);
        for (int i = 0; i < ShowSize; ++i) assert(Fired[i] == 1 && Show[i].Delay < ShowSeconds);
        const Vec P = Where({0, Kind::Burst, 1000, 90, 2000, 1, false}, {100, 200, 300});
        assert(std::fabs(P.X - 100) < 0.1f && std::fabs(P.Y - 1200) < 0.1f && P.Z == 2300);
    }
    std::puts("Mac spectator transition and refresh tests passed");
}

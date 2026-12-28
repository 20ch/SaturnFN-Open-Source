#include "FortniteGame/Public/Gameplay/FortAntiCheat.h"
#include "FortniteGame/Public/AI/FortAIWorldQuery.h"
#include "FortniteGame/Public/Gameplay/FortSessionAdmission.h"
#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"

namespace
{
    using namespace FortAntiCheat;

    // Pawn samples: the engine's ground speed varies frame to frame; 10 a second keeps a speed window's average stable.
    // Aim samples: the server's copy of a client's view changes with each of its moves, a few tens a second.
    constexpr uint64 AimSampleMilliseconds = 16;
    constexpr uint64 ReportRepeatMilliseconds = 5000;
    constexpr uint64 ReplicationFreshMilliseconds = 500;
    constexpr float DedicatedPositionToleranceCm = 20.0f;
    // A pawn called airborne with ground this close under its feet can be stuck on a roof edge.
    constexpr float StuckGroundCentimeters = 400.0f;
    constexpr float ChestHeight = 20.0f, HeadHeight = 65.0f;

    // Where the pawn is: its root component's location (the world location of an unattached capsule), a memory read.
    bool ReadLocation(const FObjectHandle& Pawn, FVector& Location)
    {
        const auto Root = Pawn ? Pawn.GetObjectProperty("RootComponent") : FObjectHandle();
        if (!Root) return false;
        Location = Root.GetProperty<FVector>("RelativeLocation");
        return FortAI::IsFinite(Location);
    }

    bool IsAlive(const FObjectHandle& Pawn, bool bObserver = false)
    {
        // Avoid fallback health getters for replicated pawns; the replicated dying flag is available on guests.
        return Pawn && !Pawn.GetBoolProperty("bIsDying") && (bObserver || AFortPlayerPawnAthena(Pawn).GetHealth() > 0.0f);
    }

    FObjectHandle State(const FAntiCheatPawn& Entry)
    {
        return Entry.PlayerState ? Entry.PlayerState : Entry.Controller ? Entry.Controller.GetObjectProperty("PlayerState")
            : Entry.Pawn.GetObjectProperty("PlayerState");
    }

    bool IsInVehicle(const FObjectHandle& Pawn)
    {
        // Native seats do not always attach the capsule. VehicleStateLocal backs GetVehicleActor on this build;
        // VehicleState is its replicated counterpart on simulated proxies. Validate the actor rather than a stale flag.
        for (const auto* Name : {"VehicleStateLocal", "VehicleState"})
        {
            const auto Address = Pawn.GetPropertyAddress(Name);
            const auto Vehicle = Address ? Pawn.GetRuntime().MakeHandle(Pawn.GetRuntime().GetMemory().ReadPointer(Address)) : FObjectHandle();
            if (Vehicle && Vehicle.IsA("FortAthenaVehicle")) return true;
        }
        return false;
    }

    std::string Name(const FAntiCheatPawn& Entry)
    {
        const auto PlayerState = State(Entry);
        return PlayerState ? PlayerState.GetName() : Entry.Pawn.GetName();
    }
}

void FFortAntiCheat::Reset()
{
    Players.clear();
    Reports.clear();
    HardenedWorld = InvalidRemoteAddress;
}

void FFortAntiCheat::HardenMovement(const UWorld& World, bool bDedicatedServer)
{
    const auto Object = World.GetObject();
    if (!Engine || !Object || Object.GetAddress() == HardenedWorld) return;
    HardenedWorld = Object.GetAddress();
    // CharacterMovement reads most of these from the class default object, the world's copy from its own instance: set both.
    const auto& Runtime = Engine->GetUnrealRuntime();
    for (const auto& Manager : {Runtime.GetClassDefaultObject("GameNetworkManager"), Object.GetObjectProperty("NetworkManager")})
    {
        if (!Manager || !Manager.HasProperty("bMovementTimeDiscrepancyDetection")) continue;
        UE_LOG_DISPLAY("AntiCheat", Manager.GetName() + " before: ClientAuthorativePosition=" + std::to_string(Manager.GetBoolProperty("ClientAuthorativePosition")) +
            " TimeDiscrepancyDetection=" + std::to_string(Manager.GetBoolProperty("bMovementTimeDiscrepancyDetection")) +
            " Resolution=" + std::to_string(Manager.GetBoolProperty("bMovementTimeDiscrepancyResolution")) +
            " MaxTimeMargin=" + std::to_string(Manager.GetProperty<float>("MovementTimeDiscrepancyMaxTimeMargin")) +
            " MAXPOSITIONERRORSQUARED=" + std::to_string(Manager.GetProperty<float>("MAXPOSITIONERRORSQUARED")));
        // A dedicated server can accept the client's position only when Unreal's error check passes. The shipped
        // squared tolerance of 3 cm² makes even a small discrepancy send a correction under Darling.
        Manager.SetBoolProperty("ClientAuthorativePosition", bDedicatedServer);
        Manager.SetBoolProperty("bMovementTimeDiscrepancyDetection", true);
        Manager.SetBoolProperty("bMovementTimeDiscrepancyResolution", true);
        // A Linux match server can stall for a frame or two; forced corrections then snap every player back (rollbacks).
        // There, the clock check still resolves a speed-up by slowing the client's moves, with a second of margin, and the
        // host's own movement checks (fly, speed, teleport) stay on.
        Manager.SetBoolProperty("bMovementTimeDiscrepancyForceCorrectionsDuringResolution", !bDedicatedServer);
        if (bDedicatedServer)
        {
            Manager.SetProperty<float>("MovementTimeDiscrepancyMaxTimeMargin", 1.0f);
            Manager.SetProperty<float>("MAXPOSITIONERRORSQUARED", DedicatedPositionToleranceCm * DedicatedPositionToleranceCm);
            UE_LOG_DISPLAY("AntiCheat", Manager.GetName() + " dedicated MAXPOSITIONERRORSQUARED=" +
                std::to_string(Manager.GetProperty<float>("MAXPOSITIONERRORSQUARED")));
        }
    }
}

std::vector<FAntiCheatReport> FFortAntiCheat::TakeReports()
{
    std::vector<FAntiCheatReport> Taken;
    Taken.swap(Reports);
    return Taken;
}

bool FFortAntiCheat::ReadMovement(const FObjectHandle& Pawn, uint64 Now, FMovementSample& Sample, FWatchedPlayer& Player,
    bool bAlive, bool bObserver) const
{
    const auto Root = Pawn.GetObjectProperty("RootComponent");
    const auto Movement = Pawn.GetObjectProperty("CharacterMovement");
    if (!Root || !Movement) return false;
    Sample.TimeMs = Now;
    Sample.Mode = Movement.GetProperty<uint8>("MovementMode");
    Sample.MaxWalkSpeed = Movement.GetProperty<float>("MaxWalkSpeed");
    Sample.GravityScale = Movement.GetProperty<float>("GravityScale", 1.0f);
    if (bObserver)
    {
        // Server transform timestamps are reflected on supported engine builds. Without an advancing timestamp a
        // stationary proxy might simply have stopped receiving updates; it cannot corroborate a fly conviction.
        bool bReadTime = false;
        float ReplicatedTime = 0.0f;
        for (const auto& Object : {Pawn, Movement})
        {
            const auto Field = Object.FindProperty("ReplicatedServerLastTransformUpdateTimeStamp");
            if (Field.IsValid() && Field.ElementSize == sizeof(float) &&
                Object.ReadPropertyRaw("ReplicatedServerLastTransformUpdateTimeStamp", &ReplicatedTime, sizeof(ReplicatedTime)) &&
                std::isfinite(ReplicatedTime) && ReplicatedTime >= 0.0f)
            {
                bReadTime = true;
                break;
            }
        }
        if (bReadTime)
        {
            if (Player.bHasReplicationTime && ReplicatedTime > Player.LastReplicatedTransformTime)
                Player.LastReplicationAdvance = Now;
            else if (Player.bHasReplicationTime && ReplicatedTime < Player.LastReplicatedTransformTime)
                Player.LastReplicationAdvance = 0;
            Player.LastReplicatedTransformTime = ReplicatedTime;
        }
        else Player.LastReplicationAdvance = 0;
        Player.bHasReplicationTime = bReadTime;
        Sample.bReplicationFresh = bReadTime && Player.LastReplicationAdvance != 0 &&
            Now >= Player.LastReplicationAdvance && Now - Player.LastReplicationAdvance <= ReplicationFreshMilliseconds;
    }
    // A vehicle seat, the bus, a carrying teammate or a zipline moves the pawn; skydiving, gliding and water have their own physics.
    Sample.bExempt = static_cast<bool>(Root.GetObjectProperty("AttachParent")) || IsInVehicle(Pawn) || Pawn.GetBoolProperty("bIsSkydiving") ||
        Pawn.GetBoolProperty("bIsParachuteOpen") || Pawn.GetBoolProperty("bIsZiplining") || Pawn.GetBoolProperty("bIsInWaterVolume") ||
        !bAlive;
    if (!bObserver && !Player.bAuthorityLogged && (Movement.GetBoolProperty("bServerAcceptClientAuthoritativePosition") ||
        Movement.GetBoolProperty("bIgnoreClientMovementErrorChecksAndCorrection")))
    {
        Player.bAuthorityLogged = true;
        UE_LOG_WARNING("AntiCheat", Pawn.GetName() + ": this server accepts its client's positions (CharacterMovement client authority flags set)");
    }
    return std::isfinite(Sample.MaxWalkSpeed) && std::isfinite(Sample.GravityScale);
}

void FFortAntiCheat::Tick(const std::vector<FAntiCheatPawn>& Pawns, bool bActive, bool bObserver)
{
    if (!Engine) return;
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();

    struct FPawnSample { FVector Location; bool bHasLocation = false; bool bAlive = false; };
    const auto SamplePawn = [bObserver](const FObjectHandle& Pawn) {
        FPawnSample Result;
        Result.bHasLocation = ReadLocation(Pawn, Result.Location);
        Result.bAlive = Result.bHasLocation && IsAlive(Pawn, bObserver);
        return Result;
    };
    // Reuse one location and health read across movement, aim and all opponents' targets in the same host tick.
    std::vector<FPawnSample> Samples;
    if (bActive && !bObserver)
    {
        Samples.reserve(Pawns.size());
        for (const auto& Entry : Pawns)
            Samples.push_back(SamplePawn(Entry.Pawn));
    }

    std::set<FRemoteAddress> Seen;
    for (size_t Index = 0; Index < Pawns.size(); ++Index)
    {
        const auto& Entry = Pawns[Index];
        if (!Entry.bHuman || !Entry.Pawn || (!bObserver && !Entry.Controller)) continue;
        const auto PlayerState = State(Entry);
        const auto Key = PlayerState ? PlayerState.GetAddress() : Entry.Pawn.GetAddress();
        Seen.insert(Key);
        auto& Player = Players[Key];
        if (Player.Pawn != Entry.Pawn.GetAddress())
        {
            // A new pawn (bus jump, reboot): it starts where the game put it.
            Player.Pawn = Entry.Pawn.GetAddress();
            Player.Movement.Reset(Now);
            Player.Aim = FAimMonitor();
            Player.bHasReplicationTime = false;
            Player.LastReplicatedTransformTime = 0.0f;
            Player.LastReplicationAdvance = 0;
        }
        if (!bActive) { Player.Movement.Reset(Now); continue; }
        if (!Player.bAccountRead)
        {
            // Reports name a replicated account; the VPS resolves the reporter from its authenticated session.
            Player.AccountId = AFortPlayerStateAthena(PlayerState).GetAccountId();
            Player.bAccountRead = !Player.AccountId.empty();
            if (Player.bAccountRead) UE_LOG_DISPLAY("AntiCheat", "Watching " + Name(Entry));
        }

        if (Now - Player.LastMovementSample >= MovementSampleInterval)
        {
            Player.LastMovementSample = Now;
            FMovementSample Sample;
            const auto PawnState = bObserver ? SamplePawn(Entry.Pawn) : Samples[Index];
            Sample.Location = PawnState.Location;
            if (PawnState.bHasLocation && ReadMovement(Entry.Pawn, Now, Sample, Player, PawnState.bAlive, bObserver))
                for (const auto& Finding : Player.Movement.Add(Sample)) Handle(Entry, Player, Finding, Now);
            else Player.Movement.Reset(Now);
        }

        // Other players' controllers/control rotations are not replicated to a guest; do not invent aim samples.
        if (bObserver || !Entry.Controller || Now - Player.LastAimSample < AimSampleMilliseconds) continue;
        Player.LastAimSample = Now;
        FAimSample Aim;
        if (!Samples[Index].bAlive) continue;
        Aim.TimeMs = Now;
        Aim.Eye = Samples[Index].Location;
        Aim.Eye.Z += Entry.Pawn.GetProperty<float>("BaseEyeHeight", 64.0f);
        Aim.Aim = Entry.Controller.GetProperty<FRotator>("ControlRotation");
        for (size_t TargetIndex = 0; TargetIndex < Pawns.size(); ++TargetIndex)
        {
            const auto& Target = Pawns[TargetIndex];
            if (!Samples[TargetIndex].bAlive || Target.Pawn == Entry.Pawn ||
                (Entry.TeamIndex != InvalidIndex && Target.TeamIndex == Entry.TeamIndex)) continue;
            for (const float Height : {ChestHeight, HeadHeight})
                Aim.Targets.push_back({Target.Pawn.GetAddress(), Samples[TargetIndex].Location + FVector(0, 0, Height)});
        }
        const auto Visible = [&](const FAimTarget& Target) {
            const auto Hit = FortAI::Trace(Entry.Pawn, Aim.Eye, Target.Point);
            return Hit.bValid && (!Hit.bBlocking || Hit.Actor.GetAddress() == Target.Id);
        };
        for (const auto& Finding : Player.Aim.Add(Aim, Visible)) Handle(Entry, Player, Finding, Now);
    }
    for (auto It = Players.begin(); It != Players.end();)
        It = !Seen.contains(It->first) ? Players.erase(It) : std::next(It);
}

void FFortAntiCheat::Handle(const FAntiCheatPawn& Entry, FWatchedPlayer& Player, const FFinding& Original, uint64 Now)
{
    FFinding Finding = Original;
    if (Finding.Check == ECheck::Fly)
    {
        // A falling mode alone cannot distinguish flying from a pawn stuck on a prop. Both the host and a peer
        // must confirm empty space below with a read-only query; an unavailable trace cannot support an accusation.
        FVector Location;
        if (!ReadLocation(Entry.Pawn, Location)) return;
        const auto Below = FortAI::Trace(Entry.Pawn, Location, Location - FVector(0, 0, StuckGroundCentimeters));
        if (!Below.bValid || Below.bBlocking) return;
    }
    UE_LOG_WARNING("AntiCheat", Name(Entry) + ": " + CheckName(Finding.Check) + (Finding.bCheat ? " (cheat) " : " (suspect) ") + Finding.Detail);
    const std::string Key = std::string(CheckName(Finding.Check)) + (Finding.bCheat ? ":cheat" : ":suspect");
    const auto Previous = Player.Reported.find(Key);
    if (!Player.AccountId.empty() && (Previous == Player.Reported.end() || Now - Previous->second >= ReportRepeatMilliseconds))
    {
        Player.Reported[Key] = Now;
        Reports.push_back({Player.AccountId, Finding});
    }
    // A local accusation must never bypass the VPS's independent-witness requirement.
}

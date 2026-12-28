#include "FortniteGame/Public/Gameplay/FortLagCompensation.h"

#include <algorithm>
#include <chrono>
#include <cstring>

namespace
{
    using namespace FortLagCompensation;

    constexpr uint64 PingSampleMilliseconds = 1000;
    constexpr uint64 ReportMilliseconds = 60000;
    constexpr uint64 RefusalLogMilliseconds = 2000;
    // A tracked pawn or player not seen for this long has left (death, disconnection).
    constexpr uint64 ForgetMilliseconds = 5000;
    // Above this average round trip a player gets a line of its own in the report.
    constexpr uint32 HighPingMilliseconds = 120;
    constexpr size_t NotablePlayersLogged = 12;
    // Shotgun pellets and burst weapons send several hits at once; anything larger is not a shot.
    constexpr int32 MaxHitsPerCall = 64;

    FVec ToVec(const FVector& Value) { return {Value.X, Value.Y, Value.Z}; }

    FVec ReadVec(const uint8* Bytes, int32 Offset)
    {
        FVec Value;
        std::memcpy(&Value, Bytes + Offset, sizeof(Value));
        return Value;
    }
}

void FFortLagCompensation::Initialize(FEngineRuntime& InEngine, EMode InMode, bool bInDedicated)
{
    Engine = &InEngine;
    Mode = InMode;
    bDedicated = bInDedicated;
    // 100 players on a dedicated server: 20 samples a second each (two reads per sample). A listen host has at most 16.
    SampleInterval = bDedicated ? 50 : 33;
    Reset();
    UE_LOG_DISPLAY("LagCompensation", std::string("Mode ") + ModeName(Mode) + ", rewind capped at " +
        std::to_string(Settings.MaxRewindMilliseconds) + " ms (+" + std::to_string(Settings.SlackMilliseconds) + " ms slack)");
}

void FFortLagCompensation::Reset()
{
    Pawns.clear();
    Players.clear();
    Handlers.clear();
    LastSample = LastPingSample = LastRefusalLog = 0;
    NextReport = 0;
    UnreadableCalls = 0;
    bActive = false;
}

bool FFortLagCompensation::ResolveLayout()
{
    if (Layout.bResolved) return Layout.bUsable;
    Layout.bResolved = true;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto HitResult = Runtime.FindObject("/Script/Engine.HitResult");
    const auto SingleTargetHit = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilityTargetData_SingleTargetHit");
    if (!HitResult || !SingleTargetHit)
    {
        UE_LOG_WARNING("LagCompensation", "HitResult or GameplayAbilityTargetData_SingleTargetHit is not reflected: hits are not judged");
        return false;
    }
    const auto Field = [&](std::string_view Name, int32 Size) {
        const auto Property = Runtime.FindPropertyInStruct(HitResult.GetAddress(), Name);
        return Property.IsValid() && Property.ElementSize == Size ? Property.Offset : -1;
    };
    Layout.ImpactPoint = Field("ImpactPoint", 12);
    Layout.TraceStart = Field("TraceStart", 12);
    Layout.TraceEnd = Field("TraceEnd", 12);
    Layout.Actor = Field("Actor", 8);
    Layout.Component = Field("Component", 8);
    const auto Hit = Runtime.FindPropertyInStruct(SingleTargetHit.GetAddress(), "HitResult");
    Layout.HitResultOffset = Hit.IsValid() ? Hit.Offset : -1;
    Layout.HitResultSize = Hit.IsValid() ? Hit.ElementSize : 0;
    const int32 Last = std::max({Layout.ImpactPoint + 12, Layout.TraceStart + 12, Layout.TraceEnd + 12, Layout.Actor + 8, Layout.Component + 8});
    Layout.bUsable = Layout.ImpactPoint >= 0 && Layout.TraceStart >= 0 && Layout.TraceEnd >= 0 && Layout.Actor >= 0 &&
        Layout.Component >= 0 && Layout.HitResultOffset >= 8 && Layout.HitResultSize >= Last && Layout.HitResultSize <= 0x200;
    UE_LOG_DISPLAY("LagCompensation", std::string("Hit result layout ") + (Layout.bUsable ? "found" : "unusable") +
        ": HitResult +" + std::to_string(Layout.HitResultOffset) + " (" + std::to_string(Layout.HitResultSize) + " bytes), ImpactPoint +" +
        std::to_string(Layout.ImpactPoint) + ", Actor +" + std::to_string(Layout.Actor));
    return Layout.bUsable;
}

bool FFortLagCompensation::ReadRootLocation(FRemoteAddress Pawn, FPawnTrack& Track, FVec& Location)
{
    const auto& Runtime = Engine->GetUnrealRuntime();
    if (!Track.Root)
    {
        const auto Root = Runtime.MakeHandle(Pawn).GetObjectProperty("RootComponent");
        if (!Root) return false;
        if (RelativeLocationOffset < 0)
        {
            const auto Property = Root.FindProperty("RelativeLocation");
            if (!Property.IsValid() || Property.ElementSize != sizeof(FVector)) return false;
            RelativeLocationOffset = Property.Offset;
        }
        Track.Root = Root.GetAddress();
    }
    FVector Value;
    if (!Runtime.GetMemory().ReadRaw(Track.Root + RelativeLocationOffset, &Value, sizeof(Value))) return false;
    Location = ToVec(Value);
    return IsFinite(Location);
}

uint32 FFortLagCompensation::ReadPing(const FObjectHandle& PlayerState) const
{
    // APlayerState::Ping: the round trip the server measures for the connection, in units of 4 ms.
    for (const auto* Name : {"Ping", "CompressedPing"})
    {
        const auto Property = PlayerState.FindProperty(Name);
        if (Property.IsValid() && Property.ElementSize == 1) return static_cast<uint32>(PlayerState.GetProperty<uint8>(Name)) * 4;
    }
    return 0;
}

void FFortLagCompensation::Tick(const std::vector<FLagCompensationPlayer>& InPlayers, bool bInActive)
{
    if (!Engine) return;
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (bInActive && !bActive) NextReport = Now + ReportMilliseconds;
    if (!bInActive && bActive) Report(Now);
    bActive = bInActive;
    if (!bActive) { Pawns.clear(); return; }

    if (Now - LastPingSample >= PingSampleMilliseconds)
    {
        LastPingSample = Now;
        for (const auto& Player : InPlayers)
        {
            if (!Player.PlayerState) continue;
            auto& Track = Players[Player.PlayerState.GetAddress()];
            Track.Name = Player.Name;
            Track.LastSeen = Now;
            Track.Ping = ReadPing(Player.PlayerState);
            Track.Stats.AddPing(Track.Ping);
        }
        for (auto It = Players.begin(); It != Players.end();)
            It = Now - It->second.LastSeen > ForgetMilliseconds && !It->second.Stats.Hits ? Players.erase(It) : std::next(It);
    }

    if (Mode != EMode::Off && Now - LastSample >= SampleInterval)
    {
        LastSample = Now;
        for (const auto& Player : InPlayers)
        {
            const auto Pawn = Player.Controller ? Player.Controller.GetObjectProperty("Pawn") : FObjectHandle();
            if (!Pawn) continue;
            auto& Track = Pawns[Pawn.GetAddress()];
            FVec Location;
            if (!ReadRootLocation(Pawn.GetAddress(), Track, Location)) { Track.Root = InvalidRemoteAddress; continue; }
            Track.History.Add(Now, Location, Settings.HistoryMilliseconds);
            Track.LastSeen = Now;
        }
        for (auto It = Pawns.begin(); It != Pawns.end();)
            It = Now - It->second.LastSeen > ForgetMilliseconds ? Pawns.erase(It) : std::next(It);
    }

    if (Now >= NextReport) Report(Now);
}

bool FFortLagCompensation::InspectTargetData(const FServerFunctionCall& Call)
{
    if (!Engine || Mode == EMode::Off || !bActive || !ResolveLayout()) return false;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto& Memory = Runtime.GetMemory();
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();

    // FGameplayAbilityTargetDataHandle on this build (its _Validate reads it so): int32 UniqueId, then
    // TArray<TSharedPtr<FGameplayAbilityTargetData>, TInlineAllocator<1>>: the inline element at +8, the heap's at +0x18,
    // the count at +0x20. Each element: the data's address, then its reference controller.
    const auto Handle = Call.GetParameterAddress("ReplicatedTargetDataHandle");
    uint8 HandleBytes[0x28];
    if (!Handle || !Memory.ReadRaw(Handle, HandleBytes, sizeof(HandleBytes))) { ++UnreadableCalls; return false; }
    int32 Count = 0;
    FRemoteAddress Heap = InvalidRemoteAddress;
    std::memcpy(&Heap, HandleBytes + 0x18, sizeof(Heap));
    std::memcpy(&Count, HandleBytes + 0x20, sizeof(Count));
    if (Count <= 0) return false;
    if (Count > MaxHitsPerCall) { ++UnreadableCalls; return false; }
    std::vector<uint8> Elements(static_cast<size_t>(Count) * 16);
    if (Heap) { if (!Memory.ReadRaw(Heap, Elements.data(), Elements.size())) { ++UnreadableCalls; return false; } }
    else if (Count == 1) std::memcpy(Elements.data(), HandleBytes + 8, 16);
    else { ++UnreadableCalls; return false; }

    const auto Shooter = Call.Context.GetObjectProperty("OwnerActor");
    FPlayerTrack* ShooterTrack = nullptr;
    if (Shooter)
    {
        const auto Found = Players.find(Shooter.GetAddress());
        if (Found != Players.end()) ShooterTrack = &Found->second;
    }
    const uint32 Ping = ShooterTrack ? ShooterTrack->Ping : 0;
    const FRemoteAddress ShooterPawn = Call.Context.GetObjectProperty("AvatarActor").GetAddress();
    const FRemoteAddress ImageStart = Runtime.GetImage().GetBaseAddress(), ImageEnd = ImageStart + Runtime.GetImage().GetImageSize();

    // One judgement per target for the whole call: a shotgun's pellets on one player share it.
    std::unordered_map<FRemoteAddress, FJudgement> Judged;
    std::vector<uint8> Hit(Layout.HitResultSize);
    for (int32 Index = 0; Index < Count; ++Index)
    {
        FRemoteAddress Data = InvalidRemoteAddress;
        std::memcpy(&Data, Elements.data() + Index * 16, sizeof(Data));
        if (!Data) continue;
        // Only a single target hit carries a hit result. Its virtual table is the game's; the impact must then lie on the
        // shot's own trace (IsPlausibleHit), which no other target data type's bytes would.
        const FRemoteAddress Table = Memory.ReadPointer(Data);
        if (Table < ImageStart || Table >= ImageEnd) continue;
        if (!Memory.ReadRaw(Data + Layout.HitResultOffset, Hit.data(), Hit.size())) continue;
        const FVec Impact = ReadVec(Hit.data(), Layout.ImpactPoint);
        if (!IsPlausibleHit(ReadVec(Hit.data(), Layout.TraceStart), ReadVec(Hit.data(), Layout.TraceEnd), Impact)) continue;
        FWeakObjectPtrView Weak;
        std::memcpy(&Weak, Hit.data() + Layout.Actor, sizeof(Weak));
        if (Weak.ObjectSerialNumber <= 0) continue;
        const auto Target = Runtime.ResolveWeakObjectReference(Weak);
        if (!Target || Target.GetAddress() == ShooterPawn) continue;
        auto Judgement = Judged.find(Target.GetAddress());
        if (Judgement == Judged.end())
        {
            if (!Target.IsA("FortPlayerPawn")) { Judged.emplace(Target.GetAddress(), FJudgement{EVerdict::Fair, 0}); continue; }
            const auto Track = Pawns.find(Target.GetAddress());
            FJudgement Result;
            if (Track != Pawns.end() && !Track->second.History.IsEmpty())
            {
                // The target's live position closes its history.
                auto Samples = Track->second.History.Get();
                FVec Live;
                if (ReadRootLocation(Target.GetAddress(), Track->second, Live) && Now > Samples.back().TimeMs) Samples.push_back({Now, Live});
                Result = Judge(Samples, Impact, Now, Ping, Settings);
            }
            else Result.AllowedRewindMs = AllowedRewindMilliseconds(Ping, Settings);
            Judgement = Judged.emplace(Target.GetAddress(), Result).first;
            const bool bRefused = ShouldRefuse(Mode, Result.Verdict);
            if (ShooterTrack) ShooterTrack->Stats.AddHit(Result.Verdict, bRefused);
            if ((Result.Verdict == EVerdict::TooLate || Result.Verdict == EVerdict::Elsewhere) && Now - LastRefusalLog >= RefusalLogMilliseconds)
            {
                LastRefusalLog = Now;
                UE_LOG_DISPLAY("LagCompensation", (ShooterTrack ? ShooterTrack->Name : std::string("?")) + " hit " + Target.GetName() +
                    ": " + VerdictName(Result.Verdict) + " (ping " + std::to_string(Ping) + " ms, rewind allowed " +
                    std::to_string(Result.AllowedRewindMs) + " ms)" + (bRefused ? ", refused" : ""));
            }
        }
        if (!ShouldRefuse(Mode, Judgement->second.Verdict)) continue;
        // The pellet hits nothing: its actor and component weak pointers are cleared (serial 0 never resolves).
        const uint64 Empty = 0;
        Memory.WriteRaw(Data + Layout.HitResultOffset + Layout.Actor, &Empty, sizeof(Empty));
        Memory.WriteRaw(Data + Layout.HitResultOffset + Layout.Component, &Empty, sizeof(Empty));
    }
    return false;
}

void FFortLagCompensation::RecordHandler(std::string_view Name, uint64 Microseconds)
{
    if (bActive) Handlers[std::string(Name)].Add(Microseconds);
}

void FFortLagCompensation::Report(uint64 Now)
{
    NextReport = Now + ReportMilliseconds;
    std::vector<const FPlayerTrack*> Seen;
    std::vector<uint32> Pings;
    FNetStats Total;
    for (const auto& [Address, Player] : Players)
    {
        if (!Player.Stats.PingSamples && !Player.Stats.Hits) continue;
        Seen.push_back(&Player);
        if (Player.Stats.PingSamples) Pings.push_back(Player.Stats.AveragePing());
        Total.Hits += Player.Stats.Hits; Total.Fair += Player.Stats.Fair; Total.TooLate += Player.Stats.TooLate;
        Total.Elsewhere += Player.Stats.Elsewhere; Total.NoHistory += Player.Stats.NoHistory; Total.Refused += Player.Stats.Refused;
    }
    if (!Seen.empty())
    {
        std::sort(Pings.begin(), Pings.end());
        uint64 Sum = 0;
        for (const uint32 Ping : Pings) Sum += Ping;
        std::string Line = "Network: " + std::to_string(Seen.size()) + " players";
        if (!Pings.empty())
            Line += ", ping avg " + std::to_string(Sum / Pings.size()) + " ms, median " + std::to_string(Pings[Pings.size() / 2]) +
                ", worst " + std::to_string(Pings.back());
        Line += std::string(", mode ") + ModeName(Mode) + ", hits " + std::to_string(Total.Hits) + " (fair " + std::to_string(Total.Fair) +
            ", too-late " + std::to_string(Total.TooLate) + ", elsewhere " + std::to_string(Total.Elsewhere) + ", no-history " +
            std::to_string(Total.NoHistory) + ", refused " + std::to_string(Total.Refused) + ")";
        if (UnreadableCalls) Line += ", unreadable target data " + std::to_string(UnreadableCalls);
        UE_LOG_DISPLAY("LagCompensation", Line);
        std::sort(Seen.begin(), Seen.end(), [](const FPlayerTrack* A, const FPlayerTrack* B) {
            return A->Stats.TooLate + A->Stats.Elsewhere != B->Stats.TooLate + B->Stats.Elsewhere
                ? A->Stats.TooLate + A->Stats.Elsewhere > B->Stats.TooLate + B->Stats.Elsewhere : A->Stats.AveragePing() > B->Stats.AveragePing();
        });
        size_t Logged = 0;
        for (const auto* Player : Seen)
            if (Logged < NotablePlayersLogged && Player->Stats.IsNotable(HighPingMilliseconds))
            {
                ++Logged;
                UE_LOG_DISPLAY("LagCompensation", "  " + Player->Name + ": " + Describe(Player->Stats));
            }
    }
    if (!Handlers.empty())
    {
        std::string Line = "Server functions:";
        for (const auto& [Name, Timing] : Handlers)
        {
            char Text[160];
            std::snprintf(Text, sizeof(Text), " %s %u calls, avg %.1f ms, max %.1f ms;", Name.c_str(), Timing.Calls,
                Timing.AverageMicroseconds() / 1000.0, Timing.MaxMicroseconds / 1000.0);
            Line += Text;
        }
        UE_LOG_DISPLAY("LagCompensation", Line);
    }
    for (auto& [Address, Player] : Players) Player.Stats.ResetPeriod();
    Handlers.clear();
    UnreadableCalls = 0;
}

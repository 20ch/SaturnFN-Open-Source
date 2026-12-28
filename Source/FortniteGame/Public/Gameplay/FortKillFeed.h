#pragma once

#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/World.h"
#include <algorithm>
#include <cmath>
#include <map>

// The kill feed lines ("X thanked the bus driver", knocks and eliminations) are
// drawn by AFortPlayerStateAthena::OnRep_ThankedBusDriver and OnRep_DeathInfo,
// which only a remote client runs: the listen player never sees them. The Mac
// server code also fills DeathInfo for a knock, never for an elimination.
class FFortKillFeed
{
public:
    void Reset() { States.clear(); LastPollTimestamp = 0; Layout = {}; }

    // Replays the thanks and knocks that native server code recorded.
    void Poll(const AFortGameStateAthena& GameState)
    {
        const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
        if (!GameState || Now - LastPollTimestamp < 250) return;
        LastPollTimestamp = Now;
        const auto Object = GameState.GetObject();
        const int32 Count = std::min(Object.GetArrayProperty("PlayerArray").ArrayNum, 200);
        for (int32 Index = 0; Index < Count; ++Index)
        {
            const auto State = Object.GetArrayElementAsObject("PlayerArray", Index);
            if (!State || !ResolveLayout(State)) continue;
            auto& Entry = States[State.GetAddress()];
            const bool bThanked = State.GetBoolProperty("bThankedBusDriver");
            if (bThanked && !Entry.bThanked) State.InvokeFunction("OnRep_ThankedBusDriver");
            Entry.bThanked = bThanked;
            const auto& Memory = State.GetRuntime().GetMemory();
            const auto Info = State.GetAddress() + Layout.DeathInfo;
            if (Entry.bEliminationPosted || !ReadFlag(Memory, Info, Layout.bInitialized) || !ReadFlag(Memory, Info, Layout.bDBNO)) continue;
            const auto Location = Memory.Read<FVector>(Info + Layout.DeathLocation);
            if (Entry.bKnockPosted && Location.X == Entry.KnockLocation.X && Location.Y == Entry.KnockLocation.Y) continue;
            Entry.bKnockPosted = true;
            Entry.KnockLocation = Location;
            State.InvokeFunction("OnRep_DeathInfo");
        }
    }

    // Credits a final elimination to the killer's whole team, as the server does.
    // The Arena points HUD scores TEAM_ELIMS_STAT_INDEX from ClientReportTeamKill
    // (Solo included): ClientReportKill alone shows no elimination points.
    void ReportTeamKill(const AFortGameStateAthena& GameState, const FObjectHandle& KillerState)
    {
        if (!GameState || !IsLive(KillerState) || !KillerState.HasProperty("TeamKillScore")) return;
        const uint8 Team = KillerState.GetProperty<uint8>("TeamIndex");
        const auto Object = GameState.GetObject();
        const int32 Count = std::min(Object.GetArrayProperty("PlayerArray").ArrayNum, 200);
        for (int32 Index = 0; Index < Count; ++Index)
        {
            const auto State = Object.GetArrayElementAsObject("PlayerArray", Index);
            if (!IsLive(State) || !State.IsA("FortPlayerStateAthena") || State.GetProperty<uint8>("TeamIndex") != Team) continue;
            int32 TeamKills = State.GetProperty<int32>("TeamKillScore") + 1;
            State.SetProperty<int32>("TeamKillScore", TeamKills);
            State.InvokeFunction("OnRep_TeamKillScore");
            if (!State.GetBoolProperty("bIsABot")) State.InvokeFunction("ClientReportTeamKill", &TeamKills, sizeof(TeamKills));
        }
    }

    // Records a final elimination the way the server would, then shows it. The
    // victim's pawn still holds its death tags and the killing controller.
    // Returns the credited killer only once, so match rewards use the same
    // final elimination and attribution as the native kill score.
    FObjectHandle ReportElimination(const FObjectHandle& VictimState, FObjectHandle VictimPawn, FObjectHandle KillerState = {})
    {
        if (!IsLive(VictimState) || !VictimState.IsA("FortPlayerStateAthena") || !ResolveLayout(VictimState)) return {};
        if (!IsLive(VictimPawn)) VictimPawn = {};
        if (!IsLive(KillerState)) KillerState = {};
        auto& Entry = States[VictimState.GetAddress()];
        if (Entry.bEliminationPosted) return {};
        Entry.bEliminationPosted = true;
        const auto& Runtime = VictimState.GetRuntime();
        const auto& Memory = Runtime.GetMemory();
        const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
        const bool bNative = Runtime.GetImage().GetBuildIdentifier() == Offsets.MachObjectUUID;
        FObjectHandle KillerPawn;
        uint8 Cause = UnspecifiedDeathCause;
        if (VictimPawn && bNative && Offsets.PawnDeathInstigator >= 0)
        {
            const auto Weak = Memory.Read<FWeakObjectPtrView>(VictimPawn.GetAddress() + Offsets.PawnDeathInstigator);
            const auto Controller = Runtime.ResolveWeakObjectReference(Weak);
            if (Controller && Controller.IsA("Controller"))
            {
                if (const auto State = Controller.GetObjectProperty("PlayerState")) KillerState = State;
                KillerPawn = Controller.GetObjectProperty("Pawn");
            }
        }
        if (VictimPawn && bNative && Offsets.ToDeathCause != 0 && Offsets.PawnDeathTags >= 0)
        {
            auto& Bridge = Runtime.GetBridge();
            const auto Result = Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + Offsets.ToDeathCause,
                {VictimPawn.GetAddress() + Offsets.PawnDeathTags, 0});
            if (Bridge.WasLastCallSuccessful()) Cause = static_cast<uint8>(Result);
        }
        if (KillerState == VictimState) KillerState = {};
        if (!KillerPawn && KillerState) KillerPawn = KillerState.GetObjectProperty("PawnPrivate");
        // The native knock uses the same order: killer, then its pawn, then the victim.
        const auto Finisher = KillerState ? KillerState : KillerPawn ? KillerPawn : VictimState;
        const auto VictimLocation = VictimPawn ? AActor(VictimPawn).GetActorLocation() : FVector();
        float Distance = 0.0f;
        if (VictimPawn && KillerPawn && KillerPawn != VictimPawn)
        {
            const auto Delta = AActor(KillerPawn).GetActorLocation() - VictimLocation;
            Distance = std::sqrt(Delta.SizeSquared());
        }
        const auto Info = VictimState.GetAddress() + Layout.DeathInfo;
        Memory.Write<FRemoteAddress>(Info + Layout.FinisherOrDowner.Offset, Finisher.GetAddress());
        WriteFlag(Memory, Info, Layout.bDBNO, false);
        Memory.Write<uint8>(Info + Layout.DeathCause, Cause);
        Memory.Write<float>(Info + Layout.Distance, std::isfinite(Distance) ? Distance : 0.0f);
        if (VictimPawn) Memory.Write<FVector>(Info + Layout.DeathLocation, VictimLocation);
        WriteFlag(Memory, Info, Layout.bInitialized, true);
        VictimState.InvokeFunction("OnRep_DeathInfo");

        if (!KillerState || !KillerState.IsA("FortPlayerStateAthena") ||
            KillerState.GetProperty<uint8>("TeamIndex") == VictimState.GetProperty<uint8>("TeamIndex")) return {};
        // What the killer held and how far the victim was, for the killer's quests (FortQuests.h).
        LastKill = {KillerPawn ? KillerPawn.GetObjectProperty("CurrentWeapon").GetObjectProperty("WeaponData").GetName() : std::string(),
            std::isfinite(Distance) ? Distance : 0.0f, VictimPawn && VictimPawn.GetBoolProperty("bIsParachuteOpen")};
        KillerState.SetProperty<int32>("KillScore", KillerState.GetProperty<int32>("KillScore") + 1);
        KillerState.InvokeFunction("OnRep_Kills");
        // A client RPC: only a player's state has a connection (or the listen player) to run it.
        if (!KillerState.GetBoolProperty("bIsABot"))
        {
            FRemoteAddress Victim = VictimState.GetAddress();
            KillerState.InvokeFunction("ClientReportKill", &Victim, sizeof(Victim));
        }
        return KillerState;
    }

    void ResetPlayerDeath(const FObjectHandle& State)
    {
        if (!ResolveLayout(State)) return;
        auto& Entry = States[State.GetAddress()];
        Entry.bEliminationPosted = false;
        Entry.bKnockPosted = false;
        WriteFlag(State.GetRuntime().GetMemory(), State.GetAddress() + Layout.DeathInfo, Layout.bInitialized, false);
        State.InvokeFunction("OnRep_DeathInfo");
    }

    // The weapon definition's name and the distance (cm) of the last kill ReportElimination credited.
    struct FKill
    {
        std::string WeaponName;
        float Distance = 0.0f;
        bool Gliding = false;
    };
    const FKill& GetLastKill() const { return LastKill; }

    // Handles keep their address after the object is destroyed.
    static bool IsLive(const FObjectHandle& Object)
    {
        return Object && Object.GetRuntime().ReadWeakObjectReference(Object).ObjectIndex >= 0;
    }

private:
    // EDeathCause::Unspecified, the value ToDeathCause starts from.
    static constexpr uint8 UnspecifiedDeathCause = 0x32;

    struct FState
    {
        bool bThanked = false;
        bool bKnockPosted = false;
        bool bEliminationPosted = false;
        FVector KnockLocation;
    };

    struct FLayout
    {
        int32 DeathInfo = InvalidIndex;
        FPropertyInfo FinisherOrDowner, bDBNO, bInitialized;
        int32 DeathCause = InvalidIndex, Distance = InvalidIndex, DeathLocation = InvalidIndex;
    };

    static bool ReadFlag(const FRemoteMemory& Memory, FRemoteAddress Info, const FPropertyInfo& Flag)
    {
        return (Memory.Read<uint8>(Info + Flag.Offset + Flag.ByteOffset) & Flag.FieldMask) != 0;
    }

    static void WriteFlag(const FRemoteMemory& Memory, FRemoteAddress Info, const FPropertyInfo& Flag, bool bValue)
    {
        const auto Address = Info + Flag.Offset + Flag.ByteOffset;
        const uint8 Byte = Memory.Read<uint8>(Address);
        Memory.Write<uint8>(Address, static_cast<uint8>(bValue ? Byte | Flag.FieldMask : Byte & ~Flag.FieldMask));
    }

    bool ResolveLayout(const FObjectHandle& State)
    {
        if (Layout.DeathInfo >= 0) return true;
        const auto& Runtime = State.GetRuntime();
        const auto Struct = Runtime.FindObject("/Script/FortniteGame.DeathInfo");
        const auto Property = State.FindProperty("DeathInfo");
        if (!Struct || !Property.IsValid()) return false;
        const auto Field = [&](std::string_view Name) { return Runtime.FindPropertyInStruct(Struct.GetAddress(), Name); };
        FLayout Resolved;
        Resolved.FinisherOrDowner = Field("FinisherOrDowner");
        Resolved.bDBNO = Field("bDBNO");
        Resolved.bInitialized = Field("bInitialized");
        const auto Cause = Field("DeathCause"), Distance = Field("Distance"), Location = Field("DeathLocation");
        if (!Resolved.FinisherOrDowner.IsValid() || !Resolved.bDBNO.IsValid() || !Resolved.bInitialized.IsValid() ||
            !Cause.IsValid() || !Distance.IsValid() || !Location.IsValid()) return false;
        Resolved.DeathCause = Cause.Offset;
        Resolved.Distance = Distance.Offset;
        Resolved.DeathLocation = Location.Offset;
        Resolved.DeathInfo = Property.Offset;
        Layout = Resolved;
        return true;
    }

    std::map<FRemoteAddress, FState> States;
    FKill LastKill;
    uint64 LastPollTimestamp = 0;
    FLayout Layout;
};

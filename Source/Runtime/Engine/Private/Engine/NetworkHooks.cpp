#include "Runtime/Engine/Public/Engine/NetworkHooks.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "FortniteGame/Public/Gameplay/FortSessionAdmission.h"

namespace
{
    constexpr int32 LoginBunchOverflowSlot = 7;
    constexpr int64 LoginBunchOverflowBytes = 16 * 1024 * 1024;
    constexpr int32 LoginNetSpeed = 30000;
}

bool FNetworkHooks::SetReservedPlayers(const std::vector<std::string>& Players, bool bInAllowReservedSpectators)
{
    if (bInstalled || Players.size() > FortSessionAdmission::RosterLimit) return false;
    std::vector<std::string> Checked;
    for (const auto& Player : Players) {
        if (!FortSessionAdmission::IsAccountId(Player) ||
            std::find(Checked.begin(), Checked.end(), Player) != Checked.end()) return false;
        Checked.push_back(Player);
    }
    ReservedPlayers = std::move(Checked);
    bAllowReservedSpectators = bInAllowReservedSpectators;
    return true;
}

bool FNetworkHooks::UpdateReservedPlayers(const std::vector<std::string>& Players)
{
    if (ReservedPlayers.empty() || Players.empty() || Players.size() > FortSessionAdmission::RosterLimit) return false;
    std::vector<std::string> Checked;
    for (const auto& Player : Players) {
        if (!FortSessionAdmission::IsAccountId(Player) ||
            std::find(Checked.begin(), Checked.end(), Player) != Checked.end()) return false;
        Checked.push_back(Player);
    }
    ReservedPlayers = std::move(Checked);
    UE_LOG_DISPLAY("Admission", "SaturnFN session reservations now hold " + std::to_string(ReservedPlayers.size()) + " accounts");
    return true;
}

bool FNetworkHooks::Install(FEngineRuntime& InEngineRuntime)
{
    if (bInstalled)
    {
        return true;
    }

    EngineRuntime = &InEngineRuntime;

#if FORT_PLATFORM_MAC
    // The shipped Mac networking code handles control messages itself. Rosetta
    // supports the verified engine vtable pump without Windows detour signatures.
    auto& Runtime = EngineRuntime->GetUnrealRuntime();
    const auto& Profile = GetActiveBuildProfile().EngineOffsets;
    const auto Base = Runtime.GetImage().GetBaseAddress();
    if (Runtime.GetImage().GetBuildIdentifier() != Profile.MachObjectUUID) return false;
    const auto Tick = Base + Profile.EngineTick;
    const auto Deadline = FPlatformMisc::GetTimeMilliseconds() + 180000;
    while (FPlatformMisc::GetTimeMilliseconds() < Deadline) {
        const auto Engine = Runtime.GetMemory().ReadPointer(Base + Profile.GlobalEngine);
        const auto Slot = Runtime.GetMemory().ReadPointer(Engine) + Profile.EngineTickVirtualIndex * sizeof(FRemoteAddress);
        if (Engine && Runtime.GetMemory().ReadPointer(Slot) == Tick) {
            TickFlushChannel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
                [this](const FHookInvocation& Invocation) { return HandleTickFlush(Invocation); });
            bInstalled = TickFlushChannel != InvalidIndex;
            // Install before Browse/LoadMap: the host's own PostLogin runs before
            // the first prepared-world tick, and needs the same reservation as guests.
            if (bInstalled && !InstallSessionAdmission()) {
                Uninstall();
                return false;
            }
            return bInstalled;
        }
        FPlatformMisc::SleepMilliseconds(500);
    }
    UE_LOG_ERROR("NetworkHooks", "The verified Mac engine tick did not become available");
    return false;
#else

    if (!InstallConstantOverrides())
    {
        return false;
    }

    if (!InstallDispatchHooks())
    {
        return false;
    }

    bInstalled = true;
    UE_LOG_DISPLAY("NetworkHooks", "Listen server hooks are active");
    return true;
#endif
}

void FNetworkHooks::Uninstall()
{
    if (!bInstalled || EngineRuntime == nullptr)
    {
        return;
    }

    EngineRuntime->GetUnrealRuntime().GetBridge().RemoveAllHooks();

    TickFlushChannel = InvalidIndex;
    WorldControlMessageChannel = InvalidIndex;
    WelcomePlayerChannel = InvalidIndex;
    BeaconControlMessageChannel = InvalidIndex;
    LocalPlayerSpawnChannel = InvalidIndex;
    SessionReservationChannel = SessionAuthChannel = InvalidIndex;
    ReservedPlayers.clear();
    bInstalled = false;
}

bool FNetworkHooks::InstallSessionAdmission()
{
#if FORT_PLATFORM_MAC
    if (ReservedPlayers.empty()) return true; // direct developer sessions retain their native policy
    auto& Runtime = EngineRuntime->GetUnrealRuntime();
    auto& Bridge = Runtime.GetBridge();
    const auto& Memory = Runtime.GetMemory();
    const auto Base = Runtime.GetImage().GetBaseAddress();
    // Mac 13.40 UUID is checked in Install. These are FortGameSession's
    // beacon-backed HasReservation and VerifyAuth helpers, not KickPlayer.
    // The arena sits beyond rel32 reach of the image under Rosetta, so the
    // client module routes both through data slots (NativeMacMatch.cpp).
    constexpr uint8 ReservationPrologue[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x53,0x50,0x49,0x89,0xf6,0x49,0x89,0xff};
    constexpr uint8 AuthPrologue[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,0x48,0x81,0xec,0xb8,0x01,0,0};
    const auto Read = [&Memory](FRemoteAddress Address, void* Data, size_t Size) { return Memory.ReadRaw(Address, Data, Size); };
    const auto ReservationSlot = FortSessionAdmission::FindRoutedSlot(Read, Base + 0x35bd5f0, ReservationPrologue, sizeof(ReservationPrologue));
    const auto AuthSlot = FortSessionAdmission::FindRoutedSlot(Read, Base + 0x35bdb40, AuthPrologue, sizeof(AuthPrologue));
    if (!ReservationSlot || !AuthSlot) {
        UE_LOG_ERROR("Admission", "Session admission needs the current client module: quit Fortnite and press Play again");
        return false;
    }
    SessionReservationChannel = Bridge.InstallPointerHook(ReservationSlot, EHookDispatchMode::Blocking,
        [this](const FHookInvocation& Invocation) { return HandleSessionAdmission(Invocation); });
    if (SessionReservationChannel == InvalidIndex) return false;
    SessionAuthChannel = Bridge.InstallPointerHook(AuthSlot, EHookDispatchMode::Blocking,
        [this](const FHookInvocation& Invocation) { return HandleSessionAdmission(Invocation); });
    if (SessionAuthChannel == InvalidIndex) return false;
    // A host-issued remote call can re-enter native session code while another
    // bridge handler is active. Such nested calls retain native policy rather
    // than waiting on an external handler that cannot service itself.
    if (!Bridge.SetPassThroughWhileServicing(SessionReservationChannel, true) ||
        !Bridge.SetPassThroughWhileServicing(SessionAuthChannel, true)) return false;
    UE_LOG_DISPLAY("Admission", "Installed SaturnFN session reservations for " + std::to_string(ReservedPlayers.size()) + " accounts");
#endif
    return true;
}

FHookResponse FNetworkHooks::HandleSessionAdmission(const FHookInvocation& Invocation)
{
#if FORT_PLATFORM_MAC
    auto& Runtime = EngineRuntime->GetUnrealRuntime();
    auto& Bridge = Runtime.GetBridge();
    const auto& Memory = Runtime.GetMemory();
    const FRemoteAddress SessionAddress = Invocation.IntegerArguments[0];
    const auto Session = Runtime.MakeHandle(SessionAddress);
    if (!Session) return FHookResponse::OverrideWith(0);
    // Use the session's own GetWorld, as LoadMap can call PostLogin before the
    // viewport switches worlds. Only the authority's Apollo session uses our roster.
    const auto GetWorld = Session.GetVirtualFunction(0x158 / sizeof(FRemoteAddress));
    if (!GetWorld || !Memory.IsExecutable(GetWorld)) return FHookResponse::OverrideWith(0);
    const auto WorldAddress = Bridge.CallFunction(GetWorld, {SessionAddress});
    if (!Bridge.WasLastCallSuccessful()) return FHookResponse::OverrideWith(0);
    const UWorld World(Runtime.MakeHandle(WorldAddress));
    if (!World || World.GetName() != "Apollo_Terrain") return FHookResponse::ContinueToOriginal();
    const auto GameMode = World.GetAuthorityGameMode();
    if (!GameMode || GameMode.GetObjectProperty("GameSession").GetAddress() != SessionAddress)
        return FHookResponse::ContinueToOriginal();
    // The coordinator reserves players, never native spectator-beacon tickets,
    // except a dedicated server's own spectator (still a reserved account, below).
    if (Invocation.ChannelIndex == SessionAuthChannel && !bAllowReservedSpectators &&
        !FortSessionAdmission::IsPlayerAuthType(Invocation.IntegerArguments[2]))
        return FHookResponse::OverrideWith(0);
    // SaturnFN supplies authenticated reservations over the launcher stream and
    // the encrypted login verifies the participant's session key on the VPS.
    // The stock VerifyAuth helper otherwise needs a ticket from an Epic beacon
    // that does not exist here. Its caller still runs the remaining validation.
    const auto AccountId = FortSessionAdmission::ReadAccountId(Runtime, Invocation.IntegerArguments[1]);
    return FHookResponse::OverrideWith(FortSessionAdmission::IsReserved(ReservedPlayers, AccountId) ? 1 : 0);
#else
    return FHookResponse::ContinueToOriginal();
#endif
}

bool FNetworkHooks::IsInstalled() const
{
    return bInstalled;
}

void FNetworkHooks::SetFrameTickDelegate(FFrameTickDelegate Delegate)
{
    FrameTickDelegate = std::move(Delegate);
}

void FNetworkHooks::SetControlMessageDelegate(FControlMessageDelegate Delegate)
{
    ControlMessageDelegate = std::move(Delegate);
}

void FNetworkHooks::SetTravelCompleted(bool bCompleted)
{
    bTravelCompleted = bCompleted;
}

bool FNetworkHooks::HasTravelCompleted() const
{
    return bTravelCompleted;
}

uint64 FNetworkHooks::GetFrameCounter() const
{
    return FrameCounter;
}

void FNetworkHooks::Service()
{
    if (EngineRuntime != nullptr)
    {
        EngineRuntime->GetUnrealRuntime().GetBridge().ServicePendingHooks();
    }
}

bool FNetworkHooks::InstallConstantOverrides()
{
    FGameThreadBridge& Bridge = EngineRuntime->GetUnrealRuntime().GetBridge();
    const FEngineFunctions& Functions = EngineRuntime->GetFunctions();

    if (!Bridge.InstallConstantHook(Functions.ActorGetNetMode, static_cast<uint64>(ENetMode::ListenServer)))
    {
        UE_LOG_ERROR("NetworkHooks", "Failed to force the net mode to listen server");
        return false;
    }

    if (Functions.OnlineSessionKickPlayer != InvalidRemoteAddress)
    {
        Bridge.InstallConstantHook(Functions.OnlineSessionKickPlayer, 0);
    }

    if (Functions.CollectGarbage != InvalidRemoteAddress)
    {
        Bridge.InstallConstantHook(Functions.CollectGarbage, 0);
    }

    if (Functions.NetDriverNetDebug != InvalidRemoteAddress)
    {
        Bridge.InstallConstantHook(Functions.NetDriverNetDebug, 0);
    }

    return true;
}

bool FNetworkHooks::InstallDispatchHooks()
{
    FGameThreadBridge& Bridge = EngineRuntime->GetUnrealRuntime().GetBridge();
    const FEngineFunctions& Functions = EngineRuntime->GetFunctions();

    TickFlushChannel = Bridge.InstallHook(Functions.NetDriverTickFlush, EHookDispatchMode::Blocking,
        [this](const FHookInvocation& Invocation) { return HandleTickFlush(Invocation); });

    if (TickFlushChannel == InvalidIndex)
    {
        UE_LOG_ERROR("NetworkHooks", "Failed to hook the net driver tick, the game thread pump would never run");
        return false;
    }

    WorldControlMessageChannel = Bridge.InstallHook(Functions.WorldNotifyControlMessage, EHookDispatchMode::Blocking,
        [this](const FHookInvocation& Invocation) { return HandleWorldNotifyControlMessage(Invocation); });

    WelcomePlayerChannel = Bridge.InstallHook(Functions.WorldWelcomePlayer, EHookDispatchMode::Blocking,
        [this](const FHookInvocation& Invocation) { return HandleWelcomePlayer(Invocation); });

    if (Functions.BeaconHostNotifyControlMessage != InvalidRemoteAddress)
    {
        BeaconControlMessageChannel = Bridge.InstallHook(Functions.BeaconHostNotifyControlMessage, EHookDispatchMode::Blocking,
            [this](const FHookInvocation& Invocation) { return HandleBeaconNotifyControlMessage(Invocation); });
    }

    if (Functions.LocalPlayerSpawnPlayActor != InvalidRemoteAddress)
    {
        LocalPlayerSpawnChannel = Bridge.InstallHook(Functions.LocalPlayerSpawnPlayActor, EHookDispatchMode::Blocking,
            [this](const FHookInvocation& Invocation) { return HandleLocalPlayerSpawnPlayActor(Invocation); });
    }

    return true;
}

FHookResponse FNetworkHooks::HandleTickFlush(const FHookInvocation& Invocation)
{
    ++FrameCounter;

    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();

    if (FrameTickDelegate && Now - LastFrameTickTimestamp >= FrameTickIntervalMilliseconds)
    {
        LastFrameTickTimestamp = Now;
        FrameTickDelegate();
    }
    else if (FrameWorkDelegate)
    {
        FrameWorkDelegate();
    }

    return FHookResponse::ContinueToOriginal();
}

void FNetworkHooks::SetFrameTickInterval(uint64 IntervalMilliseconds)
{
    FrameTickIntervalMilliseconds = IntervalMilliseconds;
}

void FNetworkHooks::SetFrameWorkDelegate(FFrameTickDelegate Delegate)
{
    FrameWorkDelegate = std::move(Delegate);
}

FHookResponse FNetworkHooks::HandleWorldNotifyControlMessage(const FHookInvocation& Invocation)
{
    const UWorld World = EngineRuntime->GetWorld();
    if (World)
    {
        EngineRuntime->GetUnrealRuntime().GetBridge().RewriteHookArgument(Invocation.ChannelIndex, 0, World.GetAddress());
    }

    if (ControlMessageDelegate)
    {
        const UNetConnection Connection(EngineRuntime->GetUnrealRuntime().MakeHandle(Invocation.IntegerArguments[1]));
        const ENetworkMessageType MessageType = static_cast<ENetworkMessageType>(Invocation.IntegerArguments[2] & 0xFF);

        if (ControlMessageDelegate(Connection, MessageType, Invocation.IntegerArguments[3]))
        {
            return FHookResponse::OverrideWith(0);
        }
    }

    return FHookResponse::ContinueToOriginal();
}

FHookResponse FNetworkHooks::HandleWelcomePlayer(const FHookInvocation& Invocation)
{
    const UWorld World = EngineRuntime->GetWorld();
    if (World)
    {
        EngineRuntime->GetUnrealRuntime().GetBridge().RewriteHookArgument(Invocation.ChannelIndex, 0, World.GetAddress());
    }

    return FHookResponse::ContinueToOriginal();
}

FHookResponse FNetworkHooks::HandleBeaconNotifyControlMessage(const FHookInvocation& Invocation)
{
    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();

    const UNetConnection Connection(Runtime.MakeHandle(Invocation.IntegerArguments[1]));
    const ENetworkMessageType MessageType = static_cast<ENetworkMessageType>(Invocation.IntegerArguments[2] & 0xFF);
    const FRemoteAddress BunchAddress = Invocation.IntegerArguments[3];

    if (MessageType == ENetworkMessageType::Netspeed)
    {
        UNetConnection MutableConnection = Connection;
        MutableConnection.SetCurrentNetSpeed(LoginNetSpeed);
        return FHookResponse::OverrideWith(0);
    }

    if (MessageType == ENetworkMessageType::Login)
    {
        if (!ReceiveLoginPayload(Connection, BunchAddress))
        {
            return FHookResponse::OverrideWith(0);
        }

        WelcomePlayer(Connection);
        return FHookResponse::OverrideWith(0);
    }

    if (MessageType == ENetworkMessageType::PCSwap)
    {
        return FHookResponse::OverrideWith(0);
    }

    const UWorld World = EngineRuntime->GetWorld();
    if (World)
    {
        Runtime.GetBridge().RewriteHookArgument(Invocation.ChannelIndex, 0, World.GetAddress());
    }

    return FHookResponse::ContinueToOriginal();
}

FHookResponse FNetworkHooks::HandleLocalPlayerSpawnPlayActor(const FHookInvocation& Invocation)
{
    if (bTravelCompleted)
    {
        return FHookResponse::OverrideWith(1);
    }

    return FHookResponse::ContinueToOriginal();
}

bool FNetworkHooks::WelcomePlayer(const UNetConnection& Connection) const
{
    const FEngineFunctions& Functions = EngineRuntime->GetFunctions();
    const UWorld World = EngineRuntime->GetWorld();

    if (!World || !Connection || Functions.WorldWelcomePlayer == InvalidRemoteAddress)
    {
        return false;
    }

    EngineRuntime->GetUnrealRuntime().GetBridge().CallFunction(Functions.WorldWelcomePlayer, { World.GetAddress(), Connection.GetAddress() });
    return true;
}

bool FNetworkHooks::ReceiveLoginPayload(const UNetConnection& Connection, FRemoteAddress BunchAddress) const
{
    const FEngineFunctions& Functions = EngineRuntime->GetFunctions();
    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();

    if (BunchAddress == InvalidRemoteAddress || Functions.NetConnectionReceiveFString == InvalidRemoteAddress ||
        Functions.NetConnectionReceiveUniqueIdRepl == InvalidRemoteAddress)
    {
        return false;
    }

    const FRemoteAddress OverflowSlot = BunchAddress + static_cast<uint64>(LoginBunchOverflowSlot) * sizeof(int64);
    const int64 OriginalLimit = Runtime.GetMemory().Read<int64>(OverflowSlot);
    Runtime.GetMemory().Write<int64>(OverflowSlot, OriginalLimit + LoginBunchOverflowBytes);

    const FRemoteAddress ClientResponse = Connection.GetClientResponseAddress();
    const FRemoteAddress RequestUrl = Connection.GetRequestUrlAddress();
    const FRemoteAddress PlayerId = Connection.GetPlayerIdAddress();
    const FRemoteAddress PlatformName = Runtime.AcquireScratch(FUnrealLayout::FScriptArray_Size);

    FGameThreadBridge& Bridge = Runtime.GetBridge();

    if (ClientResponse != InvalidRemoteAddress)
    {
        Bridge.CallFunction(Functions.NetConnectionReceiveFString, { BunchAddress, ClientResponse });
    }

    if (RequestUrl != InvalidRemoteAddress)
    {
        Bridge.CallFunction(Functions.NetConnectionReceiveFString, { BunchAddress, RequestUrl });
    }

    if (PlayerId != InvalidRemoteAddress)
    {
        Bridge.CallFunction(Functions.NetConnectionReceiveUniqueIdRepl, { BunchAddress, PlayerId });
    }

    if (PlatformName != InvalidRemoteAddress)
    {
        Bridge.CallFunction(Functions.NetConnectionReceiveFString, { BunchAddress, PlatformName });
    }

    Runtime.GetMemory().Write<int64>(OverflowSlot, OriginalLimit);

    UE_LOG_DISPLAY("NetworkHooks", "Accepted login request " + Connection.GetRequestUrl());
    return true;
}

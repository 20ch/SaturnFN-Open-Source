#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/CoreUObject/Public/UObject/UnrealRuntime.h"
#include "Runtime/RemoteProcess/Public/ProcessAttachment.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include "Runtime/Engine/Public/Engine/World.h"
#include "FortniteGame/Public/Athena/FortGameModeAthena.h"
#include <cstdio>
#include <cstring>

// Explicit, PID-guarded diagnostics for the verified Mac build.
int main(int argc, char** argv)
{
    const bool console = argc >= 4 && !std::strcmp(argv[2], "--console");
    if (argc < 2 || (!console && (argc > 3 || (argc == 3 && std::strcmp(argv[2], "--travel-solo") && std::strcmp(argv[2], "--inspect-match") && std::strcmp(argv[2], "--inspect-world") && std::strcmp(argv[2], "--prepare-solo") && std::strcmp(argv[2], "--spawn-player"))))) {
        std::fprintf(stderr, "Usage: MacEngineProbe <expected client PID> [--travel-solo|--inspect-match|--inspect-world|--prepare-solo|--spawn-player|--console <command>...]\n"); return 2;
    }
    const bool travel = argc == 3 && !std::strcmp(argv[2], "--travel-solo");
    const bool inspect = argc == 3 && !std::strcmp(argv[2], "--inspect-match");
    const bool inspectWorld = argc == 3 && !std::strcmp(argv[2], "--inspect-world");
    const bool prepare = argc == 3 && !std::strcmp(argv[2], "--prepare-solo");
    const bool spawn = argc == 3 && !std::strcmp(argv[2], "--spawn-player");
    std::setvbuf(stdout, nullptr, _IOLBF, 0);
    FProcessAttachment process;
    if (!process.AttachToRunning(L"FortniteClient-Mac-Shipping", 1000) ||
        process.GetProcessId() != std::stoul(argv[1]) || !process.RefreshModules()) return 1;
    const auto* module = process.GetPrimaryModule();
    if (!module) return 1;
    FRemoteMemory memory; memory.Initialize(&process);
    FModuleImage image;
    const auto& profile = GetActiveBuildProfile();
    const auto& offsets = profile.EngineOffsets;
    if (!image.Load(memory, *module) || image.GetBuildIdentifier() != offsets.MachObjectUUID) {
        std::fprintf(stderr, "Executable UUID does not match the verified Mac profile\n"); return 1;
    }
    const uint8 UnsupportedListen[] = {0x55, 0x48, 0x89, 0xe5, 0x31, 0xc0, 0x5d, 0xc3};
    const auto* Listen = image.GetLocalPointer(module->BaseAddress + offsets.WorldListen);
    const bool hasServerListen = Listen && std::memcmp(Listen, UnsupportedListen, sizeof(UnsupportedListen)) != 0;
    std::printf("Battle Royale hosting: %s\n", hasServerListen ? "needs network validation" : "UNAVAILABLE: UWorld::Listen is a return-false stub in this client build");
    if (travel && !hasServerListen) {
        std::fprintf(stderr, "Travel refused: this build cannot create a Battle Royale server; the lobby remains available.\n"); return 3;
    }
    const auto tick = module->BaseAddress + offsets.EngineTick;
    if (image.FindDeclaredFunctionStart(tick) != tick) return 1;
    FRemoteAllocation arena;
    if (!arena.Reserve(process, memory, tick, 0x100000)) return 1;
    FGameThreadBridge bridge;
    if (!bridge.Initialize(memory, arena)) return 1;
    FUnrealGlobals globals;
    globals.ObjectArray = offsets.ObjectArray;
    globals.StaticFindObject = offsets.StaticFindObject;
    globals.StaticLoadObject = offsets.StaticLoadObject;
    globals.NameConstructor = offsets.NameConstructor;
    globals.NameToString = offsets.NameToString;
    globals.NamePool = offsets.NamePool;
    globals.ProcessEvent = offsets.ProcessEvent;
    globals.ProcessEventVirtualIndex = offsets.ProcessEventVirtualIndex;
    globals.MemoryRealloc = offsets.MemoryRealloc;
    globals.SpawnActor = offsets.SpawnActor;
    FObjectLayout layout;
    layout.bChunkedObjectArray = true;
    layout.UStruct_SuperStruct = profile.ObjectLayout.UStructSuperStruct;
    layout.UStruct_Children = profile.ObjectLayout.UStructChildren;
    layout.UStruct_ChildProperties = profile.ObjectLayout.UStructChildProperties;
    layout.UStruct_PropertiesSize = profile.ObjectLayout.UStructPropertiesSize;
    layout.UFunction_FunctionFlags = profile.ObjectLayout.UFunctionFlags;
    layout.UFunction_ExecFunction = profile.ObjectLayout.UFunctionExec;
    layout.UProperty_ArrayDim = profile.ObjectLayout.UPropertyElementSize - sizeof(int32);
    layout.UProperty_ElementSize = profile.ObjectLayout.UPropertyElementSize;
    layout.UProperty_PropertyFlags = profile.ObjectLayout.UPropertyFlags;
    layout.UProperty_Offset_Internal = profile.ObjectLayout.UPropertyOffsetInternal;
    layout.UBoolProperty_FieldMask = profile.ObjectLayout.UBoolPropertyFieldMask;
    FUnrealRuntime runtime;
    FEngineRuntime engineRuntime;
    runtime.SetOffsetOverrides(globals);
    bool success = runtime.Initialize(bridge, image, layout);
    std::fprintf(stderr, "Core runtime initialized=%d, arena used=%zu, bridge initialized=%d\n", success, arena.GetUsedBytes(), bridge.IsInitialized());
    FRemoteAddress engine = 0;
    const auto bootDeadline = FPlatformMisc::GetTimeMilliseconds() + 180000;
    while (success && process.IsAlive() && FPlatformMisc::GetTimeMilliseconds() < bootDeadline) {
        engine = memory.ReadPointer(module->BaseAddress + offsets.GlobalEngine);
        if (engine && memory.ReadPointer(memory.ReadPointer(engine) + offsets.EngineTickVirtualIndex * sizeof(FRemoteAddress)) == tick) break;
        FPlatformMisc::SleepMilliseconds(500);
    }
    const auto tickSlot = memory.ReadPointer(engine) + offsets.EngineTickVirtualIndex * sizeof(FRemoteAddress);
    if (success) success = engine && memory.ReadPointer(tickSlot) == tick;
    if (success) success = bridge.InstallPointerHook(tickSlot, EHookDispatchMode::PumpOnly, {}) != InvalidIndex;
    if (success) success = bridge.WaitForGameThreadPump(15000);
    if (success) {
        FGameThreadHoldScope hold(bridge);
        success = hold.IsHeld();
        if (success) {
            const auto object = runtime.GetObjectByIndex(1);
            success = object.GetName() == "Object";
            std::printf("Native FName conversion: %s\n", success ? "PASS" : "FAIL");
        }
        if (success) {
            engineRuntime.Initialize(runtime, false);
            const auto liveEngine = engineRuntime.GetEngine();
            success = liveEngine && liveEngine.GetName().starts_with("FortEngine_");
            std::printf("Live engine identification: %s\n", success ? "PASS" : "FAIL");
        }
        if (success) {
            success = runtime.RefreshVersionInfo() && runtime.GetVersionInfo().Changelist == profile.Changelist;
            std::printf("Native object lookup and virtual ProcessEvent: %s\n", success ? "PASS" : "FAIL");
        }
        if (success) {
            const auto text = "FortMacProbe" + std::to_string(process.GetProcessId()) + "T" + std::to_string(FPlatformMisc::GetTimeMilliseconds());
            success = runtime.FindName(text).ComparisonIndex == 0 && runtime.GetNameString(runtime.CreateName(text)) == text;
            std::printf("Native FName find/add modes: %s\n", success ? "PASS" : "FAIL");
        }
        if (success && travel) {
            success = engineRuntime.Initialize(runtime, false);
            const auto world = engineRuntime.GetWorld();
            const auto liveEngine = engineRuntime.GetEngine();
            const auto viewport = engineRuntime.GetGameViewportClient();
            std::printf("Live engine: %s, viewport: %s\n", liveEngine ? liveEngine.GetName().c_str() : "<none>", viewport ? viewport.GetName().c_str() : "<none>");
            std::printf("Current world: %s\n", world ? world.GetObject().GetName().c_str() : "<unresolved>");
            // Kismet accepts any UObject with a world context, including the live viewport.
            success = success && viewport && UWorld(viewport).ExecuteConsoleCommand("open Apollo_Terrain?listen");
            std::printf("Battle Royale travel command: %s\n", success ? "issued" : "FAILED");
        }
        if (success && console) {
            const auto viewport = engineRuntime.GetGameViewportClient();
            for (int index = 3; success && index < argc; ++index) {
                success = viewport && UWorld(viewport).ExecuteConsoleCommand(argv[index]);
                std::printf("Console command %s: %s (see client log)\n", argv[index], success ? "issued" : "FAILED");
            }
        }
        if (success && inspect) {
            for (const auto className : {"FortEngine", "FortGameInstance", "FortGameViewportClient", "World", "IpNetDriver", "GameModeBase", "FortGameModeAthena", "PlayerController", "GameplayStatics"}) {
                const auto cdo = runtime.GetClassDefaultObject(className);
                std::printf("Class %s: %s\n", className, cdo ? "found" : "missing");
                if (!cdo) continue;
                for (const auto prop : {"World", "GameInstance", "OwningGameInstance", "GameViewport", "AuthorityGameMode", "GameState", "NetDriver", "WorldContext", "ServerConnection", "NetDriverName", "DefaultPawnClass", "GameStateClass", "PlayerControllerClass", "PlayerStateClass"}) {
                    const auto p = cdo.FindProperty(prop);
                    if (p.IsValid()) std::printf("  property %s +0x%x size=%d\n", prop, p.Offset, p.ElementSize);
                }
                for (const auto fn : {"GetGameInstance", "GetGameState", "GetPlayerController", "SpawnObject", "BeginDeferredActorSpawnFromClass", "StartPlay", "StartMatch", "RestartPlayer", "Possess", "K2_GetPawn", "GetWorld"}) {
                    const auto f = cdo.FindFunction(fn);
                    if (f) std::printf("  function %s size=%d exec=0x%llx\n", fn, memory.Read<int32>(f.GetAddress() + layout.UStruct_PropertiesSize), memory.ReadPointer(f.GetAddress() + layout.UFunction_ExecFunction) - module->BaseAddress);
                }
                if (!std::strcmp(className, "IpNetDriver") || !std::strcmp(className, "World") || !std::strcmp(className, "FortGameInstance")) {
                    for (int slot = 60; slot < 145; ++slot) {
                        const auto fn = cdo.GetVirtualFunction(slot);
                        if (image.FindDeclaredFunctionStart(fn) == fn) std::printf("  vtable[%d]=0x%llx\n", slot, fn - module->BaseAddress);
                    }
                }
            }
            const auto viewport = engineRuntime.GetGameViewportClient();
            const auto world = engineRuntime.GetWorld();
            std::printf("Live viewport %s, world %s\n", viewport ? viewport.GetName().c_str() : "missing", world ? world.GetObject().GetName().c_str() : "missing");
        }
        if (success && inspectWorld) {
            const auto world = engineRuntime.GetWorld();
            const auto local = engineRuntime.GetLocalPlayer();
            const auto pc = local ? local.GetObjectProperty("PlayerController") : FObjectHandle{};
            const auto pawn = pc ? pc.GetObjectProperty("Pawn") : FObjectHandle{};
            const auto gm = world ? world.GetAuthorityGameMode() : FObjectHandle{};
            const auto gs = world ? world.GetGameState() : FObjectHandle{};
            const auto gi = engineRuntime.GetGameInstance();
            const auto registered = gi.GetArrayElementAsObject("RegisteredPlayers",0);
            std::printf("Registered player: %s; hero: %s\n",registered.GetFullName().c_str(),registered.GetObjectProperty("AthenaMenuHeroDef").GetFullName().c_str());
            const auto manager = memory.ReadPointer(gi.GetAddress() + 0x650);
            if (manager) std::printf("Native loading reason: %s; visible=%d\n", FStringConv::ToNarrow(runtime.ReadUnrealString(manager + 0x50)).c_str(), memory.Read<uint8>(manager + 0x40));
            std::printf("Net driver: 0x%llx\n", world.GetNetDriver().GetAddress());
            for (const auto& object : {pc, pawn}) {
                std::printf("Cosmetics on %s:\n", object.GetName().c_str());
                for (const auto prop : {"CosmeticLoadoutPC", "CosmeticLoadout", "PlayerCameraManager", "AcknowledgedPawn", "WorldInventory", "HeroType", "CharacterParts"}) {
                    const auto p = object.FindProperty(prop);
                    if (p.IsValid()) std::printf("  %s +%x size=%d value=%llx\n", prop, p.Offset, p.ElementSize, memory.Read<uint64>(object.GetAddress()+p.Offset));
                    if (p.IsValid() && (!std::strcmp(prop,"CosmeticLoadoutPC") || !std::strcmp(prop,"CosmeticLoadout"))) {
                        const auto type=memory.ReadPointer(p.PropertyAddress+0x78);
                        std::printf("    type: %s\n",runtime.MakeHandle(type).GetFullName().c_str());
                        for(auto field=memory.ReadPointer(type+layout.UStruct_ChildProperties);field;field=memory.ReadPointer(field+0x20)) {
                            const auto name=runtime.GetNameString(memory.Read<FName>(field+0x28));
                            const auto member=runtime.FindPropertyInStruct(type,name);
                            std::printf("    %s +%x size=%d value=%llx\n",name.c_str(),member.Offset,member.ElementSize,memory.Read<uint64>(object.GetAddress()+p.Offset+member.Offset));
                        }
                    }
                }
                for (const auto fn : {"ApplyCosmeticLoadout", "OnRep_CosmeticLoadout", "ServerChoosePart"}) {
                    const auto f = object.FindFunction(fn);
                    if (!f) continue;
                    std::printf("  %s parameters=%d\n", fn, memory.Read<int32>(f.GetAddress()+layout.UStruct_PropertiesSize));
                    for (auto field = memory.ReadPointer(f.GetAddress()+layout.UStruct_ChildProperties);field;field=memory.ReadPointer(field+0x20)) {
                        const auto name = runtime.GetNameString(memory.Read<FName>(field+0x28));
                        const auto p = runtime.FindPropertyInStruct(f.GetAddress(),name);
                        std::printf("    %s +%x size=%d\n",name.c_str(),p.Offset,p.ElementSize);
                    }
                }
            }
            for (const auto& object : {world.GetObject(), local, pc, pawn, gm, gs}) {
                if (!object) { std::printf("Live object: <missing>\n"); continue; }
                std::printf("Live object: %s\n", object.GetFullName().c_str());
                for (const auto prop : {"Role", "RemoteRole", "GamePhase", "MatchState", "PlayerState", "bReplicatedHasBegunPlay", "PlayerArray", "NumPlayers", "bIsLocalPlayerController", "bWorldIsReady", "bHasFinishedLoading", "bHasClientFinishedLoading", "bHasServerFinishedLoading", "bHasInitiallySpawned", "bHasStartedPlaying", "CurrentPlaylistInfo", "CurrentPlaylistData"}) {
                    const auto p = object.FindProperty(prop);
                    if (p.IsValid()) std::printf("  %s +0x%x = 0x%llx (size=%d; bool=%d mask=%02x byte=%d value=%d)\n", prop, p.Offset, memory.Read<uint64>(object.GetAddress() + p.Offset), p.ElementSize, p.bIsBitfield, p.FieldMask, p.ByteOffset, p.bIsBitfield ? object.GetBoolProperty(prop) : -1);
                    if (p.IsValid() && (!std::strcmp(prop, "Role") || !std::strcmp(prop, "bReplicatedHasBegunPlay") || !std::strcmp(prop, "bWorldIsReady"))) {
                        std::printf("  field layout:");
                        for (unsigned offset = 0x30; offset < 0x80; offset += 4) std::printf(" %02x:%08x", offset, memory.Read<uint32>(p.PropertyAddress + offset));
                        std::printf("\n");
                    }
                    if (p.IsValid() && !std::strcmp(prop, "CurrentPlaylistInfo")) {
                        const auto type = runtime.MakeHandle(memory.ReadPointer(p.PropertyAddress + 0x78));
                        std::printf("  playlist struct: %s\n", type ? type.GetFullName().c_str() : "missing");
                        for (const auto member : {"BasePlaylist", "OverridePlaylist", "PlaylistReplicationKey"}) {
                            const auto info = runtime.FindPropertyInStruct(type.GetAddress(), member);
                            if (info.IsValid()) std::printf("  member %s +0x%x size=%d\n", member, info.Offset, info.ElementSize);
                        }
                    }
                }
            }
            if (pawn) {
                const auto pos = AActor(pawn).GetActorLocation();
                std::printf("Pawn position: %f,%f,%f\n", pos.X, pos.Y, pos.Z);
            }
            for (const auto fn : {"ClientOnPawnSpawned", "ClientRestart", "OnRep_Pawn", "ServerSetClientHasFinishedLoading", "ServerLoadingScreenDropped", "ClientSetHUD", "SetLoadingScreenVisible", "HideLoadingScreen", "ClientHideLoadingScreen"}) {
                const auto f = pc.FindFunction(fn);
                if (f) std::printf("  controller function %s size=%d\n", fn, memory.Read<int32>(f.GetAddress() + layout.UStruct_PropertiesSize));
            }
            for (const auto& object : {local, engineRuntime.GetGameInstance(), pc, gm, gs}) {
                std::printf("Loading-related functions on %s:\n", object.GetName().c_str());
                for (auto type = object.GetClass().GetAddress(); type; type = memory.ReadPointer(type + layout.UStruct_SuperStruct)) {
                    for (auto field = memory.ReadPointer(type + layout.UStruct_Children); field; field = memory.ReadPointer(field + layout.UField_Next)) {
                        const auto f = runtime.MakeHandle(field);
                        const auto name = f.GetName();
                        if (name.find("Loading") != std::string::npos || name.find("Ready") != std::string::npos || name.find("PawnSpawned") != std::string::npos)
                            std::printf("  %s size=%d\n", name.c_str(), memory.Read<int32>(field + layout.UStruct_PropertiesSize));
                    }
                }

            }

        }
        if (success && prepare) {
            const auto world = engineRuntime.GetWorld();
            const auto pc = engineRuntime.GetLocalPlayer().GetObjectProperty("PlayerController");
            AFortGameModeAthena gm(world.GetAuthorityGameMode());
            AFortGameStateAthena gs(world.GetGameState());
            AFortPlaylistAthena playlist(runtime.FindObject("Playlist_DefaultSolo"));
            success = world && world.GetObject().GetName() == "Apollo_Terrain" && pc && gm && gs && playlist;
            if (success) {
                success = gm.SetupPlaylist(playlist) && gs.GetCurrentPlaylist().GetObject() == playlist.GetObject();
                std::printf("Solo playlist: %s\n", success ? "initialized and verified" : "FAILED");
            }
            if (success) {
                const auto klass=runtime.FindClass(profile.AssetPaths.PlayerPawnClassPath);
                success=klass && gm.GetObject().SetObjectProperty("DefaultPawnClass",klass);
                gs.SetWarmupCountdownEndTime(999999.0f);
                gs.SetAircraftStartTime(999999.0f);
                gm.GetObject().SetBoolProperty("bWorldIsReady", true);
                pc.SetBoolProperty("bHasClientFinishedLoading", true);
                pc.SetBoolProperty("bIsDisconnecting", false);
                std::printf("Calling ServerReadyToStartMatch (parameter bytes=%d)\n", memory.Read<int32>(pc.FindFunction("ServerReadyToStartMatch").GetAddress() + layout.UStruct_PropertiesSize));
                pc.InvokeFunction("ServerReadyToStartMatch");
                std::printf("Calling StartMatch\n");
                gm.StartMatch();
                std::printf("Calling RestartPlayer; client alive=%d\n", process.IsAlive());
                FRemoteAddress controller = pc.GetAddress();
                gm.GetObject().InvokeFunction("RestartPlayer", &controller, sizeof(controller));
                const auto pawn = pc.GetObjectProperty("Pawn");
                std::printf("RestartPlayer pawn: %s; match state: %s\n", pawn ? pawn.GetFullName().c_str() : "<none>", gm.GetMatchState().c_str());
                success = bool(pawn);
            }
        }
        if (success && spawn) {
            const auto world = engineRuntime.GetWorld();
            const auto pc = engineRuntime.GetLocalPlayer().GetObjectProperty("PlayerController");
            const auto gm = world.GetAuthorityGameMode();
            auto klass = runtime.FindClass(profile.AssetPaths.PlayerPawnClassPath);
            if (!klass) klass = runtime.FindClass("PlayerPawn_Athena_C");
            if (!klass) klass = runtime.FindClass(profile.AssetPaths.PlayerPawnFallbackClass);
            success = world && world.GetObject().GetName() == "Apollo_Terrain" && pc && klass;
            std::printf("Spawn prerequisites: world=%s, controller=%d, class=%d\n", world.GetObject().GetName().c_str(), bool(pc), bool(klass));
            if (success) {
                std::printf("Spawning local pawn class %s\n", klass.GetFullName().c_str());
                if (!world.GetNetDriver()) {
                    const auto name = runtime.CreateName("GameNetDriver");
                    uint64 bits; std::memcpy(&bits, &name, sizeof(bits));
                    const auto driver = bridge.CallFunction(module->BaseAddress + 0x7043dd0, {engine,world.GetAddress(),bits});
                    const auto collections = memory.ReadPointer(world.GetAddress()+0x158);
                    const auto count = memory.Read<int32>(world.GetAddress()+0x160);
                    if (driver && collections && count>0 && count<=8) {
                        memory.Write<FRemoteAddress>(world.GetAddress()+0x38,driver);
                        for(int i=0;i<count;++i) {
                            const auto item=collections+i*0x78;
                            const auto type=memory.Read<uint8>(item);
                            if(type==0 || type==2) memory.Write<FRemoteAddress>(item+0x10,driver);
                        }
                        std::printf("Restored driver in level collections: 0x%llx\n",driver);
                    }
                }
                gm.SetObjectProperty("DefaultPawnClass", klass);
                const auto existing = pc.GetObjectProperty("Pawn");
                if (existing) AActor(existing).DestroyActor();
                const auto starts = world.GetAllActorsOfClass(runtime.FindClass("FortPlayerStartWarmup"));
                const auto location = starts.empty() ? profile.FallbackSpawnLocation : AActor(starts.front()).GetActorLocation();
                std::printf("Warmup starts=%zu, selected location=%f,%f,%f\n", starts.size(), location.X, location.Y, location.Z);
                const auto transform = FTransform::FromLocation(location);
                const auto pawn = world.BeginDeferredSpawnActor(klass, transform);
                std::printf("Deferred pawn: %s\n", pawn ? pawn.GetFullName().c_str() : "FAILED");
                success = pawn && world.FinishSpawningActor(pawn, transform);
                if (success) {
                    FRemoteAddress target = pawn.GetAddress();
                    success = pc.InvokeFunction("Possess", &target, sizeof(target));
                    std::printf("Possessed local pawn: %s\n", pc.GetObjectProperty("Pawn") == pawn ? "PASS" : "FAIL");
                    success = success && pc.GetObjectProperty("Pawn") == pawn;
                    if (success) {
                        AFortGameStateAthena gs(world.GetGameState());
                        AFortPlaylistAthena playlist(runtime.FindObject("Playlist_DefaultSolo"));
                        AFortGameModeAthena(gm).SetupPlaylist(playlist);
                        gs.SetGamePhase(EAthenaGamePhase::Warmup);
                        gs.SetWarmupCountdownEndTime(999999.0f);
                        gs.SetAircraftStartTime(999999.0f);
                        gs.SetPlayersLeft(1);
                        AFortPlayerPawnAthena player(pawn);
                        player.RemoveMinimumClamps();
                        player.SetMaxHealth(100.0f);
                        player.SetHealth(100.0f);
                        player.SetMaxShield(100.0f);
                        player.SetMovementMode(EMovementMode::Walking, 0);
                        player.SetActorHiddenInGame(false);
                        // Optional loaded locker character; production uses start.js/profile selections.
                        const char* characterId = std::getenv("FORT_MAC_MATCH_CHARACTER");
                        if (characterId && *characterId) {
                            const auto character = runtime.FindObject(characterId, runtime.FindClass("AthenaCharacterItemDefinition"));
                            if (character) {
                                const auto type = runtime.FindObject("/Script/FortniteGame.FortAthenaLoadout");
                                const auto member = runtime.FindPropertyInStruct(type.GetAddress(), "Character");
                                for (const auto& item : {pc, pawn}) {
                                    const auto prop = item.FindProperty(item == pc ? "CosmeticLoadoutPC" : "CosmeticLoadout");
                                    if (prop.IsValid() && member.IsValid() && member.ElementSize == 8 && member.Offset + 8 <= prop.ElementSize)
                                        memory.Write<FRemoteAddress>(item.GetAddress() + prop.Offset + member.Offset, character.GetAddress());
                                }
                                pawn.InvokeFunction("OnRep_CosmeticLoadout");
                                pawn.InvokeFunction("ApplyCosmeticLoadout");
                                std::printf("Applied loaded character definition %s (rendering must be checked)\n", characterId);
                            }
                        }
                        pc.SetBoolProperty("bHasClientFinishedLoading", true);
                        pc.SetBoolProperty("bIsDisconnecting", false);
                        pc.SetBoolProperty("bHasServerFinishedLoading", true);
                        pc.SetBoolProperty("bHasInitiallySpawned", true);
                        pc.InvokeFunction("OnRep_bHasServerFinishedLoading");
                        const auto ps = pc.GetObjectProperty("PlayerState");
                        ps.SetBoolProperty("bHasFinishedLoading", true);
                        ps.SetBoolProperty("bHasStartedPlaying", true);
                        ps.InvokeFunction("OnRep_bHasStartedPlaying");
                        pc.InvokeFunction("ClientRestart", &target, sizeof(target));
                        pc.InvokeFunction("ClientOnPawnSpawned");
                        pc.InvokeFunction("ServerLoadingScreenDropped");
                        std::printf("Local restart notified; health=%f\n", player.GetHealth());
                    }
                }
            }
        }
    }
    if (success && travel) {
        const auto deadline = FPlatformMisc::GetTimeMilliseconds() + 120000;
        success = false;
        while (process.IsAlive() && FPlatformMisc::GetTimeMilliseconds() < deadline) {
            {
                FGameThreadHoldScope hold(bridge, 3000);
                if (hold.IsHeld()) {
                    const auto world = engineRuntime.GetWorld();
                    if (world && world.GetObject().GetName() == "Apollo_Terrain") {
                        const auto mode = world.GetAuthorityGameMode();
                        std::printf("Battle Royale world loaded; authority game mode: %s\n", mode ? mode.GetClass().GetName().c_str() : "<none>");
                        success = bool(mode);
                        break;
                    }
                }
            }
            FPlatformMisc::SleepMilliseconds(500);
        }
    }
    bridge.Shutdown();
    // Let any invocation already past the restored entry finish before freeing its stub.
    FPlatformMisc::SleepMilliseconds(500);
    std::printf("Mac engine probe: %s; %s.\n", success ? "PASS" : "FAIL", travel || prepare || spawn || console ? "gameplay diagnostic; matchmaking untested" : "inspection only");
    return success ? 0 : 1;
}

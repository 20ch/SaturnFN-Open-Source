#include "FortniteGame/Public/Gameplay/FortMapRendering.h"
#include "FortniteGame/Public/AI/FortAIWorldQuery.h"
#include "FortniteGame/Public/Gameplay/FortMapPopulation.h"
#include "FortniteGame/Public/AI/FortAthenaAI.h"
#include "FortniteGame/Public/AI/FortAIPlayerActions.h"
#include "FortniteGame/Public/AI/FortAIPlayerRules.h"
#include "FortniteGame/Public/Gameplay/FortAircraft.h"
#include "FortniteGame/Public/Gameplay/FortLoot.h"
#include "FortniteGame/Public/Gameplay/FortPickupRules.h"
#include "FortniteGame/Public/Gameplay/FortServerGameplay.h"
#include "FortniteGame/Public/Gameplay/FortBuildingGrid.h"
#include "FortniteGame/Public/Gameplay/FortKillFeed.h"
#include "FortniteGame/Public/Gameplay/FortXPEvents.h"
#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "FortniteGame/Public/Gameplay/FortVehicleInteraction.h"
#include "FortniteGame/Public/Gameplay/FortAbilitySet.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Gameplay/FortHarvesting.h"
#include "FortniteGame/Public/Player/FortPlayerBootstrap.h"
#include "FortniteGame/Public/Player/FortPlayerLifecycle.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "FortniteGame/Public/Athena/FortGameModeAthena.h"
#include "FortniteGame/Public/Gameplay/FortArena.h"
#include "Runtime/CoreUObject/Public/UObject/UnrealRuntime.h"
#include "Runtime/RemoteProcess/Public/ProcessAttachment.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"
#include "Runtime/Engine/Public/Engine/World.h"
#include "MacPerformance.h"
#include <algorithm>
#include <cstdio>
#include <cstring>
#include <cmath>
#include <sstream>
#include <chrono>
#include <functional>
#include <map>
#include <thread>

// PID-guarded reflection diagnostics for the verified Mac build. Commands:
//   members:<Class>:<filter,...>   properties and functions of a class hierarchy
//   live:<gamestate|gamemode|pc|pawn|playerstate|mapinfo|inventory|object path>:<filter,...>
//   find:<object path>             resolve an object and print its class
//   instances:<Class>:<limit>      live (non-default) instances of a class
//   foundations:<limit>           building streaming state nearest the local pawn
//   netmode                       world's client/server classification
//   levels:<filter>               loaded/visible streaming levels
//   foundation-audit[:<limit>]    every foundation grouped by enable/streaming state, proxies, unloaded levels
//   flood-level                   water level, FloodLevel curve row and its values, minimap textures, level tags
//   levelactors:<filter>:<limit>  detailed building meshes and LOD parents
//   sync-map-rendering            changes proxy visibility with the host fix
//   sync-minimap                  prepares the local minimap and full map with the host fix
//   test-map-startup              calls the patched map tick before a world exists
//   discovery-state[:all]         discovered map locations of the local controller
//   vtable-range:<object>:<first>:<count>, raw:<object>:<hex offset>:<hex size>,
//   enum:<path>, fname:<hex index>, function:<name>  native layout lookups
//   harvest-fixture:<0|1|2>[:filter] teleports the pawn beside a harvestable actor
//   test-harvesting               swings the pickaxe for five seconds, prints inventory
//   test-resource-limit:<0|1|2>   fills a resource stack and checks one excess grant
//   sync-vehicle-hud             synchronizes the local speed/fuel widget
//   gameplay-fixture             grants wood, minis, big shields and a medkit
//   test-pickup-world            immediate chest toss, plain inventory drops, spread and gravity
//   test-consumable:<item>[:shield:health:milliseconds:cancel] tests native use/interrupt
//   test-splash[:build|pawn|pawn-overlap] real chug splash against terrain, a floor or pawn collision
//   watch-splash[:<ms>]           logs each thrown chug splash: spawn, hits, overlaps, stops, upward bounces
//   test-edits:native[:rapid]     native edits, rebuilding visuals, health/team and stale-end isolation
//   test-sniper[:<WID>]           human scope ownership and real sniper damage on a temporary wall
//   test-launch-pad              native pad placement on an existing floor and automatic paid support
//   test-building-visuals         native placement/death animation and NPC scope visibility
//   test-building-overlap         a second request for an occupied grid spot places nothing (needs --with-host)
//   test-emote-movement[:EID]      traversal emote, native fire cancellation, restored movement
//   test-emote[:EID]               any emote (ported ones too): server play, running montage, 1P/3P music, movement, swing stop
//   spawn-niagara:<object path>    load and activate a native Niagara system in the current world
//   spawn-emitter:<path>[:ahead:up:scale] spawns a Cascade particle system in front of the local camera
//   test-emote-loop:EID[:s[:shot]] the emote loops until a pickaxe swing: same montage, wraps, music, effects and props listed
//   lobby-emote:EID[:F|M[:s[:shot]]] the lobby hero plays the emote montage: loop, sounds, effects, props, then Montage_Stop
//   schema-dump:<file>             every native class, struct (own properties, types, offsets) and enum (names) as JSON lines
//   test-damage-overlay           damaged temporary wall keeps its main mesh without the black overlay
//   damage-overlay-state          materials and render data of nearby damage overlays
//   test-hit-wobble[:<ms>[:<png>]] one swing at the building under the crosshair: no wobble offset at Low material quality
//   cpd:<index>:<value>[:...]:<png> custom primitive data on the building under the crosshair, captured, then restored
//   spawn-wall[:<class>]          temporary wood wall 2.5 m in front of the pawn, facing it
//   goto:<x>:<y>:<z>              teleports the pawn
//   test-ai-player-actions        bot chest opening, paid construction and real obstacle damage
//   test-ai-navigation           anticipated storm rotation around a temporary unbreakable wall
//   test-ai-bot-combat[:teams|:rotating|:measure]  autonomous Phoebe damage on a temporary floor; :measure times the first shot and rate of fire
//   test-ai-ramp                  heights around a bot-built ramp at yaw 0: its pivot and rise direction
//   test-ai-player-scenario       host-driven chest search, retreat/cover and storm escape
//   bot-visuals[:<limit>[:montages]] character part meshes, CharacterData and optional active montages
//   bot-motion[:<limit>]          tick, collision and pose state of the nearest AI pawns, then 3 s of capsule/pose updates
//   bot-inventory[:<limit>]       items of the nearest AI controllers with their drop-on-death flags
//   bot-death[:handle|cue|tornoff|self] native ForceKill of the nearest AI pawn (or the local pawn), then 4 s of its death state
//   weapon-trace[:fix|:clear]     weapon-channel trace through the nearest AI pawns ("fix" enables their query collision, "clear" removes it)
//   replace-health                health of a wall after the native edit replacement, by the piece's team
//   test-sniper-pawn[:<WID>[:<cm>]] rifle then scoped sniper shots (up to 5) at a frozen player bot on a private floor, projectile path
//   test-gun-hits[:<WID>[:<cm>]]  real shots at the nearest bot, without then with query collision on its mesh
//   test-building-life            a piece placed, edited and broken through the host, with what the game shows; another team's piece refused
//   test-building-life:edit-rejection    delayed edit refusal preserves the current grid
//   watch-build-preview[:<ms>]    equips the wall through the host and prints each change of the local build preview
//   owner:<Name,...>              classes, structs and functions declaring a property of that name
//   shuffle-seed                  the locker shuffle seed of the athena profile (random loading screen, etc.)
//   test-zipline                  native entry, movement and jump exit
//   set-vitals:<health>:<shield>   prepares consumable scenarios
//   object-call:<hex RVA>         calls a native getter without arguments and names the returned object
//   console:<command>             runs a console command in the game viewport (e.g. disconnect)
//   test-quality-settings         applies a menu quality level, checks CVar priority, then restores without saving
//   return-to-menu                sends the local player back to the lobby (host leave fallback)
//   test-death-ui:<place>:<total> sends a result and enters spectating (dead player only)
//   test-disguise                 booth disguise unseen beside a guard; lost with its outfit on a hit dealt or taken
//   enter-booth, disguise-state   phantom booth disguise; disguise items, tags, outfit and nearby guards
//   goto-guard[:<cm>[:<name>[:<class>]]] in front of the nearest guard (or pawn class), facing it, damage enabled
//   aim-guard[:<class>], fire[:<ms>|:start|:stop] camera on the nearest guard's chest; trigger held
//   watch-events[:<ms>]           Event.Damage.* gameplay events received by ability systems while the game runs
//   ability-specs[:<filter>]      the local player's granted abilities; script-bytes:<Class>:<Function> raw bytecode
namespace
{
    FUnrealRuntime Runtime;
    FEngineRuntime Engine;
    FObjectLayout Layout;
    int TestFailures = 0;
    bool bHostDrivesAI = false;
    // Work that must observe the game running, after the command hold ends.
    std::vector<std::function<void()>> AfterRelease;
    FFortNativeGameplayFunctions NativeGameplay;
    FFortActorReveals ActorReveals;
    FFortInventoryLookup InventoryLookup;

    std::vector<std::string> Split(const std::string& Text, char Separator)
    {
        std::vector<std::string> Parts;
        std::stringstream Stream(Text);
        for (std::string Part; std::getline(Stream, Part, Separator);) Parts.push_back(Part);
        return Parts;
    }

    std::string Lower(std::string Text)
    {
        std::transform(Text.begin(), Text.end(), Text.begin(), [](unsigned char C) { return std::tolower(C); });
        return Text;
    }

    bool Matches(const std::string& Name, const std::vector<std::string>& Filters)
    {
        if (Filters.empty()) return true;
        const auto Value = Lower(Name);
        for (const auto& Filter : Filters)
            if (!Filter.empty() && Value.find(Lower(Filter)) != std::string::npos) return true;
        return false;
    }

    std::string FieldTypeName(FRemoteAddress Field)
    {
        const auto& Memory = Runtime.GetMemory();
        const auto FieldClass = Memory.ReadPointer(Field + 0x08);
        auto Type = FieldClass ? Runtime.GetNameString(Memory.Read<FName>(FieldClass)) : std::string("?");
        if (Type == "StructProperty" || Type == "ObjectProperty" || Type == "ClassProperty" || Type == "SoftObjectProperty" ||
            Type == "WeakObjectProperty") {
            const auto Inner = Runtime.MakeHandle(Memory.ReadPointer(Field + 0x78));
            if (Inner) Type += "<" + Inner.GetName() + ">";
        } else if (Type == "ArrayProperty") {
            const auto Inner = Memory.ReadPointer(Field + 0x78);
            if (Inner) Type += "<" + FieldTypeName(Inner) + ">";
        }
        return Type;
    }

    // A property type as JSON, with the inner types, struct, class and enum it names (FProperty is 0x78 bytes here).
    std::string FieldTypeJson(FRemoteAddress Field)
    {
        const auto& Memory = Runtime.GetMemory();
        const auto FieldClass = Memory.ReadPointer(Field + 0x08);
        const auto Type = FieldClass ? Runtime.GetNameString(Memory.Read<FName>(FieldClass)) : std::string("?");
        const auto ObjectName = [&](int32 Offset) {
            const auto Object = Runtime.MakeHandle(Memory.ReadPointer(Field + Offset));
            return Object ? Object.GetPathName() : std::string();
        };
        std::string Json = "{\"type\":\"" + Type + "\"";
        if (Type == "StructProperty") Json += ",\"struct\":\"" + ObjectName(0x78) + "\"";
        else if (Type == "ByteProperty") Json += ",\"enum\":\"" + ObjectName(0x78) + "\"";
        else if (Type == "EnumProperty") Json += ",\"inner\":" + FieldTypeJson(Memory.ReadPointer(Field + 0x78)) + ",\"enum\":\"" + ObjectName(0x80) + "\"";
        else if (Type == "ArrayProperty" || Type == "SetProperty") Json += ",\"inner\":" + FieldTypeJson(Memory.ReadPointer(Field + 0x78));
        else if (Type == "MapProperty") Json += ",\"inner\":" + FieldTypeJson(Memory.ReadPointer(Field + 0x78)) + ",\"value\":" + FieldTypeJson(Memory.ReadPointer(Field + 0x80));
        else if (Type == "ObjectProperty" || Type == "WeakObjectProperty" || Type == "LazyObjectProperty" || Type == "SoftObjectProperty" || Type == "InterfaceProperty")
            Json += ",\"class\":\"" + ObjectName(0x78) + "\"";
        else if (Type == "ClassProperty" || Type == "SoftClassProperty") Json += ",\"class\":\"" + ObjectName(0x78) + "\",\"metaClass\":\"" + ObjectName(0x80) + "\"";
        return Json + "}";
    }

    // One JSON line per native UClass and UScriptStruct: own properties in declaration order (the order tagged and
    // unversioned serialization walk), with offsets, sizes, array dimensions and flags.
    void DumpSchemas(const std::string& File)
    {
        const auto& Memory = Runtime.GetMemory();
        std::FILE* Out = std::fopen(File.c_str(), "w");
        if (!Out) { std::printf("  cannot write %s\n", File.c_str()); ++TestFailures; return; }
        int32 Written = 0;
        for (int32 Index = 0, Count = Runtime.GetObjectCount(); Index < Count; ++Index) {
            const auto Object = Runtime.GetObjectByIndex(Index);
            if (!Object || !Object.GetClass()) continue;
            const auto Kind = Object.GetClass().GetName();
            // Native functions too: blueprints call them with their exact parameter list (ported bytecode must match it).
            if (Kind != "Class" && Kind != "ScriptStruct" && Kind != "Enum" && Kind != "Function") continue;
            const auto Path = Object.GetPathName();
            if (Path.rfind("/Script/", 0) != 0) continue;
            if (Kind == "Enum") {
                // UEnum::Names (TArray<TPair<FName, int64>>) follows UField and CppType: the names tagged properties write.
                const auto Names = Memory.Read<FScriptArrayView>(Object.GetAddress() + 0x40);
                std::fprintf(Out, "{\"path\":\"%s\",\"kind\":\"Enum\",\"names\":[", Path.c_str());
                for (int32 Name = 0; Name < Names.ArrayNum && Name < 4096; ++Name)
                    std::fprintf(Out, "%s[\"%s\",%lld]", Name ? "," : "", Runtime.GetNameString(Memory.Read<FName>(Names.Data + Name * 16)).c_str(),
                        static_cast<long long>(Memory.Read<int64>(Names.Data + Name * 16 + 8)));
                std::fprintf(Out, "]}\n");
                ++Written;
                continue;
            }
            const auto Super = Runtime.MakeHandle(Memory.ReadPointer(Object.GetAddress() + Layout.UStruct_SuperStruct));
            std::fprintf(Out, "{\"path\":\"%s\",\"kind\":\"%s\",\"super\":\"%s\",\"size\":%d,\"properties\":[", Path.c_str(), Kind.c_str(),
                Super ? Super.GetPathName().c_str() : "", Memory.Read<int32>(Object.GetAddress() + Layout.UStruct_PropertiesSize));
            bool First = true;
            for (auto Field = Memory.ReadPointer(Object.GetAddress() + Layout.UStruct_ChildProperties); Field; Field = Memory.ReadPointer(Field + 0x20)) {
                std::fprintf(Out, "%s{\"name\":\"%s\",\"field\":%s,\"offset\":%d,\"size\":%d,\"arrayDim\":%d,\"flags\":\"%llx\"}", First ? "" : ",",
                    Runtime.GetNameString(Memory.Read<FName>(Field + 0x28)).c_str(), FieldTypeJson(Field).c_str(),
                    Memory.Read<int32>(Field + Layout.UProperty_Offset_Internal), Memory.Read<int32>(Field + Layout.UProperty_ElementSize),
                    Memory.Read<int32>(Field + Layout.UProperty_ArrayDim), static_cast<unsigned long long>(Memory.Read<uint64>(Field + Layout.UProperty_PropertyFlags)));
                First = false;
            }
            std::fprintf(Out, "]}\n");
            ++Written;
        }
        std::fclose(Out);
        std::printf("  %d schemas written to %s\n", Written, File.c_str());
    }

    void DumpValue(FRemoteAddress Address, int32 Size)
    {
        const auto& Memory = Runtime.GetMemory();
        std::printf(" =");
        for (int32 Offset = 0; Offset < std::min(Size, 32); Offset += 8) {
            const auto Value = Memory.Read<uint64>(Address + Offset);
            if (Size - Offset >= 8) std::printf(" %016llx", Value);
            else std::printf(" %0*llx", (Size - Offset) * 2, Value & ((1ull << ((Size - Offset) * 8)) - 1));
        }
        if (Size == 8) {
            const auto Object = Runtime.MakeHandle(Memory.ReadPointer(Address));
            if (Object && Object.GetClass()) std::printf(" (%s)", Object.GetFullName().c_str());
        }
        if (Size == 4) std::printf(" (f=%g i=%d)", Memory.Read<float>(Address), Memory.Read<int32>(Address));
    }

    void DumpMembers(FRemoteAddress Struct, const std::vector<std::string>& Filters, FRemoteAddress Instance)
    {
        const auto& Memory = Runtime.GetMemory();
        for (auto Current = Struct; Current; Current = Memory.ReadPointer(Current + Layout.UStruct_SuperStruct)) {
            const auto Owner = Runtime.MakeHandle(Current);
            for (auto Field = Memory.ReadPointer(Current + Layout.UStruct_ChildProperties); Field; Field = Memory.ReadPointer(Field + 0x20)) {
                const auto Name = Runtime.GetNameString(Memory.Read<FName>(Field + 0x28));
                if (!Matches(Name, Filters)) continue;
                const auto Offset = Memory.Read<int32>(Field + Layout.UProperty_Offset_Internal);
                const auto Size = Memory.Read<int32>(Field + Layout.UProperty_ElementSize);
                std::printf("  [%s] %s %s +0x%x size=%d", Owner.GetName().c_str(), FieldTypeName(Field).c_str(), Name.c_str(), Offset, Size);
                // FBoolProperty: FieldSize, ByteOffset, ByteMask, FieldMask follow the 0x78-byte FProperty.
                if (FieldTypeName(Field) == "BoolProperty") std::printf(" mask=0x%02x", Memory.Read<uint8>(Field + 0x7a));
                if (Instance) {
                    DumpValue(Instance + Offset, Size);
                    if (FieldTypeName(Field) == "BoolProperty")
                        std::printf(" (bool=%d)", Runtime.MakeHandle(Instance).GetBoolProperty(Name));
                }
                std::printf("\n");
            }
            if (Instance) continue;
            for (auto Field = Memory.ReadPointer(Current + Layout.UStruct_Children); Field; Field = Memory.ReadPointer(Field + Layout.UField_Next)) {
                const auto Function = Runtime.MakeHandle(Field);
                const auto Name = Function.GetName();
                if (!Matches(Name, Filters) || Function.GetClass().GetName() != "Function") continue;
                std::printf("  [%s] fn %s size=%d flags=%08x exec=0x%llx (", Owner.GetName().c_str(), Name.c_str(),
                    Memory.Read<int32>(Field + Layout.UStruct_PropertiesSize), Memory.Read<uint32>(Field + Layout.UFunction_FunctionFlags),
                    Memory.ReadPointer(Field + Layout.UFunction_ExecFunction) - Runtime.GetImage().GetBaseAddress());
                for (auto Param = Memory.ReadPointer(Field + Layout.UStruct_ChildProperties); Param; Param = Memory.ReadPointer(Param + 0x20)) {
                    std::printf("%s %s@%d/%d flags=%llx, ", FieldTypeName(Param).c_str(), Runtime.GetNameString(Memory.Read<FName>(Param + 0x28)).c_str(),
                        Memory.Read<int32>(Param + Layout.UProperty_Offset_Internal), Memory.Read<int32>(Param + Layout.UProperty_ElementSize),
                        Memory.Read<uint64>(Param + Layout.UProperty_PropertyFlags));
                }
                std::printf(")\n");
            }
        }
    }

    FObjectHandle LiveObject(const std::string& Which);

    FObjectHandle CrashPadDefinition()
    {
        return FortAssets::LoadAssetPath(Runtime, "/Game/Athena/Items/Consumables/AppleSun/WID_Athena_AppleSun.WID_Athena_AppleSun",
            Runtime.FindClass("FortWorldItemDefinition"));
    }

    // Lets the game (and the host's tick) run, then holds the game thread again.
    bool RunGame(uint64 Milliseconds)
    {
        auto& Bridge = Runtime.GetBridge();
        Bridge.EndGameThreadHold();
        const auto Until = FPlatformMisc::GetTimeMilliseconds() + Milliseconds;
        while (FPlatformMisc::GetTimeMilliseconds() < Until) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
        return Bridge.BeginGameThreadHold(5000);
    }

    // The crash pad passives granted to the pawn's ability system, one per spec.
    std::vector<FObjectHandle> CrashPadPassives()
    {
        std::vector<FObjectHandle> Passives;
        const auto ASC = LiveObject("asc");
        const auto Spec = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpec");
        const auto Container = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpecContainer");
        if (!ASC || !Spec || !Container) return Passives;
        const auto Items = Runtime.FindPropertyInStruct(Container.GetAddress(), "Items");
        const auto Ability = Runtime.FindPropertyInStruct(Spec.GetAddress(), "Ability");
        const auto Instances = Runtime.FindPropertyInStruct(Spec.GetAddress(), "ReplicatedInstances");
        const auto Address = ASC.GetPropertyAddress("ActivatableAbilities");
        const auto Size = Runtime.GetMemory().Read<int32>(Spec.GetAddress() + Layout.UStruct_PropertiesSize);
        if (!Address || !Items.IsValid() || !Ability.IsValid() || !Instances.IsValid() || Size != 0xc0) return Passives;
        const auto Array = Runtime.GetMemory().Read<FScriptArrayView>(Address + Items.Offset);
        for (int32 Index = 0; Index < Array.ArrayNum && Index < 4096; ++Index) {
            const auto Entry = Array.Data + static_cast<uint64>(Index) * Size;
            if (Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Entry + Ability.Offset)).GetName() != "Default__GA_Athena_AppleSun_Passive_C") continue;
            const auto List = Runtime.GetMemory().Read<FScriptArrayView>(Entry + Instances.Offset);
            Passives.push_back(List.ArrayNum > 0 && List.ArrayNum < 8 ? Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(List.Data)) : FObjectHandle());
        }
        return Passives;
    }

    // Drops the pawn from 15 m: 1 when a passive offers the jump prompt during the
    // fall, 0 when none does, -1 when the game thread could not be held again.
    int CrashPadPromptWhileFalling()
    {
        const auto Pawn = LiveObject("pawn");
        AActor(Pawn).TeleportTo(AActor(Pawn).GetActorLocation() + FVector(0, 0, 1500), {});
        int Prompted = 0;
        for (int Sample = 0; Sample < 16; ++Sample) {
            if (!RunGame(150)) return -1;
            for (const auto& Passive : CrashPadPassives()) Prompted |= Passive.GetBoolProperty("CanAirbagByJumping");
        }
        return RunGame(1000) ? Prompted : -1;
    }

    // The first actor hit by a 15 m visibility trace from the player's eyes, or
    // from the camera that weapon shots trace from.
    FObjectHandle CrosshairActor(bool bFromCamera = false)
    {
        struct { FVector Location; FRotator Rotation; } Eyes{};
        LiveObject("pc").InvokeFunction("GetActorEyesViewPoint", &Eyes, sizeof(Eyes));
        if (bFromCamera) LiveObject("pc").GetObjectProperty("PlayerCameraManager").InvokeFunction("GetCameraLocation", &Eyes.Location, sizeof(Eyes.Location));
        const float Pitch = Eyes.Rotation.Pitch * 0.0174532925f, Yaw = Eyes.Rotation.Yaw * 0.0174532925f;
        const FVector End(Eyes.Location.X + std::cos(Pitch) * std::cos(Yaw) * 1500,
            Eyes.Location.Y + std::cos(Pitch) * std::sin(Yaw) * 1500, Eyes.Location.Z + std::sin(Pitch) * 1500);
        std::vector<uint8> Params(248);
        const auto World = LiveObject("pawn").GetAddress();
        std::memcpy(Params.data(), &World, 8);
        std::memcpy(Params.data() + 8, &Eyes.Location, 12);
        std::memcpy(Params.data() + 20, &End, 12);
        Params[33] = 1; Params[200] = 1;
        Runtime.GetClassDefaultObject("KismetSystemLibrary").InvokeFunction("LineTraceSingle", Params.data(), Params.size());
        int32 Index; std::memcpy(&Index, Params.data() + 60 + 0x6c, 4);
        return Params[240] ? Runtime.GetObjectByIndex(Index) : FObjectHandle{};
    }

    // Walks the invulnerable pawn into the highest visible phantom booth and lets
    // its native ability run. Returns the booth when the pawn left it disguised.
    FObjectHandle EnterPhantomBooth()
    {
        const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
        const FFortInventory Items{AFortPlayerControllerAthena(PC)};
        FObjectHandle Booth;
        for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("B_HidingProp_PhantomBooth_C")))
            if (!Actor.GetBoolProperty("bHidden") && (!Booth || AActor(Actor).GetActorLocation().Z > AActor(Booth).GetActorLocation().Z)) Booth = Actor;
        if (!Pawn || !Booth) return {};
        AFortPlayerPawnAthena(Pawn).SetHealth(100); AFortPlayerPawnAthena(Pawn).SetShield(100);
        AFortPlayerPawnAthena(Pawn).SetCanBeDamaged(false);
        AActor(Pawn).TeleportTo(AActor(Booth).GetActorLocation() + RotateVector(AActor(Booth).GetActorRotation(), FVector(200,0,100)), {});
        AFortPlayerPawnAthena(Pawn).SetMovementMode(EMovementMode::Walking, 0);
        Pawn.GetObjectProperty("CharacterMovement").InvokeFunction("StopMovementImmediately");
        if (!RunGame(1500)) return {};
        const auto CallPawn = [&](const char* Name) {
            const auto Function = Booth.FindFunction(Name);
            auto Buffer = FortAssets::MakeParameters(Runtime, Function);
            const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), "InteractingPawn");
            const auto Address = Pawn.GetAddress();
            if (!FortAssets::FitsIn(Buffer, Field, sizeof(Address))) return false;
            std::memcpy(Buffer.data() + Field.Offset, &Address, sizeof(Address));
            const auto Result = Runtime.FindPropertyInStruct(Function.GetAddress(), "ReturnValue");
            const bool Called = Booth.InvokeFunctionHandle(Function, Buffer.data(), Buffer.size());
            return Called && (!Result.IsValid() || Buffer[Result.Offset]);
        };
        std::printf("  booth=%s faction=%s role=%u canInteract=%d items=%d\n", Booth.GetName().c_str(),
            Runtime.GetNameString(Booth.GetProperty<FName>("Faction")).c_str(), Booth.GetProperty<uint8>("Role"), CallPawn("BlueprintCanInteract"), Items.GetItemCount());
        std::printf("  invoked=%d\n", CallPawn("BlueprintOnInteract"));
        if (!RunGame(8000)) return {};
        std::printf("  hiding=%d items=%d hidden=%d mode=%u\n", Booth.GetArrayProperty("HidingPlayers").ArrayNum,
            Items.GetItemCount(), Pawn.GetBoolProperty("bHidden"), Pawn.GetObjectProperty("CharacterMovement").GetProperty<uint8>("MovementMode"));
        bool Disguised = false;
        for(int I=0;I<Items.GetItemCount();++I) {
            const auto Name = Items.GetItemAt(I).ItemDefinition.GetName();
            std::printf("  item=%s\n", Name.c_str());
            Disguised |= Name.starts_with("AGID_Disguise_");
        }
        return Disguised && !Pawn.GetBoolProperty("bHidden") && !Booth.GetArrayProperty("HidingPlayers").ArrayNum ? Booth : FObjectHandle{};
    }

    struct FDamageEvent { std::string Tag; FObjectHandle On, Instigator, Target; };

    // Lets the game run while the ability systems' HandleGameplayEvent (vtable
    // +0x690, which UAbilitySystemBlueprintLibrary::SendGameplayEventToActor
    // calls) records each Event.Damage.* event. False when the hold failed.
    bool RunGameWatchingDamage(uint64 Milliseconds, std::vector<FDamageEvent>& Events)
    {
        const auto ASC = LiveObject("asc");
        if (!ASC) return false;
        const auto Channel = Runtime.GetBridge().InstallPointerHook(Runtime.GetMemory().ReadPointer(ASC.GetAddress()) + 0x690,
            EHookDispatchMode::Blocking, [&](const FHookInvocation& Hit) {
                FName Tag; std::memcpy(&Tag, &Hit.IntegerArguments[1], sizeof(Tag));
                auto Name = Runtime.GetNameString(Tag);
                if (Events.size() < 200 && Name.starts_with("Event.Damage")) {
                    const auto Payload = Hit.IntegerArguments[2];
                    Events.push_back({std::move(Name), Runtime.MakeHandle(Hit.IntegerArguments[0]).GetObjectProperty("AvatarActor"),
                        Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Payload + 8)), Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Payload + 16))});
                }
                return FHookResponse::ContinueToOriginal();
            });
        if (Channel < 0) return false;
        const bool Held = RunGame(Milliseconds);
        Runtime.GetBridge().RemoveHook(Channel);
        return Held;
    }

    // Turns the player's camera toward a point: shots trace from the over-the-shoulder camera.
    void AimCameraAt(const FVector& Target)
    {
        const auto PC = LiveObject("pc");
        FVector Camera;
        PC.GetObjectProperty("PlayerCameraManager").InvokeFunction("GetCameraLocation", &Camera, sizeof(Camera));
        const FVector Delta = Target - Camera;
        FRotator Rotation(std::atan2(Delta.Z, Delta.Size2D()) * 57.2957795f, std::atan2(Delta.Y, Delta.X) * 57.2957795f, 0);
        PC.InvokeFunction("SetControlRotation", &Rotation, sizeof(Rotation));
    }

    // The specs of the local player's ability system: ability class, active count, first instance.
    void ForEachAbilitySpec(const std::function<void(const std::string&, uint8, const FObjectHandle&)>& Visit)
    {
        const auto ASC = LiveObject("playerstate").GetObjectProperty("AbilitySystemComponent");
        const auto Spec = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpec");
        const auto Container = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpecContainer");
        if (!ASC || !Spec || !Container) return;
        const auto Items = Runtime.FindPropertyInStruct(Container.GetAddress(), "Items");
        const auto Ability = Runtime.FindPropertyInStruct(Spec.GetAddress(), "Ability");
        const auto Active = Runtime.FindPropertyInStruct(Spec.GetAddress(), "ActiveCount");
        const auto Instances = Runtime.FindPropertyInStruct(Spec.GetAddress(), "ReplicatedInstances");
        const auto Size = Runtime.GetMemory().Read<int32>(Spec.GetAddress() + Layout.UStruct_PropertiesSize);
        if (!Items.IsValid() || !Ability.IsValid() || !Active.IsValid() || !Instances.IsValid() || Size != 0xc0) return;
        const auto Array = Runtime.GetMemory().Read<FScriptArrayView>(ASC.GetPropertyAddress("ActivatableAbilities") + Items.Offset);
        for (int32 Index = 0; Index < Array.ArrayNum && Index < 4096; ++Index) {
            const auto Entry = Array.Data + static_cast<uint64>(Index) * Size;
            const auto List = Runtime.GetMemory().Read<FScriptArrayView>(Entry + Instances.Offset);
            Visit(Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Entry + Ability.Offset)).GetClass().GetName(),
                Runtime.GetMemory().Read<uint8>(Entry + Active.Offset),
                List.ArrayNum > 0 && List.ArrayNum < 8 ? Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(List.Data)) : FObjectHandle());
        }
    }

    FObjectHandle LiveObject(const std::string& Which)
    {
        const auto World = Engine.GetWorld();
        const auto Controller = Engine.GetLocalPlayer().GetObjectProperty("PlayerController");
        if (Which.starts_with("default/")) return Runtime.GetClassDefaultObject(Which.substr(8));
        if (Which == "world") return World.GetObject();
        if (Which == "worldsettings") {
            FRemoteAddress Settings = 0;
            World.GetObject().InvokeFunction("K2_GetWorldSettings", &Settings, sizeof(Settings));
            return Runtime.MakeHandle(Settings);
        }
        if (Which == "gamestate") return World.GetGameState();
        if (Which == "gamemode") return World.GetAuthorityGameMode();
        if (Which == "pc") return Controller;
        if (Which == "pawn") return Controller.GetObjectProperty("Pawn");
        if (Which == "vehicle-input") return Controller.GetObjectProperty("VehicleInputComponent");
        if (Which == "vehicle" || Which == "vehicle-seat" || Which == "vehicle-root") {
            FRemoteAddress Address = 0;
            Controller.GetObjectProperty("Pawn").InvokeFunction("GetVehicleActor", &Address, sizeof(Address));
            const auto Vehicle = Runtime.MakeHandle(Address);
            if (Which == "vehicle-seat") return Vehicle.GetObjectProperty("VehicleSeatComponent");
            if (Which == "vehicle-root") return Vehicle.GetObjectProperty("RootComponent");
            return Vehicle;
        }
        if (Which == "asc") return Controller.GetObjectProperty("Pawn").GetObjectProperty("AbilitySystemComponent");
        if (Which == "healthset") return Controller.GetObjectProperty("Pawn").GetObjectProperty("HealthSet");
        if (Which == "movement") return Controller.GetObjectProperty("Pawn").GetObjectProperty("CharacterMovement");
        if (Which == "weapon") return Controller.GetObjectProperty("Pawn").GetObjectProperty("CurrentWeapon");
        if (Which == "playerstate") return Controller.GetObjectProperty("PlayerState");
        if (Which == "xp") return Controller.GetObjectProperty("XPComponent");
        if (Which == "marker") return Controller.GetObjectProperty("MarkerComponent");
        if (Which == "remote-info") return Controller.GetObjectProperty("BroadcastRemoteClientInfo");
        if (Which == "mapinfo") return World.GetGameState().GetObjectProperty("MapInfo");
        if (Which == "inventory") return Controller.GetObjectProperty("WorldInventory");
        if (Which == "localplayer") return Engine.GetLocalPlayer();
        // An object by address (0x…), as raw memory dumps show it.
        if (Which.starts_with("0x") && Which.size() > 2) return Runtime.MakeHandle(std::stoull(Which, nullptr, 16));
        return Runtime.FindObject(Which);
    }

    void TestQualitySettings()
    {
        using namespace FortMacPerformance;
        const auto& Memory = Runtime.GetMemory();
        const auto Base = Runtime.GetImage().GetBaseAddress();
        const auto Settings = Runtime.MakeHandle(Memory.ReadPointer(Engine.GetEngine().GetAddress() + 0x230));
        const auto Manager = Memory.ReadPointer(Base + ConsoleManagerRVA);
        if (!Settings || !Settings.IsA("GameUserSettings") || !Manager ||
            Memory.ReadPointer(Manager) != Base + ConsoleManagerVTableRVA) {
            std::printf("  no verified game user settings/console manager\n"); ++TestFailures; return;
        }
        auto& Bridge = Runtime.GetBridge();
        const auto Method = [&](FRemoteAddress Object, unsigned Slot) {
            return Memory.ReadPointer(Memory.ReadPointer(Object) + Slot * sizeof(FRemoteAddress));
        };
        struct FGroup {
            const char* Name;
            const char* Getter;
            const char* Setter;
            int32 Saved = 0, RuntimeValue = 0;
            uint32 Flags = 0;
            FRemoteAddress Variable = 0;
        } Groups[] = {
            {"ViewDistance", "GetViewDistanceQuality", "SetViewDistanceQuality"},
            {"AntiAliasing", "GetAntiAliasingQuality", "SetAntiAliasingQuality"},
            {"Shadow", "GetShadowQuality", "SetShadowQuality"},
            {"PostProcess", "GetPostProcessingQuality", "SetPostProcessingQuality"},
            {"Texture", "GetTextureQuality", "SetTextureQuality"},
            {"Effects", "GetVisualEffectQuality", "SetVisualEffectQuality"},
            {"Foliage", "GetFoliageQuality", "SetFoliageQuality"},
            {"Shading", "GetShadingQuality", "SetShadingQuality"},
        };
        const auto Apply = Settings.FindFunction("ApplyNonResolutionSettings");
        const auto SetOverall = Settings.FindFunction("SetOverallScalabilityLevel");
        const auto GetResolution = Settings.FindFunction("GetResolutionScaleInformationEx");
        const auto SetResolution = Settings.FindFunction("SetResolutionScaleValueEx");
        struct { float Normalized = 0, Current = 0, Minimum = 0, Maximum = 0; } Resolution;
        if (!Apply || !SetOverall || !GetResolution || !SetResolution ||
            !Settings.InvokeFunctionHandle(GetResolution, &Resolution, sizeof(Resolution))) {
            std::printf("  reflected quality controls unavailable\n"); ++TestFailures; return;
        }
        // Resolve every control and capture both the saved menu values and the
        // temporary runtime preset before making any changes. No SaveSettings.
        for (auto& Group : Groups) {
            const auto Name = std::string("sg.") + Group.Name + "Quality";
            const auto Text = Runtime.AllocateTransientWideString(FStringConv::ToWide(Name));
            Group.Variable = Bridge.CallFunction(Base + FindVariableRVA, {Manager, Text, 0});
            if (!Group.Variable || !Settings.FindFunction(Group.Setter) ||
                !Settings.InvokeFunction(Group.Getter, &Group.Saved, sizeof(Group.Saved)) ||
                Method(Group.Variable, GetFlagsSlot) != Base + GetFlagsRVA ||
                Method(Group.Variable, SetFlagsSlot) != Base + SetFlagsRVA ||
                !Memory.IsExecutable(Method(Group.Variable, 19)) ||
                !Memory.IsExecutable(Method(Group.Variable, SetStringSlot))) {
                std::printf("  %s quality controls unavailable\n", Name.c_str()); ++TestFailures; return;
            }
            Group.RuntimeValue = static_cast<int32>(Bridge.CallFunction(Method(Group.Variable, 19), {Group.Variable}));
            Group.Flags = static_cast<uint32>(Bridge.CallFunction(Base + GetFlagsRVA, {Group.Variable}));
        }
        int32 Requested = Groups[0].RuntimeValue == 2 ? 0 : 2;
        bool Accepted = Settings.InvokeFunctionHandle(SetOverall, &Requested, sizeof(Requested)) &&
            Settings.InvokeFunctionHandle(Apply, nullptr, 0);
        for (const auto& Group : Groups) {
            const auto Value = static_cast<int32>(Bridge.CallFunction(Method(Group.Variable, 19), {Group.Variable}));
            const auto Flags = static_cast<uint32>(Bridge.CallFunction(Base + GetFlagsRVA, {Group.Variable}));
            const bool Matches = Value == Requested && (Flags & SetByMask) <= SetByScalability;
            Accepted &= Matches;
            std::printf("  sg.%sQuality: %d -> %d requested=%d priority=0x%x %s\n", Group.Name,
                Group.RuntimeValue, Value, Requested, Flags & SetByMask, Matches ? "PASS" : "FAIL");
        }
        // Restore the player's exact custom menu mix (overall can be -1), then
        // return the eight runtime group values and priorities to their preset.
        bool Restored = true;
        for (auto& Group : Groups)
            Restored &= Settings.InvokeFunction(Group.Setter, &Group.Saved, sizeof(Group.Saved));
        Restored &= Settings.InvokeFunctionHandle(SetResolution, &Resolution.Current, sizeof(Resolution.Current));
        Restored &= Settings.InvokeFunctionHandle(Apply, nullptr, 0);
        for (const auto& Group : Groups) {
            const auto Text = Runtime.AllocateTransientWideString(std::to_wstring(Group.RuntimeValue));
            Bridge.CallFunction(Method(Group.Variable, SetStringSlot), {Group.Variable, Text, SetByConsole});
            Bridge.CallFunction(Base + SetFlagsRVA, {Group.Variable, Group.Flags});
            int32 Saved = -1;
            Restored &= Settings.InvokeFunction(Group.Getter, &Saved, sizeof(Saved)) && Saved == Group.Saved;
            Restored &= static_cast<int32>(Bridge.CallFunction(Method(Group.Variable, 19), {Group.Variable})) == Group.RuntimeValue;
            Restored &= static_cast<uint32>(Bridge.CallFunction(Base + GetFlagsRVA, {Group.Variable})) == Group.Flags;
        }
        std::printf("  quality menu=%s restored=%d saved=0 (native scalability callbacks only; no rendered-frame check)\n",
            Accepted ? "PASS" : "FAIL", Restored);
        if (!Accepted || !Restored) ++TestFailures;
    }

    void Run(const std::string& Command)
    {
        const auto Parts = Split(Command, ':');
        if (Parts.empty()) return;
        const auto Filters = Parts.size() > 2 ? Split(Parts[2], ',') : std::vector<std::string>{};
        std::printf("== %s\n", Command.c_str());
        if ((Parts[0] == "members" || Parts[0] == "struct") && Parts.size() > 1) {
            auto Class = Parts[0] == "struct" ? Runtime.FindObject(Parts[1]) : Runtime.FindClass(Parts[1]);
            if (!Class) { std::printf("  class not found\n"); return; }
            std::printf("  %s\n", Class.GetFullName().c_str());
            DumpMembers(Class.GetAddress(), Filters, 0);
        } else if (Parts[0] == "schema-dump" && Parts.size() > 1) {
            DumpSchemas(Parts[1]);
        } else if (Parts[0] == "live" && Parts.size() > 1) {
            const auto Object = LiveObject(Parts[1]);
            if (!Object) { std::printf("  object not available\n"); return; }
            std::printf("  %s\n", Object.GetFullName().c_str());
            DumpMembers(Object.GetClass().GetAddress(), Filters, Object.GetAddress());
            if (Object.IsA("Actor")) {
                const auto Location = AActor(Object).GetActorLocation();
                std::printf("  location %f,%f,%f\n", Location.X, Location.Y, Location.Z);
            }
        } else if (Parts[0] == "uniform-layout" && Parts.size() > 1) {
            // Read only: locate the engine's registered native shader-parameter
            // metadata using its C++ name and validate the member table shape.
            const auto& Memory = Runtime.GetMemory();
            const auto& Image = Runtime.GetImage();
            const auto& Bytes = Image.GetBytes();
            const auto Wide = FStringConv::ToWide(Parts[1]);
            std::vector<uint8> Pattern((Wide.size() + 1) * 2, 0);
            for (size_t I = 0; I < Wide.size(); ++I) { Pattern[I * 2] = Wide[I] & 255; Pattern[I * 2 + 1] = (Wide[I] >> 8) & 255; }
            const auto ReadText = [&](FRemoteAddress Address, size_t Limit) {
                std::vector<char16_t> Text(Limit + 1, 0);
                if (!Address || !Memory.ReadRaw(Address, Text.data(), Limit * 2)) return std::wstring();
                const auto End = std::find(Text.begin(), Text.end(), char16_t(0));
                return std::wstring(Text.begin(), End);
            };
            std::vector<FRemoteAddress> Names;
            auto Begin = Bytes.begin();
            while (Begin != Bytes.end()) {
                const auto Found = std::search(Begin, Bytes.end(), Pattern.begin(), Pattern.end());
                if (Found == Bytes.end()) break;
                Names.push_back(Image.GetBaseAddress() + (Found - Bytes.begin()));
                Begin = Found + Pattern.size();
            }
            // uniform-layout:<struct>:<member array offset> skips the member-name
            // heuristic below (View and Primitive only), so nested structures can
            // be read too; 104 was measured on View in this build.
            const size_t FixedMemberOffset = Parts.size() > 2 ? std::stoul(Parts[2]) : 0;
            int FoundLayouts = 0;
            for (const auto& Section : Image.GetSections()) {
                if (!Section.bReadable || Section.bExecutable) continue;
                for (size_t Offset = 0; Offset + 8 <= Section.VirtualSize; Offset += 8) {
                    const auto Address = Section.VirtualAddress + Offset;
                    const auto Local = Image.GetLocalPointer(Address);
                    if (!Local) continue;
                    FRemoteAddress Value = 0; std::memcpy(&Value, Local, 8);
                    if (std::find(Names.begin(), Names.end(), Value) == Names.end()) continue;
                    const auto Metadata = Address - 8; // virtual destructor before StructTypeName
                    const auto Variable = ReadText(Memory.ReadPointer(Metadata + 16), 128);
                    if (Variable.empty() && !FixedMemberOffset) continue;
                    const size_t FirstOffset = FixedMemberOffset ? FixedMemberOffset : 40, LastOffset = FixedMemberOffset ? FixedMemberOffset : 376;
                    for (size_t MemberOffset = FirstOffset; MemberOffset <= LastOffset; MemberOffset += 8) {
                        const auto Array = Memory.Read<FScriptArrayView>(Metadata + MemberOffset);
                        if (Array.ArrayNum < (FixedMemberOffset ? 1 : 16) || Array.ArrayNum > 1000 || Array.ArrayMax < Array.ArrayNum || Array.ArrayMax > 2000 || !Memory.IsCommitted(Array.Data)) continue;
                        const auto First = ReadText(Memory.ReadPointer(Array.Data), 128);
                        const auto Second = Array.ArrayNum > 1 ? ReadText(Memory.ReadPointer(Array.Data + 48), 128) : std::wstring(L"-");
                        if (First.empty() || Second.empty() || Memory.Read<uint32>(Array.Data + 16) != 0) continue;
                        if (!FixedMemberOffset && First.find(L"World") == std::wstring::npos && First.find(L"Transform") == std::wstring::npos && First.find(L"Local") == std::wstring::npos) continue;
                        std::printf("  metadata=0x%llx variable=%s members=%d memberArrayOffset=%zu first=%s second=%s\n", Metadata, FStringConv::ToNarrow(Variable.empty() ? std::wstring(L"-") : Variable).c_str(), Array.ArrayNum, MemberOffset, FStringConv::ToNarrow(First).c_str(), FStringConv::ToNarrow(Second).c_str());
                        for (int32 I = 0; I < Array.ArrayNum; ++I) {
                            const auto Member = Array.Data + I * 48;
                            const auto Name = ReadText(Memory.ReadPointer(Member), 128);
                            const auto Nested = Memory.ReadPointer(Member + 40);
                            const auto NestedType = Nested ? ReadText(Memory.ReadPointer(Nested + 8), 128) : std::wstring();
                            std::printf("  member=%s offset=%u base=%u precision=%u rows=%u columns=%u elements=%u nested=0x%llx%s%s\n", FStringConv::ToNarrow(Name).c_str(), Memory.Read<uint32>(Member + 16), Memory.Read<uint32>(Member + 20), Memory.Read<uint32>(Member + 24), Memory.Read<uint32>(Member + 28), Memory.Read<uint32>(Member + 32), Memory.Read<uint32>(Member + 36), Nested, NestedType.empty() ? "" : " type=", FStringConv::ToNarrow(NestedType).c_str());
                        }
                        ++FoundLayouts; break;
                    }
                }
            }
            std::printf("  layouts=%d literalMatches=%zu\n", FoundLayouts, Names.size());
            if (!FoundLayouts) ++TestFailures;
        } else if (Parts[0] == "metal-buffer" && Parts.size() > 1) {
            // Read-only access to the shared contents of a Metal uniform buffer.
            // Resolve only the two verified Objective-C accessors on Buffer classes.
            const auto& Memory = Runtime.GetMemory();
            const auto Buffer = std::stoull(Parts[1], nullptr, 16);
            auto Class = Memory.ReadPointer(Buffer) & 0x00007ffffffffff8ULL;
            FRemoteAddress ContentsMethod = 0, ContentsSelector = 0, LengthMethod = 0, LengthSelector = 0;
            for (int Depth = 0; Class && Depth < 12; ++Depth) {
                const auto Data = Memory.ReadPointer(Class + 32) & 0x00007ffffffffff8ULL;
                auto RO = Data;
                // A realized class points to class_rw_t; its RO pointer is at +8.
                if (Memory.Read<uint32>(Data) & 0x80000000U) {
                    RO = Memory.ReadPointer(Data + 8);
                    if (RO & 1) RO = Memory.ReadPointer(RO & ~1ULL);
                }
                const auto Name = Memory.ReadAnsiString(Memory.ReadPointer(RO + 24), 128);
                std::printf("  objc class=%s at=0x%llx ro=0x%llx\n", Name.c_str(), Class, RO);
                if (Name.find("Buffer") == std::string::npos && Depth == 0) { ++TestFailures; break; }
                const auto Methods = Memory.ReadPointer(RO + 32);
                const auto Flags = Memory.Read<uint32>(Methods), Count = Memory.Read<uint32>(Methods + 4);
                const bool Relative = Flags & 0x80000000U, DirectSelector = Flags & 0x40000000U;
                const auto Stride = Flags & 0x0000fffcU;
                if (Methods && Count < 10000 && Stride >= (Relative ? 12U : 24U) && Stride < 256) {
                    for (uint32 I = 0; I < Count; ++I) {
                        const auto Entry = Methods + 8 + I * Stride;
                        const auto NameAddress = Relative ? Entry + Memory.Read<int32>(Entry) : Memory.ReadPointer(Entry);
                        const auto Selector = Relative && !DirectSelector ? Memory.ReadPointer(NameAddress) : NameAddress;
                        const auto MethodName = Memory.ReadAnsiString(Selector, 64);
                        const auto Implementation = Relative ? Entry + 8 + Memory.Read<int32>(Entry + 8) : Memory.ReadPointer(Entry + 16);
                        if (MethodName == "contents" && !ContentsMethod) { ContentsMethod = Implementation; ContentsSelector = Selector; }
                        if (MethodName == "length" && !LengthMethod) { LengthMethod = Implementation; LengthSelector = Selector; }
                    }
                }
                if (ContentsMethod && LengthMethod) break;
                Class = Memory.ReadPointer(Class + 8);
            }
            if (ContentsMethod && LengthMethod && Memory.IsExecutable(ContentsMethod) && Memory.IsExecutable(LengthMethod)) {
                const auto Length = Runtime.GetBridge().CallFunction(LengthMethod, {Buffer, LengthSelector});
                const auto Contents = Runtime.GetBridge().CallFunction(ContentsMethod, {Buffer, ContentsSelector});
                std::printf("  Metal buffer=0x%llx contents=0x%llx length=%llu\n", Buffer, Contents, Length);
                if (Parts.size() > 2 && Contents && Length && Length <= 16 * 1024 * 1024) {
                    std::vector<uint8> Bytes(Length);
                    if (Memory.ReadRaw(Contents, Bytes.data(), Bytes.size())) {
                        FILE* File = std::fopen(Parts[2].c_str(), "wb");
                        if (File) { std::fwrite(Bytes.data(), 1, Bytes.size(), File); std::fclose(File); }
                        else ++TestFailures;
                    } else ++TestFailures;
                }
            } else { std::printf("  verified Metal accessors were not found\n"); ++TestFailures; }
        } else if (Parts[0] == "pickaxe-preview") {
            const auto Dump = [&](const FObjectHandle& Object, const std::vector<std::string>& Names) {
                if (!Object) return;
                std::printf("  %s\n", Object.GetFullName().c_str());
                DumpMembers(Object.GetClass().GetAddress(), Names, Object.GetAddress());
            };
            for (const char* Class : {"FortPickaxePreviewActor", "FortItemPreviewActor"})
                for (const auto& Preview : Runtime.FindObjectsOfClass(Runtime.FindClass(Class), 0)) {
                    if (Preview.GetBoolProperty("bActorIsBeingDestroyed")) continue;
                    Dump(Preview, {"CosmeticPickaxe", "WeaponActor", "RootComponent", "PreviewActorComponent", "Hidden", "BeingDestroyed"});
                    const auto Weapon = Preview.GetObjectProperty("WeaponActor");
                    Dump(Weapon, {"WeaponData", "WeaponMesh", "RootComponent", "Hidden", "BeingDestroyed"});
                    for (const auto& Parent : {Preview, Weapon}) {
                        if (!Parent) continue;
                        for (const char* Field : {"WeaponMesh", "SkeletalMesh", "PreviewSkelMeshComponent", "RootComponent"})
                            Dump(Parent.GetObjectProperty(Field), {"SkeletalMesh", "AnimClass", "Relative", "Hidden", "Visible", "Scale", "Bounds", "AttachParent", "OverrideMaterials"});
                    }
                }
        } else if (Parts[0] == "gameplay-state") {
            const auto PC = LiveObject("pc");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            for (int32 Index = 0; Index < Inventory.GetItemCount(); ++Index) {
                const auto Entry = Inventory.GetItemAt(Index);
                std::printf("  %s count=%d max=%d\n", Entry.ItemDefinition.GetName().c_str(), Entry.Count, FFortInventory::GetMaxStackSize(Entry.ItemDefinition));
            }
            bool Blocked = true;
            const bool Read = LiveObject("pawn").InvokeFunction("IsEmoteBlockedByMovement", &Blocked, sizeof(Blocked));
            std::printf("  emote blocked=%d query=%d\n", Blocked, Read);
            for (const auto& RPC : GetActiveBuildProfile().EngineOffsets.ServerFunctionExecs) {
                if (RPC.ClassName != "FortPlayerControllerAthena") continue;
                const auto Stub = PC.GetVirtualFunction(RPC.ImplementationVirtualIndex);
                uint8 Code[160]{};
                Runtime.GetMemory().ReadRaw(Stub, Code, sizeof(Code));
                for (size_t Offset = 0; Offset + 10 < sizeof(Code); ++Offset) if (Code[Offset] == 0x48 && Code[Offset + 1] == 0xb8) {
                    FRemoteAddress Channel; std::memcpy(&Channel, Code + Offset + 2, sizeof(Channel));
                    std::printf("  %s channel=%llx requests=%llu ack=%llu enabled=%llu\n", RPC.FunctionName.c_str(), Channel,
                        Runtime.GetMemory().Read<uint64>(Channel), Runtime.GetMemory().Read<uint64>(Channel + 8), Runtime.GetMemory().Read<uint64>(Channel + FBridgeLayout::ChannelEnabled));
                    break;
                }
            }
        } else if (Parts[0] == "test-warmup") {
            FFortPlayerBootstrap Bootstrap; Bootstrap.Initialize(Engine, {});
            bool Found = false;
            const auto Location = Bootstrap.ChooseSpawnLocation(AFortPlayerControllerAthena(LiveObject("pc")), &Found);
            const auto Starts = Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortPlayerStartWarmup"));
            float Nearest = 1e30f;
            for (const auto& Start : Starts) Nearest = std::min(Nearest, FVector::Distance2D(Location, AActor(Start).GetActorLocation()));
            const auto Floor = FortAI::Trace(LiveObject("pawn"), Location + FVector(0,0,100), Location - FVector(0,0,300));
            std::printf("  starts=%zu found=%d nearest=%.1f floor=%d at %.0f,%.0f,%.0f\n", Starts.size(), Found, Nearest,
                Floor.bValid && Floor.bBlocking, Location.X, Location.Y, Location.Z);
            if (!Found || Nearest > 1 || !Floor.bValid || !Floor.bBlocking) ++TestFailures;
            AFortPlayerPawnAthena(LiveObject("pawn")).TeleportTo(Location, {});
        } else if (Parts[0] == "test-consumable-throw") {
            const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
            const auto World = Engine.GetWorld();
            const auto ProjectileClass = Runtime.FindOrLoadObject("/Game/Athena/Items/Consumables/Shields/B_Prj_Athena_Consumable_Thrown_Shields.B_Prj_Athena_Consumable_Thrown_Shields_C");
            const auto Shield = Runtime.FindOrLoadObject("/Game/Athena/Items/Consumables/Shields/Athena_Shields.Athena_Shields");
            const auto Library = Runtime.GetClassDefaultObject("FortKismetLibrary");
            const auto Spawn = Library.FindFunction("SpawnProjectile");
            if (!Pawn || !ProjectileClass || !Shield || !Spawn) { ++TestFailures; return; }
            const auto PickupClass = Runtime.FindClass("FortPickup");
            const auto Existing = World.GetAllActorsOfClass(PickupClass);
            auto Parameters = FortAssets::MakeParameters(Runtime, Spawn);
            const auto Set = [&](std::string_view Name, const auto& Value) {
                const auto Field = Runtime.FindPropertyInStruct(Spawn.GetAddress(), Name);
                if (!FortAssets::FitsIn(Parameters, Field, sizeof(Value))) return false;
                std::memcpy(Parameters.data() + Field.Offset, &Value, sizeof(Value));
                return true;
            };
            const auto Position = AActor(Pawn).GetActorLocation() + FVector(350, 0, 150);
            const FRotator Direction(-80, PC.GetProperty<FRotator>("ControlRotation").Yaw, 0);
            const auto Result = Runtime.FindPropertyInStruct(Spawn.GetAddress(), "ReturnValue");
            if (!Set("ProjectileClass", ProjectileClass.GetAddress()) || !Set("RequestedBy", Pawn.GetAddress()) ||
                !Set("SpawnLocation", Position) || !Set("SpawnRotation", Direction) || !Set("SpawnDirection", Direction) ||
                !Set("InitialSpeed", 900.0f) || !Set("GravityScale", 1.0f) ||
                !FortAssets::FitsIn(Parameters, Result, sizeof(FRemoteAddress)) ||
                !Library.InvokeFunctionHandle(Spawn, Parameters.data(), Parameters.size())) { ++TestFailures; return; }
            FRemoteAddress Address = 0;
            std::memcpy(&Address, Parameters.data() + Result.Offset, sizeof(Address));
            const auto Projectile = Runtime.MakeHandle(Address);
            // The equipped item's throw ability supplies this on projectile creation.
            if (!Projectile || !Projectile.SetObjectProperty("ItemDefinition", Shield) || !RunGame(3000)) {
                std::printf("  projectile was not launched\n"); ++TestFailures; return;
            }
            int32 OnGround = 0;
            for (const auto& Pickup : World.GetAllActorsOfClass(PickupClass)) {
                if (std::find(Existing.begin(), Existing.end(), Pickup) != Existing.end()) continue;
                const auto Entry = FFortLoot::ReadPickup(Pickup);
                if (Entry.ItemDefinition == Shield) { OnGround += Entry.Count; AActor(Pickup).DestroyActor(); }
            }
            std::printf("  thrown shield ground=%d\n", OnGround);
            if (OnGround != 1) ++TestFailures;
        } else if (Parts[0] == "test-pickup-world") {
            const auto Pawn = LiveObject("pawn");
            const auto PC = LiveObject("pc");
            const auto World = Engine.GetWorld();
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            if (!Pawn || !Inventory.IsValid()) { ++TestFailures; return; }
            FFortLoot Loot; Loot.Initialize(Engine);
            const auto Weapon = Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/WID_Assault_Auto_Athena_C_Ore_T02.WID_Assault_Auto_Athena_C_Ore_T02", Runtime.FindClass("FortItemDefinition"));
            const auto Ammo = FFortLoot::GetAmmoDefinition(Weapon);
            const auto Metal = Inventory.GetResourceDefinition(EFortResourceType::Metal);
            if (!Weapon || !Ammo || !Metal) { ++TestFailures; return; }
            const auto TossType = Runtime.FindObject("/Script/FortniteGame.FortPickupLocationData");
            const auto TossField = Runtime.FindPropertyInStruct(TossType.GetAddress(), "TossState");
            if (!TossType || !TossField.IsValid()) { ++TestFailures; return; }
            const auto TossState = [&](const FObjectHandle& Drop) {
                const auto Data = Drop.GetPropertyAddress("PickupLocationData");
                return Data ? Runtime.GetMemory().Read<uint8>(Data + TossField.Offset) : uint8(255);
            };
            struct FRestore {
                std::vector<std::function<void()>> Work;
                ~FRestore() { for (auto It = Work.rbegin(); It != Work.rend(); ++It) (*It)(); }
            } Restore;
            const auto TrackFixture = [&](const FObjectHandle& Actor) {
                if (Actor) {
                    const auto Reference = Runtime.ReadWeakObjectReference(Actor);
                    Restore.Work.push_back([&, Reference]() {
                        const auto Live = Runtime.ResolveWeakObjectReference(Reference);
                        if (Live && !Live.GetBoolProperty("bActorIsBeingDestroyed")) AActor(Live).DestroyActor();
                    });
                }
                return Actor;
            };
            const auto TickPickups = [&](int32 Steps) {
                for (int32 I = 0; I < Steps; ++I) {
                    if (!RunGame(100)) { ++TestFailures; return false; }
                    Loot.TickPickups(World);
                }
                return true;
            };
            const auto Origin = AActor(Pawn).GetActorLocation();
            const auto Base = Origin + FVector(700, 0, 150);
            std::vector<FObjectHandle> Drops;
            // Start the scan window before spawning: a first tick that discovers
            // the new actors would hide the one-second delay this guards against.
            const auto ScanStarted = FPlatformMisc::GetTimeMilliseconds();
            Loot.TickPickups(World);
            for (int32 I = 0; I < 3; ++I) {
                const auto Destination = Base + FortPickup::ScatterOffset(I, 3);
                const auto Drop = TrackFixture(Loot.SpawnPickup(Weapon, 1, 30, Base, {}, EFortPickupSource::Chest, &Destination));
                Drops.push_back(Drop);
                const auto State = TossState(Drop);
                std::printf("  native toss started=%u movement=%d\n", State, bool(Drop.GetObjectProperty("MovementComponent")));
                if (!Drop || State != 1) ++TestFailures;
                if (I == 0) {
                    float EarlyDistance = 0;
                    uint64 EarlyTime = 0;
                    while (FPlatformMisc::GetTimeMilliseconds() - ScanStarted < 500 && EarlyDistance < 10) {
                        if (!TickPickups(1)) return;
                        EarlyTime = FPlatformMisc::GetTimeMilliseconds() - ScanStarted;
                        EarlyDistance = FVector::Distance2D(Base, AActor(Drop).GetActorLocation());
                    }
                    std::printf("  chest moved %.1f cm after %llu ms, before the next world scan\n", EarlyDistance, EarlyTime);
                    if (EarlyDistance < 10 || EarlyTime > 600) ++TestFailures;
                }
            }
            // Inventory drops and quickbar swaps omit a destination. Death loot
            // still supplies one and must keep its scattering animation.
            const auto PlayerBase = Origin + FVector(0, 700, 150);
            const auto PlayerDrop = TrackFixture(Loot.SpawnPickup(Weapon, 1, 30, PlayerBase, Pawn, EFortPickupSource::Player));
            if (!PlayerDrop || TossState(PlayerDrop) != 2) ++TestFailures;
            const auto DeathBase = Origin + FVector(0, -700, 150);
            const auto DeathDestination = DeathBase + FVector(110, 0, 0);
            const auto DeathDrop = TrackFixture(Loot.SpawnPickup(Weapon, 1, 30, DeathBase, Pawn, EFortPickupSource::Player, &DeathDestination));
            const bool DeathStarted = DeathDrop && TossState(DeathDrop) == 1;
            float PlayerRise = 0;
            bool PlayerTossed = !PlayerDrop || TossState(PlayerDrop) == 1;
            for (int I = 0; I < 5; ++I) {
                if (!TickPickups(1)) return;
                PlayerRise = std::max(PlayerRise, AActor(PlayerDrop).GetActorLocation().Z - PlayerBase.Z);
                PlayerTossed |= TossState(PlayerDrop) == 1;
            }
            const float PlayerFall = PlayerBase.Z - AActor(PlayerDrop).GetActorLocation().Z;
            const float DeathDistance = FVector::Distance2D(DeathBase, AActor(DeathDrop).GetActorLocation());
            std::printf("  inventory drop tossing=%d upward hop=%.1f cm fall=%.1f cm; death drop started=%d moved=%.1f cm\n",
                PlayerTossed, PlayerRise, PlayerFall, DeathStarted, DeathDistance);
            if (PlayerTossed || PlayerRise > 5 || PlayerFall < 20 || !DeathStarted || DeathDistance < 10) ++TestFailures;
            const int32 MetalBefore = Inventory.GetResourceCount(EFortResourceType::Metal);
            const int32 AmmoBefore = Inventory.FindItemByDefinition(Ammo).Count;
            TrackFixture(Loot.SpawnPickup(Metal, 7, 0, Origin + FVector(60, 0, -40), {}, EFortPickupSource::Floor));
            TrackFixture(Loot.SpawnPickup(Ammo, 7, 0, Origin + FVector(-60, 0, -40), {}, EFortPickupSource::Floor));
            const auto ManualWeapon = TrackFixture(Loot.SpawnPickup(Weapon, 1, 30, Origin + FVector(0, 70, -40), {}, EFortPickupSource::Floor));
            FFortLocalMinimap::RefreshDiscovery(World);
            if (!TickPickups(35)) return;
            std::printf("  auto metal=%d -> %d ammo=%d -> %d weapon remains=%d\n", MetalBefore,
                Inventory.GetResourceCount(EFortResourceType::Metal), AmmoBefore, Inventory.FindItemByDefinition(Ammo).Count, FFortLoot::ReadPickup(ManualWeapon).IsValid());
            if (Inventory.GetResourceCount(EFortResourceType::Metal) != std::min(MetalBefore + 7, FFortInventory::GetMaxStackSize(Metal)) ||
                Inventory.FindItemByDefinition(Ammo).Count != AmmoBefore + 7 || !FFortLoot::ReadPickup(ManualWeapon).IsValid()) ++TestFailures;

            const auto Shield = Runtime.FindOrLoadObject("/Game/Athena/Items/Consumables/Shields/Athena_Shields.Athena_Shields");
            const int32 ShieldLimit = FFortInventory::GetMaxStackSize(Shield);
            if (!Shield || ShieldLimit <= 1 || Inventory.FindItemByDefinition(Shield).IsValid()) {
                std::printf("  shield stack test requires a fresh inventory\n"); ++TestFailures; return;
            }
            const auto ShieldPickup = TrackFixture(Loot.SpawnPickup(Shield, 2, 0, Origin + FVector(70, 0, -40), {}, EFortPickupSource::Floor));
            if (!ShieldPickup || !TickPickups(12)) { ++TestFailures; return; }
            const bool StayedOnFloor = !Inventory.FindItemByDefinition(Shield).IsValid() && FFortLoot::ReadPickup(ShieldPickup).Count == 2;
            if (Inventory.AddItem(Shield, ShieldLimit - 1) != ShieldLimit - 1) { ++TestFailures; return; }
            const auto ShieldGuid = Inventory.FindItemByDefinition(Shield).ItemGuid;
            Restore.Work.push_back([&, ShieldGuid]() { if (Inventory.FindItemByGuid(ShieldGuid).IsValid()) Inventory.RemoveItem(ShieldGuid); });
            if (!TickPickups(12)) return;
            const int32 Stacked = Inventory.FindItemByGuid(ShieldGuid).Count;
            const int32 Remaining = FFortLoot::ReadPickup(ShieldPickup).Count;
            std::printf("  shield without stack stays=%d; existing stack=%d/%d; left on floor=%d\n", StayedOnFloor, Stacked, ShieldLimit, Remaining);
            if (!StayedOnFloor || Stacked != ShieldLimit || Remaining != 1) ++TestFailures;

            for (size_t I = 0; I < Drops.size(); ++I) for (size_t J = 0; J < I; ++J) {
                const float Distance = FVector::Distance2D(AActor(Drops[I]).GetActorLocation(), AActor(Drops[J]).GetActorLocation());
                std::printf("  spread %zu/%zu = %.1f cm\n", I, J, Distance);
                if (Distance < 75) ++TestFailures;
            }
            // Raise a resting weapon off its support, as after removing a floor.
            const auto Falling = Drops.front();
            const auto Rest = AActor(Falling).GetActorLocation();
            AActor(Falling).SetActorLocation(Rest + FVector(0, 0, 350));
            if (!TickPickups(25)) return;
            const auto Landed = AActor(Falling).GetActorLocation();
            std::printf("  unsupported weapon dropped %.1f cm, final Z=%.1f rest Z=%.1f\n", Rest.Z + 350 - Landed.Z, Landed.Z, Rest.Z);
            if (Rest.Z + 350 - Landed.Z < 200 || Landed.Z < Rest.Z - 100) ++TestFailures;
            // A real removable floor: the weapon must stay supported before
            // removal and then fall to the island collision underneath it.
            const auto FloorClass = Runtime.FindClass("PBWA_W1_Floor_C");
            const auto FloorTransform = FTransform::FromLocation(Landed + FVector(0, 0, 350));
            const auto Floor = TrackFixture(World.BeginDeferredSpawnActor(FloorClass, FloorTransform));
            if (!Floor) { ++TestFailures; return; }
            Floor.SetBoolProperty("bPlayerPlaced", true);
            World.FinishSpawningActor(Floor, FloorTransform);
            struct { FRemoteAddress Owner; FRemoteAddress Controller; uint8 Animations; uint8 Pad[7]{}; } Init{Floor.GetAddress(), PC.GetAddress(), 0};
            Floor.InvokeFunction("InitializeKismetSpawnedBuildingActor", &Init, sizeof(Init));
            const auto Surface = FortAI::Trace(Falling, FloorTransform.Translation + FVector(0, 0, 200), FloorTransform.Translation - FVector(0, 0, 200));
            float Height = 30; Falling.InvokeFunction("GetMovementCapsuleHalfHeight", &Height, sizeof(Height));
            if (!Surface.bValid || !Surface.bBlocking || Surface.Actor != Floor) { std::printf("  fixture floor has no collision\n"); ++TestFailures; }
            else {
                AActor(Falling).SetActorLocation(Surface.Point + FVector(0, 0, Height));
                if (!TickPickups(8)) return;
                const float SupportedZ = AActor(Falling).GetActorLocation().Z;
                AActor(Floor).DestroyActor();
                if (!TickPickups(25)) return;
                const float AfterZ = AActor(Falling).GetActorLocation().Z;
                std::printf("  removed floor: supported Z=%.1f final Z=%.1f drop=%.1f cm\n", SupportedZ, AfterZ, SupportedZ - AfterZ);
                if (std::fabs(SupportedZ - Surface.Point.Z - Height) > 10 || SupportedZ - AfterZ < 200) ++TestFailures;
            }
            if (bHostDrivesAI) {
                AActor(ShieldPickup).DestroyActor();
                struct { FGuid Guid; int32 Count = 1; uint8 Trash = 0; uint8 Padding[3]{}; } Drop{ShieldGuid};
                static_assert(sizeof(Drop) == 24);
                PC.InvokeFunction("ServerAttemptInventoryDrop", &Drop, sizeof(Drop));
                if (!RunGame(2400)) { ++TestFailures; return; }
                int32 Dropped = 0;
                for (const auto& Pickup : World.GetAllActorsOfClass(Runtime.FindClass("FortPickup"))) {
                    if (Pickup.GetObjectProperty("PawnWhoDroppedPickup") != Pawn) continue;
                    const auto Entry = FFortLoot::ReadPickup(Pickup);
                    if (Entry.ItemDefinition == Shield) { TrackFixture(Pickup); Dropped += Entry.Count; }
                }
                const auto Stock = Inventory.FindItemByGuid(ShieldGuid).Count;
                std::printf("  dropped shield inventory=%d ground=%d\n", Stock, Dropped);
                if (Stock != ShieldLimit - 1 || Dropped != 1) ++TestFailures;
            }
        } else if (Parts[0] == "test-loot-ammo") {
            const FFortInventory Inventory{AFortPlayerControllerAthena(LiveObject("pc"))};
            Inventory.ClearInventory();
            FFortLoot Loot; Loot.Initialize(Engine);
            for (const auto& [Name, Expected] : std::vector<std::pair<std::string, int32>>{
                {"WID_Assault_Auto_Athena_C_Ore_T02", 30}, {"WID_Pistol_AutoHeavyPDW_Athena_C_Ore_T03", 40},
                {"WID_Shotgun_Standard_Athena_C_Ore_T03", 8}, {"WID_Sniper_BoltAction_Scope_Athena_R_Ore_T03", 0},
                {"WID_Hook_Gun_VR_Ore_T03", 0}}) {
                const auto Path = "/Game/Athena/Items/Weapons/" + Name + "." + Name;
                const auto Item = Runtime.FindOrLoadObject(Path, Runtime.FindClass("FortItemDefinition"));
                if (!Item) { std::printf("  %s not loaded\n", Name.c_str()); ++TestFailures; continue; }
                const int32 Clip = FFortLoot::GetClipSize(Item);
                const auto Ammo = FFortLoot::GetAmmoDefinition(Item);
                const int32 Drop = FFortLoot::GetAmmoDropCount(Ammo);
                std::printf("  %s clip=%d ammo=%s reserve=%d\n", Name.c_str(), Clip, Ammo.GetName().c_str(), Drop);
                if (Clip <= 0 || (Expected > 0 && Drop != Expected)) ++TestFailures;
                const auto Pickup = Loot.SpawnPickup(Item, 1, Clip, AActor(LiveObject("pawn")).GetActorLocation() + FVector(100,0,0), {}, EFortPickupSource::Chest);
                const auto Entry = FFortLoot::ReadPickup(Pickup);
                if (!Entry.IsValid() || Entry.LoadedAmmo != Clip || !Loot.CollectPickup(LiveObject("pawn"), Pickup)) ++TestFailures;
                const auto Granted = Inventory.FindItemByDefinition(Item);
                if (Granted.IsValid()) {
                    Inventory.EquipItem(Granted.ItemGuid);
                    const auto Weapon = LiveObject("weapon");
                    int32 NativeClip = 0; Weapon.InvokeFunction("GetBulletsPerClip", &NativeClip, sizeof(NativeClip));
                    std::printf("    equipped ammo=%d native clip=%d entry=%d\n", Weapon.GetProperty<int32>("AmmoCount"), NativeClip, Granted.LoadedAmmo);
                    if (Clip != NativeClip || Weapon.GetProperty<int32>("AmmoCount") != Clip) ++TestFailures;
                    // Shots must persist into the item entry and survive a switch.
                    const int32 Reduced = std::max(Clip - 1, 0);
                    Weapon.SetProperty("AmmoCount", Reduced);
                    Inventory.SyncEquippedAmmo();
                    if (Inventory.FindItemByGuid(Granted.ItemGuid).LoadedAmmo != Reduced) ++TestFailures;
                    Inventory.EquipItem(Granted.ItemGuid);
                    if (LiveObject("weapon").GetProperty<int32>("AmmoCount") != Reduced) ++TestFailures;
                    DumpMembers(Weapon.GetClass().GetAddress(), {"AudioChannels", "PrimaryFireSound", "ReloadSounds"}, Weapon.GetAddress());
                }
            }
        } else if (Parts[0] == "test-weapon-feedback") {
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const auto Definition = Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/WID_Assault_Auto_Athena_C_Ore_T02.WID_Assault_Auto_Athena_C_Ore_T02");
            auto Item = Inventory.FindItemByDefinition(Definition);
            if (!Item.IsValid()) { Inventory.AddItem(Definition, 1, FFortLoot::GetClipSize(Definition)); Item = Inventory.FindItemByDefinition(Definition); }
            if (!Item.IsValid() || !Inventory.EquipItem(Item.ItemGuid)) { ++TestFailures; return; }
            const auto Weapon = LiveObject("weapon");
            const auto Ammo = FFortLoot::GetAmmoDefinition(Definition);
            Inventory.AddItem(Ammo, 90);
            FFortPlayerBootstrap Bootstrap; Bootstrap.Initialize(Engine, {}); Bootstrap.ApplyGameplayAbilities(AFortPlayerPawnAthena(Pawn));
            FFortServerGameplay Gameplay; Gameplay.Initialize(Engine, 5); Gameplay.Install(); Gameplay.RefreshPlayer(PC);
            auto& Bridge = Runtime.GetBridge();
            const auto RunFor = [&](uint64 Milliseconds) {
                Bridge.EndGameThreadHold();
                const auto Deadline = FPlatformMisc::GetTimeMilliseconds() + Milliseconds;
                while (FPlatformMisc::GetTimeMilliseconds() < Deadline) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
                return Bridge.BeginGameThreadHold(5000);
            };
            uint8 Mode = 0;
            const int32 Before = Weapon.GetProperty<int32>("AmmoCount");
            Pawn.InvokeFunction("PawnStartFire", &Mode, sizeof(Mode));
            if (!RunFor(650)) ++TestFailures;
            const auto FireChannel = Weapon.GetObjectProperty("FireAudioChannels");
            uint8 FirePlaying = 0; FireChannel.InvokeFunction("IsPlaying", &FirePlaying, sizeof(FirePlaying));
            Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
            const int32 After = Weapon.GetProperty<int32>("AmmoCount");
            Inventory.SyncEquippedAmmo();
            int32 Local = -1; Weapon.InvokeFunction("GetLocalMagazineAmmoCount", &Local, sizeof(Local));
            const int32 Reserve = Inventory.FindItemByDefinition(Ammo).Count;
            float Duration = 0; Weapon.InvokeFunction("GetReloadTime", &Duration, sizeof(Duration));
            Weapon.InvokeFunction("Reload");
            if (!RunFor(100)) ++TestFailures;
            const auto ReloadChannel = Weapon.GetObjectProperty("ReloadAudioChannels");
            uint8 ReloadPlaying = 0; ReloadChannel.InvokeFunction("IsPlaying", &ReloadPlaying, sizeof(ReloadPlaying));
            if (!RunFor(static_cast<uint64>((std::clamp(Duration, 0.5f, 8.0f) + 1) * 1000))) ++TestFailures;
            Inventory.SyncEquippedAmmo();
            const int32 Reloaded = Weapon.GetProperty<int32>("AmmoCount");
            std::printf("  fired=%d -> %d local HUD=%d fire audio=%d reload audio=%d reloaded=%d reserve=%d -> %d\n", Before, After,
                Local, FirePlaying, ReloadPlaying, Reloaded, Reserve, Inventory.FindItemByDefinition(Ammo).Count);
            if (After >= Before || Local != After || !FireChannel || !FirePlaying || !ReloadChannel || !ReloadPlaying ||
                Reloaded != FFortLoot::GetClipSize(Definition) || Inventory.FindItemByDefinition(Ammo).Count != Reserve - (Reloaded - After)) ++TestFailures;
            Gameplay.Shutdown();
        } else if (Parts[0] == "scope-ads") {
            // scope-ads[:<WID>[:<0|1>[:shot]]] equips that scoped weapon (added when missing), aims or stops aiming through
            // the weapon's own AFortWeaponRanged::SetTargeting, then prints what the scope overlay depends on for 1.5 s.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            if (!PC || !Pawn || !Inventory.IsValid()) { std::printf("  needs a live player\n"); ++TestFailures; return; }
            const std::string Name = Parts.size() > 1 && !Parts[1].empty() ? Parts[1] : "WID_Sniper_BoltAction_Scope_Athena_R_Ore_T03";
            const bool Aim = Parts.size() <= 2 || Parts[2] != "0";
            const auto Definition = Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/" + Name + "." + Name);
            if (!Definition) { std::printf("  %s not found\n", Name.c_str()); ++TestFailures; return; }
            auto Item = Inventory.FindItemByDefinition(Definition);
            if (!Item.IsValid()) { Inventory.AddItem(Definition, 1, FFortLoot::GetClipSize(Definition)); Item = Inventory.FindItemByDefinition(Definition); }
            if (!Item.IsValid()) { std::printf("  cannot add %s\n", Name.c_str()); ++TestFailures; return; }
            auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
            if (!Weapon || Weapon.GetProperty<FGuid>("ItemEntryGuid") != Item.ItemGuid) {
                if (!Inventory.EquipItem(Item.ItemGuid) || !RunGame(1500)) { ++TestFailures; return; }
                Weapon = Pawn.GetObjectProperty("CurrentWeapon");
            }
            if (!Weapon || !Weapon.IsA("FortWeaponRanged")) { std::printf("  no ranged weapon equipped\n"); ++TestFailures; return; }
            const auto Base = Runtime.GetImage().GetBaseAddress();
            const auto Table = Runtime.GetMemory().ReadPointer(Weapon.GetAddress());
            int32 Slot = -1;
            for (int32 Index = 0; Index < 600 && Slot < 0; ++Index)
                if (Runtime.GetMemory().ReadPointer(Table + Index * sizeof(FRemoteAddress)) == Base + 0x3f00f00) Slot = Index;
            std::printf("  %s class=%s SetTargeting slot=%d\n", Weapon.GetName().c_str(), Weapon.GetClass().GetName().c_str(), Slot);
            const auto Print = [&](const char* When) {
                const auto Scope = Weapon.GetObjectProperty("ScopeMesh1P");
                const auto Blendables = Runtime.GetMemory().Read<FScriptArrayView>(Weapon.GetPropertyAddress("ScopePostProcessMaterial"));
                std::string Materials;
                for (int32 Index = 0; Index < Blendables.ArrayNum && Index < 4; ++Index) {
                    const auto Entry = Blendables.Data + Index * 16;
                    const auto Material = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Entry + 8));
                    char Text[160]; std::snprintf(Text, sizeof(Text), " %s@%.2f", Material ? Material.GetName().c_str() : "null", Runtime.GetMemory().Read<float>(Entry));
                    Materials += Text;
                }
                std::printf("  %s: targeting=%d pawn=%d allow=%d ppEnabled=%d ppWeight=%.2f pp=[%s ] scope visible=%d hidden=%d ownerOnly=%d ownerNoSee=%d\n", When,
                    Weapon.GetBoolProperty("bIsTargeting"), Pawn.GetBoolProperty("bIsTargeting"), Weapon.GetBoolProperty("bAllowTargeting"),
                    Weapon.GetBoolProperty("ScopePostProcessEnabled"), Weapon.GetProperty<float>("ScopePostProcessBlendWeight"), Materials.c_str(),
                    Scope.GetBoolProperty("bVisible"), Scope.GetBoolProperty("bHiddenInGame"), Scope.GetBoolProperty("bOnlyOwnerSee"), Scope.GetBoolProperty("bOwnerNoSee"));
                // The camera modes blending now (ActiveFortCamera: Camera +0, BlendWeight +0x18, 0x20 bytes) and the scope
                // material each copied into its post-process settings (FPostProcessSettings at +0x50, WeightedBlendables +0x578).
                const auto Camera = PC.GetObjectProperty("PlayerCameraManager");
                const auto Stack = Runtime.GetMemory().Read<FScriptArrayView>(Camera.GetPropertyAddress("CameraBlendStack"));
                for (int32 Index = 0; Index < Stack.ArrayNum && Index < 4; ++Index) {
                    const auto Entry = Stack.Data + Index * 0x20;
                    const auto Mode = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Entry));
                    const auto Copied = Mode ? Runtime.GetMemory().Read<FScriptArrayView>(Mode.GetAddress() + 0x578) : FScriptArrayView{};
                    std::string Blendables;
                    for (int32 Item = 0; Item < Copied.ArrayNum && Item < 4; ++Item) {
                        const auto Material = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Copied.Data + Item * 16 + 8));
                        char Text[160]; std::snprintf(Text, sizeof(Text), " %s@%.2f", Material ? Material.GetName().c_str() : "null", Runtime.GetMemory().Read<float>(Copied.Data + Item * 16));
                        Blendables += Text;
                    }
                    std::printf("    camera %s weight=%.2f blendables=[%s ]\n", Mode ? Mode.GetClass().GetName().c_str() : "null",
                        Runtime.GetMemory().Read<float>(Entry + 0x18), Blendables.c_str());
                }
            };
            Pawn.SetBoolProperty("bCanBeDamaged", false);
            Print("before");
            Runtime.GetBridge().CallFunction(Base + 0x3f00f00, {Weapon.GetAddress(), Aim ? 1ull : 0ull});
            // The input also flags the pawn (replicated, OnRep_IsTargeting): the camera picks its targeting mode from it.
            Pawn.SetBoolProperty("bIsTargeting", Aim);
            Pawn.InvokeFunction("OnRep_IsTargeting");
            for (int32 Step = 1; Step <= 6; ++Step) {
                if (!RunGame(250)) { ++TestFailures; return; }
                Print(("+" + std::to_string(Step * 250) + " ms").c_str());
            }
            if (Parts.size() > 3 && Parts[3] == "shot") {
                const auto Viewport = Engine.GetGameViewportClient();
                std::printf("  shot=%d\n", Viewport && UWorld(Viewport).ExecuteConsoleCommand("Shot showui"));
                RunGame(500);
            }
        } else if (Parts[0] == "test-sniper") {
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn"), Movement = LiveObject("movement");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const auto World = Engine.GetWorld();
            if (!Pawn || !PC || !Movement || !Inventory.IsValid() || AFortPlayerPawnAthena(Pawn).GetHealth() <= 0 ||
                Pawn.GetBoolProperty("bIsDBNO") || Pawn.GetBoolProperty("bIsSkydiving") || Pawn.GetBoolProperty("bIsParachuteOpen") ||
                Movement.GetProperty<uint8>("MovementMode") == static_cast<uint8>(EMovementMode::Swimming)) {
                std::printf("  sniper test needs a living player on the ground\n"); ++TestFailures; return;
            }
            const std::string Name = Parts.size() > 1 ? Parts[1] : "WID_Sniper_BoltAction_Scope_Athena_R_Ore_T03";
            const auto Definition = Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/" + Name + "." + Name);
            const int32 Clip = FFortLoot::GetClipSize(Definition);
            if (!Definition || Clip <= 0) { std::printf("  sniper definition/clip unavailable\n"); ++TestFailures; return; }
            Inventory.SyncEquippedAmmo();
            const auto OriginalWeapon = Pawn.GetObjectProperty("CurrentWeapon");
            const auto Equipped = OriginalWeapon.GetProperty<FGuid>("ItemEntryGuid");
            if (!OriginalWeapon || !Inventory.FindItemByGuid(Equipped).IsValid()) { std::printf("  no restorable equipped item\n"); ++TestFailures; return; }
            const auto Acceleration = Movement.GetProperty<FVector>("Acceleration");
            const auto Position = AActor(Pawn).GetActorLocation(), Velocity = Movement.GetProperty<FVector>("Velocity");
            const auto Rotation = AActor(Pawn).GetActorRotation(), Facing = PC.GetProperty<FRotator>("ControlRotation");
            const uint8 MovementMode = Movement.GetProperty<uint8>("MovementMode"), CustomMode = Movement.GetProperty<uint8>("CustomMovementMode");
            const bool Damageable = Pawn.GetBoolProperty("bCanBeDamaged");
            const auto Existing = Inventory.FindItemByDefinition(Definition);
            FObjectHandle FixtureWeapon;
            struct FRestore {
                std::vector<std::function<void()>> Work;
                ~FRestore() { for (auto It = Work.rbegin(); It != Work.rend(); ++It) (*It)(); }
            } Restore;
            Restore.Work.push_back([=, &FixtureWeapon]() {
                uint8 Mode = 0; Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
                if (Inventory.FindItemByGuid(Equipped).IsValid()) Inventory.EquipItem(Equipped);
                const auto Item = Inventory.FindItemByDefinition(Definition);
                if (Existing.IsValid()) {
                    Inventory.SetItemLoadedAmmo(Existing.ItemGuid, Existing.LoadedAmmo);
                    const auto Current = Pawn.GetObjectProperty("CurrentWeapon");
                    if (Current && Current.GetProperty<FGuid>("ItemEntryGuid") == Existing.ItemGuid) {
                        int32 OldAmmo = Current.GetProperty<int32>("AmmoCount");
                        Current.SetProperty("AmmoCount", Existing.LoadedAmmo);
                        Current.InvokeFunction("OnRep_AmmoCount", &OldAmmo, sizeof(OldAmmo));
                    }
                } else {
                    if (Item.IsValid()) Inventory.RemoveItem(Item.ItemGuid);
                    if (FixtureWeapon && Pawn.GetObjectProperty("CurrentWeapon") != FixtureWeapon) AActor(FixtureWeapon).DestroyActor();
                }
                AActor(Pawn).TeleportTo(Position, Rotation);
                AFortPlayerPawnAthena(Pawn).SetMovementMode(static_cast<EMovementMode>(MovementMode), CustomMode);
                Movement.SetProperty("Velocity", Velocity); Movement.SetProperty("Acceleration", Acceleration);
                PC.InvokeFunction("SetControlRotation", const_cast<FRotator*>(&Facing), sizeof(Facing));
                Pawn.SetBoolProperty("bCanBeDamaged", Damageable);
            });
            const auto Track = [&](const FObjectHandle& Actor) {
                if (Actor) {
                    const auto Weak = Runtime.ReadWeakObjectReference(Actor);
                    Restore.Work.push_back([=]() {
                        const auto Live = Runtime.ResolveWeakObjectReference(Weak);
                        if (Live && !Live.GetBoolProperty("bActorIsBeingDestroyed")) AActor(Live).DestroyActor();
                    });
                }
                return Actor;
            };
            // A private high floor keeps the projectile clear of map collision.
            auto FloorTransform = FTransform::FromLocation(Position + FVector(0, 0, 5000));
            FloorTransform.Scale3D = {8, 8, 1};
            const auto Floor = Track(World.BeginDeferredSpawnActor(Runtime.FindClass("PBWA_W1_Floor_C"), FloorTransform));
            if (!Floor) { ++TestFailures; return; }
            Floor.SetBoolProperty("bForciblyStructurallySupported", true); Floor.SetBoolProperty("bRegisterWithStructuralGrid", false);
            if (!World.FinishSpawningActor(Floor, FloorTransform)) { ++TestFailures; return; }
            struct FInitialize { FRemoteAddress Owner, Controller; uint8 Animations = 0; uint8 Pad[7]{}; } FloorInit{Floor.GetAddress(), 0};
            Floor.SetBoolProperty("bPlayerPlaced", true); Floor.InvokeFunction("InitializeKismetSpawnedBuildingActor", &FloorInit, sizeof(FloorInit));
            Floor.SetBoolProperty("bCanBeDamaged", false);
            const auto Middle = FloorTransform.Translation + FVector(0, 256 * FloorTransform.Scale3D.Y, 0);
            const auto Surface = FortAI::Trace(Pawn, Middle + FVector(0, 0, 200), Middle - FVector(0, 0, 200));
            if (!Surface.bValid || !Surface.bBlocking || Surface.Actor != Floor) { std::printf("  sniper floor has no collision\n"); ++TestFailures; return; }
            const auto WallTransform = FTransform::FromLocationAndRotation(Surface.Point + FVector(700, 0, 0), FRotator(0, 90, 0));
            const auto Wall = Track(World.BeginDeferredSpawnActor(Runtime.FindClass("PBWA_W1_Solid_C"), WallTransform));
            if (!Wall) { ++TestFailures; return; }
            Wall.SetBoolProperty("bForciblyStructurallySupported", true); Wall.SetBoolProperty("bRegisterWithStructuralGrid", false);
            if (!World.FinishSpawningActor(Wall, WallTransform)) { ++TestFailures; return; }
            FInitialize WallInit{Wall.GetAddress(), 0};
            Wall.SetBoolProperty("bPlayerPlaced", true); Wall.InvokeFunction("InitializeKismetSpawnedBuildingActor", &WallInit, sizeof(WallInit));
            Wall.SetBoolProperty("bCanBeDamaged", true);
            Pawn.SetBoolProperty("bCanBeDamaged", false);
            if (!AActor(Pawn).TeleportTo(Surface.Point + FVector(-500, 0, 90), {})) { ++TestFailures; return; }
            AFortPlayerPawnAthena(Pawn).SetMovementMode(EMovementMode::Walking, 0);
            Movement.InvokeFunction("StopMovementImmediately");
            if (!Existing.IsValid()) Inventory.AddItem(Definition, 1, Clip);
            const auto Item = Inventory.FindItemByDefinition(Definition);
            if (!Item.IsValid() || !Inventory.SetItemLoadedAmmo(Item.ItemGuid, Clip) || !Inventory.EquipItem(Item.ItemGuid) || !RunGame(1800)) { ++TestFailures; return; }
            const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon"), Scope = Weapon.GetObjectProperty("ScopeMesh1P");
            FixtureWeapon = Weapon;
            const bool ScopeAllowed = Weapon.GetBoolProperty("bUseScopeTargeting") && Scope && !Scope.GetBoolProperty("bOnlyOwnerSee");
            std::printf("  %s scope=%s ownerOnly=%d allowed=%d\n", Name.c_str(), Scope.GetName().c_str(), Scope.GetBoolProperty("bOnlyOwnerSee"), ScopeAllowed);
            if (!ScopeAllowed) ++TestFailures;
            struct { uint8 Colliding = 1; uint8 Pad[3]{}; FVector Origin; FVector Extent; uint8 Children = 0; uint8 Tail[3]{}; } Bounds;
            if (!Wall.InvokeFunction("GetActorBounds", &Bounds, sizeof(Bounds))) { ++TestFailures; return; }
            AimCameraAt(Bounds.Origin);
            if (!RunGame(400)) { ++TestFailures; return; }
            AimCameraAt(Bounds.Origin);
            if (!RunGame(200)) { ++TestFailures; return; }
            const auto Hit = CrosshairActor(true);
            if (Hit != Wall) { std::printf("  sniper fixture blocked by %s\n", Hit.GetName().c_str()); ++TestFailures; return; }
            // Temporary verified vtable diagnostics: no gameplay overrides.
            const auto ImageBase = Runtime.GetImage().GetBaseAddress();
            const auto WeaponTable = Runtime.GetMemory().ReadPointer(Weapon.GetAddress());
            const auto AddTrace = [&](uint32 Slot, uint32 Expected, auto Callback) {
                const auto Address = WeaponTable + Slot * sizeof(FRemoteAddress);
                if (Runtime.GetMemory().ReadPointer(Address) != ImageBase + Expected) {
                    std::printf("  sniper trace slot %u differs from verified native 0x%x\n", Slot, Expected); return;
                }
                const int32 Channel = Runtime.GetBridge().InstallPointerHook(Address, EHookDispatchMode::Blocking, std::move(Callback));
                if (Channel >= 0) Restore.Work.push_back([=]() { Runtime.GetBridge().RemoveHook(Channel); });
            };
            AddTrace(364, 0x3efac10, [Weapon](const FHookInvocation& Hit) {
                if (Hit.IntegerArguments[0] == Weapon.GetAddress()) {
                    const auto Touch = Hit.IntegerArguments[1], Explode = Hit.IntegerArguments[2], Target = Hit.IntegerArguments[3];
                    std::printf("  sniper spawn input touch=%d explode=%d targets=%d role=%u\n",
                        Touch ? Runtime.GetMemory().Read<int32>(Touch + 0x50) : -1,
                        Explode ? Runtime.GetMemory().Read<int32>(Explode + 0x50) : -1,
                        Target ? Runtime.GetMemory().Read<int32>(Target + 0x20) : -1, Weapon.GetProperty<uint8>("Role"));
                }
                return FHookResponse::ContinueToOriginal();
            });
            AddTrace(365, 0x3efafa0, [Weapon](const FHookInvocation& Hit) {
                if (Hit.IntegerArguments[0] == Weapon.GetAddress()) {
                    const auto Projectile = Runtime.MakeHandle(Hit.IntegerArguments[1]);
                    std::printf("  sniper spawned=%s role=%u touch=%d explode=%d instigator=%s\n", Projectile.GetFullName().c_str(),
                        Projectile.GetProperty<uint8>("Role"), Projectile ? Runtime.GetMemory().Read<int32>(Projectile.GetAddress() + 0x2a0) : -1,
                        Projectile ? Runtime.GetMemory().Read<int32>(Projectile.GetAddress() + 0x360) : -1,
                        Projectile.GetObjectProperty("Instigator").GetName().c_str());
                }
                return FHookResponse::ContinueToOriginal();
            });
            float HealthBefore = 0, HealthAfter = 0;
            if (!Wall.InvokeFunction("GetHealth", &HealthBefore, sizeof(HealthBefore)) || HealthBefore <= 0) { ++TestFailures; return; }
            const int32 AmmoBefore = Weapon.GetProperty<int32>("AmmoCount");
            uint8 Mode = 0;
            const bool Started = Pawn.InvokeFunction("PawnStartFire", &Mode, sizeof(Mode));
            const bool Ran = RunGame(150);
            Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
            if (!Ran || !RunGame(1200)) { ++TestFailures; return; }
            const bool Destroyed = Wall.GetBoolProperty("bDestroyed") || Wall.GetBoolProperty("bActorIsBeingDestroyed");
            const bool ReadHealth = Destroyed || Wall.InvokeFunction("GetHealth", &HealthAfter, sizeof(HealthAfter));
            const int32 AmmoAfter = Weapon.GetProperty<int32>("AmmoCount");
            const bool Passed = Started && AmmoAfter < AmmoBefore && ReadHealth && (Destroyed || HealthAfter < HealthBefore);
            std::printf("  sniper shot ammo=%d -> %d wall=%.1f -> %.1f destroyed=%d: %s\n", AmmoBefore, AmmoAfter, HealthBefore, HealthAfter, Destroyed, Passed ? "PASS" : "FAIL");
            if (!Passed) ++TestFailures;
        } else if (Parts[0] == "test-reload-fire") {
            // The player's weapon must fire again after a reload, without a weapon switch,
            // and the reserve must pay exactly the rounds loaded. test-reload-fire:<WID>.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const std::string WeaponName = Parts.size() > 1 ? Parts[1] : "WID_Assault_Auto_Athena_C_Ore_T02";
            const auto Definition = Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/" + WeaponName + "." + WeaponName);
            auto Item = Inventory.FindItemByDefinition(Definition);
            if (!Item.IsValid()) { Inventory.AddItem(Definition, 1, FFortLoot::GetClipSize(Definition)); Item = Inventory.FindItemByDefinition(Definition); }
            const auto Ammo = FFortLoot::GetAmmoDefinition(Definition);
            if (Inventory.FindItemByDefinition(Ammo).Count < 60) Inventory.AddItem(Ammo, 90);
            if (!Pawn || !Item.IsValid() || !Inventory.EquipItem(Item.ItemGuid) || !RunGame(1500)) { ++TestFailures; return; }
            const auto Weapon = LiveObject("weapon");
            const auto State = [&](const char* Step) {
                uint8 Reloading = 0; Weapon.InvokeFunction("IsReloading", &Reloading, sizeof(Reloading));
                const auto Active = Weapon.GetObjectProperty("ActiveAbility");
                std::printf("  %s: ammo=%d IsReloading=%u bIsReloadingWeapon=%d ActiveAbility=%s active=%u\n", Step,
                    Weapon.GetProperty<int32>("AmmoCount"), Reloading, Weapon.GetBoolProperty("bIsReloadingWeapon"),
                    Active.GetName().c_str(), Active ? Runtime.GetMemory().Read<uint8>(Active.GetAddress() + 0x3d8) : 0);
                ForEachAbilitySpec([&](const std::string& Name, uint8 Count, const FObjectHandle& Instance) {
                    if (Count || Name.find("Reload") != std::string::npos)
                        std::printf("    spec %s active=%u instance=%s\n", Name.c_str(), Count, Instance.GetName().c_str());
                });
                return Weapon.GetProperty<int32>("AmmoCount");
            };
            const uint8 Mode = 0;
            const auto Fire = [&](uint64 Milliseconds) {
                Pawn.InvokeFunction("PawnStartFire", const_cast<uint8*>(&Mode), sizeof(Mode));
                const bool bRan = RunGame(Milliseconds);
                Pawn.InvokeFunction("PawnStopFire", const_cast<uint8*>(&Mode), sizeof(Mode));
                return bRan && RunGame(300);
            };
            const int32 Start = State("equipped");
            if (!Fire(400)) { ++TestFailures; return; }
            const int32 Shot = State("after first burst");
            const int32 Reserve = Inventory.FindItemByDefinition(Ammo).Count;
            float Duration = 0; Weapon.InvokeFunction("GetReloadTime", &Duration, sizeof(Duration));
            Weapon.InvokeFunction("Reload");
            if (!RunGame(150)) { ++TestFailures; return; }
            State("reloading");
            if (!RunGame(static_cast<uint64>((std::clamp(Duration, 0.5f, 8.0f) + 1.5f) * 1000))) { ++TestFailures; return; }
            const int32 Reloaded = State("after reload");
            const int32 Paid = Reserve - Inventory.FindItemByDefinition(Ammo).Count;
            if (!Fire(600)) { ++TestFailures; return; }
            const int32 After = State("after second burst");
            const bool bPassed = Shot < Start && Reloaded > Shot && Paid == Reloaded - Shot && After < Reloaded;
            std::printf("  start=%d shot=%d reloaded=%d reserve paid=%d after=%d: %s\n", Start, Shot, Reloaded, Paid, After,
                bPassed ? "fires after reload" : "FAIL");
            if (!bPassed) ++TestFailures;
        } else if (Parts[0] == "gameplay-fixture") {
            const auto PC = LiveObject("pc");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            std::printf("  wood added=%d\n", (Inventory.AddResource(EFortResourceType::Wood, 500) ? 500 : 0));
            for (const auto& [Path, Count] : std::vector<std::pair<std::string, int32>>{
                {"/Game/Athena/Items/Consumables/ShieldSmall/Athena_ShieldSmall.Athena_ShieldSmall", 3},
                {"/Game/Athena/Items/Consumables/Shields/Athena_Shields.Athena_Shields", 2},
                {"/Game/Athena/Items/Consumables/MedKit/Athena_Medkit.Athena_Medkit", 1}}) {
                const auto Item = Runtime.FindOrLoadObject(Path);
                std::printf("  %s added=%d\n", Path.c_str(), Inventory.AddItem(Item, Count));
            }
            const auto ASC = LiveObject("asc");
            std::printf("  cached net simulated=%d authoritative=%llu\n", Runtime.GetMemory().Read<uint8>(ASC.GetAddress() + 0x740),
                Runtime.GetBridge().CallFunction(ASC.GetVirtualFunction(189), {ASC.GetAddress()}) & 0xff);
        } else if (Parts[0] == "set-vitals" && Parts.size() > 2) {
            auto Pawn = AFortPlayerPawnAthena(LiveObject("pawn"));
            Pawn.SetHealth(std::stof(Parts[1])); Pawn.SetShield(std::stof(Parts[2]));
            std::printf("  health=%.1f shield=%.1f\n", Pawn.GetHealth(), Pawn.GetShield());
        } else if (Parts[0] == "test-zipline") {
            const auto Pawn = LiveObject("pawn"), Movement = LiveObject("movement");
            const auto Type = Runtime.FindObject("/Script/FortniteGame.ZiplinePawnState");
            const auto Active = Runtime.FindPropertyInStruct(Type.GetAddress(), "bIsZiplining");
            const auto Jumped = Runtime.FindPropertyInStruct(Type.GetAddress(), "bJumped");
            const auto State = Pawn.GetPropertyAddress("ZiplineState");
            FObjectHandle Zipline; float Best = 1e30f;
            const auto Position = AActor(Pawn).GetActorLocation();
            for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortAthenaZipline"))) {
                if (!Actor.GetBoolProperty("bInitialized")) continue;
                const auto Start = Actor.GetProperty<FVector>("StartPosition");
                const float Distance = (Start - Position).SizeSquared();
                if (Distance < Best) { Best = Distance; Zipline = Actor; }
            }
            if (!Zipline || !State || !Active.IsValid() || !Jumped.IsValid()) { std::printf("  zipline unavailable\n"); ++TestFailures; return; }
            const auto Start = Zipline.GetProperty<FVector>("StartPosition");
            AActor(Pawn).TeleportTo(Start - FVector(0, 0, Pawn.GetProperty<float>("ZiplineSocketZOffset")), FRotator());
            Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x3938690, {Pawn.GetAddress(), Zipline.GetAddress(), 0});
            const auto MountedStart = AActor(Pawn).GetActorLocation();
            const bool Entered = Runtime.GetMemory().Read<uint8>(State + Active.Offset) && Movement.GetProperty<uint8>("MovementMode") == 6 &&
                Movement.GetProperty<uint8>("CustomMovementMode") == 8;
            if (!Entered) ++TestFailures;
            std::printf("  enter=%d movement=%d custom=%d\n", Runtime.GetMemory().Read<uint8>(State + Active.Offset),
                Movement.GetProperty<uint8>("MovementMode"), Movement.GetProperty<uint8>("CustomMovementMode"));
            auto& Bridge = Runtime.GetBridge(); Bridge.EndGameThreadHold();
            const auto Time = FPlatformMisc::GetTimeMilliseconds();
            while (FPlatformMisc::GetTimeMilliseconds() - Time < 1500) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
            Bridge.BeginGameThreadHold(5000);
            const auto End = AActor(Pawn).GetActorLocation();
            // The controller's jump press/release call pawn slots 561/562.
            // Reflected ACharacter::Jump only sets bPressedJump; it bypasses
            // Fortnite's input handler and its zipline exit. Direct leave also
            // bypasses the caller role gates that this regression must cover.
            const auto Base = Runtime.GetImage().GetBaseAddress();
            const auto Press = Pawn.GetVirtualFunction(561), Release = Pawn.GetVirtualFunction(562);
            if (Press != Base + 0x3916fc0 || Release != Base + 0x3917360) {
                std::printf("  zipline jump input layout mismatch\n"); ++TestFailures; return;
            }
            Bridge.CallFunction(Press, {Pawn.GetAddress()});
            const bool JumpInvoked = Bridge.WasLastCallSuccessful();
            if (!RunGame(100)) { ++TestFailures; return; }
            Bridge.CallFunction(Release, {Pawn.GetAddress()});
            const bool HasJumped = Runtime.GetMemory().Read<uint8>(State + Jumped.Offset) != 0;
            std::printf("  travelled=%.1f exit=%d jumped=%d movement=%d\n", std::sqrt((End - MountedStart).SizeSquared()),
                Runtime.GetMemory().Read<uint8>(State + Active.Offset), HasJumped, Movement.GetProperty<uint8>("MovementMode"));
            if (!JumpInvoked || !HasJumped || Runtime.GetMemory().Read<uint8>(State + Active.Offset) ||
                Movement.GetProperty<uint8>("MovementMode") != 3 || (End - MountedStart).SizeSquared() < 10000.0f) ++TestFailures;
        } else if (Parts[0] == "enable-native-gameplay") {
            NativeGameplay.Install(Engine);
            ActorReveals.Install(Engine);
            InventoryLookup.Initialize(Engine);
            InventoryLookup.Refresh(LiveObject("inventory"));
            AfterRelease.push_back([]() { InventoryLookup.Shutdown(); ActorReveals.Shutdown(); NativeGameplay.Shutdown(); });
        } else if (Parts[0] == "enable-actor-server") {
            const auto Slot = Runtime.GetImage().GetBaseAddress() + 0x6b7cda0 + 6;
            const auto Original = Runtime.GetMemory().ReadPointer(Slot);
            const auto TemporarySlot = Runtime.AcquireScratch(8);
            Runtime.GetMemory().Write(TemporarySlot, Original);
            const auto Channel = Runtime.GetBridge().InstallPointerHook(TemporarySlot, EHookDispatchMode::Blocking,
                [Original](const FHookInvocation& Hit) {
                    const auto Object = Runtime.MakeHandle(Hit.IntegerArguments[0]);
                    const bool GameplayActor = Object.IsA("FortPawn") || Object.IsA("FortWeapon") || Object.IsA("FortProjectileBase") ||
                        Object.IsA("BGA_Athena_Lock_Parent_C") || Object.IsA("B_HidingProp_PhantomBooth_C") || Object.IsA("FortAthenaSupplyDrop");
                    if (GameplayActor) {
                        std::printf("  actor IsServer=%s\n", Object.GetName().c_str());
                        return FHookResponse::OverrideWith(1);
                    }
                    const auto Value = Runtime.GetBridge().CallFunction(Original, {Hit.IntegerArguments[0]});
                    return FHookResponse::OverrideWith(Value);
                });
            if (Channel >= 0) {
                Runtime.GetMemory().Write(Slot, Runtime.GetMemory().ReadPointer(TemporarySlot));
                Runtime.GetMemory().FlushInstructionCacheRange(Slot - 6, 16);
                Runtime.GetBridge().SetPassThroughWhileServicing(Channel, true);
                AfterRelease.push_back([Channel, Slot, Original]() {
                    Runtime.GetMemory().Write(Slot, Original);
                    Runtime.GetMemory().FlushInstructionCacheRange(Slot - 6, 16);
                    Runtime.GetBridge().RemoveHook(Channel);
                });
            }
        } else if (Parts[0] == "script-calls" && Parts.size() > 2) {
            const auto Function = Runtime.GetClassDefaultObject(Parts[1]).FindFunction(Parts[2]);
            const auto Script = Runtime.GetMemory().Read<FScriptArrayView>(Function.GetAddress() + 0x60);
            std::printf("  script %s size=%d\n", Function.GetFullName().c_str(), Script.ArrayNum);
            if (!Script.Data || Script.ArrayNum < 0 || Script.ArrayNum > 100000) return;
            std::vector<uint8> Bytes(Script.ArrayNum);
            Runtime.GetMemory().ReadRaw(Script.Data, Bytes.data(), Bytes.size());
            const auto Functions = Runtime.FindObjectsOfClass(Runtime.FindClass("Function"), 0);
            std::map<FRemoteAddress, std::string> Names;
            for (const auto& Fn : Functions) Names.emplace(Fn.GetAddress(), Fn.GetFullName());
            for (size_t I = 0; I + 8 <= Bytes.size(); ++I) {
                FRemoteAddress Address; std::memcpy(&Address, Bytes.data() + I, 8);
                if (Names.contains(Address)) std::printf("  %zu: %s\n", I, Names.at(Address).c_str());
            }
        } else if (Parts[0] == "script-bytes" && Parts.size() > 2) {
            // Raw Kismet bytecode with the functions and properties it references.
            const auto Function = Runtime.GetClassDefaultObject(Parts[1]).FindFunction(Parts[2]);
            const auto Script = Runtime.GetMemory().Read<FScriptArrayView>(Function.GetAddress() + 0x60);
            if (!Script.Data || Script.ArrayNum < 0 || Script.ArrayNum > 100000) return;
            std::vector<uint8> Bytes(Script.ArrayNum);
            Runtime.GetMemory().ReadRaw(Script.Data, Bytes.data(), Bytes.size());
            std::map<FRemoteAddress, std::string> Names;
            for (const auto& Fn : Runtime.FindObjectsOfClass(Runtime.FindClass("Function"), 0)) Names.emplace(Fn.GetAddress(), Fn.GetName());
            for (size_t I = 0; I < Bytes.size(); I += 16) {
                std::printf("  %4zu:", I);
                for (size_t J = I; J < std::min(Bytes.size(), I + 16); ++J) std::printf(" %02x", Bytes[J]);
                std::printf("\n");
            }
            for (size_t I = 0; I + 8 <= Bytes.size(); ++I) {
                FRemoteAddress Address; std::memcpy(&Address, Bytes.data() + I, 8);
                if (Address < 0x100000000ull || Address > 0x7fffffffffffull) continue;
                if (Names.contains(Address)) { std::printf("  @%zu fn %s\n", I, Names.at(Address).c_str()); continue; }
                const auto Type = FieldTypeName(Address);
                if (Type.find("Property") != std::string::npos)
                    std::printf("  @%zu %s %s\n", I, Type.c_str(), Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Address + 0x28)).c_str());
            }
        } else if (Parts[0] == "ability-specs") {
            // ActivatableAbilities of the local player's ability system.
            ForEachAbilitySpec([&](const std::string& Name, uint8 Active, const FObjectHandle& Instance) {
                if (Parts.size() < 2 || Name.find(Parts[1]) != std::string::npos)
                    std::printf("  %s active=%u instance=%s\n", Name.c_str(), Active, Instance.GetName().c_str());
            });
        } else if (Parts[0] == "inventory-owner-slots") {
            const auto Table = Runtime.GetMemory().ReadPointer(LiveObject("pc").GetAddress() + 0x5a0);
            for (int I = 0; I < 40; ++I) std::printf("  inventory owner slot %d = %llx\n", I,
                Runtime.GetMemory().ReadPointer(Table + I * 8) - Runtime.GetImage().GetBaseAddress());
        } else if (Parts[0] == "ability-costs" && Parts.size() > 1) {
            const auto Default = Runtime.GetClassDefaultObject(Parts[1]);
            const auto Costs = Default.GetArrayProperty("AbilityCosts");
            const auto Type = Runtime.FindObject("/Script/FortniteGame.FortAbilityCost");
            const auto Stride = Runtime.GetMemory().Read<int32>(Type.GetAddress() + Layout.UStruct_PropertiesSize);
            if (Costs.ArrayNum >= 0 && Costs.ArrayNum < 64) for (int I = 0; I < Costs.ArrayNum; ++I)
                DumpMembers(Type.GetAddress(), {}, Costs.Data + I * Stride);
            for (const char* Name : {"ActivationBlockedTags", "ActivationRequiredTags", "ActivationOwnedTags", "BlockAbilitiesWithTag"}) {
                const auto Tags = Default.GetArrayProperty(Name);
                if (Tags.ArrayNum >= 0 && Tags.ArrayNum <= 64) for (int I = 0; I < Tags.ArrayNum; ++I)
                    std::printf("  %s=%s\n", Name, Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Tags.Data + I * 8)).c_str());
            }
        } else if (Parts[0] == "test-reveal-list") {
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const auto Library = Runtime.GetClassDefaultObject("FortIndicatedActorManagementLibrary");
            const auto Function = Library.FindFunction("AddActorsToIndicatedList");
            auto Parameters = FortAssets::MakeParameters(Runtime, Function);
            const auto Data = Runtime.FindPropertyInStruct(Function.GetAddress(), "IndicatedActorData");
            const auto Actors = Runtime.AcquireScratch(8);
            Runtime.GetMemory().Write<FRemoteAddress>(Actors, Pawn.GetAddress());
            const FScriptArrayView Array{Actors, 1, 1};
            const auto Put = [&](std::string_view Name, const auto& Value) {
                const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
                if (!FortAssets::FitsIn(Parameters, Field, sizeof(Value))) return false;
                std::memcpy(Parameters.data() + Field.Offset, &Value, sizeof(Value)); return true;
            };
            const float Duration = 30;
            if (Data.IsValid()) std::memcpy(Parameters.data() + Data.Offset + 16, &Duration, 4);
            const uint8 Yes = 1;
            std::printf("  list dispatched=%d\n", Put("InstigatingController", PC.GetAddress()) && Put("IndicatedActors", Array) &&
                Put("bAllowOwningPlayer", Yes) && Library.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size()));
            const auto List = PC.GetObjectProperty("IndicatedActorManagementComponent").GetPropertyAddress("IndicatedActorList");
            const auto View = Runtime.GetMemory().Read<FScriptArrayView>(List + 0x108);
            std::printf("  direct list entries=%d\n", View.ArrayNum);
            if (View.ArrayNum < 1) ++TestFailures;
        } else if (Parts[0] == "test-interrogation") {
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const auto Default = Runtime.GetClassDefaultObject("GAB_InterrogatePlayer_Reveal_C");
            const auto Triggers = Default.GetArrayProperty("AbilityTriggers");
            FObjectHandle Target;
            float Best = 1e30f;
            for (const auto& NPC : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("BP_MangPlayerPawn_Parent_C"))) {
                if (NPC.GetBoolProperty("bActorIsBeingDestroyed") || NPC.GetObjectProperty("Controller").IsA("BP_MangPlayerController_Boss_C")) continue;
                const float Distance = (AActor(NPC).GetActorLocation() - AActor(Pawn).GetActorLocation()).SizeSquared();
                if (Distance < Best) { Target = NPC; Best = Distance; }
            }
            if (!Pawn || !Target || !Triggers.Data || Triggers.ArrayNum < 1) { std::printf("  reveal target unavailable\n"); ++TestFailures; return; }
            const auto Tag = Runtime.GetMemory().Read<FName>(Triggers.Data);
            std::printf("  reveal event=%s target=%s\n", Runtime.GetNameString(Tag).c_str(), Target.GetFullName().c_str());
            std::printf("  npc required tag=%s\n", Runtime.GetNameString(Default.GetProperty<FName>("T_NPC_Mang")).c_str());
            std::printf("  trigger source=%d\n", Runtime.GetMemory().Read<uint8>(Triggers.Data + 8));
            const auto OwnedTags = Target.GetArrayProperty("GameplayTags");
            if (OwnedTags.ArrayNum >= 0 && OwnedTags.ArrayNum <= 64) for (int I = 0; I < OwnedTags.ArrayNum; ++I)
                std::printf("  npc tag=%s\n", Runtime.GetNameString(Runtime.GetMemory().Read<FName>(OwnedTags.Data + I * 8)).c_str());
            const bool Damage = Pawn.GetBoolProperty("bCanBeDamaged");
            Pawn.SetBoolProperty("bCanBeDamaged", false);
            AActor(Pawn).TeleportTo(AActor(Target).GetActorLocation() + FVector(150, 150, 50), {});
            const auto Library = Runtime.GetClassDefaultObject("AbilitySystemBlueprintLibrary");
            const auto Function = Library.FindFunction("SendGameplayEventToActor");
            auto Parameters = FortAssets::MakeParameters(Runtime, Function);
            const auto Payload = Runtime.FindPropertyInStruct(Function.GetAddress(), "Payload");
            const auto EventType = Runtime.FindObject("/Script/GameplayAbilities.GameplayEventData");
            const auto Write = [&](FRemoteAddress Struct, std::string_view Name, const auto& Value, int32 Base = 0) {
                const auto Field = Runtime.FindPropertyInStruct(Struct, Name);
                if (!Field.IsValid() || Field.ElementSize != sizeof(Value) || Base + Field.Offset + sizeof(Value) > Parameters.size()) return false;
                std::memcpy(Parameters.data() + Base + Field.Offset, &Value, sizeof(Value)); return true;
            };
            const bool Native = Parts.size() > 1 && Parts[1] == "native";
            bool Sent = false;
            const bool WasDBNO = Target.GetBoolProperty("bIsDBNO");
            if (Native) {
                Target.SetBoolProperty("bIsDBNO", true);
                Target.InvokeFunction("OnRep_IsDBNO");
                const auto DBNOTag = Runtime.CreateName("Gameplay.Status.DBNO");
                Target.InvokeFunction("AddNonReplicatedTagToPawn", const_cast<FName*>(&DBNOTag), sizeof(DBNOTag));
                struct { FRemoteAddress Instigator; uint8 Result = 0; uint8 Pad[7]{}; } Can{PC.GetAddress()};
                Target.InvokeFunction("CanInterrogateFromDBNO", &Can, sizeof(Can));
                std::printf("  can interrogate=%d\n", Can.Result);
                auto Address = Target.GetAddress();
                Sent = Pawn.InvokeFunction("ServerInterrogateDBNOPlayer", &Address, sizeof(Address));
            }
            else Sent = Payload.IsValid() && Write(Function.GetAddress(), "Actor", Pawn.GetAddress()) &&
                Write(Function.GetAddress(), "EventTag", Tag) && Write(EventType.GetAddress(), "EventTag", Tag, Payload.Offset) &&
                Write(EventType.GetAddress(), "Instigator", Pawn.GetAddress(), Payload.Offset) &&
                Write(EventType.GetAddress(), "Target", Target.GetAddress(), Payload.Offset) &&
                Library.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
            if (Parts.size() > 1 && Parts[1] == "direct") {
                struct { FRemoteAddress Class; uint8 Remote = 0, Result = 0; uint8 Pad[6]{}; } Activate{Default.GetClass().GetAddress()};
                LiveObject("asc").InvokeFunction("TryActivateAbilityByClass", &Activate, sizeof(Activate));
                std::printf("  reveal activated=%d\n", Activate.Result);
                for (const auto& Ability : Runtime.FindObjectsOfClass(Default.GetClass(), 0)) {
                    if (Ability.GetOuter() != PC.GetObjectProperty("PlayerState")) continue;
                    Ability.SetObjectProperty("PlayerPawn", Pawn);
                    Ability.SetObjectProperty("PlayerController", PC);
                    Ability.SetObjectProperty("InterrogatedPlayer", Target);
                    std::printf("  direct reveal=%d\n", Ability.InvokeFunction("Reveal"));
                    break;
                }
            }
            auto& Bridge = Runtime.GetBridge(); Bridge.EndGameThreadHold();
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            while (FPlatformMisc::GetTimeMilliseconds() - Start < (Native ? 10000 : 4500)) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
            if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
            const auto Component = PC.GetObjectProperty("IndicatedActorManagementComponent");
            int NPCs = 0, Bosses = 0;
            for (const bool Stencil : {false, true}) {
                const auto Type = Runtime.FindObject(Stencil ? "/Script/FortniteGame.StenciledActorInfoArray" : "/Script/FortniteGame.IndicatedActorInfoArray");
                const auto EntryType = Runtime.FindObject(Stencil ? "/Script/FortniteGame.StenciledActorInfoEntry" : "/Script/FortniteGame.IndicatedActorInfoEntry");
                const auto Field = Runtime.FindPropertyInStruct(Type.GetAddress(), "Entries");
                const auto ActorField = Runtime.FindPropertyInStruct(EntryType.GetAddress(), "Actor");
                const auto List = Component.GetPropertyAddress(Stencil ? "StenciledActorList" : "IndicatedActorList");
                const auto Array = Runtime.GetMemory().Read<FScriptArrayView>(List + Field.Offset);
                const auto Stride = Runtime.GetMemory().Read<int32>(EntryType.GetAddress() + Layout.UStruct_PropertiesSize);
                std::printf("  %s entries=%d\n", Stencil ? "stencils" : "indicators", Array.ArrayNum);
                if (!List || !Field.IsValid() || !ActorField.IsValid() || Stride <= 0 || Array.ArrayNum < 0 || Array.ArrayNum > 4096) { ++TestFailures; continue; }
                for (int I = 0; I < Array.ArrayNum; ++I) {
                    const auto Actor = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Array.Data + I * Stride + ActorField.Offset));
                    if (!Actor.IsA("BP_MangPlayerPawn_Parent_C")) continue;
                    ++NPCs;
                    const bool Boss = Actor.GetObjectProperty("Controller").IsA("BP_MangPlayerController_Boss_C");
                    if (Boss) ++Bosses;
                    std::printf("    %s boss=%d\n", Actor.GetName().c_str(), Boss);
                }
            }
            Pawn.SetBoolProperty("bCanBeDamaged", Damage);
            if (Native && !WasDBNO) {
                Target.SetBoolProperty("bIsDBNO", false);
                Target.InvokeFunction("OnRep_IsDBNO");
                const auto DBNOTag = Runtime.CreateName("Gameplay.Status.DBNO");
                Target.InvokeFunction("RemoveNonReplicatedTagToPawn", const_cast<FName*>(&DBNOTag), sizeof(DBNOTag));
            }
            std::printf("  sent=%d npc markers=%d boss markers=%d\n", Sent, NPCs, Bosses);
            if (!Sent || !NPCs) ++TestFailures;
        } else if (Parts[0] == "test-special-loot") {
            FFortLoot Loot; Loot.Initialize(Engine);
            const auto World = Engine.GetWorld();
            const auto Pawn = LiveObject("pawn");
            const auto Origin = AActor(Pawn).GetActorLocation();
            for (const char* ClassName : {"AthenaSupplyDrop_Vault_C", "AthenaSupplyDrop_C", "AthenaSupplyDrop_Llama_C"}) {
                const auto Class = Runtime.FindClass(ClassName);
                const auto Actor = World.SpawnActor(Class, FTransform::FromLocation(Origin + FVector(400,0,100)), {});
                if (!Actor) { std::printf("  unavailable=%s\n", ClassName); ++TestFailures; continue; }
                const size_t Before = World.GetAllActorsOfClass(Runtime.FindClass("FortPickup")).size();
                const bool Searched = Loot.SearchContainer(Actor, Pawn);
                const size_t After = World.GetAllActorsOfClass(Runtime.FindClass("FortPickup")).size();
                const bool Again = Loot.SearchContainer(Actor, Pawn);
                std::printf("  %s opened=%d state=%d pickups=%zu -> %zu repeated=%d group=%s\n", ClassName,
                    Searched, FFortLoot::IsContainerSearched(Actor), Before, After, Again,
                    Runtime.GetNameString(Actor.GetProperty<FName>("LootTableName")).c_str());
                if (!Searched || After <= Before || Again) ++TestFailures;
                AActor(Actor).DestroyActor();
                const auto NativeActor = World.SpawnActor(Class, FTransform::FromLocation(Origin + FVector(700,0,100)), {});
                const size_t NativeBefore = World.GetAllActorsOfClass(Runtime.FindClass("FortPickup")).size();
                const bool Called = NativeActor.InvokeFunction("SpawnLoot");
                const size_t NativeAfter = World.GetAllActorsOfClass(Runtime.FindClass("FortPickup")).size();
                NativeActor.InvokeFunction("SpawnLoot");
                const size_t Repeated = World.GetAllActorsOfClass(Runtime.FindClass("FortPickup")).size();
                std::printf("  native %s invoked=%d pickups=%zu -> %zu repeated=%zu\n", ClassName, Called, NativeBefore, NativeAfter, Repeated);
                if (!Called || NativeAfter <= NativeBefore || Repeated != NativeAfter) ++TestFailures;
                AActor(NativeActor).DestroyActor();
            }
            Loot.Reset();
        } else if (Parts[0] == "test-booth-native") {
            if (Parts.size() > 1 && Parts[1] == "dedupe") {
                const auto PC = LiveObject("pc");
                const auto Definition = Runtime.FindObject("AGID_Disguise_Scrapyard", Runtime.FindClass("FortGadgetItemDefinition"));
                const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
                const auto First = FFortInventoryGrants::GrantItem(PC, Definition, 1);
                const auto Second = FFortInventoryGrants::GrantItem(PC, Definition, 1);
                int Count = 0;
                for (int I=0;I<Inventory.GetItemCount();++I) {
                    const auto Item = Inventory.GetItemAt(I);
                    if (Item.ItemDefinition.GetName().starts_with("AGID_Disguise_")) Count += Item.Count;
                }
                std::printf("  disguise grants=%d,%d active count=%d\n", First, Second, Count);
                if (First != 1 || Second != 1 || Count != 1) ++TestFailures;
                return;
            }
            FFortNativeGameplayFunctions Authority; Authority.Install(Engine);
            struct FAuthorityCleanup { FFortNativeGameplayFunctions& Authority; ~FAuthorityCleanup() { Authority.Shutdown(); } } AuthorityCleanup{Authority};
            if (Parts.size() > 1 && Parts[1] == "scan-reset") {
                const auto ASC = LiveObject("asc");
                const auto Effect = Runtime.GetClassDefaultObject("GE_Disguise_Scrapyard_C");
                const auto Tags = Effect.GetPropertyAddress("InheritableOwnedTagsContainer");
                struct { uint64 Tags[4]{}; int32 Removed=0; uint32 Pad=0; } Remove;
                Runtime.GetMemory().ReadRaw(Tags, Remove.Tags, sizeof(Remove.Tags));
                const auto Values = Runtime.GetMemory().Read<FScriptArrayView>(Tags);
                for (int I=0;I<Values.ArrayNum&&I<64;++I) std::printf("  disguise tag=%s\n", Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Values.Data+I*8)).c_str());
                ASC.InvokeFunction("RemoveActiveEffectsWithGrantedTags", &Remove, sizeof(Remove));
                std::printf("  removed native disguise effects=%d\n", Remove.Removed);
            }
            const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
            const FFortInventory Items{AFortPlayerControllerAthena(PC)};
            FFortGadgetEffects GadgetState;
            struct FGadgetCleanup { FFortGadgetEffects& State; ~FGadgetCleanup() { State.Shutdown(); } } GadgetCleanup{GadgetState};
            GadgetState.Refresh(AFortPlayerControllerAthena(PC));
            for (int I=Items.GetItemCount()-1;I>=0;--I) {
                const auto Item = Items.GetItemAt(I);
                if (Item.ItemDefinition.GetName().starts_with("AGID_Disguise_")) Items.RemoveItem(Item.ItemGuid);
            }
            GadgetState.Refresh(AFortPlayerControllerAthena(PC));
            if (!Pawn) { ++TestFailures; return; }
            const auto Origin = AActor(Pawn).GetActorLocation();
            const auto Booth = EnterPhantomBooth();
            if (!Booth) { ++TestFailures; AActor(Pawn).TeleportTo(Origin, {}); return; }
            const auto Location = AActor(Booth).GetActorLocation();
            auto& Bridge = Runtime.GetBridge();
            if (Parts.size() > 1 && (Parts[1] == "scan" || Parts[1] == "scan-reset")) {
                FObjectHandle Scanner;
                float Distance = std::numeric_limits<float>::max();
                for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("BGA_Athena_Lock_Scanner_C"))) {
                    const auto Parent = Actor.GetObjectProperty("AttachedLockActor");
                    if (!Parent.IsA("Tiered_Chest_Athena_FactionChest_C") || Parent.GetBoolProperty("bAlreadySearched") || Actor.GetProperty<uint8>("LockState") != 1) continue;
                    const float D = (AActor(Actor).GetActorLocation() - Location).SizeSquared();
                    if (D < Distance) { Distance = D; Scanner = Actor; }
                }
                if (!Scanner) { ++TestFailures; return; }
                const auto Parent = Scanner.GetObjectProperty("AttachedLockActor");
                FFortLoot Loot; Loot.Initialize(Engine);
                const bool LockedSearch = Loot.SearchContainer(Parent, Pawn);
                const auto Slot = Runtime.GetMemory().ReadPointer(Parent.GetAddress()) + GetActiveBuildProfile().EngineOffsets.ContainerSpawnLootVirtualIndex * sizeof(FRemoteAddress);
                const auto Channel = Bridge.InstallPointerHook(Slot, EHookDispatchMode::Blocking, [&](const FHookInvocation& Hit) {
                    return FHookResponse::OverrideWith(Loot.SpawnContainerLoot(Runtime.MakeHandle(Hit.IntegerArguments[0]), Runtime.MakeHandle(Hit.IntegerArguments[1])) ? 1 : 0);
                });
                struct FSpawnCleanup { FGameThreadBridge& Bridge; int32 Channel; ~FSpawnCleanup() { if(Channel>=0) Bridge.RemoveHook(Channel); } } SpawnCleanup{Bridge,Channel};
                const auto Tags = Scanner.GetArrayProperty("TC_Required");
                for(int I=0;I<Tags.ArrayNum&&I<16;++I) std::printf("  required=%s\n", Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Tags.Data + I*8)).c_str());
                AActor(Pawn).TeleportTo(AActor(Scanner).GetActorLocation() + RotateVector(AActor(Scanner).GetActorRotation(), FVector(180,0,70)), {});
                auto Face = AActor(Scanner).GetActorRotation(); Face.Yaw += 180;
                PC.InvokeFunction("SetControlRotation", &Face, sizeof(Face));
                const auto Address = Pawn.GetAddress();
                const auto Before = Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortPickup")).size();
                const auto Function = Scanner.FindFunction("BlueprintOnInteract");
                auto Parameters = FortAssets::MakeParameters(Runtime, Function);
                const auto Input = Runtime.FindPropertyInStruct(Function.GetAddress(), "InteractingPawn");
                std::memcpy(Parameters.data() + Input.Offset, &Address, sizeof(Address));
                std::printf("  scanner=%s lockedSearch=%d start=%d\n", Scanner.GetName().c_str(), LockedSearch, Scanner.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size()));
                Bridge.EndGameThreadHold();
                const auto ScanStart = FPlatformMisc::GetTimeMilliseconds();
                while(FPlatformMisc::GetTimeMilliseconds()-ScanStart<6000) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
                if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
                const auto After = Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortPickup")).size();
                std::printf("  scan passed=%d lock=%d searched=%d pickups=%zu -> %zu\n", Scanner.GetBoolProperty("PassedScan"), Scanner.GetProperty<uint8>("LockState"), Parent.GetBoolProperty("bAlreadySearched"), Before, After);
                if (LockedSearch || !Scanner.GetBoolProperty("PassedScan") || !Parent.GetBoolProperty("bAlreadySearched") || After<=Before) ++TestFailures;
                Loot.Reset();
            }
            AActor(Pawn).TeleportTo(Origin, {});
        } else if (Parts[0] == "enter-booth") {
            if (!EnterPhantomBooth()) ++TestFailures;
        } else if (Parts[0] == "test-disguise") {
            // With the host: a disguised player stands unseen beside a guard, and
            // loses the disguise and its outfit on shooting it and on being shot.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const FFortInventory Items{AFortPlayerControllerAthena(PC)};
            if (!Pawn || !bHostDrivesAI) { std::printf("  needs a live pawn and --with-host\n"); ++TestFailures; return; }
            const auto Origin = AActor(Pawn).GetActorLocation();
            const auto Head = [&]() {
                const auto Meshes = Pawn.FindProperty("CharacterPartSkeletalMeshComponents");
                const auto Mesh = Meshes.IsValid() ? Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Pawn.GetAddress() + Meshes.Offset)) : FObjectHandle();
                return Mesh.GetObjectProperty("SkeletalMesh").GetName();
            };
            const auto Disguised = [&]() {
                for (int I = 0; I < Items.GetItemCount(); ++I)
                    if (Items.GetItemAt(I).ItemDefinition.GetName().starts_with("AGID_Disguise_")) return true;
                return false;
            };
            const auto RemovalAbilities = [&]() {
                int Count = 0;
                ForEachAbilitySpec([&](const std::string& Name, uint8, const FObjectHandle&) { Count += Name == "GA_Athena_Disguise_Remove_C"; });
                return Count;
            };
            const auto Count = [&](const std::vector<FDamageEvent>& Events, const char* Tag, const FObjectHandle& Target) {
                int Matches = 0;
                for (const auto& Event : Events) Matches += Event.On == Pawn && Event.Tag.starts_with(Tag) && (!Target || Event.Target == Target);
                return Matches;
            };
            for (int I = Items.GetItemCount() - 1; I >= 0; --I)
                if (Items.GetItemAt(I).ItemDefinition.GetName().starts_with("AGID_Disguise_")) Items.RemoveItem(Items.GetItemAt(I).ItemGuid);
            if (!RunGame(2500)) { ++TestFailures; return; }
            const auto Outfit = Head();
            // The host grants the removal ability at its next player refresh (1 s).
            if (!EnterPhantomBooth() || !RunGame(2500)) { ++TestFailures; return; }
            const auto Costume = Head();
            std::printf("  outfit %s -> %s removal abilities=%d\n", Outfit.c_str(), Costume.c_str(), RemovalAbilities());
            if (Costume == Outfit || RemovalAbilities() != 1) ++TestFailures;

            // Unseen: 4-6 m from one of the nearest guards, in its view (no wall
            // between), within the hearing radius where it would notice anyone else.
            std::vector<FObjectHandle> Guards;
            for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("BP_MangPlayerPawn_Parent_C")))
                if (AFortPlayerPawnAthena(Actor).GetHealth() > 0 && Actor.GetName().find("Boss") == std::string::npos) Guards.push_back(Actor);
            const auto Booth = AActor(Pawn).GetActorLocation();
            std::sort(Guards.begin(), Guards.end(), [&](const FObjectHandle& A, const FObjectHandle& B) {
                return (AActor(A).GetActorLocation() - Booth).SizeSquared() < (AActor(B).GetActorLocation() - Booth).SizeSquared(); });
            FObjectHandle Guard;
            for (size_t Index = 0; !Guard && Index < std::min<size_t>(Guards.size(), 12); ++Index)
                for (const float Yaw : {0.0f, 90.0f, 180.0f, 270.0f, 45.0f, 135.0f, 225.0f, 315.0f}) {
                    const auto Candidate = Guards[Index];
                    auto Side = AActor(Candidate).GetActorRotation(); Side.Yaw += Yaw;
                    AActor(Pawn).TeleportTo(AActor(Candidate).GetActorLocation() + RotateVector(Side, FVector(Yaw < 45 || Yaw >= 315 ? 600 : 400, 0, 50)), {});
                    AFortPlayerPawnAthena(Pawn).SetMovementMode(EMovementMode::Walking, 0);
                    AimCameraAt(AActor(Candidate).GetActorLocation() + FVector(0, 0, 20));
                    if (!RunGame(300)) { ++TestFailures; return; }
                    AimCameraAt(AActor(Candidate).GetActorLocation() + FVector(0, 0, 20));
                    if (CrosshairActor(true) == Candidate) { Guard = Candidate; break; }
                }
            if (!Guard) { std::printf("  no guard in view\n"); ++TestFailures; AActor(Pawn).TeleportTo(Origin, {}); return; }
            AFortPlayerPawnAthena(Pawn).SetHealth(100); AFortPlayerPawnAthena(Pawn).SetShield(100);
            AFortPlayerPawnAthena(Pawn).SetCanBeDamaged(true);
            if (!RunGame(6000)) { ++TestFailures; return; }
            const float Vitals = AFortPlayerPawnAthena(Pawn).GetHealth() + AFortPlayerPawnAthena(Pawn).GetShield();
            const uint8 Alert = Guard.GetProperty<uint8>("AlertLevel");
            std::printf("  beside %s for 6 s: vitals=%.0f alert=%u disguised=%d\n", Guard.GetName().c_str(), Vitals, Alert, Disguised());
            if (Vitals < 200 || Alert > 1 || !Disguised()) ++TestFailures;

            // An unbreakable floor 50 m up: nothing stands in the line of fire.
            const auto Post = AActor(Guard).GetActorLocation();
            struct FRestore { std::vector<std::function<void()>> Work; ~FRestore() { for (auto It = Work.rbegin(); It != Work.rend(); ++It) (*It)(); } } Restore;
            Restore.Work.push_back([=]() {
                AActor(Guard).TeleportTo(Post, {}); AActor(Pawn).TeleportTo(Origin, {});
                AFortPlayerPawnAthena(Pawn).SetHealth(100); AFortPlayerPawnAthena(Pawn).SetShield(100); AFortPlayerPawnAthena(Pawn).SetCanBeDamaged(true);
            });
            auto Transform = FTransform::FromLocation(Origin + FVector(0, 0, 5000));
            Transform.Scale3D = {8, 8, 1};
            const auto& World = Engine.GetWorld();
            const auto Platform = World.BeginDeferredSpawnActor(Runtime.FindClass("PBWA_W1_Floor_C"), Transform);
            if (!Platform) { ++TestFailures; return; }
            Restore.Work.push_back([=]() { AActor(Platform).DestroyActor(); });
            Platform.SetBoolProperty("bForciblyStructurallySupported", true); Platform.SetBoolProperty("bRegisterWithStructuralGrid", false);
            if (!World.FinishSpawningActor(Platform, Transform)) { ++TestFailures; return; }
            struct { FRemoteAddress Owner, Controller; uint8 Animations = 0; uint8 Pad[7]{}; } Init{Platform.GetAddress(), 0};
            Platform.SetBoolProperty("bPlayerPlaced", true); Platform.InvokeFunction("InitializeKismetSpawnedBuildingActor", &Init, sizeof(Init));
            Platform.SetBoolProperty("bCanBeDamaged", false);
            // A floor's pivot is the middle of its -Y edge.
            const auto Middle = Transform.Translation + FVector(0, 256 * Transform.Scale3D.Y, 0);
            const auto Floor = FortAI::Trace(Pawn, Middle + FVector(0, 0, 200), Middle - FVector(0, 0, 200));
            if (!Floor.bValid || !Floor.bBlocking || Floor.Actor != Platform) { std::printf("  temporary floor has no collision\n"); ++TestFailures; return; }
            const auto Top = Floor.Point + FVector(0, 0, 90);
            const auto Stand = [&](const FObjectHandle& Actor, const FVector& Location) {
                AActor(Actor).TeleportTo(Location, {});
                AFortPlayerPawnAthena(Actor).SetMovementMode(EMovementMode::Walking, 0);
                Actor.GetObjectProperty("CharacterMovement").InvokeFunction("StopMovementImmediately");
            };

            // Damage dealt: the guard, away from its post (so it stays calm), 4 m in front.
            AFortPlayerPawnAthena(Pawn).SetCanBeDamaged(false);
            Stand(Pawn, Top); Stand(Guard, Top + FVector(400, 0, 0));
            const auto Definition = Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/WID_Assault_Auto_Athena_C_Ore_T02.WID_Assault_Auto_Athena_C_Ore_T02");
            auto Item = Items.FindItemByDefinition(Definition);
            if (!Item.IsValid()) { Items.AddItem(Definition, 1, FFortLoot::GetClipSize(Definition)); Item = Items.FindItemByDefinition(Definition); }
            Items.AddItem(FFortLoot::GetAmmoDefinition(Definition), 90);
            if (!Item.IsValid() || !Items.EquipItem(Item.ItemGuid) || !RunGame(800)) { ++TestFailures; return; }
            AimCameraAt(AActor(Guard).GetActorLocation() + FVector(0, 0, 20));
            if (!RunGame(300)) { ++TestFailures; return; }
            AimCameraAt(AActor(Guard).GetActorLocation() + FVector(0, 0, 20));
            const float GuardBefore = AFortPlayerPawnAthena(Guard).GetHealth() + AFortPlayerPawnAthena(Guard).GetShield();
            uint8 Mode = 0;
            std::vector<FDamageEvent> Shots;
            Pawn.InvokeFunction("PawnStartFire", &Mode, sizeof(Mode));
            const bool Fired = RunGameWatchingDamage(600, Shots);
            Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
            if (!Fired || !RunGame(3000)) { ++TestFailures; return; }
            const float GuardAfter = AFortPlayerPawnAthena(Guard).GetHealth() + AFortPlayerPawnAthena(Guard).GetShield();
            std::printf("  shot the guard: %.0f -> %.0f, hits dealt=%d, disguised=%d outfit=%s\n", GuardBefore, GuardAfter,
                Count(Shots, "Event.Damage.Dealt", Guard), Disguised(), Head().c_str());
            if (GuardAfter >= GuardBefore || Disguised() || Head() != Outfit) ++TestFailures;
            AActor(Guard).TeleportTo(Post, {});

            // Damage taken: a player bot, which a disguise does not fool, shoots the
            // player's health (no shield) until the disguise ends.
            if (!EnterPhantomBooth() || !RunGame(2500)) { ++TestFailures; return; }
            std::printf("  disguised again: outfit=%s removal abilities=%d\n", Head().c_str(), RemovalAbilities());
            if (Head() != Costume || RemovalAbilities() != 1) ++TestFailures;
            FObjectHandle Bot;
            for (const auto& Actor : World.GetAllActorsOfClass(Runtime.FindClass("BP_PlayerPawn_Athena_Phoebe_C")))
                if (AFortPlayerPawnAthena(Actor).GetHealth() > 0 && !Actor.GetBoolProperty("bIsDBNO")) { Bot = Actor; break; }
            if (!Bot) { std::printf("  no player bot alive\n"); ++TestFailures; return; }
            const auto BotPost = AActor(Bot).GetActorLocation();
            Restore.Work.push_back([=]() { AActor(Bot).TeleportTo(BotPost, {}); });
            Stand(Pawn, Top); Stand(Bot, Top + FVector(600, 0, 0));
            AFortPlayerPawnAthena(Pawn).SetHealth(100); AFortPlayerPawnAthena(Pawn).SetShield(0);
            AFortPlayerPawnAthena(Pawn).SetCanBeDamaged(true);
            std::vector<FDamageEvent> Hits;
            for (int Wait = 0; Wait < 20 && Disguised() && AFortPlayerPawnAthena(Pawn).GetHealth() > 40; ++Wait)
                if (!RunGameWatchingDamage(500, Hits)) { ++TestFailures; return; }
            AFortPlayerPawnAthena(Pawn).SetCanBeDamaged(false);
            if (!RunGame(3000)) { ++TestFailures; return; }
            std::printf("  shot by %s: health=%.0f received=%d disguised=%d outfit=%s\n", Bot.GetName().c_str(), AFortPlayerPawnAthena(Pawn).GetHealth(),
                Count(Hits, "Event.Damage.Received", {}), Disguised(), Head().c_str());
            if (!Count(Hits, "Event.Damage.Received", {}) || Disguised() || Head() != Outfit) ++TestFailures;

            // The ability finishes its outfit swap before the host revokes it.
            int Remaining = RemovalAbilities();
            for (int Wait = 0; Remaining && Wait < 10 && RunGame(1000); ++Wait) Remaining = RemovalAbilities();
            std::printf("  removal abilities afterwards=%d\n", Remaining);
            if (Remaining) ++TestFailures;
        } else if (Parts[0] == "disguise-state") {
            const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
            const FFortInventory Items{AFortPlayerControllerAthena(PC)};
            const auto PrintTags = [&](const FObjectHandle& Effect) {
                const auto Default = Effect ? Runtime.FindObject("Default__" + Effect.GetName(), Effect) : FObjectHandle();
                const auto Tags = Default.GetPropertyAddress("InheritableOwnedTagsContainer");
                const auto Array = Tags ? Runtime.GetMemory().Read<FScriptArrayView>(Tags) : FScriptArrayView{};
                for (int I = 0; Array.Data && I < Array.ArrayNum && I < 16; ++I)
                    std::printf("    %s owns %s\n", Effect.GetName().c_str(), Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Array.Data + I * 8)).c_str());
            };
            for (int I = 0; I < Items.GetItemCount(); ++I) {
                const auto Item = Items.GetItemAt(I);
                if (!Item.ItemDefinition.GetName().starts_with("AGID_Disguise_")) continue;
                std::printf("  item=%s count=%d\n", Item.ItemDefinition.GetName().c_str(), Item.Count);
                const auto SetAddress = Item.ItemDefinition.GetPropertyAddress("AbilitySet");
                const auto Set = SetAddress ? FortAssets::ResolveSoftObject(Runtime, SetAddress, Runtime.FindClass("FortAbilitySet")) : FObjectHandle();
                const auto Hard = Set.GetArrayProperty("GrantedGameplayEffects");
                const auto Type = Runtime.FindObject("/Script/FortniteGame.GameplayEffectApplicationInfoHard");
                const auto Field = Type ? Runtime.FindPropertyInStruct(Type.GetAddress(), "GameplayEffect") : FPropertyInfo();
                const auto Stride = Type ? Runtime.GetMemory().Read<int32>(Type.GetAddress() + Layout.UStruct_PropertiesSize) : 0;
                for (int J = 0; Field.IsValid() && Stride > 0 && J < Hard.ArrayNum && J < 16; ++J)
                    PrintTags(Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Hard.Data + J * Stride + Field.Offset)));
            }
            const auto Meshes = Pawn.FindProperty("CharacterPartSkeletalMeshComponents");
            for (int I = 0; Meshes.IsValid() && Meshes.ElementSize == 8 && I < std::min(Meshes.ArrayDim, 16); ++I) {
                const auto Mesh = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Pawn.GetAddress() + Meshes.Offset + I * 8));
                if (const auto Asset = Mesh.GetObjectProperty("SkeletalMesh")) std::printf("  part[%d]=%s\n", I, Asset.GetName().c_str());
            }
            const auto Origin = AActor(Pawn).GetActorLocation();
            std::printf("  health=%.0f shield=%.0f\n", AFortPlayerPawnAthena(Pawn).GetHealth(), AFortPlayerPawnAthena(Pawn).GetShield());
            for (const auto& Guard : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("BP_MangPlayerPawn_Parent_C"))) {
                if (AFortPlayerPawnAthena(Guard).GetHealth() <= 0) continue;
                const float Distance = (AActor(Guard).GetActorLocation() - Origin).Size();
                if (Distance > 15000) continue;
                std::printf("  guard=%s distance=%.0f disguise=%s alert=%u\n", Guard.GetName().c_str(), Distance,
                    Runtime.GetNameString(Guard.GetProperty<FName>("TC_DisguiseTag")).c_str(), Guard.GetProperty<uint8>("AlertLevel"));
            }
        } else if (Parts[0] == "goto-guard") {
            // In front of the nearest living guard (optionally of a class name), facing it, with damage enabled.
            const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
            const float Distance = Parts.size() > 1 ? std::stof(Parts[1]) : 900;
            FObjectHandle Guard;
            const auto Origin = AActor(Pawn).GetActorLocation();
            for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass(Parts.size() > 3 ? Parts[3] : "BP_MangPlayerPawn_Parent_C")))
                if (AFortPlayerPawnAthena(Actor).GetHealth() > 0 && (Parts.size() < 3 || Actor.GetName().find(Parts[2]) != std::string::npos) && (!Guard ||
                    (AActor(Actor).GetActorLocation() - Origin).SizeSquared() < (AActor(Guard).GetActorLocation() - Origin).SizeSquared())) Guard = Actor;
            if (!Pawn || !Guard) { ++TestFailures; return; }
            const auto Facing = AActor(Guard).GetActorRotation();
            AActor(Pawn).TeleportTo(AActor(Guard).GetActorLocation() + RotateVector(Facing, FVector(Distance, 0, 50)), {});
            FRotator Look = Facing; Look.Yaw += 180; Look.Pitch = 0;
            PC.InvokeFunction("SetControlRotation", &Look, sizeof(Look));
            AFortPlayerPawnAthena(Pawn).SetHealth(100); AFortPlayerPawnAthena(Pawn).SetShield(100);
            AFortPlayerPawnAthena(Pawn).SetCanBeDamaged(true);
            std::printf("  guard=%s disguise=%s distance=%.0f\n", Guard.GetName().c_str(),
                Runtime.GetNameString(Guard.GetProperty<FName>("TC_DisguiseTag")).c_str(), Distance);
        } else if (Parts[0] == "remove-item-native" && Parts.size() > 1) {
            // FortKismetLibrary::K2_RemoveItemFromPlayer, as Blueprint abilities call it.
            const auto Definition = Runtime.FindObject(Parts[1], Runtime.FindClass("FortWorldItemDefinition"));
            struct { FRemoteAddress Controller, Definition; int32 Amount; uint8 bForce; uint8 Pad[3]{}; int32 Result = -1; uint32 Pad2 = 0; }
                Parameters{LiveObject("pc").GetAddress(), Definition.GetAddress(), Parts.size() > 2 ? std::stoi(Parts[2]) : 1, 0};
            static_assert(sizeof(Parameters) == 32);
            const bool Called = Runtime.GetClassDefaultObject("FortKismetLibrary").InvokeFunction("K2_RemoveItemFromPlayer", &Parameters, sizeof(Parameters));
            std::printf("  %s called=%d removed=%d\n", Definition.GetName().c_str(), Called, Parameters.Result);
        } else if (Parts[0] == "send-event" && Parts.size() > 1) {
            // UAbilitySystemBlueprintLibrary::SendGameplayEventToActor to the local
            // pawn, from itself, as native damage sends Event.Damage.Received.
            const auto Pawn = LiveObject("pawn");
            std::vector<uint8> Parameters(192);
            const auto Tag = Runtime.FindName(Parts[1]);
            const auto Address = Pawn.GetAddress();
            std::memcpy(Parameters.data(), &Address, 8);
            std::memcpy(Parameters.data() + 8, &Tag, 8);
            std::memcpy(Parameters.data() + 16, &Tag, 8);
            std::memcpy(Parameters.data() + 24, &Address, 8);
            std::memcpy(Parameters.data() + 32, &Address, 8);
            const bool Called = Runtime.GetClassDefaultObject("AbilitySystemBlueprintLibrary").InvokeFunction("SendGameplayEventToActor", Parameters.data(), Parameters.size());
            std::printf("  %s tag=%s called=%d\n", Parts[1].c_str(), Runtime.GetNameString(Tag).c_str(), Called);
        } else if (Parts[0] == "activate-ability" && Parts.size() > 1) {
            const auto Class = Runtime.FindClass(Parts[1]);
            struct { FRemoteAddress Class; uint8 AllowRemote = 1; uint8 Result = 0; uint8 Pad[6]{}; } Parameters{Class.GetAddress()};
            const bool Called = LiveObject("playerstate").GetObjectProperty("AbilitySystemComponent").InvokeFunction("TryActivateAbilityByClass", &Parameters, sizeof(Parameters));
            std::printf("  %s called=%d activated=%u\n", Parts[1].c_str(), Called, Parameters.Result);
        } else if (Parts[0] == "watch-calls" && Parts.size() > 2) {
            // Counts reflected calls of Class::Function (UFunction::Func) while the
            // next commands run: watch-calls:<Class>:<Function>[,...] then later ones.
            std::vector<std::pair<std::string, int32>> Channels;
            static std::map<std::string, int> Hits;
            for (const auto& Name : Split(Parts[2], ',')) {
                const auto Function = Runtime.GetClassDefaultObject(Parts[1]).FindFunction(Name);
                if (!Function) { std::printf("  %s not found\n", Name.c_str()); continue; }
                const auto Channel = Runtime.GetBridge().InstallPointerHook(Function.GetAddress() + Layout.UFunction_ExecFunction, EHookDispatchMode::Blocking,
                    [Name](const FHookInvocation&) { ++Hits[Name]; return FHookResponse::ContinueToOriginal(); });
                if (Channel >= 0) Channels.push_back({Name, Channel});
            }
            AfterRelease.push_back([Channels]() {
                for (const auto& [Name, Channel] : Channels) {
                    Runtime.GetBridge().RemoveHook(Channel);
                    std::printf("  calls of %s=%d\n", Name.c_str(), Hits[Name]);
                }
            });
        } else if (Parts[0] == "watch-slot" && Parts.size() > 1) {
            // watch-slot:<hex RVA of a vtable entry> counts the calls through that function pointer (e.g. a
            // Slate widget's OnPaint) while the next commands run, and prints the first this pointer.
            const FRemoteAddress Slot = Runtime.GetImage().GetBaseAddress() + std::stoull(Parts[1], nullptr, 16);
            // With :<argument index>, also dumps 96 bytes at that pointer argument of the first call (a geometry).
            static int SlotHits = 0;
            static uint64 FirstThis = 0;
            static uint8 Dump[96]{};
            static int DumpArgument = -1;
            static uint64 FirstArgument = 0;
            SlotHits = 0; FirstArgument = 0; FirstThis = 0; DumpArgument = Parts.size() > 2 ? std::stoi(Parts[2]) : -1;
            const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
                [](const FHookInvocation& Hit) {
                    if (!SlotHits++) {
                        FirstThis = Hit.IntegerArguments[0];
                        if (DumpArgument >= 0 && DumpArgument < 6) Runtime.GetMemory().ReadRaw(Hit.IntegerArguments[DumpArgument], Dump, sizeof(Dump));
                        if (DumpArgument >= 0 && DumpArgument < 6) FirstArgument = Hit.IntegerArguments[DumpArgument];
                    }
                    if (DumpArgument >= 0 && DumpArgument < 6) {
                        static std::map<uint64, int>* Seen = nullptr;
                        if (!Seen) Seen = new std::map<uint64, int>();
                        if ((*Seen)[Hit.IntegerArguments[DumpArgument]]++ == 0 && Seen->size() < 8) {
                            const auto Object = Runtime.MakeHandle(Hit.IntegerArguments[DumpArgument]);
                            std::printf("  call %d argument %d = %s\n", SlotHits, DumpArgument, Object && Object.GetClass() ? (Object.GetClass().GetName() + " " + Object.GetName()).c_str() : "?");
                        }
                    }
                    return FHookResponse::ContinueToOriginal();
                });
            std::printf("  hooked=%d\n", Channel >= 0);
            if (Channel >= 0) AfterRelease.push_back([Channel]() {
                Runtime.GetBridge().RemoveHook(Channel);
                std::printf("  calls=%d first this=0x%llx\n", SlotHits, FirstThis);
                if (DumpArgument >= 0) {
                    const auto Object = FirstArgument ? Runtime.MakeHandle(FirstArgument) : FObjectHandle();
                    std::printf("  argument %d = 0x%llx %s\n", DumpArgument, FirstArgument, Object && Object.GetClass() ? (Object.GetClass().GetName() + " " + Object.GetName()).c_str() : "?");
                    std::printf("  argument %d floats:", DumpArgument);
                    for (size_t Index = 0; Index < sizeof(Dump) / 4; ++Index) { float Value; std::memcpy(&Value, Dump + Index * 4, 4); std::printf(" %g", Value); }
                    std::printf("\n");
                }
            });
        } else if (Parts[0] == "find-qword" && Parts.size() > 3) {
            // find-qword:<hex RVA>:<hex size>:<hex value> prints the image RVAs holding that qword (e.g. the
            // static UClass pointer of a class, to find its StaticClass getter).
            const auto Base = Runtime.GetImage().GetBaseAddress();
            const FRemoteAddress Start = Base + std::stoull(Parts[1], nullptr, 16);
            const size_t Size = std::stoull(Parts[2], nullptr, 16);
            const uint64 Value = std::stoull(Parts[3], nullptr, 16);
            std::vector<uint64> Chunk(0x20000);
            for (size_t Offset = 0; Offset < Size; Offset += Chunk.size() * 8) {
                const size_t Count = std::min(Chunk.size(), (Size - Offset) / 8);
                if (!Runtime.GetMemory().ReadRaw(Start + Offset, Chunk.data(), Count * 8)) continue;
                for (size_t Index = 0; Index < Count; ++Index)
                    if (Chunk[Index] == Value) std::printf("  at RVA 0x%llx\n", Start + Offset + Index * 8 - Base);
            }
        } else if (Parts[0] == "find-vtable" && Parts.size() > 3) {
            // find-vtable:<hex address>:<hex vtable RVA>:<depth> follows heap pointers from raw (Slate) memory,
            // 0x600 bytes per object, and prints each path to an object whose vtable is that RVA.
            const auto Base = Runtime.GetImage().GetBaseAddress();
            const FRemoteAddress Wanted = Base + std::stoull(Parts[2], nullptr, 16);
            const int MaxDepth = std::stoi(Parts[3]);
            std::set<FRemoteAddress> Seen;
            std::function<void(FRemoteAddress, int, std::string)> Visit = [&](FRemoteAddress Address, int Depth, std::string Path) {
                if (!Seen.insert(Address).second || Seen.size() > 20000) return;
                std::vector<uint64> Words(0x600 / 8);
                if (!Runtime.GetMemory().ReadRaw(Address, Words.data(), Words.size() * 8)) return;
                if (Words[0] == Wanted) std::printf("  found 0x%llx via %s\n", Address, Path.c_str());
                if (Depth >= MaxDepth) return;
                for (size_t Index = 1; Index < Words.size(); ++Index) {
                    const uint64 Word = Words[Index];
                    if (Word < 0x140000000ull || Word > 0x400000000ull || (Word & 7)) continue;
                    char Step[32]; std::snprintf(Step, sizeof(Step), "+0x%zx>", Index * 8);
                    Visit(Word, Depth + 1, Path + Step);
                }
            };
            Visit(std::stoull(Parts[1], nullptr, 16), 0, "");
            std::printf("  visited %zu\n", Seen.size());
        } else if (Parts[0] == "override-slot" && Parts.size() > 3) {
            // override-slot:<object>:<hex vtable byte offset>:<object> makes that virtual of the object's
            // class return the other object while the next commands run (e.g. a map manager's paint material).
            const auto Object = LiveObject(Parts[1]), Value = LiveObject(Parts[3]);
            if (!Object || !Value) { std::printf("  no object\n"); ++TestFailures; return; }
            const FRemoteAddress Slot = Runtime.GetMemory().ReadPointer(Object.GetAddress()) + std::stoull(Parts[2], nullptr, 16);
            const uint64 Returned = Value.GetAddress();
            const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
                [Returned](const FHookInvocation&) { return FHookResponse::OverrideWith(Returned); });
            std::printf("  slot RVA 0x%llx hooked=%d\n", Slot - Runtime.GetImage().GetBaseAddress(), Channel >= 0);
            if (Channel >= 0) AfterRelease.push_back([Channel]() { Runtime.GetBridge().RemoveHook(Channel); });
        } else if (Parts[0] == "controller-from-actor") {
            // FortKismetLibrary::GetFortPlayerControllerFromActor on the local pawn and its avatar.
            const auto Pawn = LiveObject("pawn");
            const auto Avatar = LiveObject("playerstate").GetObjectProperty("AbilitySystemComponent").GetObjectProperty("AvatarActor");
            for (const auto& Actor : {Pawn, Avatar}) {
                struct { FRemoteAddress Actor, Result = 0; } Parameters{Actor.GetAddress()};
                const bool Called = Runtime.GetClassDefaultObject("FortKismetLibrary").InvokeFunction("GetFortPlayerControllerFromActor", &Parameters, sizeof(Parameters));
                std::printf("  %s called=%d controller=%s pawn.Controller=%s\n", Actor.GetName().c_str(), Called,
                    Runtime.MakeHandle(Parameters.Result).GetName().c_str(), Actor.GetObjectProperty("Controller").GetName().c_str());
            }
        } else if (Parts[0] == "vslot" && Parts.size() > 2) {
            // vslot:<object, e.g. default/FortProjectileBase>:<hex vtable offset> the RVAs of the object's vtable
            // and of that entry, with the entry's first bytes (55 48 89 e5 5d c3 is a stripped empty body).
            const auto Object = LiveObject(Parts[1]);
            if (!Object) { std::printf("  object not available\n"); return; }
            const auto Base = Runtime.GetImage().GetBaseAddress();
            const auto Table = Runtime.GetMemory().ReadPointer(Object.GetAddress());
            const auto Entry = Runtime.GetMemory().ReadPointer(Table + std::stoull(Parts[2], nullptr, 16));
            uint8 Bytes[24]{};
            Runtime.GetMemory().ReadRaw(Entry, Bytes, sizeof(Bytes));
            std::printf("  vtable RVA 0x%llx, entry RVA 0x%llx:", Table - Base, Entry - Base);
            for (const auto Byte : Bytes) std::printf(" %02x", Byte);
            std::printf("\n");
        } else if ((Parts[0] == "code" || Parts[0] == "mem") && Parts.size() > 2) {
            // Live bytes of the game image at an RVA (code), or at an absolute address
            // (mem), for checking installed detours and bridge channels.
            const auto Address = (Parts[0] == "code" ? Runtime.GetImage().GetBaseAddress() : 0) + std::stoull(Parts[1], nullptr, 16);
            std::vector<uint8> Bytes(std::min<size_t>(std::stoul(Parts[2]), 256));
            Runtime.GetMemory().ReadRaw(Address, Bytes.data(), Bytes.size());
            std::printf("  %s:", Parts[1].c_str());
            for (const auto Byte : Bytes) std::printf(" %02x", Byte);
            std::printf("\n");
        } else if (Parts[0] == "call" && Parts.size() > 1) {
            // call:<hex RVA>[:<arg>...] calls a native function on the game thread. Each argument is an
            // object (pc, pawn, gamestate, a path, 0x address), "out" (a zeroed 64-byte buffer, printed
            // after the call) or a decimal integer. Prints rax.
            auto& Bridge = Runtime.GetBridge();
            std::vector<uint64> Arguments;
            FRemoteAddress Out = 0;
            for (size_t Index = 2; Index < Parts.size(); ++Index) {
                if (Parts[Index] == "out") {
                    const uint8 Zero[64]{};
                    Out = Bridge.GetArena().AllocateAndWrite(Zero, sizeof(Zero));
                    Arguments.push_back(Out);
                } else if (!Parts[Index].empty() && (std::isdigit(static_cast<unsigned char>(Parts[Index][0])) || Parts[Index][0] == '-'))
                    Arguments.push_back(static_cast<uint64>(std::stoll(Parts[Index])));
                else Arguments.push_back(LiveObject(Parts[Index]).GetAddress());
            }
            const uint64 Result = Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + std::stoull(Parts[1], nullptr, 16), Arguments);
            std::printf("  called=%d rax=0x%llx\n", Bridge.WasLastCallSuccessful(), Result);
            if (Out) {
                uint8 Bytes[64]{};
                Runtime.GetMemory().ReadRaw(Out, Bytes, sizeof(Bytes));
                std::printf("  out:");
                for (const auto Byte : Bytes) std::printf(" %02x", Byte);
                std::printf("\n");
            }
        } else if (Parts[0] == "poke" && Parts.size() > 2) {
            // poke:<hex address>:<hex qword> writes one qword (experiments on raw Slate state); prints the old value.
            const FRemoteAddress Address = std::stoull(Parts[1], nullptr, 16);
            const uint64 Old = Runtime.GetMemory().Read<uint64>(Address);
            std::printf("  0x%llx: %016llx -> %s written=%d\n", Address, Old, Parts[2].c_str(),
                Runtime.GetMemory().Write<uint64>(Address, std::stoull(Parts[2], nullptr, 16)));
        } else if (Parts[0] == "object-index" && Parts.size() > 1) {
            // object-index:<hex index> the live object at that GUObjectArray index (weak pointers in raw dumps).
            const auto Object = Runtime.GetObjectByIndex(static_cast<int32>(std::stoul(Parts[1], nullptr, 16)));
            std::printf("  %s @ 0x%llx\n", Object ? Object.GetFullName().c_str() : "null", Object ? Object.GetAddress() : 0);
        } else if (Parts[0] == "scan-pointers" && Parts.size() > 2) {
            // scan-pointers:<hex address>:<hex size>[:<class filter>] names each qword of raw (e.g. Slate)
            // memory that points at a live UObject, optionally only objects whose class name contains the filter.
            const FRemoteAddress Start = std::stoull(Parts[1], nullptr, 16);
            const size_t Size = std::min<size_t>(std::stoul(Parts[2], nullptr, 16), 0x4000);
            std::map<FRemoteAddress, FObjectHandle> Objects;
            for (int32 Index = 0; Index < Runtime.GetObjectCount(); ++Index)
                if (const auto Object = Runtime.GetObjectByIndex(Index)) Objects.emplace(Object.GetAddress(), Object);
            std::vector<uint64> Words(Size / 8);
            Runtime.GetMemory().ReadRaw(Start, Words.data(), Words.size() * 8);
            for (size_t Index = 0; Index < Words.size(); ++Index) {
                const auto Found = Objects.find(Words[Index]);
                if (Found == Objects.end()) continue;
                const auto Name = Found->second.GetFullName();
                if (Parts.size() > 3 && Name.find(Parts[3]) == std::string::npos) continue;
                std::printf("  +0x%zx %s\n", Index * 8, Name.c_str());
            }
        } else if (Parts[0] == "mid-params" && Parts.size() > 1) {
            // mid-params:<material instance> its parent and every texture, scalar and vector parameter.
            const auto Material = LiveObject(Parts[1]);
            if (!Material) { std::printf("  no material\n"); ++TestFailures; return; }
            const auto Parent = Material.GetObjectProperty("Parent");
            std::printf("  %s parent=%s\n", Material.GetFullName().c_str(), Parent ? Parent.GetFullName().c_str() : "null");
            const auto& Memory = Runtime.GetMemory();
            const auto InfoType = Runtime.FindObject("/Script/Engine.MaterialParameterInfo");
            const auto NameField = Runtime.FindPropertyInStruct(InfoType.GetAddress(), "Name");
            for (const auto& [ArrayName, TypeName] : std::vector<std::pair<std::string, std::string>>{
                {"TextureParameterValues", "TextureParameterValue"}, {"ScalarParameterValues", "ScalarParameterValue"},
                {"VectorParameterValues", "VectorParameterValue"}}) {
                const auto Type = Runtime.FindObject("/Script/Engine." + TypeName);
                const auto Info = Runtime.FindPropertyInStruct(Type.GetAddress(), "ParameterInfo");
                const auto Value = Runtime.FindPropertyInStruct(Type.GetAddress(), "ParameterValue");
                const int32 Stride = Memory.Read<int32>(Type.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
                const auto Values = Material.GetArrayProperty(ArrayName);
                std::printf("  %s count=%d\n", ArrayName.c_str(), Values.ArrayNum);
                for (int32 Index = 0; Index < Values.ArrayNum && Index < 64; ++Index) {
                    const auto Entry = Values.Data + static_cast<FRemoteAddress>(Index) * Stride;
                    const auto Name = Runtime.GetNameString(Memory.Read<FName>(Entry + Info.Offset + NameField.Offset));
                    if (TypeName == "TextureParameterValue") {
                        const auto Texture = Runtime.MakeHandle(Memory.ReadPointer(Entry + Value.Offset));
                        std::printf("    %s = %s\n", Name.c_str(), Texture ? Texture.GetFullName().c_str() : "null");
                    } else if (TypeName == "ScalarParameterValue") std::printf("    %s = %g\n", Name.c_str(), Memory.Read<float>(Entry + Value.Offset));
                    else {
                        float Color[4]{};
                        Memory.ReadRaw(Entry + Value.Offset, Color, sizeof(Color));
                        std::printf("    %s = %g,%g,%g,%g\n", Name.c_str(), Color[0], Color[1], Color[2], Color[3]);
                    }
                }
            }
        } else if (Parts[0] == "set-exec" && Parts.size() > 3) {
            // set-exec:<Class>:<Function>:<other Function|hex RVA> points a native UFunction at another exec
            // (same parameters) for an experiment; pass the printed original RVA to restore it.
            const auto Object = Runtime.GetClassDefaultObject(Parts[1]);
            const auto Function = Object ? Object.FindFunction(Parts[2]) : FObjectHandle();
            if (!Function) { std::printf("  no function\n"); ++TestFailures; return; }
            const auto Slot = Function.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction;
            const auto Base = Runtime.GetImage().GetBaseAddress();
            FRemoteAddress Exec = 0;
            if (Parts[3].starts_with("0x")) Exec = Base + std::stoull(Parts[3], nullptr, 16);
            else if (const auto Source = Object.FindFunction(Parts[3])) Exec = Runtime.GetMemory().ReadPointer(Source.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction);
            if (!Exec) { std::printf("  no source exec\n"); ++TestFailures; return; }
            std::printf("  %s.%s exec 0x%llx -> 0x%llx written=%d\n", Parts[1].c_str(), Parts[2].c_str(),
                Runtime.GetMemory().ReadPointer(Slot) - Base, Exec - Base, Runtime.GetMemory().Write<FRemoteAddress>(Slot, Exec));
        } else if (Parts[0] == "aim-guard") {
            // The camera on the nearest guard's chest, and what the crosshair trace hits.
            FObjectHandle Guard;
            const auto Origin = AActor(LiveObject("pawn")).GetActorLocation();
            for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass(Parts.size() > 1 ? Parts[1] : "BP_MangPlayerPawn_Parent_C")))
                if (AFortPlayerPawnAthena(Actor).GetHealth() > 0 && (!Guard ||
                    (AActor(Actor).GetActorLocation() - Origin).SizeSquared() < (AActor(Guard).GetActorLocation() - Origin).SizeSquared())) Guard = Actor;
            if (!Guard) { ++TestFailures; return; }
            AimCameraAt(AActor(Guard).GetActorLocation() + FVector(0, 0, 20));
            if (!RunGame(300)) { ++TestFailures; return; }
            AimCameraAt(AActor(Guard).GetActorLocation() + FVector(0, 0, 20));
            std::printf("  guard=%s vitals=%.0f crosshair=%s\n", Guard.GetName().c_str(),
                AFortPlayerPawnAthena(Guard).GetHealth() + AFortPlayerPawnAthena(Guard).GetShield(), CrosshairActor().GetName().c_str());
        } else if (Parts[0] == "fire") {
            // fire:start and fire:stop bracket other commands, such as watch-events.
            const auto Pawn = LiveObject("pawn");
            uint8 Mode = 0;
            if (Parts.size() < 2 || Parts[1] != "stop") Pawn.InvokeFunction("PawnStartFire", &Mode, sizeof(Mode));
            if (Parts.size() > 1 && (Parts[1] == "start" || Parts[1] == "stop")) {
                if (Parts[1] == "stop") Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
                return;
            }
            const bool Fired = RunGame(Parts.size() > 1 ? std::stoull(Parts[1]) : 1000);
            Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
            if (!Fired) ++TestFailures;
        } else if (Parts[0] == "watch-splash") {
            // Passive: logs what each chug splash thrown during the window touches,
            // and samples its velocity, so a real throw shows where a bounce starts.
            // Only events the engine enters through ProcessEvent can be hooked;
            // Blueprint-to-Blueprint calls (SetBounceVelocityPawn) never reach Func,
            // so a bounce is detected from the sampled velocity instead.
            const auto Pawn = LiveObject("pawn");
            const auto SplashClass = Runtime.FindOrLoadObject("/Game/Athena/Items/Consumables/ChillBronco/B_Prj_Athena_ChillBronco.B_Prj_Athena_ChillBronco_C");
            const auto Default = SplashClass ? Runtime.FindObject("Default__B_Prj_Athena_ChillBronco_C", SplashClass) : FObjectHandle();
            if (!Default) { std::printf("  splash class unavailable\n"); ++TestFailures; return; }
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            const auto Now = [&]() { return static_cast<double>(FPlatformMisc::GetTimeMilliseconds() - Start) / 1000.0; };
            const auto Describe = [&](const FObjectHandle& Actor) {
                const auto Movement = Actor.GetObjectProperty("ProjectileMovementComponent");
                const auto Location = AActor(Actor).GetActorLocation();
                const auto Velocity = Movement ? Movement.GetProperty<FVector>("Velocity") : FVector();
                const auto Instigator = Actor.GetObjectProperty("Instigator");
                char Text[256];
                std::snprintf(Text, sizeof(Text), "role=%u at=(%.0f,%.0f,%.0f) v=(%.0f,%.0f,%.0f) instigator=%s",
                    Actor.GetProperty<uint8>("Role"), Location.X, Location.Y, Location.Z, Velocity.X, Velocity.Y, Velocity.Z,
                    Instigator == Pawn ? "self" : Instigator.GetName().c_str());
                return std::string(Text);
            };
            struct FWatched { const char* Name; const char* OtherActor; const char* OtherComponent; };
            constexpr FWatched Watched[] = {
                {"ReceiveHit", "Other", "OtherComp"},
                {"OnTouched", "OtherActor", "OtherComp"},
                {"OnBounce", nullptr, nullptr},
                {"OnExploded", nullptr, nullptr},
                {"BndEvt__CapsuleComponent_K2Node_ComponentBoundEvent_0_ComponentBeginOverlapSignature__DelegateSignature", "OtherActor", "OtherComp"},
                {"BndEvt__ProjectileMovementComponent_K2Node_ComponentBoundEvent_1_OnProjectileStopDelegate__DelegateSignature", nullptr, nullptr},
            };
            std::vector<int32> Channels;
            struct FRemoveHooks { std::function<void()> Work; ~FRemoveHooks() { Work(); } } RemoveHooks{[&]() {
                for (const auto Channel : Channels) Runtime.GetBridge().RemoveHook(Channel);
            }};
            for (const auto& Entry : Watched) {
                const auto Function = Default.FindFunction(Entry.Name);
                if (!Function) { std::printf("  (no %s)\n", Entry.Name); continue; }
                const auto Channel = Runtime.GetBridge().InstallPointerHook(Function.GetAddress() + Layout.UFunction_ExecFunction,
                    EHookDispatchMode::Blocking, [&, Entry, Function](const FHookInvocation& Hit) {
                        const auto Actor = Runtime.MakeHandle(Hit.IntegerArguments[0]);
                        if (!Actor.IsA(SplashClass)) return FHookResponse::ContinueToOriginal();
                        std::string Other;
                        const auto Frame = Hit.IntegerArguments[1];
                        if (Entry.OtherActor && Runtime.GetMemory().ReadPointer(Frame + 0x10) == Function.GetAddress() &&
                            Runtime.GetMemory().ReadPointer(Frame + 0x18) == Actor.GetAddress()) {
                            const FServerFunctionCall Call{Actor, Function, Runtime.GetMemory().ReadPointer(Frame + 0x28)};
                            const auto OtherActor = Call.ReadObject(Entry.OtherActor);
                            Other = " other=" + (OtherActor == Pawn ? std::string("self") : OtherActor.GetName()) +
                                " comp=" + Call.ReadObject(Entry.OtherComponent).GetName();
                        }
                        const std::string_view Name(Entry.Name);
                        const std::string_view Short = Name.substr(0, 6) != "BndEvt" ? Name :
                            Name.find("Overlap") != std::string_view::npos ? "BeginOverlap" : "ProjectileStop";
                        std::printf("  %6.3fs %s %s%s %s\n", Now(), Actor.GetName().c_str(), std::string(Short).c_str(), Other.c_str(),
                            Describe(Actor).c_str());
                        return FHookResponse::ContinueToOriginal();
                    });
                if (Channel >= 0) Channels.push_back(Channel);
            }
            const uint64 Duration = Parts.size() > 1 ? std::stoull(Parts[1]) : 20000;
            std::printf("  watching chug splashes for %.1f s\n", Duration / 1000.0);
            std::map<FRemoteAddress, float> LastVerticalSpeed;
            while (FPlatformMisc::GetTimeMilliseconds() - Start < Duration) {
                if (!RunGame(40)) { ++TestFailures; return; }
                for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(SplashClass)) {
                    const auto Movement = Actor.GetObjectProperty("ProjectileMovementComponent");
                    if (!Movement || Actor.GetBoolProperty("bActorIsBeingDestroyed")) continue;
                    const float Vertical = Movement.GetProperty<FVector>("Velocity").Z;
                    const auto Known = LastVerticalSpeed.find(Actor.GetAddress());
                    if (Known == LastVerticalSpeed.end())
                        std::printf("  %6.3fs %s spawned %s\n", Now(), Actor.GetName().c_str(), Describe(Actor).c_str());
                    else if (Known->second < -50 && Vertical > 50)
                        std::printf("  %6.3fs %s BOUNCED UP %s\n", Now(), Actor.GetName().c_str(), Describe(Actor).c_str());
                    LastVerticalSpeed[Actor.GetAddress()] = Vertical;
                }
            }
        } else if (Parts[0] == "watch-events") {
            std::vector<FDamageEvent> Events;
            if (!RunGameWatchingDamage(Parts.size() > 1 ? std::stoull(Parts[1]) : 10000, Events)) ++TestFailures;
            for (const auto& Event : Events)
                std::printf("  event=%s on=%s instigator=%s target=%s\n", Event.Tag.c_str(), Event.On.GetName().c_str(),
                    Event.Instigator.GetName().c_str(), Event.Target.GetName().c_str());
            std::printf("  damage events=%zu\n", Events.size());
        } else if (Parts[0] == "test-keycard") {
            const AFortPlayerControllerAthena PC(LiveObject("pc"));
            const FFortInventory Inventory(PC);
            const auto Pawn = PC.GetPawn().GetObject();
            const auto Locks = Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("BGA_Athena_Keycard_Lock_BoxFactory_C"));
            if (!Pawn || Locks.empty()) { std::printf("  lock unavailable\n"); ++TestFailures; return; }
            const auto Lock = Locks.front(), Key = Lock.GetObjectProperty("KeyID");
            const auto Check = [&]() {
                auto Function = Lock.FindFunction("LockCheck");
                auto Parameters = FortAssets::MakeParameters(Runtime, Function);
                const auto PawnField = Runtime.FindPropertyInStruct(Function.GetAddress(), "InteractingPawn");
                const auto Result = Runtime.FindPropertyInStruct(Function.GetAddress(), "CheckPassed");
                const auto Address = Pawn.GetAddress();
                if (!FortAssets::FitsIn(Parameters, PawnField, 8) || !Result.IsValid()) return false;
                std::memcpy(Parameters.data() + PawnField.Offset, &Address, sizeof(Address));
                return Lock.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size()) && Parameters[Result.Offset];
            };
            auto Card = Inventory.FindItemByDefinition(Key);
            const auto Pickaxe = Inventory.FindFirstItemOfClass("FortWeaponMeleeItemDefinition");
            if (Pickaxe.IsValid()) Inventory.EquipItem(Pickaxe.ItemGuid);
            if (Card.IsValid()) Inventory.RemoveItem(Card.ItemGuid);
            FFortGadgetEffects Effects;
            Effects.Refresh(PC);
            const bool Without = Check();
            if (!Key || !Inventory.AddItem(Key, 1)) { ++TestFailures; return; }
            Card = Inventory.FindItemByDefinition(Key);
            const bool Equipped = Card.IsValid() && Inventory.EquipItem(Card.ItemGuid);
            const bool BeforeEffects = Check();
            Effects.Refresh(PC);
            const bool With = Check();
            std::printf("  card equipped=%d check without=%d beforeEffects=%d with=%d\n", Equipped, Without, BeforeEffects, With);
            if (!Equipped || Without || !With) ++TestFailures;
            if (Parts.size() > 1 && Parts[1] == "open" && With) {
                const auto Position = AActor(Lock).GetActorLocation();
                AActor(Pawn).TeleportTo(Position + FVector(100, 0, 0), {});
                struct { FRemoteAddress Pawn; uint8 Interaction = 0; uint8 Pad[7]{}; } Parameters{Pawn.GetAddress()};
                Lock.InvokeFunction("BlueprintOnInteract", &Parameters, sizeof(Parameters));
                auto& Bridge = Runtime.GetBridge(); Bridge.EndGameThreadHold();
                const auto Start = FPlatformMisc::GetTimeMilliseconds();
                while (FPlatformMisc::GetTimeMilliseconds() - Start < 6000) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
                if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
                std::printf("  lock state=%d card count=%d attached=%s\n", Lock.GetProperty<uint8>("LockState"),
                    Inventory.FindItemByGuid(Card.ItemGuid).Count, Lock.GetObjectProperty("AttachedLockActor").GetFullName().c_str());
                if (!Lock.GetProperty<uint8>("LockState")) ++TestFailures;
            }
            if (Inventory.FindItemByGuid(Card.ItemGuid).IsValid()) Inventory.RemoveItem(Card.ItemGuid);
            if (Pickaxe.IsValid()) Inventory.EquipItem(Pickaxe.ItemGuid);
            Effects.Refresh(PC);
            const bool AfterDrop = Check();
            std::printf("  check after removal=%d\n", AfterDrop);
            if (AfterDrop) ++TestFailures;
            Effects.Shutdown();
        } else if (Parts[0] == "test-utility" && Parts.size() > 1) {
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const auto Definition = FortAssets::LoadAssetPath(Runtime, Parts[1], Runtime.FindClass("FortWorldItemDefinition"));
            if (!Pawn || !Definition) { ++TestFailures; return; }
            auto Item = Inventory.FindItemByDefinition(Definition);
            if (!Item.IsValid()) {
                Inventory.AddItem(Definition, 3, FFortLoot::GetClipSize(Definition));
                Item = Inventory.FindItemByDefinition(Definition);
            }
            if (!Item.IsValid() || !Inventory.EquipItem(Item.ItemGuid)) { std::printf("  equip FAIL\n"); ++TestFailures; return; }
            const auto Weapon = LiveObject("weapon");
            std::printf("  weapon=%s ammo=%d primary=%d secondary=%d\n", Weapon.GetFullName().c_str(),
                Weapon.GetProperty<int32>("AmmoCount"), Weapon.GetProperty<int32>("PrimaryAbilitySpecHandle"), Weapon.GetProperty<int32>("SecondaryAbilitySpecHandle"));
            if (Parts.size() > 2 && Parts[2] == "equip") return;
            const auto ProjectileClass = Runtime.FindClass("FortProjectileBase");
            const auto Before = Engine.GetWorld().GetAllActorsOfClass(ProjectileClass);
            const auto AmmoBefore = Weapon.GetProperty<int32>("AmmoCount");
            uint64 GuidWords[2]; std::memcpy(GuidWords, &Item.ItemGuid, sizeof(GuidWords));
            const auto NativeItem = Runtime.GetBridge().CallFunction(LiveObject("inventory").GetVirtualFunction(200),
                {LiveObject("inventory").GetAddress(), GuidWords[0], GuidWords[1]});
            std::printf("  native item=%s expected=%s\n", Runtime.MakeHandle(NativeItem).GetName().c_str(),
                FFortInventory::FindItemInstance(LiveObject("inventory"), Item.ItemGuid).GetName().c_str());
            const float DurabilityBefore = Runtime.GetMemory().Read<float>(Weapon.GetAddress() + 0x948);
            std::printf("  native durability=%g\n", DurabilityBefore);
            if (Parts.size() > 2 && Parts[2] == "durability") Runtime.GetMemory().Write<float>(Weapon.GetAddress() + 0x948, 1.0f);
            for (const char* Name : {"GetMagazineAmmoCount", "GetLocalMagazineAmmoCount", "GetRemainingAmmo", "GetLocalRemainingAmmo"}) {
                int32 Count = -1; Weapon.InvokeFunction(Name, &Count, sizeof(Count));
                std::printf("  %s=%d\n", Name, Count);
            }
            auto& Bridge = Runtime.GetBridge();
            // Ranged fire is rejected during the native equip montage.
            Bridge.EndGameThreadHold();
            const auto EquippedAt = FPlatformMisc::GetTimeMilliseconds();
            while (FPlatformMisc::GetTimeMilliseconds() - EquippedAt < 1500) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
            if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
            std::vector<int32> TraceChannels;
            int NativeProjectiles = 0;
            if (Parts.size() > 2 && Parts[2] == "trace") {
                const auto Definition = Weapon.GetObjectProperty("WeaponData");
                const auto Primary = FortAssets::ResolveSoftObject(Runtime, Definition.GetPropertyAddress("PrimaryFireAbility"), Runtime.FindClass("Class"));
                const auto Default = Runtime.FindObject("Default__" + Primary.GetName(), Primary);
                const auto Slot = Runtime.GetMemory().ReadPointer(Default.GetAddress()) + 108 * 8;
                const auto Cost = Runtime.GetMemory().ReadPointer(Slot);
                const auto CostChannel = Bridge.InstallPointerHook(Slot, EHookDispatchMode::Blocking,
                    [Cost](const FHookInvocation& Hit) {
                        const auto Source = Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x5a93d0,
                            {Hit.IntegerArguments[0], Hit.IntegerArguments[1], Hit.IntegerArguments[2]});
                        const auto Owner = Source ? Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x3ec9360, {Source}) : 0;
                        const auto Inventory = Owner ? Runtime.GetBridge().CallFunction(Runtime.GetMemory().ReadPointer(Runtime.GetMemory().ReadPointer(Owner) + 10 * 8), {Owner}) : 0;
                        const auto Result = Runtime.GetBridge().CallFunction(Cost,
                            {Hit.IntegerArguments[0], Hit.IntegerArguments[1], Hit.IntegerArguments[2], Hit.IntegerArguments[3]});
                        std::printf("  cost source=%s owner=%llx inventory=%s result=%llu\n", Runtime.MakeHandle(Source).GetName().c_str(),
                            Owner, Runtime.MakeHandle(Inventory).GetName().c_str(), Result & 0xff);
                        return FHookResponse::OverrideWith(Result);
                    });
                if (CostChannel >= 0) TraceChannels.push_back(CostChannel);
                const auto Function = Runtime.GetClassDefaultObject("FortKismetLibrary").FindFunction("SpawnProjectile");
                const auto Original = Runtime.GetMemory().ReadPointer(Function.GetAddress() + Layout.UFunction_ExecFunction);
                const auto Channel = Runtime.GetBridge().InstallPointerHook(Function.GetAddress() + Layout.UFunction_ExecFunction,
                    EHookDispatchMode::Blocking, [Original, Pawn, &NativeProjectiles](const FHookInvocation& Hit) {
                        Runtime.GetBridge().CallFunction(Original, {Hit.IntegerArguments[0], Hit.IntegerArguments[1], Hit.IntegerArguments[2]});
                        const auto Projectile = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Hit.IntegerArguments[2]));
                        if (Projectile && Projectile.GetObjectProperty("Instigator") == Pawn) {
                            ++NativeProjectiles; std::printf("  native projectile=%s\n", Projectile.GetFullName().c_str());
                        }
                        return FHookResponse::OverrideWith(0);
                    });
                if (Channel >= 0) TraceChannels.push_back(Channel);
            }
            const uint8 Mode = 0;
            Pawn.InvokeFunction("PawnStartFire", const_cast<uint8*>(&Mode), sizeof(Mode));
            if (Parts.size() > 2 && Parts[2] == "activate") {
                const auto Data = Weapon.GetObjectProperty("WeaponData");
                const auto Class = FortAssets::ResolveSoftObject(Runtime, Data.GetPropertyAddress("PrimaryFireAbility"), Runtime.FindClass("Class"));
                struct { FRemoteAddress Class; uint8 Remote = 0, Result = 0; uint8 Pad[6]{}; } Parameters{Class.GetAddress()};
                const bool Called = LiveObject("asc").InvokeFunction("TryActivateAbilityByClass", &Parameters, sizeof(Parameters));
                std::printf("  direct activate %s called=%d result=%d\n", Class.GetName().c_str(), Called, Parameters.Result);
            }
            const auto Active = Weapon.GetObjectProperty("ActiveAbility");
            uint8 Authority = 0;
            if (Active) Active.InvokeFunction("K2_HasAuthority", &Authority, sizeof(Authority));
            std::printf("  started ability=%s authority=%d\n", Active.GetFullName().c_str(), Authority);
            Bridge.EndGameThreadHold();
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            while (FPlatformMisc::GetTimeMilliseconds() - Start < 600) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
            if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
            Pawn.InvokeFunction("PawnStopFire", const_cast<uint8*>(&Mode), sizeof(Mode));
            Bridge.EndGameThreadHold();
            while (FPlatformMisc::GetTimeMilliseconds() - Start < 1800) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
            if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
            const auto After = Engine.GetWorld().GetAllActorsOfClass(ProjectileClass);
            int Spawned = 0;
            for (const auto& Actor : After) if (std::find(Before.begin(), Before.end(), Actor) == Before.end()) {
                ++Spawned; std::printf("  projectile=%s\n", Actor.GetFullName().c_str());
            }
            std::printf("  ammo %d -> %d count %d -> %d spawned=%d active=%s\n", AmmoBefore, Weapon.GetProperty<int32>("AmmoCount"),
                Item.Count, Inventory.FindItemByGuid(Item.ItemGuid).Count, Spawned, Weapon.GetObjectProperty("ActiveAbility").GetFullName().c_str());
            for (const auto Channel : TraceChannels) Bridge.RemoveHook(Channel);
            if (Parts.size() > 2 && Parts[2] == "durability") Runtime.GetMemory().Write<float>(Weapon.GetAddress() + 0x948, DurabilityBefore);
            if (!Spawned && !NativeProjectiles) ++TestFailures;
        } else if (Parts[0] == "test-splash") {
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn"), Movement = LiveObject("movement");
            const std::string Scenario = Parts.size() > 1 ? Parts[1] : "ground";
            const bool OverlapPawn = Scenario == "pawn-overlap", PawnFixture = Scenario == "pawn" || OverlapPawn;
            if (Scenario != "ground" && Scenario != "build" && !PawnFixture) { ++TestFailures; return; }
            const auto World = Engine.GetWorld();
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const auto Definition = Runtime.FindOrLoadObject("/Game/Athena/Items/Consumables/ChillBronco/Athena_ChillBronco.Athena_ChillBronco");
            const auto SplashClass = Runtime.FindOrLoadObject("/Game/Athena/Items/Consumables/ChillBronco/B_Prj_Athena_ChillBronco.B_Prj_Athena_ChillBronco_C");
            if (!Pawn || !Definition || !SplashClass || Movement.GetProperty<uint8>("MovementMode") != 1) {
                std::printf("  living grounded pawn and splash assets required\n"); ++TestFailures; return;
            }
            const auto OriginalWeapon = Pawn.GetObjectProperty("CurrentWeapon");
            const auto Equipped = OriginalWeapon.GetProperty<FGuid>("ItemEntryGuid");
            if (!Inventory.FindItemByGuid(Equipped).IsValid()) { std::printf("  restorable equipped item required\n"); ++TestFailures; return; }
            const auto Existing = Inventory.FindItemByDefinition(Definition);
            FRotator Facing;
            if (!PC.InvokeFunction("GetControlRotation", &Facing, sizeof(Facing))) { ++TestFailures; return; }
            const auto Position = AActor(Pawn).GetActorLocation(), Velocity = Movement.GetProperty<FVector>("Velocity");
            const auto Rotation = AActor(Pawn).GetActorRotation();
            const uint8 CustomMode = Movement.GetProperty<uint8>("CustomMovementMode");
            const auto Acceleration = Movement.GetProperty<FVector>("Acceleration");
            AFortPlayerPawnAthena Player(Pawn);
            const float Health = Player.GetHealth(), Shield = Player.GetShield();
            const bool Damageable = Pawn.GetBoolProperty("bCanBeDamaged");
            const auto BeforeActors = World.GetAllActorsOfClass(SplashClass);
            std::vector<int32> Channels;
            std::vector<FObjectHandle> Fixtures;
            struct FRestore { std::function<void()> Work; ~FRestore() { Work(); } } Restore{[&]() {
                for (const auto Channel : Channels) Runtime.GetBridge().RemoveHook(Channel);
                uint8 Mode = 0; Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
                if (Inventory.FindItemByGuid(Equipped).IsValid()) Inventory.EquipItem(Equipped);
                const auto Remaining = Inventory.FindItemByDefinition(Definition);
                if (Existing.IsValid()) {
                    if (Remaining.IsValid()) Inventory.SetItemCount(Remaining.ItemGuid, Existing.Count);
                } else if (Remaining.IsValid()) Inventory.RemoveItem(Remaining.ItemGuid);
                for (const auto& Actor : World.GetAllActorsOfClass(SplashClass))
                    if (std::find(BeforeActors.begin(), BeforeActors.end(), Actor) == BeforeActors.end()) AActor(Actor).DestroyActor();
                AActor(Pawn).TeleportTo(Position, Rotation);
                Player.SetMovementMode(EMovementMode::Walking, CustomMode);
                for (auto It = Fixtures.rbegin(); It != Fixtures.rend(); ++It)
                    if (*It && !It->GetBoolProperty("bActorIsBeingDestroyed")) AActor(*It).DestroyActor();
                Player.SetHealth(Health); Player.SetShield(Shield);
                Pawn.SetBoolProperty("bCanBeDamaged", Damageable);
                Movement.SetProperty("Velocity", Velocity); Movement.SetProperty("Acceleration", Acceleration);
                PC.InvokeFunction("SetControlRotation", &Facing, sizeof(Facing));
            }};
            const auto Track = [&](const FObjectHandle& Actor) { if (Actor) Fixtures.push_back(Actor); return Actor; };
            FObjectHandle ExpectedImpact;
            if (Scenario != "ground") {
                // Lift the two collision fixtures clear of map geometry. The
                // ordinary case deliberately keeps the real terrain underfoot.
                auto Transform = FTransform::FromLocation(Position + FVector(0, 0, 5000));
                Transform.Scale3D = {3, 3, 1};
                const auto Floor = Track(World.BeginDeferredSpawnActor(Runtime.FindClass("PBWA_W1_Floor_C"), Transform));
                if (!Floor) { ++TestFailures; return; }
                Floor.SetBoolProperty("bForciblyStructurallySupported", true);
                Floor.SetBoolProperty("bRegisterWithStructuralGrid", false);
                if (!World.FinishSpawningActor(Floor, Transform)) { ++TestFailures; return; }
                struct FInitialize { FRemoteAddress Owner, Controller; uint8 Animations = 0; uint8 Pad[7]{}; } Init{Floor.GetAddress(), 0};
                Floor.SetBoolProperty("bPlayerPlaced", true);
                Floor.InvokeFunction("InitializeKismetSpawnedBuildingActor", &Init, sizeof(Init));
                Floor.SetBoolProperty("bCanBeDamaged", false);
                const auto Middle = Transform.Translation + FVector(0, 256 * Transform.Scale3D.Y, 0);
                const auto Surface = FortAI::Trace(Pawn, Middle + FVector(0, 0, 200), Middle - FVector(0, 0, 200));
                if (!Surface.bValid || !Surface.bBlocking || Surface.Actor != Floor ||
                    !AActor(Pawn).TeleportTo(Surface.Point + FVector(0, 0, 90), {})) { ++TestFailures; return; }
                Player.SetMovementMode(EMovementMode::Walking, 0);
                Movement.InvokeFunction("StopMovementImmediately");
                ExpectedImpact = Floor;
                if (PawnFixture) {
                    const auto TargetPoint = Surface.Point + FVector(240, 0, 90);
                    const auto Target = Track(World.BeginDeferredSpawnActor(Runtime.FindClass("Pawn"), FTransform::FromLocation(TargetPoint)));
                    if (!Target) { ++TestFailures; return; }
                    // A native Pawn with a query sphere supplies a deterministic
                    // pawn collision without AI, weapons or another player's state.
                    struct FAddComponent {
                        FRemoteAddress Class; uint8 Manual = 0; uint8 Pad[7]{};
                        FTransform RelativeTransform; uint8 Deferred = 0; uint8 Pad2[7]{};
                        FRemoteAddress ReturnValue = 0;
                    } Add{Runtime.FindClass("SphereComponent").GetAddress()};
                    static_assert(sizeof(FAddComponent) == 80);
                    if (!Target.InvokeFunction("AddComponentByClass", &Add, sizeof(Add)) || !Add.ReturnValue) { ++TestFailures; return; }
                    const auto Sphere = Runtime.MakeHandle(Add.ReturnValue);
                    struct { float Radius = 90; uint8 Update = 0; uint8 Pad[3]{}; } Radius;
                    uint8 QueryOnly = 1, PawnChannel = 2, Response = OverlapPawn ? 1 : 2;
                    Sphere.InvokeFunction("SetSphereRadius", &Radius, sizeof(Radius));
                    Sphere.SetBoolProperty("bGenerateOverlapEvents", OverlapPawn);
                    Sphere.InvokeFunction("SetCollisionObjectType", &PawnChannel, sizeof(PawnChannel));
                    Sphere.InvokeFunction("SetCollisionResponseToAllChannels", &Response, sizeof(Response));
                    Sphere.InvokeFunction("SetCollisionEnabled", &QueryOnly, sizeof(QueryOnly));
                    if (!World.FinishSpawningActor(Target, FTransform::FromLocation(TargetPoint))) { ++TestFailures; return; }
                    Target.SetBoolProperty("bCanBeDamaged", false);
                    ExpectedImpact = Target;
                }
            }
            if (!Existing.IsValid()) Inventory.AddItem(Definition, 3, FFortLoot::GetClipSize(Definition));
            auto Item = Inventory.FindItemByDefinition(Definition);
            if (!Item.IsValid() || !Inventory.SetItemCount(Item.ItemGuid, 3) || !Inventory.EquipItem(Item.ItemGuid) || !RunGame(1500)) {
                ++TestFailures; return;
            }
            Item = Inventory.FindItemByGuid(Item.ItemGuid);
            Pawn.SetBoolProperty("bCanBeDamaged", false);
            Player.SetHealth(40); Player.SetShield(50);
            Movement.InvokeFunction("StopMovementImmediately");
            auto Aim = Facing; Aim.Pitch = -85; Aim.Roll = 0;
            PC.InvokeFunction("SetControlRotation", &Aim, sizeof(Aim));
            if (PawnFixture) AimCameraAt(AActor(ExpectedImpact).GetActorLocation());
            if (!RunGame(250)) { ++TestFailures; return; }
            if (PawnFixture) AimCameraAt(AActor(ExpectedImpact).GetActorLocation());
            const auto ThrowPosition = AActor(Pawn).GetActorLocation();
            int Hits = 0, Bursts = 0, HitsAtBurst = -1;
            float BurstDistance = -1;
            FObjectHandle FirstHitActor, FirstHitComponent;
            uint8 ProjectileRole = 255, ShouldBounce = 255;
            int PawnTouches = 0, PawnBounces = 0;
            FVector BeforePawnBounce;
            // Observe the real Blueprint impact and explosion dispatch. Continue
            // through their original bodies; the probe supplies no healing.
            for (const char* Name : {"ReceiveHit", "DoExplosion", "OnTouched", "SetBounceVelocityPawn"}) {
                const auto Default = Runtime.FindObject("Default__B_Prj_Athena_ChillBronco_C", SplashClass);
                const auto Function = Default.FindFunction(Name);
                if (!Function) { std::printf("  splash callback unavailable: %s\n", Name); ++TestFailures; return; }
                const bool IsExplosion = std::string_view(Name) == "DoExplosion";
                const bool IsTouch = std::string_view(Name) == "OnTouched", IsPawnBounce = std::string_view(Name) == "SetBounceVelocityPawn";
                const auto Channel = Runtime.GetBridge().InstallPointerHook(Function.GetAddress() + Layout.UFunction_ExecFunction,
                    EHookDispatchMode::Blocking, [&, IsExplosion, IsTouch, IsPawnBounce, Function](const FHookInvocation& Hit) {
                        const auto Actor = Runtime.MakeHandle(Hit.IntegerArguments[0]);
                        if (Actor.IsA(SplashClass) && Actor.GetObjectProperty("Instigator") == Pawn) {
                            ProjectileRole = Actor.GetProperty<uint8>("Role");
                            const auto ProjectileMovement = Actor.GetObjectProperty("ProjectileMovementComponent");
                            ShouldBounce = ProjectileMovement ? ProjectileMovement.GetBoolProperty("bShouldBounce") : 255;
                            if (IsPawnBounce) {
                                ++PawnBounces;
                                BeforePawnBounce = ProjectileMovement.GetProperty<FVector>("Velocity");
                            } else if (IsTouch) {
                                const auto Frame = Hit.IntegerArguments[1];
                                if (Runtime.GetMemory().ReadPointer(Frame + 0x10) == Function.GetAddress() &&
                                    Runtime.GetMemory().ReadPointer(Frame + 0x18) == Actor.GetAddress()) {
                                    const FServerFunctionCall Call{Actor, Function, Runtime.GetMemory().ReadPointer(Frame + 0x28)};
                                    if (Call.ReadObject("OtherActor") == ExpectedImpact) ++PawnTouches;
                                }
                            } else if (IsExplosion) {
                                ++Bursts; HitsAtBurst = Hits;
                                BurstDistance = FVector::Distance(AActor(Actor).GetActorLocation(), ThrowPosition);
                            } else if (++Hits == 1) {
                                // The verified Mac FFrame has Node +0x10,
                                // Object +0x18 and Locals +0x28. Read the
                                // Blueprint's input buffer before it executes.
                                const auto Frame = Hit.IntegerArguments[1];
                                if (Runtime.GetMemory().ReadPointer(Frame + 0x10) == Function.GetAddress() &&
                                    Runtime.GetMemory().ReadPointer(Frame + 0x18) == Actor.GetAddress()) {
                                    const FServerFunctionCall Call{Actor, Function, Runtime.GetMemory().ReadPointer(Frame + 0x28)};
                                    FirstHitActor = Call.ReadObject("Other");
                                    FirstHitComponent = Call.ReadObject("OtherComp");
                                }
                            }
                        }
                        return FHookResponse::ContinueToOriginal();
                    });
                if (Channel < 0) { ++TestFailures; return; }
                Channels.push_back(Channel);
            }
            uint8 Mode = 0;
            const bool Started = Pawn.InvokeFunction("PawnStartFire", &Mode, sizeof(Mode));
            if (!RunGame(150)) { ++TestFailures; return; }
            Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
            if (!RunGame(2200)) { ++TestFailures; return; }
            const auto Remaining = Inventory.FindItemByGuid(Item.ItemGuid);
            const int Count = Remaining.IsValid() ? Remaining.Count : 0;
            const bool ImpactPassed = OverlapPawn ? ((PawnTouches > 0 || PawnBounces > 0) && HitsAtBurst >= 0 && HitsAtBurst <= 1) :
                HitsAtBurst == 1 && (!ExpectedImpact || FirstHitActor == ExpectedImpact);
            const bool Passed = Started && Bursts == 1 && ImpactPassed && PawnBounces == 0 &&
                BurstDistance >= 0 && BurstDistance < (PawnFixture ? 300 : 150) && std::fabs(Player.GetHealth() - 60) < 0.5f &&
                std::fabs(Player.GetShield() - 50) < 0.5f && Count == Item.Count - 1;
            std::printf("  splash %s first-hit=%s component=%s role=%u bounce=%u expected=%s\n", Scenario.c_str(),
                FirstHitActor.GetName().c_str(), FirstHitComponent.GetName().c_str(), ProjectileRole, ShouldBounce, ExpectedImpact.GetName().c_str());
            if (PawnFixture) std::printf("  pawn touches=%d manual-bounces=%d incoming-velocity=(%.1f,%.1f,%.1f)\n",
                PawnTouches, PawnBounces, BeforePawnBounce.X, BeforePawnBounce.Y, BeforePawnBounce.Z);
            std::printf("  bursts=%d hits-before-burst=%d distance=%.1f cm health=40 -> %.1f shield=50 -> %.1f count=%d -> %d: %s\n",
                Bursts, HitsAtBurst, BurstDistance, Player.GetHealth(), Player.GetShield(), Item.Count, Count, Passed ? "PASS" : "FAIL");
            if (!Passed) ++TestFailures;
        } else if (Parts[0] == "test-consumable" && Parts.size() > 1) {
            const AFortPlayerControllerAthena PC(LiveObject("pc"));
            const auto Pawn = PC.GetPawn();
            const FFortInventory Inventory(PC);
            FFortItemEntryView Item;
            for (int32 Index = 0; Index < Inventory.GetItemCount(); ++Index) {
                const auto Entry = Inventory.GetItemAt(Index);
                if (Entry.ItemDefinition.GetName() == Parts[1]) Item = Entry;
            }
            if (!Pawn || !Item.IsValid() || !Inventory.EquipItem(Item.ItemGuid)) { std::printf("  item unavailable\n"); ++TestFailures; return; }
            const auto ASC = Pawn.GetAbilitySystemComponent();
            const auto Slot = Runtime.GetMemory().ReadPointer(ASC.GetAddress()) + 193 * sizeof(FRemoteAddress);
            int EffectsApplied = 0;
            const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking, [&EffectsApplied](const FHookInvocation& Hit) {
                ++EffectsApplied;
                const auto SpecType = Runtime.FindObject("/Script/GameplayAbilities.GameplayEffectSpec");
                const auto Def = Runtime.FindPropertyInStruct(SpecType.GetAddress(), "Def");
                const auto Effect = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Hit.IntegerArguments[1] + Def.Offset));
                std::printf("  applying %s\n", Effect.GetFullName().c_str());
                return FHookResponse::ContinueToOriginal();
            });
            Runtime.GetBridge().SetPassThroughWhileServicing(Channel, true);
            const float Before = Pawn.GetShield(), BeforeHealth = Pawn.GetHealth();
            uint8 FireMode = 0;
            Pawn.GetObject().InvokeFunction("PawnStartFire", &FireMode, sizeof(FireMode));
            auto& Bridge = Runtime.GetBridge();
            Bridge.EndGameThreadHold();
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            const uint64 Duration = Parts.size() > 4 ? std::stoull(Parts[4]) : 12000;
            bool Cancelled = false;
            while (FPlatformMisc::GetTimeMilliseconds() - Start < Duration) {
                if (!Cancelled && Parts.size() > 5 && Parts[5] == "cancel" && FPlatformMisc::GetTimeMilliseconds() - Start >= 1000) {
                    Pawn.GetObject().InvokeFunction("PawnStopFire", &FireMode, sizeof(FireMode));
                    const auto Pickaxe = Inventory.FindFirstItemOfClass("FortniteGame.FortWeaponMeleeItemDefinition");
                    Cancelled = Pickaxe.IsValid() && Inventory.EquipItem(Pickaxe.ItemGuid);
                }
                Bridge.ServicePendingHooks();
                FPlatformMisc::SleepMilliseconds(1);
            }
            Bridge.BeginGameThreadHold(5000);
            Pawn.GetObject().InvokeFunction("PawnStopFire", &FireMode, sizeof(FireMode));
            Bridge.RemoveHook(Channel);
            const auto Remaining = Inventory.FindItemByGuid(Item.ItemGuid);
            std::printf("  shield %.1f -> %.1f health=%.1f count %d -> %d\n", Before, Pawn.GetShield(), Pawn.GetHealth(), Item.Count,
                Remaining.IsValid() ? Remaining.Count : 0);
            const bool Passed = (Parts.size() > 2 ? std::abs(Pawn.GetShield() - std::stof(Parts[2])) < 0.5f : Pawn.GetShield() > Before || Pawn.GetHealth() > BeforeHealth) &&
                (Parts.size() <= 3 || std::abs(Pawn.GetHealth() - std::stof(Parts[3])) < 0.5f) &&
                (Parts.size() <= 5 || Parts[5] != "cancel" || (Cancelled && EffectsApplied > 0)) &&
                (Remaining.IsValid() ? Remaining.Count : 0) == Item.Count -
                    ((Pawn.GetShield() > Before || Pawn.GetHealth() > BeforeHealth) ? 1 : 0);
            std::printf("  consumable %s\n", Passed ? "PASS" : "FAIL"); if (!Passed) ++TestFailures;
        } else if (Parts[0] == "test-emote-movement") {
            const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
            const auto Movement = LiveObject("movement");
            const std::string ID = Parts.size() > 1 ? Parts[1] : "EID_Conga";
            const auto Asset = FortAssets::LoadAssetPath(Runtime, "/Game/Athena/Items/Cosmetics/Dances/" + ID + "." + ID,
                Runtime.FindClass("AthenaDanceItemDefinition"));
            if (!Pawn || !Movement || !Asset || Pawn.GetBoolProperty("bIsPlayingEmote") || !Asset.GetBoolProperty("bMovingEmote")) {
                std::printf("  living idle pawn and moving emote required\n"); ++TestFailures; return;
            }
            const float Before = Movement.GetProperty<float>("MaxWalkSpeed");
            auto& Bridge = Runtime.GetBridge();
            const auto Wait = [&](uint64 Duration) {
                Bridge.EndGameThreadHold();
                const auto Start = FPlatformMisc::GetTimeMilliseconds();
                while (FPlatformMisc::GetTimeMilliseconds() - Start < Duration) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
                return Bridge.BeginGameThreadHold(5000);
            };
            if (!Wait(2000)) { ++TestFailures; return; }
            struct { FRemoteAddress Asset; float Random = 0.5f; uint32 Pad = 0; } Play{Asset.GetAddress()};
            if (!PC.InvokeFunction("ServerPlayEmoteItem", &Play, sizeof(Play)) || !Wait(1500)) { ++TestFailures; return; }
            const float During = Movement.GetProperty<float>("MaxWalkSpeed");
            const bool Playing = Pawn.GetBoolProperty("bIsPlayingEmote");
            std::printf("  %s playing=%d moving=%d emoteSpeed=%.1f walkSpeed=%.1f -> %.1f\n", ID.c_str(), Playing,
                Pawn.GetBoolProperty("bMovingEmote"), Pawn.GetProperty<float>("EmoteWalkSpeed"), Before, During);
            uint8 Fire = 0;
            Pawn.InvokeFunction("PawnStartFire", &Fire, sizeof(Fire));
            if (!Wait(1500)) { ++TestFailures; return; }
            Pawn.InvokeFunction("PawnStopFire", &Fire, sizeof(Fire));
            const float After = Movement.GetProperty<float>("MaxWalkSpeed");
            const bool Restored = !Pawn.GetBoolProperty("bIsPlayingEmote") && !Pawn.GetBoolProperty("bMovingEmote") &&
                !Pawn.GetBoolProperty("bMovingEmoteForwardOnly") && !Pawn.GetBoolProperty("bMovingEmoteFollowingOnly") &&
                Pawn.GetProperty<float>("EmoteWalkSpeed") == 0 && std::abs(After - Before) < 0.5f;
            std::printf("  stopped playing=%d moving=%d emoteSpeed=%.1f walkSpeed=%.1f %s\n", Pawn.GetBoolProperty("bIsPlayingEmote"),
                Pawn.GetBoolProperty("bMovingEmote"), Pawn.GetProperty<float>("EmoteWalkSpeed"), After, Restored && Playing && During < Before ? "PASS" : "FAIL");
            if (!Restored || !Playing || During >= Before) ++TestFailures;
        } else if (Parts[0] == "test-emote") {
            // Any emote, a ported one included: the server plays it, the pawn's animation runs one of its montages, its
            // music notify starts the 1P or 3P cue, a traversal emote sets its walk speed, and a pickaxe swing ends it.
            const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
            const std::string ID = Parts.size() > 1 ? Parts[1] : "EID_JanuaryBop";
            const auto Asset = FortAssets::LoadAssetPath(Runtime, "/Game/Athena/Items/Cosmetics/Dances/" + ID + "." + ID,
                Runtime.FindClass("AthenaDanceItemDefinition"));
            if (!Pawn || !PC || !Asset || Pawn.GetBoolProperty("bIsPlayingEmote")) {
                std::printf("  living idle pawn and the definition %s required (loaded=%d)\n", ID.c_str(), static_cast<bool>(Asset)); ++TestFailures; return;
            }
            auto& Bridge = Runtime.GetBridge();
            const auto Wait = [&](uint64 Duration) {
                Bridge.EndGameThreadHold();
                const auto Start = FPlatformMisc::GetTimeMilliseconds();
                while (FPlatformMisc::GetTimeMilliseconds() - Start < Duration) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
                return Bridge.BeginGameThreadHold(5000);
            };
            struct { FRemoteAddress Asset; float Random = 0.5f; uint32 Pad = 0; } Play{Asset.GetAddress()};
            if (!PC.InvokeFunction("ServerPlayEmoteItem", &Play, sizeof(Play)) || !Wait(2500)) { ++TestFailures; return; }
            FRemoteAddress MontageAddress = 0;
            const auto Anim = Pawn.GetObjectProperty("Mesh").GetObjectProperty("AnimScriptInstance");
            if (Anim) Anim.InvokeFunction("GetCurrentActiveMontage", &MontageAddress, sizeof(MontageAddress));
            const auto Montage = MontageAddress ? Runtime.MakeHandle(MontageAddress) : FObjectHandle{};
            const bool Playing = Pawn.GetBoolProperty("bIsPlayingEmote"), Moving = Asset.GetBoolProperty("bMovingEmote");
            std::printf("  %s playing=%d montage=%s\n", ID.c_str(), Playing, Montage ? Montage.GetFullName().c_str() : "none");
            std::printf("  traversal: definition=%d forwardOnly=%d speed=%.1f pawn moving=%d emoteSpeed=%.1f\n", Moving,
                Asset.GetBoolProperty("bMoveForwardOnly"), Asset.GetProperty<float>("WalkForwardSpeed"), Pawn.GetBoolProperty("bMovingEmote"),
                Pawn.GetProperty<float>("EmoteWalkSpeed"));
            int32 Music = 0;
            for (const auto& Audio : Runtime.FindObjectsOfClass(Runtime.FindClass("AudioComponent"), 0)) {
                const auto Sound = Audio.GetObjectProperty("Sound");
                if (!Sound || Sound.GetFullName().find("/Emotes/") == std::string::npos) continue;
                uint8 Active = 0; Audio.InvokeFunction("IsPlaying", &Active, sizeof(Active));
                std::printf("  music %s playing=%d\n", Sound.GetFullName().c_str(), Active);
                Music += Active ? 1 : 0;
            }
            uint8 Fire = 0;
            Pawn.InvokeFunction("PawnStartFire", &Fire, sizeof(Fire));
            if (!Wait(1500)) { ++TestFailures; return; }
            Pawn.InvokeFunction("PawnStopFire", &Fire, sizeof(Fire));
            const bool Stopped = !Pawn.GetBoolProperty("bIsPlayingEmote");
            const bool TraversalOk = !Moving || (Pawn.GetProperty<float>("EmoteWalkSpeed") == 0 && !Pawn.GetBoolProperty("bMovingEmote"));
            const bool Pass = Playing && Montage && Music > 0 && Stopped && TraversalOk;
            std::printf("  stopped=%d music=%d %s\n", Stopped, Music, Pass ? "PASS" : "FAIL");
            if (!Pass) ++TestFailures;
        } else if (Parts[0] == "test-emote-loop" && Parts.size() > 1) {
            // test-emote-loop:<EID>[:<seconds>[:shot]] an emote kept playing until a pickaxe swing: the same montage runs the
            // whole time (default: 2.2 passes of it) and its position wraps back into its loop section, the emote still plays
            // at the end; the particle, Niagara and prop components it spawned are listed; "shot" leaves it running instead.
            const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
            const std::string ID = Parts[1];
            const auto Asset = FortAssets::LoadAssetPath(Runtime, "/Game/Athena/Items/Cosmetics/Dances/" + ID + "." + ID,
                Runtime.FindClass("AthenaDanceItemDefinition"));
            if (!Pawn || !PC || !Asset || Pawn.GetBoolProperty("bIsPlayingEmote")) {
                std::printf("  living idle pawn and the definition %s required (loaded=%d)\n", ID.c_str(), static_cast<bool>(Asset)); ++TestFailures; return;
            }
            auto& Bridge = Runtime.GetBridge();
            const auto Wait = [&](uint64 Duration) {
                Bridge.EndGameThreadHold();
                const auto Start = FPlatformMisc::GetTimeMilliseconds();
                while (FPlatformMisc::GetTimeMilliseconds() - Start < Duration) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
                return Bridge.BeginGameThreadHold(5000);
            };
            struct { FRemoteAddress Asset; float Random = 0.5f; uint32 Pad = 0; } Play{Asset.GetAddress()};
            if (!PC.InvokeFunction("ServerPlayEmoteItem", &Play, sizeof(Play)) || !Wait(1000)) { ++TestFailures; return; }
            const auto Anim = Pawn.GetObjectProperty("Mesh").GetObjectProperty("AnimScriptInstance");
            const auto ActiveMontage = [&] { FRemoteAddress Address = 0; if (Anim) Anim.InvokeFunction("GetCurrentActiveMontage", &Address, sizeof(Address)); return Address; };
            const auto Position = [&](FRemoteAddress Montage) {
                struct { FRemoteAddress Montage; float Position; uint32 Padding; } Params{Montage, -1, 0};
                Anim.InvokeFunction("Montage_GetPosition", &Params, sizeof(Params));
                return Params.Position;
            };
            const FRemoteAddress Montage = ActiveMontage();
            if (!Montage) { std::printf("  %s plays no montage\n", ID.c_str()); ++TestFailures; return; }
            const auto MontageHandle = Runtime.MakeHandle(Montage);
            const float Length = MontageHandle.GetProperty<float>("SequenceLength");
            const bool Shot = Parts.back() == "shot";
            const uint64 Duration = Parts.size() > 2 && Parts[2] != "shot" ? std::stoull(Parts[2]) * 1000 : static_cast<uint64>(Length * 2200.f);
            std::printf("  %s montage=%s length=%.2f watching %.1f s\n", ID.c_str(), MontageHandle.GetFullName().c_str(), Length, Duration / 1000.0);
            int32 Wraps = 0, Samples = 0;
            float Last = Position(Montage), Lowest = Last, Highest = Last;
            bool Steady = true;
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            while (FPlatformMisc::GetTimeMilliseconds() - Start < Duration) {
                if (!Wait(250)) { ++TestFailures; return; }
                const bool Playing = Pawn.GetBoolProperty("bIsPlayingEmote");
                const FRemoteAddress Current = ActiveMontage();
                const float Now = Current == Montage ? Position(Montage) : -1;
                ++Samples;
                if (!Playing || Current != Montage) {
                    std::printf("  t=%.2f s the emote stopped by itself (playing=%d montage=%s)\n", (FPlatformMisc::GetTimeMilliseconds() - Start) / 1000.0,
                        Playing, Current ? Runtime.MakeHandle(Current).GetName().c_str() : "none");
                    Steady = false; break;
                }
                if (Now + 0.5f < Last) {
                    ++Wraps;
                    std::printf("  t=%.2f s loop %d: %.2f -> %.2f\n", (FPlatformMisc::GetTimeMilliseconds() - Start) / 1000.0, Wraps, Last, Now);
                }
                Lowest = std::min(Lowest, Now); Highest = std::max(Highest, Now); Last = Now;
            }
            std::printf("  samples=%d wraps=%d positions %.2f..%.2f steady=%d\n", Samples, Wraps, Lowest, Highest, Steady);
            int32 Music = 0;
            for (const auto& Audio : Runtime.FindObjectsOfClass(Runtime.FindClass("AudioComponent"), 0)) {
                const auto Sound = Audio.GetObjectProperty("Sound");
                if (!Sound || Sound.GetFullName().find("/Emotes") == std::string::npos) continue;
                uint8 Active = 0; Audio.InvokeFunction("IsPlaying", &Active, sizeof(Active));
                std::printf("  sound %s playing=%d\n", Sound.GetFullName().c_str(), Active);
                Music += Active ? 1 : 0;
            }
            for (const std::string ComponentClass : {"ParticleSystemComponent", "NiagaraComponent"})
                for (const auto& Component : Runtime.FindObjectsOfClass(Runtime.FindClass(ComponentClass.c_str()), 0)) {
                    const auto Template = Component.GetObjectProperty(ComponentClass == "NiagaraComponent" ? "Asset" : "Template");
                    if (!Template) continue;
                    uint8 Active = 0; Component.InvokeFunction("IsActive", &Active, sizeof(Active));
                    const auto Name = Template.GetFullName();
                    if (Active && (Name.find("Emote") != std::string::npos || Name.find("Aura") != std::string::npos || Name.find("Perk") != std::string::npos)) {
                        // Where it is attached decides which skeletal mesh its interfaces sample.
                        const auto Parent = Component.GetObjectProperty("AttachParent");
                        std::printf("  effect %s %s parent=%s socket=%s\n", ComponentClass.c_str(), Name.c_str(),
                            Parent ? Parent.GetFullName().c_str() : "none", Runtime.GetNameString(Component.GetProperty<FName>("AttachSocketName")).c_str());
                    }
                }
            for (const auto& Mesh : Runtime.FindObjectsOfClass(Runtime.FindClass("SkeletalMeshComponent"), 0)) {
                const auto PropMesh = Mesh.GetObjectProperty("SkeletalMesh");
                if (!PropMesh || PropMesh.GetFullName().find("/SaturnFN/Emotes4311/") == std::string::npos) continue;
                const auto PropAnim = Mesh.GetObjectProperty("AnimScriptInstance");
                FRemoteAddress PropMontage = 0;
                if (PropAnim) PropAnim.InvokeFunction("GetCurrentActiveMontage", &PropMontage, sizeof(PropMontage));
                std::printf("  prop %s anim=%s montage=%s visible=%d\n", PropMesh.GetFullName().c_str(), PropAnim ? PropAnim.GetClass().GetName().c_str() : "none",
                    PropMontage ? Runtime.MakeHandle(PropMontage).GetName().c_str() : "none", Mesh.GetBoolProperty("bVisible"));
            }
            if (Shot) { std::printf("  left running for a capture\n"); return; }
            uint8 Fire = 0;
            Pawn.InvokeFunction("PawnStartFire", &Fire, sizeof(Fire));
            if (!Wait(1500)) { ++TestFailures; return; }
            Pawn.InvokeFunction("PawnStopFire", &Fire, sizeof(Fire));
            const bool Stopped = !Pawn.GetBoolProperty("bIsPlayingEmote");
            const bool Looped = Length * 1000.f >= Duration || Wraps >= 1;
            const bool Pass = Steady && Looped && Music > 0 && Stopped;
            std::printf("  stopped by the swing=%d music=%d looped=%d %s\n", Stopped, Music, Looped, Pass ? "PASS" : "FAIL");
            if (!Pass) ++TestFailures;
        } else if (Parts[0] == "lobby-dress" && Parts.size() > 1) {
            // lobby-dress:<CID>[:<Channel>=<Option>...][:wait=<ms>][:shot] the lobby hero wears that outfit and those styles
            // through its own cosmetic loadout (OnRep_CosmeticLoadout, as a replicated pawn), then optionally a screenshot.
            const std::string ID = Parts[1];
            const auto Definition = FortAssets::LoadAssetPath(Runtime, "/Game/Athena/Items/Cosmetics/Characters/" + ID + "." + ID,
                Runtime.FindClass("AthenaCharacterItemDefinition"));
            FObjectHandle Hero;
            for (const auto& Candidate : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortPlayerPawn"))) {
                bool Visible = false;
                const auto Mesh = Candidate.GetObjectProperty("Mesh");
                if (Mesh) Mesh.InvokeFunction("IsVisible", &Visible, sizeof(Visible));
                if (Visible && Mesh.GetObjectProperty("AnimScriptInstance")) { Hero = Candidate; break; }
            }
            const auto LoadoutType = Runtime.FindObject("/Script/FortniteGame.FortAthenaLoadout");
            const auto ChannelType = Runtime.FindObject("/Script/FortniteGame.McpVariantChannelInfo");
            if (!Definition || !Hero || !LoadoutType || !ChannelType) {
                std::printf("  definition=%d hero=%d\n", static_cast<bool>(Definition), static_cast<bool>(Hero)); ++TestFailures; return;
            }
            const auto Loadout = Hero.GetPropertyAddress("CosmeticLoadout");
            const auto CharacterField = Runtime.FindPropertyInStruct(LoadoutType.GetAddress(), "Character");
            const auto ChannelsField = Runtime.FindPropertyInStruct(LoadoutType.GetAddress(), "CharacterVariantChannels");
            const auto ForceField = Runtime.FindPropertyInStruct(LoadoutType.GetAddress(), "bForceUpdateVariants");
            const int32 Stride = Runtime.GetMemory().Read<int32>(ChannelType.GetAddress() + Layout.UStruct_PropertiesSize);
            const auto Channel = Runtime.FindPropertyInStruct(ChannelType.GetAddress(), "VariantChannelTag");
            const auto Active = Runtime.FindPropertyInStruct(ChannelType.GetAddress(), "ActiveVariantTag");
            const auto Item = Runtime.FindPropertyInStruct(ChannelType.GetAddress(), "ItemVariantIsUsedFor");
            if (!Loadout || !CharacterField.IsValid() || !ChannelsField.IsValid() || Stride <= 0 || !Channel.IsValid() || !Active.IsValid() || !Item.IsValid()) {
                std::printf("  unsupported loadout layout\n"); ++TestFailures; return;
            }
            std::vector<uint8> Bytes;
            uint64 Wait = 4000; bool Shot = false;
            for (size_t Index = 2; Index < Parts.size(); ++Index) {
                const auto Equals = Parts[Index].find('=');
                if (Parts[Index] == "shot") { Shot = true; continue; }
                if (Equals == std::string::npos) continue;
                const std::string Key = Parts[Index].substr(0, Equals), Value = Parts[Index].substr(Equals + 1);
                if (Key == "wait") { Wait = std::stoull(Value); continue; }
                const size_t Base = Bytes.size(); Bytes.resize(Base + Stride, 0);
                const FName ChannelTag = Runtime.CreateName("Cosmetics.Variant.Channel." + Key);
                const FName ActiveTag = Runtime.CreateName("Cosmetics.Variant.Property." + Value);
                const auto Address = Definition.GetAddress();
                std::memcpy(Bytes.data() + Base + Channel.Offset, &ChannelTag, sizeof(ChannelTag));
                std::memcpy(Bytes.data() + Base + Active.Offset, &ActiveTag, sizeof(ActiveTag));
                std::memcpy(Bytes.data() + Base + Item.Offset, &Address, sizeof(Address));
            }
            auto& Memory = Runtime.GetMemory();
            const auto ArrayAddress = Loadout + ChannelsField.Offset;
            auto Array = Memory.Read<FScriptArrayView>(ArrayAddress);
            const int32 Count = static_cast<int32>(Bytes.size() / Stride);
            // Earlier entries only hold names and an object (their CustomData strings stay empty): overwriting is safe.
            if (Count > Array.ArrayMax) {
                Array.Data = Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + GetActiveBuildProfile().EngineOffsets.MemoryRealloc,
                    {Array.Data, static_cast<uint64>(Count) * Stride, 16});
                if (!Runtime.GetBridge().WasLastCallSuccessful() || !Array.Data) { std::printf("  allocation failed\n"); ++TestFailures; return; }
                Array.ArrayMax = Count;
            }
            Array.ArrayNum = Count;
            if (Count) Memory.WriteRaw(Array.Data, Bytes.data(), Bytes.size());
            Memory.Write(ArrayAddress, Array);
            Memory.Write<FRemoteAddress>(Loadout + CharacterField.Offset, Definition.GetAddress());
            if (ForceField.IsValid()) {
                const auto FlagAddress = Loadout + ForceField.Offset + ForceField.ByteOffset;
                Memory.Write<uint8>(FlagAddress, Memory.Read<uint8>(FlagAddress) | ForceField.FieldMask);
            }
            const bool Replicated = Hero.InvokeFunction("OnRep_CosmeticLoadout") && Hero.InvokeFunction("ApplyCosmeticLoadout");
            std::printf("  hero=%s %s styles=%d onrep=%d\n", Hero.GetName().c_str(), ID.c_str(), Count, Replicated);
            if (!RunGame(Wait)) { ++TestFailures; return; }
            if (Shot) {
                const auto Viewport = Engine.GetGameViewportClient();
                std::printf("  shot=%d\n", Viewport && UWorld(Viewport).ExecuteConsoleCommand("shot showui"));
                RunGame(2500);
            }
        } else if (Parts[0] == "lobby-equip" && Parts.size() > 1) {
            // lobby-equip:<CID>[:<Channel>=<Option>...][:shot] equips the outfit in the worn locker as the locker screen does
            // (FortMcpProfileSubgame::SetCosmeticLockerSlot through MCP), so the lobby hero changes like after a real choice.
            FObjectHandle Profile;
            for (const auto& Candidate : Runtime.FindObjectsOfClass(Runtime.FindClass("FortMcpProfileAthena"), 8))
                if (!Candidate.GetName().starts_with("Default__")) { Profile = Candidate; break; }
            const auto Function = Profile ? Profile.FindFunction("SetCosmeticLockerSlot") : FObjectHandle();
            if (!Function) { std::printf("  profile=%d\n", static_cast<bool>(Profile)); ++TestFailures; return; }
            auto Parameters = FortAssets::MakeParameters(Runtime, Function);
            std::vector<std::pair<std::string, std::string>> Styles;
            bool Shot = false; uint64 Wait = 6000;
            for (size_t Index = 2; Index < Parts.size(); ++Index) {
                const auto Equals = Parts[Index].find('=');
                if (Parts[Index] == "shot") Shot = true;
                else if (Equals != std::string::npos && Parts[Index].substr(0, Equals) == "wait") Wait = std::stoull(Parts[Index].substr(Equals + 1));
                else if (Equals != std::string::npos) Styles.emplace_back(Parts[Index].substr(0, Equals), Parts[Index].substr(Equals + 1));
            }
            // FStrings (char16_t) and the McpVariantReader rows live in one scratch block for the duration of the call.
            const auto Arena = Runtime.AcquireScratch(4096);
            size_t Cursor = 0;
            const auto String = [&](const std::string& Text) {
                std::vector<char16_t> Wide(Text.begin(), Text.end()); Wide.push_back(0);
                const auto Address = Arena + Cursor; Cursor += (Wide.size() * sizeof(char16_t) + 15) & ~size_t(15);
                Runtime.GetMemory().WriteRaw(Address, Wide.data(), Wide.size() * sizeof(char16_t));
                struct { FRemoteAddress Data; int32 Num, Max; } Value{Address, static_cast<int32>(Wide.size()), static_cast<int32>(Wide.size())};
                std::vector<uint8> Bytes(sizeof(Value)); std::memcpy(Bytes.data(), &Value, sizeof(Value)); return Bytes;
            };
            const auto Put = [&](const char* Name, const std::vector<uint8>& Bytes) {
                const auto Info = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
                if (!Info.IsValid() || Info.Offset + Bytes.size() > Parameters.size()) return false;
                std::memcpy(Parameters.data() + Info.Offset, Bytes.data(), Bytes.size()); return true;
            };
            std::vector<uint8> Rows(Styles.size() * 48, 0);
            for (size_t Index = 0; Index < Styles.size(); ++Index) {
                const auto Channel = String(Styles[Index].first), Active = String(Styles[Index].second);
                std::memcpy(Rows.data() + Index * 48, Channel.data(), 16);
                std::memcpy(Rows.data() + Index * 48 + 16, Active.data(), 16);
            }
            const auto RowsAddress = Arena + Cursor; Cursor += Rows.size();
            if (!Rows.empty()) Runtime.GetMemory().WriteRaw(RowsAddress, Rows.data(), Rows.size());
            struct { FRemoteAddress Data; int32 Num, Max; } RowArray{Rows.empty() ? 0 : RowsAddress, static_cast<int32>(Styles.size()), static_cast<int32>(Styles.size())};
            std::vector<uint8> RowBytes(16); std::memcpy(RowBytes.data(), &RowArray, 16);
            const uint8 Category = 5; const int32 Slot = 0, UseCount = -1;
            const bool Filled = Put("LockerItem", String("sandbox_loadout")) && Put("Category", {Category}) &&
                Put("ItemToSlot", String("AthenaCharacter:" + Parts[1])) && Put("SlotIndex", std::vector<uint8>(reinterpret_cast<const uint8*>(&Slot), reinterpret_cast<const uint8*>(&Slot) + 4)) &&
                Put("VariantUpdates", RowBytes) && Put("OptLockerUseCountOverride", std::vector<uint8>(reinterpret_cast<const uint8*>(&UseCount), reinterpret_cast<const uint8*>(&UseCount) + 4));
            const bool Called = Filled && Profile.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
            std::printf("  %s styles=%zu called=%d\n", Parts[1].c_str(), Styles.size(), Called);
            if (!RunGame(Wait)) { ++TestFailures; return; }
            if (Shot) {
                const auto Viewport = Engine.GetGameViewportClient();
                std::printf("  shot=%d\n", Viewport && UWorld(Viewport).ExecuteConsoleCommand("shot showui"));
                RunGame(2500);
            }
        } else if (Parts[0] == "lobby-variant" && Parts.size() > 3) {
            // lobby-variant:<item template>:<Channel>:<Option>[:shot] the locker's style preview on the lobby hero
            // (FortPlayerController::ChangeActiveVariantForCosmeticItem, which also saves the style through MCP).
            FObjectHandle Hero;
            for (const auto& Candidate : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortPlayerPawn"))) {
                bool Visible = false;
                const auto Mesh = Candidate.GetObjectProperty("Mesh");
                if (Mesh) Mesh.InvokeFunction("IsVisible", &Visible, sizeof(Visible));
                if (Visible && Mesh.GetObjectProperty("AnimScriptInstance")) { Hero = Candidate; break; }
            }
            const auto Controller = LiveObject("pc");
            const auto Function = Controller ? Controller.FindFunction("ChangeActiveVariantForCosmeticItem") : FObjectHandle();
            if (!Hero || !Function) { std::printf("  hero=%d function=%d\n", static_cast<bool>(Hero), static_cast<bool>(Function)); ++TestFailures; return; }
            auto Parameters = FortAssets::MakeParameters(Runtime, Function);
            const auto Put = [&](const char* Name, const void* Value, size_t Size) {
                const auto Info = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
                if (!Info.IsValid() || Info.Offset + static_cast<int32>(Size) > static_cast<int32>(Parameters.size())) return false;
                std::memcpy(Parameters.data() + Info.Offset, Value, Size); return true;
            };
            const FName Template = Runtime.CreateName(Parts[1].find(':') == std::string::npos && Parts[1].rfind("AthenaCharacter", 0) != 0
                ? "AthenaCharacter:" + Parts[1] : Parts[1]);
            const FName ChannelTag = Runtime.CreateName("Cosmetics.Variant.Channel." + Parts[2]);
            const FName ActiveTag = Runtime.CreateName("Cosmetics.Variant.Property." + Parts[3]);
            const FRemoteAddress Pawn = Hero.GetAddress();
            const bool Filled = Put("ItemTemplateToChange", &Template, sizeof(Template)) && Put("VariantChannelToChange", &ChannelTag, sizeof(ChannelTag)) &&
                Put("DesiredActiveVariant", &ActiveTag, sizeof(ActiveTag)) && Put("PreviewPawn", &Pawn, sizeof(Pawn));
            const bool Called = Filled && Controller.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
            std::printf("  hero=%s called=%d\n", Hero.GetName().c_str(), Called);
            if (!RunGame(4000)) { ++TestFailures; return; }
            if (Parts.back() == "shot") {
                const auto Viewport = Engine.GetGameViewportClient();
                std::printf("  shot=%d\n", Viewport && UWorld(Viewport).ExecuteConsoleCommand("shot showui"));
                RunGame(2500);
            }
        } else if (Parts[0] == "lobby-emote" && Parts.size() > 1) {
            // lobby-emote:<EID>[:F|M[:<seconds>[:shot]]] the lobby hero (no controller pawn in the front end) plays the
            // emote's lobby montage, else its game montage, of that gender: the montage keeps looping for <seconds>
            // (default 2.2 passes), its sounds, effects and props are listed, "shot" captures the screen half way, then
            // Montage_Stop ends it as when the player cancels the emote.
            const std::string ID = Parts[1];
            const bool Female = Parts.size() > 2 && Parts[2] == "F";
            const auto Asset = FortAssets::LoadAssetPath(Runtime, "/Game/Athena/Items/Cosmetics/Dances/" + ID + "." + ID,
                Runtime.FindClass("AthenaDanceItemDefinition"));
            if (!Asset) { std::printf("  definition %s not loaded\n", ID.c_str()); ++TestFailures; return; }
            FName MontagePath;
            for (const char* Field : {Female ? "FrontEndAnimationFemaleOverride" : "FrontEndAnimation", "FrontEndAnimation",
                                      Female ? "AnimationFemaleOverride" : "Animation", "Animation"}) {
                const auto Info = Asset.FindProperty(Field);
                if (!Info.IsValid()) continue;
                MontagePath = Runtime.GetMemory().Read<FName>(Asset.GetAddress() + Info.Offset + FortAssets::SoftObjectPathOffset);
                if (!MontagePath.IsNone()) { std::printf("  %s %s\n", ID.c_str(), Field); break; }
            }
            const auto Montage = FortAssets::LoadAssetBlocking(Runtime, MontagePath, Runtime.FindClass("AnimMontage"));
            FObjectHandle Hero;
            for (const auto& Candidate : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortPlayerPawn"))) {
                bool Visible = false;
                const auto Mesh = Candidate.GetObjectProperty("Mesh");
                if (Mesh) Mesh.InvokeFunction("IsVisible", &Visible, sizeof(Visible));
                if (Visible && Mesh.GetObjectProperty("AnimScriptInstance")) { Hero = Candidate; break; }
            }
            if (!Montage || !Hero) { std::printf("  montage=%d lobby hero=%d\n", static_cast<bool>(Montage), static_cast<bool>(Hero)); ++TestFailures; return; }
            const auto Anim = Hero.GetObjectProperty("Mesh").GetObjectProperty("AnimScriptInstance");
            const auto PlayFunction = Anim.FindFunction("Montage_Play"), StopFunction = Anim.FindFunction("Montage_Stop");
            auto Play = FortAssets::MakeParameters(Runtime, PlayFunction);
            const auto Set = [&](std::vector<uint8>& Buffer, const FObjectHandle& Function, const char* Name, const void* Value, size_t Size) {
                const auto Info = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
                if (Info.IsValid() && Info.Offset + static_cast<int32>(Size) <= static_cast<int32>(Buffer.size())) std::memcpy(Buffer.data() + Info.Offset, Value, Size);
            };
            const FRemoteAddress MontageAddress = Montage.GetAddress();
            const float Rate = 1.f, StartAt = 0.f; const bool StopAll = true;
            Set(Play, PlayFunction, "MontageToPlay", &MontageAddress, sizeof(MontageAddress));
            Set(Play, PlayFunction, "InPlayRate", &Rate, sizeof(Rate));
            Set(Play, PlayFunction, "InTimeToStartMontageAt", &StartAt, sizeof(StartAt));
            Set(Play, PlayFunction, "bStopAllMontages", &StopAll, sizeof(StopAll));
            if (!Anim.InvokeFunctionHandle(PlayFunction, Play.data(), Play.size()) || !RunGame(500)) { ++TestFailures; return; }
            const auto Position = [&]() {
                struct { FRemoteAddress Montage; float Position; uint32 Padding; } Params{MontageAddress, -1, 0};
                Anim.InvokeFunction("Montage_GetPosition", &Params, sizeof(Params));
                return Params.Position;
            };
            const auto IsPlaying = [&]() {
                struct { FRemoteAddress Montage; bool Result; uint8 Padding[7]; } Params{MontageAddress, false, {}};
                Anim.InvokeFunction("Montage_IsPlaying", &Params, sizeof(Params));
                return Params.Result;
            };
            const float Length = Montage.GetProperty<float>("SequenceLength");
            const bool Dump = std::find(Parts.begin(), Parts.end(), "dump") != Parts.end();
            const bool Shot = Parts.back() == "shot" || (Dump && Parts.size() > 1 && Parts[Parts.size() - 2] == "shot");
            const uint64 Duration = Parts.size() > 3 && Parts[3] != "shot" ? std::stoull(Parts[3]) * 1000 : static_cast<uint64>(Length * 2200.f);
            std::printf("  hero=%s montage=%s length=%.2f watching %.1f s\n", Hero.GetName().c_str(), Montage.GetFullName().c_str(), Length, Duration / 1000.0);
            int32 Wraps = 0; float Last = Position(); bool Steady = true, Captured = false, Dumped = false, DumpEnded = false;
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            while (FPlatformMisc::GetTimeMilliseconds() - Start < Duration) {
                if (!RunGame(250)) { ++TestFailures; return; }
                const auto Elapsed = FPlatformMisc::GetTimeMilliseconds() - Start;
                if (!IsPlaying()) { std::printf("  t=%.2f s the montage stopped by itself\n", Elapsed / 1000.0); Steady = false; break; }
                const float Now = Position();
                if (Now + 0.5f < Last) std::printf("  t=%.2f s loop %d: %.2f -> %.2f\n", Elapsed / 1000.0, ++Wraps, Last, Now);
                Last = Now;
                if (Shot && !Captured && Elapsed > Duration / 2) { UWorld(Engine.GetGameViewportClient()).ExecuteConsoleCommand("shot"); Captured = true; std::printf("  t=%.2f s screenshot\n", Elapsed / 1000.0); }
                // "dump": one quarter second of fx.DumpParticleData (every live emitter's particles in the game log).
                if (Dump && !Dumped && Elapsed > Duration / 2) { UWorld(Engine.GetGameViewportClient()).ExecuteConsoleCommand("fx.DumpParticleData 1"); UWorld(Engine.GetGameViewportClient()).ExecuteConsoleCommand("fx.DumpSystemData 1"); Dumped = true; std::printf("  t=%.2f s particle dump\n", Elapsed / 1000.0); }
                else if (Dumped && !DumpEnded) { UWorld(Engine.GetGameViewportClient()).ExecuteConsoleCommand("fx.DumpParticleData 0"); UWorld(Engine.GetGameViewportClient()).ExecuteConsoleCommand("fx.DumpSystemData 0"); DumpEnded = true; }
            }
            for (const auto& Audio : Runtime.FindObjectsOfClass(Runtime.FindClass("AudioComponent"), 0)) {
                const auto Sound = Audio.GetObjectProperty("Sound");
                if (!Sound || Sound.GetFullName().find("/Emotes") == std::string::npos) continue;
                uint8 Active = 0; Audio.InvokeFunction("IsPlaying", &Active, sizeof(Active));
                std::printf("  sound %s playing=%d\n", Sound.GetFullName().c_str(), Active);
            }
            for (const std::string ComponentClass : {"ParticleSystemComponent", "NiagaraComponent"})
                for (const auto& Component : Runtime.FindObjectsOfClass(Runtime.FindClass(ComponentClass.c_str()), 0)) {
                    const auto Template = Component.GetObjectProperty(ComponentClass == "NiagaraComponent" ? "Asset" : "Template");
                    uint8 Active = 0;
                    if (Template) Component.InvokeFunction("IsActive", &Active, sizeof(Active));
                    const auto Name = Template ? Template.GetFullName() : std::string();
                    if (Active && (Name.find("Emote") != std::string::npos || Name.find("Aura") != std::string::npos || Name.find("Perk") != std::string::npos)) {
                        // Where it is attached decides which skeletal mesh its interfaces sample.
                        const auto Parent = Component.GetObjectProperty("AttachParent");
                        std::printf("  effect %s %s parent=%s socket=%s\n", ComponentClass.c_str(), Name.c_str(),
                            Parent ? Parent.GetFullName().c_str() : "none", Runtime.GetNameString(Component.GetProperty<FName>("AttachSocketName")).c_str());
                    }
                }
            for (const auto& Mesh : Runtime.FindObjectsOfClass(Runtime.FindClass("SkeletalMeshComponent"), 0)) {
                const auto PropMesh = Mesh.GetObjectProperty("SkeletalMesh");
                if (!PropMesh || PropMesh.GetFullName().find("/SaturnFN/Emotes4311/") == std::string::npos) continue;
                const auto PropAnim = Mesh.GetObjectProperty("AnimScriptInstance");
                FRemoteAddress PropMontage = 0;
                if (PropAnim) PropAnim.InvokeFunction("GetCurrentActiveMontage", &PropMontage, sizeof(PropMontage));
                bool Visible = false; Mesh.InvokeFunction("IsVisible", &Visible, sizeof(Visible));
                FVector Location{}, Scale{}; Mesh.InvokeFunction("K2_GetComponentLocation", &Location, sizeof(Location));
                Mesh.InvokeFunction("K2_GetComponentScale", &Scale, sizeof(Scale));
                struct { int32 Index; uint32 Pad; FRemoteAddress Result; } Material{0, 0, 0};
                Mesh.InvokeFunction("GetMaterial", &Material, sizeof(Material));
                const auto Parent = Mesh.GetObjectProperty("AttachParent");
                std::printf("  prop %s anim=%s montage=%s visible=%d at %.0f,%.0f,%.0f scale %.2f parent=%s socket=%s material=%s\n", PropMesh.GetFullName().c_str(),
                    PropAnim ? PropAnim.GetClass().GetName().c_str() : "none", PropMontage ? Runtime.MakeHandle(PropMontage).GetName().c_str() : "none", Visible,
                    Location.X, Location.Y, Location.Z, Scale.X, Parent ? Parent.GetFullName().c_str() : "none",
                    Runtime.GetNameString(Mesh.GetProperty<FName>("AttachSocketName")).c_str(), Material.Result ? Runtime.MakeHandle(Material.Result).GetFullName().c_str() : "none");
            }
            { FVector HeroLocation = AActor(Hero).GetActorLocation(); std::printf("  hero at %.0f,%.0f,%.0f\n", HeroLocation.X, HeroLocation.Y, HeroLocation.Z); }
            auto Stop = FortAssets::MakeParameters(Runtime, StopFunction);
            const float BlendOut = 0.25f;
            Set(Stop, StopFunction, "InBlendOutTime", &BlendOut, sizeof(BlendOut));
            Set(Stop, StopFunction, "Montage", &MontageAddress, sizeof(MontageAddress));
            Anim.InvokeFunctionHandle(StopFunction, Stop.data(), Stop.size());
            if (!RunGame(1000)) { ++TestFailures; return; }
            const bool Stopped = !IsPlaying(), Looped = Length * 1000.f >= Duration || Wraps >= 1;
            std::printf("  stopped by Montage_Stop=%d looped=%d %s\n", Stopped, Looped, Steady && Looped && Stopped ? "PASS" : "FAIL");
            if (!(Steady && Looped && Stopped)) ++TestFailures;
        } else if (Parts[0] == "test-launch-pad") {
            // Exercise the running host's helper through the native deco RPCs.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const auto World = Engine.GetWorld();
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const auto Pad = FortAssets::LoadAssetPath(Runtime,
                "/Game/Athena/Items/Traps/TID_Floor_Player_Launch_Pad_Athena.TID_Floor_Player_Launch_Pad_Athena", Runtime.FindClass("FortTrapItemDefinition"));
            const auto FloorClass = Runtime.FindClass("PBWA_W1_Floor_C");
            if (!PC || !Pawn || !Pad || !FloorClass) { std::printf("  missing player/pad/floor\n"); ++TestFailures; return; }
            const auto Held = LiveObject("weapon").GetProperty<FGuid>("ItemEntryGuid");
            const auto PreviousPad = Inventory.FindItemByDefinition(Pad);
            const int32 PreviousCount = PreviousPad.IsValid() ? PreviousPad.Count : 0;
            std::vector<std::pair<EFortResourceType, int32>> Resources;
            std::vector<FObjectHandle> Spawned;
            struct FCleanup {
                const FFortInventory& Inventory; FGuid Held; FObjectHandle Pad; int32 Count;
                std::vector<std::pair<EFortResourceType, int32>>& Resources; std::vector<FObjectHandle>& Spawned;
                ~FCleanup() {
                    for (const auto& Actor : Spawned) AActor(Actor).DestroyActor();
                    const auto Entry = Inventory.FindItemByDefinition(Pad);
                    if (Entry.IsValid()) Inventory.SetItemCount(Entry.ItemGuid, Count);
                    for (const auto& [Type, Count] : Resources) {
                        const auto Resource = Inventory.FindItemByDefinition(Inventory.GetResourceDefinition(Type));
                        if (Resource.IsValid()) Inventory.SetItemCount(Resource.ItemGuid, Count);
                    }
                    if (Held.IsValid()) Inventory.EquipItem(Held);
                }
            } Cleanup{Inventory, Held, Pad, PreviousCount, Resources, Spawned};
            for (const auto Type : {EFortResourceType::Wood, EFortResourceType::Stone, EFortResourceType::Metal}) {
                const int32 Count = Inventory.GetResourceCount(Type);
                Resources.emplace_back(Type, Count);
                if (Count < 30) Inventory.AddResource(Type, 30 - Count);
            }
            if (PreviousCount < 3) Inventory.AddItem(Pad, 3 - PreviousCount);
            const auto Entry = Inventory.FindItemByDefinition(Pad);
            if (!Entry.IsValid() || !Inventory.EquipItem(Entry.ItemGuid)) { std::printf("  cannot equip launch pad\n"); ++TestFailures; return; }
            const auto Tool = LiveObject("weapon");
            std::printf("  tool=%s item=%s weaponData=%s\n", Tool.GetClass().GetName().c_str(),
                Tool.GetObjectProperty("ItemDefinition").GetName().c_str(), Tool.GetObjectProperty("WeaponData").GetName().c_str());
            const auto BeforeFloors = World.GetAllActorsOfClass(FloorClass);
            const auto BeforeTraps = World.GetAllActorsOfClass(Runtime.FindClass("BuildingTrap"));
            const auto Base = AActor(Pawn).GetActorLocation();
            const auto Spot = [&](float X) {
                FVector At(std::round((Base.X + X) / 512.0f) * 512.0f, std::round(Base.Y / 512.0f) * 512.0f, Base.Z);
                const auto Ground = FortAI::Trace(World.GetObject(), At + FVector(0,0,1000), At - FVector(0,0,3000));
                if (Ground.bValid && Ground.bBlocking) At.Z = Ground.Point.Z - 5;
                return At;
            };
            const auto Invoke = [&](const FObjectHandle& Target, const char* Name, const auto& Fill) {
                const auto Function = Target.FindFunction(Name);
                auto Buffer = FortAssets::MakeParameters(Runtime, Function);
                bool Valid = Function && !Buffer.empty();
                const auto Put = [&](const char* FieldName, const auto& Value) {
                    const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), FieldName);
                    if (!FortAssets::FitsIn(Buffer, Field, sizeof(Value))) Valid = false;
                    else std::memcpy(Buffer.data() + Field.Offset, &Value, sizeof(Value));
                };
                Fill(Put);
                return Valid && Target.InvokeFunctionHandle(Function, Buffer.data(), Buffer.size());
            };
            const FVector FloorSpot = Spot(512);
            const FRotator Rotation;
            const auto Floor = World.SpawnActor(FloorClass, FTransform::FromLocationAndRotation(FloorSpot, Rotation), {});
            if (!Floor) { ++TestFailures; return; }
            Spawned.push_back(Floor);
            Floor.SetBoolProperty("bPlayerPlaced", true);
            Invoke(Floor, "InitializeKismetSpawnedBuildingActor", [&](const auto& Put) {
                Put("BuildingOwner", Floor.GetAddress()); Put("SpawningController", PC.GetAddress()); Put("bUsePlayerBuildAnimations", uint8(0));
            });
            const uint8 Team = PC.GetObjectProperty("PlayerState").GetProperty<uint8>("TeamIndex");
            Floor.SetProperty("Team", Team); Floor.SetProperty("TeamIndex", Team); Floor.InvokeFunction("OnRep_Team");
            const int32 FirstCount = Inventory.FindItemByGuid(Entry.ItemGuid).Count;
            const bool ExistingCall = Invoke(Tool, "ServerSpawnDeco", [&](const auto& Put) {
                Put("Location", FloorSpot); Put("Rotation", Rotation); Put("AttachedActor", Floor.GetAddress()); Put("InBuildingAttachmentType", uint8(0));
            });
            const int32 AfterExisting = Inventory.FindItemByGuid(Entry.ItemGuid).Count;
            const auto TrapsAfterExisting = World.GetAllActorsOfClass(Runtime.FindClass("BuildingTrap"));
            const bool ExistingPassed = ExistingCall && AfterExisting == FirstCount - 1 && TrapsAfterExisting.size() == BeforeTraps.size() + 1;
            std::printf("  existing floor: called=%d stack=%d -> %d traps=%zu -> %zu %s\n", ExistingCall, FirstCount, AfterExisting,
                BeforeTraps.size(), TrapsAfterExisting.size(), ExistingPassed ? "PASS" : "FAIL");
            if (!ExistingPassed) ++TestFailures;
            int32 MaterialsBefore = 0;
            for (const auto& [Type, Count] : Resources) MaterialsBefore += Inventory.GetResourceCount(Type);
            const FVector AutoSpot = Spot(-512);
            const bool AutoCall = Invoke(Tool, "ServerCreateBuildingAndSpawnDeco", [&](const auto& Put) {
                Put("BuildingLocation", AutoSpot); Put("BuildingRotation", Rotation); Put("Location", AutoSpot);
                Put("Rotation", Rotation); Put("InBuildingAttachmentType", uint8(0));
            });
            int32 MaterialsAfter = 0;
            for (const auto& [Type, Count] : Resources) MaterialsAfter += Inventory.GetResourceCount(Type);
            const int32 AfterAuto = Inventory.FindItemByGuid(Entry.ItemGuid).Count;
            const auto AfterFloors = World.GetAllActorsOfClass(FloorClass);
            const auto AfterTraps = World.GetAllActorsOfClass(Runtime.FindClass("BuildingTrap"));
            const bool AutoPassed = AutoCall && AfterAuto == AfterExisting - 1 && AfterFloors.size() == BeforeFloors.size() + 2 &&
                AfterTraps.size() == TrapsAfterExisting.size() + 1 && MaterialsAfter == MaterialsBefore - PlayerBuildingResourceCost;
            std::printf("  auto floor: called=%d stack=%d -> %d materials=%d -> %d floors=%zu -> %zu traps=%zu -> %zu %s\n", AutoCall,
                AfterExisting, AfterAuto, MaterialsBefore, MaterialsAfter, BeforeFloors.size(), AfterFloors.size(), TrapsAfterExisting.size(),
                AfterTraps.size(), AutoPassed ? "PASS" : "FAIL");
            if (!AutoPassed) ++TestFailures;
            for (const auto& Actor : AfterFloors)
                if (Actor != Floor && std::find(BeforeFloors.begin(), BeforeFloors.end(), Actor) == BeforeFloors.end()) Spawned.push_back(Actor);
            for (const auto& Actor : AfterTraps)
                if (std::find(BeforeTraps.begin(), BeforeTraps.end(), Actor) == BeforeTraps.end()) Spawned.push_back(Actor);
        } else if (Parts[0] == "test-building-visuals") {
            // Temporarily use the current implementation even when a host
            // compiled before this test is still running. Restore its pointers.
            FRemoteDetour Previous[2];
            FFortBuildingEffects Effects;
            struct FCleanup {
                FFortBuildingEffects& Effects; FRemoteDetour* Previous;
                ~FCleanup() { Effects.Shutdown(); for (int I = 1; I >= 0; --I) Previous[I].Uninstall(Runtime.GetMemory()); }
            } Cleanup{Effects, Previous};
            const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
            int I = 0;
            for (const auto& [Name, RVA] : std::vector<std::pair<std::string_view, uint32>>{
                {"BuildingSMActor", Offsets.BuildingSMDeath}, {"BuildingWall", Offsets.BuildingWallDeath}}) {
                const auto Actor = Runtime.GetClassDefaultObject(Name);
                const auto Slot = Runtime.GetMemory().ReadPointer(Actor.GetAddress()) + Offsets.BuildingDeathVirtualIndex * 8;
                const auto Native = Runtime.GetImage().GetBaseAddress() + RVA;
                if (Runtime.GetMemory().ReadPointer(Slot) != Native &&
                    (!Previous[I].PreparePointer(Runtime.GetMemory(), Slot) || !Previous[I].Activate(Runtime.GetMemory(), Native))) {
                    ++TestFailures; return;
                }
                ++I;
            }
            if (Parts.size() > 1 && Parts[1] == "edits-baseline") {
                Run("test-edits:native");
                return;
            }
            Effects.Initialize(Engine); Effects.RefreshHooks();
            Run("building-effects-state:fixed");
            Run("scope-visibility");
        } else if (Parts[0] == "scope-visibility") {
            const auto PC = LiveObject("pc");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const auto Pickaxe = Inventory.FindFirstItemOfClass("FortWeaponMeleeItemDefinition");
            if (Pickaxe.IsValid()) Inventory.EquipItem(Pickaxe.ItemGuid);
            for (const auto& Weapon : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortWeaponRanged"))) {
                const auto Mesh = Weapon.GetObjectProperty("ScopeMesh1P");
                if (!Mesh) continue;
                const auto Pawn = Weapon.GetObjectProperty("Owner");
                std::printf("  %s controller=%s scope visible=%d hidden=%d ownerOnly=%d\n", Weapon.GetName().c_str(),
                    Pawn.GetObjectProperty("Controller").GetName().c_str(), Mesh.GetBoolProperty("bVisible"),
                    Mesh.GetBoolProperty("bHiddenInGame"), Mesh.GetBoolProperty("bOnlyOwnerSee"));
                if (Parts.size() > 1 && Parts[1] == "fix") RestrictWeaponScopeToOwner(Weapon);
                const auto Controller = Pawn.GetObjectProperty("Controller");
                const bool OnlyOwner = Controller.IsA("FortAthenaAIBotController") || bool(Controller.GetObjectProperty("NetConnection"));
                if (Controller && Mesh.GetBoolProperty("bOnlyOwnerSee") != OnlyOwner) ++TestFailures;
            }
        } else if (Parts[0] == "test-ai-presentation") {
            const auto World = Engine.GetWorld();
            int Guards = 0, Bots = 0;
            for (const auto& Controller : World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"))) {
                const auto Pawn = Controller.GetObjectProperty("Pawn");
                if (!Pawn || AFortPlayerPawnAthena(Pawn).GetHealth() <= 0 || Pawn.GetBoolProperty("bIsDBNO")) continue;
                const bool Guard = FortAI::IsGuard(Pawn);
                const float Health = AFortPlayerPawnAthena(Pawn).GetHealth(), Shield = AFortPlayerPawnAthena(Pawn).GetShield();
                if (Guard) {
                    ++Guards;
                    if (!FFortMapPopulation::RepairBotEquipment(Engine, World, Controller, true)) ++TestFailures;
                    if (AFortPlayerPawnAthena(Pawn).GetHealth() != Health || AFortPlayerPawnAthena(Pawn).GetShield() != Shield) ++TestFailures;
                    const auto Type = Runtime.FindObject("FortAthenaLoadout");
                    const auto CharacterField = Runtime.FindPropertyInStruct(Type.GetAddress(), "Character");
                    const auto Character = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Pawn.GetPropertyAddress("CosmeticLoadout") + CharacterField.Offset));
                    const bool Boss = Controller.IsA("BP_MangPlayerController_Boss_C");
                    if (!Boss && !Character.GetName().starts_with("CID_NPC_")) ++TestFailures;
                    FortAI::FGuardAwareness Awareness;
                    Awareness.Suspicion = 0.5f;
                    FortAI::SyncAwareness(Controller, Pawn, Awareness, true, AFortGameStateAthena(World.GetGameState()).GetServerWorldTimeSeconds());
                    const auto Alert = Pawn.GetObjectProperty("FortAthenaAlertState");
                    if (Controller.GetProperty<uint8>("CurrentAlertLevel") != 1 || Pawn.GetProperty<uint8>("AlertLevel") != 1 ||
                        Alert.GetProperty<float>("StealthMeterTarget") != 0.5f) ++TestFailures;
                    Awareness.Suspicion = 1; Awareness.bAlerted = true;
                    FortAI::SyncAwareness(Controller, Pawn, Awareness, true, AFortGameStateAthena(World.GetGameState()).GetServerWorldTimeSeconds());
                    if (Pawn.GetProperty<uint8>("AlertLevel") != 3 || Alert.GetProperty<float>("StealthMeterTarget") != 1) ++TestFailures;
                    FortAI::SyncAwareness(Controller, Pawn, {}, false, AFortGameStateAthena(World.GetGameState()).GetServerWorldTimeSeconds());
                    std::printf("  guard=%s skin=%s health=%.1f shield=%.1f\n", Pawn.GetName().c_str(), Character.GetName().c_str(), Health, Shield);
                } else { ++Bots; FortAI::RestoreAnimations(Pawn); }
                const auto Mesh = Pawn.GetObjectProperty("Mesh");
                uint8 Ticking = 0; Mesh.InvokeFunction("IsComponentTickEnabled", &Ticking, sizeof(Ticking));
                if (!Ticking || Mesh.GetProperty<uint8>("VisibilityBasedAnimTickOption") != 0 ||
                    !Mesh.GetObjectProperty("AnimScriptInstance").GetBoolProperty("bShouldProcessFullAnimUpdate") ||
                    !Pawn.GetBoolProperty("bCanBeDamaged") || Pawn.GetBoolProperty("bIsInvulnerable")) ++TestFailures;
            }
            std::printf("  checked %d guards/bosses and %d player bots; failures=%d\n", Guards, Bots, TestFailures);
            if (Guards == 0 || Bots == 0) ++TestFailures;
        } else if (Parts[0] == "bot-state") {
            const auto Loadout = Runtime.FindObject("/Script/FortniteGame.FortAthenaLoadout");
            const auto Character = Runtime.FindPropertyInStruct(Loadout.GetAddress(), "Character");
            for (const auto& Controller : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"))) {
                const auto Pawn = Controller.GetObjectProperty("Pawn");
                const auto Data = Controller.GetObjectProperty("BotData");
                const auto Custom = Data.GetObjectProperty("CharacterCustomization");
                const auto Move = Pawn.GetObjectProperty("CharacterMovement");
                const auto Anim = Pawn.GetObjectProperty("Mesh").GetObjectProperty("AnimScriptInstance");
                std::printf("    movement=%.0f animation speed=%.0f moving=%d full=%d\n", Move.GetProperty<FVector>("Velocity").Size2D(),
                    Anim.GetProperty<float>("Speed2D"), Anim.GetBoolProperty("bIsMoving2D"), Anim.GetBoolProperty("bShouldProcessFullAnimUpdate"));
                const auto ReadCharacter = [&](const FObjectHandle& Object, const char* Property) {
                    const auto Base = Object.GetPropertyAddress(Property);
                    return Base && Character.IsValid() ? Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Base + Character.Offset)).GetName() : std::string("none");
                };
                std::printf("  %s pawn=%s health=%.1f shield=%.1f damage=%d invulnerable=%d alert=%u\n", Controller.GetPathName().c_str(),
                    Pawn.GetPathName().c_str(), AFortPlayerPawnAthena(Pawn).GetHealth(), AFortPlayerPawnAthena(Pawn).GetShield(),
                    Pawn.GetBoolProperty("bCanBeDamaged"), Pawn.GetBoolProperty("bIsInvulnerable"), Controller.GetProperty<uint8>("CurrentAlertLevel"));
                std::printf("    data=%s custom=%s character data=%s controller=%s pawn=%s\n", Data.GetPathName().c_str(), Custom.GetPathName().c_str(),
                    ReadCharacter(Custom, "CustomizationLoadout").c_str(), ReadCharacter(Controller, "CosmeticLoadoutBC").c_str(), ReadCharacter(Pawn, "CosmeticLoadout").c_str());
                for (const char* Name : {"CharacterParts", "PreviousCharacterParts"}) {
                    const auto Field = Pawn.FindProperty(Name);
                    std::printf("    %s:", Name);
                    for (int I = 0; Field.IsValid() && I < std::min(Field.ArrayDim, 8); ++I)
                        std::printf(" %s", Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Pawn.GetAddress() + Field.Offset + I * Field.ElementSize)).GetName().c_str());
                    std::printf("\n");
                }
                if (Pawn.IsA("BP_MangPlayerPawn_Parent_C")) DumpMembers(Pawn.GetClass().GetAddress(), {"stealth", "alert", "bShouldDoFull"}, Pawn.GetAddress());
            }
        } else if (Parts[0] == "bot-motion") {
            // Read-only: tick, collision and pose state of the nearest AI pawns and
            // the local pawn, then their capsule and pose updates sampled every 4 ms.
            const auto Local = LiveObject("pawn");
            const auto Origin = Local ? AActor(Local).GetActorLocation() : FVector{};
            std::vector<FObjectHandle> Pawns;
            for (const auto& Controller : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController")))
                if (const auto Pawn = Controller.GetObjectProperty("Pawn")) Pawns.push_back(Pawn);
            std::sort(Pawns.begin(), Pawns.end(), [&](const FObjectHandle& A, const FObjectHandle& B) {
                return FVector::Distance2D(Origin, AActor(A).GetActorLocation()) < FVector::Distance2D(Origin, AActor(B).GetActorLocation()); });
            Pawns.resize(std::min<size_t>(Pawns.size(), Parts.size() > 1 ? std::stoul(Parts[1]) : 3));
            if (Local) Pawns.insert(Pawns.begin(), Local);
            const auto Profile = Runtime.FindObject("/Script/Engine.Default__CollisionProfile");
            const auto Setup = Runtime.FindObject("/Script/Engine.CustomChannelSetup");
            const auto Channels = Profile.GetArrayProperty("DefaultChannelResponses");
            const auto ChannelField = Runtime.FindPropertyInStruct(Setup.GetAddress(), "Channel");
            const auto NameField = Runtime.FindPropertyInStruct(Setup.GetAddress(), "Name");
            const int32 SetupSize = Runtime.GetMemory().Read<int32>(Setup.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
            std::map<int, std::string> ChannelNames;
            for (int32 Index = 0; Setup && Index < std::min(Channels.ArrayNum, 32); ++Index) {
                const auto Entry = Channels.Data + Index * SetupSize;
                ChannelNames[Runtime.GetMemory().Read<uint8>(Entry + ChannelField.Offset)] = Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Entry + NameField.Offset));
            }
            const auto Tick = [](const FObjectHandle& Component) {
                float Interval = -1; uint8 Enabled = 0;
                Component.InvokeFunction("GetComponentTickInterval", &Interval, sizeof(Interval));
                Component.InvokeFunction("IsComponentTickEnabled", &Enabled, sizeof(Enabled));
                return std::to_string(Enabled) + "/" + std::to_string(Interval);
            };
            for (const auto& Pawn : Pawns) {
                const auto Movement = Pawn.GetObjectProperty("CharacterMovement");
                const auto Mesh = Pawn.GetObjectProperty("Mesh");
                const auto Asset = Mesh.GetObjectProperty("SkeletalMesh");
                float ActorInterval = -1; Pawn.InvokeFunction("GetActorTickInterval", &ActorInterval, sizeof(ActorInterval));
                uint8 Collision = 255, Object = 255; FName ProfileName;
                Mesh.InvokeFunction("GetCollisionEnabled", &Collision, sizeof(Collision));
                Mesh.InvokeFunction("GetCollisionObjectType", &Object, sizeof(Object));
                Mesh.InvokeFunction("GetCollisionProfileName", &ProfileName, sizeof(ProfileName));
                std::printf("  %s controller=%s role=%u remote=%u actorTick=%.3f distance=%.0f\n", Pawn.GetName().c_str(),
                    Pawn.GetObjectProperty("Controller").GetClass().GetName().c_str(), Pawn.GetProperty<uint8>("Role"), Pawn.GetProperty<uint8>("RemoteRole"),
                    ActorInterval, FVector::Distance2D(Origin, AActor(Pawn).GetActorLocation()));
                std::printf("    movement tick=%s mode=%u velocity=%.0f accel=%.0f smoothing=%u maxWalk=%.0f\n", Tick(Movement).c_str(),
                    Movement.GetProperty<uint8>("MovementMode"), Movement.GetProperty<FVector>("Velocity").Size2D(),
                    Movement.GetProperty<FVector>("Acceleration").Size2D(), Movement.GetProperty<uint8>("NetworkSmoothingMode"), Movement.GetProperty<float>("MaxWalkSpeed"));
                std::printf("    mesh %s tick=%s asset=%s physics=%s override=%s validBodies=%d collision=%u object=%u(%s) profile=%s\n",
                    Mesh.GetClass().GetName().c_str(), Tick(Mesh).c_str(), Asset.GetName().c_str(), Asset.GetObjectProperty("PhysicsAsset").GetName().c_str(),
                    Mesh.GetObjectProperty("PhysicsAssetOverride").GetName().c_str(), Mesh.GetBoolProperty("bHasValidBodies"), Collision, Object,
                    ChannelNames[Object].c_str(), Runtime.GetNameString(ProfileName).c_str());
                std::printf("    pose frame=%u uro=%d budget=%d tickOption=%u recentlyRendered=%d anim=%s\n", Mesh.GetProperty<uint32>("LastPoseTickFrame"),
                    Mesh.GetBoolProperty("bEnableUpdateRateOptimizations"), Mesh.GetBoolProperty("bAutoRegisterWithBudgetAllocator"),
                    Mesh.GetProperty<uint8>("VisibilityBasedAnimTickOption"), Mesh.GetBoolProperty("bRecentlyRendered"),
                    Mesh.GetObjectProperty("AnimScriptInstance").GetClass().GetName().c_str());
                std::printf("    blocks:");
                for (const auto& [Channel, Name] : ChannelNames) {
                    struct { uint8 Channel; uint8 Response; } Call{static_cast<uint8>(Channel), 255};
                    Mesh.InvokeFunction("GetCollisionResponseToChannel", &Call, sizeof(Call));
                    if (Call.Response == 2) std::printf(" %s", Name.c_str());
                }
                std::printf("\n");
            }
            struct FTrack { FRemoteAddress Root, Mesh; FVector Last; uint32 LastPose = 0; int Moves = 0, Poses = 0; double LastMove = 0, MaxGap = 0, MaxStep = 0; };
            std::vector<FTrack> Tracks;
            for (const auto& Pawn : Pawns) {
                const auto Root = Pawn.GetObjectProperty("RootComponent");
                const auto Mesh = Pawn.GetObjectProperty("Mesh");
                Tracks.push_back({Root.GetAddress(), Mesh.GetAddress(), Root.GetProperty<FVector>("RelativeLocation"), Mesh.GetProperty<uint32>("LastPoseTickFrame")});
            }
            const auto Location = Pawns.empty() ? FPropertyInfo() : Pawns[0].GetObjectProperty("RootComponent").FindProperty("RelativeLocation");
            const auto PoseFrame = Pawns.empty() ? FPropertyInfo() : Pawns[0].GetObjectProperty("Mesh").FindProperty("LastPoseTickFrame");
            std::vector<std::string> Names;
            for (const auto& Pawn : Pawns) Names.push_back(Pawn.GetName());
            AfterRelease.push_back([Tracks, Names, Location, PoseFrame]() mutable {
            const auto Start = std::chrono::steady_clock::now();
            double Elapsed = 0;
            while ((Elapsed = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - Start).count()) < 3000) {
                for (auto& Track : Tracks) {
                    const auto Position = Runtime.GetMemory().Read<FVector>(Track.Root + Location.Offset);
                    const auto Pose = Runtime.GetMemory().Read<uint32>(Track.Mesh + PoseFrame.Offset);
                    if (Pose != Track.LastPose) { ++Track.Poses; Track.LastPose = Pose; }
                    if (FVector::Distance(Position, Track.Last) > 0.01f) {
                        Track.MaxGap = std::max(Track.MaxGap, Elapsed - Track.LastMove);
                        Track.MaxStep = std::max<double>(Track.MaxStep, FVector::Distance(Position, Track.Last));
                        ++Track.Moves; Track.LastMove = Elapsed; Track.Last = Position;
                    }
                }
                std::this_thread::sleep_for(std::chrono::milliseconds(4));
            }
            for (size_t Index = 0; Index < Tracks.size(); ++Index)
                std::printf("  %s: %d capsule moves, max gap %.0f ms, max step %.1f; %d pose ticks in 3 s\n", Names[Index].c_str(),
                    Tracks[Index].Moves, Tracks[Index].MaxGap, Tracks[Index].MaxStep, Tracks[Index].Poses);
            });
        } else if (Parts[0] == "bot-inventory") {
            // Items held by the nearest AI controllers, with the item drop-on-death flags.
            const auto Local = LiveObject("pawn");
            const auto Origin = Local ? AActor(Local).GetActorLocation() : FVector{};
            auto Controllers = Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"));
            std::erase_if(Controllers, [](const FObjectHandle& Controller) { return !Controller.GetObjectProperty("Pawn"); });
            std::sort(Controllers.begin(), Controllers.end(), [&](const FObjectHandle& A, const FObjectHandle& B) {
                return FVector::Distance2D(Origin, AActor(A.GetObjectProperty("Pawn")).GetActorLocation()) < FVector::Distance2D(Origin, AActor(B.GetObjectProperty("Pawn")).GetActorLocation()); });
            Controllers.resize(std::min<size_t>(Controllers.size(), Parts.size() > 1 ? std::stoul(Parts[1]) : 4));
            for (const auto& Controller : Controllers) {
                const auto Pawn = Controller.GetObjectProperty("Pawn");
                std::printf("  %s (%s) dropItems=%d", Pawn.GetName().c_str(), Controller.GetClass().GetName().c_str(), Pawn.GetBoolProperty("bShouldDropItemsOnDeath"));
                if (Pawn.IsA("BP_MangPlayerPawn_Parent_C"))
                    std::printf(" dropAmmo=%d ammo=%s x%d", Pawn.GetBoolProperty("ShouldDropAmmo"), Pawn.GetObjectProperty("AmmoDefToSpawn").GetName().c_str(), Pawn.GetProperty<int32>("AmmoCountToDrop"));
                std::printf("\n");
                const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
                for (int32 Index = 0; Inventory.IsValid() && Index < Inventory.GetItemCount(); ++Index) {
                    const auto Item = Inventory.GetItemAt(Index);
                    std::printf("    %s [%s] count=%d ammo=%d canDrop=%d dropOnDeath=%d dropBehavior=%u\n", Item.ItemDefinition.GetName().c_str(), Item.ItemDefinition.GetClass().GetName().c_str(),
                        Item.Count, Item.LoadedAmmo, Item.ItemDefinition.GetBoolProperty("bCanBeDropped"), Item.ItemDefinition.GetBoolProperty("bDropOnDeath"),
                        Item.ItemDefinition.GetProperty<uint8>("DropBehavior"));
                }
            }
        } else if (Parts[0] == "bot-death") {
            // Kills the nearest live AI pawn with the native ForceKill and samples its
            // death state for 4 s. ":handle" also runs the bIsDying RepNotify by hand.
            const auto Local = LiveObject("pawn");
            const auto Origin = Local ? AActor(Local).GetActorLocation() : FVector{};
            FObjectHandle Victim;
            for (const auto& Controller : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"))) {
                const auto Pawn = Controller.GetObjectProperty("Pawn");
                if (!Pawn || AFortPlayerPawnAthena(Pawn).GetHealth() <= 0.0f || Pawn.GetBoolProperty("bIsDying")) continue;
                if (!Victim || FVector::Distance2D(Origin, AActor(Pawn).GetActorLocation()) < FVector::Distance2D(Origin, AActor(Victim).GetActorLocation())) Victim = Pawn;
            }
            const bool bSelf = Parts.size() > 1 && Parts[1] == "self";
            if (bSelf) Victim = Local;
            if (!Victim) { std::printf("  no live AI pawn\n"); return; }
            const auto Dump = [](const FObjectHandle& Pawn, const char* Label) {
                const auto Mesh = Pawn.GetObjectProperty("Mesh");
                struct { FName Bone{}; bool Result = false; uint8 Padding[7]{}; } Physics;
                Mesh.InvokeFunction("IsSimulatingPhysics", &Physics, sizeof(Physics));
                float Life = -1; Pawn.InvokeFunction("GetLifeSpan", &Life, sizeof(Life));
                uint8 Collision = 255; Mesh.InvokeFunction("GetCollisionEnabled", &Collision, sizeof(Collision));
                std::printf("  [%s] %s health=%.1f dying=%d played=%d hiddenForDeath=%d dbno=%d hidden=%d destroying=%d life=%.2f controller=%s\n",
                    Label, Pawn.GetName().c_str(), AFortPlayerPawnAthena(Pawn).GetHealth(), Pawn.GetBoolProperty("bIsDying"), Pawn.GetBoolProperty("bPlayedDying"),
                    Pawn.GetBoolProperty("bIsHiddenForDeath"), Pawn.GetBoolProperty("bIsDBNO"), Pawn.GetBoolProperty("bHidden"),
                    Pawn.GetBoolProperty("bActorIsBeingDestroyed"), Life, Pawn.GetObjectProperty("Controller").GetClass().GetName().c_str());
                std::printf("    tearOff=%d\n", Pawn.GetBoolProperty("bTearOff"));
                std::printf("    mesh physics=%d collision=%u visible=%d hiddenInGame=%d anim=%s\n", Physics.Result, Collision,
                    Mesh.GetBoolProperty("bVisible"), Mesh.GetBoolProperty("bHiddenInGame"), Mesh.GetObjectProperty("AnimScriptInstance").GetClass().GetName().c_str());
            };
            Dump(Victim, "before");
            std::printf("  death cue=%s\n", Runtime.GetNameString(Victim.GetProperty<FName>("DeathCueTag")).c_str());
            if (Local && !bSelf) {
                // In front of the local camera, so a screenshot shows the death.
                FVector Forward{}; Local.InvokeFunction("GetActorForwardVector", &Forward, sizeof(Forward));
                const auto Here = AActor(Local).GetActorLocation();
                bool bTeleported = false;
                for (const float Lift : {0.0f, 100.0f, 250.0f}) {
                    struct { FVector Location; FRotator Rotation; bool Result = false; uint8 Padding[3]{}; } Teleport{
                        {Here.X + Forward.X * 400.0f, Here.Y + Forward.Y * 400.0f, Here.Z + Lift}, {}};
                    if ((bTeleported = Victim.InvokeFunction("K2_TeleportTo", &Teleport, sizeof(Teleport)) && Teleport.Result)) break;
                }
                std::printf("  teleported=%d\n", bTeleported);
            }
            struct { FName Reason{}; FRemoteAddress Killer; FRemoteAddress Actor; } Kill{{}, LiveObject("pc").GetAddress(), Local.GetAddress()};
            std::printf("  ForceKill=%d\n", Victim.InvokeFunction("ForceKill", &Kill, sizeof(Kill)));
            Dump(Victim, "killed");
            if (Parts.size() > 1 && Parts[1] == "handle") {
                std::printf("  HandleIsDying=%d\n", Victim.InvokeFunction("HandleIsDying"));
                Dump(Victim, "handled");
            }
            if (Parts.size() > 1 && Parts[1] == "cue") {
                // GameplayCue_InstantDeath(EGameplayCueEvent::Executed, Parameters). PlayDying
                // returns early without an effect context, so take one from the killer's ASC.
                struct { uint8 EventType = 2; uint8 Padding[7]{}; uint8 Parameters[184]{}; } Cue;
                const float Magnitude = 100.0f;
                std::memcpy(Cue.Parameters + 4, &Magnitude, sizeof(Magnitude));
                std::printf("  MakeEffectContext=%d\n", Local.GetObjectProperty("AbilitySystemComponent").InvokeFunction("MakeEffectContext", Cue.Parameters + 8, 24));
                FRemoteAddress Context = 0; std::memcpy(&Context, Cue.Parameters + 16, sizeof(Context));
                const auto Struct = Context ? Runtime.GetBridge().CallFunction(Runtime.GetMemory().ReadPointer(Runtime.GetMemory().ReadPointer(Context) + 0xa8), {Context}) : 0;
                std::printf("  context=0x%llx struct=%s\n", Context, Runtime.MakeHandle(Struct).GetName().c_str());
                std::printf("  GameplayCue_InstantDeath=%d\n", Victim.InvokeFunction("GameplayCue_InstantDeath", &Cue, sizeof(Cue)));
                Dump(Victim, "cue");
            }
            if (Parts.size() > 1 && Parts[1] == "tornoff") {
                // AActor::TornOff (vtable slot 175): what a client runs when the server tears the pawn off.
                const auto TornOff = Runtime.GetMemory().ReadPointer(Runtime.GetMemory().ReadPointer(Victim.GetAddress()) + 175 * sizeof(FRemoteAddress));
                std::printf("  TornOff RVA=0x%llx\n", TornOff - Runtime.GetImage().GetBaseAddress());
                Runtime.GetBridge().CallFunction(TornOff, {Victim.GetAddress()});
                std::printf("  called=%d\n", Runtime.GetBridge().WasLastCallSuccessful());
                Dump(Victim, "tornoff");
            }
            const auto Weak = Runtime.ReadWeakObjectReference(Victim);
            AfterRelease.push_back([Weak, Dump]() {
                auto& Bridge = Runtime.GetBridge();
                for (const int Delay : {500, 1500, 2000}) {
                    FPlatformMisc::SleepMilliseconds(Delay);
                    if (!Bridge.BeginGameThreadHold(5000)) { std::printf("  hold failed\n"); continue; }
                    const auto Pawn = Runtime.ResolveWeakObjectReference(Weak);
                    if (Pawn) Dump(Pawn, "later"); else std::printf("  [later] pawn destroyed\n");
                    Bridge.EndGameThreadHold();
                }
            });
        } else if (Parts[0] == "test-building-overlap") {
            // Two requests for one grid spot, as from a guest whose game had not yet
            // received the first piece, or two players placing at once: the host
            // keeps one piece. Needs --with-host.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const auto World = Engine.GetWorld();
            const auto& Memory = Runtime.GetMemory();
            const auto Solid = Runtime.FindClass("PBWA_W1_Solid_C");
            if (!PC || !Pawn || !Solid) { std::printf("  missing player or wall class\n"); ++TestFailures; return; }
            const auto Function = PC.FindFunction("ServerCreateBuildingActor");
            const auto Data = Function ? Runtime.FindPropertyInStruct(Function.GetAddress(), "CreateBuildingData") : FPropertyInfo();
            const auto Type = Runtime.FindObject("/Script/FortniteGame.CreateBuildingActorData");
            const auto Classes = World.GetGameState().GetArrayProperty("AllPlayerBuildableClasses");
            uint32 Handle = 0;
            for (; Handle < static_cast<uint32>(std::max(Classes.ArrayNum, 0)); ++Handle)
                if (Memory.ReadPointer(Classes.Data + Handle * 8) == Solid.GetAddress()) break;
            if (!Data.IsValid() || !Type || Handle >= static_cast<uint32>(std::max(Classes.ArrayNum, 0))) { std::printf("  no placement RPC or wall handle\n"); ++TestFailures; return; }
            FRotator Facing; Facing.Yaw = 90;
            // The new walls one request leaves in the world.
            const auto Request = [&](const FVector& Location) {
                const auto Before = World.GetAllActorsOfClass(Solid);
                auto Buffer = FortAssets::MakeParameters(Runtime, Function);
                const auto Put = [&](const char* Name, const auto& Value) {
                    const auto Field = Runtime.FindPropertyInStruct(Type.GetAddress(), Name);
                    if (Field.IsValid()) std::memcpy(Buffer.data() + Data.Offset + Field.Offset, &Value, sizeof(Value));
                };
                Put("BuildingClassHandle", Handle); Put("BuildLoc", Location); Put("BuildRot", Facing);
                const bool Free = PC.GetBoolProperty("bBuildFree"); PC.SetBoolProperty("bBuildFree", true);
                PC.InvokeFunctionHandle(Function, Buffer.data(), Buffer.size()); PC.SetBoolProperty("bBuildFree", Free);
                std::vector<FObjectHandle> Added;
                for (const auto& Actor : World.GetAllActorsOfClass(Solid))
                    if (std::find(Before.begin(), Before.end(), Actor) == Before.end()) Added.push_back(Actor);
                return Added;
            };
            const auto Base = AActor(Pawn).GetActorLocation();
            const FVector Column(Base.X + 600, Base.Y, Base.Z);
            const auto Ground = FortAI::Trace(World.GetObject(), Column + FVector(0, 0, 1000), Column - FVector(0, 0, 3000));
            const FVector Spot = Ground.bValid && Ground.bBlocking ? Ground.Point - FVector(0, 0, 5) : Column;
            std::vector<FObjectHandle> Placed;
            const auto Cleanup = [&]() { for (const auto& Actor : Placed) if (Actor && !Actor.GetBoolProperty("bActorIsBeingDestroyed")) AActor(Actor).DestroyActor(); };
            const auto Check = [&](const char* Step, bool bCondition) {
                std::printf("  %s: %s\n", Step, bCondition ? "ok" : "FAILED");
                if (!bCondition) ++TestFailures;
            };

            const auto Empty = QueryGridPlacement(Runtime, World.GetObject(), Solid, Spot, Facing, false);
            std::printf("  empty spot: answered=%d result=%u existing=%d\n", Empty.bAnswered, Empty.Result, Empty.ExistingBuildings);
            const auto First = Request(Spot);
            Placed.insert(Placed.end(), First.begin(), First.end());
            Check("first request places one wall", First.size() == 1);
            if (First.size() != 1) { Cleanup(); return; }
            const auto PieceAt = AActor(First.front()).GetActorLocation();
            const auto Taken = QueryGridPlacement(Runtime, World.GetObject(), Solid, PieceAt, Facing, false);
            std::printf("  taken spot: answered=%d result=%u existing=%d\n", Taken.bAnswered, Taken.Result, Taken.ExistingBuildings);
            Check("the grid reports the spot as taken", IsGridSpotTaken(Taken));
            const auto Second = Request(Spot);
            Placed.insert(Placed.end(), Second.begin(), Second.end());
            Check("a second request for the same spot places nothing", Second.empty());
            // A piece that is gone frees its spot again.
            AActor(First.front()).DestroyActor();
            if (!RunGame(300)) { ++TestFailures; Cleanup(); return; }
            const auto Again = Request(Spot);
            Placed.insert(Placed.end(), Again.begin(), Again.end());
            Check("the spot can be built again after its wall is gone", Again.size() == 1);
            Cleanup();
        } else if (Parts[0] == "test-building-life") {
            // A real piece placed, edited and broken through the running host's own
            // code, with what the game shows at each step while it runs. The pieces
            // of another team cannot be edited. Needs --with-host.
            const auto PC = LiveObject("pc"), PS = LiveObject("playerstate"), Pawn = LiveObject("pawn");
            const auto World = Engine.GetWorld();
            const auto& Memory = Runtime.GetMemory();
            const auto Solid = Runtime.FindClass("PBWA_W1_Solid_C"), Door = Runtime.FindClass("PBWA_W1_DoorS_C");
            if (!PC || !PS || !Pawn || !Solid || !Door) { std::printf("  missing player or building classes\n"); ++TestFailures; return; }
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const auto Held = LiveObject("weapon").GetProperty<FGuid>("ItemEntryGuid");
            const auto Base = AActor(Pawn).GetActorLocation();
            const auto Place = [&](const FVector& Location) {
                const auto Before = World.GetAllActorsOfClass(Solid);
                const auto Function = PC.FindFunction("ServerCreateBuildingActor");
                auto Buffer = FortAssets::MakeParameters(Runtime, Function);
                const auto Data = Runtime.FindPropertyInStruct(Function.GetAddress(), "CreateBuildingData");
                const auto Type = Runtime.FindObject("/Script/FortniteGame.CreateBuildingActorData");
                const auto Classes = World.GetGameState().GetArrayProperty("AllPlayerBuildableClasses");
                uint32 Handle = 0;
                for (; Handle < static_cast<uint32>(Classes.ArrayNum); ++Handle)
                    if (Memory.ReadPointer(Classes.Data + Handle * 8) == Solid.GetAddress()) break;
                const auto Put = [&](const char* Name, const auto& Value) {
                    const auto Field = Runtime.FindPropertyInStruct(Type.GetAddress(), Name);
                    if (Data.IsValid() && Field.IsValid()) std::memcpy(Buffer.data() + Data.Offset + Field.Offset, &Value, sizeof(Value));
                };
                // Facing the player, who looks along +X.
                FRotator Facing; Facing.Yaw = 90;
                Put("BuildingClassHandle", Handle); Put("BuildLoc", Location); Put("BuildRot", Facing);
                const bool Free = PC.GetBoolProperty("bBuildFree"); PC.SetBoolProperty("bBuildFree", true);
                PC.InvokeFunctionHandle(Function, Buffer.data(), Buffer.size()); PC.SetBoolProperty("bBuildFree", Free);
                for (const auto& Actor : World.GetAllActorsOfClass(Solid))
                    if (std::find(Before.begin(), Before.end(), Actor) == Before.end()) return Actor;
                return FObjectHandle();
            };
            // On the ground: a floating piece collapses as soon as an edit replaces it.
            const auto Grounded = [&](float X, float Y) {
                const FVector Spot(Base.X + X, Base.Y + Y, Base.Z);
                const auto Ground = FortAI::Trace(World.GetObject(), Spot + FVector(0, 0, 1000), Spot - FVector(0, 0, 3000));
                return Ground.bValid && Ground.bBlocking ? Ground.Point - FVector(0, 0, 5) : Spot;
            };
            // Prints each change of the piece's visible state while the game runs.
            const auto Watch = [&](const char* Label, const FObjectHandle& Building, uint64 Milliseconds) {
                const auto Mesh = Building.GetObjectProperty("StaticMeshComponent");
                auto& Bridge = Runtime.GetBridge();
                Bridge.EndGameThreadHold();
                const auto Start = FPlatformMisc::GetTimeMilliseconds();
                std::string Last;
                while (FPlatformMisc::GetTimeMilliseconds() - Start < Milliseconds) {
                    Bridge.ServicePendingHooks();
                    Memory.InvalidateCache();
                    char Line[200];
                    std::snprintf(Line, sizeof(Line), "anim=%u/%u parts=%u/%u destroyed=%d dying=%d hidden=%d meshVisible=%d",
                        Building.GetProperty<uint8>("BuildingAnimation"), Building.GetProperty<uint8>("CurBuildingAnimType"),
                        Building.GetProperty<uint8>("CurAnimSubObjectNum"), Building.GetProperty<uint8>("CurAnimSubObjectTargetNum"),
                        Building.GetBoolProperty("bDestroyed"), Building.GetBoolProperty("bActorIsBeingDestroyed"), Building.GetBoolProperty("bHidden"),
                        Mesh ? Mesh.GetBoolProperty("bVisible") && !Mesh.GetBoolProperty("bHiddenInGame") : -1);
                    if (Line != Last) {
                        std::printf("  %s +%llu ms %s\n", Label, static_cast<unsigned long long>(FPlatformMisc::GetTimeMilliseconds() - Start), Line);
                        Last = Line;
                    }
                    FPlatformMisc::SleepMilliseconds(10);
                }
                return Bridge.BeginGameThreadHold(5000);
            };
            // Through the virtual slot, so the host's own death handling runs as for a real hit.
            const auto Kill = [&](const FObjectHandle& Building) {
                auto& Bridge = Runtime.GetBridge();
                FX64Emitter Code;
                Code.EmitU8(0xb8); Code.EmitU32(0x447a0000); // mov eax, float(1000)
                Code.EmitBytes({0x66, 0x0f, 0x6e, 0xc0}); // movd xmm0, eax
                Code.MoveRegisterImmediate(EX64Register::R11, Building.GetVirtualFunction(277));
                Code.EmitBytes({0x41, 0xff, 0xe3}); // jmp r11, preserving the caller's stack arguments
                const auto Thunk = Bridge.GetArena().AllocateAndWrite(Code.GetBytes().data(), Code.GetSize());
                const auto Empty = Bridge.GetArena().AllocateZeroed(256);
                float Zero = 0; Building.InvokeFunction("ForceBuildingHealth", &Zero, sizeof(Zero));
                Bridge.CallFunction(Thunk, {Building.GetAddress(), Empty, Empty + 32, Empty + 48, PC.GetAddress(), LiveObject("weapon").GetAddress(), Empty + 192});
                return Bridge.WasLastCallSuccessful();
            };
            const auto Begin = [&](const FObjectHandle& Building) { auto Address = Building.GetAddress(); PC.InvokeFunction("ServerBeginEditingBuildingActor", &Address, sizeof(Address)); };
            const auto End = [&](const FObjectHandle& Building) { auto Address = Building.GetAddress(); PC.InvokeFunction("ServerEndEditingBuildingActor", &Address, sizeof(Address)); };
            // The player's own begin and release of an edit, as in test-edits:native.
            const auto Edit = [&](const FObjectHandle& Building, const FObjectHandle& Door) {
                const auto Before = World.GetAllActorsOfClass(Door);
                const auto ImageBase = Runtime.GetImage().GetBaseAddress();
                Runtime.GetBridge().CallFunction(ImageBase + 0x295fd90, {PC.GetAddress()});
                Runtime.GetBridge().CallFunction(ImageBase + 0x39bf9d0, {PC.GetAddress(), Building.GetAddress()});
                if (!RunGame(250)) return FObjectHandle();
                const auto Support = Building.GetObjectProperty("EditModeSupport");
                if (!Support || PC.GetObjectProperty("EditBuildingActor") != Building) { std::printf("  native edit did not begin\n"); return FObjectHandle(); }
                struct { FRemoteAddress Class; int32 Rotation = 0; uint8 Mirrored = 0; uint8 Valid = 1; uint8 Pad[2]{}; } State{Door.GetAddress()};
                Support.SetProperty("PreviewEditModeState", State);
                Runtime.GetBridge().CallFunction(ImageBase + 0x39a5fc0, {PC.GetAddress()});
                for (const auto& Actor : World.GetAllActorsOfClass(Door))
                    if (std::find(Before.begin(), Before.end(), Actor) == Before.end()) return Actor;
                std::printf("  after release: editing=%s editor=%s destroyed=%d tool=%s\n", PC.GetObjectProperty("EditBuildingActor").GetName().c_str(),
                    Building.GetObjectProperty("EditingPlayer").GetName().c_str(), Building.GetBoolProperty("bDestroyed"), LiveObject("weapon").GetName().c_str());
                return FObjectHandle();
            };

            const auto Placed = Place(Grounded(500, 0));
            if (!Placed) { std::printf("  placement failed\n"); ++TestFailures; return; }
            if (Parts.size() > 1 && Parts[1] == "edit-rejection") {
                const auto Previous = Place(Grounded(0, 500));
                auto& Bridge = Runtime.GetBridge();
                const auto ImageBase = Runtime.GetImage().GetBaseAddress();
                const auto Reject = [&](FRemoteAddress Address) {
                    return PC.InvokeFunction("ClientFailedToBeginEditingBuildingActor", &Address, sizeof(Address));
                };
                Bridge.CallFunction(ImageBase + 0x295fd90, {PC.GetAddress()});
                Bridge.CallFunction(ImageBase + 0x39bf9d0, {PC.GetAddress(), Placed.GetAddress()});
                const bool bBegan = PC.GetObjectProperty("EditBuildingActor") == Placed;
                const bool bIgnoredPrevious = bBegan && Previous && Reject(Previous.GetAddress()) &&
                    PC.GetObjectProperty("EditBuildingActor") == Placed;
                const bool bIgnoredUnresolved = bIgnoredPrevious && Reject(0) &&
                    PC.GetObjectProperty("EditBuildingActor") == Placed;
                const bool bCancelledCurrent = PC.GetObjectProperty("EditBuildingActor") == Placed &&
                    Reject(Placed.GetAddress()) && !PC.GetObjectProperty("EditBuildingActor");
                std::printf("  edit began=%d ignored previous refusal=%d ignored unresolved refusal=%d cancelled current=%d\n",
                    bBegan, bIgnoredPrevious, bIgnoredUnresolved, bCancelledCurrent);
                if (!bIgnoredPrevious || !bIgnoredUnresolved || !bCancelledCurrent) ++TestFailures;

                if (PC.GetObjectProperty("EditBuildingActor") == Placed)
                    Bridge.CallFunction(ImageBase + 0x39b7580, {PC.GetAddress(), 1});
                End(Placed);
                AActor(Placed).DestroyActor();
                if (Previous) AActor(Previous).DestroyActor();
                if (Inventory.FindItemByGuid(Held).IsValid()) Inventory.EquipItem(Held);
                return;
            }
            const auto ShowMaterials = [&](const char* Label, const FObjectHandle& Piece) {
                const auto Mesh = Piece.GetObjectProperty("StaticMeshComponent");
                std::string Names;
                for (int32 Index = 0; Index < 3; ++Index) {
                    struct { int32 Element; uint32 Pad = 0; FRemoteAddress Result = 0; } Query{Index};
                    Mesh.InvokeFunction("GetMaterial", &Query, sizeof(Query));
                    Names += " " + Runtime.MakeHandle(Query.Result).GetName();
                }
                float Health = 0; Piece.InvokeFunction("GetHealth", &Health, sizeof(Health));
                std::printf("  %s: anim=%u/%u parts=%u/%u mappings=%d cached=%d building=%d autobuild=%.0f progress=%.1f health=%.0f materials:%s\n", Label,
                    Piece.GetProperty<uint8>("BuildingAnimation"), Piece.GetProperty<uint8>("CurBuildingAnimType"), Piece.GetProperty<uint8>("CurAnimSubObjectNum"), Piece.GetProperty<uint8>("CurAnimSubObjectTargetNum"),
                    Piece.GetArrayProperty("AnimatingMaterialMappings").ArrayNum, Piece.GetArrayProperty("CachedAnimatingStaticMeshes").ArrayNum, Piece.GetBoolProperty("bIsInitiallyBuilding"),
                    Piece.GetProperty<float>("HealthToAutoBuild"), Piece.GetProperty<float>("CurBuildProgress"), Health, Names.c_str());
            };
            const bool bPlacementShots = Parts.size() > 1 && Parts[1] == "shots";
            if (bPlacementShots) {
                ShowMaterials("placed now", Placed);
                const auto Aim = AActor(Placed).GetActorLocation() + FVector(0, 0, 150);
                AimCameraAt(Aim);
                for (int Index = 0; Index < 4; ++Index) {
                    UWorld(Engine.GetGameViewportClient()).ExecuteConsoleCommand("shot");
                    std::printf("  placement shot %d: parts=%u/%u\n", Index, Placed.GetProperty<uint8>("CurAnimSubObjectNum"), Placed.GetProperty<uint8>("CurAnimSubObjectTargetNum"));
                    if (!RunGame(300)) { ++TestFailures; return; }
                    AimCameraAt(Aim);
                }
                ShowMaterials("placed building", Placed);
            }
            uint8 LocalCollision = 255;
            Pawn.GetObjectProperty("Mesh").InvokeFunction("GetCollisionEnabled", &LocalCollision, sizeof(LocalCollision));
            std::printf("  placed %s team=%u/%u player team=%u owner=%s owningState=%s instigator=%s local mesh collision=%u\n", Placed.GetName().c_str(), Placed.GetProperty<uint8>("Team", 255),
                Placed.GetProperty<uint8>("TeamIndex", 255), PS.GetProperty<uint8>("TeamIndex", 255), Placed.GetObjectProperty("Owner").GetName().c_str(),
                Placed.GetObjectProperty("OwningPlayerState").GetName().c_str(), Placed.GetObjectProperty("Instigator").GetName().c_str(), LocalCollision);
            if (Placed.GetProperty<uint8>("TeamIndex", 255) != PS.GetProperty<uint8>("TeamIndex", 254)) ++TestFailures;
            if (!Watch("placed", Placed, 7000)) { ++TestFailures; return; }

            // ":shots" saves game screenshots of the edit (Saved/Screenshots), then stops.
            const bool bShots = Parts.size() > 1 && Parts[1] == "shots";
            const auto Viewport = Engine.GetGameViewportClient();
            const auto WallCentre = AActor(Placed).GetActorLocation() + FVector(0, 0, 150);
            if (bShots) {
                AimCameraAt(WallCentre);
                if (!RunGame(400)) { ++TestFailures; return; }
                AimCameraAt(WallCentre);
                UWorld(Viewport).ExecuteConsoleCommand("shot");
                if (!RunGame(400)) { ++TestFailures; return; }
            }
            auto Edited = Edit(Placed, Door);
            if (!Edited) { std::printf("  edit failed\n"); ++TestFailures; return; }
            if (bShots) {
                ShowMaterials("edited now", Edited);
                for (int Index = 0; Index < 3; ++Index) {
                    UWorld(Viewport).ExecuteConsoleCommand("shot");
                    if (!RunGame(300)) { ++TestFailures; return; }
                }
                ShowMaterials("edited later", Edited);
                return;
            }
            // The animated material: the static one means the piece appeared whole at once.
            struct { int32 Element; uint32 Pad = 0; FRemoteAddress Result = 0; } EditedMaterial{};
            Edited.GetObjectProperty("StaticMeshComponent").InvokeFunction("GetMaterial", &EditedMaterial, sizeof(EditedMaterial));
            if (Runtime.MakeHandle(EditedMaterial.Result).GetName().find("_Static") != std::string::npos) {
                std::printf("  the edited piece plays no build animation\n"); ++TestFailures;
            }
            std::printf("  edited into %s replacementType=%u old destroyed=%d old instant=%d\n", Edited.GetName().c_str(),
                Edited.GetProperty<uint8>("BuildingReplacementType"), Placed.GetBoolProperty("bDestroyed"), Placed.GetBoolProperty("bInstantDeath"));
            if (!Watch("edited", Edited, 3000)) { ++TestFailures; return; }
            if (Edited.GetBoolProperty("bDestroyed")) { std::printf("  the edited piece fell down\n"); ++TestFailures; return; }
            // Several edits in a row on the same spot, each on the piece the last one made.
            for (int Round = 0; Round < 3; ++Round) {
                const auto Next = Edit(Edited, Round % 2 == 0 ? Solid : Door);
                std::printf("  edit again %d: %s team=%u\n", Round, Next ? Next.GetName().c_str() : "FAILED", Next.GetProperty<uint8>("TeamIndex", 255));
                if (!Next) { ++TestFailures; return; }
                Edited = Next;
                if (!RunGame(400)) { ++TestFailures; return; }
            }
            if (!Watch("old piece", Placed, 300)) { ++TestFailures; return; }

            const auto Kept = Place(Grounded(500, 700));
            if (!Kept || !Watch("second", Kept, 500)) { ++TestFailures; return; }
            if (!Kill(Kept) || !Watch("broken fresh", Kept, 6000)) ++TestFailures;
            // The defect: a piece edited earlier never played its death on the host.
            if (!Kill(Edited) || !Watch("broken edited", Edited, 6000)) ++TestFailures;
            if (Edited.GetProperty<uint8>("CurBuildingAnimType") != 3 && !Edited.GetBoolProperty("bActorIsBeingDestroyed")) {
                std::printf("  the edited piece did not play its death\n"); ++TestFailures;
            }

            // Another team's piece: the host refuses, with nothing left attached to the player.
            const auto Foreign = Place(Grounded(500, -700));
            if (!Foreign || !Watch("foreign", Foreign, 500)) { ++TestFailures; return; }
            const uint8 Mine = Foreign.GetProperty<uint8>("TeamIndex", 255), Other = Mine == 200 ? 201 : 200;
            Foreign.SetProperty<uint8>("TeamIndex", Other); Foreign.SetProperty<uint8>("Team", Other);
            Begin(Foreign);
            std::printf("  foreign piece: editor=%s tool=%s\n", Foreign.GetObjectProperty("EditingPlayer").GetName().c_str(),
                LiveObject("weapon").GetName().c_str());
            if (Foreign.GetObjectProperty("EditingPlayer")) { std::printf("  another team's piece can be edited\n"); ++TestFailures; End(Foreign); }
            Foreign.SetProperty<uint8>("TeamIndex", Mine); Foreign.SetProperty<uint8>("Team", Mine);
            Begin(Foreign);
            if (Foreign.GetObjectProperty("EditingPlayer") != PS) { std::printf("  the player's own piece was refused\n"); ++TestFailures; }
            End(Foreign);
            if (!Watch("foreign end", Foreign, 200)) ++TestFailures;
            AActor(Foreign).DestroyActor();
            if (Inventory.FindItemByGuid(Held).IsValid()) Inventory.EquipItem(Held);
        } else if (Parts[0] == "replace-health") {
            // The native replacement of a damaged, finished wall, by the piece's team.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const auto World = Engine.GetWorld();
            const auto Solid = Runtime.FindClass("PBWA_W1_Solid_C"), Door = Runtime.FindClass("PBWA_W1_DoorS_C");
            const auto Base = AActor(Pawn).GetActorLocation();
            int Row = 0;
            for (const uint8 Team : {uint8(0), LiveObject("playerstate").GetProperty<uint8>("TeamIndex", 3)}) {
                for (const float Fraction : {0.5f, 1.0f}) {
                    const auto Spot = Base + FVector(500, -400.0f + 400.0f * Row++, 0);
                    const auto Ground = FortAI::Trace(World.GetObject(), Spot + FVector(0, 0, 1000), Spot - FVector(0, 0, 3000));
                    const auto Transform = FTransform::FromLocationAndRotation(Ground.bBlocking ? Ground.Point - FVector(0, 0, 5) : Spot, FRotator());
                    auto Building = World.BeginDeferredSpawnActor(Solid, Transform);
                    if (!Building) { ++TestFailures; return; }
                    Building.SetBoolProperty("bPlayerPlaced", true);
                    World.FinishSpawningActor(Building, Transform);
                    struct { FRemoteAddress Owner; FRemoteAddress Controller; uint8 Animations; uint8 Pad[7]{}; } Init{Building.GetAddress(), PC.GetAddress(), 0};
                    Building.InvokeFunction("InitializeKismetSpawnedBuildingActor", &Init, sizeof(Init));
                    Building.InvokeFunction("CancelAutoBuild");
                    Building.SetProperty<uint8>("Team", Team); Building.SetProperty<uint8>("TeamIndex", Team);
                    float MaxHealth = 0; Building.InvokeFunction("GetMaxHealth", &MaxHealth, sizeof(MaxHealth));
                    float Health = MaxHealth * Fraction;
                    Building.InvokeFunction("ForceBuildingHealth", &Health, sizeof(Health));
                    Building.InvokeFunction("GetHealth", &Health, sizeof(Health));
                    const auto Level = Building.GetProperty<int32>("CurrentBuildingLevel", InvalidIndex);
                    const auto New = Runtime.MakeHandle(Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + GetActiveBuildProfile().EngineOffsets.ReplaceBuildingActor,
                        {Building.GetAddress(), 1, Door.GetAddress(), static_cast<uint32>(Level), 0, 0, PC.GetAddress()}));
                    float After = 0, AfterMax = 0;
                    if (New) { New.InvokeFunction("GetHealth", &After, sizeof(After)); New.InvokeFunction("GetMaxHealth", &AfterMax, sizeof(AfterMax)); }
                    std::printf("  team %u: wall %.0f/%.0f -> door %.0f/%.0f autobuild=%.0f type=%u\n", Team, Health, MaxHealth, After, AfterMax,
                        New ? New.GetProperty<float>("HealthToAutoBuild") : -1.0f, New ? New.GetProperty<uint8>("BuildingReplacementType") : 255);
                }
            }
        } else if (Parts[0] == "test-sniper-pawn") {
            // Real shots of the local player at the nearest player bot, both on a private floor high
            // above the map: an assault rifle as the hitscan baseline, then scoped sniper shots until
            // one hits. Prints each projectile's flags, path, closest pass and the bot's vitals.
            // test-sniper-pawn[:<WID>[:<cm>]]. See MacProjectileHits.h.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const auto World = Engine.GetWorld();
            FObjectHandle Target;
            const auto Origin = AActor(Pawn).GetActorLocation();
            for (const auto& Controller : World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController")))
                if (const auto Candidate = Controller.GetObjectProperty("Pawn"); Candidate && Controller.GetName().find("Phoebe") != std::string::npos &&
                    AFortPlayerPawnAthena(Candidate).GetHealth() > 0 &&
                    (!Target || (AActor(Candidate).GetActorLocation() - Origin).SizeSquared() < (AActor(Target).GetActorLocation() - Origin).SizeSquared())) Target = Candidate;
            if (!Pawn || !Target || AFortPlayerPawnAthena(Pawn).GetHealth() <= 0) { std::printf("  needs a living pawn and a player bot\n"); ++TestFailures; return; }
            const std::string SniperName = Parts.size() > 1 ? Parts[1] : "WID_Sniper_BoltAction_Scope_Athena_R_Ore_T03";
            const float Range = Parts.size() > 2 ? std::stof(Parts[2]) : 1500.0f;
            const bool Damageable = Pawn.GetBoolProperty("bCanBeDamaged");
            const auto Position = AActor(Pawn).GetActorLocation(), TargetPosition = AActor(Target).GetActorLocation();
            const auto OriginalItem = Pawn.GetObjectProperty("CurrentWeapon").GetProperty<FGuid>("ItemEntryGuid");
            std::vector<FGuid> Added;
            struct FRestore { std::vector<std::function<void()>> Work; ~FRestore() { for (auto It = Work.rbegin(); It != Work.rend(); ++It) (*It)(); } } Restore;
            Restore.Work.push_back([=, &Added]() {
                uint8 Mode = 0; Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
                for (const auto& Guid : Added) Inventory.RemoveItem(Guid);
                // Hand back the item held before (else the pickaxe), so test-sniper and others can run next.
                FGuid Back = Inventory.FindItemByGuid(OriginalItem).IsValid() ? OriginalItem : FGuid{};
                for (const auto& Item : Inventory.GetItems())
                    if (!Back.IsValid() && Item.ItemDefinition && Item.ItemDefinition.IsA("FortWeaponMeleeItemDefinition")) Back = Item.ItemGuid;
                if (Back.IsValid()) Inventory.EquipItem(Back);
                AActor(Pawn).TeleportTo(Position, {}); AActor(Target).TeleportTo(TargetPosition, {});
                Pawn.SetBoolProperty("bCanBeDamaged", Damageable);
            });
            auto FloorTransform = FTransform::FromLocation(Position + FVector(0, 0, 6000));
            FloorTransform.Scale3D = {8, 8, 1};
            const auto Floor = World.BeginDeferredSpawnActor(Runtime.FindClass("PBWA_W1_Floor_C"), FloorTransform);
            if (!Floor) { ++TestFailures; return; }
            const auto FloorWeak = Runtime.ReadWeakObjectReference(Floor);
            Restore.Work.push_back([=]() { if (const auto Live = Runtime.ResolveWeakObjectReference(FloorWeak)) AActor(Live).DestroyActor(); });
            Floor.SetBoolProperty("bForciblyStructurallySupported", true); Floor.SetBoolProperty("bRegisterWithStructuralGrid", false);
            if (!World.FinishSpawningActor(Floor, FloorTransform)) { ++TestFailures; return; }
            struct FInitialize { FRemoteAddress Owner, Controller; uint8 Animations = 0; uint8 Pad[7]{}; } FloorInit{Floor.GetAddress(), 0};
            Floor.SetBoolProperty("bPlayerPlaced", true); Floor.InvokeFunction("InitializeKismetSpawnedBuildingActor", &FloorInit, sizeof(FloorInit));
            Floor.SetBoolProperty("bCanBeDamaged", false);
            const auto Middle = FloorTransform.Translation + FVector(256 * 8 / 2.0f, 256 * 8 / 2.0f, 0);
            const auto Surface = FortAI::Trace(Pawn, Middle + FVector(0, 0, 200), Middle - FVector(0, 0, 200));
            if (!Surface.bValid || !Surface.bBlocking || Surface.Actor != Floor) { std::printf("  floor has no collision\n"); ++TestFailures; return; }
            Pawn.SetBoolProperty("bCanBeDamaged", false);
            AFortPlayerPawnAthena(Target).SetCanBeDamaged(true);
            const auto Place = [&]() {
                AActor(Pawn).TeleportTo(Surface.Point + FVector(-Range / 2, 0, 100), {});
                AActor(Target).TeleportTo(Surface.Point + FVector(Range / 2, 0, 100), FRotator(0, 180, 0));
                AFortPlayerPawnAthena(Pawn).SetMovementMode(EMovementMode::Walking, 0);
                Pawn.GetObjectProperty("CharacterMovement").InvokeFunction("StopMovementImmediately");
                Target.GetObjectProperty("CharacterMovement").InvokeFunction("StopMovementImmediately");
                // The bot's brain keeps walking it away: hold it still for the shot.
                AFortPlayerPawnAthena(Target).SetMovementMode(EMovementMode::None, 0);
            };
            Restore.Work.push_back([=]() { AFortPlayerPawnAthena(Target).SetMovementMode(EMovementMode::Walking, 0); });
            const auto Vitals = [&]() { return AFortPlayerPawnAthena(Target).GetHealth() + AFortPlayerPawnAthena(Target).GetShield(); };
            float PassHorizontal = -1, PassVertical = 0; // the last projectile's closest pass to the bot
            // Aiming goes through the weapon's own AFortWeaponRanged::SetTargeting (0x3f00f00) and the pawn's
            // replicated flag, as in scope-ads: the scoped spread then leaves no shot beside the capsule.
            const auto Aim = [&](bool bAim) {
                const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
                if (!Weapon || !Weapon.IsA("FortWeaponRanged")) return;
                Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x3f00f00, {Weapon.GetAddress(), bAim ? 1ull : 0ull});
                Pawn.SetBoolProperty("bIsTargeting", bAim);
                Pawn.InvokeFunction("OnRep_IsTargeting");
            };
            Restore.Work.push_back([=]() { Aim(false); });
            const auto Shoot = [&](const std::string& Name, uint64 Hold, bool bAim) {
                PassHorizontal = -1;
                const auto Definition = Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/" + Name + "." + Name);
                const int32 Clip = FFortLoot::GetClipSize(Definition);
                if (!Definition || Clip <= 0) { std::printf("  %s unavailable\n", Name.c_str()); return -1.0f; }
                auto Item = Inventory.FindItemByDefinition(Definition);
                if (!Item.IsValid()) { Inventory.AddItem(Definition, 1, Clip); Item = Inventory.FindItemByDefinition(Definition); if (Item.IsValid()) Added.push_back(Item.ItemGuid); }
                if (!Item.IsValid() || !Inventory.SetItemLoadedAmmo(Item.ItemGuid, Clip) || !Inventory.EquipItem(Item.ItemGuid)) { std::printf("  cannot equip %s\n", Name.c_str()); return -1.0f; }
                Place();
                if (!RunGame(1800)) return -1.0f;
                Place();
                // A repeat shot: the equipped weapon keeps its own (spent) magazine.
                if (const auto Equipped = Pawn.GetObjectProperty("CurrentWeapon"); Equipped && Equipped.GetProperty<int32>("AmmoCount", -1) == 0)
                    Equipped.SetProperty<int32>("AmmoCount", Clip);
                AFortPlayerPawnAthena(Target).SetHealth(100); AFortPlayerPawnAthena(Target).SetShield(100);
                const auto Chest = AActor(Target).GetActorLocation() + FVector(0, 0, 20);
                AimCameraAt(Chest);
                if (bAim) Aim(true);
                if (!RunGame(bAim ? 800 : 250)) return -1.0f;
                AimCameraAt(AActor(Target).GetActorLocation() + FVector(0, 0, 20));
                const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
                const auto Seen = CrosshairActor(true);
                const int32 AmmoBefore = Weapon.GetProperty<int32>("AmmoCount", -1);
                const float Before = Vitals();
                std::printf("  %s (%s): from %.0f m, crosshair %s, target mesh collision ", Name.c_str(), Weapon.GetName().c_str(),
                    (AActor(Target).GetActorLocation() - AActor(Pawn).GetActorLocation()).Size() / 100.0f, Seen ? Seen.GetName().c_str() : "nothing");
                uint8 Collision = 255; Target.GetObjectProperty("Mesh").InvokeFunction("GetCollisionEnabled", &Collision, sizeof(Collision));
                std::printf("%u\n", Collision);
                FVector Camera; PC.GetObjectProperty("PlayerCameraManager").InvokeFunction("GetCameraLocation", &Camera, sizeof(Camera));
                const auto Control = PC.GetProperty<FRotator>("ControlRotation");
                const auto Me = AActor(Pawn).GetActorLocation(), Bot = AActor(Target).GetActorLocation();
                std::printf("    player %.0f,%.0f,%.0f camera %.0f,%.0f,%.0f aim pitch %.1f yaw %.1f; bot %.0f,%.0f,%.0f moving %d\n",
                    Me.X, Me.Y, Me.Z, Camera.X, Camera.Y, Camera.Z, Control.Pitch, Control.Yaw, Bot.X, Bot.Y, Bot.Z,
                    Target.GetObjectProperty("CharacterMovement").GetProperty<uint8>("MovementMode"));
                // Every projectile the shot spawns, then its path until it is gone.
                const auto ProjectileClass = Runtime.FindClass("FortProjectileBase");
                std::set<FRemoteAddress> Existing;
                for (const auto& Actor : World.GetAllActorsOfClass(ProjectileClass)) Existing.insert(Actor.GetAddress());
                uint8 Mode = 0;
                Pawn.InvokeFunction("PawnStartFire", &Mode, sizeof(Mode));
                bool Ran = RunGame(Hold);
                Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
                // Collision of each component the shot can meet: enabled, object channel, profile, then the
                // response to channels 0-31 (. ignore, o overlap, B block).
                const auto ShowCollision = [&](const char* Label, const FObjectHandle& Component) {
                    if (!Component) return;
                    uint8 Enabled = 255, Object = 255; FName Profile{};
                    Component.InvokeFunction("GetCollisionEnabled", &Enabled, sizeof(Enabled));
                    Component.InvokeFunction("GetCollisionObjectType", &Object, sizeof(Object));
                    Component.InvokeFunction("GetCollisionProfileName", &Profile, sizeof(Profile));
                    std::string Responses;
                    for (uint8 Channel = 0; Channel < 32; ++Channel) {
                        struct { uint8 Channel; uint8 Response; } Call{Channel, 255};
                        Component.InvokeFunction("GetCollisionResponseToChannel", &Call, sizeof(Call));
                        Responses += Call.Response == 0 ? '.' : Call.Response == 1 ? 'o' : Call.Response == 2 ? 'B' : '?';
                    }
                    std::printf("    %s %s: enabled=%u object=%u profile=%s overlaps=%d responses %s\n", Label, Component.GetClass().GetName().c_str(),
                        Enabled, Object, Runtime.GetNameString(Profile).c_str(), Component.GetBoolProperty("bGenerateOverlapEvents"), Responses.c_str());
                };
                if (Ran) {
                    ShowCollision("bot capsule", Target.GetObjectProperty("CapsuleComponent"));
                    ShowCollision("bot mesh", Target.GetObjectProperty("Mesh"));
                    for (const auto& Actor : World.GetAllActorsOfClass(ProjectileClass))
                        if (!Existing.count(Actor.GetAddress())) ShowCollision("shot capsule", Actor.GetObjectProperty("CapsuleComponent"));
                }
                std::vector<FVector> Path{Camera};
                for (int Sample = 0; Ran && Sample < 8; ++Sample) {
                    for (const auto& Actor : World.GetAllActorsOfClass(ProjectileClass)) {
                        if (Existing.count(Actor.GetAddress())) continue;
                        const auto Where = AActor(Actor).GetActorLocation();
                        Path.push_back(Where);
                        const auto Movement = Actor.GetObjectProperty("ProjectileMovement");
                        // Hit flags byte (FortProjectileAthena +0x904): 0x01 local shooter's hits, 0x20 bProcessLocalHits.
                        std::printf("    t+%d: %s role=%u flags=0x%02x predicted=%d at %.0f,%.0f,%.0f velocity %.0f destroying=%d hidden=%d moveTick=%d\n", Sample * 60, Actor.GetName().c_str(),
                            Actor.GetProperty<uint8>("Role"), Actor.IsA("FortProjectileAthena") ? Actor.GetProperty<uint8>("bProcessLocalHits") : 0,
                            Actor.GetBoolProperty("bIsPredictedProjectile"), Where.X, Where.Y, Where.Z,
                            Movement ? Movement.GetProperty<FVector>("Velocity").Size() : -1.0f, Actor.GetBoolProperty("bActorIsBeingDestroyed"),
                            Actor.GetBoolProperty("bHidden"), Movement ? Movement.GetBoolProperty("bAutoActivate") : -1);
                    }
                    Ran = RunGame(60);
                }
                // Closest pass of the sampled path to the bot's capsule centre: a hip-fire miss shows here.
                if (Path.size() > 1) {
                    float Best = 1e30f; FVector Nearest{};
                    for (size_t Index = 1; Index < Path.size(); ++Index) {
                        const FVector Segment = Path[Index] - Path[Index - 1];
                        const float Length = Segment.SizeSquared();
                        const FVector Offset = Bot - Path[Index - 1];
                        const float Dot = Offset.X * Segment.X + Offset.Y * Segment.Y + Offset.Z * Segment.Z;
                        const float Along = Length > 0 ? std::clamp(Dot / Length, 0.0f, 1.0f) : 0.0f;
                        const FVector Point = Path[Index - 1] + Segment * Along;
                        if ((Point - Bot).Size() < Best) { Best = (Point - Bot).Size(); Nearest = Point; }
                    }
                    PassHorizontal = FVector::Distance2D(Nearest, Bot); PassVertical = Nearest.Z - Bot.Z;
                    std::printf("    closest pass %.0f cm from the bot (horizontal %.0f, vertical %+.0f)\n", Best, PassHorizontal, PassVertical);
                }
                if (bAim) Aim(false);
                if (!Ran || !RunGame(500)) return -1.0f;
                const float After = Vitals();
                const auto BotAfter = AActor(Target).GetActorLocation();
                std::printf("    bot after %.0f,%.0f,%.0f\n", BotAfter.X, BotAfter.Y, BotAfter.Z);
                std::printf("    ammo %d -> %d, bot %s vitals %.0f -> %.0f\n", AmmoBefore, Weapon.GetProperty<int32>("AmmoCount", -1),
                    Target.GetName().c_str(), Before, After);
                return Before - After;
            };
            const float Rifle = Shoot("WID_Assault_AutoHigh_Athena_VR_Ore_T03", 600, false);
            // Scoped shots, as a player snipes. Shoot until one hits, and fail on any shot through the
            // capsule (90 cm half height) that did nothing.
            int Hits = 0, Through = 0, ThroughUnhurt = 0;
            for (int Attempt = 0; Attempt < 5 && !Hits; ++Attempt) {
                const float Sniper = Shoot(SniperName, 150, true);
                if (Sniper < 0) break;
                // The sampled path is coarse: scoped hits measure about 44 cm.
                const bool bThrough = PassHorizontal >= 0 && PassHorizontal <= 50 && std::fabs(PassVertical) <= 80;
                Hits += Sniper > 0; Through += bThrough; ThroughUnhurt += bThrough && Sniper <= 0;
            }
            const bool bPass = Rifle > 0 && Hits > 0 && !ThroughUnhurt;
            std::printf("  rifle damage %.0f, sniper hits %d (%d shots through the capsule, %d without damage): %s\n", Rifle, Hits, Through,
                ThroughUnhurt, bPass ? "PASS" : "FAIL");
            if (!bPass) ++TestFailures;
        } else if (Parts[0] == "test-gun-hits") {
            // Real shots of the local player at the nearest bot, whose fresh pawn has
            // the same authority mesh as a guest's: none land without query collision.
            const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            // test-gun-hits:<WID> gives that weapon first, loaded, e.g. a projectile sniper.
            if (Parts.size() > 1) {
                const auto Definition = Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/" + Parts[1] + "." + Parts[1]);
                const int32 Clip = FFortLoot::GetClipSize(Definition);
                if (!Definition || Clip <= 0) { std::printf("  %s unavailable\n", Parts[1].c_str()); ++TestFailures; return; }
                if (!Inventory.FindItemByDefinition(Definition).IsValid()) Inventory.AddItem(Definition, 1, Clip);
            }
            const auto Gun = Parts.size() > 1
                ? Inventory.FindItemByDefinition(Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/" + Parts[1] + "." + Parts[1]))
                : Inventory.FindFirstItemOfClass("FortWeaponRangedItemDefinition");
            if (Gun.IsValid()) Inventory.SetItemLoadedAmmo(Gun.ItemGuid, std::max(FFortLoot::GetClipSize(Gun.ItemDefinition), 1));
            FObjectHandle Target;
            const auto Origin = AActor(Pawn).GetActorLocation();
            // With a weapon given, only a player bot: guards and bosses ignore damage until alerted.
            for (const auto& Controller : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController")))
                if (const auto Candidate = Controller.GetObjectProperty("Pawn"); Candidate && (Parts.size() < 2 || Controller.GetName().find("Phoebe") != std::string::npos) &&
                    (!Target || (AActor(Candidate).GetActorLocation() - Origin).SizeSquared() < (AActor(Target).GetActorLocation() - Origin).SizeSquared())) Target = Candidate;
            if (!Pawn || !Gun.IsValid() || !Target) { std::printf("  needs a pawn, a gun and a bot\n"); ++TestFailures; return; }
            Inventory.EquipItem(Gun.ItemGuid);
            AFortPlayerPawnAthena(Target).SetCanBeDamaged(true);
            AFortPlayerPawnAthena(Pawn).SetHealth(100); AFortPlayerPawnAthena(Pawn).SetShield(100);
            if (!RunGame(1500)) { ++TestFailures; return; }
            // The island is rarely flat: a spot from which the terrain hides nothing.
            bool bClear = false;
            for (int Turn = 0; Turn < 8 && !bClear; ++Turn) {
                FRotator Around = AActor(Target).GetActorRotation();
                Around.Yaw += Turn * 45.0f;
                const float Range = Parts.size() > 2 ? std::stof(Parts[2]) : 500.0f;
                AActor(Pawn).TeleportTo(AActor(Target).GetActorLocation() + RotateVector(Around, FVector(Range, 0, 100)), {});
                if (!RunGame(500)) { ++TestFailures; return; }
                AimCameraAt(AActor(Target).GetActorLocation() + FVector(0, 0, 20));
                if (!RunGame(150)) { ++TestFailures; return; }
                AimCameraAt(AActor(Target).GetActorLocation() + FVector(0, 0, 20));
                const auto Hit = CrosshairActor(true);
                std::printf("  spot %d: first hit %s\n", Turn, Hit ? Hit.GetName().c_str() : "nothing");
                bClear = !Hit || Hit == Target;
            }
            if (!bClear) { std::printf("  no clear line of fire\n"); ++TestFailures; return; }
            const auto Vitals = [&]() { return AFortPlayerPawnAthena(Target).GetHealth() + AFortPlayerPawnAthena(Target).GetShield(); };
            const auto Shoot = [&](uint8 Collision) {
                Target.GetObjectProperty("Mesh").InvokeFunction("SetCollisionEnabled", &Collision, sizeof(Collision));
                const auto Aim = AActor(Target).GetActorLocation() + FVector(0, 0, 20);
                AimCameraAt(Aim);
                if (!RunGame(200)) { ++TestFailures; return 0.0f; }
                AimCameraAt(Aim);
                const auto Before = Vitals();
                const auto Weapon = LiveObject("weapon");
                const int32 AmmoBefore = Weapon.GetProperty<int32>("AmmoCount", -1);
                std::printf("  aim from %.0f m, target team=%u state team=%u invulnerable=%d damageable=%d\n", (AActor(Target).GetActorLocation() - AActor(Pawn).GetActorLocation()).Size() / 100.0f,
                    Target.GetProperty<uint8>("Team", 255), Target.GetObjectProperty("PlayerState").GetProperty<uint8>("TeamIndex", 255),
                    Target.GetBoolProperty("bIsInvulnerable"), Target.GetBoolProperty("bCanBeDamaged"));
                uint8 Mode = 0;
                Pawn.InvokeFunction("PawnStartFire", &Mode, sizeof(Mode));
                if (!RunGame(1500)) ++TestFailures;
                Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
                if (!RunGame(300)) ++TestFailures;
                std::printf("  %s collision=%u weapon=%s ammo %d -> %d vitals %.0f -> %.0f\n", Target.GetName().c_str(), Collision,
                    Weapon.GetName().c_str(), AmmoBefore, Weapon.GetProperty<int32>("AmmoCount", -1), Before, Vitals());
                return Before - Vitals();
            };
            // A single-round sniper is still reloading after a first shot: fire it once, as the match does.
            const float Without = Parts.size() > 1 ? 0.0f : Shoot(0), With = Shoot(1);
            if (Without > 0 || With <= 0) ++TestFailures;
        } else if (Parts[0] == "weapon-trace") {
            // Traces the weapon channel through the nearest AI pawns' chests. With
            // ":fix", repeats it after enabling query collision on their meshes;
            // ":clear" empties it first, as on a guest's pawn on the host.
            const auto Local = LiveObject("pawn");
            const auto Origin = Local ? AActor(Local).GetActorLocation() : FVector{};
            const auto Profile = Runtime.FindObject("/Script/Engine.Default__CollisionProfile");
            const auto Setup = Runtime.FindObject("/Script/Engine.CustomChannelSetup");
            const auto Channels = Profile.GetArrayProperty("DefaultChannelResponses");
            const auto ChannelField = Runtime.FindPropertyInStruct(Setup.GetAddress(), "Channel");
            const auto NameField = Runtime.FindPropertyInStruct(Setup.GetAddress(), "Name");
            const auto TraceField = Runtime.FindPropertyInStruct(Setup.GetAddress(), "bTraceType");
            const int32 SetupSize = Runtime.GetMemory().Read<int32>(Setup.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
            std::map<int, std::pair<std::string, bool>> Custom;
            for (int32 Index = 0; Index < std::min(Channels.ArrayNum, 32); ++Index) {
                const auto Entry = Channels.Data + Index * SetupSize;
                Custom[Runtime.GetMemory().Read<uint8>(Entry + ChannelField.Offset)] = {
                    Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Entry + NameField.Offset)), Runtime.GetMemory().Read<uint8>(Entry + TraceField.Offset) != 0};
            }
            // ETraceTypeQuery follows the trace channels in enum order: Visibility,
            // Camera, then the project's trace channels.
            int WeaponQuery = -1, Query = 2;
            for (const auto& [Channel, Entry] : Custom)
                if (Channel > 4 && Entry.second) { if (Entry.first == "FCC_Trace_Weapon") WeaponQuery = Query; ++Query; }
            std::printf("  weapon trace query=%d\n", WeaponQuery);
            const auto Library = Runtime.GetClassDefaultObject("KismetSystemLibrary");
            const auto Function = Library.FindFunction("LineTraceSingle");
            const auto HitType = Runtime.FindObject("/Script/Engine.HitResult");
            const auto TraceAt = [&](const FVector& Start, const FVector& End) {
                auto Parameters = FortAssets::MakeParameters(Runtime, Function);
                const auto Put = [&](std::string_view Name, const auto& Value) {
                    const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
                    std::memcpy(Parameters.data() + Field.Offset, &Value, sizeof(Value));
                };
                Put("WorldContextObject", Engine.GetWorld().GetGameState().GetAddress()); Put("Start", Start); Put("End", End);
                Put("TraceChannel", static_cast<uint8>(WeaponQuery)); Put("bTraceComplex", uint8(0)); Put("bIgnoreSelf", uint8(0));
                Library.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
                const auto Out = Runtime.FindPropertyInStruct(Function.GetAddress(), "OutHit");
                const auto Read = [&](std::string_view Name) {
                    FWeakObjectPtrView Value;
                    std::memcpy(&Value, Parameters.data() + Out.Offset + Runtime.FindPropertyInStruct(HitType.GetAddress(), Name).Offset, sizeof(Value));
                    return Runtime.ResolveWeakObjectReference(Value);
                };
                const auto Return = Runtime.FindPropertyInStruct(Function.GetAddress(), "ReturnValue");
                return Parameters[Return.Offset] ? Read("Actor").GetName() + "/" + Read("Component").GetName() : std::string("no hit");
            };
            std::vector<FObjectHandle> Pawns;
            for (const auto& Controller : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController")))
                if (const auto Pawn = Controller.GetObjectProperty("Pawn")) Pawns.push_back(Pawn);
            std::sort(Pawns.begin(), Pawns.end(), [&](const FObjectHandle& A, const FObjectHandle& B) {
                return FVector::Distance2D(Origin, AActor(A).GetActorLocation()) < FVector::Distance2D(Origin, AActor(B).GetActorLocation()); });
            for (size_t Index = 0; Index < std::min<size_t>(Pawns.size(), 3); ++Index) {
                const auto& Pawn = Pawns[Index];
                const auto Chest = AActor(Pawn).GetActorLocation() + FVector(0, 0, 30);
                const auto Start = Chest + FVector(150, 0, 0), End = Chest - FVector(150, 0, 0);
                if (Parts.size() > 1 && Parts[1] == "clear") {
                    const uint8 NoCollision = 0;
                    Pawn.GetObjectProperty("Mesh").InvokeFunction("SetCollisionEnabled", const_cast<uint8*>(&NoCollision), sizeof(NoCollision));
                }
                uint8 Collision = 255;
                Pawn.GetObjectProperty("Mesh").InvokeFunction("GetCollisionEnabled", &Collision, sizeof(Collision));
                std::printf("  %s: collision=%u vitals=%.0f %s\n", Pawn.GetName().c_str(), Collision,
                    AFortPlayerPawnAthena(Pawn).GetHealth() + AFortPlayerPawnAthena(Pawn).GetShield(), TraceAt(Start, End).c_str());
                if (Parts.size() > 1 && Parts[1] == "fix") {
                    const uint8 QueryOnly = 1;
                    Pawn.GetObjectProperty("Mesh").InvokeFunction("SetCollisionEnabled", const_cast<uint8*>(&QueryOnly), sizeof(QueryOnly));
                    std::printf("    query collision: %s\n", TraceAt(Start, End).c_str());
                }
            }
        } else if (Parts[0] == "bot-visuals") {
            // Read-only: each pawn's character part meshes and the player state
            // data that dresses them, nearest pawns first.
            const auto Local = LiveObject("pawn");
            auto Pawns = Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortPlayerPawn"));
            const auto Origin = Local ? AActor(Local).GetActorLocation() : FVector{};
            std::sort(Pawns.begin(), Pawns.end(), [&](const FObjectHandle& A, const FObjectHandle& B) {
                return FVector::Distance2D(Origin, AActor(A).GetActorLocation()) < FVector::Distance2D(Origin, AActor(B).GetActorLocation()); });
            const size_t Limit = Parts.size() > 1 ? std::stoul(Parts[1]) : 6;
            const bool ShowMontages = Parts.size() > 2 && Parts[2] == "montages";
            const auto ShowComponent = [ShowMontages](const char* Label, const FObjectHandle& Mesh) {
                if (!Mesh) { std::printf("    %s none\n", Label); return; }
                bool Visible = false;
                Mesh.InvokeFunction("IsVisible", &Visible, sizeof(Visible));
                const auto Asset = Mesh.GetObjectProperty("SkeletalMesh");
                std::printf("    %s %s mesh=%s visible=%d bVisible=%d hidden=%d master=%s\n", Label, Mesh.GetName().c_str(),
                    Asset ? Asset.GetName().c_str() : "null", Visible, Mesh.GetBoolProperty("bVisible"),
                    Mesh.GetBoolProperty("bHiddenInGame"), Mesh.GetObjectProperty("MasterPoseComponent").GetName().c_str());
                const auto Anim = Mesh.GetObjectProperty("AnimScriptInstance");
                std::printf("      anim=%s class=%s mode=%u tickOption=%u pause=%d uro=%d\n", Anim ? Anim.GetClass().GetName().c_str() : "null",
                    Mesh.GetObjectProperty("AnimClass").GetName().c_str(), Mesh.GetProperty<uint8>("AnimationMode"),
                    Mesh.GetProperty<uint8>("VisibilityBasedAnimTickOption"), Mesh.GetBoolProperty("bPauseAnims"),
                    Mesh.GetBoolProperty("bEnableUpdateRateOptimizations"));
                if (ShowMontages && Anim) {
                    FRemoteAddress Active = 0;
                    if (Anim.InvokeFunction("GetCurrentActiveMontage", &Active, sizeof(Active)) && Active) {
                        struct { FRemoteAddress Montage; float Position; uint32 Padding; } Params{Active, 0, 0};
                        if (Anim.InvokeFunction("Montage_GetPosition", &Params, sizeof(Params)))
                            std::printf("      %s montage=%s position=%.3f\n", Label,
                                Runtime.MakeHandle(Active).GetName().c_str(), Params.Position);
                    }
                }
                std::printf("      noSkeleton=%d autonomousOnly=%d autonomousPose=%d componentTick=%d\n", Mesh.GetBoolProperty("bNoSkeletonUpdate"),
                    Mesh.GetBoolProperty("bOnlyAllowAutonomousTickPose"), Mesh.GetBoolProperty("bIsAutonomousTickPose"), Mesh.GetBoolProperty("bComponentTickEnabled"));
            };
            for (size_t Index = 0; Index < std::min(Limit, Pawns.size()); ++Index) {
                const auto& Pawn = Pawns[Index];
                const auto Controller = Pawn.GetObjectProperty("Controller");
                std::printf("  %s controller=%s distance=%.0f hidden=%d\n", Pawn.GetFullName().c_str(), Controller.GetName().c_str(),
                    FVector::Distance2D(Origin, AActor(Pawn).GetActorLocation()), Pawn.GetBoolProperty("bHidden"));
                const auto Movement = Pawn.GetObjectProperty("CharacterMovement");
                const auto Velocity = Movement.GetProperty<FVector>("Velocity");
                std::printf("    weapon=%s mode=%u speed=%.0f braking=%.0f\n", Pawn.GetObjectProperty("CurrentWeapon").GetObjectProperty("WeaponData").GetName().c_str(),
                    Movement.GetProperty<uint8>("MovementMode"), Velocity.Size2D(), Movement.GetProperty<float>("BrakingDecelerationWalking"));
                ShowComponent("Mesh", Pawn.GetObjectProperty("Mesh"));
                if (const auto Anim = Pawn.GetObjectProperty("Mesh").GetObjectProperty("AnimScriptInstance"))
                    DumpMembers(Anim.GetClass().GetAddress(), {"Speed", "IsMoving", "Accel", "IsFalling", "Skydiv", "Parachute", "IsJumping"}, Anim.GetAddress());
                const auto Components = Pawn.FindProperty("CharacterPartSkeletalMeshComponents");
                for (int32 Part = 0; Components.IsValid() && Part < std::min(Components.ArrayDim, 16); ++Part) {
                    const auto Address = Runtime.GetMemory().ReadPointer(Pawn.GetAddress() + Components.Offset + Part * Components.ElementSize);
                    const auto Label = "Part" + std::to_string(Part);
                    ShowComponent(Label.c_str(), Runtime.MakeHandle(Address));
                }
                const auto State = Controller.GetObjectProperty("PlayerState");
                if (State) DumpMembers(State.GetClass().GetAddress(), {"CharacterData", "HeroType"}, State.GetAddress());
                DumpMembers(Pawn.GetClass().GetAddress(), {"CosmeticLoadout"}, Pawn.GetAddress());
            }
        } else if (Parts[0] == "building-effects-state") {
            const bool Fixed = Parts.size() > 1 && Parts[1] == "fixed";
            FFortBuildingEffects Effects;
            struct FCleanup { FFortBuildingEffects& Effects; ~FCleanup() { Effects.Shutdown(); } } Cleanup{Effects};
            Effects.Initialize(Engine);
            if (Fixed) Effects.RefreshHooks();
            const auto World = Engine.GetWorld();
            const auto PC = LiveObject("pc");
            const auto Class = Runtime.FindClass("PBWA_W1_Solid_C");
            const auto Transform = FTransform::FromLocation(AActor(LiveObject("pawn")).GetActorLocation() + FVector(300, 0, 0));
            auto Building = FObjectHandle();
            if (Parts.size() > 1 && (Parts[1] == "rpc" || Fixed)) {
                const auto Before = World.GetAllActorsOfClass(Class);
                const auto Function = PC.FindFunction("ServerCreateBuildingActor");
                auto Buffer = FortAssets::MakeParameters(Runtime, Function);
                const auto Data = Runtime.FindPropertyInStruct(Function.GetAddress(), "CreateBuildingData");
                const auto Type = Runtime.FindObject("/Script/FortniteGame.CreateBuildingActorData");
                const auto Classes = World.GetGameState().GetArrayProperty("AllPlayerBuildableClasses");
                uint32 Handle = 0;
                for (; Handle < static_cast<uint32>(Classes.ArrayNum); ++Handle)
                    if (Runtime.GetMemory().ReadPointer(Classes.Data + Handle * 8) == Class.GetAddress()) break;
                const auto Put = [&](const char* Name, const auto& Value) {
                    const auto Field = Runtime.FindPropertyInStruct(Type.GetAddress(), Name);
                    if (Data.IsValid() && Field.IsValid()) std::memcpy(Buffer.data() + Data.Offset + Field.Offset, &Value, sizeof(Value));
                };
                Put("BuildingClassHandle", Handle); Put("BuildLoc", Transform.Translation); Put("BuildRot", FRotator());
                const bool Free = PC.GetBoolProperty("bBuildFree"); PC.SetBoolProperty("bBuildFree", true);
                PC.InvokeFunctionHandle(Function, Buffer.data(), Buffer.size()); PC.SetBoolProperty("bBuildFree", Free);
                for (const auto& Actor : World.GetAllActorsOfClass(Class))
                    if (std::find(Before.begin(), Before.end(), Actor) == Before.end()) { Building = Actor; break; }
            } else {
                Building = World.BeginDeferredSpawnActor(Class, Transform);
                if (Building) {
                    Building.SetBoolProperty("bPlayerPlaced", true);
                    World.FinishSpawningActor(Building, Transform);
                    struct { FRemoteAddress Owner; FRemoteAddress Controller; uint8 Animations; uint8 Pad[7]{}; } Init{Building.GetAddress(), PC.GetAddress(), 1};
                    Building.InvokeFunction("InitializeKismetSpawnedBuildingActor", &Init, sizeof(Init));
                }
            }
            if (!Building) { ++TestFailures; return; }
            DumpMembers(Building.GetClass().GetAddress(), {"anim", "health", "destroy", "buildprogress", "initially"}, Building.GetAddress());
            std::printf("  init RVA=0x%llx\n", Building.GetVirtualFunction(267) - Runtime.GetImage().GetBaseAddress());
            uint8 CanAnimate = 0; Building.InvokeFunction("CanDoBuildingAnimations", &CanAnimate, sizeof(CanAnimate));
            float Health = 0; Building.InvokeFunction("GetHealth", &Health, sizeof(Health));
            std::printf("  canAnimate=%d health=%.1f requested=%d active=%d\n", CanAnimate, Health,
                Building.GetProperty<uint8>("BuildingAnimation"), Building.GetProperty<uint8>("CurBuildingAnimType"));
            const auto InitialHealth = Health;
            if (Fixed && (!CanAnimate || Building.GetProperty<uint8>("CurBuildingAnimType") != 4 || Building.GetBoolProperty("bHidden"))) ++TestFailures;
            auto& Bridge = Runtime.GetBridge();
            Bridge.EndGameThreadHold();
            FPlatformMisc::SleepMilliseconds(6000);
            if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
            Building.InvokeFunction("GetHealth", &Health, sizeof(Health));
            std::printf("  built health=%.1f requested=%d active=%d\n", Health,
                Building.GetProperty<uint8>("BuildingAnimation"), Building.GetProperty<uint8>("CurBuildingAnimType"));
            if (Fixed && Health <= InitialHealth) ++TestFailures;
            uint8 TickEnabled = 0; Building.InvokeFunction("IsActorTickEnabled", &TickEnabled, sizeof(TickEnabled));
            std::printf("  serverOnly=%d managed=%d shouldTick=%d tick=%d progress=%.1f\n", Building.GetBoolProperty("bIsDedicatedServer"),
                Building.GetBoolProperty("bUseTickManager"), Building.GetBoolProperty("bShouldTick"), TickEnabled, Building.GetProperty<float>("CurBuildProgress"));
            const auto Death = Building.GetVirtualFunction(277);
            std::printf("  death RVA=0x%llx actor=%s\n", Death - Runtime.GetImage().GetBaseAddress(), Building.GetFullName().c_str());
            if (!Fixed && Death != Runtime.GetImage().GetBaseAddress() + 0x2d3f890) { ++TestFailures; return; }
            FX64Emitter Code;
            Code.EmitU8(0xb8); Code.EmitU32(0x447a0000); // mov eax, float(1000)
            Code.EmitBytes({0x66, 0x0f, 0x6e, 0xc0}); // movd xmm0, eax
            Code.MoveRegisterImmediate(EX64Register::R11, Death);
            Code.EmitBytes({0x41, 0xff, 0xe3}); // jmp r11, preserving the caller's stack arguments
            const auto Thunk = Bridge.GetArena().AllocateAndWrite(Code.GetBytes().data(), Code.GetSize());
            const auto Empty = Bridge.GetArena().AllocateZeroed(256);
            float Zero = 0; Building.InvokeFunction("ForceBuildingHealth", &Zero, sizeof(Zero));
            Building.InvokeFunction("GetHealth", &Health, sizeof(Health));
            std::printf("  health before death=%.1f\n", Health);
            Bridge.CallFunction(Thunk, {Building.GetAddress(), Empty, Empty + 32, Empty + 48, PC.GetAddress(), LiveObject("weapon").GetAddress(), Empty + 192});
            std::printf("  death called=%d destroyed=%d requested=%d active=%d\n", Bridge.WasLastCallSuccessful(), Building.GetBoolProperty("bDestroyed"),
                Building.GetProperty<uint8>("BuildingAnimation"), Building.GetProperty<uint8>("CurBuildingAnimType"));
            if (Fixed) {
                if (!Building.GetBoolProperty("bDestroyed") || Building.GetProperty<uint8>("CurBuildingAnimType") != 3) ++TestFailures;
                Effects.Shutdown();
                return;
            }
            std::vector<uint8> Cue(192, 0); Cue[0] = 2;
            float Magnitude = 1000; std::memcpy(Cue.data() + 12, &Magnitude, sizeof(Magnitude));
            Building.InvokeFunction("GameplayCue_InstantDeath", Cue.data(), Cue.size());
            std::printf("  local death cue destroyed=%d requested=%d active=%d\n", Building.GetBoolProperty("bDestroyed"),
                Building.GetProperty<uint8>("BuildingAnimation"), Building.GetProperty<uint8>("CurBuildingAnimType"));
        } else if (Parts[0] == "test-edits") {
            const bool Native = Parts.size() > 1 && Parts[1] == "native";
            const bool Rapid = Native && Parts.size() > 2 && Parts[2] == "rapid";
            const auto& Memory = Runtime.GetMemory();
            const auto PC = LiveObject("pc"), PS = LiveObject("playerstate");
            const auto World = Engine.GetWorld();
            const auto Solid = Runtime.FindClass("PBWA_W1_Solid_C");
            const auto Door = Runtime.FindClass("PBWA_W1_DoorS_C");
            if (!PC || !PS || !Solid || !Door) { std::printf("  missing player or building classes\n"); ++TestFailures; return; }
            const auto ContextOffset = GetActiveBuildProfile().EngineOffsets.PlayerControllerBuildingContext;
            const auto ContextSetterOffset = GetActiveBuildProfile().EngineOffsets.SetBuildingContext;
            if (Rapid && (ContextOffset < 0 || !ContextSetterOffset)) { ++TestFailures; return; }
            const auto ContextAddress = ContextOffset >= 0 ? PC.GetAddress() + ContextOffset : 0;
            const auto OriginalContext = ContextAddress ? Memory.Read<FWeakObjectPtrView>(ContextAddress) : FWeakObjectPtrView();
            const auto OriginalContextActor = Runtime.ResolveWeakObjectReference(OriginalContext);
            const auto OriginalTarget = PC.GetObjectProperty("TargetedBuilding");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const auto Held = LiveObject("weapon").GetProperty<FGuid>("ItemEntryGuid");
            const int32 WoodBefore = Inventory.GetResourceCount(EFortResourceType::Wood);
            struct FCleanup {
                FObjectHandle PC; FGuid Held; FRemoteAddress ContextAddress; uint32 ContextSetterOffset; FObjectHandle OriginalContextActor;
                FObjectHandle OriginalTarget; std::vector<FWeakObjectPtrView> Actors;
                ~FCleanup() {
                    // Also cancel an incomplete edit if an assertion stopped the test.
                    for (const auto& Reference : Actors) {
                        const auto Actor = Runtime.ResolveWeakObjectReference(Reference);
                        if (!Actor) continue;
                        if (PC.GetObjectProperty("EditBuildingActor") == Actor)
                            Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x39b7580, {PC.GetAddress(), 1});
                        auto Address = Actor.GetAddress();
                        PC.InvokeFunction("ServerEndEditingBuildingActor", &Address, sizeof(Address));
                        if (!Actor.GetBoolProperty("bActorIsBeingDestroyed")) AActor(Actor).DestroyActor();
                    }
                    const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
                    if (Inventory.FindItemByGuid(Held).IsValid()) Inventory.EquipItem(Held);
                    if (ContextAddress && ContextSetterOffset)
                        Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + ContextSetterOffset,
                            {ContextAddress, OriginalContextActor.GetAddress(), PC.GetAddress()});
                    PC.SetObjectProperty("TargetedBuilding", OriginalTarget);
                }
            } Cleanup{PC, Held, ContextAddress, ContextSetterOffset, OriginalContextActor, OriginalTarget, {}};
            auto Location = AActor(LiveObject("pawn")).GetActorLocation(); Location.X += 500.0f;
            const auto Transform = FTransform::FromLocationAndRotation(Location, FRotator());
            auto Building = World.BeginDeferredSpawnActor(Solid, Transform);
            if (!Building) { ++TestFailures; return; }
            Cleanup.Actors.push_back(Runtime.ReadWeakObjectReference(Building));
            Building.SetBoolProperty("bPlayerPlaced", true);
            World.FinishSpawningActor(Building, Transform);
            struct { FRemoteAddress Owner; FRemoteAddress Controller; uint8 Animations; uint8 Pad[7]{}; } Init{Building.GetAddress(), PC.GetAddress(), 0};
            Building.InvokeFunction("InitializeKismetSpawnedBuildingActor", &Init, sizeof(Init));
            Building.SetProperty<uint8>("Team", PS.GetProperty<uint8>("TeamIndex", 255));
            Building.SetProperty<uint8>("TeamIndex", PS.GetProperty<uint8>("TeamIndex", 255));
            // A completed damaged wall has no remaining construction health budget.
            if (!Building.InvokeFunction("CancelAutoBuild") || Building.GetProperty<float>("HealthToAutoBuild") != 0.0f) {
                std::printf("  could not stop fixture auto-build before damaging it\n"); ++TestFailures; return;
            }
            float InitialHealth = 0; Building.InvokeFunction("GetHealth", &InitialHealth, sizeof(InitialHealth));
            float DamagedHealth = InitialHealth * 0.5f;
            Building.InvokeFunction("ForceBuildingHealth", &DamagedHealth, sizeof(DamagedHealth));
            Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x295fd90, {PC.GetAddress()});
            if (Rapid) {
                // Seed the actual keyboard input's target once. Each edit must
                // carry that context to the replacement without a targeting tick.
                Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + ContextSetterOffset,
                    {ContextAddress, Building.GetAddress(), PC.GetAddress()});
                if (!Runtime.GetBridge().WasLastCallSuccessful() ||
                    Runtime.ResolveWeakObjectReference(Memory.Read<FWeakObjectPtrView>(ContextAddress)) != Building) {
                    std::printf("  could not seed keyboard building context\n"); ++TestFailures; return;
                }
            }
            FObjectHandle PreviousBuilding;
            const int Iterations = Rapid ? 12 : 2;
            const auto StartedAt = FPlatformMisc::GetTimeMilliseconds();
            for (int Iteration = 0; Iteration < Iterations; ++Iteration) {
                auto Address = Building.GetAddress();
                if (Native)
                    Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x39bf9d0, {PC.GetAddress(), Address});
                else PC.InvokeFunction("ServerBeginEditingBuildingActor", &Address, sizeof(Address));
                if (Native && !Rapid) {
                    // Retain the original paced case; rapid mode starts the next edit immediately.
                    auto& Bridge = Runtime.GetBridge(); Bridge.EndGameThreadHold();
                    const auto EnteredAt = FPlatformMisc::GetTimeMilliseconds();
                    while (FPlatformMisc::GetTimeMilliseconds() - EnteredAt < 250) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
                    if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; break; }
                }
                const auto EditTool = LiveObject("weapon");
                if (PreviousBuilding) {
                    // A late end RPC from the previous edit must leave this one armed.
                    auto PreviousAddress = PreviousBuilding.GetAddress();
                    PC.InvokeFunction("ServerEndEditingBuildingActor", &PreviousAddress, sizeof(PreviousAddress));
                }
                std::printf("  begin %d editor=%d tool=%d confirmed=%d\n", Iteration, Building.GetObjectProperty("EditingPlayer") == PS,
                    EditTool.GetObjectProperty("EditActor") == Building, EditTool.GetBoolProperty("bEditConfirmed"));
                if (Building.GetObjectProperty("EditingPlayer") != PS || EditTool.GetObjectProperty("EditActor") != Building ||
                    EditTool.GetBoolProperty("bEditConfirmed")) { ++TestFailures; break; }
                const auto Class = Iteration % 2 == 0 ? Door : Solid;
                const auto PreviousActors = World.GetAllActorsOfClass(Class);
                float BeforeHealth = 0; Building.InvokeFunction("GetHealth", &BeforeHealth, sizeof(BeforeHealth));
                const auto BeforeTeam = Building.GetProperty<uint8>("Team", 255);
                struct { FRemoteAddress Actor; FRemoteAddress Class; uint8 Rotation = 0; uint8 Mirrored = 0; uint8 Pad[6]{}; } Edit{Address, Class.GetAddress()};
                if (Native) {
                    const auto Support = Building.GetObjectProperty("EditModeSupport");
                    if (!Support || PC.GetObjectProperty("EditBuildingActor") != Building) {
                        std::printf("  native edit did not begin cleanly\n"); ++TestFailures; break;
                    }
                    struct { FRemoteAddress Class; int32 Rotation = 0; uint8 Mirrored = 0; uint8 Valid = 1; uint8 Pad[2]{}; } State{Class.GetAddress()};
                    Support.SetProperty("PreviewEditModeState", State);
                    // Native release dispatches confirmation and cleanup. Rapid
                    // mode checks its target before any later targeting tick.
                    Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x39a5fc0, {PC.GetAddress()});
                } else {
                    PC.InvokeFunction("ServerEditBuildingActor", &Edit, sizeof(Edit));
                    PC.InvokeFunction("ServerEndEditingBuildingActor", &Address, sizeof(Address));
                }
                FObjectHandle Replacement;
                for (const auto& Actor : World.GetAllActorsOfClass(Class)) {
                    const auto Delta = AActor(Actor).GetActorLocation() - Location;
                    if (Actor != Building && std::find(PreviousActors.begin(), PreviousActors.end(), Actor) == PreviousActors.end() &&
                        Actor.GetBoolProperty("bPlayerPlaced") && Delta.SizeSquared() < 10000.0f) Replacement = Actor;
                }
                if (Replacement) Cleanup.Actors.push_back(Runtime.ReadWeakObjectReference(Replacement));
                const bool ContextRetargeted = !Rapid || Runtime.ResolveWeakObjectReference(Memory.Read<FWeakObjectPtrView>(ContextAddress)) == Replacement;
                float AfterHealth = 0; Replacement.InvokeFunction("GetHealth", &AfterHealth, sizeof(AfterHealth));
                std::printf("  edit %d replacement=%d oldDestroyed=%d editorCleared=%d toolCleared=%d context=%d requested=%u active=%u health=%.1f->%.1f\n", Iteration, bool(Replacement),
                    Building.GetBoolProperty("bDestroyed"), !Building.GetObjectProperty("EditingPlayer"), !EditTool.GetObjectProperty("EditActor"),
                    ContextRetargeted, Replacement.GetProperty<uint8>("BuildingAnimation"), Replacement.GetProperty<uint8>("CurBuildingAnimType"), BeforeHealth, AfterHealth);
                if (!Replacement || !Building.GetBoolProperty("bDestroyed") || Building.GetObjectProperty("EditingPlayer") ||
                    EditTool.GetObjectProperty("EditActor") || PC.GetObjectProperty("EditBuildingActor") || !ContextRetargeted ||
                    Replacement.GetProperty<uint8>("BuildingReplacementType") != 1 || Replacement.GetProperty<uint8>("BuildingAnimation") != 4 ||
                    Replacement.GetProperty<uint8>("CurBuildingAnimType") != 4 || AfterHealth <= 0.0f ||
                    Replacement.GetProperty<uint8>("Team", 255) != BeforeTeam || Inventory.GetResourceCount(EFortResourceType::Wood) != WoodBefore) {
                    ++TestFailures; break;
                }
                PreviousBuilding = Building;
                Building = Replacement;
            }
            std::printf("  %d edits requested in %llu ms (%s)\n", Iterations,
                static_cast<unsigned long long>(FPlatformMisc::GetTimeMilliseconds() - StartedAt), Rapid ? "immediate native chain" : "paced");
        } else if (Parts[0] == "inventory-instances") {
            const auto Inventory = LiveObject("inventory");
            const auto List = Inventory.GetPropertyAddress("Inventory");
            const auto Type = Runtime.FindObject("/Script/FortniteGame.FortItemList");
            const auto Field = Runtime.FindPropertyInStruct(Type.GetAddress(), "ItemInstances");
            if (!List || !Field.IsValid()) return;
            const auto Items = Runtime.GetMemory().Read<FScriptArrayView>(List + Field.Offset);
            if (!Items.Data || Items.ArrayNum < 0 || Items.ArrayNum > 4096) return;
            for (int32 Index = 0; Index < Items.ArrayNum; ++Index) {
                const auto Item = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Items.Data + Index * sizeof(FRemoteAddress)));
                std::printf("  %s\n", Item.GetFullName().c_str());
                DumpMembers(Item.GetClass().GetAddress(), {"Inventory", "Temporary", "Owner"}, Item.GetAddress());
                std::printf("  inventory filter getter RVA=%llx\n", Item.GetVirtualFunction(142) - Runtime.GetImage().GetBaseAddress());
            }
        } else if (Parts[0] == "abilities") {
            const auto ASC = LiveObject("asc");
            const auto Spec = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpec");
            const auto Container = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpecContainer");
            if (!ASC || !Spec || !Container) return;
            const auto Items = Runtime.FindPropertyInStruct(Container.GetAddress(), "Items");
            const auto Ability = Runtime.FindPropertyInStruct(Spec.GetAddress(), "Ability");
            const auto Source = Runtime.FindPropertyInStruct(Spec.GetAddress(), "SourceObject");
            const auto Address = ASC.GetPropertyAddress("ActivatableAbilities");
            const auto Size = Runtime.GetMemory().Read<int32>(Spec.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
            if (!Address || !Items.IsValid() || !Ability.IsValid() || !Source.IsValid() || Size != 0xc0) return;
            const auto Array = Runtime.GetMemory().Read<FScriptArrayView>(Address + Items.Offset);
            if (Array.ArrayNum < 0 || Array.ArrayNum > 4096) return;
            for (int32 Index = 0; Index < Array.ArrayNum; ++Index) {
                const auto Entry = Array.Data + Index * Size;
                const auto CDO = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Entry + Ability.Offset));
                std::printf("  %s source=%llx\n", CDO.GetFullName().c_str(), Runtime.GetMemory().Read<uint64>(Entry + Source.Offset));
            }
            const auto Definition = LiveObject("weapon").GetObjectProperty("WeaponData");
            if (Definition) DumpMembers(Definition.GetClass().GetAddress(), {"Ability", "Fire"}, Definition.GetAddress());
        } else if (Parts[0] == "server-activate" && Parts.size() > 1) {
            // server-activate:<ability class filter>|<handle>: sends the local ASC the
            // ServerTryActivateAbility RPC a guest's game sends, which the host's native
            // replacement of InternalServerTryActiveAbility answers. An unknown handle
            // must come back as a ClientActivateAbilityFailed, without crashing.
            const auto ASC = LiveObject("asc");
            const auto Function = ASC ? ASC.FindFunction("ServerTryActivateAbility") : FObjectHandle();
            const auto Spec = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpec");
            const auto Container = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpecContainer");
            if (!Function || !Spec || !Container) { std::printf("  missing ASC or RPC\n"); ++TestFailures; return; }
            const auto Items = Runtime.FindPropertyInStruct(Container.GetAddress(), "Items");
            const auto Handle = Runtime.FindPropertyInStruct(Spec.GetAddress(), "Handle");
            const auto Ability = Runtime.FindPropertyInStruct(Spec.GetAddress(), "Ability");
            const auto Active = Runtime.FindPropertyInStruct(Spec.GetAddress(), "ActiveCount");
            const auto Array = Runtime.GetMemory().Read<FScriptArrayView>(ASC.GetPropertyAddress("ActivatableAbilities") + Items.Offset);
            int32 Target = std::all_of(Parts[1].begin(), Parts[1].end(), ::isdigit) ? std::stoi(Parts[1]) : -1;
            FRemoteAddress Entry = 0;
            for (int32 Index = 0; Index < Array.ArrayNum && Index < 4096; ++Index) {
                const auto Candidate = Array.Data + static_cast<uint64>(Index) * 0xc0;
                const auto Name = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Candidate + Ability.Offset)).GetName();
                if (Target < 0 && Name.find(Parts[1]) != std::string::npos) Target = Runtime.GetMemory().Read<int32>(Candidate + Handle.Offset);
                if (Runtime.GetMemory().Read<int32>(Candidate + Handle.Offset) == Target) { Entry = Candidate; std::printf("  spec %s handle=%d\n", Name.c_str(), Target); }
            }
            std::vector<uint8> Parameters = FortAssets::MakeParameters(Runtime, Function);
            const auto Field = [&](std::string_view Name) { return Runtime.FindPropertyInStruct(Function.GetAddress(), Name); };
            const auto HandleField = Field("AbilityToActivate"), InputField = Field("InputPressed"), KeyField = Field("PredictionKey");
            if (!HandleField.IsValid() || !KeyField.IsValid() || Parameters.size() < static_cast<size_t>(KeyField.Offset + 10)) {
                std::printf("  unexpected RPC parameters\n"); ++TestFailures; return;
            }
            std::memcpy(Parameters.data() + HandleField.Offset, &Target, sizeof(Target));
            if (InputField.IsValid()) Parameters[InputField.Offset + InputField.ByteOffset] |= InputField.FieldMask;
            const int16 Key = 4321;
            std::memcpy(Parameters.data() + KeyField.Offset + 8, &Key, sizeof(Key));
            const uint8 Before = Entry ? Runtime.GetMemory().Read<uint8>(Entry + Active.Offset) : 0;
            const bool Called = ASC.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
            const uint8 After = Entry ? Runtime.GetMemory().Read<uint8>(Entry + Active.Offset) : 0;
            std::printf("  called=%d handle=%d active %u -> %u\n", Called, Target, Before, After);
            if (!Called) ++TestFailures;
        } else if (Parts[0] == "change-team" && Parts.size() > 1) {
            // change-team:<team>[:<controller class>]: moves the local controller (or the
            // first controller of that class) with the game mode's native AttemptChangeTeam,
            // then names its team actors (PlayerTeam, PlayerTeamPrivate).
            const auto GameMode = LiveObject("gamemode");
            const auto Others = Parts.size() > 2 ? Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass(Parts[2])) : std::vector<FObjectHandle>();
            const auto Controller = Parts.size() > 2 ? (Others.empty() ? FObjectHandle() : Others.front()) : LiveObject("pc");
            const auto State = Controller.GetObjectProperty("PlayerState");
            if (!State) { std::printf("  no controller with a player state\n"); ++TestFailures; return; }
            const auto Describe = [&](const char* When) {
                std::printf("  %s: TeamIndex=%u SquadId=%u PlayerTeam=%s PlayerTeamPrivate=%s\n", When, State.GetProperty<uint8>("TeamIndex"),
                    State.GetProperty<uint8>("SquadId"), State.GetObjectProperty("PlayerTeam").GetName().c_str(), State.GetObjectProperty("PlayerTeamPrivate").GetName().c_str());
            };
            Describe("before");
            const bool bMoved = AFortGameModeAthena(GameMode).ChangeTeam(AFortPlayerControllerAthena(Controller), static_cast<uint8>(std::stoi(Parts[1])));
            std::printf("  moved=%d\n", bMoved);
            Describe("after");
        } else if (Parts[0] == "crash-pad-state") {
            const auto Definition = CrashPadDefinition();
            const FFortInventory Inventory{AFortPlayerControllerAthena(LiveObject("pc"))};
            const auto Entry = Definition ? Inventory.FindItemByDefinition(Definition) : FFortItemEntryView();
            std::printf("  persist=%d entry=%d count=%d passives=%zu\n", Definition.GetBoolProperty("bPersistInInventoryWhenFinalStackEmpty"),
                Entry.IsValid(), Entry.Count, CrashPadPassives().size());
        } else if (Parts[0] == "test-crash-pad") {
            // Crash pads grant a passive (AS_Athena_AppleSun) that shows the jump-to-deploy
            // prompt while falling. Dropping them, or throwing the last one, must remove it.
            const AFortPlayerControllerAthena PC(LiveObject("pc"));
            const auto Pawn = LiveObject("pawn");
            const FFortInventory Inventory(PC);
            const auto Definition = CrashPadDefinition();
            if (!Pawn || !Definition || !Inventory.IsValid()) { std::printf("  fixture unavailable\n"); ++TestFailures; return; }
            for (auto Entry = Inventory.FindItemByDefinition(Definition); Entry.IsValid(); Entry = Inventory.FindItemByDefinition(Definition))
                if (!Inventory.RemoveItem(Entry.ItemGuid)) { ++TestFailures; return; }
            const size_t Baseline = CrashPadPassives().size();
            const auto Expect = [&](const char* Step, bool bCondition) {
                std::printf("  %s: %s\n", Step, bCondition ? "ok" : "FAIL");
                if (!bCondition) ++TestFailures;
            };
            const auto Give = [&]() {
                const bool bAdded = Inventory.AddItem(Definition, 3) == 3;
                return bAdded && RunGame(300) && CrashPadPassives().size() == Baseline + 1;
            };
            Expect("pickup grants the passive", Give());
            Expect("falling with crash pads prompts", CrashPadPromptWhileFalling() == 1);

            // The player's drop request, as the client sends it.
            struct { FGuid ItemGuid; int32 Count; uint8 bTrash = 0; uint8 Pad[3]{}; } Drop{Inventory.FindItemByDefinition(Definition).ItemGuid, 3};
            static_assert(sizeof(Drop) == 24);
            PC.GetObject().InvokeFunction("ServerAttemptInventoryDrop", &Drop, sizeof(Drop));
            Expect("drop removes the item", RunGame(300) && !Inventory.FindItemByDefinition(Definition).IsValid());
            Expect("drop revokes the passive", CrashPadPassives().size() == Baseline);
            Expect("falling after the drop does not prompt", CrashPadPromptWhileFalling() == 0);
            for (const auto& Pickup : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortPickup")))
                if (FFortLoot::ReadPickup(Pickup).ItemDefinition == Definition &&
                    FVector::Distance2D(AActor(Pickup).GetActorLocation(), AActor(Pawn).GetActorLocation()) < 1000) AActor(Pickup).DestroyActor();

            Expect("pickup grants the passive again", Give());
            const auto Item = Inventory.FindItemByDefinition(Definition);
            Expect("equip", Inventory.EquipItem(Item.ItemGuid) && RunGame(1500));
            const uint8 Mode = 0;
            for (int32 Throw = 0; Throw < 3; ++Throw) {
                Pawn.InvokeFunction("PawnStartFire", const_cast<uint8*>(&Mode), sizeof(Mode));
                const bool bRan = RunGame(600);
                Pawn.InvokeFunction("PawnStopFire", const_cast<uint8*>(&Mode), sizeof(Mode));
                if (!bRan || !RunGame(1200)) { ++TestFailures; return; }
            }
            // The host's one-second refresh removes the emptied stack once the throw ends.
            Expect("the last throw removes the item", RunGame(2500) && !Inventory.FindItemByDefinition(Definition).IsValid());
            const auto Held = LiveObject("weapon").GetObjectProperty("WeaponData");
            Expect("the pickaxe is back in hand", Held.IsA("FortWeaponMeleeItemDefinition"));
            Expect("the last throw revokes the passive", CrashPadPassives().size() == Baseline);
            Expect("falling after the last throw does not prompt", CrashPadPromptWhileFalling() == 0);

            // An AI bot's inventory owner receives the same removal notification.
            auto Bots = Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"));
            std::erase_if(Bots, [](const FObjectHandle& Bot) { return !Bot.GetObjectProperty("Pawn"); });
            if (Bots.empty()) { std::printf("  no AI bot alive: bot removal not checked\n"); return; }
            const FFortInventory BotInventory{AFortPlayerControllerAthena(Bots.front())};
            const bool bBotAdded = BotInventory.AddItem(Definition, 3) == 3 && RunGame(300);
            const auto BotItem = BotInventory.FindItemByDefinition(Definition);
            Expect("bot removal", bBotAdded && BotItem.IsValid() && BotInventory.RemoveItem(BotItem.ItemGuid) && RunGame(500) &&
                !BotInventory.FindItemByDefinition(Definition).IsValid() &&
                BotInventory.GetInventoryComponent().GetArrayProperty("RecentlyRemoved").ArrayNum == 0);
        } else if (Parts[0] == "building-bindings") {
            const auto PC = LiveObject("pc");
            const auto Component = PC.GetObjectProperty("BuildPreviewModeInputComponent");
            if (!Component) return;
            const auto Array = Runtime.GetMemory().Read<FScriptArrayView>(Component.GetAddress() + 0x110);
            if (Array.ArrayNum < 0 || Array.ArrayNum > 256) return;
            for (int32 Index = 0; Index < Array.ArrayNum; ++Index) {
                const auto Binding = Runtime.GetMemory().ReadPointer(Array.Data + Index * 16);
                const auto Container = Runtime.GetMemory().ReadPointer(Binding + 0x10);
                const auto Instance = Container ? Runtime.GetMemory().ReadPointer(Container) : 0;
                std::printf("  %d %s event=%d instance=%llx ", Index,
                    Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Binding + 4)).c_str(), Runtime.GetMemory().Read<uint8>(Binding + 2), Instance);
                for (int Q = 0; Instance && Q < 8; ++Q) std::printf("%llx ", Runtime.GetMemory().Read<uint64>(Instance + Q * 8));
                std::printf("\n");
            }
            const auto Settings = Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x31e3f90, {});
            const auto Action = Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x320da30, {Settings, PC.GetAddress(), 3});
            FName Name; std::memcpy(&Name, &Action, sizeof(Name));
            std::printf("  held action=%s throttle=%d\n", Runtime.GetNameString(Name).c_str(), Runtime.GetMemory().Read<int32>(Runtime.GetImage().GetBaseAddress() + 0xbef90b8));
        } else if (Parts[0] == "building-input-watch") {
            const auto PC = LiveObject("pc");
            if (!PC) return;
            auto& Bridge = Runtime.GetBridge();
            std::vector<int32> Channels;
            for (const int SlotIndex : {354, 731, 732, 739, 740}) {
                const auto Slot = Runtime.GetMemory().ReadPointer(PC.GetAddress()) + SlotIndex * sizeof(FRemoteAddress);
                Channels.push_back(Bridge.InstallPointerHook(Slot, EHookDispatchMode::Blocking, [SlotIndex](const FHookInvocation&) {
                    std::printf("  input slot %d called\n", SlotIndex);
                    return FHookResponse::ContinueToOriginal();
                }));
            }
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            bool Previous = false;
            while (FPlatformMisc::GetTimeMilliseconds() - Start < 45000) {
                Bridge.ServicePendingHooks();
                const bool Held = Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + 0x39b5d40, {PC.GetAddress()}) & 0xff;
                if (Held != Previous) std::printf("  input held=%d\n", Held);
                Previous = Held;
                if (Held && Parts.size() > 1 && Parts[1] == "place") {
                    Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + 0x39aa5b0, {PC.GetAddress()});
                    std::printf("  held native placement dispatched=%d\n", Bridge.WasLastCallSuccessful());
                    break;
                }
                FPlatformMisc::SleepMilliseconds(5);
            }
            for (const auto Channel : Channels) if (Channel != InvalidIndex) Bridge.RemoveHook(Channel);
        } else if (Parts[0] == "building-place") {
            const auto PC = LiveObject("pc");
            const auto& Image = Runtime.GetImage();
            const auto Address = Image.GetBaseAddress() + 0x39aa5b0;
            if (!PC || Image.GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID ||
                Image.FindDeclaredFunctionStart(Address) != Address) return;
            Runtime.GetBridge().CallFunction(Address, {PC.GetAddress()});
            std::printf("  native placement dispatched=%d\n", Runtime.GetBridge().WasLastCallSuccessful());
        } else if (Parts[0] == "building-checks") {
            const auto PC = LiveObject("pc"), Class = PC.GetObjectProperty("CurrentBuildableClass");
            if (!PC || !Class) return;
            const auto Base = Runtime.GetImage().GetBaseAddress();
            const auto Tags = Runtime.GetBridge().CallFunction(Base + 0x31e3d00, {});
            std::printf("  action allowed=%llu input held=%llu fire blocked=%llu\n",
                Runtime.GetBridge().CallFunction(PC.GetVirtualFunction(711), {PC.GetAddress(), Tags + 0x6f8}) & 0xff,
                Runtime.GetBridge().CallFunction(Base + 0x39b5d40, {PC.GetAddress()}) & 0xff,
                Runtime.GetBridge().CallFunction(PC.GetVirtualFunction(821), {PC.GetAddress()}) & 0xff);
            const auto Data = Runtime.AcquireScratch(80);
            if (!Data) return;
            uint8 Zero[80]{}; Runtime.GetMemory().WriteRaw(Data, Zero, sizeof(Zero));
            std::printf("  blocked=%llu\n", Runtime.GetBridge().CallFunction(Base + 0x39b05b0, {PC.GetAddress()}) & 0xff);
            const auto Result = Runtime.GetBridge().CallFunction(Base + 0x39bb2c0,
                {PC.GetAddress(), Class.GetAddress(), Data, Data + 16, Data + 32, Data + 40, Data + 56});
            const auto Location = Runtime.GetMemory().Read<FVector>(Data);
            const auto Rotation = Runtime.GetMemory().Read<FRotator>(Data + 16);
            std::printf("  trace=%d success=%d location=%g,%g,%g rotation=%g,%g,%g\n", static_cast<int32>(Result),
                Runtime.GetBridge().WasLastCallSuccessful(), Location.X, Location.Y, Location.Z, Rotation.Pitch, Rotation.Yaw, Rotation.Roll);
            const auto Actors = Runtime.GetMemory().Read<FScriptArrayView>(Data + 40);
            std::printf("  blocking actors=%d\n", Actors.ArrayNum);
            if (Actors.Data) Runtime.GetBridge().CallFunction(Base + 0x4aee160, {Actors.Data});
        } else if (Parts[0] == "watch-build-preview") {
            // The local player's build preview while the game runs, the camera left
            // alone: equips the wall through the host as the quickbar would, then
            // prints each change of the marker, its grid snap and the view.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const auto Wall = Runtime.FindObject("/Game/Items/Weapons/BuildingTools/BuildingItemData_Wall.BuildingItemData_Wall");
            const auto Solid = Runtime.FindClass("PBWA_W1_Solid_C");
            if (!PC || !Pawn || !Wall || !Solid) { std::printf("  missing player, wall item or wall class\n"); ++TestFailures; return; }
            const uint64 Milliseconds = Parts.size() > 1 ? std::stoull(Parts[1]) : 8000;
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const auto Entry = Inventory.FindItemByDefinition(Wall);
            const auto Execute = PC.FindFunction("ServerExecuteInventoryItem");
            if (!Entry.IsValid() || !Execute) { std::printf("  no wall in the inventory\n"); ++TestFailures; return; }
            auto Buffer = FortAssets::MakeParameters(Runtime, Execute);
            std::memcpy(Buffer.data(), &Entry.ItemGuid, sizeof(FGuid));
            PC.InvokeFunctionHandle(Execute, Buffer.data(), Buffer.size());
            if (!PC.GetObjectProperty("CurrentBuildableClass")) PC.SetObjectProperty("CurrentBuildableClass", Solid);
            const auto& Memory = Runtime.GetMemory();
            auto& Bridge = Runtime.GetBridge();
            Bridge.EndGameThreadHold();
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            std::string Last;
            int32 Changes = 0;
            while (FPlatformMisc::GetTimeMilliseconds() - Start < Milliseconds) {
                Bridge.ServicePendingHooks();
                Memory.InvalidateCache();
                const auto Marker = PC.GetObjectProperty("BuildPreviewMarker");
                const auto Class = PC.GetObjectProperty("CurrentBuildableClass");
                const auto At = Marker ? AActor(Marker).GetActorLocation() : FVector();
                const auto Snap = PC.GetProperty<FVector>("LastBuildPreviewGridSnapLoc");
                const auto SnapRot = PC.GetProperty<FRotator>("LastBuildPreviewGridSnapRot");
                const auto View = PC.GetProperty<FRotator>("ControlRotation");
                const auto Feet = AActor(Pawn).GetActorLocation();
                const auto Target = PC.GetObjectProperty("TargetedBuilding");
                const auto Predicted = Memory.Read<FScriptArrayView>(PC.GetAddress() + 0x1060);
                char Line[512];
                std::snprintf(Line, sizeof(Line), "marker=%.0f,%.0f,%.0f hidden=%d snap=%.0f,%.0f,%.0f yaw=%.0f class=%s target=%s predicted=%d | pawn=%.0f,%.0f,%.0f view=%.0f,%.0f",
                    At.X, At.Y, At.Z, Marker ? Marker.GetBoolProperty("bHidden") : -1, Snap.X, Snap.Y, Snap.Z, SnapRot.Yaw,
                    Class ? Class.GetName().c_str() : "none", Target ? (Target == Marker ? "marker" : Target.GetName().c_str()) : "none",
                    Predicted.ArrayNum, Feet.X, Feet.Y, Feet.Z, View.Pitch, View.Yaw);
                if (Line != Last) {
                    std::printf("  +%llu ms %s\n", static_cast<unsigned long long>(FPlatformMisc::GetTimeMilliseconds() - Start), Line);
                    Last = Line;
                    ++Changes;
                }
                FPlatformMisc::SleepMilliseconds(5);
            }
            std::printf("  %d states in %llu ms\n", Changes, static_cast<unsigned long long>(Milliseconds));
            if (!Bridge.BeginGameThreadHold(5000)) ++TestFailures;
        } else if (Parts[0] == "building-vtable") {
            const auto PC = LiveObject("pc");
            for (int Index = 0; Index < 1100; ++Index) {
                const auto RVA = PC.GetVirtualFunction(Index) - Runtime.GetImage().GetBaseAddress();
                if (RVA >= 0x39a0000 && RVA < 0x39d0000) std::printf("  slot %d = 0x%llx\n", Index, RVA);
            }
        } else if (Parts[0] == "vtable" && Parts.size() > 2) {
            const auto Object = LiveObject(Parts[1]); const auto Index = std::stoi(Parts[2]);
            const auto Address = Object.GetVirtualFunction(Index);
            std::printf("  RVA=0x%llx\n", Address - Runtime.GetImage().GetBaseAddress());
            uint8 Code[160]{}; Runtime.GetMemory().ReadRaw(Address, Code, sizeof(Code));
            for (size_t Offset = 0; Offset + 10 < sizeof(Code); ++Offset) if (Code[Offset] == 0x48 && Code[Offset + 1] == 0xb8) {
                FRemoteAddress Channel; std::memcpy(&Channel, Code + Offset + 2, sizeof(Channel));
                std::printf("  hook requests=%llu ack=%llu enabled=%llu\n", Runtime.GetMemory().Read<uint64>(Channel),
                    Runtime.GetMemory().Read<uint64>(Channel + 8), Runtime.GetMemory().Read<uint64>(Channel + FBridgeLayout::ChannelEnabled));
                std::printf("  result=%llu verdict=%llu arg1=%llx arg2=%llx\n", Runtime.GetMemory().Read<uint64>(Channel + FBridgeLayout::ChannelReturnValue),
                    Runtime.GetMemory().Read<uint64>(Channel + FBridgeLayout::ChannelVerdict), Runtime.GetMemory().Read<uint64>(Channel + FBridgeLayout::ChannelIntegerArgument0 + 8),
                    Runtime.GetMemory().Read<uint64>(Channel + FBridgeLayout::ChannelIntegerArgument0 + 16)); break;
            }
        } else if (Parts[0] == "vtable-range" && Parts.size() > 3) {
            const auto Object = LiveObject(Parts[1]);
            const auto Start = std::stoi(Parts[2]), Count = std::stoi(Parts[3]);
            for (int Index = Start; Object && Index < Start + Count; ++Index)
                std::printf("  slot %d = 0x%llx\n", Index, Object.GetVirtualFunction(Index) - Runtime.GetImage().GetBaseAddress());
        } else if (Parts[0] == "enum" && Parts.size() > 1) {
            // UEnum::Names (TArray<TPair<FName, int64>>) follows UField and CppType.
            const auto Property = Parts.size() > 2 ? Runtime.GetClassDefaultObject(Parts[1]).FindProperty(Parts[2]) : FPropertyInfo();
            const auto Enum = Property.IsValid() ? Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Property.PropertyAddress + 0x78)) : Runtime.FindObject(Parts[1]);
            const auto Names = Enum ? Runtime.GetMemory().Read<FScriptArrayView>(Enum.GetAddress() + 0x40) : FScriptArrayView{};
            for (int32 Index = 0; Index < Names.ArrayNum && Index < 64; ++Index)
                std::printf("  %s = %lld\n", Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Names.Data + Index * 16)).c_str(),
                    Runtime.GetMemory().Read<int64>(Names.Data + Index * 16 + 8));
        } else if (Parts[0] == "raw" && Parts.size() > 3) {
            const auto Object = LiveObject(Parts[1]);
            const auto Offset = std::stoul(Parts[2], nullptr, 16), Size = std::stoul(Parts[3], nullptr, 16);
            for (size_t Index = 0; Object && Index < Size; Index += 8)
                std::printf("  +0x%zx = %016llx\n", Offset + Index, Runtime.GetMemory().Read<uint64>(Object.GetAddress() + Offset + Index));
        } else if (Parts[0] == "discovery-state") {
            // DiscoveredData.Entries: TArray<FPoiDiscoverabilityDataEntry>.
            const auto Component = LiveObject("pc").GetObjectProperty("DiscoverabilityComponent");
            const auto Entries = Runtime.GetMemory().Read<FScriptArrayView>(Component.GetAddress() + 0x158 + 0x108);
            const auto Type = Runtime.FindObject("/Script/FortniteGame.PoiDiscoverabilityDataEntry");
            const int32 Stride = Runtime.GetMemory().Read<int32>(Type.GetAddress() + Layout.UStruct_PropertiesSize);
            std::printf("  entry size=0x%x\n", Stride);
            int32 Discovered = 0;
            for (int32 Index = 0; Index < Entries.ArrayNum; ++Index) {
                const auto Entry = Entries.Data + Index * Stride;
                const auto Flags = Runtime.GetMemory().Read<uint32>(Entry + 0x14);
                Discovered += (Flags & 0xff) != 0;
                if (Parts.size() > 1) std::printf("  [%d] %s discovered=%u initial=%u visits=%u id=%d\n", Index,
                    Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Entry + 0xc)).c_str(), Flags & 0xff, (Flags >> 8) & 0xff,
                    (Flags >> 16) & 0xff, Runtime.GetMemory().Read<int32>(Entry));
            }
            std::printf("  entries=%d discovered=%d\n", Entries.ArrayNum, Discovered);
        } else if (Parts[0] == "test-vehicle-exit") {
            // test-vehicle-exit[:<class>] enters the nearest dry car and holds W: the vehicle's throttle
            // axis handler (vtable slot 545, called by the seat's axis binding every frame) is pointed
            // at a thunk that passes 1.0. It drives 2 s, exits through ServerOnExitVehicle with W still
            // held, keeps W held 3 s as a player walking away, then releases it. Pass: the empty car
            // stops instead of following the player's keys.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            if (!PC || !Pawn) { std::printf("  needs a live player\n"); ++TestFailures; return; }
            Pawn.SetBoolProperty("bCanBeDamaged", false);
            const auto& Memory = Runtime.GetMemory();
            auto& Bridge = Runtime.GetBridge();
            FObjectHandle Vehicle; float Best = 1e30f;
            for (const auto& Candidate : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass(Parts.size() > 1 ? Parts[1] : "FortDagwoodVehicle"))) {
                if (AActor(Candidate).GetActorLocation().Z < 0) continue;
                const float Distance = (AActor(Candidate).GetActorLocation() - AActor(Pawn).GetActorLocation()).SizeSquared();
                if (Distance < Best) { Best = Distance; Vehicle = Candidate; }
            }
            if (!Vehicle) { std::printf("  no vehicle\n"); ++TestFailures; return; }
            FRemoteAddress Seated = 0;
            Pawn.InvokeFunction("GetVehicleActor", &Seated, sizeof(Seated));
            if (Seated) { // left in a seat by an earlier run
                struct { uint8 Behavior = 0; uint8 Padding[7]{}; FRemoteAddress ReturnValue = 0; } Leave;
                Pawn.InvokeFunction("ServerOnExitVehicle", &Leave, sizeof(Leave));
                RunGame(1000);
            }
            AActor(Pawn).TeleportTo(AActor(Vehicle).GetActorLocation() + FVector(250, 0, 150), {});
            const bool Entered = TryNativeVehicleInteraction(Vehicle, PC, Pawn, Vehicle.GetObjectProperty("RootComponent"), 0, 0);
            RunGame(1000);
            FRemoteAddress Current = 0;
            Pawn.InvokeFunction("GetVehicleActor", &Current, sizeof(Current));
            std::printf("  %s entered=%d seated=%d\n", Vehicle.GetName().c_str(), Entered, Current == Vehicle.GetAddress());
            if (Current != Vehicle.GetAddress()) { ++TestFailures; return; }
            const auto PrintStack = [&](const char* When) {
                const auto Stack = Memory.Read<FScriptArrayView>(PC.GetAddress() + GetActiveBuildProfile().EngineOffsets.PlayerControllerInputStack);
                std::string Names;
                for (int32 Index = 0; Index < std::min(Stack.ArrayNum, 32); ++Index) {
                    const auto Component = Runtime.ResolveWeakObjectReference(Memory.Read<FWeakObjectPtrView>(Stack.Data + Index * sizeof(FWeakObjectPtrView)));
                    if (Component) Names += " " + Component.GetName() + "@" + Component.GetOuter().GetName();
                }
                std::printf("  input stack %s:%s\n", When, Names.c_str());
            };
            PrintStack("seated");
            {
                const auto Table = Memory.ReadPointer(Vehicle.GetAddress() + 0x3b0);
                std::printf("  vehicle=%llx exit press=0x%llx release=0x%llx empty-seat-input=0x%llx\n", Vehicle.GetAddress(),
                    Memory.ReadPointer(Table + 0x728) - Runtime.GetImage().GetBaseAddress(), Memory.ReadPointer(Table + 0x730) - Runtime.GetImage().GetBaseAddress(),
                    Memory.ReadPointer(Table + 0x5c8) - Runtime.GetImage().GetBaseAddress());
            }
            const auto Slot = Memory.ReadPointer(Vehicle.GetAddress()) + 545 * sizeof(FRemoteAddress);
            const auto Original = Memory.ReadPointer(Slot);
            uint8 Code[] = {0xb8, 0, 0, 0x80, 0x3f, 0x66, 0x0f, 0x6e, 0xc0, 0x48, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xe0};
            std::memcpy(Code + 11, &Original, sizeof(Original)); // mov eax, 1.0f; movd xmm0, eax; movabs rax, original; jmp rax
            const auto Thunk = Bridge.GetArena().AllocateAndWrite(Code, sizeof(Code));
            const auto Hold = [&](bool bHeld) { return Thunk && Memory.Write<FRemoteAddress>(Slot, bHeld ? Thunk : Original); };
            const auto Sample = [&](const char* When, int32 Milliseconds) {
                const auto Before = AActor(Vehicle).GetActorLocation();
                Bridge.EndGameThreadHold(); FPlatformMisc::SleepMilliseconds(Milliseconds);
                if (!Bridge.BeginGameThreadHold(5000)) return -1.0f;
                float Local[2]{}, Own[2]{};
                Memory.ReadRaw(Pawn.GetAddress() + 0x125c, Local, sizeof(Local));
                Memory.ReadRaw(Vehicle.GetAddress() + 0x5b0, Own, sizeof(Own));
                const float Speed = FVector::Distance2D(Before, AActor(Vehicle).GetActorLocation()) * 1000.0f / Milliseconds;
                std::printf("  %s: car speed=%.0f cm/s pawn input=%.2f,%.2f vehicle input=%.2f,%.2f\n", When, Speed, Local[0], Local[1], Own[0], Own[1]);
                return Speed;
            };
            if (!Hold(true)) { std::printf("  cannot hold the throttle\n"); ++TestFailures; return; }
            // test-vehicle-exit:<class>:<exit>:<milliseconds> drives longer before leaving (default 2 s).
            const float Driving = Sample("W held, seated", Parts.size() > 3 ? std::stoi(Parts[3]) : 2000);
            // test-vehicle-exit:<class>:key leaves through the seat input component's exit binding, the
            // key a player presses, instead of calling ServerOnExitVehicle.
            if (Parts.size() > 2 && Parts[2] == "key") {
                const auto Stack = Memory.Read<FScriptArrayView>(PC.GetAddress() + GetActiveBuildProfile().EngineOffsets.PlayerControllerInputStack);
                FObjectHandle Seat;
                for (int32 Index = 0; Index < std::min(Stack.ArrayNum, 32) && !Seat; ++Index) {
                    const auto Component = Runtime.ResolveWeakObjectReference(Memory.Read<FWeakObjectPtrView>(Stack.Data + Index * sizeof(FWeakObjectPtrView)));
                    if (Component && Component.GetOuter().GetName() == "/Engine/Transient") Seat = Component;
                }
                const auto Bindings = Seat ? Memory.Read<FScriptArrayView>(Seat.GetAddress() + 0x110) : FScriptArrayView{};
                // The press handler (0x3331f60) returns during the exit cooldown (config +0x9c against the
                // seat's entry time +0xcc), starts a hold (config +0xa4 seconds) when the local seat has
                // +0xd3 set, and otherwise asks the controller's ServerAttemptExitVehicle.
                const auto Interface = Vehicle.GetAddress() + 0x3b0;
                const auto Virtual = [&](uint32 Offset) { return Memory.ReadPointer(Memory.ReadPointer(Interface) + Offset); };
                const auto LocalSeat = static_cast<int32>(Bridge.CallFunction(Virtual(0x298), {Interface}));
                const auto Config = Bridge.CallFunction(Virtual(0x40), {Interface});
                const auto SeatArray = Bridge.CallFunction(Virtual(0x2a0), {Interface});
                const auto SeatData = SeatArray ? Memory.ReadPointer(SeatArray) : 0;
                std::printf("  exit press: local seat=%d cooldown=%.2f s hold=%.2f s entered at %.2f hold flag=%u timer=%.2f/%d\n", LocalSeat,
                    Config ? Memory.Read<float>(Config + 0x9c) : -1.0f, Config ? Memory.Read<float>(Config + 0xa4) : -1.0f,
                    SeatData ? Memory.Read<float>(SeatData + 0xcc) : -1.0f, SeatData && LocalSeat >= 0 ? Memory.Read<uint8>(SeatData + LocalSeat * 0xf8 + 0xd3) : 255,
                    Memory.Read<float>(Interface + 0x798), Memory.Read<int32>(Interface + 0x79c));
                int32 Pressed = 0;
                for (const uint8 Event : {uint8(0), uint8(1)})
                    for (int32 Index = 0; Index < Bindings.ArrayNum && Index < 128; ++Index) {
                        const auto Binding = Memory.ReadPointer(Bindings.Data + Index * 16);
                        const auto Name = Binding ? Runtime.GetNameString(Memory.Read<FName>(Binding + 4)) : std::string();
                        if (Name != "GolfCartExit" || Memory.Read<uint8>(Binding + 2) != Event) continue;
                        const auto Container = Memory.ReadPointer(Binding + 0x10);
                        const auto Instance = Container ? Memory.ReadPointer(Container) : 0;
                        const auto Target = Instance ? Runtime.GetObjectByIndex(Memory.Read<int32>(Instance + 8)) : FObjectHandle();
                        const auto Method = Instance ? Memory.ReadPointer(Instance + 0x10) : 0;
                        const auto This = Target ? Target.GetAddress() + Memory.ReadPointer(Instance + 0x18) : 0;
                        const auto Code = (Method & 1) && This ? Memory.ReadPointer(Memory.ReadPointer(This) + Method - 1) : Method;
                        // A UFunction payload delegate (vtable +0x50 = Execute, 0x3351b80: ProcessEvent on its
                        // weak object with the seat index) has no method pointer: run its Execute as the key does.
                        const auto Execute = Instance ? Memory.ReadPointer(Memory.ReadPointer(Instance) + 10 * 8) : 0;
                        if (!This && Execute == Runtime.GetImage().GetBaseAddress() + 0x3351b80) {
                            Bridge.CallFunction(Execute, {Instance});
                            const auto Function = Runtime.MakeHandle(Memory.ReadPointer(Instance + 8));
                            const auto Object = Runtime.GetObjectByIndex(Memory.Read<int32>(Instance + 0x18));
                            std::printf("  pressed %s event=%u -> %s on %s seat=%d: %d (timer=%.2f/%d)\n", Name.c_str(), Event, Function ? Function.GetFullName().c_str() : "?",
                                Object ? Object.GetName().c_str() : "?", Memory.Read<int32>(Instance + 0x20), Bridge.WasLastCallSuccessful(),
                                Memory.Read<float>(Interface + 0x798), Memory.Read<int32>(Interface + 0x79c));
                            ++Pressed;
                            // test-vehicle-exit:<class>:key:<drive ms>:<hold ms> keeps the key down that long.
                            RunGame(Event == 0 && Parts.size() > 4 ? std::stoi(Parts[4]) : 150);
                            if (Event == 0) std::printf("  held: timer=%.2f/%d\n", Memory.Read<float>(Interface + 0x798), Memory.Read<int32>(Interface + 0x79c));
                            continue;
                        }
                        if (!This || !Code) continue;
                        Bridge.CallFunction(Code, {This});
                        std::printf("  pressed %s event=%u on %s: %d\n", Name.c_str(), Event, Target.GetName().c_str(), Bridge.WasLastCallSuccessful());
                        ++Pressed;
                    }
                if (!Pressed) { Hold(false); std::printf("  no exit binding on %s\n", Seat ? Seat.GetName().c_str() : "none"); ++TestFailures; return; }
                for (int32 Wait = 0; Wait < 10; ++Wait) {
                    Current = 0; Pawn.InvokeFunction("GetVehicleActor", &Current, sizeof(Current));
                    if (!Current || !RunGame(200)) break;
                }
            } else if (Parts.size() > 2 && Parts[2] == "wait") {
                // A real key press: the game keeps running with W held until the player leaves the car
                // (20 s at most), so the exit goes through the input system exactly as in a match.
                std::printf("  waiting for a real exit key press\n"); std::fflush(stdout);
                for (int32 Wait = 0; Wait < 100; ++Wait) {
                    Current = 0; Pawn.InvokeFunction("GetVehicleActor", &Current, sizeof(Current));
                    if (!Current || !RunGame(200)) break;
                }
            } else if (Parts.size() > 2 && Parts[2] == "attempt") {
                // The E key's own request: the seat's press handler calls the controller's
                // ServerAttemptExitVehicle RPC (0x3332150 -> 0x46d28b0), local on the listen server.
                std::printf("  ServerAttemptExitVehicle called=%d\n", PC.InvokeFunction("ServerAttemptExitVehicle"));
                for (int32 Wait = 0; Wait < 15; ++Wait) {
                    Current = 0; Pawn.InvokeFunction("GetVehicleActor", &Current, sizeof(Current));
                    if (!Current || !RunGame(200)) break;
                }
            } else {
                // rpc: ServerOnExitVehicle(DoNotForce); force: ForceAlways, as when the driver is knocked.
                struct { uint8 Behavior = 0; uint8 Padding[7]{}; FRemoteAddress ReturnValue = 0; } Exit;
                if (Parts.size() > 2 && Parts[2] == "force") Exit.Behavior = 2;
                Pawn.InvokeFunction("ServerOnExitVehicle", &Exit, sizeof(Exit));
            }
            Current = 0; Pawn.InvokeFunction("GetVehicleActor", &Current, sizeof(Current));
            std::printf("  exited=%d\n", Current == 0);
            PrintStack("after exit");
            const auto Interface = Vehicle.GetAddress() + 0x3b0;
            const auto EmptySeatInput = Bridge.CallFunction(Memory.ReadPointer(Memory.ReadPointer(Interface) + 0x5c8), {Interface, 0});
            std::printf("  empty driver seat uses the vehicle's own input=%llu\n", EmptySeatInput & 0xff);
            Sample("W held, on foot", 1500);
            const float Walking = Sample("W held, on foot", 1500);
            Hold(false);
            Sample("W released", 1500);
            const float Released = Sample("W released", 1500);
            std::printf("  seated %.0f cm/s, empty car with W held %.0f cm/s, released %.0f cm/s\n", Driving, Walking, Released);
            if (Current != 0 || Driving < 100.0f || Walking > 50.0f || Released > 50.0f) ++TestFailures;
        } else if (Parts[0] == "action" && Parts.size() > 2) {
            // action:<object>:<input component property>:<action name or *>[:press|release] lists the
            // component's action bindings (name, event 0 pressed / 1 released, native delegate) and
            // calls the matching native handler like the bound key would (UObject method delegate:
            // object weak ptr at +8, method pointer at +0x10 of the instance).
            const auto Owner = LiveObject(Parts[1]);
            const auto Component = Owner ? Owner.GetObjectProperty(Parts[2]) : FObjectHandle();
            if (!Component) { std::printf("  no input component\n"); ++TestFailures; return; }
            const auto& Memory = Runtime.GetMemory();
            const auto Array = Memory.Read<FScriptArrayView>(Component.GetAddress() + 0x110);
            const std::string Wanted = Parts.size() > 3 ? Parts[3] : "*";
            const int32 Event = Parts.size() > 4 ? (Parts[4] == "release" ? 1 : Parts[4] == "press" ? 0 : -1) : -1;
            for (int32 Index = 0; Index < Array.ArrayNum && Index < 512; ++Index) {
                const auto Binding = Memory.ReadPointer(Array.Data + Index * 16);
                if (!Binding) continue;
                const auto Name = Runtime.GetNameString(Memory.Read<FName>(Binding + 4));
                if (Wanted != "*" && Name != Wanted) continue;
                const uint8 BindingEvent = Memory.Read<uint8>(Binding + 2);
                const auto Container = Memory.ReadPointer(Binding + 0x10);
                const auto Instance = Container ? Memory.ReadPointer(Container) : 0;
                const auto Target = Instance ? Runtime.GetObjectByIndex(Memory.Read<int32>(Instance + 8)) : FObjectHandle();
                const auto Method = Instance ? Memory.ReadPointer(Instance + 0x10) : 0;
                // Itanium member pointers: an odd value is 1 + the vtable offset of a virtual method.
                const auto This = Target ? Target.GetAddress() + Memory.ReadPointer(Instance + 0x18) : 0;
                const auto Code = (Method & 1) && This ? Memory.ReadPointer(Memory.ReadPointer(This) + Method - 1) : Method;
                std::printf("  %d %s event=%u target=%s method=0x%llx code=0x%llx\n", Index, Name.c_str(), BindingEvent,
                    Target ? Target.GetName().c_str() : "?", Method, Code ? Code - Runtime.GetImage().GetBaseAddress() : 0);
                if (Event >= 0 && BindingEvent == Event && This && Code) {
                    Runtime.GetBridge().CallFunction(Code, {This});
                    std::printf("    called=%d\n", Runtime.GetBridge().WasLastCallSuccessful());
                }
            }
        } else if (Parts[0] == "test-gas-pump") {
            // test-gas-pump[:<ms>] stands the pawn beside the nearest dry, free gas pump, faces it and sends a
            // player's ServerAttemptInteract. Pass: the pump hands its nozzle to the pawn (PumpHandleInUse,
            // PlayerPawnHoldingPumpHandle, HeldPetrolPump) and its cable attaches.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            if (!PC || !Pawn) { std::printf("  needs a live player\n"); ++TestFailures; return; }
            FObjectHandle Pump; float Best = 1e30f;
            for (const auto& Candidate : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("Apollo_GasPump_Valet_C"))) {
                if (AActor(Candidate).GetActorLocation().Z < -2000 || Candidate.GetBoolProperty("PumpHandleInUse")) continue;
                const float Distance = (AActor(Candidate).GetActorLocation() - AActor(Pawn).GetActorLocation()).SizeSquared();
                if (Distance < Best) { Best = Distance; Pump = Candidate; }
            }
            if (!Pump) { std::printf("  no gas pump\n"); ++TestFailures; return; }
            const auto PrintPump = [&](const char* When) {
                const auto Holder = Pump.GetObjectProperty("PlayerPawnHoldingPumpHandle");
                const auto Held = Pump.GetObjectProperty("HeldPetrolPump");
                const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
                std::printf("  %s: inUse=%d holder=%s held=%s cable=%d interacting=%s canInteract=%d weapon=%s\n", When,
                    Pump.GetBoolProperty("PumpHandleInUse"), Holder ? Holder.GetName().c_str() : "null", Held ? Held.GetName().c_str() : "null",
                    Pump.GetBoolProperty("bCableAttached"), Pump.GetObjectProperty("InteractingPlayerPawn") ? "set" : "null",
                    Pump.GetBoolProperty("CanInteractRowValue"), Weapon ? Weapon.GetName().c_str() : "none");
            };
            std::printf("  pump %s\n", Pump.GetFullName().c_str());
            const FVector Stand = AActor(Pump).GetActorLocation() + FVector(120, 0, 100);
            AActor(Pawn).TeleportTo(Stand, {});
            const auto Delta = AActor(Pump).GetActorLocation() - Stand;
            FRotator Facing(-20, std::atan2(Delta.Y, Delta.X) * 57.2957795f, 0);
            PC.InvokeFunction("SetControlRotation", &Facing, sizeof(Facing));
            RunGame(1500);
            PrintPump("before");
            const auto Component = PC.GetObjectProperty("InteractionComponent");
            const auto Function = Component.FindFunction("ServerAttemptInteract");
            auto Parameters = FortAssets::MakeParameters(Runtime, Function);
            const auto Put = [&](std::string_view Name, const auto& Value) {
                const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
                if (Field.IsValid() && Field.Offset + static_cast<int32>(sizeof(Value)) <= static_cast<int32>(Parameters.size()))
                    std::memcpy(Parameters.data() + Field.Offset, &Value, sizeof(Value));
            };
            const auto Box = Pump.GetObjectProperty("InteractBox");
            Put("ReceivingActor", Pump.GetAddress());
            Put("InteractComponent", (Box ? Box : Pump.GetObjectProperty("RootComponent")).GetAddress());
            Put("InteractType", uint8(0));
            Put("InteractionBeingAttempted", uint8(0));
            Put("RequestID", int32(4343));
            const bool Called = Component.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
            std::printf("  called=%d\n", Called);
            RunGame(Parts.size() > 1 ? std::stoi(Parts[1]) : 2500);
            PrintPump("after");
            if (!Called || !Pump.GetBoolProperty("PumpHandleInUse")) ++TestFailures;
        } else if (Parts[0] == "test-pump-release") {
            // test-pump-release:<interact|switch|walk>[:<ms>] needs the pawn holding the pump nozzle. Lets go of it
            // by the pump's own "put back" interaction, by equipping the pickaxe, or by walking past the hose's
            // reach. Pass: the nozzle is gone, the pump is free with its hose detached and the weapon left the inventory.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            const auto Mode = Parts.size() > 1 ? Parts[1] : std::string("interact");
            FObjectHandle Pump;
            for (const auto& Candidate : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("Apollo_GasPump_Valet_C")))
                if (Candidate.GetObjectProperty("PlayerPawnHoldingPumpHandle") == Pawn) Pump = Candidate;
            if (!PC || !Pawn || !Pump) { std::printf("  no pump held by the pawn\n"); ++TestFailures; return; }
            const auto Nozzle = Pump.GetObjectProperty("HeldPetrolPump");
            const auto NozzleReference = Runtime.ReadWeakObjectReference(Nozzle);
            const auto Cable = Pump.GetObjectProperty("Cable");
            std::printf("  pump %s nozzle=%s hose=%s visible=%d\n", Pump.GetName().c_str(), Nozzle ? Nozzle.GetName().c_str() : "null",
                Cable ? Cable.GetName().c_str() : "null", Cable ? Cable.GetBoolProperty("bVisible") : 0);
            if (Mode == "interact") {
                const auto Component = PC.GetObjectProperty("InteractionComponent");
                const auto Function = Component.FindFunction("ServerAttemptInteract");
                auto Parameters = FortAssets::MakeParameters(Runtime, Function);
                const auto Put = [&](std::string_view Name, const auto& Value) {
                    const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
                    if (Field.IsValid() && Field.Offset + static_cast<int32>(sizeof(Value)) <= static_cast<int32>(Parameters.size()))
                        std::memcpy(Parameters.data() + Field.Offset, &Value, sizeof(Value));
                };
                Put("ReceivingActor", Pump.GetAddress());
                Put("InteractComponent", Pump.GetObjectProperty("InteractBox").GetAddress());
                Put("RequestID", int32(4345));
                Component.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
            } else if (Mode == "switch") {
                const auto Pickaxe = Inventory.FindFirstItemOfClass("FortniteGame.FortWeaponMeleeItemDefinition");
                std::printf("  equip pickaxe=%d\n", Pickaxe.IsValid() && Inventory.EquipItem(Pickaxe.ItemGuid));
            } else {
                AActor(Pawn).TeleportTo(AActor(Pawn).GetActorLocation() + FVector(0, 3000, 200), {});
            }
            RunGame(Parts.size() > 2 ? std::stoi(Parts[2]) : 3000);
            const auto Left = Runtime.ResolveWeakObjectReference(NozzleReference);
            const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
            bool StillGranted = false;
            for (const auto& Item : Inventory.GetItems()) StillGranted |= Item.ItemDefinition.GetName() == "WID_Petrol_Pump";
            std::printf("  after %s: nozzle=%s inUse=%d holder=%s cable=%d weapon=%s granted=%d\n", Mode.c_str(),
                Left && !Left.GetBoolProperty("bActorIsBeingDestroyed") ? "alive" : "gone", Pump.GetBoolProperty("PumpHandleInUse"),
                Pump.GetObjectProperty("PlayerPawnHoldingPumpHandle") ? "set" : "null", Pump.GetBoolProperty("bCableAttached"),
                Weapon ? Weapon.GetName().c_str() : "none", StillGranted);
            if ((Left && !Left.GetBoolProperty("bActorIsBeingDestroyed")) || Pump.GetBoolProperty("PumpHandleInUse") || StillGranted) ++TestFailures;
        } else if (Parts[0] == "test-pump-refuel") {
            // test-pump-refuel[:fire|<interaction>[:<ms>]] needs the pawn holding the pump nozzle (test-gas-pump
            // first). Brings the nearest car in front of the pawn, drains it to 10 fuel, aims at it and holds
            // fire (or sends a player's ServerAttemptInteract on it). Pass: the car's fuel rises.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const auto Weapon = Pawn ? Pawn.GetObjectProperty("CurrentWeapon") : FObjectHandle();
            std::printf("  weapon=%s\n", Weapon ? Weapon.GetName().c_str() : "none");
            if (!PC || !Weapon || !Weapon.IsA("B_Petrol_Pump_Handle_C")) { std::printf("  not holding the nozzle\n"); ++TestFailures; return; }
            FObjectHandle Car; float Best = 1e30f;
            for (const auto& Candidate : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortDagwoodVehicle"))) {
                const float Distance = (AActor(Candidate).GetActorLocation() - AActor(Pawn).GetActorLocation()).SizeSquared();
                if (Distance < Best) { Best = Distance; Car = Candidate; }
            }
            if (!Car) { std::printf("  no car\n"); ++TestFailures; return; }
            const auto FuelSet = Car.GetObjectProperty("VehicleFuelSet");
            const auto FuelAddress = FuelSet ? FuelSet.GetPropertyAddress("Fuel") : 0;
            const auto ReadFuel = [&] { return Car.GetProperty<float>("ServerFuel"); };
            const FVector Spot = AActor(Pawn).GetActorLocation() + FVector(-420, 0, -60);
            if (!AActor(Car).TeleportTo(Spot, {})) std::printf("  teleport refused, moved=%d\n", AActor(Car).SetActorLocation(Spot));
            const auto CarAt = AActor(Car).GetActorLocation(), PawnAt = AActor(Pawn).GetActorLocation();
            std::printf("  pawn %.0f,%.0f,%.0f car %.0f,%.0f,%.0f\n", PawnAt.X, PawnAt.Y, PawnAt.Z, CarAt.X, CarAt.Y, CarAt.Z);
            if (FuelAddress) { Runtime.GetMemory().Write<float>(FuelAddress + 8, 10.0f); Runtime.GetMemory().Write<float>(FuelAddress + 0xc, 10.0f); }
            Car.SetProperty<float>("ServerFuel", 10.0f);
            FRotator Facing(Parts.size() > 3 ? std::stof(Parts[3]) : -2.0f, 180, 0);
            PC.InvokeFunction("SetControlRotation", &Facing, sizeof(Facing));
            RunGame(1200);
            const float Before = ReadFuel();
            std::printf("  car %s fuel=%f\n", Car.GetName().c_str(), Before);
            const auto Component = PC.GetObjectProperty("InteractionComponent");
            const auto Function = Component.FindFunction("ServerAttemptInteract");
            auto Parameters = FortAssets::MakeParameters(Runtime, Function);
            const auto Put = [&](std::string_view Name, const auto& Value) {
                const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
                if (Field.IsValid() && Field.Offset + static_cast<int32>(sizeof(Value)) <= static_cast<int32>(Parameters.size()))
                    std::memcpy(Parameters.data() + Field.Offset, &Value, sizeof(Value));
            };
            Put("ReceivingActor", Car.GetAddress());
            Put("InteractComponent", Car.GetObjectProperty("RootComponent").GetAddress());
            Put("InteractType", uint8(0));
            Put("InteractionBeingAttempted", uint8(Parts.size() > 1 && Parts[1] != "fire" ? std::stoi(Parts[1]) : 0));
            Put("RequestID", int32(4344));
            const bool Fire = Parts.size() > 1 && Parts[1] == "fire";
            const int32 AmmoBefore = Pawn.GetObjectProperty("CurrentWeapon") ? Pawn.GetObjectProperty("CurrentWeapon").GetProperty<int32>("AmmoCount") : -1;
            uint8 Mode = 0;
            const bool Called = Fire ? Pawn.InvokeFunction("PawnStartFire", &Mode, sizeof(Mode)) :
                Component.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
            RunGame(Parts.size() > 2 ? std::stoi(Parts[2]) : 4000);
            if (Fire) Pawn.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
            const auto After = Pawn.GetObjectProperty("CurrentWeapon");
            if (FuelSet) DumpMembers(FuelSet.GetClass().GetAddress(), {"Fuel", "MaxFuel"}, FuelSet.GetAddress());
            std::printf("  infinite? set=%s\n", FuelSet ? FuelSet.GetName().c_str() : "none");
            std::printf("  ammo %d -> %d, fuel attribute %f, gain %%=%f\n", AmmoBefore, After ? After.GetProperty<int32>("AmmoCount") : -1,
                FuelAddress ? Runtime.GetMemory().Read<float>(FuelAddress + 0xc) : -1.0f,
                Car.GetPropertyAddress("CurrentFuelGainPercent") ? Car.GetProperty<float>("CurrentFuelGainPercent") : -1.0f);
            std::printf("  called=%d fuel %f -> %f weapon=%s\n", Called, Before, ReadFuel(), After ? After.GetName().c_str() : "none");
            if (!Called || !(ReadFuel() > Before)) ++TestFailures;
        } else if (Parts[0] == "test-bench") {
            // test-bench[:side] takes the nearest weapon upgrade bench, gives and equips the first weapon
            // of its table that upgrades (or sidegrades), then sends the interaction as a player's
            // ServerAttemptInteract (long press, held weapon as OptionalObjectData). Pass: the held
            // weapon becomes the row's UpgradedWeaponDef and the old one leaves the inventory.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
            if (!PC || !Pawn || !Inventory.IsValid()) { std::printf("  needs a live player\n"); ++TestFailures; return; }
            const bool Side = Parts.size() > 1 && (Parts[1] == "side" || Parts[1] == "side-setup");
            const bool SetupOnly = Parts.size() > 1 && Parts[1].ends_with("setup");
            const auto& Memory = Runtime.GetMemory();
            FObjectHandle Bench; float Best = 1e30f; int32 Benches = 0;
            for (const auto& Candidate : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("BuildingItemWeaponUpgradeActor"))) {
                ++Benches;
                const float Distance = (AActor(Candidate).GetActorLocation() - AActor(Pawn).GetActorLocation()).SizeSquared();
                if (Distance < Best) { Best = Distance; Bench = Candidate; }
            }
            std::printf("  benches=%d nearest=%s\n", Benches, Bench ? Bench.GetFullName().c_str() : "none");
            if (!Bench) { ++TestFailures; return; }
            const auto Table = Bench.GetObjectProperty("UpgradeTable");
            const auto RowStruct = Table ? Table.GetObjectProperty("RowStruct") : FObjectHandle();
            if (!RowStruct) { std::printf("  no upgrade table\n"); ++TestFailures; return; }
            const auto From = Runtime.FindPropertyInStruct(RowStruct.GetAddress(), "CurrentWeaponDef");
            const auto To = Runtime.FindPropertyInStruct(RowStruct.GetAddress(), "UpgradedWeaponDef");
            const auto Direction = Runtime.FindPropertyInStruct(RowStruct.GetAddress(), "Direction");
            FObjectHandle Old, New;
            for (const auto& Row : FortAssets::ReadDataTableRows(Table)) {
                if (Memory.Read<uint8>(Row.Data + Direction.Offset) != (Side ? 2 : 1)) continue;
                Old = Runtime.MakeHandle(Memory.ReadPointer(Row.Data + From.Offset));
                New = Runtime.MakeHandle(Memory.ReadPointer(Row.Data + To.Offset));
                if (Old && New && Old.IsA("FortWeaponRangedItemDefinition")) break;
                Old = New = FObjectHandle();
            }
            if (!Old) { std::printf("  no %s row\n", Side ? "sidegrade" : "upgrade"); ++TestFailures; return; }
            std::printf("  row %s -> %s, bench role=%u second=%d\n", Old.GetName().c_str(), New.GetName().c_str(),
                Bench.GetProperty<uint8>("Role"), Bench.GetBoolProperty("bAllowSecondInteraction"));
            AActor(Pawn).TeleportTo(AActor(Bench).GetActorLocation() + FVector(150, 0, 100), {});
            for (const auto Type : {EFortResourceType::Wood, EFortResourceType::Stone, EFortResourceType::Metal}) Inventory.AddResource(Type, 999);
            auto Item = Inventory.FindItemByDefinition(Old);
            if (!Item.IsValid()) { Inventory.AddItem(Old, 1, FFortLoot::GetClipSize(Old)); Item = Inventory.FindItemByDefinition(Old); }
            if (!Item.IsValid() || !Inventory.EquipItem(Item.ItemGuid) || !RunGame(1500)) { std::printf("  cannot equip\n"); ++TestFailures; return; }
            const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
            if (SetupOnly) {
                // Face the bench so the interaction component focuses it, as a player looking at it.
                const auto Delta = AActor(Bench).GetActorLocation() - AActor(Pawn).GetActorLocation();
                FRotator Facing(-10, std::atan2(Delta.Y, Delta.X) * 57.2957795f, 0);
                PC.InvokeFunction("SetControlRotation", &Facing, sizeof(Facing));
                RunGame(1000);
                const auto Focus = Runtime.MakeHandle(Memory.ReadPointer(PC.GetObjectProperty("InteractionComponent").GetAddress() + 0x178));
                const auto Focused = Focus ? Runtime.MakeHandle(Memory.ReadPointer(Focus.GetAddress() + 0xe0)) : FObjectHandle();
                std::printf("  setup: held %s, focus=%s actor=%s\n", Weapon ? Weapon.GetName().c_str() : "none",
                    Focus ? Focus.GetName().c_str() : "null", Focused ? Focused.GetName().c_str() : "null");
                return;
            }
            const int32 Wood = Inventory.GetResourceCount(EFortResourceType::Wood), Stone = Inventory.GetResourceCount(EFortResourceType::Stone),
                Metal = Inventory.GetResourceCount(EFortResourceType::Metal);
            std::printf("  held %s (guid ok=%d) mats %d/%d/%d\n", Weapon ? Weapon.GetName().c_str() : "none",
                Weapon && Weapon.GetProperty<FGuid>("ItemEntryGuid") == Item.ItemGuid, Wood, Stone, Metal);
            const auto Component = PC.GetObjectProperty("InteractionComponent");
            const auto Function = Component.FindFunction("ServerAttemptInteract");
            auto Parameters = FortAssets::MakeParameters(Runtime, Function);
            const auto Put = [&](std::string_view Name, const auto& Value) {
                const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
                if (Field.IsValid() && Field.Offset + static_cast<int32>(sizeof(Value)) <= static_cast<int32>(Parameters.size()))
                    std::memcpy(Parameters.data() + Field.Offset, &Value, sizeof(Value));
            };
            Put("ReceivingActor", Bench.GetAddress());
            Put("InteractComponent", Bench.GetObjectProperty("RootComponent").GetAddress());
            Put("InteractType", uint8(2));
            Put("OptionalObjectData", Weapon.GetAddress());
            Put("InteractionBeingAttempted", uint8(Side ? 1 : 0));
            Put("RequestID", int32(4242));
            const bool Called = Component.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
            RunGame(1000);
            const auto Held = Pawn.GetObjectProperty("CurrentWeapon");
            FObjectHandle HeldDefinition;
            if (Held) HeldDefinition = Inventory.FindItemByGuid(Held.GetProperty<FGuid>("ItemEntryGuid")).ItemDefinition;
            const bool OldGone = !Inventory.FindItemByGuid(Item.ItemGuid).IsValid();
            std::printf("  called=%d held=%s old removed=%d mats %d/%d/%d\n", Called, HeldDefinition ? HeldDefinition.GetName().c_str() : "none", OldGone,
                Inventory.GetResourceCount(EFortResourceType::Wood), Inventory.GetResourceCount(EFortResourceType::Stone), Inventory.GetResourceCount(EFortResourceType::Metal));
            if (!Called || HeldDefinition != New || !OldGone) ++TestFailures;
        } else if (Parts[0] == "broadcast" && Parts.size() > 2) {
            // broadcast:<object>:<multicast property>[:<param byte>...] runs each bound function, as
            // the delegate's Broadcast would (e.g. broadcast:pc:OnToggleFullscreenMap:1 opens the map).
            const auto Object = LiveObject(Parts[1]);
            const auto List = Object ? Runtime.GetMemory().Read<FScriptArrayView>(Object.GetPropertyAddress(Parts[2])) : FScriptArrayView{};
            std::vector<uint8> Parameters(64, 0);
            for (size_t Index = 3; Index < Parts.size() && Index - 3 < Parameters.size(); ++Index) Parameters[Index - 3] = static_cast<uint8>(std::stoul(Parts[Index]));
            for (int32 Index = 0; Index < List.ArrayNum && Index < 16; ++Index) {
                const auto Entry = List.Data + Index * 16;
                const auto Target = Runtime.GetObjectByIndex(Runtime.GetMemory().Read<int32>(Entry));
                const auto Name = Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Entry + 8));
                const auto Function = Target ? Target.FindFunction(Name) : FObjectHandle();
                std::printf("  %s.%s called=%d\n", Target ? Target.GetName().c_str() : "null", Name.c_str(),
                    Function && Target.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size()));
            }
        } else if (Parts[0] == "poi-labels") {
            // poi-labels[:all] prints, for the local player's POI entries, the discovery data and
            // the map location's undiscovered bit (bit 2 of +0x174 = "???"), as the client
            // branch of the discovery update (0x2795af0 tail) finds it: the game state's map
            // manager (vtable +0xb00), then the location by tag (0x3236c20, owner +0xa0).
            const auto PC = LiveObject("pc");
            const auto Component = PC ? PC.GetObjectProperty("DiscoverabilityComponent") : FObjectHandle();
            if (!Component) { std::printf("  no discoverability component\n"); ++TestFailures; return; }
            const auto& Memory = Runtime.GetMemory();
            auto& Bridge = Runtime.GetBridge();
            const auto Base = Runtime.GetImage().GetBaseAddress();
            const auto World = Runtime.MakeHandle(Memory.ReadPointer(Component.GetAddress() + 0xa8));
            const auto GameState = World ? Runtime.MakeHandle(Memory.ReadPointer(World.GetAddress() + 0x130)) : FObjectHandle();
            const auto Owner = Runtime.MakeHandle(Memory.ReadPointer(Component.GetAddress() + 0xa0));
            std::printf("  component=%s world=%s gamestate=%s owner=%s role=%u\n", Component.GetName().c_str(),
                World ? World.GetName().c_str() : "null", GameState ? GameState.GetName().c_str() : "null",
                Owner ? Owner.GetName().c_str() : "null", PC.GetProperty<uint8>("Role"));
            if (!GameState || Owner != PC) { ++TestFailures; return; }
            const auto Manager = Bridge.CallFunction(GameState.GetVirtualFunction(0xb00 / 8), {GameState.GetAddress()});
            std::printf("  map manager=%s (UIMapManager=%s)\n", Runtime.MakeHandle(Manager).GetName().c_str(),
                GameState.GetObjectProperty("UIMapManager").GetName().c_str());
            if (!Manager) { ++TestFailures; return; }
            const auto Entries = Memory.Read<FScriptArrayView>(Component.GetAddress() + 0x158 + 0x108);
            int32 Discovered = 0, Labelled = 0, Unknown = 0, Missing = 0;
            for (int32 Index = 0; Index < Entries.ArrayNum; ++Index) {
                const auto Entry = Entries.Data + Index * 0x1c;
                const bool bDiscovered = Memory.Read<uint8>(Entry + 0x14) != 0;
                const auto Location = Bridge.CallFunction(Base + 0x3236c20, {Manager, Entry + 0xc, PC.GetAddress()});
                const int32 Flags = Location ? Memory.Read<uint8>(Location + 0x174) : -1;
                Discovered += bDiscovered;
                // poi-labels:fix clears the bit of discovered entries as the client branch does (0x322ed20).
                if (Parts.size() > 1 && Parts[1] == "fix" && bDiscovered && Location && (Flags & 4))
                    Bridge.CallFunction(Base + 0x322ed20, {Location, 2});
                const int32 After = Location ? Memory.Read<uint8>(Location + 0x174) : -1;
                if (!Location) ++Missing; else if (After & 4) ++Unknown; else ++Labelled;
                if (Parts.size() > 1 && Parts[1] == "all") std::printf("  [%d] %s discovered=%d location=%llx flags=0x%x\n", Index,
                    Runtime.GetNameString(Memory.Read<FName>(Entry + 0xc)).c_str(), bDiscovered, Location, Flags);
            }
            std::printf("  entries=%d discovered=%d labelled=%d unnamed=%d no-location=%d\n",
                Entries.ArrayNum, Discovered, Labelled, Unknown, Missing);
        } else if (Parts[0] == "function" && Parts.size() > 1) {
            for (const auto& Function : Runtime.FindObjectsOfClass(Runtime.FindClass("Function"), 0))
                if (Function.GetName() == Parts[1]) std::printf("  %s\n", Function.GetFullName().c_str());
        } else if (Parts[0] == "names-at" && Parts.size() > 2) {
            // FNames stored in a native global, e.g. the gameplay tag singleton.
            const auto Base = Runtime.GetImage().GetBaseAddress() + std::stoull(Parts[1], nullptr, 16);
            for (const auto& Offset : Split(Parts[2], ','))
                std::printf("  +%s = %s\n", Offset.c_str(), Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Base + std::stoull(Offset, nullptr, 16))).c_str());
        } else if (Parts[0] == "fname" && Parts.size() > 1) {
            FName Name; Name.ComparisonIndex = static_cast<int32>(std::stoul(Parts[1], nullptr, 16));
            std::printf("  %s\n", Runtime.GetNameString(Name).c_str());
        } else if (Parts[0] == "harvest-fixture" && Parts.size() > 1) {
            const auto Pawn = LiveObject("pawn");
            if (!Pawn) { std::printf("  no possessed pawn\n"); return; }
            const auto Position = AActor(Pawn).GetActorLocation();
            const int32 Type = std::stoi(Parts[1]);
            if (Type < 0 || Type > 2) return;
            std::vector<std::pair<float, FObjectHandle>> Candidates;
            for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("BuildingSMActor"))) {
                if (Parts.size() > 2 && !Matches(Actor.GetFullName(), {Parts[2]})) continue;
                if (Actor.GetProperty<uint8>("ResourceType") != Type || !Actor.GetBoolProperty("bAllowResourceDrop") ||
                    !Actor.GetBoolProperty("bCanBeDamaged") || Actor.GetBoolProperty("bPlayerPlaced") || Actor.GetBoolProperty("bDestroyed")) continue;
                const auto Root = Actor.GetObjectProperty("RootComponent");
                if (!Root) continue;
                const auto Location = Runtime.GetMemory().Read<FVector>(Root.GetAddress() + 0x1d0);
                const auto Delta = Location - Position;
                Candidates.emplace_back(Delta.X * Delta.X + Delta.Y * Delta.Y + Delta.Z * Delta.Z, Actor);
            }
            std::sort(Candidates.begin(), Candidates.end(), [](const auto& A, const auto& B) { return A.first < B.first; });
            for (size_t Index = 0; Index < std::min<size_t>(Candidates.size(), 100); ++Index) {
                const auto Actor = Candidates[Index].second;
                const bool Tree = Lower(Actor.GetClass().GetName()).find("tree") != std::string::npos;
                struct { uint8 Colliding = 1; uint8 Pad[3]{}; FVector Origin; FVector Extent; uint8 Children = 0; uint8 Tail[3]{}; } Bounds;
                if (!Actor.InvokeFunction("GetActorBounds", &Bounds, sizeof(Bounds)) || Bounds.Extent.Z < 100 ||
                    (!Tree && (std::min(Bounds.Extent.X, Bounds.Extent.Y) > 200 || Bounds.Extent.Z > 1500))) continue;
                float Health = 0; Actor.InvokeFunction("GetHealth", &Health, sizeof(Health));
                if (Health <= 0) continue;
                FVector Location(Bounds.Origin.X, Bounds.Origin.Y, Bounds.Origin.Z - Bounds.Extent.Z + 100);
                float Yaw = 0;
                if (Bounds.Extent.X < Bounds.Extent.Y) Location.X -= Bounds.Extent.X + 100;
                else { Location.Y -= Bounds.Extent.Y + 100; Yaw = 90; }
                const float Horizontal = std::hypot(Bounds.Origin.X - Location.X, Bounds.Origin.Y - Location.Y);
                FRotator Rotation(std::atan2(Bounds.Origin.Z - Location.Z - 64, Horizontal) * 57.2957795f, Yaw, 0);
                if (Tree) {
                    Location = Runtime.GetMemory().Read<FVector>(Actor.GetObjectProperty("RootComponent").GetAddress() + 0x1d0);
                    Location.X -= 130; Location.Z += 100; Rotation = FRotator(0, 0, 0);
                }
                if (!AActor(Pawn).TeleportTo(Location, Rotation)) continue;
                LiveObject("pc").InvokeFunction("SetControlRotation", &Rotation, sizeof(Rotation));
                std::printf("  fixture=%s health=%.1f position=%.1f,%.1f,%.1f extent=%.1f,%.1f,%.1f\n", Actor.GetFullName().c_str(), Health,
                    Location.X, Location.Y, Location.Z, Bounds.Extent.X, Bounds.Extent.Y, Bounds.Extent.Z);
                break;
            }
        } else if (Parts[0] == "goto" && Parts.size() > 3) {
            const FVector Location(std::stof(Parts[1]), std::stof(Parts[2]), std::stof(Parts[3]));
            std::printf("  moved=%d\n", AActor(LiveObject("pawn")).TeleportTo(Location, {}));
        } else if (Parts[0] == "spawn-wall") {
            // A wood wall 2.5 m in front of the pawn (+X), facing it, with the view on it.
            const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
            const auto Position = AActor(Pawn).GetActorLocation();
            const auto Transform = FTransform::FromLocationAndRotation(Position + FVector(250, 0, -88), FRotator(0, 90, 0));
            const auto Class = Runtime.FindClass(Parts.size() > 1 ? Parts[1] : "PBWA_W1_Solid_C");
            const auto World = Engine.GetWorld();
            const auto Building = World.BeginDeferredSpawnActor(Class, Transform);
            if (!Building || !World.FinishSpawningActor(Building, Transform)) { ++TestFailures; return; }
            struct { FRemoteAddress Owner; FRemoteAddress Controller; uint8 Animations = 0; uint8 Pad[7]{}; } Init{Building.GetAddress(), PC.GetAddress()};
            Building.SetBoolProperty("bPlayerPlaced", true);
            Building.InvokeFunction("InitializeKismetSpawnedBuildingActor", &Init, sizeof(Init));
            FRotator Rotation(-10, 0, 0);
            PC.InvokeFunction("SetControlRotation", &Rotation, sizeof(Rotation));
            float Health = 0; Building.InvokeFunction("GetHealth", &Health, sizeof(Health));
            std::printf("  wall=%s health=%.0f\n", Building.GetFullName().c_str(), Health);
        } else if (Parts[0] == "view" && Parts.size() > 2) {
            FRotator Rotation(std::stof(Parts[1]), std::stof(Parts[2]), 0);
            std::printf("  set=%d\n", LiveObject("pc").InvokeFunction("SetControlRotation", &Rotation, sizeof(Rotation)));
        } else if (Parts[0] == "play-emote" && Parts.size() > 1) {
            // play-emote:<EID>, an emote left running (video capture; test-emote checks and stops it).
            const auto Asset = FortAssets::LoadAssetPath(Runtime, "/Game/Athena/Items/Cosmetics/Dances/" + Parts[1] + "." + Parts[1],
                Runtime.FindClass("AthenaDanceItemDefinition"));
            struct { FRemoteAddress Asset; float Random = 0.5f; uint32 Pad = 0; } Play{Asset ? Asset.GetAddress() : 0};
            std::printf("  played=%d\n", Asset && LiveObject("pc").InvokeFunction("ServerPlayEmoteItem", &Play, sizeof(Play)));
        } else if (Parts[0] == "orbit" && Parts.size() > 4) {
            // orbit:<pitch>:<yaw from>:<yaw to>:<ms>[:<pitch to>], a smoothstep camera move around the pawn (video capture).
            const float P0 = std::stof(Parts[1]), Y0 = std::stof(Parts[2]), Y1 = std::stof(Parts[3]);
            const float P1 = Parts.size() > 5 ? std::stof(Parts[5]) : P0;
            const auto Duration = std::max<uint64>(1, std::stoull(Parts[4]));
            const auto PC = LiveObject("pc");
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            for (;;) {
                const double K = std::min(1.0, static_cast<double>(FPlatformMisc::GetTimeMilliseconds() - Start) / static_cast<double>(Duration));
                const double E = K * K * (3 - 2 * K);
                FRotator Rotation(static_cast<float>(P0 + (P1 - P0) * E), static_cast<float>(Y0 + (Y1 - Y0) * E), 0);
                PC.InvokeFunction("SetControlRotation", &Rotation, sizeof(Rotation));
                if (K >= 1 || !RunGame(4)) break;
            }
        } else if (Parts[0] == "wait" && Parts.size() > 1) {
            if (!RunGame(std::stoull(Parts[1]))) ++TestFailures;
        } else if (Parts[0] == "walk" && Parts.size() > 2) {
            // walk:<yaw>:<ms>[:jump], movement input toward a world yaw every frame, the view turned the same way (video capture).
            const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
            const auto Add = Pawn ? Pawn.FindFunction("AddMovementInput") : FObjectHandle{};
            if (!Add) { std::printf("  no pawn\n"); ++TestFailures; return; }
            const float Yaw = std::stof(Parts[1]);
            const auto Duration = std::stoull(Parts[2]);
            const FVector Direction(std::cos(Yaw * 3.14159265f / 180.f), std::sin(Yaw * 3.14159265f / 180.f), 0);
            auto Buffer = FortAssets::MakeParameters(Runtime, Add);
            const float Scale = 1.f;
            std::memcpy(Buffer.data(), &Direction, sizeof(Direction));
            std::memcpy(Buffer.data() + sizeof(Direction), &Scale, sizeof(Scale));
            Buffer[sizeof(Direction) + sizeof(Scale)] = 1;
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            const auto From = AActor(Pawn).GetActorLocation();
            float PeakSpeed = 0, PeakAcceleration = 0; int Frames = 0;
            bool Jumped = false;
            while (FPlatformMisc::GetTimeMilliseconds() - Start < Duration) {
                Pawn.InvokeFunctionHandle(Add, Buffer.data(), Buffer.size());
                if (Parts.size() > 3 && Parts[3] == "jump" && !Jumped) Jumped = Pawn.InvokeFunction("Jump", nullptr, 0);
                if (!RunGame(4)) { ++TestFailures; return; }
                if (const auto Moving = Pawn.GetObjectProperty("CharacterMovement")) {
                    const auto V = Moving.GetProperty<FVector>("Velocity"), A = Moving.GetProperty<FVector>("Acceleration");
                    PeakSpeed = std::max(PeakSpeed, std::sqrt(V.X * V.X + V.Y * V.Y));
                    PeakAcceleration = std::max(PeakAcceleration, std::sqrt(A.X * A.X + A.Y * A.Y));
                    ++Frames;
                }
            }
            std::printf("  peak speed %.0f, peak acceleration %.0f over %d frames\n", PeakSpeed, PeakAcceleration, Frames);
            const auto To = AActor(Pawn).GetActorLocation();
            const auto Movement = Pawn.GetObjectProperty("CharacterMovement");
            const float Moved = std::sqrt((To.X - From.X) * (To.X - From.X) + (To.Y - From.Y) * (To.Y - From.Y));
            std::printf("  walked %.0f units in %llu ms (MaxWalkSpeed %.0f)\n", Moved, static_cast<unsigned long long>(Duration),
                Movement ? Movement.GetProperty<float>("MaxWalkSpeed") : -1.0f);
            if (Movement) {
                const auto Velocity = Movement.GetProperty<FVector>("Velocity"), Acceleration = Movement.GetProperty<FVector>("Acceleration");
                const auto Pending = Pawn.GetPropertyAddress("ControlInputVector") ? Pawn.GetProperty<FVector>("ControlInputVector") : FVector();
                std::printf("  velocity %.0f,%.0f,%.0f acceleration %.0f,%.0f,%.0f input %.2f,%.2f mode %d root-motion-montage %d\n", Velocity.X, Velocity.Y, Velocity.Z,
                    Acceleration.X, Acceleration.Y, Acceleration.Z, Pending.X, Pending.Y, Movement.GetProperty<uint8>("MovementMode"),
                    Pawn.GetPropertyAddress("RepRootMotion") ? Runtime.GetMemory().Read<uint8>(Pawn.GetPropertyAddress("RepRootMotion")) : -1);
            }
        } else if (Parts[0] == "copy-props" && Parts.size() > 3) {
            // copy-props:<source object>:<target object>:<property,...> copies those properties' raw bytes
            // (plain values, handles and names only: never arrays or strings) from one object to another.
            const auto Source = LiveObject(Parts[1]), Target = LiveObject(Parts[2]);
            if (!Source || !Target) { std::printf("  source=%d target=%d\n", !!Source, !!Target); ++TestFailures; return; }
            for (const auto& Name : Split(Parts[3], ',')) {
                const auto Field = Source.FindProperty(Name);
                const auto From = Source.GetPropertyAddress(Name), To = Target.GetPropertyAddress(Name);
                if (!Field.IsValid() || !From || !To || Field.ElementSize <= 0 || Field.ElementSize > 64) { std::printf("  %s skipped\n", Name.c_str()); continue; }
                std::vector<uint8> Bytes(Field.ElementSize);
                Runtime.GetMemory().ReadRaw(From, Bytes.data(), Bytes.size());
                Runtime.GetMemory().WriteRaw(To, Bytes.data(), Bytes.size());
                std::printf("  %s copied (%d bytes)\n", Name.c_str(), Field.ElementSize);
            }
        } else if (Parts[0] == "jump") {
            std::printf("  jumped=%d\n", LiveObject("pawn").InvokeFunction("Jump", nullptr, 0));
        } else if ((Parts[0] == "equip" || Parts[0] == "build") && Parts.size() > 1) {
            // equip:<item name part> as the quickbar would; build:<Wall|Floor|Stair_W|RoofS>:<pitch>:<yaw>[:<ms>] equips
            // that piece, turns the view, lets the preview settle and places it natively (video capture).
            const auto PC = LiveObject("pc");
            const auto Execute = PC ? PC.FindFunction("ServerExecuteInventoryItem") : FObjectHandle{};
            const std::string Wanted = Parts[0] == "build" ? "BuildingItemData_" + Parts[1] : Parts[1];
            FFortItemEntryView Entry;
            if (PC) for (const auto& Item : FFortInventory{AFortPlayerControllerAthena(PC)}.GetItems())
                if (Item.ItemDefinition && (Parts[0] == "build" ? Item.ItemDefinition.GetName() == Wanted
                                                                : Item.ItemDefinition.GetName().find(Wanted) != std::string::npos)) { Entry = Item; break; }
            if (!Entry.IsValid() || !Execute) { std::printf("  no %s in the inventory\n", Wanted.c_str()); ++TestFailures; return; }
            auto Buffer = FortAssets::MakeParameters(Runtime, Execute);
            std::memcpy(Buffer.data(), &Entry.ItemGuid, sizeof(FGuid));
            PC.InvokeFunctionHandle(Execute, Buffer.data(), Buffer.size());
            if (Parts[0] == "equip" || Parts.size() < 4) { std::printf("  equipped %s\n", Wanted.c_str()); return; }
            FRotator Rotation(std::stof(Parts[2]), std::stof(Parts[3]), 0);
            PC.InvokeFunction("SetControlRotation", &Rotation, sizeof(Rotation));
            if (!RunGame(Parts.size() > 4 ? std::stoull(Parts[4]) : 120)) { ++TestFailures; return; }
            // What a click confirms: the preview's class at its grid-snapped spot, sent through the host's
            // ServerCreateBuildingActor (as test-building-life does).
            Runtime.GetMemory().InvalidateCache();
            const auto Class = PC.GetObjectProperty("CurrentBuildableClass");
            const auto Location = PC.GetProperty<FVector>("LastBuildPreviewGridSnapLoc");
            const auto Snap = PC.GetProperty<FRotator>("LastBuildPreviewGridSnapRot");
            const auto Function = PC.FindFunction("ServerCreateBuildingActor");
            const auto Data = Function ? Runtime.FindPropertyInStruct(Function.GetAddress(), "CreateBuildingData") : decltype(Runtime.FindPropertyInStruct(0, "")){};
            const auto Type = Runtime.FindObject("/Script/FortniteGame.CreateBuildingActorData");
            if (!Class || !Function || !Data.IsValid() || !Type) { std::printf("  no preview class or create function\n"); ++TestFailures; return; }
            const auto Classes = Engine.GetWorld().GetGameState().GetArrayProperty("AllPlayerBuildableClasses");
            uint32 Handle = 0;
            for (; Handle < static_cast<uint32>(Classes.ArrayNum); ++Handle)
                if (Runtime.GetMemory().ReadPointer(Classes.Data + Handle * 8) == Class.GetAddress()) break;
            auto Create = FortAssets::MakeParameters(Runtime, Function);
            const auto Put = [&](const char* Name, const auto& Value) {
                const auto Field = Runtime.FindPropertyInStruct(Type.GetAddress(), Name);
                if (Field.IsValid()) std::memcpy(Create.data() + Data.Offset + Field.Offset, &Value, sizeof(Value));
            };
            Put("BuildingClassHandle", Handle); Put("BuildLoc", Location); Put("BuildRot", Snap);
            PC.InvokeFunctionHandle(Function, Create.data(), Create.size());
            std::printf("  %s %s handle=%u at %.0f,%.0f,%.0f yaw=%.0f\n", Wanted.c_str(), Class.GetName().c_str(), Handle, Location.X, Location.Y, Location.Z, Snap.Yaw);
        } else if (Parts[0] == "target") {
            const auto Actor = CrosshairActor();
            std::printf("  %s\n", Actor ? Actor.GetFullName().c_str() : "<no hit>");
            if (Actor) {
                DumpMembers(Actor.GetClass().GetAddress(), {"Resource", "PlayerPlaced", "Destroyed", "CanBeDamaged"}, Actor.GetAddress());
                float Health = 0; Actor.InvokeFunction("GetHealth", &Health, sizeof(Health));
                std::printf("  health=%.1f\n", Health);
            }
        } else if (Parts[0] == "monitor-damage" || Parts[0] == "monitor-native-damage" || Parts[0] == "monitor-local-damage" || Parts[0] == "monitor-building-events") {
            const bool Events = Parts[0] == "monitor-building-events";
            const bool Native = Parts[0] == "monitor-native-damage" || Parts[0] == "monitor-local-damage";
            const bool Local = Parts[0] == "monitor-local-damage";
            std::map<FRemoteAddress, int32> Channels;
            auto& Bridge = Runtime.GetBridge();
            const auto Actors = Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("BuildingSMActor"));
            for (const auto& Actor : Actors) {
                const auto Slot = Runtime.GetMemory().ReadPointer(Actor.GetAddress()) + (Events ? 67 : Local ? 276 : Native ? 275 : 178) * sizeof(FRemoteAddress);
                if (Channels.contains(Slot)) continue;
                std::printf("  vtable take-damage RVA=0x%llx class=%s\n", Runtime.GetMemory().ReadPointer(Slot) - Runtime.GetImage().GetBaseAddress(), Actor.GetClass().GetName().c_str());
                if (Channels.size() >= 24) continue;
                Channels.emplace(Slot, Bridge.InstallPointerHook(Slot, EHookDispatchMode::Blocking, [Events, Native](const FHookInvocation& Hit) {
                    const auto Object = Runtime.MakeHandle(Hit.IntegerArguments[0]);
                    if (Events) {
                        const auto Function = Runtime.MakeHandle(Hit.IntegerArguments[1]);
                        const auto Name = Function.GetName();
                        if (Name.find("Damage") != std::string::npos || Name.find("Health") != std::string::npos) {
                            std::printf("  event %s: %s parameters=0x%llx\n", Object.GetName().c_str(), Name.c_str(), Hit.IntegerArguments[2]);
                            DumpMembers(Function.GetAddress(), {}, Hit.IntegerArguments[2]);
                        }
                        return FHookResponse::ContinueToOriginal();
                    }
                    std::printf("  hit %s damage=%.1f controller=0x%llx causer=0x%llx\n", Object.GetName().c_str(), Hit.GetFloatArgument(0), Hit.IntegerArguments[Native ? 4 : 2], Hit.IntegerArguments[Native ? 5 : 3]);
                    if (Native) {
                        const auto Controller = Runtime.MakeHandle(Hit.IntegerArguments[4]);
                        const auto Causer = Runtime.MakeHandle(Hit.IntegerArguments[5]);
                        std::printf("  controller=%s causer=%s\n", Controller.GetFullName().c_str(), Causer.GetFullName().c_str());
                    }
                    return FHookResponse::ContinueToOriginal();
                }));
            }
            uint8 FireMode = 0;
            if (Native) LiveObject("pawn").InvokeFunction("PawnStartFire", &FireMode, sizeof(FireMode));
            Bridge.EndGameThreadHold();
            std::printf("  MONITOR READY\n"); std::fflush(stdout);
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            while (FPlatformMisc::GetTimeMilliseconds() - Start < 15000) {
                Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1);
            }
            Bridge.BeginGameThreadHold(5000);
            if (Native) LiveObject("pawn").InvokeFunction("PawnStopFire", &FireMode, sizeof(FireMode));
            for (const auto& [Slot, Channel] : Channels) Bridge.RemoveHook(Channel);
        } else if (Parts[0] == "test-resource-limit" && Parts.size() > 1) {
            const int32 Type = std::stoi(Parts[1]);
            if (Type < 0 || Type > 2) return;
            const FFortInventory Inventory(AFortPlayerControllerAthena(LiveObject("pc")));
            int32 Added = 0, Extra = 0;
            const bool Filled = Inventory.AddResource(static_cast<EFortResourceType>(Type), 100000, &Added);
            const bool Overflow = Inventory.AddResource(static_cast<EFortResourceType>(Type), 1, &Extra);
            std::printf("  filled=%d added=%d overflow=%d extra=%d\n", Filled, Added, Overflow, Extra);
            for (int32 Index = 0; Index < Inventory.GetItemCount(); ++Index) {
                const auto Entry = Inventory.GetItemAt(Index);
                std::printf("  inventory %s = %d\n", Entry.ItemDefinition.GetName().c_str(), Entry.Count);
            }
        } else if (Parts[0] == "test-damage-overlay") {
            const auto Pawn = LiveObject("pawn"), PC = LiveObject("pc");
            if (!Pawn || !PC) { ++TestFailures; return; }
            const auto World = Engine.GetWorld();
            const auto Class = Runtime.FindClass("PBWA_W1_Solid_C");
            const auto Position = AActor(Pawn).GetActorLocation();
            const auto Transform = FTransform::FromLocation(Position + FVector(200, 0, -88));
            const auto Building = World.BeginDeferredSpawnActor(Class, Transform);
            if (!Building || !World.FinishSpawningActor(Building, Transform)) { ++TestFailures; return; }
            struct { FRemoteAddress Owner; FRemoteAddress Controller; uint8 Animations = 0; uint8 Pad[7]{}; } Init{Building.GetAddress(), PC.GetAddress()};
            Building.SetBoolProperty("bPlayerPlaced", true);
            Building.InvokeFunction("InitializeKismetSpawnedBuildingActor", &Init, sizeof(Init));
            float Before = 0, After = 0;
            Building.InvokeFunction("GetHealth", &Before, sizeof(Before));
            // The AI damage helper deliberately accepts only bot controllers.
            // Use the retained native building-health setter for this local fixture.
            const auto HealthFunction = Building.FindFunction("ForceBuildingHealth");
            const auto HealthFlags = HealthFunction.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags;
            const uint32 OriginalFlags = Runtime.GetMemory().Read<uint32>(HealthFlags);
            float TargetHealth = Before * 0.5f;
            Runtime.GetMemory().Write<uint32>(HealthFlags, OriginalFlags & ~4u);
            const bool Damaged = Building.InvokeFunctionHandle(HealthFunction, &TargetHealth, sizeof(TargetHealth));
            Runtime.GetMemory().Write<uint32>(HealthFlags, OriginalFlags);
            Building.InvokeFunction("GetHealth", &After, sizeof(After));
            Building.InvokeFunction("SnapDmgVisualsToCurrentHealth");
            // Verified native creator, also invoked from damage visual state
            // transitions. Exercising it directly covers the first-hit path.
            Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x2ce9d00, {Building.GetAddress()});
            const auto Overlay = Building.GetObjectProperty("DamageOverlayComponent");
            const auto Mesh = Building.GetObjectProperty("StaticMeshComponent");
            const bool Patched = Runtime.GetMemory().Read<uint8>(Runtime.GetImage().GetBaseAddress() + 0x2ce9d00) == 0xc3;
            const bool Passed = Patched && !Overlay && Mesh && Mesh.GetBoolProperty("bVisible") &&
                !Mesh.GetBoolProperty("bHiddenInGame") && Damaged && After > 0 && After < Before;
            std::printf("  damage overlay health=%.0f -> %.0f mesh=%s overlay=%s patch=%d %s\n", Before, After,
                Mesh.GetObjectProperty("StaticMesh").GetName().c_str(), Overlay.GetName().c_str(), Patched, Passed ? "PASS" : "FAIL");
            AActor(Building).DestroyActor();
            if (!Passed) ++TestFailures;
        } else if (Parts[0] == "damage-overlay-state") {
            const auto Pawn = LiveObject("pawn");
            const auto Position = AActor(Pawn).GetActorLocation();
            for (const auto& Building : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("BuildingSMActor"))) {
                const auto Overlay = Building.GetObjectProperty("DamageOverlayComponent");
                if (!Overlay || FVector::Distance2D(Position, AActor(Building).GetActorLocation()) > 2000) continue;
                float Health = 0; Building.InvokeFunction("GetHealth", &Health, sizeof(Health));
                std::printf("  %s health=%.0f visual=%u overlay=%s\n", Building.GetPathName().c_str(), Health,
                    Building.GetProperty<uint8>("DamageVisualsState"), Overlay.GetPathName().c_str());
                DumpMembers(Overlay.GetClass().GetAddress(), {"StaticMesh", "OverrideMaterials", "CustomPrimitiveData", "Visible", "Hidden", "Depth", "MainPass"}, Overlay.GetAddress());
                struct { int32 Index = 0; uint32 Pad = 0; FRemoteAddress Material = 0; } Get;
                Overlay.InvokeFunction("GetMaterial", &Get, sizeof(Get));
                std::printf("  material=%s\n", Runtime.MakeHandle(Get.Material).GetPathName().c_str());
            }
        } else if (Parts[0] == "test-hit-wobble") {
            // One pickaxe swing at the building under the crosshair. The hit
            // wobble is custom primitive data 23-25 on each animating mesh: it
            // must stay zero at Low material quality (the Mac Low shaders draw it
            // black) and move at Medium/High.
            const auto Pawn = LiveObject("pawn");
            const auto Building = CrosshairActor();
            const auto State = Building ? Building.GetPropertyAddress("DamageVisualsState") : 0;
            if (!State) { std::printf("  no building under the crosshair\n"); ++TestFailures; return; }
            const auto& Memory = Runtime.GetMemory();
            auto& Bridge = Runtime.GetBridge();
            const auto Base = Runtime.GetImage().GetBaseAddress();
            const int32 Quality = static_cast<int32>(Bridge.CallFunction(Base + 0x6b871b0, {}));
            const bool Patched = Memory.Read<uint16>(Base + 0x2ce7338) == 0xb848;
            float Before = 0, After = 0;
            Building.InvokeFunction("GetHealth", &Before, sizeof(Before));
            std::printf("  building=%s health=%.0f quality=%d patched=%d\n", Building.GetFullName().c_str(), Before, Quality, Patched);
            // The meshes of every building whose wobble starts, read without the game thread.
            std::vector<FObjectHandle> Meshes;
            for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("BuildingSMActor")))
                if (FVector::Distance2D(AActor(Actor).GetActorLocation(), AActor(Building).GetActorLocation()) < 2000)
                    if (const auto Mesh = Actor.GetObjectProperty("StaticMeshComponent")) Meshes.push_back(Mesh);
            const auto Wobble = [&](const FObjectHandle& Mesh) {
                const auto Data = Memory.Read<FScriptArrayView>(Mesh.GetPropertyAddress("CustomPrimitiveDataInternal"));
                float Length = 0;
                for (int32 Index = 23; Index <= 25 && Index < Data.ArrayNum; ++Index) {
                    const float Value = Memory.Read<float>(Data.Data + Index * 4);
                    Length += Value * Value;
                }
                return std::sqrt(Length);
            };
            uint8 FireMode = 0;
            Pawn.InvokeFunction("PawnStartFire", &FireMode, sizeof(FireMode));
            Bridge.EndGameThreadHold();
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            const uint64 Duration = Parts.size() > 1 ? std::stoull(Parts[1]) : 3000;
            const std::string Shot = Parts.size() > 2 ? Parts[2] : std::string();
            float Largest = 0;
            uint64 Animating = 0;
            bool Firing = true, Captured = Shot.empty();
            for (uint8 Last = Memory.Read<uint8>(State); FPlatformMisc::GetTimeMilliseconds() - Start < Duration;) {
                Bridge.ServicePendingHooks();
                FPlatformMisc::SleepMilliseconds(20);
                const auto Now = FPlatformMisc::GetTimeMilliseconds();
                if (Firing && Now - Start > 300) { // one swing
                    Bridge.BeginGameThreadHold(5000);
                    Pawn.InvokeFunction("PawnStopFire", &FireMode, sizeof(FireMode));
                    Bridge.EndGameThreadHold();
                    Firing = false;
                }
                for (const auto& Mesh : Meshes) Largest = std::max(Largest, Wobble(Mesh));
                const uint8 Current = Memory.Read<uint8>(State);
                if (Current != Last) std::printf("  +%llums damage visuals state=%u wobble=%.2f\n", Now - Start, Current, Largest);
                if (Current == 1 && !Animating) Animating = Now;
                Last = Current;
                // PROBE_WINDOW (a CGWindowID) captures only the game window.
                if (Animating && !Captured && Now - Animating > 250) {
                    const char* Window = std::getenv("PROBE_WINDOW");
                    std::system(("/usr/sbin/screencapture -x -o " + (Window ? "-l" + std::string(Window) + " " : std::string()) + "'" + Shot + "'").c_str());
                    std::printf("  screenshot %s (state=%u)\n", Shot.c_str(), Memory.Read<uint8>(State));
                    Captured = true;
                }
            }
            Bridge.BeginGameThreadHold(5000);
            if (Firing) Pawn.InvokeFunction("PawnStopFire", &FireMode, sizeof(FireMode));
            Building.InvokeFunction("GetHealth", &After, sizeof(After));
            const bool Hit = After < Before && Animating;
            const bool Passed = Hit && Patched && (Quality == 0 ? Largest == 0 : Largest > 0);
            std::printf("  health %.0f -> %.0f, largest wobble %.2f across %zu meshes %s\n", Before, After, Largest, Meshes.size(), Passed ? "PASS" : "FAIL");
            if (!Passed) ++TestFailures;
        } else if (Parts[0] == "cpd" && Parts.size() > 3) {
            // cpd:<index>:<value>[:<index>:<value>...]:<png> writes custom primitive
            // data on the building under the crosshair, captures the game window,
            // then restores the previous values.
            const auto Building = CrosshairActor();
            const auto Mesh = Building ? Building.GetObjectProperty("StaticMeshComponent") : FObjectHandle{};
            if (!Mesh) { std::printf("  no building under the crosshair\n"); ++TestFailures; return; }
            const auto& Memory = Runtime.GetMemory();
            const auto Read = [&](int32 Index) {
                const auto Data = Memory.Read<FScriptArrayView>(Mesh.GetPropertyAddress("CustomPrimitiveDataInternal"));
                return Index < Data.ArrayNum ? Memory.Read<float>(Data.Data + Index * 4) : 0.0f;
            };
            const auto Write = [&](int32 Index, float Value) {
                struct { int32 Index; float Value; } Parameters{Index, Value};
                Mesh.InvokeFunction("SetCustomPrimitiveDataFloat", &Parameters, sizeof(Parameters));
            };
            std::vector<std::pair<int32, float>> Previous;
            for (size_t Part = 1; Part + 2 < Parts.size(); Part += 2) { // index:value pairs, then the PNG path
                const int32 Index = std::stoi(Parts[Part]);
                Previous.emplace_back(Index, Read(Index));
                Write(Index, std::stof(Parts[Part + 1]));
                std::printf("  %s cpd%d %g -> %g\n", Building.GetName().c_str(), Index, Previous.back().second, Read(Index));
            }
            auto& Bridge = Runtime.GetBridge();
            Bridge.EndGameThreadHold();
            FPlatformMisc::SleepMilliseconds(600);
            const char* Window = std::getenv("PROBE_WINDOW");
            std::system(("/usr/sbin/screencapture -x -o " + (Window ? "-l" + std::string(Window) + " " : std::string()) + "'" + Parts.back() + "'").c_str());
            Bridge.BeginGameThreadHold(5000);
            for (const auto& [Index, Value] : Previous) Write(Index, Value);
            std::printf("  restored %zu values\n", Previous.size());
        } else if (Parts[0] == "test-harvesting") {
            const auto Pawn = LiveObject("pawn");
            if (!Pawn) { std::printf("  no possessed pawn\n"); return; }
            const bool WasDamageable = Pawn.GetBoolProperty("bCanBeDamaged");
            Pawn.SetBoolProperty("bCanBeDamaged", false);
            FFortHarvesting Harvesting;
            Harvesting.Initialize(Engine); Harvesting.RefreshHooks(Engine.GetWorld());
            uint8 FireMode = 0;
            LiveObject("pawn").InvokeFunction("PawnStartFire", &FireMode, sizeof(FireMode));
            auto& Bridge = Runtime.GetBridge();
            Bridge.EndGameThreadHold();
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            const uint64 Duration = Parts.size() > 1 ? std::stoull(Parts[1]) : 5000;
            while (FPlatformMisc::GetTimeMilliseconds() - Start < Duration) { Bridge.ServicePendingHooks(); FPlatformMisc::SleepMilliseconds(1); }
            Bridge.BeginGameThreadHold(5000);
            LiveObject("pawn").InvokeFunction("PawnStopFire", &FireMode, sizeof(FireMode));
            Harvesting.Shutdown();
            Pawn.SetBoolProperty("bCanBeDamaged", WasDamageable);
            const FFortInventory Inventory(AFortPlayerControllerAthena(LiveObject("pc")));
            for (int32 Index = 0; Index < Inventory.GetItemCount(); ++Index) {
                const auto Entry = Inventory.GetItemAt(Index);
                std::printf("  inventory %s = %d\n", Entry.ItemDefinition.GetName().c_str(), Entry.Count);
            }
        } else if (Parts[0] == "monitor-resource") {
            const auto PC = LiveObject("pc");
            const auto Slot = Runtime.GetMemory().ReadPointer(PC.GetAddress()) + 536 * sizeof(FRemoteAddress);
            std::printf("  implementation RVA=0x%llx\n", Runtime.GetMemory().ReadPointer(Slot) - Runtime.GetImage().GetBaseAddress());
            auto& Bridge = Runtime.GetBridge();
            const auto Channel = Bridge.InstallPointerHook(Slot, EHookDispatchMode::Blocking, [](const FHookInvocation& Hit) {
                std::printf("  resource report: building=0x%llx type=%llu count=%llu destroyed=%llu weakspot=%llu\n",
                    Hit.IntegerArguments[1], Hit.IntegerArguments[2], Hit.IntegerArguments[3], Hit.IntegerArguments[4], Hit.IntegerArguments[5]);
                return FHookResponse::ContinueToOriginal();
            });
            uint8 FireMode = 0;
            LiveObject("pawn").InvokeFunction("PawnStartFire", &FireMode, sizeof(FireMode));
            Bridge.EndGameThreadHold();
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            while (FPlatformMisc::GetTimeMilliseconds() - Start < 15000) {
                Bridge.ServicePendingHooks();
                FPlatformMisc::SleepMilliseconds(1);
            }
            Bridge.BeginGameThreadHold(5000);
            LiveObject("pawn").InvokeFunction("PawnStopFire", &FireMode, sizeof(FireMode));
            Bridge.RemoveHook(Channel);
        } else if (Parts[0] == "monitor-pawn") {
            const auto Pawn = LiveObject("pawn");
            const auto Movement = LiveObject("movement");
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            Runtime.GetBridge().EndGameThreadHold();
            while (FPlatformMisc::GetTimeMilliseconds() - Start < 20000) {
                const auto Position = AActor(Pawn).GetActorLocation();
                const auto Velocity = Movement.GetProperty<FVector>("Velocity");
                std::printf("  t=%llu position=%.1f,%.1f,%.1f velocity=%.1f,%.1f,%.1f maxspeed=%.1f jumpTime=%.3f\n",
                    FPlatformMisc::GetTimeMilliseconds() - Start, Position.X, Position.Y, Position.Z,
                    Velocity.X, Velocity.Y, Velocity.Z, Movement.GetProperty<float>("MaxWalkSpeed"), Pawn.GetProperty<float>("JumpLastActivatedTime"));
                FPlatformMisc::SleepMilliseconds(100);
            }
            Runtime.GetBridge().BeginGameThreadHold(5000);
        } else if (Parts[0] == "object-call" && Parts.size() > 1) {
            // Calls a native function at an RVA and names the object it returns. Arguments:
            // a live object (pc, pawn, 0x… address…) or an integer, e.g. object-call:39d6740:pc:1.
            if (std::stoull(Parts[1], nullptr, 16) < 0x1000) { std::printf("  refusing RVA %s\n", Parts[1].c_str()); ++TestFailures; return; }
            std::vector<uint64> Arguments;
            for (size_t Index = 2; Index < Parts.size(); ++Index) {
                const bool Number = !Parts[Index].empty() && std::all_of(Parts[Index].begin(), Parts[Index].end(), [](char C) { return C >= '0' && C <= '9'; });
                Arguments.push_back(Number ? std::stoull(Parts[Index]) : LiveObject(Parts[Index]).GetAddress());
            }
            const auto Result = Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + std::stoull(Parts[1], nullptr, 16), Arguments);
            std::printf("  0x%llx = %s\n", Result, Runtime.MakeHandle(Result).GetFullName().c_str());
        } else if (Parts[0] == "console" && Parts.size() > 1) {
            const auto Viewport = Engine.GetGameViewportClient();
            std::printf("  executed=%d\n", Viewport && UWorld(Viewport).ExecuteConsoleCommand(Command.substr(8)));
        } else if (Parts[0] == "test-quality-settings") {
            TestQualitySettings();
        } else if (Parts[0] == "return-to-menu") {
            std::printf("  requested=%d\n", AFortPlayerControllerAthena(LiveObject("pc")).ClientReturnToMainMenu());
        } else if (Parts[0] == "invoke" && Parts.size() > 2) {
            const auto Object = LiveObject(Parts[1]);
            std::printf("  called=%d\n", Object && Object.InvokeFunction(Parts[2]));
        } else if (Parts[0] == "sync-vehicle-hud") {
            FFortLocalVehicleHUD HUD;
            std::printf("  synchronized=%d\n", HUD.Refresh(LiveObject("pc")));
        } else if (Parts[0] == "test-death-ui" && Parts.size() > 2) {
            AFortPlayerControllerAthena Controller(LiveObject("pc"));
            const auto Pawn = Controller.GetPawn();
            if (!IsFinalPlayerDeath(bool(Pawn), Pawn ? Pawn.GetHealth() : 0.0f,
                Pawn && Pawn.GetObject().GetBoolProperty("bIsDBNO"),
                Controller.GetObject().GetBoolProperty("bClientNotifiedOfPawnDied"))) {
                std::printf("  player is not eliminated; refusing\n"); return;
            }
            Controller.SendMatchResult(std::stoi(Parts[1]), std::stoi(Parts[2]), false);
            std::printf("  spectating=%d\n", Controller.EnterSpectating());
        } else if (Parts[0] == "dress-and-equip") {
            FPlayerBootstrapSettings Settings;
            if (Parts.size() > 1) Settings.Cosmetics.Ids["Character"] = Parts[1];
            if (Parts.size() != 1 && Parts.size() != 2 && Parts.size() != 4) {
                std::printf("  usage: dress-and-equip[:Character[:Channel:Style]]\n"); ++TestFailures; return;
            }
            if (Parts.size() == 4) Settings.Cosmetics.Variants["Character"][Parts[2]] = Parts[3];
            FFortPlayerBootstrap Bootstrap;
            Bootstrap.Initialize(Engine, Settings);
            const AFortPlayerControllerAthena Controller(LiveObject("pc"));
            std::printf("  cosmetics=%d loadout=%d\n", Bootstrap.ApplyCosmetics(Controller), Bootstrap.ApplyStartingLoadout(Controller));
        } else if (Parts[0] == "grant-athena") {
            FFortAbilityGrantor Grantor;
            Grantor.Initialize(Engine);
            std::printf("  granted=%d\n", Grantor.ApplyAthenaAbilities(AFortPlayerPawnAthena(LiveObject("pawn"))));
        } else if (Parts[0] == "grant-ability" && Parts.size() > 1) {
            const auto ASC = LiveObject("asc");
            const auto Class = Runtime.FindClass(Parts[1]);
            if (!ASC || !Class) { std::printf("  missing ASC or class\n"); return; }
            const auto Spec = Runtime.AcquireScratch(0xc0);
            const int32 Input = Parts.size() > 2 ? std::stoi(Parts[2]) : -1;
            const auto Base = Runtime.GetImage().GetBaseAddress();
            Runtime.GetBridge().CallFunction(Base + 0x60c950, {Spec, Class.GetAddress(), 1, static_cast<uint64>(Input), 0});
            const auto Handle = Runtime.GetBridge().CallFunction(Base + 0x5ac620, {ASC.GetAddress(), Spec});
            std::printf("  handle=%d successful=%d\n", static_cast<int32>(Handle), Runtime.GetBridge().WasLastCallSuccessful());
        } else if (Parts[0] == "array" && Parts.size() > 2) {
            const auto Object = LiveObject(Parts[1]);
            const auto Array = Object.GetArrayProperty(Parts[2]);
            std::printf("  count=%d\n", Array.ArrayNum);
            for (int32 Index = 0; Index < Array.ArrayNum && Index < 64; ++Index) {
                const auto Entry = Object.GetArrayElementAsObject(Parts[2], Index);
                std::printf("  [%d] %s\n", Index, Entry ? Entry.GetFullName().c_str() : "<none>");
            }
        } else if (Parts[0] == "squad-state") {
            // Read-only: what the squad panel at the top left draws from (GameMemberInfoArray, the squad map, player states).
            const auto GameState = Engine.GetWorld().GetGameState();
            const auto& Memory = Runtime.GetMemory();
            const auto EntryType = Runtime.FindObject("/Script/FortniteGame.GameMemberInfo");
            const auto ListType = Runtime.FindObject("/Script/FortniteGame.GameMemberInfoArray");
            const int32 EntrySize = EntryType ? Memory.Read<int32>(EntryType.GetAddress() + Layout.UStruct_PropertiesSize) : 0;
            const auto SquadField = EntryType ? Runtime.FindPropertyInStruct(EntryType.GetAddress(), "SquadId") : FPropertyInfo();
            const auto TeamField = EntryType ? Runtime.FindPropertyInStruct(EntryType.GetAddress(), "TeamIndex") : FPropertyInfo();
            const auto IdField = EntryType ? Runtime.FindPropertyInStruct(EntryType.GetAddress(), "MemberUniqueId") : FPropertyInfo();
            const auto MembersField = ListType ? Runtime.FindPropertyInStruct(ListType.GetAddress(), "Members") : FPropertyInfo();
            const auto List = GameState ? GameState.GetPropertyAddress("GameMemberInfoArray") : 0;
            if (List && MembersField.IsValid() && EntrySize > 0) {
                const auto Array = Memory.Read<FScriptArrayView>(List + MembersField.Offset);
                std::printf("  GameMemberInfoArray: %d entries (entry %d bytes)\n", Array.ArrayNum, EntrySize);
                for (int32 Index = 0; Index < Array.ArrayNum && Index < 110; ++Index) {
                    const auto Entry = Array.Data + static_cast<uint64>(Index) * EntrySize;
                    std::printf("  [%d] repId=%d squad=%u team=%u id=0x%llx\n", Index, Memory.Read<int32>(Entry), Memory.Read<uint8>(Entry + SquadField.Offset),
                        Memory.Read<uint8>(Entry + TeamField.Offset), static_cast<unsigned long long>(Memory.ReadPointer(Entry + IdField.Offset + 0x8)));
                }
            } else std::printf("  GameMemberInfoArray not found\n");
            {
                // GetSquadMemberPlayerStates (0x28d4020): a sparse array at +0x1578 indexed by squad id, each a TArray of
                // TWeakObjectPtr<player state> (object index, serial); allocation bits at +0x1588 (or heap +0x1598), count +0x15a0.
                const auto Squads = GameState.GetAddress();
                const auto Data = Memory.ReadPointer(Squads + 0x1578);
                const int32 Count = Memory.Read<int32>(Squads + 0x15a0);
                const auto HeapBits = Memory.ReadPointer(Squads + 0x1598);
                const auto Bits = HeapBits ? HeapBits : Squads + 0x1588;
                std::printf("  squad map: %d slots\n", Count);
                for (int32 Squad = 0; Data && Squad < Count && Squad < 256; ++Squad) {
                    if (!(Memory.Read<uint32>(Bits + (Squad >> 5) * 4) & (1u << (Squad & 31)))) continue;
                    const auto Members = Memory.Read<FScriptArrayView>(Data + static_cast<uint64>(Squad) * 16);
                    std::printf("  squad %d: %d members", Squad, Members.ArrayNum);
                    for (int32 Member = 0; Member < Members.ArrayNum && Member < 8; ++Member)
                        std::printf(" [index %d serial %d]", Memory.Read<int32>(Members.Data + Member * 8), Memory.Read<int32>(Members.Data + Member * 8 + 4));
                    std::printf("\n");
                }
            }
            const auto Players = GameState.GetArrayProperty("PlayerArray");
            for (int32 Index = 0; Index < Players.ArrayNum && Index < 110; ++Index) {
                const auto PlayerState = GameState.GetArrayElementAsObject("PlayerArray", Index);
                if (!PlayerState) continue;
                std::printf("  (object index %d)", Memory.Read<int32>(PlayerState.GetAddress() + 0xc));
                const auto IdAddress = PlayerState.GetPropertyAddress("UniqueId");
                std::printf("  %s name=%s squad=%u team=%u id=0x%llx\n", PlayerState.GetName().c_str(), AFortPlayerStateAthena(PlayerState).GetPlayerName().c_str(),
                    PlayerState.HasProperty("SquadId") ? PlayerState.GetProperty<uint8>("SquadId") : 255,
                    PlayerState.HasProperty("TeamIndex") ? PlayerState.GetProperty<uint8>("TeamIndex") : 255,
                    static_cast<unsigned long long>(IdAddress ? Memory.ReadPointer(IdAddress + 0x8) : 0));
            }
        } else if (Parts[0] == "sync-map-rendering") {
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            const auto Changed = RefreshApolloMapRendering(Engine.GetWorld());
            bool bHLODsDone = false;
            const auto Resumed = ResumeFoundationHLODTransitions(Engine.GetWorld(), &bHLODsDone);
            std::printf("  corrected %d foundation proxies, resumed %d paused HLODs (done=%d) in %llu ms\n", Changed, Resumed, bHLODsDone,
                FPlatformMisc::GetTimeMilliseconds() - Start);
        } else if (Parts[0] == "test-map-startup") {
            const auto Tick = Runtime.GetImage().GetBaseAddress() + 0x875ff40;
            const uint8 Jump[] = {0xff, 0x25, 0, 0, 0, 0};
            uint8 Entry[sizeof(Jump)]{};
            if (!Runtime.GetMemory().ReadRaw(Tick, Entry, sizeof(Entry)) || std::memcmp(Entry, Jump, sizeof(Jump))) {
                std::printf("  map recovery hook is missing; restart with the current redirect library\n");
                ++TestFailures; return;
            }
            // The crash is null+0x3a0 after a zoom change. An empty Slate map
            // fixture has neither a world nor an inner map and a cached zoom of
            // zero. The original tick would crash; recovery must retry safely.
            const auto Widget = Runtime.AcquireScratch(0x460);
            uint8 Empty[0x460]{};
            bool Passed = Widget && Runtime.GetMemory().WriteRaw(Widget, Empty, sizeof(Empty));
            for (int32 I = 0; Passed && I < 5; ++I) {
                Runtime.GetBridge().CallFunction(Tick, {Widget, 0});
                Passed = Runtime.GetBridge().WasLastCallSuccessful() &&
                    !Runtime.GetMemory().ReadPointer(Widget + 0x448) && Runtime.GetMemory().Read<float>(Widget + 0x458) == 0.0f;
            }
            std::printf("  pre-world map ticks=%s (null child, pending zoom retained)\n", Passed ? "PASS" : "FAIL");
            if (!Passed) ++TestFailures;
        } else if (Parts[0] == "sync-minimap") {
            FFortLocalMinimap Minimap;
            Minimap.Refresh(Engine.GetWorld());
            const auto GameState = Engine.GetWorld().GetGameState();
            const auto Manager = GameState.GetObjectProperty("UIMapManager");
            std::printf("  storm=%d island=%d\n", static_cast<bool>(GameState.GetObjectProperty("MinimapBackgroundMID")),
                Manager && Manager.GetObjectProperty("MapMaterialMID"));
        } else if (Parts[0] == "netmode") {
            const auto Driver = Engine.GetWorld().GetNetDriver().GetObject();
            if (Driver) {
                const auto Function = Driver.GetVirtualFunction(111);
                std::printf("  NetDriver::IsServer RVA=0x%llx value=%llu\n", Function - Runtime.GetImage().GetBaseAddress(),
                    Runtime.GetBridge().CallFunction(Function, {Driver.GetAddress()}) & 0xff);
            }
            const auto Library = Runtime.GetClassDefaultObject("KismetSystemLibrary");
            for (const auto Function : {"IsDedicatedServer", "IsServer", "IsStandalone"}) {
                struct { FRemoteAddress World; uint8 Value; uint8 Padding[7]; } Parameters{Engine.GetWorld().GetAddress(), 0, {}};
                const bool Called = Library.InvokeFunction(Function, &Parameters, sizeof(Parameters));
                std::printf("  %s: called=%d value=%d\n", Function, Called, Parameters.Value);
            }
        } else if (Parts[0] == "levels" || Parts[0] == "levelactors") {
            const auto Levels = Engine.GetWorld().GetObject().GetArrayProperty("StreamingLevels");
            int Loaded = 0, Visible = 0;
            for (int Index = 0; Index < Levels.ArrayNum; ++Index) {
                const auto Level = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Levels.Data + Index * sizeof(FRemoteAddress)));
                const auto Data = Level.GetObjectProperty("LoadedLevel");
                const auto Name = Data ? Data.GetFullName() : Level.GetNameProperty("PackageNameToLoad");
                uint8 IsVisible = 0;
                Level.InvokeFunction("IsLevelVisible", &IsVisible, sizeof(IsVisible));
                Loaded += bool(Data); Visible += bool(IsVisible);
                if (Parts.size() < 2 || Name.find(Parts[1]) == std::string::npos) continue;
                std::printf("  %s loaded=%d visible=%d actors=%d\n", Name.c_str(), bool(Data), IsVisible,
                    Data ? Runtime.GetMemory().Read<int32>(Data.GetAddress() + 0xa0) : 0);
                if (Data && Parts[0] == "levelactors") {
                    const auto Actors = Runtime.GetMemory().Read<FScriptArrayView>(Data.GetAddress() + 0x98);
                    const int Limit = Parts.size() > 2 ? std::max(std::stoi(Parts[2]), 0) : 12;
                    for (int A = 0, Printed = 0; A < Actors.ArrayNum && Printed < Limit; ++A) {
                        const auto Actor = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Actors.Data + A * sizeof(FRemoteAddress)));
                        if (!Actor || !Actor.IsA("BuildingSMActor")) continue;
                        ++Printed;
                        const auto Mesh = Actor.GetObjectProperty("StaticMeshComponent");
                        std::printf("    %s hidden=%d collision=%d mesh=%s visible=%d\n", Actor.GetFullName().c_str(),
                            Actor.GetBoolProperty("bHidden"), Actor.GetBoolProperty("bActorEnableCollision"),
                            Mesh ? Mesh.GetName().c_str() : "<none>", Mesh ? Mesh.GetBoolProperty("bVisible") : 0);
                        const auto Location = AActor(Actor).GetActorLocation();
                        std::printf("    location=%f,%f,%f\n", Location.X, Location.Y, Location.Z);
                        if (Mesh) {
                            DumpMembers(Mesh.GetClass().GetAddress(), {"StaticMesh", "MinDrawDistance", "MaxDrawDistance", "LODParentPrimitive", "bHiddenInGame"}, Mesh.GetAddress());
                            const auto Parent = Mesh.GetObjectProperty("LODParentPrimitive");
                            if (Parent) {
                                DumpMembers(Parent.GetClass().GetAddress(), {"MinDrawDistance", "MaxDrawDistance", "bHiddenInGame"}, Parent.GetAddress());
                                const auto Owner = Parent.GetOuter();
                                if (Owner) DumpMembers(Owner.GetClass().GetAddress(), {"DrawDistance", "LODLevel", "bHidden"}, Owner.GetAddress());
                            }
                        }
                    }
                }
            }
            std::printf("  %d streaming levels: loaded=%d visible=%d\n", Levels.ArrayNum, Loaded, Visible);
        } else if (Parts[0] == "warmup-foundations") {
            for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("BuildingFoundation"))) {
                const auto Level = Actor.GetNameProperty("LevelToStream");
                if (Level.find("Lobby") == std::string::npos && Actor.GetName().find("Lobby") == std::string::npos) continue;
                const auto Position = AActor(Actor).GetActorLocation();
                std::printf("  %s level=%s at %.0f,%.0f,%.0f\n", Actor.GetFullName().c_str(), Level.c_str(), Position.X, Position.Y, Position.Z);
                DumpMembers(Actor.GetClass().GetAddress(), {"dynamic", "stream", "enabled"}, Actor.GetAddress());
                if (Parts.size() > 1 && Parts[1] == "enable") {
                    FFortPlayerBootstrap Bootstrap;
                    Bootstrap.Initialize(Engine, {});
                    std::printf("  ready=%d\n", Bootstrap.PrepareWarmupIsland());
                }
            }
        } else if (Parts[0] == "foundations") {
            const auto World = Engine.GetWorld();
            const auto Position = AActor(LiveObject("pawn")).GetActorLocation();
            std::vector<std::pair<float, FObjectHandle>> Objects;
            for (const auto& Object : World.GetAllActorsOfClass(Runtime.FindClass("BuildingFoundation"))) {
                const auto Location = AActor(Object).GetActorLocation();
                const float X = Location.X - Position.X, Y = Location.Y - Position.Y;
                Objects.emplace_back(X * X + Y * Y, Object);
            }
            std::sort(Objects.begin(), Objects.end(), [](const auto& A, const auto& B) { return A.first < B.first; });
            const auto Limit = Parts.size() > 1 ? std::max(std::stoi(Parts[1]), 0) : 8;
            std::printf("  %zu placed foundations; pawn at %f,%f,%f\n", Objects.size(), Position.X, Position.Y, Position.Z);
            for (int Index = 0; Index < Limit && Index < static_cast<int>(Objects.size()); ++Index) {
                const auto& Object = Objects[Index].second;
                std::printf("  %s; streamed=%d\n", Object.GetFullName().c_str(), Object.GetBoolProperty("bServerStreamedInLevel"));
                DumpMembers(Object.GetClass().GetAddress(), {"LevelToStream", "LevelStreamInfo", "DynamicFoundation"}, Object.GetAddress());
                const auto Level = Object.GetObjectProperty("LevelStreamInfo");
                if (Level) DumpMembers(Level.GetClass().GetAddress(), {"bShouldBeLoaded", "bShouldBeVisible", "LoadedLevel"}, Level.GetAddress());
            }
        } else if (Parts[0] == "foundation-audit") {
            // Read-only: every placed foundation grouped by its enable and streaming state.
            const auto World = Engine.GetWorld();
            const size_t Limit = Parts.size() > 1 ? std::max(std::stoi(Parts[1]), 0) : 6;
            const auto Type = Runtime.FindObject("/Script/FortniteGame.DynamicBuildingFoundationRepData");
            const auto RepEnabled = Type ? Runtime.FindPropertyInStruct(Type.GetAddress(), "EnabledState") : FPropertyInfo();
            std::map<std::string, std::vector<FObjectHandle>> Groups;
            const auto Foundations = World.GetAllActorsOfClass(Runtime.FindClass("BuildingFoundation"));
            for (const auto& Object : Foundations) {
                const auto Data = Object.GetPropertyAddress("DynamicFoundationRepData");
                const int Rep = Data && RepEnabled.IsValid() ? Runtime.GetMemory().Read<uint8>(Data + RepEnabled.Offset) : -1;
                const auto Level = Object.GetObjectProperty("LevelStreamInfo");
                const auto Loaded = Level ? Level.GetObjectProperty("LoadedLevel") : FObjectHandle();
                const char* Stream = !Level ? "none" : !Loaded ? "unloaded" : Loaded.GetBoolProperty("bIsVisible") ? "visible" : "hidden";
                char Key[160];
                std::snprintf(Key, sizeof(Key), "conditional=%d enabled=%d rep=%d dyn=%d type=%d showhlod=%d level=%s stream=%s",
                    Object.GetBoolProperty("bConditionalFoundation"), Object.GetProperty<uint8>("FoundationEnabledState"), Rep,
                    Object.GetProperty<uint8>("DynamicFoundationType"), Object.GetProperty<uint8>("FoundationType"),
                    Object.GetBoolProperty("bShowHLODWhenDisabled"), Object.GetNameProperty("LevelToStream") == "None" ? "no" : "yes", Stream);
                Groups[Key].push_back(Object);
            }
            std::printf("  %zu placed foundations in %zu groups\n", Foundations.size(), Groups.size());
            for (const auto& [Key, Objects] : Groups) {
                std::printf("  [%zu] %s\n", Objects.size(), Key.c_str());
                for (size_t Index = 0; Index < std::min(Objects.size(), Limit); ++Index) {
                    const auto& Object = Objects[Index];
                    const auto Location = AActor(Object).GetActorLocation();
                    std::printf("    %s level=%s hlods=%d hidden=%d at %.0f,%.0f,%.0f\n", Object.GetFullName().c_str(),
                        Object.GetNameProperty("LevelToStream").c_str(), Object.GetArrayProperty("HLODActors").ArrayNum,
                        Object.GetBoolProperty("bHidden"), Location.X, Location.Y, Location.Z);
                    // TArray<TSoftObjectPtr<UWorld>>: 0x28-byte elements, FSoftObjectPath.AssetPathName at +0x10.
                    const auto Worlds = Object.GetArrayProperty("AdditionalWorlds");
                    for (int32 World = 0; World < Worlds.ArrayNum && World < 8; ++World)
                        std::printf("      world[%d] %s\n", World, Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Worlds.Data + World * 0x28 + 0x10)).c_str());
                }
            }
            int32 Proxies = 0, HiddenProxies = 0;
            for (const auto& Proxy : World.GetAllActorsOfClass(Runtime.FindClass("FortHLODSMActor"))) {
                ++Proxies; HiddenProxies += Proxy.GetBoolProperty("bHidden");
            }
            std::printf("  %d FortHLODSMActor proxies, %d hidden\n", Proxies, HiddenProxies);
            const auto Levels = World.GetObject().GetArrayProperty("StreamingLevels");
            int32 Unloaded = 0;
            for (int32 Index = 0; Index < Levels.ArrayNum; ++Index) {
                const auto Level = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Levels.Data + Index * sizeof(FRemoteAddress)));
                if (!Level || Level.GetObjectProperty("LoadedLevel")) continue;
                if (++Unloaded <= 40) std::printf("  unloaded %s should_load=%d should_show=%d\n", Level.GetNameProperty("PackageNameToLoad").c_str(),
                    Level.GetBoolProperty("bShouldBeLoaded"), Level.GetBoolProperty("bShouldBeVisible"));
            }
            std::printf("  %d streaming levels, %d unloaded\n", Levels.ArrayNum, Unloaded);
        } else if (Parts[0] == "flood-level") {
            // Read-only: each flood actor's level and the curve row its FloodLevel scalable float reads.
            const auto Library = Runtime.GetClassDefaultObject("DataTableFunctionLibrary");
            const auto Evaluate = Library ? Library.FindFunction("EvaluateCurveTableRow") : FObjectHandle();
            for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortWaterFloodSetupActor"))) {
                // FScalableFloat: Value, then FCurveTableRowHandle {CurveTable, RowName}.
                const auto Flood = Actor.GetPropertyAddress("FloodLevel");
                const float Value = Flood ? Runtime.GetMemory().Read<float>(Flood) : 0.0f;
                const auto Table = Flood ? Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Flood + 8)) : FObjectHandle();
                const auto Row = Flood ? Runtime.GetMemory().Read<FName>(Flood + 0x10) : FName();
                std::printf("  %s level=%d max=%d value=%g table=%s row=%s\n", Actor.GetFullName().c_str(), Actor.GetProperty<int32>("CurrentWaterLevel"),
                    Actor.GetProperty<int32>("MaxWaterLevel"), Value, Table ? Table.GetFullName().c_str() : "<none>", Runtime.GetNameString(Row).c_str());
                if (Table && Evaluate) for (int32 Time = 0; Time <= 8; ++Time) {
                    const int32 Size = Runtime.GetMemory().Read<int32>(Evaluate.GetAddress() + Layout.UStruct_PropertiesSize);
                    std::vector<uint8> Buffer(Size > 0 && Size < 256 ? Size : 0);
                    const auto Put = [&](const char* Name, const void* Data, size_t Bytes) {
                        const auto Field = Runtime.FindPropertyInStruct(Evaluate.GetAddress(), Name);
                        if (Field.IsValid() && Field.Offset + Bytes <= Buffer.size()) std::memcpy(Buffer.data() + Field.Offset, Data, Bytes);
                    };
                    const auto Address = Table.GetAddress();
                    const float X = static_cast<float>(Time);
                    Put("CurveTable", &Address, sizeof(Address)); Put("RowName", &Row, sizeof(Row)); Put("InXY", &X, sizeof(X));
                    if (Buffer.empty() || !Library.InvokeFunctionHandle(Evaluate, Buffer.data(), Buffer.size())) break;
                    const auto Result = Runtime.FindPropertyInStruct(Evaluate.GetAddress(), "OutResult");
                    const auto Out = Runtime.FindPropertyInStruct(Evaluate.GetAddress(), "OutXY");
                    float OutValue = 0; std::memcpy(&OutValue, Buffer.data() + Out.Offset, sizeof(OutValue));
                    std::printf("    curve(%d) = %g found=%d\n", Time, OutValue, Buffer[Result.Offset] == 0);
                }
                // TArray<FString>: 16-byte FString {Data, Num, Max} of UTF-16 text.
                const auto Events = Actor.GetArrayProperty("EventsToWatch");
                for (int32 Index = 0; Index < Events.ArrayNum && Index < 16; ++Index) {
                    const auto Text = Runtime.GetMemory().Read<FScriptArrayView>(Events.Data + Index * 16);
                    std::u16string Wide(Text.ArrayNum > 0 && Text.ArrayNum < 256 ? Text.ArrayNum : 0, u'\0');
                    if (!Wide.empty()) Runtime.GetMemory().ReadRaw(Text.Data, Wide.data(), Wide.size() * sizeof(char16_t));
                    std::printf("    EventsToWatch[%d] %s\n", Index, std::string(Wide.begin(), Wide.end()).c_str());
                }
                for (const char* Property : {"MinimapTextures", "Water Level Tag"}) {
                    const auto Array = Actor.GetArrayProperty(Property);
                    const int32 Stride = std::string_view(Property) == "MinimapTextures" ? 0x28 : 8, NameOffset = Stride == 0x28 ? 0x10 : 0;
                    for (int32 Index = 0; Index < Array.ArrayNum && Index < 16; ++Index)
                        std::printf("    %s[%d] %s\n", Property, Index, Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Array.Data + Index * Stride + NameOffset)).c_str());
                }
            }
        } else if (Parts[0] == "softarray" && Parts.size() > 2) {
            // TArray<TSoftObjectPtr<>>: 0x28-byte elements, FSoftObjectPath.AssetPathName at +0x10.
            const auto Object = LiveObject(Parts[1]);
            const auto Array = Object ? Object.GetArrayProperty(Parts[2]) : FScriptArrayView{};
            for (int32 Index = 0; Index < Array.ArrayNum && Index < 64; ++Index)
                std::printf("  [%d] %s\n", Index, Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Array.Data + Index * 0x28 + 0x10)).c_str());
        } else if (Parts[0] == "choosestart") {
            // Read-only for the world: the game mode only picks an actor.
            struct { FRemoteAddress Player; FRemoteAddress ReturnValue; } Parameters{LiveObject("pc").GetAddress(), 0};
            const bool Called = LiveObject("gamemode").InvokeFunction("ChoosePlayerStart", &Parameters, sizeof(Parameters));
            const auto Start = Runtime.MakeHandle(Parameters.ReturnValue);
            const auto Location = Start ? AActor(Start).GetActorLocation() : FVector();
            std::printf("  called=%d start=%s @ %f,%f,%f\n", Called, Start ? Start.GetFullName().c_str() : "<none>", Location.X, Location.Y, Location.Z);
        } else if ((Parts[0] == "map-actors" || Parts[0] == "invoke-map-actor") && Parts.size() > 1) {
            const auto Actors = Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass(Parts[1]));
            std::printf("  world actors=%zu\n", Actors.size());
            const size_t Limit = Parts.size() > 2 && Parts[0] == "map-actors" ? std::max(std::stoi(Parts[2]), 0) : 3;
            const auto Filters = Parts.size() > 3 ? Split(Parts[3], ',') : std::vector<std::string>{"vehicle", "spawn", "bot", "patrol", "chosen"};
            for (size_t Index = 0; Index < std::min(Actors.size(), Limit); ++Index) {
                const auto& Actor = Actors[Index];
                std::printf("  %s\n", Actor.GetFullName().c_str());
                DumpMembers(Actor.GetClass().GetAddress(), Filters, Actor.GetAddress());
                if (Parts[0] == "invoke-map-actor" && Parts.size() > 2 && Index == 0) {
                    const auto Fn = Actor.FindFunction(Parts[2]);
                    const int32 Size = Fn ? Runtime.GetMemory().Read<int32>(Fn.GetAddress() + Layout.UStruct_PropertiesSize) : -1;
                    std::vector<uint8> Buffer(Size > 0 && Size < 65536 ? Size : 0);
                    std::printf("  invoked=%d\n", Size >= 0 && Size < 65536 && Actor.InvokeFunction(Parts[2], Buffer.data(), Buffer.size()));
                }
            }
        } else if (Parts[0] == "sync-player-counts" && Parts.size() == 2) {
            const auto Object = LiveObject("gamestate");
            const int32 Humans = std::stoi(Parts[1]);
            const int32 Bots = Object.GetProperty<int32>("PlayerBotsLeft"), TotalBots = Object.GetProperty<int32>("TotalPlayersBots");
            if (Humans < 0 || Humans > 100 || !Object) { ++TestFailures; return; }
            AFortGameStateAthena(Object).SetPlayerPopulation(Humans, Bots, Humans, TotalBots);
            struct FCounts { int32 Humans = 0, Bots = 0, Total = 0; } Alive, Total;
            const bool Ready = Object.InvokeFunction("GetPlayersLeft", &Alive, sizeof(Alive)) &&
                Object.InvokeFunction("GetTotalPlayers", &Total, sizeof(Total));
            std::printf("  native alive=%d+%d=%d total=%d+%d=%d\n", Alive.Humans, Alive.Bots, Alive.Total, Total.Humans, Total.Bots, Total.Total);
            if (!Ready || Alive.Humans != Humans || Alive.Bots != Bots || Alive.Total != Humans + Bots ||
                Total.Humans != Humans || Total.Bots != TotalBots || Total.Total != Humans + TotalBots) ++TestFailures;
        } else if (Parts[0] == "health-check") {
            int32 Checked = 0, Mismatches = 0;
            for (const auto& Pawn : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortPlayerPawnAthena"))) {
                float Native = 0;
                const float Fast = AFortPlayerPawnAthena(Pawn).GetHealth();
                if (!Pawn.InvokeFunction("GetHealth", &Native, sizeof(Native)) || std::fabs(Native - Fast) > 0.001f) ++Mismatches;
                ++Checked;
            }
            std::printf("  health readings=%d mismatches=%d\n", Checked, Mismatches);
            TestFailures += Mismatches;
        } else if (Parts[0] == "vehicle-fuel") {
            FRemoteAddress Address = 0;
            Engine.GetLocalPlayer().GetObjectProperty("PlayerController").GetObjectProperty("Pawn").InvokeFunction("GetVehicleActor", &Address, sizeof(Address));
            const auto Vehicle = Runtime.MakeHandle(Address);
            if (Vehicle) {
                std::printf("  initialize fuel=%d\n", FFortMapPopulation::InitializeVehicleFuel(Vehicle));
                DumpMembers(Vehicle.GetClass().GetAddress(), {"fuel", "config"}, Vehicle.GetAddress());
                const auto Config = Vehicle.GetObjectProperty("FortDagwoodVehicleConfigs");
                if (Config) DumpMembers(Config.GetClass().GetAddress(), {"fuel"}, Config.GetAddress());
                float Fuel = 0, Capacity = 0;
                Vehicle.InvokeFunction("GetFuel", &Fuel, sizeof(Fuel));
                Vehicle.InvokeFunction("GetFuelCapacity", &Capacity, sizeof(Capacity));
                std::printf("  fuel=%f capacity=%f\n", Fuel, Capacity);
            }
        } else if (Parts[0] == "watch-deaths") {
            // Logs the pawns' native death handler (vtable slot 580) and each player
            // state's DeathInfo.bInitialized (+0x12cc), without holding the game thread.
            const uint64 Duration = Parts.size() > 1 ? std::stoull(Parts[1]) * 1000 : 60000;
            auto& Bridge = Runtime.GetBridge();
            std::map<FRemoteAddress, int32> Channels;
            for (const auto& Pawn : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortPlayerPawnAthena"))) {
                const auto Slot = Runtime.GetMemory().ReadPointer(Pawn.GetAddress()) + 580 * sizeof(FRemoteAddress);
                if (Channels.contains(Slot)) continue;
                std::printf("  %s slot 580 RVA=0x%llx\n", Pawn.GetClass().GetName().c_str(), Runtime.GetMemory().ReadPointer(Slot) - Runtime.GetImage().GetBaseAddress());
                Channels.emplace(Slot, Bridge.InstallPointerHook(Slot, EHookDispatchMode::Blocking, [](const FHookInvocation& Hit) {
                    std::printf("  death handler pawn=%s\n", Runtime.MakeHandle(Hit.IntegerArguments[0]).GetName().c_str());
                    return FHookResponse::ContinueToOriginal();
                }));
            }
            std::map<FRemoteAddress, std::pair<std::string, uint8>> States;
            for (const auto& State : Runtime.FindObjectsOfClass(Runtime.FindClass("FortPlayerStateAthena"), 0))
                States[State.GetAddress()] = {State.GetName(), Runtime.GetMemory().Read<uint8>(State.GetAddress() + 0x12cc)};
            std::printf("  watching %zu player states\n", States.size()); std::fflush(stdout);
            Bridge.EndGameThreadHold();
            for (const auto Start = FPlatformMisc::GetTimeMilliseconds(); FPlatformMisc::GetTimeMilliseconds() - Start < Duration;) {
                Bridge.ServicePendingHooks();
                for (auto& [Address, Entry] : States) {
                    const auto Initialized = Runtime.GetMemory().Read<uint8>(Address + 0x12cc);
                    if (Initialized == Entry.second) continue;
                    Entry.second = Initialized;
                    std::printf("  %s DeathInfo.bInitialized=%u finisher=0x%llx cause=%u distance=%.0f\n", Entry.first.c_str(), Initialized,
                        Runtime.GetMemory().ReadPointer(Address + 0x12a8), Runtime.GetMemory().Read<uint8>(Address + 0x12b9),
                        Runtime.GetMemory().Read<float>(Address + 0x12bc));
                }
                FPlatformMisc::SleepMilliseconds(5);
            }
            Bridge.BeginGameThreadHold(5000);
            for (const auto& [Slot, Channel] : Channels) Bridge.RemoveHook(Channel);
        } else if (Parts[0] == "input-stack") {
            // The local controller's input stack, with the host's glider cleanup check.
            const auto& Memory = Runtime.GetMemory();
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            const auto Stack = Memory.Read<FScriptArrayView>(PC.GetAddress() + GetActiveBuildProfile().EngineOffsets.PlayerControllerInputStack);
            for (int32 Index = 0; Index < std::min(Stack.ArrayNum, 64); ++Index) {
                const auto Weak = Memory.Read<FWeakObjectPtrView>(Stack.Data + Index * sizeof(FWeakObjectPtrView));
                const auto Component = Runtime.GetObjectByIndex(Weak.ObjectIndex);
                const auto Owner = Component ? Component.GetOuter() : FObjectHandle();
                std::printf("  [%d] index=%d serial=%d live=%d %s owner=%s parachute=%d ownerInput=%s playerPawn=%s\n", Index, Weak.ObjectIndex, Weak.ObjectSerialNumber,
                    Component ? Runtime.ReadWeakObjectReference(Component).ObjectSerialNumber : -1, Component ? Component.GetName().c_str() : "<none>",
                    Owner ? Owner.GetName().c_str() : "", Owner && Owner.IsA("FortPlayerParachute"), Owner ? Owner.GetObjectProperty("InputComponent").GetName().c_str() : "",
                    Owner ? Owner.GetObjectProperty("PlayerPawn").GetName().c_str() : "");
            }
            std::printf("  pawn=%s\n", Pawn.GetName().c_str());
            if (Parts.size() > 1 && Parts[1] == "pop") {
                FFortLocalInputStack Cleaner;
                std::printf("  popped=%d\n", Cleaner.Release(PC, GetActiveBuildProfile().EngineOffsets.PlayerControllerInputStack));
            }
        } else if (Parts[0] == "test-vehicle-driving") {
            const auto Vehicle = LiveObject("vehicle"), Pawn = LiveObject("pawn");
            const auto& Memory = Runtime.GetMemory();
            auto& Bridge = Runtime.GetBridge();
            // NativeMacMatch replaces the mutable seat input accessor (0x27fc580) with an absolute jump.
            const auto Gate = Runtime.GetImage().GetBaseAddress() + 0x27fc580;
            const uint8 Expected[] = {0xff, 0x25, 0, 0, 0, 0};
            uint8 Actual[sizeof(Expected)]{};
            if (!Vehicle || !Pawn || !Memory.ReadRaw(Gate, Actual, sizeof(Actual)) || std::memcmp(Actual, Expected, sizeof(Expected))) {
                std::printf("  driving patch or occupied vehicle missing\n"); ++TestFailures; return;
            }
            const auto Input = Bridge.CallFunction(Vehicle.GetVirtualFunction(539), {Vehicle.GetAddress()});
            std::printf("  mutable input=%llx pawn input=%llx\n", Input, Pawn.GetAddress() + 0x125c);
            if (Input != Pawn.GetAddress() + 0x125c) { ++TestFailures; return; }
            // Native axis delegate ABI: this in rdi, float in xmm0. These are
            // the callbacks bound by the vehicle's driver seat setup.
            const uint8 Code[] = {0x66, 0x0f, 0x6e, 0xc6, 0xff, 0xe2}; // movd xmm0, esi; jmp rdx
            const auto Thunk = Bridge.GetArena().AllocateAndWrite(Code, sizeof(Code));
            const auto Axis = [&](int32 Slot, float Value) {
                uint32 Bits; std::memcpy(&Bits, &Value, sizeof(Bits));
                Bridge.CallFunction(Thunk, {Vehicle.GetAddress(), Bits, Vehicle.GetVirtualFunction(Slot)});
                return Bridge.WasLastCallSuccessful();
            };
            const bool Forward = Thunk && Axis(545, 1.0f);
            const bool Right = Thunk && Axis(547, 1.0f);
            const float ForwardValue = Memory.Read<float>(Input), RightValue = Memory.Read<float>(Input + 4);
            std::printf("  native axes forward=%f right=%f\n", ForwardValue, RightValue);
            if (!Forward || !Right || ForwardValue <= 0 || RightValue <= 0) ++TestFailures;
            const auto Before = AActor(Vehicle).GetActorLocation();
            for (int Index = 0; Thunk && Index < 30; ++Index) {
                Axis(545, 1.0f); Axis(547, 0.0f);
                Bridge.EndGameThreadHold(); FPlatformMisc::SleepMilliseconds(100);
                if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
            }
            Axis(545, 0.0f); Axis(547, 0.0f);
            const auto After = AActor(Vehicle).GetActorLocation();
            const float Distance = FVector::Distance2D(Before, After);
            std::printf("  native driving displacement=%.1f cm (%.0f,%.0f,%.0f -> %.0f,%.0f,%.0f)\n", Distance,
                Before.X, Before.Y, Before.Z, After.X, After.Y, After.Z);
            if (!std::isfinite(Distance) || Distance < 100.0f) ++TestFailures;
        } else if (Parts[0] == "vehicle-watch") {
            // Samples the local player's vehicle while they drive with the game's keys.
            const uint64 Duration = Parts.size() > 1 ? std::stoull(Parts[1]) * 1000 : 15000;
            const auto& Memory = Runtime.GetMemory();
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn");
            FRemoteAddress VehicleAddress = 0;
            if (Pawn) Pawn.InvokeFunction("GetVehicle", &VehicleAddress, sizeof(VehicleAddress));
            auto Vehicle = Runtime.MakeHandle(VehicleAddress);
            const auto Stack = Memory.Read<FScriptArrayView>(PC.GetAddress() + GetActiveBuildProfile().EngineOffsets.PlayerControllerInputStack);
            for (int32 Index = 0; Index < std::min(Stack.ArrayNum, 32); ++Index) {
                const auto Weak = Memory.Read<FWeakObjectPtrView>(Stack.Data + Index * sizeof(FWeakObjectPtrView));
                const auto Component = Runtime.GetObjectByIndex(Weak.ObjectIndex);
                std::printf("  input stack[%d] %s (outer %s)\n", Index, Component ? Component.GetName().c_str() : "<none>",
                    Component ? Component.GetOuter().GetName().c_str() : "");
            }
            if (!Vehicle) {
                // Not seated: report the nearest vehicle's seat inputs instead.
                float Best = 1e30f;
                for (const auto& Candidate : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortAthenaVehicle"))) {
                    const auto Delta = AActor(Candidate).GetActorLocation() - AActor(Pawn).GetActorLocation();
                    if (Delta.SizeSquared() < Best) { Best = Delta.SizeSquared(); Vehicle = Candidate; }
                }
                const auto Seats = Vehicle.GetObjectProperty("VehicleSeatComponent");
                std::printf("  not in a vehicle; nearest %s at %.0f cm, seat inputs=%d\n", Vehicle.GetFullName().c_str(), std::sqrt(Best),
                    Seats ? Memory.Read<int32>(Seats.GetAddress() + 0xe0) : -1);
                return;
            }
            bool Driving = false;
            Pawn.InvokeFunction("IsDrivingVehicle", &Driving, sizeof(Driving));
            std::printf("  %s role=%u remoteRole=%u driving=%d hasDriver=%d\n", Vehicle.GetFullName().c_str(), Memory.Read<uint8>(Vehicle.GetAddress() + 0xf0),
                Vehicle.GetProperty<uint8>("RemoteRole"), Driving, Vehicle.GetBoolProperty("bHasDriver"));
            std::printf("  pc.VehicleInputComponent=%s pawn.VehicleInputComponent=%s\n", PC.GetObjectProperty("VehicleInputComponent").GetName().c_str(),
                Pawn.GetObjectProperty("VehicleInputComponent").GetName().c_str());
            const auto Slots = Vehicle.GetArrayProperty("PlayerSlotsUnreplicated");
            for (int32 Index = 0; Index < std::min(Slots.ArrayNum, 8); ++Index)
                std::printf("  seat %d input=%s\n", Index, Runtime.MakeHandle(Memory.ReadPointer(Slots.Data + Index * 8)).GetName().c_str());
            const auto Root = Vehicle.GetObjectProperty("RootComponent");
            struct { FName Bone{}; bool ReturnValue = false; } Simulating;
            Root.InvokeFunction("IsSimulatingPhysics", &Simulating, sizeof(Simulating));
            std::printf("  root=%s simulating=%d\n", Root.GetFullName().c_str(), Simulating.ReturnValue);
            const auto Input = Pawn.GetPropertyAddress("VehicleInputStateUnreliable");
            auto& Bridge = Runtime.GetBridge();
            const auto DriverInput = Bridge.CallFunction(Vehicle.GetVirtualFunction(539), {Vehicle.GetAddress()});
            std::printf("  driver input=%llx pawn local=%llx\n", DriverInput, Pawn.GetAddress() + 0x125c);
            Bridge.EndGameThreadHold();
            for (const auto Start = FPlatformMisc::GetTimeMilliseconds(); FPlatformMisc::GetTimeMilliseconds() - Start < Duration;) {
                const auto Location = AActor(Vehicle).GetActorLocation();
                float State[6]{};
                Memory.ReadRaw(Input, State, sizeof(State));
                // OnRep_VehicleInputStateUnreliable (RVA 0x393e8e0) merges the
                // replicated state at +0x1288 into the local state at +0x125c.
                float LocalState[6]{};
                Memory.ReadRaw(Pawn.GetAddress() + 0x125c, LocalState, sizeof(LocalState));
                float DriverState[6]{}; if (DriverInput) Memory.ReadRaw(DriverInput, DriverState, sizeof(DriverState));
                std::printf("  t=%llu location=%.0f,%.0f,%.0f replicated=%.2f,%.2f,%.2f local=%.2f,%.2f,%.2f driver=%.2f,%.2f,%.2f\n", FPlatformMisc::GetTimeMilliseconds() - Start,
                    Location.X, Location.Y, Location.Z, State[0], State[1], State[5], LocalState[0], LocalState[1], LocalState[5], DriverState[0], DriverState[1], DriverState[5]);
                FPlatformMisc::SleepMilliseconds(250);
            }
            Bridge.BeginGameThreadHold(5000);
        } else if (Parts[0] == "populate-map") {
            FFortMapPopulation Population;
            const auto World = Engine.GetWorld();
            Population.Discover(World);
            for (int32 Index = 0; Index < 1500 && !Population.IsReady(); ++Index) Population.Tick(Engine, World);
            std::printf("  population ready=%d\n", Population.IsReady());
            if (!Population.IsReady()) ++TestFailures;
        } else if (Parts[0] == "test-native-vehicle") {
            const auto World = Engine.GetWorld();
            const auto PC = Engine.GetLocalPlayer().GetObjectProperty("PlayerController");
            const auto Pawn = PC.GetObjectProperty("Pawn");
            const auto Vehicles = World.GetAllActorsOfClass(Runtime.FindClass(Parts.size() > 1 ? Parts[1] : "FortDagwoodVehicle"));
            if (Vehicles.empty() || !Pawn) { ++TestFailures; return; }
            uint64 Exit[2]{};
            Pawn.InvokeFunction("ServerOnExitVehicle", Exit, sizeof(Exit));
            const auto Vehicle = Vehicles.front();
            AActor(Pawn).TeleportTo(AActor(Vehicle).GetActorLocation() + FVector(250, 0, 120), {});
            const auto Component = PC.GetObjectProperty("InteractionComponent");
            const auto Function = Component.FindFunction("ServerAttemptInteract");
            auto Parameters = FortAssets::MakeParameters(Runtime, Function);
            const auto Put = [&](std::string_view Name, const auto& Value) {
                const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
                if (!FortAssets::FitsIn(Parameters, Field, sizeof(Value))) return false;
                std::memcpy(Parameters.data() + Field.Offset, &Value, sizeof(Value));
                return true;
            };
            const auto Root = Vehicle.GetObjectProperty("RootComponent");
            const uint8 Use = 0;
            const int32 Request = 1;
            const bool Invoked = Put("ReceivingActor", Vehicle.GetAddress()) && Put("InteractComponent", Root.GetAddress()) &&
                Put("InteractType", Use) && Put("InteractionBeingAttempted", Use) && Put("RequestID", Request) &&
                Component.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
            FRemoteAddress Current = 0;
            Pawn.InvokeFunction("GetVehicleActor", &Current, sizeof(Current));
            std::printf("  native request=%d seated=%d vehicle=%s\n", Invoked, Current == Vehicle.GetAddress(), Vehicle.GetName().c_str());
            if (!Invoked || Current != Vehicle.GetAddress()) ++TestFailures;
        } else if (Parts[0] == "test-ai-inventory") {
            const auto Position = AActor(LiveObject("pawn")).GetActorLocation();
            FFortAIDirector Director; Director.Initialize(Engine, {});
            FFortLoot Loot; Loot.Initialize(Engine); Director.SetLoot(&Loot);
            Director.SetSpawnLocationProvider([Position]() { return Position + FVector(300,0,50); });
            if (Director.SpawnPlayerBots(1, 11) != 1) { ++TestFailures; return; }
            const auto Bot = Runtime.ResolveWeakObjectReference(Director.GetSpawnedAI().front().PawnReference);
            const auto BotController = Bot.GetObjectProperty("Controller");
            const FFortInventory Inventory{AFortPlayerControllerAthena(BotController)};
            const auto Gun = Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/WID_Assault_Auto_Athena_C_Ore_T02.WID_Assault_Auto_Athena_C_Ore_T02");
            const auto Ammo = FFortLoot::GetAmmoDefinition(Gun);
            const auto Mini = Runtime.FindOrLoadObject("/Game/Athena/Items/Consumables/ShieldSmall/Athena_ShieldSmall.Athena_ShieldSmall");
            const auto Medkit = Runtime.FindOrLoadObject("/Game/Athena/Items/Consumables/MedKit/Athena_Medkit.Athena_Medkit");
            if (!Bot || !Gun || !Ammo || !Mini || !Medkit) { ++TestFailures; return; }
            AFortPlayerPawnAthena Player(Bot); Player.SetHealth(60); Player.SetShield(0);
            const auto Start = AActor(Bot).GetActorLocation();
            for (const auto& [Item, Count, Offset] : std::vector<std::tuple<FObjectHandle,int32,FVector>>{
                {Gun,1,{120,0,0}}, {Ammo,30,{150,0,0}}, {Mini,3,{0,150,0}}, {Medkit,1,{-120,0,0}}})
                Loot.SpawnPickup(Item, Count, FFortLoot::GetClipSize(Item), Start + Offset, {}, EFortPickupSource::Floor);
            auto& Bridge = Runtime.GetBridge();
            const auto Deadline = FPlatformMisc::GetTimeMilliseconds() + 24000;
            while (FPlatformMisc::GetTimeMilliseconds() < Deadline) {
                const auto State = AFortGameStateAthena(Engine.GetWorld().GetGameState());
                Director.TickBehavior(State.GetServerWorldTimeSeconds(), false);
                Bridge.EndGameThreadHold(); FPlatformMisc::SleepMilliseconds(100);
                if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
            }
            const auto Weapon = Bot.GetObjectProperty("CurrentWeapon");
            std::printf("  bot items=%d gun=%d reserve=%d health=%.1f shield=%.1f mini=%d medkit=%d held=%s\n", Inventory.CountQuickbarItems(),
                Inventory.FindItemByDefinition(Gun).Count, Inventory.FindItemByDefinition(Ammo).Count, Player.GetHealth(), Player.GetShield(),
                Inventory.FindItemByDefinition(Mini).Count, Inventory.FindItemByDefinition(Medkit).Count, Weapon.GetObjectProperty("WeaponData").GetName().c_str());
            if (Inventory.FindItemByDefinition(Gun).Count != 1 || Inventory.FindItemByDefinition(Ammo).Count != 30 ||
                Player.GetHealth() < 99 || Player.GetShield() < 49 || Inventory.FindItemByDefinition(Mini).Count != 1 ||
                Inventory.FindItemByDefinition(Medkit).IsValid()) ++TestFailures;
        } else if (Parts[0] == "test-ai-flight") {
            const auto World = Engine.GetWorld();
            const auto PC = Engine.GetLocalPlayer().GetObjectProperty("PlayerController");
            FFortPlayerBootstrap Bootstrap; Bootstrap.Initialize(Engine, {});
            Bootstrap.ApplyCosmetics(AFortPlayerControllerAthena(PC));
            FFortAIDirector Director; Director.Initialize(Engine, {});
            Director.SetSpawnLocationProvider([&]() { return AActor(PC.GetObjectProperty("Pawn")).GetActorLocation() + FVector(300,0,100); });
            if (Director.SpawnPlayerBots(2, 4) != 2) { ++TestFailures; return; }
            FFortAircraftDirector Aircraft;
            const AFortGameStateAthena State(World.GetGameState());
            Aircraft.Initialize(Engine, State);
            if (!Aircraft.StartNative(World.GetAuthorityGameMode(), 0)) { ++TestFailures; return; }
            const auto Bus = Aircraft.GetAircraft();
            const float Start = State.GetServerWorldTimeSeconds();
            const FVector RouteStart = AActor(Bus).GetActorLocation();
            Director.BoardAircraft(Start, Start + 1, Start + 6, RouteStart, RouteStart * -1);
            for (int Index = 0; Index < 900; ++Index) {
                const float Now = State.GetServerWorldTimeSeconds();
                const bool Over = State.GetGamePhase() != EAthenaGamePhase::Aircraft;
                Director.TickAircraft(Over ? FObjectHandle() : Bus, Now, Over);
                const auto& Bots = Director.GetSpawnedAI();
                if (Index % 100 == 0) for (const auto& Bot : Bots) {
                    const auto Pawn = Runtime.ResolveWeakObjectReference(Bot.PawnReference);
                    const auto Position = AActor(Pawn).GetActorLocation();
                    std::printf("  %s seated=%d descending=%d gliding=%d hidden=%d xyz=%.0f,%.0f,%.0f\n", Bot.DisplayName.c_str(), Bot.bOnAircraft, Bot.bDescending, Bot.bGliding, Pawn.GetBoolProperty("bHidden"), Position.X, Position.Y, Position.Z);
                }
                if (std::none_of(Bots.begin(), Bots.end(), [](const auto& Bot) { return Bot.bOnAircraft || Bot.bDescending; })) break;
                auto& Bridge = Runtime.GetBridge(); Bridge.EndGameThreadHold();
                FPlatformMisc::SleepMilliseconds(100);
                if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
            }
            for (const auto& Bot : Director.GetSpawnedAI()) {
                const auto Pawn = Runtime.ResolveWeakObjectReference(Bot.PawnReference);
                std::printf("  %s landed=%d visible=%d health=%.1f\n", Bot.DisplayName.c_str(), !Bot.bDescending && !Bot.bOnAircraft, !Pawn.GetBoolProperty("bHidden"), AFortPlayerPawnAthena(Pawn).GetHealth());
                if (Bot.bDescending || Bot.bOnAircraft || Pawn.GetBoolProperty("bHidden")) ++TestFailures;
            }
        } else if (Parts[0] == "restore-aircraft-guards") {
            FFortMapPopulation Population;
            const auto World = Engine.GetWorld();
            Population.RestoreAircraftGuards(World);
            Population.Discover(World);
            for (int Index=0; Index<1500 && !Population.IsReady(); ++Index) Population.Tick(Engine, World);
            std::printf("  guards restored=%zu\n", World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController")).size());
        } else if (Parts[0] == "test-ai-player-actions") {
            const auto World = Engine.GetWorld();
            FObjectHandle Bot, Controller;
            for (const auto& PC : World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"))) {
                const auto Pawn = PC.GetObjectProperty("Pawn");
                if (Pawn && !FortAI::IsGuard(Pawn) && AFortPlayerPawnAthena(Pawn).GetHealth() > 0) { Bot = Pawn; Controller = PC; break; }
            }
            if (!Bot) { std::printf("  no player bot available\n"); ++TestFailures; return; }
            const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
            const auto Pickaxe = Inventory.FindFirstItemOfClass("FortniteGame.FortWeaponMeleeItemDefinition");
            if (!Pickaxe.IsValid() || !Inventory.EquipItem(Pickaxe.ItemGuid)) { ++TestFailures; return; }
            const auto Class = Runtime.FindClass("PBWA_W1_Solid_C");
            const auto Origin = AActor(Bot).GetActorLocation();
            Inventory.AddResource(EFortResourceType::Wood, 30);
            const int32 Before = Inventory.GetResourceCount(EFortResourceType::Wood);
            const auto Building = FortAI::PlaceBotBuilding(World, Controller, Class, Origin + FVector(200, 0, -96), {});
            float Health = 0; Building.InvokeFunction("GetHealth", &Health, sizeof(Health));
            std::printf("  bot cover=%d wood=%d -> %d health=%.1f team=%u owner=%d\n", bool(Building), Before,
                Inventory.GetResourceCount(EFortResourceType::Wood), Health, Building.GetProperty<uint8>("Team", 255), Building.GetObjectProperty("Owner") == Controller);
            if (!Building || Before - Inventory.GetResourceCount(EFortResourceType::Wood) != 10 || Health <= 0 ||
                Building.GetProperty<uint8>("Team") != Controller.GetObjectProperty("PlayerState").GetProperty<uint8>("TeamIndex")) ++TestFailures;
            Building.SetProperty<uint8>("Team", 250); Building.SetProperty<uint8>("TeamIndex", 250);
            float Damaged = 0;
            for (int I = 0; I < 8 && !Building.GetBoolProperty("bDestroyed"); ++I) Damaged += FortAI::DamageObstacle(Bot, Building, 50);
            float After = Health; Building.InvokeFunction("GetHealth", &After, sizeof(After));
            std::printf("  obstacle damage=%.1f health=%.1f -> %.1f destroyed=%d\n", Damaged, Health, After, Building.GetBoolProperty("bDestroyed"));
            if (Damaged <= 0 || (!Building.GetBoolProperty("bDestroyed") && After >= Health)) ++TestFailures;
            AActor(Building).DestroyActor();
            FFortLoot Loot; Loot.Initialize(Engine);
            FObjectHandle Chest;
            for (const auto& Actor : World.GetAllActorsOfClass(Runtime.FindClass("BuildingContainer")))
                if (Actor.GetClass().GetName().find("Tiered_Chest") != std::string::npos && !Actor.GetBoolProperty("bAlreadySearched")) { Chest = Actor; break; }
            const size_t PickupsBefore = World.GetAllActorsOfClass(Runtime.FindClass("FortPickup")).size();
            const bool Searched = Chest && Loot.SearchContainer(Chest, Bot);
            const size_t PickupsAfter = World.GetAllActorsOfClass(Runtime.FindClass("FortPickup")).size();
            std::printf("  bot chest searched=%d opened=%d pickups=%zu -> %zu\n", Searched, Chest.GetBoolProperty("bAlreadySearched"), PickupsBefore, PickupsAfter);
            if (!Searched || !Chest.GetBoolProperty("bAlreadySearched") || PickupsAfter <= PickupsBefore) ++TestFailures;
        } else if (Parts[0] == "test-ai-navigation") {
            const auto World = Engine.GetWorld();
            FObjectHandle Bot;
            for (const auto& PC : World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"))) {
                const auto Pawn = PC.GetObjectProperty("Pawn");
                if (Pawn && !FortAI::IsGuard(Pawn) && AFortPlayerPawnAthena(Pawn).GetHealth() > 0 &&
                    !Pawn.GetBoolProperty("bIsSkydiving") && !Pawn.GetBoolProperty("bIsParachuteOpen") &&
                    Pawn.GetObjectProperty("CharacterMovement").GetProperty<uint8>("MovementMode") == static_cast<uint8>(EMovementMode::Walking))
                { Bot = Pawn; break; }
            }
            const auto Indicator = World.GetGameState().GetObjectProperty("SafeZoneIndicator");
            if (!Bot || !Indicator) { std::printf("  need a landed player bot (%d) and an active native storm (%d)\n", bool(Bot), bool(Indicator)); ++TestFailures; return; }
            struct FRestore {
                std::vector<std::function<void()>> Work;
                ~FRestore() { for (auto It = Work.rbegin(); It != Work.rend(); ++It) (*It)(); }
            } Restore;
            const auto OriginalPosition = AActor(Bot).GetActorLocation();
            // A temporary flat platform gives the same collision fixture on
            // every flooded POI. Nothing in the map or inventory is consumed.
            auto FloorTransform = FTransform::FromLocation(OriginalPosition + FVector(1700,0,5000));
            FloorTransform.Scale3D = {16,10,1};
            const auto Platform = World.BeginDeferredSpawnActor(Runtime.FindClass("PBWA_W1_Floor_C"), FloorTransform);
            if (!Platform) { ++TestFailures; return; }
            Restore.Work.push_back([=]() { AActor(Platform).DestroyActor(); });
            Platform.SetBoolProperty("bForciblyStructurallySupported", true);
            Platform.SetBoolProperty("bRegisterWithStructuralGrid", false);
            if (!World.FinishSpawningActor(Platform, FloorTransform)) { ++TestFailures; return; }
            struct { FRemoteAddress Owner, Controller; uint8 Animations = 0; uint8 Pad[7]{}; } FloorInit{Platform.GetAddress(), 0};
            Platform.SetBoolProperty("bPlayerPlaced", true);
            Platform.InvokeFunction("InitializeKismetSpawnedBuildingActor", &FloorInit, sizeof(FloorInit));
            Platform.SetBoolProperty("bCanBeDamaged", false);
            FVector Base = FloorTransform.Translation - FVector(1700,0,0);
            const auto Floor = FortAI::Trace(Bot, Base + FVector(0,0,200), Base - FVector(0,0,200));
            if (!Floor.bValid || !Floor.bBlocking || Floor.Actor != Platform) {
                std::printf("  temporary platform has no collision at origin\n"); ++TestFailures; return;
            }
            const FVector Origin = Floor.Point + FVector(0,0,90);
            const auto SaveBool = [&](const FObjectHandle& Actor, const char* Name, bool Value) {
                const bool Previous = Actor.GetBoolProperty(Name);
                Restore.Work.push_back([=]() { Actor.SetBoolProperty(Name, Previous); }); Actor.SetBoolProperty(Name, Value);
            };
            for (const auto& Pawn : World.GetAllActorsOfClass(Runtime.FindClass("FortPlayerPawnAthena")))
                if (Pawn != Bot) SaveBool(Pawn, "bHidden", true);
            SaveBool(Bot, "bCanBeDamaged", false);
            const float Health = AFortPlayerPawnAthena(Bot).GetHealth(), Shield = AFortPlayerPawnAthena(Bot).GetShield();
            Restore.Work.push_back([=]() {
                uint8 Mode = 0; Bot.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
                Bot.GetObjectProperty("CharacterMovement").SetProperty("Velocity", FVector());
                AFortPlayerPawnAthena(Bot).SetHealth(Health); AFortPlayerPawnAthena(Bot).SetShield(Shield);
                AActor(Bot).TeleportTo(OriginalPosition, {});
            });
            // The current circle is safe. The next circle closes in forty
            // seconds, so movement now demonstrates anticipation, not damage.
            const auto Center = Origin + FVector(3400,0,0);
            const float Now = AFortGameStateAthena(World.GetGameState()).GetServerWorldTimeSeconds();
            for (const auto& Entry : std::vector<std::pair<const char*, float>>{{"LastRadius",12000},{"Radius",12000},
                {"NextRadius",900},{"NextNextRadius",900},{"SafeZoneStartShrinkTime",Now+40},{"SafeZoneFinishShrinkTime",Now+70}}) {
                const float Previous = Indicator.GetProperty<float>(Entry.first);
                Restore.Work.push_back([=]() { Indicator.SetProperty(Entry.first, Previous); }); Indicator.SetProperty(Entry.first, Entry.second);
            }
            for (const char* Name : {"LastCenter", "NextCenter", "NextNextCenter"}) {
                const auto Previous = Indicator.GetProperty<FVector>(Name);
                Restore.Work.push_back([=]() { Indicator.SetProperty(Name, Previous); }); Indicator.SetProperty(Name, Center);
            }
            const auto Class = Runtime.FindClass("PBWA_W1_Solid_C");
            std::vector<FObjectHandle> Walls;
            for (int Index = -1; Index <= 1; ++Index) {
                auto Transform = FTransform::FromLocation(Origin + FVector(900, Index * 512, -90));
                Transform.Rotation = FRotator(0,90,0).ToQuat();
                const auto Wall = World.BeginDeferredSpawnActor(Class, Transform);
                if (!Wall) { ++TestFailures; return; }
                Restore.Work.push_back([=]() { AActor(Wall).DestroyActor(); });
                Wall.SetBoolProperty("bForciblyStructurallySupported", true);
                Wall.SetBoolProperty("bRegisterWithStructuralGrid", false);
                if (!World.FinishSpawningActor(Wall, Transform)) { ++TestFailures; return; }
                Walls.push_back(Wall);
                struct { FRemoteAddress Owner, Controller; uint8 Animations = 0; uint8 Pad[7]{}; } Init{Wall.GetAddress(), 0};
                Wall.SetBoolProperty("bPlayerPlaced", true);
                Wall.InvokeFunction("InitializeKismetSpawnedBuildingActor", &Init, sizeof(Init));
                Wall.SetBoolProperty("bForciblyStructurallySupported", true);
                Wall.SetBoolProperty("bCanBeDamaged", false);
            }
            AFortPlayerPawnAthena(Bot).SetMovementMode(EMovementMode::Walking, 0);
            if (!AActor(Bot).TeleportTo(Origin, {})) { ++TestFailures; return; }
            Bot.GetObjectProperty("CharacterMovement").SetProperty("Velocity", FVector());
            const auto Block = FortAI::Trace(Bot, Origin, Origin + FVector(1800,0,0), 42);
            float CurrentRadius = 0; Indicator.InvokeFunction("GetSafeZoneRadius", &CurrentRadius, sizeof(CurrentRadius));
            std::printf("  anticipation current radius=%.0f next=900 shrink in=40 s capsule query=%d obstacle=%d\n", CurrentRadius, Block.bValid, Block.bBlocking);
            if (!Block.bValid || !Block.bBlocking || CurrentRadius <= 3400) { ++TestFailures; return; }
            float Sideways = 0, EarlyProgress = 0;
            int Samples = 0;
            for (; Samples < 40; ++Samples) {
                auto& Bridge = Runtime.GetBridge(); Bridge.EndGameThreadHold(); FPlatformMisc::SleepMilliseconds(500);
                if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
                const auto Position = AActor(Bot).GetActorLocation();
                Sideways = std::max(Sideways, std::fabs(Position.Y - Origin.Y));
                const float Remaining = FVector::Distance2D(Position, Center);
                if (Samples == 5) EarlyProgress = 3400 - Remaining;
                if (!FortAI::NeedsStormEscape(Position, Center, 900)) break;
            }
            const auto End = AActor(Bot).GetActorLocation();
            const float Remaining = FVector::Distance2D(End, Center);
            int Intact = 0;
            for (const auto& Wall : Walls) if (!Wall.GetBoolProperty("bDestroyed") && !Wall.GetBoolProperty("bActorIsBeingDestroyed")) ++Intact;
            const auto StillBlocked = FortAI::Trace(Bot, Origin, Origin + FVector(1800,0,0), 42);
            std::printf("  next-zone route early progress=%.0f cm detour=%.0f cm remaining=%.0f cm elapsed=%.1f s walls=%d/3 blocking=%d\n",
                EarlyProgress, Sideways, Remaining, (Samples + 1) * 0.5f, Intact, StillBlocked.bBlocking);
            if (EarlyProgress < 100 || Sideways < 700 || Intact != 3 || !StillBlocked.bValid || !StillBlocked.bBlocking ||
                FortAI::NeedsStormEscape(End, Center, 900)) ++TestFailures;
        } else if (Parts[0] == "test-ai-player-scenario") {
            const auto World = Engine.GetWorld();
            FObjectHandle Bot, Controller, Chest;
            for (const auto& PC : World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"))) {
                const auto Pawn = PC.GetObjectProperty("Pawn");
                if (Pawn && !FortAI::IsGuard(Pawn) && AFortPlayerPawnAthena(Pawn).GetHealth() > 0 &&
                    !Pawn.GetBoolProperty("bIsSkydiving") && !Pawn.GetBoolProperty("bIsParachuteOpen"))
                { Bot = Pawn; Controller = PC; break; }
            }
            for (const auto& Actor : World.GetAllActorsOfClass(Runtime.FindClass("BuildingContainer")))
                if (!Actor.GetBoolProperty("bHidden") && !Actor.GetBoolProperty("bAlreadySearched") &&
                    Actor.GetClass().GetName().find("Tiered_Chest") != std::string::npos &&
                    (!Chest || AActor(Actor).GetActorLocation().Z > AActor(Chest).GetActorLocation().Z)) Chest = Actor;
            if (!Bot || !Chest) { std::printf("  need a landed bot (%d) and unopened chest (%d)\n", bool(Bot), bool(Chest)); ++TestFailures; return; }
            const auto PC = Engine.GetLocalPlayer().GetObjectProperty("PlayerController"), Human = PC.GetObjectProperty("Pawn");
            if (!Human) { std::printf("  need a living local player for the threat fixture\n"); ++TestFailures; return; }
            const auto Indicator = World.GetGameState().GetObjectProperty("SafeZoneIndicator");
            if (!Indicator) { std::printf("  wait until the native storm indicator exists\n"); ++TestFailures; return; }
            struct FRestore {
                std::vector<std::function<void()>> Work;
                ~FRestore() { for (auto It = Work.rbegin(); It != Work.rend(); ++It) (*It)(); }
            } Restore;
            const auto SaveBool = [&](const FObjectHandle& Actor, const char* Name, bool Value) {
                const bool Previous = Actor.GetBoolProperty(Name);
                Restore.Work.push_back([=]() { Actor.SetBoolProperty(Name, Previous); }); Actor.SetBoolProperty(Name, Value);
            };
            const auto SaveFloat = [&](const char* Name, float Value) {
                const float Previous = Indicator.GetProperty<float>(Name);
                Restore.Work.push_back([=]() { Indicator.SetProperty(Name, Previous); }); Indicator.SetProperty(Name, Value);
            };
            const auto SaveVector = [&](const char* Name, FVector Value) {
                const auto Previous = Indicator.GetProperty<FVector>(Name);
                Restore.Work.push_back([=]() { Indicator.SetProperty(Name, Previous); }); Indicator.SetProperty(Name, Value);
            };
            const auto OriginalPosition = AActor(Bot).GetActorLocation(), HumanOrigin = AActor(Human).GetActorLocation();
            FVector Origin = OriginalPosition;
            const float Health = AFortPlayerPawnAthena(Bot).GetHealth(), Shield = AFortPlayerPawnAthena(Bot).GetShield();
            const float HumanHealth = AFortPlayerPawnAthena(Human).GetHealth(), HumanShield = AFortPlayerPawnAthena(Human).GetShield();
            const uint8 HumanTeam = PC.GetObjectProperty("PlayerState").GetProperty<uint8>("TeamIndex");
            std::set<FRemoteAddress> PreviousWalls;
            for (const auto& Wall : World.GetAllActorsOfClass(Runtime.FindClass("BuildingWall"))) PreviousWalls.insert(Wall.GetAddress());
            Restore.Work.push_back([=]() {
                uint8 Mode = 0; Bot.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode));
                Bot.GetObjectProperty("CharacterMovement").SetProperty("Velocity", FVector());
                AFortPlayerPawnAthena(Bot).SetHealth(Health); AFortPlayerPawnAthena(Bot).SetShield(Shield);
                AFortPlayerPawnAthena(Human).SetHealth(HumanHealth); AFortPlayerPawnAthena(Human).SetShield(HumanShield);
                AActor(Bot).TeleportTo(OriginalPosition, {}); AActor(Human).TeleportTo(HumanOrigin, {});
                AFortPlayerStateAthena(PC.GetObjectProperty("PlayerState")).SetTeamIndex(HumanTeam, true);
            });
            for (const auto& Pawn : World.GetAllActorsOfClass(Runtime.FindClass("FortPlayerPawnAthena")))
                if (Pawn != Bot) SaveBool(Pawn, "bHidden", true);
            SaveBool(Bot, "bCanBeDamaged", false); SaveBool(Human, "bCanBeDamaged", false);
            AFortPlayerPawnAthena(Human).SetHealth(100); AFortPlayerPawnAthena(Human).SetShield(100);
            for (const auto& Actor : World.GetAllActorsOfClass(Runtime.FindClass("BuildingContainer")))
                if (Actor != Chest) SaveBool(Actor, "bAlreadySearched", true);
            for (const auto& Pickup : World.GetAllActorsOfClass(Runtime.FindClass("FortPickup"))) SaveBool(Pickup, "bPickedUp", true);
            if (Indicator) {
                for (const char* Name : {"LastRadius", "NextRadius", "NextNextRadius", "Radius"}) SaveFloat(Name, 1000000);
                SaveFloat("SafeZoneStartShrinkTime", 1.0e9f); SaveFloat("SafeZoneFinishShrinkTime", 1.0e9f + 1024);
                for (const char* Name : {"LastCenter", "NextCenter", "NextNextCenter"}) SaveVector(Name, {});
            }
            const auto Wait = [&](int Milliseconds) {
                auto& Bridge = Runtime.GetBridge(); Bridge.EndGameThreadHold(); FPlatformMisc::SleepMilliseconds(Milliseconds);
                if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return false; } return true;
            };
            AFortPlayerPawnAthena(Bot).SetHealth(100); AFortPlayerPawnAthena(Bot).SetShield(100);
            AFortPlayerPawnAthena(Bot).SetMovementMode(EMovementMode::Walking, 0);
            const auto ChestPosition = AActor(Chest).GetActorLocation();
            bool Positioned = false;
            for (const FVector Offset : {FVector(150,0,90), FVector(-150,0,90), FVector(0,150,90), FVector(0,-150,90)})
                if (AActor(Bot).TeleportTo(ChestPosition + Offset, {})) { Positioned = true; break; }
            if (!Positioned || !Wait(8000)) { ++TestFailures; return; }
            std::printf("  autonomous chest opened=%d\n", Chest.GetBoolProperty("bAlreadySearched"));
            if (!Chest.GetBoolProperty("bAlreadySearched")) ++TestFailures;
            // Choose a dry, unobstructed patch for paid cover and retreat.
            for (const FVector Offset : {FVector(2000,2000,0), FVector(-2000,2000,0), FVector(2000,-2000,0), FVector(-2000,-2000,0)}) {
                const auto Start = ChestPosition + Offset + FVector(0,0,3000);
                const auto Floor = FortAI::Trace(Bot, Start, Start - FVector(0,0,5000));
                if (!Floor.bValid || !Floor.bBlocking || Floor.Normal.Z < 0.75f || Floor.Point.Z < ChestPosition.Z - 1000) continue;
                const auto Point = Floor.Point + FVector(0,0,100);
                const auto Sight = FortAI::Trace(Bot, Point + FVector(0,0,50), Point + FVector(700,0,50));
                if (Sight.bValid && !Sight.bBlocking) { Origin = Point; break; }
            }
            const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
            Inventory.AddResource(EFortResourceType::Wood, 50);
            AActor(Bot).TeleportTo(Origin, {});
            AFortPlayerPawnAthena(Bot).SetHealth(30); AFortPlayerPawnAthena(Bot).SetShield(0);
            AActor(Human).SetActorHiddenInGame(false);
            AFortPlayerStateAthena(PC.GetObjectProperty("PlayerState")).SetTeamIndex(99, true);
            const auto Enemy = Origin + FVector(700, 0, 0);
            AActor(Human).TeleportTo(Enemy, {});
            FRotator Facing; Controller.InvokeFunction("SetControlRotation", &Facing, sizeof(Facing));
            const auto Resources = [&]() { return Inventory.GetResourceCount(EFortResourceType::Wood) +
                Inventory.GetResourceCount(EFortResourceType::Stone) + Inventory.GetResourceCount(EFortResourceType::Metal); };
            const int32 Materials = Resources();
            if (!Wait(5000)) return;
            const auto After = AActor(Bot).GetActorLocation();
            bool Built = false;
            for (const auto& Wall : World.GetAllActorsOfClass(Runtime.FindClass("BuildingWall")))
                if (!PreviousWalls.contains(Wall.GetAddress()) && Wall.GetObjectProperty("Owner") == Controller && !Wall.GetBoolProperty("bDestroyed")) {
                    Built = true; Restore.Work.push_back([Wall]() { AActor(Wall).DestroyActor(); });
                }
            const float EnemyDistance = FVector::Distance2D(After, Enemy);
            std::printf("  autonomous retreat=%.1f cm enemy distance=700 -> %.1f cover=%d materials=%d -> %d\n",
                FVector::Distance2D(Origin, After), EnemyDistance, Built, Materials, Resources());
            // A collision detour can retreat sideways. Measure actual separation
            // from the threat, rather than requiring a particular world-axis sign.
            if (!Built || EnemyDistance < 750) ++TestFailures;
            AActor(Human).SetActorHiddenInGame(true);
            if (!Indicator) { ++TestFailures; return; }
            const auto Center = After + FVector(2000, 0, 0);
            for (const char* Name : {"LastRadius", "NextRadius", "NextNextRadius", "Radius"}) Indicator.SetProperty<float>(Name, 900);
            for (const char* Name : {"LastCenter", "NextCenter", "NextNextCenter"}) Indicator.SetProperty(Name, Center);
            float Radius = 0; FVector NativeCenter;
            Indicator.InvokeFunction("GetSafeZoneRadius", &Radius, sizeof(Radius));
            Indicator.InvokeFunction("GetSafeZoneCenter", &NativeCenter, sizeof(NativeCenter));
            const float BeforeDistance = FVector::Distance2D(After, NativeCenter);
            if (!Wait(4000)) return;
            const float AfterDistance = FVector::Distance2D(AActor(Bot).GetActorLocation(), NativeCenter);
            std::printf("  autonomous storm radius=%.1f distance=%.1f -> %.1f cm\n", Radius, BeforeDistance, AfterDistance);
            if (Radius <= 1 || Radius > 1000 || AfterDistance > BeforeDistance - 100) ++TestFailures;
        } else if (Parts[0] == "test-ai-bot-combat") {
            const auto World = Engine.GetWorld();
            const bool TeamOnly = Parts.size() > 1 && Parts[1] == "teams";
            const bool TestRotation = Parts.size() > 1 && Parts[1] == "rotating";
            std::vector<FObjectHandle> Bots, Controllers;
            int32 FirstTeam = -1;
            for (const auto& PC : World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"))) {
                const auto Pawn = PC.GetObjectProperty("Pawn"), State = PC.GetObjectProperty("PlayerState");
                const int32 Team = State ? AFortPlayerStateAthena(State).GetTeamIndex() : -1;
                const auto Movement = Pawn.GetObjectProperty("CharacterMovement");
                const uint8 Mode = Movement.GetProperty<uint8>("MovementMode");
                // A swimming pawn teleported onto the fixture can keep the native
                // no-fire state of the water: use bots standing on land.
                const bool Landed = Mode == static_cast<uint8>(EMovementMode::Walking) || Mode == static_cast<uint8>(EMovementMode::Falling);
                if (Pawn && !FortAI::IsGuard(Pawn)) std::printf("  candidate=%s team=%d health=%.1f hidden=%d skydiving=%d parachute=%d mode=%u/%u\n",
                    Pawn.GetName().c_str(), Team, AFortPlayerPawnAthena(Pawn).GetHealth(), Pawn.GetBoolProperty("bHidden"),
                    Pawn.GetBoolProperty("bIsSkydiving"), Pawn.GetBoolProperty("bIsParachuteOpen"), Mode, Movement.GetProperty<uint8>("CustomMovementMode"));
                if (!Pawn || FortAI::IsGuard(Pawn) || Team < 0 || (Bots.size() == 1 && Team == FirstTeam) ||
                    Pawn.GetBoolProperty("bIsDBNO") || AFortPlayerPawnAthena(Pawn).GetHealth() <= 0 || (!TeamOnly &&
                    (Pawn.GetBoolProperty("bHidden") || Pawn.GetBoolProperty("bIsSkydiving") || Pawn.GetBoolProperty("bIsParachuteOpen") ||
                    !Landed))) continue;
                Bots.push_back(Pawn); Controllers.push_back(PC); FirstTeam = Team;
                if (Bots.size() == 2) break;
            }
            if (Bots.size() != 2) { std::printf("  need two living player bots on different teams%s\n", TeamOnly ? "" : " (landed)"); ++TestFailures; return; }
            const auto TeamLibrary = Runtime.GetClassDefaultObject("FortKismetLibrary");
            bool TeamsMatch = true;
            for (size_t I = 0; I < 2; ++I) {
                const int32 StateTeam = AFortPlayerStateAthena(Controllers[I].GetObjectProperty("PlayerState")).GetTeamIndex();
                // The pawn's native team is not a reflected property on Mac.
                // Ask the interface used by native damage, not a default value.
                struct { FRemoteAddress Actor; uint8 ReturnValue = 255; uint8 Pad[7]{}; } Team{Bots[I].GetAddress()};
                static_assert(sizeof(Team) == 16);
                const bool Read = TeamLibrary.InvokeFunction("GetActorTeam", &Team, sizeof(Team));
                std::printf("  bot%zu native pawn team=%u player-state team=%d read=%d\n", I + 1, Team.ReturnValue, StateTeam, Read);
                TeamsMatch &= Read && Team.ReturnValue == StateTeam;
            }
            if (!TeamsMatch) ++TestFailures;
            if (!TeamsMatch || TeamOnly) return;
            const auto Rifle = Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/WID_Assault_Auto_Athena_C_Ore_T02.WID_Assault_Auto_Athena_C_Ore_T02");
            if (!Rifle) { ++TestFailures; return; }
            struct FRestore {
                std::vector<std::function<void()>> Work;
                ~FRestore() { for (auto It = Work.rbegin(); It != Work.rend(); ++It) (*It)(); }
            } Restore;
            const auto SaveBool = [&](const FObjectHandle& Actor, const char* Name, bool Value) {
                const bool Previous = Actor.GetBoolProperty(Name);
                Restore.Work.push_back([=]() { Actor.SetBoolProperty(Name, Previous); }); Actor.SetBoolProperty(Name, Value);
            };
            // The high, unbreakable floor removes terrain, water and unrelated
            // combat from the measurement without consuming map structures.
            auto Transform = FTransform::FromLocation(AActor(Bots.front()).GetActorLocation() + FVector(0,0,5000));
            Transform.Scale3D = {64,64,1};
            const auto Platform = World.BeginDeferredSpawnActor(Runtime.FindClass("PBWA_W1_Floor_C"), Transform);
            if (!Platform) { ++TestFailures; return; }
            Restore.Work.push_back([=]() { AActor(Platform).DestroyActor(); });
            Platform.SetBoolProperty("bForciblyStructurallySupported", true); Platform.SetBoolProperty("bRegisterWithStructuralGrid", false);
            if (!World.FinishSpawningActor(Platform, Transform)) { ++TestFailures; return; }
            struct { FRemoteAddress Owner, Controller; uint8 Animations = 0; uint8 Pad[7]{}; } Init{Platform.GetAddress(), 0};
            Platform.SetBoolProperty("bPlayerPlaced", true); Platform.InvokeFunction("InitializeKismetSpawnedBuildingActor", &Init, sizeof(Init));
            Platform.SetBoolProperty("bCanBeDamaged", false);
            // A floor's pivot is the middle of its -Y edge: the fixture stands in
            // the middle of the platform, not on that edge above the water.
            const auto Middle = Transform.Translation + FVector(0, 256 * Transform.Scale3D.Y, 0);
            const auto Floor = FortAI::Trace(Bots.front(), Middle + FVector(0,0,200), Middle - FVector(0,0,200));
            if (!Floor.bValid || !Floor.bBlocking || Floor.Actor != Platform) { std::printf("  temporary floor has no collision\n"); ++TestFailures; return; }
            const auto Origin = Floor.Point + FVector(0,0,90);
            for (const auto& Pawn : World.GetAllActorsOfClass(Runtime.FindClass("FortPlayerPawnAthena")))
                if (Pawn != Bots[0] && Pawn != Bots[1]) SaveBool(Pawn, "bHidden", true);
            const auto Indicator = World.GetGameState().GetObjectProperty("SafeZoneIndicator");
            const float CombatTime = AFortGameStateAthena(World.GetGameState()).GetServerWorldTimeSeconds();
            if (TestRotation && !Indicator) { std::printf("  rotation test needs the native storm indicator\n"); ++TestFailures; return; }
            if (Indicator) {
                for (const char* Name : {"LastRadius", "Radius", "NextRadius", "NextNextRadius", "SafeZoneStartShrinkTime", "SafeZoneFinishShrinkTime"}) {
                    const float Previous = Indicator.GetProperty<float>(Name);
                    Restore.Work.push_back([=]() { Indicator.SetProperty(Name, Previous); });
                    float Value = 1.0e9f;
                    if (TestRotation) {
                        if (std::string_view(Name) == "NextRadius" || std::string_view(Name) == "NextNextRadius") Value = 1500;
                        else if (std::string_view(Name) == "SafeZoneStartShrinkTime") Value = CombatTime + 30;
                        else if (std::string_view(Name) == "SafeZoneFinishShrinkTime") Value = CombatTime + 240;
                    }
                    Indicator.SetProperty(Name, Value);
                }
                for (const char* Name : {"LastCenter", "NextCenter", "NextNextCenter"}) {
                    const auto Previous = Indicator.GetProperty<FVector>(Name);
                    Restore.Work.push_back([=]() { Indicator.SetProperty(Name, Previous); });
                    Indicator.SetProperty(Name, TestRotation && std::string_view(Name) != "LastCenter" ? Origin + FVector(40000,0,0) : Origin);
                }
            }
            std::set<FRemoteAddress> PreviousWalls;
            for (const char* Kind : {"BuildingWall", "BuildingStairs"})
                for (const auto& Wall : World.GetAllActorsOfClass(Runtime.FindClass(Kind))) PreviousWalls.insert(Wall.GetAddress());
            Restore.Work.push_back([=]() {
                for (const char* Kind : {"BuildingWall", "BuildingStairs"})
                    for (const auto& Wall : World.GetAllActorsOfClass(Runtime.FindClass(Kind)))
                        if (!PreviousWalls.contains(Wall.GetAddress()) &&
                            (Wall.GetObjectProperty("Owner") == Controllers[0] || Wall.GetObjectProperty("Owner") == Controllers[1])) AActor(Wall).DestroyActor();
            });
            const auto AmmoTotal = [](const FFortInventory& Inventory) {
                int32 Total = 0;
                for (int32 I = 0; I < Inventory.GetItemCount(); ++I) {
                    const auto Entry = Inventory.GetItemAt(I);
                    if (Entry.ItemDefinition.IsA("FortWeaponRangedItemDefinition")) Total += std::max(0, Entry.LoadedAmmo);
                    else if (Entry.ItemDefinition.IsA("FortAmmoItemDefinition")) Total += std::max(0, Entry.Count);
                }
                return Total;
            };
            int32 AmmoBefore[2]{}; float DurabilityBefore[2]{}, Damage[2]{}; bool Fired[2]{}, Attributed[2]{}, HasAttribution[2]{};
            for (size_t I = 0; I < 2; ++I) {
                const auto Bot = Bots[I], PC = Controllers[I], Movement = Bot.GetObjectProperty("CharacterMovement");
                AFortPlayerPawnAthena Player(Bot); const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
                Inventory.SyncEquippedAmmo();
                std::vector<FFortItemEntryView> Items;
                for (int32 J = 0; J < Inventory.GetItemCount(); ++J) Items.push_back(Inventory.GetItemAt(J));
                const auto Weapon = Bot.GetObjectProperty("CurrentWeapon"), LastHitBy = Bot.GetObjectProperty("LastHitBy");
                const auto Equipped = Weapon.GetProperty<FGuid>("ItemEntryGuid");
                const auto Position = AActor(Bot).GetActorLocation(); const auto Rotation = AActor(Bot).GetActorRotation();
                const auto Facing = PC.GetProperty<FRotator>("ControlRotation");
                const uint8 MovementMode = Movement.GetProperty<uint8>("MovementMode"), CustomMode = Movement.GetProperty<uint8>("CustomMovementMode");
                const auto Velocity = Movement.GetProperty<FVector>("Velocity"), Acceleration = Movement.GetProperty<FVector>("Acceleration");
                const float Health = Player.GetHealth(), Shield = Player.GetShield();
                float Maximum = 0;
                if (!Bot.InvokeFunction("GetMaxShield", &Maximum, sizeof(Maximum)) || !std::isfinite(Maximum) || Maximum < 0) { ++TestFailures; return; }
                const bool Crouched = Bot.GetBoolProperty("bIsCrouched");
                for (const char* Name : {"bForceMaxAccel", "bCanWalkOffLedges", "bUseControllerDesiredRotation", "bOrientRotationToMovement"})
                    SaveBool(Movement, Name, Movement.GetBoolProperty(Name));
                SaveBool(Bot, "bUseControllerRotationYaw", Bot.GetBoolProperty("bUseControllerRotationYaw"));
                SaveBool(PC, "bSetControlRotationFromPawnOrientation", PC.GetBoolProperty("bSetControlRotationFromPawnOrientation"));
                for (const char* Name : {"BrakingDecelerationWalking", "BrakingFrictionFactor"}) {
                    const float Value = Movement.GetProperty<float>(Name);
                    Restore.Work.push_back([=]() { Movement.SetProperty(Name, Value); });
                }
                const auto RotationRate = Movement.GetProperty<FRotator>("RotationRate");
                Restore.Work.push_back([=]() { Movement.SetProperty("RotationRate", RotationRate); });
                Restore.Work.push_back([=]() {
                    uint8 Mode = 0; Bot.InvokeFunction("PawnStopFire", &Mode, sizeof(Mode)); Bot.InvokeFunction("StopJumping");
                    // Never resurrect a pawn after native death side effects.
                    if (Player.GetHealth() <= 0 || Bot.GetBoolProperty("bIsDBNO")) { ++TestFailures; return; }
                    AFortPlayerPawnAthena(Bot).SetMaxShield(Maximum); AFortPlayerPawnAthena(Bot).SetHealth(Health); AFortPlayerPawnAthena(Bot).SetShield(Shield);
                    Bot.SetObjectProperty("LastHitBy", LastHitBy);
                    AActor(Bot).TeleportTo(Position, Rotation); AFortPlayerPawnAthena(Bot).SetMovementMode(static_cast<EMovementMode>(MovementMode), CustomMode);
                    Movement.SetProperty("Velocity", Velocity); Movement.SetProperty("Acceleration", Acceleration);
                    PC.InvokeFunction("SetControlRotation", const_cast<FRotator*>(&Facing), sizeof(Facing));
                    bool ClientSimulation = false; Bot.InvokeFunction(Crouched ? "Crouch" : "UnCrouch", &ClientSimulation, sizeof(ClientSimulation));
                    for (int32 J = Inventory.GetItemCount() - 1; J >= 0; --J) {
                        const auto Current = Inventory.GetItemAt(J);
                        if (std::none_of(Items.begin(), Items.end(), [&](const auto& Item) { return Item.ItemGuid == Current.ItemGuid; })) Inventory.RemoveItem(Current.ItemGuid);
                    }
                    for (const auto& Item : Items) {
                        if (!Inventory.FindItemByGuid(Item.ItemGuid).IsValid()) Inventory.AddItem(Item.ItemDefinition, Item.Count, Item.LoadedAmmo);
                        else { Inventory.SetItemCount(Item.ItemGuid, Item.Count); Inventory.SetItemLoadedAmmo(Item.ItemGuid, Item.LoadedAmmo); }
                    }
                    const auto CurrentWeapon = Bot.GetObjectProperty("CurrentWeapon");
                    for (const auto& Item : Items)
                        if (CurrentWeapon && Item.ItemGuid == CurrentWeapon.GetProperty<FGuid>("ItemEntryGuid")) CurrentWeapon.SetProperty("AmmoCount", Item.LoadedAmmo);
                    if (Inventory.FindItemByGuid(Equipped).IsValid()) Inventory.EquipItem(Equipped);
                });
                SaveBool(Bot, "bCanBeDamaged", true);
                HasAttribution[I] = Bot.HasProperty("LastHitBy");
                if (HasAttribution[I] && !Bot.SetObjectProperty("LastHitBy", FObjectHandle())) { ++TestFailures; return; }
                Player.SetMaxShield(10000); Player.SetShield(10000); Player.SetHealth(100);
                // Materials let the measurement show building under fire too.
                if (Parts.size() > 1 && Parts[1] == "measure") Inventory.AddResource(EFortResourceType::Wood, 120);
                if (Player.GetShield() < 9000) { std::printf("  could not raise shield safely\n"); ++TestFailures; return; }
                const bool LoanRifle = !Inventory.FindItemByDefinition(Rifle).IsValid();
                if (LoanRifle) Inventory.AddItem(Rifle, 1, FFortLoot::GetClipSize(Rifle));
                const auto Gun = Inventory.FindItemByDefinition(Rifle);
                if (!Gun.IsValid() || !Inventory.EquipItem(Gun.ItemGuid)) { ++TestFailures; return; }
                const auto FixtureWeapon = Bot.GetObjectProperty("CurrentWeapon");
                if (LoanRifle) Restore.Work.push_back([=]() {
                    if (Bot.GetObjectProperty("CurrentWeapon") == FixtureWeapon) {
                        FRemoteAddress Previous = FixtureWeapon.GetAddress();
                        Bot.SetObjectProperty("CurrentWeapon", Weapon);
                        Bot.InvokeFunction("OnRep_CurrentWeapon", &Previous, sizeof(Previous));
                    }
                    AActor(FixtureWeapon).DestroyActor();
                });
                if (!FixtureWeapon.SetProperty("AmmoCount", FFortLoot::GetClipSize(Rifle)) ||
                    !Inventory.SetItemLoadedAmmo(Gun.ItemGuid, FFortLoot::GetClipSize(Rifle)) ||
                    !AActor(Bot).TeleportTo(Origin + FVector(I == 0 ? -650 : 650,0,0), FRotator(0,I == 0 ? 0 : 180,0))) { ++TestFailures; return; }
                Player.SetMovementMode(EMovementMode::Walking, 0);
                FRotator Aim(0,I == 0 ? 0 : 180,0); PC.InvokeFunction("SetControlRotation", &Aim, sizeof(Aim));
                Movement.SetProperty("Velocity", FVector()); Movement.SetProperty("Acceleration", FVector());
                AmmoBefore[I] = AmmoTotal(Inventory); DurabilityBefore[I] = Player.GetHealth() + Player.GetShield();
                // The AI reads the shield attribute from memory: it must match the native getter.
                struct { float ReturnValue = -1; uint8 Pad[4]{}; } NativeShield;
                Bot.InvokeFunction("GetShield", &NativeShield, sizeof(NativeShield));
                std::printf("  bot%zu=%s team=%d damageable=%d ammo=%d shield memory=%.1f native=%.1f\n", I + 1, Bot.GetName().c_str(),
                    AFortPlayerStateAthena(PC.GetObjectProperty("PlayerState")).GetTeamIndex(), Bot.GetBoolProperty("bCanBeDamaged"), AmmoBefore[I],
                    Player.GetShield(), NativeShield.ReturnValue);
                if (std::fabs(Player.GetShield() - NativeShield.ReturnValue) > 0.5f) ++TestFailures;
            }
            for (size_t I = 0; I < 2; ++I) {
                const auto From = AActor(Bots[I]).GetActorLocation() + FVector(0,0,60);
                const auto To = AActor(Bots[1-I]).GetActorLocation() + FVector(0,0,40);
                const auto Sight = FortAI::Trace(Bots[I], From, To);
                std::printf("  bot%zu sight valid=%d blocking=%d actor=%s\n", I+1, Sight.bValid, Sight.bBlocking, Sight.Actor.GetName().c_str());
            }
            FFortAIBehavior Behavior;
            // :measure keeps both bots fighting for the whole window, to report
            // the delay before the first shot and the sustained rate of fire.
            const bool Measure = Parts.size() > 1 && Parts[1] == "measure";
            float FirstShot[2] = {-1, -1};
            int32 Rounds[2]{};
            const auto Start = FPlatformMisc::GetTimeMilliseconds();
            for (; FPlatformMisc::GetTimeMilliseconds() - Start < (Measure ? 15000u : 20000u);) {
                // An attached host already owns the bot decisions. With no host,
                // exercise the same production behavior locally, without forced fire.
                if (!bHostDrivesAI) Behavior.Tick(Engine, AFortGameStateAthena(World.GetGameState()).GetServerWorldTimeSeconds(), true);
                auto& Bridge = Runtime.GetBridge(); Bridge.EndGameThreadHold(); FPlatformMisc::SleepMilliseconds(100);
                if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
                for (size_t I = 0; I < 2; ++I) {
                    const FFortInventory Inventory{AFortPlayerControllerAthena(Controllers[I])}; Inventory.SyncEquippedAmmo();
                    Rounds[I] = std::max(Rounds[I], AmmoBefore[I] - AmmoTotal(Inventory));
                    Fired[I] |= Rounds[I] > 0;
                    if (Fired[I] && FirstShot[I] < 0) FirstShot[I] = (FPlatformMisc::GetTimeMilliseconds() - Start) / 1000.0f;
                    const AFortPlayerPawnAthena Player(Bots[I]);
                    Damage[I] = std::max(Damage[I], DurabilityBefore[I] - Player.GetHealth() - Player.GetShield());
                    Attributed[I] |= Damage[I] > 0 && Bots[I].GetObjectProperty("LastHitBy") == Controllers[1 - I];
                    if (Player.GetHealth() <= 0 || Bots[I].GetBoolProperty("bIsDBNO")) { ++TestFailures; return; }
                }
                if (!Measure && Fired[0] && Fired[1] && Damage[0] > 0 && Damage[1] > 0 &&
                    (!HasAttribution[0] || Attributed[0]) && (!HasAttribution[1] || Attributed[1])) break;
            }
            const float Elapsed = (FPlatformMisc::GetTimeMilliseconds() - Start) / 1000.0f;
            for (size_t I = 0; I < 2; ++I) {
                std::printf("  bot%zu fired=%d first shot=%.1f s rounds=%d (%.1f/s) received damage=%.1f last-hit enemy=%d driver=%s elapsed=%.1f s\n", I + 1,
                    Fired[I], FirstShot[I], Rounds[I], Rounds[I] / std::max(Elapsed, 0.1f), Damage[I], HasAttribution[I] ? int(Attributed[I]) : -1,
                    bHostDrivesAI ? "host" : "probe", Elapsed);
                if (!Fired[I] || Damage[I] <= 0) ++TestFailures;
            }
        } else if (Parts[0] == "test-ai-ramp") {
            // Which way a bot-built ramp rises at yaw 0, and where its pivot is:
            // heights over a grid around the requested location, on a temporary floor.
            const auto World = Engine.GetWorld();
            FObjectHandle Bot, Controller;
            for (const auto& PC : World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"))) {
                const auto Pawn = PC.GetObjectProperty("Pawn");
                if (Pawn && !FortAI::IsGuard(Pawn) && AFortPlayerPawnAthena(Pawn).GetHealth() > 0) { Bot = Pawn; Controller = PC; break; }
            }
            const auto RampClass = Runtime.FindClass("PBWA_W1_StairW_C");
            if (!Bot || !RampClass) { std::printf("  need a player bot (%d) and the wood ramp class (%d)\n", bool(Bot), bool(RampClass)); ++TestFailures; return; }
            auto Transform = FTransform::FromLocation(AActor(Bot).GetActorLocation() + FVector(0, 0, 6000));
            Transform.Scale3D = {8, 8, 1};
            const auto Platform = World.BeginDeferredSpawnActor(Runtime.FindClass("PBWA_W1_Floor_C"), Transform);
            if (!Platform) { ++TestFailures; return; }
            Platform.SetBoolProperty("bForciblyStructurallySupported", true); Platform.SetBoolProperty("bRegisterWithStructuralGrid", false);
            if (!World.FinishSpawningActor(Platform, Transform)) { AActor(Platform).DestroyActor(); ++TestFailures; return; }
            struct { FRemoteAddress Owner, Controller; uint8 Animations = 0; uint8 Pad[7]{}; } Init{Platform.GetAddress(), 0};
            Platform.SetBoolProperty("bPlayerPlaced", true); Platform.InvokeFunction("InitializeKismetSpawnedBuildingActor", &Init, sizeof(Init));
            const auto Floor = FortAI::Trace(Bot, Transform.Translation + FVector(0, 0, 200), Transform.Translation - FVector(0, 0, 200));
            if (!Floor.bValid || !Floor.bBlocking || Floor.Actor != Platform)
            { std::printf("  temporary floor has no collision\n"); AActor(Platform).DestroyActor(); ++TestFailures; return; }
            const FFortInventory Inventory{AFortPlayerControllerAthena(Controller)};
            Inventory.AddResource(EFortResourceType::Wood, 10);
            // A floor covers the cell on its local +Y side: stay well inside it.
            const auto Origin = Floor.Point + FVector(0, 1024, 0);
            const auto Ramp = FortAI::PlaceBotBuilding(World, Controller, RampClass, Origin, FRotator(0, FortAI::RampRiseYaw, 0));
            std::printf("  ramp=%s at (%.0f, %.0f, %.0f) yaw %.0f\n", Ramp.GetName().c_str(), Origin.X, Origin.Y, Origin.Z, FortAI::RampRiseYaw);
            if (!Ramp) { AActor(Platform).DestroyActor(); ++TestFailures; return; }
            // Height above the floor along X, on three rows: the ramp must
            // rise toward +X up to its pivot edge and leave floor beyond it.
            const float Xs[] = {-576, -448, -320, -192, -64, 128};
            float Center[6]{};
            for (const float Y : {192.0f, 0.0f, -192.0f}) {
                std::printf("  y=%+5.0f:", Y);
                for (size_t I = 0; I < std::size(Xs); ++I) {
                    const auto Point = Origin + FVector(Xs[I], Y, 0);
                    const auto Hit = FortAI::Trace(Bot, Point + FVector(0, 0, 700), Point - FVector(0, 0, 100));
                    const float Height = Hit.bValid && Hit.bBlocking ? Hit.Point.Z - Origin.Z : -1;
                    std::printf(" %6.0f", Height);
                    if (Y == 0) Center[I] = Height;
                }
                std::printf("\n");
            }
            const bool Rises = Center[0] < 40 && Center[1] < Center[2] && Center[2] < Center[3] && Center[3] < Center[4] &&
                Center[4] > 300 && Center[5] < 40;
            std::printf("  rises toward +X from x=-512 to its pivot edge: %d\n", Rises);
            if (!Rises) ++TestFailures;
            AActor(Ramp).DestroyActor(); AActor(Platform).DestroyActor();
        } else if (Parts[0] == "test-ai-behavior") {
            FFortAIBehavior Behavior;
            const auto World = Engine.GetWorld();
            auto WorldTime = [&]() { return AFortGameStateAthena(World.GetGameState()).GetServerWorldTimeSeconds(); };
            const auto Controllers = World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"));
            if (Controllers.empty()) { ++TestFailures; return; }
            const auto Pawn = Controllers.front().GetObjectProperty("Pawn");
            const FVector Before = AActor(Pawn).GetActorLocation();
            const bool Combat = Parts.size() > 1 && Parts[1] == "combat";
            const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
            const int32 AmmoBefore = Weapon.GetProperty<int32>("AmmoCount", -1);
            if (Combat) {
                const auto PC = Engine.GetLocalPlayer().GetObjectProperty("PlayerController");
                const auto Human = PC.GetObjectProperty("Pawn");
                uint64 Exit[2]{}; Human.InvokeFunction("ServerOnExitVehicle", Exit, sizeof(Exit));
                AFortPlayerStateAthena(PC.GetObjectProperty("PlayerState")).SetTeamIndex(99, true);
                AFortPlayerPawnAthena(Human).SetCanBeDamaged(false);
                AActor(Human).TeleportTo(Before + FVector(500,0,30), {});
                FRotator Face(0,0,0); Controllers.front().InvokeFunction("SetControlRotation", &Face, sizeof(Face));
            }
            const auto Move = Pawn.GetObjectProperty("CharacterMovement");
            std::printf("  pawn=%s health=%.1f mode=%u hidden=%d position=%.0f,%.0f,%.0f\n", Pawn.GetName().c_str(), AFortPlayerPawnAthena(Pawn).GetHealth(), Move.GetProperty<uint8>("MovementMode"), Pawn.GetBoolProperty("bHidden"), Before.X, Before.Y, Before.Z);
            const auto Floor = FortAI::Trace(Pawn, Before, Before - FVector(0,0,500));
            std::printf("  floor valid=%d blocking=%d normal=%.2f actor=%s\n", Floor.bValid, Floor.bBlocking, Floor.Normal.Z, Floor.Actor.GetName().c_str());
            for (int Index = 0; Index < 80; ++Index) {
                Behavior.Tick(Engine, WorldTime(), Combat);
                auto& Bridge = Runtime.GetBridge();
                Bridge.EndGameThreadHold();
                FPlatformMisc::SleepMilliseconds(100);
                if (!Bridge.BeginGameThreadHold(5000)) { ++TestFailures; return; }
            }
            const FVector After = AActor(Pawn).GetActorLocation();
            std::printf("  patrol displacement=%.1f cm controller=%s\n", FVector::Distance2D(Before, After), Controllers.front().GetName().c_str());
            if (!Combat && FVector::Distance2D(Before, After) < 50) ++TestFailures;
            if (Combat) {
                const int32 AmmoAfter = Weapon.GetProperty<int32>("AmmoCount", -1);
                std::printf("  combat weapon=%s ammo=%d -> %d\n", Weapon.GetName().c_str(), AmmoBefore, AmmoAfter);
                if (AmmoBefore < 0 || AmmoAfter >= AmmoBefore) ++TestFailures;
                const uint8 Mode=0; Pawn.InvokeFunction("PawnStopFire", const_cast<uint8*>(&Mode), sizeof(Mode));
            }
        } else if (Parts[0] == "test-vehicle") {
            const auto World = Engine.GetWorld();
            const auto PC = Engine.GetLocalPlayer().GetObjectProperty("PlayerController");
            const auto Pawn = PC.GetObjectProperty("Pawn");
            const auto Vehicles = World.GetAllActorsOfClass(Runtime.FindClass(Parts.size() > 1 ? Parts[1] : "FortDagwoodVehicle"));
            if (!Vehicles.empty() && Pawn) {
                if (Parts.size() > 2 && Parts[2] == "dry") {
                    struct { uint8 Behavior = 0; uint8 Padding[7]{}; FRemoteAddress ReturnValue = 0; } Exit;
                    Pawn.InvokeFunction("ServerOnExitVehicle", &Exit, sizeof(Exit));
                }
                // The nearest one, so a player standing beside it is not moved.
                auto Vehicle = Vehicles.front();
                float Best = 1e30f;
                for (const auto& Candidate : Vehicles) {
                    const float Distance = (AActor(Candidate).GetActorLocation() - AActor(Pawn).GetActorLocation()).SizeSquared();
                    if (Parts.size() > 2 && Parts[2] == "dry" && AActor(Candidate).GetActorLocation().Z < 0) continue;
                    if (Distance < Best) { Best = Distance; Vehicle = Candidate; }
                }
                if (Best == 1e30f) { ++TestFailures; return; }
                if (Best > 600.0f * 600.0f) AActor(Pawn).TeleportTo(AActor(Vehicle).GetActorLocation() + FVector(250, 0, 150), {});
                const bool Entered = TryNativeVehicleInteraction(Vehicle, PC, Pawn, Vehicle.GetObjectProperty("RootComponent"), 0, 0);
                FRemoteAddress Current = 0;
                Pawn.InvokeFunction("GetVehicleActor", &Current, sizeof(Current));
                std::printf("  entered=%d current=%llx expected=%llx vehicle=%s\n", Entered, Current, Vehicle.GetAddress(), Vehicle.GetName().c_str());
                if (!Entered || Current != Vehicle.GetAddress()) ++TestFailures;
            }
            else ++TestFailures;
        } else if (Parts[0] == "spawn-player-bot") {
            FFortAIDirector Director;
            Director.Initialize(Engine, {});
            const auto PC = Engine.GetLocalPlayer().GetObjectProperty("PlayerController");
            const auto Location = AActor(PC.GetObjectProperty("Pawn")).GetActorLocation();
            Director.SetSpawnLocationProvider([Location]() { return Location + FVector(300, 0, 100); });
            Director.QueuePlayerBots(1, 4, 1);
            Director.TickSpawning();
            std::printf("  spawned player bots=%d\n", Director.GetSpawnedCount());
        } else if (Parts[0] == "repair-map-ai") {
            const auto World = Engine.GetWorld();
            int32 Repaired = 0;
            for (const auto& Controller : World.GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController")))
            {
                FFortMapPopulation::RepairBotEquipment(Engine, World, Controller);
                if (++Repaired >= (Parts.size() > 1 ? std::stoi(Parts[1]) : 1)) break;
            }
        } else if (Parts[0] == "activate-map-ai") {
            const auto World = Engine.GetWorld();
            const auto Manager = FFortMapPopulation::EnsureBotManager(Engine, World);
            std::printf("  bot manager=%s\n", Manager ? Manager.GetFullName().c_str() : "<none>");
            for (const auto& Actor : World.GetAllActorsOfClass(Runtime.FindClass("BP_MANG_Spawner_C"))) {
                Actor.SetObjectProperty("ServerBotManager", Manager);
                std::printf("  %s invoked=%d\n", Actor.GetName().c_str(), Actor.InvokeFunction("SpawnAndConfigureAI"));
                std::printf("  spawned guards=%d\n", Actor.GetArrayProperty("Spawned Bots Array").ArrayNum);
            }
        } else if (Parts[0] == "perf-tables" && Parts.size() > 1) {
            const auto Class = Runtime.FindClass(Parts[1]);
            const uint64 Start = FPlatformMisc::GetTimeMilliseconds();
            const auto Tables = Engine.GetWorld().GetActorVTables(Class);
            std::printf("  %zu vtables in %llu ms\n", Tables.size(), FPlatformMisc::GetTimeMilliseconds() - Start);
        } else if (Parts[0] == "shuffle-seed") {
            // The locker shuffle seed of the athena profile (vtable slot 94) and its
            // season xp term (RVA 0x28f0b80) in the 13.40 Mac build.
            const auto Profiles = Runtime.FindObjectsOfClass(Runtime.FindClass("FortMcpProfileAthena"), 4);
            for (const auto& Profile : Profiles) {
                if (Profile.GetName().starts_with("Default__")) continue;
                const auto Table = Runtime.GetMemory().ReadPointer(Profile.GetAddress());
                const auto Seed = Runtime.GetBridge().CallFunction(Runtime.GetMemory().ReadPointer(Table + 94 * 8), {Profile.GetAddress()});
                const auto Xp = Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x28f0b80, {Profile.GetAddress()});
                std::printf("  %s seed=%u xp term=%u\n", Profile.GetName().c_str(), static_cast<uint32>(Seed), static_cast<uint32>(Xp));
                // The xp term counts only when stats.season_num equals this season.
                auto& Bridge = Runtime.GetBridge();
                const auto Owner = Bridge.CallFunction(Runtime.GetMemory().ReadPointer(Table + 0x158), {Profile.GetAddress()});
                const auto Data = Owner ? Runtime.GetMemory().ReadPointer(Owner + 0x190) : 0;
                const auto Item = Data ? Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + 0x3174880, {Data}) : 0;
                const auto Season = Item ? Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + 0x37ea160, {Item}) : 0;
                std::printf("    current season %d (%s)\n", Season ? Runtime.GetMemory().Read<int32>(Season + 0x140) : -1,
                    Runtime.MakeHandle(Season).GetFullName().c_str());
            }
        } else if (Parts[0] == "owner" && Parts.size() > 1) {
            // Classes, structs and functions that declare a property of this name.
            const auto& Memory = Runtime.GetMemory();
            const auto Names = Split(Parts[1], ',');
            for (const char* Kind : {"Class", "ScriptStruct", "Function", "BlueprintGeneratedClass"})
                for (const auto& Struct : Runtime.FindObjectsOfClass(Runtime.FindClass(Kind), 0))
                    for (auto Field = Memory.ReadPointer(Struct.GetAddress() + Layout.UStruct_ChildProperties); Field; Field = Memory.ReadPointer(Field + 0x20)) {
                        const auto Name = Runtime.GetNameString(Memory.Read<FName>(Field + 0x28));
                        if (std::find(Names.begin(), Names.end(), Name) != Names.end())
                            std::printf("  %s: %s %s +0x%x\n", Name.c_str(), Kind, Struct.GetPathName().c_str(), Memory.Read<int32>(Field + Layout.UProperty_Offset_Internal));
                    }
        } else if (Parts[0] == "widgets" && Parts.size() > 1) {
            // Live widgets whose path or class contains the text, with their
            // Visibility (0 visible, 1 collapsed, 2 hidden, 3/4 hit-test invisible).
            for (const auto& Widget : Runtime.FindObjectsOfClass(Runtime.FindClass("Widget"), 0)) {
                const auto Path = Widget.GetPathName(), Class = Widget.GetClass().GetName();
                if (Path.find(Parts[1]) == std::string::npos && Class.find(Parts[1]) == std::string::npos) continue;
                std::printf("  %s [%s] vis=%u opacity=%.2f\n", Path.c_str(), Class.c_str(),
                    Widget.GetProperty<uint8>("Visibility", 255), Widget.GetProperty<float>("RenderOpacity", -1));
            }
        } else if (Parts[0] == "set-bool" && Parts.size() > 3) {
            const auto Object = LiveObject(Parts[1]);
            std::printf("  set=%d\n", Object && Object.SetBoolProperty(Parts[2], Parts[3] == "1"));
        } else if (Parts[0] == "classes" && Parts.size() > 1) {
            for (const auto& Class : Runtime.FindObjectsOfClass(Runtime.FindClass("Class"), 0))
                if (Class.GetName().find(Parts[1]) != std::string::npos) std::printf("  %s\n", Class.GetFullName().c_str());
        } else if (Parts[0] == "xp-accolades" && Parts.size() > 1) {
            // The game's own XP, type and texts of accolades: xp-accolades:<AccoladeId>,<AccoladeId>...
            const auto TextLibrary = Runtime.GetClassDefaultObject("KismetTextLibrary");
            const auto SystemLibrary = Runtime.GetClassDefaultObject("KismetSystemLibrary");
            const auto Text = [&](const FObjectHandle& Object, const char* Property) {
                struct { uint8 Text[0x18]; FRemoteAddress Data; int32 Num, Max; } Parameters{};
                const auto Address = Object.GetPropertyAddress(Property);
                if (!Address || !Runtime.GetMemory().ReadRaw(Address, Parameters.Text, sizeof(Parameters.Text)) ||
                    !TextLibrary.InvokeFunction("Conv_TextToString", &Parameters, sizeof(Parameters)) || Parameters.Num <= 0 || Parameters.Num > 4096) return std::string();
                std::u16string Value(static_cast<size_t>(Parameters.Num - 1), 0);
                Runtime.GetMemory().ReadRaw(Parameters.Data, Value.data(), Value.size() * sizeof(char16_t));
                return FStringConv::ToNarrow(std::wstring(Value.begin(), Value.end()));
            };
            for (const auto& Name : Split(Parts[1], ',')) {
                const auto Definition = FortAssets::LoadAssetPath(Runtime, "/Game/Athena/Items/Accolades/" + Name + "." + Name, Runtime.FindClass("FortAccoladeItemDefinition"));
                if (!Definition) { std::printf("  %s: not found\n", Name.c_str()); continue; }
                int32 Xp = -1;
                Definition.InvokeFunction("GetAccoladeXpValue", &Xp, sizeof(Xp));
                struct { FRemoteAddress Object; FName Type, AssetName; } Id{Definition.GetAddress(), {}, {}};
                SystemLibrary.InvokeFunction("GetPrimaryAssetIdFromObject", &Id, sizeof(Id));
                std::printf("  %s: xp=%d type=%u priority=%u oncePerDay=%d id=%s:%s name=\"%s\" description=\"%s\"\n", Name.c_str(), Xp,
                    Definition.GetProperty<uint8>("AccoladeType"), Definition.GetProperty<uint8>("Priority"), Definition.GetBoolProperty("bOnlyAllowOncePerDay"),
                    Runtime.GetNameString(Id.Type).c_str(), Runtime.GetNameString(Id.AssetName).c_str(),
                    Text(Definition, "DisplayName").c_str(), Text(Definition, "Description").c_str());
            }
        } else if (Parts[0] == "test-xp-event") {
            // The host's XP for the local player: test-xp-event:<kill|chest|ammo|llama|storm|survival|victory>.
            // A fresh FFortXPEvents makes the kill the match's first one, and its first medal.
            const auto PC = LiveObject("pc"), XP = LiveObject("xp");
            if (!XP || !XP.GetBoolProperty("bRegisteredWithQuestManager")) { std::printf("  XP component not registered\n"); ++TestFailures; return; }
            const auto Totals = [&](const char* Step) {
                std::printf("  %s: PlayerXp=%d CurrentLevel=%d TotalXpEarned=%d Combat=%d Survival=%d Match=%d MedalBonus=%d accolades=%d\n", Step,
                    XP.GetProperty<int32>("PlayerXp"), XP.GetProperty<int32>("CurrentLevel"), XP.GetProperty<int32>("TotalXpEarned"),
                    XP.GetProperty<int32>("CombatXp"), XP.GetProperty<int32>("SurvivalXp"), XP.GetProperty<int32>("MatchXp"),
                    XP.GetProperty<int32>("MedalBonusXP"), XP.GetArrayProperty("PlayerAccolades").ArrayNum);
                return XP.GetProperty<int32>("TotalXpEarned");
            };
            const int32 Before = Totals("before");
            FFortXPEvents Events;
            Events.Initialize(Engine);
            const std::string Kind = Parts.size() > 1 ? Parts[1] : "kill";
            if (Kind == "kill") Events.RecordElimination(PC);
            else if (Kind == "chest" || Kind == "ammo" || Kind == "llama")
                Events.RecordSearch(PC, Kind == "ammo" ? EFortPickupSource::AmmoBox : Kind == "llama" ? EFortPickupSource::SupplyDrop : EFortPickupSource::Chest, Kind == "llama");
            else if (Kind == "storm") Events.RecordStormCircle(PC);
            else if (Kind == "survival") Events.RecordPlayersLeft(PC, 11, 10);
            else if (Kind == "victory") Events.RecordVictory(PC);
            if (!RunGame(2500)) { ++TestFailures; return; }
            const int32 After = Totals("after");
            for (const auto& Widget : Runtime.FindObjectsOfClass(Runtime.FindClass("UserWidget"), 0)) {
                const auto Class = Widget.GetClass().GetName();
                if (Class.find("XP") == std::string::npos && Class.find("Accolade") == std::string::npos && Class.find("Medal") == std::string::npos) continue;
                std::printf("    %s [%s] vis=%u\n", Widget.GetPathName().c_str(), Class.c_str(), Widget.GetProperty<uint8>("Visibility", 255));
            }
            const bool bPassed = After - Before == Events.GetMatchXp(PC) && After > Before;
            std::printf("  match xp=%d: %s\n", Events.GetMatchXp(PC), bPassed ? "XP shown" : "FAIL");
            if (!bPassed) ++TestFailures;
        } else if (Parts[0] == "test-xp-chest" || Parts[0] == "test-xp-kill") {
            // The running host's XP for a real action of the local player, with a screenshot
            // (console:shot showui) while the "+XP" pop is up. test-xp-chest opens the nearest
            // closed chest through the hooked ServerAttemptInteract; test-xp-kill shoots the
            // nearest bot on the ground with a pump shotgun. The match must have started.
            const auto PC = LiveObject("pc"), Pawn = LiveObject("pawn"), XP = LiveObject("xp");
            if (!Pawn || !XP) { std::printf("  needs the local pawn\n"); ++TestFailures; return; }
            const int32 Before = XP.GetProperty<int32>("TotalXpEarned"), LevelXpBefore = XP.GetProperty<int32>("PlayerXp");
            const auto Origin = AActor(Pawn).GetActorLocation();
            // The crosshair is the third-person camera's: aim from it, not from the pawn.
            const auto Face = [&](const FVector& Target) {
                FVector Camera = AActor(Pawn).GetActorLocation();
                PC.GetObjectProperty("PlayerCameraManager").InvokeFunction("GetCameraLocation", &Camera, sizeof(Camera));
                auto Rotation = FRotator::FromDirection(Target - Camera);
                PC.InvokeFunction("SetControlRotation", &Rotation, sizeof(Rotation));
            };
            const auto Shot = [&]() {
                const auto Viewport = Engine.GetGameViewportClient();
                return Viewport && UWorld(Viewport).ExecuteConsoleCommand("shot showui");
            };
            bool bDone = false;
            if (Parts[0] == "test-xp-chest") {
                FObjectHandle Chest;
                for (const auto& Actor : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("Tiered_Chest_Athena_C"))) {
                    if (FFortLoot::IsContainerSearched(Actor) || Actor.GetBoolProperty("bHidden")) continue;
                    if (!Chest || FVector::Distance2D(Origin, AActor(Actor).GetActorLocation()) < FVector::Distance2D(Origin, AActor(Chest).GetActorLocation())) Chest = Actor;
                }
                if (!Chest) { std::printf("  no closed chest\n"); ++TestFailures; return; }
                const auto Location = AActor(Chest).GetActorLocation();
                AActor(Pawn).TeleportTo(Location + FVector(-180, 0, 90), {});
                if (!RunGame(800)) { ++TestFailures; return; }
                Face(Location);
                const auto Component = PC.GetObjectProperty("InteractionComponent");
                const auto Function = Component.FindFunction("ServerAttemptInteract");
                auto Parameters = FortAssets::MakeParameters(Runtime, Function);
                const auto Put = [&](std::string_view Name, const auto& Value) {
                    const auto Field = Runtime.FindPropertyInStruct(Function.GetAddress(), Name);
                    if (!FortAssets::FitsIn(Parameters, Field, sizeof(Value))) return false;
                    std::memcpy(Parameters.data() + Field.Offset, &Value, sizeof(Value));
                    return true;
                };
                const uint8 Use = 0;
                const int32 Request = 1;
                const auto Root = Chest.GetObjectProperty("RootComponent");
                const bool Invoked = Put("ReceivingActor", Chest.GetAddress()) && Put("InteractComponent", Root.GetAddress()) &&
                    Put("InteractType", Use) && Put("InteractionBeingAttempted", Use) && Put("RequestID", Request) &&
                    Component.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size());
                if (!RunGame(600)) { ++TestFailures; return; }
                bDone = Invoked && FFortLoot::IsContainerSearched(Chest);
                std::printf("  %s at %.0f m: interact=%d searched=%d\n", Chest.GetName().c_str(), FVector::Distance2D(Origin, Location) / 100, Invoked, bDone);
            } else {
                FObjectHandle Victim;
                for (const auto& Controller : Engine.GetWorld().GetAllActorsOfClass(Runtime.FindClass("FortAthenaAIBotController"))) {
                    const auto Bot = Controller.GetObjectProperty("Pawn");
                    if (!Bot || AFortPlayerPawnAthena(Bot).GetHealth() <= 0.0f || Bot.GetBoolProperty("bIsDying") || Bot.GetBoolProperty("bIsSkydiving") ||
                        Bot.GetBoolProperty("bIsParachuteOpen")) continue;
                    if (!Victim || FVector::Distance2D(Origin, AActor(Bot).GetActorLocation()) < FVector::Distance2D(Origin, AActor(Victim).GetActorLocation())) Victim = Bot;
                }
                if (!Victim) { std::printf("  no bot on the ground\n"); ++TestFailures; return; }
                const FFortInventory Inventory{AFortPlayerControllerAthena(PC)};
                const auto Definition = Runtime.FindOrLoadObject("/Game/Athena/Items/Weapons/WID_Shotgun_Standard_Athena_C_Ore_T03.WID_Shotgun_Standard_Athena_C_Ore_T03");
                auto Item = Inventory.FindItemByDefinition(Definition);
                if (!Item.IsValid()) { Inventory.AddItem(Definition, 1, FFortLoot::GetClipSize(Definition)); Item = Inventory.FindItemByDefinition(Definition); }
                const auto Ammo = FFortLoot::GetAmmoDefinition(Definition);
                if (Inventory.FindItemByDefinition(Ammo).Count < 20) Inventory.AddItem(Ammo, 30);
                if (!Item.IsValid() || !Inventory.EquipItem(Item.ItemGuid) || !RunGame(1200)) { ++TestFailures; return; }
                if (const auto Weapon = LiveObject("weapon"); Weapon && Weapon.GetProperty<int32>("AmmoCount") == 0) {
                    Weapon.InvokeFunction("Reload");
                    if (!RunGame(6000)) { ++TestFailures; return; }
                }
                const uint8 Mode = 0;
                for (int32 Attempt = 0; Attempt < 8 && !bDone; ++Attempt) {
                    const auto Target = AActor(Victim).GetActorLocation();
                    AActor(Pawn).TeleportTo(Target + FVector(-220, 0, 30), {});
                    if (!RunGame(150)) { ++TestFailures; return; }
                    Face(Target);
                    Pawn.InvokeFunction("PawnStartFire", const_cast<uint8*>(&Mode), sizeof(Mode));
                    const bool bRan = RunGame(150);
                    Pawn.InvokeFunction("PawnStopFire", const_cast<uint8*>(&Mode), sizeof(Mode));
                    if (!bRan || !RunGame(850)) { ++TestFailures; return; }
                    bDone = !FFortKillFeed::IsLive(Victim) || AFortPlayerPawnAthena(Victim).GetHealth() <= 0.0f || Victim.GetBoolProperty("bIsDying");
                    std::printf("  shot %d at %s: health=%.0f shield=%.0f\n", Attempt + 1, Victim.GetName().c_str(),
                        bDone ? 0.0f : AFortPlayerPawnAthena(Victim).GetHealth(), bDone ? 0.0f : AFortPlayerPawnAthena(Victim).GetShield());
                }
            }
            // The host awards on its next tick; the pop then rises for about 2 s.
            if (!RunGame(500)) { ++TestFailures; return; }
            std::printf("  screenshot=%d\n", Shot());
            if (!RunGame(2500)) { ++TestFailures; return; }
            const int32 Gained = XP.GetProperty<int32>("TotalXpEarned") - Before;
            std::printf("  TotalXpEarned +%d, PlayerXp %d -> %d, accolades=%d: %s\n", Gained, LevelXpBefore, XP.GetProperty<int32>("PlayerXp"),
                XP.GetArrayProperty("PlayerAccolades").ArrayNum, bDone && Gained > 0 ? "XP awarded" : "FAIL");
            if (!bDone || Gained <= 0) ++TestFailures;
        } else if (Parts[0] == "count" && Parts.size() > 1) {
            std::printf("  %zu\n", Runtime.FindObjectsOfClass(Runtime.FindClass(Parts[1]), 0).size());
        } else if ((Parts[0] == "load" || Parts[0] == "load-asset") && Parts.size() > 1) {
            const auto Object = Parts[0] == "load-asset"
                ? Runtime.LoadObject(Parts[1], Runtime.FindClass("Object"))
                : FortAssets::LoadAssetPath(Runtime, Command.substr(5), {});
            std::printf("  %s\n", Object.GetFullName().c_str());
            if (!Object) ++TestFailures;
            if (Object && Parts[0] == "load") DumpMembers(Object.GetClass().GetAddress(), {}, Object.GetAddress());
        } else if (Parts[0] == "spawn-niagara" && Parts.size() == 2) {
            const auto World = Engine.GetWorld().GetObject();
            const auto Library = Runtime.GetClassDefaultObject("NiagaraFunctionLibrary");
            const auto System = Runtime.LoadObject(Parts[1], Runtime.FindClass("NiagaraSystem"));
            if (!World || !Library || !System) { std::printf("  missing world, Niagara library or system\n"); ++TestFailures; return; }
            struct FSpawnNiagaraAtLocation {
                FRemoteAddress WorldContext;
                FRemoteAddress SystemTemplate;
                FVector Location;
                FRotator Rotation;
                FVector Scale{1.0f, 1.0f, 1.0f};
                uint8 bAutoDestroy = 1;
                uint8 bAutoActivate = 1;
                uint8 PoolingMethod = 0;
                uint8 bPreCullCheck = 0;
                FRemoteAddress Result = 0;
            };
            static_assert(offsetof(FSpawnNiagaraAtLocation, Result) == 0x38);
            FSpawnNiagaraAtLocation Params{World.GetAddress(), System.GetAddress(), {}, {}};
            const auto Pawn = LiveObject("pawn");
            if (Pawn) Params.Location = AActor(Pawn).GetActorLocation();
            const bool Called = Library.InvokeFunction("SpawnSystemAtLocation", &Params, sizeof(Params));
            const auto Component = Runtime.MakeHandle(Params.Result);
            std::printf("  spawned=%d %s\n", Called && bool(Component), Component.GetFullName().c_str());
            if (!Called || !Component) ++TestFailures;
        } else if (Parts[0] == "spawn-emitter" && Parts.size() >= 2) {
            // spawn-emitter:<object path>[:<distance ahead>:<height>:<scale>] in front of the local camera.
            const auto World = Engine.GetWorld().GetObject();
            const auto Statics = Runtime.GetClassDefaultObject("GameplayStatics");
            const auto System = Runtime.LoadObject(Parts[1], Runtime.FindClass("ParticleSystem"));
            if (!World || !Statics || !System) { std::printf("  missing world or particle system\n"); ++TestFailures; return; }
            struct FSpawnEmitterAtLocation {
                FRemoteAddress WorldContext, Template;
                FVector Location; FRotator Rotation; FVector Scale;
                uint8 bAutoDestroy = 1, PoolingMethod = 0, bAutoActivate = 1, Pad = 0;
                FRemoteAddress Result = 0;
            };
            static_assert(offsetof(FSpawnEmitterAtLocation, Result) == 56);
            const float Ahead = Parts.size() > 2 ? std::stof(Parts[2]) : 2000.f, Up = Parts.size() > 3 ? std::stof(Parts[3]) : 0.f;
            const float Scale = Parts.size() > 4 ? std::stof(Parts[4]) : 1.f;
            FSpawnEmitterAtLocation Params{World.GetAddress(), System.GetAddress(), {}, {}, {Scale, Scale, Scale}};
            const auto Camera = LiveObject("pc").GetObjectProperty("PlayerCameraManager");
            FVector Eye{}; FRotator View{};
            if (Camera) {
                Camera.InvokeFunction("GetCameraLocation", &Eye, sizeof(Eye));
                Camera.InvokeFunction("GetCameraRotation", &View, sizeof(View));
            }
            const float Yaw = View.Yaw * 3.14159265f / 180.f;
            Params.Location = FVector(Eye.X + Ahead * std::cos(Yaw), Eye.Y + Ahead * std::sin(Yaw), Eye.Z + Up);
            const bool Called = Statics.InvokeFunction("SpawnEmitterAtLocation", &Params, sizeof(Params));
            std::printf("  eye=(%.0f %.0f %.0f yaw %.0f) spawned=%d %s\n", Eye.X, Eye.Y, Eye.Z, View.Yaw, Called && Params.Result,
                Runtime.MakeHandle(Params.Result).GetFullName().c_str());
            if (!Called || !Params.Result) ++TestFailures;
        } else if (Parts[0] == "table" && Parts.size() > 1) {
            const auto Table = FortAssets::LoadAssetPath(Runtime, Command.substr(6), Runtime.FindClass("DataTable"));
            const auto Type = Table.GetObjectProperty("RowStruct");
            std::printf("  table=%s rows=%s\n", Table.GetFullName().c_str(), Type.GetFullName().c_str());
            for (const auto& Row : FortAssets::ReadDataTableRows(Table)) {
                std::printf("  row=%s\n", Runtime.GetNameString(Row.Name).c_str());
                DumpMembers(Type.GetAddress(), {}, Row.Data);
            }
        } else if (Parts[0] == "primary-asset" && Parts.size() > 2) {
            struct FPrimaryLookup { FName Type; FName Name; FRemoteAddress Object = 0; };
            static_assert(sizeof(FPrimaryLookup) == 24, "Verified KismetSystemLibrary ABI");
            FPrimaryLookup Params{Runtime.CreateName(Parts[1]), Runtime.CreateName(Parts[2]), 0};
            const auto Library = Runtime.GetClassDefaultObject("KismetSystemLibrary");
            const bool Called = Library && Library.InvokeFunction("GetObjectFromPrimaryAssetId", &Params, sizeof(Params));
            const auto Object = Runtime.MakeHandle(Params.Object);
            std::printf("  resolved=%d %s:%s -> %s\n", Called && bool(Object), Parts[1].c_str(), Parts[2].c_str(), Object.GetFullName().c_str());
            if (!Called || !Object) ++TestFailures;
        } else if (Parts[0] == "competitive-state") {
            // The client's active ranked event: the game instance's events service (+0x7a8)
            // keeps EventId, EventWindowId and EventGroupId at +0x200, +0x210 and +0x220.
            const auto GameInstance = Engine.GetWorld().GetOwningGameInstance();
            const auto Service = GameInstance ? Runtime.GetMemory().ReadPointer(GameInstance.GetAddress() + 0x7a8) : 0;
            const auto Text = [&](FRemoteAddress Address) {
                const auto String = Runtime.GetMemory().Read<FScriptArrayView>(Address);
                std::u16string Wide(String.ArrayNum > 1 && String.ArrayNum < 256 ? String.ArrayNum - 1 : 0, u'\0');
                if (!Wide.empty()) Runtime.GetMemory().ReadRaw(String.Data, Wide.data(), Wide.size() * sizeof(char16_t));
                return std::string(Wide.begin(), Wide.end());
            };
            std::printf("  service=0x%llx event='%s' window='%s' group='%s'\n", Service, Service ? Text(Service + 0x200).c_str() : "",
                Service ? Text(Service + 0x210).c_str() : "", Service ? Text(Service + 0x220).c_str() : "");
            // The local player keeps the event its matchmaking chose (+0x6f0 event, +0x700 window).
            const auto Local = Engine.GetLocalPlayer();
            if (Local) std::printf("  local player %s event='%s' window='%s'\n", Local.GetClass().GetName().c_str(),
                Text(Local.GetAddress() + 0x6f0).c_str(), Text(Local.GetAddress() + 0x700).c_str());
        } else if (Parts[0] == "poke-name" && Parts.size() > 3) {
            // poke-name:<object>:<hex offset>:<name>, e.g. a soft class path's FName (+0x10 in the pointer).
            const auto Object = LiveObject(Parts[1]);
            const auto Name = Runtime.CreateName(Parts[3]);
            std::printf("  written=%d\n", Object && !Name.IsNone() &&
                Runtime.GetMemory().Write(Object.GetAddress() + std::stoull(Parts[2], nullptr, 16), Name));
        } else if (Parts[0] == "clear-ranked-event") {
            // Empties the active event's three FStrings (their Num), as a client between matches.
            const auto GameInstance = Engine.GetWorld().GetOwningGameInstance();
            const auto Service = GameInstance ? Runtime.GetMemory().ReadPointer(GameInstance.GetAddress() + 0x7a8) : 0;
            bool Cleared = Service != 0;
            for (const int32 Offset : {0x208, 0x218, 0x228}) Cleared = Service && Runtime.GetMemory().Write<int32>(Service + Offset, 0) && Cleared;
            std::printf("  cleared=%d\n", Cleared);
        } else if (Parts[0] == "report-kill" && Parts.size() > 1) {
            // report-kill:solo (ClientReportKill) or report-kill:team (the host's team kill credit).
            const auto State = LiveObject("pc").GetObjectProperty("PlayerState");
            if (Parts[1] == "team") {
                // As the host credits an arena kill (FFortKillFeed::ReportTeamKill).
                FFortKillFeed().ReportTeamKill(AFortGameStateAthena(LiveObject("gamestate")), State);
                std::printf("  team kills=%d\n", State.GetProperty<int32>("TeamKillScore"));
            } else {
                FRemoteAddress Victim = State.GetAddress();
                std::printf("  called=%d\n", State && State.InvokeFunction("ClientReportKill", &Victim, sizeof(Victim)));
            }
        } else if (Parts[0] == "report-placement" && Parts.size() > 2) {
            // report-placement:<rank>:<points>, the Arena HUD's placement points pop.
            std::printf("  called=%d\n", FortArena::NotifyPlacement(LiveObject("pc"), std::stoi(Parts[1]), std::stoi(Parts[2])));
        } else if (Parts[0] == "notify-match-entered" && Parts.size() > 1) {
            // A late ClientNotifyMatchEntered, as a guest receives it after its HUD exists.
            const auto Event = FortArena::CompetitiveEventFor(Parts[1] != "arena", Parts[1] == "arena" ? "" : Parts[1]);
            const auto State = LiveObject("pc").GetObjectProperty("PlayerState");
            std::printf("  called=%d\n", Event && FortArena::NotifyMatchEntered(State, *Event));
        } else if (Parts[0] == "squad-panel-refresh") {
            // The local squad panel's own handler, as a game member announcement calls it, for each teammate.
            FObjectHandle Panel;
            for (const auto& Object : Runtime.FindObjectsOfClass(Runtime.FindClass("AthenaSquadListBase"), 20))
                if (Object.GetFullName().find("/Engine/Transient.") != std::string::npos) Panel = Object;
            const auto Self = LiveObject("playerstate");
            const auto GameState = Engine.GetWorld().GetGameState();
            if (!Panel || !Self || !GameState) { std::printf("  no live squad panel or player state\n"); return; }
            const uint8 Squad = Self.GetProperty<uint8>("SquadId");
            const auto Players = GameState.GetArrayProperty("PlayerArray");
            for (int32 Index = 0; Index < Players.ArrayNum && Index < 110; ++Index) {
                const auto Other = GameState.GetArrayElementAsObject("PlayerArray", Index);
                if (!Other || Other.GetProperty<uint8>("SquadId") != Squad) continue;
                struct { uint8 SquadId, TeamIndex, Padding[6]; FRemoteAddress PlayerState; } Parameters{Squad, Other.GetProperty<uint8>("TeamIndex"), {}, Other.GetAddress()};
                std::printf("  %s: called=%d\n", Other.GetName().c_str(), Panel.InvokeFunction("HandleGameMemberChanged", &Parameters, sizeof(Parameters)));
            }
        } else if (Parts[0] == "named" && Parts.size() > 1) {
            // Read-only: live objects whose name contains the text (at most 60), with their class.
            const std::string Text = Command.substr(6);
            int32 Found = 0;
            for (int32 Index = 0, Count = Runtime.GetObjectCount(); Index < Count && Found < 60; ++Index) {
                const auto Object = Runtime.GetObjectByIndex(Index);
                if (!Object) continue;
                const auto Name = Object.GetName();
                if (Name.find(Text) == std::string::npos || Name.rfind("Default__", 0) == 0) continue;
                ++Found;
                std::printf("  %s (%s)\n", Object.GetFullName().c_str(), Object.GetClass().GetName().c_str());
            }
        } else if (Parts[0] == "find" && Parts.size() > 1) {
            const auto Object = Runtime.FindObject(Command.substr(5));
            std::printf("  %s @ 0x%llx\n", Object ? Object.GetFullName().c_str() : "<none>", Object ? Object.GetAddress() : 0);
        } else if (Parts[0] == "instances" && Parts.size() > 1) {
            const auto Class = Runtime.FindClass(Parts[1]);
            const auto Limit = Parts.size() > 2 ? std::stoi(Parts[2]) : 20;
            for (const auto& Object : Runtime.FindObjectsOfClass(Class, Limit)) {
                std::printf("  %s", Object.GetFullName().c_str());
                if (Object.IsA("Actor")) {
                    const auto Location = AActor(Object).GetActorLocation();
                    std::printf(" @ %f,%f,%f", Location.X, Location.Y, Location.Z);
                }
                std::printf("\n");
            }
        } else if (Parts[0] == "ability-triggers" && Parts.size() > 1) {
            const auto Default = Runtime.GetClassDefaultObject(Parts[1]);
            const auto Type = Runtime.FindObject("/Script/GameplayAbilities.AbilityTriggerData");
            const auto Field = Type ? Runtime.FindPropertyInStruct(Type.GetAddress(), "TriggerTag") : FPropertyInfo();
            const int32 Size = Type ? Runtime.GetMemory().Read<int32>(Type.GetAddress() + Layout.UStruct_PropertiesSize) : 0;
            const auto Triggers = Default.GetArrayProperty("AbilityTriggers");
            for (int32 Index = 0; Field.IsValid() && Size > 0 && Index < Triggers.ArrayNum; ++Index)
                std::printf("  trigger=%s\n", Runtime.GetNameString(Runtime.GetMemory().Read<FName>(Triggers.Data + Index * Size + Field.Offset)).c_str());
        } else if (Parts[0] == "rpc-slots") {
            for (const auto& [Name, Indices] : std::vector<std::pair<std::string, std::vector<int32>>>{
                {"FortPlayerControllerAthena", {465, 533, 568, 570, 573, 575}},
                {"FortPlayerPawnAthena", {540}}, {"FortControllerComponent_Interaction", {144}}, {"BuildingContainer", {539}}}) {
                const auto Object = Runtime.GetClassDefaultObject(Name);
                const auto Table = Runtime.GetMemory().ReadPointer(Object.GetAddress());
                for (const int32 Index : Indices) std::printf("  %s [%d] = 0x%llx\n", Name.c_str(), Index,
                    Runtime.GetMemory().ReadPointer(Table + Index * sizeof(FRemoteAddress)) - Runtime.GetImage().GetBaseAddress());
            }
        } else std::printf("  unknown command\n");
    }
}

int main(int argc, char** argv)
{
    if (argc < 3) { std::fprintf(stderr, "Usage: MacReflectProbe <client PID> <command>...\n"); return 2; }
    const bool SharedPump = std::strcmp(argv[2], "--with-host") == 0;
    bHostDrivesAI = SharedPump;
    const int FirstCommand = SharedPump ? 3 : 2;
    // Short queries can chain the host's existing pump. The building test only
    // exercises the local player's verified native placement routine.
    if (SharedPump) for (int Index = FirstCommand; Index < argc; ++Index) {
        const auto Kind = Split(argv[Index], ':').front();
        if (Kind == "test-quality-settings" || Kind == "load-asset" || Kind == "spawn-niagara" || Kind == "spawn-emitter" || Kind == "dress-and-equip" || Kind == "test-consumable-throw") continue;
        if (Kind == "test-launch-pad" || Kind == "test-splash" || Kind == "watch-splash" || Kind == "test-vehicle-driving" || Kind == "harvest-fixture" || Kind == "test-harvesting" || Kind == "damage-overlay-state" || Kind == "test-hit-wobble" || Kind == "spawn-wall" || Kind == "cpd" || Kind == "goto" || Kind == "view" || Kind == "play-emote" || Kind == "orbit" || Kind == "wait" || Kind == "equip" || Kind == "build" || Kind == "walk" || Kind == "jump" || Kind == "target" || Kind == "test-emote-movement" || Kind == "test-emote" || Kind == "test-emote-loop" || Kind == "test-damage-overlay" || Kind == "test-ai-bot-combat") continue;
        if (Kind == "replace-health" || Kind == "test-building-life" || Kind == "test-building-overlap" || Kind == "test-gun-hits" || Kind == "test-sniper-pawn" || Kind == "test-map-startup" || Kind == "test-special-loot" || Kind == "test-booth-native" || Kind == "enter-booth" || Kind == "test-disguise" || Kind == "disguise-state" || Kind == "goto-guard" || Kind == "watch-events" || Kind == "aim-guard" || Kind == "controller-from-actor" || Kind == "watch-calls" || Kind == "code" || Kind == "mem" || Kind == "send-event" || Kind == "activate-ability" || Kind == "remove-item-native" || Kind == "fire" || Kind == "script-bytes" || Kind == "ability-specs" || Kind == "server-activate" || Kind == "change-team" || Kind == "test-ai-player-scenario" || Kind == "test-ai-ramp" || Kind == "test-ai-navigation" || Kind == "test-ai-player-actions" || Kind == "test-pickup-world" || Kind == "scope-visibility" || Kind == "bot-visuals" || Kind == "bot-motion" || Kind == "bot-death" || Kind == "bot-inventory" || Kind == "object-call" || Kind == "weapon-trace" || Kind == "bot-state" || Kind == "test-ai-presentation" || Kind == "load" || Kind == "table" || Kind == "building-effects-state" || Kind == "test-building-visuals" || Kind == "test-utility" || Kind == "enable-native-gameplay" || Kind == "enable-actor-server" || Kind == "test-keycard" || Kind == "test-interrogation" || Kind == "test-reveal-list" || Kind == "script-calls" || Kind == "inventory-owner-slots" || Kind == "ability-triggers" || Kind == "ability-costs" || Kind == "console" || Kind == "return-to-menu" || Kind == "test-reload-fire" || Kind == "test-sniper" || Kind == "scope-ads" || Kind == "test-bench" || Kind == "test-gas-pump" || Kind == "test-pump-refuel" || Kind == "test-pump-release" || Kind == "set-exec" || Kind == "watch-slot" || Kind == "find-vtable" || Kind == "find-qword" || Kind == "override-slot" || Kind == "mid-params" || Kind == "scan-pointers" || Kind == "object-index" || Kind == "vslot" || Kind == "poke" || Kind == "call" || Kind == "action" || Kind == "test-vehicle-exit" || Kind == "test-xp-event" || Kind == "test-xp-chest" || Kind == "test-xp-kill" || Kind == "xp-accolades" || Kind == "competitive-state" || Kind == "notify-match-entered" || Kind == "report-placement" || Kind == "report-kill" || Kind == "watch-build-preview") continue;
        if (Kind != "metal-buffer" && Kind != "uniform-layout" && Kind != "pickaxe-preview" && Kind != "primary-asset" && Kind != "live" && Kind != "owner" && Kind != "widgets" && Kind != "classes" && Kind != "set-bool" && Kind != "invoke" && Kind != "shuffle-seed" && Kind != "members" && Kind != "struct" && Kind != "schema-dump" && Kind != "find" && Kind != "vtable" && Kind != "vtable-range" && Kind != "fname" && Kind != "names-at" && Kind != "enum" && Kind != "raw" && Kind != "function" && Kind != "sync-minimap" && Kind != "discovery-state" && Kind != "poi-labels" && Kind != "broadcast" &&
            Kind != "array" && Kind != "instances" && Kind != "gameplay-state" && Kind != "building-vtable" && Kind != "building-checks" && Kind != "inventory-instances" && Kind != "abilities" && Kind != "crash-pad-state" && Kind != "test-crash-pad" && Kind != "building-place" && Kind != "building-input-watch" && Kind != "building-bindings" && Kind != "gameplay-fixture" && Kind != "test-consumable" && Kind != "test-edits" && Kind != "test-zipline" && Kind != "netmode" && Kind != "set-vitals" && Kind != "map-actors" && Kind != "invoke-map-actor" && Kind != "perf-tables" && Kind != "activate-map-ai" && Kind != "repair-map-ai" && Kind != "spawn-player-bot" && Kind != "test-vehicle" && Kind != "watch-deaths" && Kind != "vehicle-watch" && Kind != "input-stack" && Kind != "vehicle-fuel" && Kind != "health-check" && Kind != "sync-player-counts" && Kind != "foundation-audit" && Kind != "levels" && Kind != "flood-level" && Kind != "sync-map-rendering" && Kind != "squad-state" && Kind != "named" && Kind != "squad-panel-refresh") return 2;
    }
    std::setvbuf(stdout, nullptr, _IOLBF, 0);
    FProcessAttachment Process;
    // The requested PID is looked up directly: under Darling (Linux match servers) the process list by name is unavailable.
    if (!Process.AttachToRunning(L"FortniteClient-Mac-Shipping", 1000, static_cast<uint32>(std::stoul(argv[1]))) ||
        Process.GetProcessId() != std::stoul(argv[1]) || !Process.RefreshModules()) return 1;
    const auto* Module = Process.GetPrimaryModule();
    if (!Module) return 1;
    FRemoteMemory Memory; Memory.Initialize(&Process);
    FModuleImage Image;
    const auto& Profile = GetActiveBuildProfile();
    const auto& Offsets = Profile.EngineOffsets;
    if (!Image.Load(Memory, *Module) || Image.GetBuildIdentifier() != Offsets.MachObjectUUID) {
        std::fprintf(stderr, "Executable UUID does not match the verified Mac profile\n"); return 1;
    }
    const auto Tick = Module->BaseAddress + Offsets.EngineTick;
    FRemoteAllocation Arena;
    if (!Arena.Reserve(Process, Memory, Tick, 0x100000)) return 1;
    FGameThreadBridge Bridge;
    if (!Bridge.Initialize(Memory, Arena)) return 1;
    FUnrealGlobals Globals;
    Globals.ObjectArray = Offsets.ObjectArray;
    Globals.StaticFindObject = Offsets.StaticFindObject;
    Globals.StaticLoadObject = Offsets.StaticLoadObject;
    Globals.NameConstructor = Offsets.NameConstructor;
    Globals.NameToString = Offsets.NameToString;
    Globals.NamePool = Offsets.NamePool;
    Globals.ProcessEvent = Offsets.ProcessEvent;
    Globals.ProcessEventVirtualIndex = Offsets.ProcessEventVirtualIndex;
    Globals.MemoryRealloc = Offsets.MemoryRealloc;
    Globals.SpawnActor = Offsets.SpawnActor;
    Layout.bChunkedObjectArray = true;
    Layout.UStruct_SuperStruct = Profile.ObjectLayout.UStructSuperStruct;
    Layout.UStruct_Children = Profile.ObjectLayout.UStructChildren;
    Layout.UStruct_ChildProperties = Profile.ObjectLayout.UStructChildProperties;
    Layout.UStruct_PropertiesSize = Profile.ObjectLayout.UStructPropertiesSize;
    Layout.UFunction_FunctionFlags = Profile.ObjectLayout.UFunctionFlags;
    Layout.UFunction_ExecFunction = Profile.ObjectLayout.UFunctionExec;
    Layout.UProperty_ArrayDim = Profile.ObjectLayout.UPropertyElementSize - sizeof(int32);
    Layout.UProperty_ElementSize = Profile.ObjectLayout.UPropertyElementSize;
    Layout.UProperty_PropertyFlags = Profile.ObjectLayout.UPropertyFlags;
    Layout.UProperty_Offset_Internal = Profile.ObjectLayout.UPropertyOffsetInternal;
    Layout.UBoolProperty_FieldMask = Profile.ObjectLayout.UBoolPropertyFieldMask;
    Runtime.SetOffsetOverrides(Globals);
    if (!Runtime.Initialize(Bridge, Image, Layout)) return 1;
    auto EngineAddress = Memory.ReadPointer(Module->BaseAddress + Offsets.GlobalEngine);
    const auto Deadline = FPlatformMisc::GetTimeMilliseconds() + 180000;
    while (!EngineAddress && Process.IsAlive() && FPlatformMisc::GetTimeMilliseconds() < Deadline) {
        FPlatformMisc::SleepMilliseconds(500);
        EngineAddress = Memory.ReadPointer(Module->BaseAddress + Offsets.GlobalEngine);
    }
    const auto TickSlot = Memory.ReadPointer(EngineAddress) + Offsets.EngineTickVirtualIndex * sizeof(FRemoteAddress);
    if (!EngineAddress || (!SharedPump && Memory.ReadPointer(TickSlot) != Tick)) {
        std::fprintf(stderr, "The engine tick slot is already hooked (is a match host attached?)\n"); return 1;
    }
    bool Success = Bridge.InstallPointerHook(TickSlot, EHookDispatchMode::PumpOnly, {}) != InvalidIndex && Bridge.WaitForGameThreadPump(15000);
    if (Success) {
        FGameThreadHoldScope Hold(Bridge);
        Success = Hold.IsHeld() && Engine.Initialize(Runtime, false);
        for (int Index = FirstCommand; Success && Index < argc; ++Index) Run(argv[Index]);
    }
    for (auto& Work : AfterRelease) Work();
    Bridge.Shutdown();
    FPlatformMisc::SleepMilliseconds(500);
    return Success && TestFailures == 0 ? 0 : 1;
}

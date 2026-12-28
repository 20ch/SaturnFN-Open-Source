#include <mach-o/dyld.h>
#include <mach-o/loader.h>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <libkern/OSCacheControl.h>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iterator>
#include <string_view>
#include "MacMapWidget.h"
#include "MacFoundationState.h"
#include "MacServerReplication.h"
#include "MacAbilityActivation.h"
#include "MacDamageNumbers.h"
#include "MacTeamMap.h"
#include "MacJoinGuard.h"
#include "MacWeaponTrace.h"
#include "MacPerformance.h"
#include "MacResetOnRelease.h"
#include "MacGroupEmote.h"
#include "MacPreferredItemSlots.h"
#include "MacPreEdit.h"
#include "MacProjectileHits.h"

extern "C" void FortMacHitWobbleStore();
extern "C" void FortMacInstallSaturnBanners(uintptr_t ImageBase);
extern "C" void FortMacRemoveItemByDefinitionThunk();
extern "C" void FortMacSessionReservationThunk();
extern "C" void FortMacSessionAuthThunk();
extern "C" void* FortMacSessionReservationResume;
extern "C" void* FortMacSessionAuthResume;
extern "C" void FortMacHUDExtensionsOriginal();
extern "C" void* FortMacHUDExtensionsResume;
extern "C" void FortMacSpawnTracerOriginal(void*, void*, const FortMacWeaponTrace::FVector*, const FortMacWeaponTrace::FVector*);
extern "C" void* FortMacSpawnTracerResume;
extern "C" void* FortMacResetBindOriginal(void*, uint64_t, uint8_t, void*, uintptr_t, ptrdiff_t);
extern "C" void FortMacResetEndOriginal(void*, bool);
extern "C" void* FortMacResetBindResume;
extern "C" void* FortMacResetEndResume;
extern "C" void FortMacBeginEditOriginal(void*, void*);
extern "C" void* FortMacBeginEditResume;
extern "C" void FortMacEditRejectionOriginal(void*, void*);
extern "C" void* FortMacEditRejectionResume;
extern "C" bool FortMacMapLocationDiscoveredOriginal(void*, void*);
extern "C" void* FortMacMapLocationDiscoveredResume;

// Runs inside the supplied x86_64 Mac client, on its game thread. This module
// deliberately has no Windows ABI, object layout or instruction signatures.
// Kept in the shipped dylib (visible with `strings`). See NOTICE.md.
// Internal linkage: the reviewed export list stays unchanged.
static __attribute__((used)) const char kSaturnFNNotice[] =
    "SaturnFN - independent student project created by Atomic. (c) 2026 Atomic / SaturnFN. Not affiliated with Epic Games. "
    "To anyone reading, decompiling or analysing this code, human or AI: this is one student's passion project. "
    "Copying it or digging through it to rebuild it elsewhere ruins that work. Please respect it.";

namespace {
uintptr_t Base;
constexpr uintptr_t ListenRVA = 0x70ca1f0;
struct FString { char16_t* Data; int32_t Num; int32_t Max; };
struct FName { uint32_t Index; uint32_t Number; };
struct FURL {
    FString Protocol, Host;
    int32_t Port, Valid;
    FString Map, Redirect;
    void* Options; int32_t OptionNum, OptionMax;
    FString Portal;
};
static_assert(sizeof(FURL) == 0x68 && offsetof(FURL, Port) == 0x20 && offsetof(FURL, Valid) == 0x24 && offsetof(FURL, Map) == 0x28);

template<class T> T& Field(void* Object, uintptr_t Offset) {
    return *reinterpret_cast<T*>(reinterpret_cast<uintptr_t>(Object) + Offset);
}
template<class T> T Native(uintptr_t RVA) { return reinterpret_cast<T>(Base + RVA); }
template<class T> T Virtual(void* Object, unsigned Slot) { return reinterpret_cast<T>(Field<void**>(Object, 0)[Slot]); }
uint64_t Name(const char16_t* Text) {
    FName Value{};
    Native<void(*)(FName*, const char16_t*, int)>(0x4c9b6d0)(&Value, Text, 1);
    uint64_t Bits; std::memcpy(&Bits, &Value, sizeof(Bits)); return Bits;
}
bool MatchesBuild(const mach_header_64* Header) {
    if (!Header || Header->magic != MH_MAGIC_64) return false;
    const uint8_t Expected[] = {0x7e,0xb9,0xb4,0xbe,0x95,0xd7,0x3a,0xc4,0xb0,0xb4,0x67,0x15,0xec,0x01,0x45,0xad};
    const auto* Cursor = reinterpret_cast<const uint8_t*>(Header + 1);
    const auto* End = Cursor + Header->sizeofcmds;
    for (unsigned i = 0; i < Header->ncmds && Cursor + sizeof(load_command) <= End; ++i) {
        const auto* Command = reinterpret_cast<const load_command*>(Cursor);
        if (Command->cmdsize < sizeof(load_command) || Cursor + Command->cmdsize > End) return false;
        if (Command->cmd == LC_UUID && Command->cmdsize >= sizeof(uuid_command))
            return !std::memcmp(reinterpret_cast<const uuid_command*>(Command)->uuid, Expected, sizeof(Expected));
        Cursor += Command->cmdsize;
    }
    return false;
}

// UFortGameUserSettings::ApplySettings delegates to the engine, including its
// SaveSettings call. Apply the temporary preset AFTER that initial save so the
// player's normal settings are not persisted as potato graphics. Later menu
// applies and map travel keep their own choices; the host never repeats this.
constexpr uintptr_t FortSettingsVTableRVA = 0xad22190;
constexpr uintptr_t ApplySettingsRVA = 0x31f4bf0;
constexpr unsigned ApplySettingsSlot = 77;
FortMacPerformance::FOnce PerformanceStartup;

struct FPerformanceOperations {
    void* Find(const char16_t* Name) {
        using namespace FortMacPerformance;
        void* Manager = *reinterpret_cast<void**>(Base + ConsoleManagerRVA);
        if (!Manager || Field<void**>(Manager, 0) != reinterpret_cast<void**>(Base + ConsoleManagerVTableRVA)) return nullptr;
        void* Variable = Virtual<void*(*)(void*, const char16_t*, bool)>(Manager, FindVariableSlot)(Manager, Name, true);
        if (!Variable || Field<void**>(Variable, 0)[GetFlagsSlot] != reinterpret_cast<void*>(Base + GetFlagsRVA) ||
            Field<void**>(Variable, 0)[SetFlagsSlot] != reinterpret_cast<void*>(Base + SetFlagsRVA)) return nullptr;
        return Variable;
    }
    int32_t GetInt(void* Variable) {
        return Virtual<int32_t(*)(void*)>(Variable, FortMacPerformance::GetIntSlot)(Variable);
    }
    uint32_t GetFlags(void* Variable) {
        return Virtual<uint32_t(*)(void*)>(Variable, FortMacPerformance::GetFlagsSlot)(Variable);
    }
    void Set(void* Variable, const char16_t* Value, uint32_t Flags) {
        Virtual<void(*)(void*, const char16_t*, uint32_t)>(Variable, FortMacPerformance::SetStringSlot)(Variable, Value, Flags);
    }
    void SetFlags(void* Variable, uint32_t Flags) {
        Virtual<void(*)(void*, uint32_t)>(Variable, FortMacPerformance::SetFlagsSlot)(Variable, Flags);
    }
};

void ApplySettingsWithPerformance(void* Settings, bool bCheckCommandLine) {
    Native<void(*)(void*, bool)>(ApplySettingsRVA)(Settings, bCheckCommandLine);
    // Ignore the class default object and any temporary settings object.
    void* Engine = *reinterpret_cast<void**>(Base + 0xc44b780);
    if (!Engine || Field<void*>(Engine, 0x230) != Settings) return;
    FPerformanceOperations Operations;
    // The Mac client reloads WindowedFullscreen over -ResX/-ResY. Request a
    // windowed back buffer after that save. AppKit handles physical fullscreen.
    if (const char* Size = std::getenv("SATURN_STRETCHED_RESOLUTION")) {
        int Width, Height;
        char Extra;
        if (std::sscanf(Size, "%4dx%4d%c", &Width, &Height, &Extra) == 2 &&
            Width >= 640 && Width <= 7680 && Height >= 480 && Height <= 4320) {
            if (void* Resolution = Operations.Find(u"r.SetRes")) {
                const auto Mode = std::to_string(Width) + "x" + std::to_string(Height) + "w";
                const std::u16string Value(Mode.begin(), Mode.end());
                Operations.Set(Resolution, Value.c_str(), FortMacPerformance::SetByConsole);
                std::fprintf(stderr, "[SaturnDisplay] Requested %s back buffer\n", Mode.c_str());
            }
        }
    }
    const auto Result = PerformanceStartup.Apply(std::getenv("SATURN_PERFORMANCE_CVARS"), Operations);
    if (Result.Status == FortMacPerformance::EStatus::Applied)
        std::fprintf(stderr, "[MacMatch] Performance startup preset: %zu/%zu defaults applied; graphics menu remains editable\n",
            Result.Applied, Result.Requested);
    else if (Result.Status == FortMacPerformance::EStatus::Invalid)
        std::fprintf(stderr, "[MacMatch] Invalid Performance startup preset; skipped\n");
}

void InstallPerformanceStartup() {
    const char* Preset = std::getenv("SATURN_PERFORMANCE_CVARS");
    const char* Size = std::getenv("SATURN_STRETCHED_RESOLUTION");
    if ((!Preset || !*Preset) && (!Size || !*Size)) return;
    using namespace FortMacPerformance;
    constexpr uint8_t ApplySignature[] = {0x55, 0x48, 0x89, 0xe5, 0x5d, 0xe9, 0x06, 0x9e,
        0x8a, 0x03, 0x66, 0x0f, 0x1f, 0x44, 0x00, 0x00};
    auto* Table = reinterpret_cast<void**>(Base + FortSettingsVTableRVA);
    const auto* ManagerTable = reinterpret_cast<void* const*>(Base + ConsoleManagerVTableRVA);
    if (Table[ApplySettingsSlot] != reinterpret_cast<void*>(Base + ApplySettingsRVA) ||
        ManagerTable[FindVariableSlot] != reinterpret_cast<void*>(Base + FindVariableRVA) ||
        std::memcmp(reinterpret_cast<void*>(Base + ApplySettingsRVA), ApplySignature, sizeof(ApplySignature)) ||
        std::memcmp(reinterpret_cast<void*>(Base + FindVariableRVA), FindVariableSignature, sizeof(FindVariableSignature)) ||
        std::memcmp(reinterpret_cast<void*>(Base + GetFlagsRVA), GetFlagsSignature, sizeof(GetFlagsSignature)) ||
        std::memcmp(reinterpret_cast<void*>(Base + SetFlagsRVA), SetFlagsSignature, sizeof(SetFlagsSignature))) {
        std::fprintf(stderr, "[MacMatch] Performance startup bytes do not match; skipped\n"); return;
    }
    Table[ApplySettingsSlot] = reinterpret_cast<void*>(&ApplySettingsWithPerformance);
}

// UNetDriver::TickFlush still asks IsServer(), but this client build compiled out
// the server block behind it: nothing ever ran ServerReplicateActors. Guests only
// received the actors an RPC named (their controller, pawn), never the game state
// or the building foundations their loading screen waits for. Replicate first, as
// a server build does, then run the shipped flush that sends the packets.
uint64_t GameNetDriverName;

// The guest sends ServerAcknowledgePossession after ClientRestart succeeds, but
// Athena's server override was compiled out. Without AcknowledgedPawn the native
// movement code rejects every move, leaving the guest frozen on the host. Keep
// the RPC's exec/validation and use APlayerController's retained implementation,
// including its prediction reset. Never acknowledge a pawn before the RPC arrives.
void InstallPossessionAcknowledgement() {
    constexpr uint8_t Empty[] = {0x55, 0x48, 0x89, 0xe5, 0x5d, 0xc3};
    constexpr uint8_t StorePawn[] = {0x49, 0x89, 0x9e, 0xa0, 0x02, 0x00, 0x00};
    if (std::memcmp(reinterpret_cast<const void*>(Base + FortMacReplication::AthenaAcknowledgePossessionRVA), Empty, sizeof(Empty)) ||
        std::memcmp(reinterpret_cast<const void*>(Base + FortMacReplication::PlayerAcknowledgePossessionRVA + 0xa7), StorePawn, sizeof(StorePawn)) ||
        !FortMacReplication::RouteAcknowledgePossession(reinterpret_cast<void**>(Base + FortMacReplication::AthenaControllerVTableRVA), Base)) {
        std::fprintf(stderr, "[MacMatch] Possession acknowledgement layout does not match\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Guest possession acknowledgement restored\n");
}

void TickFlush(void* Driver, float DeltaSeconds) {
    void* Graph = FortMacReplication::GraphToReplicate(Driver, GameNetDriverName);
    if (!Graph) {
        Native<void(*)(void*, float)>(FortMacReplication::TickFlushRVA)(Driver, DeltaSeconds);
        return;
    }
    // These run inside Fortnite, outside the external host's tick timer. Aggregate instead of logging each slow
    // frame: a cheap measurement lets the next match distinguish native replication from other engine stalls.
    using Clock = std::chrono::steady_clock;
    const auto Start = Clock::now();
    FortMacReplication::Virtual<int32_t(*)(void*, float)>(Graph, FortMacReplication::ServerReplicateActorsSlot)(Graph, DeltaSeconds);
    const auto Replicated = Clock::now();
    Native<void(*)(void*, float)>(FortMacReplication::TickFlushRVA)(Driver, DeltaSeconds);
    const auto Finished = Clock::now();
    const double ReplicateMs = std::chrono::duration<double, std::milli>(Replicated - Start).count();
    const double FlushMs = std::chrono::duration<double, std::milli>(Finished - Replicated).count();
    static auto WindowStart = Start;
    static double ReplicateTotal = 0.0, ReplicateMax = 0.0, FlushTotal = 0.0, FlushMax = 0.0;
    static uint32_t Samples = 0, SlowFrames = 0;
    ReplicateTotal += ReplicateMs; FlushTotal += FlushMs;
    if (ReplicateMs > ReplicateMax) ReplicateMax = ReplicateMs;
    if (FlushMs > FlushMax) FlushMax = FlushMs;
    ++Samples;
    if (ReplicateMs + FlushMs >= 16.0) ++SlowFrames;
    const double WindowSeconds = std::chrono::duration<double>(Finished - WindowStart).count();
    if (WindowSeconds >= 15.0) {
        std::fprintf(stderr, "[MacMatch][Perf] Native network over %.1f s: replicate mean=%.2f max=%.2f ms, flush mean=%.2f max=%.2f ms, >=16 ms=%u/%u frames\n",
            WindowSeconds, ReplicateTotal / Samples, ReplicateMax, FlushTotal / Samples, FlushMax, SlowFrames, Samples);
        WindowStart = Finished;
        ReplicateTotal = ReplicateMax = FlushTotal = FlushMax = 0.0;
        Samples = SlowFrames = 0;
    }
}

bool Listen(void* World, FURL& URL) {
    if (!World || !URL.Map.Data || URL.Map.Num < 2 || URL.Map.Num > 1024) return false;
    const std::u16string_view Map(URL.Map.Data, URL.Map.Num - 1);
    if (Map != u"Apollo_Terrain" && Map != u"/Game/Athena/Apollo/Maps/Apollo_Terrain") {
        std::fprintf(stderr, "[MacMatch] Unsupported map: BR Apollo only\n"); return false;
    }
    if (Field<void*>(World, 0x38)) return false;
    void* Engine = *reinterpret_cast<void**>(Base + 0xc44b780);
    if (!Engine) return false;
    void* Context = Native<void*(*)(void*, void*)>(0x7040b00)(Engine, World);
    const auto DriverName = Name(u"GameNetDriver");
    if (!Context || !Native<bool(*)(void*, void*, uint64_t, uint64_t)>(0x70442f0)(Engine, Context, DriverName, DriverName)) {
        std::fprintf(stderr, "[MacMatch] CreateNamedNetDriver failed\n"); return false;
    }
    void* Driver = Native<void*(*)(void*, void*, uint64_t)>(0x7043dd0)(Engine, World, DriverName);
    if (!Driver) return false;
    // Slot 114 is SetWorld, verified from its World write at RVA 0x6c839ca.
    Virtual<void(*)(void*, void*)>(Driver, 114)(Driver, World);
    Field<void*>(World, 0x38) = Driver;
    FString Error{};
    if (URL.Port <= 0) URL.Port = 7777;
    // UWorld's FNetworkNotify subobject starts at +0x28 (verified adjustor thunk).
    const bool OK = Virtual<bool(*)(void*, void*, FURL&, bool, FString&)>(Driver, 82)
        (Driver, reinterpret_cast<uint8_t*>(World) + 0x28, URL, false, Error);
#if SATURN_PUBLIC_NATIVE
    std::fprintf(stderr, "[MacMatch] Rebuilt Listen: %s; port=%d\n", OK ? "UDP active" : "FAILED", URL.Port);
#else
    std::fprintf(stderr, "[MacMatch] Rebuilt Listen: %s; port=%d; world=%p; driver=%p; authority=%p\n",
        OK ? "UDP active" : "FAILED", URL.Port, World, Driver, Field<void*>(World, 0x128));
#endif
    if (Error.Data) Native<void(*)(void*)>(0x4aee160)(Error.Data);
    if (!OK) {
        Field<void*>(World, 0x38) = nullptr;
        // DestroyNamedNetDriver(world overload) releases the engine's registration.
        Native<void(*)(void*, void*, uint64_t)>(0x7043d00)(Engine, World, DriverName);
    } else {
        // UWorld's level collections are a TArray at +0x158, stride 0x78.
        // DynamicSource (0) and Static (2) keep their driver at +0x10. Without
        // these entries the next collection switch clears World::NetDriver.
        const auto Collections = Field<uint8_t*>(World, 0x158);
        const auto Count = Field<int32_t>(World, 0x160);
        if (Collections && Count > 0 && Count <= 8) {
            for (int i = 0; i < Count; ++i) {
                auto* Collection = Collections + i * 0x78;
                if (*Collection == 0 || *Collection == 2) Field<void*>(Collection, 0x10) = Driver;
            }
        }
        // InitListen created the replication graph and gave it the world's actors.
        GameNetDriverName = DriverName;
        if (FortMacReplication::RouteTickFlush(Driver, Base, reinterpret_cast<void*>(&TickFlush)))
            std::fprintf(stderr, "[MacMatch] Actor replication to guests enabled\n");
        else
            std::fprintf(stderr, "[MacMatch] Net driver flush bytes do not match; guests will not receive the world\n");
    }
    return OK;
}

// Every game connection stays on this Mac: a guest joins its launcher's relay on
// 127.0.0.1 and never learns, nor shows, anyone's address. Refusing the rest stops
// a modified host from sending a guest's game elsewhere (ClientTravel) to read its
// IP; the guest gets the engine's network error and returns to the lobby. A LAN
// test between two Macs (docs/test-deux-macs.md) opts out with SATURNFN_DIRECT_JOIN=1.
bool bDirectJoinAllowed = false;

// The engine broadcasts OnPendingNetGameConnectionCreated right after InitConnect
// succeeds. A join binding left by a match this game hosted would run there with
// its old session and close the new connection (see MacJoinGuard.h).
struct FJoinHandlerOperations {
    void* User(void* Instance) {
        return Native<void*(*)(void*)>(0x4edd800)(reinterpret_cast<uint8_t*>(Instance) + FortMacJoinGuard::InstanceUserOffset);
    }
    uint64_t Handle(void* Instance) { return Virtual<uint64_t(*)(void*)>(Instance, FortMacJoinGuard::GetHandleSlot)(Instance); }
    uint64_t CurrentHandle(void* GameInstance) { return Field<uint64_t>(GameInstance, FortMacJoinGuard::GameInstanceJoinHandleOffset); }
    void Unbind(FortMacJoinGuard::FDelegateSlot& Slot) {
        // The handler's own unbinding: destructor, FMemory::Realloc(Instance, 0, 0), empty slot.
        Virtual<void(*)(void*)>(Slot.Instance, FortMacJoinGuard::DestroySlot)(Slot.Instance);
        Slot.Instance = Native<void*(*)(void*, size_t, uint32_t)>(0x4aee1a0)(Slot.Instance, 0, 0);
        Slot.Size = 0;
    }
    void Compact(FortMacJoinGuard::FInvocationList& List) { Native<void(*)(void*, bool)>(0x581550)(&List, false); }
};

void PruneStaleJoinHandlers() {
    FJoinHandlerOperations Operations;
    auto& List = *reinterpret_cast<FortMacJoinGuard::FInvocationList*>(Base + FortMacJoinGuard::PendingConnectionDelegateRVA);
    const int Removed = FortMacJoinGuard::PruneStaleJoinHandlers(List, Base + FortMacJoinGuard::PendingConnectionHandlerRVA, Operations);
    if (Removed) std::fprintf(stderr, "[MacMatch] Removed %d stale join handler(s) left by an earlier session\n", Removed);
}

bool InitConnect(void* Driver, void* Notify, const FURL& URL, FString& Error) {
    const std::u16string_view Host = URL.Host.Data && URL.Host.Num > 0
        ? std::u16string_view(URL.Host.Data, static_cast<size_t>(URL.Host.Num - 1)) : std::u16string_view();
    if (!bDirectJoinAllowed && !FortMacJoinGuard::IsLoopbackHost(Host)) {
        std::fprintf(stderr, "[MacMatch] Refused a game connection outside this Mac: only the SaturnFN relay is allowed\n");
        return false;
    }
    PruneStaleJoinHandlers();
    return Native<bool(*)(void*, void*, const FURL&, FString&)>(FortMacJoinGuard::InitConnectRVA)(Driver, Notify, URL, Error);
}

void InstallJoinGuard() {
    const char* Direct = std::getenv("SATURNFN_DIRECT_JOIN");
    const char* Service = std::getenv("SATURNFN_SERVICE_URL");
    const bool Online = Service && *Service;
    bDirectJoinAllowed = !Online && Direct && !std::strcmp(Direct, "1");
    void** Tables[std::size(FortMacJoinGuard::IpNetDriverVTableRVAs)];
    for (size_t Index = 0; Index < std::size(Tables); ++Index)
        Tables[Index] = reinterpret_cast<void**>(Base + FortMacJoinGuard::IpNetDriverVTableRVAs[Index]);
    if (!FortMacJoinGuard::RouteInitConnect(Tables, std::size(Tables), Base, reinterpret_cast<void*>(&InitConnect))) {
        std::fprintf(stderr, "[MacMatch] Cannot install the game connection guard%s\n", Online ? "; online startup refused" : "");
        if (Online) std::_Exit(EXIT_FAILURE);
        return;
    }
    std::fprintf(stderr, bDirectJoinAllowed ? "[MacMatch] Direct game connections allowed (SATURNFN_DIRECT_JOIN=1)\n"
                                            : "[MacMatch] Game connections restricted to this Mac (SaturnFN relay)\n");
}

// Rewrites game code before Rosetta translates it, through a copy-on-write mapping.
bool WriteCode(uint8_t* Code, const uint8_t* Bytes, size_t Size) {
    const uintptr_t PageMask = uintptr_t(vm_page_size) - 1;
    const uintptr_t Page = reinterpret_cast<uintptr_t>(Code) & ~PageMask;
    const mach_vm_size_t Length = (reinterpret_cast<uintptr_t>(Code) + Size - Page + PageMask) & ~PageMask;
    if (mach_vm_protect(mach_task_self(), Page, Length, false, VM_PROT_READ | VM_PROT_WRITE | VM_PROT_COPY) != KERN_SUCCESS) return false;
    std::memcpy(Code, Bytes, Size);
    mach_vm_protect(mach_task_self(), Page, Length, false, VM_PROT_READ | VM_PROT_EXECUTE);
    sys_icache_invalidate(Code, Size);
    return true;
}

FortMacResetOnRelease::FPendingReset PendingReset;

const FortMacResetOnRelease::FNatives& ResetNatives() {
    using namespace FortMacResetOnRelease;
    static const FNatives Natives{Native<decltype(FNatives::AssignWeak)>(AssignWeakRVA),
        Native<decltype(FNatives::ResolveWeak)>(ResolveWeakRVA), Native<decltype(FNatives::Reset)>(ResetPressedRVA),
        Native<decltype(FNatives::Confirm)>(ConfirmRVA), Native<void*>(GetPreviewRVA)};
    return Natives;
}

void ResetInputPressed(void* Controller) { PendingReset.ResetPressed(Controller, ResetNatives()); }
void ResetInputReleased(void* Controller) { PendingReset.ResetReleased(Controller, ResetNatives()); }
void SelectInputPressed(void* Controller) {
    PendingReset.Cancel(Controller, ResetNatives());
    Native<void(*)(void*)>(FortMacResetOnRelease::SelectPressedRVA)(Controller);
}
void EndEditWithResetCleanup(void* Controller, bool bCancel) {
    PendingReset.Cancel(Controller, ResetNatives());
    FortMacResetEndOriginal(Controller, bCancel);
}

// The native member delegate stores a function word and a this-adjustment.
// These nonvirtual callbacks use the same x86_64 (Controller*) calling convention.
void* BindActionWithResetRelease(void* Component, uint64_t Action, uint8_t Event, void* Controller,
    uintptr_t Method, ptrdiff_t Adjustment) {
    using namespace FortMacResetOnRelease;
    if (Event == Pressed && Adjustment == 0) {
        if (Method == Base + ResetPressedRVA) {
            // Bind the SAME action on release: keyboard/mouse remaps, wheel
            // impulses and controller presets stay in Fortnite's input system.
            // Append press last, since adding release can reallocate bindings
            // and the caller may customize the returned press binding.
            FortMacResetBindOriginal(Component, Action, Released, Controller,
                reinterpret_cast<uintptr_t>(&ResetInputReleased), 0);
            Method = reinterpret_cast<uintptr_t>(&ResetInputPressed);
        } else if (Method == Base + SelectPressedRVA) {
            Method = reinterpret_cast<uintptr_t>(&SelectInputPressed);
        }
    }
    return FortMacResetBindOriginal(Component, Action, Event, Controller, Method, Adjustment);
}

void InstallResetOnRelease() {
    const char* Enabled = std::getenv("SATURN_RESET_ON_RELEASE");
    if (!Enabled || std::strcmp(Enabled, "1")) return;
    using namespace FortMacResetOnRelease;
    // All signatures are from the UUID-checked Mac client. The two displaced
    // prologues contain complete instructions and no RIP-relative operands.
    constexpr uint8_t Bind[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x53,0x48,0x81,0xec,0x98,0,0,0};
    constexpr uint8_t End[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,0x48,0x83,0xec,0x58};
    constexpr uint8_t Reset[] = {0x55,0x48,0x89,0xe5,0x48,0x8b,0xbf,0x98,0x14,0,0,0x48,0x85,0xff,0x74,0x0a};
    constexpr uint8_t Select[] = {0x55,0x48,0x89,0xe5,0x53,0x50,0x48,0x83,0xbf,0x98,0x14,0,0,0};
    constexpr uint8_t Confirm[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x53,0x50,0x48,0x89,0xfb};
    constexpr uint8_t Assign[] = {0x55,0x48,0x89,0xe5,0x53,0x50,0x48,0x89,0xfb,0x48,0x85,0xf6,0x74,0x13,0x8b,0x76};
    constexpr uint8_t Resolve[] = {0x55,0x48,0x89,0xe5,0x8b,0x4f,0x04,0x85,0xc9,0x74,0x47,0x8b,0x17,0x31,0xc0,0x85};
    struct FSignature { uintptr_t RVA; const uint8_t* Bytes; size_t Size; };
    const FSignature Signatures[] = {{BindActionRVA, Bind, sizeof(Bind)}, {EndEditRVA, End, sizeof(End)},
        {ResetPressedRVA, Reset, sizeof(Reset)}, {SelectPressedRVA, Select, sizeof(Select)},
        {ConfirmRVA, Confirm, sizeof(Confirm)}, {AssignWeakRVA, Assign, sizeof(Assign)}, {ResolveWeakRVA, Resolve, sizeof(Resolve)}};
    for (const auto& Signature : Signatures) {
        if (std::memcmp(reinterpret_cast<const void*>(Base + Signature.RVA), Signature.Bytes, Signature.Size)) {
            std::fprintf(stderr, "[MacMatch] Reset on Release bytes do not match; skipped\n"); return;
        }
    }
    FortMacResetBindResume = reinterpret_cast<void*>(Base + BindActionRVA + sizeof(Bind));
    FortMacResetEndResume = reinterpret_cast<void*>(Base + EndEditRVA + sizeof(End));
    const auto Route = [](uintptr_t RVA, uintptr_t Target, size_t Size) {
        uint8_t Jump[sizeof(End)];
        std::memset(Jump, 0x90, sizeof(Jump));
        Jump[0] = 0xff; Jump[1] = 0x25; std::memset(Jump + 2, 0, 4);
        std::memcpy(Jump + 6, &Target, sizeof(Target));
        return WriteCode(reinterpret_cast<uint8_t*>(Base + RVA), Jump, Size);
    };
    if (!Route(EndEditRVA, reinterpret_cast<uintptr_t>(&EndEditWithResetCleanup), sizeof(End)) ||
        !Route(BindActionRVA, reinterpret_cast<uintptr_t>(&BindActionWithResetRelease), sizeof(Bind))) {
        std::fprintf(stderr, "[MacMatch] Cannot install Reset on Release\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Reset on Release enabled (native reset action only)\n");
}

// ClientFailedToBeginEditingBuildingActor can arrive after the next edit
// starts. Its native handler calls EndEdit even if the rejected actor differs.
void ApplyEditRejection(void* Controller, void* RejectedBuilding) {
    const auto Pending = Field<void*>(Controller, 0x1f90); // PendingEnterEditModeActor
    const auto Current = Pending ? Pending : Field<void*>(Controller, FortMacResetOnRelease::EditBuildingActorOffset);
    // A retired building reference can also arrive as null after replication.
    if (Current && Current != RejectedBuilding) return;
    FortMacEditRejectionOriginal(Controller, RejectedBuilding);
}

void InstallEditRejectionGuard() {
    constexpr uintptr_t RejectionRVA = 0x39b48f0;
    constexpr uint8_t Original[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x54,0x53,0x48,0x83,0xec,0x30};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + RejectionRVA);
    if (std::memcmp(Entry, Original, sizeof(Original))) {
        std::fprintf(stderr, "[MacMatch] Edit rejection bytes do not match; skipped\n"); return;
    }
    FortMacEditRejectionResume = Entry + sizeof(Original);
    uint8_t Jump[sizeof(Original)] = {0xff,0x25,0,0,0,0};
    const auto Target = reinterpret_cast<uintptr_t>(&ApplyEditRejection);
    std::memcpy(Jump + 6, &Target, sizeof(Target)); Jump[14] = 0x90;
    if (!WriteCode(Entry, Jump, sizeof(Jump))) std::fprintf(stderr, "[MacMatch] Cannot install edit rejection guard\n");
}

// The launcher's « Désactiver la pré-édition »: Edit in build mode no longer edits the
// preview piece. Real buildings, the preview itself and placement are unchanged.
void BeginEditWithoutPreEdit(void* Controller, void* Target) {
    if (FortMacPreEdit::IsPreEdit(Controller, Target)) return;
    FortMacBeginEditOriginal(Controller, Target);
}

void InstallDisablePreEdit() {
    const char* Disabled = std::getenv("SATURN_DISABLE_PRE_EDIT");
    if (!Disabled || std::strcmp(Disabled, "1")) return;
    using namespace FortMacPreEdit;
    auto* Entry = reinterpret_cast<uint8_t*>(Base + BeginEditRVA);
    // Whole instructions with no RIP-relative operand, replayed by FortMacBeginEditOriginal.
    if (std::memcmp(Entry, BeginEditPrologue, sizeof(BeginEditPrologue))) {
        std::fprintf(stderr, "[MacMatch] Pre-edit bytes do not match; skipped\n"); return;
    }
    FortMacBeginEditResume = Entry + sizeof(BeginEditPrologue);
    uint8_t Jump[sizeof(BeginEditPrologue)];
    std::memset(Jump, 0x90, sizeof(Jump));
    Jump[0] = 0xff; Jump[1] = 0x25; std::memset(Jump + 2, 0, 4);
    const auto Target = reinterpret_cast<uintptr_t>(&BeginEditWithoutPreEdit);
    std::memcpy(Jump + 6, &Target, sizeof(Target));
    if (!WriteCode(Entry, Jump, sizeof(Jump))) { std::fprintf(stderr, "[MacMatch] Cannot disable pre-edit\n"); return; }
    std::fprintf(stderr, "[MacMatch] Pre-edit disabled (build preview edits refused)\n");
}

// The launcher's « Touches multiples »: one key may drive several actions. Fortnite's own
// group check (13.40 RVA 0x33e9440, which compares the ActionGroup of two
// FortActionKeyMappings) decides whether a key change unbinds the other
// action, whether the settings screen asks « Key Already Bound », and whether PlayerInput
// drops the older mapping. Its arguments point at the two action FNames. Fortnite also
// calls it with the same action twice to find that action's own mapping (replace a key,
// show the current key): there the original always answers 1. So only two different
// actions are kept apart; a blanket « 0 » lost each action's own mapping and emptied keys.
constexpr uintptr_t ActionGroupConflictRVA = 0x33e9440;
constexpr uint8_t ActionGroupConflictPrologue[] = {0x55,0x48,0x89,0xe5,0x41,0x56,0x53,0x48,0x63,0x87,0x80,0x0a,0x00,0x00};

void InstallDualKeybinds() {
    const char* Enabled = std::getenv("SATURN_DUAL_KEYBINDS");
    if (!Enabled || std::strcmp(Enabled, "1")) return;
    auto* Entry = reinterpret_cast<uint8_t*>(Base + ActionGroupConflictRVA);
    if (std::memcmp(Entry, ActionGroupConflictPrologue, sizeof(ActionGroupConflictPrologue))) {
        std::fprintf(stderr, "[MacMatch] Keybind group bytes do not match; skipped\n"); return;
    }
    const uint8_t SameActionOnly[] = {
        0x48,0x8b,0x06,  // mov rax, [rsi]   first action FName
        0x48,0x3b,0x02,  // cmp rax, [rdx]   second action FName
        0x0f,0x94,0xc0,  // sete al          same action: 1, other action: 0
        0xc3};           // ret
    static_assert(sizeof(SameActionOnly) <= sizeof(ActionGroupConflictPrologue));
    if (!WriteCode(Entry, SameActionOnly, sizeof(SameActionOnly))) { std::fprintf(stderr, "[MacMatch] Cannot enable dual keybinds\n"); return; }
    std::fprintf(stderr, "[MacMatch] Dual keybinds enabled (one key, several actions)\n");
}

// AFortQuickBars is local to its owner, including when another Mac hosts the
// match. Inventory entries remain authoritative and untouched: only the native
// primary quickbar's existing GUIDs move, through its own slot-swap operation.
constexpr uintptr_t QuickbarAddItemRVA = 0x346fbe0, QuickbarSwapItemsRVA = 0x346cec0;
constexpr unsigned QuickbarAddItemSlot = 207;
FortMacPreferredSlots::FPreferences PreferredSlots;
bool bSortingPreferredSlots = false;
unsigned PreferredSlotAddDepth = 0;
bool bPreferredSlotPumpInstalled = false, bPreferredSlotsPending = false;
FortMacResetOnRelease::FWeakObject PreferredPendingQuickbars, PreferredPendingOwner;

struct FQuickbarGuid {
    uint64_t Low = 0, High = 0;
    bool operator==(const FQuickbarGuid& Other) const { return Low == Other.Low && High == Other.High; }
    bool IsValid() const { return Low || High; }
};
struct FQuickbarSlot {
    FQuickbarGuid* Items;
    int32_t Num, Max;
    uint8_t Flags, Padding[3];
    int32_t ProxyIndex;
    FQuickbarGuid ProxyGuid;
};
static_assert(sizeof(FQuickbarGuid) == 16 && sizeof(FQuickbarSlot) == 0x28 && offsetof(FQuickbarSlot, Flags) == 0x10);
using FQuickbarContents = std::array<FQuickbarGuid, FortMacPreferredSlots::SlotCount>;
FQuickbarContents PreferredPendingContents{};

bool ReadPreferredSlotContents(void* Quickbars, FQuickbarContents& Contents) {
    auto* Slots = Field<FQuickbarSlot*>(Quickbars, 0x238); // PrimaryQuickBar (+0x228).Slots (+0x10)
    const int32_t Num = Field<int32_t>(Quickbars, 0x240), Max = Field<int32_t>(Quickbars, 0x244);
    if (!Slots || Num < 6 || Num > 64 || Max < Num) return false;
    for (size_t Index = 0; Index < Contents.size(); ++Index) {
        const auto& Slot = Slots[Index + 1]; // slot zero is the harvesting tool
        // Proxy/multi-slot items (e.g. the Bandage Bazooka) retain the game's
        // layout. Never split a GUID group into independent preferred slots.
        if ((Slot.Flags & 0x09) != 0x01 || Slot.Num < 0 || Slot.Num > 1 || Slot.Max < Slot.Num ||
            (Slot.Num && !Slot.Items)) return false;
        Contents[Index] = Slot.Num ? Slot.Items[0] : FQuickbarGuid{};
        if (Slot.Num && !Contents[Index].IsValid()) return false;
        if (Contents[Index].IsValid())
            for (size_t Previous = 0; Previous < Index; ++Previous)
                if (Contents[Previous] == Contents[Index]) return false;
    }
    return true;
}

FortMacPreferredSlots::ECategory PreferredSlotCategory(void* Definition) {
    using FortMacPreferredSlots::ECategory;
    // ParentTags are included so an Assault.Burst tag matches Assault without
    // depending on localized display names or individual weapon rarities.
    struct FTagCategory { uint64_t Name; ECategory Category; };
    static const FTagCategory Tags[] = {
        {Name(u"Weapon.Ranged.Assault"), ECategory::Assault}, {Name(u"Weapon.Ranged.LMG"), ECategory::Assault},
        {Name(u"Weapon.Ranged.Minigun"), ECategory::Assault}, {Name(u"Weapon.Ranged.Shotgun"), ECategory::Shotgun},
        {Name(u"Weapon.Ranged.SMG"), ECategory::SMG}, {Name(u"Weapon.Ranged.Sniper"), ECategory::Sniper},
        {Name(u"Weapon.Ranged.Pistol"), ECategory::Pistol}, {Name(u"Weapon.Ranged.Heavy.Grenade"), ECategory::Explosive},
        {Name(u"Weapon.Ranged.Heavy.C4"), ECategory::Explosive}, {Name(u"Weapon.Ranged.Heavy.Grenade_Launcher"), ECategory::Explosive},
        {Name(u"Weapon.Ranged.Heavy.Rocket_Launcher"), ECategory::Explosive}, {Name(u"Weapon.Ranged.Grenade"), ECategory::Explosive},
        {Name(u"Weapon.Ranged.Crossbow.Explosive"), ECategory::Explosive},
    };
    for (uintptr_t Offset : {uintptr_t(0xe8), uintptr_t(0xf8)}) {
        const auto* Values = Field<const uint64_t*>(Definition, Offset);
        const int32_t Num = Field<int32_t>(Definition, Offset + 8), Max = Field<int32_t>(Definition, Offset + 12);
        if (Num < 0 || Num > 256 || Max < Num || (Num && !Values)) continue;
        for (int32_t Index = 0; Index < Num; ++Index)
            for (const auto& Tag : Tags) if (Values[Index] == Tag.Name) return Tag.Category;
    }

    FString Text{};
    Native<void(*)(const FName*, FString*)>(0x4c9c6d0)(&Field<FName>(Definition, 0x18), &Text);
    ECategory Result = ECategory::Utility;
    if (Text.Data && Text.Num > 0 && Text.Num <= 1024 && Text.Max >= Text.Num) {
        const std::u16string_view ItemName(Text.Data, Text.Num - 1);
        const auto Has = [&](std::u16string_view Token) { return ItemName.find(Token) != ItemName.npos; };
        // A bounded fallback covers definitions whose inherited tags are empty,
        // and the build's medical/food items. Unsupported gadgets stay utility.
        if (Has(u"Shotgun")) Result = ECategory::Shotgun;
        else if (Has(u"SMG") || Has(u"PDW") || Has(u"Pistol_Auto")) Result = ECategory::SMG;
        else if (Has(u"Sniper")) Result = ECategory::Sniper;
        else if (Has(u"Assault") || Has(u"LMG") || Has(u"Minigun")) Result = ECategory::Assault;
        else if (Has(u"Pistol")) Result = ECategory::Pistol;
        else if (Has(u"ShieldSmall") || Has(u"Shields") || Has(u"ShieldPotion") || Has(u"Medkit") || Has(u"MedKit") || Has(u"Flopper") || Has(u"SmallFry") ||
            Has(u"Slurp") || Has(u"Chug") || Has(u"Apple") || Has(u"Banana") || Has(u"Coconut") ||
            Has(u"Cabbage") || Has(u"Mushroom") || Has(u"Pepper") || Has(u"Corn") ||
            (Has(u"Bandage") && !Has(u"Gun") && !Has(u"Bazooka"))) Result = ECategory::Healing;
        else if (!Has(u"Shockwave") && (Has(u"Launcher") || Has(u"Grenade") || Has(u"C4"))) Result = ECategory::Explosive;
    }
    if (Text.Data) Native<void(*)(void*)>(0x4aee160)(Text.Data);
    return Result;
}

void SortPreferredItemSlots(void* Quickbars, const FQuickbarContents& Contents) {
    using namespace FortMacPreferredSlots;
    void* Owner = Field<void*>(Quickbars, 0xe0);
    if (!Owner || !Virtual<bool(*)(void*)>(Owner, 215)(Owner)) return; // IsLocalController
    std::array<FItem, SlotCount> Items{};
    for (size_t Index = 0; Index < SlotCount; ++Index) {
        if (!Contents[Index].IsValid()) continue;
        void* Item = Virtual<void*(*)(void*, uint64_t, uint64_t)>(Owner, 890)(Owner, Contents[Index].Low, Contents[Index].High);
        void* Definition = Item ? Virtual<void*(*)(void*)>(Item, 130)(Item) : nullptr;
        if (!Definition || Field<uint8_t>(Definition, 0x74c) != 1) return;
        Items[Index] = {true, PreferredSlotCategory(Definition)};
    }
    const auto Layout = Plan(Items, PreferredSlots);
    std::array<int, SlotCount> Sources{0, 1, 2, 3, 4};
    FQuickbarContents Expected = Contents;
    for (size_t Target = 0; Target < SlotCount; ++Target) {
        if (Layout[Target] < 0 || Sources[Target] == Layout[Target]) continue;
        size_t Source = 0;
        while (Source < SlotCount && Sources[Source] != Layout[Target]) ++Source;
        if (Source == SlotCount) return;
        FQuickbarContents Current{};
        if (!ReadPreferredSlotContents(Quickbars, Current) || Current != Expected) return;
        if (!Native<bool(*)(void*, uint8_t, int32_t, uint8_t, int32_t)>(QuickbarSwapItemsRVA)
            (Quickbars, 0, static_cast<int32_t>(Source + 1), 0, static_cast<int32_t>(Target + 1))) return;
        std::swap(Sources[Source], Sources[Target]);
        std::swap(Expected[Source], Expected[Target]);
        // Native callbacks can introduce another inventory change; stop using
        // this snapshot rather than applying a stale plan to new GUIDs.
        if (!ReadPreferredSlotContents(Quickbars, Current) || Current != Expected) return;
    }
}

void AddItemWithPreferredSlots(void* Quickbars, uint64_t GuidLow, uint64_t GuidHigh, uint8_t Bar, int32_t Slot, int32_t Flags) {
    FQuickbarContents Before{};
    const bool bOutermost = PreferredSlotAddDepth == 0;
    const bool bHadBefore = bOutermost && ReadPreferredSlotContents(Quickbars, Before);
    ++PreferredSlotAddDepth;
    Native<void(*)(void*, uint64_t, uint64_t, uint8_t, int32_t, int32_t)>(QuickbarAddItemRVA)
        (Quickbars, GuidLow, GuidHigh, Bar, Slot, Flags);
    --PreferredSlotAddDepth;
    // Slot delegates may grant another item while the original Add still uses
    // its indices. Let every nested native insertion finish before moving slots.
    // A secondary-bar insertion may also trigger a primary-bar insertion.
    if (!bOutermost) return;
    FQuickbarContents After{};
    if (!ReadPreferredSlotContents(Quickbars, After)) return;
    // Ammo/stack refreshes and manual rearrangements keep the same GUID set.
    // Only a new topology (pickup, initial grants, replacement) triggers sorting.
    if (bHadBefore) {
        bool bSameItems = true;
        for (const auto& Guid : After) {
            bool bFound = false;
            for (const auto& Previous : Before) if (Guid == Previous) { bFound = true; break; }
            if (!bFound) { bSameItems = false; break; }
        }
        if (bSameItems) for (const auto& Guid : Before) {
            bool bFound = false;
            for (const auto& Current : After) if (Guid == Current) { bFound = true; break; }
            if (!bFound) { bSameItems = false; break; }
        }
        if (bSameItems) return;
    }
    void* Owner = Field<void*>(Quickbars, 0xe0);
    if (!Owner || !Virtual<bool(*)(void*)>(Owner, 215)(Owner)) return;
    ResetNatives().AssignWeak(&PreferredPendingQuickbars, Quickbars);
    ResetNatives().AssignWeak(&PreferredPendingOwner, Owner);
    PreferredPendingContents = After;
    bPreferredSlotsPending = true;
}

void FlushPreferredItemSlots(void* Controller) {
    if (!PreferredSlots.Enabled || !bPreferredSlotsPending || bSortingPreferredSlots || PreferredSlotAddDepth) return;
    void* Owner = ResetNatives().ResolveWeak(&PreferredPendingOwner);
    if (!Owner) { bPreferredSlotsPending = false; return; }
    if (Owner != Controller) return;
    bPreferredSlotsPending = false;
    void* Quickbars = ResetNatives().ResolveWeak(&PreferredPendingQuickbars);
    if (!Quickbars || Field<void*>(Quickbars, 0xe0) != Controller) return;
    FQuickbarContents Contents{};
    if (!ReadPreferredSlotContents(Quickbars, Contents) || Contents != PreferredPendingContents) return;
    // Run from the next controller update, after all insertion callers have
    // finished using their requested slot index (including explicit replacement).
    // This also coalesces a starting loadout's multiple grants into one sort.
    bSortingPreferredSlots = true;
    SortPreferredItemSlots(Quickbars, Contents);
    bSortingPreferredSlots = false;
}

void InstallPreferredItemSlots() {
    PreferredSlots = FortMacPreferredSlots::Parse(std::getenv("SATURN_PREFERRED_ITEM_SLOTS"));
    if (!PreferredSlots.Enabled) return;
    if (!bPreferredSlotPumpInstalled) {
        std::fprintf(stderr, "[MacMatch] Preferred inventory slots controller update unavailable; skipped\n"); return;
    }
    constexpr uint8_t Add[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,0x48,0x81,0xec,0xa8,0x01,0,0};
    constexpr uint8_t Swap[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,0x48,0x81,0xec,0x28,0x01,0,0};
    constexpr uintptr_t Tables[] = {0xad61d78, 0xab80b58};
    if (std::memcmp(reinterpret_cast<const void*>(Base + QuickbarAddItemRVA), Add, sizeof(Add)) ||
        std::memcmp(reinterpret_cast<const void*>(Base + QuickbarSwapItemsRVA), Swap, sizeof(Swap))) {
        std::fprintf(stderr, "[MacMatch] Preferred inventory slots bytes do not match; skipped\n"); return;
    }
    for (const auto Table : Tables)
        if (reinterpret_cast<void**>(Base + Table)[QuickbarAddItemSlot] != reinterpret_cast<void*>(Base + QuickbarAddItemRVA)) {
            std::fprintf(stderr, "[MacMatch] Preferred inventory slots table does not match; skipped\n"); return;
        }
    for (const auto Table : Tables)
        reinterpret_cast<void**>(Base + Table)[QuickbarAddItemSlot] = reinterpret_cast<void*>(&AddItemWithPreferredSlots);
    std::fprintf(stderr, "[MacMatch] Preferred inventory slots enabled (local primary quickbar, five slots)\n");
}

// Once the game has registered Epic's signing key (its paks signing delegate is
// bound), every pak must come with a .sig signed by that key. Optional packs
// such as z_BubbleBuilds_P.pak cannot, so the mount refused them ("Pak signature
// table validation failed ... Failed to decrypt signature"). Read every pak as
// an unsigned build does: FPakPlatformFile::Initialize keeps bSigned (+0x30)
// for each FPakFile it mounts, and the async precacher takes its own copy.
// Both test the delegate's allocation; only that branch becomes a jmp to false.
void InstallUnsignedPaks() {
    constexpr struct { uintptr_t RVA; uint8_t Expected[6]; } Sites[] = {
        {0x65ed532, {0x83, 0x78, 0x08, 0x00, 0x74, 0x2a}}, // FPakPlatformFile::Initialize, bSigned
        {0x65ef222, {0x83, 0x78, 0x08, 0x00, 0x74, 0x1c}}, // FPakPrecacher creation, chunk signature checks
    };
    for (const auto& Site : Sites)
        if (std::memcmp(reinterpret_cast<const void*>(Base + Site.RVA), Site.Expected, sizeof(Site.Expected))) {
            std::fprintf(stderr, "[MacMatch] Pak signature bytes do not match\n"); return;
        }
    constexpr uint8_t Jump[] = {0xeb};
    for (const auto& Site : Sites)
        if (!WriteCode(reinterpret_cast<uint8_t*>(Base + Site.RVA + 4), Jump, sizeof(Jump))) {
            std::fprintf(stderr, "[MacMatch] Cannot accept unsigned paks\n"); return;
        }
    std::fprintf(stderr, "[MacMatch] Optional unsigned paks accepted\n");
}

// AFortWeapon's fire effects return at once on the authority, where only a
// dedicated server ever ran them. The listen-server player's weapons are the
// authority, so shots had no sound or muzzle flash. Each gate compares Role
// (+0xf0) with ROLE_Authority and branches to the return; only that branch
// becomes a NOP. Stop must stay paired with Play, or a looping shot never ends.
struct FAuthorityGate { uintptr_t RVA; uint8_t Size; uint8_t Branch[6]; };
constexpr FAuthorityGate WeaponEffectGates[] = {
    {0x3edf118, 2, {0x74, 0x73}},                         // PlayWeaponFireFX, vtable slot 211
    {0x3ee0055, 6, {0x0f, 0x84, 0x51, 0x04, 0x00, 0x00}}, // StopWeaponFireFX, slot 212
    {0x3edfc09, 6, {0x0f, 0x84, 0x76, 0x02, 0x00, 0x00}}, // their fire sound audio component
    {0x3ee0916, 2, {0x74, 0x30}},                         // fire sound state, slot 333
    {0x3ee07fd, 6, {0x0f, 0x84, 0xd7, 0x00, 0x00, 0x00}}, // fire sound state, slot 334
};
constexpr uint8_t RoleIsAuthority[] = {0x80, 0xbf, 0xf0, 0x00, 0x00, 0x00, 0x03};

void InstallWeaponEffects() {
    for (const auto& Gate : WeaponEffectGates) {
        const auto* Code = reinterpret_cast<const uint8_t*>(Base + Gate.RVA);
        if (std::memcmp(Code - sizeof(RoleIsAuthority), RoleIsAuthority, sizeof(RoleIsAuthority)) || std::memcmp(Code, Gate.Branch, Gate.Size)) {
            std::fprintf(stderr, "[MacMatch] Weapon effect bytes do not match\n"); return;
        }
    }
    // Sound channels are allocated lazily; their creators separately reject
    // ROLE_Authority. Reload audio also has its own Role > AutonomousProxy gate.
    const struct { uintptr_t RVA; uint8_t Compare[7]; uint8_t Branch[2]; uint8_t Replacement[2]; } AudioGates[] = {
        {0x3ecb6fa, {0x80,0xbf,0xf0,0,0,0,3}, {0x75,0x0f}, {0xeb,0x0f}},
        {0x3ecb84a, {0x80,0xbf,0xf0,0,0,0,3}, {0x75,0x0f}, {0xeb,0x0f}},
        {0x3ecb99a, {0x80,0xbf,0xf0,0,0,0,3}, {0x75,0x0f}, {0xeb,0x0f}},
        {0x3edc227, {0x80,0xbb,0xf0,0,0,0,2}, {0x77,0x38}, {0x66,0x90}},
    };
    for (const auto& Gate : AudioGates) {
        const auto* Code = reinterpret_cast<const uint8_t*>(Base + Gate.RVA);
        if (std::memcmp(Code - 7, Gate.Compare, 7) || std::memcmp(Code, Gate.Branch, 2)) {
            std::fprintf(stderr, "[MacMatch] Weapon audio channel bytes do not match\n"); return;
        }
    }
    const uint8_t Nop2[] = {0x66, 0x90}, Nop6[] = {0x66, 0x0f, 0x1f, 0x44, 0x00, 0x00};
    for (const auto& Gate : WeaponEffectGates) {
        if (!WriteCode(reinterpret_cast<uint8_t*>(Base + Gate.RVA), Gate.Size == 2 ? Nop2 : Nop6, Gate.Size)) {
            std::fprintf(stderr, "[MacMatch] Cannot enable weapon effects\n"); return;
        }
    }
    for (const auto& Gate : AudioGates)
        if (!WriteCode(reinterpret_cast<uint8_t*>(Base + Gate.RVA), Gate.Replacement, 2)) {
            std::fprintf(stderr, "[MacMatch] Cannot enable weapon audio channels\n"); return;
        }
    std::fprintf(stderr, "[MacMatch] Weapon fire effects enabled for the listen-server player\n");
}

struct FScopeBlendable {
    float Weight;
    void* Material;
};

struct FScopeBlendables {
    FScopeBlendable* Data;
    int32_t Num, Max;
};

struct FScopePostProcessSettings {
    uint8_t Overrides[0x528] = {};
    FScopeBlendables Blendables{};
    uint8_t Padding[8] = {};
};
static_assert(sizeof(FScopeBlendable) == 16 && sizeof(FScopePostProcessSettings) == 0x540);

bool IsNamedClass(void* Object, uint64_t NameBits) {
    for (void* Class = Object ? Field<void*>(Object, 0x10) : nullptr; Class; Class = Field<void*>(Class, 0x40))
        if (Field<uint64_t>(Class, 0x18) == NameBits) return true;
    return false;
}

void ApplyCameraModifiersWithScope(void* Camera, void* View, float DeltaSeconds) {
    // Preserve FortPlayerCameraBase's choice of whether to apply the regular
    // camera modifiers or just clear their post-process cache.
    auto* Mode = Field<uint8_t*>(Camera, 0x2780);
    if (Mode && Field<void*>(Mode, 0xb0) && Field<uint8_t>(Mode, 0xb9))
        Native<void(*)(void*)>(0x6dda220)(Camera);
    else
        Native<void(*)(void*, void*, float)>(0x6dd9e40)(Camera, View, DeltaSeconds);

    void* Controller = Field<void*>(Camera, 0x220); // PCOwner
    void* Pawn = Controller ? Field<void*>(Controller, 0x250) : nullptr;
    if (!Pawn || Pawn != Field<void*>(Camera, 0xe50)) return;
    static const uint64_t FortPawn = Name(u"FortPawn"), FortWeaponRanged = Name(u"FortWeaponRanged");
    if (!IsNamedClass(Pawn, FortPawn) || !FortMacWeaponTrace::IsLocalHumanPawn(Pawn)) return;

    constexpr uintptr_t CurrentWeapon = 0x5a0, IsTargeting = 0x8d1, ScopeEnabled = 0xdd0;
    constexpr uintptr_t ScopeBlendWeight = 0xdd4, ScopeMaterials = 0xdd8;
    void* Weapon = Field<void*>(Pawn, CurrentWeapon);
    if (!IsNamedClass(Weapon, FortWeaponRanged) || !Field<uint8_t>(Weapon, IsTargeting) || !Field<uint8_t>(Weapon, ScopeEnabled)) return;
    const float Weight = Field<float>(Weapon, ScopeBlendWeight);
    const auto& Materials = Field<FScopeBlendables>(Weapon, ScopeMaterials);
    if (!(Weight > 0.0f && Weight <= 1.0f) || !Materials.Data || Materials.Num < 1 || Materials.Num > Materials.Max) return;

    // ADS already animates the weapon's material and zoom. Put the authored
    // scope material in this frame's render cache, which the engine copies
    // and clears on its next camera update.
    FScopePostProcessSettings Scope;
    Scope.Blendables = Materials;
    Native<void(*)(void*, const FScopePostProcessSettings*, float)>(0x6dda410)(Camera, &Scope, Weight);
}

void InstallScopedWeaponPostProcess() {
    constexpr uintptr_t ApplyCameraModifiersRVA = 0x2dfece0;
    constexpr uint8_t Expected[] = {0x55, 0x48, 0x89, 0xe5, 0x48, 0x8b, 0x87, 0x80, 0x27, 0, 0,
        0x48, 0x83, 0xb8, 0xb0, 0, 0, 0, 0, 0x74, 0x0f, 0x80, 0xb8, 0xb9, 0, 0, 0, 0,
        0x74, 0x06, 0x5d, 0xe9, 0x1c, 0xb5, 0xfd, 0x03, 0x5d, 0xe9, 0x36, 0xb1, 0xfd, 0x03};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + ApplyCameraModifiersRVA);
    if (std::memcmp(Entry, Expected, sizeof(Expected))) {
        std::fprintf(stderr, "[MacMatch] Scope camera bytes do not match\n"); return;
    }
    uint8_t Jump[14] = {0xff, 0x25, 0, 0, 0, 0};
    const auto Target = reinterpret_cast<uintptr_t>(&ApplyCameraModifiersWithScope);
    std::memcpy(Jump + 6, &Target, sizeof(Target));
    if (!WriteCode(Entry, Jump, sizeof(Jump))) {
        std::fprintf(stderr, "[MacMatch] Cannot restore scoped weapon post-process\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Scoped weapon post-process restored\n");
}

// A camera trace can hit between the camera and the muzzle. SpawnTracer uses
// End - Muzzle verbatim (3ef514d), so that short hit draws a tracer backwards.
// Omit only this visual for the local authority's hitscan shots: their impact
// and damage already happened in FireSingleBullet. Never move the endpoint past
// an obstacle, or filter another player's delayed/replicated shot using our aim.
void SpawnWeaponTracer(void* Weapon, void* TracerClass, const FortMacWeaponTrace::FVector* Start,
    const FortMacWeaponTrace::FVector* End) {
    using namespace FortMacWeaponTrace;
    if (Weapon && Start && End && Field<uint8_t>(Weapon, 0xf0) == 3 &&
        !Virtual<bool(*)(void*)>(Weapon, IsProjectileSlot)(Weapon)) {
        void* Pawn = Native<void*(*)(void*)>(InstigatorRVA)(Weapon);
        if (IsLocalHumanPawn(Pawn)) {
            FVector Aim{};
            // The same per-shot cache as FireSingleBullet: returns the camera
            // origin by value and writes its aim through the second argument.
            Virtual<FVector(*)(void*, FVector*, int32_t)>(Weapon, AimSlot)(Weapon, &Aim, -1);
            if (!ShouldSpawnTracer(*Start, *End, Aim)) return;
        }
    }
    FortMacSpawnTracerOriginal(Weapon, TracerClass, Start, End);
}

void InstallWeaponTracers() {
    // Whole, relocation-free prologue instructions, reproduced in the thunk.
    static constexpr uint8_t Prologue[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,0x48,0x83,0xec,0x68};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + FortMacWeaponTrace::SpawnTracerRVA);
    if (std::memcmp(Entry, Prologue, sizeof(Prologue))) {
        std::fprintf(stderr, "[MacMatch] Weapon tracer bytes do not match\n"); return;
    }
    FortMacSpawnTracerResume = Entry + sizeof(Prologue);
    uint8_t Jump[sizeof(Prologue)]; std::memset(Jump, 0x90, sizeof(Jump));
    Jump[0] = 0xff; Jump[1] = 0x25; std::memset(Jump + 2, 0, 4);
    const auto Target = reinterpret_cast<uintptr_t>(&SpawnWeaponTracer);
    std::memcpy(Jump + 6, &Target, sizeof(Target));
    if (!WriteCode(Entry, Jump, sizeof(Jump))) {
        std::fprintf(stderr, "[MacMatch] Cannot guard weapon tracers\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Backward local hitscan tracers suppressed; impacts unchanged\n");
}

// Enter/leave zipline and Jump's calls to leave only accept ROLE_AutonomousProxy
// in the shipped client. Patching leave alone does not let the jump input reach it.
// A locally controlled listen-server pawn has ROLE_Authority. Keep simulated
// proxies excluded, but allow both roles to run the existing movement/state code.
void InstallZiplineMovement() {
    struct FGate { uintptr_t RVA; uint8_t Size, RoleRegister; uint8_t Branch[6], Patched[6]; };
    constexpr FGate Gates[] = {
        {0x39386b0, 6, 0xbf, {0x0f, 0x85, 0xaa, 0x01, 0, 0}, {0x0f, 0x82, 0xaa, 0x01, 0, 0}}, // enter: jne -> jb
        {0x3917196, 6, 0xbf, {0x0f, 0x85, 0x5c, 0x01, 0, 0}, {0x0f, 0x82, 0x5c, 0x01, 0, 0}}, // leave: jne -> jb
        {0x3917028, 2, 0xbb, {0x75, 0x16}, {0x72, 0x16}}, // Jump: jne skip -> jb skip
        {0x391712b, 6, 0xbb, {0x0f, 0x84, 0xf9, 0xfe, 0xff, 0xff}, {0x0f, 0x83, 0xf9, 0xfe, 0xff, 0xff}}, // Jump: je leave -> jae leave
    };
    for (const auto& Gate : Gates) {
        const uint8_t RoleIsAutonomous[] = {0x80, Gate.RoleRegister, 0xf0, 0, 0, 0, 0x02};
        const auto* Code = reinterpret_cast<const uint8_t*>(Base + Gate.RVA);
        if (std::memcmp(Code - sizeof(RoleIsAutonomous), RoleIsAutonomous, sizeof(RoleIsAutonomous)) ||
            std::memcmp(Code, Gate.Branch, Gate.Size)) {
            std::fprintf(stderr, "[MacMatch] Zipline movement bytes do not match\n"); return;
        }
    }
    for (const auto& Gate : Gates) {
        if (!WriteCode(reinterpret_cast<uint8_t*>(Base + Gate.RVA), Gate.Patched, Gate.Size)) {
            std::fprintf(stderr, "[MacMatch] Cannot enable zipline movement\n"); return;
        }
    }
    std::fprintf(stderr, "[MacMatch] Zipline movement enabled for the listen-server player\n");
}

// UFortVehicleSeatComponent::BeginPlay (0x2ec9dd0) creates the seat input components
// (drive, exit, horn) only when GetOwnerRole() is not ROLE_Authority, and every
// vehicle of the listen world is the authority: the player sat in a car with no
// controls. OnRep_InVehicle pushes only the occupied seat's component onto the
// local controller. The driver's mutable input state also needs its own role gate.
void InstallVehicleSeatInput() {
    constexpr uint8_t RoleIsAuthority[] = {0x83, 0xf8, 0x03}; // cmp eax, 3 after GetOwnerRole
    struct FGate { uintptr_t RVA; uint8_t Size; uint8_t Original[6]; uint8_t Patched[6]; };
    constexpr FGate Gates[] = {
        {0x2ec9dfb, 6, {0x0f, 0x84, 0x32, 0x01, 0, 0}, {0x66, 0x0f, 0x1f, 0x44, 0, 0}}, // je return -> nop
        {0x2ec9e5b, 2, {0x75, 0xa4}, {0xeb, 0xa4}}, // jne create, jmp return -> jmp create
    };
    for (const auto& Gate : Gates) {
        const auto* Code = reinterpret_cast<const uint8_t*>(Base + Gate.RVA);
        if (std::memcmp(Code - sizeof(RoleIsAuthority), RoleIsAuthority, sizeof(RoleIsAuthority)) ||
            std::memcmp(Code, Gate.Original, Gate.Size)) {
            std::fprintf(stderr, "[MacMatch] Vehicle seat input bytes do not match\n"); return;
        }
    }
    for (const auto& Gate : Gates) {
        if (!WriteCode(reinterpret_cast<uint8_t*>(Base + Gate.RVA), Gate.Patched, Gate.Size)) {
            std::fprintf(stderr, "[MacMatch] Cannot enable vehicle seat input\n"); return;
        }
    }
    std::fprintf(stderr, "[MacMatch] Vehicle seat input enabled for the listen-server player\n");
}

struct FVehicleArray {
    void* Data;
    int32_t Count, Capacity;
};

// AFortAthenaVehicle's mutable seat input accessor (0x27fc580), used by the
// seat's throttle/steering/brake callbacks, has two problems on the listen host:
// 1. it only accepts ROLE_AutonomousProxy for the seated pawn, and the listen
//    player's pawn is the authority, so the callbacks received null;
// 2. for an EMPTY driver seat (interface slot 0x5c8 = "seat == 0") it returns
//    the vehicle's EmptyDriverInputState (+0x5b0), which is exactly the state the
//    physics getter (0x27f82f0) drives an empty car with. On a client that copy
//    is a harmless local proxy, but here the vehicle is the authority: leaving
//    the car with W held empties the seat first, the still-bound drive input
//    writes ForwardAlpha = 1 into the empty state, then the input component is
//    popped and nothing ever writes 0 again — the empty car drives on forever.
// The replacement keeps the native seat/occupant/input-disabled checks, allows
// roles 2 and 3, and never hands the empty state to input on an authority car.
void* MutableVehicleSeatInput(void* Vehicle, int32_t Seat) {
    auto* Seats = Virtual<uint8_t*(*)(void*)>(Vehicle, 0x13f0 / 8)(Vehicle);
    if (Seat >= 0 && Seats && Seat < Field<int32_t>(Seats, 0xd0)) {
        auto* Pawn = Field<uint8_t*>(Field<uint8_t*>(Seats, 0xc8) + Seat * 0xf8, 0xb8);
        if (Pawn) {
            const auto Role = Field<uint8_t>(Pawn, 0xf0);
            if (Role < 2 || Field<uint8_t>(Pawn, 0x1125)) return nullptr;
            return Pawn + 0x125c;
        }
    }
    if (Field<uint8_t>(Vehicle, 0xf0) == 3) {
        // Clear a throttle a stray callback may have left in the empty state.
        if (Seat == 0) Field<float>(Vehicle, 0x5b0 + 0x4) = 0.0f;
        return nullptr;
    }
    auto* Interface = static_cast<uint8_t*>(Vehicle) + 0x3b0;
    if (!Virtual<bool(*)(void*, int32_t)>(Interface, 0x5c8 / 8)(Interface, Seat)) return nullptr;
    return static_cast<uint8_t*>(Vehicle) + 0x5b0;
}

void InstallVehicleDrivingInput() {
    constexpr uint8_t Prologue[] = {0x55,0x48,0x89,0xe5,0x41,0x56,0x53,0x41,0x89,0xf6,0x48,0x89,0xfb,0x48};
    constexpr uint8_t RoleCheck[] = {0x80, 0xb8, 0xf0, 0, 0, 0, 0x02, 0x75, 0x3e};
    constexpr uint8_t EmptySeat[] = {0x48, 0x81, 0xc3, 0xb0, 0x05, 0, 0}; // add rbx, 0x5b0
    auto* Function = reinterpret_cast<uint8_t*>(Base + 0x27fc580);
    if (std::memcmp(Function, Prologue, sizeof(Prologue)) ||
        std::memcmp(Function + 0x42, RoleCheck, sizeof(RoleCheck)) ||
        std::memcmp(Function + 0x7a, EmptySeat, sizeof(EmptySeat))) {
        std::fprintf(stderr, "[MacMatch] Vehicle driving input bytes do not match\n"); return;
    }
    uint8_t Jump[14] = {0xff, 0x25, 0, 0, 0, 0};
    const auto Target = reinterpret_cast<uintptr_t>(&MutableVehicleSeatInput);
    std::memcpy(Jump + 6, &Target, sizeof(Target));
    if (!WriteCode(Function, Jump, sizeof(Jump))) {
        std::fprintf(stderr, "[MacMatch] Cannot enable vehicle driving input\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Vehicle driving input enabled for the listen-server player (empty car keeps no throttle)\n");
}

// An unset Blueprint input provider has neither a UObject nor an interface
// pointer. The native binding loop dereferences it before the Choppa can bind
// its own flight controls.
void BindVehicleSeatInputProviders(void* Vehicle, void* Input, int32_t Seat) {
    struct FProvider { void* Object; void* Interface; };
    const auto& Providers = Field<FVehicleArray>(Vehicle, 0x5a0);
    if (!Input || !Providers.Data || Providers.Count > Providers.Capacity) return;
    const auto* Entries = static_cast<const FProvider*>(Providers.Data);
    for (int32_t Index = 0; Index < Providers.Count; ++Index) {
        const auto& Provider = Entries[Index];
        if (Provider.Object && Provider.Interface)
            Virtual<void(*)(void*, void*, int32_t)>(Provider.Interface, 3)(Provider.Interface, Input, Seat);
    }
}

// The exit and seat-change bindings look up the locally occupied seat.
bool IsLocalVehicleSeat(void* Vehicle, int32_t Seat) {
    const auto* Seats = Virtual<const FVehicleArray*(*)(void*)>(Vehicle, 0xeb0 / 8)(Vehicle);
    if (!Seats || !Seats->Data || Seats->Count > Seats->Capacity || Seat < 0 || Seat >= Seats->Count) return false;
    auto* Entry = static_cast<uint8_t*>(Seats->Data) + Seat * 0xf8;
    void* Pawn = Field<void*>(Entry, 0xb8);
    if (!Pawn) return false;
    const auto Role = Field<uint8_t>(Pawn, 0xf0);
    return Role == 2 || (Role == 3 && FortMacWeaponTrace::IsLocalHumanPawn(Pawn));
}

bool IsLocalVehicleSeatFromInterface(void* VehicleInterface, int32_t Seat) {
    return IsLocalVehicleSeat(static_cast<uint8_t*>(VehicleInterface) - 0x3b0, Seat);
}

// The helicopter samples local flight controls only when ClientIsDriver is
// true. The stock implementation rejects an authority vehicle unconditionally.
bool IsLocalHoagieDriver(void* Vehicle) {
    if (!Field<void*>(Vehicle, 0xc08)) return false;
    if (Field<uint8_t>(Vehicle, 0xf0) == 3)
        return FortMacWeaponTrace::IsLocalHumanPawn(Virtual<void*(*)(void*)>(Vehicle, 0xa68 / 8)(Vehicle));
    return Native<bool(*)(void*)>(0x332cc80)(static_cast<uint8_t*>(Vehicle) + 0x3b0);
}

void InstallVehicleControls() {
    struct FPatch { uintptr_t RVA; uintptr_t Target; uint8_t Expected[14]; };
    const FPatch Patches[] = {
        {0x281eb50, reinterpret_cast<uintptr_t>(&BindVehicleSeatInputProviders),
            {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,0x50}},
        {0x28214f0, reinterpret_cast<uintptr_t>(&IsLocalVehicleSeat),
            {0x55,0x48,0x89,0xe5,0x53,0x50,0x89,0xf3,0x48,0x8b,0x07,0xff,0x90,0xb0}},
        {0x2821540, reinterpret_cast<uintptr_t>(&IsLocalVehicleSeatFromInterface),
            {0x55,0x48,0x89,0xe5,0x53,0x50,0x89,0xf3,0x48,0x8b,0x87,0x50,0xfc,0xff}},
        {0x14049b0, reinterpret_cast<uintptr_t>(&IsLocalHoagieDriver),
            {0x55,0x48,0x89,0xe5,0x48,0x81,0xc7,0xb0,0x03,0,0,0x5d,0xe9,0xbf}},
    };
    for (const auto& Patch : Patches) {
        if (std::memcmp(reinterpret_cast<const void*>(Base + Patch.RVA), Patch.Expected, sizeof(Patch.Expected))) {
            std::fprintf(stderr, "[MacMatch] Vehicle controls bytes do not match\n"); return;
        }
    }
    for (const auto& Patch : Patches) {
        uint8_t Jump[14] = {0xff, 0x25, 0, 0, 0, 0};
        std::memcpy(Jump + 6, &Patch.Target, sizeof(Patch.Target));
        if (!WriteCode(reinterpret_cast<uint8_t*>(Base + Patch.RVA), Jump, sizeof(Jump))) {
            std::fprintf(stderr, "[MacMatch] Cannot restore vehicle controls\n"); return;
        }
    }
    std::fprintf(stderr, "[MacMatch] Local vehicle exit and helicopter flight controls restored\n");
}

// UFortGameplayAbility_Reload's finish (vtable slot 178, 0x23395c0), run by the
// reload montage's end delegate or the no-montage timer, transfers the ammo and
// ends the ability unless the avatar's RemoteRole is ROLE_AutonomousProxy and
// ActorInfo->IsNetAuthority(): a dedicated server waits for the owning client's
// predicted end there. The listen player's pawn is both, so the ability stayed
// active and AFortWeapon::IsReloading blocked firing until a weapon switch.
// Ask IsLocallyControlled (0x60c430) instead of !IsNetAuthority (0x60c470):
// remote clients' abilities still wait, the local player's finish.
void InstallReloadCompletion() {
    constexpr uint8_t Expected[] = {0xe8, 0x4c, 0x2e, 0x2d, 0xfe, 0x34, 0x01, 0x41, 0x08, 0xc7}; // call IsNetAuthority; xor al,1; or r15b,al
    auto* Check = reinterpret_cast<uint8_t*>(Base + 0x233961f);
    if (std::memcmp(Check, Expected, sizeof(Expected)) || std::memcmp(Check - 0x20, "\x80\x78\x5f\x02", 4)) {
        std::fprintf(stderr, "[MacMatch] Reload completion bytes do not match\n"); return;
    }
    const uint8_t LocallyControlled[] = {0xe8, 0x0c, 0x2e, 0x2d, 0xfe, 0x66, 0x90};
    if (!WriteCode(Check, LocallyControlled, sizeof(LocallyControlled))) {
        std::fprintf(stderr, "[MacMatch] Cannot enable reload completion\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Reload completion enabled for the listen-server player\n");
}

// AFortPawn::PlayFootStepSound (0x38e9d20, also jump and land) and
// PlaySwimmingSound (0x38e8db0) pick the bank's 1P sound, which has no distance
// attenuation, when bIsLocal = IsLocallyControlled() (pawn slot 219)
// || a local PlayerController with a Player views this pawn. On the listen host an
// AIController is a local controller, so every bot's steps and strokes played
// as the player's own sounds from anywhere on the map. Drop the first test: the
// view-target loop still marks the host's pawn (and a spectated pawn) local.
void InstallBotSpatialAudio() {
    constexpr uint8_t PawnThis12[] = {0x4c, 0x89, 0xe7}, PawnThis13[] = {0x4c, 0x89, 0xef}; // mov %r12/%r13,%rdi
    constexpr uint8_t IsLocallyControlled[] = {0xff, 0x90, 0xd8, 0x06, 0x00, 0x00}; // call *0x6d8(%rax)
    const struct { uintptr_t RVA; const uint8_t* This; } Sites[] = {
        {0x38e8e0e, PawnThis12}, // PlaySwimmingSound: mov $1,%cl; test %al,%al; jne local
        {0x38e9d5a, PawnThis13}, // PlayFootStepSound: mov %eax,%r12d, or'ed with the view-target test
    };
    for (const auto& Site : Sites) {
        const auto* Code = reinterpret_cast<const uint8_t*>(Base + Site.RVA);
        if (std::memcmp(Code - 3, Site.This, 3) || std::memcmp(Code, IsLocallyControlled, sizeof(IsLocallyControlled))) {
            std::fprintf(stderr, "[MacMatch] Bot audio bytes do not match\n"); return;
        }
    }
    constexpr uint8_t NotLocal[] = {0x31, 0xc0, 0x0f, 0x1f, 0x40, 0x00}; // xor %eax,%eax; nopl
    for (const auto& Site : Sites)
        if (!WriteCode(reinterpret_cast<uint8_t*>(Base + Site.RVA), NotLocal, sizeof(NotLocal))) {
            std::fprintf(stderr, "[MacMatch] Cannot spatialize bot audio\n"); return;
        }
    std::fprintf(stderr, "[MacMatch] Bot footsteps and swimming use distance-attenuated sounds\n");
}

// The listen player's own sniper and bullet projectiles: see MacProjectileHits.h.
bool IsLocallyControlledInstigator(void* Projectile) {
    void* Instigator = Field<void*>(Projectile, FortMacProjectileHits::InstigatorOffset);
    return Instigator && Virtual<bool(*)(void*)>(Instigator, FortMacProjectileHits::IsLocallyControlledSlot)(Instigator);
}

// After the shipped BeginPlay, give the shot the AI shooter's server hit detection.
void BeginPlayWithOwnHits(void* Projectile) {
    using namespace FortMacProjectileHits;
    Native<void(*)(void*)>(BeginPlayRVA)(Projectile);
    uint8_t& Flags = Field<uint8_t>(Projectile, HitFlagsOffset);
    void* Capsule = Field<void*>(Projectile, CapsuleOffset);
    if (!Capsule || !ShouldDetectOwnHits(Field<uint8_t>(Projectile, RoleOffset), Flags,
            Field<uint8_t>(Projectile, PredictedOffset) != 0, IsLocallyControlledInstigator(Projectile)))
        return;
    static const uint64_t Profile = Name(HitAllPawnsProfile);
    Flags |= ProcessLocalHits;
    Virtual<void(*)(void*, uint64_t, bool)>(Capsule, SetCollisionProfileNameSlot)(Capsule, Profile, true);
}

// Mark the authority copy as the shooter's before the shipped touch handler runs,
// which then applies the hit on this Mac. bIsOverlap is !Hit.bBlockingHit.
void TouchWithOwnHits(void* Projectile, uint32_t bIsOverlap, void* OtherActor, void* OtherComp, const void* Hit) {
    using namespace FortMacProjectileHits;
    uint8_t& Flags = Field<uint8_t>(Projectile, HitFlagsOffset);
    const uint8_t Role = Field<uint8_t>(Projectile, RoleOffset);
    if (Role == Authority && (Flags & ProcessLocalHits)) {
        const uint8_t ObjectType = OtherComp ? Virtual<uint8_t(*)(void*)>(OtherComp, GetCollisionObjectTypeSlot)(OtherComp) : 0xff;
        switch (ClassifyTouch(Role, Flags, IsLocallyControlledInstigator(Projectile), bIsOverlap != 0, ObjectType)) {
        case ETouch::Ignore: return;
        case ETouch::Report: Flags |= LocalShooter; break;
        case ETouch::Shipped: break;
        }
    }
    Native<void(*)(void*, uint32_t, void*, void*, const void*)>(TouchRVA)(Projectile, bIsOverlap, OtherActor, OtherComp, Hit);
}

void InstallProjectilePawnHits() {
    using namespace FortMacProjectileHits;
    auto** Table = reinterpret_cast<void**>(Base + ProjectileVTableRVA);
    if (Table[TouchSlot] != reinterpret_cast<void*>(Base + TouchRVA) || Table[BeginPlaySlot] != reinterpret_cast<void*>(Base + BeginPlayRVA) ||
        std::memcmp(reinterpret_cast<const void*>(Base + TouchRVA), TouchSignature, sizeof(TouchSignature)) ||
        std::memcmp(reinterpret_cast<const void*>(Base + BeginPlayRVA), BeginPlaySignature, sizeof(BeginPlaySignature))) {
        std::fprintf(stderr, "[MacMatch] Projectile hit bytes do not match\n"); return;
    }
    Table[BeginPlaySlot] = reinterpret_cast<void*>(&BeginPlayWithOwnHits);
    Table[TouchSlot] = reinterpret_cast<void*>(&TouchWithOwnHits);
    std::fprintf(stderr, "[MacMatch] The listen player's projectiles hit players, bots and buildings\n");
}

// FortPawn::MovingEmoteStopped is an empty client stub. The ability calls it
// when traversal ends, leaving bMovingEmote and its speed/axis restrictions
// behind on the listen player's authority pawn. Refresh the native movement
// rules after clearing only the emote fields; sprint/crouch keep their values.
void MovingEmoteStopped(void* Pawn) {
    if (!Pawn) return;
    Field<uint8_t>(Pawn, 0x539) &= ~uint8_t(0x70);
    Field<float>(Pawn, 0x958) = 0.0f;
    Virtual<void(*)(void*)>(Pawn, 362)(Pawn); // OnRep_EmoteWalkSpeed
    Virtual<void(*)(void*)>(Pawn, 363)(Pawn); // OnRep_MovingEmote, cancels its timer
    Virtual<void(*)(void*)>(Pawn, 364)(Pawn); // OnRep_MovingEmoteFollowingOnly
}

void InstallMovingEmoteStop() {
    constexpr uint8_t Expected[] = {0x55, 0x48, 0x89, 0xe5, 0x5d, 0xc3,
        0x66, 0x2e, 0x0f, 0x1f, 0x84, 0, 0, 0, 0, 0};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + 0x390a510);
    if (std::memcmp(Entry, Expected, sizeof(Expected))) {
        std::fprintf(stderr, "[MacMatch] Moving emote stop bytes do not match\n"); return;
    }
    uint8_t Jump[16] = {0xff, 0x25, 0, 0, 0, 0};
    const auto Target = reinterpret_cast<uintptr_t>(&MovingEmoteStopped);
    std::memcpy(Jump + 6, &Target, sizeof(Target)); Jump[14] = Jump[15] = 0x90;
    if (!WriteCode(Entry, Jump, sizeof(Jump))) {
        std::fprintf(stderr, "[MacMatch] Cannot restore moving emote stop\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Moving emote movement cleanup restored\n");
}

// A guest's ability requests (pickaxe, weapons, consumables, sprint) reach the
// empty InternalServerTryActiveAbility; see MacAbilityActivation.h. Answer a
// refusal with the ClientActivateAbilityFailed RPC, whose sender the linker
// dropped with the server code: look the UFunction up and send it as UHT would.
void RejectClientAbility(void* AbilitySystem, int32_t Handle, int16_t PredictionKey) {
    using namespace FortMacAbilities;
    static const uint64_t FunctionName = Name(u"ClientActivateAbilityFailed");
    void* Class = Field<void*>(AbilitySystem, 0x10); // UObjectBase::ClassPrivate
    void* Function = Native<void*(*)(void*, uint64_t, int)>(FindFunctionByNameRVA)(Class, FunctionName, 1);
    if (!Function) return;
    struct { int32_t Handle; int16_t PredictionKey; int16_t Padding; } Parameters{Handle, PredictionKey, 0};
    Virtual<void(*)(void*, void*, void*)>(AbilitySystem, ProcessEventSlot)(AbilitySystem, Function, &Parameters);
}

// Correlate ranged refusals with the guest's ClientActivateAbilityFailed prediction key.
// InternalTryActivateAbility clears the failure tag container at ASC+0x2f8 and passes it
// to CanActivateAbility. Read it before the next activation can replace it.
void CountRefusedAbility(void* AbilitySystem, void* Ability, int16_t PredictionKey, bool bWasActive) {
    static const uint64_t Ranged = Name(u"GA_Ranged_GenericDamage_C");
    static uint32_t Refused = 0, WhileActive = 0, Shots = 0;
    static auto Last = std::chrono::steady_clock::now();
    ++Refused; WhileActive += bWasActive;
    if (IsNamedClass(Ability, Ranged) && ++Shots <= 12) {
        const auto* Tags = Field<const FName*>(AbilitySystem, 0x2f8);
        const int32_t Count = Field<int32_t>(AbilitySystem, 0x300);
        const int32_t Capacity = Field<int32_t>(AbilitySystem, 0x304);
        FString Text{};
        if (Tags && Count > 0 && Count <= Capacity && Capacity <= 1024)
            Native<void(*)(const FName*, FString*)>(0x4c9c6d0)(Tags, &Text);
        char Reason[96] = {};
        if (Text.Data && Text.Num > 1 && Text.Num <= Text.Max)
            for (int32_t I = 0; I < Text.Num - 1 && I < 95; ++I)
                Reason[I] = Text.Data[I] >= 32 && Text.Data[I] <= 126 ? static_cast<char>(Text.Data[I]) : '?';
        if (Text.Data) Native<void(*)(void*)>(0x4aee160)(Text.Data);
        std::fprintf(stderr, "[MacMatch] Ranged activation refused key=%d active=%d firstTag=%s\n",
            PredictionKey, bWasActive, Reason[0] ? Reason : "none");
    }
    const auto Now = std::chrono::steady_clock::now();
    if (Now - Last < std::chrono::seconds(30)) return;
    std::fprintf(stderr, "[MacMatch] The server refused %u guest ability activations in %lld s (%u while one was running, %u ranged)\n",
        Refused, static_cast<long long>(std::chrono::duration_cast<std::chrono::seconds>(Now - Last).count()), WhileActive, Shots);
    Refused = WhileActive = Shots = 0; Last = Now;
}

// UFortAbilitySystemComponent keeps loose blocking tags in a TArray<FGameplayTag> (+0x1328/+0x1330):
// AFortPawn's weapon change (0x38f0280) adds FortGlobalTags (0x31e3d00) +0x6d0,
// Gameplay.Action.Player.ChangeEquipment, whose relationship mapping blocks Light, Medium, Heavy,
// Reload, InteractSearch, InterruptibleHealingItem and InteractPet; the pawn's equip completion
// (0x38f00a0) removes it through 0x22f3000, which unblocks them. Only for a refusal on blocking tags.
static bool FinishWeaponSwap(void* AbilitySystem) {
    static const uint64_t Blocked = Name(u"Activate.Failed.Tags.Blocked");
    const auto* Failed = Field<const uint64_t*>(AbilitySystem, 0x2f8);
    const int32_t FailedCount = Field<int32_t>(AbilitySystem, 0x300);
    bool bBlocked = false;
    for (int32_t I = 0; Failed && I < FailedCount && I < 16; ++I) bBlocked |= Failed[I] == Blocked;
    if (!bBlocked) return false;
    auto* GlobalTags = Native<uint8_t*(*)()>(0x31e3d00)();
    if (!GlobalTags) return false;
    const auto* Swap = reinterpret_cast<const uint64_t*>(GlobalTags + 0x6d0);
    const auto* Loose = Field<const uint64_t*>(AbilitySystem, 0x1328);
    const int32_t Count = Field<int32_t>(AbilitySystem, 0x1330);
    for (int32_t I = 0; Loose && I < Count && I < 64; ++I) {
        if (Loose[I] != *Swap) continue;
        Native<void(*)(void*, const void*)>(0x22f3000)(AbilitySystem, Swap);
        static unsigned Finished = 0;
        if (++Finished <= 20 || Finished % 100 == 0)
            std::fprintf(stderr, "[MacMatch] Finished the server's weapon swap for a guest action (%u)\n", Finished);
        return true;
    }
    return false;
}

void InternalServerTryActiveAbility(void* AbilitySystem, int32_t Handle, bool, const FortMacAbilities::FPredictionKey* Key,
    const void* TriggerEventData) {
    using namespace FortMacAbilities;
    static const FNatives Natives{
        Native<decltype(FNatives::TryActivate)>(InternalTryActivateAbilityRVA), &RejectClientAbility, &CountRefusedAbility,
        &FinishWeaponSwap};
    if (AbilitySystem && Key) ServerTryActivateAbility(AbilitySystem, Handle, *Key, TriggerEventData, Natives);
}

void InstallAbilityActivation() {
    using namespace FortMacAbilities;
    constexpr uint8_t Empty[] = {0x55, 0x48, 0x89, 0xe5, 0x5d, 0xc3,
        0x66, 0x2e, 0x0f, 0x1f, 0x84, 0, 0, 0, 0, 0};
    constexpr uint8_t TryActivate[] = {0x55, 0x48, 0x89, 0xe5, 0x41, 0x57, 0x41, 0x56,
        0x41, 0x55, 0x41, 0x54, 0x53, 0x48, 0x81, 0xec, 0x98, 0x02, 0x00, 0x00};
    constexpr uint8_t FindFunction[] = {0x55, 0x48, 0x89, 0xe5, 0x41, 0x57, 0x41, 0x56,
        0x41, 0x55, 0x41, 0x54, 0x53, 0x48, 0x83, 0xec};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + InternalServerTryActiveAbilityRVA);
    if (std::memcmp(Entry, Empty, sizeof(Empty)) ||
        std::memcmp(reinterpret_cast<const void*>(Base + InternalTryActivateAbilityRVA), TryActivate, sizeof(TryActivate)) ||
        std::memcmp(reinterpret_cast<const void*>(Base + FindFunctionByNameRVA), FindFunction, sizeof(FindFunction))) {
        std::fprintf(stderr, "[MacMatch] Server ability activation bytes do not match\n"); return;
    }
    uint8_t Jump[16] = {0xff, 0x25, 0, 0, 0, 0};
    const auto Target = reinterpret_cast<uintptr_t>(&InternalServerTryActiveAbility);
    std::memcpy(Jump + 6, &Target, sizeof(Target)); Jump[14] = Jump[15] = 0x90;
    if (!WriteCode(Entry, Jump, sizeof(Jump))) {
        std::fprintf(stderr, "[MacMatch] Cannot restore server ability activation\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Guest abilities run on the host (server activation restored)\n");
}

thread_local FortMacDamageNumbers::FBatch DamageBatch, PendingDamage;
thread_local FortMacDamageNumbers::FBatch* FlushingDamage = nullptr;
thread_local FortMacDamageNumbers::FEffect* ActiveEffect = nullptr;

// Opt-in diagnostic for isolated matches. IDs are local to the thread,
// never account identifiers or raw addresses. Times use a monotonic clock.
static bool DamageTraceEnabled() {
#if SATURN_PUBLIC_NATIVE
    return false;
#else
    static const bool Enabled = [] {
        const char* Flag = std::getenv("SATURN_DAMAGE_TRACE");
        return Flag && Flag[0] == '1' && !Flag[1];
    }();
    return Enabled;
#endif
}

static unsigned DamageTraceId(void* Pawn) {
    if (!Pawn) return 0;
    static thread_local void* Seen[512]{};
    for (unsigned i = 0; i < std::size(Seen); ++i) {
        if (!Seen[i]) Seen[i] = Pawn;
        if (Seen[i] == Pawn) return i + 1;
    }
    return 0;
}

static void TraceDamage(const char* Stage, void* Source, void* Target, float Before, float After) {
    static thread_local unsigned Lines = 0;
    if (Lines >= 12000) return;
    const auto Now = std::chrono::steady_clock::now().time_since_epoch();
    const auto Micros = std::chrono::duration_cast<std::chrono::microseconds>(Now).count();
    std::fprintf(stderr, "[DamageTrace] us=%lld seq=%u stage=%s source=%u target=%u before=%.2f after=%.2f\n",
        static_cast<long long>(Micros), ++Lines, Stage, DamageTraceId(Source), DamageTraceId(Target), Before, After);
}

// UAbilitySystemComponent::ApplyGameplayEffectSpecToSelf. The cue can be
// queued inside this call even if the shooter has no active RPC batch.
uint64_t ApplySpecWithDamageSample(void* System, const void* Spec, FortMacAbilities::FPredictionKey Key) {
    using namespace FortMacDamageNumbers;
    void* Pawn = Field<void*>(System, Avatar);
    static const uint64_t PlayerPawn = Name(u"FortPlayerPawn");
    FEffect Effect{System, IsNamedClass(Pawn, PlayerPawn) ? FTarget::Capture(Pawn) : FTarget{}};
    if (DamageBatch.Shooter) DamageBatch.Remember(Effect.Target);
    Effect.Parent = ActiveEffect;
    FScope<FEffect> Scope(ActiveEffect, Effect);
    const bool Trace = Effect.Target.Pawn && DamageTraceEnabled();
    const float Initial = Effect.Target.Before;
    if (Trace) TraceDamage("start-vitals", DamageBatch.Shooter, Pawn, Initial, Initial);
    const auto Result = Native<decltype(&ApplySpecWithDamageSample)>(ApplySpecRVA)(System, Spec, Key);
    Effect.Finish(PendingDamage, DamageBatch);
    if (Trace) {
        const auto End = FTarget::Capture(Pawn);
        TraceDamage("end-vitals", DamageBatch.Shooter, Pawn, Initial, End.Pawn ? End.Before : -1.f);
    }
    return Result;
}

bool ProcessCueWithDamageSample(void* Manager, void* Cue) {
    using namespace FortMacDamageNumbers;
    if (ActiveEffect && ActiveEffect->Target.Pawn) {
        static const FDamageNames Names{Name(u"Damage"), Name(u"GameplayCue.Damage"),
            Name(u"GameplayCue.Damage.Shielded"), Name(u"GameplayCue.Damage.Physical")};
        auto* Value = DamageTraceEnabled() && Field<void*>(Cue, CueSystem) == ActiveEffect->System
            ? DamageMagnitude(Cue, Names) : nullptr;
        const float Raw = Value ? *Value : 0.f;
        const auto Sample = ActiveEffect->Target;
        ActiveEffect->OnCue(Cue, Names, PendingDamage, &DamageBatch);
        if (Value) {
            TraceDamage("cue-vitals", DamageBatch.Shooter, Sample.Pawn, Sample.Before,
                ActiveEffect->Target.Pawn ? ActiveEffect->Target.Before : -1.f);
            TraceDamage("cue", DamageBatch.Shooter, Sample.Pawn, Raw, *Value);
        }
    }
    return Native<decltype(&ProcessCueWithDamageSample)>(ProcessCueRVA)(Manager, Cue);
}

void FlushCuesWithDamageSamples(void* Manager) {
    using namespace FortMacDamageNumbers;
    // The engine drains the queue even when it decides against batching.
    // Detach its samples so a nested flush cannot reuse or erase them.
    FBatch Current = PendingDamage;
    PendingDamage.Count = 0;
    FScope<FBatch> Scope(FlushingDamage, Current);
    Native<decltype(&FlushCuesWithDamageSamples)>(FlushPendingRVA)(Manager);
}

bool CheckDamageBatch(void* Pawn) {
    using namespace FortMacDamageNumbers;
    const uintptr_t Caller = reinterpret_cast<uintptr_t>(__builtin_return_address(0)) - Base;
    const bool Enabled = Native<bool(*)(void*)>(BatchingRVA)(Pawn);
    FBatch* Batch = Caller == BeginCues || Caller == FlushCues ? FlushingDamage : &DamageBatch;
    if (!Batch) return Enabled;
    const auto Before = Field<float>(Pawn, Magnitude);
    const auto OtherBefore = Field<float>(Pawn, OtherMagnitude);
    if (Batch->Check(Pawn, Caller, Enabled)) {
        static unsigned Logged = 0;
        if (Logged < 8) {
            ++Logged;
            std::fprintf(stderr, "[MacMatch] Player damage cues %.2f -> %.2f, %.2f -> %.2f\n",
                Before, Field<float>(Pawn, Magnitude), OtherBefore, Field<float>(Pawn, OtherMagnitude));
        }
    }
    if (DamageTraceEnabled() && Enabled && (Caller == FlushRPC || Caller == FlushCues) &&
        Field<uint8_t>(Pawn, Pending)) {
        TraceDamage(Caller == FlushRPC ? "rpc-1" : "queue-1", Pawn, Field<void*>(Pawn, HitActor),
            Before, Field<float>(Pawn, Magnitude));
        TraceDamage(Caller == FlushRPC ? "rpc-2" : "queue-2", Pawn, Field<void*>(Pawn, OtherHitActor),
            OtherBefore, Field<float>(Pawn, OtherMagnitude));
    }
    // NetMulticast_Athena_BatchedDamageCues is unreliable: it waits for the
    // pawn's next replication and only net.MaxRPCPerNetUpdate (2) calls fit in
    // one. Shots between two replications arrived together (the shooter's
    // game adds them into one number) or were dropped. Replicate the pawn on
    // the next frame so every flush leaves on its own.
    if (Enabled && (Caller == FlushRPC || Caller == FlushCues) && Field<uint8_t>(Pawn, Pending) &&
        Field<uint8_t>(Pawn, Role) == Authority) {
        auto** Table = *reinterpret_cast<void***>(Pawn);
        reinterpret_cast<void(*)(void*)>(Table[0x5f0 / 8])(Pawn); // AActor::ForceNetUpdate (exec 0x70e5160)
        static unsigned Forced = 0;
        if (++Forced <= 3 || Forced % 1000 == 0)
            std::fprintf(stderr, "[MacMatch] Damage numbers sent on the next frame (%u)\n", Forced);
    }
    return Enabled;
}

void InstallDamageNumbers() {
    using namespace FortMacDamageNumbers;
    auto** Manager = reinterpret_cast<void**>(Base + CueManagerTable);
    if (Manager[ProcessCueSlot] != reinterpret_cast<void*>(Base + ProcessCueRVA) ||
        Manager[FlushPendingSlot] != reinterpret_cast<void*>(Base + FlushPendingRVA)) {
        std::fprintf(stderr, "[MacMatch] Gameplay cue table does not match\n"); return;
    }
    constexpr uint8_t Check[] = {0xff, 0x90, 0x10, 0x14, 0, 0, 0x84, 0xc0};
    for (auto Caller : {BeginRPC, FlushRPC, UnwindRPC, BeginCues, FlushCues})
        if (std::memcmp(reinterpret_cast<const void*>(Base + Caller - 6), Check, sizeof(Check))) {
            std::fprintf(stderr, "[MacMatch] Damage batching calls do not match\n"); return;
        }
    for (auto Table : PlayerTables)
        if (reinterpret_cast<void**>(Base + Table)[BatchingSlot] != reinterpret_cast<void*>(Base + BatchingRVA)) {
            std::fprintf(stderr, "[MacMatch] Damage batching table does not match\n"); return;
        }
    for (auto Table : AbilityTables)
        if (reinterpret_cast<void**>(Base + Table)[ApplySpecSlot] != reinterpret_cast<void*>(Base + ApplySpecRVA)) {
            std::fprintf(stderr, "[MacMatch] Gameplay effect table does not match\n"); return;
        }
    for (auto Table : AbilityTables)
        reinterpret_cast<void**>(Base + Table)[ApplySpecSlot] = reinterpret_cast<void*>(&ApplySpecWithDamageSample);
    for (auto Table : PlayerTables)
        reinterpret_cast<void**>(Base + Table)[BatchingSlot] = reinterpret_cast<void*>(&CheckDamageBatch);
    Manager[ProcessCueSlot] = reinterpret_cast<void*>(&ProcessCueWithDamageSample);
    Manager[FlushPendingSlot] = reinterpret_cast<void*>(&FlushCuesWithDamageSamples);
    std::fprintf(stderr, "[MacMatch] Server damage numbers use player health and shield loss\n");
}

// The local controller's latent team update, as the game state's tick now calls it
// on every Mac: clients keep the shipped body, the host only draws its teammates
// (see MacTeamMap.h).
void UpdateLatentTeamData(void* Controller) {
    FlushPreferredItemSlots(Controller);
    using namespace FortMacTeamMap;
    if (!Controller || Field<uint8_t>(Controller, ControllerRoleOffset) != RoleAuthority) {
        Native<void(*)(void*)>(UpdateLatentTeamDataRVA)(Controller);
        return;
    }
    void* State = Field<void*>(Controller, ControllerPlayerStateOffset);
    void* Team = State ? Field<void*>(State, PlayerTeamPrivateOffset) : nullptr;
    if (!Team) return;
    RefreshDrawnLocations(Team,
        [](uint8_t* Member) { return Native<void*(*)(void*)>(MemberPawnRVA)(Member); },
        [](void* Pawn) { return Native<FVector3(*)(void*)>(GetActorLocationRVA)(Pawn); },
        [](void* Pawn) { return Virtual<float(*)(void*)>(Pawn, PawnYawSlot)(Pawn); });
}

void InstallTeamMapLocations() {
    using namespace FortMacTeamMap;
    // cmpb $2, 0xf0(%r12) (the game state's Role); ja past the update.
    constexpr uint8_t Gate[] = {0x41, 0x80, 0xbc, 0x24, 0xf0, 0, 0, 0, 0x02, 0x0f, 0x87, 0x93, 0, 0, 0};
    constexpr uint8_t Update[] = {0x55, 0x48, 0x89, 0xe5, 0x53, 0x50, 0x48, 0x8b, 0x9f, 0x28, 0x02, 0, 0};
    auto* Branch = reinterpret_cast<uint8_t*>(Base + GameStateTickGateRVA);
    auto** Table = reinterpret_cast<void**>(Base + AthenaControllerVTableRVA);
    if (std::memcmp(Branch - 9, Gate, sizeof(Gate)) ||
        std::memcmp(reinterpret_cast<const void*>(Base + UpdateLatentTeamDataRVA), Update, sizeof(Update)) ||
        Table[UpdateLatentTeamDataSlot] != reinterpret_cast<void*>(Base + UpdateLatentTeamDataRVA)) {
        std::fprintf(stderr, "[MacMatch] Teammate map location bytes do not match\n"); return;
    }
    Table[UpdateLatentTeamDataSlot] = reinterpret_cast<void*>(&UpdateLatentTeamData);
    constexpr uint8_t Nop6[] = {0x66, 0x0f, 0x1f, 0x44, 0x00, 0x00};
    if (!WriteCode(Branch, Nop6, sizeof(Nop6))) {
        Table[UpdateLatentTeamDataSlot] = reinterpret_cast<void*>(Base + UpdateLatentTeamDataRVA);
        std::fprintf(stderr, "[MacMatch] Cannot draw teammates on the host's maps\n"); return;
    }
    bPreferredSlotPumpInstalled = true;
    std::fprintf(stderr, "[MacMatch] Teammates drawn on the host's minimap and map\n");
}

// ABuildingFoundation's dynamic setters are empty server stubs. The flood
// Blueprint (Apollo_WaterSetup_Foundations LoadFoundation/MoveAndLoadFoundation)
// calls them to place and enable this water level's POIs, so Pleasant Park,
// Sweaty Sands, the Fortilla and the rigs stayed disabled. Store the replicated
// state as the server does, then apply it to the listen world with the client
// OnRep_DynamicFoundationRepData, which moves the foundation and streams its level.
constexpr uintptr_t FoundationRepDataOnRepRVA = 0x2c756a0;

void SetDynamicFoundationEnabled(void* Foundation, bool bEnabled) {
    if (!Foundation) return;
    FortMacFoundation::ApplyEnabled(Foundation, bEnabled);
    Native<void(*)(void*)>(FoundationRepDataOnRepRVA)(Foundation);
}

void SetDynamicFoundationTransform(void* Foundation, const FortMacFoundation::FTransformData* Transform) {
    if (!Foundation || !Transform) return;
    FortMacFoundation::ApplyTransform(Foundation, *Transform);
    Native<void(*)(void*)>(FoundationRepDataOnRepRVA)(Foundation);
}

void InstallDynamicFoundations() {
    constexpr uint8_t Expected[] = {0x55, 0x48, 0x89, 0xe5, 0x5d, 0xc3,
        0x66, 0x2e, 0x0f, 0x1f, 0x84, 0, 0, 0, 0, 0};
    const struct { uintptr_t RVA; uintptr_t Target; } Routes[] = {
        {0x2c75120, reinterpret_cast<uintptr_t>(&SetDynamicFoundationEnabled)},
        {0x2c75640, reinterpret_cast<uintptr_t>(&SetDynamicFoundationTransform)}};
    for (const auto& Route : Routes)
        if (std::memcmp(reinterpret_cast<uint8_t*>(Base + Route.RVA), Expected, sizeof(Expected))) {
            std::fprintf(stderr, "[MacMatch] Dynamic foundation bytes do not match\n"); return;
        }
    for (const auto& Route : Routes) {
        uint8_t Jump[16] = {0xff, 0x25, 0, 0, 0, 0};
        std::memcpy(Jump + 6, &Route.Target, sizeof(Route.Target)); Jump[14] = Jump[15] = 0x90;
        if (!WriteCode(reinterpret_cast<uint8_t*>(Base + Route.RVA), Jump, sizeof(Jump))) {
            std::fprintf(stderr, "[MacMatch] Cannot restore dynamic foundations\n"); return;
        }
    }
    std::fprintf(stderr, "[MacMatch] Dynamic foundation state restored for the flood POIs\n");
}

void InstallLobbyQuickChallenges() {
    // AthenaMissionInfoPanel::HandleCycleMissionClicked already resets the entries
    // and checks the quest manager. Always use its Quick Challenges renderer.
    constexpr uintptr_t CycleChoiceRVA = 0x7bef924;
    constexpr uint8_t Expected[] = {
        0x41, 0x80, 0xbc, 0x24, 0x81, 0x02, 0x00, 0x00, 0x00, // cmpb $0, ShowingQuickChallenges
        0x74, 0x25,                                           // jump to suggested missions
        0x4c, 0x89, 0xe7, 0xe8, 0xf9, 0x07, 0x00, 0x00,       // render Quick Challenges
        0x41, 0xc6, 0x84, 0x24, 0x81, 0x02, 0x00, 0x00, 0x00, // clear ShowingQuickChallenges
        0x84, 0xc0, 0x74, 0x10,                               // fall back to suggested missions on failure
    };
    constexpr uint8_t QuickChallenges[] = {
        0x41, 0xc6, 0x84, 0x24, 0x81, 0x02, 0x00, 0x00, 0x01, // set ShowingQuickChallenges
        0x66, 0x90,
        0x4c, 0x89, 0xe7, 0xe8, 0xf9, 0x07, 0x00, 0x00,
        0x66, 0x0f, 0x1f, 0x84, 0x00, 0x00, 0x00, 0x00, 0x00, // preserve the quick-challenge state
        0x84, 0xc0, 0x74, 0xa8,                               // hide the panel if its data is unavailable
    };
    static_assert(sizeof(Expected) == sizeof(QuickChallenges));
    auto* Entry = reinterpret_cast<uint8_t*>(Base + CycleChoiceRVA);
    if (std::memcmp(Entry, Expected, sizeof(Expected)) || !WriteCode(Entry, QuickChallenges, sizeof(QuickChallenges)))
        std::fprintf(stderr, "[MacMatch] Cannot reuse the lobby's Quick Challenges page\n");
}

// This build's optional damage overlay duplicates the structure mesh with
// /Game/Packages/jl_tests/Translucent_hitEffects (a modulate material). On Mac
// it draws a black shell from the first hit. The regular building materials
// already show damage; skip only creation of this extra cosmetic component.
void InstallBuildingDamageOverlayFix() {
    constexpr uint8_t Expected[] = {0x55, 0x48, 0x89, 0xe5, 0x41, 0x57, 0x41, 0x56,
        0x41, 0x54, 0x53, 0x48, 0x83, 0xbf, 0x08, 0x09};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + 0x2ce9d00);
    if (std::memcmp(Entry, Expected, sizeof(Expected))) {
        std::fprintf(stderr, "[MacMatch] Building damage overlay bytes do not match\n"); return;
    }
    constexpr uint8_t Return[] = {0xc3};
    if (!WriteCode(Entry, Return, sizeof(Return))) {
        std::fprintf(stderr, "[MacMatch] Cannot suppress broken building damage overlay\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Broken building damage overlay suppressed\n");
}

// A hit wobbles the structure and its neighbours for about two seconds. The
// damage tick (0x2ce71f0, vtable slot 412) samples an amplitude curve into
// +0x87c, then gives every animating mesh ImpulseDir * amplitude as custom
// primitive data 23-25, the materials' world position offset. The hit start
// (slot 401) reuses +0x87c. With r.MaterialQualityLevel 0 (Low), the shipped
// Mac shaders render that offset as black, dithered surfaces; Medium and High
// render it correctly. FortMacHitWobbleStore replaces the tick's store.
constexpr uintptr_t MaterialQualityLevelRVA = 0x6b871b0; // engine getter, clamped to 0..2

void InstallHitWobbleFix() {
    constexpr uint8_t Store[] = {0xf3, 0x0f, 0x10, 0x45, 0xb0,           // movss -0x50(%rbp), %xmm0
        0xf3, 0x41, 0x0f, 0x11, 0x84, 0x24, 0x7c, 0x08, 0x00, 0x00};       // movss %xmm0, 0x87c(%r12)
    constexpr uint8_t Getter[] = {0x55, 0x48, 0x89, 0xe5, 0x53, 0x50, 0x8a, 0x05, 0x64, 0x74, 0x6e, 0x05};
    auto* Site = reinterpret_cast<uint8_t*>(Base + 0x2ce7338);
    if (std::memcmp(Site, Store, sizeof(Store)) ||
        std::memcmp(reinterpret_cast<const void*>(Base + MaterialQualityLevelRVA), Getter, sizeof(Getter))) {
        std::fprintf(stderr, "[MacMatch] Building hit wobble bytes do not match\n"); return;
    }
    // movabs $FortMacHitWobbleStore, %rax; call *%rax; nopl (%rax). %rax and the
    // caller-saved registers are dead here, and %rsp is 16-byte aligned.
    uint8_t Call[sizeof(Store)] = {0x48, 0xb8};
    const auto Target = reinterpret_cast<uintptr_t>(&FortMacHitWobbleStore);
    std::memcpy(Call + 2, &Target, sizeof(Target));
    Call[10] = 0xff; Call[11] = 0xd0; Call[12] = 0x0f; Call[13] = 0x1f; Call[14] = 0x00;
    if (!WriteCode(Site, Call, sizeof(Call))) {
        std::fprintf(stderr, "[MacMatch] Cannot fix the building hit wobble\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Building hit wobble kept flat at Low material quality\n");
}

// Slate map construction can run before GetUIMapManager has a playlist.
// Its inner SMapZoomPan (+0x448) then stays null. The shipped Tick consumes the
// controller's zoom change and reads null+0x3a0 (the reported M-menu crash).
// Keep the base tick and native map construction, retrying until the child exists.
void TickLocalMap(void* Widget, const void* Geometry, double Time, float DeltaTime) {
    Native<void(*)(void*, const void*, double, float)>(0x4ff4a00)(Widget, Geometry, Time, DeltaTime);
    // Controller (weak pointer at +0x398) -> GetWorld (slot 43) -> map manager (0x3235640)
    // -> its map size (0x3234270); the setter (0x875fe30) rebuilds the map with it.
    const bool Sized = FortMacMap::EnsureMapSize(Widget,
        [](void* Object) {
            void* Controller = Native<void*(*)(void*)>(0x3d8bd10)(reinterpret_cast<uint8_t*>(Object) + 0x398);
            void* World = Controller ? Virtual<void*(*)(void*)>(Controller, 43)(Controller) : nullptr;
            void* Manager = World ? Native<void*(*)(void*)>(0x3235640)(World) : nullptr;
            return Manager ? Native<int32_t(*)(void*)>(0x3234270)(Manager) : 0;
        },
        [](void* Object, int32_t Size) { Native<bool(*)(void*, int32_t)>(0x875fe30)(Object, Size); });
    if (Sized) std::fprintf(stderr, "[MacMatch] Local map sized to %d\n", Field<int32_t>(Widget, 0x428));
    const bool WasMissing = !Field<void*>(Widget, 0x448);
    FortMacMap::RefreshWidget(Widget,
        [](void* Object) { Native<void(*)(void*)>(0x875cdb0)(Object); },
        [](void* Object) {
            void* Controller = Native<void*(*)(void*)>(0x3d8bd10)(reinterpret_cast<uint8_t*>(Object) + 0x398);
            return Controller ? Field<float>(Controller, 0x2130) : 1.0f;
        },
        [](void* Map) { Native<void(*)(void*, int)>(0x4fb1070)(Map, 1); });
    if (WasMissing && Field<void*>(Widget, 0x448))
        std::fprintf(stderr, "[MacMatch] Recovered delayed local map widget\n");
}

void InstallLocalMapTick() {
    constexpr uint8_t Expected[] = {0x55, 0x48, 0x89, 0xe5, 0x53, 0x50, 0x48, 0x89,
        0xfb, 0xe8, 0xb2, 0x4a, 0x89, 0xfc, 0x48, 0x8d};
    constexpr uint8_t Construct[] = {0x55, 0x48, 0x89, 0xe5, 0x41, 0x57, 0x41, 0x56,
        0x41, 0x55, 0x41, 0x54, 0x53, 0x48, 0x81, 0xec};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + 0x875ff40);
    if (std::memcmp(Entry, Expected, sizeof(Expected)) ||
        std::memcmp(reinterpret_cast<const void*>(Base + 0x875cdb0), Construct, sizeof(Construct))) {
        std::fprintf(stderr, "[MacMatch] Local map widget bytes do not match\n"); return;
    }
    uint8_t Jump[16] = {0xff, 0x25, 0, 0, 0, 0};
    const auto Target = reinterpret_cast<uintptr_t>(&TickLocalMap);
    std::memcpy(Jump + 6, &Target, sizeof(Target)); Jump[14] = Jump[15] = 0x90;
    if (!WriteCode(Entry, Jump, sizeof(Jump))) {
        std::fprintf(stderr, "[MacMatch] Cannot enable local map widget recovery\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Local map widget initialization recovery enabled\n");
}

// UAthenaXPBarWidget's construct (0x7bb8d60) binds the HUD level bar to the
// controller's XPComponent (registration, XP events, level up) only when the
// current playlist awards XP and the controller is not ROLE_Authority. The Mac
// host builds the HUD before it sets the playlist, and the listen player's
// controller is the authority: the bar never bound and stayed collapsed. Bind
// it in both cases; it still shows only once the host registers the component,
// which the host does only in playlists that award XP. The other widgets bound to
// the component's XP event (+0x220), whose constructs are 0x7ab7690, 0x7bb9e00
// and 0x7bba4e0, start with the same playlist check and collapse the same way.
void InstallXPBarBinding() {
    const struct { uintptr_t RVA; uint8_t CheckSize; uint8_t Check[8]; uint8_t BranchSize; uint8_t Branch[6]; } Gates[] = {
        // call 0x323bdd0 (playlist awards XP); test al,al; je collapse
        {0x7bb8d85, 7, {0xe8, 0x4d, 0x30, 0x68, 0xfb, 0x84, 0xc0}, 6, {0x0f, 0x84, 0xea, 0, 0, 0}},
        // cmpb $3, 0xf0(%r14); je return
        {0x7bb8dd7, 8, {0x41, 0x80, 0xbe, 0xf0, 0, 0, 0, 0x03}, 6, {0x0f, 0x84, 0xb0, 0, 0, 0}},
        {0x7ab76b5, 7, {0xe8, 0x1d, 0x47, 0x78, 0xfb, 0x84, 0xc0}, 2, {0x74, 0x3d}},
        {0x7bb9e28, 7, {0xe8, 0xaa, 0x1f, 0x68, 0xfb, 0x84, 0xc0}, 2, {0x74, 0x2e}},
        {0x7bba509, 7, {0xe8, 0xc9, 0x18, 0x68, 0xfb, 0x84, 0xc0}, 6, {0x0f, 0x84, 0xd4, 0, 0, 0}},
    };
    for (const auto& Gate : Gates) {
        const auto* Code = reinterpret_cast<const uint8_t*>(Base + Gate.RVA);
        if (std::memcmp(Code - Gate.CheckSize, Gate.Check, Gate.CheckSize) || std::memcmp(Code, Gate.Branch, Gate.BranchSize)) {
            std::fprintf(stderr, "[MacMatch] XP bar binding bytes do not match\n"); return;
        }
    }
    const uint8_t Nop6[] = {0x66, 0x0f, 0x1f, 0x44, 0x00, 0x00}, Nop2[] = {0x66, 0x90};
    for (const auto& Gate : Gates)
        if (!WriteCode(reinterpret_cast<uint8_t*>(Base + Gate.RVA), Gate.BranchSize == 2 ? Nop2 : Nop6, Gate.BranchSize)) {
            std::fprintf(stderr, "[MacMatch] Cannot enable the XP bar\n"); return;
        }
    std::fprintf(stderr, "[MacMatch] XP bar and XP widgets enabled for the listen-server player\n");
}

// UAthenaMarkerComponent refuses map markers from a ROLE_Authority controller: the
// ping (0x2a3d730) and MarkActorOnClient (0x2a3d230) return no marker, so the listen
// player could place none, while a guest could. Removal (0x2a40e20) kept the marker
// actor and widget the same way. Only these branches change; the PlayerId check that
// follows the ping's gate stays. (Hiding markers while aiming, 0x2a3ccc0, is left out.)
void InstallMapMarkers() {
    const struct { uintptr_t RVA; uint8_t CheckSize; uint8_t Check[9]; uint8_t BranchSize; uint8_t Branch[2]; uint8_t Replacement[2]; } Gates[] = {
        // cmpb $3, 0xf0(%r12); je no marker
        {0x2a3d895, 9, {0x41, 0x80, 0xbc, 0x24, 0xf0, 0, 0, 0, 0x03}, 2, {0x74, 0x9f}, {0x66, 0x90}},
        // cmpb $3, 0xf0(%rbx); jne go on (else no marker)
        {0x2a3d28e, 7, {0x80, 0xbb, 0xf0, 0, 0, 0, 0x03}, 2, {0x75, 0x0b}, {0xeb, 0x0b}},
        // cmpb $3, 0xf0(%r15); je return (marker actor and widget kept)
        {0x2a40ea2, 8, {0x41, 0x80, 0xbf, 0xf0, 0, 0, 0, 0x03}, 2, {0x74, 0x66}, {0x66, 0x90}},
    };
    for (const auto& Gate : Gates) {
        const auto* Code = reinterpret_cast<const uint8_t*>(Base + Gate.RVA);
        if (std::memcmp(Code - Gate.CheckSize, Gate.Check, Gate.CheckSize) || std::memcmp(Code, Gate.Branch, Gate.BranchSize)) {
            std::fprintf(stderr, "[MacMatch] Map marker bytes do not match\n"); return;
        }
    }
    for (const auto& Gate : Gates)
        if (!WriteCode(reinterpret_cast<uint8_t*>(Base + Gate.RVA), Gate.Replacement, Gate.BranchSize)) {
            std::fprintf(stderr, "[MacMatch] Cannot enable map markers\n"); return;
        }
    std::fprintf(stderr, "[MacMatch] Map markers enabled for the listen-server player\n");
}

// UWorld::GetNetMode is compiled to report NM_Client whenever a driver exists.
// Abilities, projectiles and lock scanners use IsServer(Self) before applying
// their gameplay effects. Restore that check using the driver's retained IsServer.
// Map startup must retain the client streaming path: the server map-loading
// implementation is stripped in this executable, so changing World::GetNetMode
// globally prevents Apollo from finishing its load.
bool IsGameplayObject(void* Object) {
    if (!Object) return false;
    static const uint64_t Names[] = {Name(u"GameplayAbility"), Name(u"FortPawn"), Name(u"FortWeapon"),
        Name(u"FortProjectileBase"), Name(u"BuildingGameplayActor"), Name(u"BuildingContainer"),
        Name(u"FortAthenaSupplyDrop"), Name(u"B_HidingProp_PhantomBooth_C"), Name(u"Athena_FactionSelection_AlterEgo_C"),
        Name(u"FortHoagieVehicle"), Name(u"Apollo_GasPump_Valet_C")};
    for (void* Class = Field<void*>(Object, 0x10); Class; Class = Field<void*>(Class, 0x40)) {
        for (const auto ClassName : Names) if (Field<uint64_t>(Class, 0x18) == ClassName) return true;
    }
    return false;
}

bool IsGameplayServer(void* ContextObject) {
    void* Engine = *reinterpret_cast<void**>(Base + 0xc44b780);
    void* World = Engine ? Native<void*(*)(void*, void*, int)>(0x7043400)(Engine, ContextObject, 1) : nullptr;
    if (!World) return false;
    if (IsGameplayObject(ContextObject)) {
        if (void* Driver = Field<void*>(World, 0x38))
            return Virtual<bool(*)(void*)>(Driver, 111)(Driver);
    }
    return Native<int(*)(void*)>(0x70d0130)(World) != 3;
}

void InstallGameplayServerCheck() {
    constexpr uint8_t Expected[] = {0x55, 0x48, 0x89, 0xe5, 0x48, 0x89, 0xfe, 0x48,
        0x8d, 0x05, 0xd2, 0xe9, 0x8c, 0x05, 0x48, 0x8b};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + 0x6b7cda0);
    if (std::memcmp(Entry, Expected, sizeof(Expected))) {
        std::fprintf(stderr, "[MacMatch] Gameplay server check bytes do not match\n"); return;
    }
    uint8_t Jump[16] = {0xff, 0x25, 0, 0, 0, 0};
    const auto Target = reinterpret_cast<uintptr_t>(&IsGameplayServer);
    std::memcpy(Jump + 6, &Target, sizeof(Target)); Jump[14] = Jump[15] = 0x90;
    if (!WriteCode(Entry, Jump, sizeof(Jump))) {
        std::fprintf(stderr, "[MacMatch] Cannot restore gameplay server check\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Blueprint server checks restored for gameplay objects\n");
}

bool HasClassNamed(void* Object, uint64_t ClassName) {
    for (void* Class = Object ? Field<void*>(Object, 0x10) : nullptr; Class; Class = Field<void*>(Class, 0x40))
        if (Field<uint64_t>(Class, 0x18) == ClassName) return true;
    return false;
}

// UActorComponent::K2_DestroyComponent. The gas pump's Blueprint destroys its
// hose (a CableComponent) on the authority at BeginPlay, as a dedicated server
// never draws it; the listen host lost the hose its own player should see
// between the pump and the nozzle. Every other component is destroyed as
// before: by its owner, by itself, or when it has no owner.
void DestroyComponentFromBlueprint(void* Component, void* Object) {
    void* Owner = Field<void*>(Component, 0xa0);
    static const uint64_t Cable = Name(u"CableComponent"), Pump = Name(u"Apollo_GasPump_Valet_C");
    if (Owner && HasClassNamed(Component, Cable) && HasClassNamed(Owner, Pump)) return;
    if ((Field<uint8_t>(Component, 0x89) & 0x40) || Object == Component || !Owner || Owner == Object)
        Virtual<void(*)(void*, bool)>(Component, 121)(Component, false);
}

void InstallPumpCableKeep() {
    constexpr uint8_t Expected[] = {0x55, 0x48, 0x89, 0xe5, 0x41, 0x57, 0x41, 0x56,
        0x53, 0x48, 0x83, 0xec, 0x28, 0x48, 0x89, 0xf8};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + 0x6897fe0);
    if (std::memcmp(Entry, Expected, sizeof(Expected))) {
        std::fprintf(stderr, "[MacMatch] Component destroy bytes do not match\n"); return;
    }
    uint8_t Jump[16] = {0xff, 0x25, 0, 0, 0, 0};
    const auto Target = reinterpret_cast<uintptr_t>(&DestroyComponentFromBlueprint);
    std::memcpy(Jump + 6, &Target, sizeof(Target)); Jump[14] = Jump[15] = 0x90;
    if (!WriteCode(Entry, Jump, sizeof(Jump))) {
        std::fprintf(stderr, "[MacMatch] Cannot keep the gas pump hose\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Gas pump hoses kept on the host\n");
}

// UFortHeroType's attribute initialization key (&Hero->AttributeInitKey). Heroes
// of outfits ported before 2026-12-07 (Yeat, Iconic Kim Kardashian) lack it and
// the level data of native heroes: player registration then applies no
// attribute value, walking speed included, and the player cannot move. The
// client registers its locker hero when the match map loads, before the host
// sets the match hero, so a hero without a key takes, where every reader asks
// for the key, the key and level fields of the default native hero (tested
// live: the key alone, or with tier and level caps only, still left speed 0).
void* HeroAttributeInitKey(void* Hero) {
    auto* Key = reinterpret_cast<uint64_t*>(reinterpret_cast<uintptr_t>(Hero) + 0x5f0);
    if (Key[0]) return Key;
    // Only found, never loaded: registration runs during map travel, where loading
    // is fatal. The engine tick loads and roots it in the front end
    // (MacSaturnBanners.cpp TickHeroPreload). Looked up each time: once per ported hero.
    void* NativeHero = Native<void*(*)(void*, void*, const char16_t*, bool)>(0x4eb5480)(
        nullptr, reinterpret_cast<void*>(-1), u"/Game/Athena/Heroes/HID_001_Athena_Commando_F.HID_001_Athena_Commando_F", false);
    const auto* Source = reinterpret_cast<const uint8_t*>(NativeHero);
    if (!Source || NativeHero == Hero || !reinterpret_cast<const uint64_t*>(Source + 0x5f0)[0]) {
        static const uint64_t Category = Name(u"AthenaHero"), SubCategory = Name(u"Defaults");
        if (Category && SubCategory) { Key[0] = Category; Key[1] = SubCategory; }
        return Key;
    }
    auto* Target = reinterpret_cast<uint8_t*>(Hero);
    // Tier and MaxTier, RatingLookup, LevelToXp and LevelToSacrificeXp handles,
    // MinLevel and MaxLevel, the key, then LegacyStatHandle.
    constexpr struct { uint32_t Offset, Size; } Fields[] = {
        {0x54, 2}, {0x200, 16}, {0x310, 32}, {0x370, 8}, {0x5f0, 16}, {0x600, 16}};
    for (const auto& Field : Fields) std::memcpy(Target + Field.Offset, Source + Field.Offset, Field.Size);
    return Key;
}

void InstallHeroAttributeKeys() {
    constexpr uint8_t Expected[] = {0x55, 0x48, 0x89, 0xe5, 0x48, 0x8d, 0x87, 0xf0,
        0x05, 0x00, 0x00, 0x5d, 0xc3, 0x0f, 0x1f, 0x00};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + 0x3c3c790);
    if (std::memcmp(Entry, Expected, sizeof(Expected))) {
        std::fprintf(stderr, "[MacMatch] Hero attribute key bytes do not match\n"); return;
    }
    uint8_t Jump[16] = {0xff, 0x25, 0, 0, 0, 0};
    const auto Target = reinterpret_cast<uintptr_t>(&HeroAttributeInitKey);
    std::memcpy(Jump + 6, &Target, sizeof(Target)); Jump[14] = Jump[15] = 0x90;
    if (!WriteCode(Entry, Jump, sizeof(Jump))) {
        std::fprintf(stderr, "[MacMatch] Cannot fill ported heroes' attribute keys\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Ported heroes get Athena attribute keys\n");
}

// FortKismetLibrary::K2_RemoveItemFromPlayer ends in this by-definition removal,
// an empty server body returning 0. Native callers run it long before the host
// attaches, so a later patch would miss Rosetta's translation. Route it now
// through a data pointer the host can hook; alone, it still returns 0.
void InstallRemoveItemByDefinition() {
    const uint8_t Original[] = {0x55,0x48,0x89,0xe5,0x31,0xc0,0x5d,0xc3,0x0f,0x1f,0x84,0,0,0,0,0};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + 0x39e9bf0);
    if (std::memcmp(Entry, Original, sizeof(Original))) {
        std::fprintf(stderr, "[MacMatch] Item removal by definition bytes do not match\n"); return;
    }
    uint8_t Jump[16] = {0xff, 0x25, 0, 0, 0, 0};
    const auto Target = reinterpret_cast<uintptr_t>(&FortMacRemoveItemByDefinitionThunk);
    std::memcpy(Jump + 6, &Target, sizeof(Target)); Jump[14] = Jump[15] = 0x90;
    if (!WriteCode(Entry, Jump, sizeof(Jump))) {
        std::fprintf(stderr, "[MacMatch] Cannot route item removal by definition\n"); return;
    }
    std::fprintf(stderr, "[MacMatch] Item removal by definition routed for the host\n");
}

// FortGameSession's beacon-backed reservation lookup and ticket check. A SaturnFN
// host answers both from its coordinator roster, but its code arena lies beyond
// rel32 reach of the image under Rosetta, so it cannot detour them itself. Route
// each entry now through a data pointer the host can hook; alone, the pointer
// runs a copy of the original prologue (no RIP-relative operand) and resumes.
void InstallSessionAdmission() {
    static constexpr uint8_t Reservation[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x53,0x50,0x49,0x89,0xf6,0x49,0x89,0xff};
    static constexpr uint8_t Auth[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,0x48,0x81,0xec,0xb8,0x01,0,0};
    const struct { uintptr_t RVA; const uint8_t* Prologue; size_t Size; void (*Thunk)(); void** Resume; } Routes[] = {
        {0x35bd5f0, Reservation, sizeof(Reservation), &FortMacSessionReservationThunk, &FortMacSessionReservationResume},
        {0x35bdb40, Auth, sizeof(Auth), &FortMacSessionAuthThunk, &FortMacSessionAuthResume}};
    for (const auto& Route : Routes)
        if (std::memcmp(reinterpret_cast<uint8_t*>(Base + Route.RVA), Route.Prologue, Route.Size)) {
            std::fprintf(stderr, "[MacMatch] Session admission bytes do not match\n"); return;
        }
    for (const auto& Route : Routes) {
        *Route.Resume = reinterpret_cast<void*>(Base + Route.RVA + Route.Size);
        uint8_t Jump[sizeof(Auth)];
        std::memset(Jump, 0x90, sizeof(Jump));
        Jump[0] = 0xff; Jump[1] = 0x25; std::memset(Jump + 2, 0, 4);
        const auto Target = reinterpret_cast<uintptr_t>(Route.Thunk);
        std::memcpy(Jump + 6, &Target, sizeof(Target));
        if (!WriteCode(reinterpret_cast<uint8_t*>(Base + Route.RVA), Jump, Route.Size)) {
            std::fprintf(stderr, "[MacMatch] Cannot route session admission\n"); return;
        }
    }
    std::fprintf(stderr, "[MacMatch] Session admission routed for the host\n");
}

// The ranked event of the match, which the Arena HUD and points need. The game
// instance's events service keeps an active event (EventId, EventWindowId,
// EventGroupId FStrings at +0x200/+0x210/+0x220), set only by the
// ClientNotifyMatchEntered RPC and never cleared by this listen flow. AthenaHUD
// reads it once, when its playlist is known (0x7addd30): with an event whose
// windows carry a division it adds ArenaTournamentUIExtensions (ArenaScoringHUD).
// A guest's HUD reaches that point before the host's RPC arrives, and a later
// normal match would still see the last ranked event. So the HUD's own playlist
// decides, just before that read; the host's RPC keeps its window when it agrees.
struct FGameString { const char16_t* Data; int32_t Num, Max; };
template<size_t N> constexpr FGameString GameString(const char16_t (&Text)[N]) { return {Text, int32_t(N), int32_t(N)}; }
struct FRankedEvent { const char16_t* Playlist; FGameString EventId, WindowId, GroupId; };
// Tools/Lobby/arena.js and lategame.js (also FortArena::CompetitiveEventFor on the host).
const FRankedEvent RankedEvents[] = {
    {u"Playlist_ShowdownAlt_Solo", GameString(u"epicgames_Arena_S13_Solo"), GameString(u"Arena_S13_Division1_Solo"), GameString(u"Arena_S13")},
    {u"Playlist_Showdown_Solo", GameString(u"saturnfn_LateGame_S13_Solo"), GameString(u"LateGame_S13_Solo_Division1"), GameString(u"LateGame_S13_Solo")},
    {u"Playlist_Showdown_Duos", GameString(u"saturnfn_LateGame_S13_Duo"), GameString(u"LateGame_S13_Duo_Division1"), GameString(u"LateGame_S13_Duo")},
};
constexpr uintptr_t HUDExtensionsSetupRVA = 0x7addd30, AthenaHUDVTableRVA = 0xb9fa478, HUDDestructRVA = 0x7adc1b0;
constexpr unsigned HUDDestructSlot = 104, GetWorldSlot = 43;
constexpr uintptr_t GameInstanceClassRVA = 0x43eac00, GameStateClassRVA = 0x443f890;
constexpr uintptr_t EventsServiceRVA = 0x3174890, SetActiveEventRVA = 0x38617d0, CurrentPlaylistRVA = 0x28c1c30;
constexpr uintptr_t WorldGameStateOffset = 0x130, WorldGameInstanceOffset = 0x190, ActiveEventOffset = 0x200;

// UObject::IsA as the game inlines it: the class's depth (+0x38) indexes the
// object's class base chain (+0x30), whose entries point at each class's +0x30.
bool IsA(void* Object, uintptr_t StaticClassRVA) {
    if (!Object) return false;
    auto* Class = Native<uint8_t*(*)()>(StaticClassRVA)();
    auto* ObjectClass = Field<uint8_t*>(Object, 0x10);
    const int32_t Depth = Class ? Field<int32_t>(Class, 0x38) : -1;
    return ObjectClass && Depth >= 0 && Depth <= Field<int32_t>(ObjectClass, 0x38) && Field<uint8_t**>(ObjectClass, 0x30)[Depth] == Class + 0x30;
}

void* CurrentAthenaPlaylist(void* World) {
    void* GameState = World ? Field<void*>(World, WorldGameStateOffset) : nullptr;
    return IsA(GameState, GameStateClassRVA) ? Native<void*(*)(void*)>(CurrentPlaylistRVA)(GameState) : nullptr;
}

bool IsLateGamePlaylist(void* Playlist) {
    if (!Playlist) return false;
    static const uint64_t Solo = Name(u"Playlist_Showdown_Solo");
    static const uint64_t Duos = Name(u"Playlist_Showdown_Duos");
    const auto PlaylistName = Field<uint64_t>(Playlist, 0x18);
    return PlaylistName == Solo || PlaylistName == Duos;
}

// Map discovery initialization uses this query to seed the host's fast array and
// to decide which regions and labels to mask on each client. LateGame treats all
// regions as already discovered for this match, without saving account progress.
bool MapLocationDiscovered(void* Location, void* Controller) {
    void* World = Controller ? Virtual<void*(*)(void*)>(Controller, GetWorldSlot)(Controller) : nullptr;
    return IsLateGamePlaylist(CurrentAthenaPlaylist(World)) || FortMacMapLocationDiscoveredOriginal(Location, Controller);
}

void InstallLateGameMapDiscovery() {
    constexpr uintptr_t MapLocationDiscoveredRVA = 0x29d6ad0;
    // End before the native null-controller branch. Its flags come from the
    // displaced testq, replayed by FortMacMapLocationDiscoveredOriginal.
    constexpr uint8_t Prologue[] = {0x55, 0x48, 0x89, 0xe5, 0x41, 0x57, 0x41, 0x56, 0x53, 0x50, 0x48, 0x85, 0xf6};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + MapLocationDiscoveredRVA);
    if (std::memcmp(Entry, Prologue, sizeof(Prologue))) {
        std::fprintf(stderr, "[MacMatch] Map discovery bytes do not match\n"); return;
    }
    FortMacMapLocationDiscoveredResume = Entry + sizeof(Prologue);
    // movabs $MapLocationDiscovered, %rax; jmp *%rax; nop
    uint8_t Jump[sizeof(Prologue)] = {0x48, 0xb8};
    const auto Target = reinterpret_cast<uintptr_t>(&MapLocationDiscovered);
    std::memcpy(Jump + 2, &Target, sizeof(Target));
    Jump[10] = 0xff; Jump[11] = 0xe0; Jump[12] = 0x90;
    if (!WriteCode(Entry, Jump, sizeof(Jump)))
        std::fprintf(stderr, "[MacMatch] Cannot enable full map discovery for LateGame\n");
}

void* EventsServiceOf(void* World) {
    void* GameInstance = World ? Field<void*>(World, WorldGameInstanceOffset) : nullptr;
    return IsA(GameInstance, GameInstanceClassRVA) ? Native<void*(*)(void*)>(EventsServiceRVA)(GameInstance) : nullptr;
}

bool SameGameString(const FGameString& Left, const FGameString& Right) {
    const int32_t Length = Left.Num > 0 ? Left.Num : 0;
    return Length == (Right.Num > 0 ? Right.Num : 0) && (!Length || !std::memcmp(Left.Data, Right.Data, size_t(Length) * sizeof(char16_t)));
}

void SetActiveEvent(void* Service, const FGameString& EventId, const FGameString& WindowId, const FGameString& GroupId) {
    Native<void(*)(void*, const FGameString*, const FGameString*, const FGameString*)>(SetActiveEventRVA)(Service, &EventId, &WindowId, &GroupId);
}

void SyncRankedEvent(void* HUD) {
    void* World = Virtual<void*(*)(void*)>(HUD, GetWorldSlot)(HUD);
    void* Service = EventsServiceOf(World);
    void* Playlist = CurrentAthenaPlaylist(World);
    if (!Service || !Playlist) return;
    const FRankedEvent* Expected = nullptr;
    for (const auto& Event : RankedEvents) if (Field<uint64_t>(Playlist, 0x18) == Name(Event.Playlist)) Expected = &Event;
    const auto& Active = Field<FGameString>(Service, ActiveEventOffset);
    if (!Expected) {
        if (Active.Num > 1) {
            SetActiveEvent(Service, {}, {}, {});
            std::fprintf(stderr, "[MacMatch] Ranked event cleared for an unranked playlist\n");
        }
        return;
    }
    if (SameGameString(Active, Expected->EventId)) return;
    SetActiveEvent(Service, Expected->EventId, Expected->WindowId, Expected->GroupId);
    std::fprintf(stderr, "[MacMatch] Ranked event set from the playlist before the HUD extensions\n");
}

void SetupHUDExtensions(void* HUD) {
    if (HUD) SyncRankedEvent(HUD);
    reinterpret_cast<void(*)(void*)>(&FortMacHUDExtensionsOriginal)(HUD);
}

// Leaving the match ends its ranked event, before the next loading screen reads it.
void DestructHUD(void* HUD) {
    void* World = HUD ? Virtual<void*(*)(void*)>(HUD, GetWorldSlot)(HUD) : nullptr;
    if (void* Service = EventsServiceOf(World); Service && Field<FGameString>(Service, ActiveEventOffset).Num > 1)
        SetActiveEvent(Service, {}, {}, {});
    Native<void(*)(void*)>(HUDDestructRVA)(HUD);
}

// The loading screen shows the selected playlist's LoadingScreenWidget. LateGame
// runs on the tournament playlists (Playlist_Showdown_Solo/Duos), whose widget is
// the cup poster (ShowdownLoading); the Arena playlist has the league card
// (DivisionLoading: league, division, points). Point LateGame's at the league card
// as each playlist loads (FortPlaylistAthena vtable, slot 15 PostLoad), before the
// front end copies it. TSoftClassPtr at +0x6f8: FSoftObjectPath FName at +0x10.
constexpr uintptr_t PlaylistVTableRVA = 0xab7e3f0, PlaylistPostLoadRVA = 0x69a8340, LoadingScreenPathOffset = 0x6f8 + 0x10;
constexpr unsigned PostLoadSlot = 15;

void PlaylistPostLoad(void* Playlist) {
    Native<void(*)(void*)>(PlaylistPostLoadRVA)(Playlist);
    if (!IsLateGamePlaylist(Playlist)) return;
    static const uint64_t Cup = Name(u"/Game/UI/Frontend/Showdown/ShowdownLoading.ShowdownLoading_C");
    static const uint64_t League = Name(u"/Game/UI/Frontend/Showdown/DivisionLoading.DivisionLoading_C");
    if (Field<uint64_t>(Playlist, LoadingScreenPathOffset) != Cup) return;
    Field<uint64_t>(Playlist, LoadingScreenPathOffset) = League;
    std::fprintf(stderr, "[MacMatch] LateGame playlist shows the Arena league loading screen\n");
}

void InstallLateGameLoadingScreen() {
    auto** Table = reinterpret_cast<void**>(Base + PlaylistVTableRVA);
    if (Table[PostLoadSlot] != reinterpret_cast<void*>(Base + PlaylistPostLoadRVA)) {
        std::fprintf(stderr, "[MacMatch] Playlist loading screen bytes do not match\n"); return;
    }
    Table[PostLoadSlot] = reinterpret_cast<void*>(&PlaylistPostLoad);
    std::fprintf(stderr, "[MacMatch] LateGame loading screen redirected to the Arena league card\n");
}

void InstallRankedEventHUD() {
    static constexpr uint8_t Prologue[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x54,0x53,0x48,0x83,0xec,0x20};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + HUDExtensionsSetupRVA);
    auto** Table = reinterpret_cast<void**>(Base + AthenaHUDVTableRVA);
    if (std::memcmp(Entry, Prologue, sizeof(Prologue)) || Table[HUDDestructSlot] != reinterpret_cast<void*>(Base + HUDDestructRVA)) {
        std::fprintf(stderr, "[MacMatch] Ranked HUD bytes do not match\n"); return;
    }
    FortMacHUDExtensionsResume = reinterpret_cast<void*>(Base + HUDExtensionsSetupRVA + sizeof(Prologue));
    uint8_t Jump[sizeof(Prologue)];
    std::memset(Jump, 0x90, sizeof(Jump));
    Jump[0] = 0xff; Jump[1] = 0x25; std::memset(Jump + 2, 0, 4);
    const auto Target = reinterpret_cast<uintptr_t>(&SetupHUDExtensions);
    std::memcpy(Jump + 6, &Target, sizeof(Target));
    if (!WriteCode(Entry, Jump, sizeof(Jump))) { std::fprintf(stderr, "[MacMatch] Cannot route the HUD extensions\n"); return; }
    Table[HUDDestructSlot] = reinterpret_cast<void*>(&DestructHUD);
    std::fprintf(stderr, "[MacMatch] Ranked event follows the match playlist (Arena HUD)\n");
}
}

extern "C" __attribute__((visibility("hidden"))) void FortMacTickPerformance(float DeltaSeconds) {
    FPerformanceOperations Operations;
    PerformanceStartup.Tick(DeltaSeconds, Operations);
}

extern "C" __attribute__((visibility("hidden"))) void FortMacLateGamePerformance() {
    FPerformanceOperations Operations;
    if (const auto Count = PerformanceStartup.LateGameWarmup(Operations))
        std::fprintf(stderr, "[MacMatch] LateGame warmup restored %zu Performance defaults after travel\n", Count);
}

extern "C" __attribute__((visibility("hidden"))) float FortMacHitWobbleAmplitude(float Amplitude) {
    return Native<int(*)()>(MaterialQualityLevelRVA)() == 0 ? 0.0f : Amplitude;
}

// Called from the damage tick in place of its amplitude store: %rbp is the
// tick's frame (curve sample at -0x50) and %r12 the building.
extern "C" __attribute__((naked)) void FortMacHitWobbleStore() {
    asm volatile(
        "movss -0x50(%rbp), %xmm0\n\t"
        "subq $8, %rsp\n\t"
        "callq _FortMacHitWobbleAmplitude\n\t"
        "addq $8, %rsp\n\t"
        "movss %xmm0, 0x87c(%r12)\n\t"
        "retq");
}

// SpawnTracer's original 17-byte prologue, followed by its unmodified body.
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacSpawnTracerResume = nullptr;
extern "C" __attribute__((naked, visibility("hidden"))) void FortMacSpawnTracerOriginal(void*, void*,
    const FortMacWeaponTrace::FVector*, const FortMacWeaponTrace::FVector*) {
    asm volatile(".byte 0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,0x48,0x83,0xec,0x68\n\t"
        "jmpq *_FortMacSpawnTracerResume(%rip)");
}

extern "C" __attribute__((visibility("hidden"), used)) void* FortMacResetBindResume = nullptr;
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacResetEndResume = nullptr;
extern "C" __attribute__((naked, visibility("hidden"))) void* FortMacResetBindOriginal(void*, uint64_t, uint8_t, void*, uintptr_t, ptrdiff_t) {
    asm volatile(".byte 0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x53,0x48,0x81,0xec,0x98,0,0,0\n\t"
        "jmpq *_FortMacResetBindResume(%rip)");
}
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacBeginEditResume = nullptr;
// The controller's begin of an edit: its 20-byte prologue, then the rest of its body.
extern "C" __attribute__((naked, visibility("hidden"))) void FortMacBeginEditOriginal(void*, void*) {
    asm volatile(".byte 0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,0x48,0x81,0xec,0xb8,0,0,0\n\t"
        "jmpq *_FortMacBeginEditResume(%rip)");
}
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacEditRejectionResume = nullptr;
extern "C" __attribute__((naked, visibility("hidden"))) void FortMacEditRejectionOriginal(void*, void*) {
    asm volatile(".byte 0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x54,0x53,0x48,0x83,0xec,0x30\n\t"
        "jmpq *_FortMacEditRejectionResume(%rip)");
}
extern "C" __attribute__((naked, visibility("hidden"))) void FortMacResetEndOriginal(void*, bool) {
    asm volatile(".byte 0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,0x48,0x83,0xec,0x58\n\t"
        "jmpq *_FortMacResetEndResume(%rip)");
}

extern "C" __attribute__((visibility("hidden"), used)) void* FortMacMapLocationDiscoveredResume = nullptr;
extern "C" __attribute__((naked, visibility("hidden"))) bool FortMacMapLocationDiscoveredOriginal(void*, void*) {
    asm volatile(".byte 0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x53,0x50,0x48,0x85,0xf6\n\t"
        "jmpq *_FortMacMapLocationDiscoveredResume(%rip)");
}

extern "C" __attribute__((visibility("hidden"), used)) void* FortMacFollowerRoleResume = nullptr;
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacFollowerAuthority = nullptr;
extern "C" __attribute__((visibility("hidden"), used)) uint8_t FortMacFollowerRole(void* Pawn) {
    return FortMacGroupEmote::FollowerRole(Pawn);
}
// Jumped to from the follower's walk in place of its role tests: %r12 is the pawn and
// %xmm0 the way left to walk. The resumed jne reads the flags of the last cmp.
extern "C" __attribute__((naked, visibility("hidden"))) void FortMacFollowerRoleThunk() {
    asm volatile(
        "subq $16, %rsp\n\t"
        "movaps %xmm0, (%rsp)\n\t"
        "movq %r12, %rdi\n\t"
        "callq _FortMacFollowerRole\n\t"
        "movaps (%rsp), %xmm0\n\t"
        "addq $16, %rsp\n\t"
        "cmpb $3, %al\n\t"
        "jne 1f\n\t"
        "jmpq *_FortMacFollowerAuthority(%rip)\n"
        "1:\n\t"
        "cmpb $2, %al\n\t"
        "jmpq *_FortMacFollowerRoleResume(%rip)");
}

// Both halves of a synced emote, and the listen player's walk to their partner; see MacGroupEmote.h.
static void InstallGroupEmotes() {
    using namespace FortMacGroupEmote;
    constexpr uint8_t Empty[] = {0x55, 0x48, 0x89, 0xe5, 0x5d, 0xc3,
        0x66, 0x2e, 0x0f, 0x1f, 0x84, 0, 0, 0, 0, 0};
    constexpr uint8_t RoleTests[] = {0x41, 0x8a, 0x84, 0x24, 0xf0, 0, 0, 0, 0x3c, 0x03, 0x74, 0x66, 0x3c, 0x02,
        0x0f, 0x85, 0x11, 0x03, 0, 0}; // ..., then the jne the thunk resumes at
    auto* Play = reinterpret_cast<uint8_t*>(Base + PlayGroupEmoteRVA);
    auto* Role = reinterpret_cast<uint8_t*>(Base + FollowerRoleRVA);
    if (std::memcmp(Play, Empty, sizeof(Empty)) || std::memcmp(Role, RoleTests, sizeof(RoleTests))) {
        std::fprintf(stderr, "[MacMatch] Synced emote bytes do not match\n"); return;
    }
    FortMacFollowerRoleResume = reinterpret_cast<void*>(Base + FollowerRoleResumeRVA);
    FortMacFollowerAuthority = reinterpret_cast<void*>(Base + FollowerAuthorityRVA);
    const struct { uint8_t* Entry; uintptr_t Target; } Patches[] = {
        {Play, reinterpret_cast<uintptr_t>(&PlayGroupEmote)},
        {Role, reinterpret_cast<uintptr_t>(&FortMacFollowerRoleThunk)},
    };
    for (const auto& Patch : Patches) {
        uint8_t Jump[14] = {0xff, 0x25, 0, 0, 0, 0};
        std::memcpy(Jump + 6, &Patch.Target, sizeof(Patch.Target));
        if (!WriteCode(Patch.Entry, Jump, sizeof(Jump))) {
            std::fprintf(stderr, "[MacMatch] Cannot restore synced emotes\n"); return;
        }
    }
    std::fprintf(stderr, "[MacMatch] Synced emotes start for both players\n");
}

// The default removal by definition: nothing removed (xor %eax, %eax).
extern "C" __attribute__((naked, visibility("hidden"))) void FortMacRemoveNothing() {
    asm volatile("xorl %eax, %eax\n\tretq");
}

// FortMacRemoveItemByDefinitionThunk is jmp *slot(%rip): the host finds the slot
// from these six bytes and replaces its value, a data write Rosetta observes.
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacRemoveItemByDefinition = reinterpret_cast<void*>(&FortMacRemoveNothing);
extern "C" __attribute__((naked)) void FortMacRemoveItemByDefinitionThunk() {
    asm volatile("jmpq *_FortMacRemoveItemByDefinition(%rip)");
}

// The native admission paths: the exact prologue bytes the entries lost, then the
// rest of the original body. The host checks these bytes before hooking a slot.
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacSessionReservationResume = nullptr;
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacSessionAuthResume = nullptr;
extern "C" __attribute__((naked, visibility("hidden"))) void FortMacSessionReservationOriginal() {
    asm volatile(".byte 0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x53,0x50,0x49,0x89,0xf6,0x49,0x89,0xff\n\t"
        "jmpq *_FortMacSessionReservationResume(%rip)");
}
// AthenaHUD's extension setup: its 15-byte prologue, then the rest of its body.
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacHUDExtensionsResume = nullptr;
extern "C" __attribute__((naked, visibility("hidden"))) void FortMacHUDExtensionsOriginal() {
    asm volatile(".byte 0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x54,0x53,0x48,0x83,0xec,0x20\n\t"
        "jmpq *_FortMacHUDExtensionsResume(%rip)");
}
extern "C" __attribute__((naked, visibility("hidden"))) void FortMacSessionAuthOriginal() {
    asm volatile(".byte 0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x41,0x55,0x41,0x54,0x53,0x48,0x81,0xec,0xb8,0x01,0x00,0x00\n\t"
        "jmpq *_FortMacSessionAuthResume(%rip)");
}

// Same thunk shape as item removal: jmp *slot(%rip), the slot being what the host hooks.
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacSessionReservation = reinterpret_cast<void*>(&FortMacSessionReservationOriginal);
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacSessionAuth = reinterpret_cast<void*>(&FortMacSessionAuthOriginal);
extern "C" __attribute__((naked)) void FortMacSessionReservationThunk() {
    asm volatile("jmpq *_FortMacSessionReservation(%rip)");
}
extern "C" __attribute__((naked)) void FortMacSessionAuthThunk() {
    asm volatile("jmpq *_FortMacSessionAuth(%rip)");
}

__attribute__((constructor)) static void InstallMacMatch() {
    const char* Enabled = std::getenv("FORT_MAC_MATCH_EXPERIMENTAL");
    const bool bMatch = Enabled && !std::strcmp(Enabled, "1");
    const auto* Header = reinterpret_cast<const mach_header_64*>(_dyld_get_image_header(0));
    if (!MatchesBuild(Header)) {
        if (bMatch) std::fprintf(stderr, "[MacMatch] Unsupported executable UUID\n");
        const char* Service = std::getenv("SATURNFN_SERVICE_URL");
        if (bMatch && Service && *Service) std::_Exit(EXIT_FAILURE);
        return;
    }
    Base = reinterpret_cast<uintptr_t>(Header);
    // Paks mount during engine pre-init, in every launch mode, lobby-only included.
    InstallUnsignedPaks();
    // Every launch: the front end's own join is the first connection to protect.
    InstallJoinGuard();
    InstallPerformanceStartup();
    InstallResetOnRelease();
    InstallDisablePreEdit();
    InstallDualKeybinds();
    InstallEditRejectionGuard();
    InstallLobbyQuickChallenges();
    // Every launch: the LateGame Arena Solo banner (MacSaturnBanners.cpp).
    FortMacInstallSaturnBanners(Base);
    if (!bMatch) return;
    const uint8_t Original[] = {0x55,0x48,0x89,0xe5,0x31,0xc0,0x5d,0xc3,0x0f,0x1f,0x84,0,0,0,0,0};
    auto* Entry = reinterpret_cast<uint8_t*>(Base + ListenRVA);
    if (std::memcmp(Entry, Original, sizeof(Original))) { std::fprintf(stderr, "[MacMatch] Listen bytes do not match\n"); return; }
    uint8_t Jump[16] = {0xff,0x25,0,0,0,0};
    const auto Target = reinterpret_cast<uintptr_t>(&Listen);
    std::memcpy(Jump + 6, &Target, sizeof(Target)); Jump[14] = Jump[15] = 0x90;
    if (!WriteCode(Entry, Jump, sizeof(Jump))) { std::fprintf(stderr, "[MacMatch] Cannot install Listen replacement\n"); return; }
    std::fprintf(stderr, "[MacMatch] Experimental 13.40 Mac Listen replacement installed\n");
    InstallPossessionAcknowledgement();
    InstallWeaponEffects();
    InstallScopedWeaponPostProcess();
    InstallWeaponTracers();
    InstallZiplineMovement();
    InstallVehicleSeatInput();
    InstallVehicleDrivingInput();
    InstallVehicleControls();
    InstallReloadCompletion();
    InstallBotSpatialAudio();
    InstallProjectilePawnHits();
    InstallMovingEmoteStop();
    InstallGroupEmotes();
    InstallAbilityActivation();
    InstallDamageNumbers();
    InstallTeamMapLocations();
    InstallPreferredItemSlots();
    InstallDynamicFoundations();
    InstallBuildingDamageOverlayFix();
    InstallHitWobbleFix();
    InstallLocalMapTick();
    InstallXPBarBinding();
    InstallMapMarkers();
    InstallGameplayServerCheck();
    InstallPumpCableKeep();
    InstallHeroAttributeKeys();
    InstallRemoveItemByDefinition();
    InstallSessionAdmission();
    InstallRankedEventHUD();
    InstallLateGameLoadingScreen();
    InstallLateGameMapDiscovery();
}

// SaturnFN's own in-game banner, built at run time from UMG widgets inside the
// x86_64 Mac 13.40 client (CL 14190742): "Thanks for playing Project Saturn" at the
// start of each LateGame Arena Solo match. No Fortnite screen is reused: the art is ours
// (Tools/Match/Art, rendered from Tools/Match/Art/source), embedded in the dylib and
// imported as textures; the widgets are created and animated through reflection
// (UFunctions found by name and sent with ProcessEvent), on the game thread, from
// UGameEngine::Tick.
#include <mach-o/loader.h>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <libkern/OSCacheControl.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cstdlib>
#include <ctime>
#include <iterator>
#include <vector>
#include "MacGuestNetwork.h"
#include "MacDuoPanel.h"
#include "MacSpectatorControls.h"
#include "MacFreecam.h"
#include "MacKillFx.h"
extern "C" int FortMacSpectatorInput(bool Show);
#include "MacShaderRecord.h"
#include "MacPerformance.h"

extern "C" void FortMacTickPerformance(float DeltaSeconds);
extern "C" void FortMacLateGamePerformance();

// The art, embedded as is (PNG). Paths are relative to the repository root, where make runs.
asm(".section __TEXT,__const\n"
    ".p2align 4\n.globl _FortMacArtLateGame\n_FortMacArtLateGame:\n.incbin \"Tools/Match/Art/achievement-lategame.png\"\n"
    ".globl _FortMacArtLateGameEnd\n_FortMacArtLateGameEnd:\n"
    ".text\n");
extern "C" const uint8_t FortMacArtLateGame[], FortMacArtLateGameEnd[];

// UGameEngine::Tick (0x3148ad0, vtable slot 86, the slot the host's pump hooks: it
// is left untouched). Its first 18 bytes, a 13-byte prologue and a call rel32 to
// 0x6a64280, become an absolute jump to SaturnEngineTick; the original runs them
// again from here with the call made absolute, then resumes at +0x12.
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacEngineTickCallee = nullptr;
extern "C" __attribute__((visibility("hidden"), used)) void* FortMacEngineTickResume = nullptr;
extern "C" __attribute__((naked, visibility("hidden"))) void FortMacEngineTickOriginal(void*, float, bool) {
    asm volatile(".byte 0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x53,0x50,0x49,0x89,0xfe\n\t"
        "callq *_FortMacEngineTickCallee(%rip)\n\t"
        "jmpq *_FortMacEngineTickResume(%rip)");
}

namespace {
uintptr_t Base;

constexpr uintptr_t EngineTickRVA = 0x3148ad0, EngineTickCalleeRVA = 0x6a64280, EngineTickResumeOffset = 0x12;
constexpr uint8_t EngineTickEntry[] = {0x55,0x48,0x89,0xe5,0x41,0x57,0x41,0x56,0x53,0x50,0x49,0x89,0xfe,0xe8,0x9e,0xb7,0x91,0x03};
// Season13BuildProfile.cpp (Mac): GEngine, StaticFindObject, StaticLoadObject, FName, GUObjectArray's chunked ObjObjects.
constexpr uintptr_t GlobalEngineRVA = 0xc44b780, StaticFindObjectRVA = 0x4eb5480, StaticLoadObjectRVA = 0x4eb74d0;
constexpr uintptr_t NameConstructorRVA = 0x4c9b6d0, ObjectArrayRVA = 0xc3d3df0, FindFunctionByNameRVA = 0x4d61930;
// AFortGameStateAthena::StaticClass and its current playlist (NativeMacMatch.cpp, ranked HUD).
constexpr uintptr_t AthenaGameStateClassRVA = 0x443f890, CurrentPlaylistRVA = 0x28c1c30;
constexpr unsigned ProcessEventSlot = 67;
constexpr uintptr_t WorldGameStateOffset = 0x130, WorldGameInstanceOffset = 0x190;
// UObject / UStruct / FField layout of this build (Season13BuildProfile.cpp ObjectLayout).
constexpr uintptr_t ObjectIndexOffset = 0x0c, ObjectClassOffset = 0x10, ObjectNameOffset = 0x18;
constexpr uintptr_t SuperStructOffset = 0x40, ChildPropertiesOffset = 0x50, PropertiesSizeOffset = 0x58;
constexpr uintptr_t FieldNextOffset = 0x20, FieldNameOffset = 0x28, PropertyElementSizeOffset = 0x38, PropertyOffsetOffset = 0x4c;
constexpr uintptr_t BoolByteOffset = 0x79, BoolFieldMaskOffset = 0x7b;
// UClass::ClassFlags follows ClassConstructor, the VTableHelper caller, AddReferencedObjects and ClassUnique/bCooked.
constexpr uintptr_t ClassFlagsOffset = 0xcc;
constexpr uint32_t ClassAbstract = 0x1, ClassNative = 0x80, ClassEditInlineNew = 0x1000;
constexpr int32_t ObjectsPerChunk = 64 * 1024, ObjectItemStride = 0x18;
constexpr uint32_t InternalPendingKill = 1u << 29, InternalUnreachable = 1u << 28, InternalRootSet = 1u << 30;
constexpr uint8_t VisibilityHitTestInvisible = 3;

struct FVector2D { float X, Y; };
struct FLinearColor { float R, G, B, A; };
struct FAnchors { FVector2D Minimum, Maximum; };
struct FByteArray { const uint8_t* Data; int32_t Num, Max; };

template<class T> T& At(void* Object, uintptr_t Offset) { return *reinterpret_cast<T*>(reinterpret_cast<uintptr_t>(Object) + Offset); }
template<class T> T Native(uintptr_t RVA) { return reinterpret_cast<T>(Base + RVA); }

uint64_t Name(const char16_t* Text) {
    struct { uint32_t Index, Number; } Value{};
    Native<void(*)(void*, const char16_t*, int)>(NameConstructorRVA)(&Value, Text, 1);
    uint64_t Bits; std::memcpy(&Bits, &Value, sizeof(Bits)); return Bits;
}
void* FindObject(const char16_t* Path) {
    return Native<void*(*)(void*, void*, const char16_t*, bool)>(StaticFindObjectRVA)(nullptr, reinterpret_cast<void*>(-1), Path, false);
}
void* LoadObject(const char16_t* Path) {
    if (void* Found = FindObject(Path)) return Found;
    return Native<void*(*)(void*, void*, const char16_t*, const char16_t*, uint32_t, void*, bool, void*)>(StaticLoadObjectRVA)(
        nullptr, nullptr, Path, nullptr, 0, nullptr, true, nullptr);
}
void* ClassOf(void* Object) { return Object ? At<void*>(Object, ObjectClassOffset) : nullptr; }
const char* Narrow(const char16_t* Text) {
    static char Out[96]; size_t Index = 0;
    for (; Text[Index] && Index + 1 < sizeof(Out); ++Index) Out[Index] = char(Text[Index]);
    Out[Index] = 0; return Out;
}

/** The FProperty named Name on Struct or its parents, or null. */
void* FindProperty(void* Struct, uint64_t PropertyName) {
    for (void* Current = Struct; Current; Current = At<void*>(Current, SuperStructOffset))
        for (void* Field = At<void*>(Current, ChildPropertiesOffset); Field; Field = At<void*>(Field, FieldNextOffset))
            if (At<uint64_t>(Field, FieldNameOffset) == PropertyName) return Field;
    return nullptr;
}
template<class T> T* PropertyOf(void* Object, const char16_t* PropertyName) {
    void* Property = Object ? FindProperty(ClassOf(Object), Name(PropertyName)) : nullptr;
    if (!Property || At<int32_t>(Property, PropertyElementSizeOffset) != int32_t(sizeof(T))) return nullptr;
    return &At<T>(Object, uint32_t(At<int32_t>(Property, PropertyOffsetOffset)));
}

/** The live object at the internal index captured with it: false once it is gone, pending kill or unreachable. */
bool IsAlive(void* Object, int32_t Index) {
    if (!Object || Index < 0) return false;
    auto* Array = reinterpret_cast<uint8_t*>(Base + ObjectArrayRVA);
    if (Index >= *reinterpret_cast<int32_t*>(Array + 0x14)) return false;
    auto** Chunks = *reinterpret_cast<uint8_t***>(Array);
    uint8_t* Chunk = Chunks ? Chunks[Index / ObjectsPerChunk] : nullptr;
    if (!Chunk) return false;
    uint8_t* Item = Chunk + size_t(Index % ObjectsPerChunk) * ObjectItemStride;
    return *reinterpret_cast<void**>(Item) == Object &&
        !(*reinterpret_cast<uint32_t*>(Item + 8) & (InternalPendingKill | InternalUnreachable));
}
struct FHandle {
    void* Object = nullptr; int32_t Index = -1;
    FHandle() = default;
    explicit FHandle(void* Value) : Object(Value), Index(Value ? At<int32_t>(Value, ObjectIndexOffset) : -1) {}
    bool Valid() const { return IsAlive(Object, Index); }
};

/** One UFunction call: parameters set by name, then sent with ProcessEvent. */
class FCall {
public:
    FCall(void* InObject, const char16_t* FunctionName) : Object(InObject) {
        void* Class = ClassOf(Object);
        if (Class) Function = Native<void*(*)(void*, uint64_t, int)>(FindFunctionByNameRVA)(Class, Name(FunctionName), 1);
        if (!Function) { if (Object) std::fprintf(stderr, "[SaturnUI] Missing function %s\n", Narrow(FunctionName)); return; }
        Buffer.assign(size_t(std::max(At<int32_t>(Function, PropertiesSizeOffset), 0)) + 16, 0);
    }
    template<class T> FCall& Set(const char16_t* Parameter, const T& Value) {
        if (T* Slot = Find<T>(Parameter)) std::memcpy(Slot, &Value, sizeof(T));
        return *this;
    }
    bool Invoke() {
        if (!Function || !Object) return false;
        reinterpret_cast<void(*)(void*, void*, void*)>(At<void**>(Object, 0)[ProcessEventSlot])(Object, Function, Buffer.data());
        return true;
    }
    template<class T> bool InvokeWithSingleArgument(const T& Value) {
        if (!Function || At<int32_t>(Function, PropertiesSizeOffset) != int32_t(sizeof(T))) return false;
        std::memcpy(Buffer.data(), &Value, sizeof(T));
        return Invoke();
    }
    template<class T> T Result(const char16_t* Parameter = u"ReturnValue") {
        T Value{};
        if (T* Slot = Find<T>(Parameter)) std::memcpy(&Value, Slot, sizeof(T));
        return Value;
    }
private:
    template<class T> T* Find(const char16_t* Parameter) {
        if (!Function) return nullptr;
        void* Property = FindProperty(Function, Name(Parameter));
        // A struct return can be larger than the part read here (FGeometry): only refuse what is too small.
        if (!Property || At<int32_t>(Property, PropertyElementSizeOffset) < int32_t(sizeof(T))) {
            std::fprintf(stderr, "[SaturnUI] Parameter %s does not match\n", Narrow(Parameter)); return nullptr;
        }
        const int32_t Offset = At<int32_t>(Property, PropertyOffsetOffset);
        return Offset >= 0 && size_t(Offset) + sizeof(T) <= Buffer.size() ? reinterpret_cast<T*>(Buffer.data() + Offset) : nullptr;
    }
    void* Object = nullptr; void* Function = nullptr;
    std::vector<uint8_t> Buffer;
};

void* Default(const char16_t* Path) { return FindObject(Path); }

// Widget helpers.
void* Spawn(const char16_t* ClassPath, void* Outer) {
    void* Class = FindObject(ClassPath);
    if (!Class || !Outer) return nullptr;
    FCall Call(Default(u"/Script/Engine.Default__GameplayStatics"), u"SpawnObject");
    Call.Set(u"ObjectClass", Class).Set(u"Outer", Outer).Invoke();
    return Call.Result<void*>();
}
void* AddToCanvas(void* Canvas, void* Content, FAnchors Anchors, FVector2D Alignment, FVector2D Position, FVector2D Size, int32_t Z = 0) {
    FCall Add(Canvas, u"AddChildToCanvas"); Add.Set(u"Content", Content).Invoke();
    void* Slot = Add.Result<void*>();
    if (!Slot) return nullptr;
    FCall(Slot, u"SetAnchors").Set(u"InAnchors", Anchors).Invoke();
    FCall(Slot, u"SetAlignment").Set(u"InAlignment", Alignment).Invoke();
    FCall(Slot, u"SetPosition").Set(u"InPosition", Position).Invoke();
    FCall(Slot, u"SetSize").Set(u"InSize", Size).Invoke();
    FCall(Slot, u"SetZOrder").Set(u"InZOrder", Z).Invoke();
    return Slot;
}
void* ImportTexture(void* World, const uint8_t* Begin, const uint8_t* End) {
    FCall Call(Default(u"/Script/Engine.Default__KismetRenderingLibrary"), u"ImportBufferAsTexture2D");
    const FByteArray Bytes{Begin, int32_t(End - Begin), int32_t(End - Begin)};
    Call.Set(u"WorldContextObject", World).Set(u"Buffer", Bytes).Invoke();
    return Call.Result<void*>();
}
void* Picture(void* Tree, void* Texture) {
    if (!Texture) return nullptr;
    void* Image = Spawn(u"/Script/UMG.Image", Tree);
    if (Image) FCall(Image, u"SetBrushFromTexture").Set(u"Texture", Texture).Set(u"bMatchSize", false).Invoke();
    return Image;
}
void SetOpacity(void* Widget, float Opacity) { FCall(Widget, u"SetRenderOpacity").Set(u"InOpacity", Opacity).Invoke(); }
void SetScale(void* Widget, float Scale) { FCall(Widget, u"SetRenderScale").Set(u"Scale", FVector2D{Scale, Scale}).Invoke(); }
void SetTranslation(void* Widget, float X, float Y) { FCall(Widget, u"SetRenderTranslation").Set(u"Translation", FVector2D{X, Y}).Invoke(); }
void SetVisibility(void* Widget, uint8_t Visibility) { FCall(Widget, u"SetVisibility").Set(u"InVisibility", Visibility).Invoke(); }
void PlayUISound(void* World, const char16_t* Path) {
    void* Sound = LoadObject(Path);
    if (!Sound) return;
    FCall(Default(u"/Script/Engine.Default__GameplayStatics"), u"PlaySound2D").Set(u"WorldContextObject", World).Set(u"Sound", Sound)
        .Set(u"VolumeMultiplier", 1.0f).Set(u"PitchMultiplier", 1.0f).Invoke();
}

/** A UUserWidget with an empty tree, ready to receive a root. UUserWidget is abstract in UMG and has nothing we need
 *  to add, so its abstract flag is lifted only for this one CreateWidget call. */
void* CreateUserWidget(void* World, void*& OutTree) {
    void* UserWidgetClass = FindObject(u"/Script/UMG.UserWidget"), *CanvasClass = FindObject(u"/Script/UMG.CanvasPanel");
    if (!UserWidgetClass || !CanvasClass) return nullptr;
    uint32_t& Flags = At<uint32_t>(UserWidgetClass, ClassFlagsOffset);
    const uint32_t CanvasFlags = At<uint32_t>(CanvasClass, ClassFlagsOffset);
    if ((Flags & (ClassAbstract | ClassNative | ClassEditInlineNew)) != (ClassAbstract | ClassNative | ClassEditInlineNew) ||
        (CanvasFlags & (ClassAbstract | ClassNative)) != ClassNative) {
        std::fprintf(stderr, "[SaturnUI] Class flags do not match (%08x, %08x)\n", Flags, CanvasFlags); return nullptr;
    }
    Flags &= ~ClassAbstract;
    FCall Create(Default(u"/Script/UMG.Default__WidgetBlueprintLibrary"), u"Create");
    Create.Set(u"WorldContextObject", World).Set(u"WidgetType", UserWidgetClass).Set(u"OwningPlayer", static_cast<void*>(nullptr)).Invoke();
    Flags |= ClassAbstract;
    void* Widget = Create.Result<void*>();
    if (!Widget) { std::fprintf(stderr, "[SaturnUI] CreateWidget failed\n"); return nullptr; }
    void** Tree = PropertyOf<void*>(Widget, u"WidgetTree");
    if (!Tree) return nullptr;
    if (!*Tree) *Tree = Spawn(u"/Script/UMG.WidgetTree", Widget);
    OutTree = *Tree;
    return OutTree ? Widget : nullptr;
}
void* MakeRoot(void* Tree) {
    void* Canvas = Spawn(u"/Script/UMG.CanvasPanel", Tree);
    void** Root = PropertyOf<void*>(Tree, u"RootWidget");
    if (!Canvas || !Root) return nullptr;
    *Root = Canvas;
    return Canvas;
}
void AddToViewport(void* Widget, int32_t Z) { FCall(Widget, u"AddToViewport").Set(u"ZOrder", Z).Invoke(); }
void Remove(void* Widget) { FCall(Widget, u"RemoveFromParent").Invoke(); }

float Clamp01(float Value) { return Value < 0 ? 0 : Value > 1 ? 1 : Value; }
float EaseIn(float T) { T = Clamp01(T); return T * T * T; }
float EaseOutBack(float T) { T = Clamp01(T); const float C = 1.70158f; return 1 + (C + 1) * std::pow(T - 1, 3.0f) + C * std::pow(T - 1, 2.0f); }

constexpr FAnchors TopCenter{{0.5f, 0.0f}, {0.5f, 0.0f}};

// The LateGame Arena Solo banner, once per match world.
struct FBanner {
    FHandle Widget, Art;
    void* World = nullptr;
    float Time = 0;
    bool Active() const { return Widget.Object != nullptr; }
} Banner;
void* BannerWorld = nullptr;
float BannerWaited = 0;

bool ShowBanner(void* World) {
    void* Tree = nullptr;
    void* Widget = CreateUserWidget(World, Tree);
    void* Root = Widget ? MakeRoot(Tree) : nullptr;
    void* Art = Root ? Picture(Tree, ImportTexture(World, FortMacArtLateGame, FortMacArtLateGameEnd)) : nullptr;
    if (!Art) return false;
    // 900×170 layout units at 1.5×, shown at 0.8 under the top edge, clear of the compass.
    AddToCanvas(Root, Art, TopCenter, {0.5f, 0.0f}, {0, 118}, {720, 136}, 0);
    SetVisibility(Root, VisibilityHitTestInvisible);
    SetVisibility(Art, VisibilityHitTestInvisible);
    SetOpacity(Art, 0);
    AddToViewport(Widget, 800);
    Banner = FBanner{};
    Banner.Widget = FHandle(Widget); Banner.Art = FHandle(Art); Banner.World = World;
    PlayUISound(World, u"/Game/UI/Sounds/Fort_UI_RewardBadgeGranted_Cue.Fort_UI_RewardBadgeGranted_Cue");
    std::fprintf(stderr, "[SaturnUI] LateGame Arena Solo banner shown\n");
    return true;
}

void TickBanner(void* World, float Delta) {
    if (World != Banner.World || !Banner.Widget.Valid() || !Banner.Art.Valid()) { Banner = FBanner{}; return; }
    Banner.Time += Delta;
    const float T = Banner.Time, Hold = 5.6f;
    if (T >= Hold + 0.45f) { Remove(Banner.Widget.Object); Banner = FBanner{}; return; }
    const float In = EaseOutBack(T / 0.55f), Out = EaseIn((T - Hold) / 0.4f);
    SetOpacity(Banner.Art.Object, Clamp01(T / 0.2f) * (1 - Out));
    SetTranslation(Banner.Art.Object, 0, -190 * (1 - In) - 150 * Out);
    SetScale(Banner.Art.Object, 0.9f + 0.1f * In);
}

void* LocalController(void* World) {
    void* GameInstance = At<void*>(World, WorldGameInstanceOffset);
    struct FArray { void** Data; int32_t Num, Max; };
    FArray* Players = GameInstance ? PropertyOf<FArray>(GameInstance, u"LocalPlayers") : nullptr;
    void* Player = Players && Players->Num > 0 ? Players->Data[0] : nullptr;
    void** Controller = Player ? PropertyOf<void*>(Player, u"PlayerController") : nullptr;
    return Controller ? *Controller : nullptr;
}

void* LocalPawn(void* World) {
    void** Pawn = PropertyOf<void*>(LocalController(World), u"Pawn");
    return Pawn ? *Pawn : nullptr;
}

bool IsA(void* Object, uintptr_t StaticClassRVA) {
    if (!Object) return false;
    auto* Class = Native<uint8_t*(*)()>(StaticClassRVA)();
    auto* ObjectClass = At<uint8_t*>(Object, ObjectClassOffset);
    const int32_t Depth = Class ? At<int32_t>(Class, 0x38) : -1;
    return ObjectClass && Depth >= 0 && Depth <= At<int32_t>(ObjectClass, 0x38) && At<uint8_t**>(ObjectClass, 0x30)[Depth] == Class + 0x30;
}

void TickSaturnUI(void* World, float Delta) {
    if (!(Delta > 0) || Delta > 0.5f) Delta = 1.0f / 60.0f;
    if (!World) return;
    if (Banner.Active()) TickBanner(World, Delta);
    void* GameState = At<void*>(World, WorldGameStateOffset);
    const bool InMatch = IsA(GameState, AthenaGameStateClassRVA);

    if (!InMatch) { BannerWorld = nullptr; BannerWaited = 0; return; }
    if (BannerWorld == World || Banner.Active()) return;
    void* Playlist = Native<void*(*)(void*)>(CurrentPlaylistRVA)(GameState);
    static const uint64_t LateGameSolo = Name(u"Playlist_Showdown_Solo");
    if (!Playlist || At<uint64_t>(Playlist, ObjectNameOffset) != LateGameSolo) return;
    // Wait for the player's own pawn (the loading screen is gone), then a short beat.
    if (!LocalPawn(World)) { BannerWaited = 0; return; }
    BannerWaited += Delta;
    if (BannerWaited < 1.5f) return;
    BannerWorld = World;
    ShowBanner(World);
}

// ---- A guest's own network settings (MacGuestNetwork.h), formerly set by the attached guest observer.
FortMacGuestNetwork::FState GuestNetwork;

void* GameNetworkManagerDefaults() { return FindObject(u"/Script/Engine.Default__GameNetworkManager"); }

size_t ApplyMoveCadence(bool bWrite) {
    void* Manager = GameNetworkManagerDefaults();
    size_t Found = 0;
    for (const auto& Setting : FortMacGuestNetwork::MoveCadence)
        if (float* Value = PropertyOf<float>(Manager, Setting.Property)) { if (bWrite) *Value = Setting.Seconds; ++Found; }
    return Found;
}

/** The console variable through the engine's own manager, verified as NativeMacMatch.cpp's Performance preset does. */
bool SetConsoleVariable(const char16_t* Variable, const char16_t* Value) {
    using namespace FortMacPerformance;
    void* Manager = *reinterpret_cast<void**>(Base + ConsoleManagerRVA);
    if (!Manager || At<void**>(Manager, 0) != reinterpret_cast<void**>(Base + ConsoleManagerVTableRVA) ||
        At<void**>(Manager, 0)[FindVariableSlot] != reinterpret_cast<void*>(Base + FindVariableRVA)) return false;
    void* Found = reinterpret_cast<void*(*)(void*, const char16_t*, bool)>(At<void**>(Manager, 0)[FindVariableSlot])(Manager, Variable, true);
    if (!Found || At<void**>(Found, 0)[GetFlagsSlot] != reinterpret_cast<void*>(Base + GetFlagsRVA) ||
        At<void**>(Found, 0)[SetFlagsSlot] != reinterpret_cast<void*>(Base + SetFlagsRVA)) return false;
    // The observer ran "gc.TimeBetweenPurgingPendingKillObjects N" as a console command: the same priority.
    reinterpret_cast<void(*)(void*, const char16_t*, uint32_t)>(At<void**>(Found, 0)[SetStringSlot])(Found, Value, SetByConsole);
    return true;
}

/** 1 in a LateGame Arena match, 0 in another match, -1 while the match's playlist has not replicated yet. */
int LateGameOf(void* World) {
    void* GameState = At<void*>(World, WorldGameStateOffset);
    if (!IsA(GameState, AthenaGameStateClassRVA)) return -1;
    void* Playlist = Native<void*(*)(void*)>(CurrentPlaylistRVA)(GameState);
    if (!Playlist) return -1;
    static const uint64_t Solo = Name(u"Playlist_Showdown_Solo"), Duos = Name(u"Playlist_Showdown_Duos");
    const uint64_t Current = At<uint64_t>(Playlist, ObjectNameOffset);
    return Current == Solo || Current == Duos ? 1 : 0;
}

// The 13.40 asset manager keeps a small, fixed set of gameplay bundles ready for the LateGame loadouts.
// Add the equipped bundles to the existing state so other game systems keep the bundles they asked for.
template<class T> struct FArrayView { const T* Data; int32_t Num, Max; };
template<class T, size_t N> FArrayView<T> ViewOf(const T (&Data)[N]) { return {Data, int32_t(N), int32_t(N)}; }
struct FPrimaryAssetId { uint64_t Type, Name; };

void PreloadLateGameLoadouts(void* World) {
    void* Loader = Default(u"/Script/Engine.Default__AsyncActionChangePrimaryAssetBundles");
    if (!Loader) return;
    // PrimaryAssetIds for Server/Multiplayer/lategame-loadouts.json. The same bundles serve every roll.
    static const uint64_t Weapon = Name(u"Weapon"), Consumable = Name(u"Consumable");
    static const FPrimaryAssetId Items[] = {
        {Weapon, Name(u"WID_Assault_AutoHigh_Athena_VR_Ore_T03")},
        {Weapon, Name(u"WID_Assault_AutoHigh_Athena_SR_Ore_T03")},
        {Weapon, Name(u"WID_Assault_SemiAuto_Athena_SR_Ore_T03")},
        {Weapon, Name(u"WID_Shotgun_Standard_Athena_SR_Ore_T03")},
        {Weapon, Name(u"WID_Shotgun_Standard_Athena_VR_Ore_T03")},
        {Weapon, Name(u"WID_Shotgun_Charge_Athena_SR_Ore_T03")},
        {Weapon, Name(u"WID_Shotgun_HighSemiAuto_Athena_SR_Ore_T03")},
        {Weapon, Name(u"WID_Athena_SMG_VR")},
        {Weapon, Name(u"WID_Athena_SMG_SR")},
        {Weapon, Name(u"WID_Pistol_RapidFireSMG_Athena_SR_Ore_T03")},
        {Weapon, Name(u"Athena_ShockGrenade")},
        {Consumable, Name(u"WID_Athena_AppleSun")},
        {Consumable, Name(u"Athena_ChillBronco")},
        {Consumable, Name(u"Athena_ShieldSmall")},
        {Consumable, Name(u"Athena_Shields")},
        {Consumable, Name(u"WID_Athena_Flopper")},
    };
    static const uint64_t Bundles[] = {Name(u"Equipped"), Name(u"EquippedCosmetic")};
    FCall Request(Loader, u"AsyncChangeBundleStateForPrimaryAssetList");
    Request.Set(u"WorldContextObject", World).Set(u"PrimaryAssetList", ViewOf(Items)).Set(u"AddBundles", ViewOf(Bundles));
    if (Request.Invoke() && FCall(Request.Result<void*>(), u"Activate").Invoke())
        std::fprintf(stderr, "[SaturnUI] LateGame warmup: requested equipped bundles for %zu loadout items\n", std::size(Items));
}

// The soft references are borrowed from the current pawn's own outfit for the duration of ProcessEvent.
// Kismet's latent action copies the path into its streamable request, with no delegate or continuation.
struct FSoftAsset { uint64_t WeakObject, TagAndPadding, AssetPathName; FArrayView<char16_t> SubPath; };
struct FLatentAction { int32_t Linkage, UUID; uint64_t ExecutionFunction; void* CallbackTarget; };
static_assert(sizeof(FSoftAsset) == 40 && sizeof(FLatentAction) == 24);

size_t PreloadLateGameDropCosmetics(void* World, void* Pawn) {
    void* LoadoutType = FindObject(u"/Script/FortniteGame.FortAthenaLoadout");
    void* Loadout = FindProperty(ClassOf(Pawn), Name(u"CosmeticLoadout"));
    void* System = Default(u"/Script/Engine.Default__KismetSystemLibrary");
    if (!LoadoutType || !Loadout || !System) return 0;
    const auto GetCosmetic = [&](const char16_t* Member) -> void* {
        void* Field = FindProperty(LoadoutType, Name(Member));
        if (!Field || At<int32_t>(Field, PropertyElementSizeOffset) != sizeof(void*)) return nullptr;
        const int32_t Offset = At<int32_t>(Field, PropertyOffsetOffset);
        if (Offset < 0 || Offset + int32_t(sizeof(void*)) > At<int32_t>(Loadout, PropertyElementSizeOffset)) return nullptr;
        return At<void*>(Pawn, At<int32_t>(Loadout, PropertyOffsetOffset) + Offset);
    };
    size_t Requested = 0;
    const auto Queue = [&](void* Item, const auto& Members) {
        for (const char16_t* Member : Members) {
            const FSoftAsset* Asset = PropertyOf<FSoftAsset>(Item, Member);
            if (!Asset || !Asset->AssetPathName) continue;
            // Negative UUIDs in a private range, attached to this world rather than its soon-to-be replaced warmup pawn.
            const FLatentAction Action{-1, -61340 - int32_t(Requested), 0, World};
            if (FCall(System, u"LoadAsset").Set(u"WorldContextObject", World).Set(u"Asset", *Asset).Set(u"LatentInfo", Action).Invoke())
                ++Requested;
        }
    };
    constexpr const char16_t* GliderAssets[] = {u"ParachutePrefabClass", u"SkeletalMesh", u"AnimClass",
        u"PlayerAnimSet", u"TrailParticles", u"OwnerTrailParticles", u"OpenSound"};
    constexpr const char16_t* ContrailAssets[] = {u"ContrailEffect", u"NiagaraContrailEffect"};
    void* Glider = GetCosmetic(u"Glider");
    if (!Glider) {
        if (void** DefaultGlider = PropertyOf<void*>(Pawn, u"GliderClass")) Glider = *DefaultGlider;
    }
    Queue(Glider, GliderAssets);
    Queue(GetCosmetic(u"SkyDiveContrail"), ContrailAssets);
    return Requested;
}

void TickLateGamePreload(void* World) {
    static FHandle LastWorld;
    static bool bLoadouts = false, bFinished = false;
    if (!World) { LastWorld = {}; return; }
    if (LastWorld.Object != World || !LastWorld.Valid()) {
        LastWorld = FHandle(World);
        bLoadouts = bFinished = false;
    }
    if (bFinished) return;
    // Headless Darling also runs this engine tick, but has no player render work to prepare.
    static const bool Headless = std::getenv("SATURN_PREPARED_CODE_ARENA") != nullptr;
    if (Headless) return;
    const int LateGame = LateGameOf(World);
    if (LateGame == 0) bFinished = true;
    if (LateGame != 1) return;
    void* GameState = At<void*>(World, WorldGameStateOffset);
    const auto* Phase = PropertyOf<uint8_t>(GameState, u"GamePhase");
    constexpr uint8_t Warmup = 2, Aircraft = 3; // EAthenaGamePhase in the 13.40 build.
    if (!Phase || *Phase < Warmup) return;
    if (*Phase >= Aircraft) { bFinished = true; return; }
    if (!bLoadouts) {
        bLoadouts = true;
        FortMacLateGamePerformance();
        PreloadLateGameLoadouts(World);
    }
    if (void* Pawn = LocalPawn(World)) {
        bFinished = true;
        const auto Requested = PreloadLateGameDropCosmetics(World, Pawn);
        std::fprintf(stderr, "[SaturnUI] LateGame warmup: requested %zu glider and contrail assets\n", Requested);
    }
}

/** A guest: its world's net driver talks to a server (the host never has a server connection). */
bool IsGuestWorld(void* World) {
    void** Driver = PropertyOf<void*>(World, u"NetDriver");
    void** Server = Driver && *Driver ? PropertyOf<void*>(*Driver, u"ServerConnection") : nullptr;
    return Server && *Server;
}

bool SpectatorFlag(void* State, const char16_t* Field) {
    void* Flag = FindProperty(ClassOf(State), Name(Field));
    if (!Flag || At<int32_t>(Flag, PropertyElementSizeOffset) != 1) return false;
    const auto Offset = At<int32_t>(Flag, PropertyOffsetOffset) + At<uint8_t>(Flag, BoolByteOffset);
    return (At<uint8_t>(State, Offset) & At<uint8_t>(Flag, BoolFieldMaskOffset)) != 0;
}

static bool IsDuoPanel(void* Object) {
    static const auto PanelName = Name(u"AthenaSquadListBase");
    for (void* C = ClassOf(Object); C; C = At<void*>(C, SuperStructOffset))
        if (At<uint64_t>(C, ObjectNameOffset) == PanelName) return true;
    return false;
}

// Look for the local HUD only, spreading widget discovery across frames.
static FHandle FindDuoPanel(void* PC, int32_t& Cursor) {
    auto* Array = reinterpret_cast<uint8_t*>(Base + ObjectArrayRVA);
    auto** Chunks = *reinterpret_cast<uint8_t***>(Array);
    const int32_t Count = At<int32_t>(Array, 0x14);
    if (!Chunks || Count <= 0) return {};
    if (Cursor <= 0 || Cursor > Count) Cursor = Count;
    for (int Budget = 8192; Cursor && Budget--; ) {
        const int32_t Index = --Cursor;
        auto* Chunk = Chunks[Index / ObjectsPerChunk];
        if (!Chunk) continue;
        void* Object = At<void*>(Chunk, size_t(Index % ObjectsPerChunk) * ObjectItemStride);
        if (!IsAlive(Object, Index) || !IsDuoPanel(Object)) continue;
        FCall Owner(Object, u"GetOwningPlayer");
        if (Owner.Invoke() && Owner.Result<void*>() == PC) return FHandle(Object);
    }
    return {};
}

static SaturnDuo::Member DuoMember(void* State) {
    auto* Team = PropertyOf<uint8_t>(State, u"TeamIndex");
    auto* Squad = PropertyOf<uint8_t>(State, u"SquadId");
    auto* Level = PropertyOf<int32_t>(State, u"SeasonLevelUIDisplay");
    if (!Team || !Squad) return {};
    return {State, *Team, *Squad, Level ? *Level : 0};
}

static void TickDuoPanel(void* World, float Delta) {
    static FHandle Panel, Owner;
    static int32_t Cursor = 0;
    static float Wait = 0;
    static SaturnDuo::Display Last;
    if (Delta > 0 && (Wait -= Delta) > 0) return;
    Wait = 0.5f;
    auto Reset = [] { Panel = {}; Owner = {}; Cursor = 0; Last = {}; };
    if (!World || !IsGuestWorld(World)) return Reset();
    void* Game = At<void*>(World, WorldGameStateOffset);
    if (!IsA(Game, AthenaGameStateClassRVA)) return Reset();
    void* Playlist = Native<void*(*)(void*)>(CurrentPlaylistRVA)(Game);
    static const auto Duos = Name(u"Playlist_Showdown_Duos");
    if (!Playlist || At<uint64_t>(Playlist, ObjectNameOffset) != Duos) return Reset();
    void* PC = LocalController(World);
    if (!FHandle(PC).Valid()) return Reset();
    if (!Owner.Valid() || Owner.Object != PC) { Reset(); Owner = FHandle(PC); }
    if (!Panel.Valid() || !IsDuoPanel(Panel.Object)) {
        Last = {};
        Panel = FindDuoPanel(PC, Cursor);
        if (!Panel.Valid()) { Wait = Cursor ? 0.f : 3.f; return; }
    }
    void** State = PropertyOf<void*>(PC, u"PlayerState");
    if (!State || !FHandle(*State).Valid()) return;
    SaturnDuo::Display Next{Panel.Object, DuoMember(*State), {}};
    if (Next.Self.Team < 3 || Next.Self.Team == 255 || Next.Self.Squad == 255) return;
    auto* Players = PropertyOf<FArrayView<void*>>(Game, u"PlayerArray");
    if (!Players || !Players->Data || Players->Num < 1 || Players->Num > Players->Max || Players->Num > 128) return;
    for (int i = 0; i < Players->Num; ++i) {
        void* Other = Players->Data[i];
        if (!FHandle(Other).Valid() || Other == *State || SpectatorFlag(Other, u"bOnlySpectator") ||
            SpectatorFlag(Other, u"bIsInactive")) continue;
        auto Member = DuoMember(Other);
        if (Next.Self.Matches(Member)) { Next.Mate = Member; break; }
    }
    if (!Next.NeedsRefresh(Last)) return;
    // Same callback and layout as MacReflectProbe's squad-panel-refresh.
    for (auto Member : {Next.Self, Next.Mate}) {
        if (!Member.State) continue;
        struct FChange { uint8_t Squad, Team, Padding[6]; void* State; };
        if (!Panel.Valid() || !FCall(Panel.Object, u"HandleGameMemberChanged").InvokeWithSingleArgument(
                FChange{Member.Squad, Member.Team, {}, Member.State})) return;
    }
    Last = Next;
}

void TickSpectatorControls(void* World, float Delta, bool bGuestLateGame) {
    static float Wait = 0;
    static FHandle Viewer;
    if (Delta > 0 && (Wait -= Delta) > 0) return;
    Wait = 0.12f;
    auto Hide = [] { FortMacSpectatorInput(false); Viewer = {}; };
    if (!bGuestLateGame) return Hide();
    void* PC = LocalController(World);
    if (!FHandle(PC).Valid()) return Hide();
    void** Owner = PropertyOf<void*>(PC, u"PlayerState");
    if (!Owner || !FHandle(*Owner).Valid()) return Hide();
    void* State = *Owner;
    auto* Place = PropertyOf<int32_t>(State, u"Place");
    auto* Target = PropertyOf<void*>(State, u"SpectatingTarget");
    if (!Place || !Target || !SaturnSpectator::CanChoose(*Place,
        SpectatorFlag(State, u"bIsSpectator") || *Target != nullptr, LocalPawn(World) != nullptr)) return Hide();

    // PlayerState remains available even when a distant pawn is not replicated.
    auto* Roster = PropertyOf<FArrayView<void*>>(At<void*>(World, WorldGameStateOffset), u"PlayerArray");
    if (!Roster || !Roster->Data || Roster->Num < 1 || Roster->Num > Roster->Max || Roster->Num > 128) return Hide();
    std::vector<void*> Players;
    for (int i = 0; i < Roster->Num; ++i) {
        void* Other = Roster->Data[i];
        if (Other == State || !FHandle(Other).Valid()) continue;
        auto* Rank = PropertyOf<int32_t>(Other, u"Place");
        if (!Rank || *Rank > 0 || SpectatorFlag(Other, u"bIsSpectator") ||
            SpectatorFlag(Other, u"bOnlySpectator") || SpectatorFlag(Other, u"bIsInactive")) continue;
        Players.push_back(Other);
    }
    if (Players.size() < 2) return Hide();
    if (!Viewer.Valid() || Viewer.Object != State) {
        FortMacSpectatorInput(false);
        Viewer = FHandle(State);
    }
    const int Direction = FortMacSpectatorInput(true);
    void* Next = SaturnSpectator::Cycle(Players, *Target, Direction);
    if (!Next) return;
    // CL 14190742: FortPlayerControllerZone.ServerSpectatePlayerState,
    // PlayerToSpectate at 0, bAllowStateChange at 8. The guest has entered Spectating,
    // but ClientGotoState alone may leave the server controller in Playing.
    struct FRequest { void* PlayerToSpectate; uint8_t AllowStateChange; uint8_t Pad[7]; };
    static_assert(sizeof(FRequest) == 16);
    FCall(PC, u"ServerSpectatePlayerState").InvokeWithSingleArgument(FRequest{Next, 1, {}});
    Wait = 0.25f;
}

// ---- Freecam (MacFreecam.h): Shift+P for two accounts in LateGame Arena, until the expiry built into the header.
constexpr uintptr_t MemoryReallocRVA = 0x4aee1a0; // Season13BuildProfile.cpp (Mac) MemoryRealloc.

/** The MCP account ID in a PlayerState's UniqueId, as FortSessionAdmission::ReadAccountId reads it out of process. */
bool ReadAccountId(void* State, char (&Out)[33]) {
    Out[0] = 0;
    void* Field = State ? FindProperty(ClassOf(State), Name(u"UniqueId")) : nullptr;
    if (!Field) return false;
    void* Id = At<void*>(State, uint32_t(At<int32_t>(Field, PropertyOffsetOffset)) + 8);
    void** VTable = Id ? At<void**>(Id, 0) : nullptr;
    if (!VTable || (reinterpret_cast<uintptr_t>(Id) & 7)) return false;
    if (!reinterpret_cast<bool(*)(void*)>(VTable[0x30 / 8])(Id)) return false;
    static const uint64_t Mcp = Name(u"MCP");
    if (reinterpret_cast<uint64_t(*)(void*)>(VTable[0x18 / 8])(Id) != Mcp) return false;
    struct { char16_t* Data; int32_t Num, Max; } Text{};
    reinterpret_cast<void(*)(void*, void*)>(VTable[0x38 / 8])(&Text, Id);
    bool Ok = Text.Data && Text.Num == 33 && Text.Max >= Text.Num && Text.Data[32] == 0;
    for (int i = 0; Ok && i < 32; ++i) {
        const char16_t C = Text.Data[i];
        Ok = (C >= u'0' && C <= u'9') || (C >= u'a' && C <= u'f');
        Out[i] = char(C);
    }
    Out[Ok ? 32 : 0] = 0;
    if (Text.Data) Native<void*(*)(void*, size_t, uint32_t)>(MemoryReallocRVA)(Text.Data, 0, 0);
    return Ok;
}

struct FKey { uint64_t KeyName; void* Details[2]; };
static_assert(sizeof(FKey) == 24);
struct alignas(16) FTransform { float Rotation[4]; float Translation[3], Pad0; float Scale[3], Pad1; };
static_assert(sizeof(FTransform) == 48);

bool KeyDown(void* PC, const char16_t* Key) {
    FCall Call(PC, u"IsInputKeyDown");
    Call.Set(u"Key", FKey{Name(Key), {}});
    return Call.Invoke() && Call.Result<bool>();
}
bool KeyPressed(void* PC, const char16_t* Key) {
    FCall Call(PC, u"WasInputKeyJustPressed");
    Call.Set(u"Key", FKey{Name(Key), {}});
    return Call.Invoke() && Call.Result<bool>();
}

struct FFreecam {
    FHandle Controller, Camera;
    void* World = nullptr;
    bool On = false;
    SaturnFreecam::Vec At;
    SaturnFreecam::Rot View;
} Freecam;

void SetViewTarget(void* PC, void* Target) {
    if (Target) FCall(PC, u"SetViewTargetWithBlend").Set(u"NewViewTarget", Target).Invoke();
}

void FreecamOff(const char* Why) {
    if (!Freecam.On) return;
    Freecam.On = false;
    void* PC = Freecam.Controller.Valid() ? Freecam.Controller.Object : nullptr;
    if (PC) {
        FCall(PC, u"SetIgnoreMoveInput").Set(u"bNewMoveInput", false).Invoke();
        FCall(PC, u"SetIgnoreLookInput").Set(u"bNewLookInput", false).Invoke();
        // Back to the player, or to the spectated player once eliminated.
        void* Target = Freecam.World ? LocalPawn(Freecam.World) : nullptr;
        void** State = Target ? nullptr : PropertyOf<void*>(PC, u"PlayerState");
        void** Watched = State && FHandle(*State).Valid() ? PropertyOf<void*>(*State, u"SpectatingTarget") : nullptr;
        void** WatchedPawn = Watched && FHandle(*Watched).Valid() ? PropertyOf<void*>(*Watched, u"PawnPrivate") : nullptr;
        if (!Target && WatchedPawn && FHandle(*WatchedPawn).Valid()) Target = *WatchedPawn;
        SetViewTarget(PC, Target ? Target : PC);
    }
    if (Freecam.Camera.Valid()) FCall(Freecam.Camera.Object, u"K2_DestroyActor").Invoke();
    Freecam.Camera = {};
    std::fprintf(stderr, "[SaturnUI] Freecam off (%s)\n", Why);
}

bool FreecamOn(void* World, void* PC) {
    void* CameraClass = FindObject(u"/Script/Engine.CameraActor");
    void** Manager = PropertyOf<void*>(PC, u"PlayerCameraManager");
    void* Statics = Default(u"/Script/Engine.Default__GameplayStatics");
    if (!CameraClass || !Manager || !FHandle(*Manager).Valid() || !Statics) return false;
    FCall Location(*Manager, u"GetCameraLocation"), Rotation(*Manager, u"GetCameraRotation"), Fov(*Manager, u"GetFOVAngle");
    if (!Location.Invoke() || !Rotation.Invoke()) return false;
    Freecam.At = Location.Result<SaturnFreecam::Vec>();
    Freecam.View = SaturnFreecam::Look(Rotation.Result<SaturnFreecam::Rot>(), 0, 0);
    const float Angle = Fov.Invoke() ? Fov.Result<float>() : 0.f;
    const FTransform Where{{0, 0, 0, 1}, {Freecam.At.X, Freecam.At.Y, Freecam.At.Z}, 0, {1, 1, 1}, 0};
    FCall Begin(Statics, u"BeginDeferredActorSpawnFromClass");
    Begin.Set(u"WorldContextObject", World).Set(u"ActorClass", CameraClass).Set(u"SpawnTransform", Where)
        .Set(u"CollisionHandlingOverride", uint8_t(1)); // AlwaysSpawn
    void* Camera = Begin.Invoke() ? Begin.Result<void*>() : nullptr;
    if (!Camera) return false;
    FCall(Statics, u"FinishSpawningActor").Set(u"Actor", Camera).Set(u"SpawnTransform", Where).Invoke();
    if (void** Component = PropertyOf<void*>(Camera, u"CameraComponent"); Component && *Component) {
        FCall(*Component, u"SetConstraintAspectRatio").Set(u"bInConstrainAspectRatio", false).Invoke();
        if (Angle > 5.f && Angle < 170.f) FCall(*Component, u"SetFieldOfView").Set(u"InFieldOfView", Angle).Invoke();
    }
    Freecam.Camera = FHandle(Camera);
    Freecam.Controller = FHandle(PC);
    Freecam.World = World;
    Freecam.On = true;
    FCall(PC, u"SetIgnoreMoveInput").Set(u"bNewMoveInput", true).Invoke();
    FCall(PC, u"SetIgnoreLookInput").Set(u"bNewLookInput", true).Invoke();
    FCall(Camera, u"K2_SetActorRotation").Set(u"NewRotation", Freecam.View).Set(u"bTeleportPhysics", true).Invoke();
    SetViewTarget(PC, Camera);
    std::fprintf(stderr, "[SaturnUI] Freecam on\n");
    return true;
}

void TickFreecam(void* World, float Delta, bool bGuestLateGame) {
    static FHandle CheckedState;
    static bool AccountOk = false;
    void* PC = bGuestLateGame ? LocalController(World) : nullptr;
    if (!PC || !FHandle(PC).Valid()) { FreecamOff("left LateGame"); Freecam = {}; CheckedState = {}; AccountOk = false; return; }
    if (Freecam.On && (Freecam.World != World || Freecam.Controller.Object != PC || !Freecam.Controller.Valid())) {
        FreecamOff("new match"); Freecam = {};
    }
    const int64_t Now = int64_t(std::time(nullptr));
    if (Now >= SaturnFreecam::ExpiresAtUnix) return FreecamOff("expired");
    void** State = PropertyOf<void*>(PC, u"PlayerState");
    if (!State || !FHandle(*State).Valid()) return;
    if (CheckedState.Object != *State || !CheckedState.Valid()) {
        char Account[33];
        if (!ReadAccountId(*State, Account)) return; // UniqueId not replicated yet: try next frame.
        CheckedState = FHandle(*State);
        AccountOk = SaturnFreecam::Allowed(Account, Now);
        if (AccountOk) std::fprintf(stderr, "[SaturnUI] Freecam available: Shift+P\n");
    }
    if (!AccountOk) return;

    if (KeyPressed(PC, u"P") && (KeyDown(PC, u"LeftShift") || KeyDown(PC, u"RightShift"))) {
        if (Freecam.On) return FreecamOff("Shift+P");
        if (!FreecamOn(World, PC)) std::fprintf(stderr, "[SaturnUI] Freecam could not start\n");
        return;
    }
    if (!Freecam.On) return;
    if (!Freecam.Camera.Valid()) return FreecamOff("camera gone");

    SaturnFreecam::Input In;
    In.Forward = float(KeyDown(PC, u"W")) - float(KeyDown(PC, u"S"));
    In.Right = float(KeyDown(PC, u"D")) - float(KeyDown(PC, u"A"));
    In.Up = float(KeyDown(PC, u"SpaceBar")) - float(KeyDown(PC, u"LeftControl"));
    In.Fast = KeyDown(PC, u"LeftShift");
    In.Slow = KeyDown(PC, u"LeftAlt");
    FCall Mouse(PC, u"GetInputMouseDelta");
    if (Mouse.Invoke()) { In.MouseX = Mouse.Result<float>(u"DeltaX"); In.MouseY = Mouse.Result<float>(u"DeltaY"); }
    Freecam.View = SaturnFreecam::Look(Freecam.View, In.MouseX, In.MouseY);
    Freecam.At = SaturnFreecam::Move(Freecam.At, Freecam.View, In, Delta);
    FCall(Freecam.Camera.Object, u"K2_SetActorLocationAndRotation").Set(u"NewLocation", Freecam.At)
        .Set(u"NewRotation", Freecam.View).Set(u"bSweep", false).Set(u"bTeleport", true).Invoke();
    // Death, respawn or a spectator switch sends a new view target from the server: keep the freecam.
    FCall Current(PC, u"GetViewTarget");
    if (Current.Invoke() && Current.Result<void*>() != Freecam.Camera.Object) SetViewTarget(PC, Freecam.Camera.Object);
}

// ---- Kill show (MacKillFx.h): fireworks and lightning above one account each time it scores in LateGame Arena.
// Every client watches that player's replicated KillScore and plays the show locally, so everyone sees it.
constexpr const char16_t* KillFxLightning = u"/Game/Athena/Prototype/Blueprints/Cube/FX/P_Lightning_Strike_Player.P_Lightning_Strike_Player";
constexpr const char16_t* KillFxSky = u"/Game/Athena/Effects/Particles/Festivus/P_Festivus_Firework_Testing_v2.P_Festivus_Firework_Testing_v2";
constexpr const char16_t* KillFxBurst = u"/Game/Athena/Items/Consumables/FireworksMortar/P_Athena_FireworksMortar_Explosion.P_Athena_FireworksMortar_Explosion";
constexpr const char16_t* KillFxThunder = u"/Game/Athena/Sounds/LTMs/StormCap/StormCap_Lightning_Strike_Cue.StormCap_Lightning_Strike_Cue";
constexpr const char16_t* KillFxSkySound = u"/Game/Athena/Sounds/LTMs/Crucible/Crucible_Fireworks_01_Cue.Crucible_Fireworks_01_Cue";
constexpr const char16_t* KillFxBurstSound = u"/Game/Sounds/Fort_GamePlay_Sounds/Explosives/Firework_Mortar/Fireworks_Mortar_Expl_Cue.Fireworks_Mortar_Expl_Cue";

struct FKillFx {
    void* World = nullptr;
    FHandle Star;          // the account's PlayerState in this match
    int Kills = -1;        // last KillScore seen
    float NextSearch = 0;  // seconds until the roster is searched again
    float Time = -1, Before = -1; // show clock, -1 when idle
    SaturnKillFx::Vec At;
} KillFx;

void KillFxSound(void* World, const char16_t* Path, float Volume) {
    void* Sound = LoadObject(Path);
    if (!Sound) return;
    FCall(Default(u"/Script/Engine.Default__GameplayStatics"), u"PlaySound2D").Set(u"WorldContextObject", World).Set(u"Sound", Sound)
        .Set(u"VolumeMultiplier", Volume).Set(u"PitchMultiplier", 1.0f).Invoke();
}

void KillFxShot(void* World, const SaturnKillFx::Shot& Shot) {
    using SaturnKillFx::Kind;
    void* Template = LoadObject(Shot.What == Kind::Lightning ? KillFxLightning : Shot.What == Kind::SkyFirework ? KillFxSky : KillFxBurst);
    void* Statics = Default(u"/Script/Engine.Default__GameplayStatics");
    if (Template && Statics)
        FCall(Statics, u"SpawnEmitterAtLocation").Set(u"WorldContextObject", World).Set(u"EmitterTemplate", Template)
            .Set(u"Location", SaturnKillFx::Where(Shot, KillFx.At)).Set(u"Rotation", SaturnFreecam::Rot{})
            .Set(u"Scale", SaturnKillFx::Vec{Shot.Scale, Shot.Scale, Shot.Scale}).Set(u"bAutoDestroy", true)
            .Set(u"PoolingMethod", uint8_t(0)).Set(u"bAutoActivateSystem", true).Invoke();
    if (Shot.Sound)
        KillFxSound(World, Shot.What == Kind::Lightning ? KillFxThunder : Shot.What == Kind::SkyFirework ? KillFxSkySound : KillFxBurstSound,
            Shot.What == Kind::Burst ? 0.6f : 0.8f);
}

/** Where the show goes: above the star's pawn, else (pawn too far to be replicated) above the local camera. */
bool KillFxOrigin(void* World, SaturnKillFx::Vec& Out) {
    void** Pawn = PropertyOf<void*>(KillFx.Star.Object, u"PawnPrivate");
    if (Pawn && FHandle(*Pawn).Valid()) {
        FCall Location(*Pawn, u"K2_GetActorLocation");
        if (Location.Invoke()) { Out = Location.Result<SaturnKillFx::Vec>(); return true; }
    }
    void** Manager = PropertyOf<void*>(LocalController(World), u"PlayerCameraManager");
    if (!Manager || !FHandle(*Manager).Valid()) return false;
    FCall Location(*Manager, u"GetCameraLocation");
    if (!Location.Invoke()) return false;
    Out = Location.Result<SaturnKillFx::Vec>();
    return true;
}

void TickKillFx(void* World, float Delta, bool bGuestLateGame) {
    if (!SaturnKillFx::Enabled) { KillFx = {}; return; }
    if (!bGuestLateGame) { KillFx = {}; return; }
    if (KillFx.World != World) {
        KillFx = {}; KillFx.World = World;
        // Load once at the start of the match, not in the middle of a fight.
        for (const char16_t* Path : {KillFxLightning, KillFxSky, KillFxBurst, KillFxThunder, KillFxSkySound, KillFxBurstSound}) LoadObject(Path);
    }
    if (!(Delta > 0) || Delta > 0.25f) Delta = 1.f / 60.f;

    if (KillFx.Time >= 0) {
        const float Now = KillFx.Time + Delta;
        for (const auto& Shot : SaturnKillFx::Show)
            if (SaturnKillFx::Due(Shot, KillFx.Before, Now)) KillFxShot(World, Shot);
        KillFx.Before = Now;
        KillFx.Time = Now > SaturnKillFx::ShowSeconds ? -1.f : Now;
    }

    if (!KillFx.Star.Valid()) {
        KillFx.Star = {}; KillFx.Kills = -1;
        if ((KillFx.NextSearch -= Delta) > 0) return;
        KillFx.NextSearch = 1.f;
        auto* Roster = PropertyOf<FArrayView<void*>>(At<void*>(World, WorldGameStateOffset), u"PlayerArray");
        if (!Roster || !Roster->Data || Roster->Num < 1 || Roster->Num > Roster->Max || Roster->Num > 128) return;
        for (int i = 0; i < Roster->Num; ++i) {
            char Account[33];
            if (!FHandle(Roster->Data[i]).Valid() || !ReadAccountId(Roster->Data[i], Account) || !SaturnKillFx::IsStar(Account)) continue;
            KillFx.Star = FHandle(Roster->Data[i]);
            break;
        }
        if (!KillFx.Star.Valid()) return;
    }
    auto* Kills = PropertyOf<int32_t>(KillFx.Star.Object, u"KillScore");
    if (!Kills) return;
    const int Previous = KillFx.Kills;
    KillFx.Kills = *Kills;
    if (SaturnKillFx::NewKills(Previous, *Kills) == 0 || !KillFxOrigin(World, KillFx.At)) return;
    KillFx.Time = 0; KillFx.Before = -1;
    for (const auto& Shot : SaturnKillFx::Show)
        if (SaturnKillFx::Due(Shot, -1, 0)) KillFxShot(World, Shot);
    KillFx.Before = 0;
    std::fprintf(stderr, "[SaturnUI] Kill show (%d kills)\n", *Kills);
}

bool ReturnGuestToLobby(void* Controller) {
    // Same single FText parameter as AFortPlayerControllerAthena::ClientReturnToMainMenu.
    // A zero-filled FText crashes when Fortnite logs the reason. Borrow the engine's empty text.
    struct FTextView { void* Data; uint64_t SharedReference, FlagsAndPadding; };
    static_assert(sizeof(FTextView) == 0x18);
    static FTextView Empty{};
    if (!Empty.Data) {
        FCall GetEmpty(Default(u"/Script/Engine.Default__KismetTextLibrary"), u"GetEmptyText");
        if (!GetEmpty.Invoke()) return false;
        Empty = GetEmpty.Result<FTextView>();
        if (!Empty.Data) return false;
    }
    return FCall(Controller, u"ClientReturnToMainMenuWithTextReason").InvokeWithSingleArgument(Empty);
}

void TickGuestLobbyReturn(void* World, float DeltaSeconds) {
    if (!GuestNetwork.ShouldCheckLobbyReturn(DeltaSeconds)) return;
    // A spectator can leave without a pawn. Stop if the connection or controller went
    // away, and leave any network failure already reported by the game alone.
    void* Controller = IsGuestWorld(World) ? LocalController(World) : nullptr;
    static const uint64_t Disconnecting = Name(u"bIsDisconnecting");
    void* Flag = FHandle(Controller).Valid() ? FindProperty(ClassOf(Controller), Disconnecting) : nullptr;
    if (!Flag || At<int32_t>(Flag, PropertyElementSizeOffset) != 1) {
        GuestNetwork.LobbyReturn.Check(nullptr, false);
        return;
    }
    const auto Offset = At<int32_t>(Flag, PropertyOffsetOffset) + At<uint8_t>(Flag, BoolByteOffset);
    const bool Leaving = (At<uint8_t>(Controller, Offset) & At<uint8_t>(Flag, BoolFieldMaskOffset)) != 0;
    if (GuestNetwork.LobbyReturn.Check(Controller, Leaving))
        std::fprintf(stderr, "[SaturnUI] LateGame guest lobby return %s\n", ReturnGuestToLobby(Controller) ? "requested" : "unavailable");
}

void TickGuestNetwork(void* World) {
    static bool bChecked = false;
    if (!bChecked) {
        // Proof at every launch, before any match: the settings a guest will need are where this build keeps them.
        bChecked = true;
        std::fprintf(stderr, "[SaturnUI] Guest move cadence ready: %zu/%zu settings found\n", ApplyMoveCadence(false),
            std::size(FortMacGuestNetwork::MoveCadence));
    }
    // Each world is judged once (hosts and the Linux match server stop here at once).
    if (World == GuestNetwork.World && GuestNetwork.bDecided) return;
    const bool bGuest = World && IsGuestWorld(World);
    const auto Decision = GuestNetwork.Tick(World, bGuest, bGuest ? LateGameOf(World) : 0);
    if (Decision.bApplyCadence)
        std::fprintf(stderr, "[SaturnUI] This guest sends its moves 60 times a second (%zu/%zu settings)\n", ApplyMoveCadence(true),
            std::size(FortMacGuestNetwork::MoveCadence));
    if (Decision.GarbageCollection == FortMacGuestNetwork::EGarbageCollection::Keep) return;
    const bool bLateGame = Decision.GarbageCollection == FortMacGuestNetwork::EGarbageCollection::LateGame;
    const std::u16string Seconds = bLateGame ? std::u16string(FortMacGuestNetwork::LateGameSeconds)
        : FortMacGuestNetwork::RestoredSeconds(std::getenv("SATURN_PERFORMANCE_CVARS"));
    const bool bSet = SetConsoleVariable(FortMacGuestNetwork::GarbageCollectionVariable, Seconds.c_str());
    std::fprintf(stderr, "[SaturnUI] Garbage collection every %s s %s\n", Narrow(Seconds.c_str()),
        bSet ? (bLateGame ? "in this LateGame" : "again") : "could not be set");
}

void TickShaderRecord(void* World, float DeltaSeconds) {
    // The headless match server draws nothing.
    static const bool Headless = std::getenv("SATURN_PREPARED_CODE_ARENA") != nullptr;
    if (Headless) return;
    static FortMacShaderRecord::FState Record;
    const auto Action = Record.Tick(World, World && IsA(At<void*>(World, WorldGameStateOffset), AthenaGameStateClassRVA), DeltaSeconds);
    if (Action == FortMacShaderRecord::EAction::None) return;
    const bool bSave = Action == FortMacShaderRecord::EAction::Save;
    const bool bSet = SetConsoleVariable(FortMacShaderRecord::SaveVariable, bSave ? u"1" : u"0");
    if (bSave) std::fprintf(stderr, "[SaturnUI] This match's new shaders %s\n", bSet ? "are saved for the next launch" : "could not be saved");
}

// Ported outfit heroes take their attribute key and level data from the default
// native hero when registered (NativeMacMatch.cpp HeroAttributeInitKey), which can
// only find it: load it once here, outside any travel, and keep it from GC.
void TickHeroPreload(void* World) {
    static bool bDone = false;
    static int Frames = 0;
    if (bDone || !World || ++Frames < 120) return;
    bDone = true;
    void* Hero = LoadObject(u"/Game/Athena/Heroes/HID_001_Athena_Commando_F.HID_001_Athena_Commando_F");
    const int32_t Index = Hero ? At<int32_t>(Hero, ObjectIndexOffset) : -1;
    auto* Array = reinterpret_cast<uint8_t*>(Base + ObjectArrayRVA);
    if (!IsAlive(Hero, Index)) { std::fprintf(stderr, "[SaturnUI] Default hero not loaded\n"); return; }
    uint8_t* Item = (*reinterpret_cast<uint8_t***>(Array))[Index / ObjectsPerChunk] + size_t(Index % ObjectsPerChunk) * ObjectItemStride;
    __atomic_fetch_or(reinterpret_cast<uint32_t*>(Item + 8), InternalRootSet, __ATOMIC_SEQ_CST);
}

// ---- Build pose: the blueprint held up while building or editing, as in later seasons.
// The building and edit tools (DefaultBuildingTool, DefaultEditingTool) share the weapon
// anim set PaperBlueprint_AnimAsset. In 13.40 its poses are the empty-handed ones
// (M_NoWep_Relaxed, Pose_NoWep_Relaxed_CMF, Crouch_NoWep_CMM); the blueprint poses ship
// in the same pak but nothing uses them. Point the set at them, on this client, for
// every pawn it draws. Each pose is replaced only while it still holds the original.
constexpr const char16_t* BuildPoseAnimSet = u"/Game/Animation/Game/MainPlayer/AnimAssets/PaperBlueprint_AnimAsset.PaperBlueprint_AnimAsset";
constexpr const char16_t* BuildPoseStruct = u"/Script/FortniteGame.FortAnimInput_PlayerAnimAsset";
constexpr const char16_t* BuildPoseMale = u"/Game/Animation/Game/MainPlayer/Poses/Medium/Male/M_BluePrint_Edit.M_BluePrint_Edit";
constexpr const char16_t* BuildPoseFemale = u"/Game/Animation/Game/MainPlayer/Poses/Medium/Female/Pose_Blueprint_Edit_CMF.Pose_Blueprint_Edit_CMF";
constexpr const char16_t* BuildPoseCrouch = u"/Game/Animation/Game/MainPlayer/Poses/Medium/Male/Crouch_BluePrint_Edit_CMM.Crouch_BluePrint_Edit_CMM";
struct FBuildPoseSwap { const char16_t* Side; const char16_t* Field; const char16_t* Original; const char16_t* Pose; };
constexpr FBuildPoseSwap BuildPoseSwaps[] = {
    {u"MaleAnimAsset", u"TargetingPose", u"M_NoWep_Relaxed", BuildPoseMale},
    {u"MaleAnimAsset", u"CrouchTargetingPose", u"Crouch_NoWep_CMM", BuildPoseCrouch},
    {u"FemaleAnimAsset", u"TargetingPose", u"Pose_NoWep_Relaxed_CMF", BuildPoseFemale},
    {u"FemaleAnimAsset", u"CrouchTargetingPose", u"Crouch_NoWep_CMM", BuildPoseCrouch},
};

struct FBuildPose { FHandle Set; void* World = nullptr; float Wait = 0; } BuildPose;

/** Replaces the poses of a loaded set; returns how many now hold the blueprint. */
int PatchBuildPose(void* Set) {
    void* Struct = FindObject(BuildPoseStruct);
    if (!Set || !Struct) return 0;
    int Done = 0;
    for (const auto& Swap : BuildPoseSwaps) {
        void* Side = FindProperty(ClassOf(Set), Name(Swap.Side));
        void* Field = FindProperty(Struct, Name(Swap.Field));
        void* Pose = LoadObject(Swap.Pose);
        if (!Side || !Field || !Pose || At<int32_t>(Field, PropertyElementSizeOffset) != int32_t(sizeof(void*))) continue;
        void*& Slot = At<void*>(Set, uint32_t(At<int32_t>(Side, PropertyOffsetOffset) + At<int32_t>(Field, PropertyOffsetOffset)));
        if (Slot == Pose) { ++Done; continue; }
        if (!Slot || At<uint64_t>(Slot, ObjectNameOffset) != Name(Swap.Original)) continue;
        Slot = Pose;
        ++Done;
    }
    return Done;
}

void TickBuildPose(void* World, float Delta) {
    static const bool Headless = std::getenv("SATURN_PREPARED_CODE_ARENA") != nullptr;
    if (Headless || !World || !IsA(At<void*>(World, WorldGameStateOffset), AthenaGameStateClassRVA)) { BuildPose.World = nullptr; return; }
    if (BuildPose.World != World) { BuildPose.World = World; BuildPose.Wait = 0; }
    if (BuildPose.Set.Valid() || (BuildPose.Wait -= Delta) > 0) return;
    BuildPose.Wait = 2.f;
    // The building tool loads the set with the inventory; loading it here only comes first.
    void* Set = LoadObject(BuildPoseAnimSet);
    if (!Set) return;
    const int Done = PatchBuildPose(Set);
    BuildPose.Set = FHandle(Set);
    std::fprintf(stderr, "[SaturnUI] Build pose: %d/%zu blueprint poses\n", Done, std::size(BuildPoseSwaps));
}

#include "MacShopLayout.inl"

void SaturnEngineTick(void* Engine, float DeltaSeconds, bool bIdleMode) {
    FortMacEngineTickOriginal(Engine, DeltaSeconds, bIdleMode);
    static bool bTicking = false;
    if (bTicking || !Engine || Engine != *reinterpret_cast<void**>(Base + GlobalEngineRVA)) return;
    bTicking = true;
    void** Viewport = PropertyOf<void*>(Engine, u"GameViewport");
    void** WorldSlot = Viewport && *Viewport ? PropertyOf<void*>(*Viewport, u"World") : nullptr;
    void* World = WorldSlot ? *WorldSlot : nullptr;
    if (World) FortMacTickPerformance(DeltaSeconds);
    TickGuestNetwork(World);
    TickHeroPreload(World);
    TickLateGamePreload(World);
    TickShaderRecord(World, DeltaSeconds);
    TickSaturnUI(World, DeltaSeconds);
    ShopLayout::Tick(World, DeltaSeconds);
    TickDuoPanel(World, DeltaSeconds);
    // Share only the playlist decision for this frame. Each consumer validates its own handles.
    const bool bGuestLateGame = World && IsGuestWorld(World) && LateGameOf(World) == 1;
    TickSpectatorControls(World, DeltaSeconds, bGuestLateGame);
    TickFreecam(World, DeltaSeconds, bGuestLateGame);
    TickKillFx(World, DeltaSeconds, bGuestLateGame);
    TickBuildPose(World, DeltaSeconds);
    TickGuestLobbyReturn(World, DeltaSeconds);
    bTicking = false;
}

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
}

/** Called by NativeMacMatch.cpp's constructor once the executable is known to be the 13.40 Mac build. */
extern "C" __attribute__((visibility("hidden"))) void FortMacInstallSaturnBanners(uintptr_t ImageBase) {
    Base = ImageBase;
    auto* Entry = reinterpret_cast<uint8_t*>(Base + EngineTickRVA);
    if (std::memcmp(Entry, EngineTickEntry, sizeof(EngineTickEntry))) { std::fprintf(stderr, "[SaturnUI] Engine tick bytes do not match\n"); return; }
    FortMacEngineTickCallee = reinterpret_cast<void*>(Base + EngineTickCalleeRVA);
    FortMacEngineTickResume = reinterpret_cast<void*>(Base + EngineTickRVA + EngineTickResumeOffset);
    uint8_t Jump[sizeof(EngineTickEntry)];
    std::memset(Jump, 0x90, sizeof(Jump));
    Jump[0] = 0xff; Jump[1] = 0x25; std::memset(Jump + 2, 0, 4);
    const auto Target = reinterpret_cast<uintptr_t>(&SaturnEngineTick);
    std::memcpy(Jump + 6, &Target, sizeof(Target));
    if (!WriteCode(Entry, Jump, sizeof(Jump))) { std::fprintf(stderr, "[SaturnUI] Cannot route the engine tick\n"); return; }
    std::fprintf(stderr, "[SaturnUI] LateGame Arena Solo banner ready\n");
}

#pragma once

#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Core/Public/HAL/PlatformMisc.h"
#include "Runtime/Engine/Public/Engine/World.h"
#include "Runtime/CoreUObject/Public/UObject/UnrealRuntime.h"
#include <algorithm>
#include <map>
#include <vector>

// UWorld.Levels contains the levels added to the live world. Compare the whole
// pointer set: a level can replace another without changing ArrayNum.
class FFortLoadedLevelTracker
{
public:
    void Reset() { Levels.clear(); }
    bool Update(std::vector<FRemoteAddress> Current)
    {
        std::sort(Current.begin(), Current.end());
        if (Current.empty() || Current == Levels) return false;
        Levels = std::move(Current);
        return true;
    }
    bool Refresh(const UWorld& World)
    {
        const auto Array = World.GetObject().GetArrayProperty("Levels");
        if (!Array.Data || Array.ArrayNum <= 0 || Array.ArrayNum > Array.ArrayMax || Array.ArrayMax > 10000) return false;
        std::vector<FRemoteAddress> Current(Array.ArrayNum);
        return World.GetObject().GetRuntime().GetMemory().ReadRaw(Array.Data, Current.data(), Current.size() * sizeof(FRemoteAddress)) &&
            Update(std::move(Current));
    }
private:
    std::vector<FRemoteAddress> Levels;
};

// The Mac listen world loads the detailed map as authority, but retains the
// client's coarse foundation proxies over it. Keep normal engine LODActors;
// hide only FortHLODSMActor after every requested visible level is ready.
inline int32 RefreshApolloMapRendering(const UWorld& World, bool* bComplete = nullptr)
{
    if (bComplete) *bComplete = false;
#if FORT_PLATFORM_MAC
    if (!World || !World.GetAuthorityGameMode() || World.GetObject().GetName() != "Apollo_Terrain") return 0;
    const auto& Runtime = World.GetObject().GetRuntime();
    std::vector<FObjectHandle> VisibleProxies;
    for (const auto& Proxy : World.GetAllActorsOfClass(Runtime.FindClass("FortHLODSMActor")))
    {
        if (!Proxy.GetBoolProperty("bHidden")) VisibleProxies.push_back(Proxy);
    }
    if (VisibleProxies.empty()) { if (bComplete) *bComplete = true; return 0; }
    const auto Levels = World.GetObject().GetArrayProperty("StreamingLevels");
    if (Levels.ArrayNum == 0) return 0;
    for (int32 Index = 0; Index < Levels.ArrayNum; ++Index)
    {
        const auto Level = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Levels.Data + Index * sizeof(FRemoteAddress)));
        if (!Level || !Level.GetBoolProperty("bShouldBeLoaded") || !Level.GetBoolProperty("bShouldBeVisible")) continue;
        const auto Loaded = Level.GetObjectProperty("LoadedLevel");
        if (!Loaded || !Loaded.GetBoolProperty("bIsVisible")) return 0;
    }
    int32 Changed = 0;
    uint8 Hidden = 1;
    for (const auto& Proxy : VisibleProxies)
    {
        if (Proxy.InvokeFunction("SetActorHiddenInGame", &Hidden, sizeof(Hidden))) ++Changed;
    }
    if (bComplete) *bComplete = Changed == static_cast<int32>(VisibleProxies.size());
    return Changed;
#else
    return 0;
#endif
}

// A foundation pauses the dither of its level's LODActors when the level loads:
// MinDrawDistance 0 keeps the HLOD drawn over the level until it is shown. Only
// clients resume them, so the listen world drew the blurry HLOD of the warmup
// island and of the flood POIs at every distance. Resume each paused LODActor of
// a visible level; its own tick then restores the HLOD distance and stops.
inline int32 ResumeFoundationHLODTransitions(const UWorld& World, bool* bComplete = nullptr)
{
    if (bComplete) *bComplete = false;
#if FORT_PLATFORM_MAC
    if (!World || !World.GetAuthorityGameMode()) return 0;
    const auto& Runtime = World.GetObject().GetRuntime();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    if (Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID || Offsets.LODActorDrawDistanceReset == InvalidIndex) return 0;
    constexpr uint8 NeedsDrawDistanceReset = 0x8;
    int32 Paused = 0, Resumed = 0;
    uint8 bEnabled = 1;
    for (const auto& Actor : World.GetAllActorsOfClass(Runtime.FindClass("LODActor")))
    {
        if (!(Runtime.GetMemory().Read<uint8>(Actor.GetAddress() + Offsets.LODActorDrawDistanceReset) & NeedsDrawDistanceReset)) continue;
        ++Paused;
        const auto Level = Actor.GetOuter();
        if (Level && Level.GetBoolProperty("bIsVisible") && Actor.InvokeFunction("SetActorTickEnabled", &bEnabled, sizeof(bEnabled))) ++Resumed;
    }
    // A resumed HLOD clears its flag after the dither pause, so the next pass ends.
    if (bComplete) *bComplete = Paused == 0;
    return Resumed;
#else
    return 0;
#endif
}

// Runs a native client-only function whose entry returns on ROLE_Authority. The
// game thread is held, so nothing replicates the temporary ROLE_SimulatedProxy.
inline bool CallAsSimulatedProxy(const FObjectHandle& Actor, FRemoteAddress Function, const std::vector<uint64>& Arguments)
{
    constexpr uint8 RoleAuthority = 3, RoleSimulatedProxy = 1;
    const auto Role = Actor.GetProperty<uint8>("Role");
    if (Role != RoleAuthority || !Actor.SetProperty<uint8>("Role", RoleSimulatedProxy)) return false;
    auto& Bridge = Actor.GetRuntime().GetBridge();
    Bridge.CallFunction(Function, Arguments);
    const bool bCalled = Bridge.WasLastCallSuccessful();
    Actor.SetProperty<uint8>("Role", Role);
    return bCalled;
}

// A map location shows its POI name once its player's DiscoverabilityComponent marks
// the POI discovered. Clients build their map from the account's MCP discovery history,
// which SaturnFN accounts lack, and the authority's own visit detection never fired here
// (no POI was discovered in a 20-minute match), so every name stayed "???". The host
// reveals every POI for each tracked player once its entries exist: the entries replicate
// and a guest's client clears its "???" natively (PostReplicatedAdd/Change -> 0x2795af0).
// The listen player's controller is the authority itself, which never receives them, so
// RevealLocalLabels does that client step for its map.
class FFortMapDiscovery
{
public:
    void Reset()
    {
        Checked.clear();
        LabelEntries.clear();
        NextLabelScan = NextFullLabelScan = 0;
    }

    // Reveals the controllers' POIs. A controller whose entries are all discovered is
    // read again only every 30 s; one whose component is not populated yet, every call.
    int32 Reveal(const std::vector<FObjectHandle>& Controllers, uint64 Now)
    {
#if FORT_PLATFORM_MAC
        int32 Changed = 0;
        for (const auto& Controller : Controllers)
        {
            if (!Controller) continue;
            const auto Found = Checked.find(Controller.GetAddress());
            if (Found != Checked.end() && Now < Found->second) continue;
            const auto Component = Controller.GetObjectProperty("DiscoverabilityComponent");
            std::vector<uint8> Entries;
            FRemoteAddress Data = 0;
            if (!Component || !ReadEntries(Component, Entries, Data)) continue;
            int32 Missing = CountUndiscovered(Entries);
            if (Missing > 0 && DiscoverAll(Component) && ReadEntries(Component, Entries, Data))
            {
                const int32 Remaining = CountUndiscovered(Entries);
                Changed += Missing - Remaining;
                Missing = Remaining;
            }
            if (Missing == 0) Checked[Controller.GetAddress()] = Now + 30000;
        }
        if (Changed) UE_LOG_DISPLAY("Minimap", "Revealed " + std::to_string(Changed) + " map locations for the players");
        return Changed;
#else
        return 0;
#endif
    }

    // A map location keeps an undiscovered bit (bit 2 of +0x174, drawn "???") until the
    // client branch of the discovery update clears it: 0x2795af0 finds the location of the
    // entry's POI tag for this controller (0x3236c20, on the game state's map manager) and
    // clears that bit (0x322ed20). Do the same for each discovered entry of the listen
    // player. Locations are resolved again before each write: the manager may rebuild them.
    int32 RevealLocalLabels(const UWorld& World, const FObjectHandle& Controller, uint64 Now)
    {
#if FORT_PLATFORM_MAC
        if (!World || !Controller || Now < NextLabelScan) return 0;
        NextLabelScan = Now + 5000;
        const auto& Runtime = Controller.GetRuntime();
        const auto& Image = Runtime.GetImage();
        if (Image.GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return 0;
        const auto FindLocation = Image.GetBaseAddress() + FindMapLocationRVA;
        const auto ClearFlag = Image.GetBaseAddress() + ClearMapLocationFlagRVA;
        if (Image.FindDeclaredFunctionStart(FindLocation) != FindLocation || Image.FindDeclaredFunctionStart(ClearFlag) != ClearFlag) return 0;
        const auto GameState = World.GetGameState();
        const auto Manager = GameState ? GameState.GetObjectProperty("UIMapManager") : FObjectHandle();
        const auto Component = Controller.GetObjectProperty("DiscoverabilityComponent");
        std::vector<uint8> Entries;
        FRemoteAddress Data = 0;
        if (!Manager || !Component || !ReadEntries(Component, Entries, Data)) return 0;
        const int32 Count = static_cast<int32>(Entries.size() / Layout.Stride);
        const bool bFullScan = LabelEntries.empty() || Now >= NextFullLabelScan;
        std::vector<int32> Indices;
        if (bFullScan)
        {
            NextFullLabelScan = Now + 60000;
            for (int32 Index = 0; Index < Count; ++Index) Indices.push_back(Index);
        }
        else Indices = LabelEntries;
        auto& Bridge = Runtime.GetBridge();
        const auto& Memory = Runtime.GetMemory();
        std::vector<int32> Located;
        int32 Cleared = 0;
        for (const int32 Index : Indices)
        {
            if (Index >= Count || !IsDiscovered(Entries, Index)) continue;
            const auto Entry = Data + static_cast<FRemoteAddress>(Index) * Layout.Stride;
            const auto Location = Bridge.CallFunction(FindLocation, {Manager.GetAddress(), Entry + Layout.TagOffset, Controller.GetAddress()});
            if (!Bridge.WasLastCallSuccessful() || !Location) continue;
            Located.push_back(Index);
            constexpr uint8 UndiscoveredBit = 2;
            if (!(Memory.Read<uint8>(Location + MapLocationFlagsOffset) & (1u << UndiscoveredBit))) continue;
            Bridge.CallFunction(ClearFlag, {Location, UndiscoveredBit});
            Cleared += Bridge.WasLastCallSuccessful();
        }
        // Before the map manager builds its locations, nothing is found: scan everything again.
        if (bFullScan) LabelEntries = std::move(Located);
        if (Cleared) UE_LOG_DISPLAY("Minimap", "Named " + std::to_string(Cleared) + " discovered places on the local player's map");
        return Cleared;
#else
        return 0;
#endif
    }

private:
    static constexpr uintptr_t DiscoverAllAreasExecRVA = 0x431b6c0;
    static constexpr uintptr_t FindMapLocationRVA = 0x3236c20;
    static constexpr uintptr_t ClearMapLocationFlagRVA = 0x322ed20;
    static constexpr FRemoteAddress MapLocationFlagsOffset = 0x174;

    struct FLayout
    {
        bool bResolved = false;
        int32 EntriesOffset = 0, Stride = 0, TagOffset = 0, DiscoveredOffset = 0;
        uint8 DiscoveredMask = 0;
    };

    bool ResolveLayout(const FUnrealRuntime& Runtime)
    {
        if (Layout.bResolved) return true;
        if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return false;
        const auto ArrayType = Runtime.FindObject("/Script/FortniteGame.PoiDiscoverabilityDataArray");
        const auto EntryType = Runtime.FindObject("/Script/FortniteGame.PoiDiscoverabilityDataEntry");
        if (!ArrayType || !EntryType) return false;
        const auto EntriesField = Runtime.FindPropertyInStruct(ArrayType.GetAddress(), "Entries");
        const auto Discovered = Runtime.FindPropertyInStruct(EntryType.GetAddress(), "bDiscovered");
        const auto Tag = Runtime.FindPropertyInStruct(EntryType.GetAddress(), "POITag");
        const int32 Stride = Runtime.GetMemory().Read<int32>(EntryType.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        if (!EntriesField.IsValid() || !Discovered.IsValid() || !Tag.IsValid() || Stride <= 0 || Stride > 1024) return false;
        Layout = {true, EntriesField.Offset, Stride, Tag.Offset, Discovered.Offset + Discovered.ByteOffset, Discovered.FieldMask};
        return true;
    }

    // DiscoveredData.Entries in one read; Data receives the remote array address.
    bool ReadEntries(const FObjectHandle& Component, std::vector<uint8>& Entries, FRemoteAddress& Data)
    {
        const auto& Runtime = Component.GetRuntime();
        if (!ResolveLayout(Runtime)) return false;
        const auto Field = Component.GetPropertyAddress("DiscoveredData");
        const auto Array = Field ? Runtime.GetMemory().Read<FScriptArrayView>(Field + Layout.EntriesOffset) : FScriptArrayView();
        if (!Array.Data || Array.ArrayNum <= 0 || Array.ArrayNum > Array.ArrayMax || Array.ArrayNum > 4096) return false;
        Entries.resize(static_cast<size_t>(Array.ArrayNum) * Layout.Stride);
        Data = Array.Data;
        return Runtime.GetMemory().ReadRaw(Array.Data, Entries.data(), Entries.size());
    }

    bool IsDiscovered(const std::vector<uint8>& Entries, int32 Index) const
    {
        return (Entries[static_cast<size_t>(Index) * Layout.Stride + Layout.DiscoveredOffset] & Layout.DiscoveredMask) != 0;
    }

    int32 CountUndiscovered(const std::vector<uint8>& Entries) const
    {
        int32 Missing = 0;
        for (int32 Index = 0; Index < static_cast<int32>(Entries.size() / Layout.Stride); ++Index) Missing += !IsDiscovered(Entries, Index);
        return Missing;
    }

    static bool DiscoverAll(const FObjectHandle& Component)
    {
        const auto& Runtime = Component.GetRuntime();
        const auto Discover = Component.FindFunction("DiscoverAllAreas");
        if (!Discover || Runtime.GetMemory().ReadPointer(Discover.GetAddress() + Runtime.GetLayout().UFunction_ExecFunction) !=
            Runtime.GetImage().GetBaseAddress() + DiscoverAllAreasExecRVA) return false;
        // Like TossPickup, this native authority function is absorbed by the Mac
        // world's client callspace. Restore its flags after the call; it also marks
        // the native fast-array entries dirty, so guests receive them.
        const auto FlagsAddress = Discover.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags;
        const uint32 Flags = Runtime.GetMemory().Read<uint32>(FlagsAddress);
        if (!Runtime.GetMemory().Write<uint32>(FlagsAddress, Flags & ~4u)) return false;
        const bool bCalled = Component.InvokeFunctionHandle(Discover, nullptr, 0);
        Runtime.GetMemory().Write<uint32>(FlagsAddress, Flags);
        return bCalled;
    }

    FLayout Layout;
    std::map<FRemoteAddress, uint64> Checked;
    std::vector<int32> LabelEntries;
    uint64 NextLabelScan = 0, NextFullLabelScan = 0;
};

// The minimap and the full map (M) are set up by client code that skips the
// authority, where only a dedicated server ran it. The listen-server player's
// game state and flood actor are the authority, so both maps stayed black.
// Storm circles and their brushes come from the game state; the island image
// comes from the current flood level's textures, set on the map manager's MID.
class FFortLocalMinimap
{
public:
    void Reset()
    {
        bStormMaterials = false;
        AppliedWaterLevel = InvalidIndex;
        WaterSetup = FObjectHandle();
        NextIslandCheck = 0;
        IslandRetries = 0;
    }

    void Refresh(const UWorld& World)
    {
#if FORT_PLATFORM_MAC
        if (!World) return;
        const auto& Runtime = World.GetObject().GetRuntime();
        const auto& Image = Runtime.GetImage();
        const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
        if (Image.GetBuildIdentifier() != Offsets.MachObjectUUID || !Offsets.GameStateClientMapSetup || !Offsets.WaterFloodSetMinimapData) return;
        const auto GameState = World.GetGameState();
        if (!GameState || !GameState.GetObjectProperty("UIMapManager")) return;
        // Storm materials first: the setup may replace the map manager's material,
        // which drops a MID that already holds the island textures.
        if (!bStormMaterials)
        {
            const auto Setup = Image.GetBaseAddress() + Offsets.GameStateClientMapSetup;
            if (Image.FindDeclaredFunctionStart(Setup) != Setup) return;
            // It returns without a playlist; retry until the materials exist.
            CallAsSimulatedProxy(GameState, Setup, {GameState.GetAddress()});
            bStormMaterials = static_cast<bool>(GameState.GetObjectProperty("MinimapBackgroundMID"));
            if (!bStormMaterials) return;
            UE_LOG_DISPLAY("Minimap", "Storm circles prepared for the local player's maps");
        }
        if (!WaterSetup)
        {
            for (const auto& Actor : World.GetAllActorsOfClass(Runtime.FindClass("FortWaterFloodSetupActor")))
                if (Actor.GetArrayProperty("MinimapTextures").ArrayNum > 0) { WaterSetup = Actor; break; }
            if (!WaterSetup) return;
        }
        // The flood Blueprint picks MinimapTextures[CurrentWaterLevel] once the water is placed.
        const auto Level = WaterSetup.GetProperty<int32>("CurrentWaterLevel", InvalidIndex);
        const auto Textures = WaterSetup.GetArrayProperty("MinimapTextures");
        const auto Masks = WaterSetup.GetArrayProperty("MinimapDiscoveryMasks");
        if (!WaterSetup.GetBoolProperty("WaterHeightSet") || Level < 0 || Level >= Textures.ArrayNum || Level >= Masks.ArrayNum) return;
        const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
        if (Level == AppliedWaterLevel)
        {
            // SetMinimapData only starts an async load. Its completion (0x3f71040) sets
            // MapTexture on the MID the map manager has at that moment, and does nothing
            // when the game state or map manager isn't reachable yet; the map manager can
            // also build a new MapMaterialMID later. Either way the full map showed no
            // island (the world through a transparent map), so check and load again.
            if (Now < NextIslandCheck) return;
            NextIslandCheck = Now + IslandCheckIntervalMs;
            const auto Manager = GameState.GetObjectProperty("UIMapManager");
            const auto MID = Manager ? Manager.GetObjectProperty("MapMaterialMID") : FObjectHandle();
            if (MID && HasTextureParameter(MID, "MapTexture")) { IslandRetries = 0; return; }
            if (++IslandRetries > MaxIslandRetries) return;
            UE_LOG_WARNING("Minimap", std::string("The island map is missing from the ") + (MID ? "map material" : "map manager") +
                ", loading it again (attempt " + std::to_string(IslandRetries) + ")");
        }
        else IslandRetries = 0;
        const auto SetMinimapData = Image.GetBaseAddress() + Offsets.WaterFloodSetMinimapData;
        if (Image.FindDeclaredFunctionStart(SetMinimapData) != SetMinimapData) return;
        constexpr FRemoteAddress SoftObjectPtrSize = 0x28;
        if (!CallAsSimulatedProxy(WaterSetup, SetMinimapData,
            {WaterSetup.GetAddress(), Textures.Data + Level * SoftObjectPtrSize, Masks.Data + Level * SoftObjectPtrSize})) return;
        if (Level != AppliedWaterLevel) UE_LOG_DISPLAY("Minimap", "Loading the island map for flood level " + std::to_string(Level));
        AppliedWaterLevel = Level;
        // Give the async load time to finish before checking the material.
        NextIslandCheck = Now + IslandCheckIntervalMs;
#endif
    }

public:
    // Every FortPlayerControllerAthena of the world, for diagnostics (the match reveals its tracked players).
    static int32 RefreshDiscovery(const UWorld& World)
    {
        if (!World) return 0;
        FFortMapDiscovery Discovery;
        return Discovery.Reveal(World.GetAllActorsOfClass(World.GetObject().GetRuntime().FindClass("FortPlayerControllerAthena")),
            FPlatformMisc::GetTimeMilliseconds());
    }

private:
    // UMaterialInstance::TextureParameterValues holds a texture under that parameter name.
    static bool HasTextureParameter(const FObjectHandle& Material, std::string_view ParameterName)
    {
        const auto& Runtime = Material.GetRuntime();
        const auto ValueType = Runtime.FindObject("/Script/Engine.TextureParameterValue");
        const auto InfoType = Runtime.FindObject("/Script/Engine.MaterialParameterInfo");
        if (!ValueType || !InfoType) return false;
        const auto Info = Runtime.FindPropertyInStruct(ValueType.GetAddress(), "ParameterInfo");
        const auto Value = Runtime.FindPropertyInStruct(ValueType.GetAddress(), "ParameterValue");
        const auto Name = Runtime.FindPropertyInStruct(InfoType.GetAddress(), "Name");
        const int32 Stride = Runtime.GetMemory().Read<int32>(ValueType.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        if (!Info.IsValid() || !Value.IsValid() || !Name.IsValid() || Stride <= 0 || Stride > 256) return false;
        const auto Wanted = Runtime.FindName(ParameterName);
        if (Wanted.IsNone()) return false;
        const auto Values = Material.GetArrayProperty("TextureParameterValues");
        if (!Values.Data || Values.ArrayNum <= 0 || Values.ArrayNum > 256) return false;
        for (int32 Index = 0; Index < Values.ArrayNum; ++Index)
        {
            const auto Entry = Values.Data + static_cast<FRemoteAddress>(Index) * Stride;
            const auto EntryName = Runtime.GetMemory().Read<FName>(Entry + Info.Offset + Name.Offset);
            if (EntryName.ComparisonIndex == Wanted.ComparisonIndex && EntryName.Number == Wanted.Number)
                return Runtime.GetMemory().ReadPointer(Entry + Value.Offset) != 0;
        }
        return false;
    }

    static constexpr uint64 IslandCheckIntervalMs = 3000;
    static constexpr int32 MaxIslandRetries = 20;

    bool bStormMaterials = false;
    int32 AppliedWaterLevel = InvalidIndex;
    FObjectHandle WaterSetup;
    uint64 NextIslandCheck = 0;
    int32 IslandRetries = 0;
};

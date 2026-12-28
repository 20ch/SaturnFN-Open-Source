#include "FortniteGame/Public/Gameplay/FortLateGame.h"

#include "FortniteGame/Public/AI/FortAIWorldQuery.h"
#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Gameplay/FortLoot.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"

#include <algorithm>
#include <cmath>
#include <set>

void FFortLateGame::Initialize(FEngineRuntime& InEngine, const FortLateGame::FPlan& InPlan)
{
    Reset();
    Engine = &InEngine;
    UpdatePlan(InPlan);
}

void FFortLateGame::UpdatePlan(const FortLateGame::FPlan& InPlan)
{
    LastPlacementRoster.reset();
    Plan = InPlan;
    Scoreboard.clear();
    for (const auto& [Account, Player] : Plan.Players) Scoreboard[Account] = {Account, Player.Team, 0, 0};
}

void FFortLateGame::Reset()
{
    Definitions.clear(); Scoreboard.clear(); DamageDealt.clear(); EstimatedDamage.clear(); LastVitals.clear();
    CircleIndex = 0; StartingPlayers = 0; bStormStarted = false; bFirstCircleApplied = false;
    CircleHoldEnd = 0.0f; CircleShrinkEnd = 0.0f; NextSurgeTime = 0.0f; LastStormLog = 0;
    LastPlacementRoster.reset();
    SurgeHUD = {};
    SurgeDamageValues.clear();
    StormCap.reset();
    Display = FortLateGame::ESurgeDisplay::Clear;
    ReportCadence = {};
    Engine = nullptr;
}

int32 FFortLateGame::GetTeamOf(const std::string& AccountId) const
{
    const auto Player = Plan.Players.find(AccountId);
    return Player == Plan.Players.end() ? InvalidIndex : Player->second.Team;
}

FObjectHandle FFortLateGame::ResolveDefinition(const std::string& Path)
{
    if (!Engine) return {};
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto Found = Definitions.find(Path);
    // The external host does not own a GC reference in Fortnite. Warmup can outlast a collection, or the aircraft
    // phase can force one: never pass a cached address back to the game unless its object serial still matches.
    if (Found != Definitions.end())
    {
        if (Runtime.ResolveWeakObjectReference(Found->second.Reference) == Found->second.Object) return Found->second.Object;
        Definitions.erase(Found);
    }
    const auto Definition = FortAssets::LoadAssetPath(Runtime, Path, Runtime.FindClass("FortItemDefinition"));
    if (Definition) Definitions[Path] = {Definition, Runtime.ReadWeakObjectReference(Definition)};
    return Definition;
}

bool FFortLateGame::PreloadItems()
{
    if (!Engine) return false;
    std::set<std::string> Attempted;
    bool bComplete = true;
    for (const auto& [Account, Player] : Plan.Players)
    {
        for (const auto* Items : {&Player.Items, &Player.Ammo})
        {
            for (const auto& Item : *Items)
            {
                if (!Attempted.insert(Item.Path).second) continue;
                const auto Definition = ResolveDefinition(Item.Path);
                if (!Definition)
                {
                    UE_LOG_ERROR("LateGame", "The planned item " + Item.Path + " could not be loaded");
                    bComplete = false;
                    continue;
                }
            }
        }
    }
    UE_LOG_DISPLAY("LateGame", "Loaded " + std::to_string(Definitions.size()) + " planned items");
    return bComplete;
}

bool FFortLateGame::GrantInventory(const AFortPlayerControllerAthena& Controller, const std::string& AccountId)
{
    const auto Player = Plan.Players.find(AccountId);
    if (Player == Plan.Players.end()) return false;
    const FFortInventory Inventory(Controller);
    if (!Inventory.IsValid()) return false;
    bool bComplete = true;
    for (const auto& Item : Player->second.Items)
    {
        const auto Definition = ResolveDefinition(Item.Path);
        if (!Definition) { bComplete = false; continue; }
        const int32 Clip = FFortLoot::GetClipSize(Definition);
        if (Inventory.AddItem(Definition, Item.Count, Clip > 0 ? Clip : 0) <= 0)
        {
            UE_LOG_WARNING("LateGame", "Could not grant " + Item.Path);
            bComplete = false;
        }
    }
    for (const auto& Ammo : Player->second.Ammo)
    {
        const auto Definition = ResolveDefinition(Ammo.Path);
        if (!Definition || Inventory.AddItem(Definition, Ammo.Count) <= 0) bComplete = false;
    }
    for (const auto [Type, Count] : std::initializer_list<std::pair<EFortResourceType, int32>>{{EFortResourceType::Wood, Player->second.Wood},
        {EFortResourceType::Stone, Player->second.Stone}, {EFortResourceType::Metal, Player->second.Metal}})
    {
        // This is the plan's starting allocation, on a cleared inventory. The
        // tournament playlist's pickup limit (500) must not truncate it to 500.
        const auto Definition = Count > 0 ? Inventory.GetResourceDefinition(Type) : FObjectHandle();
        if (Count > 0 && (!Definition || !Inventory.GiveItem(Definition, Count, 1) || Inventory.GetResourceCount(Type) != Count))
        {
            UE_LOG_WARNING("LateGame", "Could not grant the planned " + std::to_string(Count) + " materials");
            bComplete = false;
        }
    }
    Inventory.Update();
    UE_LOG_DISPLAY("LateGame", AccountId.substr(0, 8) + " received the loadout " + Player->second.Loadout + (bComplete ? "" : " (incomplete)"));
    return bComplete;
}

std::optional<FVector> FFortLateGame::GetDropLocation(const FObjectHandle& WorldContext, const std::string& AccountId) const
{
    const auto Player = Plan.Players.find(AccountId);
    if (Player == Plan.Players.end()) return std::nullopt;
    const float X = Player->second.X, Y = Player->second.Y;
    // The island never reaches this high: the first hit going down is the ground under the spawn.
    const auto Ground = FortAI::Trace(WorldContext, FVector(X, Y, 60000.0f), FVector(X, Y, -5000.0f));
    const float GroundZ = Ground.bValid && Ground.bBlocking ? Ground.Point.Z : 0.0f;
    UE_LOG_DISPLAY("LateGame", AccountId.substr(0, 8) + " drops at " + std::to_string(static_cast<int32>(X)) + "," + std::to_string(static_cast<int32>(Y)) +
        " over ground " + std::to_string(static_cast<int32>(GroundZ)) + (Ground.bValid && Ground.bBlocking ? "" : " (no ground found)"));
    return FVector(X, Y, GroundZ + Plan.HeightCm);
}

void FFortLateGame::OpenGlider(const AFortPlayerControllerAthena& Controller) const
{
    AFortPlayerPawnAthena Pawn = Controller.GetPawn();
    if (!Pawn) return;
    // A free fall the player steers: the game opens the glider itself near the ground, which makes the few seconds to choose a landing.
    Pawn.SetCanBeDamaged(true);
    Pawn.ForceNetUpdate();
}

bool FFortLateGame::GetPlannedTiming(int32 NativePhase, float& HoldSeconds, float& ShrinkSeconds) const
{
    for (const auto& Circle : Plan.Circles)
    {
        if (Circle.Phase != NativePhase) continue;
        HoldSeconds = Circle.HoldSeconds;
        ShrinkSeconds = Circle.ShrinkSeconds;
        return true;
    }
    return false;
}

void FFortLateGame::LogStorm(const AFortGameModeAthena& GameMode, const AFortGameStateAthena& GameState)
{
    const auto Indicator = GameMode.GetObject().GetObjectProperty("SafeZoneIndicator");
    std::string Text = "Storm: active=" + std::to_string(GameMode.GetObject().GetBoolProperty("bSafeZoneActive")) +
        " paused=" + std::to_string(GameMode.GetObject().GetBoolProperty("bSafeZonePaused")) +
        " modePhase=" + std::to_string(GameMode.GetObject().GetProperty<int32>("SafeZonePhase", InvalidIndex)) +
        " statePhase=" + std::to_string(GameState.GetObject().GetProperty<uint8>("SafeZonePhase")) +
        " locations=" + std::to_string(GameMode.GetObject().GetArrayProperty("SafeZoneLocations").ArrayNum) +
        " now=" + std::to_string(GameState.GetServerWorldTimeSeconds());
    if (Indicator)
    {
        const auto Center = Indicator.GetProperty<FVector>("NextCenter", FVector());
        Text += " radius=" + std::to_string(Indicator.GetProperty<float>("Radius", 0.0f)) + " last=" + std::to_string(Indicator.GetProperty<float>("LastRadius", 0.0f)) +
            " next=" + std::to_string(Indicator.GetProperty<float>("NextRadius", 0.0f)) + " center=" + std::to_string(static_cast<int32>(Center.X)) + "," + std::to_string(static_cast<int32>(Center.Y)) +
            " start=" + std::to_string(Indicator.GetProperty<float>("SafeZoneStartShrinkTime", 0.0f)) + " finish=" + std::to_string(Indicator.GetProperty<float>("SafeZoneFinishShrinkTime", 0.0f));
    }
    UE_LOG_DISPLAY("LateGame", Text);
}

void FFortLateGame::ApplyCurrentCircle(const AFortGameModeAthena& GameMode, const AFortGameStateAthena& GameState)
{
    const auto Indicator = GameMode.GetObject().GetObjectProperty("SafeZoneIndicator");
    if (!Indicator || CircleIndex >= static_cast<int32>(Plan.Circles.size())) return;
    const auto& Circle = Plan.Circles[static_cast<size_t>(CircleIndex)];
    const float Now = GameState.GetServerWorldTimeSeconds();
    const float Hold = Now + Circle.HoldSeconds, Finish = Hold + Circle.ShrinkSeconds;
    const FVector Next(Circle.X, Circle.Y, 0.0f);
    if (CircleIndex == 0)
    {
        // The first circle is already there when players arrive, and still a little wider than its target.
        const float Starting = Circle.Radius * 1.35f;
        Indicator.SetProperty<float>("LastRadius", Starting);
        Indicator.SetProperty<FVector>("LastCenter", Next);
    }
    else
    {
        const auto& Previous = Plan.Circles[static_cast<size_t>(CircleIndex - 1)];
        Indicator.SetProperty<float>("LastRadius", Previous.Radius);
        Indicator.SetProperty<FVector>("LastCenter", FVector(Previous.X, Previous.Y, 0.0f));
    }
    Indicator.SetProperty<float>("NextRadius", Circle.Radius);
    Indicator.SetProperty<FVector>("NextCenter", Next);
    const size_t After = static_cast<size_t>(CircleIndex) + 1;
    if (After < Plan.Circles.size())
    {
        Indicator.SetProperty<float>("NextNextRadius", Plan.Circles[After].Radius);
        Indicator.SetProperty<FVector>("NextNextCenter", FVector(Plan.Circles[After].X, Plan.Circles[After].Y, 0.0f));
    }
    Indicator.SetProperty<float>("SafeZoneStartShrinkTime", Hold);
    Indicator.SetProperty<float>("SafeZoneFinishShrinkTime", Finish);
    CircleHoldEnd = Hold;
    CircleShrinkEnd = Finish;
    AFortGameStateAthena State = GameState;
    State.SetSafeZonePhase(static_cast<uint8>(Circle.Phase));
    GameMode.GetObject().SetProperty<int32>("SafeZonePhase", Circle.Phase);
    AActor(Indicator).ForceNetUpdate();
    UE_LOG_DISPLAY("LateGame", "Circle " + std::to_string(Circle.Phase) + ": radius " + std::to_string(static_cast<int32>(Circle.Radius)) + " at " +
        std::to_string(static_cast<int32>(Circle.X)) + "," + std::to_string(static_cast<int32>(Circle.Y)) + ", holds " + std::to_string(static_cast<int32>(Circle.HoldSeconds)) +
        " s, closes over " + std::to_string(static_cast<int32>(Circle.ShrinkSeconds)) + " s");
}

void FFortLateGame::StartStorm(const AFortGameModeAthena& GameMode, const AFortGameStateAthena& GameState, int32 InStartingPlayers)
{
    StartingPlayers = InStartingPlayers;
    const auto& Runtime = Engine->GetUnrealRuntime();
    AFortGameStateAthena State = GameState;
    State.SetSkipAircraft(true);
    // The game's own aircraft command, told not to spawn a bus: it opens the safe zones without one.
    const uint32 StartAircraftPhase = GetActiveBuildProfile().EngineOffsets.StartAircraftPhase;
    if (StartAircraftPhase != 0 && Runtime.GetImage().GetBuildIdentifier() == GetActiveBuildProfile().EngineOffsets.MachObjectUUID)
    {
        FGameThreadBridge& Bridge = Runtime.GetBridge();
        Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + StartAircraftPhase, {GameMode.GetAddress(), 1});
        if (!Bridge.WasLastCallSuccessful()) UE_LOG_WARNING("LateGame", "The native safe zone start did not complete");
    }
    BindStormCap(GameState.GetObject());
    if (!StormCap) UE_LOG_WARNING("LateGame", "Native StormCap binding unavailable; surge damage remains enabled");
    bStormStarted = true;
    bFirstCircleApplied = false;
    CircleIndex = 0;
    NextSurgeTime = GameState.GetServerWorldTimeSeconds() + Plan.GraceSeconds;
}

void FFortLateGame::Tick(const AFortGameModeAthena& GameMode, const AFortGameStateAthena& GameState)
{
    if (!bStormStarted) return;
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (Now - LastStormLog >= 30000) { LastStormLog = Now; LogStorm(GameMode, GameState); }
    // The game mode spawns its indicator a moment after the safe zones open.
    if (!bFirstCircleApplied)
    {
        if (!GameMode.GetObject().GetObjectProperty("SafeZoneIndicator")) return;
        bFirstCircleApplied = true;
        ApplyCurrentCircle(GameMode, GameState);
        return;
    }
    if (GameState.GetServerWorldTimeSeconds() < CircleShrinkEnd) return;
    if (CircleIndex + 1 >= static_cast<int32>(Plan.Circles.size())) return;
    ++CircleIndex;
    ApplyCurrentCircle(GameMode, GameState);
}

void FFortLateGame::SampleDamage(const std::vector<FLivePlayer>& Alive)
{
    // Snapshot scalar counters with the vitals. Never keep a pawn across ticks.
    std::vector<FRemoteAddress> NeedsEstimate;
    for (const auto& Player : Alive)
    {
        AFortPlayerPawnAthena Pawn = Player.Controller.GetPawn();
        if (!Pawn) continue;
        const float Total = Pawn.GetHealth() + Pawn.GetShield();
        const auto Key = Player.Controller.GetAddress();
        const auto Previous = LastVitals.find(Key);
        if (Previous != LastVitals.end() && Total < Previous->second)
        {
            const auto Damager = Player.Controller.GetObject().GetObjectProperty("LastDamager");
            if (Damager && Damager != Player.Controller.GetObject()) EstimatedDamage[Damager.GetAddress()] += Previous->second - Total;
        }
        LastVitals[Key] = Total;
        const float Native = Pawn.GetObject().GetProperty<float>("TotalPlayerDamageDealt");
        if (std::isfinite(Native) && Native > 0.0f) DamageDealt[Key] = Native;
        else NeedsEstimate.push_back(Key);
    }
    // A later victim in this same pass may still credit an earlier attacker.
    for (const auto Key : NeedsEstimate) DamageDealt[Key] = EstimatedDamage[Key];
}

void FFortLateGame::BindStormCap(const FObjectHandle& State)
{
    StormCap.reset();
    const auto Field = State.FindProperty("StormCapState");
    if (!Field.IsValid() || Field.ElementSize != 1 || Field.ArrayDim != 1 || !State.FindFunction("OnRep_StormCapState")) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto Enum = Runtime.FindObject("/Script/FortniteGame.EAthenaStormCapState");
    if (!Enum) return;
    // Mac 13.40 UEnum::Names, same layout as the project's MacReflectProbe enum command.
    const auto& Memory = Runtime.GetMemory();
    const auto Names = Memory.Read<FScriptArrayView>(Enum.GetAddress() + 0x40);
    if (!Names.Data || Names.ArrayNum < 3 || Names.ArrayNum > 64 || Names.ArrayMax < Names.ArrayNum) return;
    std::map<std::string, uint8> Values;
    for (int32 Index = 0; Index < Names.ArrayNum; ++Index)
    {
        const auto Entry = Names.Data + Index * 16;
        const auto Name = Runtime.GetNameString(Memory.Read<FName>(Entry));
        const auto Value = Memory.Read<int64>(Entry + 8);
        if (Value >= 0 && Value <= 255) Values[Name] = static_cast<uint8>(Value);
    }
    const auto Clear = Values.find("EAthenaStormCapState::Clear");
    const auto Warning = Values.find("EAthenaStormCapState::Warning");
    const auto Damaging = Values.find("EAthenaStormCapState::Damaging");
    if (Clear == Values.end() || Warning == Values.end() || Damaging == Values.end()) return;
    if (Clear->second == Warning->second || Clear->second == Damaging->second || Warning->second == Damaging->second) return;
    StormCap = FStormCapValues{Clear->second, Warning->second, Damaging->second};
}

void FFortLateGame::UpdateStormCap(const FObjectHandle& State, FortLateGame::ESurgeDisplay Next)
{
    using FortLateGame::ESurgeDisplay;
    if (!StormCap || Display == Next) return;
    const uint8 Value = Next == ESurgeDisplay::Warning ? StormCap->Warning :
        Next == ESurgeDisplay::Damaging ? StormCap->Damaging : StormCap->Clear;
    // GameState replicates the change. Each client runs its own OnRep and localized HUD.
    if (!State.SetProperty<uint8>("StormCapState", Value))
    {
        StormCap.reset();
        UE_LOG_WARNING("LateGame", "Could not update native StormCapState");
        return;
    }
    Display = Next;
    UE_LOG_DISPLAY("LateGame", "Native StormCapState=" + std::to_string(Value));
}

void FFortLateGame::TickSurge(const std::vector<FLivePlayer>& Alive, const AFortGameStateAthena& GameState, bool bEnded)
{
    if (!bStormStarted) return;
    if (bEnded || CircleIndex >= static_cast<int32>(Plan.Circles.size()))
        return UpdateStormCap(GameState.GetObject(), FortLateGame::ESurgeDisplay::Clear);
    const float WorldTime = GameState.GetServerWorldTimeSeconds();
    const size_t IndexNow = static_cast<size_t>(CircleIndex);
    const int32 Allowed = FortLateGame::SurgeAllowedAlive(Plan.SurgeRules, Plan.Circles[IndexNow].Phase, StartingPlayers);
    const int32 NextAllowed = bFirstCircleApplied && IndexNow + 1 < Plan.Circles.size()
        ? FortLateGame::SurgeAllowedAlive(Plan.SurgeRules, Plan.Circles[IndexNow + 1].Phase, StartingPlayers) : INT_MAX;
    const auto Next = FortLateGame::SurgeDisplay(Display, static_cast<int32>(Alive.size()),
        Allowed, NextAllowed, CircleShrinkEnd - WorldTime, WorldTime >= NextSurgeTime);
    const bool Due = WorldTime >= NextSurgeTime;
    if (Due) NextSurgeTime = WorldTime + Plan.SurgeIntervalSeconds;
    if (Next == FortLateGame::ESurgeDisplay::Clear)
        return UpdateStormCap(GameState.GetObject(), Next);
    auto& Damage = SurgeDamageValues;
    Damage.clear();
    Damage.reserve(Alive.size());
    for (const auto& Player : Alive)
    {
        const auto Dealt = DamageDealt.find(Player.Controller.GetAddress());
        Damage.push_back(Dealt == DamageDealt.end() ? 0.0f : Dealt->second);
    }
    // Publish even between hits and while StormCapState is unchanged. Use the
    // same individual ranking as the actual targets, including in LateGame Duo.
    if (StormCap)
    {
        const int32 Cap = static_cast<int32>(Alive.size()) > Allowed ? Allowed : NextAllowed;
        SurgeHUD.Refresh(Damage, Cap);
        const auto Bounds = SurgeHUD.Bounds;
        const auto World = GameState.GetObject();
        const auto& Scores = SurgeHUD.Scores;
        const auto Field = World.FindProperty("DamageForStormCapMarking");
        if (Field.IsValid() && Field.ArrayDim == 1 && Field.ElementSize == sizeof(Bounds) &&
            World.GetProperty<FortLateGame::FSurgeThreshold>("DamageForStormCapMarking") != Bounds)
            World.SetProperty("DamageForStormCapMarking", Bounds);
        for (size_t I = 0; I < Alive.size(); ++I)
        {
            const auto State = Alive[I].Controller.GetPlayerState().GetObject();
            if (!State) continue;
            const auto PlayerField = State.FindProperty("TeamAverageDamageDealt");
            const uint16 Score = Scores[I];
            if (PlayerField.IsValid() && PlayerField.ArrayDim == 1 && PlayerField.ElementSize == sizeof(Score) &&
                State.GetProperty<uint16>("TeamAverageDamageDealt") != Score)
                State.SetProperty<uint16>("TeamAverageDamageDealt", Score);
        }
    }
    UpdateStormCap(GameState.GetObject(), Next);
    if (!Due) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    for (const size_t Index : FortLateGame::SurgeTargets(Damage, Allowed))
    {
        const auto& Target = Alive[Index];
        AFortPlayerPawnAthena Pawn = Target.Controller.GetPawn();
        if (!Pawn) continue;
        const auto After = FortLateGame::ApplySurge({Pawn.GetHealth(), Pawn.GetShield()}, Plan.SurgeDamage);
        const auto State = Target.Controller.GetPlayerState().GetObject();
        State.SetProperty<uint8>("StormSurgeEffectCount", static_cast<uint8>(State.GetProperty<uint8>("StormSurgeEffectCount") + 1));
        State.InvokeFunction("OnRep_StormSurgeEffectCount");
        Pawn.GetObject().InvokeFunction("OnReceivedStormSurgeDamage");
        // This drop is environmental, even if LastDamager still points to an opponent.
        LastVitals[Target.Controller.GetAddress()] = After.Health + After.Shield;
        Pawn.SetShield(After.Shield);
        if (After.Health > 0.0f) Pawn.SetHealth(After.Health);
        else
        {
            // The game's own death, so the elimination, its feed and the drop of items all follow.
            struct { FName DeathReason; FRemoteAddress Controller = InvalidRemoteAddress; FRemoteAddress Causer = InvalidRemoteAddress; } Kill;
            Kill.DeathReason = Runtime.CreateName("Gameplay.Damage.Environment.StormSurge");
            Pawn.GetObject().InvokeFunction("ForceKill", &Kill, sizeof(Kill));
        }
        UE_LOG_DISPLAY("LateGame", "Storm Surge hits " + Target.AccountId.substr(0, 8));
    }
}

void FFortLateGame::OnElimination(const FObjectHandle& KillerState)
{
    if (!KillerState || KillerState.GetBoolProperty("bIsABot")) return;
    const std::string Account = AFortPlayerStateAthena(KillerState).GetAccountId();
    const auto Row = Scoreboard.find(Account);
    if (Row != Scoreboard.end()) { ++Row->second.Kills; ReportCadence.MarkChanged(); }
    const auto Controller = KillerState.GetObjectProperty("Owner");
    if (!Controller || !Controller.IsA("PlayerController")) return;
    AFortPlayerPawnAthena Pawn = AFortPlayerControllerAthena(Controller).GetPawn();
    // A downed killer (their victim bled out) gets the elimination, not the health: only a teammate gets them up.
    if (!Pawn || Plan.SiphonAmount <= 0.0f || Pawn.GetObject().GetBoolProperty("bIsDBNO")) return;
    const auto Profile = GetActiveBuildProfile();
    const auto After = FortLateGame::ApplySiphon({Pawn.GetHealth(), Pawn.GetShield()}, Plan.SiphonAmount, Profile.MaxHealth, Profile.MaxShield);
    Pawn.SetHealth(After.Health);
    Pawn.SetShield(After.Shield);
    UE_LOG_DISPLAY("LateGame", "Siphon: " + Account.substr(0, 8) + " is now at " + std::to_string(static_cast<int32>(After.Health)) + "+" + std::to_string(static_cast<int32>(After.Shield)));
}

void FFortLateGame::SetPlace(const std::string& AccountId, int32 Place)
{
    const auto Row = Scoreboard.find(AccountId);
    if (Row != Scoreboard.end() && Row->second.Place == 0 && Place != 0)
    {
        Row->second.Place = Place;
        ReportCadence.MarkChanged();
    }
}

void FFortLateGame::MarkWinners(int32 PlanTeam)
{
    for (auto& [Account, Row] : Scoreboard)
        if (Row.Team == PlanTeam && Row.Place == 0) { Row.Place = 1; ReportCadence.MarkChanged(); }
}

void FFortLateGame::UpdatePlaces(const std::vector<FLivePlayer>& Alive)
{
    // Places only transition from zero to assigned until UpdatePlan or Reset.
    // Compare full IDs, not counts: a departure and join can share a tick.
    if (LastPlacementRoster && std::equal(Alive.begin(), Alive.end(),
        LastPlacementRoster->begin(), LastPlacementRoster->end(),
        [](const FLivePlayer& Player, const std::string& Id) { return Player.AccountId == Id; })) return;
    auto& Roster = LastPlacementRoster.emplace();
    Roster.reserve(Alive.size());
    std::vector<int32> AliveTeams;
    AliveTeams.reserve(Alive.size());
    for (const auto& Player : Alive)
    {
        Roster.push_back(Player.AccountId);
        const int32 Team = GetTeamOf(Player.AccountId);
        if (Team != InvalidIndex && std::find(AliveTeams.begin(), AliveTeams.end(), Team) == AliveTeams.end()) AliveTeams.push_back(Team);
    }
    // Teams the host saw eliminated got the game's own place (SetPlace). What is left has left the match: each team its own place.
    std::vector<int32> Departed;
    for (const auto& [Account, Row] : Scoreboard)
        if (Row.Place == 0 && std::find(AliveTeams.begin(), AliveTeams.end(), Row.Team) == AliveTeams.end() &&
            std::find(Departed.begin(), Departed.end(), Row.Team) == Departed.end()) Departed.push_back(Row.Team);
    int32 Place = FortLateGame::PlaceOfEliminatedTeam(static_cast<int32>(AliveTeams.size() + Departed.size()) - 1);
    for (const int32 Team : Departed)
    {
        for (auto& [Account, Row] : Scoreboard)
            if (Row.Team == Team && Row.Place == 0) { Row.Place = Place; ReportCadence.MarkChanged(); }
        --Place;
    }
}

std::optional<std::string> FFortLateGame::TakeReport(bool bFinal)
{
    // The table goes out as it changes, not only at the end: if this host quits, the VPS still settles what was played.
    if (Scoreboard.empty() || !bStormStarted) return std::nullopt;
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (!ReportCadence.IsDue(Now, bFinal)) return std::nullopt;
    std::vector<FortLateGame::FScoreRow> Rows;
    Rows.reserve(Scoreboard.size());
    for (const auto& [Account, Row] : Scoreboard) Rows.push_back(Row);
    auto Report = FortLateGame::ScoreboardJson(Plan.PlanHash, bFinal, "ok", Rows);
    ReportCadence.DidReport(Now, bFinal);
    if (!bFinal) return Report;
    UE_LOG_DISPLAY("LateGame", "Final table: " + Report);
    return Report;
}

void FFortLateGameObserver::Initialize(FEngineRuntime& InEngine, const FortLateGame::FPlan& InPlan)
{
    Engine = &InEngine;
    Plan = InPlan;
    Inventory = "unknown"; LastReport.clear(); LastSample = 0; InventorySeen = 0;
}

std::optional<std::string> FFortLateGameObserver::Tick(const AFortGameStateAthena& GameState, const FObjectHandle& LocalController)
{
    const uint64 Now = FPlatformMisc::GetTimeMilliseconds();
    if (!Engine || !GameState || Now - LastSample < 2000) return std::nullopt;
    LastSample = Now;
    const auto& Runtime = Engine->GetUnrealRuntime();
    // Inventory first: once the planned items are arriving, give them a moment, then compare once.
    if (Inventory == "unknown" && LocalController)
    {
        const FFortInventory Items{AFortPlayerControllerAthena(LocalController)};
        int32 Found = 0;
        if (Items.IsValid())
        {
            // Read each replicated entry once per sample, rather than once for every planned item.
            std::map<std::string, int32> Counts;
            const int32 ItemCount = Items.GetItemCount();
            for (int32 Index = 0; Index < ItemCount; ++Index)
            {
                const auto Entry = Items.GetItemAt(Index);
                if (Entry.ItemDefinition) Counts[Entry.ItemDefinition.GetName()] += Entry.Count;
            }
            const auto Count = [&](const FortLateGame::FItem& Wanted) {
                const auto Item = Counts.find(Wanted.Path);
                return Item == Counts.end() ? 0 : Item->second;
            };
            for (const auto& Wanted : Plan.GuestItems) if (Count(Wanted) > 0) ++Found;
            if (Found && !InventorySeen) InventorySeen = Now;
            if (InventorySeen && Now - InventorySeen >= 4000)
            {
                const bool bAll = std::all_of(Plan.GuestItems.begin(), Plan.GuestItems.end(), [&](const auto& Wanted) { return Count(Wanted) >= Wanted.Count; });
                Inventory = bAll ? "ok" : "mismatch";
                if (!bAll) UE_LOG_WARNING("LateGame", "This player's inventory differs from the plan");
            }
        }
    }
    std::vector<FortLateGame::FScoreRow> Rows;
    const auto Players = GameState.GetObject().GetArrayProperty("PlayerArray");
    for (int32 Index = 0; Index < Players.ArrayNum && Index < 128; ++Index)
    {
        const auto PlayerState = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Players.Data + Index * sizeof(FRemoteAddress)));
        if (!PlayerState || PlayerState.GetBoolProperty("bIsABot")) continue;
        const std::string Account = AFortPlayerStateAthena(PlayerState).GetAccountId();
        if (!FortSessionAdmission::IsAccountId(Account)) continue;
        Rows.push_back({Account, 0, PlayerState.GetProperty<int32>("KillScore", 0), PlayerState.GetProperty<int32>("Place", 0)});
    }
    if (Rows.empty()) return std::nullopt;
    std::sort(Rows.begin(), Rows.end(), [](const auto& A, const auto& B) { return A.AccountId < B.AccountId; });
    const bool bFinal = GameState.GetGamePhase() == EAthenaGamePhase::EndGame;
    auto Report = FortLateGame::ScoreboardJson(Plan.PlanHash, bFinal, Inventory, Rows);
    if (Report == LastReport) return std::nullopt;
    LastReport = Report;
    return Report;
}

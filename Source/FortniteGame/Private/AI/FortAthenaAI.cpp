#include "FortniteGame/Public/AI/FortAthenaAI.h"
#include "FortniteGame/Public/AI/FortAIPlayerRules.h"
#include "FortniteGame/Public/Athena/FortGameModeAthena.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"
#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"
#include "FortniteGame/Public/Gameplay/FortMapPopulation.h"

namespace
{
    constexpr int32 AITeamIndex = 78;
}

void FFortAIDirector::Initialize(FEngineRuntime& InEngineRuntime, const FPlayerBootstrapSettings& InPlayerSettings)
{
    EngineRuntime = &InEngineRuntime;
    PlayerSettings = InPlayerSettings;

    AbilityGrantor.Initialize(InEngineRuntime);
    Reset();
}

void FFortAIDirector::Reset()
{
    SpawnedAI.clear();
    bLoggedUnsupported = false;
    bSubsystemsReady = false;
    NativeBotData = {};
    PendingPlayerBots = QueuedBotsSpawned = 0;
    PlayerBotStarts.clear();
    LastAircraftLocation = FVector();
    Behavior.Reset();
}

void FFortAIDirector::SetSeed(uint64 DirectorSeed, uint64 BehaviorSeed)
{
    RandomStream = FRandomStream(DirectorSeed);
    Behavior.SetSeed(BehaviorSeed);
}

void FFortAIDirector::SetSpawnLocationProvider(std::function<FVector()> Provider)
{
    SpawnLocationProvider = std::move(Provider);
}

bool FFortAIDirector::IsSupported() const
{
    if (EngineRuntime == nullptr || !GetActiveBuildProfile().AI.IsSupported())
    {
        return false;
    }

    return ResolveBotPawnClass().IsValid() && ResolveBotControllerClass().IsValid();
}

std::string FFortAIDirector::DescribeSupport() const
{
    const FAIProfile& AI = GetActiveBuildProfile().AI;

    if (!AI.IsSupported())
    {
        return "This build profile declares no bot classes, so bots and bosses are unavailable";
    }

    if (!ResolveBotPawnClass())
    {
        return "The bot pawn class " + AI.BotPawnClassPath + " was not found in the running build";
    }

    return "Bot support is available";
}

FObjectHandle FFortAIDirector::ResolveBotPawnClass() const
{
    const FAIProfile& AI = GetActiveBuildProfile().AI;

    if (AI.BotPawnClassPath.empty() || EngineRuntime == nullptr)
    {
        return FObjectHandle();
    }

#if FORT_PLATFORM_MAC
    return EngineRuntime->GetUnrealRuntime().FindClass(AI.BotPawnClassPath);
#else
    return EngineRuntime->GetUnrealRuntime().FindOrLoadObject(AI.BotPawnClassPath);
#endif
}

FObjectHandle FFortAIDirector::ResolveBotControllerClass() const
{
    const FAIProfile& AI = GetActiveBuildProfile().AI;

    if (AI.BotControllerClassPath.empty() || EngineRuntime == nullptr)
    {
        return FObjectHandle();
    }

#if FORT_PLATFORM_MAC
    return EngineRuntime->GetUnrealRuntime().FindClass(AI.BotControllerClassPath);
#else
    return EngineRuntime->GetUnrealRuntime().FindOrLoadObject(AI.BotControllerClassPath);
#endif
}

bool FFortAIDirector::SetupSubsystems()
{
    if (bSubsystemsReady)
    {
        return true;
    }

    if (EngineRuntime == nullptr)
    {
        return false;
    }

    const UWorld World = EngineRuntime->GetWorld();
    if (!World)
    {
        return false;
    }

    const FUnrealRuntime& Runtime = EngineRuntime->GetUnrealRuntime();
    const FAIProfile& AI = GetActiveBuildProfile().AI;

    AFortGameModeAthena GameMode(World.GetAuthorityGameMode());
    if (!GameMode)
    {
        return false;
    }

    const FObjectHandle GameState = World.GetGameState();

#if FORT_PLATFORM_MAC
    // Apollo's MANG spawners already use this manager and its mutator. Creating
    // another one for Phoebe disconnects the original population from it.
    bSubsystemsReady = static_cast<bool>(FFortMapPopulation::EnsureBotManager(*EngineRuntime, World));
    return bSubsystemsReady;
#endif

    const FObjectHandle ServerBotManagerClass = Runtime.FindClass(AI.ServerBotManagerClassPath);
    if (ServerBotManagerClass)
    {
        const FObjectHandle BotManager = EngineRuntime->SpawnObject(ServerBotManagerClass, World.GetTransientPackage());

        if (BotManager)
        {
            BotManager.SetObjectProperty("CachedGameMode", GameMode.GetObject());
            BotManager.SetObjectProperty("CachedGameState", GameState);

            const FObjectHandle BotMutatorClass = Runtime.FindClass(AI.BotMutatorClassPath);
            if (BotMutatorClass)
            {
                const FObjectHandle BotMutator = World.SpawnActor(BotMutatorClass, FTransform(), FObjectHandle());
                if (BotMutator)
                {
                    BotMutator.SetObjectProperty("ServerBotManagerClass", ServerBotManagerClass);
                    BotMutator.SetObjectProperty("CachedGameMode", GameMode.GetObject());
                    BotMutator.SetObjectProperty("CachedGameState", GameState);

                    BotManager.SetObjectProperty("CachedBotMutator", BotMutator);
                }
            }

            GameMode.GetObject().SetObjectProperty("ServerBotManager", BotManager);
            UE_LOG_DISPLAY("AI", "Server bot manager is ready");
        }
    }
    else
    {
        UE_LOG_WARNING("AI", "Server bot manager class " + AI.ServerBotManagerClassPath + " was not found");
    }

    const FObjectHandle AIDirectorClass = Runtime.FindClass(AI.AIDirectorClassPath);
    if (AIDirectorClass)
    {
        const FObjectHandle Director = World.SpawnActor(AIDirectorClass, FTransform(), FObjectHandle());
        if (Director)
        {
            Director.InvokeFunction("Activate");
            GameMode.GetObject().SetObjectProperty("AIDirector", Director);
            AIDirectorHandle = Director.GetAddress();

            UE_LOG_DISPLAY("AI", "AI director is active");
        }
    }
    else
    {
        UE_LOG_WARNING("AI", "AI director class " + AI.AIDirectorClassPath + " was not found");
    }

    bSubsystemsReady = true;
    return true;
}

std::map<std::string, FObjectHandle> FFortAIDirector::PickBotCosmetics() const
{
    std::map<std::string, FObjectHandle> Combo;
#if FORT_PLATFORM_MAC
    if (EngineRuntime == nullptr) return Combo;
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    // Lobbies mix outfits with and without backpacks, and not everyone has a contrail.
    const std::tuple<std::string, const char*, float> Members[] = {
        {"Character", "AthenaCharacterItemDefinition", 1.0f}, {"Backpack", "AthenaBackpackItemDefinition", 0.7f},
        {"Pickaxe", "AthenaPickaxeItemDefinition", 1.0f}, {"Glider", "AthenaGliderItemDefinition", 1.0f},
        {"SkyDiveContrail", "AthenaSkyDiveContrailItemDefinition", 0.5f},
    };
    for (const auto& [Member, ClassName, Chance] : Members)
    {
        const auto Pool = PlayerSettings.BotCosmeticPaths.find(Member);
        if (Pool == PlayerSettings.BotCosmeticPaths.end() || Pool->second.empty() || !RandomStream.RandomChance(Chance)) continue;
        // A few items fail to load or lack what dresses or arms a bot; try others.
        for (int32 Attempt = 0; Attempt < 3; ++Attempt)
        {
            const auto& Path = Pool->second[static_cast<size_t>(RandomStream.RandomRange(0, static_cast<int32>(Pool->second.size())))];
            const auto Item = FortAssets::LoadAssetPath(Runtime, Path, Runtime.FindClass(ClassName));
            if (!Item || (Member == "Character" && !Item.GetObjectProperty("HeroDefinition")) ||
                (Member == "Pickaxe" && !Item.GetObjectProperty("WeaponDefinition").IsA("FortWeaponMeleeItemDefinition"))) continue;
            Combo[Member] = Item;
            break;
        }
    }
#endif
    return Combo;
}

FVector FFortAIDirector::ChooseSpawnLocation(const FFortAIDefinition& Definition) const
{
    if (Definition.HasExplicitSpawnLocation())
    {
        return Definition.SpawnLocation;
    }

    if (SpawnLocationProvider)
    {
        return SpawnLocationProvider();
    }

    return GetActiveBuildProfile().FallbackSpawnLocation;
}

void FFortAIDirector::RegisterWithDirector(const FObjectHandle& Pawn) const
{
    if (AIDirectorHandle == InvalidRemoteAddress || !Pawn || EngineRuntime == nullptr)
    {
        return;
    }

    const FObjectHandle Director = EngineRuntime->GetUnrealRuntime().MakeHandle(AIDirectorHandle);
    if (!Director)
    {
        return;
    }

    Director.InvokeFunction("ForceNetUpdate");
}

void FFortAIDirector::ApplyDefaultAbilitySets(const FObjectHandle& Pawn) const
{
    if (!Pawn)
    {
        return;
    }

    const FScriptArrayView AbilitySets = Pawn.GetArrayProperty("DefaultGameplayAbilitySets");

    for (int32 Index = 0; Index < AbilitySets.ArrayNum; ++Index)
    {
        const FObjectHandle AbilitySet = Pawn.GetArrayElementAsObject("DefaultGameplayAbilitySets", Index);
        if (!AbilitySet)
        {
            continue;
        }

        struct FAddFortAbilitySetParameters
        {
            FRemoteAddress AbilitySet = InvalidRemoteAddress;
        } Parameters;

        Parameters.AbilitySet = AbilitySet.GetAddress();
        Pawn.InvokeFunction("AddFortAbilitySet", &Parameters, sizeof(Parameters));
    }
}

FSpawnedAI FFortAIDirector::SpawnAI(const FFortAIDefinition& Definition, int32 TeamIndex) const
{
    FSpawnedAI Result;

    if (!IsSupported())
    {
        if (!bLoggedUnsupported)
        {
            bLoggedUnsupported = true;
            UE_LOG_WARNING("AI", DescribeSupport());
        }

        return Result;
    }

    const UWorld World = EngineRuntime->GetWorld();
    if (!World)
    {
        return Result;
    }

    FVector SpawnLocation = ChooseSpawnLocation(Definition);
#if FORT_PLATFORM_MAC
    // Some warmup starts have no floor yet (water, or a building still streaming
    // in): a bot spawned there drops into the sea and swims in place.
    for (int32 Attempt = 0; Attempt < 8 && !Definition.HasExplicitSpawnLocation(); ++Attempt)
    {
        const auto Floor = FortAI::Trace(World.GetObject(), SpawnLocation + FVector(0, 0, 100), SpawnLocation - FVector(0, 0, 300));
        if (Floor.bValid && Floor.bBlocking && Floor.Normal.Z > 0.55f) break;
        SpawnLocation = ChooseSpawnLocation(Definition);
    }
#endif
    const FTransform SpawnTransform = FTransform::FromLocation(SpawnLocation);

#if FORT_PLATFORM_MAC
    // The retained manager creates and configures the actual Phoebe controller,
    // skill sets and behavior tree. A generic pawn alone is not a functioning bot.
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    const auto Manager = FFortMapPopulation::EnsureBotManager(*EngineRuntime, World);
    if (!Manager) return Result;
    if (!NativeBotData)
    {
        NativeBotData = EngineRuntime->SpawnObject(Runtime.FindClass("FortAthenaAIBotCustomizationData"), World.GetAuthorityGameMode());
        const auto Default = Runtime.GetClassDefaultObject(ResolveBotControllerClass().GetName());
        if (!NativeBotData || !Default || !NativeBotData.SetObjectProperty("PawnClass", ResolveBotPawnClass())) return Result;
        NativeBotData.SetObjectProperty("BehaviorTree", Default.GetObjectProperty("BehaviorTree"));
        NativeBotData.SetBoolProperty("bOverrideBehaviorTree", true);
        NativeBotData.SetObjectProperty("StartupInventory", Default.GetObjectProperty("StartupInventory"));
        NativeBotData.SetBoolProperty("bOverrideStartupInventory", true);
    }
    struct FRuntimeBotData { FName CosmeticTag; float CullDistanceSquared = 40000000000.0f; uint8 CheckOverlaps = 1; uint8 CustomSquad = 1; uint8 SquadId; uint8 Padding = 0; };
    struct FSpawnBotParameters { FVector Location; FRotator Rotation; FRemoteAddress Data; FRuntimeBotData Customization; FRemoteAddress ReturnValue = 0; }
        Parameters{SpawnLocation, {}, NativeBotData.GetAddress(), {{}, 40000000000.0f, 1, 1, static_cast<uint8>(TeamIndex)}};
    static_assert(sizeof(FSpawnBotParameters) == 56);
    if (!Manager.InvokeFunction("SpawnBot", &Parameters, sizeof(Parameters)) || !Parameters.ReturnValue) return Result;
    const auto Bot = Runtime.MakeHandle(Parameters.ReturnValue);
    const auto Controller = Bot.GetObjectProperty("Controller");
    if (!Controller) { AActor(Bot).DestroyActor(); return Result; }
    if (const auto State = Controller.GetObjectProperty("PlayerState"))
    {
        AFortPlayerStateAthena(State).SetTeamIndex(TeamIndex, true);
        AFortPlayerStateAthena(State).SetHasFinishedLoading(true);
        AFortPlayerStateAthena(State).SetHasStartedPlaying(true);
    }
    AFortPlayerPawnAthena NativePawn(Bot);
    NativePawn.RemoveMinimumClamps();
    NativePawn.SetMaxHealth(PlayerSettings.MaxHealth);
    NativePawn.SetHealth(Definition.Health);
    NativePawn.SetMaxShield(PlayerSettings.MaxShield);
    NativePawn.SetShield(Definition.Shield);
    NativePawn.SetCanBeDamaged(true);
    Bot.SetBoolProperty("bIsInvulnerable", false);
    FFortMapPopulation::RepairBotEquipment(*EngineRuntime, World, Controller);
    // The generated Phoebe customization has no character or glider: each bot
    // gets a random combo, and its loadout grants that combo's pickaxe.
    const auto Combo = PickBotCosmetics();
    FPlayerBootstrapSettings BotSettings = PlayerSettings;
    if (const auto Pickaxe = Combo.find("Pickaxe"); Pickaxe != Combo.end())
        BotSettings.Cosmetics.Ids["Pickaxe"] = Result.PickaxeId = Pickaxe->second.GetName();
    FFortPlayerBootstrap Bootstrap;
    Bootstrap.Initialize(*EngineRuntime, BotSettings);
    Bootstrap.ResetForAircraft(AFortPlayerControllerAthena(Controller));
    const auto LoadoutType = Runtime.FindObject("/Script/FortniteGame.FortAthenaLoadout");
    const auto Target = Bot.GetPropertyAddress("CosmeticLoadout");
    bool bDressed = false;
    if (const auto Character = Combo.find("Character"); Target && LoadoutType && Character != Combo.end())
    {
        for (const auto& [Name, Item] : Combo)
        {
            const auto Field = Runtime.FindPropertyInStruct(LoadoutType.GetAddress(), Name);
            if (Field.IsValid() && Field.ElementSize == sizeof(FRemoteAddress))
                Runtime.GetMemory().Write<FRemoteAddress>(Target + Field.Offset, Item.GetAddress());
        }
        const auto Backpack = Combo.find("Backpack");
        bDressed = FFortPlayerBootstrap::ApplyNPCCharacter(Bot, Character->second, Backpack != Combo.end() ? Backpack->second : FObjectHandle());
    }
    // Without a usable pool, copy only UObject members from the local loadout,
    // never its owned arrays/strings.
    const auto LocalPawn = EngineRuntime->GetLocalPlayer().GetObjectProperty("PlayerController").GetObjectProperty("Pawn");
    const auto Source = LocalPawn.GetPropertyAddress("CosmeticLoadout");
    if (!bDressed && Source && Target && LoadoutType)
    {
        for (const char* Name : {"Character", "Glider", "SkyDiveContrail", "Pickaxe"})
        {
            const auto Field = Runtime.FindPropertyInStruct(LoadoutType.GetAddress(), Name);
            if (!Field.IsValid() || Field.ElementSize != sizeof(FRemoteAddress)) continue;
            const auto Address = Runtime.GetMemory().ReadPointer(Source + Field.Offset);
            if (!Address) continue;
            Runtime.GetMemory().Write<FRemoteAddress>(Target + Field.Offset, Address);
            if (std::string_view(Name) == "Character") FFortPlayerBootstrap::ApplyNPCCharacter(Bot, Runtime.MakeHandle(Address));
        }
    }
    if (Target && LoadoutType)
    {
        // Diagnostic/direct launches and an empty character slot can have no
        // local character. Phoebe still needs a mesh and a default glider.
        const auto CharacterField = Runtime.FindPropertyInStruct(LoadoutType.GetAddress(), "Character");
        const auto GliderField = Runtime.FindPropertyInStruct(LoadoutType.GetAddress(), "Glider");
        if (CharacterField.IsValid() && !Runtime.GetMemory().ReadPointer(Target + CharacterField.Offset))
        {
            const auto Character = FortAssets::LoadAssetPath(Runtime,
                "/Game/Athena/Items/Cosmetics/Characters/CID_001_Athena_Commando_F_Default.CID_001_Athena_Commando_F_Default", Runtime.FindClass("AthenaCharacterItemDefinition"));
            if (Character)
            {
                Runtime.GetMemory().Write<FRemoteAddress>(Target + CharacterField.Offset, Character.GetAddress());
                FFortPlayerBootstrap::ApplyNPCCharacter(Bot, Character);
            }
            else UE_LOG_WARNING("AI", "Phoebe's default character could not be loaded");
        }
        if (GliderField.IsValid() && !Runtime.GetMemory().ReadPointer(Target + GliderField.Offset))
        {
            const auto Glider = FortAssets::LoadAssetPath(Runtime, "/Game/Athena/Items/Cosmetics/Gliders/Glider_ID_001.Glider_ID_001", Runtime.FindClass("AthenaGliderItemDefinition"));
            if (Glider) Runtime.GetMemory().Write<FRemoteAddress>(Target + GliderField.Offset, Glider.GetAddress());
        }
        Bot.InvokeFunction("OnRep_CosmeticLoadout");
    }
    NativePawn.SetActorHiddenInGame(false);
    NativePawn.SetNetCullDistanceSquared(40000000000.0f);
    const auto Mesh = Bot.GetObjectProperty("Mesh");
    struct { bool Hidden = false; bool Propagate = true; } Visible;
    Mesh.InvokeFunction("SetHiddenInGame", &Visible, sizeof(Visible));
    float CullDistance = 200000;
    Mesh.InvokeFunction("SetCullDistance", &CullDistance, sizeof(CullDistance));
    FortAI::RestoreAnimations(Bot);
    Result.ControllerAddress = Controller.GetAddress();
    Result.PawnAddress = Bot.GetAddress();
    Result.PawnReference = Runtime.ReadWeakObjectReference(Bot);
    Result.ControllerReference = Runtime.ReadWeakObjectReference(Controller);
    Result.DisplayName = Definition.DisplayName;
    Result.TeamIndex = TeamIndex;
    Result.bIsBoss = Definition.bIsBoss;
    UE_LOG_DISPLAY("AI", "Spawned native Phoebe " + Definition.DisplayName + " on team " + std::to_string(TeamIndex) +
        (bDressed ? " wearing " + Combo.at("Character").GetName() + (Result.PickaxeId.empty() ? "" : " with " + Result.PickaxeId) : std::string()));
    return Result;
#endif

    const FObjectHandle PawnHandle = World.BeginDeferredSpawnActor(ResolveBotPawnClass(), SpawnTransform);
    if (!PawnHandle)
    {
        UE_LOG_ERROR("AI", "Failed to begin spawning the bot pawn for " + Definition.DisplayName);
        return Result;
    }

    PawnHandle.SetProperty<uint8>("Team", static_cast<uint8>(AITeamIndex));

    if (!World.FinishSpawningActor(PawnHandle, SpawnTransform))
    {
        UE_LOG_ERROR("AI", "Failed to finish spawning the bot pawn for " + Definition.DisplayName);
        return Result;
    }

    PawnHandle.SetProperty<uint8>("Team", static_cast<uint8>(AITeamIndex));

    AFortPlayerPawnAthena Pawn(PawnHandle);
    Pawn.SetNetCullDistanceSquared(0.0f);
    Pawn.RemoveMinimumClamps();
    Pawn.SetMaxHealth(std::max(Definition.Health, PlayerSettings.MaxHealth));
    Pawn.SetMaxShield(std::max(Definition.Shield, PlayerSettings.MaxShield));
    Pawn.SetHealth(Definition.Health);
    Pawn.SetShield(Definition.Shield);
    Pawn.SetCanBeDamaged(true);

    if (!PlayerSettings.bHealthRegenEnabled)
    {
        Pawn.DisableHealthRegeneration();
    }

    ApplyDefaultAbilitySets(PawnHandle);
    AbilityGrantor.ApplyAthenaAbilities(Pawn);
    RegisterWithDirector(PawnHandle);

    const FObjectHandle ControllerHandle = PawnHandle.GetObjectProperty("Controller");

    if (ControllerHandle)
    {
        const AFortPlayerControllerAthena Controller(ControllerHandle);

        AFortPlayerStateAthena PlayerState = Controller.GetPlayerState();
        if (PlayerState)
        {
            PlayerState.SetTeamIndex(TeamIndex, true);
            PlayerState.SetHasFinishedLoading(true);
            PlayerState.SetHasStartedPlaying(true);
        }

        const std::vector<std::string>& Loadout = Definition.Loadout.empty() ? GetActiveBuildProfile().AI.BotLoadout : Definition.Loadout;

        if (!Loadout.empty())
        {
            const FFortInventory Inventory(Controller);
            if (Inventory.IsValid())
            {
                Inventory.ApplyDefaultLoadout(Loadout);
            }
        }
    }
    else
    {
        UE_LOG_WARNING("AI", "The bot pawn for " + Definition.DisplayName + " was spawned without an AI controller");
    }

    Result.ControllerAddress = ControllerHandle.GetAddress();
    Result.PawnAddress = PawnHandle.GetAddress();
    Result.PawnReference = PawnHandle.GetRuntime().ReadWeakObjectReference(PawnHandle);
    Result.ControllerReference = PawnHandle.GetRuntime().ReadWeakObjectReference(ControllerHandle);
    Result.DisplayName = Definition.DisplayName;
    Result.TeamIndex = TeamIndex;
    Result.bIsBoss = Definition.bIsBoss;

    UE_LOG_DISPLAY("AI", "Spawned " + std::string(Definition.bIsBoss ? "boss " : "bot ") + Definition.DisplayName + " on team " + std::to_string(TeamIndex));
    return Result;
}

int32 FFortAIDirector::SpawnPlayerBots(int32 Count, int32 FirstTeamIndex)
{
    if (Count <= 0)
    {
        return 0;
    }

    if (!IsSupported())
    {
        UE_LOG_WARNING("AI", DescribeSupport());
        return 0;
    }

    SetupSubsystems();

    int32 Spawned = 0;

    for (int32 Index = 0; Index < Count; ++Index)
    {
        FFortAIDefinition Definition;
        Definition.DisplayName = "Bot " + std::to_string(Index + 1);
        Definition.Health = PlayerSettings.MaxHealth;
        Definition.Shield = PlayerSettings.StartingShield;

        const FSpawnedAI Entry = SpawnAI(Definition, FirstTeamIndex + Index);
        if (Entry.PawnAddress == InvalidRemoteAddress)
        {
            break;
        }

        SpawnedAI.push_back(Entry);
        ++Spawned;
    }

    UE_LOG_DISPLAY("AI", "Spawned " + std::to_string(Spawned) + " of " + std::to_string(Count) + " requested player bots");
    return Spawned;
}

void FFortAIDirector::QueuePlayerBots(int32 Count, int32 FirstTeamIndex, int32 TeamSize)
{
    PendingPlayerBots = std::clamp(Count, 0, 100);
    NextBotTeam = FirstTeamIndex;
    BotTeamSize = std::max(TeamSize, 1);
    QueuedBotsSpawned = 0;
}

void FFortAIDirector::TickSpawning()
{
    if (PendingPlayerBots <= 0) return;
    if (!IsSupported()) return; // the Phoebe Blueprint may still be streaming
    FFortAIDefinition Definition;
    Definition.DisplayName = "Bot " + std::to_string(QueuedBotsSpawned + 1);
    Definition.Health = PlayerSettings.MaxHealth;
    Definition.Shield = PlayerSettings.StartingShield;
    const auto Entry = SpawnAI(Definition, NextBotTeam + QueuedBotsSpawned / BotTeamSize);
    if (!Entry.PawnAddress) { PendingPlayerBots = 0; UE_LOG_WARNING("AI", "Native player bot spawning failed"); return; }
    SpawnedAI.push_back(Entry);
    ++QueuedBotsSpawned;
    --PendingPlayerBots;
}

int32 FFortAIDirector::SpawnBosses()
{
    const std::vector<FFortAIDefinition>& Bosses = GetActiveBuildProfile().AI.Bosses;

    if (Bosses.empty())
    {
        UE_LOG_WARNING("AI", "This build profile declares no bosses");
        return 0;
    }

    if (!IsSupported())
    {
        UE_LOG_WARNING("AI", DescribeSupport());
        return 0;
    }

    SetupSubsystems();

    int32 Spawned = 0;

    for (const FFortAIDefinition& Boss : Bosses)
    {
        if (!Boss.HasExplicitSpawnLocation())
        {
            UE_LOG_WARNING("AI", "Boss " + Boss.DisplayName + " has no spawn location in the build profile and will use a warmup spawn point");
        }

        const FSpawnedAI Entry = SpawnAI(Boss, 1);
        if (Entry.PawnAddress == InvalidRemoteAddress)
        {
            continue;
        }

        SpawnedAI.push_back(Entry);
        ++Spawned;
    }

    UE_LOG_DISPLAY("AI", "Spawned " + std::to_string(Spawned) + " of " + std::to_string(Bosses.size()) + " bosses");
    return Spawned;
}

void FFortAIDirector::UpdateEliminationState(const std::function<void(const FSpawnedAI&, const FObjectHandle&)>& OnEliminated)
{
    if (EngineRuntime == nullptr)
    {
        return;
    }

    for (FSpawnedAI& Entry : SpawnedAI)
    {
        if (Entry.bEliminated)
        {
            continue;
        }

        const AFortPlayerPawnAthena Pawn(EngineRuntime->GetUnrealRuntime().ResolveWeakObjectReference(Entry.PawnReference));
        if (!Pawn)
        {
            Entry.bEliminated = true;
            continue;
        }

        if (Pawn.GetHealth() > 0.0f || Pawn.GetObject().GetBoolProperty("bIsDBNO"))
        {
            continue;
        }

        Entry.bEliminated = true;
        Entry.bOnAircraft = false;
        UE_LOG_DISPLAY("AI", Entry.DisplayName + " was eliminated");
        if (OnEliminated) OnEliminated(Entry, Pawn.GetObject());
    }
}

int32 FFortAIDirector::BoardAircraft(float WorldTime, float DropStartTime, float DropEndTime, const FVector& FlightStart, const FVector& FlightEnd)
{
    if (EngineRuntime == nullptr) return 0;
    // The manager's ThankBusDriver* rows only hold placeholder 1.0 defaults on this
    // client; use a share and a delay close to a real lobby.
    constexpr float ThankProbability = 0.3f, ThankMinDelay = 2.0f, ThankMaxDelay = 12.0f;
    const float FirstJump = std::max(DropStartTime, WorldTime) + 1.0f;
    const float LastJump = std::max(DropEndTime - 2.0f, FirstJump);
    std::vector<FVector> Destinations;
    const auto World = EngineRuntime->GetWorld();
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    FFortPlayerBootstrap Bootstrap;
    Bootstrap.Initialize(*EngineRuntime, PlayerSettings);
    const auto Containers = World.GetAllActorsOfClass(Runtime.FindClass("BuildingContainer"));
    const size_t Stride = std::max<size_t>(Containers.size() / 256, 1);
    for (size_t Index = 0; Index < Containers.size() && Destinations.size() < 256; Index += Stride)
    {
        // Land by weapon-producing loot, rather than an ammo box or a locked
        // faction chest that an unarmed player cannot use.
        const auto Container = Containers[Index];
        if (!FortAI::WeaponLootContainer(Container.GetClass().GetName()) || FFortLoot::IsContainerSearched(Container) ||
            (Container.HasProperty("bAllowInteract") && !Container.GetBoolProperty("bAllowInteract"))) continue;
        const FVector Point = FortAI::PositionOf(Container);
        if (!Containers[Index].GetBoolProperty("bHidden") && FortAI::IsFinite(Point) &&
            Point.Size2D() < GetActiveBuildProfile().MapRadius && Point.Size2D() > 1000 &&
            std::none_of(Destinations.begin(), Destinations.end(), [&](const auto& Taken) { return FVector::Distance2D(Point, Taken) < 1800; }))
            Destinations.push_back(Point);
    }
    std::vector<FVector> ReservedLandings;
    std::map<int32, const FSpawnedAI*> TeamLandings;
    int32 Boarded = 0;
    for (auto& Entry : SpawnedAI)
    {
        if (Entry.bEliminated || Entry.bIsBoss || Entry.bOnAircraft || Entry.bDescending) continue;
        AFortPlayerPawnAthena Pawn(EngineRuntime->GetUnrealRuntime().ResolveWeakObjectReference(Entry.PawnReference));
        if (!Pawn) continue;
        // Out of sight and out of reach while seated; the pawn keeps its inventory.
        Pawn.SetCanBeDamaged(false);
        Pawn.SetActorHiddenInGame(true);
        bool bCollision = false;
        Pawn.GetObject().InvokeFunction("SetActorEnableCollision", &bCollision, sizeof(bCollision));
        Pawn.SetMovementMode(EMovementMode::None, 0);
        FPlayerBootstrapSettings BotSettings = PlayerSettings;
        if (!Entry.PickaxeId.empty()) BotSettings.Cosmetics.Ids["Pickaxe"] = Entry.PickaxeId;
        Bootstrap.SetSettings(BotSettings);
        Bootstrap.ResetForAircraft(AFortPlayerControllerAthena(Runtime.ResolveWeakObjectReference(Entry.ControllerReference)));
        Entry.bOnAircraft = true;
        const FSpawnedAI* Teammate = nullptr;
        if (bSmallTeamBR && BotTeamSize == 2)
        {
            const auto [It, bFirst] = TeamLandings.try_emplace(Entry.TeamIndex, &Entry);
            if (!bFirst) Teammate = It->second;
        }
        if (Teammate)
        {
            const size_t PartnerSpot = FortAI::ChooseDuoLanding(Destinations, ReservedLandings, Teammate->LandingLocation);
            const float Angle = RandomStream.RandomFloatRange(-3.14159f, 3.14159f);
            Entry.LandingLocation = PartnerSpot < Destinations.size() ? Destinations[PartnerSpot] :
                Teammate->LandingLocation + FVector(std::cos(Angle) * 700, std::sin(Angle) * 700, 0);
        }
        else if (Destinations.empty())
        {
            const float Angle = Boarded * 2.39996323f;
            const float Radius = 3000.0f + Boarded * 300.0f;
            Entry.LandingLocation = FVector(std::cos(Angle) * Radius, std::sin(Angle) * Radius, 0);
        }
        else
            Entry.LandingLocation = Destinations[FortAI::ChooseLanding(Destinations, ReservedLandings, RandomStream.NextUInt32())];
        const auto Ground = FortAI::Trace(Pawn.GetObject(), Entry.LandingLocation + FVector(0, 0, 4000), Entry.LandingLocation - FVector(0, 0, 10000));
        if (Ground.bValid && Ground.bBlocking && Ground.Normal.Z > 0.55f) Entry.LandingLocation = Ground.Point;
        ReservedLandings.push_back(Entry.LandingLocation);
        const float Fraction = FortAI::FlightFraction(Entry.LandingLocation, FlightStart, FlightEnd);
        Entry.JumpTime = std::clamp(FirstJump + (LastJump - FirstJump) * Fraction + RandomStream.RandomFloatRange(-1, 1), FirstJump, LastJump);
        if (Teammate) Entry.JumpTime = std::clamp(Teammate->JumpTime + 0.6f, FirstJump, LastJump);
        Entry.LastFlightTick = WorldTime;
        Entry.ThankTime = RandomStream.RandomChance(ThankProbability) ? WorldTime + RandomStream.RandomFloatRange(ThankMinDelay, ThankMaxDelay) : -1.0f;
        ++Boarded;
    }
    return Boarded;
}

void FFortAIDirector::TickAircraft(const FObjectHandle& Aircraft, float WorldTime, bool bFlightOver)
{
    if (EngineRuntime == nullptr || !std::isfinite(WorldTime)) return;
    const auto& Runtime = EngineRuntime->GetUnrealRuntime();
    const auto Location = !bFlightOver && Aircraft ? AActor(Aircraft).GetActorLocation() : FVector();
    if (!bFlightOver && FortAI::IsFinite(Location) && Location.Z > 500) LastAircraftLocation = Location;
    for (auto& Entry : SpawnedAI)
    {
        if (Entry.bEliminated || (!Entry.bOnAircraft && !Entry.bDescending)) continue;
        AFortPlayerPawnAthena Pawn(Runtime.ResolveWeakObjectReference(Entry.PawnReference));
        if (!Pawn || Pawn.GetObject().GetBoolProperty("bActorIsBeingDestroyed"))
        {
            Entry.bEliminated = true; Entry.bOnAircraft = Entry.bDescending = false;
            continue;
        }
        if (Entry.bOnAircraft)
        {
            if (Entry.ThankTime >= 0 && WorldTime >= Entry.ThankTime)
            {
                Entry.ThankTime = -1;
                const auto State = Runtime.ResolveWeakObjectReference(Entry.ControllerReference).GetObjectProperty("PlayerState");
                if (State) State.SetBoolProperty("bThankedBusDriver", true);
            }
            if ((!bFlightOver && WorldTime < Entry.JumpTime) || LastAircraftLocation.Z <= 500) continue;
            const FVector Drop = LastAircraftLocation + FVector(RandomStream.RandomFloatRange(-300, 300), RandomStream.RandomFloatRange(-300, 300), -500);
            const FVector Toward = Entry.LandingLocation - Drop;
            if (!Pawn.TeleportTo(Drop, FRotator(0, std::atan2(Toward.Y, Toward.X) * 57.2957795f, 0))) continue;
            Pawn.SetActorHiddenInGame(false);
            bool Collision = true;
            Pawn.GetObject().InvokeFunction("SetActorEnableCollision", &Collision, sizeof(Collision));
            bool FromBus = true;
            Pawn.GetObject().InvokeFunction("BeginSkydiving", &FromBus, sizeof(FromBus));
            // Native Phoebe has no aircraft input on Mac. Simulate the descent
            // with swept movement and the native skydive/parachute visual states.
            Pawn.SetMovementMode(EMovementMode::Flying, 0);
            Pawn.SetCanBeDamaged(true);
            Entry.bOnAircraft = false;
            Entry.bDescending = true;
            Entry.LastFlightTick = WorldTime;
            Pawn.ForceNetUpdate();
            UE_LOG_DISPLAY("AI", Entry.DisplayName + " jumped toward " + std::to_string(static_cast<int32>(Entry.LandingLocation.X)) + "," +
                std::to_string(static_cast<int32>(Entry.LandingLocation.Y)));
            continue;
        }
        const float DeltaTime = std::clamp(WorldTime - Entry.LastFlightTick, 0.0f, 0.25f);
        Entry.LastFlightTick = WorldTime;
        if (DeltaTime <= 0) continue;
        const FVector Position = FortAI::PositionOf(Pawn.GetObject());
        if (!FortAI::IsFinite(Position)) continue;
        // Recheck the real floor as we approach: a destination may be a roof,
        // a flooded POI or an interior container rather than bare terrain.
        const auto Floor = FortAI::Trace(Pawn.GetObject(), Position, Position - FVector(0, 0, 4000));
        const float Height = Floor.bValid && Floor.bBlocking ? Position.Z - Floor.Point.Z : Position.Z - Entry.LandingLocation.Z;
        if (!Entry.bGliding && Height < 3500)
        {
            Pawn.GetObject().InvokeFunction("BP_ForceOpenParachute");
            Pawn.SetMovementMode(EMovementMode::Flying, 0);
            Entry.bGliding = true;
        }
        if (Floor.bValid && Floor.bBlocking && Height < 130 && Floor.Normal.Z > 0.55f)
        {
            Pawn.GetObject().InvokeFunction("EndSkydiving");
            Pawn.SetMovementMode(EMovementMode::Walking, 0);
            Pawn.GetCharacterMovement().SetProperty("Velocity", FVector());
            Entry.bDescending = false;
            Entry.bGliding = false;
            Pawn.ForceNetUpdate();
            UE_LOG_DISPLAY("AI", Entry.DisplayName + " landed");
            continue;
        }
        const FVector Horizontal(Entry.LandingLocation.X - Position.X, Entry.LandingLocation.Y - Position.Y, 0);
        // Keep the glider above the floor until it reaches its destination.
        // A distant POI needs a shallower glide than one directly below the bot.
        const float VerticalSpeed = Entry.bGliding ? std::clamp((Height - 100) * 1600.0f / std::max(Horizontal.Size2D(), 1.0f), 80.0f, 550.0f) : 3200.0f;
        const float TimeLeft = std::max((Height - 100) / VerticalSpeed, DeltaTime);
        const float Speed = std::min(Horizontal.Size2D() / TimeLeft, Entry.bGliding ? 1800.0f : 4500.0f);
        const FVector Velocity = Horizontal.GetSafeNormal() * Speed + FVector(0, 0, -VerticalSpeed);
        // The host drives movement here; zero native velocity prevents a second
        // descent between server updates. The next step is always collision swept.
        Pawn.GetCharacterMovement().SetProperty("Velocity", FVector());
        Pawn.SetActorLocation(Position + Velocity * DeltaTime, true);
        if (FVector::Distance(Position, FortAI::PositionOf(Pawn.GetObject())) < 5) Entry.FlightStuckTime += DeltaTime;
        else Entry.FlightStuckTime = 0;
        if (Entry.FlightStuckTime > 1.0f)
        {
            // A capsule can meet a slope/ledge that a single vertical trace
            // cannot classify as floor. Let native falling finish that contact
            // instead of leaving an immortal glider against the obstacle.
            Pawn.GetObject().InvokeFunction("EndSkydiving");
            Pawn.SetMovementMode(EMovementMode::Falling, 0);
            Entry.bDescending = false; Entry.bGliding = false;
        }
    }
}

void FFortAIDirector::TickBehavior(float WorldTime, bool bCombatEnabled)
{
    if (EngineRuntime) Behavior.Tick(*EngineRuntime, WorldTime, bCombatEnabled);
}

int32 FFortAIDirector::GetAliveCount() const
{
    int32 Alive = 0;

    for (const FSpawnedAI& Entry : SpawnedAI)
    {
        if (!Entry.bEliminated)
        {
            ++Alive;
        }
    }

    return Alive;
}

int32 FFortAIDirector::GetSpawnedCount() const
{
    return static_cast<int32>(SpawnedAI.size());
}

int32 FFortAIDirector::GetAliveTeamCount() const
{
    std::set<int32> Teams;
    for (const auto& Entry : SpawnedAI) if (!Entry.bEliminated && !Entry.bIsBoss) Teams.insert(Entry.TeamIndex);
    return static_cast<int32>(Teams.size());
}

const std::vector<FSpawnedAI>& FFortAIDirector::GetSpawnedAI() const
{
    return SpawnedAI;
}

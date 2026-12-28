#include "FortniteGame/Public/Versioning/FortBuildProfile.h"

namespace
{
    FFortAIDefinition MakeBoss(std::string DisplayName, std::vector<std::string> Loadout, const FVector& SpawnLocation)
    {
        FFortAIDefinition Boss;
        Boss.DisplayName = std::move(DisplayName);
        Boss.Loadout = std::move(Loadout);
        Boss.SpawnLocation = SpawnLocation;
        Boss.Health = 100.0f;
        Boss.Shield = 200.0f;
        Boss.bIsBoss = true;
        return Boss;
    }

    FFortBuildProfile BuildChapterTwoSeasonThreeProfile()
    {
        FFortBuildProfile Profile;

        Profile.DisplayName = "Fortnite 13.40 Chapter 2 Season 3";
        Profile.FortniteVersion = 13.40;
        #if FORT_PLATFORM_MAC
        Profile.EngineVersion = 4.26;
        #else
        Profile.EngineVersion = 4.25;
        #endif
        #if FORT_PLATFORM_MAC
        Profile.Changelist = 14190742;
        // Addresses verified against this exact Mac executable, not the Windows build.
        Profile.EngineOffsets.MachObjectUUID = "7eb9b4be95d73ac4b0b46715ec0145ad";
        Profile.EngineOffsets.ObjectArray = 0xc3d3df0;
        Profile.EngineOffsets.StaticFindObject = 0x4eb5480;
        Profile.EngineOffsets.StaticLoadObject = 0x4eb74d0;
        Profile.EngineOffsets.NameConstructor = 0x4c9b6d0;
        Profile.EngineOffsets.NameToString = 0x4c9c6d0;
        // FNamePool read by NameToString: Blocks[Id >> 16] at +0xd0, after the
        // allocator's 200-byte pthread_rwlock_t, CurrentBlock and CurrentByteCursor.
        Profile.EngineOffsets.NamePool = 0xc1c4100;
        Profile.EngineOffsets.ProcessEvent = 0x4e98b60;
        Profile.EngineOffsets.ProcessEventVirtualIndex = 67;
        Profile.EngineOffsets.MemoryRealloc = 0x4aee1a0;
        Profile.EngineOffsets.SpawnActor = 0x6b9b5a0;
        Profile.EngineOffsets.EngineTick = 0x3148ad0;
        Profile.EngineOffsets.GlobalEngine = 0xc44b780;
        Profile.EngineOffsets.WorldListen = 0x70ca1f0;
        // AFortGameModeAthena::StartAircraftPhase(bool bDoNotSpawnAircraft): the
        // function that logs "Initiating aircraft phase" and "Unable to spawn aircraft".
        Profile.EngineOffsets.StartAircraftPhase = 0x287e860;
        // AFortGameModeAthena::AddToAlivePlayers(AFortPlayerControllerAthena*): the
        // function that logs "added to alive players list".
        Profile.EngineOffsets.AddToAlivePlayers = 0x28822b0;
        // Mac FGameplayAbilitySpec(UClass*, int32, int32, UObject*) and
        // UAbilitySystemComponent::GiveAbility(const FGameplayAbilitySpec&).
        // GiveAbility returns the 32-bit handle in EAX on this ABI.
        Profile.EngineOffsets.GameplayAbilitySpecConstructor = 0x60c950;
        Profile.EngineOffsets.AbilitySystemGiveAbility = 0x5ac620;
        // UAbilitySystemComponent::ClearAbility(const FGameplayAbilitySpecHandle&):
        // the call the ability-set removal (0x22ee3e0) makes for each granted spec.
        Profile.EngineOffsets.AbilitySystemClearAbility = 0x5db870;
        Profile.EngineOffsets.HarvestResourceVirtualIndex = 400;
        Profile.EngineOffsets.HarvestResourceStub = 0x2cec230;
        Profile.EngineOffsets.BuildingResourceCount = 0x2cebab0;
        // AFortGameModeAthena::StartNewSafeZonePhase (0x2876180, logs "No MegaStorm on
        // SafeZone") applies MapInfo's cached WaitTime then ShrinkTime through these two
        // AFortSafeZoneIndicator setters. The shipped bodies are empty.
        Profile.EngineOffsets.SafeZoneHoldDurationStub = 0x29ed3d0;
        Profile.EngineOffsets.SafeZoneShrinkDurationStub = 0x29ed3e0;
        // ServerAttemptAircraftJump's exec at 0x42fe000 validates the Rotator,
        // then calls vtable +0x470. The shipped server implementation is empty.
        Profile.EngineOffsets.AircraftJumpImplementation = 0x2e76670;
        Profile.EngineOffsets.AircraftJumpVirtualIndex = 142;
        Profile.EngineOffsets.EngineTickVirtualIndex = 86;
        // Server RPC exec thunks (from the classes' native function tables). Each exec
        // calls _Validate then _Implementation through the vtable; on this client those
        // implementations are empty (equip, edit, pickup, drop), reduced to resolving the class
        // (create building), or reach a container SpawnLoot that only logs (interact).
        Profile.EngineOffsets.ServerFunctionExecs = {
            {"FortPlayerControllerAthena", "ServerExecuteInventoryItem", 0x4681b60, 533, 0x39e35c0},
            {"FortPlayerControllerAthena", "ServerCreateBuildingActor", 0x46848a0, 568, 0x39b40d0},
            {"FortPlayerControllerAthena", "ServerBeginEditingBuildingActor", 0x46851a0, 575, 0x39b48e0},
            {"FortPlayerControllerAthena", "ServerEditBuildingActor", 0x4684ec0, 570, 0x39b4c80},
            {"FortPlayerControllerAthena", "ServerEndEditingBuildingActor", 0x4685100, 573, 0x39b4c60},
            {"FortPlayerControllerAthena", "ServerAttemptInventoryDrop", 0x4682b70, 549, 0x39e9030},
            {"FortPlayerPawnAthena", "ServerHandlePickupInfo", 0x46e06d0, 540, 0x3924df0},
            {"FortPlayerPawnAthena", "ServerSendZiplineState", 0x46e24b0, 552, 0x3938da0},
            {"FortPlayerControllerAthena", "ServerDBNOReviveStarted", 0x46a5af0, 1250, 0x295f6f0},
            {"FortPlayerControllerAthena", "ServerDBNOReviveInterrupted", 0x46a5a50, 1248, 0x295fae0},
            {"FortPlayerPawnAthena", "ServerReviveFromDBNO", 0x46def80, 520, 0x29a60d0},
            {"FortControllerComponent_Interaction", "ServerAttemptInteract", 0x4306e50, 144, 0x2e97bf0},
            {"FortPlayerControllerAthena", "ServerPlayEmoteItem", 0x467df80, 465, 0x39c0e30},
            {"FortPlayerControllerAthena", "PlayEmoteItem", 0x467e4c0, 992, 0x39c0880},
            // Map markers: the sender's game shows its own marker at once; the server
            // passes it on to the squad. Both bodies are empty.
            {"AthenaMarkerComponent", "ServerAddMapMarker", 0x3fad9e0, 131, 0x2a40680},
            {"AthenaMarkerComponent", "ServerRemoveMapMarker", 0x3fad910, 130, 0x2a40690},
            // Native end callback is retained, but never clears traversal state.
            {"FortPlayerPawn", "EmoteStopped", 0x463b2e0, 366, 0x29aafd0},
            // A hitscan shot's hits, as the shooter's game decided them. FortAbilitySystemComponent overrides the base
            // UAbilitySystemComponent body (0x5e6d60) with this one, which flags its own state around a call to it.
            {"FortAbilitySystemComponent", "ServerSetReplicatedTargetData", 0x692e90, 163, 0x22fd920},
        };
        // ABuildingSMActor::ReplaceBuildingActor(Type, Class, Level, RotationIterations,
        // bMirrored, Controller): the native edit replacement, kept in this client.
        Profile.EngineOffsets.ReplaceBuildingActor = 0x2ceda70;
        // BuildingSMActor::OnDeath and BuildingWall's override, which forwards
        // the same six registers, damage in XMM0 and a context reference on
        // the stack. The authority does not receive its own death cue.
        Profile.EngineOffsets.BuildingDeathVirtualIndex = 277;
        Profile.EngineOffsets.BuildingSMDeath = 0x2cc5150;
        Profile.EngineOffsets.BuildingWallDeath = 0x2d3f890;
        Profile.EngineOffsets.BuildingInstantDeathCueExec = 0x3fd23f0;
        Profile.EngineOffsets.NotifyZiplineState = 0x39388d0;
        Profile.EngineOffsets.ContainerSpawnLoot = 0x2c65ca0;
        Profile.EngineOffsets.ContainerSpawnLootVirtualIndex = 539;
        // Local placement/automatic material switching queries this predicate.
        // Its inventory lookup excludes the client's replicated item instances.
        // FortDecoTool::ServerCreateBuildingAndSpawnDeco keeps the native trap
        // checks but calls this null-return server helper to create its support.
        Profile.EngineOffsets.TrapSupportBuildingSpawn = 0x39b4150;
        Profile.EngineOffsets.CanAffordBuilding = 0x39c6710;
        Profile.EngineOffsets.CanAffordBuildingVirtualIndex = 831;
        // Moving the quickbar focus to the building bar (0x346ebc0) calls the controller's
        // build mode entry through vtable +0x1a48, or 0x39b9210 to leave it, only when
        // GetNetMode() is client or standalone. Entry pushes BuildPreviewModeInputComponent,
        // whose BuildConfirm press is the placement routine 0x39aa5b0, the only caller of
        // the ServerCreateBuildingActor RPC. AFortPlayerControllerAthena overrides the entry
        // (0x295fd90) before calling AFortPlayerController's (0x39b8d30).
        // PushInputComponent (0x6df01d0) keeps APlayerController::CurrentInputStack at +0x4c0.
        Profile.EngineOffsets.EnterBuildMode = 0x295fd90;
        Profile.EngineOffsets.EnterBuildModeVirtualIndex = 841;
        Profile.EngineOffsets.ExitBuildMode = 0x39b9210;
        Profile.EngineOffsets.PlayerControllerInputStack = 0x4c0;
        // The keyboard edit toggle (0x39a53f0 -> 0x39c3e50) reads this
        // unreflected FWeakObjectPtr before requesting an edit of its target.
        Profile.EngineOffsets.PlayerControllerBuildingContext = 0x1228;
        // Native targeting (0x39ba1b9) uses this setter to refresh the actor,
        // related actor and cached selection data as one building context.
        Profile.EngineOffsets.SetBuildingContext = 0x398cd90;
        // AFortPlayerController::RemoveInventoryItem(FGuid, int32 Count, bool, bool) and its
        // IFortInventoryOwnerInterface thunk (interface at +0x5a0) send ServerRemoveInventoryItem
        // as a client and return false as the authority: the server body is compiled out.
        // Reloads ("item duplicated"), shields, heals and thrown items all consume through it;
        // ServerRemoveInventoryItem_Implementation (0x39e88e0) calls the controller entry.
        Profile.EngineOffsets.RemoveInventoryItem = 0x39e9b70;
        Profile.EngineOffsets.RemoveInventoryItemVirtualIndex = 891;
        Profile.EngineOffsets.InventoryOwnerRemoveInventoryItem = 0x39e9ba0;
        Profile.EngineOffsets.InventoryOwnerRemoveInventoryItemVirtualIndex = 27;
        Profile.EngineOffsets.InventoryOwnerInterfaceOffset = 0x5a0;
        // AFortGameStateAthena's client map setup: storm circle materials and brushes
        // (MinimapBackgroundMID...). Its only caller, the playlist handler 0x28c8ce0,
        // runs it on non-authority game states, and it also returns on ROLE_Authority.
        Profile.EngineOffsets.GameStateClientMapSetup = 0x28cb680;
        // AFortWaterFloodSetupActor::SetMinimapData(BaseTexture, DiscoveryMaskTexture):
        // async-loads the flood level's map textures into the map manager's MID
        // (MapTexture, DiscoveryTexture). It returns at once on ROLE_Authority.
        Profile.EngineOffsets.WaterFloodSetMinimapData = 0x3f43720;
        // ALODActor::bNeedsDrawDistanceReset is bit 0x8 of +0x2a1, after CachedNumHLODLevels.
        // PauseDitherTransition (0x6bcc630) sets it with MinDrawDistance 0; Tick
        // (0x6bcc4f0) restores the HLOD distance once StartDitherTransition (0x6bcc660)
        // has enabled the tick. ABuildingFoundation::OnLevelShown (0x2c72910) reaches
        // that start only off ROLE_Authority, so the listen world kept every paused HLOD.
        Profile.EngineOffsets.LODActorDrawDistanceReset = 0x2a1;
        // A pawn's death (0x3948ec0) keeps its tags at +0x1510 and the killing
        // controller as a weak pointer at +0x15c0 before calling vtable slot 580
        // (0x29a1c40). That handler only fills DeathInfo for a knock; nothing fills it
        // for a final elimination. AFortPlayerStateAthena::ToDeathCause(Tags, bWasDBNO)
        // converts the tags, returning EDeathCause in AL.
        Profile.EngineOffsets.ToDeathCause = 0x29cb4a0;
        Profile.EngineOffsets.PawnDeathTags = 0x1510;
        Profile.EngineOffsets.PawnDeathInstigator = 0x15c0;
        // The death also tears the pawn off; a remote client then runs AActor::TornOff
        // (slot 175). AFortPlayerPawnAthena's override (0x29a5270, also guards and
        // bosses) sets bPlayedDying, calls OnDeathPlayEffects (dissolve) and leaves a
        // 4 s lifespan. A listen server never calls it on its own pawns.
        Profile.EngineOffsets.PawnTornOffVirtualIndex = 175;
        // AFortGameStateAthena::NotifyGameMemberAdded(uint8 SquadId, uint8 TeamIndex,
        // const FUniqueNetIdRepl&): FGameMemberInfo::PostReplicatedAdd (0x28bb020)
        // forwards each replicated member to it, with GameMemberInfoArray's owner at +0x118.
        // It fills the team (+0x1540) and squad (+0x1578) maps that
        // GetSquadMemberPlayerStates (0x28d4020) reads for the squad panel.
        Profile.EngineOffsets.NotifyGameMemberAdded = 0x28bb040;
        // ServerSpectateActor calls this AFortPlayerStateZone method at 0x3a3e060.
        // It removes the old membership and maintains both spectator fast arrays.
        Profile.EngineOffsets.SetSpectatingTarget = 0x3a735e0;
        // AFortGameModeAthena::AttemptChangeTeam(AController*, uint8 NewTeam), vtable
        // slot 357, also the end of the Creative ServerSetTeam: AFortGameMode's body
        // (0x31b3570) returns at once when the controller is already on NewTeam,
        // otherwise moves it like PickTeam's PlacePlayerOnTeam/SetPlayerTeam do
        // (TeamIndex, PlayerTeam, PlayerTeamPrivate and both teams' members).
        Profile.EngineOffsets.GameModeAttemptChangeTeam = 0x2882d30;
        Profile.EngineOffsets.GameModeAttemptChangeTeamVirtualIndex = 357;
        // UCharacterMovementComponent::SendClientAdjustment (0x68d3ac0) acknowledges or
        // corrects a remote player's moves: its server data (+0x4c8, whose
        // FNetworkPredictionData_Server::ServerTimeStamp at +0x8 records the last
        // accepted move), the last ack (+0x26c) and correction (+0x270) times, against
        // UWorld::TimeSeconds (+0x548).
        Profile.EngineOffsets.WorldTimeSeconds = 0x548;
        Profile.EngineOffsets.MovementServerPredictionData = 0x4c8;
        Profile.EngineOffsets.MovementLastGoodMoveAckTime = 0x26c;
        Profile.EngineOffsets.MovementLastAdjustmentTime = 0x270;
        #else
        Profile.Changelist = 14113327;
        #endif

        Profile.ObjectLayout.UObjectSize = 0x28;
        Profile.ObjectLayout.UObjectClass = 0x10;
        Profile.ObjectLayout.UObjectName = 0x18;
        Profile.ObjectLayout.UObjectOuter = 0x20;
        Profile.ObjectLayout.UFieldNext = 0x28;
        Profile.ObjectLayout.UStructSuperStruct = 0x40;
        Profile.ObjectLayout.UStructChildren = 0x48;
        Profile.ObjectLayout.UStructChildProperties = 0x50;
        Profile.ObjectLayout.UStructPropertiesSize = 0x58;
        Profile.ObjectLayout.UFunctionFlags = 0xB0;
        Profile.ObjectLayout.UFunctionExec = 0xD8;
        Profile.ObjectLayout.UPropertyElementSize = 0x3C;
#if FORT_PLATFORM_MAC
        // Mac FProperty has ArrayDim at 0x34 and ElementSize at 0x38;
        // 0x3c is RepIndex, not the element size (verified on live fields).
        Profile.ObjectLayout.UPropertyElementSize = 0x38;
#endif
        Profile.ObjectLayout.UPropertyFlags = 0x40;
        Profile.ObjectLayout.UPropertyOffsetInternal = 0x4C;
        Profile.ObjectLayout.UBoolPropertyFieldMask = 0x7B;
        Profile.ObjectLayout.FFieldNext = 0x20;
        Profile.ObjectLayout.FFieldName = 0x28;
        Profile.ObjectLayout.ObjectItemStride = 0x18;
        Profile.ObjectLayout.bChunkedObjectArray = true;
        Profile.ObjectLayout.ObjectsPerChunk = 64 * 1024;

        Profile.AssetPaths.MapName = "Apollo_Terrain";
        Profile.AssetPaths.GameModeClassPath = "";
        Profile.AssetPaths.PlayerPawnClassPath = "Class /Game/Athena/PlayerPawn_Athena.PlayerPawn_Athena_C";
        Profile.AssetPaths.PlayerPawnFallbackClass = "FortniteGame.FortPlayerPawnAthena";
        Profile.AssetPaths.WarmupPlayerStartClass = "FortPlayerStartWarmup";
        Profile.AssetPaths.WarmupIslandLevel = "/Game/Athena/Apollo/Maps/POI/Apollo_POI_LobbyIsland_c";
        Profile.AssetPaths.AircraftClass = "FortAthenaAircraft";
        Profile.AssetPaths.DefaultHeadPart = "CustomCharacterPart F_Med_Head1.F_Med_Head1";
        Profile.AssetPaths.DefaultBodyPart = "CustomCharacterPart F_Med_Soldier_01.F_Med_Soldier_01";
        Profile.AssetPaths.DefaultPickaxe = "WID_Harvest_Pickaxe_Athena_C_T01";
        Profile.AssetPaths.WoodResource = "AthenaWoodItemDefinition WoodItemData.WoodItemData";
        Profile.AssetPaths.StoneResource = "AthenaStoneItemDefinition StoneItemData.StoneItemData";
        Profile.AssetPaths.MetalResource = "AthenaMetalItemDefinition MetalItemData.MetalItemData";
        Profile.AssetPaths.ItemListStructPath = "ScriptStruct FortniteGame.FortItemList";
        Profile.AssetPaths.ItemEntryStructPath = "ScriptStruct FortniteGame.FortItemEntry";

        Profile.AI.BotPawnClassPath = "Class /Game/Athena/AI/Phoebe/BP_PlayerPawn_Athena_Phoebe.BP_PlayerPawn_Athena_Phoebe_C";
        Profile.AI.BotControllerClassPath = "Class /Game/Athena/AI/Phoebe/BP_PhoebePlayerController.BP_PhoebePlayerController_C";
        Profile.AI.AIDirectorClassPath = "FortniteGame.AthenaAIDirector";
        Profile.AI.ServerBotManagerClassPath = "FortniteGame.FortServerBotManagerAthena";
        Profile.AI.BotMutatorClassPath = "FortniteGame.FortAthenaMutator_Bots";
        Profile.AI.BotLoadout = { "WID_Harvest_Pickaxe_Athena_C_T01", "WID_Assault_AutoHigh_Athena_R_Ore_T03" };

        Profile.AI.Bosses = {
            MakeBoss("Ocean", { "WID_Harvest_Pickaxe_Athena_C_T01", "WID_Assault_Burst_Athena_UC_Ore_T03", "Athena_Bottomless_ChugJug" },
                FVector(-90000.0f, -60000.0f, 2000.0f)),
            MakeBoss("Jules", { "WID_Harvest_Pickaxe_Athena_C_T01", "WID_Pistol_AutoHeavySuppressed_Athena_SR_Ore_T03", "WID_Athena_GliderGun" },
                FVector(0.0f, 0.0f, 2000.0f)),
            MakeBoss("Kit", { "WID_Harvest_Pickaxe_Athena_C_T01", "WID_Shotgun_Charge_Athena_SR_Ore_T03", "WID_Launcher_Shockwave_Athena_SR_Ore_T03" },
                FVector(95000.0f, 75000.0f, 2000.0f))
        };

#if FORT_PLATFORM_MAC
        Profile.AbilitySets = { "/Game/Abilities/Player/Generic/Traits/DefaultPlayer/GAS_AthenaPlayer.GAS_AthenaPlayer" };
#else
        Profile.AbilitySets = { "FortAbilitySet GAB_Athena_Sprint.GAB_Athena_Sprint", "FortAbilitySet GAB_Athena_Jump.GAB_Athena_Jump",
            "FortAbilitySet GAB_Athena_DBNO.GAB_Athena_DBNO", "FortAbilitySet GAB_Athena_Emote.GAB_Athena_Emote",
            "FortAbilitySet GA_DefaultPlayer_InteractSearch.GA_DefaultPlayer_InteractSearch",
            "FortAbilitySet GA_DefaultPlayer_InteractUse.GA_DefaultPlayer_InteractUse", "FortAbilitySet GAB_AthenaSpawnGear.GAB_AthenaSpawnGear",
            "FortAbilitySet GAB_Athena_Swimming.GAB_Athena_Swimming" };
#endif

        Profile.SafeZonePhases = { { 180.0f, 150.0f, 118000.0f, 1.0f }, { 120.0f, 120.0f, 59000.0f, 1.0f }, { 90.0f, 90.0f, 29500.0f, 2.0f },
            { 90.0f, 90.0f, 14750.0f, 5.0f }, { 60.0f, 60.0f, 7375.0f, 8.0f }, { 60.0f, 60.0f, 3687.0f, 10.0f }, { 45.0f, 45.0f, 1843.0f, 10.0f },
            { 45.0f, 45.0f, 921.0f, 10.0f }, { 30.0f, 30.0f, 0.0f, 10.0f } };

        Profile.KnownPlaylists = { "Playlist_DefaultSolo", "Playlist_DefaultDuo", "Playlist_DefaultSquad", "Playlist_ShowdownAlt_Solo",
            "Playlist_Showdown_Solo", "Playlist_Showdown_Duos" };

        Profile.FallbackSpawnLocation = FVector(1250.0f, 1818.0f, 3284.0f);
        Profile.MapRadius = 125000.0f;
        Profile.AircraftAltitude = 12000.0f;
        Profile.SkydiveDropHeight = 10000.0f;

        Profile.AircraftFlightSeconds = 45.0f;
        Profile.SafeZoneStartDelaySeconds = 30.0f;
        Profile.EndOfMatchDelaySeconds = 15.0f;

        Profile.StartingHealth = 100.0f;
        Profile.StartingShield = 0.0f;
        Profile.MaxHealth = 100.0f;
        Profile.MaxShield = 100.0f;
        Profile.BackpackSize = 5;

        return Profile;
    }
}

bool FFortAIDefinition::HasExplicitSpawnLocation() const
{
    return SpawnLocation.SizeSquared() > 1.0f;
}

bool FAIProfile::IsSupported() const
{
    return !BotPawnClassPath.empty() && !BotControllerClassPath.empty();
}

bool FObjectLayoutProfile::UsesFieldProperties() const
{
    return UStructChildProperties >= 0;
}

std::string FFortBuildProfile::ResolvePlaylistPath(std::string_view Identifier) const
{
    bool Supported = false;
    for (const auto& Playlist : KnownPlaylists)
        if (Identifier == Playlist || Identifier == "FortPlaylistAthena " + Playlist + '.' + Playlist ||
            Identifier == Playlist + '.' + Playlist) Supported = true;
    if (!Supported) return {};
#if FORT_PLATFORM_MAC
    for (const auto& Playlist : KnownPlaylists)
        if (Identifier == Playlist || Identifier == "FortPlaylistAthena " + Playlist + '.' + Playlist ||
            Identifier == Playlist + '.' + Playlist) return Playlist;
#endif
    if (Identifier.find('.') != std::string_view::npos)
    {
        return std::string(Identifier);
    }

    return "FortPlaylistAthena " + std::string(Identifier) + '.' + std::string(Identifier);
}

std::string FFortBuildProfile::Describe() const
{
    return DisplayName + " (changelist " + std::to_string(Changelist) + ", engine " + std::to_string(EngineVersion) + ")";
}

const FFortBuildProfile& GetActiveBuildProfile()
{
    static const FFortBuildProfile Profile = BuildChapterTwoSeasonThreeProfile();
    return Profile;
}

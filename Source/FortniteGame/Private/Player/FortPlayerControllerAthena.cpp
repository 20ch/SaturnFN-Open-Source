#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"
#include "FortniteGame/Public/Gameplay/FortSessionAdmission.h"
#include "FortniteGame/Public/Player/FortSpectating.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"

std::string AFortPlayerStateAthena::GetAccountId() const
{
    const FRemoteAddress UniqueId = Object ? Object.GetPropertyAddress("UniqueId") : InvalidRemoteAddress;
    return UniqueId ? FortSessionAdmission::ReadAccountId(Object.GetRuntime(), UniqueId) : std::string();
}

std::string AFortPlayerStateAthena::GetPlayerName() const
{
    const std::string Replicated = Object.GetStringProperty("PlayerName");
    if (!Replicated.empty())
    {
        return Replicated;
    }

    // Engine 4.26 renamed the replicated name to PlayerNamePrivate.
    const std::string Private = Object.GetStringProperty("PlayerNamePrivate");
    if (!Private.empty())
    {
        return Private;
    }

    return Object.GetStringProperty("SavedNetworkAddress");
}

int32 AFortPlayerStateAthena::GetTeamIndex() const
{
    return Object.GetProperty<uint8>("TeamIndex", 0);
}

void AFortPlayerStateAthena::SetTeamIndex(int32 Value, bool bAssignSquadId)
{
    auto Previous = static_cast<uint8>(GetTeamIndex());
    Object.SetProperty<uint8>("TeamIndex", static_cast<uint8>(Value));
    Object.InvokeFunction("OnRep_TeamIndex", &Previous, sizeof(Previous));

    if (bAssignSquadId)
    {
        SetSquadId(static_cast<uint8>(Value));
    }

    ForceNetUpdate();
}

void AFortPlayerStateAthena::SetSquadId(uint8 Value)
{
    if (!Object.HasProperty("SquadId"))
    {
        return;
    }

    auto Previous = Object.GetProperty<uint8>("SquadId", 0);
    Object.SetProperty<uint8>("SquadId", Value);
    Object.InvokeFunction("OnRep_SquadId", &Previous, sizeof(Previous));
}

int32 AFortPlayerStateAthena::GetKillScore() const
{
    return Object.GetProperty<int32>("KillScore", 0);
}

void AFortPlayerStateAthena::SetKillScore(int32 Value)
{
    auto Previous = GetKillScore();
    Object.SetProperty<int32>("KillScore", Value);
    Object.InvokeFunction("OnRep_KillScore", &Previous, sizeof(Previous));
}

void AFortPlayerStateAthena::SetPlace(int32 Value)
{
    if (Object.SetProperty<int32>("Place", Value))
    {
        Object.InvokeFunction("OnRep_Place");
        ForceNetUpdate();
    }
}

void AFortPlayerStateAthena::SetSeasonLevelUIDisplay(int32 Value)
{
    if (Object.SetProperty<int32>("SeasonLevelUIDisplay", Value))
    {
        Object.InvokeFunction("OnRep_SeasonLevelUIDisplay");
        ForceNetUpdate();
    }
}

void AFortPlayerStateAthena::SetHasFinishedLoading(bool bValue)
{
    Object.SetBoolProperty("bHasFinishedLoading", bValue);
}

void AFortPlayerStateAthena::SetHasStartedPlaying(bool bValue)
{
    Object.SetBoolProperty("bHasStartedPlaying", bValue);
    Object.InvokeFunction("OnRep_bHasStartedPlaying");
}

void AFortPlayerStateAthena::SetHeroType(const FObjectHandle& HeroType)
{
    if (!HeroType)
    {
        return;
    }

#if FORT_PLATFORM_MAC
    // Outfits ported before 2026-12-07 have no attribute initialization key nor the
    // level data of native heroes: registration then applies no attribute value
    // (walking speed 0). Before OnRep_HeroType, such a hero takes the key and level
    // fields of the default native hero, as the client's dylib does for its own
    // locker hero (NativeMacMatch HeroAttributeInitKey), keeping its own parts.
    struct FAttributeInitKey { FName Category; FName SubCategory; } Key;
    const auto Field = HeroType.FindProperty("AttributeInitKey");
    const auto& Runtime = HeroType.GetRuntime();
    const auto& Memory = Runtime.GetMemory();
    if (Field.IsValid() && Field.ElementSize == sizeof(Key) &&
        Memory.ReadRaw(HeroType.GetAddress() + Field.Offset, &Key, sizeof(Key)) && Key.Category.IsNone())
    {
        const auto Native = Runtime.FindOrLoadObject("/Game/Athena/Heroes/HID_001_Athena_Commando_F.HID_001_Athena_Commando_F");
        if (Native && Native != HeroType)
        {
            for (const char* Name : {"Tier", "MaxTier", "RatingLookup", "LevelToXpHandle", "LevelToSacrificeXpHandle",
                                     "MinLevel", "MaxLevel", "AttributeInitKey", "LegacyStatHandle"})
            {
                const auto Property = Native.FindProperty(Name);
                if (!Property.IsValid() || Property.ElementSize <= 0 || Property.ElementSize > 16) continue;
                uint8 Bytes[16];
                if (Memory.ReadRaw(Native.GetAddress() + Property.Offset, Bytes, Property.ElementSize))
                    Memory.WriteRaw(HeroType.GetAddress() + Property.Offset, Bytes, Property.ElementSize);
            }
        }
        else
        {
            Key = {Runtime.CreateName("AthenaHero"), Runtime.CreateName("Defaults")};
            if (!Key.Category.IsNone() && !Key.SubCategory.IsNone()) Memory.Write(HeroType.GetAddress() + Field.Offset, Key);
        }
    }
#endif

    Object.SetObjectProperty("HeroType", HeroType);
    Object.InvokeFunction("OnRep_HeroType");
}

void AFortPlayerStateAthena::SetCharacterPart(EFortCustomPartType PartType, const FObjectHandle& Part)
{
    if (!Part)
    {
        return;
    }

    const FRemoteAddress PartsAddress = Object.GetPropertyAddress("CharacterParts");
    if (PartsAddress == InvalidRemoteAddress)
    {
        return;
    }

    const FRemoteAddress SlotAddress = PartsAddress + static_cast<uint64>(ToUnderlying(PartType)) * sizeof(FRemoteAddress);
    Object.GetRuntime().GetMemory().Write<FRemoteAddress>(SlotAddress, Part.GetAddress());
}

void AFortPlayerStateAthena::ApplyCharacterParts()
{
    Object.InvokeFunction("OnRep_CharacterParts");
    ForceNetUpdate();
}

FObjectHandle AFortPlayerStateAthena::GetCurrentPawn() const
{
    struct FGetCurrentPawnParameters
    {
        FRemoteAddress ReturnValue = InvalidRemoteAddress;
    } Parameters;

    if (Object.InvokeFunction("GetCurrentPawn", &Parameters, sizeof(Parameters)) && Parameters.ReturnValue != InvalidRemoteAddress)
    {
        return Object.GetRuntime().MakeHandle(Parameters.ReturnValue);
    }

    return Object.GetObjectProperty("PawnPrivate");
}

bool AFortPlayerStateAthena::EnsureSpectatingTarget(const FObjectHandle& Target) const
{
    if (!Object || Object == Target) return false;
    const auto Previous = Object.GetObjectProperty("SpectatingTarget");
    if (!Previous && !Target) return true;
#if FORT_PLATFORM_MAC
    const auto& Runtime = Object.GetRuntime();
    const auto& Image = Runtime.GetImage();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    const auto SetTarget = Image.GetBaseAddress() + Offsets.SetSpectatingTarget;
    if (!Offsets.SetSpectatingTarget || Image.GetBuildIdentifier() != Offsets.MachObjectUUID ||
        Image.FindDeclaredFunctionStart(SetTarget) != SetTarget ||
        !Object.IsA("/Script/FortniteGame.FortPlayerStateZone") ||
        (Target && !Target.IsA("/Script/FortniteGame.FortPlayerStateZone"))) return false;

    const auto Registered = [&] {
        if (!Target) return true;
        const auto Spectators = Target.GetPropertyAddress("Spectators");
        if (!Spectators) return false;
        const auto& Memory = Runtime.GetMemory();
        const auto Array = Memory.Read<FScriptArrayView>(Spectators + FortSpectating::SpectatorArrayOffset);
        return FortSpectating::ContainsViewer(Memory, Array, Object.GetAddress());
    };
    if (Previous == Target && Registered()) return true;

    // A camera change or OnRep alone never enrolls the viewer. Let the game
    // update its fast arrays on the game thread, including on switch or reboot.
    auto& Bridge = Runtime.GetBridge();
    Bridge.CallFunction(SetTarget, {Object.GetAddress(), Target.GetAddress()});
    if (!Bridge.WasLastCallSuccessful() || Object.GetObjectProperty("SpectatingTarget") != Target || !Registered())
        return false;
    if (Previous && Previous != Target) AActor(Previous).ForceNetUpdate();
    if (Target) AActor(Target).ForceNetUpdate();
    AActor(Object).ForceNetUpdate();
#else
    if (Previous == Target) return true;
    if (!Object.SetObjectProperty("SpectatingTarget", Target)) return false;
#endif
    if (Previous != Target) Object.InvokeFunction("OnRep_SpectatingTarget");
    return true;
}

void AFortPlayerStateAthena::SetDeathCause(EDeathCause Cause)
{
    if (!Object.HasProperty("DeathCause"))
    {
        return;
    }

    Object.SetProperty<uint8>("DeathCause", ToUnderlying(Cause));
}

void AFortPlayerStateAthena::ForceNetUpdate()
{
    Object.InvokeFunction("ForceNetUpdate");
}

void AFortPlayerPawnAthena::SetMaxHealth(float Value)
{
    struct FSetMaxHealthParameters
    {
        float NewHealthVal = 0.0f;
        uint8 Padding[4] = {};
    } Parameters;

    Parameters.NewHealthVal = Value;
    Object.InvokeFunction("SetMaxHealth", &Parameters, sizeof(Parameters));
}

void AFortPlayerPawnAthena::SetMaxShield(float Value)
{
    struct FSetMaxShieldParameters
    {
        float NewShieldVal = 0.0f;
        uint8 Padding[4] = {};
    } Parameters;

    Parameters.NewShieldVal = Value;
    Object.InvokeFunction("SetMaxShield", &Parameters, sizeof(Parameters));
}

void AFortPlayerPawnAthena::SetHealth(float Value)
{
    struct FSetHealthParameters
    {
        float NewHealthVal = 0.0f;
        uint8 Padding[4] = {};
    } Parameters;

    Parameters.NewHealthVal = Value;
    Object.InvokeFunction("SetHealth", &Parameters, sizeof(Parameters));
}

void AFortPlayerPawnAthena::SetShield(float Value)
{
    struct FSetShieldParameters
    {
        float NewShieldVal = 0.0f;
        uint8 Padding[4] = {};
    } Parameters;

    Parameters.NewShieldVal = Value;
    Object.InvokeFunction("SetShield", &Parameters, sizeof(Parameters));
}

#if FORT_PLATFORM_MAC
namespace
{
    // The current value of a FortHealthSet attribute, read from memory. AI
    // perception reads every pawn's vitals each decision: a native getter
    // there is one remote call per pawn.
    bool ReadHealthSetAttribute(const FObjectHandle& Pawn, std::string_view Name, float& Value)
    {
        const auto HealthSet = Pawn.GetObjectProperty("HealthSet");
        if (!HealthSet) return false;
        const auto& Runtime = Pawn.GetRuntime();
        const auto Type = Runtime.FindObject("/Script/GameplayAbilities.GameplayAttributeData");
        const auto Current = Type ? Runtime.FindPropertyInStruct(Type.GetAddress(), "CurrentValue") : FPropertyInfo();
        const auto Attribute = HealthSet.FindProperty(Name);
        return Current.IsValid() && Current.ElementSize == sizeof(float) && Attribute.IsValid() && Current.Offset >= 0 &&
            Current.Offset + static_cast<int32>(sizeof(float)) <= Attribute.ElementSize &&
            Runtime.GetMemory().ReadRaw(HealthSet.GetAddress() + Attribute.Offset + Current.Offset, &Value, sizeof(Value)) && std::isfinite(Value);
    }
}
#endif

float AFortPlayerPawnAthena::GetHealth() const
{
#if FORT_PLATFORM_MAC
    float Value = 0;
    if (ReadHealthSetAttribute(Object, "Health", Value)) return Value;
#endif
    struct FGetHealthParameters
    {
        float ReturnValue = 0.0f;
        uint8 Padding[4] = {};
    } Parameters;

    Object.InvokeFunction("GetHealth", &Parameters, sizeof(Parameters));
    return Parameters.ReturnValue;
}

float AFortPlayerPawnAthena::GetShield() const
{
#if FORT_PLATFORM_MAC
    float Value = 0;
    if (ReadHealthSetAttribute(Object, "CurrentShield", Value)) return Value;
#endif
    struct FGetShieldParameters
    {
        float ReturnValue = 0.0f;
        uint8 Padding[4] = {};
    } Parameters;

    Object.InvokeFunction("GetShield", &Parameters, sizeof(Parameters));
    return Parameters.ReturnValue;
}

void AFortPlayerPawnAthena::RemoveMinimumClamps()
{
    const FObjectHandle HealthSet = Object.GetObjectProperty("HealthSet");
    if (!HealthSet)
    {
        return;
    }

    // FGameplayAttributeData starts with its vtable, so +8 is BaseValue: writing there
    // left a base health of 0 that the first storm tick or fall turned into a death.
    // Resolve FFortGameplayAttributeData::Minimum instead.
    const FUnrealRuntime& Runtime = Object.GetRuntime();
    const FObjectHandle AttributeType = Runtime.FindObject("/Script/FortniteGame.FortGameplayAttributeData");
    const FPropertyInfo Minimum = AttributeType ? Runtime.FindPropertyInStruct(AttributeType.GetAddress(), "Minimum") : FPropertyInfo();
    if (!Minimum.IsValid())
    {
        return;
    }

    for (const std::string_view Name : {"Health", "CurrentShield"})
    {
        const FRemoteAddress Address = HealthSet.GetPropertyAddress(Name);
        if (Address != InvalidRemoteAddress)
        {
            Runtime.GetMemory().Write<float>(Address + Minimum.Offset, 0.0f);
        }
    }
}

void AFortPlayerPawnAthena::DisableHealthRegeneration()
{
    static constexpr std::string_view RegenerationEffects[] = { "HealthRegenDelayGameplayEffect", "HealthRegenGameplayEffect", "ShieldRegenDelayGameplayEffect",
        "ShieldRegenGameplayEffect" };

    const FObjectHandle AbilitySystem = GetAbilitySystemComponent();

    for (const std::string_view EffectName : RegenerationEffects)
    {
        const FObjectHandle Effect = Object.GetObjectProperty(EffectName);
        if (!Effect || !AbilitySystem)
        {
            continue;
        }

        struct FRemoveActiveGameplayEffectBySourceEffectParameters
        {
            FRemoteAddress GameplayEffect = InvalidRemoteAddress;
            FRemoteAddress InstigatorAbilitySystemComponent = InvalidRemoteAddress;
            int32 StacksToRemove = 1;
            uint8 Padding[4] = {};
        } Parameters;

        Parameters.GameplayEffect = Effect.GetAddress();
        Parameters.InstigatorAbilitySystemComponent = AbilitySystem.GetAddress();

        AbilitySystem.InvokeFunction("RemoveActiveGameplayEffectBySourceEffect", &Parameters, sizeof(Parameters));

        Object.SetObjectProperty(EffectName, FObjectHandle());
    }
}

void AFortPlayerPawnAthena::SetCanBeDamaged(bool bValue)
{
    Object.SetBoolProperty("bCanBeDamaged", bValue);
}

FObjectHandle AFortPlayerPawnAthena::GetAbilitySystemComponent() const
{
    return Object.GetObjectProperty("AbilitySystemComponent");
}

FObjectHandle AFortPlayerPawnAthena::GetCharacterMovement() const
{
    return Object.GetObjectProperty("CharacterMovement");
}

void AFortPlayerPawnAthena::SetMovementMode(EMovementMode Mode, uint8 CustomMode)
{
    const FObjectHandle Movement = GetCharacterMovement();
    if (!Movement)
    {
        return;
    }

    struct FSetMovementModeParameters
    {
        uint8 NewMovementMode = 0;
        uint8 NewCustomMode = 0;
        uint8 Padding[6] = {};
    } Parameters;

    Parameters.NewMovementMode = ToUnderlying(Mode);
    Parameters.NewCustomMode = CustomMode;

    Movement.InvokeFunction("SetMovementMode", &Parameters, sizeof(Parameters));
}

AFortPlayerStateAthena AFortPlayerControllerAthena::GetPlayerState() const
{
    return AFortPlayerStateAthena(Object.GetObjectProperty("PlayerState"));
}

AFortPlayerPawnAthena AFortPlayerControllerAthena::GetPawn() const
{
    return AFortPlayerPawnAthena(Object.GetObjectProperty("Pawn"));
}

void AFortPlayerControllerAthena::SetPawn(const AFortPlayerPawnAthena& Pawn)
{
    Object.SetObjectProperty("Pawn", Pawn.GetObject());
    Object.SetObjectProperty("AcknowledgedPawn", Pawn.GetObject());
    Object.InvokeFunction("OnRep_Pawn");
}

FObjectHandle AFortPlayerControllerAthena::GetNetConnection() const
{
    return Object.GetObjectProperty("NetConnection");
}

bool AFortPlayerControllerAthena::IsRemote() const
{
    return Object.IsA("PlayerController") && static_cast<bool>(GetNetConnection());
}

bool AFortPlayerControllerAthena::HasAcknowledgedPawn() const
{
    const FObjectHandle Pawn = Object.GetObjectProperty("Pawn");
    return Pawn && Object.GetObjectProperty("AcknowledgedPawn") == Pawn;
}

void AFortPlayerControllerAthena::RetryClientRestart() const
{
    FRemoteAddress Pawn = GetPawn().GetAddress();
    if (Pawn != InvalidRemoteAddress) Object.InvokeFunction("ClientRetryClientRestart", &Pawn, sizeof(Pawn));
}

FObjectHandle AFortPlayerControllerAthena::GetWorldInventory() const
{
    return Object.GetObjectProperty("WorldInventory");
}

FObjectHandle AFortPlayerControllerAthena::GetQuickBars() const
{
    return Object.GetObjectProperty("QuickBars");
}

bool AFortPlayerControllerAthena::IsDisconnecting() const
{
    return Object.GetBoolProperty("bIsDisconnecting", false);
}

bool AFortPlayerControllerAthena::HasClientFinishedLoading() const
{
    return Object.GetBoolProperty("bHasClientFinishedLoading", false);
}

void AFortPlayerControllerAthena::MarkServerLoadingComplete()
{
    Object.SetBoolProperty("bHasServerFinishedLoading", true);
    Object.InvokeFunction("OnRep_bHasServerFinishedLoading");
}

void AFortPlayerControllerAthena::MarkLoadingComplete()
{
    Object.SetBoolProperty("bIsDisconnecting", false);
    Object.SetBoolProperty("bHasClientFinishedLoading", true);
    Object.SetBoolProperty("bHasServerFinishedLoading", true);
    Object.SetBoolProperty("bHasInitiallySpawned", true);
    Object.InvokeFunction("OnRep_bHasServerFinishedLoading");
}

void AFortPlayerControllerAthena::RegisterWithQuestManager() const
{
    const FObjectHandle XPComponent = Object.GetObjectProperty("XPComponent");
    if (!XPComponent || XPComponent.GetBoolProperty("bRegisteredWithQuestManager"))
    {
        return;
    }

    // Replicated to a guest, whose own game runs the OnRep. For the listen
    // player, the OnRep reads its profile at once and fills CurrentLevel.
    XPComponent.SetBoolProperty("bRegisteredWithQuestManager", true);
    XPComponent.InvokeFunction("OnRep_bRegisteredWithQuestManager");

    const int32 Level = XPComponent.GetProperty<int32>("CurrentLevel", 0);
    AFortPlayerStateAthena PlayerState = GetPlayerState();
    if (Level > 0 && PlayerState)
    {
        PlayerState.SetSeasonLevelUIDisplay(Level);
    }
}

void AFortPlayerControllerAthena::Possess(const AFortPlayerPawnAthena& Pawn)
{
    struct FPossessParameters
    {
        FRemoteAddress InPawn = InvalidRemoteAddress;
    } Parameters;

    Parameters.InPawn = Pawn.GetAddress();
    Object.InvokeFunction("Possess", &Parameters, sizeof(Parameters));
}

void AFortPlayerControllerAthena::SetOverriddenBackpackSize(int32 Value)
{
    if (Object.HasProperty("OverriddenBackpackSize"))
    {
        Object.SetProperty<int32>("OverriddenBackpackSize", Value);
    }
}

void AFortPlayerControllerAthena::ServerReturnToMainMenu()
{
    Object.InvokeFunction("ServerReturnToMainMenu");
}

bool AFortPlayerControllerAthena::ClientReturnToMainMenu(const std::string& Message) const
{
    // The leave button's ReturnToMainMenu (and the "disconnect" command) wait for the MCP
    // game session to be destroyed, which never happens here ("Can't end session
    // (GameSession) in state Destroying"). The end-of-match kick goes through this RPC
    // instead, which disconnects and travels to the front end right away.
    struct FTextView
    {
        uint8 Bytes[0x18] = {};
    } Reason;

    // A zeroed FText has no text data and crashes the client when it logs the reason.
    const FUnrealRuntime& Runtime = Object.GetRuntime();
    const FObjectHandle TextLibrary = Runtime.GetClassDefaultObject("KismetTextLibrary");
    if (!TextLibrary)
    {
        return false;
    }
    if (Message.empty())
    {
        if (!TextLibrary.InvokeFunction("GetEmptyText", &Reason, sizeof(Reason))) return false;
    }
    else
    {
        struct FStringToTextParameters
        {
            FRemoteAddress Data = InvalidRemoteAddress;
            int32 Num = 0;
            int32 Max = 0;
            FTextView ReturnValue;
        } Parameters;
        static_assert(sizeof(FStringToTextParameters) == 0x28);
        const std::wstring Wide = FStringConv::ToWide(Message);
        Parameters.Data = Runtime.AllocateTransientWideString(Wide);
        Parameters.Num = Parameters.Max = static_cast<int32>(FStringConv::ToGameString(Wide).size() + 1);
        if (!Parameters.Data || !TextLibrary.InvokeFunction("Conv_StringToText", &Parameters, sizeof(Parameters))) return false;
        Reason = Parameters.ReturnValue;
    }

    return Object.InvokeFunction("ClientReturnToMainMenuWithTextReason", &Reason, sizeof(Reason));
}

void AFortPlayerControllerAthena::ClientTravelToMap(const std::string& Url)
{
    const FUnrealRuntime& Runtime = Object.GetRuntime();

    const std::wstring WideUrl = FStringConv::ToWide(Url);
    const FRemoteAddress UrlStorage = Runtime.AllocateTransientWideString(WideUrl);

    struct FSwitchLevelParameters
    {
        FRemoteAddress UrlData = InvalidRemoteAddress;
        int32 UrlNum = 0;
        int32 UrlMax = 0;
    } Parameters;

    Parameters.UrlData = UrlStorage;
    Parameters.UrlNum = static_cast<int32>(FStringConv::ToGameString(WideUrl).size() + 1);
    Parameters.UrlMax = Parameters.UrlNum;

    Object.InvokeFunction("SwitchLevel", &Parameters, sizeof(Parameters));
}

void AFortPlayerControllerAthena::RespawnAfterDeath()
{
    Object.InvokeFunction("RespawnPlayerAfterDeath");
}

void AFortPlayerControllerAthena::ActivateQuickBarSlot(EFortQuickBars QuickBar, int32 Slot)
{
    struct FActivateSlotParameters
    {
        uint8 QuickBarType = 0;
        uint8 Padding[3] = {};
        int32 Slot = 0;
        float ActivateDelay = 0.0f;
        bool bUpdatePreviousFocusedSlot = true;
        uint8 TrailingPadding[3] = {};
    } Parameters;

    Parameters.QuickBarType = ToUnderlying(QuickBar);
    Parameters.Slot = Slot;

    Object.InvokeFunction("ActivateSlot", &Parameters, sizeof(Parameters));
}

void AFortPlayerControllerAthena::ForceUpdateQuickBar(EFortQuickBars QuickBar)
{
    // This is an owning-client RPC in 13.40, with one byte of parameters.
    // Calling the unprefixed name silently failed to refresh guests' bars.
    uint8 QuickBarToRefresh = ToUnderlying(QuickBar);
    Object.InvokeFunction("ClientForceUpdateQuickbar", &QuickBarToRefresh, sizeof(QuickBarToRefresh));
}

void AFortPlayerControllerAthena::HandleWorldInventoryLocalUpdate()
{
    Object.InvokeFunction("HandleWorldInventoryLocalUpdate");
}

void AFortPlayerControllerAthena::SendEndOfMatch()
{
    struct FClientSendEndBattleRoyaleMatchForPlayerParameters
    {
        bool bSuccess = false;
        uint8 Padding[7] = {};
        uint8 RewardResult[0x40] = {};
    } Parameters;

    // bSuccess acknowledges the result delivery; it does not mean a victory.
    Parameters.bSuccess = true;
    Object.InvokeFunction("ClientSendEndBattleRoyaleMatchForPlayer", &Parameters, sizeof(Parameters));
}

void AFortPlayerControllerAthena::SendMatchResult(int32 Place, int32 TotalPlayers, bool bVictory)
{
    GetPlayerState().SetPlace(Place);
    struct { int32 Place; int32 TotalPlayers; } TeamStats{Place, TotalPlayers};
    Object.InvokeFunction("ClientSendTeamStatsForPlayer", &TeamStats, sizeof(TeamStats));

    // The end screen waits for both team and match statistics. Build its buffer
    // from reflection so the struct size and bIsValid offset follow the client.
    const auto& Runtime = Object.GetRuntime();
    const auto Function = Object.FindFunction("ClientSendMatchStatsForPlayer");
    const auto StatsStruct = Runtime.FindObject("ScriptStruct FortniteGame.AthenaMatchStats");
    if (Function && StatsStruct)
    {
        const auto Size = Runtime.GetMemory().Read<uint16>(Function.GetAddress() + Runtime.GetLayout().UFunction_FunctionFlags + 6);
        const auto Valid = Runtime.FindPropertyInStruct(StatsStruct.GetAddress(), "bIsValid");
        if (Size > 0 && Size <= 4096 && Valid.IsValid() && Valid.Offset + Valid.ByteOffset < Size)
        {
            std::vector<uint8> Stats(Size, 0);
            Stats[Valid.Offset + Valid.ByteOffset] = Valid.bIsBitfield ? Valid.FieldMask : 1;
            Object.InvokeFunctionHandle(Function, Stats.data(), Stats.size());
        }
    }
    SendEndOfMatch();
    if (!bVictory) Object.InvokeFunction("ClientNotifyTeamLost");
}

bool AFortPlayerControllerAthena::EnterSpectating(const FObjectHandle& TargetPlayerState)
{
    const auto& Runtime = Object.GetRuntime();
    const auto PlayerState = GetPlayerState().GetObject();
    if (!Object || !PlayerState) return false;
    const auto Report = Object.GetPropertyAddress("PlayerDeathReport");
    const auto ReportStruct = Runtime.FindObject("ScriptStruct FortniteGame.FortPlayerDeathReport");
    const auto Location = ReportStruct ? Runtime.FindPropertyInStruct(ReportStruct.GetAddress(), "ViewLocationAtTimeOfDeath") : FPropertyInfo();
    const auto Rotation = ReportStruct ? Runtime.FindPropertyInStruct(ReportStruct.GetAddress(), "ViewRotationAtTimeOfDeath") : FPropertyInfo();
    if (Report && Location.IsValid() && Rotation.IsValid())
    {
        struct { FVector Location; FRotator Rotation; } Camera{
            Runtime.GetMemory().Read<FVector>(Report + Location.Offset),
            Runtime.GetMemory().Read<FRotator>(Report + Rotation.Offset)};
        Object.InvokeFunction("ClientSetSpectatorCamera", &Camera, sizeof(Camera));
    }
    Object.InvokeFunction("UnPossess");
    const bool bSpectatorSet = PlayerState.SetBoolProperty("bIsSpectator", true);
    FName State = Runtime.CreateName("Spectating");
    if (!Object.InvokeFunction("ClientGotoState", &State, sizeof(State))) return false;

    const auto TargetPawn = TargetPlayerState.GetObjectProperty("PawnPrivate");
    Object.SetObjectProperty("PlayerToSpectateOnDeath", TargetPawn);
    const bool bTargetSet = AFortPlayerStateAthena(PlayerState).EnsureSpectatingTarget(TargetPlayerState);
    if (TargetPawn)
    {
        struct
        {
            FRemoteAddress NewViewTarget;
            float BlendTime = 0.0f;
            uint8 BlendFunc = 0;
            uint8 Padding[3] = {};
            float BlendExp = 0.0f;
            bool bLockOutgoing = false;
            uint8 Tail[3] = {};
        } View{TargetPawn.GetAddress()};
        Object.InvokeFunction("SetViewTargetWithBlend", &View, sizeof(View));
    }
    return DidEnterSpectating(bool(Object.GetObjectProperty("NetConnection")), bSpectatorSet && bTargetSet,
        Object.GetNameProperty("StateName") == "Spectating");
}

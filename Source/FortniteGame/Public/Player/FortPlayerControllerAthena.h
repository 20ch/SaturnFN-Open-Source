#pragma once

#include "FortniteGame/Public/Gameplay/FortAthenaTypes.h"
#include "Runtime/Engine/Public/Engine/World.h"

class AFortPlayerStateAthena : public FObjectWrapper
{
public:
    using FObjectWrapper::FObjectWrapper;

    std::string GetPlayerName() const;

    // The player's SaturnFN account (its MCP unique ID), or empty for a bot or an unreadable ID.
    std::string GetAccountId() const;

    int32 GetTeamIndex() const;

    void SetTeamIndex(int32 Value, bool bAssignSquadId);

    void SetSquadId(uint8 Value);

    int32 GetKillScore() const;

    void SetKillScore(int32 Value);

    void SetPlace(int32 Value);

    void SetSeasonLevelUIDisplay(int32 Value);

    void SetHasFinishedLoading(bool bValue);

    void SetHasStartedPlaying(bool bValue);

    void SetHeroType(const FObjectHandle& HeroType);

    void SetCharacterPart(EFortCustomPartType PartType, const FObjectHandle& Part);

    void ApplyCharacterParts();

    FObjectHandle GetCurrentPawn() const;

    bool EnsureSpectatingTarget(const FObjectHandle& Target) const;

    void SetDeathCause(EDeathCause Cause);

    void ForceNetUpdate();
};

class AFortPlayerPawnAthena : public AActor
{
public:
    using AActor::AActor;

    void SetMaxHealth(float Value);

    void SetMaxShield(float Value);

    void SetHealth(float Value);

    void SetShield(float Value);

    float GetHealth() const;

    float GetShield() const;

    void RemoveMinimumClamps();

    void DisableHealthRegeneration();

    void SetCanBeDamaged(bool bValue);

    FObjectHandle GetAbilitySystemComponent() const;

    FObjectHandle GetCharacterMovement() const;

    void SetMovementMode(EMovementMode Mode, uint8 CustomMode);
};

class AFortPlayerControllerAthena : public FObjectWrapper
{
public:
    using FObjectWrapper::FObjectWrapper;

    AFortPlayerStateAthena GetPlayerState() const;

    AFortPlayerPawnAthena GetPawn() const;

    // The listen player's own pawn, acknowledged at once: a local controller has
    // no possession handshake. A guest acknowledges its pawn itself.
    void SetPawn(const AFortPlayerPawnAthena& Pawn);

    FObjectHandle GetNetConnection() const;

    // A guest playing from another Mac, as opposed to the host's own player or a bot.
    bool IsRemote() const;

    // Whether the server saw the guest acknowledge its current pawn
    // (ServerAcknowledgePossession). Until then it ignores the guest's moves.
    bool HasAcknowledgedPawn() const;

    // Resends the pawn to a guest whose game has not acknowledged it.
    void RetryClientRestart() const;

    FObjectHandle GetWorldInventory() const;

    FObjectHandle GetQuickBars() const;

    bool IsDisconnecting() const;

    // Whether a guest's game has told the server it finished loading the world
    // (ServerSetClientHasFinishedLoading).
    bool HasClientFinishedLoading() const;

    // What a dedicated server does once a joining player is set up on its side:
    // the guest's game may then finish its loading.
    void MarkServerLoadingComplete();

    void MarkLoadingComplete();

    // What a dedicated server does once the player's quests are loaded: the XP
    // component then reads the season level and the HUD shows the level bar.
    void RegisterWithQuestManager() const;

    void Possess(const AFortPlayerPawnAthena& Pawn);

    void SetOverriddenBackpackSize(int32 Value);

    void ServerReturnToMainMenu();

    // `Reason`, when given, is the text the player's game shows for the kick (the anti-cheat's removal).
    bool ClientReturnToMainMenu(const std::string& Reason = {}) const;

    void ClientTravelToMap(const std::string& Url);

    void RespawnAfterDeath();

    void ActivateQuickBarSlot(EFortQuickBars QuickBar, int32 Slot);

    void ForceUpdateQuickBar(EFortQuickBars QuickBar);

    void HandleWorldInventoryLocalUpdate();

    void SendEndOfMatch();

    void SendMatchResult(int32 Place, int32 TotalPlayers, bool bVictory);

    bool EnterSpectating(const FObjectHandle& TargetPlayerState = FObjectHandle());
};

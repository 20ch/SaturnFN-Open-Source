#pragma once

#include "MacMapWidget.h"
#include <cstddef>
#include <cstdint>

namespace FortMacAbilities
{
// UAbilitySystemComponent::InternalServerTryActiveAbility is compiled out of this
// client (WITH_SERVER_CODE): slot 275 of every ability system vtable points at an
// empty body. ServerTryActivateAbility, its event-data variant and the batched RPC
// Fortnite uses all end there, so a guest's game predicted its pickaxe swings,
// shots, heals and sprint while the host never ran them: no damage, no resources,
// and movement corrections wherever the ability changes speed.
// Verified layout of Mac CL 14190742.
constexpr uintptr_t InternalServerTryActiveAbilityRVA = 0x5e0240; // the empty stub, only in the 3 ASC vtables
constexpr uintptr_t InternalTryActivateAbilityRVA = 0x5da3c0;
constexpr uintptr_t FindFunctionByNameRVA = 0x4d61930;          // UClass::FindFunctionByName(FName, IncludeSuper)
constexpr unsigned ProcessEventSlot = 67;
constexpr uintptr_t ActivatableItemsOffset = 0x4f8;             // ActivatableAbilities (+0x3f0).Items (+0x108)
constexpr uintptr_t SpecStride = 0xc0;
constexpr uintptr_t SpecHandleOffset = 0xc, SpecAbilityOffset = 0x10, SpecActiveCountOffset = 0x28, SpecInputFlagsOffset = 0x29;
constexpr uint8_t SpecInputPressedBit = 0x1;
constexpr uintptr_t AbilityNetSecurityPolicyOffset = 0x1a1;
// UGameplayAbility::InstancingPolicy and bRetriggerInstancedAbility, as InternalTryActivateAbility reads them
// (0x5da8f0: InstancedPerActor and Spec.IsActive() then fail unless the ability retriggers).
constexpr uintptr_t AbilityInstancingPolicyOffset = 0xcf, AbilityRetriggerOffset = 0xd1;
constexpr uint8_t InstancedPerActor = 1;
enum ENetSecurityPolicy : uint8_t { ClientOrServer, ServerOnlyExecution, ServerOnlyTermination, ServerOnly };

// FPredictionKey: weak package map, Current, Base, bIsStale, bIsServerInitiated.
// Trivially copyable 16 bytes, so the engine passes it by value in two registers.
struct FPredictionKey
{
    int32_t ConnectionIndex, ConnectionSerial;
    int16_t Current, Base;
    uint8_t bIsStale, bIsServerInitiated, Padding[2];
};
static_assert(sizeof(FPredictionKey) == 16 && offsetof(FPredictionKey, Current) == 8);

struct FNatives
{
    // UAbilitySystemComponent::InternalTryActivateAbility: on the authority it takes
    // the client's key, tells the client it succeeded and activates the instance.
    bool (*TryActivate)(void* AbilitySystem, int32_t Handle, FPredictionKey Key, void** OutInstance, void* OnEnded,
        const void* TriggerEventData);
    // The ClientActivateAbilityFailed RPC: the guest ends its prediction and rolls it back.
    void (*Reject)(void* AbilitySystem, int32_t Handle, int16_t PredictionKey);
    // Counts what the engine still refuses (cooldown, cost, blocking tags), for the game's log.
    void (*Refused)(void* AbilitySystem, void* Ability, int16_t PredictionKey, bool bWasActive) = nullptr;
    // The server's weapon swap outlasts the guest's: Fortnite blocks every shot, reload and
    // search while Gameplay.Action.Player.ChangeEquipment is held, and the server lifts it
    // 400-600 ms after the equip RPC, after the guest's own swap ended and its first shot
    // left. Ends that swap if it is what refused the activation; true when it did.
    bool (*FinishWeaponSwap)(void* AbilitySystem) = nullptr;
};

inline uint8_t* FindSpec(void* AbilitySystem, int32_t Handle)
{
    auto* Items = FortMacMap::Field<uint8_t*>(AbilitySystem, ActivatableItemsOffset);
    const int32_t Count = FortMacMap::Field<int32_t>(AbilitySystem, ActivatableItemsOffset + sizeof(void*));
    for (int32_t Index = 0; Items && Index < Count; ++Index)
        if (FortMacMap::Field<int32_t>(Items + Index * SpecStride, SpecHandleOffset) == Handle) return Items + Index * SpecStride;
    return nullptr;
}

inline void SetInputPressed(uint8_t* Spec, bool bPressed)
{
    uint8_t& Flags = FortMacMap::Field<uint8_t>(Spec, SpecInputFlagsOffset);
    Flags = bPressed ? Flags | SpecInputPressedBit : Flags & ~SpecInputPressedBit;
}

// The engine's InternalServerTryActiveAbility: a client may only start abilities it
// was granted and that do not require server execution. InternalTryActivateAbility
// opens the prediction window with the client's key itself and confirms success;
// every refusal is answered so the client never keeps a prediction the host dropped.
inline void ServerTryActivateAbility(void* AbilitySystem, int32_t Handle, const FPredictionKey& Key,
    const void* TriggerEventData, const FNatives& Natives)
{
    uint8_t* Spec = FindSpec(AbilitySystem, Handle);
    void* Ability = Spec ? FortMacMap::Field<void*>(Spec, SpecAbilityOffset) : nullptr;
    if (!Ability)
    {
        Natives.Reject(AbilitySystem, Handle, Key.Current);
        return;
    }
    const uint8_t Security = FortMacMap::Field<uint8_t>(Ability, AbilityNetSecurityPolicyOffset);
    if (Security == ServerOnlyExecution || Security == ServerOnly)
    {
        Natives.Reject(AbilitySystem, Handle, Key.Current);
        return;
    }
    SetInputPressed(Spec, true);
    // The guest's game ends its shot or swing as soon as it is done there and starts the next one, while the server's
    // instance of the same ability can still be running (its end waits on the server's slower frames): the engine
    // then refused the new activation, so the guest saw its hit and its damage number and nobody took damage. The
    // guest is ahead: end the server's stale instance and start the new one, as a retriggering ability does.
    uint8_t& Retrigger = FortMacMap::Field<uint8_t>(Ability, AbilityRetriggerOffset);
    const uint8_t Retriggers = Retrigger;
    const bool bStale = FortMacMap::Field<uint8_t>(Ability, AbilityInstancingPolicyOffset) == InstancedPerActor &&
        FortMacMap::Field<uint8_t>(Spec, SpecActiveCountOffset) != 0;
    if (bStale) Retrigger = 1;
    void* Instance = nullptr;
    bool bActivated = Natives.TryActivate(AbilitySystem, Handle, Key, &Instance, nullptr, TriggerEventData);
    // The guest already waited out its swap before this shot: finish the server's and fire it.
    if (!bActivated && Natives.FinishWeaponSwap && Natives.FinishWeaponSwap(AbilitySystem))
        bActivated = Natives.TryActivate(AbilitySystem, Handle, Key, &Instance, nullptr, TriggerEventData);
    if (bStale) Retrigger = Retriggers;
    if (bActivated) return;
    if (Natives.Refused) Natives.Refused(AbilitySystem, Ability, Key.Current, bStale);
    Natives.Reject(AbilitySystem, Handle, Key.Current);
    // A failed activation can still grant or remove abilities: find the spec again.
    if (uint8_t* Current = FindSpec(AbilitySystem, Handle)) SetInputPressed(Current, false);
}
}

#pragma once

#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

class FFortAbilityGrantor
{
public:
    void Initialize(FEngineRuntime& InEngineRuntime);

    bool ApplyAthenaAbilities(const AFortPlayerPawnAthena& Pawn) const;

    bool GrantAbilitySet(const AFortPlayerPawnAthena& Pawn, std::string_view AbilitySetPath) const;

    static const std::vector<std::string>& GetProfileAbilitySets();

    bool GrantSingleAbility(const FObjectHandle& AbilitySystemComponent, const FObjectHandle& AbilityClass,
        const FObjectHandle& SourceObject = FObjectHandle()) const;

    // Removes every spec of the class. Unless forced, an active spec is kept and
    // the call returns false so that the ability can finish first.
    bool ClearAbility(const FObjectHandle& AbilitySystemComponent, const FObjectHandle& AbilityClass, bool bForce = false) const;

private:

    FEngineRuntime* EngineRuntime = nullptr;
};

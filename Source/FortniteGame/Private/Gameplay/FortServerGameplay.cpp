#include "FortniteGame/Public/Gameplay/FortServerGameplay.h"

#include "FortniteGame/Public/Athena/FortGameStateAthena.h"
#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Gameplay/FortBuildingGrid.h"
#include "FortniteGame/Public/Inventory/FortInventory.h"

#include "FortniteGame/Public/Gameplay/FortDuoMarkers.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>

namespace
{
    // Whether a granted ability plays this emote (its spec's SourceObject). Unknown is
    // returned when the spec layout cannot be verified.
    bool HasEmoteAbility(const FObjectHandle& ASC, const FObjectHandle& Asset, bool bActiveOnly, bool Unknown)
    {
        if (!Asset || !ASC) return false;
        const auto& Runtime = ASC.GetRuntime();
        const auto Spec = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpec");
        const auto ContainerType = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpecContainer");
        const auto Active = Runtime.FindPropertyInStruct(Spec.GetAddress(), "ActiveCount");
        const auto Source = Runtime.FindPropertyInStruct(Spec.GetAddress(), "SourceObject");
        const auto Items = Runtime.FindPropertyInStruct(ContainerType.GetAddress(), "Items");
        const auto Container = ASC.GetPropertyAddress("ActivatableAbilities");
        const int32 Stride = Runtime.GetMemory().Read<int32>(Spec.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        if (!Active.IsValid() || !Source.IsValid() || !Items.IsValid() || !Container || Stride != 0xc0) return Unknown;
        const auto Array = Runtime.GetMemory().Read<FScriptArrayView>(Container + Items.Offset);
        if (Array.ArrayNum < 0 || Array.ArrayNum > 4096 || (Array.ArrayNum && !Array.Data)) return Unknown;
        for (int32 I = 0; I < Array.ArrayNum; ++I) {
            const auto Entry = Array.Data + static_cast<uint64>(I) * Stride;
            if ((!bActiveOnly || Runtime.GetMemory().Read<uint8>(Entry + Active.Offset)) &&
                Runtime.GetMemory().ReadPointer(Entry + Source.Offset) == Asset.GetAddress()) return true;
        }
        return false;
    }

    bool HasActiveEmoteAbility(const FObjectHandle& Pawn)
    {
        // Without a verified spec layout, leave an accepted emote alone.
        return HasEmoteAbility(Pawn.GetObjectProperty("AbilitySystemComponent"),
            Pawn.GetObjectProperty("LastReplicatedEmoteExecuted"), true, true);
    }

    void ClearFinishedEmoteMovement(const FObjectHandle& Pawn)
    {
        if (!Pawn || Pawn.GetBoolProperty("bIsPlayingEmote") || Pawn.GetProperty<int32>("EmoteCount") > 0 ||
            (!Pawn.GetBoolProperty("bMovingEmote") && !Pawn.GetBoolProperty("bMovingEmoteForwardOnly") &&
             !Pawn.GetBoolProperty("bMovingEmoteFollowingOnly") && Pawn.GetProperty<float>("EmoteWalkSpeed") == 0)) return;
        // The ability is active while its montage loads, before EmoteStarted
        // sets bIsPlayingEmote/EmoteCount. Preserve traversal during that gap.
        if (HasActiveEmoteAbility(Pawn)) return;
        Pawn.SetBoolProperty("bMovingEmote", false);
        Pawn.SetBoolProperty("bMovingEmoteForwardOnly", false);
        Pawn.SetBoolProperty("bMovingEmoteFollowingOnly", false);
        Pawn.SetProperty<float>("EmoteWalkSpeed", 0);
        Pawn.InvokeFunction("OnRep_EmoteWalkSpeed");
        Pawn.InvokeFunction("OnRep_MovingEmote");
        Pawn.InvokeFunction("OnRep_MovingEmoteFollowingOnly");
        AActor(Pawn).ForceNetUpdate();
    }

    // The "Emote Together" prompt aims at a collision box that the pawn's OnRep adds
    // and removes. The host sets the flag itself, so it never receives that OnRep.
    void RefreshEmoteInteraction(const FObjectHandle& Pawn)
    {
        if (Pawn && Pawn.GetBoolProperty("bIsWaitingForEmoteInteraction") !=
            static_cast<bool>(Pawn.GetObjectProperty("EmoteInteractCollisionComponent")))
            Pawn.InvokeFunction("OnRep_WaitingForEmoteInteraction");
    }

    // A reflected UFunction's parameter buffer, filled by parameter name.
    class FReflectedParameters
    {
    public:
        FReflectedParameters(const FObjectHandle& InTarget, std::string_view FunctionName)
            : Target(InTarget)
            , Function(InTarget ? InTarget.FindFunction(FunctionName) : FObjectHandle())
            , Buffer(Function ? FortAssets::MakeParameters(InTarget.GetRuntime(), Function) : std::vector<uint8>())
        {
        }

        template<typename ValueType>
        FReflectedParameters& Set(std::string_view Name, const ValueType& Value)
        {
            const FPropertyInfo Property = Find(Name);
            if (FortAssets::FitsIn(Buffer, Property, sizeof(ValueType))) std::memcpy(Buffer.data() + Property.Offset, &Value, sizeof(ValueType));
            else bValid = false;
            return *this;
        }

        FReflectedParameters& SetBool(std::string_view Name, bool bValue)
        {
            const FPropertyInfo Property = Find(Name);
            if (!Property.IsValid() || Property.Offset + Property.ByteOffset >= static_cast<int32>(Buffer.size())) bValid = false;
            else if (bValue) Buffer[static_cast<size_t>(Property.Offset + Property.ByteOffset)] |= Property.FieldMask;
            return *this;
        }

        bool Invoke()
        {
            return bValid && Function && !Buffer.empty() && Target.InvokeFunctionHandle(Function, Buffer.data(), Buffer.size());
        }

        std::vector<FRemoteAddress> InvokeForActors(std::string_view Name)
        {
            const auto Field = Find(Name);
            if (!FortAssets::FitsIn(Buffer, Field, sizeof(FScriptArrayView))) return {};
            const auto& Runtime = Target.GetRuntime();
            const auto Realloc = Runtime.GetGlobals().MemoryRealloc;
            if (!Realloc || !Invoke()) return {};

            FScriptArrayView Actors;
            std::memcpy(&Actors, Buffer.data() + Field.Offset, sizeof(Actors));
            if (!Actors.Data) return {};
            std::vector<FRemoteAddress> Result;
            if (Actors.ArrayNum > 0 && Actors.ArrayNum <= Actors.ArrayMax && Actors.ArrayNum <= 256)
            {
                Result.resize(static_cast<size_t>(Actors.ArrayNum));
                if (!Runtime.GetMemory().ReadRaw(Actors.Data, Result.data(), Result.size() * sizeof(FRemoteAddress)))
                    Result.clear();
            }
            Runtime.GetBridge().CallFunction(Realloc, {Actors.Data, 0, 0});
            return Result;
        }

    private:
        FPropertyInfo Find(std::string_view Name) const
        {
            return Function ? Function.GetRuntime().FindPropertyInStruct(Function.GetAddress(), Name) : FPropertyInfo();
        }

        FObjectHandle Target;
        FObjectHandle Function;
        std::vector<uint8> Buffer;
        bool bValid = true;
    };

    void BreakOverlappingProps(const FObjectHandle& Building, const FObjectHandle& Controller)
    {
        // Query the placed mesh, including its rotation and mirroring. Static
        // props need not generate overlap events or occupy the structural grid.
        const auto Mesh = Building.GetObjectProperty("StaticMeshComponent");
        FTransform Transform;
        if (!Mesh || !Mesh.InvokeFunction("K2_GetComponentToWorld", &Transform, sizeof(Transform))) return;
        const auto& Runtime = Building.GetRuntime();
        const auto Library = Runtime.GetClassDefaultObject("KismetSystemLibrary");
        const auto PropClass = Runtime.FindClass("BuildingProp");
        if (!Library || !PropClass) return;

        // EObjectTypeQuery in 13.40: WorldStatic, WorldDynamic, PhysicsBody, Destructible.
        constexpr uint8 Types[] = {0, 1, 3, 5};
        const auto Data = Runtime.AcquireScratch(sizeof(Types));
        if (!Data || !Runtime.GetMemory().WriteRaw(Data, Types, sizeof(Types))) return;
        const FScriptArrayView ObjectTypes{Data, sizeof(Types), sizeof(Types)};
        const auto Props = FReflectedParameters(Library, "ComponentOverlapActors")
            .Set("Component", Mesh.GetAddress())
            .Set("ComponentTransform", Transform)
            .Set("ObjectTypes", ObjectTypes)
            .Set("ActorClassFilter", PropClass.GetAddress())
            .InvokeForActors("OutActors");
        for (const auto Address : Props)
        {
            const auto Prop = Runtime.MakeHandle(Address);
            if (Prop == Building || !CanBreakPropOnPlacement(Prop)) continue;
            // Run the prop's own death events (including Slurp), once per actor.
            FReflectedParameters(Prop, "BlueprintDie")
                .Set("Killer", Controller.GetAddress())
                .Set("DamageCauser", Building.GetAddress())
                .Invoke();
        }
    }

    FGuid GetHeldItemGuid(const FObjectHandle& Pawn)
    {
        const FObjectHandle Weapon = Pawn ? Pawn.GetObjectProperty("CurrentWeapon") : FObjectHandle();
        return Weapon ? Weapon.GetProperty<FGuid>("ItemEntryGuid") : FGuid();
    }

#if FORT_PLATFORM_MAC
    constexpr uintptr_t AssignWeakObjectRVA = 0x4edd620;
    constexpr uintptr_t InterruptReviveRVA = 0x295fae0;
    constexpr uintptr_t ResetRevivalTimerRVA = 0x29a5fd0;
    constexpr float ReviveNetworkTolerance = 0.25f;
    constexpr float MaxReviveDistance = 350.0f;

    bool CanReviveTeammate(const FObjectHandle& Reviver, const FObjectHandle& Pawn, const FObjectHandle& Target)
    {
        const auto Owner = Target.GetObjectProperty("Controller");
        if (!Reviver.IsA("FortPlayerControllerAthena") || !Owner.IsA("FortPlayerControllerAthena") || Reviver == Owner ||
            Owner.GetObjectProperty("Pawn") != Target || Pawn.GetObjectProperty("Controller") != Reviver ||
            AFortPlayerControllerAthena(Reviver).IsDisconnecting() || AFortPlayerControllerAthena(Owner).IsDisconnecting())
            return false;

        const auto IsLiveAuthority = [](const FObjectHandle& PlayerPawn) {
            return PlayerPawn.IsA("FortPlayerPawnAthena") && !PlayerPawn.GetBoolProperty("bIsDying") &&
                !PlayerPawn.GetBoolProperty("bActorIsBeingDestroyed") && !PlayerPawn.GetBoolProperty("bTearOff") &&
                PlayerPawn.GetProperty<uint8>("Role") == static_cast<uint8>(ENetRole::Authority);
        };
        if (!IsLiveAuthority(Target) || !IsLiveAuthority(Pawn) || !Target.GetBoolProperty("bIsDBNO") ||
            Target.GetBoolProperty("bIsBeingDBNOCarried") || Pawn.GetBoolProperty("bIsDBNO") ||
            Pawn.GetBoolProperty("bIsDBNOCarrying") || !(AFortPlayerPawnAthena(Pawn).GetHealth() > 0.0f)) return false;

        const auto TargetState = Owner.GetObjectProperty("PlayerState");
        const auto ReviverState = Reviver.GetObjectProperty("PlayerState");
        const uint8 Team = TargetState.GetProperty<uint8>("TeamIndex", 255);
        if (Team == 0 || Team == 255 || ReviverState.GetProperty<uint8>("TeamIndex", 255) != Team) return false;

        const auto Delta = AActor(Target).GetActorLocation() - AActor(Pawn).GetActorLocation();
        if (!(Delta.SizeSquared() <= MaxReviveDistance * MaxReviveDistance)) return false;
        struct { FRemoteAddress Other; FVector ViewPoint; uint8 bAlternateChecks; uint8 ReturnValue = 0; }
            Sight{Target.GetAddress(), {}, 1};
        static_assert(sizeof(Sight) == 24);
        return Reviver.InvokeFunction("LineOfSightTo", &Sight, sizeof(Sight)) && Sight.ReturnValue;
    }

    float ReadReviveTime(const FEngineRuntime& Engine)
    {
        float Now = -1.0f;
        Engine.GetWorld().GetGameState().InvokeFunction("GetServerWorldTimeSeconds", &Now, sizeof(Now));
        return Now;
    }

    FWeakObjectPtrView MakeGameplayReference(const FObjectHandle& Object)
    {
        const auto& Runtime = Object.GetRuntime();
        auto Reference = Runtime.ReadWeakObjectReference(Object);
        if (Reference.ObjectSerialNumber > 0) return Reference;

        // Newly created objects acquire a serial when first assigned to a
        // native FWeakObjectPtr. A read alone cannot initialize one.
        const auto Assign = Runtime.GetImage().GetBaseAddress() + AssignWeakObjectRVA;
        const auto Storage = Runtime.AcquireScratch(sizeof(Reference));
        if (!Storage || Runtime.GetImage().FindDeclaredFunctionStart(Assign) != Assign) return {};
        Runtime.GetBridge().CallFunction(Assign, {Storage, Object.GetAddress()});
        return Runtime.GetBridge().WasLastCallSuccessful() ? Runtime.GetMemory().Read<FWeakObjectPtrView>(Storage) : FWeakObjectPtrView{};
    }

    void EndDownedAbilities(const FObjectHandle& ASC, FName DBNOTag)
    {
        const auto& Runtime = ASC.GetRuntime();
        const auto& Memory = Runtime.GetMemory();
        const auto Spec = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpec");
        const auto ContainerType = Runtime.FindObject("/Script/GameplayAbilities.GameplayAbilitySpecContainer");
        const auto Container = ASC.GetPropertyAddress("ActivatableAbilities");
        const auto Items = Runtime.FindPropertyInStruct(ContainerType.GetAddress(), "Items");
        const auto Ability = Runtime.FindPropertyInStruct(Spec.GetAddress(), "Ability");
        const auto ActiveCount = Runtime.FindPropertyInStruct(Spec.GetAddress(), "ActiveCount");
        const auto Local = Runtime.FindPropertyInStruct(Spec.GetAddress(), "NonReplicatedInstances");
        const auto Replicated = Runtime.FindPropertyInStruct(Spec.GetAddress(), "ReplicatedInstances");
        if (!Spec || !Container || !Items.IsValid() || !Ability.IsValid() || !ActiveCount.IsValid() ||
            !Local.IsValid() || !Replicated.IsValid()) return;
        const int32 Stride = Memory.Read<int32>(Spec.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
        const auto Specs = Memory.Read<FScriptArrayView>(Container + Items.Offset);
        if (Stride != 0xc0 || !Specs.Data || Specs.ArrayNum < 0 || Specs.ArrayNum > 4096) return;

        std::vector<FWeakObjectPtrView> Instances;
        for (int32 Index = 0; Index < Specs.ArrayNum; ++Index)
        {
            const auto Entry = Specs.Data + static_cast<uint64>(Index) * Stride;
            if (!Memory.Read<uint8>(Entry + ActiveCount.Offset)) continue;
            const auto Default = Runtime.MakeHandle(Memory.ReadPointer(Entry + Ability.Offset));
            const auto Owned = Default.GetProperty<FScriptArrayView>("ActivationOwnedTags");
            bool bDownedAbility = false;
            for (int32 Tag = 0; Owned.Data && Tag < std::min(Owned.ArrayNum, 64); ++Tag)
                bDownedAbility |= Memory.Read<FName>(Owned.Data + Tag * sizeof(FName)) == DBNOTag;
            if (!bDownedAbility) continue;

            for (const auto Field : {Local, Replicated})
            {
                const auto List = Memory.Read<FScriptArrayView>(Entry + Field.Offset);
                for (int32 Instance = 0; List.Data && Instance < std::min(List.ArrayNum, 64); ++Instance)
                {
                    const auto Object = Runtime.MakeHandle(Memory.ReadPointer(List.Data + Instance * sizeof(FRemoteAddress)));
                    if (Object) Instances.push_back(MakeGameplayReference(Object));
                }
            }
        }
        // End the running instance so its cleanup executes and its grant remains
        // available for the next knock. Ending it can mutate the ASC's spec list.
        for (const auto& Instance : Instances)
            if (const auto AbilityInstance = Runtime.ResolveWeakObjectReference(Instance))
                AbilityInstance.InvokeFunction("K2_EndAbility");
    }

    constexpr uintptr_t BenchConsumeItemsRVA = 0x2cba4f0;
    constexpr int32 BenchConsumeItemsSlot = 398;
    constexpr uintptr_t BenchEvaluateResourceCostRVA = 0x2cb91d0;

    bool UpgradeWeaponAtBench(const FObjectHandle& Bench, FRemoteAddress Interaction)
    {
        if (!Bench || !Interaction || Bench.GetBoolProperty("bActorIsBeingDestroyed") ||
            Bench.GetProperty<uint8>("Role") != static_cast<uint8>(ENetRole::Authority)) return false;

        const auto& Runtime = Bench.GetRuntime();
        const auto& Memory = Runtime.GetMemory();
        const auto InteractionType = Runtime.FindObject("/Script/FortniteGame.InteractionType");
        const auto Field = [&](std::string_view Name) {
            return Runtime.FindPropertyInStruct(InteractionType.GetAddress(), Name);
        };
        const auto Type = Field("InteractionType");
        const auto RequestingController = Field("RequestingPlayerController");
        const auto RequestingPawn = Field("RequestingPawn");
        const auto RequestedItem = Field("OptionalObjectData");
        const auto Attempt = Field("InteractionBeingAttempted");
        if (RequestingController.ElementSize != sizeof(FWeakObjectPtrView) || RequestingPawn.ElementSize != sizeof(FWeakObjectPtrView) ||
            RequestedItem.ElementSize != sizeof(FWeakObjectPtrView) || Attempt.ElementSize != 1 ||
            Type.ElementSize != 1 || Memory.Read<uint8>(Interaction + Type.Offset) != 2) return false; // TInteractionType::IT_LongPress

        const auto Resolve = [&](const FPropertyInfo& Property) {
            return Runtime.ResolveWeakObjectReference(Memory.Read<FWeakObjectPtrView>(Interaction + Property.Offset));
        };
        // The native hold can carry just the pawn. Resolve its controller on
        // the server and check that it still possesses the pawn that interacted.
        const auto Pawn = Resolve(RequestingPawn);
        const auto Owner = Pawn.GetObjectProperty("Controller");
        const auto RequestedController = Resolve(RequestingController);
        if (!Owner.IsA("FortPlayerControllerAthena") || (RequestedController && RequestedController != Owner)) return false;
        const AFortPlayerControllerAthena Controller(Owner);
        if (Controller.GetPawn().GetObject() != Pawn || AFortPlayerPawnAthena(Pawn).GetHealth() <= 0 ||
            Pawn.GetBoolProperty("bIsDBNO")) return false;

        const uint8 InteractionAttempt = Memory.Read<uint8>(Interaction + Attempt.Offset);
        const bool bSidegrade = InteractionAttempt == 1; // EInteractionBeingAttempted::SecondInteraction
        if (InteractionAttempt > 2 || (bSidegrade && !Bench.GetBoolProperty("bAllowSecondInteraction"))) return false;
        const uint8 Direction = bSidegrade ? 2 : 1; // EFortWeaponUpgradeDirection::Horizontal / Vertical
        // The interaction carries the equipped weapon actor. Its item GUID links
        // it to the inventory, and a weapon swap invalidates the pending request.
        const auto HeldWeapon = Pawn.GetObjectProperty("CurrentWeapon");
        if (!HeldWeapon.IsA("FortWeaponRanged") || HeldWeapon != Resolve(RequestedItem)) return false;
        const FFortInventory Inventory(Controller);
        Inventory.SyncEquippedAmmo();
        const auto OldWeapon = Inventory.FindItemByGuid(HeldWeapon.GetProperty<FGuid>("ItemEntryGuid"));
        if (OldWeapon.Count != 1 || !OldWeapon.ItemDefinition.IsA("FortWeaponRangedItemDefinition")) return false;

        const auto Table = Bench.GetObjectProperty("UpgradeTable");
        const auto RowStruct = Table.GetObjectProperty("RowStruct");
        const auto RowField = [&](std::string_view Name) {
            return Runtime.FindPropertyInStruct(RowStruct.GetAddress(), Name);
        };
        const auto From = RowField("CurrentWeaponDef");
        const auto To = RowField("UpgradedWeaponDef");
        const auto UpgradeDirection = RowField("Direction");
        if (From.ElementSize != sizeof(FRemoteAddress) || To.ElementSize != sizeof(FRemoteAddress) || UpgradeDirection.ElementSize != 1)
            return false;
        FRemoteAddress Recipe = InvalidRemoteAddress;
        for (const auto& Row : FortAssets::ReadDataTableRows(Table))
        {
            if (Memory.ReadPointer(Row.Data + From.Offset) == OldWeapon.ItemDefinition.GetAddress() &&
                Memory.Read<uint8>(Row.Data + UpgradeDirection.Offset) == Direction)
            {
                Recipe = Row.Data;
                break;
            }
        }
        if (!Recipe) return false;
        const auto Definition = Runtime.MakeHandle(Memory.ReadPointer(Recipe + To.Offset));
        if (Definition == OldWeapon.ItemDefinition || !Definition.IsA("FortWeaponRangedItemDefinition") ||
            FFortInventory::GetMaxStackSize(Definition) != 1) return false;

        struct FMaterialCost
        {
            EFortResourceType Type;
            const char* Field;
            int32 Cost = 0;
            FFortItemEntryView Entry{};
        };
        FMaterialCost Materials[] = {{EFortResourceType::Wood, "WoodCost"}, {EFortResourceType::Metal, "MetalCost"},
            {EFortResourceType::Stone, "BrickCost"}};
        for (auto& Material : Materials)
        {
            const auto CostField = RowField(Material.Field);
            if (CostField.ElementSize != 1) return false;
            // The row stores a cost enum. The bench resolves it against its own
            // scalable floats, including the independent sidegrade curves.
            Material.Cost = static_cast<int32>(Runtime.GetBridge().CallFunction(
                Runtime.GetImage().GetBaseAddress() + BenchEvaluateResourceCostRVA, {Bench.GetAddress(), Recipe + CostField.Offset}));
            if (!Runtime.GetBridge().WasLastCallSuccessful() || Material.Cost < 0) return false;
            if (Material.Cost == 0) continue;
            Material.Entry = Inventory.FindItemByDefinition(Inventory.GetResourceDefinition(Material.Type));
            if (!Material.Entry.IsValid() || Material.Entry.Count < Material.Cost) return false;
        }

        const auto Before = Inventory.GetItems();
        if (Inventory.AddItem(Definition, 1, FFortLoot::GetClipSize(Definition)) != 1) return false;
        FGuid NewGuid;
        for (const auto& Item : Inventory.GetItems())
            if (Item.ItemDefinition == Definition && std::none_of(Before.begin(), Before.end(),
                [&](const auto& Previous) { return Previous.ItemGuid == Item.ItemGuid; }))
            {
                NewGuid = Item.ItemGuid;
                break;
            }
        if (!NewGuid.IsValid()) return false;

        // Charge materials only after the new entry exists. If the exchange
        // fails, restore its original counts and remove the provisional weapon.
        const auto RollBack = [&] {
            for (const auto& Material : Materials)
                if (Material.Cost > 0) Inventory.SetItemCount(Material.Entry.ItemGuid, Material.Entry.Count);
            if (GetHeldItemGuid(Pawn) == NewGuid) Inventory.EquipItem(OldWeapon.ItemGuid);
            Inventory.RemoveItem(NewGuid);
        };
        for (const auto& Material : Materials)
        {
            if (Material.Cost > 0 && !Inventory.ConsumeResource(Material.Type, Material.Cost))
            {
                RollBack();
                return false;
            }
        }
        if (!Inventory.EquipItem(NewGuid) || !Inventory.RemoveItem(OldWeapon.ItemGuid))
        {
            RollBack();
            return false;
        }
        Bench.SetProperty<uint8>("UpgradedWeaponRarity", Definition.GetProperty<uint8>("Rarity"));
        AActor(Bench).ForceNetUpdate();
        return true;
    }
#endif

    // A thrown item whose definition persists when empty (the crash pad) keeps its
    // last stack at zero so the weapon can finish the throw. The server removes it
    // afterwards, but that code is compiled out: the empty slot stayed and still
    // granted the jump prompt. Remove it once its throw is over; a held one hands
    // over to the pickaxe, as a dropped held item does.
    void RemoveEmptiedItems(const AFortPlayerControllerAthena& Controller)
    {
        const FObjectHandle Pawn = Controller.GetPawn().GetObject();
        if (!Pawn) return;
        const FFortInventory Inventory(Controller);
        const FObjectHandle Weapon = Pawn.GetObjectProperty("CurrentWeapon");
        const FGuid HeldGuid = GetHeldItemGuid(Pawn);
        const auto Items = Inventory.GetItems();
        for (auto It = Items.rbegin(); It != Items.rend(); ++It)
        {
            const auto& Entry = *It;
            if (!Entry.IsValid() || Entry.Count > 0 ||
                !(FFortInventory::OccupiesQuickbarSlot(Entry.ItemDefinition) || FFortInventory::IsTrap(Entry.ItemDefinition))) continue;
            const bool bHeld = Entry.ItemGuid == HeldGuid;
            if (bHeld && Weapon.GetObjectProperty("ActiveAbility")) continue;
            if (!Inventory.RemoveItem(Entry.ItemGuid)) continue;
            UE_LOG_DISPLAY("Inventory", "Removed the emptied " + Entry.ItemDefinition.GetName());
            const FFortItemEntryView Pickaxe = bHeld ? Inventory.FindFirstItemOfClass("FortniteGame.FortWeaponMeleeItemDefinition") : FFortItemEntryView();
            if (Pickaxe.IsValid()) Inventory.EquipItem(Pickaxe.ItemGuid);
        }
    }

    void SetEditingPlayer(const FObjectHandle& Building, const FObjectHandle& PlayerState)
    {
        Building.SetObjectProperty("EditingPlayer", PlayerState);
        Building.InvokeFunction("OnRep_EditingPlayer");
    }

    void SetEditActor(const FObjectHandle& EditTool, const FObjectHandle& Building)
    {
        EditTool.SetObjectProperty("EditActor", Building);
        EditTool.InvokeFunction("OnRep_EditActor");
    }

    // Equips the edit tool on the building and marks the player as its editor.
    bool StartEditing(const AFortPlayerControllerAthena& Controller, const FObjectHandle& Building)
    {
        const FObjectHandle Pawn = Controller.GetPawn().GetObject();
        const FObjectHandle PlayerState = Controller.GetPlayerState().GetObject();
        if (!Pawn || !PlayerState || !Building || !Building.IsA("BuildingSMActor") || !Building.GetBoolProperty("bPlayerPlaced") ||
            Building.GetBoolProperty("bDestroyed") || Building.GetBoolProperty("bActorIsBeingDestroyed"))
        {
            return false;
        }

        const FObjectHandle Editor = Building.GetObjectProperty("EditingPlayer");
        if (Editor && Editor != PlayerState)
        {
            return false;
        }

        // The stripped server body checked this: only a piece's own team edits it.
        if (Building.GetProperty<uint8>("TeamIndex", 255) != PlayerState.GetProperty<uint8>("TeamIndex", 254))
        {
            return false;
        }

        const FFortInventory Inventory(Controller);
        const FFortItemEntryView EditTool = Inventory.FindFirstItemOfClass("FortniteGame.FortEditToolItemDefinition");
        if (!EditTool.IsValid() || (GetHeldItemGuid(Pawn) != EditTool.ItemGuid && !Inventory.EquipItem(EditTool.ItemGuid)))
        {
            UE_LOG_WARNING("Building", "The edit tool could not be equipped");
            return false;
        }

        const FObjectHandle Tool = Pawn.GetObjectProperty("CurrentWeapon");
        if (!Tool || !Tool.IsA("FortWeap_EditingTool"))
        {
            return false;
        }

        // Equipping resets this flag, but consecutive edits can reuse the tool.
        Tool.SetBoolProperty("bEditConfirmed", false);
        SetEditingPlayer(Building, PlayerState);
        SetEditActor(Tool, Building);
        // The player's game waits for this tool and its target before its edit grid answers: send them on the next net
        // update rather than at their actors' own (slower) rate.
        AActor(Tool).ForceNetUpdate();
        AActor(Pawn).ForceNetUpdate();
        return true;
    }

    // After its ServerBeginEditingBuildingActor call returns, the client arms a
    // ClientSideEditPredictionTimeout timer that cancels the edit unless the
    // server's confirmation stops it. The listen-server player's call runs this
    // host synchronously, so the confirmation came before the timer and every
    // edit was cancelled 1.5 s later. A zero timeout arms no timer. A refused edit
    // has its answer already, so its timer cancels the predicted grid at once.
    void SetLocalEditPredictionTimeout(const FEngineRuntime& Engine, const FObjectHandle& Controller, bool bConfirmed)
    {
        if (!Controller || Controller != Engine.GetLocalPlayer().GetObjectProperty("PlayerController")) return;
        Controller.SetProperty("ClientSideEditPredictionTimeout", bConfirmed ? 0.0f : 0.01f);
    }

    bool IsLocalEditTarget(const FEngineRuntime& Engine, const FObjectHandle& Controller, const FObjectHandle& Building,
        bool bAllowClearedContext = false)
    {
        const auto& Runtime = Engine.GetUnrealRuntime();
        const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
        if (!Controller || !Building || Offsets.PlayerControllerBuildingContext < 0 || !Offsets.SetBuildingContext ||
            Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID ||
            Controller != Engine.GetLocalPlayer().GetObjectProperty("PlayerController")) return false;
        const auto ContextAddress = Controller.GetAddress() + Offsets.PlayerControllerBuildingContext;
        const auto Context = Runtime.GetMemory().Read<FWeakObjectPtrView>(ContextAddress);
        const auto ContextActor = Runtime.ResolveWeakObjectReference(Context);
        return ContextActor == Building || (!ContextActor && bAllowClearedContext);
    }

    // Native EndEdit clears the building context before sending the end RPC.
    // Retarget afterwards, so the next keyboard toggle need not await a trace.
    void RetargetLocalEditedBuilding(const FEngineRuntime& Engine, const FObjectHandle& Controller,
        const FObjectHandle& Building, const FObjectHandle& Replacement)
    {
        if (!Replacement || !IsLocalEditTarget(Engine, Controller, Building, true)) return;
        const auto& Runtime = Engine.GetUnrealRuntime();
        const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
        const auto ContextAddress = Controller.GetAddress() + Offsets.PlayerControllerBuildingContext;
        const auto Setter = Runtime.GetImage().GetBaseAddress() + Offsets.SetBuildingContext;
        if (Runtime.GetImage().FindDeclaredFunctionStart(Setter) != Setter) return;
        Runtime.GetBridge().CallFunction(Setter, {ContextAddress, Replacement.GetAddress(), Controller.GetAddress()});
        if (!Runtime.GetBridge().WasLastCallSuccessful()) return;
        if (Controller.GetObjectProperty("TargetedBuilding") == Building)
            Controller.SetObjectProperty("TargetedBuilding", Replacement);
    }

    // Identify the local preview separately from authoritative occupants.
    FRemoteAddress PredictedTwinAt(const FEngineRuntime& Engine, const FObjectHandle& Controller, const FObjectHandle& Class, const FVector& Location)
    {
        if (!Controller || Controller != Engine.GetLocalPlayer().GetObjectProperty("PlayerController")) return 0;
        const FUnrealRuntime& Runtime = Engine.GetUnrealRuntime();
        const FRemoteMemory& Memory = Runtime.GetMemory();
        const FRemoteAddress Array = Controller.GetPropertyAddress("PredictedBuildingSMActors");
        const auto View = Array ? Memory.Read<FScriptArrayView>(Array) : FScriptArrayView();
        if (!View.Data || View.ArrayNum <= 0 || View.ArrayNum > 256) return 0;
        std::vector<FRemoteAddress> Entries(static_cast<size_t>(View.ArrayNum));
        if (!Memory.ReadRaw(View.Data, Entries.data(), Entries.size() * sizeof(FRemoteAddress))) return 0;
        for (const FRemoteAddress Address : Entries)
        {
            const FObjectHandle Actor = Runtime.MakeHandle(Address);
            if (!Actor || Actor.GetClass() != Class || Actor.GetBoolProperty("bActorIsBeingDestroyed")) continue;
            const float Distance = (AActor(Actor).GetActorLocation() - Location).SizeSquared();
            if (std::isfinite(Distance) && Distance <= 1.0f) return Address;
        }
        return 0;
    }

    // Before its ServerCreateBuildingActor call, the client spawns a predicted
    // twin of the piece in PredictedBuildingSMActors, and an edit aimed at that
    // spot is retried every 0.1 s while the twin is listed. The server's piece
    // removes and destroys its twin in BeginPlay (0x2cf0190), but only when it
    // is not the authority, so the host's own piece left it for the whole
    // PredictedActorLifespan. Resolve it as that BeginPlay does: drop the
    // destroyed entries and the live twin of the same class at this grid point.
    void ResolvePredictedBuilding(const FEngineRuntime& Engine, const FObjectHandle& Controller, const FObjectHandle& Building)
    {
        if (!Controller || Controller != Engine.GetLocalPlayer().GetObjectProperty("PlayerController")) return;
        const FUnrealRuntime& Runtime = Engine.GetUnrealRuntime();
        const FRemoteMemory& Memory = Runtime.GetMemory();
        const FRemoteAddress Array = Controller.GetPropertyAddress("PredictedBuildingSMActors");
        const auto View = Array ? Memory.Read<FScriptArrayView>(Array) : FScriptArrayView();
        if (!View.Data || View.ArrayNum <= 0 || View.ArrayNum > 256) return;
        std::vector<FRemoteAddress> Entries(static_cast<size_t>(View.ArrayNum));
        if (!Memory.ReadRaw(View.Data, Entries.data(), Entries.size() * sizeof(FRemoteAddress))) return;

        const FVector Location = AActor(Building).GetActorLocation();
        const FObjectHandle Class = Building.GetClass();
        std::vector<FRemoteAddress> Kept;
        size_t TwinIndex = Entries.size();
        // BuildLoc is network-quantized. Allow its rounding without ever
        // removing a different grid piece when this request has no prediction.
        float ClosestDistance = 1.0f;
        for (const FRemoteAddress Address : Entries)
        {
            const FObjectHandle Actor = Runtime.MakeHandle(Address);
            if (!Actor || Actor.GetBoolProperty("bActorIsBeingDestroyed")) continue;
            Kept.push_back(Address);
            if (Actor == Building || Actor.GetClass() != Class) continue;
            const float Distance = (AActor(Actor).GetActorLocation() - Location).SizeSquared();
            if (std::isfinite(Distance) && Distance <= ClosestDistance)
            {
                TwinIndex = Kept.size() - 1;
                ClosestDistance = Distance;
            }
        }

        const FObjectHandle Twin = TwinIndex < Kept.size() ? Runtime.MakeHandle(Kept[TwinIndex]) : FObjectHandle();
        if (Twin) Kept.erase(Kept.begin() + static_cast<std::ptrdiff_t>(TwinIndex));
        if (Kept.size() == Entries.size()) return;
        if ((!Kept.empty() && !Memory.WriteRaw(View.Data, Kept.data(), Kept.size() * sizeof(FRemoteAddress))) ||
            !Memory.Write<int32>(Array + FUnrealLayout::FScriptArray_ArrayNum, static_cast<int32>(Kept.size())))
        {
            return;
        }
        if (Twin)
        {
            // A fast edit may already target the prediction being replaced.
            // Keep the native target on the real piece before destroying it.
            if (IsLocalEditTarget(Engine, Controller, Twin))
                RetargetLocalEditedBuilding(Engine, Controller, Twin, Building);
            AActor(Twin).DestroyActor();
        }
    }
}

void FFortServerGameplay::Initialize(FEngineRuntime& InEngine, int32 InBackpackSize)
{
    Engine = &InEngine;
    BackpackSize = std::max(InBackpackSize, 1);
    Hooks.Initialize(InEngine);
    Loot.Initialize(InEngine);
    Abilities.Initialize(InEngine);
    GadgetEffects.Initialize(Abilities);
    LocalBuildMode.Initialize(InEngine);
    BuildingEffects.Initialize(InEngine);
    InventoryLookup.Initialize(InEngine);
}

void FRecentBuilds::Record(const FVector& Location, float Yaw, FRemoteAddress Family, const FObjectHandle& Building)
{
    Remember({Location, Yaw, Family, MakeGameplayReference(Building)});
}

bool FRecentBuilds::HasLivePiece(const FUnrealRuntime& Runtime, const FVector& Location, float Yaw, FRemoteAddress Family) const
{
    return Occupied(Location, Yaw, Family, [&](const FWeakObjectPtrView& Reference) {
        const auto Actor = Runtime.ResolveWeakObjectReference(Reference);
        return Actor && !Actor.GetBoolProperty("bDestroyed") && !Actor.GetBoolProperty("bActorIsBeingDestroyed");
    });
}

void FFortServerGameplay::Install(bool bInLateGame, int32 TeamSize, bool bClassic)
{
    if (!Engine)
    {
        return;
    }

    bGuardBuildSlots = bClassic && !bInLateGame;
    RecentBuilds = {};
    BuildFamilies.clear();
    BuildingResourceTypes.clear();
    KnownBuildingClasses.clear();
    bLateGame = bInLateGame;
    bLateGameDuo = bLateGame && TeamSize == 2;
    NativeGameplay.Install(*Engine);
    Loot.InstallThrownConsumablePickup();
    Loot.InstallChugSplash();
    Loot.InstallFishing();
    InstallTrapSupportBuildingHook();
    InstallWeaponUpgradeHook();
    InventoryGrants.Install(*Engine);
    HeldObjects.Install(*Engine);
    ActorReveals.Install(*Engine);
    InventoryLookup.Refresh(Engine->GetUnrealRuntime().GetClassDefaultObject("FortInventory"));
    using FHandler = bool (FFortServerGameplay::*)(const FServerFunctionCall&);
    const std::pair<std::string_view, FHandler> Handlers[] = {
        {"ServerExecuteInventoryItem", &FFortServerGameplay::ExecuteInventoryItem},
        {"ServerCreateBuildingActor", &FFortServerGameplay::CreateBuildingActor},
        {"ServerBeginEditingBuildingActor", &FFortServerGameplay::BeginEditingBuildingActor},
        {"ServerEditBuildingActor", &FFortServerGameplay::EditBuildingActor},
        {"ServerEndEditingBuildingActor", &FFortServerGameplay::EndEditingBuildingActor},
        {"ServerAttemptInventoryDrop", &FFortServerGameplay::AttemptInventoryDrop},
        {"ServerAttemptInteract", &FFortServerGameplay::AttemptInteract},
        {"ServerHandlePickupInfo", &FFortServerGameplay::HandlePickup},
        {"ServerSendZiplineState", &FFortServerGameplay::SendZiplineState},
        {"ServerReviveFromDBNO", &FFortServerGameplay::ReviveFromDBNO},
        {"ServerDBNOReviveStarted", &FFortServerGameplay::StartReviving},
        {"ServerDBNOReviveInterrupted", &FFortServerGameplay::InterruptReviving},
        {"ServerPlayEmoteItem", &FFortServerGameplay::PlayEmote},
        {"PlayEmoteItem", &FFortServerGameplay::PlayEmote},
        {"ServerAddMapMarker", &FFortServerGameplay::AddMapMarker},
        {"ServerRemoveMapMarker", &FFortServerGameplay::RemoveMapMarker},
    };

    int32 Installed = 0;
    for (const auto& [Name, Handler] : Handlers)
    {
        // Building and editing hold the game thread while the host answers: their time is part of a build's delay.
        const bool bTimed = Name == "ServerCreateBuildingActor" || Name == "ServerEditBuildingActor" || Name == "ServerBeginEditingBuildingActor";
        if (Hooks.Install(Name, [this, Handler, Name, bTimed](const FServerFunctionCall& Call) {
                if (!bTimed || !LagCompensation) return (this->*Handler)(Call);
                const auto Start = std::chrono::steady_clock::now();
                const bool bHandled = (this->*Handler)(Call);
                LagCompensation->RecordHandler(Name, static_cast<uint64>(std::chrono::duration_cast<std::chrono::microseconds>(
                    std::chrono::steady_clock::now() - Start).count()));
                return bHandled;
            }))
        {
            ++Installed;
        }
    }
    if (LagCompensation && LagCompensation->InspectsHits())
    {
        const bool bHits = Hooks.Install("ServerSetReplicatedTargetData",
            [this](const FServerFunctionCall& Call) { return LagCompensation->InspectTargetData(Call); });
        UE_LOG_DISPLAY("LagCompensation", bHits ? std::string("Hitscan hits are judged (") + FortLagCompensation::ModeName(LagCompensation->GetMode()) + ")"
            : std::string("ServerSetReplicatedTargetData could not be hooked on this build: hits are not judged"));
    }

    UE_LOG_DISPLAY("ServerFunctions", "The host implements " + std::to_string(Installed) + "/" + std::to_string(std::size(Handlers)) +
        " server functions (inventory, building, editing, interactions, pickups, revive, emotes, map markers)");
    Hooks.Install("EmoteStopped", [this](const FServerFunctionCall& Call) { return StopEmote(Call); });
    Loot.LoadTables();
    const FObjectHandle DefaultController = Engine->GetUnrealRuntime().GetClassDefaultObject("FortPlayerControllerAthena");
    RefreshBuildingAffordHook(DefaultController);
    RefreshInventoryRemovalHooks(DefaultController);
    BuildingEffects.RefreshHooks();
}

void FFortServerGameplay::InstallWeaponUpgradeHook()
{
#if FORT_PLATFORM_MAC
    if (!Engine || WeaponUpgradeChannel != InvalidIndex) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
    const auto Default = Runtime.GetClassDefaultObject("BuildingItemWeaponUpgradeActor");
    if (!Default || Default.GetVirtualFunction(BenchConsumeItemsSlot) != Runtime.GetImage().GetBaseAddress() + BenchConsumeItemsRVA)
        return;
    // Replace the exchange behind the native hold interaction. The Mac
    // ConsumeItems removes the old item but its replacement grant is empty.
    const auto Slot = Runtime.GetMemory().ReadPointer(Default.GetAddress()) + BenchConsumeItemsSlot * sizeof(FRemoteAddress);
    WeaponUpgradeChannel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
        [this](const FHookInvocation& Hit) {
            const auto& Runtime = Engine->GetUnrealRuntime();
            return FHookResponse::OverrideWith(UpgradeWeaponAtBench(Runtime.MakeHandle(Hit.IntegerArguments[0]),
                Hit.IntegerArguments[1]) ? 1 : 0);
        });
#endif
}

void FFortServerGameplay::RefreshPlayer(const FObjectHandle& Controller)
{
    InventoryLookup.Refresh(Controller.GetObjectProperty("WorldInventory"));
    RemoveEmptiedItems(AFortPlayerControllerAthena(Controller));
    GadgetEffects.Refresh(AFortPlayerControllerAthena(Controller));
    BuildingEffects.RefreshHooks();
    Hooks.RefreshContext(Controller);
    Hooks.RefreshContext(Controller.GetObjectProperty("Pawn"));
    // Native callbacks emitted inside another bridge call pass through while
    // servicing. Repair their finished traversal state on the next refresh too.
    ClearFinishedEmoteMovement(Controller.GetObjectProperty("Pawn"));
    RefreshEmoteInteraction(Controller.GetObjectProperty("Pawn"));
    Hooks.RefreshContext(Controller.GetObjectProperty("InteractionComponent"));
    Hooks.RefreshContext(Controller.GetObjectProperty("MarkerComponent"));
    // A player's ability system component (FortAbilitySystemComponentAthena) has its own virtual table.
    if (LagCompensation && LagCompensation->InspectsHits())
        if (const auto Pawn = Controller.GetObjectProperty("Pawn")) Hooks.RefreshContext(Pawn.GetObjectProperty("AbilitySystemComponent"));
    RefreshBuildingAffordHook(Controller);
    RefreshInventoryRemovalHooks(Controller);
}

void FFortServerGameplay::TickLocalEditing()
{
    if (!Engine || PendingLocalEditTarget.Controller.ObjectIndex < 0) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto Controller = Runtime.ResolveWeakObjectReference(PendingLocalEditTarget.Controller);
    const auto Building = Runtime.ResolveWeakObjectReference(PendingLocalEditTarget.Building);
    const auto Replacement = Runtime.ResolveWeakObjectReference(PendingLocalEditTarget.Replacement);
    if (!Controller || Controller != Engine->GetLocalPlayer().GetObjectProperty("PlayerController") ||
        !Building || !Replacement || Replacement.GetBoolProperty("bActorIsBeingDestroyed"))
    {
        PendingLocalEditTarget = {};
        return;
    }

    // Native EndEdit clears EditBuildingActor before its conditional end RPC.
    // Wait for that local cleanup, and never change the target of an active edit.
    const auto Tool = Controller.GetObjectProperty("Pawn").GetObjectProperty("CurrentWeapon");
    if (Controller.GetObjectProperty("EditBuildingActor") ||
        (Tool.IsA("FortWeap_EditingTool") && Tool.GetObjectProperty("EditActor"))) return;

    PendingLocalEditTarget = {};
    RetargetLocalEditedBuilding(*Engine, Controller, Building, Replacement);
}

void FFortServerGameplay::RefreshInventoryRemovalHooks(const FObjectHandle& Controller)
{
#if FORT_PLATFORM_MAC
    if (!Engine || !Controller) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    if (Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID || Offsets.InventoryOwnerInterfaceOffset < 0) return;
    // The controller's own entry, and the thunk in its IFortInventoryOwnerInterface vtable.
    const struct { int32 ThisOffset; int32 Index; uint32 Expected; } Entries[] = {
        {0, Offsets.RemoveInventoryItemVirtualIndex, Offsets.RemoveInventoryItem},
        {Offsets.InventoryOwnerInterfaceOffset, Offsets.InventoryOwnerRemoveInventoryItemVirtualIndex, Offsets.InventoryOwnerRemoveInventoryItem},
    };
    for (const auto& Entry : Entries)
    {
        if (Entry.Index < 0 || !Entry.Expected) continue;
        const auto Slot = Runtime.GetMemory().ReadPointer(Controller.GetAddress() + Entry.ThisOffset) + Entry.Index * sizeof(FRemoteAddress);
        if (InventoryRemovalChannels.contains(Slot) || Runtime.GetMemory().ReadPointer(Slot) != Runtime.GetImage().GetBaseAddress() + Entry.Expected) continue;
        const int32 ThisOffset = Entry.ThisOffset;
        const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
            [this, ThisOffset](const FHookInvocation& Hit) {
                // (FGuid ItemGuid by value in two registers, int32 Count, bool bForceRemoveFromQuickBars, bool bForceRemoval)
                const AFortPlayerControllerAthena PC(Engine->GetUnrealRuntime().MakeHandle(Hit.IntegerArguments[0] - ThisOffset));
                FGuid ItemGuid;
                std::memcpy(&ItemGuid, &Hit.IntegerArguments[1], sizeof(ItemGuid));
                const bool bRemoved = PC && FFortInventory(PC).RemoveItemCount(ItemGuid, static_cast<int32>(Hit.IntegerArguments[3]),
                    (Hit.IntegerArguments[5] & 0xff) != 0);
                return FHookResponse::OverrideWith(bRemoved ? 1 : 0);
            });
        if (Channel != InvalidIndex)
        {
            Runtime.GetBridge().SetPassThroughWhileServicing(Channel, true);
            InventoryRemovalChannels.emplace(Slot, Channel);
        }
    }
#endif
}

void FFortServerGameplay::RefreshBuildingAffordHook(const FObjectHandle& Controller)
{
#if FORT_PLATFORM_MAC
    if (!Engine || !Controller) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    if (Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID || !Offsets.CanAffordBuilding ||
        Offsets.CanAffordBuildingVirtualIndex < 0) return;
    const auto Slot = Runtime.GetMemory().ReadPointer(Controller.GetAddress()) + Offsets.CanAffordBuildingVirtualIndex * sizeof(FRemoteAddress);
    if (BuildingAffordChannels.contains(Slot) || Runtime.GetMemory().ReadPointer(Slot) !=
        Runtime.GetImage().GetBaseAddress() + Offsets.CanAffordBuilding) return;
    const auto Channel = Runtime.GetBridge().InstallPointerHook(Slot, EHookDispatchMode::Blocking,
        [this](const FHookInvocation& Hit) {
            // The -1 level means a normal player piece; upgrades retain native pricing.
            if (static_cast<int32>(Hit.IntegerArguments[2]) != -1) return FHookResponse::ContinueToOriginal();
            const auto& Runtime = Engine->GetUnrealRuntime();
            const AFortPlayerControllerAthena PC(Runtime.MakeHandle(Hit.IntegerArguments[0]));
            const auto Class = Runtime.MakeHandle(Hit.IntegerArguments[1]);
            if (!PC || !Class || !IsBuildingClass(Class)) return FHookResponse::ContinueToOriginal();
            const int32 Type = GetBuildingResourceType(Class);
            const bool Allowed = PC.GetObject().GetBoolProperty("bBuildFree") || (Type >= 0 && Type <= 2 &&
                FFortInventory(PC).GetResourceCount(static_cast<EFortResourceType>(Type)) >= PlayerBuildingResourceCost);
            return FHookResponse::OverrideWith(Allowed);
        });
    if (Channel != InvalidIndex) {
        Runtime.GetBridge().SetPassThroughWhileServicing(Channel, true);
        BuildingAffordChannels.emplace(Slot, Channel);
    }
#endif
}

// Native trap validation, spawning, attachment and stack consumption remain in
// FortDecoTool/FortTrapTool. Restore only their missing support-piece helper.
void FFortServerGameplay::InstallTrapSupportBuildingHook()
{
#if FORT_PLATFORM_MAC
    if (!Engine || TrapSupportBuildingChannel != InvalidIndex) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    const auto Target = Runtime.GetImage().GetBaseAddress() + Offsets.TrapSupportBuildingSpawn;
    if (!Offsets.TrapSupportBuildingSpawn || Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID ||
        Runtime.GetImage().FindDeclaredFunctionStart(Target) != Target ||
        Runtime.GetMemory().Read<uint64>(Target) != 0xc35dc031e5894855ull) return;
    TrapSupportBuildingChannel = Runtime.GetBridge().InstallPaddedStubHook(Target, EHookDispatchMode::Blocking,
        [this](const FHookInvocation& Hit) {
            const auto& Runtime = Engine->GetUnrealRuntime();
            const AFortPlayerControllerAthena Controller(Runtime.MakeHandle(Hit.IntegerArguments[0]));
            const auto Pawn = Controller.GetPawn().GetObject();
            const auto Class = Runtime.MakeHandle(Hit.IntegerArguments[1]);
            const auto Weapon = Pawn.GetObjectProperty("CurrentWeapon");
            const FFortInventory Inventory(Controller);
            const auto Entry = Inventory.FindItemByGuid(Weapon.GetProperty<FGuid>("ItemEntryGuid"));
            // This helper is for normal support pieces requested by a held trap.
            if (!Pawn || Pawn.GetBoolProperty("bIsDying") || Pawn.GetBoolProperty("bIsDBNO") ||
                static_cast<int32>(Hit.IntegerArguments[2]) != -1 || !Weapon.IsA("FortDecoTool") ||
                !Entry.IsValid() || Entry.Count <= 0 || !FFortInventory::IsTrap(Entry.ItemDefinition))
                return FHookResponse::OverrideWith(0);
            const auto Classes = Engine->GetWorld().GetGameState().GetArrayProperty("AllPlayerBuildableClasses");
            bool bAllowedClass = false;
            if (Classes.Data && Classes.ArrayNum > 0 && Classes.ArrayNum <= 4096)
                for (int32 Index = 0; Index < Classes.ArrayNum; ++Index)
                    if (Runtime.GetMemory().ReadPointer(Classes.Data + static_cast<uint64>(Index) * sizeof(FRemoteAddress)) == Class.GetAddress())
                        { bAllowedClass = true; break; }
            if (!bAllowedClass) return FHookResponse::OverrideWith(0);
            FVector Location;
            FRotator Rotation;
            std::memcpy(&Location.X, &Hit.FloatArgumentBits[0], 8);
            std::memcpy(&Location.Z, &Hit.FloatArgumentBits[1], 4);
            std::memcpy(&Rotation.Pitch, &Hit.FloatArgumentBits[2], 8);
            std::memcpy(&Rotation.Roll, &Hit.FloatArgumentBits[3], 4);
            const auto Delta = Location - AActor(Pawn).GetActorLocation();
            if (!std::isfinite(Delta.SizeSquared()) || Delta.SizeSquared() > 2048.0f * 2048.0f)
                return FHookResponse::OverrideWith(0);
            return FHookResponse::OverrideWith(PlacePlayerBuilding(Controller, Class, Location, Rotation, false).GetAddress());
        });
    if (TrapSupportBuildingChannel != InvalidIndex)
        UE_LOG_DISPLAY("Building", "Restored native trap support placement");
#endif
}

bool FFortServerGameplay::SendZiplineState(const FServerFunctionCall& Call)
{
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    struct FZiplineState {
        FRemoteAddress Zipline;
        uint8 IsZiplining, Jumped, Pad[2];
        int32 AuthoritativeValue;
        FVector SocketOffset;
        float Began, EndedFromJump;
        uint8 Tail[4];
    };
    static_assert(sizeof(FZiplineState) == 40);
    const auto Pawn = Call.Context;
    const auto Field = Call.FindParameter("InZiplineState");
    const auto Destination = Pawn.GetPropertyAddress("ZiplineState");
    if (!Destination || !Field.IsValid() || Field.ElementSize != sizeof(FZiplineState)) return true;
    const auto State = Call.Read<FZiplineState>("InZiplineState");
    const auto Current = Runtime.GetMemory().Read<FZiplineState>(Destination);
    const auto Zipline = Runtime.MakeHandle(State.Zipline);
    if (State.IsZiplining > 1 || State.Jumped > 1 || State.AuthoritativeValue < Current.AuthoritativeValue ||
        !std::isfinite(State.SocketOffset.X) || !std::isfinite(State.SocketOffset.Y) || !std::isfinite(State.SocketOffset.Z) ||
        !std::isfinite(State.Began) || !std::isfinite(State.EndedFromJump) ||
        (State.Zipline && !Zipline.IsA("FortAthenaZipline")) ||
        (State.IsZiplining && (!Zipline || !Zipline.GetBoolProperty("bInitialized")))) return true;
    // The local pawn has already updated the state and movement before its RPC.
    if (!std::memcmp(&State, &Current, sizeof(State))) return true;
    const auto Notify = Runtime.GetImage().GetBaseAddress() + Offsets.NotifyZiplineState;
    if (!Offsets.NotifyZiplineState || Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID ||
        Runtime.GetImage().FindDeclaredFunctionStart(Notify) != Notify) return true;
    if (Runtime.GetMemory().Write(Destination, State)) {
        Runtime.GetBridge().CallFunction(Notify, {Pawn.GetAddress()});
        AActor(Pawn).ForceNetUpdate();
    }
    return true;
}

bool FFortServerGameplay::StopEmote(const FServerFunctionCall& Call)
{
    for (const auto& Expected : GetActiveBuildProfile().EngineOffsets.ServerFunctionExecs) {
        if (Expected.FunctionName != "EmoteStopped") continue;
        auto& Bridge = Engine->GetUnrealRuntime().GetBridge();
        Bridge.CallFunction(Engine->GetUnrealRuntime().GetImage().GetBaseAddress() + Expected.Implementation,
            {Call.Context.GetAddress(), Call.ReadObject("MontageItemDef").GetAddress()});
        if (!Bridge.WasLastCallSuccessful()) return true;
        ClearFinishedEmoteMovement(Call.Context);
        return true;
    }
    return false;
}

bool FFortServerGameplay::PlayEmote(const FServerFunctionCall& Call)
{
    const AFortPlayerControllerAthena Controller(Call.Context);
    const auto Pawn = Controller.GetPawn();
    const auto Object = Pawn.GetObject();
    const auto Asset = Call.ReadObject("EmoteAsset");
    UE_LOG_DISPLAY("Emotes", "Requested " + (Asset ? Asset.GetName() : std::string("missing asset")));
    if (!Pawn || !Asset.IsA("FortMontageItemDefinitionBase") || Object.GetBoolProperty("bIsDBNO") || Object.GetBoolProperty("bIsDying")) return true;
    bool Blocked = true;
    if (!Object.InvokeFunction("IsEmoteBlockedByMovement", &Blocked, sizeof(Blocked)) || Blocked) return true;
    const auto& Runtime = Engine->GetUnrealRuntime();
    // bGroupEmote marks one half of a synced emote that has found its partner. The leader's
    // half of Aura Transfer still names GAB_GroupEmoteRequest: running it again would end the
    // request that just paired the players, unpair them and wait for another partner.
    const auto Custom = Asset.GetBoolProperty("bGroupEmote") ? InvalidRemoteAddress : Asset.GetPropertyAddress("CustomDanceAbility");
    auto Ability = Custom ? FortAssets::ResolveSoftObject(Runtime, Custom, Runtime.FindClass("Class")) : FObjectHandle();
    if (!Ability) Ability = FortAssets::LoadAssetPath(Runtime, "/Game/Abilities/Emotes/GAB_Emote_Generic.GAB_Emote_Generic_C", Runtime.FindClass("Class"));
    const auto ASC = Pawn.GetAbilitySystemComponent();
    // Another emote gets a spec of its own. A guest is told to activate before a changed
    // SourceObject reaches it: it played the previous emote, then stopped the new one, which
    // left its EmoteCount raised (no weapons, corrected jumps) until the next emote. A handle
    // the guest does not know yet waits for its spec (0x5e10d0), SourceObject included.
    if (Ability && !HasEmoteAbility(ASC, Asset, false, true)) Abilities.ClearAbility(ASC, Ability, true);
    if (!Ability || !Abilities.GrantSingleAbility(ASC, Ability, Asset)) {
        UE_LOG_WARNING("Emotes", "Could not grant the ability for " + Asset.GetName()); return true;
    }
    const bool WasMoving = Object.GetBoolProperty("bMovingEmote");
    const bool WasForwardOnly = Object.GetBoolProperty("bMovingEmoteForwardOnly");
    const bool WasFollowingOnly = Object.GetBoolProperty("bMovingEmoteFollowingOnly");
    const float PreviousSpeed = Object.GetProperty<float>("EmoteWalkSpeed");
    Object.SetProperty<float>("EmoteRandomNum", Call.Read<float>("EmoteRandomNumber"));
    const auto ConfigureMovement = [&]() {
        Object.SetBoolProperty("bMovingEmote", Asset.GetBoolProperty("bMovingEmote"));
        Object.SetBoolProperty("bMovingEmoteForwardOnly", Asset.GetBoolProperty("bMoveForwardOnly"));
        Object.SetBoolProperty("bMovingEmoteFollowingOnly", Asset.GetBoolProperty("bMoveFollowingOnly"));
        Object.SetProperty<float>("EmoteWalkSpeed", Asset.GetProperty<float>("WalkForwardSpeed"));
    };
    ConfigureMovement();
    struct { FRemoteAddress Class; uint8 AllowRemote = 0; uint8 Result = 0; uint8 Pad[6]{}; } Parameters{Ability.GetAddress()};
    const bool Activated = ASC.InvokeFunction("TryActivateAbilityByClass", &Parameters, sizeof(Parameters)) && Parameters.Result;
    if (Activated) {
        // Reusing the generic ability can finish its previous emote during
        // activation. Its cleanup must not erase the new emote's configuration.
        ConfigureMovement();
        Object.InvokeFunction("OnRep_EmoteWalkSpeed");
        Object.InvokeFunction("OnRep_MovingEmote");
        Object.InvokeFunction("OnRep_MovingEmoteFollowingOnly");
        Controller.GetObject().SetObjectProperty("LastEmotePlayed", Asset);
        Object.SetObjectProperty("LastReplicatedEmoteExecuted", Asset);
        AActor(Object).ForceNetUpdate();
    } else {
        // A blocked/failed ability must not leave the attempted emote's speed
        // on the pawn, or disturb a moving emote that was already playing.
        Object.SetBoolProperty("bMovingEmote", WasMoving);
        Object.SetBoolProperty("bMovingEmoteForwardOnly", WasForwardOnly);
        Object.SetBoolProperty("bMovingEmoteFollowingOnly", WasFollowingOnly);
        Object.SetProperty<float>("EmoteWalkSpeed", PreviousSpeed);
        Object.InvokeFunction("OnRep_EmoteWalkSpeed");
        Object.InvokeFunction("OnRep_MovingEmote");
        Object.InvokeFunction("OnRep_MovingEmoteFollowingOnly");
        AActor(Object).ForceNetUpdate();
    }
    UE_LOG_DISPLAY("Emotes", Asset.GetName() + (Activated ? " activated" : " could not activate"));
    return true;
}

void FFortServerGameplay::Shutdown(bool bKeepWorldHooks)
{
    InventoryGrants.Shutdown();
    HeldObjects.Shutdown();
    InventoryLookup.Shutdown();
    ActorReveals.Shutdown();
    GadgetEffects.Shutdown();
    NativeGameplay.Shutdown();
    BuildingEffects.Shutdown();
    Hooks.Shutdown();
    ReviveHolds.clear();
    LastRevivePoll = 0;
    if (Engine && TrapSupportBuildingChannel != InvalidIndex)
        Engine->GetUnrealRuntime().GetBridge().RemoveHook(TrapSupportBuildingChannel);
    TrapSupportBuildingChannel = InvalidIndex;
    if (Engine && WeaponUpgradeChannel != InvalidIndex)
        Engine->GetUnrealRuntime().GetBridge().RemoveHook(WeaponUpgradeChannel);
    WeaponUpgradeChannel = InvalidIndex;
    if (Engine) for (const auto& [Slot, Channel] : BuildingAffordChannels) Engine->GetUnrealRuntime().GetBridge().RemoveHook(Channel);
    BuildingAffordChannels.clear();
    if (Engine) for (const auto& [Slot, Channel] : InventoryRemovalChannels) Engine->GetUnrealRuntime().GetBridge().RemoveHook(Channel);
    InventoryRemovalChannels.clear();
    PendingLocalEditTarget = {};
    LocalEditingController = {};
    LocalEditingBuilding = {};
    Loot.Reset(bKeepWorldHooks);
    LocalBuildMode.Reset();
    BuildingResourceTypes.clear();
    KnownBuildingClasses.clear();
    BuildFamilies.clear();
    RecentBuilds = {};
    bLoggedFirstBuild = false;
    RefusedOverlappingBuilds = 0;
    bLoggedFirstEdit = false;
}

bool FFortServerGameplay::ExecuteInventoryItem(const FServerFunctionCall& Call)
{
    const AFortPlayerControllerAthena Controller(Call.Context);
    const FObjectHandle Pawn = Controller.GetPawn().GetObject();
    const FGuid ItemGuid = Call.Read<FGuid>("ItemGuid");
    if (!Pawn || !ItemGuid.IsValid() || GetHeldItemGuid(Pawn) == ItemGuid)
    {
        return true;
    }

    // Weapons, building pieces and the edit tool equip through the pawn.
    const FFortInventory Inventory(Controller);
    const FFortItemEntryView Entry = Inventory.FindItemByGuid(ItemGuid);
    if (Entry.IsValid() && HeldObjects.IsSettling(Controller.GetObject(), Entry.ItemDefinition)) return true;
    if (!Inventory.EquipItem(ItemGuid, bLateGame))
    {
        UE_LOG_WARNING("ServerFunctions", "Could not equip " + (Entry.IsValid() ? Entry.ItemDefinition.GetName() : std::string("an item missing from the inventory")));
        return true;
    }

    // A building piece enters build mode and anything else leaves it; editing keeps it.
    if (Entry.IsValid() && !Entry.ItemDefinition.IsA("FortEditToolItemDefinition"))
    {
        LocalBuildMode.Sync(Controller, Entry.ItemDefinition.IsA("FortBuildingItemDefinition"));
    }
    return true;
}

bool FFortServerGameplay::IsBuildingClass(const FObjectHandle& Class) const
{
    if (!Class) return false;
    const FUnrealRuntime& Runtime = Engine->GetUnrealRuntime();
    const FRemoteAddress Address = Class.GetAddress();
    const auto Reference = Runtime.ReadWeakObjectReference(Class);
    // Two absent references must never compare equal and grant a false hit.
    const bool bHasReference = Reference.ObjectIndex >= 0 && Reference.ObjectSerialNumber > 0;
    if (bHasReference)
    {
        if (const auto Found = KnownBuildingClasses.find(Address); Found != KnownBuildingClasses.end())
        {
            if (Found->second.ObjectIndex == Reference.ObjectIndex && Found->second.ObjectSerialNumber == Reference.ObjectSerialNumber) return true;
            KnownBuildingClasses.erase(Found);
        }
    }
    else
    {
        KnownBuildingClasses.erase(Address);
    }
    const FObjectHandle Base = Runtime.FindClass("BuildingSMActor");
    FRemoteAddress Current = Address;
    for (int32 Depth = 0; Base && Current != InvalidRemoteAddress && Depth < 64; ++Depth)
    {
        if (Current == Base.GetAddress())
        {
            if (bHasReference) KnownBuildingClasses[Address] = Reference;
            return true;
        }
        Current = Runtime.GetMemory().ReadPointer(Current + Runtime.GetLayout().UStruct_SuperStruct);
    }
    return false;
}

int32 FFortServerGameplay::GetBuildingResourceType(const FObjectHandle& Class)
{
    if (const auto Found = BuildingResourceTypes.find(Class.GetAddress()); Found != BuildingResourceTypes.end())
    {
        return Found->second;
    }

    const FObjectHandle Default = Engine->GetUnrealRuntime().FindObject("Default__" + Class.GetName(), Class);
    const int32 Type = Default && Default.HasProperty("ResourceType") ? Default.GetProperty<uint8>("ResourceType", 0xFF) : InvalidIndex;
    if (bGuardBuildSlots && Default)
    {
        BuildFamilies[Class.GetAddress()] = Default.IsA("BuildingWall") ? FRecentBuilds::Wall :
            Default.IsA("BuildingStairs") ? FRecentBuilds::Stairs :
            Default.IsA("BuildingRoof") ? FRecentBuilds::Roof :
            Default.IsA("BuildingFloor") ? FRecentBuilds::Floor : Class.GetAddress();
    }
    BuildingResourceTypes[Class.GetAddress()] = Type;
    return Type;
}

bool FFortServerGameplay::CreateBuildingActor(const FServerFunctionCall& Call)
{
    const FUnrealRuntime& Runtime = Engine->GetUnrealRuntime();
    const FRemoteMemory& Memory = Runtime.GetMemory();
    const UWorld World = Engine->GetWorld();
    const AFortPlayerControllerAthena Controller(Call.Context);
    const FRemoteAddress Data = Call.GetParameterAddress("CreateBuildingData");
    const FObjectHandle DataType = Runtime.FindObject("/Script/FortniteGame.CreateBuildingActorData");
    if (!Controller.GetPawn() || !Data || !DataType)
    {
        return true;
    }

    const auto Field = [&](std::string_view Name) { return Runtime.FindPropertyInStruct(DataType.GetAddress(), Name); };
    const FPropertyInfo HandleField = Field("BuildingClassHandle");
    const FPropertyInfo LocationField = Field("BuildLoc");
    const FPropertyInfo RotationField = Field("BuildRot");
    const FPropertyInfo MirroredField = Field("bMirrored");
    if (!HandleField.IsValid() || !LocationField.IsValid() || !RotationField.IsValid())
    {
        return true;
    }

    const uint32 Handle = Memory.Read<uint32>(Data + HandleField.Offset);
    const FVector Location = Memory.Read<FVector>(Data + LocationField.Offset);
    const FRotator Rotation = Memory.Read<FRotator>(Data + RotationField.Offset);
    const bool bMirrored = MirroredField.IsValid() && (Memory.Read<uint8>(Data + MirroredField.Offset + MirroredField.ByteOffset) & MirroredField.FieldMask) != 0;
    if (!std::isfinite(Location.X) || !std::isfinite(Location.Y) || !std::isfinite(Location.Z) || !std::isfinite(Rotation.Yaw))
    {
        return true;
    }

    // The native implementation stops right after this lookup of the piece's class.
    const FScriptArrayView Classes = World.GetGameState().GetArrayProperty("AllPlayerBuildableClasses");
    const FObjectHandle Class = Classes.Data && Classes.ArrayNum > 0 && Handle < static_cast<uint32>(Classes.ArrayNum) ?
        Runtime.MakeHandle(Memory.ReadPointer(Classes.Data + static_cast<uint64>(Handle) * sizeof(FRemoteAddress))) : FObjectHandle();
    if (!Class || !IsBuildingClass(Class))
    {
        UE_LOG_WARNING("Building", "Unknown buildable class handle " + std::to_string(Handle) + " (" + std::to_string(Classes.ArrayNum) + " classes)");
        return true;
    }

    PlacePlayerBuilding(Controller, Class, Location, Rotation, bMirrored);
    return true;
}

FObjectHandle FFortServerGameplay::PlacePlayerBuilding(const AFortPlayerControllerAthena& Controller, const FObjectHandle& Class,
    const FVector& Location, const FRotator& Rotation, bool bMirrored)
{
    if (!Controller.GetPawn() || !IsBuildingClass(Class) ||
        !std::isfinite(Location.X) || !std::isfinite(Location.Y) || !std::isfinite(Location.Z) ||
        !std::isfinite(Rotation.Pitch) || !std::isfinite(Rotation.Yaw) || !std::isfinite(Rotation.Roll)) return {};
    const UWorld World = Engine->GetWorld();
    const int32 ResourceType = GetBuildingResourceType(Class);
    const bool bBuildFree = Controller.GetObject().GetBoolProperty("bBuildFree");
    const FFortInventory Inventory(Controller);
    if (!bBuildFree && (ResourceType < 0 || ResourceType > 2 ||
        Inventory.GetResourceCount(static_cast<EFortResourceType>(ResourceType)) < PlayerBuildingResourceCost))
    {
        return {};
    }

    const auto Family = bGuardBuildSlots ? BuildFamilies[Class.GetAddress()] : 0;
    const bool bAlreadyPlaced = bGuardBuildSlots &&
        RecentBuilds.HasLivePiece(Engine->GetUnrealRuntime(), Location, Rotation.Yaw, Family);
    const auto Prediction = PredictedTwinAt(*Engine, Controller.GetObject(), Class, Location);
    if (bAlreadyPlaced || ((!Prediction || bGuardBuildSlots) &&
        IsGridSpotTaken(QueryGridPlacement(Engine->GetUnrealRuntime(), World.GetObject(), Class, Location,
            Rotation, bMirrored, Prediction), Prediction != 0)))
    {
        if (RefusedOverlappingBuilds++ < 5)
            UE_LOG_DISPLAY("Building", "Refused " + Class.GetName() + ": its grid spot already holds a piece");
        return {};
    }

    const FTransform Transform = FTransform::FromLocationAndRotation(Location, Rotation);
    // On the host the predicted piece already occupies this exact transform.
    // Collision adjustment would move its authoritative twin off the grid;
    // remote clients have no prediction in this world and did not hit this.
    const FObjectHandle Building = World.BeginDeferredSpawnActor(Class, Transform, true);
    if (!Building)
    {
        UE_LOG_WARNING("Building", "Could not spawn " + Class.GetName());
        return {};
    }

    Building.SetBoolProperty("bPlayerPlaced", true);
    // Registration can render the complete default mesh before the native
    // initialization selects its animated materials and partial build state.
    AActor(Building).SetActorHiddenInGame(true);
    if (!World.FinishSpawningActor(Building, Transform))
    {
        AActor(Building).DestroyActor();
        UE_LOG_WARNING("Building", "Could not finish spawning " + Class.GetName());
        return {};
    }

    if (bMirrored)
    {
        bool bIsMirrored = true;
        Building.InvokeFunction("SetMirrored", &bIsMirrored, sizeof(bIsMirrored));
    }

    // Team, health and the build animation, as the server initializes a placed piece.
    const bool bInitialized = FReflectedParameters(Building, "InitializeKismetSpawnedBuildingActor")
        .Set("BuildingOwner", Building.GetAddress())
        .Set("SpawningController", Controller.GetAddress())
        .SetBool("bUsePlayerBuildAnimations", true)
        .Invoke();

    if (!bInitialized)
    {
        AActor(Building).DestroyActor();
        UE_LOG_WARNING("Building", "Could not initialize " + Class.GetName());
        return {};
    }

    // The native initialization leaves every player's piece on team 0.
    const uint8 Team = Controller.GetPlayerState().GetObject().GetProperty<uint8>("TeamIndex", 255);
    Building.SetProperty<uint8>("Team", Team);
    Building.SetProperty<uint8>("TeamIndex", Team);
    Building.InvokeFunction("OnRep_Team");
    Building.InvokeFunction("OnRep_BuildingAnimation");
    AActor(Building).SetActorHiddenInGame(false);
    ResolvePredictedBuilding(*Engine, Controller.GetObject(), Building);

    if (!bBuildFree)
    {
        if (!Inventory.ConsumeResource(static_cast<EFortResourceType>(ResourceType), PlayerBuildingResourceCost))
        {
            AActor(Building).DestroyActor();
            return {};
        }
    }

    if (Family) RecentBuilds.Record(Location, Rotation.Yaw, Family, Building);
    BreakOverlappingProps(Building, Controller.GetObject());
    if (!bLoggedFirstBuild)
    {
        bLoggedFirstBuild = true;
        UE_LOG_DISPLAY("Building", "Placed " + Class.GetName());
    }
    return Building;
}

bool FFortServerGameplay::BeginEditingBuildingActor(const FServerFunctionCall& Call)
{
    const AFortPlayerControllerAthena Controller(Call.Context);
    const auto Building = Call.ReadObject("BuildingActorToEdit");
    const bool bRemote = Controller.IsRemote();
    // Capture before equip/confirmation can clear the context. In build mode
    // TargetedBuilding is often the preview marker rather than this real wall.
    const bool bFollowTarget = !bRemote && IsLocalEditTarget(*Engine, Controller.GetObject(), Building);
    const bool bEditing = StartEditing(Controller, Building);
    if (!bRemote && bEditing)
    {
        const auto& Runtime = Engine->GetUnrealRuntime();
        if (Runtime.ResolveWeakObjectReference(PendingLocalEditTarget.Controller) == Controller.GetObject())
            PendingLocalEditTarget = {};
        if (Runtime.ResolveWeakObjectReference(LocalEditingController) == Controller.GetObject())
        {
            LocalEditingController = {};
            LocalEditingBuilding = {};
        }
        if (bFollowTarget)
        {
            LocalEditingController = Runtime.ReadWeakObjectReference(Controller.GetObject());
            LocalEditingBuilding = Runtime.ReadWeakObjectReference(Building);
        }
    }
    if (!bRemote) SetLocalEditPredictionTimeout(*Engine, Controller.GetObject(), bEditing);
    // A guest's game shows the edit grid before the host answers; end it now.
    if (!bEditing && bRemote && Building)
    {
        auto Address = Building.GetAddress();
        Controller.GetObject().InvokeFunction("ClientFailedToBeginEditingBuildingActor", &Address, sizeof(Address));
    }
    return true;
}

bool FFortServerGameplay::EditBuildingActor(const FServerFunctionCall& Call)
{
    const FUnrealRuntime& Runtime = Engine->GetUnrealRuntime();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    const AFortPlayerControllerAthena Controller(Call.Context);
    const FObjectHandle PlayerState = Controller.GetPlayerState().GetObject();
    const FObjectHandle Building = Call.ReadObject("BuildingActorToEdit");
    const FObjectHandle NewClass = Call.ReadObject("NewBuildingClass");
    const uint8 RotationIterations = Call.Read<uint8>("RotationIterations");
    const bool bMirrored = Call.ReadBool("bMirrored");
    if (!PlayerState || !Building || !Building.IsA("BuildingSMActor") || !IsBuildingClass(NewClass) ||
        Building.GetBoolProperty("bDestroyed") || Building.GetBoolProperty("bActorIsBeingDestroyed") ||
        Building.GetObjectProperty("EditingPlayer") != PlayerState)
    {
        return true;
    }

    const FRemoteAddress Replace = Runtime.GetImage().GetBaseAddress() + Offsets.ReplaceBuildingActor;
    if (!Offsets.ReplaceBuildingActor || Runtime.GetImage().GetBuildIdentifier() != Offsets.MachObjectUUID ||
        Runtime.GetImage().FindDeclaredFunctionStart(Replace) != Replace)
    {
        return true;
    }

    const bool bRemote = Controller.IsRemote();
    const bool bCapturedTarget = !bRemote && Runtime.ResolveWeakObjectReference(LocalEditingController) == Controller.GetObject() &&
        Runtime.ResolveWeakObjectReference(LocalEditingBuilding) == Building;
    const bool bRetargetLocal = !bRemote && (bCapturedTarget || IsLocalEditTarget(*Engine, Controller.GetObject(), Building));
    if (bCapturedTarget)
    {
        LocalEditingController = {};
        LocalEditingBuilding = {};
    }
    SetEditingPlayer(Building, FObjectHandle());
    const int32 BuildingLevel = Building.HasProperty("CurrentBuildingLevel") ? Building.GetProperty<int32>("CurrentBuildingLevel", InvalidIndex) : InvalidIndex;
    // EBuildingReplacementType 1: an edit. The native replacement spawns the new piece
    // with the rotation and mirroring applied and destroys the old one.
    auto& Bridge = Runtime.GetBridge();
    const FObjectHandle Replacement = Runtime.MakeHandle(Bridge.CallFunction(Replace, {Building.GetAddress(), 1, NewClass.GetAddress(),
        static_cast<uint32>(BuildingLevel), RotationIterations, static_cast<uint64>(bMirrored), Controller.GetAddress()}));
    if (!Bridge.WasLastCallSuccessful() || !Replacement)
    {
        const auto Tool = Controller.GetPawn().GetObject().GetObjectProperty("CurrentWeapon");
        if (Tool.IsA("FortWeap_EditingTool") && Tool.GetObjectProperty("EditActor") == Building)
            SetEditActor(Tool, FObjectHandle());
        UE_LOG_WARNING("Building", "Could not replace " + Building.GetName() + " with " + NewClass.GetName() + " (call " +
            (Bridge.WasLastCallSuccessful() ? "returned nothing" : "failed") + ", destroyed=" + std::to_string(Building.GetBoolProperty("bDestroyed")) +
            ", trap=" + std::to_string(Building.GetBoolProperty("bHiddenDueToTrapPlacement")) + ")");
        return true;
    }

    Replacement.SetBoolProperty("bPlayerPlaced", true);
    if (bGuardBuildSlots && Replacement.IsA("BuildingWall"))
    {
        const AActor Edited(Replacement);
        RecentBuilds.Remember({Edited.GetActorLocation(), Edited.GetActorRotation().Yaw,
            FRecentBuilds::Wall, MakeGameplayReference(Replacement)});
    }
    // On the authority the native replacement starts the build animation while it
    // sets the new piece up: the mesh then returns to its static materials, with the
    // swap still marked as done, and the piece appeared whole at once. A client starts
    // it on the finished actor, so do the same. The health and construction state stay.
    if (const FRemoteAddress Animating = Replacement.GetPropertyAddress("CachedAnimatingStaticMeshes"))
        Runtime.GetMemory().Write<int32>(Animating + FUnrealLayout::FScriptArray_ArrayNum, 0);
    Replacement.SetProperty<uint8>("CurBuildingAnimType", 0);
    Replacement.InvokeFunction("OnRep_BuildingAnimation");
    // A building replicates at its own slow rate: the edited piece reaches the players on the next net update instead,
    // so a quick second edit targets it rather than the destroyed one.
    AActor(Replacement).ForceNetUpdate();
    // The destroyed piece must not remain attached to a reusable edit tool.
    const auto Tool = Controller.GetPawn().GetObject().GetObjectProperty("CurrentWeapon");
    if (Tool.IsA("FortWeap_EditingTool") && Tool.GetObjectProperty("EditActor") == Building)
    {
        SetEditActor(Tool, FObjectHandle());
        AActor(Tool).ForceNetUpdate();
    }
    if (bRetargetLocal)
        PendingLocalEditTarget = {Runtime.ReadWeakObjectReference(Controller.GetObject()),
            Runtime.ReadWeakObjectReference(Building), Runtime.ReadWeakObjectReference(Replacement)};
    if (!bLoggedFirstEdit)
    {
        bLoggedFirstEdit = true;
        UE_LOG_DISPLAY("Building", "Edited " + Building.GetName() + " into " + NewClass.GetName());
    }
    return true;
}

bool FFortServerGameplay::EndEditingBuildingActor(const FServerFunctionCall& Call)
{
    const AFortPlayerControllerAthena Controller(Call.Context);
    const FObjectHandle Pawn = Controller.GetPawn().GetObject();
    const FObjectHandle PlayerState = Controller.GetPlayerState().GetObject();
    const FObjectHandle Building = Call.ReadObject("BuildingActorToStopEditing");
    if (Building && Building.IsA("BuildingSMActor") && PlayerState && Building.GetObjectProperty("EditingPlayer") == PlayerState)
    {
        SetEditingPlayer(Building, FObjectHandle());
    }

    const FObjectHandle Tool = Pawn ? Pawn.GetObjectProperty("CurrentWeapon") : FObjectHandle();
    // A late end request for the previous piece must not detach a new edit.
    if (Tool && Tool.IsA("FortWeap_EditingTool") && Tool.GetObjectProperty("EditActor") == Building)
    {
        SetEditActor(Tool, FObjectHandle());
    }
    const auto& Runtime = Engine->GetUnrealRuntime();
    if (Runtime.ResolveWeakObjectReference(PendingLocalEditTarget.Controller) == Controller.GetObject() &&
        Runtime.ResolveWeakObjectReference(PendingLocalEditTarget.Building) == Building)
    {
        const auto Replacement = Runtime.ResolveWeakObjectReference(PendingLocalEditTarget.Replacement);
        PendingLocalEditTarget = {};
        const auto ActiveEdit = Controller.GetObject().GetObjectProperty("EditBuildingActor");
        const auto ToolEdit = Tool.IsA("FortWeap_EditingTool") ? Tool.GetObjectProperty("EditActor") : FObjectHandle();
        // A late end cannot change the target of an edit that has since begun.
        if ((!ActiveEdit || ActiveEdit == Building) && (!ToolEdit || ToolEdit == Building))
            RetargetLocalEditedBuilding(*Engine, Controller.GetObject(), Building, Replacement);
    }
    return true;
}

// The authority's drop request first empties the item's quickbar slot natively,
// so the listen-server player's weapon vanished while this RPC did nothing.
bool FFortServerGameplay::AttemptInventoryDrop(const FServerFunctionCall& Call)
{
    const AFortPlayerControllerAthena Controller(Call.Context);
    const FObjectHandle Pawn = Controller.GetPawn().GetObject();
    const FGuid ItemGuid = Call.Read<FGuid>("ItemGuid");
    const int32 Count = Call.Read<int32>("Count");
    const FFortInventory Inventory(Controller);
    const FFortItemEntryView Entry = Inventory.FindItemByGuid(ItemGuid);
    if (!Pawn || !Entry.IsValid() || Count <= 0 || Count > Entry.Count || !Entry.ItemDefinition.GetBoolProperty("bCanBeDropped", true))
    {
        return true;
    }

    FObjectHandle Pickup;
    if (!Call.ReadBool("bTrash"))
    {
        Pickup = Loot.SpawnPickup(Entry.ItemDefinition, Count, Entry.LoadedAmmo, AActor(Pawn).GetActorLocation(), Pawn, EFortPickupSource::Player);
        if (!Pickup) return true;
    }

    if (!Inventory.RemoveItemCount(ItemGuid, Count, true))
    {
        if (Pickup) AActor(Pickup).DestroyActor();
        return true;
    }
    if (GetHeldItemGuid(Pawn) == ItemGuid && !Inventory.FindItemByGuid(ItemGuid).IsValid())
    {
        const FFortItemEntryView Pickaxe = Inventory.FindFirstItemOfClass("FortniteGame.FortWeaponMeleeItemDefinition");
        if (Pickaxe.IsValid()) Inventory.EquipItem(Pickaxe.ItemGuid);
    }
    return true;
}

bool FFortServerGameplay::AttemptInteract(const FServerFunctionCall& Call)
{
    const FObjectHandle Actor = Call.ReadObject("ReceivingActor");
    if (!Actor)
    {
        return false;
    }

    // ActorComponent's owner is the controller used by the native interaction
    // path. Its UObject outer need not be that owner for an instanced component.
    FRemoteAddress OwnerAddress = InvalidRemoteAddress;
    Call.Context.InvokeFunction("GetOwner", &OwnerAddress, sizeof(OwnerAddress));
    const FObjectHandle Owner = OwnerAddress ? Call.Context.GetRuntime().MakeHandle(OwnerAddress) : Call.Context.GetOuter();
    const AFortPlayerControllerAthena Controller(Owner);
    const FObjectHandle Pawn = Controller.GetObject().IsA("FortPlayerControllerAthena") ? Controller.GetPawn().GetObject() : FObjectHandle();
    if (Pawn && Actor.IsA("BGA_Athena_Keycard_Lock_Parent_C")) GadgetEffects.Refresh(Controller);
    if (WeaponUpgradeChannel == InvalidIndex && Actor.IsA("BuildingItemWeaponUpgradeActor"))
        InstallWeaponUpgradeHook();
    if (Actor.IsA("FortAthenaVehicle"))
    {
        // Mac's interaction implementation is retained (0x2e97bf0 ->
        // 0x2e96ee0). It constructs the contact point, selects the seat and
        // completes the controller's interaction. Calling just the vehicle's
        // interface with the pawn origin loses that state and can reject entry.
        return false;
    }
    if (!FFortLoot::IsLootContainer(Actor)) return false;
    // A completed custom search is the response: the searched state and loot
    // replicate to the requesting player. Running native interaction afterwards
    // rejects this same request because the chest is now already searched.
    if (Pawn && (FFortLoot::IsContainerSearched(Actor) || Loot.SearchContainer(Actor, Pawn))) return true;

    // Keep the native path for refused searches and other authored interactions.
    return false;
}

bool FFortServerGameplay::StartReviving(const FServerFunctionCall& Call)
{
#if FORT_PLATFORM_MAC
    const auto Reviver = Call.Context;
    const auto Target = Call.ReadObject("DBNOPawn");
    const auto Pawn = Reviver.GetObjectProperty("Pawn");
    if (!CanReviveTeammate(Reviver, Pawn, Target) || !Target.GetObjectProperty("AbilitySystemComponent")) return true;

    const float Now = ReadReviveTime(*Engine);
    const float Duration = Target.GetProperty<float>("ReviveFromDBNOTime");
    if (!std::isfinite(Now) || Now < 0.0f || !std::isfinite(Duration) || Duration <= 0.0f) return true;

    const auto& Runtime = Reviver.GetRuntime();
    const float KnockTime = Target.GetProperty<float>("DBNOStartTime");
    if (const auto Hold = ReviveHolds.find(Reviver.GetAddress()); Hold != ReviveHolds.end())
    {
        if (Runtime.ResolveWeakObjectReference(Hold->second.Target) == Target && Hold->second.KnockTime == KnockTime &&
            Runtime.ResolveWeakObjectReference(Hold->second.Pawn) == Pawn) return true;
        CancelRevive(Reviver.GetAddress());
    }
    const FReviveHold Hold{MakeGameplayReference(Reviver), MakeGameplayReference(Pawn), MakeGameplayReference(Target), KnockTime, Now + Duration};
    if (Hold.Controller.ObjectSerialNumber <= 0 || Hold.Pawn.ObjectSerialNumber <= 0 || Hold.Target.ObjectSerialNumber <= 0) return true;
    ReviveHolds.emplace(Reviver.GetAddress(), Hold);
    // The original starts the replicated progress and pauses the bleed effect.
    return false;
#else
    return true;
#endif
}

bool FFortServerGameplay::InterruptReviving(const FServerFunctionCall& Call)
{
    const auto Hold = ReviveHolds.find(Call.Context.GetAddress());
    if (Hold != ReviveHolds.end() &&
        Call.Context.GetRuntime().ResolveWeakObjectReference(Hold->second.Target) == Call.ReadObject("DBNOPawn"))
        CancelRevive(Call.Context.GetAddress());
    return true;
}

void FFortServerGameplay::CancelRevive(FRemoteAddress ReviverAddress)
{
#if FORT_PLATFORM_MAC
    const auto Entry = ReviveHolds.extract(ReviverAddress);
    if (Entry.empty()) return;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto& Hold = Entry.mapped();
    const auto Reviver = Runtime.ResolveWeakObjectReference(Hold.Controller);
    const auto Target = Runtime.ResolveWeakObjectReference(Hold.Target);
    if (!Target || Target.GetBoolProperty("bActorIsBeingDestroyed") ||
        Target.GetProperty<float>("DBNOStartTime") != Hold.KnockTime) return;

    const auto Base = Runtime.GetImage().GetBaseAddress();
    if (Reviver && !Reviver.GetBoolProperty("bActorIsBeingDestroyed"))
    {
        const auto Interrupt = Base + InterruptReviveRVA;
        if (Runtime.GetImage().FindDeclaredFunctionStart(Interrupt) == Interrupt)
            Runtime.GetBridge().CallFunction(Interrupt, {Reviver.GetAddress(), Target.GetAddress()});
        return;
    }

    // The reviver may disconnect before releasing the interaction.
    const uint8 Stacking = Target.GetProperty<uint8>("DBNORevivalStacking");
    if (Stacking > 1) Target.SetProperty<uint8>("DBNORevivalStacking", Stacking - 1);
    else if (Stacking == 1)
    {
        const auto Reset = Base + ResetRevivalTimerRVA;
        if (Runtime.GetImage().FindDeclaredFunctionStart(Reset) == Reset)
            Runtime.GetBridge().CallFunction(Reset, {Target.GetAddress()});
    }
#endif
}

void FFortServerGameplay::TickRevives()
{
#if FORT_PLATFORM_MAC
    if (ReviveHolds.empty()) return;
    const auto Poll = FPlatformMisc::GetTimeMilliseconds();
    if (Poll - LastRevivePoll < 100) return;
    LastRevivePoll = Poll;

    const auto& Runtime = Engine->GetUnrealRuntime();
    const float Now = ReadReviveTime(*Engine);
    if (!std::isfinite(Now) || Now < 0.0f) return;
    for (auto Entry = ReviveHolds.begin(); Entry != ReviveHolds.end();)
    {
        const auto ReviverAddress = Entry->first;
        const auto Hold = Entry++->second;
        const auto Reviver = Runtime.ResolveWeakObjectReference(Hold.Controller);
        const auto Pawn = Runtime.ResolveWeakObjectReference(Hold.Pawn);
        const auto Target = Runtime.ResolveWeakObjectReference(Hold.Target);
        if (Pawn != Reviver.GetObjectProperty("Pawn") || !Target.GetProperty<uint8>("DBNORevivalStacking") ||
            Target.GetProperty<float>("DBNOStartTime") != Hold.KnockTime || !CanReviveTeammate(Reviver, Pawn, Target))
            CancelRevive(ReviverAddress);
        else if (Now >= Hold.Deadline && !FinishRevive(Reviver, Target))
            CancelRevive(ReviverAddress);
    }
#endif
}

bool FFortServerGameplay::ReviveFromDBNO(const FServerFunctionCall& Call)
{
#if FORT_PLATFORM_MAC
    const auto Reviver = Call.ReadObject("EventInstigator");
    const auto Hold = ReviveHolds.find(Reviver.GetAddress());
    if (Hold == ReviveHolds.end()) return true;
    const auto& Runtime = Call.Context.GetRuntime();
    const auto Target = Call.Context;
    const auto Pawn = Runtime.ResolveWeakObjectReference(Hold->second.Pawn);
    if (Runtime.ResolveWeakObjectReference(Hold->second.Controller) != Reviver ||
        Runtime.ResolveWeakObjectReference(Hold->second.Target) != Target || Pawn != Reviver.GetObjectProperty("Pawn") ||
        Target.GetProperty<float>("DBNOStartTime") != Hold->second.KnockTime ||
        !Target.GetProperty<uint8>("DBNORevivalStacking") || !CanReviveTeammate(Reviver, Pawn, Target)) return true;

    const float Now = ReadReviveTime(*Engine);
    if (std::isfinite(Now) && Now >= 0.0f && Now + ReviveNetworkTolerance >= Hold->second.Deadline)
        FinishRevive(Reviver, Target);
#endif
    return true;
}

bool FFortServerGameplay::FinishRevive(const FObjectHandle& Reviver, const FObjectHandle& Target)
{
#if FORT_PLATFORM_MAC
    const auto& Runtime = Target.GetRuntime();
    const auto& Memory = Runtime.GetMemory();
    const auto ASC = Target.GetObjectProperty("AbilitySystemComponent");
    const auto Reset = Runtime.GetImage().GetBaseAddress() + ResetRevivalTimerRVA;
    if (!ASC || Runtime.GetImage().FindDeclaredFunctionStart(Reset) != Reset) return false;
    const auto Owner = Target.GetObjectProperty("Controller");
    const auto Pawn = Reviver.GetObjectProperty("Pawn");

    const auto HealthField = Target.GetPropertyAddress("SetByCallerReviveHealth");
    const float ConfiguredHealth = HealthField ? FortAssets::EvaluateScalableFloat(Runtime, HealthField) : 0.0f;
    const float Health = std::isfinite(ConfiguredHealth) && ConfiguredHealth > 0.0f ? ConfiguredHealth : 30.0f;

    auto DBNOTag = Runtime.FindName("Gameplay.Status.DBNO");
    const auto BleedTag = Runtime.FindName("Gameplay.Damage.DBNOBleedOut");
    const auto TagStorage = Runtime.AcquireScratch(sizeof(BleedTag));
    if (DBNOTag.IsNone() || BleedTag.IsNone() || !TagStorage || !Memory.Write(TagStorage, BleedTag)) return false;
    struct { FScriptArrayView Tags; FScriptArrayView Parents; int32 Removed = 0; }
        Bleed{{TagStorage, 1, 1}, {}};
    // Bleed is paused while being revived and would resume if the hold were
    // cleared first. Remove it before resetting the native progress and timer.
    if (!ASC.InvokeFunction("RemoveActiveEffectsWithAppliedTags", &Bleed, sizeof(Bleed))) return false;
    AFortPlayerPawnAthena(Target).SetHealth(Health);
    CancelRevive(Reviver.GetAddress());
    if (Target.GetProperty<uint8>("DBNORevivalStacking")) Runtime.GetBridge().CallFunction(Reset, {Target.GetAddress()});

    if (!Target.SetBoolProperty("bIsDBNO", false)) return false;
    EndDownedAbilities(ASC, DBNOTag);
    Target.InvokeFunction("RemoveNonReplicatedTagToPawn", &DBNOTag, sizeof(DBNOTag));
    Target.InvokeFunction("OnRep_IsDBNO");

    // Dispatch the authored stand-up ability and the owning client's revive
    // notification, then replicate the resulting health and pawn state.
    const auto EventTag = Target.GetProperty<FName>("EventReviveTag");
    if (!EventTag.IsNone())
    {
        struct FReviveEventPayload
        {
            FName Tag;
            FRemoteAddress Instigator;
            FRemoteAddress Target;
            uint8 Unused[152]{};
        };
        static_assert(sizeof(FReviveEventPayload) == 176);
        FReflectedParameters(Runtime.GetClassDefaultObject("AbilitySystemBlueprintLibrary"), "SendGameplayEventToActor")
            .Set("Actor", Target.GetAddress()).Set("EventTag", EventTag)
            .Set("Payload", FReviveEventPayload{EventTag, Pawn.GetAddress(), Target.GetAddress()}).Invoke();
    }
    FReflectedParameters(Owner, "ClientOnPawnRevived").Set("EventInstigator", Reviver.GetAddress()).Invoke();
    AActor(Target).ForceNetUpdate();
    AActor(Owner).ForceNetUpdate();
    return true;
#else
    return false;
#endif
}

bool FFortServerGameplay::HandlePickup(const FServerFunctionCall& Call)
{
    Loot.CollectPickup(Call.Context, Call.ReadObject("Pickup"), BackpackSize, Call.GetParameterAddress("Params"), FFortLoot::EPickupMode::AllowSwap);
    return true;
}

namespace
{
// FFortClientMarkerRequest (64 bytes) as ServerAddMapMarker receives it, and the
// FFortWorldMarkerData (0x100 bytes) a squad marker travels as. Mac CL 14190742.
namespace MarkerLayout
{
constexpr int32 RequestSize = 0x40, RequestInstanceId = 0x0, RequestType = 0x4, RequestBasePosition = 0x8,
    RequestBasePositionOffset = 0x14, RequestWorldNormal = 0x20, RequestMarkedActor = 0x30, RequestIncludeSquad = 0x38,
    RequestHoveredDetail = 0x39;
constexpr int32 DataSize = 0x100, DataMarkerId = 0xc, DataOwner = 0x18, DataType = 0x20, DataBasePosition = 0x24,
    DataBasePositionOffset = 0x30, DataWorldNormal = 0x3c, DataItemDefinition = 0x48, DataItemCount = 0x50,
    DataMarkedActor = 0x58, DataIncludeSquad = 0x88, DataHoveredDetail = 0x8a;
// FFortWorldMarkerData's constructor (defaults, empty display text).
constexpr uint64 DataConstructorRVA = 0x24264c0;
// UAthenaMarkerComponent's handlers of a teammate's marker and of its removal, which
// FortBroadcastRemoteClientInfo's client RPCs reach in a guest's game. The host
// player is the authority: their game receives no RPC, call the handlers directly.
constexpr uint64 AddRemoteMarkerRVA = 0x2a3f800, RemoveRemoteMarkerRVA = 0x2a406b0;

// Normal guests consume their own MarkerStream. Broadcast RPC dispatch alone
// does not tell us whether the recipient's marker component received anything.
bool Stream(const FObjectHandle& Controller, uint64 Id, const uint8* Marker)
{
    const auto Component = Controller.GetObjectProperty("MarkerComponent");
    if (!Component || Component.GetOuter() != Controller) return false;
    const auto& Runtime = Component.GetRuntime();
    const auto& Offsets = GetActiveBuildProfile().EngineOffsets;
    const auto& Image = Runtime.GetImage();
    if (!Offsets.MemoryRealloc || Image.GetBuildIdentifier() != Offsets.MachObjectUUID) return false;
    const auto Container = Runtime.FindObject("/Script/FortniteGame.FortWorldMarkerContainer");
    const auto Item = Runtime.FindObject("/Script/FortniteGame.FortWorldMarkerData");
    const auto Base = Component.GetPropertyAddress("MarkerStream");
    if (!Container || !Item || !Base) return false;
    const auto Items = Runtime.FindPropertyInStruct(Container.GetAddress(), "Markers");
    const auto Key = Runtime.FindPropertyInStruct(Container.GetAddress(), "ArrayReplicationKey");
    const auto& Memory = Runtime.GetMemory();
    if (!Items.IsValid() || !Key.IsValid() ||
        Memory.Read<int32>(Item.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize) != DataSize) return false;
    return FortDuoMarkers::Update(Memory, Base + Items.Offset, Base + Key.Offset, Id, Marker,
        [&](FRemoteAddress Old, int32 Bytes) -> FRemoteAddress {
            auto& Bridge = Runtime.GetBridge();
            const auto Data = Bridge.CallFunction(Image.GetBaseAddress() + Offsets.MemoryRealloc,
                {Old, static_cast<uint64>(Bytes), 16});
            return Bridge.WasLastCallSuccessful() ? Data : 0;
        });
}
}
}

std::vector<AFortPlayerControllerAthena> FFortServerGameplay::GetMarkerRecipients(const FObjectHandle& Component, FObjectHandle& OutPlayerState) const
{
    std::vector<AFortPlayerControllerAthena> Recipients;
    const AFortPlayerControllerAthena Sender(Component.GetOuter());
    OutPlayerState = Sender.GetObject().IsA("FortPlayerControllerAthena") ? Sender.GetPlayerState().GetObject() : FObjectHandle();
    if ((bLateGame && !bLateGameDuo) || !OutPlayerState || Sender.GetObject().GetObjectProperty("MarkerComponent") != Component) return Recipients;
    const int32 Team = AFortPlayerStateAthena(OutPlayerState).GetTeamIndex();
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto Players = Engine->GetWorld().GetGameState().GetArrayProperty("PlayerArray");
    for (int32 Index = 0; Index < Players.ArrayNum && Index < 128; ++Index)
    {
        const auto PlayerState = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Players.Data + Index * sizeof(FRemoteAddress)));
        if (!PlayerState || PlayerState == OutPlayerState || PlayerState.GetBoolProperty("bIsABot")) continue;
        const int32 Other = AFortPlayerStateAthena(PlayerState).GetTeamIndex();
        if (bLateGameDuo ? !FortDuoMarkers::SameTeam(Team, Other) : Other != Team) continue;
        const AFortPlayerControllerAthena Teammate(PlayerState.GetObjectProperty("Owner"));
        if (Teammate.GetObject().IsA("FortPlayerControllerAthena") && !Teammate.IsDisconnecting()) Recipients.push_back(Teammate);
    }
    return Recipients;
}

bool FFortServerGameplay::AddMapMarker(const FServerFunctionCall& Call)
{
    using namespace MarkerLayout;
    const auto& Runtime = Engine->GetUnrealRuntime();
    const auto& Memory = Runtime.GetMemory();
    uint8 Request[RequestSize]{};
    const auto RequestAddress = Call.GetParameterAddress("MarkerRequest");
    if (!RequestAddress || !Memory.ReadRaw(RequestAddress, Request, sizeof(Request))) return true;
    FObjectHandle PlayerState;
    const auto Recipients = GetMarkerRecipients(Call.Context, PlayerState);
    if (Recipients.empty()) return true;

    // The marker as the sender's game made it: its ID pairs the sender's PlayerId with
    // the request's instance, which ServerRemoveMapMarker names later.
    const auto Data = Runtime.AcquireScratch(DataSize);
    auto& Bridge = Runtime.GetBridge();
    if (!Data) return true;
    Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + DataConstructorRVA, {Data});
    uint8 Marker[DataSize]{};
    if (!Bridge.WasLastCallSuccessful() || !Memory.ReadRaw(Data, Marker, sizeof(Marker))) return true;
    const auto Copy = [&](int32 To, int32 From, size_t Size) { std::memcpy(Marker + To, Request + From, Size); };
    const int32 PlayerId = PlayerState.GetProperty<int32>("PlayerId");
    std::memcpy(Marker + DataMarkerId, &PlayerId, sizeof(PlayerId));
    Copy(DataMarkerId + 4, RequestInstanceId, sizeof(int32));
    const FRemoteAddress Owner = PlayerState.GetAddress();
    std::memcpy(Marker + DataOwner, &Owner, sizeof(Owner));
    Copy(DataType, RequestType, 1);
    Copy(DataBasePosition, RequestBasePosition, 12);
    Copy(DataBasePositionOffset, RequestBasePositionOffset, 12);
    Copy(DataWorldNormal, RequestWorldNormal, 12);
    Copy(DataMarkedActor, RequestMarkedActor, sizeof(FRemoteAddress));
    Copy(DataIncludeSquad, RequestIncludeSquad, 1);
    if (bLateGameDuo) Marker[DataIncludeSquad] = 1;
    Copy(DataHoveredDetail, RequestHoveredDetail, 1);
    FRemoteAddress MarkedActor = 0;
    std::memcpy(&MarkedActor, Request + RequestMarkedActor, sizeof(MarkedActor));
    if (const auto Pickup = Runtime.MakeHandle(MarkedActor); Pickup && Pickup.IsA("FortPickup"))
    {
        // An item marker names the item and its count.
        const auto Item = FFortLoot::ReadPickup(Pickup);
        const FRemoteAddress Definition = Item.ItemDefinition.GetAddress();
        std::memcpy(Marker + DataItemDefinition, &Definition, sizeof(Definition));
        std::memcpy(Marker + DataItemCount, &Item.Count, sizeof(Item.Count));
    }
    if (!Memory.WriteRaw(Data, Marker, sizeof(Marker))) return true;

    int32 Delivered = 0;
    for (const auto& Teammate : Recipients)
    {
        if (Teammate.IsRemote())
        {
            if (bLateGameDuo)
            {
                uint64 Id;
                std::memcpy(&Id, Marker + DataMarkerId, sizeof(Id));
                if (Stream(Teammate.GetObject(), Id, Marker)) { ++Delivered; continue; }
                UE_LOG_WARNING("Markers", "Duo stream unavailable, using broadcast fallback");
            }
            const auto Info = Teammate.GetObject().GetObjectProperty("BroadcastRemoteClientInfo");
            uint8 Parameters[DataSize];
            std::memcpy(Parameters, Marker, sizeof(Parameters));
            if (Info && Info.InvokeFunction("ClientRemotePlayerAddMapMarker", Parameters, sizeof(Parameters))) ++Delivered;
        }
        else if (const auto Component = Teammate.GetObject().GetObjectProperty("MarkerComponent"))
        {
            Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + AddRemoteMarkerRVA, {Component.GetAddress(), Data});
            if (Bridge.WasLastCallSuccessful()) ++Delivered;
        }
    }
    UE_LOG_DISPLAY("Markers", AFortPlayerStateAthena(PlayerState).GetPlayerName() + " placed a marker (type " + std::to_string(Marker[DataType]) +
        ", " + std::to_string(Delivered) + "/" + std::to_string(Recipients.size()) + " teammates)");
    return true;
}

bool FFortServerGameplay::RemoveMapMarker(const FServerFunctionCall& Call)
{
    using namespace MarkerLayout;
    const auto& Runtime = Engine->GetUnrealRuntime();
    FObjectHandle PlayerState;
    const auto Recipients = GetMarkerRecipients(Call.Context, PlayerState);
    const uint64 MarkerId = Call.Read<uint64>("MarkerID");
    // Only the sender's own markers: the ID starts with its PlayerId.
    if (Recipients.empty() || static_cast<int32>(MarkerId & 0xffffffffu) != PlayerState.GetProperty<int32>("PlayerId")) return true;
    auto& Bridge = Runtime.GetBridge();
    for (const auto& Teammate : Recipients)
    {
        if (Teammate.IsRemote())
        {
            if (bLateGameDuo) Stream(Teammate.GetObject(), MarkerId, nullptr);
            uint64 Parameters = MarkerId;
            if (const auto Info = Teammate.GetObject().GetObjectProperty("BroadcastRemoteClientInfo"))
                Info.InvokeFunction("ClientRemotePlayerRemoveMapMarker", &Parameters, sizeof(Parameters));
        }
        else if (const auto Component = Teammate.GetObject().GetObjectProperty("MarkerComponent"))
            Bridge.CallFunction(Runtime.GetImage().GetBaseAddress() + RemoveRemoteMarkerRVA, {Component.GetAddress(), MarkerId});
    }
    return true;
}

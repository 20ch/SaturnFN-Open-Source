#include "Runtime/Engine/Public/Engine/World.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"

#include <cstring>

FVector AActor::GetActorLocation() const
{
    struct FGetActorLocationParameters
    {
        FVector ReturnValue;
    } Parameters;

    if (!Object.InvokeFunction("K2_GetActorLocation", &Parameters, sizeof(Parameters)))
    {
        return FVector();
    }

    return Parameters.ReturnValue;
}

FRotator AActor::GetActorRotation() const
{
    struct FGetActorRotationParameters
    {
        FRotator ReturnValue;
    } Parameters;

    if (!Object.InvokeFunction("K2_GetActorRotation", &Parameters, sizeof(Parameters)))
    {
        return FRotator();
    }

    return Parameters.ReturnValue;
}

bool AActor::SetActorLocation(const FVector& Location, bool bSweep)
{
    if (!Object) return false;
    const auto& Runtime = Object.GetRuntime();
    const auto Function = Object.FindFunction("K2_SetActorLocation");
    if (!Function) return false;
    // FHitResult is 140 bytes in Mac 4.26, with four-byte alignment. A packed
    // Windows-shaped buffer put the hit at +20 and read the result at +164;
    // the actual Mac offsets are +16 and +157.
    const int32 Size = Runtime.GetMemory().Read<int32>(Function.GetAddress() + Runtime.GetLayout().UStruct_PropertiesSize);
    if (Size <= 0 || Size > 512) return false;
    std::vector<uint8> Parameters(Size, 0);
    const auto Position = Runtime.FindPropertyInStruct(Function.GetAddress(), "NewLocation");
    const auto Sweep = Runtime.FindPropertyInStruct(Function.GetAddress(), "bSweep");
    const auto Return = Runtime.FindPropertyInStruct(Function.GetAddress(), "ReturnValue");
    const auto Fits = [Size](const FPropertyInfo& Field, int32 Length) {
        return Field.IsValid() && Field.ElementSize == Length && Field.Offset >= 0 && Field.Offset + Length <= Size;
    };
    if (!Fits(Position, sizeof(Location)) || !Fits(Sweep, 1) || !Fits(Return, 1)) return false;
    std::memcpy(Parameters.data() + Position.Offset, &Location, sizeof(Location));
    Parameters[Sweep.Offset] = bSweep ? 1 : 0;
    return Object.InvokeFunctionHandle(Function, Parameters.data(), Parameters.size()) && Parameters[Return.Offset] != 0;
}

bool AActor::TeleportTo(const FVector& Location, const FRotator& Rotation)
{
    struct FTeleportToParameters
    {
        FVector DestLocation;
        FRotator DestRotation;
        bool ReturnValue = false;
        uint8 Padding[7] = {};
    } Parameters;

    Parameters.DestLocation = Location;
    Parameters.DestRotation = Rotation;

    if (!Object.InvokeFunction("K2_TeleportTo", &Parameters, sizeof(Parameters)))
    {
        return false;
    }

    return Parameters.ReturnValue;
}

bool AActor::DestroyActor()
{
    struct FDestroyActorParameters
    {
        bool ReturnValue = false;
        uint8 Padding[7] = {};
    } Parameters;

    if (!Object.InvokeFunction("K2_DestroyActor", &Parameters, sizeof(Parameters)))
    {
        return false;
    }

    return true;
}

void AActor::ForceNetUpdate()
{
    Object.InvokeFunction("ForceNetUpdate");
}

void AActor::SetOwner(const AActor& NewOwner)
{
    Object.SetObjectProperty("Owner", NewOwner.GetObject());
    Object.InvokeFunction("OnRep_Owner");
}

AActor AActor::GetOwner() const
{
    return AActor(Object.GetObjectProperty("Owner"));
}

void AActor::SetReplicates(bool bReplicates)
{
    struct FSetReplicatesParameters
    {
        bool bInReplicates = false;
        uint8 Padding[7] = {};
    } Parameters;

    Parameters.bInReplicates = bReplicates;
    Object.InvokeFunction("SetReplicates", &Parameters, sizeof(Parameters));
}

void AActor::SetActorHiddenInGame(bool bHidden)
{
    struct FSetActorHiddenInGameParameters
    {
        bool bNewHidden = false;
        uint8 Padding[7] = {};
    } Parameters;

    Parameters.bNewHidden = bHidden;
    Object.InvokeFunction("SetActorHiddenInGame", &Parameters, sizeof(Parameters));
}

void AActor::SetNetCullDistanceSquared(float Value)
{
    Object.SetProperty<float>("NetCullDistanceSquared", Value);
}

void AActor::SetActorTickEnabled(bool bEnabled)
{
    struct FSetActorTickEnabledParameters
    {
        bool bEnabled = false;
        uint8 Padding[7] = {};
    } Parameters;

    Parameters.bEnabled = bEnabled;
    Object.InvokeFunction("SetActorTickEnabled", &Parameters, sizeof(Parameters));
}

FObjectHandle UNetConnection::GetPlayerController() const
{
    return Object.GetObjectProperty("PlayerController");
}

void UNetConnection::SetPlayerController(const FObjectHandle& Controller)
{
    Object.SetObjectProperty("PlayerController", Controller);
}

FObjectHandle UNetConnection::GetOwningActor() const
{
    return Object.GetObjectProperty("OwningActor");
}

void UNetConnection::SetCurrentNetSpeed(int32 Value)
{
    Object.SetProperty<int32>("CurrentNetSpeed", Value);
}

bool UNetConnection::IsInternalAck() const
{
    return Object.GetBoolProperty("InternalAck", false);
}

FRemoteAddress UNetConnection::GetPlayerIdAddress() const
{
    return Object.GetPropertyAddress("PlayerId");
}

FRemoteAddress UNetConnection::GetRequestUrlAddress() const
{
    return Object.GetPropertyAddress("RequestURL");
}

FRemoteAddress UNetConnection::GetClientResponseAddress() const
{
    return Object.GetPropertyAddress("ClientResponse");
}

std::string UNetConnection::GetRequestUrl() const
{
    return Object.GetStringProperty("RequestURL");
}

FScriptArrayView UNetDriver::GetClientConnections() const
{
    return Object.GetArrayProperty("ClientConnections");
}

UNetConnection UNetDriver::GetClientConnection(int32 Index) const
{
    return UNetConnection(Object.GetArrayElementAsObject("ClientConnections", Index));
}

int32 UNetDriver::GetClientConnectionCount() const
{
    return GetClientConnections().ArrayNum;
}

FObjectHandle UNetDriver::GetReplicationDriver() const
{
    return Object.GetObjectProperty("ReplicationDriver");
}

FObjectHandle UNetDriver::GetServerConnection() const
{
    return Object.GetObjectProperty("ServerConnection");
}

void UNetDriver::SetNetServerMaxTickRate(int32 Value)
{
    Object.SetProperty<int32>("NetServerMaxTickRate", Value);
}

FObjectHandle UWorld::GetGameState() const
{
    return Object.GetObjectProperty("GameState");
}

FObjectHandle UWorld::GetAuthorityGameMode() const
{
    return Object.GetObjectProperty("AuthorityGameMode");
}

UNetDriver UWorld::GetNetDriver() const
{
    if (!IsValid()) return {};
#if FORT_PLATFORM_MAC
    // UWorld::NetDriver is native-only in this verified Mac build.
    return UNetDriver(Object.GetRuntime().MakeHandle(Object.GetRuntime().GetMemory().ReadPointer(Object.GetAddress() + 0x38)));
#else
    return UNetDriver(Object.GetObjectProperty("NetDriver"));
#endif
}

bool UWorld::RestoreListenNetDriver() const
{
#if FORT_PLATFORM_MAC
    if (!IsValid()) return false;
    const auto& Runtime = Object.GetRuntime();
    const auto& Profile = GetActiveBuildProfile();
    if (Runtime.GetImage().GetBuildIdentifier() != Profile.EngineOffsets.MachObjectUUID ||
        Object.GetName() != Profile.AssetPaths.MapName || !GetAuthorityGameMode()) return false;
    const auto& Memory = Runtime.GetMemory();
    auto Driver = Memory.ReadPointer(GetAddress() + 0x38);
    if (!Driver) {
        const auto Engine = Memory.ReadPointer(Runtime.GetImage().GetBaseAddress() + Profile.EngineOffsets.GlobalEngine);
        if (!Engine) return false;
        const auto DriverName = Runtime.CreateName("GameNetDriver");
        if (DriverName.ComparisonIndex == 0) return false;
        uint64 NameBits = 0;
        std::memcpy(&NameBits, &DriverName, sizeof(NameBits));
        Driver = Runtime.GetBridge().CallFunction(Runtime.GetImage().GetBaseAddress() + 0x7043dd0,
            {Engine, GetAddress(), NameBits});
    }
    // Only reuse the world's authority driver. A connecting client's driver is
    // a different role and must not be promoted into a listen server.
    if (!Driver || Memory.ReadPointer(Driver + 0x140) != GetAddress() || Memory.ReadPointer(Driver + 0x88)) return false;
    const auto Collections = Memory.ReadPointer(GetAddress() + 0x158);
    const auto Count = Memory.Read<int32>(GetAddress() + 0x160);
    if (!Collections || Count <= 0 || Count > 8) return false;
    bool Restored = Memory.Write<FRemoteAddress>(GetAddress() + 0x38, Driver);
    for (int32 Index = 0; Index < Count; ++Index) {
        const auto Collection = Collections + Index * 0x78;
        const auto Type = Memory.Read<uint8>(Collection);
        if (Type == 0 || Type == 2) Restored = Memory.Write<FRemoteAddress>(Collection + 0x10, Driver) && Restored;
    }
    return Restored;
#else
    return bool(GetNetDriver());
#endif
}

FObjectHandle UWorld::GetOwningGameInstance() const
{
    return Object.GetObjectProperty("OwningGameInstance");
}

std::vector<FObjectHandle> UWorld::GetAllActorsOfClass(const FObjectHandle& ClassHandle) const
{
    std::vector<FObjectHandle> Results;
    const auto Addresses = GetActorValues(ClassHandle, false);
    Results.reserve(Addresses.size());
    for (const auto Address : Addresses) Results.push_back(Object.GetRuntime().MakeHandle(Address));
    return Results;
}

std::vector<FRemoteAddress> UWorld::GetActorVTables(const FObjectHandle& ClassHandle) const
{
    auto Tables = GetActorValues(ClassHandle, true);
    std::sort(Tables.begin(), Tables.end());
    Tables.erase(std::unique(Tables.begin(), Tables.end()), Tables.end());
    return Tables;
}

std::vector<FRemoteAddress> UWorld::GetActorValues(const FObjectHandle& ClassHandle, bool bVTables) const
{
    std::vector<FRemoteAddress> Results;

    if (!IsValid() || !ClassHandle)
    {
        return Results;
    }

    const FUnrealRuntime& Runtime = Object.GetRuntime();

    const FObjectHandle GameplayStatics = Runtime.GetClassDefaultObject("GameplayStatics");
    if (!GameplayStatics)
    {
        return Results;
    }

    struct FGetAllActorsOfClassParameters
    {
        FRemoteAddress WorldContextObject = InvalidRemoteAddress;
        FRemoteAddress ActorClass = InvalidRemoteAddress;
        FRemoteAddress OutActorsData = InvalidRemoteAddress;
        int32 OutActorsNum = 0;
        int32 OutActorsMax = 0;
    } Parameters;

    Parameters.WorldContextObject = Object.GetAddress();
    Parameters.ActorClass = ClassHandle.GetAddress();

    if (!GameplayStatics.InvokeFunction("GetAllActorsOfClass", &Parameters, sizeof(Parameters)))
    {
        return Results;
    }

    // One read for the whole array: per-element reads of the map's tens of
    // thousands of building actors stalled the game thread.
    const bool bValid = Parameters.OutActorsNum >= 0 && Parameters.OutActorsNum <= Parameters.OutActorsMax &&
        Parameters.OutActorsMax <= 1000000 && (Parameters.OutActorsNum == 0 || Parameters.OutActorsData);
    std::vector<FRemoteAddress> ActorAddresses(bValid ? Parameters.OutActorsNum : 0);
    if (!ActorAddresses.empty() && (!bVTables || Runtime.GetBridge().CollectObjectVTables(Parameters.OutActorsData, Parameters.OutActorsNum)) &&
        Runtime.GetMemory().ReadRaw(Parameters.OutActorsData, ActorAddresses.data(), ActorAddresses.size() * sizeof(FRemoteAddress)))
    {
        Results.reserve(ActorAddresses.size());
        for (const FRemoteAddress ActorAddress : ActorAddresses)
        {
            if (ActorAddress != InvalidRemoteAddress)
            {
                Results.push_back(ActorAddress);
            }
        }
    }

    if (Parameters.OutActorsData != InvalidRemoteAddress)
    {
        Runtime.GetBridge().CallFunction(Runtime.GetGlobals().MemoryRealloc, { Parameters.OutActorsData, 0, 0 });
    }

    return Results;
}

FObjectHandle UWorld::SpawnActor(const FObjectHandle& ClassHandle, const FTransform& Transform, const FObjectHandle& Owner) const
{
    if (!IsValid() || !ClassHandle)
    {
        return FObjectHandle();
    }

    const FUnrealRuntime& Runtime = Object.GetRuntime();
#if FORT_PLATFORM_MAC
    const auto Actor = BeginDeferredSpawnActor(ClassHandle, Transform);
    if (!Actor) return {};
    if (Owner) AActor(Actor).SetOwner(AActor(Owner));
    return FinishSpawningActor(Actor, Transform) ? Actor : FObjectHandle{};
#endif
    const FRemoteAddress SpawnActorAddress = Runtime.GetGlobals().SpawnActor;

    if (SpawnActorAddress == InvalidRemoteAddress)
    {
        return FObjectHandle();
    }

    struct FActorSpawnParameters
    {
        FRemoteAddress Name = InvalidRemoteAddress;
        FRemoteAddress Template = InvalidRemoteAddress;
        FRemoteAddress Owner = InvalidRemoteAddress;
        FRemoteAddress Instigator = InvalidRemoteAddress;
        FRemoteAddress OverrideLevel = InvalidRemoteAddress;
        uint32 SpawnCollisionHandlingOverride = 0;
        uint8 Flags = 0;
        uint8 Padding[3] = {};
        FRemoteAddress ObjectFlags = 0;
    } SpawnParameters;

    SpawnParameters.Owner = Owner.GetAddress();

    const FRemoteAddress TransformStorage = Runtime.AcquireScratch(sizeof(FTransform));
    const FRemoteAddress SpawnParametersStorage = Runtime.AcquireScratch(sizeof(FActorSpawnParameters));

    if (TransformStorage == InvalidRemoteAddress || SpawnParametersStorage == InvalidRemoteAddress)
    {
        return FObjectHandle();
    }

    Runtime.GetMemory().WriteRaw(TransformStorage, &Transform, sizeof(FTransform));
    Runtime.GetMemory().WriteRaw(SpawnParametersStorage, &SpawnParameters, sizeof(FActorSpawnParameters));

    const uint64 Result =
        Runtime.GetBridge().CallFunction(SpawnActorAddress, { Object.GetAddress(), ClassHandle.GetAddress(), TransformStorage, SpawnParametersStorage });

    return Runtime.MakeHandle(Result);
}

FObjectHandle UWorld::GetTransientPackage() const
{
    if (!IsValid())
    {
        return FObjectHandle();
    }

    return Object.GetRuntime().FindObject("Package /Engine/Transient");
}

FObjectHandle UWorld::BeginDeferredSpawnActor(const FObjectHandle& ClassHandle, const FTransform& Transform, bool bAlwaysSpawn) const
{
    if (!IsValid() || !ClassHandle)
    {
        return FObjectHandle();
    }

    const FUnrealRuntime& Runtime = Object.GetRuntime();

    const FObjectHandle GameplayStatics = Runtime.GetClassDefaultObject("GameplayStatics");
    if (!GameplayStatics)
    {
        return FObjectHandle();
    }

    struct FBeginDeferredActorSpawnParameters
    {
        FRemoteAddress WorldContextObject = InvalidRemoteAddress;
        FRemoteAddress ActorClass = InvalidRemoteAddress;
        FTransform SpawnTransform;
        uint8 CollisionHandlingOverride = 0;
        uint8 Padding[7] = {};
        FRemoteAddress Owner = InvalidRemoteAddress;
        FRemoteAddress ReturnValue = InvalidRemoteAddress;
    } Parameters;

    Parameters.WorldContextObject = Object.GetAddress();
    Parameters.ActorClass = ClassHandle.GetAddress();
    static_assert(offsetof(FBeginDeferredActorSpawnParameters, SpawnTransform) == 16);
    static_assert(offsetof(FBeginDeferredActorSpawnParameters, ReturnValue) == 80);
    Parameters.SpawnTransform = Transform;
    // ESpawnActorCollisionHandlingMethod::AlwaysSpawn keeps an already selected
    // grid transform instead of adjusting it around another actor's collision.
    Parameters.CollisionHandlingOverride = bAlwaysSpawn ? 1 : 0;

    if (!GameplayStatics.InvokeFunction("BeginDeferredActorSpawnFromClass", &Parameters, sizeof(Parameters)))
    {
        return FObjectHandle();
    }

    return Runtime.MakeHandle(Parameters.ReturnValue);
}

bool UWorld::FinishSpawningActor(const FObjectHandle& Actor, const FTransform& Transform) const
{
    if (!IsValid() || !Actor)
    {
        return false;
    }

    const FObjectHandle GameplayStatics = Object.GetRuntime().GetClassDefaultObject("GameplayStatics");
    if (!GameplayStatics)
    {
        return false;
    }

    struct FFinishSpawningActorParameters
    {
        FRemoteAddress Actor = InvalidRemoteAddress;
        FTransform SpawnTransform;
        FRemoteAddress ReturnValue = InvalidRemoteAddress;
    } Parameters;

    Parameters.Actor = Actor.GetAddress();
    static_assert(offsetof(FFinishSpawningActorParameters, SpawnTransform) == 16);
    static_assert(offsetof(FFinishSpawningActorParameters, ReturnValue) == 64);
    Parameters.SpawnTransform = Transform;

    return GameplayStatics.InvokeFunction("FinishSpawningActor", &Parameters, sizeof(Parameters));
}

bool UWorld::ExecuteConsoleCommand(const std::string& Command) const
{
    if (!IsValid())
    {
        return false;
    }

    const FUnrealRuntime& Runtime = Object.GetRuntime();

    const FObjectHandle KismetSystemLibrary = Runtime.GetClassDefaultObject("KismetSystemLibrary");
    if (!KismetSystemLibrary)
    {
        return false;
    }

    const std::wstring WideCommand = FStringConv::ToWide(Command);
    const FRemoteAddress CommandStorage = Runtime.AllocateTransientWideString(WideCommand);

    struct FExecuteConsoleCommandParameters
    {
        FRemoteAddress WorldContextObject = InvalidRemoteAddress;
        FRemoteAddress CommandData = InvalidRemoteAddress;
        int32 CommandNum = 0;
        int32 CommandMax = 0;
        FRemoteAddress SpecificPlayer = InvalidRemoteAddress;
    } Parameters;

    Parameters.WorldContextObject = Object.GetAddress();
    Parameters.CommandData = CommandStorage;
    Parameters.CommandNum = static_cast<int32>(FStringConv::ToGameString(WideCommand).size() + 1);
    Parameters.CommandMax = Parameters.CommandNum;

    return KismetSystemLibrary.InvokeFunction("ExecuteConsoleCommand", &Parameters, sizeof(Parameters));
}

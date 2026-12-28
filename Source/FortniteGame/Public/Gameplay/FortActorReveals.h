#pragma once

#include "FortniteGame/Public/Gameplay/FortAssets.h"
#include "FortniteGame/Public/Player/FortPlayerControllerAthena.h"
#include "FortniteGame/Public/Versioning/FortBuildProfile.h"
#include "Runtime/Engine/Public/Engine/EngineRuntime.h"

#include <algorithm>
#include <cstring>
#include <tuple>

// Restore the library's empty server bodies, retaining the data authored by
// interrogation/keycard abilities and the client's indicated-actor renderer.
class FFortActorReveals
{
public:
    void Install(FEngineRuntime& InEngine)
    {
#if FORT_PLATFORM_MAC
        if (Engine) return;
        Engine = &InEngine;
        const auto& Runtime = Engine->GetUnrealRuntime();
        if (Runtime.GetImage().GetBuildIdentifier() != GetActiveBuildProfile().EngineOffsets.MachObjectUUID) return;
        for (const auto& [RVA, Stencil, Radius] : {std::tuple{0x322a940u, false, false}, {0x322a950u, false, true},
            {0x322a980u, true, false}, {0x322a990u, true, true}})
        {
            const int32 Channel = Runtime.GetBridge().InstallPaddedStubHook(Runtime.GetImage().GetBaseAddress() + RVA,
                EHookDispatchMode::Blocking, [this, Stencil, Radius](const FHookInvocation& Hit) {
                    const auto& Runtime = Engine->GetUnrealRuntime();
                    const auto PC = Runtime.MakeHandle(Hit.IntegerArguments[0]);
                    if (!PC.IsA("FortPlayerControllerAthena")) return FHookResponse::OverrideWith(0);
                    if (Radius) AddInRadius(PC, Hit.IntegerArguments[1], Stencil, Hit.IntegerArguments[2] != 0);
                    else Add(PC, Runtime.GetMemory().Read<FScriptArrayView>(Hit.IntegerArguments[1]),
                        Hit.IntegerArguments[2], Stencil, Hit.IntegerArguments[3] != 0, !Stencil && Hit.IntegerArguments[4] != 0);
                    return FHookResponse::OverrideWith(0);
                });
            if (Channel >= 0) Channels.push_back(Channel);
        }
        for (const auto& [RVA, Stencil, Group] : {std::tuple{0x322a960u, false, false}, {0x322a970u, false, true},
            {0x322a9a0u, true, false}, {0x322a9b0u, true, true}})
        {
            const int32 Channel = Runtime.GetBridge().InstallPaddedStubHook(Runtime.GetImage().GetBaseAddress() + RVA,
                EHookDispatchMode::Blocking, [this, Stencil, Group](const FHookInvocation& Hit) {
                    const auto& Runtime = Engine->GetUnrealRuntime();
                    const auto PC = Runtime.MakeHandle(Hit.IntegerArguments[0]);
                    if (PC.IsA("FortPlayerControllerAthena"))
                        for (const auto& Recipient : Recipients(PC, Hit.IntegerArguments[2] ? 1 : 0))
                            Remove(Recipient, Hit.IntegerArguments[1], Stencil, Group);
                    return FHookResponse::OverrideWith(0);
                });
            if (Channel >= 0) Channels.push_back(Channel);
        }
#endif
    }

    void Shutdown()
    {
        if (Engine) for (const auto Channel : Channels) Engine->GetUnrealRuntime().GetBridge().RemoveHook(Channel);
        Channels.clear(); Engine = nullptr;
    }

private:
    FEngineRuntime* Engine = nullptr;
    std::vector<int32> Channels;

    std::vector<FObjectHandle> Recipients(const FObjectHandle& PC, uint8 Share)
    {
        std::vector<FObjectHandle> Result{PC};
        const auto State = PC.GetObjectProperty("PlayerState");
        if (!Share || !State) return Result;
        for (const auto& Other : Engine->GetWorld().GetAllActorsOfClass(Engine->GetUnrealRuntime().FindClass("FortPlayerControllerAthena")))
        {
            const auto OtherState = Other.GetObjectProperty("PlayerState");
            if (Other == PC || !OtherState || Other.GetBoolProperty("bActorIsBeingDestroyed") ||
                OtherState.GetProperty<uint8>("TeamIndex") != State.GetProperty<uint8>("TeamIndex") ||
                (Share == 1 && OtherState.GetProperty<uint8>("SquadId") != State.GetProperty<uint8>("SquadId"))) continue;
            Result.push_back(Other);
        }
        return Result;
    }

    void Remove(const FObjectHandle& PC, FRemoteAddress Value, bool Stencil, bool Group)
    {
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto List = PC.GetObjectProperty("IndicatedActorManagementComponent").GetPropertyAddress(Stencil ? "StenciledActorList" : "IndicatedActorList");
        if (!List || !Value) return;
        const auto Array = Runtime.GetMemory().Read<FScriptArrayView>(List + 0x108);
        if (!Array.Data || Array.ArrayNum < 0 || Array.ArrayNum > 4096) return;
        const auto Identifier = Group ? Runtime.ReadUnrealString(Value) : std::wstring();
        float Time = 0;
        Engine->GetWorld().GetGameState().InvokeFunction("GetServerWorldTimeSeconds", &Time, sizeof(Time));
        for (int32 I = 0; I < Array.ArrayNum; ++I)
        {
            const auto Entry = Array.Data + static_cast<uint64>(I) * (Stencil ? 144 : 168);
            if (Group ? Runtime.ReadUnrealString(Entry + 32) != Identifier : Runtime.GetMemory().ReadPointer(Entry + 16) != Value) continue;
            // Let the retained component tick free the string and remove its
            // rendered indicator/stencil, just as a naturally expired entry.
            Runtime.GetMemory().Write<float>(Entry + 28, std::max(0.001f, Time - 0.001f));
            Runtime.GetMemory().Write<int32>(Entry + 4, Runtime.GetMemory().Read<int32>(Entry + 4) + 1);
            Runtime.GetMemory().Write<int32>(List + 0x54, Runtime.GetMemory().Read<int32>(List + 0x54) + 1);
        }
    }

    void AddInRadius(const FObjectHandle& PC, FRemoteAddress FiltersAddress, bool Stencil, bool Unique)
    {
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto Filters = Runtime.GetMemory().Read<FScriptArrayView>(FiltersAddress);
        const auto Origin = AActor(PC.GetObjectProperty("Pawn")).GetActorLocation();
        if (!Filters.Data || Filters.ArrayNum < 0 || Filters.ArrayNum > 64) return;
        for (int32 I = 0; I < Filters.ArrayNum; ++I)
        {
            const auto Filter = Filters.Data + static_cast<uint64>(I) * 312;
            auto Class = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Filter + 48));
            const float Radius = Runtime.GetMemory().Read<float>(Filter + 304);
            if (!Class) Class = Runtime.FindClass("Actor");
            if (!Class || !std::isfinite(Radius) || Radius <= 0) continue;
            std::vector<FRemoteAddress> Actors;
            for (const auto& Actor : Engine->GetWorld().GetAllActorsOfClass(Class))
            {
                if (Actor.GetBoolProperty("bActorIsBeingDestroyed") || Actor.GetBoolProperty("bIsDying") ||
                    (AActor(Actor).GetActorLocation() - Origin).SizeSquared() > Radius * Radius) continue;
                if (Runtime.GetMemory().Read<int32>(Filter + 8) > 0)
                {
                    bool Matches = false;
                    const auto Required = Runtime.GetMemory().Read<FScriptArrayView>(Filter);
                    for (const char* Property : {"GameplayTags", "DefaultTags", "StaticGameplayTags"}) {
                        const auto Tags = Actor.GetPropertyAddress(Property);
                        if (!Tags) continue;
                        for (const int Offset : {0, 16}) {
                            const auto Owned = Runtime.GetMemory().Read<FScriptArrayView>(Tags + Offset);
                            if (!Owned.Data || Owned.ArrayNum < 0 || Owned.ArrayNum > 256 || Required.ArrayNum > 256) continue;
                            for (int R = 0; R < Required.ArrayNum; ++R) for (int T = 0; T < Owned.ArrayNum; ++T)
                                Matches |= Runtime.GetMemory().Read<FName>(Required.Data + R * 8) == Runtime.GetMemory().Read<FName>(Owned.Data + T * 8);
                        }
                    }
                    if (!Matches) continue;
                }
                Actors.push_back(Actor.GetAddress());
            }
            if (Actors.empty()) continue;
            const auto Storage = Runtime.AcquireScratch(Actors.size() * sizeof(FRemoteAddress));
            if (!Storage || !Runtime.GetMemory().WriteRaw(Storage, Actors.data(), Actors.size() * sizeof(FRemoteAddress))) continue;
            const FScriptArrayView Array{Storage, static_cast<int32>(Actors.size()), static_cast<int32>(Actors.size())};
            Add(PC, Array, Filter + (Stencil ? 192 : 56), Stencil, Unique);
        }
    }

    void Add(const FObjectHandle& PC, const FScriptArrayView& Actors, FRemoteAddress Data, bool Stencil, bool Unique, bool AllowSelf = false)
    {
        if (!Data) return;
        const auto Share = Engine->GetUnrealRuntime().GetMemory().Read<uint8>(Data + (Stencil ? 24 : 36));
        for (const auto& Recipient : Recipients(PC, Share)) AddForPlayer(Recipient, Actors, Data, Stencil, Unique, AllowSelf);
    }

    void AddForPlayer(const FObjectHandle& PC, const FScriptArrayView& Actors, FRemoteAddress Data, bool Stencil, bool Unique, bool AllowSelf)
    {
        if (!Actors.Data || Actors.ArrayNum < 0 || Actors.ArrayNum > 4096 || !Data) return;
        const auto& Runtime = Engine->GetUnrealRuntime();
        const auto Component = PC.GetObjectProperty("IndicatedActorManagementComponent");
        const auto List = Component.GetPropertyAddress(Stencil ? "StenciledActorList" : "IndicatedActorList");
        if (!List) return;
        const int32 DataSize = Stencil ? 112 : 136, Stride = DataSize + 32;
        const auto ArrayAddress = List + 0x108;
        float Time = 0;
        Engine->GetWorld().GetGameState().InvokeFunction("GetServerWorldTimeSeconds", &Time, sizeof(Time));
        const float Duration = Runtime.GetMemory().Read<float>(Data + 16);
        if (!std::isfinite(Time) || !std::isfinite(Duration) || Duration <= 0) return;
        for (int32 I = 0; I < Actors.ArrayNum; ++I)
        {
            const auto Actor = Runtime.MakeHandle(Runtime.GetMemory().ReadPointer(Actors.Data + static_cast<uint64>(I) * 8));
            if (!Actor || Actor.GetBoolProperty("bActorIsBeingDestroyed") || (!AllowSelf && Actor == PC.GetObjectProperty("Pawn"))) continue;
            auto Array = Runtime.GetMemory().Read<FScriptArrayView>(ArrayAddress);
            if (Array.ArrayNum < 0 || Array.ArrayNum >= 4096 || Array.ArrayMax < Array.ArrayNum || Array.ArrayMax > 4096 ||
                (Array.ArrayNum && !Array.Data)) return;
            FRemoteAddress Existing = 0;
            if (Unique) for (int32 J = 0; J < Array.ArrayNum; ++J)
                if (Runtime.GetMemory().ReadPointer(Array.Data + static_cast<uint64>(J) * Stride + 16) == Actor.GetAddress() &&
                    Runtime.ReadUnrealString(Array.Data + static_cast<uint64>(J) * Stride + 32) == Runtime.ReadUnrealString(Data))
                    Existing = Array.Data + static_cast<uint64>(J) * Stride;
            if (Existing)
            {
                Runtime.GetMemory().Write<float>(Existing + 28, Time + Duration);
                Runtime.GetMemory().Write<int32>(Existing + 4, Runtime.GetMemory().Read<int32>(Existing + 4) + 1);
                Runtime.GetMemory().Write<int32>(List + 0x54, Runtime.GetMemory().Read<int32>(List + 0x54) + 1);
                continue;
            }
            if (Array.ArrayNum == Array.ArrayMax)
            {
                const int32 Capacity = std::max(4, Array.ArrayMax * 2);
                Array.Data = Runtime.GetBridge().CallFunction(Runtime.GetGlobals().MemoryRealloc,
                    {Array.Data, static_cast<uint64>(Capacity) * Stride, 0});
                if (!Array.Data || !Runtime.GetBridge().WasLastCallSuccessful()) return;
                Array.ArrayMax = Capacity;
                Runtime.GetMemory().Write(ArrayAddress, Array);
            }
            std::vector<uint8> Entry(Stride);
            if (!Runtime.GetMemory().ReadRaw(Data, Entry.data() + 32, DataSize)) return;
            // FString is the only allocation in these data structs. Each entry
            // must own its own copy after the Blueprint's parameter frame ends.
            auto Group = Runtime.GetMemory().Read<FScriptArrayView>(Data);
            if (Group.ArrayNum < 0 || Group.ArrayNum > 4096) return;
            if (Group.ArrayNum)
            {
                std::vector<uint8> Text(static_cast<size_t>(Group.ArrayNum) * 2);
                if (!Group.Data || !Runtime.GetMemory().ReadRaw(Group.Data, Text.data(), Text.size())) return;
                Group.Data = Runtime.GetBridge().CallFunction(Runtime.GetGlobals().MemoryRealloc, {0, Text.size(), 0});
                if (!Group.Data || !Runtime.GetMemory().WriteRaw(Group.Data, Text.data(), Text.size())) return;
                Group.ArrayMax = Group.ArrayNum;
            }
            else Group = {};
            std::memcpy(Entry.data() + 32, &Group, sizeof(Group));
            const int32 ID = Runtime.GetMemory().Read<int32>(List + 0x50) + 1, Key = 1;
            const auto Address = Actor.GetAddress();
            const float End = Time + Duration;
            std::memcpy(Entry.data(), &ID, 4); std::memcpy(Entry.data() + 4, &Key, 4);
            std::memcpy(Entry.data() + 16, &Address, 8);
            std::memcpy(Entry.data() + 24, &Time, 4); std::memcpy(Entry.data() + 28, &End, 4);
            if (!Runtime.GetMemory().WriteRaw(Array.Data + static_cast<uint64>(Array.ArrayNum) * Stride, Entry.data(), Entry.size())) return;
            Runtime.GetMemory().Write<int32>(ArrayAddress + 8, Array.ArrayNum + 1);
            Runtime.GetMemory().Write<int32>(List + 0x50, ID);
            Runtime.GetMemory().Write<int32>(List + 0x54, Runtime.GetMemory().Read<int32>(List + 0x54) + 1);
        }
    }
};

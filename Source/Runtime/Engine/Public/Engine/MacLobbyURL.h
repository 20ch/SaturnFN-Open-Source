#pragma once

#include "Runtime/Core/Public/CoreTypes.h"
#include <cstddef>
#include <functional>
#include <vector>
#include <string>

// 13.40 Mac FURL, verified in UEngine::Browse and the native URL constructor.
// FString/TArray allocations belong to Unreal, never to the bridge's scratch arena.
struct FMacURLString { FRemoteAddress Data = 0; int32 Num = 0; int32 Max = 0; };
struct FMacLobbyURL
{
    FMacURLString Protocol, Host;
    int32 Port = 0, Valid = 0;
    FMacURLString Map, Redirect;
    FRemoteAddress Options = 0;
    int32 OptionNum = 0, OptionMax = 0;
    FMacURLString Portal;
};
static_assert(sizeof(FMacLobbyURL) == 0x68 && offsetof(FMacLobbyURL, Valid) == 0x24 &&
    offsetof(FMacLobbyURL, Map) == 0x28 && offsetof(FMacLobbyURL, Options) == 0x48);

enum class EMacLobbyURLResult { Unchanged, Converted, Failed };
using FURLRead = std::function<bool(FRemoteAddress, void*, size_t)>;
using FURLWrite = std::function<bool(FRemoteAddress, const void*, size_t)>;
using FURLAllocate = std::function<FRemoteAddress(size_t)>;
using FURLFree = std::function<void(FRemoteAddress)>;

// bSpectatorOnly (a dedicated server): the host's own player logs in as a spectator.
// ListenPort: the listen server's UDP port (a Linux match server runs one game per slot, each on its own port).
inline EMacLobbyURLResult ConvertMacLobbyURL(FRemoteAddress Address, const FURLRead& Read,
    const FURLWrite& Write, const FURLAllocate& Allocate, const FURLFree& Free, bool bSpectatorOnly = false, int32 ListenPort = 7777)
{
    FMacLobbyURL Old;
    if (!Address || !Read(Address, &Old, sizeof(Old))) return EMacLobbyURLResult::Failed;
    if (Old.Valid != 1 || Old.Port != 7777 || Old.Host.Num != 10 || Old.Host.Max < Old.Host.Num || !Old.Host.Data)
        return EMacLobbyURLResult::Unchanged;
    if (ListenPort < 1024 || ListenPort > 65535) return EMacLobbyURLResult::Failed;
    char16_t Host[10]{};
    if (!Read(Old.Host.Data, Host, sizeof(Host))) return EMacLobbyURLResult::Failed;
    if (std::u16string(Host, 10) != std::u16string(u"127.0.0.1", 10)) return EMacLobbyURLResult::Unchanged;
    if (Old.Map.Num < 0 || Old.Map.Max < Old.Map.Num || Old.Map.Max > 4096 ||
        Old.OptionNum < 0 || Old.OptionNum > 32 || Old.OptionMax < Old.OptionNum || Old.OptionMax > 4096 ||
        (Old.OptionNum && !Old.Options) || (Old.Map.Data && Old.Map.Data == Old.Host.Data))
        return EMacLobbyURLResult::Failed;

    std::vector<FMacURLString> Options(static_cast<size_t>(Old.OptionNum) + (bSpectatorOnly ? 2 : 1));
    if (Old.OptionNum && !Read(Old.Options, Options.data(), Old.OptionNum * sizeof(FMacURLString)))
        return EMacLobbyURLResult::Failed;
    constexpr char16_t Map[] = u"/Game/Athena/Apollo/Maps/Apollo_Terrain";
    constexpr char16_t Listen[] = u"listen";
    constexpr char16_t Spectator[] = u"SpectatorOnly=1";
    const auto NewMap = Allocate(sizeof(Map));
    const auto NewListen = Allocate(sizeof(Listen));
    const auto NewOptions = Allocate(Options.size() * sizeof(FMacURLString));
    const auto NewSpectator = bSpectatorOnly ? Allocate(sizeof(Spectator)) : FRemoteAddress(0);
    auto ReleaseNew = [&]() {
        if (NewMap) Free(NewMap); if (NewListen) Free(NewListen); if (NewOptions) Free(NewOptions); if (NewSpectator) Free(NewSpectator);
    };
    if (!NewMap || !NewListen || !NewOptions || (bSpectatorOnly && !NewSpectator)) { ReleaseNew(); return EMacLobbyURLResult::Failed; }
    Options[Old.OptionNum] = {NewListen, static_cast<int32>(std::size(Listen)), static_cast<int32>(std::size(Listen))};
    if (bSpectatorOnly)
        Options[Old.OptionNum + 1] = {NewSpectator, static_cast<int32>(std::size(Spectator)), static_cast<int32>(std::size(Spectator))};
    if (!Write(NewMap, Map, sizeof(Map)) || !Write(NewListen, Listen, sizeof(Listen)) ||
        (bSpectatorOnly && !Write(NewSpectator, Spectator, sizeof(Spectator))) ||
        !Write(NewOptions, Options.data(), Options.size() * sizeof(FMacURLString))) {
        ReleaseNew(); return EMacLobbyURLResult::Failed;
    }
    auto Replacement = Old;
    Replacement.Host = {};
    Replacement.Port = ListenPort;
    Replacement.Map = {NewMap, static_cast<int32>(std::size(Map)), static_cast<int32>(std::size(Map))};
    Replacement.Options = NewOptions;
    Replacement.OptionNum = Replacement.OptionMax = static_cast<int32>(Options.size());
    if (!Write(Address, &Replacement, sizeof(Replacement))) { ReleaseNew(); return EMacLobbyURLResult::Failed; }
    if (Old.Host.Max) Free(Old.Host.Data);
    if (Old.Map.Max && Old.Map.Data) Free(Old.Map.Data);
    // The old entries were transferred, so free only the TArray allocation.
    if (Old.OptionMax && Old.Options) Free(Old.Options);
    return EMacLobbyURLResult::Converted;
}

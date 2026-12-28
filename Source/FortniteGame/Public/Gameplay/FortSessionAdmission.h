#pragma once

#include "Runtime/CoreUObject/Public/UObject/UnrealRuntime.h"
#include <algorithm>
#include <array>
#include <cstring>
#include <functional>
#include <set>

namespace FortSessionAdmission
{
    // The native helper consumes a uint8 beacon type (DL); upper register bits
    // are not part of that argument under the Mac ABI.
    inline bool IsPlayerAuthType(uint64 NativeArgument) { return (NativeArgument & 0xff) == 0; }

    inline bool IsAccountId(std::string_view Value)
    {
        return Value.size() == 32 && std::all_of(Value.begin(), Value.end(), [](char C) {
            return (C >= '0' && C <= '9') || (C >= 'a' && C <= 'f');
        });
    }

    // LateGame Arena's plan may reserve more seats; every other mode keeps 16.
    inline size_t RosterLimit = 16;
    inline bool IsValidRoster(const std::vector<std::string>& Players)
    {
        if (Players.empty() || Players.size() > RosterLimit) return false;
        std::set<std::string_view> Unique;
        for (const auto& Player : Players)
            if (!IsAccountId(Player) || !Unique.insert(Player).second) return false;
        return true;
    }

    inline bool IsReserved(const std::vector<std::string>& Players, std::string_view AccountId)
    {
        return IsValidRoster(Players) && IsAccountId(AccountId) &&
            std::find(Players.begin(), Players.end(), AccountId) != Players.end();
    }

    // The client module routes each admission entry at load, before Rosetta
    // translates it: jmp *0(%rip) to an absolute thunk, itself jmp *disp32(%rip)
    // through a data slot. The slot defaults to a copy of the entry's prologue,
    // which resumes the native body. Hooking that slot needs no rel32 reach from
    // the host's code arena. Zero when the module is missing, stale or hooked.
    inline FRemoteAddress FindRoutedSlot(const std::function<bool(FRemoteAddress, void*, size_t)>& Read,
        FRemoteAddress Entry, const uint8* Prologue, size_t PrologueSize)
    {
        uint8 Jump[14]{}, Thunk[6]{};
        std::array<uint8, 32> Copy{};
        FRemoteAddress Target = 0, Original = 0;
        if (!Read || !Entry || PrologueSize < sizeof(Jump) || PrologueSize > Copy.size() ||
            !Read(Entry, Jump, sizeof(Jump)) || Jump[0] != 0xff || Jump[1] != 0x25 || Jump[2] || Jump[3] || Jump[4] || Jump[5]) return 0;
        std::memcpy(&Target, Jump + 6, sizeof(Target));
        if (!Target || !Read(Target, Thunk, sizeof(Thunk)) || Thunk[0] != 0xff || Thunk[1] != 0x25) return 0;
        int32 Displacement = 0;
        std::memcpy(&Displacement, Thunk + 2, sizeof(Displacement));
        const FRemoteAddress Slot = Target + sizeof(Thunk) + static_cast<int64>(Displacement);
        if ((Slot & 7) || !Read(Slot, &Original, sizeof(Original)) || !Original ||
            !Read(Original, Copy.data(), PrologueSize) || std::memcmp(Copy.data(), Prologue, PrologueSize)) return 0;
        return Slot;
    }

    // The Mac 13.40 FUniqueNetIdRepl stores its shared ID at +8. The game's
    // ToString wrapper (RVA 0x8308d0) calls IsValid at vtable +0x30 and ToString
    // at +0x38, with an FString output pointer in RDI and the ID in RSI.
    // ToDebugString (+0x40) deliberately shortens IDs and cannot authorize them.
    struct FNativeIdAccess
    {
        std::function<bool(FRemoteAddress, void*, size_t)> Read;
        std::function<bool(FRemoteAddress)> IsExecutable;
        std::function<bool(FRemoteAddress, const std::vector<uint64>&, uint64&)> Call;
        std::function<FRemoteAddress(size_t)> Scratch;
        std::function<std::string(uint64)> NameString;
        FRemoteAddress MemoryRealloc = 0;
    };

    inline std::string ReadAccountId(const FNativeIdAccess& Access, FRemoteAddress Repl)
    {
        if (!Repl || (Repl & 7) || !Access.Read || !Access.IsExecutable || !Access.Call ||
            !Access.Scratch || !Access.NameString || !Access.MemoryRealloc) return {};
        FRemoteAddress Id = 0, VTable = 0, GetType = 0, IsValid = 0, ToString = 0;
        if (!Access.Read(Repl + 8, &Id, sizeof(Id)) || !Id || (Id & 7) ||
            !Access.Read(Id, &VTable, sizeof(VTable)) || !VTable || (VTable & 7) ||
            !Access.Read(VTable + 0x18, &GetType, sizeof(GetType)) ||
            !Access.Read(VTable + 0x30, &IsValid, sizeof(IsValid)) ||
            !Access.Read(VTable + 0x38, &ToString, sizeof(ToString)) ||
            !Access.IsExecutable(GetType) || !Access.IsExecutable(IsValid) || !Access.IsExecutable(ToString) ||
            !Access.IsExecutable(Access.MemoryRealloc)) return {};
        uint64 Result = 0;
        if (!Access.Call(IsValid, {Id}, Result) || !(Result & 0xff) ||
            !Access.Call(GetType, {Id}, Result) || Access.NameString(Result) != "MCP") return {};
        struct FStringView { FRemoteAddress Data; int32 Num, Max; };
        static_assert(sizeof(FStringView) == 16);
        const auto Storage = Access.Scratch(sizeof(FStringView));
        if (!Storage || !Access.Call(ToString, {Storage, Id}, Result)) return {};
        FStringView Text{};
        if (!Access.Read(Storage, &Text, sizeof(Text))) return {};
        std::string AccountId;
        if (Text.Data && Text.Num == 33 && Text.Max >= Text.Num && Text.Max <= 1024)
        {
            std::array<char16_t, 33> Characters{};
            if (Access.Read(Text.Data, Characters.data(), sizeof(Characters)) && Characters.back() == 0)
            {
                AccountId.reserve(32);
                for (size_t Index = 0; Index < 32; ++Index)
                {
                    const auto Character = Characters[Index];
                    if (Character > 0x7f) { AccountId.clear(); break; }
                    AccountId.push_back(static_cast<char>(Character));
                }
                if (!IsAccountId(AccountId)) AccountId.clear();
            }
        }
        // ToString owns its result, even when its contents fail our bounds or
        // account-format checks. Release it with Unreal's allocator.
        if (Text.Data) Access.Call(Access.MemoryRealloc, {Text.Data, 0, 0}, Result);
        return AccountId;
    }

    inline std::string ReadAccountId(const FUnrealRuntime& Runtime, FRemoteAddress Repl)
    {
        auto& Bridge = Runtime.GetBridge();
        const auto& Memory = Runtime.GetMemory();
        FNativeIdAccess Access;
        Access.Read = [&Memory](auto Address, void* Data, size_t Size) { return Memory.ReadRaw(Address, Data, Size); };
        Access.IsExecutable = [&Memory](auto Address) { return Memory.IsExecutable(Address); };
        Access.Call = [&Bridge](auto Function, const std::vector<uint64>& Arguments, uint64& Result) {
            Result = Bridge.CallFunction(Function, Arguments);
            return Bridge.WasLastCallSuccessful();
        };
        Access.Scratch = [&Runtime](size_t Size) { return Runtime.AcquireScratch(Size); };
        Access.NameString = [&Runtime](uint64 Bits) {
            FName Name{};
            static_assert(sizeof(Name) == sizeof(Bits));
            std::memcpy(&Name, &Bits, sizeof(Name));
            return Runtime.GetNameString(Name);
        };
        Access.MemoryRealloc = Runtime.GetGlobals().MemoryRealloc;
        return ReadAccountId(Access, Repl);
    }
}

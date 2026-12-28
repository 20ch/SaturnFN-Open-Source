#pragma once

#include <cstddef>
#include <cstdint>
#include <string_view>

namespace FortMacJoinGuard
{
// UIpNetDriver::InitConnect opens every game connection the Mac client makes: a
// matchmaking join, a ClientTravel the server sends, a console "open", a beacon.
// A SaturnFN guest only ever joins its own launcher's relay on 127.0.0.1
// (Launcher/src/main/match-relay.ts); the VPS gives the game no other address.
// Any other destination can only come from a modified host sending ClientTravel
// with its own address, so that the guest connects there directly and shows the
// host its public IP. Verified layout of Mac CL 14190742: both IpNetDriver
// vtables hold InitConnect in slot 81 (80 InitBase, 82 InitListen); it calls
// InitBase(bInitAsClient = true) and stores ServerConnection at +0x88.
constexpr uintptr_t InitConnectRVA = 0x968450;
constexpr uintptr_t IpNetDriverVTableRVAs[] = {0xa846dd0, 0xa9f15a0};
constexpr unsigned InitConnectSlot = 81;

// A dotted-quad literal in 127.0.0.0/8, in the one spelling every resolver reads
// the same way: no leading zero (inet_aton reads 0127 as octal 87), no shortened,
// hexadecimal or bare-number form, no host name a resolver could map elsewhere.
constexpr bool IsLoopbackHost(std::u16string_view Host)
{
    if (Host.empty() || Host.size() > 15) return false;
    unsigned Octets = 0, Value = 0, Digits = 0, First = 0;
    for (size_t Index = 0; Index <= Host.size(); ++Index)
    {
        if (Index == Host.size() || Host[Index] == u'.')
        {
            if (Digits == 0 || Value > 255 || ++Octets > 4) return false;
            if (Octets == 1) First = Value;
            Value = Digits = 0;
            continue;
        }
        const char16_t Character = Host[Index];
        if (Character < u'0' || Character > u'9' || (Digits == 1 && Value == 0)) return false;
        Value = Value * 10 + static_cast<unsigned>(Character - u'0');
        if (++Digits > 3) return false;
    }
    return Octets == 4 && First == 127;
}

// Points slot 81 of each IpNetDriver vtable at Guard. False, with nothing written,
// unless every table still holds the shipped InitConnect (or already the guard).
inline bool RouteInitConnect(void** const* Tables, size_t Count, uintptr_t Base, void* Guard)
{
    void* Shipped = reinterpret_cast<void*>(Base + InitConnectRVA);
    for (size_t Index = 0; Index < Count; ++Index)
        if (!Tables[Index] || (Tables[Index][InitConnectSlot] != Shipped && Tables[Index][InitConnectSlot] != Guard)) return false;
    for (size_t Index = 0; Index < Count; ++Index) Tables[Index][InitConnectSlot] = Guard;
    return true;
}

// Fortnite's session join (RVA 0x3160850, the code that appends ?EncryptionToken=
// to the travel URL and prefetches the key) binds the game instance's handler
// (RVA 0x3161ce0) to the global FNetDelegates::OnPendingNetGameConnectionCreated
// with that join's account and session as payload, and keeps only the newest
// handle at GameInstance+0x518. The handler unbinds that newest handle when the
// next pending connection is created. A SaturnFN host never browses to its own
// session (the host replaces that travel), so its binding is never removed: at
// the same game's next join as a guest, the old binding runs again with the old
// session, finds no cached key for it and closes the new connection ("Encryption
// failure", straight back to the lobby). The binding of the current join is the
// one whose handle the game instance holds; every other one is stale.
constexpr uintptr_t PendingConnectionDelegateRVA = 0xc445f00; // TMulticastDelegate<void(UPendingNetGame*)>
constexpr uintptr_t PendingConnectionHandlerRVA = 0x3161ce0;
constexpr uintptr_t GameInstanceJoinHandleOffset = 0x518;
// TBaseUObjectMethodDelegateInstance (0x60 bytes): +0x08 TWeakObjectPtr to the game
// instance, +0x10 method pointer, +0x18 this adjustment. Virtual slot 6 GetHandle,
// slot 7 the destructor the handler itself calls before freeing the allocation.
constexpr uintptr_t InstanceUserOffset = 0x08, InstanceMethodOffset = 0x10, InstanceAdjustmentOffset = 0x18;
constexpr unsigned GetHandleSlot = 6, DestroySlot = 7;
constexpr int32_t InstanceUnits = 6;

struct FDelegateSlot { void* Instance; int32_t Size; int32_t Padding; };
struct FInvocationList { FDelegateSlot* Data; int32_t Num; int32_t Max; int32_t CompactionThreshold; int32_t LockCount; };
static_assert(sizeof(FDelegateSlot) == 0x10 && offsetof(FInvocationList, LockCount) == 0x14);

// Ops: void* User(void* Instance) resolves the weak game instance, uint64_t Handle(void*
// Instance) and uint64_t CurrentHandle(void* GameInstance) read the handles, void Unbind(FDelegateSlot&)
// destroys and frees one binding, void Compact(FInvocationList&) drops the emptied slots.
// Returns how many stale bindings were removed. Nothing changes during a broadcast.
template<class Ops>
int PruneStaleJoinHandlers(FInvocationList& List, uintptr_t Handler, Ops& Operations)
{
    if (List.LockCount > 0 || !List.Data || List.Num <= 0) return 0;
    int Removed = 0;
    for (int32_t Index = 0; Index < List.Num; ++Index)
    {
        FDelegateSlot& Slot = List.Data[Index];
        // Size counts 16-byte units; the handler's binding is 6 (0x60 bytes). Smaller
        // bindings end before the method pointer and cannot be the handler's.
        if (Slot.Size < InstanceUnits || !Slot.Instance) continue;
        const auto* Instance = static_cast<const uint8_t*>(Slot.Instance);
        if (*reinterpret_cast<const uintptr_t*>(Instance + InstanceMethodOffset) != Handler ||
            *reinterpret_cast<const uintptr_t*>(Instance + InstanceAdjustmentOffset) != 0) continue;
        void* GameInstance = Operations.User(Slot.Instance);
        if (GameInstance && Operations.Handle(Slot.Instance) == Operations.CurrentHandle(GameInstance)) continue;
        Operations.Unbind(Slot);
        ++Removed;
    }
    if (Removed) Operations.Compact(List);
    return Removed;
}
}

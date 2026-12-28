#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace FortMacPerformance
{
// Verified in the shipping Mac CL 14190742. The material-quality getter at
// 0x6b871b0 finds its CVar through this manager and calls GetInt in slot 19.
// InitializeConsoleManager returns void; read the singleton pointer afterwards.
constexpr uintptr_t ConsoleManagerRVA = 0xc3a2c70;
constexpr uintptr_t InitializeConsoleManagerRVA = 0x4ac1f90;
constexpr uintptr_t ConsoleManagerVTableRVA = 0xb4e8a58;
constexpr uintptr_t FindVariableRVA = 0x4abf140;
constexpr uintptr_t GetFlagsRVA = 0x4ac6d70;
constexpr uintptr_t SetFlagsRVA = 0x4ac6d80;
constexpr unsigned FindVariableSlot = 22, GetFlagsSlot = 4, SetFlagsSlot = 5, SetStringSlot = 17, GetIntSlot = 19;
constexpr uint8_t FindVariableSignature[] = {0x55, 0x48, 0x89, 0xe5, 0x53, 0x50, 0x48, 0x8b,
    0x07, 0xff, 0x90, 0xb8, 0x00, 0x00, 0x00, 0x48};
constexpr uint8_t GetFlagsSignature[] = {0x55, 0x48, 0x89, 0xe5, 0x8b, 0x47, 0x18, 0x5d, 0xc3};
constexpr uint8_t SetFlagsSignature[] = {0x55, 0x48, 0x89, 0xe5, 0x89, 0x77, 0x18, 0x5d, 0xc3};

// The native priority comparison (0x4abd2a0) masks the high byte. Its diagnostic
// name table at 0xb4ea4b8 identifies Scalability, GameSetting and Console.
constexpr uint32_t SetByMask = 0xff000000u;
constexpr uint32_t SetByScalability = 0x01000000u;
constexpr uint32_t SetByGameSetting = 0x02000000u;
constexpr uint32_t SetByConsole = 0x09000000u;
constexpr size_t MaximumVariables = 64, MaximumNameLength = 96, MaximumNumberLength = 16;
constexpr size_t MaximumEnvironmentLength = MaximumVariables * (MaximumNameLength + MaximumNumberLength + 2);

struct FEntry { std::u16string Name, Value; };
using FProfile = std::vector<FEntry>;

constexpr bool IsLetter(char Character)
{
    return (Character >= 'A' && Character <= 'Z') || (Character >= 'a' && Character <= 'z');
}

constexpr bool IsDigit(char Character) { return Character >= '0' && Character <= '9'; }

inline bool IsVariableName(std::string_view Name)
{
    if (Name.empty() || Name.size() > MaximumNameLength || !IsLetter(Name.front())) return false;
    bool HasDot = false, PreviousDot = false;
    for (char Character : Name)
    {
        if (Character == '.')
        {
            if (PreviousDot) return false;
            HasDot = PreviousDot = true;
        }
        else
        {
            if (!IsLetter(Character) && !IsDigit(Character) && Character != '_') return false;
            PreviousDot = false;
        }
    }
    return HasDot && !PreviousDot;
}

inline bool IsNumber(std::string_view Number)
{
    if (Number.empty() || Number.size() > MaximumNumberLength || !IsDigit(Number.back())) return false;
    size_t Index = Number.front() == '-' ? 1 : 0;
    bool HasDot = false;
    for (; Index < Number.size(); ++Index)
    {
        if (Number[Index] == '.' && !HasDot) HasDot = true;
        else if (!IsDigit(Number[Index])) return false;
    }
    return true;
}

// Parse the entire launcher-supplied environment before resolving or changing a
// CVar. A malformed last line cannot partially apply the first lines. This is a
// data format, never console input: only dotted ASCII names and plain numbers.
// Empty input disables the preset; one final newline is accepted.
inline bool ParseProfile(std::string_view Input, FProfile& Profile)
{
    Profile.clear();
    if (Input.size() > MaximumEnvironmentLength) return false;
    FProfile Parsed;
    while (!Input.empty())
    {
        const size_t Newline = Input.find('\n');
        const std::string_view Line = Input.substr(0, Newline);
        const size_t Equals = Line.find('=');
        if (Equals == std::string_view::npos || Parsed.size() == MaximumVariables) return false;
        const auto Name = Line.substr(0, Equals), Value = Line.substr(Equals + 1);
        if (!IsVariableName(Name) || !IsNumber(Value)) return false;
        FEntry Entry{std::u16string(Name.begin(), Name.end()), std::u16string(Value.begin(), Value.end())};
        for (const auto& Existing : Parsed) if (Existing.Name == Entry.Name) return false;
        Parsed.push_back(std::move(Entry));
        if (Newline == std::string_view::npos) break;
        Input.remove_prefix(Newline + 1);
    }
    Profile = std::move(Parsed);
    return true;
}

enum class EStatus { Disabled, Invalid, Applied, AlreadyAttempted };
struct FResult
{
    EStatus Status;
    size_t Requested = 0, Applied = 0, Missing = 0;
};

// Ops: void* Find(const char16_t*), uint32_t GetFlags(void*),
// void Set(void*, const char16_t*, uint32_t), void SetFlags(void*, uint32_t).
// SetString runs the real engine setter and its callbacks at console priority,
// then releases only SetBy. Keep the other flags as returned AFTER the setter;
// SetFlags replaces the complete field rather than OR-ing the supplied bits.
template<class Ops>
FResult ApplyProfile(const FProfile& Profile, Ops& Operations)
{
    FResult Result{Profile.empty() ? EStatus::Disabled : EStatus::Applied, Profile.size()};
    for (const auto& Entry : Profile)
    {
        void* Variable = Operations.Find(Entry.Name.c_str());
        if (!Variable) { ++Result.Missing; continue; }
        Operations.Set(Variable, Entry.Value.c_str(), SetByConsole);
        Operations.SetFlags(Variable, (Operations.GetFlags(Variable) & ~SetByMask) | SetByScalability);
        ++Result.Applied;
    }
    return Result;
}

// On travel 13.40 reloads ViewDistanceQuality@0 (static scale 1, skeletal bias 1)
// and TextureQuality@0 (unlimited screen size, boost 0.3). The front end can
// also reset the skeletal bias to 0 independently. Only repair these Low
// defaults, never change a quality selection or replay the startup profile.
class FLowDetail
{
public:
    void Configure(const FProfile& Profile)
    {
        for (const auto& Entry : Profile)
        {
            if (Entry.Name == u"r.StaticMeshLODDistanceScale") Static.push_back(Entry);
            if (Entry.Name == u"r.SkeletalMeshLODBias") Skeletal.push_back(Entry);
            if (Entry.Name == u"r.Streaming.MaxEffectiveScreenSize" && Entry.Value != u"0") Textures.push_back(Entry);
            if (Entry.Name == u"r.Streaming.Boost") Textures.push_back(Entry);
        }
        // Only the launcher sends all four. Leave server and partial profiles startup-only.
        Enabled = !Static.empty() && !Skeletal.empty() && Textures.size() == 2;
    }

    template<class Ops>
    void Tick(float DeltaSeconds, Ops& Operations)
    {
        if (!Enabled) return;
        Elapsed += DeltaSeconds;
        if (Elapsed < 1.0f) return;
        Elapsed = 0;
        const auto Read = [&](const char16_t* Name) {
            void* Variable = Operations.Find(Name);
            return Variable ? Operations.GetInt(Variable) : -1;
        };
        if (Read(u"sg.ViewDistanceQuality") == 0)
        {
            if (Read(u"r.StaticMeshLODDistanceScale") == 1) ApplyProfile(Static, Operations);
            const int Bias = Read(u"r.SkeletalMeshLODBias");
            if (Bias == 0 || Bias == 1) ApplyProfile(Skeletal, Operations);
        }
        // Both streaming settings are reset by the same scalability section.
        if (Read(u"sg.TextureQuality") == 0 && Read(u"r.Streaming.MaxEffectiveScreenSize") == 0)
            ApplyProfile(Textures, Operations);
    }

private:
    FProfile Static, Skeletal, Textures;
    bool Enabled = false;
    float Elapsed = 0;
};

// Owned by the game-thread startup hook. Consume even disabled or malformed
// input: a subsequent settings load or map travel must never reset menu choices.
class FOnce
{
public:
    template<class Ops>
    FResult Apply(const char* Environment, Ops& Operations)
    {
        if (bAttempted) return {EStatus::AlreadyAttempted};
        bAttempted = true;
        if (!Environment) return {EStatus::Disabled};
        // Do not scan an unbounded environment value before checking its limit.
        size_t Length = 0;
        while (Length <= MaximumEnvironmentLength && Environment[Length]) ++Length;
        if (Length > MaximumEnvironmentLength) return {EStatus::Invalid};
        FProfile Profile;
        if (!ParseProfile(std::string_view(Environment, Length), Profile)) return {EStatus::Invalid};
        Detail.Configure(Profile);
        Startup = std::move(Profile);
        return ApplyProfile(Startup, Operations);
    }

    // Apollo reloads the Low sections on travel. Restore only the defaults seen in
    // those sections, at scalability priority, before the LateGame warmup ends.
    // A higher quality group or an explicit override always wins.
    template<class Ops>
    size_t LateGameWarmup(Ops& Operations) const
    {
        if (Startup.empty()) return 0;
        struct FReset { const char16_t* Group; const char16_t* Name; int Low; };
        constexpr FReset Resets[] = {
            {u"sg.ViewDistanceQuality", u"r.ViewDistanceScale", 1},
            {u"sg.FoliageQuality", u"foliage.DensityScale", 1},
            {u"sg.FoliageQuality", u"grass.DensityScale", 1},
            {u"sg.ShadowQuality", u"r.LightFunctionQuality", 1},
            {u"sg.PostProcessQuality", u"r.BloomQuality", 4},
        };
        size_t Restored = 0;
        for (const auto& Reset : Resets)
        {
            for (const auto& Entry : Startup)
            {
                if (Entry.Name != Reset.Name) continue;
                void* Group = Operations.Find(Reset.Group);
                if (!Group || Operations.GetInt(Group) != 0) break;
                void* Variable = Operations.Find(Reset.Name);
                if (!Variable || (Operations.GetFlags(Variable) & SetByMask) > SetByScalability ||
                    Operations.GetInt(Variable) != Reset.Low) break;
                Operations.Set(Variable, Entry.Value.c_str(), SetByScalability);
                ++Restored;
                break;
            }
        }
        return Restored;
    }

    template<class Ops>
    void Tick(float DeltaSeconds, Ops& Operations) { Detail.Tick(DeltaSeconds, Operations); }

    bool HasAttempted() const { return bAttempted; }

private:
    bool bAttempted = false;
    FLowDetail Detail;
    FProfile Startup;
};
}

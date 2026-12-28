#include "../Tools/Match/MacPerformance.h"
#include <cassert>
#include <cstdio>
#include <map>

using namespace FortMacPerformance;

struct FVariable { std::u16string Value; uint32_t Flags; };
struct FOperations
{
    std::map<std::u16string, FVariable> Variables;
    size_t Finds = 0, Sets = 0, Released = 0;

    void* Find(const char16_t* Name)
    {
        ++Finds;
        auto Iterator = Variables.find(Name);
        return Iterator == Variables.end() ? nullptr : &Iterator->second;
    }
    int GetInt(void* Variable)
    {
        const auto& Value = static_cast<FVariable*>(Variable)->Value;
        return std::stoi(std::string(Value.begin(), Value.end()));
    }
    uint32_t GetFlags(void* Variable) { return static_cast<FVariable*>(Variable)->Flags; }
    void Set(void* Variable, const char16_t* Value, uint32_t Flags)
    {
        ++Sets;
        auto& Item = *static_cast<FVariable*>(Variable);
        // Model the native priority comparison and preserve callback-set flags.
        if ((Flags & SetByMask) < (Item.Flags & SetByMask)) return;
        Item.Value = Value;
        Item.Flags = (Item.Flags & ~SetByMask) | Flags | 0x40u;
    }
    void SetFlags(void* Variable, uint32_t Flags)
    {
        ++Released;
        static_cast<FVariable*>(Variable)->Flags = Flags;
    }
};

static void TestPotatoTravel()
{
    FOperations Ops;
    auto& Vars = Ops.Variables;
    const auto Low = [&] {
        Vars[u"r.StaticMeshLODDistanceScale"] = {u"1", SetByScalability};
        Vars[u"r.SkeletalMeshLODBias"] = {u"1", SetByConsole};
        Vars[u"r.Streaming.MaxEffectiveScreenSize"] = {u"0", SetByScalability};
        Vars[u"r.Streaming.Boost"] = {u"0.3", SetByScalability};
    };
    Low();
    Vars[u"sg.TextureQuality"] = {u"3", SetByScalability};
    Vars[u"sg.ViewDistanceQuality"] = {u"3", SetByScalability};
    Vars[u"r.ScreenPercentage"] = {u"100", SetByGameSetting};
    FOnce Preset;
    assert(Preset.Apply("sg.TextureQuality=0\nsg.ViewDistanceQuality=0\nr.ScreenPercentage=50\n"
        "r.StaticMeshLODDistanceScale=8\nr.SkeletalMeshLODBias=3\nr.Streaming.MaxEffectiveScreenSize=256\n"
        "r.Streaming.Boost=0.125", Ops).Applied == 7);
    Preset.Tick(1, Ops);
    assert(Ops.Sets == 7);
    // Travel resets the two Low groups. Preserve the player's custom resolution.
    Vars[u"r.ScreenPercentage"].Value = u"85";
    Low();
    Preset.Tick(0.5f, Ops);
    assert(Ops.Sets == 7);
    Preset.Tick(0.5f, Ops);
    assert(Ops.Sets == 11 && Vars[u"r.ScreenPercentage"].Value == u"85");
    assert(Vars[u"r.StaticMeshLODDistanceScale"].Value == u"8" && Vars[u"r.SkeletalMeshLODBias"].Value == u"3");
    assert(Vars[u"r.Streaming.MaxEffectiveScreenSize"].Value == u"256" && Vars[u"r.Streaming.Boost"].Value == u"0.125");
    assert((Vars[u"r.SkeletalMeshLODBias"].Flags & SetByMask) == SetByScalability);
    Preset.Tick(1, Ops);
    assert(Ops.Sets == 11);
    // Raising either group in the lobby or a match disables just its own overrides.
    Low();
    Vars[u"sg.TextureQuality"].Value = u"2";
    Preset.Tick(1, Ops);
    assert(Ops.Sets == 13 && Vars[u"r.Streaming.MaxEffectiveScreenSize"].Value == u"0");
    Low();
    Vars[u"sg.TextureQuality"].Value = u"0";
    Vars[u"sg.ViewDistanceQuality"].Value = u"1";
    Preset.Tick(1, Ops);
    assert(Ops.Sets == 15 && Vars[u"r.StaticMeshLODDistanceScale"].Value == u"1");
    Vars.erase(u"sg.ViewDistanceQuality");
    Vars.erase(u"r.Streaming.MaxEffectiveScreenSize");
    Preset.Tick(1, Ops);
    assert(Ops.Sets == 15);

    for (const char* Input : {"", "sg.ViewDistanceQuality=0\nr.ViewDistanceScale=0.4",
                              "r.Streaming.MaxEffectiveScreenSize=256\nbad"})
    {
        FOnce Other;
        Other.Apply(Input, Ops);
        const auto Before = Ops.Finds;
        Other.Tick(2, Ops);
        assert(Ops.Finds == Before);
    }
}

static void TestLateGameWarmup()
{
    FOperations Ops;
    FOnce Preset;
    assert(Preset.Apply("r.ViewDistanceScale=0.4\nfoliage.DensityScale=0\ngrass.DensityScale=0\n"
        "r.LightFunctionQuality=0\nr.BloomQuality=0\nr.ScreenPercentage=50", Ops).Status == EStatus::Applied);
    auto& Vars = Ops.Variables;
    for (const auto* Group : {u"sg.ViewDistanceQuality", u"sg.FoliageQuality", u"sg.ShadowQuality", u"sg.PostProcessQuality"})
        Vars[Group] = {u"0", SetByGameSetting};
    for (const auto* Name : {u"r.ViewDistanceScale", u"foliage.DensityScale", u"grass.DensityScale", u"r.LightFunctionQuality"})
        Vars[Name] = {u"1", SetByScalability};
    Vars[u"r.BloomQuality"] = {u"4", SetByScalability};
    Vars[u"r.ScreenPercentage"] = {u"90", SetByGameSetting};
    assert(Preset.LateGameWarmup(Ops) == 5);
    assert(Vars[u"r.ViewDistanceScale"].Value == u"0.4" && Vars[u"r.ScreenPercentage"].Value == u"90");
    assert(Vars[u"grass.DensityScale"].Value == u"0" && Vars[u"r.BloomQuality"].Value == u"0");
    assert(Preset.LateGameWarmup(Ops) == 0);
    // Travel to the next match after a custom menu mix. No group or priority is forced.
    Vars[u"sg.FoliageQuality"].Value = u"2";
    Vars[u"grass.DensityScale"].Value = u"1";
    Vars[u"r.BloomQuality"] = {u"4", SetByGameSetting};
    Vars.erase(u"sg.ShadowQuality");
    Vars[u"r.LightFunctionQuality"].Value = u"1";
    Vars[u"r.ViewDistanceScale"].Value = u"1";
    assert(Preset.LateGameWarmup(Ops) == 1 && Vars[u"r.ViewDistanceScale"].Value == u"0.4");
    assert(Vars[u"grass.DensityScale"].Value == u"1" && Vars[u"r.BloomQuality"].Value == u"4");
    FOnce Standard;
    const auto Finds = Ops.Finds;
    assert(Standard.LateGameWarmup(Ops) == 0 && Ops.Finds == Finds);
}

int main()
{
    TestLateGameWarmup();
    TestPotatoTravel();
    FProfile Profile;
    assert(ParseProfile("r.ScreenPercentage=50\nsg.ShadowQuality=0\na.Budget.BudgetMs=1.0\n", Profile));
    assert(Profile.size() == 3 && Profile[0].Name == u"r.ScreenPercentage" && Profile[2].Value == u"1.0");
    assert(IsNumber("-.5") && IsNumber("-1") && IsNumber("0.4"));
    const char* Invalid[] = {"open=1", "r.X=1;quit", "r.X=", "r.X=abc", "r.X=1.2.3", "r.X=1-2", "r.X=5.",
        "r.X=-", "r.X=.", "r.X=+1", "r.X=1e4", "r.X=nan", "r.X=1\r", "r.X=1\n\nr.Y=2", "r..X=1",
        "r.=1", "_r.X=1", "r.X=1\nr.X=2", "r.X=1\nexit", "r.X=1\nr.Y=2=3", "r.X=12345678901234567"};
    for (const char* Input : Invalid)
    {
        Profile = {{u"previous", u"1"}};
        assert(!ParseProfile(Input, Profile) && Profile.empty());
        FOperations Operations;
        FOnce Once;
        assert(Once.Apply(Input, Operations).Status == EStatus::Invalid);
        assert(Operations.Finds == 0 && Operations.Sets == 0 && Once.HasAttempted());
        assert(Once.Apply("r.X=1", Operations).Status == EStatus::AlreadyAttempted);
    }
    assert(!ParseProfile("r." + std::string(95, 'x') + "=1", Profile));
    std::string Many;
    for (size_t Index = 0; Index < MaximumVariables; ++Index) Many += "r.X" + std::to_string(Index) + "=1\n";
    assert(ParseProfile(Many, Profile) && Profile.size() == MaximumVariables);
    assert(!ParseProfile(Many + "r.Extra=1", Profile) && Profile.empty());
    assert(!ParseProfile(std::string(MaximumEnvironmentLength + 1, 'x'), Profile));

    FOperations Operations;
    Operations.Variables[u"sg.ShadowQuality"] = {u"3", 0x05000080u};
    Operations.Variables[u"r.ScreenPercentage"] = {u"100", 0x02000004u};
    FOnce Once;
    const auto Result = Once.Apply("sg.ShadowQuality=0\nr.ScreenPercentage=50\nr.Missing=1", Operations);
    assert(Result.Status == EStatus::Applied && Result.Requested == 3 && Result.Applied == 2 && Result.Missing == 1);
    assert(Operations.Variables[u"sg.ShadowQuality"].Value == u"0");
    assert(Operations.Variables[u"sg.ShadowQuality"].Flags == (SetByScalability | 0xc0u));
    assert(Operations.Variables[u"r.ScreenPercentage"].Value == u"50");
    assert(Operations.Variables[u"r.ScreenPercentage"].Flags == (SetByScalability | 0x44u));
    assert(Operations.Released == 2);
    // Applying quality in the menu can immediately override the startup preset.
    Operations.Set(&Operations.Variables[u"sg.ShadowQuality"], u"3", SetByGameSetting);
    Operations.Set(&Operations.Variables[u"r.ScreenPercentage"], u"100", SetByGameSetting);
    const size_t SetsAfterMenu = Operations.Sets;
    assert(Once.Apply("sg.ShadowQuality=0\nr.ScreenPercentage=50", Operations).Status == EStatus::AlreadyAttempted);
    assert(Operations.Sets == SetsAfterMenu && Operations.Variables[u"sg.ShadowQuality"].Value == u"3");
    assert(Operations.Variables[u"r.ScreenPercentage"].Value == u"100");
    for (const char* Empty : {static_cast<const char*>(nullptr), ""})
    {
        FOnce Disabled;
        assert(Disabled.Apply(Empty, Operations).Status == EStatus::Disabled && Disabled.HasAttempted());
    }
    FOnce TooLong;
    const std::string Oversize(MaximumEnvironmentLength + 1, 'x');
    assert(TooLong.Apply(Oversize.c_str(), Operations).Status == EStatus::Invalid);
    std::puts("Mac performance preset tests passed");
}

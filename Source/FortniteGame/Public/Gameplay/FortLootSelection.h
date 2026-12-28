#pragma once

#include "Runtime/Core/Public/Math/RandomStream.h"
#include "Runtime/Core/Public/Math/Rotator.h"

#include <algorithm>
#include <cmath>
#include <unordered_map>
#include <vector>

// Loot table rows, with FName values as (ComparisonIndex << 32 | Number) keys.
struct FLootTierRow
{
    uint64 TierGroup = 0;
    float Weight = 0.0f;
    uint64 LootPackage = 0;
    float NumLootPackageDrops = 0.0f;
    std::vector<float> CategoryWeights;
    std::vector<int32> CategoryMinimums;
    std::vector<int32> CategoryMaximums;
};

struct FLootPackageRow
{
    uint64 PackageId = 0;
    float Weight = 0.0f;
    int32 Count = 0;
    int32 Category = 0;
    // A package rolled Count times instead of an item, or 0.
    uint64 PackageCall = 0;
    // The item definition's soft object path, or 0.
    uint64 Item = 0;
};

struct FLootDrop
{
    uint64 Item = 0;
    int32 Count = 0;
};

// The server's PickLootDrops over FortLootTierData and FortLootPackageData, which
// this client ships as an empty stub: pick one weighted tier row of the group, roll
// each package category's minimum (within the tier's drop count), spread the
// remaining drops by category weight up to each maximum, and follow package calls
// down to item rows.
class FLootTables
{
public:
    static constexpr int32 MaximumPackageDepth = 8;

    void Reset(std::vector<FLootTierRow> InTiers, std::vector<FLootPackageRow> InPackages)
    {
        Tiers = std::move(InTiers);
        Packages = std::move(InPackages);
        PackagesById.clear();
        for (size_t Index = 0; Index < Packages.size(); ++Index) PackagesById[Packages[Index].PackageId].push_back(Index);
    }

    bool IsEmpty() const { return Tiers.empty() || Packages.empty(); }

    size_t GetTierCount() const { return Tiers.size(); }

    size_t GetPackageCount() const { return Packages.size(); }

    bool HasTierGroup(uint64 TierGroup) const
    {
        return std::any_of(Tiers.begin(), Tiers.end(), [&](const FLootTierRow& Row) { return Row.TierGroup == TierGroup && Row.Weight > 0.0f; });
    }

    std::vector<FLootDrop> PickLootDrops(uint64 TierGroup, FRandomStream& Random) const
    {
        std::vector<FLootDrop> Drops;
        std::vector<const FLootTierRow*> Candidates;
        for (const auto& Row : Tiers)
            if (Row.TierGroup == TierGroup && Row.Weight > 0.0f) Candidates.push_back(&Row);
        const auto Picked = PickWeighted(Candidates, Random, [](const FLootTierRow* Row) { return Row->Weight; });
        const FLootTierRow* Tier = Picked ? *Picked : nullptr;
        if (!Tier ||!std::isfinite(Tier->NumLootPackageDrops) || Tier->NumLootPackageDrops <= 0.0f) return Drops;

        int32 DropCount = static_cast<int32>(std::floor(Tier->NumLootPackageDrops));
        if (Random.RandomChance(Tier->NumLootPackageDrops - static_cast<float>(DropCount))) ++DropCount;

        const size_t Categories = Tier->CategoryMinimums.size();
        if (Categories == 0 || Tier->CategoryWeights.size() != Categories || Tier->CategoryMaximums.size() != Categories)
        {
            for (int32 Roll = 0; Roll < DropCount; ++Roll) RollPackage(Tier->LootPackage, InvalidIndex, Random, Drops, 0);
            return Drops;
        }

        std::vector<int32> Rolls(Categories, 0);
        int32 Remaining = DropCount;
        for (size_t Category = 0; Category < Categories && Remaining > 0; ++Category)
        {
            Rolls[Category] = std::min(std::max(Tier->CategoryMinimums[Category], 0), Remaining);
            Remaining -= Rolls[Category];
        }
        for (; Remaining > 0; --Remaining)
        {
            std::vector<size_t> Open;
            for (size_t Category = 0; Category < Categories; ++Category)
            {
                const int32 Maximum = Tier->CategoryMaximums[Category];
                if (Tier->CategoryWeights[Category] > 0.0f && (Maximum < 0 || Rolls[Category] < Maximum)) Open.push_back(Category);
            }
            const size_t* Chosen = PickWeighted(Open, Random, [&](size_t Category) { return Tier->CategoryWeights[Category]; });
            if (!Chosen) break;
            ++Rolls[*Chosen];
        }
        for (size_t Category = 0; Category < Categories; ++Category)
            for (int32 Roll = 0; Roll < Rolls[Category]; ++Roll) RollPackage(Tier->LootPackage, static_cast<int32>(Category), Random, Drops, 0);
        return Drops;
    }

private:
    template<typename ElementType, typename WeightFunction>
    static auto PickWeighted(const std::vector<ElementType>& Elements, FRandomStream& Random, WeightFunction Weight) -> const ElementType*
    {
        float Total = 0.0f;
        for (const auto& Element : Elements)
        {
            const float Value = Weight(Element);
            if (std::isfinite(Value) && Value > 0.0f) Total += Value;
        }
        if (Total <= 0.0f) return nullptr;
        float Pick = Random.RandomFloat() * Total;
        const ElementType* Last = nullptr;
        for (const auto& Element : Elements)
        {
            const float Value = Weight(Element);
            if (!std::isfinite(Value) || Value <= 0.0f) continue;
            Last = &Element;
            if (Pick < Value) return &Element;
            Pick -= Value;
        }
        return Last;
    }

    void RollPackage(uint64 PackageId, int32 Category, FRandomStream& Random, std::vector<FLootDrop>& Drops, int32 Depth) const
    {
        const auto Found = PackagesById.find(PackageId);
        if (Depth > MaximumPackageDepth || Found == PackagesById.end()) return;
        std::vector<const FLootPackageRow*> Candidates;
        for (const size_t Index : Found->second)
            if (Category == InvalidIndex || Packages[Index].Category == Category) Candidates.push_back(&Packages[Index]);
        const FLootPackageRow* const* Chosen = PickWeighted(Candidates, Random, [](const FLootPackageRow* Row) { return Row->Weight; });
        if (!Chosen) return;
        const FLootPackageRow& Row = **Chosen;
        if (Row.PackageCall)
        {
            for (int32 Roll = 0; Roll < Row.Count; ++Roll) RollPackage(Row.PackageCall, InvalidIndex, Random, Drops, Depth + 1);
            return;
        }
        if (!Row.Item || Row.Count <= 0) return;
        const auto Existing = std::find_if(Drops.begin(), Drops.end(), [&](const FLootDrop& Drop) { return Drop.Item == Row.Item; });
        if (Existing != Drops.end()) Existing->Count += Row.Count;
        else Drops.push_back({Row.Item, Row.Count});
    }

    std::vector<FLootTierRow> Tiers;
    std::vector<FLootPackageRow> Packages;
    std::unordered_map<uint64, std::vector<size_t>> PackagesById;
};

// Unreal's FRotationMatrix applied to a vector: an actor-relative offset in world space.
inline FVector RotateVector(const FRotator& Rotation, const FVector& Vector)
{
    constexpr float DegreesToRadians = 3.14159265358979323846f / 180.0f;
    const float SP = std::sin(Rotation.Pitch * DegreesToRadians), CP = std::cos(Rotation.Pitch * DegreesToRadians);
    const float SY = std::sin(Rotation.Yaw * DegreesToRadians), CY = std::cos(Rotation.Yaw * DegreesToRadians);
    const float SR = std::sin(Rotation.Roll * DegreesToRadians), CR = std::cos(Rotation.Roll * DegreesToRadians);
    const FVector Forward(CP * CY, CP * SY, SP);
    const FVector Right(SR * SP * CY - CR * SY, SR * SP * SY + CR * CY, -SR * CP);
    const FVector Up(-(CR * SP * CY + SR * SY), CY * SR - CR * SP * SY, CR * CP);
    return Forward * Vector.X + Right * Vector.Y + Up * Vector.Z;
}

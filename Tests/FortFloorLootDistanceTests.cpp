// Dedicated test for the floor-loot proximity comparison.
// Compiled directly, without make:
//   clang++ -std=c++17 -I Source Tests/FortFloorLootDistanceTests.cpp -o /tmp/FortFloorLootDistanceTests
#include "Runtime/Core/Public/Math/Vector.h"

#include <cassert>
#include <cstdio>

int main()
{
    constexpr float RangeCm = 12000.0f;
    constexpr float RangeSquared = RangeCm * RangeCm;
    assert(RangeSquared == 144000000.0f);

    const FVector Spawn(1234.5f, -987.25f, 0.0f);
    const FVector Samples[] = {
        {0.0f, 0.0f, 0.0f},
        {Spawn.X + 11999.0f, Spawn.Y, 0.0f},
        {Spawn.X + 12001.0f, Spawn.Y, 0.0f},
        {Spawn.X, Spawn.Y + 11999.0f, 0.0f},
        {Spawn.X + 9000.0f, Spawn.Y + 9000.0f, 0.0f},
        {Spawn.X - 20000.0f, Spawn.Y + 1000.0f, 0.0f},
        {Spawn.X + 300.0f, Spawn.Y - 400.0f, 0.0f},
    };

    for (const FVector& Point : Samples)
    {
        const bool bBefore = FVector::Distance2D(Point, Spawn) < RangeCm;
        const float DX = Point.X - Spawn.X;
        const float DY = Point.Y - Spawn.Y;
        const bool bAfter = DX * DX + DY * DY < RangeSquared;
        assert(bBefore == bAfter);
    }

    std::printf("FortFloorLootDistanceTests passed (%zu samples)\n", sizeof(Samples) / sizeof(Samples[0]));
    return 0;
}

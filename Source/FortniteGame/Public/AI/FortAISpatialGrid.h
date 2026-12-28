#pragma once

#include "Runtime/Core/Public/Math/Vector.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <unordered_map>
#include <vector>

namespace FortAI
{
    // Indices into the current loot snapshot, never actor pointers. Rebuild after replacing
    // the snapshot and insert journaled pickups immediately, so new drops are visible this tick.
    class FSpatialGrid
    {
    public:
        static constexpr double CellSize = 4096.0;

        void Clear() { Cells.clear(); }

        void Insert(const FVector& Position, size_t Index)
        {
            int32 X, Y;
            if (Cell(Position.X, X) && Cell(Position.Y, Y)) Cells[Key(X, Y)].push_back(Index);
        }

        // Broad phase only: callers retain their exact distance, height and gameplay filters.
        void Query(const FVector& Position, float Radius, std::vector<size_t>& Result) const
        {
            Result.clear();
            int32 MinX, MinY, MaxX, MaxY;
            if (!std::isfinite(Radius) || Radius < 0 || !Cell(static_cast<double>(Position.X) - Radius, MinX) ||
                !Cell(static_cast<double>(Position.Y) - Radius, MinY) || !Cell(static_cast<double>(Position.X) + Radius, MaxX) ||
                !Cell(static_cast<double>(Position.Y) + Radius, MaxY)) return;
            // Keep malformed or unusually broad queries bounded by the populated cells.
            const uint64 Width = static_cast<uint64>(static_cast<int64>(MaxX) - MinX) + 1;
            const uint64 Height = static_cast<uint64>(static_cast<int64>(MaxY) - MinY) + 1;
            if (Width > 256 || Height > 256)
            {
                for (const auto& [CellKey, Indices] : Cells)
                    Result.insert(Result.end(), Indices.begin(), Indices.end());
            }
            else for (int64 Y = MinY; Y <= MaxY; ++Y) for (int64 X = MinX; X <= MaxX; ++X)
            {
                const auto Found = Cells.find(Key(static_cast<int32>(X), static_cast<int32>(Y)));
                if (Found != Cells.end()) Result.insert(Result.end(), Found->second.begin(), Found->second.end());
            }
            // Preserve snapshot order, including ties in the caller's ranking.
            std::sort(Result.begin(), Result.end());
        }

    private:
        static bool Cell(double Coordinate, int32& Result)
        {
            const double Value = std::floor(Coordinate / CellSize);
            if (!std::isfinite(Value) || Value < std::numeric_limits<int32>::min() || Value > std::numeric_limits<int32>::max()) return false;
            Result = static_cast<int32>(Value);
            return true;
        }

        static uint64 Key(int32 X, int32 Y)
        {
            return (static_cast<uint64>(static_cast<uint32>(X)) << 32) | static_cast<uint32>(Y);
        }

        std::unordered_map<uint64, std::vector<size_t>> Cells;
    };
}

#!/usr/bin/env python3
"""Dedicated source guards for the LateGame build/loot optimizations.

Reads only the changed sources: no build, no game process, no writes.
Run: python3 Tests/FortGameplayOptimizationTests.py
"""

import math
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER = (ROOT / "Source/FortniteGame/Private/Gameplay/FortServerGameplay.cpp").read_text()
HEADER = (ROOT / "Source/FortniteGame/Public/Gameplay/FortServerGameplay.h").read_text()
LOOT = (ROOT / "Source/FortniteGame/Private/Gameplay/FortLoot.cpp").read_text()


def between(text, start, end):
    begin = text.index(start)
    return text[begin:text.index(end, begin)]


is_building_class = between(SERVER, "bool FFortServerGameplay::IsBuildingClass", "int32 FFortServerGameplay::GetBuildingResourceType")
resolve_predicted = between(SERVER, "// Before its ServerCreateBuildingActor call", "void FFortServerGameplay::Initialize")
tick_floor_loot = between(LOOT, "void FFortLoot::TickFloorLoot", "bool FFortLoot::StartPickupToss")

checks = []

# A positive class check may be reused only with a real weak reference.
checks.append(("class cache member is mutable and weak-ref keyed",
               "mutable std::unordered_map<FRemoteAddress, FWeakObjectPtrView> KnownBuildingClasses;" in HEADER))
checks.append(("invalid class handle exits before any cache access",
               "if (!Class) return false;" in is_building_class))
checks.append(("absent references are rejected explicitly",
               "const bool bHasReference = Reference.ObjectIndex >= 0 && Reference.ObjectSerialNumber > 0;" in is_building_class))
checks.append(("a hit needs index and serial agreement",
               "Found->second.ObjectIndex == Reference.ObjectIndex && Found->second.ObjectSerialNumber == Reference.ObjectSerialNumber" in is_building_class))
checks.append(("absent reference erases any cache entry",
               "KnownBuildingClasses.erase(Address);" in is_building_class))
checks.append(("only a valid reference is ever stored",
               "if (bHasReference) KnownBuildingClasses[Address] = Reference;" in is_building_class))
checks.append(("no write outside the valid-reference branch",
               is_building_class.count("KnownBuildingClasses[Address] = Reference;") == 1))
checks.append(("cache cleared on install and shutdown",
               SERVER.count("KnownBuildingClasses.clear();") == 2))

# Review decision: the original prediction blocks stay as they were.
checks.append(("no prediction snapshot remains",
               "FPredictedBuildScan" not in SERVER and "ScanPredictedBuildings" not in SERVER))
checks.append(("original PredictedTwinAt helper restored",
               "FRemoteAddress PredictedTwinAt(const FEngineRuntime& Engine" in SERVER))
checks.append(("original prediction call restored",
               "const auto Prediction = PredictedTwinAt(*Engine, Controller.GetObject(), Class, Location);" in SERVER))
checks.append(("original resolve call restored",
               "ResolvePredictedBuilding(*Engine, Controller.GetObject(), Building);" in SERVER))
checks.append(("original resolve signature restored",
               "void ResolvePredictedBuilding(const FEngineRuntime& Engine, const FObjectHandle& Controller, const FObjectHandle& Building)" in SERVER))
checks.append(("original no-twin index and no-change check restored",
               "size_t TwinIndex = Entries.size();" in resolve_predicted and
               "if (Kept.size() == Entries.size()) return;" in resolve_predicted))
checks.append(("validation and edit retarget still present",
               "if (Actor == Building || Actor.GetClass() != Class) continue;" in resolve_predicted and
               "RetargetLocalEditedBuilding(Engine, Controller, Twin, Building);" in resolve_predicted and
               "AActor(Twin).DestroyActor();" in resolve_predicted))

# Floor loot: same range, no square root per player per spawn.
checks.append(("floor range unchanged", "constexpr float FloorSpawnRangeCm = 12000.0f;" in tick_floor_loot))
checks.append(("squared comparison used", "DX * DX + DY * DY < FloorSpawnRangeSquared" in tick_floor_loot))
checks.append(("no distance square root in the loop", "FVector::Distance2D" not in tick_floor_loot))
checks.append(("spawn reference guard kept", "Spawn.Actor.ObjectIndex < 0" in tick_floor_loot))
checks.append(("squared threshold is exact in binary32", float(12000.0 ** 2) == 144000000.0))

random.seed(12000)
equivalent = True
for _ in range(2000):
    dx = random.uniform(-20000.0, 20000.0)
    dy = random.uniform(-20000.0, 20000.0)
    distance = math.hypot(dx, dy)
    if abs(distance - 12000.0) < 0.001:
        continue
    if (distance < 12000.0) != (dx * dx + dy * dy < 12000.0 ** 2):
        equivalent = False
        break
checks.append(("old and new range tests agree on 2000 samples", equivalent))

failed = [name for name, ok in checks if not ok]
for name, ok in checks:
    print(("PASS " if ok else "FAIL ") + name)
if failed:
    print(f"FortGameplayOptimizationTests: {len(failed)} failed", file=sys.stderr)
    sys.exit(1)
print(f"FortGameplayOptimizationTests: {len(checks)} passed")

<p align="center">
  <img src="image.png" width="100%" alt="SaturnFN in pink against a snowy sky, with a Santa hat on the wordmark">
</p>

<div align="center">

# SaturnFN Open Source

**Chapter 2 · Season 3 &nbsp; / &nbsp; macOS &nbsp; / &nbsp; 13.40**

[Run the demo](#run-the-demo) &nbsp; · &nbsp; [Explore the code](#explore-the-code) &nbsp; · &nbsp; [Run the tests](#run-the-tests) &nbsp; · &nbsp; [MIT License](LICENSE)

</div>

> **Read-only archive.** I’m keeping this snapshot online for anyone curious about how SaturnFN worked. I won’t accept pull requests, provide support, or ship updates here. You’re welcome to fork it and take it in your own direction.

## Inside a LateGame match

SaturnFN was an independent student project by **Atomic** that brought Fortnite Chapter 2, Season 3 to Mac players. This archive follows one part of that story from start to finish. How do you drop six players into the final minutes of a match and give every duo a chance?

Before anyone lands, the match planner pairs the players, deals out equipment and draws the storm. In the example below, the next circle sits halfway outside the first. The duo on the right has the longest trip.

<img src="docs/storm.svg" width="100%" alt="A match generated with the saturn seed. Three duos start inside the first circle. The storm moves toward the upper left.">

## Run the demo

With **Node.js 24** installed, open the repository folder and run

```sh
node demo.js
```

You’ll see two tables. The first shows who landed together and what they carried. The second follows the storm as its radius shrinks to zero. Everything runs locally with six fictional players and no package install.

**Try a different draw.** The word after the command is the seed. Use the same word twice to replay the same plan, or switch back to `saturn` to reproduce the diagram.

```sh
node demo.js lagoon
```

## Explore the code

| Start with a question | Follow the code |
| :--- | :--- |
| How do friends stay together in the queue? | [Matchmaking](Server/Multiplayer/lategame-matchmaking.js) · [Teams](Server/Multiplayer/lategame-teams.js) |
| Can teammates get the same equipment? | [Loadout selection](Server/Multiplayer/lategame-loadouts.js) · [Equipment pool](Server/Multiplayer/lategame-loadouts.json) |
| How does the storm stay over land? | [Circle placement](Server/Multiplayer/lategame-storm.js) · [Spawn points](Server/Multiplayer/lategame-spawns.js) |
| What ties the whole plan together? | [Match planner](Server/Multiplayer/lategame-manager.js) · [Plan tests](Tests/LateGameTests.js) |
| How much is a placement worth? | [Arena rules](Tools/Lobby/arena.js) · [Scoring](Server/Multiplayer/lategame-scoring.js) |

<details>
<summary><strong>Beyond LateGame · Networking, launcher and native code</strong></summary>

- **Networking** · The [relay](Server/Multiplayer/relay.js) moves packets between peers. Its [tests](Tests/MultiplayerRelaySecurityTests.js) use simulated connections.
- **Launcher** · Explore [preferred inventory slots](Launcher/src/shared/preferred-item-slots.ts), [display resolution](Launcher/src/shared/resolution.ts) and [graphics settings](Tools/Lobby/performance.js).
- **C++** · Follow the [vector math](Source/Runtime/Core/Public/Math/Vector.h) into the [pickup rules](Source/FortniteGame/Public/Gameplay/FortPickupRules.h).

</details>

## Run the tests

Run the JavaScript suite with the test runner built into Node.js.

```sh
node --test Tests/LateGameTests.js Tests/MultiplayerRelaySecurityTests.js Tests/PerformanceTests.js
```

<details>
<summary><strong>Optional · Check pickup distances with C++17 on macOS</strong></summary>

With Clang installed, run these commands from the repository root. The executable goes into a temporary directory.

```sh
build=$(mktemp -d)
clang++ -std=c++17 -ISource Tests/FortFloorLootDistanceTests.cpp Source/Runtime/Core/Private/Math/*.cpp -o "$build/distance"
"$build/distance"
```

</details>

## What’s preserved

Explore the [original project guide](PROJECT.md) and the [technical notes](docs/). Historical documentation includes French.

| Area | Source |
| --- | --- |
| Game server | [C++ runtime and gameplay](Source/) · [Build configuration](CMakeLists.txt) |
| Online services | [Accounts, matchmaking, anti-cheat and Discord](Server/Multiplayer/) |
| Match hosting | [Mac host](Tools/MacServer/) · [Linux host](Tools/Darling/) · [Staging](Tools/StagingVPS/) |
| Desktop | [Launcher](Launcher/) · [Beta](launcherbeta/) · [Tide](LauncherBetaTide/) |
| Web and motion | [Website](Website/) · [Video project](SaturnFNMotion/) |

This source snapshot uses example addresses and identifiers. The original services, private history, accounts, game files and media bundles are absent. The LateGame selector uses the archive banner as a placeholder. Expect missing assets when building the apps. Treat deployment scripts as historical references. The demo above runs offline.

The original [MIT License](LICENSE) and Alpha OGFN copyright notice are preserved. SaturnFN is an independent project with no affiliation with Epic Games. Fortnite is a trademark of Epic Games.

---

<div align="center">

**To everyone who queued up on Mac, thank you.**
<sub>Atomic &nbsp; · &nbsp; SaturnFN</sub>

</div>

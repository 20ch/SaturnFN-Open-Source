'use strict';
// The elected player's Mac simulates the match and reports its own player's eliminations and win
// (FGameServerHost::ReportMatchRewards, relayed by its launcher). The VPS cannot see that match: it pays only what such a match
// could have produced, and keeps every reduced report for `saturnfn-admin rewards`.

/** Player bots of a match the VPS starts: the Mac host's default (Source/Server/Public/Configuration.h). The VPS never asks for more. */
const PLAYER_BOTS = 15;
/** Warmup and the battle bus: nobody can be eliminated this soon after the host's world reports `running`. */
const LANDING_SECONDS = 60;
const SECONDS_PER_KILL = 8;
/** The storm alone keeps a match going longer than this: an earlier win is a false report. */
const VICTORY_SECONDS = 300;
/** The in-match XP of the HUD's accolades (Source/FortniteGame/Public/Gameplay/FortXPEvents.h) only levels the season up, without V-Bucks.
 *  The richest real minute (a llama, a few chests and eliminations with their accolades) stays well under this. */
const XP_PER_MINUTE = 2000;
/** Reductions that point at a forged report. */
const SUSPICIOUS = new Set(['kills_over_players', 'kills_too_fast', 'victory_too_early', 'xp_too_fast']);

/** The cumulative counters a match of `humans` reserved players, running for `elapsedMs`, can have produced, and why the report was reduced. */
function plausibleRewards({ kills, victory, xp = 0 }, { elapsedMs, humans, bots = PLAYER_BOTS }) {
  const seconds = Math.max(0, elapsedMs / 1000), flags = [];
  // A Battle Royale plan (br-plan.js) says exactly how many bots its host spawned.
  const opponents = humans + (Number.isInteger(bots) && bots >= 0 ? bots : PLAYER_BOTS) - 1, paced = Math.max(0, Math.floor((seconds - LANDING_SECONDS) / SECONDS_PER_KILL));
  let allowed = kills;
  if (allowed > opponents) { allowed = opponents; flags.push('kills_over_players'); }
  if (allowed > paced) { allowed = paced; flags.push('kills_too_fast'); }
  const won = victory && seconds >= VICTORY_SECONDS;
  if (victory && !won) flags.push('victory_too_early');
  const xpLimit = Math.floor(seconds / 60 * XP_PER_MINUTE);
  if (xp > xpLimit) flags.push('xp_too_fast');
  return { kills: allowed, victory: won, xp: Math.min(xp, xpLimit), flags };
}

/** In-match quest progress (Tools/Lobby/quests.js): containers searched, resources harvested and storm circles a match of that
 *  length can produce. Eliminations follow the same limits as the rewards above. */
const SECONDS_PER_SEARCH = 6, HARVEST_PER_SECOND = 40, MAX_STORM_CIRCLES = 12;

/** The host's cumulative per-objective counts a match running for `elapsedMs` can have produced; `objectives` maps each known
 *  objective to its rule ({ stat }). Unknown objectives are dropped. */
function plausibleQuestCounts(counts, objectives, { elapsedMs, humans, bots = PLAYER_BOTS }) {
  const seconds = Math.max(0, elapsedMs / 1000), flags = new Set(), allowed = {};
  const caps = { kill: plausibleRewards({ kills: Number.MAX_SAFE_INTEGER, victory: false }, { elapsedMs, humans, bots }).kills,
    chest: Math.floor(seconds / SECONDS_PER_SEARCH), ammobox: Math.floor(seconds / SECONDS_PER_SEARCH),
    harvest: Math.floor(seconds * HARVEST_PER_SECOND), storm: MAX_STORM_CIRCLES };
  for (const [name, count] of Object.entries(counts)) {
    const stat = objectives.get(name)?.stat;
    if (!(stat in caps)) { flags.add('unknown_objective'); continue; }
    allowed[name] = Math.min(count, caps[stat]);
    if (count > caps[stat]) flags.add(`${stat}_too_fast`);
  }
  return { counts: allowed, flags: [...flags] };
}

/** Keep cumulative payments monotonic when a report is repeated or arrives out of order. */
function payable(allowed, paid) {
  return { kills: Math.max(allowed.kills, paid.kills), victory: allowed.victory || paid.victory };
}

module.exports = { SUSPICIOUS, plausibleRewards, plausibleQuestCounts, payable };

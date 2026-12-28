'use strict';
// The chance of a Solo, Duo or Squads match, drawn on the VPS instead of the host's Mac: the seed of every random choice the host
// still makes (loot rolls, bot skills, landings, aim), how many player bots join, the storm's centres and the bus's line.
// Tools/Match/native-config.js writes it for the host (br-plan.txt); Source/FortniteGame/Public/Gameplay/FortBattleRoyalePlan.h reads it.
// The host clamps each centre into the circle the game really draws and keeps the bus's native altitude, speed and length, so a plan
// can never break the match; the same plan always gives the same result, which lets an admin replay a disputed match.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { planHash, seededRandom } = require('./lategame-manager');
// The island's land points, shared with LateGame's storm (installed next to this file by deploy/install.sh).
const lateGameSettings = JSON.parse(fs.readFileSync(path.join(__dirname, 'lategame-settings.json'), 'utf8'));

const BR_MODES = ['solo', 'duo', 'squad'];
const isBattleRoyale = mode => BR_MODES.includes(mode);
/** Default player bots for Duo and Squads: the Mac host's former default (Source/Server/Public/Configuration.h PlayerBotCount). */
const PLAYER_BOTS = 15;
const MAX_PLAYERS = 100;
/** The radius each storm phase closes to, in uu, for walking the centres. The 13.40 game mode has 10 SafeZoneLocations and its first
 *  circle closes to 80000 uu (seen 2026-11-14); later radii are estimated by halving. The host clamps every centre into the circle the
 *  game really draws, so an estimate only makes a centre slide toward the previous one, never leave it. */
const RADII = [80000, 40000, 20000, 10000, 5000, 2500, 1250, 625, 300, 0];
/** The first circle's centre stays this close to the island's middle, like the game's own draw. */
const FIRST_CENTER_SPREAD = 20000;
/** How far the bus line may pass from the drop zone's centre, as a share of its smaller half-size (the host's former draw). */
const BUS_OFFSET = 0.25;

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** A point of the disc around `center` that sits over land, else the one closest to land among those tried. */
function landPointInDisc(center, reach, { landPoints, landToleranceUu }, random) {
  let best = null, bestGap = Infinity;
  for (let attempt = 0; attempt < 32; attempt++) {
    const angle = random() * Math.PI * 2, along = Math.sqrt(random()) * reach;
    const point = { x: center.x + Math.cos(angle) * along, y: center.y + Math.sin(angle) * along };
    const gap = Math.min(...landPoints.map(land => distance(point, land)));
    if (gap <= landToleranceUu) return point;
    if (gap < bestGap) { bestGap = gap; best = point; }
  }
  return best;
}

/** Each phase's centre, first to last: every circle fits inside the one before it, as the game's own storm does. */
function buildCenters(random, storm = lateGameSettings.storm) {
  const middle = storm.landPoints.reduce((sum, land) => ({ x: sum.x + land.x / storm.landPoints.length, y: sum.y + land.y / storm.landPoints.length }), { x: 0, y: 0 });
  let center = landPointInDisc(middle, FIRST_CENTER_SPREAD, storm, random);
  const centers = [{ phase: 1, x: Math.round(center.x), y: Math.round(center.y) }];
  for (let index = 1; index < RADII.length; index++) {
    center = landPointInDisc(center, Math.max(0, RADII[index - 1] - RADII[index]), storm, random);
    centers.push({ phase: index + 1, x: Math.round(center.x), y: Math.round(center.y) });
  }
  return centers;
}

/** One match's plan. `humans`: reserved players. The seed is kept with the plan, so the same seed draws the same match. */
function buildBattleRoyalePlan({ mode, matchId, humans, seed = crypto.randomBytes(8).toString('hex'), bots = mode === 'solo' ? 50 : PLAYER_BOTS }) {
  if (!isBattleRoyale(mode) || !Number.isInteger(humans) || humans < 1 || humans > 16 || !/^[a-f0-9]{16}$/.test(seed) ||
      !Number.isInteger(bots) || bots < 0 || bots > 99) throw new Error('Partie Battle Royale invalide.');
  const random = seededRandom(`${matchId}:${seed}`);
  const centers = buildCenters(random);
  const bus = { heading: Math.round(random() * 3600) % 3600 / 10, offset: Math.round((random() * 2 - 1) * BUS_OFFSET * 1000) / 1000 };
  return { schema: 1, mode, seed, bots: Math.min(bots, MAX_PLAYERS - humans), storm: { centers }, bus };
}

/** The plan's shape, as the host's adapter and the native reader accept it. */
function planProblems(plan) {
  const problems = [];
  if (plan?.schema !== 1 || !isBattleRoyale(plan.mode)) problems.push('Mode invalide.');
  if (!/^[a-f0-9]{16}$/.test(plan?.seed ?? '')) problems.push('Graine invalide.');
  if (!Number.isInteger(plan?.bots) || plan.bots < 0 || plan.bots > 99) problems.push('Nombre de bots invalide.');
  const centers = plan?.storm?.centers;
  if (!Array.isArray(centers) || centers.length < 1 || centers.length > 32 ||
      centers.some((center, index) => center?.phase !== index + 1 || !Number.isInteger(center.x) || !Number.isInteger(center.y) ||
        Math.abs(center.x) > 1e6 || Math.abs(center.y) > 1e6)) problems.push('Centres de tempête invalides.');
  if (!Number.isFinite(plan?.bus?.heading) || plan.bus.heading < 0 || plan.bus.heading >= 360 ||
      !Number.isFinite(plan.bus.offset) || Math.abs(plan.bus.offset) > 0.5) problems.push('Trajet du bus invalide.');
  return problems;
}

module.exports = { BR_MODES, PLAYER_BOTS, RADII, isBattleRoyale, buildBattleRoyalePlan, buildCenters, planProblems, planHash };

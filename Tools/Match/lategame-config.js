'use strict';
// LateGame Arena's part of the native host's configuration: the VPS's plan, checked then written as the host's plan file
// (FortLateGame::ReadPlan), and the host's LateGame table, checked before the server gets it. Only SaturnFN's Linux match servers
// host LateGame (Tools/Darling/install-match-server.sh copies this file). The engine players install leaves it out
// (Launcher/scripts/engine-layout.mjs), with the native LateGame host (Makefile.mac player): native-config.js loads it on demand.
const { checks: { object, hash, finite, identifier, assetPath, accountId, invalid } } = require('./native-config');

/** The plan's shape, as the VPS sends it: the host's whole plan, or a guest's own inventory. Numbers only reach the native file after this. */
function validateLateGame(config) {
  const plan = config.lategame;
  if (!object(plan) || plan.schema !== 1 || !hash(config.planHash) || !['solo', 'duo'].includes(plan.format) || plan.teamSize !== (plan.format === 'duo' ? 2 : 1)) invalid();
  if (plan.me !== undefined) {
    if (!object(plan.me) || plan.planHash !== config.planHash || !Array.isArray(plan.me.items) || plan.me.items.length < 1 || plan.me.items.length > 5 ||
        !plan.me.items.every(item => object(item) && identifier(item.id) && Number.isInteger(item.count) && item.count >= 1 && item.count <= 999)) invalid();
    return;
  }
  if (!Array.isArray(plan.players) || plan.players.length < 2 || plan.players.length > 100 || !object(plan.drop) || !object(plan.siphon) || !object(plan.surge) ||
      !object(plan.storm) || !Array.isArray(plan.storm.circles) || plan.storm.circles.length < 2 || !Array.isArray(plan.surge.rules)) invalid();
  if (!finite(plan.drop.heightCm) || !finite(plan.storm.graceSeconds) || !finite(plan.siphon.amount) || !finite(plan.surge.intervalSeconds) || !finite(plan.surge.damage)) invalid();
  for (const circle of plan.storm.circles)
    if (!object(circle) || !['phase', 'radius', 'x', 'y', 'holdSeconds', 'shrinkSeconds', 'damage'].every(key => finite(circle[key]))) invalid();
  for (const rule of plan.surge.rules) if (!object(rule) || !finite(rule.fromPhase) || !finite(rule.maxAlivePercent)) invalid();
  const seats = new Set();
  for (const player of plan.players) {
    if (!object(player) || !accountId(player.accountId) || seats.has(player.accountId) || !Number.isInteger(player.team) || player.team < 0 || !object(player.spawn) ||
        !finite(player.spawn.x) || !finite(player.spawn.y) || !identifier(player.loadout) || !object(player.resources) || !Array.isArray(player.items) || !Array.isArray(player.ammo)) invalid();
    if (player.seasonLevel !== undefined && (plan.format !== 'duo' || !Number.isInteger(player.seasonLevel) ||
        player.seasonLevel < 1 || player.seasonLevel > 200)) invalid();
    seats.add(player.accountId);
    for (const name of ['wood', 'stone', 'metal']) if (!Number.isInteger(player.resources[name])) invalid();
    for (const item of [...player.items, ...player.ammo]) if (!object(item) || !assetPath(item.path) || !Number.isInteger(item.count)) invalid();
  }
}

/** The native plan file (FortLateGame::ReadPlan): one directive per line, nothing the host would have to interpret. */
function lateGameLines(config, { minHumans = 2 } = {}) {
  const plan = config.lategame;
  const head = ['lategame 1', `hash ${config.planHash}`, `format ${plan.format}`, `teamsize ${plan.teamSize}`];
  if (plan.me) return [...head, `guest ${plan.me.accountId ?? '0'.repeat(32)}`, ...plan.me.items.map(item => `guestitem ${item.count} ${item.id}`)];
  return [...head, `minhumans ${minHumans}`, `height ${plan.drop.heightCm}`, `grace ${plan.storm.graceSeconds}`, `siphon ${plan.siphon.amount}`,
    `surge ${plan.surge.intervalSeconds} ${plan.surge.damage}`, ...plan.surge.rules.map(rule => `surgerule ${rule.fromPhase} ${rule.maxAlivePercent}`),
    ...plan.storm.circles.map(circle => `circle ${circle.phase} ${circle.radius} ${circle.x} ${circle.y} ${circle.holdSeconds} ${circle.shrinkSeconds} ${circle.damage}`),
    ...plan.players.flatMap(player => [
      `player ${player.accountId} ${player.team} ${player.spawn.x} ${player.spawn.y} ${player.loadout} ${player.resources.wood} ${player.resources.stone} ${player.resources.metal}`,
      ...(player.seasonLevel === undefined ? [] : [`level ${player.accountId} ${player.seasonLevel}`]),
      ...player.items.map(item => `item ${player.accountId} ${item.count} ${item.path}`),
      ...player.ammo.map(item => `ammo ${player.accountId} ${item.count} ${item.path}`)])];
}

/** A LateGame table (FortLateGame::ScoreboardJson), in the shape the server takes; null for anything else. The server decides what it is worth. */
function lateGameEvent(value) {
  if (!/^[a-f0-9]{64}$/.test(value?.planHash ?? '') || typeof value.final !== 'boolean' || !['unknown', 'ok', 'mismatch'].includes(value.inventory) ||
      !Array.isArray(value.players) || value.players.length < 1 || value.players.length > 100) return null;
  const players = [];
  for (const player of value.players) {
    if (!/^[a-f0-9]{32}$/.test(player?.account ?? '') || !Number.isInteger(player.kills) || !Number.isInteger(player.place) ||
        player.kills < 0 || player.kills > 100 || player.place < 0 || player.place > 100) return null;
    players.push({ account: player.account, kills: player.kills, place: player.place });
  }
  return { state: 'lategame', planHash: value.planHash, final: value.final, inventory: value.inventory, players };
}

module.exports = { validateLateGame, lateGameLines, lateGameEvent };

'use strict';
// LateGameManager: the plan of one match, in plain data. Everything random is drawn here, on the VPS, from a seed it keeps with the
// match. The elected host only applies the plan; each guest gets its own inventory and the plan's fingerprint to compare with.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig, assignLoadouts, drawLoadout, inventoryOf } = require('./lategame-loadouts');
const { formTeams } = require('./lategame-teams');
const { buildStorm, stormProblems } = require('./lategame-storm');
const { buildSpawns, addSpawn } = require('./lategame-spawns');
const { formatOf, capacity, isLateGameMode } = require('./lategame-matchmaking');

/** Mulberry32 over a hash of the seed: the same seed draws the same match, which lets an admin replay a disputed one. */
function seededRandom(seed) {
  let state = crypto.createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function settingsProblems(settings) {
  const problems = stormProblems(settings?.storm);
  if (!Number.isInteger(settings?.hardMaxPlayers) || settings.hardMaxPlayers < 2 || settings.hardMaxPlayers > 100) problems.push('Plafond de joueurs invalide.');
  // How the queue waits for Linux match servers (matchmaking.js LATEGAME_QUEUE_DEFAULTS): each value may be left out, never set to nonsense.
  const queue = settings?.queue ?? {}, within = (value, min, max) => value === undefined || (Number.isFinite(value) && value >= min && value <= max);
  if (typeof queue !== 'object' || Array.isArray(queue) || !within(queue.onlineShare, 0, 1) || !within(queue.maxWaitSeconds, 0, 3600) ||
      !within(queue.expectedMatchSeconds, 30, 7200) || !within(queue.serverStartSeconds, 0, 600) || !within(queue.serverRestartSeconds, 0, 1800) ||
      !within(queue.maxQueueMinutes, 1, 240) || !within(queue.joinWaitSeconds, 0, 300) || !within(queue.joinWaitMaxSeconds, 0, 3600) ||
      !within(queue.opponentWaitSeconds, 30, 3600))
    problems.push('Réglages de file LateGame invalides.');
  for (const [format, teamSize] of [['solo', 1], ['duo', 2]]) {
    const rules = settings?.formats?.[format];
    if (rules?.teamSize !== teamSize || !Number.isInteger(rules.minTeams) || rules.minTeams < 2 ||
        !Number.isInteger(rules.maxPlayers) || rules.maxPlayers < rules.minTeams || rules.maxPlayers > (settings.hardMaxPlayers ?? 0))
      problems.push(`Réglages invalides pour ${format}.`);
  }
  if (!(settings?.drop?.heightCm > 0) || !(settings.drop.spawnRadiusFactor > 0) || settings.drop.spawnRadiusFactor > 1 || !(settings.drop.teamSpreadCm >= 0)) problems.push('Largage invalide.');
  if (!(settings?.siphon?.amount >= 0)) problems.push('Siphon invalide.');
  if (!(settings?.surge?.intervalSeconds > 0) || !(settings.surge.damage > 0) || !Array.isArray(settings.surge.rules)) problems.push('Storm Surge invalide.');
  if (!(settings?.scoring?.minMatchSeconds >= 0)) problems.push('Résultats invalides.');
  // The anti-cheat's own knobs (lategame-scoring.js SCORING_DEFAULTS): each may be left out, never set to nonsense.
  const scoring = settings?.scoring ?? {}, sanction = scoring.hostSanction ?? {};
  const positive = (value, minimum) => value === undefined || (Number.isFinite(value) && value >= minimum);
  if (!positive(scoring.minForfeitSeconds, 0) || !positive(scoring.minFirstKillSeconds, 0) ||
      (scoring.sharedNetwork !== undefined && !['flag', 'void'].includes(scoring.sharedNetwork)) ||
      !positive(sanction.days, 1) || !positive(sanction.accusers, 2) || !positive(sanction.impossibleTables, 1))
    problems.push('Règles anti-triche des résultats invalides.');
  return problems;
}

/** Canonical JSON, the bytes the host and every guest agree on. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
const planHash = plan => crypto.createHash('sha256').update(canonical(plan)).digest('hex');

/** A complete match. `players`: { accountId, partyKey } of its members. */
function buildPlan({ matchId, mode, players, config, settings, seed = crypto.randomBytes(16).toString('hex') }) {
  const format = formatOf(mode), rules = settings.formats[format];
  if (!format || players.length > capacity(format, settings)) throw new Error('Partie LateGame invalide.');
  const random = seededRandom(`${matchId}:${seed}`);
  const teams = formTeams(players, rules);
  if (teams.length < rules.minTeams) throw new Error('Il faut au moins deux équipes pour LateGame.');
  const assignment = assignLoadouts(teams, config, random);
  const storm = buildStorm(settings, random);
  const spawns = buildSpawns(teams, storm.circles[0], settings, random);
  return { schema: 1, matchId, mode, format, teamSize: rules.teamSize, minTeams: rules.minTeams, seed, drop: settings.drop, siphon: settings.siphon, surge: settings.surge, storm,
    players: teams.flatMap((team, index) => team.map(accountId => ({ accountId, team: index, spawn: spawns[accountId],
      ...inventoryOf(assignment.get(accountId), config) }))) };
}

/** The plan with one more player, for a match still in its warmup: nobody else's team, inventory or spawn moves, nor the storm.
 *  `mates`: the accounts of its party already in this match. A duo player without any fills the smallest team with room, unless
 *  its party is still coming (`partySize` over 1), which then needs a team of its own. */
function joinPlan(plan, { accountId, mates = [], partySize = 1 }, { config, settings }) {
  if (plan.players.some(player => player.accountId === accountId) || plan.players.length >= capacity(plan.format, settings)) throw new Error('Partie LateGame complète.');
  const random = seededRandom(`${plan.matchId}:${plan.seed}:${accountId}`), teams = new Map();
  for (const player of plan.players) teams.set(player.team, [...(teams.get(player.team) ?? []), player]);
  const open = [...teams.entries()].filter(([, members]) => members.length < plan.teamSize).sort((a, b) => a[1].length - b[1].length);
  const own = open.find(([, members]) => members.some(player => mates.includes(player.accountId)));
  let [team, members] = own ?? (partySize > 1 ? undefined : open[0]) ?? [null, []];
  if (team === null) for (team = 0; teams.has(team); ) ++team;
  const loadout = drawLoadout(members.map(player => player.loadout), plan.players.map(player => player.loadout), plan.teamSize, config, random);
  const spawn = addSpawn(members.map(player => player.spawn), plan.players.map(player => player.spawn), plan.storm.circles[0], plan, random);
  return { ...plan, players: [...plan.players, { accountId, team, spawn, ...inventoryOf(loadout, config) }] };
}

/** The plan without a player who left before the drop. */
const leavePlan = (plan, accountId) => ({ ...plan, players: plan.players.filter(player => player.accountId !== accountId) });

/** What a guest receives: its own inventory and the fingerprint, not the others' inventories nor the storm to come. */
function guestView(plan, accountId) {
  const me = plan.players.find(player => player.accountId === accountId);
  if (!me) throw new Error('Ce compte ne fait pas partie de cette partie.');
  return { schema: plan.schema, matchId: plan.matchId, format: plan.format, teamSize: plan.teamSize, planHash: planHash(plan), me: { accountId, team: me.team, loadout: me.loadout,
    resources: me.resources, items: me.items.map(({ id, count }) => ({ id, count })) } };
}

/** The mode's configuration. A broken file only disables LateGame: the other modes never read any of this. */
function createLateGame({ log = console.log, settings, loadouts, catalog } = {}) {
  try {
    const readSettings = settings ?? JSON.parse(fs.readFileSync(path.join(__dirname, 'lategame-settings.json'), 'utf8'));
    const problems = settingsProblems(readSettings);
    if (problems.length) throw new Error(`Réglages LateGame invalides : ${problems.join(' ')}`);
    const config = loadConfig({ ...(loadouts ? { loadouts } : {}), ...(catalog ? { catalog } : {}) });
    return { enabled: true, error: null, settings: readSettings, config,
      plan: (mode, matchId, players, seed) => buildPlan({ matchId, mode, players, config, settings: readSettings, seed }),
      join: (plan, player) => joinPlan(plan, player, { config, settings: readSettings }) };
  } catch (error) {
    log(`LateGame désactivé : ${error.message}`);
    return { enabled: false, error: error.message, settings: null, config: null, plan: () => { throw new Error('LateGame désactivé.'); } };
  }
}

module.exports = { createLateGame, buildPlan, joinPlan, leavePlan, planHash, guestView, seededRandom, settingsProblems, isLateGameMode, formatOf };

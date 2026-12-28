'use strict';
// LateGameScoringManager: the points of a finished match. The elected host simulates it, so its word alone is never enough:
// each participant's launcher reports what its own game saw, and points are paid only for what those reports confirm.
//
// What the VPS can check, since it never sees the match itself:
// - the host's table against every guest's own view (replicated kill scores and places);
// - every elimination against its victim: a kill only pays when the eliminated player's own game received its place;
// - who left the match and when (the relay and the launcher tell the VPS), so a departure never counts as a kill;
// - a host that quits mid-match: what was played until then is still settled from its last table, nothing more;
// - forfeit wins, players on one network, kills before anyone landed.
const { rules: arena } = require('./arena');

const ACCOUNT = /^[a-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;
const INVENTORY = new Set(['unknown', 'ok', 'mismatch']);
/** lategame-settings.json `scoring`, for what an older file leaves out. */
const SCORING_DEFAULTS = Object.freeze({ minMatchSeconds: 30, minForfeitSeconds: 90,
  minFirstKillSeconds: 5, sharedNetwork: 'flag', hostSanction: Object.freeze({ days: 7, accusers: 2, impossibleTables: 3 }) });
const scoringOf = settings => ({ ...SCORING_DEFAULTS, ...settings?.scoring, hostSanction: { ...SCORING_DEFAULTS.hostSanction, ...settings?.scoring?.hostSanction } });

/** The Arena's own scale: placement tiers (only with more entrants than the tier) and points per elimination. */
function scoreResult({ placement, eliminations, entrants }) {
  const placementPoints = arena.PLACEMENTS.filter(tier => entrants > tier.placement && placement <= tier.placement)
    .reduce((sum, tier) => sum + tier.points, 0);
  const eliminationPoints = eliminations * arena.ELIMINATION_POINTS;
  return { placementPoints, eliminationPoints, earned: placementPoints + eliminationPoints };
}

/** A participant's report, field by field. Reporter identity comes from its signed-in launcher, never from this body. */
function parseReport(body) {
  const { planHash, final, inventory = 'unknown', players } = body ?? {};
  if (typeof planHash !== 'string' || !HASH.test(planHash) || typeof final !== 'boolean' || !INVENTORY.has(inventory) ||
      !Array.isArray(players) || players.length < 1 || players.length > 100) throw new Error('Rapport LateGame invalide.');
  const seen = new Set();
  return { planHash, final, inventory, players: players.map(player => {
    if (typeof player?.account !== 'string' || !ACCOUNT.test(player.account) || seen.has(player.account) ||
        !Number.isInteger(player.kills) || player.kills < 0 || player.kills > 100 ||
        !Number.isInteger(player.place) || player.place < 0 || player.place > 100) throw new Error('Joueur de rapport LateGame invalide.');
    seen.add(player.account);
    return { account: player.account, kills: player.kills, place: player.place };
  }) };
}

const verdict = (status, reason, extra = {}) => ({ status, reason, results: [], flags: [], ...extra });
const teamsOf = roster => [...new Set(roster.map(player => player.team))];

/** The host's final table, when it is one this roster can have produced: account → { kills, place }; null otherwise. */
function finalTable(report, roster) {
  const rows = new Map(report.players.map(row => [row.account, row]));
  if (rows.size !== roster.length || roster.some(player => !rows.has(player.accountId))) return null;
  const teams = teamsOf(roster), places = new Map();
  let kills = 0;
  for (const player of roster) {
    const row = rows.get(player.accountId);
    if (row.place < 1 || row.place > teams.length) return null;
    if (places.has(player.team) && places.get(player.team) !== row.place) return null;
    places.set(player.team, row.place);
    kills += row.kills;
  }
  if (kills > roster.length - 1 || new Set(places.values()).size !== teams.length || ![...places.values()].includes(1)) return null;
  return new Map(roster.map(player => [player.accountId, { kills: rows.get(player.accountId).kills, place: places.get(player.team) }]));
}

/** The table of a match its host left before the end, from the host's last table. Teams it had placed keep their place; the
 *  others were still in. Those that had left already end behind, earliest exit last; the host's team leaves with the host;
 *  whoever was still there shares the best place left, counted at its worst. `leftAt`: team → ms after the start, or Infinity. */
function partialTable(report, roster, leftAt) {
  const rows = new Map(report.players.map(row => [row.account, row]));
  if (rows.size !== roster.length || roster.some(player => !rows.has(player.accountId))) return null;
  const teams = teamsOf(roster), places = new Map();
  let kills = 0;
  for (const player of roster) {
    const row = rows.get(player.accountId);
    kills += row.kills;
    if (row.place === 0) continue;
    if (row.place < 2 || row.place > teams.length || (places.has(player.team) && places.get(player.team) !== row.place)) return null;
    places.set(player.team, row.place);
  }
  const open = teams.filter(team => !places.has(team));
  if (kills > roster.length - 1 || new Set(places.values()).size !== places.size || [...places.values()].some(place => place <= open.length)) return null;
  const stayed = open.filter(team => leftAt(team) === Infinity), gone = open.filter(team => leftAt(team) !== Infinity);
  let place = open.length;
  for (const team of gone.sort((a, b) => leftAt(a) - leftAt(b))) places.set(team, place--);
  for (const team of stayed) places.set(team, stayed.length);
  return new Map(roster.map(player => [player.accountId, { kills: rows.get(player.accountId).kills, place: places.get(player.team) }]));
}

/** A witness's view contradicts the table when a final report differs, or an earlier one saw more kills or another place.
 *  `hostPlaces`: what the host's own table said (0: still in). A host that left can lag behind its guests by one table. */
function contradiction(witness, table, hostPlaces, partial) {
  return witness.players.some(row => {
    const claimed = table.get(row.account);
    if (!claimed) return true;
    // Place 0: this game has not received it, which proves nothing. The latest report of a witness replaces its earlier ones.
    const placed = hostPlaces.get(row.account) ?? 0;
    if (row.place !== 0 && placed !== 0 && row.place !== placed) return true;
    if (partial) return false;
    return witness.final ? row.kills !== claimed.kills : row.kills > claimed.kills;
  });
}

/** The players whose elimination someone other than the host saw happen to them. The host's own death is its own admission.
 *  - the victim's own game received its place (a duo teammate's does for the whole team);
 *  - or another guest saw it placed while it was still connected, and the victim never said it was alive after that
 *    (someone eliminated who quits within the 2 s its own game takes to report).
 *  Anyone else just left the match: a departure is not a kill.
 *  `trustedHost`: a SaturnFN match server, which plays in no team, is a witness too: it placed the player before it left. */
function confirmedVictims(roster, table, reports, hostId, log, departures, trustedHost = false) {
  // The host admits its own elimination only by placing itself: a host that left is not a victim, its opponents won by forfeit.
  const hostOut = (reports.get(hostId)?.players.find(row => row.account === hostId)?.place ?? 0) >= 2;
  const attested = new Set();
  for (const player of roster) {
    const own = reports.get(player.accountId)?.players.find(row => row.account === player.accountId);
    if (own && own.place >= 2) attested.add(player.team);
  }
  const seenOut = player => log.some(entry => {
    if ((entry.reporterId === hostId && !trustedHost) || entry.reporterId === player.accountId) return false;
    const row = entry.report.players.find(other => other.account === player.accountId);
    if (!row || row.place < 2 || entry.at >= (departures.get(player.accountId)?.at ?? Infinity)) return false;
    return !log.some(later => later.reporterId === player.accountId && later.at >= entry.at &&
      later.report.players.some(other => other.account === player.accountId && other.place === 0));
  });
  return new Set(roster.filter(player => table.get(player.accountId).place >= 2 &&
    ((player.accountId === hostId && hostOut) || attested.has(player.team) || seenOut(player))).map(player => player.accountId));
}

/** Kills beyond the confirmed victims are taken back, from the host's team first: it is the one side that could invent them.
 *  `victims` null: every kill of the table stands. */
function confirmKills(roster, table, victims, hostId) {
  const claimed = roster.reduce((sum, player) => sum + table.get(player.accountId).kills, 0);
  const paid = new Map(roster.map(player => [player.accountId, table.get(player.accountId).kills]));
  if (!victims) return { paid, claimed, removed: 0 };
  let excess = claimed - victims.size;
  if (excess <= 0) return { paid, claimed, removed: 0 };
  const hostTeam = roster.find(player => player.accountId === hostId)?.team;
  const order = [...roster].sort((a, b) => (b.team === hostTeam) - (a.team === hostTeam) || paid.get(b.accountId) - paid.get(a.accountId));
  let removed = 0;
  while (excess > 0) {
    const player = order.find(entry => paid.get(entry.accountId) > 0);
    if (!player) break;
    paid.set(player.accountId, paid.get(player.accountId) - 1);
    excess--; removed++;
  }
  return { paid, claimed, removed };
}

/** Opponents on one network: the same person on two accounts, or friends trading wins. `network` comes from the VPS, per match. */
function sharedNetwork(roster) {
  const teamsBy = new Map();
  for (const player of roster) {
    if (!player.network) continue;
    if (!teamsBy.has(player.network)) teamsBy.set(player.network, new Set());
    teamsBy.get(player.network).add(player.team);
  }
  return [...teamsBy.values()].some(teams => teams.size > 1);
}

/** What a match pays.
 *  `roster`: { accountId, team, network? } of every starter. `reports`: Map(accountId → latest parseReport result).
 *  `departures`: Map(accountId → { at, cause }) of players who left before the match was decided, `at` in ms after the start.
 *  `hostLeftAt`: ms after the start when the host's run ended without its final table, else null.
 *  `log`: every report received, { reporterId, report, at } with `at` in ms after the start (default: the latest ones, at the end).
 *  `hostBlocked`: the admin (or the auto-sanction) removed the host from hosting: its own points are withheld.
 *  `trustedHost`: the host is a SaturnFN match server (Linux, dedicated), the service's own and in no team. Its guests no longer
 *  watch the match (no task port on their Mac, so no password prompt): its table needs no witness, and the kills it gives are
 *  real eliminations. A guest that still reports and contradicts it goes to moderation instead of cancelling everyone's points.
 *  status: settled | disputed | void; no points unless settled. `flags` say what was reduced or should be looked at. */
function reconcile({ format, roster, hostId, reports, planHash, elapsedMs, settings, departures = new Map(), hostLeftAt = null,
  log = null, hostBlocked = false, trustedHost = false }) {
  const scoring = scoringOf(settings);
  log ??= [...reports].map(([reporterId, report]) => ({ reporterId, report, at: elapsedMs }));
  const host = reports.get(hostId);
  if (!host) return verdict('void', 'no_host_report');
  // A match server's guests are judged with the other objections below: none of them can cancel its match.
  const odd = report => report.planHash !== planHash || report.inventory === 'mismatch';
  for (const [reporter, report] of reports) {
    if (trustedHost && reporter !== hostId) continue;
    if (report.planHash !== planHash) return verdict('disputed', 'plan_mismatch', { reporter });
    if (report.inventory === 'mismatch') return verdict('disputed', 'inventory_mismatch', { reporter });
  }
  const partial = !host.final;
  if (partial && hostLeftAt === null) return verdict('void', 'match_not_finished');
  const teamOf = new Map(roster.map(player => [player.accountId, player.team])), hostTeam = teamOf.get(hostId);
  const leftAt = team => {
    if (team === hostTeam) return hostLeftAt;
    const times = roster.filter(player => player.team === team).map(player => departures.get(player.accountId)?.at);
    return times.every(time => Number.isFinite(time)) ? Math.max(...times) : Infinity;
  };
  const table = partial ? partialTable(host, roster, leftAt) : finalTable(host, roster);
  if (!table) return verdict('disputed', 'impossible_table', { reporter: hostId });
  const hostPlaces = new Map(host.players.map(row => [row.account, row.place]));
  const witnesses = [...reports].filter(([reporter]) => reporter !== hostId);
  const objecting = witnesses.filter(([, witness]) => (trustedHost && odd(witness)) || contradiction(witness, table, hostPlaces, partial));
  const agreeing = witnesses.filter(([reporter]) => !objecting.some(([other]) => other === reporter));
  const flags = [];
  if (objecting.length && trustedHost) flags.push('witness_objection');
  // One objection against the host's table and several independent ones confirming it: the objector is the odd one out.
  else if (objecting.length) {
    const confirming = new Set(agreeing.filter(([, witness]) => witness.final).map(([reporter]) => teamOf.get(reporter)));
    if (objecting.length >= agreeing.length || confirming.size < 2)
      return verdict('disputed', 'contradiction', { reporter: objecting[0][0], objectors: objecting.map(([reporter]) => reporter) });
    flags.push('outvoted_witness');
  }
  // Nobody outside the host's team saw this match: its own result would have no witness.
  if (!trustedHost && !agreeing.some(([reporter]) => teamOf.get(reporter) !== hostTeam)) return verdict('void', 'no_witness');
  if (elapsedMs < scoring.minMatchSeconds * 1000) return verdict('void', 'too_short');
  // Nobody fights before landing: a kill this early comes from a host that teleports, or makes them up.
  // On dedicated matches only the server can establish an early kill. Keep guest anomalies for review.
  const earlyKill = entry => entry.at < scoring.minFirstKillSeconds * 1000 && entry.report.players.some(row => row.kills > 0);
  const early = log.find(entry => (!trustedHost || entry.reporterId === hostId) && earlyKill(entry));
  if (trustedHost && !flags.includes('witness_objection') && log.some(entry => entry.reporterId !== hostId && earlyKill(entry)))
    flags.push('witness_objection');
  if (early) return verdict('disputed', 'kill_before_landing', { reporter: early.reporterId });
  const shared = sharedNetwork(roster);
  if (shared && scoring.sharedNetwork === 'void') return verdict('void', 'shared_network');
  if (shared) flags.push('shared_network');

  const victims = confirmedVictims(roster, table, reports, hostId, log, departures, trustedHost);
  // A match server credits only real eliminations: a victim who quit within one of its tables keeps its killer's point.
  const kills = confirmKills(roster, table, trustedHost ? null : victims, hostId);
  if (kills.removed) flags.push('unconfirmed_kills');
  if (partial) flags.push('host_left');
  // A forfeit win: every runner-up left alive (or the host left) instead of being eliminated.
  const winners = new Set(roster.filter(player => table.get(player.accountId).place === 1).map(player => player.team));
  const runnersUp = roster.filter(player => table.get(player.accountId).place === 2);
  const forfeit = runnersUp.length > 0 && runnersUp.every(player => !victims.has(player.accountId));
  let withheld = false;
  if (forfeit) {
    flags.push('forfeit_win');
    if (elapsedMs < scoring.minForfeitSeconds * 1000) { flags.push('forfeit_too_early'); withheld = true; }
  }
  if (hostBlocked) flags.push('host_blocked');

  const teamKills = new Map();
  for (const player of roster) teamKills.set(player.team, (teamKills.get(player.team) ?? 0) + kills.paid.get(player.accountId));
  const entrants = teamsOf(roster).length;
  const results = roster.map(player => {
    const row = table.get(player.accountId), paidKills = kills.paid.get(player.accountId);
    const eliminations = format === 'duo' ? teamKills.get(player.team) : paidKills;
    const score = scoreResult({ placement: row.place, eliminations, entrants });
    if (withheld && winners.has(player.team)) { score.earned -= score.placementPoints; score.placementPoints = 0; }
    const unpaid = hostBlocked && player.accountId === hostId;
    if (unpaid) Object.assign(score, { placementPoints: 0, eliminationPoints: 0, earned: 0 });
    // V-Bucks (matchmaking.js payLateGameVbucks): the player's own confirmed eliminations and a win that was not withheld.
    const vbucks = unpaid ? { kills: 0, victory: false } : { kills: paidKills, victory: row.place === 1 && !(withheld && winners.has(player.team)) };
    return { accountId: player.accountId, team: player.team, placement: row.place, kills: paidKills, eliminations, ...score, vbucks,
      ...(forfeit && winners.has(player.team) ? { forfeit: true } : {}) };
  });
  const evidence = { mode: partial ? 'partial' : 'final', witnesses: agreeing.map(([reporter]) => reporter),
    objectors: objecting.map(([reporter]) => reporter), claimedKills: kills.claimed, paidKills: kills.claimed - kills.removed,
    victims: [...victims], departures: [...departures].map(([accountId, departure]) => ({ accountId, ...departure })),
    ...(partial ? { hostLeftAt } : {}) };
  return { status: 'settled', reason: null, results, flags, evidence };
}

/** Whether repeated disputes take hosting away: several distinct guests contradicted this host, or its own tables kept being
 *  impossible. One witness alone never can, so a lying guest cannot get an honest host blocked. */
function hostSanction({ accusers = new Set(), impossibleTables = 0 }, settings) {
  const rules = scoringOf(settings).hostSanction;
  if (accusers.size >= rules.accusers) return 'contradicted';
  if (impossibleTables >= rules.impossibleTables) return 'impossible_tables';
  return null;
}

module.exports = { SCORING_DEFAULTS, scoringOf, scoreResult, parseReport, reconcile, hostSanction, partialTable, finalTable };

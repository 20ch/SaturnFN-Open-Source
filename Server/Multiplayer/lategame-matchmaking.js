'use strict';
// LateGameMatchmaking: turns one queue into matches. It knows capacity and team rules only; tickets, relays and host election stay in
// matchmaking.js, shared with the other modes.
const { formTeams, groupsOf } = require('./lategame-teams');

const FORMATS = Object.freeze({ lategame_solo: 'solo', lategame_duo: 'duo' });
const formatOf = mode => FORMATS[mode] ?? null;
const isLateGameMode = mode => Object.hasOwn(FORMATS, mode);

/** Players of one match at most, within the code's absolute limit. */
function capacity(format, settings) {
  const { maxPlayers } = settings.formats[format];
  return Math.min(maxPlayers, settings.hardMaxPlayers);
}

/** Players a match needs before it starts: `minTeams` full teams (Duo: two teams of two, so four players). */
function minimumPlayers(format, settings) {
  const { teamSize, minTeams } = settings.formats[format];
  return Math.min(minTeams * teamSize, capacity(format, settings));
}

/** Splits `queued` (in arrival order) into matches of at most `capacity` that keep parties whole; players left without opponents wait.
 *  `partyKey(job)`: the job's lobby party, or null. */
function planGroups(format, queued, settings, partyKey = () => null) {
  const rules = settings.formats[format], limit = capacity(format, settings), minimum = minimumPlayers(format, settings);
  const byAccount = new Map(queued.map(job => [job.account.accountId, job]));
  const players = queued.map(job => ({ accountId: job.account.accountId, partyKey: partyKey(job) }));
  const matches = [];
  let current = [];
  for (const group of groupsOf(players, rules.teamSize)) {
    if (current.length + group.length > limit && current.length) { matches.push(current); current = []; }
    current.push(...group);
  }
  if (current.length) matches.push(current);
  const startable = [], waiting = [];
  for (const accounts of matches) {
    const jobs = accounts.map(id => byAccount.get(id));
    const teams = formTeams(jobs.map(job => ({ accountId: job.account.accountId, partyKey: partyKey(job) })), rules);
    (teams.length >= rules.minTeams && jobs.length >= minimum ? startable : waiting).push(jobs);
  }
  return { matches: startable, waiting: waiting.flat() };
}

module.exports = { FORMATS, formatOf, isLateGameMode, capacity, minimumPlayers, planGroups };

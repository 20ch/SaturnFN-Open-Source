'use strict';
// LateGameLoadoutManager: reads the loadouts (a configuration file, never code), refuses anything the 13.40 build does not have,
// and deals one inventory per player. Only the VPS draws; neither a player nor the host ever chooses.
const fs = require('node:fs');
const path = require('node:path');

const MAX_SLOTS = 5;
const ROLES = new Set(['close', 'mid', 'long', 'explosive']);
const IDENTIFIER = /^[a-z][a-z0-9_]{1,31}$/;
// A stack the game accepts: above these, the native inventory silently drops the rest.
const MAX_STACK = { Athena_Medkit: 3, Athena_Shields: 3, Athena_ShieldSmall: 6, Athena_Bandage: 15, Athena_ChillBronco: 4, Athena_Grenade: 6, Athena_ShockGrenade: 6, WID_Athena_AppleSun: 6, WID_Athena_Flopper: 4 };

const readJson = file => JSON.parse(fs.readFileSync(path.join(__dirname, file), 'utf8'));
const isWeapon = item => item.category !== 'heal' && item.category !== 'utility' && !(item.category === 'explosive' && !item.path.includes('/Weapons/'));

/** Every problem of this configuration, so a mistake is fixed in one go. Empty when valid. */
function loadoutProblems(config, catalog) {
  const problems = [], ids = new Set(), items = catalog?.items ?? {};
  const add = text => problems.push(text);
  if (!Array.isArray(config?.loadouts) || config.loadouts.length < 3) add('Il faut au moins 3 loadouts.');
  for (const [name, count] of Object.entries(config?.resources ?? {}))
    if (!['wood', 'stone', 'metal'].includes(name) || !Number.isInteger(count) || count < 0 || count > 999) add(`Matériau invalide : ${name}.`);
  if (!['wood', 'stone', 'metal'].every(name => Object.hasOwn(config?.resources ?? {}, name))) add('Il manque un matériau.');
  for (const [id, count] of Object.entries(config?.ammo ?? {}))
    if (items[id]?.category !== 'ammo' || !Number.isInteger(count) || count < 1 || count > 999) add(`Munition invalide : ${id}.`);
  for (const loadout of config?.loadouts ?? []) {
    const label = loadout?.id ?? '(sans identifiant)';
    if (typeof loadout?.id !== 'string' || !IDENTIFIER.test(loadout.id)) add(`Identifiant invalide : ${label}.`);
    if (ids.has(loadout?.id)) add(`Identifiant en double : ${label}.`);
    ids.add(loadout?.id);
    if (typeof loadout?.name !== 'string' || !loadout.name || loadout.name.length > 40) add(`Nom invalide : ${label}.`);
    if (!ROLES.has(loadout?.role)) add(`Rôle invalide : ${label}.`);
    if (!Array.isArray(loadout?.items) || !loadout.items.length || loadout.items.length > MAX_SLOTS) { add(`Emplacements invalides : ${label}.`); continue; }
    const seen = new Set();
    for (const entry of loadout.items) {
      const item = items[entry?.id];
      if (!item) { add(`Objet absent de la 13.40 dans ${label} : ${entry?.id}.`); continue; }
      if (seen.has(entry.id)) add(`Objet en double dans ${label} : ${entry.id}.`);
      seen.add(entry.id);
      if (item.category === 'ammo') add(`Les munitions ne prennent pas d'emplacement dans ${label} : ${entry.id}.`);
      if (!item.pool && entry.vaulted !== true) add(`Objet hors du loot pool sans « vaulted » dans ${label} : ${entry.id}.`);
      const limit = isWeapon(item) ? 1 : MAX_STACK[entry.id] ?? 1;
      if (!Number.isInteger(entry.count) || entry.count < 1 || entry.count > limit) add(`Quantité invalide dans ${label} : ${entry.id}.`);
    }
    if (!loadout.items.some(entry => items[entry?.id] && isWeapon(items[entry.id]))) add(`Aucune arme dans ${label}.`);
  }
  return problems;
}

function loadConfig({ loadouts = readJson('lategame-loadouts.json'), catalog = readJson('lategame-catalog.json') } = {}) {
  const problems = loadoutProblems(loadouts, catalog);
  if (problems.length) throw new Error(`Loadouts LateGame invalides : ${problems.join(' ')}`);
  return { ...loadouts, catalog };
}

function shuffled(values, random) {
  const result = [...values];
  for (let index = result.length - 1; index > 0; --index) {
    const other = Math.floor(random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

/** Whether these loadouts make a team that can fight at every range: nobody twice, one long range and one explosive at most, someone close. */
function validTeam(chosen, size) {
  const roles = chosen.map(loadout => loadout.role);
  if (new Set(chosen.map(loadout => loadout.id)).size !== chosen.length) return false;
  if (roles.filter(role => role === 'long').length > 1 || roles.filter(role => role === 'explosive').length > 1) return false;
  return chosen.length < size || size < 2 || roles.includes('close');
}

/** Deals from a shuffled deck, without replacement until it runs out, so few players share an inventory. `teams`: arrays of account IDs. */
function assignLoadouts(teams, config, random = Math.random) {
  const pool = config.loadouts, assigned = new Map();
  let deck = shuffled(pool, random);
  const draw = accept => {
    if (!deck.some(accept)) deck = shuffled(pool, random);
    const index = deck.findIndex(accept);
    if (index < 0) throw new Error('Aucun loadout possible pour cette équipe.');
    return deck.splice(index, 1)[0];
  };
  for (const team of teams) {
    const chosen = [];
    for (const accountId of team) {
      const loadout = draw(candidate => validTeam([...chosen, candidate], team.length));
      chosen.push(loadout);
      assigned.set(accountId, loadout);
    }
  }
  return assigned;
}

/** A loadout for one more player, next to its teammates' (`mates`: loadout IDs) and the least dealt so far (`dealt`: every ID given). */
function drawLoadout(mates, dealt, teamSize, config, random = Math.random) {
  const chosen = mates.map(id => config.loadouts.find(loadout => loadout.id === id)).filter(Boolean);
  const candidates = shuffled(config.loadouts, random).filter(loadout => validTeam([...chosen, loadout], teamSize));
  if (!candidates.length) throw new Error('Aucun loadout possible pour cette équipe.');
  const given = loadout => dealt.filter(id => id === loadout.id).length;
  return candidates.reduce((best, loadout) => given(loadout) < given(best) ? loadout : best);
}

/** What the host grants for this loadout: resolved paths and quantities, plus the ammunition its guns fire. */
function inventoryOf(loadout, config) {
  const { items } = config.catalog;
  const ammo = Object.entries(config.ammo).map(([id, count]) => ({ id, path: items[id].path, count }));
  return { loadout: loadout.id, resources: config.resources, ammo,
    items: loadout.items.map(entry => ({ id: entry.id, path: items[entry.id].path, count: entry.count })) };
}

module.exports = { MAX_SLOTS, loadConfig, loadoutProblems, assignLoadouts, drawLoadout, inventoryOf, shuffled };

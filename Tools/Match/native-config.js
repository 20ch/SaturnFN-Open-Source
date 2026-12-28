'use strict';
// A bounded data-to-CLI adapter. Ownership, random selections and cosmetic catalog resolution happen on the VPS.
const fs = require('node:fs');
const path = require('node:path');
const { saved } = require('../Lobby/paths');

const SLOTS = { character: 'Character', backpack: 'Backpack', pickaxe: 'Pickaxe', glider: 'Glider', contrail: 'SkyDiveContrail' };
const BOT_MEMBERS = new Set(Object.values(SLOTS));
// Files the native host reads, written next to its logs and removed when the match ends.
const BOT_FILE = 'bot-cosmetics.txt', PLAYER_FILE = 'player-cosmetics.txt', LATEGAME_FILE = 'lategame-plan.txt', BR_FILE = 'br-plan.txt';
const QUEST_FILE = 'player-quests.txt';
const MODES = ['solo', 'duo', 'squad', 'arena', 'lategame_solo', 'lategame_duo'];
const isLateGame = mode => mode === 'lategame_solo' || mode === 'lategame_duo';
const isBattleRoyale = mode => mode === 'solo' || mode === 'duo' || mode === 'squad';
const finite = value => typeof value === 'number' && Number.isFinite(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const identifier = value => typeof value === 'string' && value.length <= 256 && /^[A-Za-z0-9_]+$/.test(value);
const variant = value => typeof value === 'string' && value.length <= 128 && /^[A-Za-z0-9_.]+$/.test(value);
const assetPath = value => typeof value === 'string' && value.length <= 1024 && /^\/Game\/[A-Za-z0-9_/.-]+$/.test(value) && !value.includes('..');
const accountId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = () => { throw new Error('Configuration de partie SaturnFN invalide : relance le launcher.'); };

/** Indexed slots keep the locker index even when adjacent slots are empty. */
function memberOf(slot) {
  return SLOTS[slot] ?? slot[0].toUpperCase() + slot.slice(1);
}

/** Five loadout slots, up to six emotes and seven wraps. */
function validateCosmetics(cosmetics) {
  if (!Array.isArray(cosmetics) || cosmetics.length < 5 || cosmetics.length > 18) invalid();
  const seen = new Set();
  for (const cosmetic of cosmetics) {
    if (!object(cosmetic) || typeof cosmetic.slot !== 'string' ||
        !(Object.hasOwn(SLOTS, cosmetic.slot) || /^(?:dance[0-5]|wrap[0-6])$/.test(cosmetic.slot)) || seen.has(cosmetic.slot) ||
        !(identifier(cosmetic.id) || (cosmetic.id === '' && Object.hasOwn(SLOTS, cosmetic.slot) && cosmetic.slot !== 'character')) ||
        !Array.isArray(cosmetic.variants) || cosmetic.variants.length > 32 ||
        (cosmetic.path !== undefined && !assetPath(cosmetic.path)) ||
        (cosmetic.id === '' && (cosmetic.path !== undefined || cosmetic.variants.length))) invalid();
    seen.add(cosmetic.slot);
    const channels = new Set();
    for (const style of cosmetic.variants) {
      if (!object(style) || !variant(style.channel) || !variant(style.active) || channels.has(style.channel)) invalid();
      channels.add(style.channel);
    }
  }
  if (Object.keys(SLOTS).some(slot => !seen.has(slot))) invalid();
}

/** LateGame Arena's plan (lategame-config.js). Only SaturnFN's match servers host LateGame: the engine players install leaves that
 *  file out, so a LateGame host or observer there stops with this message instead of a plan the native host could not read. */
function lateGame() {
  try { return require('./lategame-config'); }
  catch (error) {
    if (error?.code === 'MODULE_NOT_FOUND') throw new Error('LateGame Arena se joue uniquement sur les serveurs SaturnFN.');
    throw error;
  }
}

/** The Battle Royale plan the VPS drew (Server/Multiplayer/br-plan.js): seed, bots, storm centres, bus line. */
function validateBattleRoyale(config, mode) {
  const plan = config.br;
  if (!object(plan) || plan.schema !== 1 || plan.mode !== mode || !hash(config.brPlanHash) || typeof plan.seed !== 'string' || !/^[a-f0-9]{16}$/.test(plan.seed) ||
      !Number.isInteger(plan.bots) || plan.bots < 0 || plan.bots > 99 || !object(plan.storm) || !Array.isArray(plan.storm.centers) ||
      plan.storm.centers.length < 1 || plan.storm.centers.length > 32 || !object(plan.bus) || !finite(plan.bus.heading) || plan.bus.heading < 0 ||
      plan.bus.heading >= 360 || !finite(plan.bus.offset) || Math.abs(plan.bus.offset) > 0.5) invalid();
  plan.storm.centers.forEach((center, index) => {
    if (!object(center) || center.phase !== index + 1 || !Number.isInteger(center.x) || !Number.isInteger(center.y) ||
        Math.abs(center.x) > 1e6 || Math.abs(center.y) > 1e6) invalid();
  });
}

/** The native plan file (FortBattleRoyale::ReadPlan): one directive per line. */
function battleRoyaleLines(config) {
  const plan = config.br;
  return ['brplan 1', `hash ${config.brPlanHash}`, `seed ${plan.seed}`, `bots ${plan.bots}`,
    ...plan.storm.centers.map(center => `center ${center.phase} ${center.x} ${center.y}`), `bus ${plan.bus.heading} ${plan.bus.offset}`];
}

// The host player's active quests (Tools/Lobby/quests.js trackedQuests) and how each objective is counted (FortQuests.h).
const QUEST_STATS = new Set(['kill', 'chest', 'ammobox', 'harvest', 'storm']);
const QUEST_WEAPONS = new Set(['shotgun', 'assault', 'sniper', 'pistol', 'smg', 'pickaxe', 'explosive']);
const QUEST_RARITIES = new Set(['common', 'uncommon', 'rare', 'epic', 'legendary']);
const QUEST_RESOURCES = new Set(['wood', 'stone', 'metal']);
const count = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
function validateQuests(quests) {
  if (!Array.isArray(quests) || quests.length > 64) invalid();
  const ids = new Set();
  for (const quest of quests) {
    if (!object(quest) || typeof quest.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(quest.id) || ids.has(quest.id) || !assetPath(quest.path) ||
        !count(quest.xp, 0, 1000000) || !Array.isArray(quest.objectives) || quest.objectives.length < 1 || quest.objectives.length > 16) invalid();
    ids.add(quest.id);
    for (const objective of quest.objectives) {
      if (!object(objective) || typeof objective.name !== 'string' || !/^[a-z0-9_]{1,96}$/.test(objective.name) || !count(objective.count, 1, 1000000) ||
          !count(objective.progress, 0, objective.count) || !QUEST_STATS.has(objective.stat) ||
          (objective.weapon !== undefined && !QUEST_WEAPONS.has(objective.weapon)) || (objective.rarity !== undefined && !QUEST_RARITIES.has(objective.rarity)) ||
          (objective.resource !== undefined && !QUEST_RESOURCES.has(objective.resource)) ||
          (objective.minDistance !== undefined && !count(objective.minDistance, 0, 10000)) ||
          (objective.maxDistance !== undefined && !count(objective.maxDistance, 0, 10000))) invalid();
    }
  }
}

/** Directives of the quest file, read by FFortQuests::ReadQuests. */
function questLines(quests) {
  return quests.flatMap(quest => [`quest ${quest.id} ${quest.xp} ${quest.path}`, ...quest.objectives.map(objective =>
    [`objective ${quest.id} ${objective.name} ${objective.progress} ${objective.count} ${objective.stat}`,
      ...['weapon', 'rarity', 'resource', 'minDistance', 'maxDistance'].filter(key => objective[key] !== undefined).map(key => `${key}=${objective[key]}`)].join(' '))]);
}

function validateNativeConfig(config, mode) {
  if (!object(config) || config.schema !== 1 || !MODES.includes(mode) || config.mode !== mode ||
      !Array.isArray(config.botCosmetics) || config.botCosmetics.length > 10000) invalid();
  if (mode === 'arena' && (!object(config.arena) || config.arena.season !== 13 || config.arena.minHumans !== 2 ||
      config.arena.bots !== 0 || config.botCosmetics.length !== 0)) invalid();
  if (isLateGame(mode)) lateGame().validateLateGame(config);
  else if (config.lategame !== undefined) invalid();
  if (config.br !== undefined) { if (!isBattleRoyale(mode)) invalid(); validateBattleRoyale(config, mode); }
  if (config.reservedPlayers !== undefined && (!Array.isArray(config.reservedPlayers) || config.reservedPlayers.length < 1 ||
      // LateGame: up to 100 players and the Linux match server (FortLateGame::MaxReservations).
      config.reservedPlayers.length > (isLateGame(mode) ? 101 : 16) || !config.reservedPlayers.every(accountId) ||
      new Set(config.reservedPlayers).size !== config.reservedPlayers.length)) invalid();
  if (config.landingFeats !== undefined && (!Array.isArray(config.landingFeats) ||
      !config.landingFeats.every(id => config.reservedPlayers?.includes(id)) ||
      new Set(config.landingFeats).size !== config.landingFeats.length)) invalid();
  validateCosmetics(config.cosmetics);
  // Each reserved participant's own locker, so the host dresses every pawn as its owner chose.
  if (config.players !== undefined) {
    if (!Array.isArray(config.players) || !config.reservedPlayers) invalid();
    const accounts = new Set();
    for (const player of config.players) {
      if (!object(player) || !config.reservedPlayers.includes(player.accountId) || accounts.has(player.accountId)) invalid();
      accounts.add(player.accountId);
      validateCosmetics(player.cosmetics);
    }
  }
  for (const cosmetic of config.botCosmetics)
    if (!object(cosmetic) || !BOT_MEMBERS.has(cosmetic.member) || !assetPath(cosmetic.path)) invalid();
  if (config.quests !== undefined) { if (mode === 'arena' || isLateGame(mode)) invalid(); validateQuests(config.quests); }
  return config;
}

/** Directives of the participants' file, read by FortPlayerCosmetics::ReadPlayers. Empty slots are left out. */
function playerCosmeticLines(players) {
  return players.flatMap(({ accountId: account, cosmetics }) => cosmetics.filter(cosmetic => cosmetic.id).flatMap(cosmetic => {
    const member = memberOf(cosmetic.slot);
    return [`${account} item ${member} ${cosmetic.id}`,
      ...(cosmetic.path ? [`${account} path ${member} ${cosmetic.path}`] : []),
      ...cosmetic.variants.map(style => `${account} style ${member} ${style.channel} ${style.active}`)];
  }));
}

/** The files nativeArguments writes for this configuration, for the caller to remove once the host has exited. */
function configurationFiles(config) {
  return [...(config.botCosmetics.length ? [BOT_FILE] : []), ...(config.players?.length ? [PLAYER_FILE] : []), ...(config.lategame ? [LATEGAME_FILE] : []),
    ...(config.br ? [BR_FILE] : []), ...(config.quests?.length ? [QUEST_FILE] : [])];
}

function writePrivate(folder, name, lines) {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, name);
  fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
  return file;
}

function nativeArguments(config, mode, pid, { folder = saved } = {}) {
  validateNativeConfig(config, mode);
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('PID client invalide.');
  const args = ['--attach', '--playlist', mode, '--build-root', path.join(folder, 'Runtime'), '--expected-pid', String(pid)];
  if (mode === 'arena' || isLateGame(mode)) args.push('--bots', '0');
  if (config.lategame) args.push('--lategame-plan', writePrivate(folder, LATEGAME_FILE, lateGame().lateGameLines(config)));
  // The VPS's plan sets the bot count too; --bots stays for engines that read only that flag.
  if (config.br) args.push('--bots', String(config.br.bots), '--br-plan', writePrivate(folder, BR_FILE, battleRoyaleLines(config)));
  for (const accountId of config.reservedPlayers ?? []) args.push('--reserved-player', accountId);
  for (const id of config.landingFeats ?? []) args.push('--landing-feat', id);
  for (const cosmetic of config.cosmetics) {
    const member = memberOf(cosmetic.slot);
    if (member.startsWith('Dance') || member.startsWith('Wrap'))
      args.push(`--${cosmetic.slot.slice(0, -1)}`, `${member.slice(-1)}:${cosmetic.id}`);
    else args.push(`--${cosmetic.slot}`, cosmetic.id);
    if (cosmetic.path) args.push('--cosmetic-path', `${member}:${cosmetic.path}`);
    for (const style of cosmetic.variants) args.push('--cosmetic-variant', `${member}:${style.channel}:${style.active}`);
  }
  if (config.botCosmetics.length)
    args.push('--bot-cosmetics', writePrivate(folder, BOT_FILE, config.botCosmetics.map(cosmetic => `${cosmetic.member} ${cosmetic.path}`)));
  if (config.players?.length)
    args.push('--player-cosmetics', writePrivate(folder, PLAYER_FILE, playerCosmeticLines(config.players)));
  if (config.quests?.length) args.push('--player-quests', writePrivate(folder, QUEST_FILE, questLines(config.quests)));
  return args;
}

/** A guest only observes: its plan file holds the fingerprint and its own items. */
function guestLateGameArguments(config, { folder = saved } = {}) {
  return config?.lategame ? ['--lategame-plan', writePrivate(folder, LATEGAME_FILE, lateGame().lateGameLines(config))] : [];
}

// checks: the shape tests lategame-config.js shares.
module.exports = { MODES, isLateGame, nativeArguments, validateNativeConfig, configurationFiles, battleRoyaleLines, questLines, guestLateGameArguments, writePrivate,
  checks: { object, hash, finite, identifier, assetPath, accountId, invalid } };

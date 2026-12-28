'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { saved } = require('../Lobby/prepare');
const { ownsVariant } = require('../Lobby/variant-ownership');
const slots = [
  ['character', 'AthenaCharacter', 'favorite_character'],
  ['backpack', 'AthenaBackpack', 'favorite_backpack'],
  ['pickaxe', 'AthenaPickaxe', 'favorite_pickaxe'],
  ['glider', 'AthenaGlider', 'favorite_glider'],
  ['contrail', 'AthenaSkyDiveContrail', 'favorite_skydivecontrail'],
];

// Items the build ships for NPCs and cinematics, which no player owned.
const NON_PLAYER = /NPC|Henchman|_TBD_|CINE|VIP_/i;
// A random locker choice (CID_Random...) becomes an owned item of its type,
// picked among the favorites when there are any, as the original game did.
function resolveRandom(profile, template) {
  const [type, identifier] = template.split(':');
  if (!identifier?.endsWith('_Random')) return template;
  const owned = Object.values(profile.items).map(item => item.templateId)
    .filter(id => typeof id === 'string' && id.startsWith(type + ':') && !id.endsWith('_Random') && !NON_PLAYER.test(id));
  const favorites = owned.filter(id => profile.items[id]?.attributes?.favorite);
  const pool = favorites.length ? favorites : owned;
  return pool.length ? pool[Math.floor(Math.random() * pool.length)] : '';
}

// Player bots wear a random combo from the build's player cosmetics. The map's
// guards and bosses keep their authored outfits.
const BOT_MEMBERS = { AthenaCharacter: 'Character', AthenaBackpack: 'Backpack', AthenaPickaxe: 'Pickaxe', AthenaGlider: 'Glider', AthenaSkyDiveContrail: 'SkyDiveContrail' };
function writeBotCosmetics(metadata) {
  const lines = [];
  for (const [template, asset] of Object.entries(metadata)) {
    const [type, identifier = ''] = template.split(':');
    const member = BOT_MEMBERS[type];
    if (!member || NON_PLAYER.test(identifier) || identifier.endsWith('_Random') || typeof asset?.path !== 'string' ||
      !/^\/Game\/[A-Za-z0-9_/.-]+$/.test(asset.path) || asset.path.includes('..')) continue;
    lines.push(`${member} ${asset.path}`);
  }
  if (!lines.length) return undefined;
  const file = path.join(saved, 'bot-cosmetics.txt');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

function hostArguments(mode, profiles, pid, bots) {
  if (!['solo', 'duo', 'squad', 'arena', 'lategame_solo', 'lategame_duo'].includes(mode)) throw new Error('Seuls solo, duo, squad, arena, lategame_solo et lategame_duo sont pris en charge.');
  if (mode === 'arena' || mode.startsWith('lategame_')) {
    if (bots !== undefined && bots !== 0) throw new Error('L’arène interdit tous les bots.');
    bots = 0;
  }
  if (pid !== undefined && (!Number.isInteger(pid) || pid <= 0)) throw new Error('PID client invalide.');
  const args = ['--attach', '--playlist', mode, '--build-root', path.join(saved, 'Runtime')];
  if (bots !== undefined) {
    if (!Number.isInteger(bots) || bots < 0 || bots > 99) throw new Error('Le nombre de bots doit être compris entre 0 et 99.');
    args.push('--bots', String(bots));
  }
  if (pid !== undefined) args.push('--expected-pid', String(pid));
  const profile = profiles.athena;
  if (!profile?.stats?.attributes || !profile.items) throw new Error('Profil Athena absent. Ouvre une fois le lobby local.');
  const metadataFile = path.join(saved, 'cosmetic-metadata.json');
  const metadata = fs.existsSync(metadataFile) ? JSON.parse(fs.readFileSync(metadataFile)) : {};
  const botCosmetics = bots === 0 ? undefined : writeBotCosmetics(metadata);
  if (botCosmetics) args.push('--bot-cosmetics', botCosmetics);
  const members = { character: 'Character', backpack: 'Backpack', pickaxe: 'Pickaxe', glider: 'Glider', contrail: 'SkyDiveContrail' };
  const addMetadata = (member, template) => {
    const asset = metadata[template];
    if (asset?.path) args.push('--cosmetic-path', `${member}:${asset.path}`);
    for (const variant of profile.items[template]?.attributes?.variants || []) {
      if (!Array.isArray(variant.owned) || !ownsVariant(variant, variant.active) || !/^[A-Za-z0-9_.]+$/.test(variant.channel) || !/^[A-Za-z0-9_.]+$/.test(variant.active))
        throw new Error(`Variante invalide pour ${member}.`);
      // A picked colour needs the channel's custom data, which the host does not set yet: default colours in a match.
      if (variant.owned.includes('RichColor')) continue;
      args.push('--cosmetic-variant', `${member}:${variant.channel}:${variant.active}`);
    }
  };
  for (const [option, type, attribute] of slots) {
    const selected = profile.stats.attributes[attribute] || '';
    if (selected.endsWith('_Random') && selected.split(':')[0] !== type) throw new Error(`Cosmétique invalide pour ${option}.`);
    const template = resolveRandom(profile, selected);
    if (!template) {
      if (option === 'character') throw new Error('Choisis un skin dans le casier avant de lancer une partie.');
      args.push(`--${option}`, '');
      continue;
    }
    const [actualType, identifier] = template.split(':');
    if (!(actualType === type || (option === 'backpack' && actualType === 'AthenaPetCarrier')) || !/^[A-Za-z0-9_]+$/.test(identifier) || profile.items[template]?.templateId !== template)
      throw new Error(`Cosmétique invalide pour ${option}.`);
    args.push(`--${option}`, identifier);
    addMetadata(members[option], template);
  }
  const wraps = profile.stats.attributes.favorite_itemwraps ?? [];
  if (!Array.isArray(wraps) || wraps.length > 7) throw new Error('Revêtements équipés invalides.');
  for (const [index, selected] of wraps.entries()) {
    if (!selected) continue;
    if (typeof selected !== 'string' || !/^AthenaItemWrap:[A-Za-z0-9_]{1,256}$/.test(selected)) throw new Error('Revêtement invalide.');
    const template = resolveRandom(profile, selected);
    if (!template) continue;
    if (profile.items[template]?.templateId !== template) throw new Error('Revêtement invalide.');
    args.push('--wrap', `${index}:${template.split(':')[1]}`);
    addMetadata(`Wrap${index}`, template);
  }
  for (const [index, template] of (profile.stats.attributes.favorite_dance || []).entries()) {
    if (index >= 6) throw new Error('Trop d’emotes équipées.');
    if (!template) continue;
    const [type, identifier] = template.split(':');
    if (!['AthenaDance', 'AthenaSpray', 'AthenaEmoji', 'AthenaToy'].includes(type) || !/^[A-Za-z0-9_]+$/.test(identifier) || profile.items[template]?.templateId !== template)
      throw new Error('Emote invalide.');
    args.push('--dance', `${index}:${identifier}`);
    addMetadata(`Dance${index}`, template);
  }
  return args;
}

module.exports = { hostArguments };

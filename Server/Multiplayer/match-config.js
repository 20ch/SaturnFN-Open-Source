'use strict';
// Build a match's native settings on the VPS. The Mac receives only its equipped cosmetics and the bot assets it must load,
// rather than the build's catalog, extraction code or pak keys. Local process IDs and filesystem paths stay on the Mac.
const SLOTS = [
  ['character', 'AthenaCharacter', 'favorite_character'],
  ['backpack', 'AthenaBackpack', 'favorite_backpack'],
  ['pickaxe', 'AthenaPickaxe', 'favorite_pickaxe'],
  ['glider', 'AthenaGlider', 'favorite_glider'],
  ['contrail', 'AthenaSkyDiveContrail', 'favorite_skydivecontrail'],
];
const BOT_MEMBERS = { AthenaCharacter: 'Character', AthenaBackpack: 'Backpack', AthenaPickaxe: 'Pickaxe',
  AthenaGlider: 'Glider', AthenaSkyDiveContrail: 'SkyDiveContrail' };
const NON_PLAYER = /NPC|Henchman|_TBD_|CINE|VIP_/i;
const IDENTIFIER = /^[A-Za-z0-9_]{1,256}$/;
const VARIANT = /^[A-Za-z0-9_.]{1,128}$/;
/** A colour of a rich colour channel, as the client saves it (Tools/Lobby/variant-ownership.js). */
const RICH_COLOR = /^RichColor\.[0-9A-F]{32}$/i;
const assetPath = value => typeof value === 'string' && value.length <= 1024 && /^\/Game\/[A-Za-z0-9_/.-]+$/.test(value) && !value.includes('..');

/** Resolve random locker choices among owned, playable items, preferring favourites. Kept separately for older launchers that
 *  still consume an Athena loadout instead of the versioned native configuration. No other owned item is sent to the host. */
function loadout(athena, random = Math.random) {
  const attributes = athena?.stats?.attributes ?? {}, owned = athena?.items ?? {}, items = {}, chosen = {};
  const keep = template => {
    if (typeof template !== 'string' || !template || owned[template]?.templateId !== template) return '';
    items[template] = owned[template];
    return template;
  };
  const resolve = template => {
    const [type, identifier] = String(template).split(':');
    if (!identifier?.endsWith('_Random')) return keep(template);
    const pool = Object.values(owned).map(item => item?.templateId)
      .filter(id => typeof id === 'string' && id.startsWith(type + ':') && !id.endsWith('_Random') && !NON_PLAYER.test(id));
    const favorites = pool.filter(id => owned[id]?.attributes?.favorite);
    const from = favorites.length ? favorites : pool;
    return from.length ? keep(from[Math.floor(random() * from.length)]) : '';
  };
  for (const [, , attribute] of SLOTS) chosen[attribute] = resolve(attributes[attribute] || '');
  chosen.favorite_dance = (Array.isArray(attributes.favorite_dance) ? attributes.favorite_dance : []).slice(0, 6).map(keep);
  if (Array.isArray(attributes.favorite_itemwraps))
    chosen.favorite_itemwraps = attributes.favorite_itemwraps.slice(0, 7).map(resolve);
  return { stats: { attributes: chosen }, items };
}

/** A data-only native configuration, never command-line arguments or executable code. Resolve the loadout once before calling
 *  this when it is also sent to an old launcher, so both protocols describe the same random choices. */
function buildMatchConfig(mode, selected, metadata = {}, reservedPlayers) {
  if (!['solo', 'duo', 'squad', 'arena', 'lategame_solo', 'lategame_duo'].includes(mode)) throw new Error('Mode de partie invalide.');
  const competitive = mode === 'arena' || mode.startsWith('lategame_');
  if (reservedPlayers !== undefined && (!Array.isArray(reservedPlayers) || reservedPlayers.length < 1 || reservedPlayers.length > (mode.startsWith('lategame_') ? 60 : 16) ||
      reservedPlayers.some(id => typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) || new Set(reservedPlayers).size !== reservedPlayers.length))
    throw new Error('Réservations des joueurs invalides.');
  const profile = selected;
  if (!profile?.stats?.attributes || !profile.items) throw new Error('Profil Athena absent.');
  const cosmetic = (slot, template, types) => {
    if (!template) {
      if (slot === 'character') throw new Error('Choisis un skin dans le casier avant de lancer une partie.');
      return { slot, id: '', variants: [] };
    }
    if (typeof template !== 'string') throw new Error(`Cosmétique invalide pour ${slot}.`);
    const [type, id, extra] = template.split(':');
    if (extra !== undefined || !types.includes(type) || typeof id !== 'string' || !IDENTIFIER.test(id) || id.endsWith('_Random') || profile.items[template]?.templateId !== template)
      throw new Error(`Cosmétique invalide pour ${slot}.`);
    const asset = metadata[template], active = profile.items[template]?.attributes?.variants ?? [];
    if (!Array.isArray(active) || active.length > 32) throw new Error(`Variantes invalides pour ${slot}.`);
    const channels = new Set();
    const variants = active.map(variant => {
      const richColor = Array.isArray(variant?.owned) && variant.owned.includes('RichColor');
      if (!variant || typeof variant.channel !== 'string' || typeof variant.active !== 'string' ||
          !Array.isArray(variant.owned) || !(richColor ? RICH_COLOR.test(variant.active) : variant.owned.includes(variant.active)) ||
          !VARIANT.test(variant.channel) || !VARIANT.test(variant.active) || channels.has(variant.channel)) throw new Error(`Variante invalide pour ${slot}.`);
      channels.add(variant.channel);
      return { channel: variant.channel, active: variant.active, richColor };
    // The host writes styles as tags; a picked colour needs the channel's custom data, which it does not set yet: in a
    // match, colour channels keep the outfit's default colours.
    }).filter(variant => !variant.richColor).map(({ channel, active }) => ({ channel, active }));
    if (asset?.path !== undefined && !assetPath(asset.path)) throw new Error(`Chemin de cosmétique invalide pour ${slot}.`);
    return { slot, id, ...(asset?.path ? { path: asset.path } : {}), variants };
  };
  const attributes = profile.stats.attributes;
  const cosmetics = SLOTS.map(([slot, type, attribute]) => cosmetic(slot, attributes[attribute] || '',
    slot === 'backpack' ? [type, 'AthenaPetCarrier'] : [type]));
  const dances = attributes.favorite_dance || [];
  if (!Array.isArray(dances) || dances.length > 6) throw new Error('Emotes équipées invalides.');
  dances.forEach((template, index) => {
    if (template) cosmetics.push(cosmetic(`dance${index}`, template, ['AthenaDance', 'AthenaSpray', 'AthenaEmoji', 'AthenaToy']));
  });
  const wraps = attributes.favorite_itemwraps ?? [];
  if (!Array.isArray(wraps) || wraps.length > 7) throw new Error('Revêtements équipés invalides.');
  wraps.forEach((template, index) => {
    if (template) cosmetics.push(cosmetic(`wrap${index}`, template, ['AthenaItemWrap']));
  });
  const botCosmetics = [];
  for (const [template, asset] of competitive ? [] : Object.entries(metadata)) {
    const [type, id = '', extra] = template.split(':'), member = BOT_MEMBERS[type];
    if (!member || extra !== undefined || !IDENTIFIER.test(id) || NON_PLAYER.test(id) || id.endsWith('_Random') || !assetPath(asset?.path)) continue;
    botCosmetics.push({ member, path: asset.path });
    if (botCosmetics.length > 10000) throw new Error('Catalogue des cosmétiques de bots trop grand.');
  }
  return { schema: 1, mode, cosmetics, botCosmetics,
    ...(reservedPlayers === undefined ? {} : { reservedPlayers: [...reservedPlayers] }),
    ...(mode === 'arena' ? { arena: { season: 13, minHumans: 2, bots: 0 } } : {}) };
}

module.exports = { loadout, buildMatchConfig };

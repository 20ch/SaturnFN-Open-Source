'use strict';
// The part of a player's Fortnite profile the SaturnFN server owns (architecture §5.2, §11): what they
// equip, how their locker looks, and the XP the lobby grants. Never items nor wins: what an account owns is
// the admin's decision (store.js locker, saturnfn-admin locker/give/take) and the lobby never grants a win.

// Tools/Lobby/profiles.js SLOT_TYPES, its slot sizes and the item types each slot accepts.
const SLOTS = {
  Character: [1, ['AthenaCharacter']], Backpack: [1, ['AthenaBackpack', 'AthenaPetCarrier']], Pickaxe: [1, ['AthenaPickaxe']],
  Glider: [1, ['AthenaGlider']], Dance: [6, ['AthenaDance', 'AthenaSpray', 'AthenaEmoji', 'AthenaToy']],
  SkyDiveContrail: [1, ['AthenaSkyDiveContrail']], ItemWrap: [7, ['AthenaItemWrap']], LoadingScreen: [1, ['AthenaLoadingScreen']],
  MusicPack: [1, ['AthenaMusicPack']],
};
const TEMPLATE = /^Athena[A-Za-z]{2,30}:[A-Za-z0-9_.-]{1,100}$/;
const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_ENTRIES = 10000, MAX_CHANNELS = 32, MAX_XP = 2 ** 31 - 1;
// The lobby grants 100 to 999 XP when a match starts (Tools/Lobby/profiles.js recordMatchPlayed),
// and a match lasts more than a minute: a write may add at most this much per minute since the previous one.
const XP_PER_MINUTE = 1000;

class ProfileError extends Error {}
const check = (ok, detail) => { if (!ok) throw new ProfileError(detail); };
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const printable = value => String(value).replace(/[^\x20-\x7e]/g, '?').slice(0, 40);
const name = (value, what) => { check(typeof value === 'string' && NAME.test(value), `${what} invalide.`); return value; };

/** The stored form of a profile sent by a launcher: only the known fields, checked; throws ProfileError. */
function normalizeProfile(value) {
  check(isObject(value), 'objet attendu.');
  const { locker, banner, favorites = [], variants = {}, progression = {} } = value;
  check(isObject(locker) && isObject(locker.slots), 'casier manquant.');
  for (const slot of Object.keys(locker.slots)) check(Object.hasOwn(SLOTS, slot), `emplacement inconnu : ${printable(slot)}.`);
  const slots = {};
  for (const [slot, [size, types]] of Object.entries(SLOTS)) {
    const items = locker.slots[slot] ?? Array(size).fill('');
    check(Array.isArray(items) && items.length === size, `l’emplacement ${slot} attend ${size} objet${size > 1 ? 's' : ''}.`);
    for (const item of items) check(item === '' || (typeof item === 'string' && TEMPLATE.test(item) && types.includes(item.split(':')[0])),
      `objet incompatible avec l’emplacement ${slot}.`);
    slots[slot] = [...items];
  }
  const lockerName = locker.lockerName ?? 'Casier';
  check(typeof lockerName === 'string' && [...lockerName].length <= 40 && !/[\x00-\x1f\x7f]/.test(lockerName), 'nom du casier invalide.');
  check(isObject(banner), 'bannière manquante.');

  check(Array.isArray(favorites) && favorites.length <= MAX_ENTRIES, 'favoris invalides.');
  for (const favorite of favorites) check(typeof favorite === 'string' && TEMPLATE.test(favorite), 'favori invalide.');
  check(isObject(variants) && Object.keys(variants).length <= MAX_ENTRIES, 'styles invalides.');
  const styles = {};
  for (const template of Object.keys(variants).sort()) {
    const list = variants[template];
    check(TEMPLATE.test(template) && Array.isArray(list) && list.length <= MAX_CHANNELS, 'styles invalides.');
    styles[template] = list.map(entry => ({ channel: name(entry?.channel, 'style'), active: name(entry?.active, 'style') }));
    check(new Set(styles[template].map(entry => entry.channel.toLowerCase())).size === list.length, 'style en double.');
  }
  check(isObject(progression), 'progression invalide.');
  const xp = progression.xp ?? 0;
  check(Number.isInteger(xp) && xp >= 0 && xp <= MAX_XP, 'XP invalide.');

  return {
    locker: { slots, bannerIconTemplate: name(locker.bannerIconTemplate, 'bannière du casier'),
      bannerColorTemplate: name(locker.bannerColorTemplate, 'couleur du casier'), lockerName },
    banner: { icon: name(banner.icon, 'bannière'), color: name(banner.color, 'couleur de bannière') },
    favorites: [...new Set(favorites)].sort(),
    variants: styles,
    progression: { xp },
  };
}

/** The XP the server keeps: never lower than before, and at most XP_PER_MINUTE more per started minute since the previous write. */
function progressedXp(previous, claimed, elapsedMs) {
  const allowance = XP_PER_MINUTE * Math.max(1, Math.ceil(elapsedMs / 60000));
  return Math.min(Math.max(claimed, previous), previous + allowance);
}

// Tools/Lobby/profiles.js SLOT_ATTRIBUTES: the athena attribute that mirrors each slot.
const SLOT_ATTRIBUTES = { Character: 'favorite_character', Backpack: 'favorite_backpack', Pickaxe: 'favorite_pickaxe', Glider: 'favorite_glider',
  Dance: 'favorite_dance', SkyDiveContrail: 'favorite_skydivecontrail', ItemWrap: 'favorite_itemwraps', LoadingScreen: 'favorite_loadingscreen',
  MusicPack: 'favorite_musicpack' };

/** The first game profile of an account whose launcher had sent a locker document (before the lobby moved to the server): its athena
 *  profile with that locker, favourites, styles, banner and XP. Tools/Lobby/profiles.js fills the rest and keeps only owned items. */
function profilesFromDocument(document, accountId, time = new Date().toISOString()) {
  const doc = normalizeProfile(document), items = {};
  const item = template => (items[template] ??= { templateId: template, quantity: 1, attributes: { level: 1, item_seen: true, xp: 0, favorite: false, variants: [] } }).attributes;
  for (const template of doc.favorites) item(template).favorite = true;
  // Tools/Lobby/profiles.js replaces `owned` with the build's styles and falls back to the default one when `active` is not among them.
  for (const [template, styles] of Object.entries(doc.variants)) item(template).variants = styles.map(({ channel, active }) => ({ channel, active, owned: [active] }));
  const slots = Object.fromEntries(Object.keys(SLOTS).map(name => [name, { items: [...doc.locker.slots[name]],
    activeVariants: (items[doc.locker.slots[name][0]]?.attributes.variants ?? []).map(({ channel, active }) => ({ channel, active })) }]));
  items.sandbox_loadout = { templateId: 'CosmeticLocker:cosmeticlocker_athena', quantity: 1, attributes: { locker_slots_data: { slots }, use_count: 1,
    banner_icon_template: doc.locker.bannerIconTemplate, banner_color_template: doc.locker.bannerColorTemplate, locker_name: doc.locker.lockerName,
    item_seen: true, favorite: false } };
  const attributes = { banner_icon: doc.banner.icon, banner_color: doc.banner.color, xp: doc.progression.xp };
  for (const [name, [size]] of Object.entries(SLOTS)) attributes[SLOT_ATTRIBUTES[name]] = size > 1 ? [...doc.locker.slots[name]] : doc.locker.slots[name][0];
  return { athena: { _id: `${accountId}_athena`, accountId, profileId: 'athena', version: 'local-season13', created: time, updated: time,
    rvn: 1, commandRevision: 1, items, stats: { attributes } } };
}

module.exports = { normalizeProfile, progressedXp, profilesFromDocument, ProfileError, SLOTS, XP_PER_MINUTE };

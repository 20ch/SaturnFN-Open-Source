'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const season = require('./season');
const { ownsVariant } = require('./variant-ownership');
const { BATTLE_PASS, PASS_OFFER_ID, LEVEL_OFFER_ID, MAX_LEVEL, MAX_TOTAL_XP, MATCH_XP,
  xpForLevel, progressFor, rewardsBetween, survivalXp } = require('./season-progression');
const { grantDailyQuests, rerollDailyQuest, trackedQuests, objectiveRules, applyQuestProgress } = require('./quests');

const ACCOUNT_ID = '0'.repeat(31) + '1';
const READ_ONLY_COMMANDS = new Set(['QueryProfile', 'ClientSync', 'GetMcpTimeForLogin']);
const DISPLAY_NAME = 'player';
const DISPLAY_NAME_PATTERN = /^[A-Za-z0-9_-]{3,16}$/;
const now = () => new Date().toISOString();
const SLOT_TYPES = {
  Character: 'AthenaCharacter', Backpack: 'AthenaBackpack', Pickaxe: 'AthenaPickaxe',
  Glider: 'AthenaGlider', Dance: 'AthenaDance', SkyDiveContrail: 'AthenaSkyDiveContrail',
  ItemWrap: 'AthenaItemWrap', LoadingScreen: 'AthenaLoadingScreen', MusicPack: 'AthenaMusicPack',
};
// The locker's "random" choices: definitions in the 13.40 paks, never granted as items.
// The match host replaces them with an owned item (Tools/Match/arguments.js).
const RANDOM_TEMPLATES = ['AthenaCharacter:CID_Random', 'AthenaBackpack:BID_Random', 'AthenaPickaxe:Pickaxe_Random', 'AthenaGlider:Glider_Random',
  'AthenaSkyDiveContrail:Trails_Random', 'AthenaItemWrap:Wrap_Random', 'AthenaMusicPack:MusicPack_Random', 'AthenaLoadingScreen:LSID_Random'];
const SLOTS = Object.fromEntries(Object.keys(SLOT_TYPES).map(name => [name, { items: Array(name === 'Dance' ? 6 : name === 'ItemWrap' ? 7 : 1).fill(''), activeVariants: [] }]));
// The athena attribute that mirrors each locker slot.
const LOCKER_TEMPLATE = 'CosmeticLocker:cosmeticlocker_athena';
// The worn locker plus the saved presets.
const MAX_LOADOUTS = 51;
const SLOT_ATTRIBUTES = { Character: 'favorite_character', Backpack: 'favorite_backpack', Pickaxe: 'favorite_pickaxe', Glider: 'favorite_glider', Dance: 'favorite_dance', SkyDiveContrail: 'favorite_skydivecontrail', ItemWrap: 'favorite_itemwraps', LoadingScreen: 'favorite_loadingscreen', MusicPack: 'favorite_musicpack' };
// What a SaturnFN server account owns before the admin gives it anything (saturnfn-admin give, locker full):
// Chapter 2's default characters and the default pickaxe, glider, contrail, loading screen, music and emote.
const BASE_ITEMS = ['A', 'B', 'C', 'D'].flatMap((letter, index) => [`AthenaCharacter:CID_${556 + index}_Athena_Commando_F_RebirthDefault${letter}`,
  `AthenaCharacter:CID_${560 + index}_Athena_Commando_M_RebirthDefault${letter}`]).concat(['AthenaPickaxe:DefaultPickaxe', 'AthenaGlider:DefaultGlider',
  'AthenaSkyDiveContrail:DefaultContrail', 'AthenaLoadingScreen:LSID_DefaultBG', 'AthenaMusicPack:MusicPack_000_Default', 'AthenaDance:EID_DanceMoves']);

const ACCOUNT_ID_PATTERN = /^[a-f0-9]{32}$/;
// Far above any match's accolades (99 eliminations, every chest): a larger report is malformed.
const MAX_MATCH_XP = 100000;
// The season's progression (season-progression.js); a new version starts every profile again at level 1 with 0 XP.
const PROGRESSION_VERSION = 1;
const touch = profile => { profile.rvn++; profile.commandRevision++; profile.updated = now(); };
// Full inventory replacements rebuild the native Battle Pass screen while its purchase callback is running.
// Commerce sends only the stats/items that changed, with the existing profile revisions as its base.
function purchaseChanges(before, after) {
  const changes = [];
  for (const [name, value] of Object.entries(after.stats.attributes))
    if (JSON.stringify(value) !== JSON.stringify(before.stats.attributes[name])) changes.push({ changeType: 'statModified', name, value });
  for (const [itemId, item] of Object.entries(after.items)) {
    const previous = before.items[itemId];
    if (!previous) changes.push({ changeType: 'itemAdded', itemId, item });
    else if (item.quantity !== previous.quantity) changes.push({ changeType: 'itemQuantityChanged', itemId, quantity: item.quantity });
  }
  return changes;
}
// The player's account (written by the SaturnFN launcher): a SaturnFN server account
// when accountId is set, otherwise the local one with the chosen name or the default one.
function readIdentity(saved) {
  let account;
  try { account = JSON.parse(fs.readFileSync(path.join(saved, 'account.json'), 'utf8')); } catch {}
  const displayName = typeof account?.displayName === 'string' && DISPLAY_NAME_PATTERN.test(account.displayName) ? account.displayName : DISPLAY_NAME;
  const accountId = typeof account?.accountId === 'string' && ACCOUNT_ID_PATTERN.test(account.accountId) ? account.accountId : ACCOUNT_ID;
  return { accountId, displayName };
}
function readDisplayName(saved) { return readIdentity(saved).displayName; }
// Each server account keeps its own locker and stats; the local account keeps the historical files.
function accountDir(saved, accountId) {
  return accountId === ACCOUNT_ID ? saved : path.join(saved, 'accounts', accountId);
}
/** What the account owns, as lower-case templates, or null for the whole build: the local account, and a server account
 *  the admin gave the full locker. locker.json ({ fullLocker, items }) is the server's answer, written by the launcher. */
function readOwnership(saved, accountId) {
  if (accountId === ACCOUNT_ID) return null;
  let locker;
  try { locker = JSON.parse(fs.readFileSync(path.join(accountDir(saved, accountId), 'locker.json'), 'utf8')); } catch {}
  if (locker?.fullLocker === true) return null;
  const items = Array.isArray(locker?.items) ? locker.items.filter(item => typeof item === 'string') : [];
  return new Set([...BASE_ITEMS, ...items].map(item => item.toLowerCase()));
}
function atomicJSON(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = filename + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value)); fs.renameSync(temporary, filename);
}

const STARTING_VBUCKS = 3000;
const VBUCKS_PER_ELIMINATION = 50, VBUCKS_PER_VICTORY = 100;
function matchVbucks(newKills, won) {
  return newKills * VBUCKS_PER_ELIMINATION + (won ? VBUCKS_PER_VICTORY : 0);
}

class Profiles {
  /** `storage` ({ load() → data | null, save(data) }) keeps the profiles somewhere else than profiles.json, and `metadata` is the
   *  build's parsed cosmetic-metadata.json: the SaturnFN server (Server/Multiplayer/game-profiles.js) passes both for each account. */
  constructor(saved, templates, identity = readIdentity(saved), ownership = readOwnership(saved, identity.accountId), { persist = true, metadata, storage, battlePass = BATTLE_PASS } = {}) {
    this.accountId = identity.accountId; this.persist = persist; this.storage = storage;
    this.battlePass = battlePass;
    this.file = storage ? null : path.join(accountDir(saved, identity.accountId), 'profiles.json');
    this.templates = new Set(templates);
    // The build's cosmetics this account holds: all of them, or what the admin gave it (and nothing else).
    const owned = ownership ? templates.filter(template => ownership.has(template.toLowerCase())) : templates;
    this.owned = new Set(owned); this.managed = ownership !== null;
    this.templateLookup = new Map([...templates, ...RANDOM_TEMPLATES].map(template => [template.toLowerCase(), template]));
    const metadataFile = metadata ? null : path.join(saved, 'cosmetic-metadata.json');
    this.metadata = metadata ?? (fs.existsSync(metadataFile) ? JSON.parse(fs.readFileSync(metadataFile)) : {});
    this.data = storage ? storage.load() ?? {} : fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file)) : {};
    for (const id of ['athena', 'common_core', 'common_public', 'collections', 'creative']) {
      this.data[id] ||= { _id: `${identity.accountId}_${id}`, accountId: identity.accountId, profileId: id, version: 'local-season13', created: now(), updated: now(), rvn: 1, commandRevision: 1, items: {}, stats: { attributes: {} } };
      this.data[id].wipeNumber = 1;
    }
    const athena = this.data.athena;
    for (const [id, item] of Object.entries(athena.items)) {
      if (item.templateId.startsWith('Athena') && !this.owned.has(item.templateId)) delete athena.items[id];
    }
    for (const template of owned) athena.items[template] ||= { templateId: template, quantity: 1, attributes: { level: 1, item_seen: true, xp: 0, favorite: false, variants: [] } };
    for (const template of owned) {
      const item = athena.items[template];
      item.attributes ||= {};
      item.attributes.variants ||= [];
      for (const variant of this.metadata[template]?.variants || []) {
        const current = item.attributes.variants.find(v => v.channel.toLowerCase() === variant.channel.toLowerCase());
        if (current) {
          current.owned = [...variant.owned];
          if (!ownsVariant(current, current.active)) current.active = variant.active;
        }
        else item.attributes.variants.push(structuredClone(variant));
      }
    }
    athena.items['sandbox_loadout'] ||= { templateId: 'CosmeticLocker:cosmeticlocker_athena', quantity: 1, attributes: { locker_slots_data: { slots: structuredClone(SLOTS) }, use_count: 1, banner_icon_template: 'standardbanner15', banner_color_template: 'defaultcolor15', locker_name: 'Casier', item_seen: true, favorite: false } };
    // The locker presets: index 0 is always the worn locker, the others are saved copies ('' = an empty preset slot).
    const lockers = athena.stats.attributes.loadouts;
    athena.stats.attributes.loadouts = (Array.isArray(lockers) ? lockers : []).slice(0, MAX_LOADOUTS)
      .map((id, index) => index === 0 ? 'sandbox_loadout' : typeof id === 'string' && athena.items[id]?.templateId === LOCKER_TEMPLATE ? id : '');
    athena.stats.attributes.loadouts[0] = 'sandbox_loadout';
    while (athena.stats.attributes.loadouts.length > 1 && !athena.stats.attributes.loadouts.at(-1)) athena.stats.attributes.loadouts.pop();
    for (const [id, item] of Object.entries(athena.items))
      if (item.templateId === LOCKER_TEMPLATE && !athena.stats.attributes.loadouts.includes(id)) delete athena.items[id];
    if (!athena.stats.attributes.loadouts.includes(athena.stats.attributes.last_applied_loadout)) athena.stats.attributes.last_applied_loadout = 'sandbox_loadout';
    athena.stats.attributes.active_loadout_index = 0;
    // An item the admin took back leaves the locker and the presets.
    for (const lockerId of athena.stats.attributes.loadouts.filter(Boolean)) {
      for (const [name, slot] of Object.entries(athena.items[lockerId].attributes.locker_slots_data?.slots || {})) {
        if (!Array.isArray(slot?.items) || !SLOT_ATTRIBUTES[name]) continue;
        const kept = slot.items.map(item => item && !this.owned.has(item) && !RANDOM_TEMPLATES.includes(item) ? '' : item);
        if (kept.every((item, index) => item === slot.items[index])) continue;
        slot.items = kept;
        if (lockerId === 'sandbox_loadout') athena.stats.attributes[SLOT_ATTRIBUTES[name]] = ['Dance', 'ItemWrap'].includes(name) ? [...kept] : kept[0];
      }
    }
    for (const slot of Object.values(athena.items.sandbox_loadout.attributes.locker_slots_data.slots)) {
      const equipped = athena.items[slot.items[0]];
      if (equipped) slot.activeVariants = equipped.attributes.variants.map(({ channel, active }) => ({ channel, active }));
    }
    const attributes = athena.stats.attributes;
    const defaults = {
      season_num: 13, level: 1, accountLevel: 1, xp: 0, book_level: 1, book_xp: 0,
      book_purchased: false, lifetime_wins: 0, rested_xp: 0, rested_xp_mult: 1,
      rested_xp_cumulative: 0, rested_xp_overflow: 0, rested_xp_exchange: 1,
      last_applied_loadout: 'sandbox_loadout', loadouts: ['sandbox_loadout'],
      mfa_reward_claimed: true, intro_game_played: true, last_match_end_datetime: now(),
      battlestars: 0, season_match_boost: 0, season_friend_match_boost: 0,
      style_points: 0, pinned_quest: '', quest_manager: { dailyLoginInterval: now(), dailyQuestRerolls: 1 },
      past_seasons: [], purchased_battle_pass_tier_offers: [], season: { num: 13 },
      permissions: [], banner_icon: 'standardbanner15', banner_color: 'defaultcolor15',
      favorite_character: '', favorite_backpack: '', favorite_pickaxe: '', favorite_glider: '',
      favorite_skydivecontrail: '', favorite_dance: Array(6).fill(''), favorite_itemwraps: Array(7).fill(''),
      favorite_loadingscreen: '', favorite_musicpack: '',
      party_assist_quest: '', favorite_victorypose: '', favorite_consumableemote: '', favorite_callingcard: '',
      favorite_spray: [], favorite_hat: '', favorite_battlebus: '', favorite_mapmarker: '', favorite_vehicledeco: '',
      battlestars_season_total: 100000, alien_style_points: 100000, purchased_bp_offers: [],
      inventory_limit_bonus: 0, daily_rewards: {}, active_loadout_index: 0,
    };
    for (const [key, value] of Object.entries(defaults)) if (!(key in attributes)) attributes[key] = value;
    for (const template of season.banners.tokens) athena.items[template] ||= { templateId: template, quantity: 1, attributes: { max_level_bonus: 0, level: 1, item_seen: true, xp: 0, variants: [], favorite: false } };
    const character = owned.find(id => id.startsWith('AthenaCharacter:CID_028_')) ||
      owned.find(id => id.startsWith('AthenaCharacter:') && id.includes('RebirthDefault') && !id.includes('NPC')) || owned.find(id => id.startsWith('AthenaCharacter:'));
    for (const [slot, preferred] of [['Character', character], ['Pickaxe', 'AthenaPickaxe:DefaultPickaxe'], ['Glider', 'AthenaGlider:DefaultGlider']]) {
      if (preferred && this.owned.has(preferred) && !athena.items.sandbox_loadout.attributes.locker_slots_data.slots[slot].items[0]) this.equip({ slotName: slot, itemToSlot: preferred, indexWithinSlot: 0 });
    }
    const core = this.data.common_core;
    Object.assign(core.stats.attributes, { mtx_platform: 'EpicPC', current_mtx_platform: 'EpicPC', allowed_to_send_gifts: true, gift_history: {}, import_friends_claimed: [], ban_status: {}, in_app_purchases: {}, undo_timeout: '2020-08-27T00:00:00.000Z', undo_cooldowns: [], undo_tickets: [], permissions: [] });
    // The creator code and the purchases are the player's, so they survive restarts.
    const coreDefaults = { mtx_affiliate: '', mtx_affiliate_set_time: '', mtx_purchase_history: { refundsUsed: 0, refundCredits: 3, purchases: [] },
      survey_data: {}, personal_offers: {}, intro_game_played: true, forced_intro_played: 'Coconut', weekly_purchases: {}, daily_purchases: {},
      monthly_purchases: {}, ban_history: {}, inventory_limit_bonus: 0, mfa_enabled: true, allowed_to_receive_gifts: true };
    for (const [key, value] of Object.entries(coreDefaults)) if (!(key in core.stats.attributes)) core.stats.attributes[key] = value;
    // Older receipts recorded only refundDate. The native purchase list also reads bHasBeenRefunded.
    for (const receipt of core.stats.attributes.mtx_purchase_history.purchases) {
      receipt.bHasBeenRefunded = !!(receipt.bHasBeenRefunded || receipt.refundDate);
      receipt.refundable = this.shopSkinReceipt(receipt);
      if (receipt.refundable && !receipt.gameContext) receipt.gameContext = 'Athena';
    }
    const existingCurrency = core.items.Currency;
    core.items.Currency ||= { templateId: 'Currency:MtxPurchased', quantity: STARTING_VBUCKS, attributes: { platform: 'EpicPC' } };
    if (this.data.vbucksStartingBalanceVersion !== 1) {
      // Recognize the old automatic grant using historical rates, never current rewards.
      // Custom balances stay as they are; earned rewards and purchases survive the change.
      const earned = Object.values(this.data.matchRewards || {}).reduce((sum, reward) =>
        Number.isSafeInteger(reward?.kills) && reward.kills >= 0 && typeof reward.victory === 'boolean'
          ? sum + reward.kills * 100 + (reward.victory ? 250 : 0) : NaN, 0);
      const purchases = core.stats.attributes.mtx_purchase_history.purchases;
      const spent = Array.isArray(purchases) ? purchases.reduce((sum, purchase) => purchase?.refundDate ? sum :
        Number.isSafeInteger(purchase?.totalMtxPaid) && purchase.totalMtxPaid >= 0 ? sum + purchase.totalMtxPaid : NaN, 0) : NaN;
      const currency = core.items.Currency;
      const legacyBalance = 10000000 + earned - spent;
      if (existingCurrency && Number.isSafeInteger(earned) && Number.isSafeInteger(spent) && Number.isSafeInteger(legacyBalance) &&
          currency.quantity === legacyBalance) {
        currency.quantity = Math.max(0, STARTING_VBUCKS + earned - spent);
        core.rvn++; core.commandRevision++; core.updated = now();
      }
      this.data.vbucksStartingBalanceVersion = 1;
    }
    for (const template of [...season.banners.icons, ...season.banners.colors]) core.items[template] ||= { templateId: template, quantity: 1, attributes: { item_seen: true } };
    Object.assign(this.data.common_public.stats.attributes, { banner_icon: 'standardbanner15', banner_color: 'defaultcolor15', homebase_name: identity.displayName });
    // Levels used to be fixed at 100: every profile starts the season again at level 1, then its stats follow its XP total.
    if (this.data.progression?.version !== PROGRESSION_VERSION) {
      this.data.progression = { version: PROGRESSION_VERSION, totalXp: 0, rewardedLevel: 0 };
      touch(athena);
    }
    // Older profiles received both rows automatically. Preserve their XP and rewards without paying them again;
    // ownership of the paid pass now comes from an actual purchase, independent of the old forced book_purchased flag.
    const progression = this.data.progression;
    if (typeof progression.passPurchased !== 'boolean') {
      const rewarded = Number.isInteger(progression.rewardedLevel) ? Math.max(0, Math.min(MAX_LEVEL, progression.rewardedLevel)) : 0;
      Object.assign(progression, { passPurchased: false, freeRewardedLevel: rewarded, paidRewardedLevel: rewarded });
      delete progression.rewardedLevel;
    }
    if (this.applyProgression()) touch(athena);
    this.save();
  }
  save() {
    if (!this.persist) return;
    if (this.storage) this.storage.save(this.data); else atomicJSON(this.file, this.data);
  }
  equip(body) {
    const slot = body.category ?? body.slotName, type = SLOT_TYPES[slot];
    const requested = body.itemToSlot || '', template = this.templateLookup.get(requested.toLowerCase()) || requested;
    const profile = this.data.athena, slots = profile.items.sandbox_loadout.attributes.locker_slots_data.slots;
    const accepted = slot === 'Dance' ? ['AthenaDance', 'AthenaSpray', 'AthenaEmoji', 'AthenaToy'] : slot === 'Backpack' ? ['AthenaBackpack', 'AthenaPetCarrier'] : [type];
    if (!type || (template && ((!this.templates.has(template) && !RANDOM_TEMPLATES.includes(template)) || !accepted.includes(template.split(':')[0]))))
      throw new Error(`Cosmétique absent du build ou emplacement incompatible : ${String(requested).slice(0, 100)}`);
    if (template && !RANDOM_TEMPLATES.includes(template) && !this.owned.has(template)) throw new Error('Objet non débloqué sur ce compte SaturnFN.');
    let index = body.slotIndex ?? body.indexWithinSlot ?? 0;
    if (!Number.isInteger(index) || index < -1 || index >= slots[slot].items.length) throw new Error('Invalid locker slot index');
    const item = profile.items[template];
    for (const update of body.variantUpdates || []) {
      const variant = item?.attributes.variants.find(v => v.channel.toLowerCase() === String(update.channel).toLowerCase());
      if (!variant || !ownsVariant(variant, update.active)) throw new Error('Variante absente du build');
    }
    for (const update of body.variantUpdates || []) {
      item.attributes.variants.find(v => v.channel.toLowerCase() === update.channel.toLowerCase()).active = update.active;
    }
    if (index === -1) slots[slot].items.fill(template); else slots[slot].items[index] = template;
    slots[slot].activeVariants = (item?.attributes.variants || []).map(({ channel, active }) => ({ channel, active }));
    const attribute = SLOT_ATTRIBUTES[slot];
    profile.stats.attributes[attribute] = ['Dance', 'ItemWrap'].includes(slot) ? [...slots[slot].items] : template;
  }
  /** The worn locker (no id, or 'sandbox_loadout') or a saved preset. */
  locker(lockerId) {
    const athena = this.data.athena, id = lockerId || 'sandbox_loadout';
    if (typeof id !== 'string' || !athena.stats.attributes.loadouts.includes(id) || athena.items[id]?.templateId !== LOCKER_TEMPLATE) throw new Error('Unknown locker');
    return athena.items[id];
  }
  /** Save the worn locker into a preset (sourceIndex 0), or put a preset on (targetIndex 0). */
  copyLoadout(body) {
    const athena = this.data.athena, attributes = athena.stats.attributes, loadouts = attributes.loadouts;
    const source = body.sourceIndex, target = body.targetIndex;
    if (!Number.isInteger(source) || !Number.isInteger(target) || source < 0 || target < 0 || source === target ||
        source >= loadouts.length || !loadouts[source] || target >= MAX_LOADOUTS) throw new Error('Préréglage invalide.');
    const from = athena.items[loadouts[source]].attributes;
    if (target === 0) {
      // Putting a preset on: its items (still owned) and their styles go into the worn locker.
      const slots = structuredClone(from.locker_slots_data.slots);
      for (const [name, slot] of Object.entries(slots)) {
        if (!SLOT_ATTRIBUTES[name] || !Array.isArray(slot?.items)) { delete slots[name]; continue; }
        slot.items = slot.items.map(item => typeof item === 'string' && (this.owned.has(item) || RANDOM_TEMPLATES.includes(item)) ? item : '');
        const item = athena.items[slot.items[0]];
        for (const saved of Array.isArray(slot.activeVariants) ? slot.activeVariants : []) {
          const variant = item?.attributes.variants?.find(v => v.channel.toLowerCase() === String(saved?.channel).toLowerCase());
          if (variant && ownsVariant(variant, saved.active)) variant.active = saved.active;
        }
        slot.activeVariants = (item?.attributes.variants || []).map(({ channel, active }) => ({ channel, active }));
        attributes[SLOT_ATTRIBUTES[name]] = ['Dance', 'ItemWrap'].includes(name) ? [...slot.items] : slot.items[0];
      }
      for (const [name, slot] of Object.entries(SLOTS)) slots[name] ||= structuredClone(slot);
      const worn = athena.items.sandbox_loadout.attributes;
      Object.assign(worn, { locker_slots_data: { slots }, banner_icon_template: from.banner_icon_template, banner_color_template: from.banner_color_template });
      Object.assign(attributes, { banner_icon: from.banner_icon_template, banner_color: from.banner_color_template, last_applied_loadout: loadouts[source] });
      athena.items[loadouts[source]].attributes.use_count = (athena.items[loadouts[source]].attributes.use_count || 0) + 1;
      return;
    }
    // Saving into a preset slot: a new slot gets a new locker item, an existing preset is overwritten.
    while (loadouts.length <= target) loadouts.push('');
    const targetId = loadouts[target] || crypto.randomUUID(), previous = athena.items[targetId]?.attributes;
    const name = String(body.optNewNameForTarget ?? '').slice(0, 40) || previous?.locker_name || `Préréglage ${target}`;
    athena.items[targetId] = { templateId: LOCKER_TEMPLATE, quantity: 1, attributes: { locker_slots_data: structuredClone(from.locker_slots_data),
      use_count: previous?.use_count || 0, banner_icon_template: from.banner_icon_template, banner_color_template: from.banner_color_template,
      locker_name: name, item_seen: true, favorite: false } };
    loadouts[target] = targetId;
  }
  deleteLoadout(body) {
    const athena = this.data.athena, attributes = athena.stats.attributes, loadouts = attributes.loadouts, index = body.index;
    if (!Number.isInteger(index) || index <= 0 || index >= loadouts.length || !loadouts[index]) throw new Error('Préréglage invalide.');
    const removed = loadouts[index];
    delete athena.items[removed];
    if (body.leaveNullSlot) loadouts[index] = ''; else loadouts.splice(index, 1);
    while (loadouts.length > 1 && !loadouts.at(-1)) loadouts.pop();
    if (attributes.last_applied_loadout === removed) attributes.last_applied_loadout = 'sandbox_loadout';
    attributes.active_loadout_index = 0;
  }
  // The Season 13 challenges; bundles and quests already in the profile keep their state.
  grantSeasonQuests() {
    const items = this.data.athena.items, { ChallengeBundleSchedules, ChallengeBundles, Quests } = season.quests, time = now();
    for (const id of Object.keys(items)) if (/^QS\d\d-/.test(id) && !id.startsWith('QS13-')) delete items[id];
    for (const [id, schedule] of Object.entries(ChallengeBundleSchedules)) items[id] ||= { templateId: schedule.templateId, quantity: 1,
      attributes: { unlock_epoch: time, max_level_bonus: 0, level: 1, item_seen: true, xp: 0, favorite: false, granted_bundles: [...schedule.granted_bundles] } };
    for (const [id, bundle] of Object.entries(ChallengeBundles)) {
      items[id] ||= { templateId: bundle.templateId, quantity: 1, attributes: { has_unlock_by_completion: false, num_quests_completed: 0, level: 0,
        grantedquestinstanceids: [...bundle.grantedquestinstanceids], item_seen: true, max_allowed_bundle_level: 0, num_granted_bundle_quests: bundle.grantedquestinstanceids.length,
        max_level_bonus: 0, challenge_bundle_schedule_id: bundle.challenge_bundle_schedule_id, num_progress_quests_completed: 0, xp: 0, favorite: false } };
      for (const questId of bundle.grantedquestinstanceids) {
        const quest = Quests[questId];
        items[questId] ||= { templateId: quest.templateId, quantity: 1, attributes: { creation_time: time, level: -1, item_seen: true, sent_new_notification: true,
          challenge_bundle_id: quest.challenge_bundle_id || '', xp_reward_scalar: 1, quest_state: 'Active', last_state_change_time: time, max_level_bonus: 0, xp: 0, favorite: false,
          ...Object.fromEntries(Object.keys(quest.objectives).map(objective => [`completion_${objective}`, 0])) } };
      }
    }
  }
  wallet() {
    const core = this.data.common_core, platform = core.stats.attributes.current_mtx_platform.toLowerCase();
    return Object.values(core.items).find(item => item.templateId.toLowerCase().startsWith('currency:mtx') && ['shared', platform].includes(String(item.attributes.platform).toLowerCase()));
  }
  // The athena changes of a purchase or refund made on common_core.
  athenaUpdate(changes) {
    const athena = this.data.athena;
    athena.rvn++; athena.commandRevision++; athena.updated = now();
    return [{ profileRevision: athena.rvn, profileId: 'athena', profileChangesBaseRevision: athena.rvn - 1, profileChanges: changes ?? [{ changeType: 'fullProfileUpdate', profile: athena }], profileCommandRevision: athena.commandRevision }];
  }
  // The client seeds its locker shuffle (random loading screen and the other
  // random slots) with xp × an account hash + accountLevel + lifetime_wins.
  // The real backend's match XP changed it every game; without XP, each
  // random slot repeated the same pick. The client rereads it in the lobby.
  recordMatchPlayed() {
    const gained = crypto.randomInt(100, 1000);
    return this.commit(() => { const added = this.addSeasonXp(gained); touch(this.data.athena); return added; });
  }
  /** Runs a change of the profile and saves it; if saving fails, the profile and what it owns are as before. */
  commit(change) {
    const data = structuredClone(this.data), owned = new Set(this.owned);
    try { const result = change(); this.save(); return result; }
    catch (error) { this.data = data; this.owned = owned; throw error; }
  }
  /** The level, the XP inside it and the Battle Pass tier follow the season total; reaching a tier grants its rewards.
   *  True when the profile changed. */
  applyProgression() {
    const progression = this.data.progression, attributes = this.data.athena.stats.attributes;
    const { level, xp } = progressFor(progression.totalXp);
    let changed = false;
    // The pass stops at its last tier; the season level goes on to MAX_SEASON_LEVEL.
    const bookLevel = Math.min(level, MAX_LEVEL);
    for (const [key, value] of Object.entries({ level, xp, book_level: bookLevel, accountLevel: level, book_purchased: progression.passPurchased }))
      if (attributes[key] !== value) { attributes[key] = value; changed = true; }
    for (const row of ['free', 'paid']) {
      if (row === 'paid' && !progression.passPurchased) continue;
      const key = `${row}RewardedLevel`;
      if (!Number.isInteger(progression[key]) || progression[key] < 0) progression[key] = 0;
      const revision = this.battlePass.cosmeticRevision;
      const revisionKey = `${row}CosmeticRevision`;
      if (revision > (progression[revisionKey] ?? 0)) {
        // Earlier tiers already paid their V-Bucks. Catch up their cosmetics once per revision.
        this.grantPassRewards(0, Math.min(progression[key], bookLevel), row, { cosmeticsOnly: true });
        progression[revisionKey] = revision;
        changed = true;
      }
      if (bookLevel > progression[key]) {
        this.grantPassRewards(progression[key], bookLevel, row);
        progression[key] = bookLevel;
        changed = true;
      }
    }
    return changed;
  }
  /** Adds season XP (without saving); returns what was added, nothing past the last season level (200). */
  addSeasonXp(amount) {
    const progression = this.data.progression;
    if (!Number.isSafeInteger(amount) || amount <= 0 || !progression) return 0;
    const before = Number.isSafeInteger(progression.totalXp) ? progression.totalXp : 0;
    // Keep the native XP bar and existing balances. Carry fractions across reports and saves.
    // Only raw XP up to the end of the pass is discounted. Overflow earns normal season XP.
    const remaining = Math.max(0, xpForLevel(MAX_LEVEL) - before);
    const carry = remaining ? (progression.passXpRemainder ?? 0) : 0;
    const rawPass = Math.min(amount, remaining * 4 - carry);
    progression.passXpRemainder = (rawPass + carry) % 4;
    const credited = Math.floor((rawPass + carry) / 4) + (amount - rawPass);
    progression.totalXp = Math.min(MAX_TOTAL_XP, before + credited);
    this.applyProgression();
    return progression.totalXp - before;
  }
  /** The Battle Pass rows of the tiers after `from` up to `to`: their cosmetics join the locker (as new items), their V-Bucks
   *  the wallet. A cosmetic the account already owns, or that this build lacks, is skipped. */
  grantPassRewards(from, to, row, { cosmeticsOnly = false } = {}) {
    const rewards = rewardsBetween(from, to, row, this.battlePass), athena = this.data.athena, granted = [];
    this.assetTemplates ||= new Map([...this.templates].map(template => [template.split(':')[1].toLowerCase(), template]));
    for (const asset of rewards.cosmetics) {
      const template = this.templateLookup.get(asset.toLowerCase()) || this.assetTemplates.get(asset.toLowerCase());
      if (!template || !this.templates.has(template) || this.owned.has(template)) continue;
      athena.items[template] = { templateId: template, quantity: 1, attributes: { max_level_bonus: 0, level: 1, item_seen: false, xp: 0,
        favorite: false, variants: structuredClone(this.metadata[template]?.variants ?? []) } };
      this.owned.add(template);
      granted.push(template);
    }
    const vbucks = cosmeticsOnly ? 0 : rewards.vbucks;
    if (vbucks) {
      const wallet = this.wallet();
      if (!wallet || !Number.isSafeInteger(wallet.quantity) || wallet.quantity < 0 || !Number.isSafeInteger(wallet.quantity + vbucks))
        throw new Error('Solde de V-Bucks invalide.');
      wallet.quantity += vbucks;
      touch(this.data.common_core);
    }
    if (granted.length) this.passItemsGranted(granted);
    return granted;
  }
  /** Where a server keeps what an account owns (game-profiles.js); the local lobby's accounts own the whole build. */
  passItemsGranted() {}
  /** XP for the time spent in a running match, counted by the server (minutes, capped: season-progression.js). */
  recordMatchTime(matchId, ms) {
    if (!Number.isFinite(ms) || ms < 0) throw new Error('Durée de partie invalide.');
    return this.recordMatchXp(matchId, 'survival', survivalXp(ms));
  }
  /** XP for a LateGame Arena result the server checked (Server/Multiplayer/lategame-scoring.js): eliminations and a win. */
  recordLateGameResult(matchId, { kills, placement }) {
    if (!Number.isInteger(kills) || kills < 0 || kills > 100 || !Number.isInteger(placement) || placement < 1) throw new Error('Résultat LateGame invalide.');
    return this.recordMatchXp(matchId, 'lategame', kills * MATCH_XP.elimination + (placement === 1 ? MATCH_XP.victory : 0));
  }
  /** V-Bucks for a LateGame Arena result the server checked: cumulative counters, like recordMatchRewards: a repeated table never pays twice. Returns the V-Bucks added. */
  recordLateGameVbucks(matchId, { kills, victory } = {}) {
    if (typeof matchId !== 'string' || !/^[a-f0-9]{32}$/.test(matchId) || !Number.isInteger(kills) || kills < 0 || kills > 100 ||
        typeof victory !== 'boolean') throw new Error('Récompenses LateGame invalides.');
    const previous = this.data.lateGameVbucks?.[matchId] || { kills: 0, victory: false };
    const rewarded = { kills: Math.max(previous.kills, kills), victory: previous.victory || victory };
    const gained = matchVbucks(rewarded.kills - previous.kills, rewarded.victory && !previous.victory);
    if (!gained) return 0;
    const wallet = this.wallet();
    if (!wallet || !Number.isSafeInteger(wallet.quantity) || !Number.isSafeInteger(wallet.quantity + gained))
      throw new Error('Solde de V-Bucks invalide.');
    return this.commit(() => {
      const ledger = this.data.lateGameVbucks ||= {};
      ledger[matchId] = rewarded;
      const ids = Object.keys(ledger);
      for (const id of ids.slice(0, Math.max(0, ids.length - 500))) delete ledger[id];
      this.wallet().quantity += gained;
      touch(this.data.common_core);
      return gained;
    });
  }
  /** Season XP the server counted for a match, once per match and source (`survival`: minutes played; `lategame`: the
   *  checked final table). A later, larger amount for the same match adds only the difference. */
  recordMatchXp(matchId, source, amount) {
    if (typeof matchId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(matchId) || !['survival', 'lategame'].includes(source) ||
        !Number.isSafeInteger(amount) || amount < 0 || amount > 1000000) throw new Error('XP de partie invalide.');
    const counted = this.data.matchXp?.[matchId]?.[source] ?? 0;
    if (amount <= counted) return 0;
    return this.commit(() => {
      const ledger = this.data.matchXp ||= {};
      ledger[matchId] = { ...ledger[matchId], [source]: amount };
      const ids = Object.keys(ledger);
      for (const id of ids.slice(0, Math.max(0, ids.length - 500))) delete ledger[id];
      const added = this.addSeasonXp(amount - counted);
      touch(this.data.athena);
      return added;
    });
  }
  recordNativeFeats(matchId, counts) {
    const active = {};
    for (const [name, count] of Object.entries(counts)) {
      if (!/^quest_s13_feat_[a-z0-9_]+_obj[0-9]+$/.test(name)) continue;
      const key = name.replace(/_obj[0-9]+$/, '').replace(/_cb_complete$/, '_cb_completed');
      const rule = season.questRules.quests['quest:' + key], objective = rule?.objectives[name];
      if (!rule?.nativeFeat || !objective || !Number.isInteger(count) || count < 1 || count > objective.count ||
          this.data.athena.items['QS13-' + key]?.attributes.quest_state !== 'Active') continue;
      active[name] = count;
    }
    return Object.keys(active).length ? this.recordQuestProgress(matchId, active) : [];
  }
  recordWinFeats(matchId, mode, kills) {
    const format = mode?.replace(/^lategame_/, '');
    if (!['solo', 'duo'].includes(format)) return;
    const counts = {};
    for (const tier of [1, 10, 100]) counts[`quest_s13_feat_athenarank_${format}_${tier}x_obj0`] = 1;
    if (format === 'solo' && kills >= 10) counts.quest_s13_feat_athenarank_solo_10elims_obj0 = 1;
    return this.recordNativeFeats(matchId, counts);
  }
  needsLandingFeat() {
    const item = this.data.athena.items['QS13-quest_s13_feat_land_firsttime'];
    return item?.attributes.quest_state === 'Active' && item.attributes.completion_quest_s13_feat_land_firsttime_obj0 === 0;
  }
  /** The active quests the match host counts for this account (Tools/Lobby/quests.js trackedQuests). */
  trackedQuests() {
    return trackedQuests(this.data.athena, season.questRules);
  }
  /** The objectives a host may report, with the rule that counts each one. */
  static questObjectives() {
    return objectiveRules(season.questRules);
  }
  /** The host's cumulative per-objective counts for a match ({ objective: count }, already checked by the server). Only what
   *  goes past the previous report of the same match is added; completed quests give their XP. Returns the completed templates. */
  recordQuestProgress(matchId, counts) {
    if (typeof matchId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(matchId) || !counts || typeof counts !== 'object')
      throw new Error('Progression de défis invalide.');
    const previous = this.data.matchQuests?.[matchId] ?? {}, added = {}, reported = { ...previous };
    for (const [name, count] of Object.entries(counts)) {
      if (!Number.isInteger(count) || count < 0 || count > 1000000) throw new Error('Progression de défis invalide.');
      const before = Number.isInteger(previous[name]) ? previous[name] : 0;
      if (count > before) { added[name] = count - before; reported[name] = count; }
    }
    if (!Object.keys(added).length) return [];
    return this.commit(() => {
      const ledger = this.data.matchQuests ||= {};
      ledger[matchId] = reported;
      const ids = Object.keys(ledger);
      for (const id of ids.slice(0, Math.max(0, ids.length - 200))) delete ledger[id];
      // Single-match objectives stay in the match ledger until the required subset is complete.
      for (const rule of Object.values(season.questRules.quests)) {
        if (!rule.singleMatch || !Object.keys(rule.objectives).some(name => added[name])) continue;
        const reached = Object.entries(rule.objectives).filter(([name, obj]) => reported[name] >= obj.count);
        for (const name of Object.keys(rule.objectives)) delete added[name];
        if (reached.length >= rule.required) for (const [name, obj] of reached) added[name] = obj.count;
      }
      const result = applyQuestProgress(this.data.athena, season.questRules, added);
      if (result.xp) this.addSeasonXp(result.xp);
      touch(this.data.athena);
      return result.completed;
    });
  }
  // Used by the server's queued admin grants, including before a first game login.
  addVbucks(amount) {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Montant de V-Bucks invalide : entier positif attendu.');
    const wallet = this.wallet(), core = this.data.common_core;
    if (!wallet || !Number.isSafeInteger(wallet.quantity) || wallet.quantity < 0 || !Number.isSafeInteger(wallet.quantity + amount))
      throw new Error('Solde de V-Bucks invalide.');
    const before = { quantity: wallet.quantity, rvn: core.rvn, commandRevision: core.commandRevision, updated: core.updated };
    wallet.quantity += amount;
    core.rvn++; core.commandRevision++; core.updated = now();
    try { this.save(); }
    catch (error) {
      wallet.quantity = before.quantity;
      Object.assign(core, { rvn: before.rvn, commandRevision: before.commandRevision, updated: before.updated });
      throw error;
    }
    return wallet.quantity;
  }
  // The host reports cumulative local-player counters. Persist what was already paid with the wallet,
  // so repeated or out-of-order reports (including after a profile reload) never pay twice.
  // `xp` is the in-match XP the HUD showed (accolades): it goes to the season XP, never to V-Bucks.
  recordMatchRewards(matchId, { kills, victory, xp = 0, xpKills = kills, xpVictory = victory } = {}) {
    if (typeof matchId !== 'string' || !/^[a-f0-9]{32}$/.test(matchId) ||
        !Number.isInteger(kills) || kills < 0 || kills > 1000 || typeof victory !== 'boolean' ||
        !Number.isInteger(xp) || xp < 0 || xp > MAX_MATCH_XP ||
        !Number.isInteger(xpKills) || xpKills < kills || xpKills > 1000 || typeof xpVictory !== 'boolean')
      throw new Error('Récompenses de partie invalides.');
    // V-Bucks follow the paid counters; season XP follows the plausible ones (xpKills, xpVictory).
    const previous = this.data.matchRewards?.[matchId] || { kills: 0, victory: false };
    const xpKillsBefore = previous.xpKills ?? previous.kills, xpVictoryBefore = previous.xpVictory ?? previous.victory;
    const rewarded = { kills: Math.max(previous.kills, kills), victory: previous.victory || victory, xp: Math.max(previous.xp || 0, xp),
      xpKills: Math.max(xpKillsBefore, xpKills), xpVictory: xpVictoryBefore || xpVictory };
    const won = rewarded.victory && !previous.victory;
    const gained = matchVbucks(rewarded.kills - previous.kills, won);
    const seasonXp = rewarded.xp - (previous.xp || 0) + (rewarded.xpKills - xpKillsBefore) * MATCH_XP.elimination +
      (rewarded.xpVictory && !xpVictoryBefore ? MATCH_XP.victory : 0);
    if (!gained && !seasonXp && !won) return 0;
    const wallet = this.wallet();
    if (!wallet || !Number.isSafeInteger(wallet.quantity) || !Number.isSafeInteger(wallet.quantity + gained))
      throw new Error('Solde de V-Bucks invalide.');
    // A failed save restores everything, so a redelivered event can retry the credit.
    return this.commit(() => {
      const athena = this.data.athena, attributes = athena.stats.attributes;
      (this.data.matchRewards ||= {})[matchId] = rewarded;
      if (gained) { this.wallet().quantity += gained; touch(this.data.common_core); }
      if (won) attributes.lifetime_wins = (Number.isInteger(attributes.lifetime_wins) ? attributes.lifetime_wins : 0) + 1;
      this.addSeasonXp(seasonXp);
      touch(athena);
      return gained;
    });
  }
  purchase(body) {
    const pass = this.purchaseBattlePass(body);
    if (pass) return pass;
    if (this.managed) throw new Error('Boutique fermée : sur les comptes SaturnFN, c’est l’admin du serveur qui donne les objets.');
    const entry = season.findOffer(body.offerId, this);
    if (!entry) throw new Error('Offre absente de la boutique');
    const quantity = Math.max(1, Number(body.purchaseQuantity) || 1), price = entry.prices[0].finalPrice * quantity;
    const paid = entry.prices[0].currencyType === 'MtxCurrency', wallet = this.wallet(), athena = this.data.athena;
    if (paid && (!wallet || wallet.quantity < price)) throw new Error('Pas assez de V-Bucks');
    const owned = new Set(Object.values(athena.items).map(item => item.templateId.toLowerCase()));
    const lootResult = entry.itemGrants.filter(grant => !owned.has(grant.templateId.toLowerCase()))
      .map(grant => ({ itemType: grant.templateId, itemGuid: grant.templateId, itemProfile: 'athena', quantity: grant.quantity }));
    if (!lootResult.length) throw new Error('Objet déjà possédé');
    for (const loot of lootResult) athena.items[loot.itemGuid] = { templateId: loot.itemType, quantity: 1, attributes: { max_level_bonus: 0, level: 1, item_seen: false, xp: 0, variants: [], favorite: false } };
    if (paid) wallet.quantity -= price;
    const purchaseId = crypto.randomUUID();
    this.data.common_core.stats.attributes.mtx_purchase_history.purchases.push({ purchaseId, offerId: entry.offerId, purchaseDate: now(), refundable: paid && price > 0 && entry.offerId.startsWith('AthenaCharacter:'), bHasBeenRefunded: false, freeRefundEligible: false, fulfillments: [], lootResult, totalMtxPaid: paid ? price : 0, metadata: {}, gameContext: 'Athena' });
    return { notifications: [{ type: 'CatalogPurchase', primary: true, lootResult: { items: lootResult } }], multiUpdate: this.athenaUpdate() };
  }
  // Our single-item shop uses the cosmetic template as the offer and inventory ID.
  // Verify old receipts against that same contract, independently of today's rotation.
  shopSkinReceipt(receipt) {
    if (!receipt?.purchaseId || receipt.refundable === false || receipt.metadata?.battlePass ||
        receipt.metadata?.giftRecipientIds || receipt.fulfillments?.length ||
        !Number.isSafeInteger(receipt.totalMtxPaid) || receipt.totalMtxPaid <= 0 ||
        !Array.isArray(receipt.lootResult) || receipt.lootResult.length !== 1) return false;
    const item = receipt.lootResult[0], id = receipt.offerId;
    if (typeof id !== 'string' || !id.startsWith('AthenaCharacter:') || !this.templates.has(id) ||
        item?.itemType !== id || item.itemGuid !== id || item.itemProfile !== 'athena' || item.quantity !== 1) return false;
    this.passAssets ??= new Set(rewardsBetween(0, MAX_LEVEL, 'all', this.battlePass).cosmetics.map(x => x.toLowerCase()));
    return !this.passAssets.has(id.toLowerCase()) && !this.passAssets.has(id.split(':')[1].toLowerCase());
  }
  refund(purchaseId) {
    const history = this.data.common_core.stats.attributes.mtx_purchase_history;
    const purchase = history.purchases.find(entry => entry.purchaseId === purchaseId && !entry.refundDate);
    if (!purchase || purchase.bHasBeenRefunded) throw new Error('Achat introuvable');
    if (!this.shopSkinReceipt(purchase) || !this.data.athena.items[purchase.offerId])
      throw new Error('Les objets autres que les tenues achetées en boutique ne sont pas remboursables.');
    if (!Number.isSafeInteger(history.refundCredits) || history.refundCredits <= 0) throw new Error('Plus de remboursement disponible');
    Object.assign(history, { refundsUsed: history.refundsUsed + 1, refundCredits: history.refundCredits - 1 });
    purchase.bHasBeenRefunded = true;
    purchase.refundDate = now();
    for (const loot of purchase.lootResult) delete this.data.athena.items[loot.itemGuid];
    if (this.wallet()) this.wallet().quantity += purchase.totalMtxPaid;
    return { multiUpdate: this.athenaUpdate() };
  }
  /** The same native PurchaseCatalogEntry command serves the pass and multi-level purchases. */
  purchaseBattlePass(body) {
    const offerId = typeof body.offerId === 'string' ? body.offerId.toUpperCase() : '';
    if (offerId === LEVEL_OFFER_ID) throw new Error('L’achat de niveaux est désactivé.');
    if (offerId !== PASS_OFFER_ID) return null;
    if (body.purchaseQuantity !== 1 ||
        !Number.isSafeInteger(body.expectedTotalPrice) || body.expectedTotalPrice < 0 ||
        (body.currency !== undefined && body.currency !== 'MtxCurrency') ||
        (body.currencySubType !== undefined && body.currencySubType !== '')) throw new Error('Achat du passe invalide.');
    const progression = this.data.progression, { level } = progressFor(progression.totalXp);
    const price = this.battlePass.prices.pass;
    if (!Number.isSafeInteger(price) || body.expectedTotalPrice !== price) throw new Error('Le prix du passe a changé. Recharge le passe de combat.');
    // 13.40 can immediately repeat its successful purchase callback. Owning the pass satisfies that request;
    // it must neither charge again nor open an error window over a purchase which already succeeded.
    if (progression.passPurchased) return { noMutation: true, profileChanges: [], notifications: [], multiUpdate: [] };
    const wallet = this.wallet();
    if (!wallet || !Number.isSafeInteger(wallet.quantity) || wallet.quantity < 0) throw new Error('Solde de V-Bucks invalide.');
    if (wallet.quantity < price) throw new Error('Pas assez de V-Bucks pour cet achat.');
    const beforeAthena = structuredClone(this.data.athena), beforeCore = structuredClone(this.data.common_core);
    const ownedBefore = new Set(this.owned), balanceAfterPayment = wallet.quantity - price;
    wallet.quantity = balanceAfterPayment;
    progression.passPurchased = true;
    this.data.athena.stats.attributes.purchased_bp_offers.push(offerId);
    const counts = this.data.common_core.stats.attributes.fulfillment_counts ||= {};
    counts[offerId] = (counts[offerId] || 0) + 1;
    this.applyProgression();
    const lootResult = [...this.owned].filter(template => !ownedBefore.has(template)).map(template =>
      ({ itemType: template, itemGuid: template, itemProfile: 'athena', quantity: 1 }));
    const earned = wallet.quantity - balanceAfterPayment;
    if (earned) lootResult.push({ itemType: wallet.templateId,
      itemGuid: Object.keys(this.data.common_core.items).find(id => this.data.common_core.items[id] === wallet), itemProfile: 'common_core', quantity: earned });
    // CatalogPurchase alone updates ownership, but does not run 13.40's item presentation flow.
    // The cooked purchase box supplies BP_BattlePassUnlockAnim; the tier box supplies its reward header.
    const toLevel = progressFor(progression.totalXp).level;
    this.assetTemplates ||= new Map([...this.templates].map(template => [template.split(':')[1].toLowerCase(), template]));
    const presented = rewardsBetween(0, toLevel, 'paid', this.battlePass).cosmetics
      .map(asset => this.templateLookup.get(asset.toLowerCase()) || this.assetTemplates.get(asset.toLowerCase()))
      .filter(template => template && this.data.athena.items[template]);
    const lootList = [...new Set(presented)].map(template => ({ itemType: template, itemGuid: template, itemProfile: 'athena', quantity: 1 }));
    if (earned) lootList.push(lootResult.at(-1));
    const giftId = crypto.randomUUID();
    this.data.common_core.items[giftId] = { templateId: 'GiftBox:GB_BattlePassPurchased', quantity: 1,
      attributes: { fromAccountId: this.accountId, giftedOn: now(), lootList,
        params: { fromLevel: String(level), toLevel: String(toLevel) }, level: 1, item_seen: false } };
    this.data.common_core.stats.attributes.mtx_purchase_history.purchases.push({ purchaseId: crypto.randomUUID(), offerId,
      purchaseDate: now(), freeRefundEligible: false, refundable: false, fulfillments: [offerId], lootResult,
      totalMtxPaid: price, metadata: { battlePass: true, levels: 0 }, gameContext: 'Athena' });
    return { profileChanges: purchaseChanges(beforeCore, this.data.common_core),
      notifications: [{ type: 'CatalogPurchase', primary: true, lootResult: { items: lootResult } }],
      multiUpdate: this.athenaUpdate(purchaseChanges(beforeAthena, this.data.athena)) };
  }
  clientCommand(id, command, body, revision) {
    const result = this.revisionCommand(id, command, body, revision);
    // The native refund screen lists every receipt it sees. Keep the full ledger server-side.
    const visible = history => ({ ...history, purchases: history.purchases.filter(p =>
      this.shopSkinReceipt(p) && (p.bHasBeenRefunded || !!this.data.athena.items[p.offerId])) });
    for (const change of result.profileChanges) {
      if (change.name === 'mtx_purchase_history') change.value = visible(change.value);
      const profile = change.profile, attrs = profile?.stats?.attributes;
      if (attrs?.mtx_purchase_history) change.profile = { ...profile, stats: { ...profile.stats,
        attributes: { ...attrs, mtx_purchase_history: visible(attrs.mtx_purchase_history) } } };
    }
    return result;
  }
  // Publish the history change to the native shop without rebuilding the purchase screen.
  // A stale or missing client revision still needs the entire profile.
  revisionCommand(id, command, body, revision) {
    const core = this.data.common_core;
    if (id !== 'common_core' || revision !== String(core.rvn) ||
        !['PurchaseCatalogEntry', 'RefundMtxPurchase'].includes(command)) return this.command(id, command, body);
    const before = structuredClone(core);
    const result = this.command(id, command, body);
    if (result.profileChanges[0]?.changeType === 'fullProfileUpdate')
      result.profileChanges = purchaseChanges(before, core);
    return result;
  }
  command(id, command, body = {}) {
    if (['PurchaseCatalogEntry', 'RefundMtxPurchase', 'SetReceiveGiftsEnabled'].includes(command))
      return this.commit(() => this.executeCommand(id, command, body, false));
    return this.executeCommand(id, command, body);
  }
  executeCommand(id, command, body, save = true) {
    const profile = this.data[id];
    if (!profile || profile.profileId !== id) throw new Error('Unknown profile');
    const base = profile.rvn;
    let changed = !READ_ONLY_COMMANDS.has(command), extra = {};
    switch (command) {
      case 'SetCosmeticLockerSlot':
        if (id !== 'athena' || (body.lockerItem && body.lockerItem !== 'sandbox_loadout')) throw new Error('Unknown locker');
        this.equip(body); break;
      case 'EquipBattleRoyaleCustomization':
        this.equip({ slotName: body.slotName, itemToSlot: profile.items[body.itemToSlot]?.templateId || body.itemToSlot, indexWithinSlot: body.indexWithinSlot, variantUpdates: body.variantUpdates }); break;
      case 'SetItemFavoriteStatus':
      case 'SetItemFavoriteStatusBatch': {
        const ids = body.itemIds || [body.itemId], statuses = body.itemFavStatus || ids.map(() => !!body.bFavorite);
        ids.forEach((itemId, index) => { if (profile.items[itemId]) profile.items[itemId].attributes.favorite = statuses[index]; }); break;
      }
      case 'MarkItemSeen':
        for (const itemId of body.itemIds || []) if (profile.items[itemId]) profile.items[itemId].attributes.item_seen = true;
        break;
      case 'SetCosmeticLockerBanner': {
        if (id !== 'athena') throw new Error('Unknown profile');
        const locker = this.locker(body.lockerItem);
        Object.assign(locker.attributes, { banner_icon_template: body.bannerIconTemplateName, banner_color_template: body.bannerColorTemplateName });
        if (locker === profile.items.sandbox_loadout)
          Object.assign(profile.stats.attributes, { banner_icon: body.bannerIconTemplateName, banner_color: body.bannerColorTemplateName });
        break;
      }
      case 'SetBattleRoyaleBanner':
        Object.assign(profile.stats.attributes, { banner_icon: body.homebaseBannerIconId, banner_color: body.homebaseBannerColorId }); break;
      case 'SetCosmeticLockerName':
        if (id !== 'athena') throw new Error('Unknown profile');
        this.locker(body.lockerItem).attributes.locker_name = String(body.name ?? body.lockerName ?? '').slice(0, 40) || 'Casier'; break;
      case 'CopyCosmeticLoadout':
        if (id !== 'athena') throw new Error('Unknown profile');
        this.copyLoadout(body); break;
      case 'DeleteCosmeticLoadout':
        if (id !== 'athena') throw new Error('Unknown profile');
        this.deleteLoadout(body); break;
      case 'ClientQuestLogin': if (id === 'athena') { this.grantSeasonQuests(); grantDailyQuests(profile, season.questRules); } break;
      case 'FortRerollDailyQuest':
        if (id !== 'athena') throw new Error('Unknown profile');
        rerollDailyQuest(profile, season.questRules, String(body.questId || '')); break;
      case 'QueryProfile': case 'ClientSync': case 'RefreshExpeditions': case 'GetMcpTimeForLogin': break;
      case 'ClaimMfaEnabled': profile.stats.attributes.mfa_enabled = true; profile.stats.attributes.mfa_reward_claimed = true; break;
      case 'SetPartyAssistQuest': profile.stats.attributes.party_assist_quest = String(body.questToPinAsPartyAssist || ''); break;
      case 'AthenaPinQuest': profile.stats.attributes.pinned_quest = String(body.pinnedQuest || ''); break;
      case 'MarkNewQuestNotificationSent':
        for (const itemId of body.itemIds || []) if (profile.items[itemId]) profile.items[itemId].attributes.sent_new_notification = true;
        break;
      case 'SetItemArchivedStatusBatch':
        for (const itemId of body.itemIds || []) if (profile.items[itemId]) profile.items[itemId].attributes.archived = !!body.archived;
        break;
      case 'RemoveGiftBox':
        for (const itemId of body.giftBoxItemIds || [body.giftBoxItemId]) if (profile.items[itemId]?.templateId.startsWith('GiftBox:')) delete profile.items[itemId];
        break;
      case 'SetReceiveGiftsEnabled':
        if (id !== 'common_core' || typeof body?.bReceiveGifts !== 'boolean') throw new Error('Préférence de cadeaux invalide.');
        profile.stats.attributes.allowed_to_receive_gifts = body.bReceiveGifts;
        break;
      case 'SetAffiliateName':
        if (id !== 'common_core') throw new Error('Unknown profile');
        Object.assign(profile.stats.attributes, { mtx_affiliate: String(body.affiliateName || '').slice(0, 64), mtx_affiliate_set_time: now() }); break;
      case 'PurchaseCatalogEntry':
        if (id !== 'common_core') throw new Error('Unknown profile');
        extra = this.purchase(body); break;
      case 'RefundMtxPurchase': {
        if (id !== 'common_core') throw new Error('Unknown profile');
        const purchaseId = body?.purchaseId ?? body?.PurchaseId;
        if (typeof purchaseId !== 'string' || !purchaseId) throw new Error('Identifiant d’achat invalide');
        extra = this.refund(purchaseId);
        break;
      }
      // Commands this lobby has no state for (SetHardcoreModifier...) answer with the unchanged profile.
      default: console.warn(`Profile command without effect: ${command}`); changed = false;
    }
    if (extra.noMutation) { changed = false; delete extra.noMutation; }
    if (changed) {
      profile.rvn++; profile.commandRevision++; profile.updated = now(); if (save) this.save();
    }
    return { profileRevision: profile.rvn, profileId: id, profileChangesBaseRevision: base, profileChanges: [{ changeType: 'fullProfileUpdate', profile }], profileCommandRevision: profile.commandRevision, serverTime: now(), responseVersion: 1, ...extra };
  }
}

module.exports = { Profiles, ACCOUNT_ID, DISPLAY_NAME, BASE_ITEMS, STARTING_VBUCKS, MAX_MATCH_XP, readIdentity, readDisplayName, readOwnership, accountDir, now, atomicJSON };

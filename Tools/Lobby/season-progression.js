'use strict';
// Season 13 XP, prices and editable free/paid rewards. Restart the lobby after editing Season13/battlepass.json.
const fs = require('node:fs');
const path = require('node:path');

// AthenaSeason13's cooked offer IDs: the native purchase buttons look these up in BRSeason13.
const PASS_OFFER_ID = '3C1777684B7D65BECE90F28BB05CB4AF';
const LEVEL_OFFER_ID = 'C677E22244C444256A79ACA0C59BAE7D';

function loadBattlePass(file = path.join(__dirname, 'Season13', 'battlepass.json')) {
  const pass = JSON.parse(fs.readFileSync(file, 'utf8'));
  const invalid = reason => { throw new Error(`Season13/battlepass.json : ${reason}.`); };
  if (!pass || typeof pass !== 'object' || Array.isArray(pass)) invalid('configuration invalide');
  if (pass.cosmeticRevision !== undefined && (!Number.isSafeInteger(pass.cosmeticRevision) || pass.cosmeticRevision < 1))
    invalid('révision des cosmétiques invalide');
  if (pass.maxLevel !== 100 || !Array.isArray(pass.xpToNextLevel) || pass.xpToNextLevel.length !== pass.maxLevel - 1 ||
      !pass.xpToNextLevel.every(xp => Number.isSafeInteger(xp) && xp > 0) ||
      !Number.isSafeInteger(pass.xpToNextLevel.reduce((sum, xp) => sum + xp, 0))) invalid('courbe d’XP invalide');
  // Past the pass's last tier the season level goes on (Athena_Season13_ExtendedXP): XP only, no more rewards.
  if (!Number.isSafeInteger(pass.maxSeasonLevel) || pass.maxSeasonLevel < pass.maxLevel || !Array.isArray(pass.extendedXpToNextLevel) ||
      pass.extendedXpToNextLevel.length !== pass.maxSeasonLevel - pass.maxLevel || !pass.extendedXpToNextLevel.every(xp => Number.isSafeInteger(xp) && xp > 0) ||
      !Number.isSafeInteger([...pass.xpToNextLevel, ...pass.extendedXpToNextLevel].reduce((sum, xp) => sum + xp, 0))) invalid('courbe d’XP étendue invalide');
  for (const kind of ['pass', 'level']) if (!Number.isSafeInteger(pass.prices?.[kind]) || pass.prices[kind] <= 0 ||
      !Number.isSafeInteger(pass.prices[kind] * pass.maxLevel)) invalid(`prix ${kind} invalide`);
  if (!pass.tiers || typeof pass.tiers !== 'object' || Array.isArray(pass.tiers)) invalid('paliers invalides');
  let totalVbucks = 0;
  for (const [tier, rows] of Object.entries(pass.tiers)) {
    if (!/^[1-9]\d*$/.test(tier) || Number(tier) > pass.maxLevel || !rows || typeof rows !== 'object' || Array.isArray(rows) ||
        Object.keys(rows).some(row => !['free', 'paid'].includes(row))) invalid(`palier ${tier} invalide`);
    for (const [name, row] of Object.entries(rows)) {
      if (!row || !Array.isArray(row.cosmetics) || !row.cosmetics.every(item => typeof item === 'string' &&
          /^(?:Athena[A-Za-z]+:)?[A-Za-z0-9_]+$/.test(item)) || new Set(row.cosmetics.map(item => item.toLowerCase())).size !== row.cosmetics.length ||
          !Number.isSafeInteger(row.vbucks) || row.vbucks < 0 || Object.keys(row).some(key => !['cosmetics', 'vbucks'].includes(key)))
        invalid(`récompenses ${name} du palier ${tier} invalides`);
      totalVbucks += row.vbucks;
      if (!Number.isSafeInteger(totalVbucks)) invalid('total de V-Bucks invalide');
    }
  }
  return pass;
}

const PASS = loadBattlePass();
/** The Battle Pass's last tier (book level). */
const MAX_LEVEL = PASS.maxLevel;
/** The last season level: past the pass, levels go on with XP only. */
const MAX_SEASON_LEVEL = PASS.maxSeasonLevel;
/** XP from level N (index N - 1) to N + 1, up to MAX_SEASON_LEVEL. */
const XP_TO_NEXT = Object.freeze([...PASS.xpToNextLevel, ...PASS.extendedXpToNextLevel]);
const MAX_TOTAL_XP = XP_TO_NEXT.reduce((sum, xp) => sum + xp, 0);

/** Season XP at the start of a level. */
const xpForLevel = level => XP_TO_NEXT.slice(0, level - 1).reduce((sum, xp) => sum + xp, 0);

function battlePassStorefront(pass = PASS) {
  return { name: 'BRSeason13', catalogEntries: [['BattlePass', PASS_OFFER_ID, pass.prices.pass]]
    .map(([kind, offerId, price]) => ({
      offerId, devName: `BR.Season13.${kind}.01`, offerType: 'StaticPrice',
      prices: [{ currencyType: 'MtxCurrency', currencySubType: '', regularPrice: price, finalPrice: price,
        basePrice: price, saleExpiration: '9999-12-31T23:59:59.999Z' }],
      categories: [], dailyLimit: -1, weeklyLimit: -1, monthlyLimit: -1, refundable: false,
      appStoreId: [], fulfillmentIds: kind === 'BattlePass' ? [offerId] : [],
      requirements: kind === 'BattlePass' ? [{ requirementType: 'DenyOnFulfillment', requiredId: offerId, minQuantity: 1 }] : [],
      metaInfo: [{ key: 'Preroll', value: 'False' }], catalogGroup: '', catalogGroupPriority: 0,
      sortPriority: kind === 'BattlePass' ? 1 : 0,
      displayAssetPath: kind === 'BattlePass' ? '/Game/Catalog/DisplayAssets/DA_BR_Season13_BattlePass.DA_BR_Season13_BattlePass' : '',
      itemGrants: [],
    })) };
}

/** The XP a match is worth, on top of the in-match XP of its medals (accolades). Raw awards are scaled when credited to the pass. */
const MATCH_XP = Object.freeze({
  /** Each minute in a running match, counted by the server between the match start and the player's departure. */
  perMinute: 3000, maxMinutes: 25,
  elimination: 7500, victory: 40000,
});

/** The season level (1…MAX_SEASON_LEVEL) and the XP inside it for a season total (clamped to 0…MAX_TOTAL_XP). */
function progressFor(totalXp) {
  let left = Math.max(0, Math.min(Number.isSafeInteger(totalXp) ? totalXp : 0, MAX_TOTAL_XP)), level = 1;
  while (level < MAX_SEASON_LEVEL && left >= XP_TO_NEXT[level - 1]) { left -= XP_TO_NEXT[level - 1]; level++; }
  const last = level === MAX_SEASON_LEVEL;
  return { level, xp: last ? 0 : left, xpToNext: last ? 0 : XP_TO_NEXT[level - 1] };
}

/** Rewards after `from` up to `to`: free, paid, or both rows. Cosmetics accept asset names or full template IDs. */
function rewardsBetween(from, to, row = 'all', pass = PASS) {
  if (!['free', 'paid', 'all'].includes(row)) throw new Error('Rangée de passe invalide.');
  const cosmetics = [];
  let vbucks = 0;
  for (let level = Math.max(1, from + 1); level <= Math.min(to, MAX_LEVEL); level++) {
    for (const name of row === 'all' ? ['free', 'paid'] : [row]) {
      const rewards = pass.tiers[level]?.[name];
      cosmetics.push(...(rewards?.cosmetics ?? []));
      vbucks += rewards?.vbucks ?? 0;
    }
  }
  return { cosmetics, vbucks };
}

/** Survival XP for `ms` spent in a running match. */
function survivalXp(ms) {
  const minutes = Math.min(MATCH_XP.maxMinutes, Math.max(0, ms) / 60000);
  return Math.floor(minutes * MATCH_XP.perMinute);
}

module.exports = { BATTLE_PASS: PASS, PASS_OFFER_ID, LEVEL_OFFER_ID, loadBattlePass, battlePassStorefront,
  MAX_LEVEL, MAX_SEASON_LEVEL, MAX_TOTAL_XP, MATCH_XP, XP_TO_NEXT, xpForLevel, progressFor, rewardsBetween, survivalXp };

'use strict';
// Season 13 lobby content: news and backgrounds, item shop, challenges, banners and Compete cups.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const arena = require('./arena');
const lateGame = require('./lategame');
const { selectionFile, readSelections, eligibleTemplates, validateSelection } = require('./shop-selection');
const { MAX_LEVEL, battlePassStorefront, rewardsBetween } = require('./season-progression');

const root = path.join(__dirname, 'Season13');
const load = name => JSON.parse(fs.readFileSync(path.join(root, name)));
const pages = load('contentpages.json'), catalogBase = load('catalog.json');
const quests = load('quests.json'), questRules = load('quest-rules.json'), banners = load('banners.json');
// Native objective counters from 13.40. Keep these out of the host's generic daily quest parser.
for (const quest of Object.values(quests.Quests)) {
  const key = quest.templateId.toLowerCase();
  if (!key.startsWith('quest:quest_s13_feat_')) continue;
  const singleMatch = /_(kill_manyweapons|kill_chargeshotgun_singlematch|accolade_firsts|accolade_weaponspecialist__samematch_[2-7])$/.test(key);
  questRules.quests[key] = { templateId: quest.templateId, nativeFeat: true, singleMatch,
    required: quest.objectiveCompletionCount, xp: 0, daily: false,
    objectives: Object.fromEntries(Object.entries(quest.objectives).map(([name, count]) => [name, { count, rule: { stat: 'feat' } }])) };
}
const tournament = load('tournament.json'), history = load('history.json'), leaderboard = load('leaderboard.json');
const cups = load('cups.json');
const cupIds = new Set([tournament.events[0].eventId, ...cups.map(cup => cup.id)]);
const CUP_MODES = {
  solo: { playlist: 'Playlist_DefaultSolo', en: 'Solo', fr: 'Solo' },
  duo: { playlist: 'Playlist_DefaultDuo', en: 'Duos', fr: 'Duo' },
  squad: { playlist: 'Playlist_DefaultSquad', en: 'Squads', fr: 'Sections' },
};
// Keep the same order as FortGameInstance.FrontEndPlaylistData in DefaultGame.ini:
// LateGame Arena Solo and Duo on top, then Solo and Duo.
const LOBBY_MODES = [CUP_MODES.solo, CUP_MODES.duo];
// Keep the draw order stable. Each storefront has its own row and timer.
const SHOP_ROWS = [
  { id: 'Featured', store: 'BRWeeklyStorefront', kind: 'featured', en: 'Featured', fr: 'À la une' },
  { id: 'Daily', store: 'BRDailyStorefront', kind: 'daily', en: 'Daily', fr: 'Du jour' },
  { id: 'Featured2', store: 'BRSpecialFeatured', kind: 'featured', extra: true, en: 'Special Offers', fr: 'Offres spéciales' },
  { id: 'Daily2', store: 'BRSpecialDaily', kind: 'daily', extra: true, en: 'More Items', fr: 'Plus d’objets' },
];
const SHOP_STOREFRONTS = Object.fromEntries(SHOP_ROWS.map(row => [row.store, row.kind]));
function shopConfig(date = new Date()) {
  const config = load('shop.json');
  for (const [from, templates] of Object.entries(config.retiredFrom || {})) {
    if (date.getTime() >= Date.parse(from)) config.exclude.push(...templates);
  }
  return config;
}
let selectionWarning = null;

function language(header = '') {
  const tag = header.split(',')[0].split(';')[0].trim();
  return !tag ? 'en' : ['es-419', 'pt-BR'].includes(tag) ? tag : tag.split('-')[0];
}
// Text with one value per language becomes the requested language's value (English when absent).
function translate(value, lang) {
  if (Array.isArray(value)) return value.map(entry => translate(entry, lang));
  if (!value || typeof value !== 'object') return value;
  if (typeof value.en === 'string') return value[lang] ?? value.en;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, translate(entry, lang)]));
}
// Each weekly cup keeps the same session across requests and backend restarts.
// Keep today's session until 20:00 UTC, then advance it by one week.
function upcomingCups(date) {
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return cups.map(cup => {
    let start = midnight + (cup.weekday - date.getUTCDay() + 7) % 7 * 86400000 + 17 * 3600000;
    if (start + 3 * 3600000 <= date.getTime()) start += 7 * 86400000;
    return { ...cup, beginTime: new Date(start).toISOString(), endTime: new Date(start + 3 * 3600000).toISOString(),
      countdownBeginTime: new Date(start - 2 * 3600000).toISOString(), announcementTime: new Date(midnight - 86400000).toISOString() };
  });
}
function contentPages(lang, date = new Date()) {
  const result = translate(pages, lang), displays = result.tournamentinformation.tournament_info.tournaments;
  const base = displays.shift();
  const sections = result.shopSections.sectionList.sections;
  result.shopSections.sectionList.sections = SHOP_ROWS.map((row, index) => ({
    ...sections[0], sectionId: row.id, landingPriority: 70 - 10 * index,
    sectionDisplayName: lang === 'fr' ? row.fr : row.en,
  }));
  const source = result.playlistinformation.playlist_info.playlists;
  const playlists = result.playlistinformation.playlist_info.playlists = [];
  for (const format of Object.keys(lateGame.FORMATS)) {
    const display = lateGame.display(format, lang);
    playlists.push({ playlist_name: display.playlist_name, _type: 'FortPlaylistInfo', hidden: false,
      display_name: display.title_line_1, image: display.playlist_tile_image, special_border: 'None' });
    displays.push(display);
  }
  playlists.push(...LOBBY_MODES.map(mode => ({
    ...source.find(playlist => playlist.playlist_name === mode.playlist),
    hidden: false, display_name: translate(mode, lang),
  })));
  const images = result.playlistimages.playlistimages;
  images.images = playlists.map(playlist => ({ playlistname: playlist.playlist_name,
    _type: 'PlaylistImageEntry', image: playlist.image }));
  const french = lang === 'fr';
  for (const cup of upcomingCups(date)) {
    const mode = CUP_MODES[cup.mode], title = translate(cup.title, lang), [left, right, highlight] = cup.colors;
    // Distinct addresses bypass the game's image cache for the previous shared poster.
    const image = `https://fortnite-public-service-prod11.ol.epicgames.com/images/${cup.image}`;
    displays.push({ ...structuredClone(base), tournament_display_id: cup.id, title_line_1: title,
      title_line_2: translate(mode, lang), short_format_title: translate(mode, lang), long_format_title: title,
      schedule_info: cup.schedule,
      poster_front_image: image, poster_back_image: image, square_poster_image: image,
      playlist_tile_image: image, tournament_view_background_image: image, loading_screen_image: image,
      flavor_description: french ? 'Une cup fictive pour le lobby Saison 3.' : 'A fictional cup for the Season 3 lobby.',
      details_description: french ? `${title} · ${mode.fr}\n10 parties maximum en 3 heures. Compétition fictive locale, sans récompenses.`
        : `${title} · ${mode.en}\nUp to 10 matches in 3 hours. Fictional local competition with no rewards.`,
      background_left_color: left, background_right_color: right, poster_fade_color: left,
      background_text_color: right, shadow_color: right, secondary_color: right, highlight_color: highlight });
  }
  return { ...result, _activeDate: date.toISOString(), lastModified: date.toISOString() };
}

function offer(templateId, price, size, end, sectionId, gifting) {
  const meta = { SectionId: sectionId, LayoutId: `${sectionId}.99`, TileSize: size, AnalyticOfferGroupId: `${sectionId}/99`, inDate: '2018-04-30T00:00:00.000Z', outDate: end, color1: '#85E8FF', color2: '#0879E7', textBackgroundColor: '#080E19', templateId };
  return {
    devName: templateId, offerId: templateId, fulfillmentIds: [], dailyLimit: -1, weeklyLimit: -1, monthlyLimit: -1, categories: [],
    prices: [{ currencyType: 'MtxCurrency', currencySubType: '', regularPrice: price, finalPrice: price, saleExpiration: '9999-12-02T01:12:00Z', basePrice: price }],
    meta, matchFilter: '', filterWeight: 0, appStoreId: [], offerType: 'StaticPrice', refundable: templateId.startsWith('AthenaCharacter:'),
    requirements: [{ requirementType: 'DenyOnItemOwnership', requiredId: templateId, minQuantity: 1 }],
    giftInfo: { bIsEnabled: gifting, forcedGiftBoxTemplateId: '', purchaseRequirements: [], giftRecordIds: [] },
    metaInfo: Object.entries(meta).map(([key, value]) => ({ key, value })), displayAssetPath: '',
    itemGrants: [{ templateId, quantity: 1 }],
    // Portraits precede the two-high accessory columns.
    sortPriority: size === 'Small' ? -1 : 0, catalogGroupPriority: 0,
  };
}
// The shop rotates at 00:00 UTC, as Fortnite's did.
const rotationDay = date => date.toISOString().slice(0, 10);
const nextRotation = (date = new Date()) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1));
/** A dated exception from shop.json "dated": { "YYYY-MM-DD": { "add": [templates], "prices": { template: vbucks } } }. */
function datedShop(shop, day) {
  const entry = shop.dated?.[day];
  return { add: Array.isArray(entry?.add) ? entry.add : [], prices: entry?.prices && typeof entry.prices === 'object' ? entry.prices : {} };
}
/** An item's price on a rotation day (a Date or 'YYYY-MM-DD'): the day's dated price, else the type and rarity price. */
function shopPrice(template, metadata = {}, date, shop = shopConfig()) {
  const fixed = date === undefined ? undefined : datedShop(shop, typeof date === 'string' ? date : rotationDay(date)).prices[template];
  if (Number.isSafeInteger(fixed) && fixed >= 0) return fixed;
  const prices = shop.prices?.[template.split(':')[0]] || {};
  return prices[metadata[template]?.rarity] ?? prices.Uncommon ?? 500;
}
const shopSectionEnds = end => Object.fromEntries(SHOP_ROWS.map(({ id }) => [id, end]));

// The calendar's client events. Apollo_WaterSetup sets the flood from WL0..WL7 and keeps the season-start
// flood (7) without one: 13.40 closed the season at the lowest water.
const calendarEvents = () => ['EventFlag.Season13', 'EventFlag.LobbySeason13', 'WL0']
  .map(eventType => ({ eventType, activeSince: '2020-06-17T00:00:00.000Z', activeUntil: '2099-01-01T00:00:00.000Z' }));
// Mulberry32 seeded by the day, so a day's shop is the same across restarts.
function seededRandom(seed) {
  let state = crypto.createHash('sha256').update(seed).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shopPool(build, shop = shopConfig()) {
  const passRewards = new Set(rewardsBetween(0, MAX_LEVEL, 'all', build.battlePass).cosmetics.map(id => id.toLowerCase()));
  return eligibleTemplates(build, shop).filter(template => {
    const id = template.toLowerCase();
    return !passRewards.has(id) && !passRewards.has(id.split(':')[1]);
  });
}

// Approved selections and shop.json are read for every request.
function catalog(build, date = new Date(), options = {}) {
  const { metadata = {} } = build;
  const shop = shopConfig(date), result = structuredClone(catalogBase), end = nextRotation(date).toISOString();
  const retirement = new Map();
  for (const [from, templates] of Object.entries(shop.retiredFrom || {})) {
    if (Date.parse(from) > date.getTime() && Date.parse(from) < Date.parse(end)) {
      for (const template of templates) retirement.set(template, new Date(from).toISOString());
    }
  }
  // Legacy season offers are never purchases from the rotating item shop.
  for (const section of result.storefronts) for (const entry of section.catalogEntries) entry.refundable = false;
  let selected = null, winners = [];
  try {
    const state = Object.hasOwn(options, 'selection') ? null : readSelections(options.selectionFile ?? selectionFile());
    const selection = state ? state.days[rotationDay(date)]?.approved : options.selection;
    const result = state?.community?.[rotationDay(date)]?.winners;
    if (Array.isArray(result)) winners = result.slice(0, 2);
    if (selection) selected = validateSelection(selection, build, shop);
    selectionWarning = null;
  } catch (error) {
    const warning = `${options.selectionFile ?? selectionFile()}:${rotationDay(date)}:${error.message}`;
    if (warning !== selectionWarning) console.error(`Boutique programmée ignorée, tirage aléatoire : ${error.message}`);
    selectionWarning = warning;
  }
  const random = seededRandom(rotationDay(date)), favorites = new Set(shop.favorites);
  const picked = new Set(selected ? Object.values(selected).flat() : []);
  const pool = shopPool(build, shop);
  function draw(kind, preferFavorites) {
    const drawn = [];
    for (const [type, count] of Object.entries(shop[kind] || {})) {
      const candidates = pool.filter(template => template.startsWith(type + ':') && !picked.has(template));
      for (let i = 0; i < count && candidates.length; i++) {
        // Reserve the first slot of each featured type that has favorites in this build.
        const preferred = preferFavorites && i === 0 ? candidates.filter(template => favorites.has(template)) : [];
        const choices = preferred.length ? preferred : candidates;
        const template = choices[Math.floor(random() * choices.length)];
        candidates.splice(candidates.indexOf(template), 1);
        picked.add(template);
        drawn.push(template);
      }
    }
    return drawn;
  }
  // Reserve all winning items already present before replacing matching slots.
  const main = selected || { featured: draw('featured', true), daily: draw('daily', false) };
  for (const winner of winners) {
    if (picked.has(winner) || !pool.includes(winner)) continue;
    const prefix = winner.split(':')[0] + ':';
    for (const section of [main.daily, main.featured]) {
      const index = section.findLastIndex(item => item.startsWith(prefix) && !winners.includes(item));
      if (index < 0) continue;
      picked.delete(section[index]);
      section[index] = winner;
      picked.add(winner);
      break;
    }
  }
  // The day's dated items join Featured without replacing a slot, so approved picks and community winners stay;
  // the second page keeps its own draw and only drops them, so every other offer of the day is unchanged.
  const dated = new Set();
  if (options.dated !== false) for (const template of datedShop(shop, rotationDay(date)).add) {
    if (picked.has(template) || dated.has(template) || !pool.includes(template)) continue;
    main.featured.push(template);
    dated.add(template);
  }
  for (const { id, store, kind, extra } of SHOP_ROWS) {
    const chosen = extra ? draw(kind, false).filter(template => !dated.has(template)) : main[kind];
    const catalogEntries = chosen.map(template => {
      const compact = kind === 'daily' && !template.startsWith('AthenaCharacter:');
      return offer(template, shopPrice(template, metadata, date, shop), compact ? 'Small' : 'Normal',
        retirement.get(template) ?? end, id, options.gifting === true);
    });
    const storefront = result.storefronts.find(entry => entry.name === store);
    if (storefront) storefront.catalogEntries.push(...catalogEntries);
    else result.storefronts.push({ name: store, catalogEntries });
  }
  if (options.gameLayout) arrangeGameShop(result.storefronts);
  result.storefronts.push(battlePassStorefront(build.battlePass));
  return { ...result, expiration: [...retirement.values(), end].sort()[0] };
}
// 13.40 chooses the widget by storefront, independently of TileSize.
// Keep the canonical rotation intact for the launcher, voting and approvals.
function arrangeGameShop(stores) {
  const rows = SHOP_ROWS.map(row => stores.find(s => s.name === row.store));
  const groups = rows.map(s => s.catalogEntries);
  const outfit = entry => entry.offerId.startsWith('AthenaCharacter:');
  const portraits = [...groups[0], ...groups[2]].filter(outfit);
  const extras = [...groups[0], ...groups[2]].filter(e => !outfit(e));
  if (portraits.length < 4 || extras.length < 4) return;
  const cards = [portraits.slice(0, 4), [...groups[1]], extras.slice(0, 4), [...groups[3]]];
  for (const extra of [...portraits.slice(4), ...extras.slice(4)])
    cards[cards[1].length <= cards[3].length ? 1 : 3].push(extra);
  rows.forEach((row, i) => {
    const id = SHOP_ROWS[i].id;
    row.catalogEntries = cards[i].sort((a, b) => Number(outfit(b)) - Number(outfit(a)));
    row.catalogEntries.forEach((entry, index) => {
      entry.sortPriority = row.catalogEntries.length - index;
      Object.assign(entry.meta, { SectionId: id, LayoutId: id + '.99', AnalyticOfferGroupId: id + '/99',
        TileSize: i % 2 && index >= 2 ? 'Small' : 'Normal' });
      entry.metaInfo = Object.entries(entry.meta).map(([key, value]) => ({ key, value }));
    });
  });
}

// Only what the item shop shows can be bought: the base catalog's BRSeasonStorefront is never displayed.
const findOffer = (offerId, pool) => catalog(pool).storefronts.filter(storefront => Object.hasOwn(SHOP_STOREFRONTS, storefront.name))
  .flatMap(storefront => storefront.catalogEntries).find(entry => entry.offerId === offerId);

function events(accountId, date = new Date(), hype = 0, lateGameHype = {}) {
  const result = { ...structuredClone(tournament), events: [], templates: [], leaderboardDefs: [], resolvedWindowLocations: {} };
  for (const cup of upcomingCups(date)) {
    const event = structuredClone(tournament.events[0]), window = event.eventWindows[0];
    const windowId = `${cup.id}_window`, templateId = `EventTemplate_${windowId}`, boardId = `${cup.id}_leaderboard`;
    Object.assign(event, { eventId: cup.id, displayDataId: cup.id, eventGroup: `${cup.id}_group`,
      beginTime: cup.beginTime, endTime: cup.endTime, announcementTime: cup.announcementTime });
    event.link.code = `tournament_${cup.id}`;
    Object.assign(window, { eventWindowId: windowId, eventTemplateId: templateId, leaderboardId: boardId,
      beginTime: cup.beginTime, endTime: cup.endTime, countdownBeginTime: cup.countdownBeginTime });
    for (const location of window.scoreLocations) Object.assign(location, { leaderboardId: boardId, leaderboardDefId: boardId });
    result.events.push(event);
    result.templates.push({ ...structuredClone(tournament.templates[0]), eventTemplateId: templateId,
      playlistId: CUP_MODES[cup.mode].playlist, matchCap: 10, payoutTable: [] });
    result.leaderboardDefs.push({ ...structuredClone(tournament.leaderboardDefs[0]), leaderboardDefId: boardId });
    const location = `Fortnite:${cup.id}:${windowId}`;
    result.resolvedWindowLocations[location] = [location];
  }
  // Keep existing standings, but do not advertise classic Arena through
  // the competitive event feed alongside the two LateGame playlists.
  result.player = arena.events(accountId, hype).player;
  const late = lateGame.events(lateGameHype);
  result.player.tokens = [...result.player.tokens, ...late.tokens];
  Object.assign(result.player.persistentScores, late.persistentScores);
  result.events.push(...late.events);
  result.templates.push(...late.templates);
  Object.assign(result.scoringRuleSets, late.scoringRuleSets);
  return result;
}
function eventHistory(eventId, accountId) {
  if (eventId === arena.EVENT_ID || Object.values(lateGame.FORMATS).some(format => format.event === eventId)) return [];
  if (cupIds.has(eventId)) return [];
  const result = structuredClone(history);
  Object.assign(result[0], { teamId: accountId, teamAccountIds: [accountId] });
  result[0].scoreKey.eventId = eventId;
  return result;
}
const tokens = (accountIds, hype = () => 0, lateGameHype = () => ({})) => ({ accounts: accountIds.map(accountId => ({ accountId, tokens: [...arena.standing(hype(accountId)).tokens,
  ...lateGame.events(lateGameHype(accountId)).tokens] })) });
function eventLeaderboard(eventId, eventWindowId, accountId) {
  const { players, entryTemplate, ...board } = structuredClone(leaderboard);
  if (eventId === arena.EVENT_ID || Object.values(lateGame.FORMATS).some(format => format.event === eventId))
    return { ...board, eventId, eventWindowId, entries: [], totalPages: 0, updatedTime: new Date().toISOString() };
  if (cupIds.has(eventId)) return { ...board, eventId, eventWindowId, entries: [], totalPages: 0, updatedTime: new Date().toISOString() };
  const names = [accountId, ...players.sort(() => Math.random() - 0.5)];
  board.entries = names.map((name, index) => {
    const points = 69 - index, placement = Math.floor(Math.random() * points);
    return { ...structuredClone(entryTemplate), eventId, eventWindowId, teamAccountIds: [name], teamId: name, pointsEarned: points, score: points, rank: index + 1,
      pointBreakdown: { 'PLACEMENT_STAT_INDEX:13': { timesAchieved: 13, pointsEarned: placement }, 'TEAM_ELIMS_STAT_INDEX:37': { timesAchieved: 13, pointsEarned: points - placement } } };
  });
  return { ...board, eventId, eventWindowId };
}
const players = () => [...leaderboard.players];

const IMAGE_NAME = /^[a-z0-9_-]+\.png$/i;
function image(name) {
  if (!IMAGE_NAME.test(name)) return null;
  const file = path.join(root, 'images', name);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

module.exports = { language, translate, contentPages, SHOP_STOREFRONTS, shopConfig, shopPrice, shopPool, catalog, findOffer, nextRotation, shopSectionEnds, calendarEvents, quests, questRules, banners, events, eventHistory, tokens, eventLeaderboard, players, image };

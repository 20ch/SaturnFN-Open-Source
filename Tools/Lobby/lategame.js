'use strict';
// LateGame Arena in the lobby: its playlists, its tiles and its ranking events. The scale is the Arena's own (arena.js), kept apart
// by format, so LateGame points never move an Arena division. No account or storage here: the lobby and the VPS share this.
const arena = require('./arena');

const FORMATS = Object.freeze({
  solo: { playlist: 'Playlist_Showdown_Solo', event: 'saturnfn_LateGame_S13_Solo', score: 'Hype_LateGame_Solo_S13', display: 'LateGameSoloS13', group: 'LateGame_S13_Solo',
    fr: 'LATEGAME ARENA SOLO', en: 'LATEGAME ARENA SOLO', short: 'Solo' },
  duo: { playlist: 'Playlist_Showdown_Duos', event: 'saturnfn_LateGame_S13_Duo', score: 'Hype_LateGame_Duo_S13', display: 'LateGameDuoS13', group: 'LateGame_S13_Duo',
    fr: 'LATEGAME ARENA DUO', en: 'LATEGAME ARENA DUO', short: 'Duo' },
});
const token = (format, division) => `LATEGAME_S13_${FORMATS[format].short}_Division${division}`;
const windowId = (format, division) => `LateGame_S13_${FORMATS[format].short}_Division${division}`;
const BEGIN = '2020-06-17T00:00:00.000Z', END = '2099-01-01T00:00:00.000Z';
// A full address like the other lobby images: the game's redirect sends it to our server. The game caches each one: a new image needs a new name.
const IMAGES = 'https://fortnite-public-service-prod11.ol.epicgames.com/images';
const SELECTOR_IMAGE = `${IMAGES}/lategame_selector.png`;

/** The same divisions and fares as the Arena, with this format's own tokens. */
function standing(format, hype = 0) {
  const base = arena.standing(hype);
  return { ...base, format, tokens: Array.from({ length: base.division }, (_, index) => token(format, index + 1)) };
}

function eventsOf(format) {
  const info = FORMATS[format];
  const rules = [{ trackedStat: 'PLACEMENT_STAT_INDEX', matchRule: 'lte', mathRule: 'lte',
    rewardTiers: arena.PLACEMENTS.map(tier => ({ keyValue: tier.placement, pointsEarned: tier.points, multiplicative: false })) },
  { trackedStat: 'TEAM_ELIMS_STAT_INDEX', matchRule: 'gte', mathRule: 'gte',
    rewardTiers: [{ keyValue: 1, pointsEarned: arena.ELIMINATION_POINTS, multiplicative: true }] }];
  const eventWindows = arena.THRESHOLDS.map((threshold, index) => ({
    eventWindowId: windowId(format, index + 1), eventTemplateId: windowId(format, index + 1), beginTime: BEGIN, endTime: END,
    countdownBeginTime: BEGIN, round: index, visibility: 'public', teammateEligibility: 'any',
    canLiveSpectate: false, payoutDelay: 0, isTBD: false,
    requireAllTokens: [token(format, index + 1)], requireAnyTokens: [], requireAllTokensCaller: [], requireAnyTokensCaller: [],
    requireNoneTokensCaller: arena.THRESHOLDS.slice(index + 1).map((_, offset) => token(format, index + offset + 2)),
    scoreLocations: [{ scoreId: info.score, scoreMode: 'persistent' }],
    metadata: { RoundType: 'Arena', divisionRank: index, ThresholdToAdvanceDivision: arena.THRESHOLDS[index + 1] ?? arena.MAX_HYPE },
  }));
  return { rules,
    event: { gameId: 'Fortnite', eventId: info.event, displayDataId: info.display, eventGroup: info.group,
      beginTime: BEGIN, endTime: END, announcementTime: BEGIN, regions: ['EU', 'NAE', 'NAW', 'OCE', 'BR', 'ASIA', 'ME'],
      platforms: ['Mac'], regionMappings: {}, platformMappings: {}, appId: null, environment: null,
      metadata: { minimumAccountLevel: 0 }, eventWindows,
      link: { type: 'br:tournament', code: `tournament_${info.display}`, version: 1 } },
    templates: arena.THRESHOLDS.map((_, index) => ({ gameId: 'Fortnite', eventTemplateId: windowId(format, index + 1),
      playlistId: info.playlist, matchCap: 0, persistentScoreId: info.score, scoringRules: rules,
      entryCost: [{ scoreId: info.score, paymentType: 'persistent', quantity: arena.BUS_FARES[index] }],
      payoutTable: [], liveSessionAttributes: [], clampsToZero: true, onlyScoreTopN: null })) };
}

/** What events(accountId, hype) adds to the player's tournaments. `hype`: { solo, duo }. */
function events(hype = {}) {
  const parts = Object.keys(FORMATS).map(format => ({ format, ...eventsOf(format) }));
  return { tokens: parts.flatMap(({ format }) => standing(format, hype[format] ?? 0).tokens),
    persistentScores: Object.fromEntries(parts.map(({ format }) => [FORMATS[format].score, hype[format] ?? 0])),
    events: parts.map(part => part.event), templates: parts.flatMap(part => part.templates),
    scoringRuleSets: Object.fromEntries(parts.map(({ format, rules }) => [FORMATS[format].group, rules])) };
}

function display(format, lang) {
  const info = FORMATS[format], french = lang === 'fr';
  return { playlist_name: info.playlist, _type: 'Tournament Display Info', tournament_display_id: info.display,
    title_line_1: french ? info.fr : info.en, title_line_2: '',
    short_format_title: info.short, long_format_title: french ? info.fr : info.en,
    flavor_description: french ? 'Directement en fin de partie. Aucun bot.' : 'Straight to the end game. No bots.',
    details_description: french ? 'Pas de bus ni de loot : inventaire aléatoire, tempête déjà serrée, même barème que l’Arène.'
      : 'No bus and no looting: a random inventory, a storm already closing, the same scoring as Arena.',
    playlist_tile_image: SELECTOR_IMAGE, tournament_view_background_image: SELECTOR_IMAGE,
    poster_front_image: `${IMAGES}/poster_front.png`, poster_back_image: `${IMAGES}/poster_back.png`,
    background_left_color: '4A0C2B', background_right_color: '801335', highlight_color: 'FFB84D' };
}

module.exports = { FORMATS, standing, events, display, token, windowId };

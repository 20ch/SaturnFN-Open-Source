'use strict';
// SaturnFN competitive configuration for the Chapter 2 Season 3 client. Keep this
// data independent of accounts/storage so the lobby and the VPS use the same rules.
const SEASON = 13;
const EVENT_ID = 'epicgames_Arena_S13_Solo';
const PLAYLIST = 'Playlist_ShowdownAlt_Solo';
const SCORE_ID = 'Hype_S13';
const DISPLAY_ID = 'ArenaSoloS13';
const BEGIN = '2020-06-17T00:00:00.000Z', END = '2099-01-01T00:00:00.000Z';
const THRESHOLDS = Object.freeze([0, 250, 500, 1000, 1500, 2500, 4000, 6000, 12000, 16000]);
const BUS_FARES = Object.freeze([0, 0, 0, 10, 20, 30, 40, 60, 60, 70]);
const PLACEMENTS = Object.freeze([{ placement: 25, points: 60 }, { placement: 15, points: 30 },
  { placement: 5, points: 30 }, { placement: 1, points: 60 }].map(Object.freeze));
const ELIMINATION_POINTS = 20;
const MAX_HYPE = 2147483647;
const token = division => `ARENA_S13_Division${division}`;
const windowId = division => `Arena_S13_Division${division}_Solo`;

function standing(hype = 0) {
  if (!Number.isSafeInteger(hype) || hype < 0 || hype > MAX_HYPE) throw new Error('Hype invalide.');
  let division = 1;
  THRESHOLDS.forEach((threshold, index) => { if (hype >= threshold) division = index + 1; });
  return { season: SEASON, hype, division, league: division < 5 ? 'open' : division < 8 ? 'contender' : 'champion',
    busFare: BUS_FARES[division - 1], nextDivisionHype: THRESHOLDS[division] ?? null,
    tokens: Array.from({ length: division }, (_, index) => token(index + 1)) };
}

function score({ placement, eliminations, participants }) {
  if (!Number.isInteger(participants) || participants < 2 || participants > 100 ||
      !Number.isInteger(placement) || placement < 1 || placement > participants ||
      !Number.isInteger(eliminations) || eliminations < 0 || eliminations >= participants ||
      eliminations > participants - placement) throw new Error('Résultat arène invalide.');
  // A two-player game must never receive the top-25/top-15/top-5 rewards.
  const placementPoints = PLACEMENTS.filter(tier => participants > tier.placement && placement <= tier.placement)
    .reduce((sum, tier) => sum + tier.points, 0);
  return { placementPoints, eliminationPoints: eliminations * ELIMINATION_POINTS,
    earned: placementPoints + eliminations * ELIMINATION_POINTS };
}

function events(accountId, hype = 0) {
  const current = standing(hype);
  const eventWindows = THRESHOLDS.map((threshold, index) => ({
    eventWindowId: windowId(index + 1), eventTemplateId: windowId(index + 1), beginTime: BEGIN, endTime: END,
    countdownBeginTime: BEGIN, round: index, visibility: 'public', teammateEligibility: 'any',
    canLiveSpectate: false, payoutDelay: 0, isTBD: false,
    requireAllTokens: [token(index + 1)], requireAnyTokens: [], requireAllTokensCaller: [], requireAnyTokensCaller: [],
    requireNoneTokensCaller: THRESHOLDS.slice(index + 1).map((_, offset) => token(index + offset + 2)),
    scoreLocations: [{ scoreId: SCORE_ID, scoreMode: 'persistent' }],
    metadata: { RoundType: 'Arena', divisionRank: index, ThresholdToAdvanceDivision: THRESHOLDS[index + 1] ?? MAX_HYPE },
  }));
  const rules = [{ trackedStat: 'PLACEMENT_STAT_INDEX', matchRule: 'lte', mathRule: 'lte',
    rewardTiers: PLACEMENTS.map(tier => ({ keyValue: tier.placement, pointsEarned: tier.points, multiplicative: false })) },
  { trackedStat: 'TEAM_ELIMS_STAT_INDEX', matchRule: 'gte', mathRule: 'gte',
    rewardTiers: [{ keyValue: 1, pointsEarned: ELIMINATION_POINTS, multiplicative: true }] }];
  return {
    player: { accountId, gameId: 'Fortnite', tokens: current.tokens, teams: {}, pendingPayouts: [], pendingPenalties: {},
      persistentScores: { [SCORE_ID]: hype, Hype: hype }, groupIdentity: {} },
    events: [{ gameId: 'Fortnite', eventId: EVENT_ID, displayDataId: DISPLAY_ID, eventGroup: 'Arena_S13',
      beginTime: BEGIN, endTime: END, announcementTime: BEGIN, regions: ['EU', 'NAE', 'NAW', 'OCE', 'BR', 'ASIA', 'ME'],
      platforms: ['Mac'], regionMappings: {}, platformMappings: {}, appId: null, environment: null,
      metadata: { minimumAccountLevel: 0 }, eventWindows,
      link: { type: 'br:tournament', code: `tournament_${DISPLAY_ID}`, version: 1 } }],
    templates: THRESHOLDS.map((_, index) => ({ gameId: 'Fortnite', eventTemplateId: windowId(index + 1),
      playlistId: PLAYLIST, matchCap: 0, persistentScoreId: SCORE_ID, scoringRules: rules,
      entryCost: [{ scoreId: SCORE_ID, paymentType: 'persistent', quantity: BUS_FARES[index] }],
      payoutTable: [], liveSessionAttributes: [], clampsToZero: true, onlyScoreTopN: null })),
    scoringRuleSets: { Arena_S13_Solo: rules }, scores: [], leaderboardDefs: [], resolvedWindowLocations: {},
  };
}

// A full address like the other lobby images: the game's redirect sends it to our server.
const ARENA_IMAGE = 'https://fortnite-public-service-prod11.ol.epicgames.com/images/arena_solo_tile.png';

function display(lang) {
  const french = lang === 'fr';
  return { playlist_name: PLAYLIST, _type: 'Tournament Display Info', tournament_display_id: DISPLAY_ID,
    title_line_1: 'ARENA', title_line_2: '',
    short_format_title: 'Solo', long_format_title: 'ARENA',
    flavor_description: french ? 'Deux vrais joueurs minimum. Aucun bot.' : 'At least two real players. No bots.',
    details_description: french ? 'Arène Solo de la saison 13. Les résultats classés nécessitent une validation serveur.'
      : 'Season 13 Arena Solo. Ranked results require server verification.',
    // The game caches lobby images by address: a new image needs a new file name.
    playlist_tile_image: ARENA_IMAGE, tournament_view_background_image: ARENA_IMAGE,
    poster_front_image: '/images/poster_front.png', poster_back_image: '/images/poster_back.png',
    background_left_color: '0C284A', background_right_color: '135580', highlight_color: '50C878' };
}

module.exports = { SEASON, EVENT_ID, PLAYLIST, SCORE_ID, DISPLAY_ID, THRESHOLDS, BUS_FARES, PLACEMENTS,
  ELIMINATION_POINTS, MAX_HYPE, standing, score, events, display, windowId };

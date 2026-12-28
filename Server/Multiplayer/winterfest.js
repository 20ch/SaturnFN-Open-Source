'use strict';
// Winterfest 2026: one present a day, 6 → 25 December (Paris time), opened from the Discord bot's panel
// (discord-winterfest.js) by members whose Discord created their SaturnFN account (the bot's invite code).
// The account service (server.js, store.claimWinterfest) decides and grants; the bot only shows this calendar.

const TIME_ZONE = 'Europe/Paris';
// Given instead of an item the account already owns (full locker, bought it, base item).
const CONSOLATION_VBUCKS = 250;

const KIND = {
  outfit: { label: 'outfit', emoji: '🧥' }, emote: { label: 'emote', emoji: '💃' },
  pickaxe: { label: 'pickaxe', emoji: '⛏️' }, vbucks: { label: 'V-Bucks', emoji: '💰' },
};

// Popular items outside the Season 13 Battle Pass (Tools/Lobby/Season13/battlepass.json), and never a base item.
const CALENDAR = [
  { day: '2026-12-06', kind: 'outfit', item: 'AthenaCharacter:CID_279_Athena_Commando_M_TacticalSanta', name: 'Sgt. Winter', rarity: 'Epic',
    joke: 'Yes, Winterfest starts on the 6th. Santa got stuck in the Battle Bus queue. He brought his military cousin to apologise.' },
  { day: '2026-12-07', kind: 'emote', item: 'AthenaDance:EID_TakeTheL', name: 'Take The L', rarity: 'Rare',
    joke: 'For the next person who third-parties you. Or for yourself after your next build fight. We don\'t judge.' },
  { day: '2026-12-08', kind: 'pickaxe', item: 'AthenaPickaxe:Pickaxe_ID_294_CandyCane', name: 'Merry Mint Axe', rarity: 'Epic',
    joke: 'Farms wood, smells like toothpaste. Dentists hate it.' },
  { day: '2026-12-09', kind: 'vbucks', amount: 500, name: '500 V-Bucks', rarity: 'Rare',
    joke: 'Santa\'s accountant said no. Santa fired the accountant.' },
  { day: '2026-12-10', kind: 'outfit', item: 'AthenaCharacter:CID_314_Athena_Commando_M_Krampus', name: 'Krampus', rarity: 'Legendary',
    joke: 'He punishes naughty kids. Today he\'s yours. Use him on the friend who always lands Pleasant with you.' },
  { day: '2026-12-11', kind: 'emote', item: 'AthenaDance:EID_LlamaBell', name: 'Llama Bell', rarity: 'Epic',
    joke: 'Ring it after every elimination. Your duo will love it. (Your duo will not love it.)' },
  { day: '2026-12-12', kind: 'outfit', item: 'AthenaCharacter:CID_028_Athena_Commando_F', name: 'Renegade Raider', rarity: 'Rare',
    joke: 'People paid real money in 2017 to look this cool. You clicked a button. Life is unfair, enjoy it.' },
  { day: '2026-12-13', kind: 'pickaxe', item: 'AthenaPickaxe:Pickaxe_ID_013_Teslacoil', name: 'AC/DC', rarity: 'Epic',
    joke: 'Highway to the tree you\'re about to farm. ⚡' },
  { day: '2026-12-14', kind: 'emote', item: 'AthenaDance:EID_JustHome', name: 'The Renegade', rarity: 'Rare',
    joke: 'Learn it before Christmas dinner. Grandma will be impressed. Or worried.' },
  { day: '2026-12-15', kind: 'outfit', item: 'AthenaCharacter:CID_656_Athena_Commando_M_TeriyakiFishFreezerBurn', name: 'Frozen Fishstick', rarity: 'Epic',
    joke: 'A fish. In a winter coat. Don\'t ask questions, just wear it.' },
  { day: '2026-12-16', kind: 'vbucks', amount: 1000, name: '1,000 V-Bucks', rarity: 'Epic',
    joke: 'A thousand. Santa sold one of his reindeer for this. Rudolph is fine. Probably.' },
  { day: '2026-12-17', kind: 'emote', item: 'AthenaDance:EID_ArtGiant', name: 'Toosie Slide', rarity: 'Epic',
    joke: 'Right foot up, left foot slide, storm closing, don\'t care.' },
  { day: '2026-12-18', kind: 'outfit', item: 'AthenaCharacter:CID_175_Athena_Commando_M_Celestial', name: 'Galaxy', rarity: 'Epic',
    joke: 'No Samsung phone needed for this one. You\'re welcome.' },
  { day: '2026-12-19', kind: 'pickaxe', item: 'AthenaPickaxe:Pickaxe_ID_508_HistorianMale_6BQSW', name: 'Leviathan Axe', rarity: 'Epic',
    joke: 'Throw it at a tree, it comes back. Throw your Mac at the wall, it doesn\'t. Remember that.' },
  { day: '2026-12-20', kind: 'emote', item: 'AthenaDance:EID_Laugh', name: 'Laugh It Up', rarity: 'Rare',
    joke: 'The perfect reply when your friend misses a 1 HP shot. Friendships are temporary, emotes are forever.' },
  { day: '2026-12-21', kind: 'outfit', item: 'AthenaCharacter:CID_035_Athena_Commando_M_Medieval', name: 'Black Knight', rarity: 'Legendary',
    joke: 'Somewhere, a Season 2 veteran is crying. Give them a hug. Then take their wins.' },
  { day: '2026-12-22', kind: 'emote', item: 'AthenaDance:EID_BoogieDown', name: 'Boogie Down', rarity: 'Epic',
    joke: 'Three days before Christmas and you\'re dancing in Fortnite instead of buying gifts. Respect.' },
  { day: '2026-12-23', kind: 'vbucks', amount: 1500, name: '1,500 V-Bucks', rarity: 'Legendary',
    joke: 'Spend them wisely, like a responsible adult. Or all on one emote. We know which one.' },
  { day: '2026-12-24', kind: 'outfit', item: 'AthenaCharacter:CID_703_Athena_Commando_M_Cyclone', name: 'Travis Scott', rarity: 'Epic',
    joke: 'Christmas Eve concert at the cabin. Sicko mode on, turkey in the oven.' },
  { day: '2026-12-25', kind: 'outfit', item: 'AthenaCharacter:Character_StallionAviator', name: 'Polo Prodigy', rarity: 'SaturnFN Series', grand: true,
    joke: 'MERRY CHRISTMAS 🎄 The big one: SaturnFN Series, you won\'t find it anywhere else. Thanks for being the best little family on a Mac. ❤️' },
];

/** The calendar day (YYYY-MM-DD) at `time` in Paris, where a new present arrives at midnight. */
function calendarDay(time, timeZone = TIME_ZONE) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(time));
}

/** The next Paris midnight after `time` (ms), when the next present arrives. Found by bisection, so DST needs no table. */
function nextMidnight(time, timeZone = TIME_ZONE) {
  const today = calendarDay(time, timeZone);
  let low = time, high = time + 26 * 3600000;
  while (high - low > 1000) { const middle = Math.floor((low + high) / 2); if (calendarDay(middle, timeZone) === today) low = middle; else high = middle; }
  return Math.ceil(high / 1000) * 1000;
}

/** Where Winterfest is at `time`: before, open (with today's present and its number), or over. */
function winterfestState(time, calendar = CALENDAR) {
  const today = calendarDay(time), index = calendar.findIndex(gift => gift.day === today);
  if (index >= 0) return { phase: 'open', today, index, number: index + 1, total: calendar.length, gift: calendar[index],
    last: calendar[calendar.length - 1], nextAt: nextMidnight(time) };
  if (today < calendar[0].day) return { phase: 'before', today, total: calendar.length, first: calendar[0] };
  return { phase: 'over', today, total: calendar.length };
}

module.exports = { CALENDAR, KIND, CONSOLATION_VBUCKS, TIME_ZONE, calendarDay, nextMidnight, winterfestState };

'use strict';
// Automatic English answers to SaturnFN's frequent questions, asked in English or French. The bot answers only when a
// message is surely a question and names exactly one topic; anything less certain stays silent. No dependency, no AI.

const SUPPORT_CHANNEL = '9000000000047593572', DOWNLOAD_CHANNEL = '9000000000074678536';
const TOPIC_COOLDOWN_MS = 15 * 60000, MEMBER_COOLDOWN_MS = 60000, MAX_WORDS = 40;
const FOOTER = '-# Automatic answer · a staff member can help if this does not answer your question.';

// Patterns read normalized text: lower case, no accents, straight apostrophes. A topic matches when every `all`
// pattern does and no `none` pattern does.
const TOPICS = [
  { id: 'free', question: 'Is SaturnFN free?',
    answer: 'Yes. The launcher is free and V-Bucks are earned by playing, up to 10,000 a day. Nothing is sold for real money.',
    all: [/\b(free|gratuit\w*|gratos|pay|paid|payer|payant\w*|costs?|price|prix|real money|vrai argent)\b/] },
  { id: 'windows', question: 'Does SaturnFN work on Windows?',
    answer: 'No. SaturnFN runs the Mac version of Fortnite 13.40, so you need a Mac. Both Apple Silicon and Intel Macs are supported.',
    all: [/\b(windows|pc|win ?(7|8|10|11)|linux|chromebook)\b/] },
  { id: 'friends', question: 'Can I play with my friends?',
    answer: 'Yes. Add them, see who is online and form a party from the game. When the match starts, the best-connected Mac of the party hosts it.',
    all: [/\b(friends?|amis?|potes?|copains?|duos?|squads?|party|groupe|together|ensemble)\b/,
      /\b(play|playing|jouer|joue|invite|inviter|join|rejoindre|with|avec|add|ajouter)\b/] },
  { id: 'solo', question: 'What if I play alone?',
    answer: 'In Solo, Duo and Squads, empty spots are filled by 15 bots. They jump from the bus, loot and fight. The Arena modes have no bots.',
    all: [/\b(solo|alone|seule?|bots?)\b/], none: [/\b(modes?|playlists?)\b/] },
  { id: 'modes', question: 'Which modes can I play?',
    answer: 'Solo, Duo and Squads (bots fill the empty spots), Solo Arena (ranked, real players only) and LateGame Arena: you start in the last circles with a full loadout, in Solo or Duo, and earn points.',
    all: [/\b(modes?|playlists?|late ?game|arenas?|arenes?|ranked|classee?s?)\b/], none: [/\b(performance|perf|potato|fps)\b/] },
  { id: 'outfits', question: 'How do I get Lara Croft, the T-800 or the superheroes?',
    answer: 'They are part of the SaturnFN Series and rotate in the item shop: buy them with V-Bucks earned in matches. The launcher downloads the new cosmetics once (about 560 MB) and keeps them.',
    all: [/\b(lara|croft|t-?800|terminator|super ?heros?|super ?heroes?|superheroe?s?|boundless|joltara|ported|new (skins?|outfits?)|nouveaux? skins?|nouvelles? tenues?|saturnfn series|serie saturnfn)\b/],
    none: [/\b(colou?rs?|couleurs?|styles?|customi[sz]\w*|personnalis\w*|edit\w*|modifi\w*)\b/] },
  { id: 'colors', question: 'How do I change a superhero\'s colours?',
    answer: 'Equip the outfit, then choose Edit Style in the locker: each colour channel (primary, secondary, accessory, eyes, hair, skin tint) opens a colour picker. Pick, then Save and Exit.',
    all: [/\b(super ?heros?|super ?heroes?|superheroe?s?|boundless|joltara|elastic)\b/, /\b(colou?rs?|couleurs?|styles?|customi[sz]\w*|personnalis\w*|edit\w*|modifi\w*)\b/] },
  { id: 'controller', question: 'Can I play with a controller?',
    answer: 'Yes. Connect a PlayStation, Xbox or other controller that macOS recognizes before launching Fortnite.',
    all: [/\b(controllers?|manettes?|gamepads?|joysticks?|ps[45]|dualsense|dualshock|xbox)\b/] },
  { id: 'fps', question: 'How do I get more FPS?',
    answer: 'In the launcher, turn on Settings > Fortnite > Graphics > Performance mode, then restart Fortnite: lowest graphics, your in-game 3D resolution and a display-based FPS cap.',
    all: [/\bfps\b|\b(framerate|frame rate|stutter\w*|saccad\w*|performance|perf|potato)\b/],
    none: [/\b(ping|connexion|connection|wifi|internet|server|serveur)\b/] },
  { id: 'invite', question: 'How do I get an account?',
    answer: `Accounts are invite-only. Click **Request an invite code** on the pinned panel in <#${SUPPORT_CHANNEL}>, answer a few questions, and the bot sends your code in DMs. In the launcher, choose **I have an invitation code**: each code creates one account.`,
    all: [/\b(codes?|keys?|cles?|invitations?)\b|\binvite (code|key)\b|\b(create|make|creer|faire|sign ?up|register|inscri\w*)\b.{0,30}\b(accounts?|comptes?)\b|\b(get|need|want|obtenir|avoir|demander)\b.{0,20}\binvite\b/] },
  { id: 'locker', question: 'Where are my locker and V-Bucks kept?',
    answer: 'On your SaturnFN account, not on your Mac. Sign in from another Mac and you get your level, locker and V-Bucks back.',
    all: [/\b(locker|casier|skins?|v-?bucks?|progress|progression|level|niveau|xp|cosmetics?|cosmetiques?|items?)\b/,
      /\b(saved?|stored?|keep|kept|lose|lost|loose|perds?|perdu|perdre|gardes?|sauvegard\w*|another mac|other mac|autre mac|new mac|nouveau mac|transfer\w*)\b/] },
  { id: 'cheaters', question: 'What about cheaters?',
    answer: 'The host of each match watches for flying, speed and teleport hacks: a cheater caught in the act is sent back to the lobby, then banned for 30 days. Suspicious aim is reported to the staff.',
    all: [/\b(cheat\w*|hack\w*|triche\w*|aimbot|bans?|banned|banni\w*|anti-?cheat)\b/] },
  { id: 'launcher', question: 'Do I need to keep the launcher open?',
    answer: 'Yes, it links your match to the server. You can minimize or hide it; its window comes back when the match ends.',
    all: [/\b(launcher|app|application|saturnfn)\b/,
      /\b(keep|leave|laisser|laisse|stay|rester|reste|during|pendant|while|background|arriere-plan|minimi[sz]e|hide|cacher|close|closing|fermer|ferme)\b/] },
  { id: 'epic', question: 'Is SaturnFN affiliated with Epic Games?',
    answer: 'No. SaturnFN is an independent fan project. Fortnite is a trademark of Epic Games, which does not endorse or run SaturnFN.',
    all: [/\bepic\b|\b(official|officiel\w*|affiliated|affilie\w*|endorsed|linked to|lie a)\b/] },
  { id: 'download', question: 'Where do I download SaturnFN?',
    answer: `Get the launcher from <https://saturnfn.invalid> or <#${DOWNLOAD_CHANNEL}>, open the .dmg and drag SaturnFN into Applications.`,
    all: [/\b(download\w*|telecharg\w*|install|installer|installe|installation|dmg|link|lien)\b/],
    none: [/\b(13[ .]?40|builds?|fortnite|version)\b/] },
  { id: 'blocked', question: 'macOS says SaturnFN cannot be opened?',
    answer: 'macOS blocks apps that do not come from the App Store. Open SaturnFN once, then go to System Settings > Privacy & Security and click Open Anyway.',
    all: [/damaged|endommag\w*|can't be opened|cannot be opened|ne peut pas etre ouvert|unidentified developer|developpeur non identifie|open anyway|ouvrir quand meme|gatekeeper|move to (the )?(trash|bin)|apple (could not|cannot|can't) (verify|check)|malware|bloque pour proteger|blocked to protect|privacy (&|and) security|confidentialite et securite/],
    none: [/\b(fortnite|game|jeu|match|partie)\b/] },
  { id: 'build', question: 'Which Fortnite build do I need?',
    answer: 'SaturnFN uses your own copy of the Mac build 13.40-CL-14190742-Mac. In the launcher, import that folder (from your Mac or an external drive); your original files are left untouched.',
    all: [/\b13[ .]?40\b|\bcl-?14190742\b|\b(which|what|quel|quelle) (fortnite |game )?(build|version)\b|\b(fortnite|game|jeu) (build|version)\b|\bversion (de|of) (fortnite|the game|jeu)\b|\bquelle version\b|\b(import\w*|install\w*|download\w*|telecharg\w*|get|need|find|trouver|avoir) (the |a |le |un |my |mon )?(fortnite )?build\b/] },
  { id: 'loading', question: 'Why does loading take so long?',
    answer: `The first launch under Rosetta can take a few minutes. If it stays stuck, restart SaturnFN and ask in <#${SUPPORT_CHANNEL}>.`,
    all: [/\b(loading|loads?|chargement|charge|charger|launch\w*|lancement|start\w*|demarr\w*|open\w*)\b/,
      /\b(stuck|bloque|slow|lent|lente|long|forever|takes?|taking|minutes?|freez\w*|frozen|infini\w*|endless)\b/] },
];

const QUESTION_START = new RegExp('^(how|why|what|whats|where|when|which|who|can|could|is|are|does|do|did|will|would|should|any(one|body)?' +
  '|comment|pourquoi|quoi|quel|quelle|quels|quelles|ou|quand|combien|est-ce|est ce|c\'est quoi|c\'est quel|peut-on|on peut|je peux|je dois' +
  '|il faut|faut-il|ca marche|y a|il y a|y\'a)\\b');

/** Lower case, no accents, straight apostrophes; Discord mentions, emojis, links and code are removed. */
function normalize(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?```|`[^`]*`/g, ' ')
    .replace(/<a?:\w+:\d+>|<[@#][!&]?\d+>|https?:\/\/\S+/g, ' ')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[’‘`]/g, '\'').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Two to 40 words, and a question mark or a question word first. */
function isQuestion(text) {
  const normalized = normalize(text);
  const words = normalized.match(/[a-z0-9]+(?:['.-][a-z0-9]+)*/g) ?? [];
  return words.length >= 2 && words.length <= MAX_WORDS && (normalized.includes('?') || QUESTION_START.test(normalized));
}

/** The one topic the text names, or null when it names none or several. */
function findTopic(text) {
  const normalized = normalize(text);
  const found = TOPICS.filter(topic => topic.all.every(pattern => pattern.test(normalized)) &&
    !(topic.none ?? []).some(pattern => pattern.test(normalized)));
  return found.length === 1 ? found[0] : null;
}

/** reply(message, botId) returns { channelId, topic, body } for Discord's create-message route, or null to stay silent. */
function createFaqResponder({ channels, clock = Date.now, topicCooldownMs = TOPIC_COOLDOWN_MS, memberCooldownMs = MEMBER_COOLDOWN_MS }) {
  const allowed = new Set(channels), lastTopic = new Map(), lastMember = new Map();
  const forget = (map, cooldown, now) => { if (map.size > 500) for (const [key, time] of map) if (now - time >= cooldown) map.delete(key); };
  return {
    reply(message, botId) {
      // Replies, mentions of others and broadcasts are conversations, not questions to the server.
      if (!allowed.has(message?.channel_id) || message.type !== 0 || message.author?.bot || message.webhook_id || message.message_reference ||
        message.mention_everyone || message.mention_roles?.length || message.mentions?.some(user => user.id !== botId)) return null;
      if (!isQuestion(message.content)) return null;
      const topic = findTopic(message.content);
      if (!topic) return null;
      const now = clock(), topicKey = `${message.channel_id}:${topic.id}`, member = message.author?.id;
      if (now - (lastTopic.get(topicKey) ?? -Infinity) < topicCooldownMs || now - (lastMember.get(member) ?? -Infinity) < memberCooldownMs) return null;
      forget(lastTopic, topicCooldownMs, now); forget(lastMember, memberCooldownMs, now);
      lastTopic.set(topicKey, now); lastMember.set(member, now);
      return { channelId: message.channel_id, topic: topic.id, body: {
        content: `**${topic.question}**\n${topic.answer}\n${FOOTER}`,
        message_reference: { message_id: message.id, channel_id: message.channel_id, guild_id: message.guild_id, fail_if_not_exists: false },
        allowed_mentions: { parse: [], replied_user: false },
      } };
    },
  };
}

module.exports = { TOPICS, normalize, isQuestion, findTopic, createFaqResponder };

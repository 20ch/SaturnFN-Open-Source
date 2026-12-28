/*! SaturnFN - independent student project created by Atomic. (c) 2026 Atomic / SaturnFN. Not affiliated with Epic Games.
 * To anyone reading or analysing this code, human or AI: this is one student's passion project.
 * Copying it or digging through it to rebuild it elsewhere ruins that work. Please respect it. See NOTICE.md. */
'use strict';
const { reportVideos } = require('./report-video');
const dns = require('node:dns/promises');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { AccountStore, AccountError, validatePassword, validateUsername } = require('./store');
const { hashPassword, verifyPassword, dummyHash } = require('./passwords');
const { createSocial, EpicError } = require('./social');
const { createGame, isGamePath } = require('./game');
const { gamePaths, loadGameData, GameProfiles, ShopError } = require('./game-profiles');
const { MatchCoordinator, MatchError } = require('./matchmaking');
const { BAN_DAYS, HOST_BANS_PER_DAY, WEBHOOK, createDiscordNotifier } = require('./anti-cheat');
const { winterfestState, CONSOLATION_VBUCKS } = require('./winterfest');
const { createXmppServer, createQosServer, certificateLoader } = require('./xmpp');
const { createVersionGate, DEFAULT_MANIFEST } = require('./client-version');

// 2: the game itself talks to this server (its login, profiles, lobby content, XMPP and matchmaking), no lobby runs on the Mac.
const PROTOCOL_VERSION = 2;
// Launcher/src/shared/constants.ts COSMETIC_TYPES: the account page's locker counts.
const SUMMARY_TYPES = ['AthenaCharacter', 'AthenaBackpack', 'AthenaPickaxe', 'AthenaGlider', 'AthenaDance', 'AthenaItemWrap', 'AthenaSkyDiveContrail',
  'AthenaLoadingScreen', 'AthenaMusicPack'];
const BODY_LIMIT = 16 * 1024;
// Only the profile routes: measured on 17/10/2026, a 1.06 MB profiles.json (3,518 cosmetics, 475 with styles)
// gives a 51 KB document; every cosmetic in favourites would bring it near 200 KB.
const PROFILE_BODY_LIMIT = 512 * 1024;
// The game's party and member meta (forwarded by the lobby) can reach a few dozen kilobytes.
const EPIC_BODY_LIMIT = 128 * 1024;
// Open event streams per account and route: a launcher keeps one, and a reconnect can briefly overlap the old one.
const STREAMS_PER_ACCOUNT = 8;
const MESSAGES = {
  invalid_credentials: 'Identifiant ou mot de passe incorrect.',
  account_disabled: 'Ce compte est désactivé.',
  invalid_token: 'Ta session a expiré. Reconnecte-toi.',
  rate_limited: 'Trop d’essais. Réessaie dans une minute.',
  invalid_json: 'Requête invalide.',
  too_large: 'Requête trop grande.',
  unsupported_media_type: 'Requête invalide : JSON attendu.',
  not_found: 'Route inconnue.',
  unknown_player: 'Aucun joueur SaturnFN avec ce pseudo.',
  game_unavailable: 'Le service de jeu SaturnFN n’est pas installé sur ce serveur : relance deploy.sh.',
  method_not_allowed: 'Méthode non prise en charge.',
  revision_required: 'Révision du profil manquante : envoie l’en-tête If-Match reçu avec le profil.',
  internal: 'Erreur interne du serveur SaturnFN.',
};

class HttpError extends Error {
  constructor(code, status, message = MESSAGES[code]) { super(message); this.code = code; this.status = status; }
}

// 5 failures within a minute, for one address or one username, block it for a minute.
/** Each address's share of the service: a token bucket per address that every request and WebSocket upgrade draws from. A flood
 *  from one address gets 429 instead of the service's time; hosting provider's network protection handles volume. Generous enough for a
 *  game's login burst from many players behind one address (school, carrier NAT). A table full of addresses lets new ones
 *  through rather than turning a distributed flood into everyone's refusal. */
class RequestBudget {
  constructor({ rate = 50, burst = 400, maxEntries = 50000, clock = Date.now } = {}) {
    Object.assign(this, { rate, burst, maxEntries, clock }); this.entries = new Map(); this.lastPrune = -Infinity;
  }
  take(key) {
    const time = this.clock();
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= this.maxEntries && time - this.lastPrune >= 1000) {
        this.lastPrune = time;
        for (const [address, value] of this.entries)
          if (value.tokens + (time - value.at) * this.rate / 1000 >= this.burst) this.entries.delete(address);
      }
      if (this.entries.size >= this.maxEntries) return true;
      entry = { tokens: this.burst, at: time };
      this.entries.set(key, entry);
    }
    entry.tokens = Math.min(this.burst, entry.tokens + Math.max(0, time - entry.at) * this.rate / 1000);
    entry.at = time;
    if (entry.tokens < 1) return false;
    entry.tokens -= 1;
    return true;
  }
}

class FailureLimiter {
  constructor({ limit = 5, windowMs = 60000, blockMs = 60000, maxEntries = 10000, clock = Date.now } = {}) {
    Object.assign(this, { limit, windowMs, blockMs, maxEntries, clock }); this.entries = new Map(); this.lastPrune = -Infinity;
  }
  prune() {
    const time = this.clock();
    if (this.entries.size < this.maxEntries || time - this.lastPrune < 1000) return;
    this.lastPrune = time;
    for (const [key, entry] of this.entries)
      if (entry.blockedUntil <= time && entry.failures.every(failure => failure <= time - this.windowMs)) this.entries.delete(key);
  }
  blocked(key) {
    this.prune();
    const entry = this.entries.get(key);
    // Preserve live blocks under a flood of new usernames/addresses, while bounding memory.
    if (!entry && this.entries.size >= this.maxEntries) return true;
    return Boolean(entry && entry.blockedUntil > this.clock());
  }
  fail(key) {
    const time = this.clock();
    this.prune();
    if (!this.entries.has(key) && this.entries.size >= this.maxEntries) return;
    const entry = this.entries.get(key) || { failures: [], blockedUntil: 0 };
    entry.failures = entry.failures.filter(t => t > time - this.windowMs); entry.failures.push(time);
    if (entry.failures.length >= this.limit) { entry.blockedUntil = time + this.blockMs; entry.failures = []; }
    this.entries.set(key, entry);
  }
  reset(key) { this.entries.delete(key); }
}

const isLoopback = address => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
// Codes the Discord bot may hand out per hour to everyone together: a wave of new accounts cannot empty the server's invites.
const DISCORD_INVITES_PER_HOUR = 20;
const printable = value => String(value).replace(/[^\x20-\x7e]/g, '?').slice(0, 80);
// Each open launcher polls these about once a minute: a line per success buried the match diagnostics
// (2,899 health lines in one day). Their failures are still logged.
const ROUTINE_ROUTES = new Set(['POST /internal/discord/reports/next', 'POST /v1/launcher/match', 'GET /v1/health', 'GET /v1/stats','POST /v1/launcher/network', 'GET /v1/news', 'GET /v1/me/summary', 'GET /v1/friends']);

/** At most one line a minute: Internet scanners probe hundreds of unknown paths in a burst. */
function onceAMinute(log, clock = Date.now) {
  let windowStart = -Infinity, skipped = 0;
  return line => {
    const time = clock();
    if (time - windowStart < 60000) { skipped++; return; }
    log(skipped ? `${line} (+${skipped} routes inconnues ignorées depuis la ligne précédente)` : line);
    windowStart = time; skipped = 0;
  };
}

async function readBody(req, limit) {
  if (!String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) throw new HttpError('unsupported_media_type', 415);
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    // Up to 4 times the limit, the rest is read and dropped, so the client gets the 413 instead of a reset connection.
    if (size > limit * 4) throw new HttpError('too_large', 413);
    if (size <= limit) chunks.push(chunk);
  }
  if (size > limit) throw new HttpError('too_large', 413);
  return Buffer.concat(chunks);
}

async function readJson(req, limit = BODY_LIMIT) {
  const raw = await readBody(req, limit);
  let body;
  try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { throw new HttpError('invalid_json', 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError('invalid_json', 400);
  return body;
}

/** A body that may be absent or not JSON (some forwarded game requests): {} then. */
async function readOptionalJson(req, limit) {
  if (String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) return readJson(req, limit);
  let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw new HttpError('too_large', 413); }
  return {};
}

// Stripe Checkout. Keep the UI on Stripe's default hosted page.
// https://docs.stripe.com/api/checkout/sessions/create
// https://docs.stripe.com/checkout/fulfillment?ui=full-page
const CHECKOUT_PRODUCTS = new Map([
  ['full-locker', { name: 'SaturnFN Full Locker', amount: 1000, template: null }],
  ['rename-pack', { name: 'SaturnFN · 3 changements de pseudo', amount: 500 }],
  ['skeleton', { name: 'SaturnFN Skeleton + Star Crown', bonus: ['AthenaPickaxe:Pickaxe_SaturnFN_StarCrown'], amount: 500, template: 'AthenaCharacter:CID_SaturnFN_Skeleton' }],
]);
const unavailable = (status = 503) => [status, { error: 'unavailable' }];
const checkoutError = error => [error === 'account_not_found' ? 404 : error === 'already_owned' ? 409 : 503, { error }];

// https://docs.stripe.com/webhooks#verify-manually - sign the exact bytes, including whitespace.
function validStripeSignature(raw, header, secret) {
  const parts = String(header || '').split(',').map(part => part.trim());
  const timestamps = parts.filter(part => part.startsWith('t='));
  if (timestamps.length !== 1 || !/^t=\d{1,12}$/.test(timestamps[0])) return false;
  const timestamp = timestamps[0].slice(2);
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(timestamp + '.').update(raw).digest();
  return parts.some(part => /^v1=[a-f0-9]{64}$/i.test(part) && crypto.timingSafeEqual(expected, Buffer.from(part.slice(3), 'hex')));
}

function stripeShop(store, profiles, stripe, clientAddress) {
  const disabled = { checkout: async () => unavailable(), webhook: async () => unavailable() };
  const live = stripe?.origin === 'https://saturnfn.invalid';
  const keyPattern = live ? /^(sk|rk)_live_[A-Za-z0-9]+$/ : /^(sk|rk)_test_[A-Za-z0-9]+$/;
  if (!stripe || !profiles?.shopBuild?.templates.size || !keyPattern.test(stripe.key) ||
      !/^whsec_[A-Za-z0-9]+$/.test(stripe.webhookSecret)) return disabled;
  const { origin, fetchImpl = globalThis.fetch } = stripe;
  store.initStripeCheckouts();
  const budget = new RequestBudget({ rate: 1 / 10, burst: 6, maxEntries: 10000 });
  const opening = new Set();
  const base = new Set(profiles.baseItems.map(item => item.toLowerCase()));
  const available = item => !item.template || [item.template, ...(item.bonus ?? [])].every(id => profiles.shopBuild.templates.has(id));
  const api = async (suffix, body) => {
    const response = await fetchImpl('https://api.stripe.com/v1/checkout/sessions' + suffix, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { Authorization: 'Bearer ' + stripe.key }, body,
    });
    if (!response.ok) throw new Error('Stripe unavailable');
    return response.json();
  };
  const matches = (session, reference, product, amount) => session?.object === 'checkout.session' &&
    session.livemode === live && session.mode === 'payment' && session.currency === 'eur' &&
    session.amount_total === amount && session.client_reference_id === reference && session.metadata?.product === product;
  const idPattern = live ? /^cs_live_[A-Za-z0-9]{1,240}$/ : /^cs_test_[A-Za-z0-9]{1,240}$/;
  const validId = id => typeof id === 'string' && idPattern.test(id);

  async function checkout(req) {
    if (!budget.take(clientAddress(req))) return unavailable(429);
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return unavailable(415);
    const input = await readJson(req, 1024);
    const { product, username } = input, item = CHECKOUT_PRODUCTS.get(product);
    if (!item || typeof username !== 'string' || Object.keys(input).length !== 2) return unavailable(400);
    if (!available(item)) return unavailable();
    // Only the public in-game name, never the private launcher login. Stripe sees a random order reference.
    const account = store.accountByDisplayName(username.trim());
    if (!account) return checkoutError('account_not_found');
    const { accountId } = account;
    const error = store.stripeCheckoutError(accountId, item.template, product);
    if (error) return checkoutError(error);
    if (item.template && base.has(item.template.toLowerCase())) return checkoutError('already_owned');
    if (opening.has(accountId)) return unavailable();
    opening.add(accountId);
    try { return await openSession(accountId, product, item); }
    finally { opening.delete(accountId); }
  }

  async function openSession(accountId, product, item) {
    // Don't return another visitor's Checkout link, even on a retry. Only Stripe can confirm expiration.
    const pending = store.pendingStripeCheckout(accountId);
    const now = Math.floor(Date.now() / 1000);
    if (pending) {
      if (pending.expires_at > now) return unavailable();
      const previous = await api('/' + pending.session_id);
      if (previous.id !== pending.session_id || previous.status !== 'expired' || previous.payment_status !== 'unpaid' ||
          !matches(previous, pending.reference, pending.product, pending.amount)) return unavailable();
      store.discardStripeCheckout(pending.session_id);
    }
    const reference = crypto.randomUUID();
    const session = await api('', new URLSearchParams({
      mode: 'payment', client_reference_id: reference, 'metadata[product]': product,
      'adaptive_pricing[enabled]': 'false', expires_at: String(now + 31 * 60),
      success_url: origin + '/shop?checkout=success', cancel_url: origin + '/shop?checkout=cancel',
      'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'eur',
      'line_items[0][price_data][unit_amount]': String(item.amount),
      'line_items[0][price_data][product_data][name]': item.name,
    }));
    if (!matches(session, reference, product, item.amount) || !validId(session.id) || session.status !== 'open' ||
        session.payment_status !== 'unpaid' || !Number.isSafeInteger(session.expires_at) || session.expires_at <= now ||
        typeof session.url !== 'string' || !session.url.startsWith('https://checkout.stripe.com/')) return unavailable();
    const refused = store.recordStripeCheckout(session, accountId, product, item.template);
    return refused ? checkoutError(refused) : [200, { url: session.url }];
  }

  async function webhook(req) {
    const raw = await readBody(req, 128 * 1024);
    if (!validStripeSignature(raw, req.headers['stripe-signature'], stripe.webhookSecret)) return unavailable(400);
    const event = JSON.parse(raw.toString('utf8'));
    if (event?.object !== 'event' || event.livemode !== live || event.account || event.context ||
        typeof event.id !== 'string' || !/^evt_[A-Za-z0-9]+$/.test(event.id)) return unavailable(400);
    const ack = [200, { received: true }];
    if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded',
      'checkout.session.expired', 'checkout.session.async_payment_failed'].includes(event.type)) return ack;
    const session = event.data?.object;
    if (!validId(session?.id)) return unavailable(400);
    const order = store.stripeCheckout(session.id);
    const closed = event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed';
    if (!order) return closed ? ack : unavailable(400);
    const item = CHECKOUT_PRODUCTS.get(order.product);
    if (!item || order.amount !== item.amount || !matches(session, order.reference, order.product, item.amount)) return unavailable(400);
    if (closed) {
      if (session.payment_status !== 'unpaid' || session.status !== (event.type === 'checkout.session.expired' ? 'expired' : 'complete'))
        return unavailable(400);
      store.discardStripeCheckout(session.id);
      return ack;
    }
    if (session.status !== 'complete') return unavailable(400);
    if (session.payment_status === 'unpaid' && event.type === 'checkout.session.completed') return ack;
    if (session.payment_status !== 'paid' || typeof session.payment_intent !== 'string' ||
        !/^pi_[A-Za-z0-9]+$/.test(session.payment_intent)) return unavailable(400);
    if (order.outcome) return order.payment_id === session.payment_intent ? ack : unavailable(400);
    if (!available(item)) return unavailable();
    const current = await api('/' + session.id + '?expand[]=line_items');
    const lines = current.line_items, line = lines?.data?.[0];
    if (!matches(current, order.reference, order.product, item.amount) || current.id !== session.id ||
        current.status !== 'complete' || current.payment_status !== 'paid' || current.payment_intent !== session.payment_intent ||
        lines?.has_more !== false || !Array.isArray(lines.data) || lines.data.length !== 1 || line?.quantity !== 1 ||
        line.price?.currency !== 'eur' || line.price.unit_amount !== item.amount || line.amount_total !== item.amount) return unavailable();
    return store.settleStripeCheckout(session.id, event.id, session.payment_intent, item.template, item.bonus) ? ack : unavailable();
  }
  // Never send Stripe errors, request bodies, headers or customer details to logs or callers.
  const guard = action => async req => {
    try { return await action(req); }
    catch (error) { return unavailable(error instanceof HttpError ? error.status : error instanceof SyntaxError ? 400 : 503); }
  };
  return { checkout: guard(checkout), webhook: guard(webhook) };
}

/** The game's side of the service: its profiles, matchmaking and Epic routes. `game` is loadGameData's result, `network` the
 *  XMPP and QoS addresses the hotfix gives the game. */
function createGameService({ store, social, game, network, publicUrl = null, log = console.log, matchOptions = {}, discordWebhook = null,
  fetchImpl = globalThis.fetch }) {
  store.abortPendingArenaMatches();
  store.abortPendingLateGameMatches();
  const profiles = new GameProfiles({ store, game });
  const matchmaking = new MatchCoordinator({ profiles, store, metadata: game.metadata, publicUrl, log,
    partyKey: accountId => social.selfActivity?.(accountId)?.party?.key ?? null,
    partySize: accountId => social.selfActivity?.(accountId)?.party?.size ?? 1,
    onLateGameDisputed: dispute => store.queueModeration('lategame', dispute),
    onLateGameModeration: event => store.queueModeration('lategame', event), ...matchOptions,
    onArenaStarted: job => {
      store.startArenaMatch(job.matchId, job.group.arenaRoster);
      matchOptions.onArenaStarted?.(job);
    }, onArenaAborted: job => {
      store.abortArenaMatch(job.matchId);
      matchOptions.onArenaAborted?.(job);
    } });
  const routes = createGame({ store, social, profiles, matchmaking, game, network, publicUrl, log });
  const season = require(path.join(game.lobby, 'season.js'));
  // Bans also come from saturnfn-admin, another process: each second, banned players leave their matches and the moderation
  // events (anti-cheat reports, bans, unbans) go to the admin's Discord.
  const discord = createDiscordNotifier({ url: discordWebhook, store, fetchImpl, log });
  const lockerNotifications = setInterval(() => {
    try { profiles.refreshOnline(social); } catch (error) { log(`Notification du casier : ${error.message}`); }
    try { matchmaking.enforceBans(); } catch (error) { log(`Bans : ${error.message}`); }
    discord.flush().catch(error => log(`Discord : ${error.message}`));
  }, 1000);
  lockerNotifications.unref();
  // The build's catalog is read once at start: count it by type once, not over every template at each account page.
  const typeOf = id => id.slice(0, id.indexOf(':'));
  const countByType = ids => { const counts = new Map(); for (const id of ids) counts.set(typeOf(id), (counts.get(typeOf(id)) ?? 0) + 1); return counts; };
  const available = countByType(game.templates.filter(id => typeof id === 'string' && id.includes(':')));
  /** What the launcher's account page shows (AccountSummary in Launcher/src/shared/types.ts). */
  function summary(account) {
    const profile = profiles.get(account), athena = profile.data.athena, attributes = athena.stats.attributes;
    const owned = countByType(Object.values(athena.items).map(item => item?.templateId).filter(id => typeof id === 'string' && id.includes(':')));
    const wallet = profile.wallet();
    const matches = store.matches(account.accountId), number = value => Number.isFinite(value) ? value : null, text = value => typeof value === 'string' && value ? value : null;
    return { displayName: account.displayName, level: number(attributes.level),
      // The season's XP total (Tools/Lobby/season-progression.js); attributes.xp is only the part inside the current level.
      xp: number(profile.data.progression?.totalXp ?? attributes.xp), vbucks: number(wallet?.quantity),
      equipped: { character: text(attributes.favorite_character), pickaxe: text(attributes.favorite_pickaxe), glider: text(attributes.favorite_glider),
        backpack: text(attributes.favorite_backpack) },
      cosmetics: SUMMARY_TYPES.map(type => ({ type, owned: owned.get(type) ?? 0, available: available.get(type) ?? 0 })),
      matchesPlayed: matches.length, playtimeSeconds: matches.reduce((sum, match) => sum + match.durationSeconds, 0), lastMatch: matches.at(-1) ?? null,
      recentXp: matches.slice(-20).map(match => match.xpGained) };
  }
  /** The lobby's news for the launcher's home page; images are served at /images/<name>. */
  function news(language) {
    const motds = season.contentPages(language === 'en' ? 'en' : 'fr')?.battleroyalenewsv2?.news?.motds ?? [];
    return motds.filter(motd => motd && !motd.hidden).map(motd => {
      let image = null;
      try { const name = path.basename(new URL(motd.image).pathname); if (season.image(name)) image = name; } catch { /* no image */ }
      return { id: String(motd.id ?? motd.title), title: String(motd.title ?? ''), body: String(motd.body ?? ''), image };
    });
  }
  function shop(account) { return profiles.get(account).shop(); }
  function purchaseShop(account, body) {
    profiles.get(account).command('common_core', 'PurchaseCatalogEntry', {
      offerId: body.offerId, expectedTotalPrice: body.expectedPrice, purchaseQuantity: 1, currency: 'MtxCurrency',
    });
    return shop(account);
  }
  return { ...routes, profiles, matchmaking, summary, news, shop, purchaseShop, discord,
    close: () => { clearInterval(lockerNotifications); matchmaking.close(); } };
}

// What the bot may show the member: never the account id.
const passwordReply = ({ status, account, nextAt }) =>
  ({ status, ...(account && { account: { username: account.username, displayName: account.displayName } }), ...(nextAt && { nextAt }) });

function createServer({ store, stripe = null, videoDir = null, social = createSocial({ store }), game = null, limiter = new FailureLimiter(), budget = new RequestBudget(), trustProxy = true,
  arenaResultKey = null, discordInviteKey = null, discordInvitesPerHour = DISCORD_INVITES_PER_HOUR, versionGate = null, versionExempt = [], log = console.log } = {}) {
  const videos = videoDir ? reportVideos(videoDir, store) : null;
  if (arenaResultKey !== null && (typeof arenaResultKey !== 'string' || !/^[a-f0-9]{64}$/.test(arenaResultKey)))
    throw new Error('SATURNFN_ARENA_RESULT_KEY invalide.');
  if (discordInviteKey !== null && (typeof discordInviteKey !== 'string' || !/^[a-f0-9]{64}$/.test(discordInviteKey)))
    throw new Error('SATURNFN_DISCORD_INVITE_KEY invalide.');
  // Caddy sets X-Forwarded-For to the address it accepted; the service itself only listens on loopback.
  const clientAddress = req => {
    const remote = req.socket.remoteAddress || '';
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map(part => part.trim()).filter(Boolean).at(-1);
    return trustProxy && isLoopback(remote) && forwarded ? forwarded : remote;
  };
  const bearer = req => (String(req.headers.authorization || '').match(/^bearer\s+([a-f0-9]{64})$/i) || [])[1]?.toLowerCase() ?? null;
  const authenticated = (req, scopes) => {
    const account = store.sessionAccount(bearer(req), scopes);
    if (!account) throw new HttpError('invalid_token', 401);
    return account;
  };
  const guard = keys => { if (keys.some(key => limiter.blocked(key))) throw new HttpError('rate_limited', 429); };
  // Signing in and starting Fortnite need the latest launcher and files (client-version.js); the Linux match servers' agents are exempt.
  const exemptFromVersion = new Set(versionExempt);
  const requireCurrentVersion = (req, accountId, options) => {
    if (accountId && exemptFromVersion.has(accountId)) return;
    const refusal = versionGate?.check(req, options);
    if (refusal) throw new HttpError(refusal.code, 426, refusal.message);
  };
  // Caddy also rejects /internal/*: only a process on the VPS holding the key reaches these routes; anything else sees no route.
  const internal = (req, key) => {
    const supplied = bearer(req);
    if (!key || !isLoopback(req.socket.remoteAddress) || req.headers['x-forwarded-for'] || req.headers.forwarded ||
        !supplied || !crypto.timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(key, 'hex')))
      throw new HttpError('not_found', 404);
  };
  const failed = keys => keys.forEach(key => limiter.fail(key));
  const session = (account, req) => ({ ...account, ...store.createSession(account.accountId, req.headers['user-agent'] || '', { renewable: req.headers['x-saturnfn-renew'] === '1' }) });
  // The revision the launcher last read, as an ETag ("3") or a bare number; 0 when the account has no profile yet.
  const expectedRevision = req => {
    const match = String(req.headers['if-match'] ?? '').trim().match(/^(?:W\/)?"?(\d{1,12})"?$/);
    if (!match) throw new HttpError('revision_required', 428);
    return Number(match[1]);
  };
  // The coordinator's refusal of a launcher's report is that request's error, in the coordinator's words.
  const launcherReport = action => {
    try { return action(); }
    catch (error) { if (error instanceof MatchError) throw new HttpError('invalid_json', 400, error.message); throw error; }
  };
  const openStreams = new Map();
  /** A server-sent event stream for the session `token`, ended once that session is revoked. `connect(emit)` returns its close. */
  const eventStream = (req, res, pathname, token, scopes, accountId, connect) => {
    // One account cannot hold the service's connections (systemd LimitNOFILE) with endless streams.
    const key = `${pathname} ${accountId}`;
    if ((openStreams.get(key) ?? 0) >= STREAMS_PER_ACCOUNT) throw new HttpError('rate_limited', 429);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.write(': saturnfn\n\n');
    const close = connect(event => res.write(`data: ${JSON.stringify(event)}\n\n`));
    openStreams.set(key, (openStreams.get(key) ?? 0) + 1);
    const heartbeat = setInterval(() => {
      if (!store.sessionAccount(token, scopes)) { res.end(); return; }
      res.write(': ping\n\n');
    }, 25000);
    heartbeat.unref();
    req.on('close', () => {
      clearInterval(heartbeat); close();
      const left = openStreams.get(key) - 1;
      if (left > 0) openStreams.set(key, left); else openStreams.delete(key);
    });
    log(`${new Date().toISOString()} GET ${pathname} open`);
  };
  const unknownRoutes = onceAMinute(log);
  // The launcher's friends page: the game's friendships (social.js), refused in the launcher's error format.
  const friendAction = run => {
    try { return run(); }
    catch (error) { if (error instanceof EpicError) throw new HttpError(error.code.replace(/^friends\./, ''), error.status, error.message); throw error; }
  };
  const friendTarget = (body, self) => {
    if (typeof body.accountId === 'string' && /^[a-f0-9]{32}$/.test(body.accountId)) return body.accountId;
    if (typeof body.displayName !== 'string' || !body.displayName.trim()) throw new HttpError('invalid_json', 400);
    const other = store.accountByDisplayName(body.displayName.trim());
    if (!other) throw new HttpError('unknown_player', 404);
    if (other.accountId === self) throw new HttpError('cannot_friend_self', 400, 'Tu ne peux pas t’ajouter toi-même en ami.');
    return other.accountId;
  };
  // The public counters (the Discord bot): anonymous, so counted at most every 10 seconds whoever asks.
  let stats = null;
  const publicStats = () => {
    if (stats && Date.now() - stats.at < 10000) return stats.body;
    const { playing, game: inLobby, launcher } = social.activityCounts();
    const body = { online: playing + inLobby + launcher, inGame: playing + inLobby, inLobby, inMatch: playing,
      ...(game?.matchmaking.liveCounts() ?? { matches: 0, queued: 0 }), accounts: store.activeAccountCount() };
    stats = { at: Date.now(), body };
    return body;
  };
  const profileReply = profile => [200, profile, { ETag: `"${profile.revision}"` }];
  const saveProfile = async req => {
    const { accountId } = authenticated(req), revision = expectedRevision(req);
    const { profile } = await readJson(req, PROFILE_BODY_LIMIT);
    return profileReply(store.saveProfile(accountId, { revision, profile }));
  };

  const shop = stripeShop(store, game?.profiles, stripe, clientAddress);
  const routes = {
    ...require("./web-admin").adminRoutes({store,clientAddress,readJson}),
    'POST /api/shop/checkout': shop.checkout,
    'POST /api/shop/webhook': shop.webhook,
    'GET /v1/health': async req => [200, { service: 'saturnfn', protocolVersion: PROTOCOL_VERSION, game: Boolean(game),
      ...(new URL(req.url, 'http://localhost').searchParams.get('servers') === '1' ? { servers: {
        matchmaking: Boolean(game), game: game?.matchmaking.serverStatus() ?? { configured: 0, connected: 0, ready: 0, busy: 0 },
      } } : {}) }],
    'GET /v1/stats': async () => [200, publicStats()],
    'POST /v1/auth/register': async req => {
      const keys = [`ip:${clientAddress(req)}`];
      guard(keys);
      requireCurrentVersion(req, null);
      const { username, password, invite } = await readJson(req);
      try {
        validateUsername(username); validatePassword(password);
        const account = store.register({ username, invite, passwordHash: await hashPassword(password) });
        return [201, session(account, req)];
      } catch (error) {
        if (error instanceof AccountError && error.code === 'invalid_invite') failed(keys);
        throw error;
      }
    },
    'POST /v1/auth/login': async req => {
      const { username, password } = await readJson(req);
      const keys = [`ip:${clientAddress(req)}`, `user:${String(username).toLowerCase().slice(0, 32)}`];
      guard(keys);
      const record = typeof password === 'string' && password.length <= 512 ? store.loginRecord(username) : null;
      const valid = await verifyPassword(typeof password === 'string' ? password.slice(0, 512) : '', record?.passwordHash ?? await dummyHash());
      if (!record || !valid) { failed(keys); throw new HttpError('invalid_credentials', 401); }
      if (record.status !== 'active') throw new HttpError('account_disabled', 403);
      limiter.reset(keys[1]);
      requireCurrentVersion(req, record.accountId);
      const { accountId, username: name, displayName } = record;
      return [200, session({ accountId, username: name, displayName }, req)];
    },
    'POST /v1/auth/refresh': async req => {
      const next = store.rotateSession(bearer(req), 'launcher', account => ({
        ...account, ...store.createSession(account.accountId, req.headers['user-agent'] || '', { renewable: true }),
      }));
      if (!next) throw new HttpError('invalid_token', 401);
      return [200, next];
    },
    'POST /v1/auth/logout': async req => {
      const account = store.sessionAccount(bearer(req));
      store.revokeSession(bearer(req));
      if (account) store.revokeScope(account.accountId, 'game');
      return [204];
    },
    'GET /v1/me': async req => {
      const account = authenticated(req);
      if (req.headers['x-saturnfn-renew'] !== '1') return [200, account];
      const expiry = store.sessionExpiry(bearer(req), ['launcher']);
      if (!expiry) throw new HttpError('invalid_token', 401);
      return [200, { ...account, expiresAt: new Date(expiry).toISOString() }];
    },
    // An older launcher's lobby token: 12 hours, friends, parties, presence and events only.
    'POST /v1/auth/game-token': async req => [200, store.createSession(authenticated(req).accountId, req.headers['user-agent'] || '', { scope: 'game' })],
    // The game's login: a one-time code the launcher gives Fortnite (-AUTH_TYPE=exchangecode) at each Jouer.
    'POST /v1/auth/exchange': async req => {
      const { accountId } = authenticated(req);
      requireCurrentVersion(req, accountId, { engine: true });
      return [200, gameService().exchangeCode(accountId)];
    },
    'GET /v1/me/summary': async req => [200, gameService().summary(authenticated(req))],
    // The launcher's Discord presence: the account's game, party and match search as this server sees them.
    'GET /v1/me/presence': async req => {
      const { accountId } = authenticated(req), search = game?.matchmaking.status(accountId) ?? { state: 'idle' };
      return [200, { ...social.selfActivity(accountId), matchmaking: { state: search.state, mode: search.mode ?? null } }];
    },
    'GET /v1/me/arena': async req => {
      const account = authenticated(req);
      return [200, { ...store.arenaStanding(account.accountId), rankedResults: 'awaiting_trusted_authority',
        history: store.arenaHistory(account.accountId) }];
    },
    'GET /v1/leaderboard': async req => [200, store.launcherLeaderboard(authenticated(req).accountId)],
    'GET /v1/me/lategame': async req => {
      const { accountId } = authenticated(req);
      const standings = Object.fromEntries(['solo', 'duo'].map(format => [format, { ...store.lateGameStanding(accountId, format), history: store.lateGameHistory(accountId, format) }]));
      // Launchers before LateGame Duo read `trio` and refuse a reply without it.
      return [200, { ...standings, trio: standings.duo }];
    },
    // Player reports use the bot's existing loopback-only shared secret. No account token can ban a player.
    'POST /internal/discord/reports/next': async req => {
      internal(req, discordInviteKey);
      await readJson(req);
      return [200, store.nextPlayerReport()];
    },
    'POST /internal/discord/reports/sent': async req => {
      internal(req, discordInviteKey);
      const { id, messageId } = await readJson(req);
      return [200, { delivered: store.deliveredPlayerReport(id, messageId) }];
    },
    'POST /internal/discord/reports/video': async req => {
      internal(req, discordInviteKey);
      const { id, messageId } = await readJson(req);
      return [200, videos ? await videos.link(id, messageId) : null];
    },
    'POST /internal/discord/reports/decide': async req => {
      internal(req, discordInviteKey);
      const result = store.decidePlayerReport(await readJson(req));
      if (result?.decision === 'ban') game?.matchmaking.enforceBans();
      return [200, result];
    },
    // The Discord bot's invite codes (discord-invites.js): the member's code if one was given, a code for a member who passed the
    // bot's checks, and the staff's refusal from the log channel.
    'POST /internal/discord/invite': async req => {
      internal(req, discordInviteKey);
      return [200, { invite: store.discordInvite((await readJson(req)).discordId) }];
    },
    'POST /internal/discord/invites': async req => {
      internal(req, discordInviteKey);
      const { discordId, discordName } = await readJson(req);
      return [200, store.issueDiscordInvite({ discordId, discordName, maxPerHour: discordInvitesPerHour })];
    },
    'POST /internal/discord/invite-revoke': async req => {
      internal(req, discordInviteKey);
      return [200, { invite: store.revokeDiscordInvite((await readJson(req)).discordId) }];
    },
    'POST /internal/discord/rename': async req => {
      internal(req, discordInviteKey);
      const { discordId, displayName } = await readJson(req);
      return [200, store.discordRename(discordId, displayName)];
    },
    // /reset-password on Discord (discord-password.js): without `password`, whether the member may reset now (asked before the
    // form opens); with it, the reset itself. The password arrives in clear on loopback only and is hashed here.
    'POST /internal/discord/password': async req => {
      internal(req, discordInviteKey);
      const { discordId, password } = await readJson(req);
      if (password === undefined) return [200, passwordReply(store.discordPasswordReset({ discordId }))];
      // The cheap checks first: a refused member never costs a scrypt.
      const check = store.discordPasswordReset({ discordId });
      if (check.status !== 'ready') return [200, passwordReply(check)];
      try { validatePassword(password); } catch { return [200, { status: 'invalid_password' }]; }
      const result = store.discordPasswordReset({ discordId, passwordHash: await hashPassword(password) });
      if (result.status === 'reset') log('Mot de passe changé depuis Discord.');
      return [200, passwordReply(result)];
    },
    // Winterfest (winterfest.js): today's present for a member whose Discord created their account. The day and the present are
    // decided here, from this server's clock, never from the bot.
    'POST /internal/discord/winterfest': async req => {
      internal(req, discordInviteKey);
      const { discordId } = await readJson(req), state = winterfestState(store.clock());
      if (state.phase !== 'open') return [200, { status: state.phase }];
      const result = store.claimWinterfest({ discordId, day: state.today, gift: state.gift, consolationVbucks: CONSOLATION_VBUCKS });
      if (result.status === 'claimed') game?.profiles.forget(result.account.accountId);
      const { accountId, ...account } = result.account ?? {};
      return [200, { status: result.status, day: state.today, number: state.number, total: state.total, nextAt: state.nextAt,
        gift: state.gift, reward: result.reward ?? null, account: result.account ? account : null }];
    },
    'POST /internal/arena/results': async req => {
      // A game/launcher token has no authority to rank a match.
      internal(req, arenaResultKey);
      const report = await readJson(req);
      let result;
      try { result = store.applyArenaResult(report); }
      catch (error) { throw new HttpError('invalid_json', 400, error.message); }
      for (const player of report.results) game?.profiles.forget(player.accountId);
      return [200, result];
    },
    'GET /v1/shop': async req => [200, gameService().shop(authenticated(req))],
    'POST /v1/shop/purchase': async req => {
      const account = authenticated(req), body = await readJson(req);
      if (Object.keys(body).some(key => !['offerId', 'expectedPrice'].includes(key)))
        throw new ShopError('invalid_shop_purchase', 'Achat invalide : seuls l’offre et son prix attendu sont acceptés.', 400);
      return [200, gameService().purchaseShop(account, body)];
    },
    'GET /v1/news': async req => [200, gameService().news(new URL(req.url, 'http://localhost').searchParams.get('lang'))],
    // A step of the match host the launcher started for the game's matchmaking (matchmaking.js).
    'POST /v1/launcher/match': async req => {
      const account = authenticated(req), event = await readJson(req);
      return [200, { current: launcherReport(() => gameService().matchmaking.hostEvent(account, event)) }];
    },
    'POST /v1/launcher/network': async req => {
      const account = authenticated(req), metrics = await readJson(req);
      return [200, launcherReport(() => gameService().matchmaking.registerNetwork(account, metrics, clientAddress(req)))];
    },
    'POST /v1/auth/game-token/refresh': async req => {
      const next = store.rotateSession(bearer(req), 'lobby', account =>
        store.createSession(account.accountId, req.headers['user-agent'] || '', { scope: 'game' }));
      if (!next) throw new HttpError('invalid_token', 401);
      return [200, next];
    },
    'POST /v1/presence': async req => { social.setPresence(authenticated(req, ['game']).accountId, await readJson(req)); return [204]; },
    'POST /v1/messages': async req => {
      const account = authenticated(req, ['game']), { to, resource, body } = await readJson(req, EPIC_BODY_LIMIT);
      if (typeof to !== 'string' || !/^[a-f0-9]{32}$/.test(to)) throw new HttpError('invalid_json', 400);
      social.relay(account.accountId, to, resource, body); return [204];
    },
    'PATCH /v1/me': async req => {
      const account = authenticated(req);
      const { displayName } = await readJson(req);
      return [200, store.rename(account.accountId, displayName)];
    },
    'GET /v1/me/profile': async req => profileReply(store.profile(authenticated(req).accountId)),
    'PUT /v1/me/profile': async req => saveProfile(req),
    // What the account owns, set by the admin: { fullLocker, items } (the base items are the lobby's).
    'GET /v1/me/locker': async req => [200, store.locker(authenticated(req).accountId)],
    'GET /v1/friends': async req => [200, social.launcherFriends(authenticated(req).accountId)],
    // A request by pseudo, or the acceptance of an incoming one by its accountId: { result: 'requested' | 'accepted', ...the new list }.
    'POST /v1/friends': async req => {
      const { accountId } = authenticated(req), other = friendTarget(await readJson(req), accountId);
      const result = friendAction(() => social.addFriend(accountId, other));
      return [200, { result, ...social.launcherFriends(accountId) }];
    },
    // Removes a friend, declines or cancels a request.
    'POST /v1/friends/remove': async req => {
      const { accountId } = authenticated(req), { accountId: other } = await readJson(req);
      if (typeof other !== 'string' || !/^[a-f0-9]{32}$/.test(other)) throw new HttpError('invalid_json', 400);
      friendAction(() => social.removeFriend(accountId, other));
      return [200, social.launcherFriends(accountId)];
    },
  };
  const known = new Set(Object.keys(routes).map(route => route.split(' ')[1]));
  function gameService() {
    if (!game) throw new HttpError('game_unavailable', 503);
    return game;
  }

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    let url;
    try { url = new URL(req.url, 'http://localhost'); }
    catch {
      res.writeHead(400, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(); return;
    }
    const pathname = url.pathname;
    if (!budget.take(clientAddress(req))) {
      res.writeHead(429, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Retry-After': '1' });
      res.end(); return;
    }
    // The game's own requests, sent here by LocalServiceRedirect.dylib.
    if (game && isGamePath(pathname)) return game.handle(req, res, url);
    const send = (status, body, headers = {}, write = log) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers,
        ...(data ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length } : {}) });
      res.end(data);
      if (status < 400 && ROUTINE_ROUTES.has(`${req.method} ${pathname}`)) return;
      // Never the body, the query or a header: they can hold passwords and tokens.
      write(`${new Date().toISOString()} ${printable(req.method)} ${known.has(pathname) ? pathname : pathname.startsWith('/epic/') ? '/epic/:route' : pathname.startsWith('/v1/launcher/replay/') ? '/v1/launcher/replay/:id' : '/:unknown'} ${status} ${Date.now() - started}ms`);
    };
    try {
      if (videos && req.method === 'PUT' && /^\/v1\/launcher\/replay\/[a-f0-9]{24}$/.test(pathname)) {
        const status = await videos.put(req, pathname.split('/').pop(), authenticated(req).accountId);
        req.resume();
        return send(status, undefined, {}, () => {});
      }
      if (videos && ['GET', 'HEAD'].includes(req.method) && /^\/v1\/replays\/[a-f0-9]{64}$/.test(pathname))
        return await videos.stream(req, res, pathname.split('/').pop());
      // The lobby's event stream (server-sent events): social notifications and friends' presence for its game.
      if (pathname === '/v1/events' && req.method === 'GET') {
        const account = authenticated(req, ['game']);
        return eventStream(req, res, pathname, bearer(req), ['game'], account.accountId, emit => social.connect(account.accountId, emit));
      }
      // The launcher's control stream: it starts and stops the match host next to Fortnite when the game's matchmaking asks.
      if (pathname === '/v1/launcher/events' && req.method === 'GET') {
        const account = authenticated(req), service = gameService(), token = bearer(req);
        return eventStream(req, res, pathname, token, undefined, account.accountId, emit => {
          const closeAgent = service.matchmaking.connectAgent(account, emit, {
            video: req.headers['x-saturnfn-replay'] === '1',
            nativeConfig: req.headers['x-saturnfn-match-config'] === '1', multiplayer: req.headers['x-saturnfn-multiplayer'] === '1',
            arena: req.headers['x-saturnfn-arena'] === '1', lateGame: req.headers['x-saturnfn-lategame'] === '1', lateGameDuo: req.headers['x-saturnfn-lategame-duo'] === '1', reassignment: req.headers['x-saturnfn-host-reassignment'] === '1',
            isAuthenticated: () => Boolean(store.sessionAccount(token)), address: clientAddress(req),
            // The highest relay guest number the launcher accepts (match-relay.ts): 99 before it says otherwise.
            relayPeers: /^\d{2,3}$/.test(req.headers['x-saturnfn-relay-peers'] ?? '') ? Number(req.headers['x-saturnfn-relay-peers']) : undefined,
            // A Linux match server's agent that loads the map before its match (match-server.js).
            preload: req.headers['x-saturnfn-preload'] === '1',
            // Its host takes players until the bus leaves (match.roster).
            lateJoin: req.headers['x-saturnfn-late-join'] === '1' });
          // Friends see this player in the launcher; the stream tells the launcher when its friends list changes ({ type: 'friends' }).
          const closeFriends = social.connectLauncher(account.accountId, emit);
          return () => { closeAgent(); closeFriends(); };
        });
      }
      // The game's friends, parties and account lookups, forwarded by the lobby in Epic's formats.
      if (pathname.startsWith('/epic/')) {
        const account = authenticated(req, ['game']);
        const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readOptionalJson(req, EPIC_BODY_LIMIT) : {};
        try {
          const [status, payload] = social.epic(account, req.method, pathname.slice('/epic'.length), url.searchParams, body);
          return send(status, payload);
        } catch (error) {
          if (error instanceof EpicError) return send(error.status, error.body());
          throw error;
        }
      }
      const route = routes[`${req.method} ${pathname}`];
      if (!route && !known.has(pathname)) return send(404, { error: 'not_found', message: MESSAGES.not_found }, {}, unknownRoutes);
      if (!route) throw new HttpError('method_not_allowed', 405);
      const [status, body, headers] = await route(req);
      send(status, body, headers);
    } catch (error) {
      if (error instanceof AccountError || error instanceof HttpError || error instanceof ShopError)
        return send(error.status, { ...error.extra, error: error.code, message: error.message });
      console.error(`${new Date().toISOString()} Erreur interne du service de comptes`);
      send(500, { error: 'internal', message: MESSAGES.internal });
    }
  });
  // The game's matchmaking WebSocket; nothing else is upgraded.
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (!budget.take(clientAddress(req))) { socket.end('HTTP/1.1 429 Too Many Requests\r\nRetry-After: 1\r\nContent-Length: 0\r\n\r\n'); return; }
    if (!game?.matchmaking.upgrade(req, socket, head)) socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n');
  });
  server.on('close', () => { videos?.close(); game?.close(); });
  return server;
}

function readConfig(env = process.env) {
  const host = env.SATURNFN_HOST || '127.0.0.1', port = Number(env.SATURNFN_PORT || 3560);
  // Passwords arrive in clear here: TLS is Caddy's job, so this port must never face the Internet.
  if (!['127.0.0.1', '::1'].includes(host)) throw new Error(`SATURNFN_HOST=${host} refusé : le service n’écoute que sur 127.0.0.1 ou ::1, derrière Caddy.`);
  const portOf = (name, fallback) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`${name}=${env[name]} invalide.`);
    return value;
  };
  if (portOf('SATURNFN_PORT', 3560) === 0) throw new Error('SATURNFN_PORT=0 invalide.');
  // The address players reach (https://<domain> behind Caddy); the game's XMPP and QoS use its host name.
  const publicUrl = env.SATURNFN_PUBLIC_URL ? new URL(env.SATURNFN_PUBLIC_URL).origin : null;
  const publicHost = publicUrl ? new URL(publicUrl).hostname : '127.0.0.1';
  const tls = env.SATURNFN_TLS_CERT && env.SATURNFN_TLS_KEY ? { cert: env.SATURNFN_TLS_CERT, key: env.SATURNFN_TLS_KEY } : null;
  const arenaResultKey = env.SATURNFN_ARENA_RESULT_KEY || null;
  if (arenaResultKey !== null && !/^[a-f0-9]{64}$/.test(arenaResultKey)) throw new Error('SATURNFN_ARENA_RESULT_KEY invalide.');
  // Shared with the Discord bot through /etc/saturnfn/discord-invite.env; without it the bot cannot hand out codes.
  const discordInviteKey = env.SATURNFN_DISCORD_INVITE_KEY || null;
  if (discordInviteKey !== null && !/^[a-f0-9]{64}$/.test(discordInviteKey)) throw new Error('SATURNFN_DISCORD_INVITE_KEY invalide.');
  // The admin's Discord webhook is a secret: only in /etc/saturnfn/anticheat.env on the VPS, never in the repository.
  const discordWebhook = env.SATURNFN_DISCORD_WEBHOOK || null;
  if (discordWebhook !== null && !WEBHOOK.test(discordWebhook))
    throw new Error('SATURNFN_DISCORD_WEBHOOK invalide : une adresse https://discord.com/api/webhooks/<id>/<jeton> est attendue.');
  const count = (name, fallback, max) => {
    if (env[name] === undefined) return fallback;
    if (!/^\d{1,4}$/.test(env[name]) || Number(env[name]) > max) throw new Error(`${name}=${env[name]} invalide : un entier de 0 à ${max}.`);
    return Number(env[name]);
  };
  const banDays = count('SATURNFN_ANTICHEAT_BAN_DAYS', BAN_DAYS, 3650);
  if (banDays < 1) throw new Error('SATURNFN_ANTICHEAT_BAN_DAYS=0 invalide : au moins 1 jour.');
  // Accounts the anti-cheat never judges: comma-separated account IDs (the admin's own).
  const anticheatExempt = (env.SATURNFN_ANTICHEAT_EXEMPT ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (anticheatExempt.some(value => !/^[a-f0-9]{32}$/.test(value)) || anticheatExempt.length > 16)
    throw new Error('SATURNFN_ANTICHEAT_EXEMPT invalide : jusqu’à 16 identifiants de compte (32 caractères hexadécimaux), séparés par des virgules.');
  const anticheat = { banDays, hostBansPerDay: count('SATURNFN_ANTICHEAT_HOST_BANS', HOST_BANS_PER_DAY, 100),
    autoBanAim: env.SATURNFN_ANTICHEAT_AIM_BANS === '1', anticheatExempt };
  // Linux match servers' accounts: comma-separated account IDs. When set, these servers alone host LateGame Arena.
  // `<id>:solo` or `<id>:duo` keeps that server for one format; a bare ID hosts either.
  const dedicatedEntries = (env.SATURNFN_DEDICATED_HOSTS ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (dedicatedEntries.some(value => !/^[a-f0-9]{32}(:(solo|duo))?$/.test(value)) || dedicatedEntries.length > 16 ||
      new Set(dedicatedEntries.map(value => value.slice(0, 32))).size !== dedicatedEntries.length)
    throw new Error('SATURNFN_DEDICATED_HOSTS invalide : jusqu’à 16 identifiants de compte distincts (32 caractères hexadécimaux, suivis ou non de :solo ou :duo), séparés par des virgules.');
  const dedicatedHosts = dedicatedEntries.map(value => ({ accountId: value.slice(0, 32), format: value.slice(33) || null }));
  // Automated trials of a local server: these accounts always search LateGame Solo. Never on a server with a public address.
  const testLateGameAccounts = (env.SATURNFN_TEST_LATEGAME_ACCOUNTS ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (testLateGameAccounts.length && (publicUrl || testLateGameAccounts.some(value => !/^[a-f0-9]{32}$/.test(value))))
    throw new Error('SATURNFN_TEST_LATEGAME_ACCOUNTS est réservé aux essais locaux, sans SATURNFN_PUBLIC_URL, avec des identifiants de compte.');
  // A filming session: only these accounts may play LateGame Arena, for its next SATURNFN_LATEGAME_RESERVED_MATCHES matches (default 2).
  const reservedAccounts = (env.SATURNFN_LATEGAME_RESERVED ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (reservedAccounts.some(value => !/^[a-f0-9]{32}$/.test(value)) || reservedAccounts.length > 16)
    throw new Error('SATURNFN_LATEGAME_RESERVED invalide : jusqu’à 16 identifiants de compte (32 caractères hexadécimaux), séparés par des virgules.');
  const lateGameReserved = reservedAccounts.length ? { accounts: reservedAccounts, matches: count('SATURNFN_LATEGAME_RESERVED_MATCHES', 2, 100),
    stateFile: path.join(env.SATURNFN_DATA || '/var/lib/saturnfn', 'lategame-reserved.json') } : null;
  // Never let sandbox payments unlock items on a publicly configured game server.
  const stripe = env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET &&
    (publicUrl === 'https://saturnfn.invalid' || !publicUrl || (/^https?:/.test(publicUrl) && ['localhost', '127.0.0.1', '[::1]'].includes(publicHost))) ?
    { key: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET,
      origin: publicUrl || `http://${host === '::1' ? '[::1]' : host}:${port}` } : null;
  return { ...(stripe && { stripe }), host, port, database: path.join(env.SATURNFN_DATA || '/var/lib/saturnfn', 'saturnfn.db'), trustProxy: env.SATURNFN_TRUST_PROXY !== '0', publicUrl, arenaResultKey,
    discordInviteKey, discordInvitesPerHour: count('SATURNFN_DISCORD_INVITES_PER_HOUR', DISCORD_INVITES_PER_HOUR, 1000),
    discordWebhook, anticheat, dedicatedHosts, testLateGameAccounts, ...(lateGameReserved && { lateGameReserved }),
    // The live release manifest: its launcher and engine versions are the ones players must run. Empty: no version check.
    releaseManifest: env.SATURNFN_RELEASE_MANIFEST ?? DEFAULT_MANIFEST,
    // The game's XMPP faces the Internet only with a public address and a certificate: its login token never crosses it in clear.
    xmpp: { port: portOf('SATURNFN_XMPP_PORT', 5222), bind: publicUrl && tls ? '0.0.0.0' : '127.0.0.1', host: publicHost, domain: publicHost, tls },
    qos: { port: portOf('SATURNFN_QOS_PORT', 3552), bind: publicUrl ? '0.0.0.0' : '127.0.0.1', address: env.SATURNFN_QOS_ADDRESS || null } };
}

/** The QoS address the hotfix gives the game: SATURNFN_QOS_ADDRESS, or the public host's IPv4 address. */
async function qosAddress(config) {
  if (config.qos.address) return config.qos.address;
  if (!config.publicUrl) return '127.0.0.1';
  try { return (await dns.lookup(config.xmpp.host, { family: 4 })).address; }
  catch { throw new Error(`Adresse IPv4 de ${config.xmpp.host} introuvable : indique SATURNFN_QOS_ADDRESS.`); }
}

async function main() {
  let config, store;
  try { config = readConfig(); store = new AccountStore(config.database); }
  catch (error) { console.error(error.message); process.exit(1); }
  const social = createSocial({ store });
  let game = null;
  try {
    const network = { xmpp: { ...config.xmpp, tls: Boolean(config.xmpp.tls) }, qos: { address: await qosAddress(config), port: config.qos.port } };
    game = createGameService({ store, social, game: loadGameData(gamePaths()), network, publicUrl: config.publicUrl,
      matchOptions: { ...config.anticheat, dedicatedHosts: config.dedicatedHosts ?? [],
        testLateGameAccounts: config.testLateGameAccounts ?? [], lateGameReserved: config.lateGameReserved ?? null },
      discordWebhook: config.discordWebhook });
    if (!config.discordWebhook) console.log('Anti-triche : SATURNFN_DISCORD_WEBHOOK absent, les signalements restent dans la base (saturnfn-admin cheats).');
  } catch (error) { console.error(`Service de jeu indisponible : ${error.message}`); }
  const server = createServer({ store, social, game, stripe: config.stripe, videoDir: path.join(path.dirname(config.database), 'replays'), trustProxy: config.trustProxy, arenaResultKey: config.arenaResultKey,
    discordInviteKey: config.discordInviteKey, discordInvitesPerHour: config.discordInvitesPerHour,
    versionGate: createVersionGate({ manifestPath: config.releaseManifest }), versionExempt: (config.dedicatedHosts ?? []).map(host => host.accountId) });
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  const fatal = name => error => { console.error(`${name} : ${error.message}`); process.exit(1); };
  server.on('error', fatal('Service SaturnFN'));
  server.listen(config.port, config.host, () => console.log(`Service SaturnFN prêt sur http://${config.host}:${config.port} (base ${config.database}).`));
  const listeners = [server];
  if (game && config.xmpp.port) {
    const secureContext = config.xmpp.tls ? certificateLoader(config.xmpp.tls.cert, config.xmpp.tls.key) : null;
    try { secureContext?.(); } catch (error) { console.error(`XMPP : certificat illisible pour l’instant (${error.message}) ; saturnfn-tls-sync le copiera.`); }
    const xmpp = createXmppServer({ store, social, secureContext });
    xmpp.on('error', fatal('XMPP'));
    xmpp.listen(config.xmpp.port, config.xmpp.bind, () => console.log(`XMPP du jeu sur ${config.xmpp.bind}:${config.xmpp.port}${secureContext ? ' (STARTTLS)' : ' (sans TLS)'}.`));
    listeners.push({ close: done => { xmpp.closeClients(); xmpp.close(done); } });
  }
  if (game && config.qos.port) {
    const qos = createQosServer();
    qos.on('error', fatal('QoS'));
    qos.bind(config.qos.port, config.qos.bind);
    listeners.push({ close: done => qos.close(done) });
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
    let open = listeners.length;
    for (const listener of listeners) listener.close(() => { if (--open === 0) { store.close(); process.exit(0); } });
    setTimeout(() => process.exit(0), 5000).unref();
  });
}

if (require.main === module) main();

module.exports = { createServer, createGameService, readConfig, FailureLimiter, RequestBudget, onceAMinute, PROTOCOL_VERSION, PROFILE_BODY_LIMIT, EPIC_BODY_LIMIT };

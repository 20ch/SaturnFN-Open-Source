import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { SaturnEvent } from '@shared/types';
import { createController } from '../src/main/controller';
import type { HostEvent, MatchJob } from '../src/main/match-agent';
import { normalizeServerUrl, OnlineClient, OnlineError } from '../src/main/online';
import { resolvePaths } from '../src/main/paths';
import { SessionStore, type SecretBox } from '../src/main/session-store';

// The real VPS service (Server/Multiplayer) with its game side, on loopback with a throwaway database, the repo's lobby content and a
// small build catalog.
const require = createRequire(import.meta.url);
const { createServer, createGameService } = require('../../Server/Multiplayer/server.js');
const { AccountStore } = require('../../Server/Multiplayer/store.js');
const { createSocial } = require('../../Server/Multiplayer/social.js');
const { loadGameData } = require('../../Server/Multiplayer/game-profiles.js');
const { BASE_ITEMS } = require('../../Tools/Lobby/profiles.js');

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'saturn-online-')); cleanups.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const NOWHERE = 'http://127.0.0.1:9';
const SKIN = 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor';

async function startService({ clock }: { clock?: () => number } = {}) {
  const dir = temp(), data = join(dir, 'game');
  mkdirSync(data);
  writeFileSync(join(data, 'cosmetics.json'), JSON.stringify([...BASE_ITEMS, SKIN].sort()));
  writeFileSync(join(data, 'cosmetic-metadata.json'), '{}');
  writeFileSync(join(data, 'keys.json'), JSON.stringify({ dynamic: {} }));
  const store = new AccountStore(join(dir, 'saturnfn.db')), social = createSocial({ store });
  const game = createGameService({ store, social, game: loadGameData({ lobby: join(import.meta.dirname, '../../Tools/Lobby'), data }), log: () => {},
    network: { xmpp: { host: 'saturnfn.test', port: 5222, domain: 'saturnfn.test', tls: true }, qos: { address: '203.0.113.7', port: 3552 } },
    matchOptions: { queueWaitMs: 0, clock } });
  const server: Server = createServer({ store, social, game, log: () => {} });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  cleanups.push(() => { server.closeAllConnections(); return new Promise(done => server.close(done)); }, () => store.close());
  const address = server.address();
  return { store, game, url: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}` };
}

/** Stands in for safeStorage: reversible, but nothing readable on disk. */
const box = (available = true): SecretBox => ({
  isEncryptionAvailable: () => available,
  encryptString: text => Buffer.from(`enc:${Buffer.from(text).toString('base64').split('').reverse().join('')}`),
  decryptString: data => {
    const text = data.toString();
    if (!text.startsWith('enc:')) throw new Error('not ours');
    return Buffer.from(text.slice(4).split('').reverse().join(''), 'base64').toString();
  },
});

/** A launcher signed in to `url`. Its Jouer records what Fortnite would get; its match host is `host` (Tools/Match/host.js stands in). */
async function onlineController(url: string, options: { client?: 'running' | 'stopped'; userData?: string; fetchImpl?: typeof fetch;
  host?: (job: MatchJob, emit: (event: HostEvent) => void, signal: AbortSignal) => Promise<void> } = {}) {
  const base = temp();
  const paths = resolvePaths({ userData: options.userData ?? join(base, 'userData'), appPath: join(base, 'repo/Launcher'),
    resourcesPath: join(base, 'res'), engineMode: 'repo', home: base });
  mkdirSync(paths.saved, { recursive: true });
  const launches: Array<{ url: string; code: string } | undefined> = [], events: SaturnEvent[] = [], jobs: MatchJob[] = [];
  const controller = createController({
    paths, manifestUrl: '', serverUrl: url, secrets: box(), execPath: process.execPath, emit: event => events.push(event), fetchImpl: options.fetchImpl,
    system: { detect: async () => ({ arch: 'arm64', rosettaNeeded: false, rosettaInstalled: true, macosVersion: '26.1' }), installRosetta: async () => ({ ok: true }), freeSpace: async () => 1e12 },
    launcher: { launch: async (_root, _previous, server) => { launches.push(server); }, prepare: async () => {} },
    validate: async dir => ({ ok: true, root: dir }),
    runHost: async (job, signal, emit) => { jobs.push(job); await options.host?.(job, emit, signal); },
    stopBackend: () => false,
    ...(options.client ? { readStatus: async () => ({ backend: 'running' as const, client: options.client!, match: 'idle' }) } : {}),
  });
  await controller.init();
  await controller.updateSettings({ buildRoot: '/Volumes/Build/13.40', setupStep: 'done' });
  cleanups.push(() => controller.logout());
  return { controller, paths, launches, events, jobs, logged: (line: string) => events.some(event => event.type === 'log' && event.line.includes(line)) };
}

/** What Fortnite does with the launcher's code: its login. */
async function gameLogin(url: string, code: string) {
  const response = await fetch(`${url}/account/api/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'exchange_code', exchange_code: code }).toString() });
  return { status: response.status, json: await response.json() as any };
}

test('the server address must be https, except on this Mac', () => {
  expect(normalizeServerUrl('')).toBeNull();
  expect(normalizeServerUrl('  ')).toBeNull();
  expect(normalizeServerUrl('https://demo.saturnfn.invalid/')).toBe('https://demo.saturnfn.invalid');
  expect(normalizeServerUrl('http://127.0.0.1:3560')).toBe('http://127.0.0.1:3560');
  expect(() => normalizeServerUrl('http://demo.saturnfn.invalid')).toThrow('https://');
  expect(() => normalizeServerUrl('https://demo.saturnfn.invalid/v1')).toThrow('sans chemin');
  expect(() => normalizeServerUrl('pas une adresse')).toThrow('invalide');
});

test('the client talks to the real service and keeps its French errors', async () => {
  const { store, url } = await startService();
  const client = new OnlineClient(url);
  const invite = store.createInvite();
  const created = await client.register('Nova', 'secret123', invite);
  expect(created.account).toMatchObject({ username: 'Nova', displayName: 'Nova' });
  await expect(client.register('Orion', 'secret123', invite)).rejects.toMatchObject({ kind: 'rejected', message: 'Code d’invitation invalide ou déjà utilisé.' });
  await expect(client.login('nova', 'wrong-pass')).rejects.toMatchObject({ kind: 'rejected', message: 'Identifiant ou mot de passe incorrect.' });
  const session = await client.login('nova', 'secret123');
  expect((await client.me(session.token)).accountId).toBe(created.account.accountId);
  expect(await client.exchangeCode(session.token)).toMatch(/^[a-f0-9]{32}$/);
  expect((await client.rename(session.token, 'Saturne_42')).displayName).toBe('Saturne_42');
  await client.logout(session.token);
  await expect(client.me(session.token)).rejects.toMatchObject({ kind: 'unauthorized' });
  await expect(client.exchangeCode(session.token)).rejects.toMatchObject({ kind: 'unauthorized' });
});

test('no answer, a proxy error page or another site are not mistaken for a sign-out', async () => {
  await expect(new OnlineClient(NOWHERE, fetch, 2000).me('a'.repeat(64))).rejects.toMatchObject({ kind: 'unreachable' });
  const page = (status: number, body: string) => new OnlineClient('https://x.example', (async () => new Response(body, { status })) as unknown as typeof fetch);
  await expect(page(502, '<html>Bad Gateway</html>').me('a'.repeat(64))).rejects.toMatchObject({ kind: 'unreachable' });
  await expect(page(200, '<html>parking</html>').me('a'.repeat(64))).rejects.toMatchObject({ kind: 'rejected' });
  await expect(page(200, JSON.stringify({ accountId: '../../etc', username: 'x', displayName: 'y' })).me('a'.repeat(64))).rejects.toBeInstanceOf(OnlineError);
  await expect(page(200, JSON.stringify({ code: '../x' })).exchangeCode('a'.repeat(64))).rejects.toMatchObject({ kind: 'rejected' });
  // News images are file names on the server, nothing else.
  expect(await page(200, JSON.stringify([{ id: 'a', title: 'A', body: '', image: '../../etc/passwd' }, { id: 'b', title: 'B', body: '', image: 'news.png' }])).news('fr'))
    .toEqual([{ id: 'a', title: 'A', body: '', image: null }, { id: 'b', title: 'B', body: '', image: 'news.png' }]);
  // A friend's icon is an outfit id, or nothing: never a path, another kind of cosmetic, or a field from an older server.
  const friend = (accountId: string, character?: unknown) => ({ accountId, displayName: 'Nova', since: '', state: 'game', activity: '', character });
  const listed = await page(200, JSON.stringify({ incoming: [], outgoing: [], friends: [friend('a'.repeat(32), 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor'),
    friend('b'.repeat(32), '../../etc/passwd'), friend('c'.repeat(32), 'AthenaPickaxe:Pickaxe_ID_138_Gnome'), friend('d'.repeat(32))] })).friends('a'.repeat(64));
  expect(listed.friends.map(entry => entry.character)).toEqual(['AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor', null, null, null]);
});

test('the session is encrypted on disk and bound to its server', () => {
  const file = join(temp(), 'session.bin'), store = new SessionStore(file, box());
  const account = { accountId: 'ab'.repeat(16), username: 'Nova', displayName: 'Nova' };
  store.save({ server: 'https://a.example', token: 'f'.repeat(64), account });
  expect(readFileSync(file, 'utf8')).not.toContain('f'.repeat(64));
  expect(store.load('https://a.example')).toEqual({ server: 'https://a.example', token: 'f'.repeat(64), account });
  expect(store.load('https://b.example')).toBeNull();
  writeFileSync(file, 'garbage');
  expect(store.load('https://a.example')).toBeNull();
  expect(() => new SessionStore(file, box(false)).save({ server: 'https://a.example', token: 'f'.repeat(64), account })).toThrow('trousseau');
  store.clear();
  expect(store.load('https://a.example')).toBeNull();
});

test('a session saved under the server’s previous address stays signed in and moves to the new one', () => {
  const file = join(temp(), 'session.bin'), store = new SessionStore(file, box());
  const account = { accountId: 'ab'.repeat(16), username: 'Nova', displayName: 'Nova' };
  store.save({ server: 'https://legacy.saturnfn.invalid', token: 'e'.repeat(64), account });
  expect(store.load('https://saturnfn.invalid')).toBeNull();
  expect(store.load('https://saturnfn.invalid', ['https://other.example'])).toBeNull();
  expect(store.load('https://saturnfn.invalid', ['https://legacy.saturnfn.invalid'])).toEqual({ server: 'https://saturnfn.invalid', token: 'e'.repeat(64), account });
  // Saved again under the new address: found without the old one, no longer under it.
  expect(store.load('https://saturnfn.invalid')).toEqual({ server: 'https://saturnfn.invalid', token: 'e'.repeat(64), account });
  expect(store.load('https://legacy.saturnfn.invalid')).toBeNull();
});

test('Jouer gives Fortnite the server and a one-time login code; nothing of the lobby is written on this Mac', async () => {
  const { store, url } = await startService();
  const first = await onlineController(url);
  expect((await first.controller.getState()).online).toEqual({ mode: 'online', server: url, account: null, offline: false });
  await expect(first.controller.launch()).rejects.toThrow('Connecte-toi');
  expect(await first.controller.register('Nova', 'secret123', store.createInvite(), { privacy: true, terms: true })).toEqual({ ok: true });
  expect(readFileSync(first.paths.sessionFile, 'utf8')).not.toContain('Nova');

  await first.controller.launch();
  expect(first.launches).toEqual([{ url, code: expect.stringMatching(/^[a-f0-9]{32}$/) }]);
  // Fortnite logs in with it once, as the account.
  const login = await gameLogin(url, first.launches[0]!.code);
  expect([login.status, login.json.displayName]).toEqual([200, 'Nova']);
  expect((await gameLogin(url, first.launches[0]!.code)).status).toBe(400);
  // The lobby's identity, locker and game token no longer live in the engine's files.
  expect(existsSync(join(first.paths.saved, 'account.json'))).toBe(false);
  expect(existsSync(join(first.paths.saved, 'accounts'))).toBe(false);

  // A launcher restart opens with the saved session, then checks it with the server in the background.
  const again = await onlineController(url, { userData: first.paths.userData });
  expect((await again.controller.getState()).online).toMatchObject({ account: { username: 'Nova' } });
  await expect.poll(async () => again.events.filter(event => event.type === 'state').length).toBeGreaterThan(2);
  expect((await again.controller.getState()).online).toMatchObject({ account: { username: 'Nova', displayName: 'Nova' }, offline: false });
});

test('a pseudo change goes through the server and must stay unique', async () => {
  const { store, url } = await startService();
  await new OnlineClient(url).register('Orion', 'secret123', store.createInvite());
  const { controller } = await onlineController(url);
  await controller.register('Nova', 'secret123', store.createInvite(), { privacy: true, terms: true });
  expect(await controller.setDisplayName('orion')).toEqual({ ok: false, reason: 'Ce pseudo est déjà pris.' });
  expect(await controller.setDisplayName('Saturne_42')).toEqual({ ok: true });
  expect((await controller.accountSummary()).displayName).toBe('Saturne_42');
  expect(store.loginRecord('Nova').displayName).toBe('Saturne_42');
});

test('a closed session signs out; without the server there is no game to start', async () => {
  const { store, url } = await startService();
  const { controller, paths } = await onlineController(url);
  expect(await controller.login('Nova', 'secret123')).toEqual({ ok: false, reason: 'Identifiant ou mot de passe incorrect.' });
  await controller.register('Nova', 'secret123', store.createInvite(), { privacy: true, terms: true });
  store.setStatus('Nova', 'disabled');
  await expect(controller.launch()).rejects.toThrow('reconnecte-toi');
  expect((await controller.getState()).online).toMatchObject({ account: null });
  expect(new SessionStore(paths.sessionFile, box()).load(url)).toBeNull();

  store.setStatus('Nova', 'active');
  expect(await controller.login('nova', 'secret123')).toEqual({ ok: true });
  // The same saved session, for a server that does not answer: the lobby and the matches are on it.
  const sessions = new SessionStore(paths.sessionFile, box()), session = sessions.load(url)!;
  sessions.save({ ...session, server: NOWHERE });
  const cut = await onlineController(NOWHERE, { userData: paths.userData });
  await expect(cut.controller.launch()).rejects.toThrow('Le serveur SaturnFN est injoignable');
  expect(cut.launches).toEqual([]);
  expect((await cut.controller.getState()).online).toMatchObject({ offline: true, account: { username: 'Nova' } });
  // The account page still shows who is signed in, without figures, and no news.
  expect(await cut.controller.accountSummary()).toMatchObject({ displayName: 'Nova', level: null, matchesPlayed: 0 });
  expect(await cut.controller.news()).toEqual([]);
});

test('switching accounts waits for Fortnite to close; signing out forgets the session', async () => {
  const { store, url } = await startService();
  const open = await onlineController(url, { client: 'running' });
  expect(await open.controller.register('Nova', 'secret123', store.createInvite(), { privacy: true, terms: true })).toEqual({ ok: false, reason: 'Quitte Fortnite pour changer de compte.' });
  const { controller, paths } = await onlineController(url);
  await controller.register('Nova', 'secret123', store.createInvite(), { privacy: true, terms: true });
  const token = new SessionStore(paths.sessionFile, box()).load(url)!.token;
  expect(await controller.logout()).toEqual({ ok: true });
  expect((await controller.getState()).online).toMatchObject({ account: null });
  expect(new SessionStore(paths.sessionFile, box()).load(url)).toBeNull();
  await expect(new OnlineClient(url).me(token)).rejects.toMatchObject({ kind: 'unauthorized' });
});

test('the game’s Jouer reaches the launcher through the server: it starts the host, the match runs, the account page follows', async () => {
  // Each reading of the match clock is 20 minutes later: the rewards arrive after the landing and the storm, as in a real match.
  let matchTime = Date.now();
  const { store, url } = await startService({ clock: () => (matchTime += 20 * 60000) });
  let release: () => void = () => {};
  const mac = await onlineController(url, { host: async (_job, emit, signal) => {
    emit({ state: 'ready' }); emit({ state: 'travelling' }); emit({ state: 'running' });
    emit({ state: 'rewards', kills: 2, victory: true });
    emit({ state: 'rewards', kills: 2, victory: true });
    await new Promise<void>(resolve => { release = resolve; signal.addEventListener('abort', () => resolve()); });
    emit({ state: 'ended' });
  } });
  await mac.controller.register('Nova', 'secret123', store.createInvite(), { privacy: true, terms: true });
  await expect.poll(async () => (await mac.controller.gameStatus()).backend, { timeout: 5000 }).toBe('running');
  await mac.controller.launch();
  const initialVbucks = (await mac.controller.accountSummary()).vbucks;
  expect(initialVbucks).toBeTypeOf('number');
  const { json: game } = await gameLogin(url, mac.launches[0]!.code);
  const accountId = game.account_id, auth = { Authorization: `bearer ${game.access_token}` };
  const athena = async () => (await (await fetch(`${url}/fortnite/api/game/v2/profile/${accountId}/client/QueryProfile?profileId=athena`,
    { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' })).json() as any).profileChanges[0].profile;
  const xp = (await athena()).stats.attributes.xp;
  const ticket = await (await fetch(`${url}/fortnite/api/game/v2/matchmakingservice/ticket/player/${accountId}?bucketId=14190742:0:EU:playlist_defaultsquad&player.platform=Mac`,
    { headers: auth })).json() as { serviceUrl: string };
  const messages: any[] = [], socket = new WebSocket(ticket.serviceUrl);
  socket.addEventListener('message', event => messages.push(JSON.parse(String(event.data))));
  await new Promise(resolve => socket.addEventListener('close', resolve));
  expect(messages.map(message => message.payload.state ?? message.name)).toEqual(['Connecting', 'Waiting', 'Queued', 'SessionAssignment', 'Play']);
  expect(mac.jobs).toMatchObject([{ mode: 'squad', nativeConfig: { schema: 1, mode: 'squad', cosmetics:
    expect.arrayContaining([{ slot: 'character', id: expect.stringContaining('RebirthDefault'), variants: [] }]) } }]);
  expect(mac.jobs[0].loadout).toBeUndefined();
  await expect.poll(async () => (await mac.controller.gameStatus()).match).toBe('running');
  // The Discord presence's view of it: the agent's match, and the server's.
  expect(mac.controller.matchActivity()).toEqual({ mode: 'squad', players: 1 });
  await expect.poll(async () => (await mac.controller.serverPresence()).matchmaking).toEqual({ state: 'running', mode: 'squad' });
  await expect.poll(async () => (await athena()).stats.attributes.xp).toBeGreaterThan(xp);
  await expect.poll(async () => (await mac.controller.accountSummary()).vbucks).toBe(initialVbucks! + 2 * 50 + 100);
  release();
  await expect.poll(async () => (await mac.controller.gameStatus()).match).toBe('idle');
  expect(mac.controller.matchActivity()).toBeNull();
  await expect.poll(async () => (await mac.controller.accountSummary()).matchesPlayed).toBe(1);
  // The ended report follows both rewards in the launcher's queue: both duplicate reports have now reached the service.
  // Once the match ends its XP reaches level 4, whose Battle Pass tier adds 100 V-Bucks (Tools/Lobby/Season13/battlepass.json).
  expect(await mac.controller.accountSummary()).toMatchObject({ vbucks: initialVbucks! + 2 * 50 + 100 + 100, lastMatch: { mode: 'squad', result: 'completed' } });
  expect(mac.logged('Partie squad demandée par le serveur SaturnFN')).toBe(true);

  // Signed out, the launcher no longer listens, and its sign-out ended the game's session too.
  await mac.controller.logout();
  const refused = await fetch(`${url}/fortnite/api/game/v2/matchmakingservice/ticket/player/${accountId}?bucketId=14190742:0:EU:playlist_defaultsolo&player.platform=Mac`, { headers: auth });
  expect(refused.status).toBe(401);
});

test('the account page, its locker counts and the news come from the server', async () => {
  const { store, url } = await startService();
  const { controller } = await onlineController(url);
  await controller.register('Nova', 'secret123', store.createInvite(), { privacy: true, terms: true });
  store.grantItems('Nova', [SKIN]);
  const summary = await controller.accountSummary();
  expect(summary).toMatchObject({ displayName: 'Nova', matchesPlayed: 0, lastMatch: null });
  expect(summary.cosmetics.find(entry => entry.type === 'AthenaCharacter')).toEqual({ type: 'AthenaCharacter', owned: 9, available: 9 });
  const news = await controller.news();
  expect(news.length).toBeGreaterThan(0);
  expect(news.some(item => item.image?.startsWith('saturn-engine://images/'))).toBe(true);
});

test('the Discord presence reads the game and the Arena standing from the server, with the session', async () => {
  const { store, url } = await startService();
  const { controller } = await onlineController(url);
  await expect(controller.serverPresence()).rejects.toThrow('Connecte-toi à ton compte SaturnFN.');
  await controller.register('Nova', 'secret123', store.createInvite(), { privacy: true, terms: true });
  expect(await controller.serverPresence()).toEqual({ game: 'offline', party: null, match: null, matchmaking: { state: 'idle', mode: null } });
  expect(await controller.arenaStanding()).toEqual({ division: 1, hype: 0, league: 'open' });
  const standing = { division: 1, hype: 0, league: 'open' };
  expect(await controller.lateGameStanding()).toEqual({ solo: standing, duo: standing });
  expect(controller.matchActivity()).toBeNull();
});

test('checking the connection again reports connected, unreachable or signed out', async () => {
  const { store, url } = await startService();
  const { controller, paths } = await onlineController(url);
  expect(await controller.checkConnection()).toMatchObject({ account: null });
  await controller.register('Nova', 'secret123', store.createInvite(), { privacy: true, terms: true });
  expect(await controller.checkConnection()).toMatchObject({ account: { username: 'Nova' }, offline: false });

  const sessions = new SessionStore(paths.sessionFile, box()), session = sessions.load(url)!;
  sessions.save({ ...session, server: NOWHERE });
  const cut = await onlineController(NOWHERE, { userData: paths.userData });
  expect(await cut.controller.checkConnection()).toMatchObject({ account: { username: 'Nova' }, offline: true });

  store.setStatus('Nova', 'disabled');
  expect(await controller.checkConnection()).toMatchObject({ account: null });
});

test('two launchers: a request by pseudo, its acceptance, and each sees the other in the launcher, pushed by the server', async () => {
  const { store, url } = await startService();
  const nova = await onlineController(url), orion = await onlineController(url);
  await nova.controller.register('Nova', 'secret123', store.createInvite(), { privacy: true, terms: true });
  await orion.controller.register('Orion', 'secret123', store.createInvite(), { privacy: true, terms: true });
  await expect.poll(async () => (await orion.controller.gameStatus()).backend, { timeout: 5000 }).toBe('running');
  const signals = (launcher: typeof nova) => launcher.events.filter(event => event.type === 'friends').length;
  const before = signals(orion);

  await expect(nova.controller.addFriend('Ghost')).rejects.toThrow('Aucun joueur SaturnFN avec ce pseudo.');
  await expect(nova.controller.addFriend('pas un pseudo !')).rejects.toThrow('Un pseudo SaturnFN fait 3 à 16 caractères');
  const sent = await nova.controller.addFriend(' orion ');
  expect(sent.result).toBe('requested');
  expect(sent.outgoing.map(entry => entry.displayName)).toEqual(['Orion']);
  await expect.poll(() => signals(orion), { timeout: 5000 }).toBeGreaterThan(before);
  const [request] = (await orion.controller.friends()).incoming;
  expect(request.displayName).toBe('Nova');

  const accepted = await orion.controller.acceptFriend(request.accountId);
  expect(accepted.result).toBe('accepted');
  // Both launchers hold their event stream: each friend is "in the launcher".
  // Nova never opened Fortnite: no outfit yet, the launcher shows the initial.
  expect(accepted.friends.map(friend => [friend.displayName, friend.state, friend.character])).toEqual([['Nova', 'launcher', null]]);
  expect((await nova.controller.friends()).friends.map(friend => [friend.displayName, friend.state, friend.activity])).toEqual([['Orion', 'launcher', '']]);

  const orionId = (await nova.controller.friends()).friends[0].accountId, afterAccept = signals(nova);
  await orion.controller.logout();
  await expect.poll(() => signals(nova), { timeout: 5000 }).toBeGreaterThan(afterAccept);
  expect((await nova.controller.friends()).friends.map(friend => friend.state)).toEqual(['offline']);
  await expect(orion.controller.friends()).rejects.toThrow('Connecte-toi à ton compte SaturnFN pour retrouver tes amis.');
  await expect(nova.controller.removeFriend('nope')).rejects.toThrow('Joueur invalide.');
  expect(await nova.controller.removeFriend(orionId)).toEqual({ friends: [], incoming: [], outgoing: [] });
});

test('the signed-in launcher shows every LateGame display name in Solo and Duo', async () => {
  const { store, url } = await startService();
  const { controller } = await onlineController(url);
  await expect(controller.getLeaderboard()).rejects.toThrow('Connecte-toi');
  await controller.register('Nova', 'secret123', store.createInvite(), { privacy: true, terms: true });
  expect(await controller.getLeaderboard()).toEqual({ solo: [], duo: [] });
  const me = store.accountByDisplayName('Nova').accountId;
  const other = (await new OnlineClient(url).register('Orion', 'secret123', store.createInvite())).account.accountId;
  store.adjustLateGameHype(me, 'solo', 6200, 'test');
  store.adjustLateGameHype(other, 'solo', 12000, 'test');
  store.adjustLateGameHype(me, 'duo', 500, 'test');
  store.adjustLateGameHype(other, 'duo', 250, 'test');
  const board = await controller.getLeaderboard();
  expect(board.solo).toMatchObject([
    { rank: 1, displayName: 'Orion', character: null, self: false, division: 9 },
    { rank: 2, displayName: 'Nova', self: true, division: 8, hype: 6200 },
  ]);
  expect(board.duo).toMatchObject([
    { rank: 1, displayName: 'Nova', self: true, division: 3, hype: 500 },
    { rank: 2, displayName: 'Orion', self: false, hype: 250 },
  ]);
  const skin = 'AthenaCharacter:CID_SaturnFN_Skeleton';
  const equip = (accountId: string, favorite_character: string) =>
    store.saveGameProfile(accountId, { athena: { stats: { attributes: { favorite_character } } } });
  equip(other, skin);
  equip(me, skin);
  store.setSetting(me, 'privacy', { optOutOfPublicLeaderboards: true });
  const portraits = await controller.getLeaderboard();
  expect(portraits.solo.map(p => p.character)).toEqual([skin, skin]);
  expect(portraits.duo.map(p => p.character)).toEqual([skin, skin]);
  for (const optOutOfPublicLeaderboards of [true, false]) {
    store.setSetting(other, 'privacy', { optOutOfPublicLeaderboards });
    const updated = await controller.getLeaderboard();
    expect(updated.solo[0].displayName).toBe('Orion');
    expect(updated.duo[1].displayName).toBe('Orion');
    expect(updated.solo[0].character).toBe(optOutOfPublicLeaderboards ? null : skin);
    expect(updated.duo[1].character).toBe(optOutOfPublicLeaderboards ? null : skin);
  }
  equip(other, 'AthenaCharacter:CID_161_Athena_Commando_M_Drift');
  expect((await controller.getLeaderboard()).solo[0].character).toBe('AthenaCharacter:CID_161_Athena_Commando_M_Drift');
  equip(other, 'AthenaPickaxe:Pickaxe_SaturnFN_StarCrown');
  expect((await controller.getLeaderboard()).solo[0].character).toBeNull();
});

test('the launcher names its version, and its files when it asks for the game login; a refusal keeps the server’s sentence', async () => {
  const seen: Record<string, string>[] = [];
  const fake = (async (_url: string, options: RequestInit) => {
    seen.push(Object.fromEntries(Object.entries(options.headers as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])));
    return new Response(JSON.stringify({ code: 'a'.repeat(32) }), { status: 200 });
  }) as unknown as typeof fetch;
  const client = new OnlineClient('https://x.example', fake, 2000, '1.3.0-arena.45');
  await client.exchangeCode('b'.repeat(64), '2026.12.14.120000-abcdef0');
  await client.exchangeCode('b'.repeat(64));
  expect(seen[0]).toMatchObject({ 'x-saturnfn-launcher': '1.3.0-arena.45', 'x-saturnfn-engine': '2026.12.14.120000-abcdef0' });
  expect(seen[1]['x-saturnfn-launcher']).toBe('1.3.0-arena.45');
  expect(seen[1]).not.toHaveProperty('x-saturnfn-engine');
  const outdated = new OnlineClient('https://x.example', (async () => new Response(JSON.stringify({ error: 'outdated_launcher',
    message: 'Une mise à jour de SaturnFN est obligatoire (1.3.0-arena.46).' }), { status: 426 })) as unknown as typeof fetch);
  await expect(outdated.login('nova', 'secret123')).rejects.toMatchObject({ kind: 'rejected', message: 'Une mise à jour de SaturnFN est obligatoire (1.3.0-arena.46).' });
});

test('launcher rotation has a single winner and logout closes its replacement', async () => {
  const { store, url } = await startService();
  const api = new OnlineClient(url);
  const first = await api.register('Rotation', 'secret123', store.createInvite());
  expect(Date.parse(first.expiresAt) - Date.now()).toBeLessThanOrEqual(7 * 86400000);
  const attempts = await Promise.allSettled([api.renew(first.token), api.renew(first.token)]);
  expect(attempts.filter(a => a.status === 'fulfilled')).toHaveLength(1);
  await expect(api.me(first.token)).rejects.toMatchObject({ kind: 'unauthorized' });
  for (const attempt of attempts) if (attempt.status === 'fulfilled') {
    const next = attempt.value;
    expect((await api.me(next.token)).accountId).toBe(first.account.accountId);
    await api.logout(next.token);
    await expect(api.renew(next.token)).rejects.toMatchObject({ kind: 'unauthorized' });
  }
});

test('startup rotates a due encrypted session and Play continues with the same account', async () => {
  const { store, url } = await startService();
  const api = new OnlineClient(url);
  const first = await api.register('Continuity', 'secret123', store.createInvite());
  const userData = temp(), disk = new SessionStore(join(userData, 'session.bin'), box());
  disk.save({ ...first, server: url, expiresAt: new Date(Date.now() + 60000).toISOString() });
  const { controller, launches } = await onlineController(url, { userData });
  await controller.launch();
  const saved = disk.load(url)!;
  expect(saved.token === first.token).toBe(false);
  expect((await api.me(saved.token)).accountId).toBe(first.account.accountId);
  expect(launches).toHaveLength(1);
  await expect(api.me(first.token)).rejects.toMatchObject({ kind: 'unauthorized' });
});

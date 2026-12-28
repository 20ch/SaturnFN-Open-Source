import { createServer } from 'node:http';
import { createSocket, type Socket as DatagramSocket } from 'node:dgram';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test } from 'vitest';
import { openMatchRelay, type MatchRelay, type MatchRelayConfig } from '../src/main/match-relay';

const { RelayHub } = createRequire(import.meta.url)('../../Server/Multiplayer/relay.js');
// The Linux match server's agent: the other end of a guest's direct UDP path.
const { openHostRelay } = createRequire(import.meta.url)('../../Tools/Darling/match-server.js');
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function setup() {
  const disconnected: string[] = [], hub = new RelayHub({ onDisconnect: (job: string) => disconnected.push(job) });
  const server = createServer();
  server.on('upgrade', (req, socket, head) => { if (!hub.upgrade(req, socket, head)) socket.destroy(); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); }); });
  const port = (server.address() as { port: number }).port;
  cleanup.push(() => { hub.close(); return new Promise<void>(resolve => server.close(() => resolve())); });
  function config(reservation: { token: string; role: 'host' | 'guest'; peerId: number }): MatchRelayConfig {
    return { url: `ws://127.0.0.1:${port}/v1/matchmaking/relay?ticket=${reservation.token}`, role: reservation.role, peerId: reservation.peerId };
  }
  async function open(reservation: { token: string; role: 'host' | 'guest'; peerId: number }): Promise<MatchRelay> {
    const relay = await openMatchRelay(config(reservation), new AbortController().signal); cleanup.push(() => relay.close()); return relay;
  }
  return { hub, disconnected, config, open };
}

async function udp(port = 0): Promise<DatagramSocket> {
  const socket = createSocket('udp4');
  await new Promise<void>((resolve, reject) => { socket.once('error', reject); socket.bind(port, '127.0.0.1', () => { socket.removeListener('error', reject); resolve(); }); });
  cleanup.push(() => new Promise<void>(resolve => socket.close(() => resolve())));
  return socket;
}

function exchange(socket: DatagramSocket, port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.removeListener('message', receive); reject(new Error('No relayed UDP reply')); }, 3000);
    const receive = (data: Buffer) => { clearTimeout(timer); resolve(data.toString()); };
    socket.once('message', receive); socket.send(text, port, '127.0.0.1', error => {
      if (error) { clearTimeout(timer); socket.removeListener('message', receive); reject(error); }
    });
  });
}

test('two guests use distinct native UDP endpoints and receive only their own replies through the VPS', async () => {
  const { hub, open } = await setup(), native = await udp(7777), sources = new Map<string, number>();
  native.on('message', (data, remote) => { sources.set(data.toString(), remote.port); native.send(`reply:${data}`, remote.port, remote.address); });
  const reservations = hub.create('one', 'host', ['guest-a', 'host', 'guest-b']);
  await open(reservations.get('host'));
  const a = await open(reservations.get('guest-a')), b = await open(reservations.get('guest-b'));
  expect(a.address).toBe('127.0.0.1'); expect(a.port).not.toBe(7777); expect(a.port).not.toBe(b.port);
  const clientA = await udp(), clientB = await udp();
  expect(await Promise.all([exchange(clientA, a.port, 'alpha'), exchange(clientB, b.port, 'beta')])).toEqual(['reply:alpha', 'reply:beta']);
  const large = 'z'.repeat(8000);
  expect(await exchange(clientB, b.port, large)).toBe(`reply:${large}`);
  expect(sources.get('alpha')).not.toBe(sources.get('beta'));
  expect(hub.ready('host')).toBe(true); expect(hub.ready('guest-a')).toBe(true);
  hub.removePeer('guest-a'); await a.closed;
  await expect.poll(() => hub.ready('guest-a')).toBe(false);
  native.send('late reply to departed guest', sources.get('alpha')!, '127.0.0.1');
  expect(await exchange(clientB, b.port, 'still-b')).toBe('reply:still-b');
  expect(hub.ready('host')).toBe(true);
});

test('an unavailable native UDP driver drops early packets and recovers on the same relay when it starts listening', async () => {
  const { hub, open, disconnected } = await setup(), reservations = hub.create('loading', 'host', ['host', 'guest']);
  const host = await open(reservations.get('host')), guest = await open(reservations.get('guest')), client = await udp();
  let closed = false;
  void host.closed.then(() => { closed = true; });
  // No socket listens on7777 yet. Repeated packets exercise asynchronous ICMP
  // refusals as well as errors returned by later sends on the connected socket.
  for (let index = 0; index < 3; index++) {
    await new Promise<void>((resolve, reject) => client.send('driver still loading', guest.port, '127.0.0.1', error => error ? reject(error) : resolve()));
    await new Promise(resolve => setTimeout(resolve, 75));
  }
  expect(closed).toBe(false); expect(disconnected).toEqual([]);
  expect(hub.ready('host')).toBe(true); expect(hub.ready('guest')).toBe(true);
  const native = await udp(7777);
  native.on('message', (data, remote) => native.send(`ready:${data}`, remote.port, remote.address));
  expect(await exchange(client, guest.port, 'joined')).toBe('ready:joined');
  expect(closed).toBe(false);
});

test('relay capabilities are single use and cannot address another participant or match', async () => {
  const { hub, config, open, disconnected } = await setup();
  const one = hub.create('one', 'host', ['host', 'guest-a', 'guest-b']);
  const two = hub.create('two', 'other-host', ['other-host', 'other-guest']);
  await open(one.get('host')); await open(two.get('other-host'));
  const b = await open(one.get('guest-b'));
  await expect(openMatchRelay(config(one.get('guest-b')), new AbortController().signal)).rejects.toThrow(/relais/);
  const ws = new WebSocket(config(one.get('guest-a')).url);
  await new Promise<void>((resolve, reject) => { ws.addEventListener('open', () => resolve(), { once: true }); ws.addEventListener('error', reject, { once: true }); });
  const packet = Buffer.from([0, one.get('guest-b').peerId, 1]); ws.send(packet);
  await expect.poll(() => disconnected).toContain('guest-a');
  expect(hub.ready('guest-b')).toBe(true); expect(hub.ready('other-host')).toBe(true);
  hub.remove('one'); await b.closed;
  expect(hub.ready('host')).toBe(false); expect(hub.ready('other-host')).toBe(true);
});

test('aborting a relay closes local transport and revoked capabilities cannot reconnect', async () => {
  const { hub, config } = await setup(), abort = new AbortController();
  const reservations = hub.create('match', 'host', ['host', 'guest', 'departed']);
  hub.removePeer('departed');
  await expect(openMatchRelay(config(reservations.get('departed')), new AbortController().signal)).rejects.toThrow(/relais/);
  const relay = await openMatchRelay(config(reservations.get('guest')), abort.signal);
  cleanup.push(() => relay.close()); abort.abort(); await relay.closed;
  await expect.poll(() => hub.ready('guest')).toBe(false);
  hub.remove('match');
  await expect(openMatchRelay(config(reservations.get('host')), new AbortController().signal)).rejects.toThrow(/relais/);
  await expect(openMatchRelay(config(reservations.get('guest')), abort.signal)).rejects.toThrow(/annulée/);
});

test('only encrypted external relay URLs and consistent role identifiers are accepted', async () => {
  for (const bad of [
    { url: 'ws://public.example/v1/matchmaking/relay?ticket=x', role: 'guest', peerId: 1 },
    { url: 'wss://public.example/arbitrary', role: 'guest', peerId: 1 },
    { url: 'wss://public.example/v1/matchmaking/relay?ticket=x', role: 'host', peerId: 1 },
    { url: 'wss://public.example/v1/matchmaking/relay?ticket=x', role: 'guest', peerId: 0 }
  ] as MatchRelayConfig[]) await expect(openMatchRelay(bad, new AbortController().signal)).rejects.toThrow(/invalide/);
});

async function freeUdpPort(): Promise<number> {
  const socket = createSocket('udp4');
  await new Promise<void>(resolve => socket.bind(0, '127.0.0.1', () => resolve()));
  const { port } = socket.address() as AddressInfo;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return port;
}

async function linuxServer(direct: boolean) {
  const world = await setup(), reservations = world.hub.create('linux', 'host', ['host', 'guest']), seen: string[] = [];
  const native = await udp();
  native.on('message', (data, remote) => { seen.push(data.toString('latin1')); native.send(`reply:${data}`, remote.port, remote.address); });
  const logs: string[] = [], directPort = await freeUdpPort();
  const server = await openHostRelay(world.config(reservations.get('host')), (native.address() as AddressInfo).port, new AbortController().signal,
    { direct: direct ? { address: '127.0.0.1', port: directPort } : null, log: (line: string) => logs.push(line) });
  cleanup.push(() => server.close());
  const guest = await openMatchRelay({ ...world.config(reservations.get('guest')), direct: true }, new AbortController().signal);
  cleanup.push(() => guest.close());
  return { ...world, guest, seen, logs, client: await udp() };
}

test('a guest of a Linux match server sends its packets straight over UDP once the server acknowledges, the VPS relay kept open', async () => {
  const { hub, guest, logs, client } = await linuxServer(true);
  // The first packets may still go through the VPS: the offer and the acknowledgement take a round trip each.
  expect(await exchange(client, guest.port, 'first')).toBe('reply:first');
  await expect.poll(() => logs).toContain('UDP direct : joueur 1 (1 en direct).');
  await new Promise(resolve => setTimeout(resolve, 100));
  let checks = 0;
  const authorized = hub.authorized.bind(hub);
  hub.authorized = (...args: unknown[]) => { checks++; return authorized(...args); };
  for (let index = 0; index < 20; index++) expect(await exchange(client, guest.port, `packet-${index}`)).toBe(`reply:packet-${index}`);
  // Through the VPS, each packet each way is a checked relay frame: 80 here. Only the 2 s direct requests remain.
  expect(checks).toBeLessThan(10);
  expect(hub.ready('guest')).toBe(true);
});

test('a guest marked direct keeps playing through the VPS when the server offers nothing, its requests never reaching the game', async () => {
  const { guest, seen, logs, client } = await linuxServer(false);
  for (let index = 0; index < 3; index++) expect(await exchange(client, guest.port, `relay-${index}`)).toBe(`reply:relay-${index}`);
  expect(seen).toEqual(['relay-0', 'relay-1', 'relay-2']);
  expect(logs).toEqual([]);
});

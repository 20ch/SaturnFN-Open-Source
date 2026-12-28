import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { discordIpcPaths, startDiscordPresence, type DiscordActivity } from '../src/main/discord-presence';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function frame(opcode: number, data: unknown) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
  const header = Buffer.alloc(8);
  header.writeUInt32LE(opcode);
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

/** A stand-in Discord client; `answer` replies to each SET_ACTIVITY (Discord's ERROR when it refuses a field). */
async function discord(listenImmediately = true, answer?: (data: any) => unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'saturn-rpc-'));
  const path = join(dir, 'discord-ipc-0');
  const messages: Array<{ opcode: number; data: any }> = [];
  const sockets: Socket[] = [];
  const server = createServer(socket => {
    sockets.push(socket);
    let buffer = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, typeof chunk === 'string' ? Buffer.from(chunk) : chunk]);
      while (buffer.length >= 8) {
        const opcode = buffer.readUInt32LE(0), length = buffer.readUInt32LE(4);
        if (buffer.length < 8 + length) return;
        const payload = buffer.subarray(8, 8 + length);
        buffer = buffer.subarray(8 + length);
        messages.push({ opcode, data: opcode === 4 ? payload.toString() : JSON.parse(payload.toString()) });
        if (opcode === 0) {
          const ready = frame(1, { cmd: 'DISPATCH', evt: 'READY', data: {} });
          // Exercise partial headers and multiple frames in one chunk.
          socket.write(ready.subarray(0, 3));
          socket.write(Buffer.concat([ready.subarray(3), frame(3, Buffer.from('ping'))]));
        }
        const reply = opcode === 1 && answer?.(messages.at(-1)!.data);
        if (reply) socket.write(frame(1, reply));
      }
    });
  });
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const listen = () => new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => { server.removeListener('error', reject); resolve(); });
  });
  if (listenImmediately) await listen();
  return { path, messages, sockets, listen };
}

test('discovers desktop IPC paths on Windows, macOS and Linux', () => {
  expect(discordIpcPaths('win32', {})).toEqual(
    Array.from({ length: 10 }, (_, index) => `\\\\?\\pipe\\discord-ipc-${index}`));
  const paths = discordIpcPaths('darwin', { TMPDIR: '/private/tmp/discord/', TMP: '/private/tmp/discord', TEMP: 'relative' }, '/tmp');
  expect(paths).toHaveLength(20);
  expect(paths[0]).toBe('/private/tmp/discord/discord-ipc-0');
  expect(paths[19]).toBe('/tmp/discord-ipc-9');
  expect(discordIpcPaths('linux', { XDG_RUNTIME_DIR: '/run/user/1000' }, '/tmp')[0])
    .toBe('/run/user/1000/discord-ipc-0');
});

const LAUNCHER: DiscordActivity = { type: 0, details: 'Dans le launcher', state: 'Sur l’accueil', assets: { large_image: 'saturn' } };
const LOBBY: DiscordActivity = { type: 0, details: 'Dans le lobby · Duo', state: 'En groupe', party: { id: 'a'.repeat(32), size: [2, 2] } };
const activities = (peer: Awaited<ReturnType<typeof discord>>) =>
  peer.messages.filter(message => message.data?.cmd === 'SET_ACTIVITY').map(message => message.data.args.activity);

test('publishes the requested presence, answers ping and clears on shutdown', async () => {
  const peer = await discord();
  const presence = startDiscordPresence(LAUNCHER, { paths: [join(tmpdir(), 'saturn-no-discord-socket'), peer.path], pid: 12345 });
  cleanups.push(presence.stop);
  await expect.poll(() => activities(peer).length).toBe(1);
  expect(peer.messages[0]).toEqual({ opcode: 0, data: { v: 1, client_id: '9000000000081714725' } });
  const activity = peer.messages.find(message => message.data?.cmd === 'SET_ACTIVITY')!.data;
  expect(activity.args).toEqual({ pid: 12345, activity: LAUNCHER });
  expect(typeof activity.nonce).toBe('string');
  await expect.poll(() => peer.messages.some(message => message.opcode === 4 && message.data === 'ping')).toBe(true);
  presence.stop();
  presence.stop();
  presence.update(LOBBY);
  await expect.poll(() => peer.messages.some(message => message.data?.args?.activity === null)).toBe(true);
  expect(activities(peer)).toEqual([LAUNCHER, null]);
});

test('sends each change once, coalesced to Discord’s rate', async () => {
  const peer = await discord();
  const presence = startDiscordPresence(null, { paths: [peer.path], minIntervalMs: 150 });
  cleanups.push(presence.stop);
  presence.update(LAUNCHER);
  await expect.poll(() => activities(peer)).toEqual([LAUNCHER]);
  // Within the interval only the latest change goes out, once; a repeated activity is never sent again.
  presence.update({ ...LAUNCHER, state: 'Regarde la boutique' });
  presence.update(LOBBY);
  presence.update(LOBBY);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(activities(peer)).toEqual([LAUNCHER]);
  await expect.poll(() => activities(peer)).toEqual([LAUNCHER, LOBBY]);
  presence.update(LOBBY);
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(activities(peer)).toEqual([LAUNCHER, LOBBY]);
});

test('a refused activity keeps the connection and the next change still goes out', async () => {
  const peer = await discord(true, data => data.args.activity?.state === 'x'
    ? { cmd: 'SET_ACTIVITY', evt: 'ERROR', nonce: data.nonce, data: { code: 4000, message: 'child "activity" fails' } } : null);
  const logged: string[] = [];
  const presence = startDiscordPresence({ ...LAUNCHER, state: 'x' }, { paths: [peer.path], minIntervalMs: 0, retryMs: 30, log: line => logged.push(line) });
  cleanups.push(presence.stop);
  await expect.poll(() => logged).toEqual(['Discord a refusé la présence : child "activity" fails']);
  presence.update(LAUNCHER);
  await expect.poll(() => activities(peer)).toEqual([{ ...LAUNCHER, state: 'x' }, LAUNCHER]);
  expect(peer.messages.filter(message => message.opcode === 0)).toHaveLength(1);
});

test('connects when Discord opens after the launcher and reconnects after a disconnect', async () => {
  const peer = await discord(false);
  const presence = startDiscordPresence(LAUNCHER, { paths: [peer.path], retryMs: 30 });
  cleanups.push(presence.stop);
  await new Promise(resolve => setTimeout(resolve, 70));
  expect(peer.messages).toEqual([]);
  await peer.listen();
  await expect.poll(() => activities(peer).length).toBe(1);
  // The latest activity goes to the restarted Discord.
  presence.update(LOBBY);
  peer.sockets[0].destroy();
  await expect.poll(() => activities(peer).at(-1)).toEqual(LOBBY);
  presence.stop();
});

test('moves past an unresponsive client instead of blocking launcher startup', async () => {
  const peer = await discord();
  const stalledPath = join(tmpdir(), `saturn-stalled-${process.pid}.sock`);
  const sockets: Socket[] = [];
  const stalled = createServer(socket => { sockets.push(socket); });
  await new Promise<void>(resolve => stalled.listen(stalledPath, resolve));
  cleanups.push(() => { for (const socket of sockets) socket.destroy(); stalled.close(); });
  const presence = startDiscordPresence(LAUNCHER, { paths: [stalledPath, peer.path], handshakeTimeoutMs: 30 });
  cleanups.push(presence.stop);
  await expect.poll(() => peer.messages.some(message => message.data?.cmd === 'SET_ACTIVITY')).toBe(true);
});

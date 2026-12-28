import { randomUUID } from 'node:crypto';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export const DISCORD_APPLICATION_ID = '9000000000081714725';
/** A Rich Presence activity (https://discord.com/developers/docs/events/gateway-events#activity-object): Discord shows `party.size`
 *  next to `state`, counts up from `timestamps.start` and only accepts https button links. */
export type DiscordActivity = {
  type: 0; details?: string; state?: string; timestamps?: { start: number };
  assets?: { large_image?: string; large_text?: string; small_image?: string; small_text?: string };
  party?: { id: string; size: [number, number] };
  buttons?: Array<{ label: string; url: string }>;
};
export type DiscordPresence = {
  /** The activity to show; repeated values are sent once, and changes at most every `minIntervalMs`. */
  update(activity: DiscordActivity | null): void;
  /** On app quit: clears the activity. Hiding/minimizing the launcher keeps it. */
  stop(): void;
};

const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_WRITE_BYTES = 64 * 1024;

/** Discord's desktop client listens on one of ten local sockets. Never use TCP or a Discord user token.
 * https://discord.com/developers/docs/topics/rpc#rpc-over-ipc */
export function discordIpcPaths(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env,
  temporaryDirectory = tmpdir()): string[] {
  if (platform === 'win32') return Array.from({ length: 10 }, (_, index) => `\\\\?\\pipe\\discord-ipc-${index}`);
  const roots = [...new Set([env.XDG_RUNTIME_DIR, env.TMPDIR, env.TMP, env.TEMP, temporaryDirectory, '/tmp']
    .filter((value): value is string => typeof value === 'string' && !value.includes('\0') && isAbsolute(value))
    .map(value => resolve(value)))];
  return roots.flatMap(root => Array.from({ length: 10 }, (_, index) => join(root, `discord-ipc-${index}`)));
}

function frame(opcode: number, data: unknown): Buffer {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
  const header = Buffer.alloc(8);
  header.writeUInt32LE(opcode, 0);
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

export type DiscordPresenceOptions = {
  /** Test overrides are local IPC paths, not network endpoints. */
  paths?: readonly string[];
  pid?: number;
  retryMs?: number;
  connectTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  /** Discord accepts 5 activity updates per 20 seconds. */
  minIntervalMs?: number;
  /** Discord's refusal of an activity (an invalid field), for the launcher's log. */
  log?: (line: string) => void;
};

/** Starts immediately without waiting for Discord. A missing/restarted Discord client is retried quietly and gets the
 *  latest activity once it answers. */
export function startDiscordPresence(initial: DiscordActivity | null = null, options: DiscordPresenceOptions = {}): DiscordPresence {
  const paths = options.paths ?? discordIpcPaths();
  const pid = options.pid ?? process.pid;
  const retryMs = options.retryMs ?? 15000;
  const connectTimeoutMs = options.connectTimeoutMs ?? 1500;
  const handshakeTimeoutMs = options.handshakeTimeoutMs ?? 5000;
  const minIntervalMs = options.minIntervalMs ?? 4000;
  let stopped = false, nextPath = 0, ready = false;
  let socket: Socket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  // The activity wanted now, the one Discord last received on this connection, and when.
  let wanted = initial, sent: string | null = null, sentAt = -Infinity;
  let sendTimer: ReturnType<typeof setTimeout> | undefined;
  let send: ((payload: unknown) => void) | null = null;

  function activity(value: DiscordActivity | null) {
    return { cmd: 'SET_ACTIVITY', args: { pid, activity: value }, nonce: randomUUID() };
  }

  function flush() {
    clearTimeout(sendTimer);
    sendTimer = undefined;
    if (stopped || !ready || !send) return;
    const text = JSON.stringify(wanted);
    if (text === sent) return;
    const wait = sentAt + minIntervalMs - Date.now();
    if (wait > 0) {
      sendTimer = setTimeout(flush, wait);
      sendTimer.unref();
      return;
    }
    sent = text; sentAt = Date.now();
    send(activity(wanted));
  }

  function retry() {
    if (stopped || retryTimer) return;
    nextPath = 0;
    retryTimer = setTimeout(() => { retryTimer = undefined; attempt(); }, retryMs);
    retryTimer.unref();
  }

  function attempt() {
    if (stopped || socket) return;
    const path = paths[nextPath++];
    if (!path) { retry(); return; }
    let client: Socket;
    try { client = createConnection({ path }); }
    catch { queueMicrotask(attempt); return; }
    socket = client;
    ready = false;
    let buffer = Buffer.alloc(0);

    function failed() {
      if (socket !== client) return;
      const hadPresence = ready;
      socket = null;
      ready = false;
      send = null; sent = null;
      clearTimeout(sendTimer);
      sendTimer = undefined;
      clearTimeout(deadline);
      deadline = undefined;
      client.destroy();
      if (!stopped) {
        if (hadPresence) retry();
        else queueMicrotask(attempt);
      }
    }

    function write(opcode: number, payload: unknown) {
      if (stopped || socket !== client || client.destroyed || !client.writable || client.writableLength > MAX_WRITE_BYTES) {
        failed(); return;
      }
      try { client.write(frame(opcode, payload)); } catch { failed(); }
    }

    client.unref();
    deadline = setTimeout(failed, connectTimeoutMs);
    deadline.unref();
    client.on('error', failed);
    client.on('close', failed);
    client.on('end', failed);
    client.once('connect', () => {
      if (stopped || socket !== client) return;
      clearTimeout(deadline);
      deadline = setTimeout(failed, handshakeTimeoutMs);
      deadline.unref();
      write(0, { v: 1, client_id: DISCORD_APPLICATION_ID });
    });
    client.on('data', chunk => {
      if (stopped || socket !== client) return;
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      if (buffer.length + bytes.length > MAX_FRAME_BYTES + 8) { failed(); return; }
      buffer = Buffer.concat([buffer, bytes]);
      while (buffer.length >= 8 && socket === client && !stopped) {
        const opcode = buffer.readUInt32LE(0), length = buffer.readUInt32LE(4);
        if (length > MAX_FRAME_BYTES) { failed(); return; }
        if (buffer.length < 8 + length) return;
        const payload = buffer.subarray(8, 8 + length);
        buffer = buffer.subarray(8 + length);
        if (opcode === 2) { failed(); return; }
        if (opcode === 3) { write(4, payload); continue; }
        if (opcode === 4) continue;
        if (opcode !== 1) { failed(); return; }
        let message: { evt?: unknown; cmd?: unknown; data?: { message?: unknown } };
        try { message = JSON.parse(payload.toString('utf8')); } catch { failed(); return; }
        if (!message || typeof message !== 'object') { failed(); return; }
        // A refused activity keeps the connection: the next change is sent as usual, the same one is not repeated.
        if (message.evt === 'ERROR' && ready && message.cmd === 'SET_ACTIVITY') {
          options.log?.(`Discord a refusé la présence : ${String(message.data?.message ?? 'erreur inconnue').slice(0, 200)}`);
          continue;
        }
        if (message.evt === 'ERROR') { failed(); return; }
        if (message.cmd === 'DISPATCH' && message.evt === 'READY' && !ready) {
          ready = true;
          clearTimeout(deadline);
          deadline = undefined;
          send = payload => write(1, payload);
          sentAt = -Infinity;
          flush();
        }
      }
    });
  }

  // The launcher starts without waiting for either a socket connection or a handshake.
  queueMicrotask(attempt);
  const update = (next: DiscordActivity | null) => {
    if (stopped) return;
    wanted = next;
    if (!sendTimer) flush();
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(retryTimer);
    clearTimeout(deadline);
    clearTimeout(sendTimer);
    const client = socket, hadPresence = ready;
    socket = null;
    ready = false;
    send = null;
    if (!client) return;
    const shutdown = setTimeout(() => client.destroy(), 250);
    shutdown.unref();
    client.once('close', () => clearTimeout(shutdown));
    try {
      if (hadPresence && !client.destroyed && client.writable && client.writableLength <= MAX_WRITE_BYTES)
        client.end(frame(1, activity(null)));
      else client.destroy();
    } catch { client.destroy(); }
  };
  return { update, stop };
}

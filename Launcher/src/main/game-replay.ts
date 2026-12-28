import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statfsSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import type { Language } from '@shared/types';
import { processExecutable } from './processes';

const run = promisify(execFile);
const MB = 1024 * 1024;

// A chunk fits through the reverse proxy. Retrying the same offset never appends it twice.
export async function uploadVideo(path: string, url: string, token: string, signal: AbortSignal, send = fetch) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    if (!size || size > 512 * MB) return;
    for (let start = 0; start < size;) {
      const bytes = new Uint8Array(Math.min(MB, size - start));
      const { bytesRead } = await file.read(bytes, 0, bytes.length, start);
      if (bytesRead !== bytes.length) return;
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        const response = await send(url, { method: 'PUT', redirect: 'error', body: bytes,
          signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'video/mp4',
            'Content-Range': 'bytes ' + start + '-' + (start + bytesRead - 1) + '/' + size } }).catch(() => null);
        await response?.body?.cancel().catch(() => {});
        if (response?.ok) break;
        if (attempt === 2 || (response && response.status < 500 && response.status !== 429)) return;
        await delay(1000 * (attempt + 1), undefined, { signal });
      }
      start += bytesRead;
    }
  } finally { await file.close(); }
}

function record(helper: string, pid: number, path: string) {
  const child = spawn(helper, [String(pid), path], { stdio: ['pipe', 'ignore', 'ignore'] });
  child.stdin.on('error', () => {});
  const done = new Promise<string | null>(resolve => {
    child.once('error', () => resolve(null));
    child.once('close', code => resolve(code === 0 ? path : null));
  });
  return { done, finish() {
    child.stdin.end();
    const timeout = setTimeout(() => child.kill('SIGKILL'), 20000);
    void done.then(() => clearTimeout(timeout));
  } };
}

type Match = {
  job: string; dir: string; timer: NodeJS.Timeout; reports: Set<string>;
  parts: Promise<string | null>[]; writer?: ReturnType<typeof record>; uploads: Promise<void>;
};

export class GameReplay {
  private pid = 0;
  private match?: Match;
  private session = new AbortController();
  private readonly root: string;

  constructor(private options: { server: string; helper: string; saved: string; userData: string;
    consent: (language: Language) => Promise<boolean>; executableOf?: typeof processExecutable }) {
    this.root = join(options.userData, 'MatchReplays');
    // A crash can leave an unfinished file. Never resume or submit a previous session.
    try { rmSync(this.root, { recursive: true, force: true }); } catch { /* optional */ }
  }

  async prepare(language: Language) {
    this.dispose();
    this.session = new AbortController();
    try {
      if (!this.options.server.startsWith('https://') || !await this.options.consent(language)) return false;
      await run(this.options.helper, ['--permission'], { timeout: 60000 });
      return !this.session.signal.aborted;
    } catch { return false; }
  }

  private client() {
    try {
      const { pid, executable } = JSON.parse(readFileSync(join(this.options.saved, 'client-pid.json'), 'utf8'));
      const expected = join(this.options.saved, 'Runtime/FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping');
      if (Number.isInteger(pid) && pid > 0 && executable === expected && (this.options.executableOf ?? processExecutable)(pid) === expected) return pid;
    } catch { /* no running client */ }
    return 0;
  }

  bindClient() { if (!this.session.signal.aborted) this.pid = this.client(); }

  start(job: string) {
    if (this.match?.job === job) return;
    this.clear();
    if (!this.pid || this.pid !== this.client()) return;
    try {
      mkdirSync(this.root, { recursive: true, mode: 0o700 });
      const disk = statfsSync(this.root);
      if (disk.bavail * disk.bsize < 1536 * MB) return;
      this.match = { job, dir: mkdtempSync(join(this.root, 'match-')), reports: new Set(), parts: [], uploads: Promise.resolve(),
        timer: setTimeout(() => this.stop(job), 3600000) };
      this.segment(this.match);
    } catch { this.clear(); }
  }

  private segment(match: Match) {
    const writer = record(this.options.helper, this.pid, join(match.dir, match.parts.length + '.mp4'));
    match.writer = writer;
    match.parts.push(writer.done);
  }

  stop(job: string) {
    const match = this.match;
    if (!match || match.job !== job || !match.writer) return;
    match.writer.finish();
    match.writer = undefined;
    clearTimeout(match.timer);
    match.timer = setTimeout(() => this.clear(), 120000);
  }

  report(job: string, id: string, token: string) {
    const match = this.match;
    if (!match || match.job !== job || !/^[0-9a-f]{24}$/.test(id) || match.reports.has(id)) return;
    match.reports.add(id);
    // Seal a consistent prefix now. Keep recording for later reports, including after an elimination.
    const parts = match.parts.slice(), signal = this.session.signal;
    if (match.writer) {
      match.writer.finish();
      match.writer = undefined;
      if (this.pid === this.client()) this.segment(match);

    }
    match.uploads = match.uploads.then(async () => {
      const paths = (await Promise.all(parts)).filter((p): p is string => p !== null);
      if (!paths.length || signal.aborted) return;
      const combined = join(match.dir, 'upload.mp4');
      try {
        if (paths.length > 1) await run(this.options.helper, ['--join', combined, ...paths], { signal, timeout: 90000 });
        await uploadVideo(paths.length > 1 ? combined : paths[0], this.options.server + '/v1/launcher/replay/' + id, token, signal);
      } finally { await rm(combined, { force: true }); }
    }).catch(() => { /* the moderator still receives host telemetry */ });
    if (!match.writer && this.pid !== this.client()) this.clear();
  }

  private clear() {
    const match = this.match;
    if (!match) return;
    this.match = undefined;
    clearTimeout(match.timer);
    match.writer?.finish();
    void Promise.all([...match.parts, match.uploads]).then(() => rm(match.dir, { recursive: true, force: true })).catch(() => {});
  }

  dispose() { this.pid = 0; this.session.abort(); this.clear(); }
}

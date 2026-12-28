import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { DownloadError, downloadFile, type DownloadProgress } from '../src/main/download';

const data = randomBytes(1024 * 1024);
const sha256 = createHash('sha256').update(data).digest('hex');
type Options = { ignoreRange?: boolean; dropAfter?: number; drops?: number; status?: number; slow?: boolean };
const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

async function serve(options: Options = {}) {
  const ranges: Array<string | undefined> = [];
  let requests = 0;
  const server: Server = createServer(async (req, res) => {
    requests++; ranges.push(req.headers.range);
    if (options.status) { res.writeHead(options.status); res.end(); return; }
    const match = !options.ignoreRange && /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    const start = match ? Number(match[1]) : 0;
    const body = data.subarray(start);
    res.writeHead(match ? 206 : 200, { 'Content-Length': body.length,
      ...(match ? { 'Content-Range': `bytes ${start}-${data.length - 1}/${data.length}` } : {}) });
    if (options.dropAfter && requests === 1) { res.write(body.subarray(0, options.dropAfter)); setTimeout(() => res.socket?.destroy(), 20); return; }
    if (options.drops && requests <= options.drops) { res.write(body.subarray(0, 100 * 1024)); setTimeout(() => res.socket?.destroy(), 20); return; }
    if (options.slow) {
      for (let offset = 0; offset < body.length; offset += 64 * 1024) {
        if (res.destroyed) return;
        res.write(body.subarray(offset, offset + 64 * 1024));
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      res.end(); return;
    }
    res.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => { server.closeAllConnections(); server.close(); });
  const address = server.address() as { port: number };
  return { url: `http://127.0.0.1:${address.port}/build.zip`, ranges, get requests() { return requests; } };
}
function destination() {
  const dir = mkdtempSync(join(tmpdir(), 'saturn-download-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'build.zip');
}

test('downloads the whole file, removes the .part and reports full progress', async () => {
  const server = await serve(), dest = destination(), progress: DownloadProgress[] = [];
  await downloadFile({ url: server.url, dest, size: data.length, sha256, onProgress: p => progress.push(p) });
  expect(readFileSync(dest).equals(data)).toBe(true);
  expect(existsSync(dest + '.part')).toBe(false);
  expect(progress.at(-1)).toMatchObject({ done: data.length, total: data.length });
});

test('resumes from an existing .part with a Range request', async () => {
  const server = await serve(), dest = destination();
  writeFileSync(dest + '.part', data.subarray(0, 300 * 1024));
  await downloadFile({ url: server.url, dest, size: data.length, sha256 });
  expect(server.ranges).toEqual(['bytes=307200-']);
  expect(readFileSync(dest).equals(data)).toBe(true);
});

test('restarts from zero when the server ignores Range', async () => {
  const server = await serve({ ignoreRange: true }), dest = destination();
  writeFileSync(dest + '.part', data.subarray(0, 300 * 1024));
  await downloadFile({ url: server.url, dest, size: data.length, sha256 });
  expect(readFileSync(dest).length).toBe(data.length);
  expect(readFileSync(dest).equals(data)).toBe(true);
});

test('retries after a dropped connection', async () => {
  const server = await serve({ dropAfter: 400 * 1024 }), dest = destination();
  await downloadFile({ url: server.url, dest, size: data.length, sha256, retryDelayMs: () => 0 });
  expect(server.requests).toBe(2);
  expect(readFileSync(dest).equals(data)).toBe(true);
});

test('rejects a wrong checksum and deletes everything', async () => {
  const server = await serve(), dest = destination();
  const error = await downloadFile({ url: server.url, dest, size: data.length, sha256: 'f'.repeat(64) }).catch(e => e);
  expect(error).toBeInstanceOf(DownloadError);
  expect(error.code).toBe('checksum');
  expect(existsSync(dest)).toBe(false);
  expect(existsSync(dest + '.part')).toBe(false);
});

test('pauses on abort and keeps the .part', async () => {
  const server = await serve({ slow: true }), dest = destination(), controller = new AbortController();
  const error = await downloadFile({ url: server.url, dest, size: data.length, sha256, signal: controller.signal,
    onProgress: p => { if (p.done > 0) controller.abort(); } }).catch(e => e);
  expect(error).toBeInstanceOf(DownloadError);
  expect(error.code).toBe('aborted');
  expect(existsSync(dest + '.part')).toBe(true);
});

test('does not retry a 404', async () => {
  const server = await serve({ status: 404 }), dest = destination();
  const error = await downloadFile({ url: server.url, dest, size: data.length, sha256, retryDelayMs: () => 0 }).catch(e => e);
  expect(error.code).toBe('http');
  expect(server.requests).toBe(1);
});

test('returns at once when dest already exists with the right hash', async () => {
  const server = await serve(), dest = destination();
  writeFileSync(dest, data);
  await downloadFile({ url: server.url, dest, size: data.length, sha256 });
  expect(server.requests).toBe(0);
});

test('downloads without a known size, checking only the hash', async () => {
  const server = await serve(), dest = destination(), progress: DownloadProgress[] = [];
  await downloadFile({ url: server.url, dest, sha256, onProgress: p => progress.push(p) });
  expect(readFileSync(dest).equals(data)).toBe(true);
  expect(progress.at(-1)).toMatchObject({ done: data.length, total: data.length });
});

test('a write error rejects instead of hanging', async () => {
  const server = await serve(), base = destination(), locked = join(base, '..', 'locked');
  mkdirSync(locked); chmodSync(locked, 0o555); // empty, so the temp folder cleanup still removes it
  const error = await Promise.race([
    downloadFile({ url: server.url, dest: join(locked, 'build.zip'), size: data.length, sha256, retryDelayMs: () => 0 }).catch(e => e),
    new Promise(resolve => setTimeout(() => resolve('hung'), 4000)),
  ]);
  expect(error).toBeInstanceOf(DownloadError);
  expect((error as DownloadError).code).toBe('io');
});

test('drops spread over a long download do not use up the retries', async () => {
  const server = await serve({ drops: 7 }), dest = destination();
  await downloadFile({ url: server.url, dest, size: data.length, sha256, retryDelayMs: () => 0 });
  expect(server.requests).toBe(8);
  expect(readFileSync(dest).equals(data)).toBe(true);
});

test('without a hash, resumes from the .part without re-reading it and checks the length only', async () => {
  const server = await serve(), dest = destination(), progress: DownloadProgress[] = [];
  writeFileSync(dest + '.part', data.subarray(0, 300 * 1024));
  await downloadFile({ url: server.url, dest, onProgress: p => progress.push(p) });
  expect(server.ranges).toEqual(['bytes=307200-']);
  expect(readFileSync(dest).equals(data)).toBe(true);
  expect(progress.some(p => p.verifying)).toBe(false);
});

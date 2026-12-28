import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { GameReplay, uploadVideo } from '../src/main/game-replay';

const dirs: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'saturn-video-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('a report sends exactly the player clip, using bounded authenticated chunks', async () => {
  const file = join(temp(), 'clip.mp4');
  writeFileSync(file, Buffer.alloc(1048577, 123));
  const chunks: string[] = [];
  await uploadVideo(file, 'https://test.invalid/upload', 'test', new AbortController().signal, async (url, init) => {
    expect(url).toBe('https://test.invalid/upload');
    expect(init?.redirect).toBe('error');
    expect(init?.method).toBe('PUT');
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer test');
    chunks.push(headers.get('content-range')!);
    expect((init?.body as Uint8Array).length).toBe(chunks.length === 1 ? 1048576 : 1);
    return new Response(null, { status: 204 });
  });
  expect(chunks).toEqual(['bytes 0-1048575/1048577', 'bytes 1048576-1048576/1048577']);
});

test('no recording before consent, no other app, one upload per report, no previous match after switching jobs', async () => {
  const dir = temp(), helper = join(dir, 'helper');
  writeFileSync(helper, `#!/bin/sh
case "$1" in
  --permission) exit 0 ;;
  --join) out=$2; shift 2; cat "$@" >"$out" ;;
  *) printf "part" > "$2"; cat >/dev/null ;;
esac
`, { mode: 0o700 });
  const executable = join(dir, 'Runtime/FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping');
  writeFileSync(join(dir, 'client-pid.json'), JSON.stringify({ pid: 57, executable }));
  let approved = false, actual = '/another/app';
  const replay = new GameReplay({ userData: dir, saved: dir, helper, server: 'https://test.invalid',
    consent: async () => approved, executableOf: () => actual });
  const uploads: string[] = [];
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    uploads.push(Buffer.from(init.body as Uint8Array).toString());
    return new Response(null, { status: 204 });
  });
  const one = '1'.repeat(24), two = '2'.repeat(24);
  try {
    expect(await replay.prepare('fr')).toBe(false);
    replay.start('old');
    approved = true;
    expect(await replay.prepare('fr')).toBe(true);
    replay.bindClient(); replay.start('wrong-process');
    expect(readdirSync(dir)).not.toContain('MatchReplays');
    actual = executable;
    replay.bindClient(); replay.start('current');
    replay.report('other', one, 'test');
    replay.report('current', one, 'test');
    replay.report('current', one, 'test');
    replay.stop('current');
    replay.report('current', two, 'test');
    replay.start('new');
    replay.report('current', '3'.repeat(24), 'test');
    await vi.waitFor(() => expect(uploads).toEqual(['part', 'partpart']));
    await vi.waitFor(() => expect(readdirSync(join(dir, 'MatchReplays'))).toHaveLength(1));
  } finally { replay.dispose(); }
  await vi.waitFor(() => expect(readdirSync(join(dir, 'MatchReplays'))).toHaveLength(0));
});

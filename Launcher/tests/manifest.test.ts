import { expect, test } from 'vitest';
import { fetchLauncherUpdate, fetchManifest, ManifestError, manifestStatus, parseLauncherUpdate, parseManifest } from '../src/main/manifest';
import { secureHttpsFetch } from '../src/main/secure-fetch';

const valid = {
  schema: 1,
  build: { version: '13.40-CL-14190742-Mac', url: 'https://cdn.example.com/13.40.zip', size: 51971424291, sha256: 'a'.repeat(64) },
  engine: { version: '2026.10.16-a79ff16', url: 'https://cdn.example.com/engine.zip', sha256: 'b'.repeat(64) },
};
const clone = () => structuredClone(valid) as any;
const fakeFetch = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;
const code = (fn: () => unknown) => { try { fn(); } catch (error) { return error instanceof ManifestError ? [error.code, error.message] : ['other', String(error)]; } return ['none', '']; };

test('a valid manifest is returned as is', () => {
  expect(parseManifest(valid)).toEqual(valid);
});

test('engine-only releases work before the Fortnite archive is published', () => {
  const { engine } = valid;
  expect(parseManifest({ schema: 1, engine })).toEqual({ schema: 1, engine });
  expect(code(() => parseManifest({ schema: 1, engine, build: null }))[0]).toBe('invalid');
});

test('server cosmetic paks are SaturnFN paks over HTTPS with an exact size and SHA256', () => {
  const pak = { name: 'z_SaturnPickaxes_P.pak', url: 'https://cdn.example.com/z_SaturnPickaxes_P-0.pak', size: 50_000_000, sha256: 'd'.repeat(64) };
  expect(parseManifest({ ...valid, cosmetics: [pak] })).toEqual({ ...valid, cosmetics: [pak] });
  const numbered = { ...pak, name: 'z_SaturnModernEmotesData_1_P.pak' };
  expect(parseManifest({ ...valid, cosmetics: [pak, numbered] }).cosmetics).toEqual([pak, numbered]);
  for (const patch of [{ name: 'pakchunk0-Mac.pak' }, { name: '../z_SaturnPickaxes_P.pak' }, { url: 'http://cdn.example.com/a.pak' },
    { size: 0 }, { sha256: 'bad' }]) {
    expect(code(() => parseManifest({ ...valid, cosmetics: [{ ...pak, ...patch }] }))[0]).toBe('invalid');
  }
  expect(code(() => parseManifest({ ...valid, cosmetics: [pak, pak] }))[0]).toBe('invalid');
  expect(code(() => parseManifest({ ...valid, cosmetics: pak }))[0]).toBe('invalid');
});

test('a manifest lists up to 64 cosmetic paks', () => {
  const pak = { name: 'z_SaturnPickaxes_P.pak', url: 'https://cdn.example.com/a.pak', size: 1, sha256: 'd'.repeat(64) };
  const paks = Array.from({ length: 65 }, (_, i) => ({ ...pak, name: `z_SaturnPak${i}_P.pak` }));
  expect(parseManifest({ ...valid, cosmetics: paks.slice(0, 64) }).cosmetics).toHaveLength(64);
  expect(code(() => parseManifest({ ...valid, cosmetics: paks }))).toEqual(['invalid', 'Le manifeste est invalide : cosmetics.']);
});

test('the self-updater reads only the launcher entry, so later changes to other sections never block it', () => {
  const launcher = { version: '1.3.0-arena.37', url: 'https://cdn.example.com/SaturnFN.zip', sha256: 'c'.repeat(64), size: 230_000_000,
    dmgUrl: 'https://cdn.example.com/SaturnFN.dmg' };
  // The 2026-12-03 lockout: a pak name launchers up to arena.35 refused. Also more paks, an unknown section, a new schema.
  const later = { schema: 2, engine: { version: 'next' }, cosmetics: [{ name: 'z_SaturnModernEmotesData_1_P.pak' }, ...Array(80).fill({})],
    extra: true, launcher: { ...launcher, notes: 'ignored' } };
  expect(parseLauncherUpdate(later)).toEqual(launcher);
  expect(parseLauncherUpdate({ schema: 1, engine: valid.engine })).toBeUndefined();
  for (const broken of [null, [], 'manifest', { launcher }, { schema: 0, launcher }, { schema: '1', launcher }, { schema: 1, launcher: null },
    { schema: 1, launcher: { ...launcher, url: 'http://cdn.example.com/SaturnFN.zip' } }, { schema: 1, launcher: { ...launcher, size: 0 } }]) {
    expect(code(() => parseLauncherUpdate(broken))[0]).toBe('invalid');
  }
});

test('fetching the launcher update shares the manifest transport errors', async () => {
  const launcher = { version: '1.1.0', url: 'https://cdn.example.com/SaturnFN.zip', sha256: 'c'.repeat(64), size: 1 };
  await expect(fetchLauncherUpdate('https://cdn.example.com/m.json', fakeFetch(200, JSON.stringify({ schema: 1, launcher, cosmetics: 'x' }))))
    .resolves.toEqual(launcher);
  await expect(fetchLauncherUpdate('https://cdn.example.com/m.json', fakeFetch(404, ''))).rejects.toMatchObject({ code: 'unreachable' });
  await expect(fetchLauncherUpdate('https://cdn.example.com/m.json', fakeFetch(200, '<html>'))).rejects.toMatchObject({ code: 'invalid' });
  await expect(fetchLauncherUpdate('')).rejects.toMatchObject({ code: 'unconfigured' });
});

test('launcher releases require HTTPS, a version, a SHA256 and a positive archive size', () => {
  const launcher = { version: '1.1.0', url: 'https://cdn.example.com/SaturnFN-1.1.0-universal.zip', sha256: 'c'.repeat(64), size: 230_000_000 };
  expect(parseManifest({ ...valid, launcher })).toEqual({ ...valid, launcher });
  expect(parseManifest({ ...valid, launcher: { ...launcher, version: '1.1.0+build.1' } }).launcher?.version).toBe('1.1.0+build.1');
  for (const patch of [{ url: 'http://cdn.example.com/app.zip' }, { url: 'https://secret:password@example.com/app.zip' },
    { version: '../bad' }, { version: '01.2.0' }, { size: -1 }, { size: 1.5 }, { sha256: 'bad' }, { dmgUrl: 'file:///tmp/app.dmg' }]) {
    expect(code(() => parseManifest({ ...valid, launcher: { ...launcher, ...patch } }))[0]).toBe('invalid');
  }
});

test('invalid fields are rejected with the field name', () => {
  const http = clone(); http.build.url = 'http://cdn.example.com/13.40.zip';
  expect(code(() => parseManifest(http))).toEqual(['invalid', 'Le manifeste est invalide : build.url.']);
  const sha = clone(); sha.engine.sha256 = 'abc';
  expect(code(() => parseManifest(sha))[0]).toBe('invalid');
  const size = clone(); size.build.size = 0;
  expect(code(() => parseManifest(size))[0]).toBe('invalid');
  const schema = clone(); schema.schema = 2;
  expect(code(() => parseManifest(schema))[0]).toBe('invalid');
});

test('fetching reports an unconfigured link, HTTP errors and bad JSON', async () => {
  await expect(fetchManifest('')).rejects.toMatchObject({ code: 'unconfigured', message: 'Le lien du build n’est pas encore configuré.' });
  await expect(fetchManifest('http://cdn.example.com/m.json', fakeFetch(200, JSON.stringify(valid)))).rejects.toMatchObject({ code: 'invalid' });
  await expect(fetchManifest('https://cdn.example.com/m.json', fakeFetch(404, ''))).rejects.toMatchObject({ code: 'unreachable', message: 'Le manifeste est injoignable (HTTP 404).' });
  await expect(fetchManifest('https://cdn.example.com/m.json', fakeFetch(200, '<html>'))).rejects.toMatchObject({ code: 'invalid' });
  await expect(fetchManifest('https://cdn.example.com/m.json', fakeFetch(200, JSON.stringify(valid)))).resolves.toEqual(valid);
});

test('manifestStatus never throws', async () => {
  expect(await manifestStatus('')).toEqual({ status: 'unconfigured', error: 'Le lien du build n’est pas encore configuré.' });
  expect(await manifestStatus('https://cdn.example.com/m.json', fakeFetch(200, JSON.stringify(valid)))).toEqual({ status: 'ok', manifest: valid });
});

test('manifest redirects stay on HTTPS and reject a downgrade before following it', async () => {
  const requested: string[] = [];
  const transport = (async (input, options) => {
    const url = String(input); requested.push(url);
    expect(options?.redirect).toBe('manual');
    return new Response(null, { status: 302, headers: { location: 'http://cdn.example.com/manifest.json' } });
  }) as typeof fetch;
  await expect(fetchManifest('https://releases.example.com/manifest.json', transport)).rejects.toMatchObject({ code: 'unreachable' });
  expect(requested).toEqual(['https://releases.example.com/manifest.json']);
});

test('manifest redirects can reach an HTTPS CDN and preserve no-store and the timeout signal', async () => {
  const requested: string[] = [];
  const transport = (async (input, options) => {
    const url = String(input); requested.push(url);
    expect(options?.redirect).toBe('manual');
    expect(options?.cache).toBe('no-store');
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    if (requested.length === 1) return new Response(null, { status: 307, headers: { location: 'https://cdn.example.com/releases/manifest.json' } });
    return new Response(JSON.stringify(valid));
  }) as typeof fetch;
  await expect(fetchManifest('https://releases.example.com/manifest.json', transport)).resolves.toEqual(valid);
  expect(requested).toEqual(['https://releases.example.com/manifest.json', 'https://cdn.example.com/releases/manifest.json']);
});

test('secure release downloads refuse credentials and stop after five redirects', async () => {
  let requests = 0;
  const transport = (async () => {
    requests++;
    return new Response(null, { status: 302, headers: { location: '/again' } });
  }) as typeof fetch;
  await expect(secureHttpsFetch(transport)('https://secret:password@example.com/file.zip')).rejects.toThrow('sans identifiants');
  expect(requests).toBe(0);
  await expect(secureHttpsFetch(transport)('https://example.com/file.zip')).rejects.toThrow('trop de redirections');
  expect(requests).toBe(6);
});

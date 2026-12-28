import type { LauncherRelease, Manifest, ManifestStatus } from '@shared/types';
import { secureHttpsFetch } from './secure-fetch';

export class ManifestError extends Error {
  constructor(readonly code: 'unconfigured' | 'unreachable' | 'invalid', message: string) { super(message); }
}

const invalid = (field: string) => new ManifestError('invalid', `Le manifeste est invalide : ${field}.`);
const isHttps = (value: unknown) => {
  if (typeof value !== 'string') return false;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; } catch { return false; }
};
const SHA256 = /^[a-f0-9]{64}$/;
/** SaturnFN's own paks only; the name also reserves the file in the runtime Paks folder. */
export const COSMETIC_PAK_NAME = /^z_Saturn[A-Za-z0-9]+(?:_[1-9][0-9]*)?_P\.pak$/;
/** Launchers up to 1.3.0-arena.36 refused more than 8 (and could then no longer update themselves). */
export const MAX_COSMETIC_PAKS = 64;

function parseLauncherRelease(launcher: any): LauncherRelease {
  if (!launcher || typeof launcher !== 'object') throw invalid('launcher');
  if (typeof launcher.version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(launcher.version)) throw invalid('launcher.version');
  if (!isHttps(launcher.url)) throw invalid('launcher.url');
  if (typeof launcher.sha256 !== 'string' || !SHA256.test(launcher.sha256)) throw invalid('launcher.sha256');
  if (!Number.isSafeInteger(launcher.size) || launcher.size <= 0) throw invalid('launcher.size');
  if (launcher.dmgUrl !== undefined && !isHttps(launcher.dmgUrl)) throw invalid('launcher.dmgUrl');
  return { version: launcher.version, url: launcher.url, size: launcher.size, sha256: launcher.sha256, ...(launcher.dmgUrl ? { dmgUrl: launcher.dmgUrl } : {}) };
}

export function parseManifest(value: unknown): Manifest {
  const manifest = value as any;
  if (!manifest || typeof manifest !== 'object') throw invalid('racine');
  if (manifest.schema !== 1) throw invalid('schema');
  for (const part of ['build', 'engine'] as const) {
    const entry = manifest[part];
    if (part === 'build' && entry === undefined) continue;
    if (!entry || typeof entry !== 'object') throw invalid(part);
    if (typeof entry.version !== 'string' || !entry.version) throw invalid(`${part}.version`);
    if (!isHttps(entry.url)) throw invalid(`${part}.url`);
    if (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) throw invalid(`${part}.sha256`);
  }
  const { build, engine } = manifest;
  if (build && (!Number.isSafeInteger(build.size) || build.size <= 0)) throw invalid('build.size');
  const launcher = manifest.launcher === undefined ? undefined : parseLauncherRelease(manifest.launcher);
  const { cosmetics } = manifest;
  if (cosmetics !== undefined) {
    if (!Array.isArray(cosmetics) || cosmetics.length > MAX_COSMETIC_PAKS) throw invalid('cosmetics');
    for (const pak of cosmetics) {
      if (!pak || typeof pak !== 'object' || typeof pak.name !== 'string' || !COSMETIC_PAK_NAME.test(pak.name)) throw invalid('cosmetics.name');
      if (!isHttps(pak.url)) throw invalid('cosmetics.url');
      if (!Number.isSafeInteger(pak.size) || pak.size <= 0) throw invalid('cosmetics.size');
      if (typeof pak.sha256 !== 'string' || !SHA256.test(pak.sha256)) throw invalid('cosmetics.sha256');
    }
    if (new Set(cosmetics.map((pak: { name: string }) => pak.name)).size !== cosmetics.length) throw invalid('cosmetics.name');
  }
  return { schema: 1, ...(build ? { build: { version: build.version, url: build.url, size: build.size, sha256: build.sha256 } } : {}),
    engine: { version: engine.version, url: engine.url, sha256: engine.sha256 },
    ...(launcher ? { launcher } : {}),
    ...(cosmetics ? { cosmetics: cosmetics.map((pak: any) => ({ name: pak.name, url: pak.url, size: pak.size, sha256: pak.sha256 })) } : {}) };
}

/** What the self-updater reads: only the launcher entry. Up to 1.3.0-arena.36 it checked the whole manifest, so a
 *  change elsewhere (a pak name, the number of paks) left older launchers unable to update themselves. The engine,
 *  build and cosmetics sections can now change, and the schema number grow, without stopping an update. */
export function parseLauncherUpdate(value: unknown): LauncherRelease | undefined {
  const manifest = value as any;
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw invalid('racine');
  if (!Number.isSafeInteger(manifest.schema) || manifest.schema < 1) throw invalid('schema');
  return manifest.launcher === undefined ? undefined : parseLauncherRelease(manifest.launcher);
}

async function fetchManifestJson(url: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<unknown> {
  if (!url) throw new ManifestError('unconfigured', 'Le lien du build n’est pas encore configuré.');
  if (!isHttps(url)) throw invalid('manifestUrl');
  let response: Response;
  try { response = await secureHttpsFetch(fetchImpl)(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' }); }
  catch { throw new ManifestError('unreachable', 'Le manifeste est injoignable (réseau).'); }
  if (!response.ok) throw new ManifestError('unreachable', `Le manifeste est injoignable (HTTP ${response.status}).`);
  try { return await response.json(); } catch { throw invalid('JSON'); }
}

export async function fetchManifest(url: string, fetchImpl: typeof fetch = fetch, timeoutMs = 10_000): Promise<Manifest> {
  return parseManifest(await fetchManifestJson(url, fetchImpl, timeoutMs));
}

export async function fetchLauncherUpdate(url: string, fetchImpl: typeof fetch = fetch, timeoutMs = 10_000): Promise<LauncherRelease | undefined> {
  return parseLauncherUpdate(await fetchManifestJson(url, fetchImpl, timeoutMs));
}

export async function manifestStatus(url: string, fetchImpl?: typeof fetch): Promise<ManifestStatus> {
  try { return { status: 'ok', manifest: await fetchManifest(url, fetchImpl) }; }
  catch (error) {
    if (error instanceof ManifestError) return { status: error.code, error: error.message };
    return { status: 'unreachable', error: 'Le manifeste est injoignable.' };
  }
}

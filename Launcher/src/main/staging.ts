import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { LauncherUpdateState } from '@shared/types';
import type { DownloadOptions } from './download';

export const STAGING_ENABLED_ENV = 'SATURN_STAGING';
export const STAGING_ORIGIN_ENV = 'SATURN_STAGING_ORIGIN';
export const STAGING_USER_DATA_ENV = 'SATURN_STAGING_USER_DATA';
/** Opt-in only: the game may be opened from a local, already installed build. Downloads stay blocked. */
export const STAGING_ALLOW_LOCAL_GAME_ENV = 'SATURN_STAGING_ALLOW_LOCAL_GAME';
/** Addresses already obtained by the operator's DNS check (no DNS lookup is made by the launcher). */
export const STAGING_RESOLVED_IPS_ENV = 'SATURN_STAGING_RESOLVED_IPS';

const DISABLED = 'Mode test : cette action est désactivée.';
const DISABLED_DOWNLOAD = 'Mode test : aucun téléchargement n’est autorisé.';
const DISABLED_GAME = 'Mode test : le jeu ne peut pas être lancé.';
const DISABLED_UPDATE = 'Mode test : aucune mise à jour du launcher n’est autorisée.';
/** Production domains, including every subdomain and port: aligned with Tools/MacServer and Tools/StagingVPS. */
const FORBIDDEN_DOMAINS = ['saturnfn.invalid', 'legacy.saturnfn.invalid', 'fortforge.co.uk', 'fortnite-api.com'] as const;
/** SHA-256 of the production VPS and former host addresses, as in Tools/StagingVPS/package-rules.js (never stored in clear). */
const PRODUCTION_ADDRESS_HASHES = new Set([
  'a12ba2f64bfd7510c3f76ff99e653ed0a64ac91558c5ef3e24f7d0e8f2495763',
  '37f4874bb71eccbdfc6525084ccf9aec4826120547a3e8a8cadbc229d6740e2d',
  '82dda605d7bc1902d37620023208322b75df0aca9d5f1e75e78a44906fb623e7',
]);

export type StagingMode = {
  origin: string;
  userData: string;
  manifestUrl: '';
  websiteUrl: string;
  /** Only the staging origin, with redirects refused: no fallback to production. */
  fetch: typeof fetch;
  /** False by default: opening an already installed local game needs an explicit separate opt-in. */
  allowLocalGame: boolean;
  browserOrigins(extraUrl?: string | null): string[];
};
export type StagingResolution = { mode: StagingMode | null; error: string | null };

const cleanHost = (hostname: string) => hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
const addressHash = (address: string) => createHash('sha256').update(address.trim()).digest('hex');

/** Domains (any subdomain, any port) and final addresses of the production VPS/M1 are refused. */
export function isProductionDestination(hostname: string, resolvedAddresses: readonly string[] = []): boolean {
  const host = cleanHost(hostname);
  if (FORBIDDEN_DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`))) return true;
  return [host, ...resolvedAddresses].some(value => PRODUCTION_ADDRESS_HASHES.has(addressHash(value)));
}

/** Operator-supplied DNS result: the launcher itself performs no DNS or other network lookup. */
export function resolvedStagingAddresses(raw: string | null | undefined): string[] {
  return (raw ?? '').split(/[\s,;]+/).map(value => value.trim()).filter(Boolean);
}

export function normalizeStagingOrigin(raw: string | null | undefined, resolvedAddresses: readonly string[] = []): string {
  const value = (raw ?? '').trim();
  if (!value) throw new Error('Le mode test exige une origine de préprod dans SATURN_STAGING_ORIGIN (https://…).');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`Origine de préprod invalide : ${value}`); }
  if (url.protocol !== 'https:') throw new Error('L’origine de préprod doit utiliser https://.');
  if (isProductionDestination(url.hostname, resolvedAddresses))
    throw new Error('L’origine de préprod ne peut pas être une origine de production (domaine ou adresse du VPS/M1), quel que soit le port.');
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('Indique seulement l’origine https:// de la préprod, sans chemin, identifiant ni paramètre.');
  return url.origin;
}

const insideOrEqual = (root: string, target: string) => {
  const a = resolve(root).toLowerCase(), b = resolve(target).toLowerCase();
  return a === b || a.startsWith(b + sep) || b.startsWith(a + sep);
};

function resolveStagingUserData(raw: string | null | undefined, defaultUserData: string): string {
  const value = (raw ?? '').trim();
  let target: string;
  if (value) {
    if (!isAbsolute(value)) throw new Error('SATURN_STAGING_USER_DATA doit être un chemin absolu.');
    target = resolve(value);
  } else {
    target = join(dirname(resolve(defaultUserData)), `${basename(resolve(defaultUserData))}-staging`);
  }
  if (insideOrEqual(target, defaultUserData)) throw new Error('Le stockage de test doit être séparé du stockage SaturnFN normal.');
  return target;
}

const requestUrl = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
const redirectStatus = (status: number) => [301, 302, 303, 307, 308].includes(status);

/** A fetch that can only reach the configured preprod origin; no credentials, no redirect, no production fallback. */
export function createStagingFetch(origin: string, impl: typeof fetch = fetch, resolvedAddresses: readonly string[] = []): typeof fetch {
  const allowed = normalizeStagingOrigin(origin, resolvedAddresses);
  return async (input, init) => {
    let target: URL;
    try { target = new URL(requestUrl(input)); }
    catch { throw new Error(`Mode test : adresse non autorisée (${allowed} seulement).`); }
    if (target.protocol !== 'https:' || target.origin !== allowed || target.username || target.password)
      throw new Error(`Mode test : ${target.origin} n’est pas l’origine de préprod (${allowed} seulement).`);
    const response = await impl(input, { ...init, redirect: 'error' });
    if (redirectStatus(response.status)) {
      await response.body?.cancel();
      throw new Error('Mode test : redirection hors de l’origine de préprod bloquée.');
    }
    return response;
  };
}

/** Extra origins are only for the dev renderer (http://localhost:5173); requests still use the staging fetch in the main process. */
export function stagingBrowserOrigins(origin: string, extraUrl?: string | null): string[] {
  const origins = [normalizeStagingOrigin(origin)];
  if (extraUrl) {
    try {
      const url = new URL(extraUrl);
      if (url.protocol === 'http:' || url.protocol === 'https:') origins.push(url.origin);
      else if (url.protocol === 'ws:') origins.push(`http://${url.host}`);
      else if (url.protocol === 'wss:') origins.push(`https://${url.host}`);
    } catch { /* an invalid dev URL is simply not allowed */ }
  }
  return [...new Set(origins)];
}

export function isStagingBrowserUrlAllowed(url: string, origins: readonly string[]): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'ws:') return origins.includes(`http://${parsed.host}`);
    if (parsed.protocol === 'wss:') return origins.includes(`https://${parsed.host}`);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return origins.includes(parsed.origin);
  } catch { return false; }
}

export function createStagingMode(options: { origin: string; userData: string; fetchImpl?: typeof fetch;
  resolvedAddresses?: readonly string[]; allowLocalGame?: boolean }): StagingMode {
  const resolvedAddresses = options.resolvedAddresses ?? [];
  const origin = normalizeStagingOrigin(options.origin, resolvedAddresses);
  return {
    origin,
    userData: resolve(options.userData),
    manifestUrl: '',
    websiteUrl: origin,
    fetch: createStagingFetch(origin, options.fetchImpl ?? fetch, resolvedAddresses),
    allowLocalGame: options.allowLocalGame === true,
    browserOrigins: extraUrl => stagingBrowserOrigins(origin, extraUrl),
  };
}

/** Opt-in: without SATURN_STAGING=1 the launcher keeps its exact production paths and configuration. */
export function resolveStagingMode(input: {
  env: NodeJS.ProcessEnv;
  defaultUserData: string;
  productionOrigins?: readonly string[];
  fetchImpl?: typeof fetch;
}): StagingResolution {
  if (input.env[STAGING_ENABLED_ENV] !== '1') return { mode: null, error: null };
  try {
    const resolvedAddresses = resolvedStagingAddresses(input.env[STAGING_RESOLVED_IPS_ENV]);
    const origin = normalizeStagingOrigin(input.env[STAGING_ORIGIN_ENV], resolvedAddresses);
    for (const value of input.productionOrigins ?? []) {
      let production: URL;
      try { production = new URL(value); } catch { continue; }
      if (production.origin === origin || cleanHost(production.hostname) === cleanHost(new URL(origin).hostname))
        throw new Error('L’origine de préprod ne peut pas être une origine de production.');
    }
    const userData = resolveStagingUserData(input.env[STAGING_USER_DATA_ENV], input.defaultUserData);
    return { mode: createStagingMode({ origin, userData, fetchImpl: input.fetchImpl, resolvedAddresses,
      allowLocalGame: input.env[STAGING_ALLOW_LOCAL_GAME_ENV] === '1' }), error: null };
  } catch (error) { return { mode: null, error: (error as Error).message }; }
}

export type StagingDownload = (options: DownloadOptions) => Promise<void>;
/** Injected into the controller so no manifest, engine, cosmetic, build or Lite file can be fetched in staging. */
export function createBlockedDownload(): StagingDownload {
  return async () => { throw new Error(DISABLED_DOWNLOAD); };
}

export type StagingGameLauncher = {
  launch(buildRoot: string, previousBuildRoot: string | null, server?: { url: string; code: string }): Promise<void>;
  prepare(buildRoot: string, previousBuildRoot?: string | null): Promise<void>;
};
/** Injected by default: no engine script, runtime or Fortnite process is ever started in staging. */
export function createDisabledGameLauncher(): StagingGameLauncher {
  const blocked = (): Promise<void> => Promise.reject(new Error(DISABLED_GAME));
  return { launch: blocked, prepare: blocked };
}

export type StagingControllerGuards = {
  fetchImpl: typeof fetch;
  download: StagingDownload;
  /** Absent only with the explicit SATURN_STAGING_ALLOW_LOCAL_GAME=1 opt-in. */
  launcher?: StagingGameLauncher;
};
/** The staging gates injected into the controller: downloads always blocked; local game blocked unless explicitly allowed. */
export function stagingControllerGuards(mode: StagingMode): StagingControllerGuards {
  return { fetchImpl: mode.fetch, download: createBlockedDownload(),
    ...(mode.allowLocalGame ? {} : { launcher: createDisabledGameLauncher() }) };
}

export type StagingUpdater = {
  getState(): LauncherUpdateState;
  checkLauncherUpdate(): Promise<LauncherUpdateState>;
  downloadLauncherUpdate(): Promise<void>;
  installLauncherUpdate(): Promise<void>;
  startPolling(intervalMs?: number): () => void;
};
/** Replaces the real updater: no polling, no manifest read, no download and no self-replacement in staging. */
export function createDisabledUpdater(currentVersion: string): StagingUpdater {
  const state: LauncherUpdateState = { currentVersion, available: null, status: 'unsupported', error: DISABLED_UPDATE };
  const snapshot = () => ({ ...state, available: null });
  return {
    getState: snapshot,
    checkLauncherUpdate: async () => snapshot(),
    downloadLauncherUpdate: () => Promise.reject(new Error(DISABLED_UPDATE)),
    installLauncherUpdate: () => Promise.reject(new Error(DISABLED_UPDATE)),
    startPolling: () => () => {},
  };
}

export { DISABLED as STAGING_DISABLED };

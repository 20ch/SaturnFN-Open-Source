import type { FortForgeBuild } from '@shared/types';
import { secureHttpsFetch } from './secure-fetch';

/** FortForge's public, read-only build catalogue (https://fortforge.co.uk, no key needed, 60 requests a minute). */
export const FORTFORGE_API = 'https://fortforge.co.uk/api/v1';
/** "v13.40 - macOS Build": the archive is 13.40-CL-14190742-Mac.zip, the very client SaturnFN checks (CLIENT_UUID). */
export const FORTFORGE_MAC_BUILD_ID = 'b4a01923-edca-4590-811e-e3a50168c3e7';
/** Only FortForge's own hosts may serve the archive. */
const DOWNLOAD_HOSTS = new Set(['fortforge.co.uk', 'dl.fortforge.co.uk']);
const TIMEOUT_MS = 10_000;

export class FortForgeError extends Error {}

async function getJson(path: string, fetchImpl: typeof fetch): Promise<Record<string, unknown>> {
  let response: Response;
  try { response = await secureHttpsFetch(fetchImpl)(`${FORTFORGE_API}${path}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) }); }
  catch { throw new FortForgeError('FortForge est injoignable : vérifie ta connexion internet, puis réessaie.'); }
  if (response.status === 429) throw new FortForgeError('FortForge reçoit trop de demandes : réessaie dans une minute.');
  if (!response.ok) throw new FortForgeError(`FortForge ne propose pas le build 13.40 Mac pour l’instant (HTTP ${response.status}).`);
  const body = await response.json().catch(() => null) as unknown;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new FortForgeError('FortForge a renvoyé une réponse illisible.');
  return body as Record<string, unknown>;
}

const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
const date = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;

/** What the catalogue says about the 13.40 Mac build: shown in the library, and its size sizes the disk check. */
export async function fortForgeBuild(fetchImpl: typeof fetch = fetch): Promise<FortForgeBuild> {
  const body = await getJson(`/builds/${FORTFORGE_MAC_BUILD_ID}`, fetchImpl);
  if (body.id !== FORTFORGE_MAC_BUILD_ID || body.platform !== 'macos') throw new FortForgeError('FortForge a renvoyé un autre build que le 13.40 Mac.');
  const availability = body.availability && typeof body.availability === 'object' ? body.availability as Record<string, unknown> : {};
  return {
    size: count(body.file_size_bytes) || null,
    releaseDate: date(body.release_date),
    downloads: count(body.download_count),
    available: availability.link_offline !== true,
  };
}

/** The archive's link, checked to stay on FortForge over HTTPS (redirects are checked again while downloading). */
export async function fortForgeDownloadUrl(fetchImpl: typeof fetch = fetch): Promise<string> {
  const body = await getJson(`/builds/${FORTFORGE_MAC_BUILD_ID}/download`, fetchImpl);
  let url: URL;
  try { url = new URL(String(body.url)); } catch { throw new FortForgeError('FortForge n’a pas donné de lien de téléchargement.'); }
  if (url.protocol !== 'https:' || url.username || url.password || !DOWNLOAD_HOSTS.has(url.hostname))
    throw new FortForgeError('Le lien de téléchargement de FortForge ne pointe pas vers FortForge.');
  return url.href;
}

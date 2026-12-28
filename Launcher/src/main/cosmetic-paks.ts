import { chmodSync, constants, copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CosmeticPak } from '@shared/types';
import { downloadFile, type DownloadProgress } from './download';
import { COSMETIC_PAK_NAME } from './manifest';
import { fileMatches, syncRuntimePack, type RuntimeAsset, type RuntimePack } from './runtime-paks';

/** SaturnFN's own paks (ported outfits, emotes, the Leviathan Axe; see Tools/Cosmetics/Port) come from the SaturnFN
 *  server, listed in its manifest. Their content pak is encrypted with a key that only the server's keychain hands
 *  to a logged-in game, so a copy is useless elsewhere: the launcher keeps each version it downloaded in a cache
 *  (by content hash) and downloads a pak again only when the server publishes a new one. The game's runtime folder
 *  gets them for each session and loses them once Fortnite is closed. */

type Fingerprint = { size: number; sha256: string };
/** Builds bundled with launchers up to 1.3.0-arena.17, recognised and removed when found. */
const BUNDLED_BEFORE: Readonly<Record<string, readonly Fingerprint[]>> = {
  'z_SaturnPickaxes_P.pak': [
    { size: 50_277_891, sha256: '3483422b2de481fc710085dd818763da20e368aaabe8edf61dda6b8b7467f78e' },
    { size: 33_381_284, sha256: '9cc086ebc6fef1118adda1781f5a4dd385b9b1544d3824b297cda52d90d849ec' },
    { size: 33_214_631, sha256: '91ccfc0b3b04ccf277e17f36baafd834e6dd08a74058a184615d4c1fb17b5fed' },
    { size: 8_767_996, sha256: '31ff410b81439fe7420345ac3c16de6712a3afced82919e0054eb55734ad2c8f' },
    { size: 3_394_675, sha256: '7caed90680aef43f4c412da73de7bff42bc179450289d7347d097cb2f620c967' },
    { size: 3_683_457, sha256: 'e5f007796bcee2e68323795fd02eac56c1b03e214efad78ab9be15330368ec4e' },
  ],
};
/** The paks the last session installed, so that they are recognised when removed. */
const STATE_FILE = 'server-cosmetics.json';

const pack = (files: readonly RuntimeAsset[]): RuntimePack => ({
  files,
  stagingPrefix: '.saturnfn-cosmetics-',
  invalid: name => `Le serveur a envoyé un fichier de cosmétiques invalide : ${name}. Réessaie.`,
  conflict: file => `Un fichier de cosmétiques inattendu existe déjà : ${file}.`,
  unsafe: dir => `Dossier de cosmétiques non sûr : ${dir}.`,
});

function installedPaks(saved: string): Array<Fingerprint & { name: string }> {
  try {
    const value: unknown = JSON.parse(readFileSync(join(saved, STATE_FILE), 'utf8'));
    if (!Array.isArray(value)) return [];
    return value.filter(pak => pak && typeof pak.name === 'string' && COSMETIC_PAK_NAME.test(pak.name)
      && Number.isSafeInteger(pak.size) && typeof pak.sha256 === 'string' && /^[a-f0-9]{64}$/.test(pak.sha256));
  } catch { return []; }
}

/** Removes the server's paks from the runtime folder. Fortnite must be closed. A file under one of their names that
 *  SaturnFN did not install is kept, and reported as a conflict. */
export function removeServerCosmetics(saved: string): void {
  const installed = installedPaks(saved), names = new Set([...Object.keys(BUNDLED_BEFORE), ...installed.map(pak => pak.name)]);
  const files = [...names].map(name => {
    const [current, ...previous] = [...installed.filter(pak => pak.name === name), ...(BUNDLED_BEFORE[name] ?? [])];
    return { name, size: current.size, sha256: current.sha256, previous };
  });
  syncRuntimePack(pack(files), { saved, resourceDir: '', enabled: false });
  rmSync(join(saved, STATE_FILE), { force: true });
}

/** Where downloaded paks are kept, named by their SHA-256 (with the .part of an interrupted download). */
export const COSMETIC_CACHE = 'cosmetic-cache';
const cached = (pak: CosmeticPak) => `${pak.sha256}.pak`;

/** Downloads the paks the server lists that the cache lacks, checks them and installs them in the runtime folder for
 *  this game session (after removeServerCosmetics). Versions the server no longer lists leave the cache. */
export async function installServerCosmetics({ saved, downloads, cosmetics, download = downloadFile, onProgress }: {
  saved: string; downloads: string; cosmetics: readonly CosmeticPak[];
  download?: typeof downloadFile; onProgress?: (pak: CosmeticPak, progress: DownloadProgress) => void;
}): Promise<void> {
  const cache = join(downloads, COSMETIC_CACHE);
  mkdirSync(cache, { recursive: true });
  const wanted = new Set(cosmetics.flatMap(pak => [cached(pak), `${cached(pak)}.part`]));
  for (const name of readdirSync(cache)) if (!wanted.has(name)) rmSync(join(cache, name), { recursive: true, force: true });
  if (!cosmetics.length) return;
  const staging = join(downloads, 'cosmetics');
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    for (const pak of cosmetics) {
      const file = join(cache, cached(pak));
      if (!fileMatches(file, pak)) {
        rmSync(file, { force: true });
        await download({ url: pak.url, dest: file, size: pak.size, sha256: pak.sha256, onProgress: progress => onProgress?.(pak, progress) });
      }
      copyFileSync(file, join(staging, pak.name), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE); chmodSync(join(staging, pak.name), 0o600);
    }
    // Recorded first, so that files of an interrupted install are still recognised and removed.
    mkdirSync(saved, { recursive: true });
    writeFileSync(join(saved, STATE_FILE), JSON.stringify(cosmetics.map(({ name, size, sha256 }) => ({ name, size, sha256 }))));
    syncRuntimePack(pack(cosmetics.map(({ name, size, sha256 }) => ({ name, size, sha256 }))), { saved, resourceDir: staging, enabled: true });
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

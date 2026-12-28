import { execFile, spawn } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import type { LauncherUpdateState, Manifest, TaskProgress } from '@shared/types';
import { downloadFile } from './download';
import { extractZip } from './extract';
import { fetchLauncherUpdate } from './manifest';

// These paths describe physical bundles and updater files. Electron's patched
// fs treats app.asar as a virtual directory, which makes a valid bundle fail its
// resource checks (and traverses its contents instead of the on-disk file).
const diskFs: typeof nodeFs = process.versions.electron
  ? createRequire(process.execPath)('original-fs') as typeof nodeFs
  : nodeFs;
const { constants, accessSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } = diskFs;

const run = promisify(execFile);
type Release = NonNullable<Manifest['launcher']>;
export type LauncherUpdaterOptions = {
  currentVersion: string; manifestUrl: string; userData: string; execPath: string; packaged: boolean;
  platform?: NodeJS.Platform; bundleId?: string; fetchImpl?: typeof fetch; download?: typeof downloadFile;
  onChange: () => void; onProgress?: (progress: TaskProgress) => void;
  canInstall: () => boolean | Promise<boolean>; quit: () => void;
  /** Native boundaries are injectable so download, staging and restart failures can be tested without quitting Electron. */
  validateBundle?: typeof validateLauncherBundle;
  startInstaller?: typeof startLauncherInstaller;
};

/** Strict SemVer precedence: 1.10.0 follows 1.9.0, and stable versions follow their prereleases. */
export function newerLauncherVersion(candidate: string, current: string): boolean {
  const parse = (value: string) => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  const a = parse(candidate), b = parse(current);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) { const delta = BigInt(a[i]) - BigInt(b[i]); if (delta) return delta > 0n; }
  if (!a[4] || !b[4]) return !a[4] && !!b[4];
  const left = a[4].split('.'), right = b[4].split('.');
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if (left[i] === undefined || right[i] === undefined) return right[i] === undefined;
    if (left[i] === right[i]) continue;
    const numericA = /^\d+$/.test(left[i]), numericB = /^\d+$/.test(right[i]);
    if (numericA && numericB) return BigInt(left[i]) > BigInt(right[i]);
    return numericA !== numericB ? !numericA : left[i] > right[i];
  }
  return false;
}
const inside = (root: string, target: string) => { const path = relative(root, target); return !isAbsolute(path) && path !== '..' && !path.startsWith('../'); };
const fail = (detail: string) => new Error(`Mise à jour du launcher invalide : ${detail}.`);
const mode = (entry: Entry) => (entry.externalFileAttributes >>> 16) & 0o170000;
const symlink = (entry: Entry) => mode(entry) === 0o120000;

/** Reject aliases before extraction: no ZIP entry may be written through a symlink, including on case-insensitive APFS. */
export async function validateLauncherZip(zipPath: string): Promise<string> {
  const zip = await new Promise<ZipFile>((accept, reject) => yauzl.open(zipPath, { lazyEntries: true, autoClose: false, validateEntrySizes: true },
    (error, file) => error ? reject(error) : accept(file!)));
  try {
    const entries = await new Promise<Entry[]>((accept, reject) => {
      const entries: Entry[] = [];
      zip.on('entry', (entry: Entry) => {
        if (entries.length >= 100_000) { zip.close(); reject(fail('trop de fichiers')); return; }
        entries.push(entry); zip.readEntry();
      });
      zip.once('end', () => accept(entries)); zip.once('error', reject); zip.readEntry();
    });
    const paths = new Map<string, Entry>();
    let appName = '', bytes = 0;
    for (const entry of entries) {
      if (entry.fileName.startsWith('__MACOSX/') || basename(entry.fileName.replace(/\/$/, '')).startsWith('._')) continue;
      const name = entry.fileName.replace(/\/$/, '');
      const parts = name.split('/');
      if (!name || isAbsolute(name) || /[\\\x00-\x1f\x7f]/.test(name) || parts.some(part => !part || part === '.' || part === '..')) throw fail('chemin de fichier');
      if (!parts[0].endsWith('.app') || (appName && appName !== parts[0])) throw fail('une seule application .app est requise');
      appName = parts[0];
      const key = name.normalize('NFC').toLowerCase();
      if (paths.has(key)) throw fail('fichier en double');
      paths.set(key, entry); bytes += entry.uncompressedSize;
      if (!Number.isSafeInteger(bytes) || bytes > 4 * 1024 ** 3) throw fail('archive trop volumineuse');
      if (![0, 0o100000, 0o040000, 0o120000].includes(mode(entry))) throw fail('type de fichier');
      if (symlink(entry) && entry.uncompressedSize > 4096) throw fail('lien symbolique trop long');
    }
    if (!appName || !paths.has(`${appName}/Contents/Info.plist`.normalize('NFC').toLowerCase())) throw fail('Info.plist absent');
    for (const [path, entry] of paths) {
      const parts = path.split('/');
      for (let length = 1; length < parts.length; length++) {
        const parent = paths.get(parts.slice(0, length).join('/'));
        if (parent && !parent.fileName.endsWith('/')) throw fail('parent non répertoire ou lien symbolique');
      }
      if (symlink(entry)) {
        const stream = await new Promise<NodeJS.ReadableStream>((accept, reject) => zip.openReadStream(entry, (error, stream) => error ? reject(error) : accept(stream!)));
        const chunks: Buffer[] = []; for await (const chunk of stream) chunks.push(chunk as Buffer);
        const link = Buffer.concat(chunks).toString('utf8');
        const root = resolve('/', appName);
        if (!link || /[\\\x00-\x1f\x7f]/.test(link) || isAbsolute(link) || !inside(root, resolve(dirname(resolve('/', entry.fileName)), link))) throw fail('lien hors de l’application');
      }
    }
    return appName;
  } finally { zip.close(); }
}

/** No shell interpolation, and no Gatekeeper/quarantine changes: an ad hoc signature is still verified for integrity. */
export async function validateLauncherBundle(bundle: string, version: string, bundleId: string): Promise<void> {
  const root = realpathSync(bundle);
  function checkTree(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) { if (!inside(root, realpathSync(path))) throw fail('lien hors de l’application'); }
      else if (entry.isDirectory()) checkTree(path);
      else if (!entry.isFile()) throw fail('type de fichier');
    }
  }
  checkTree(root);
  const { stdout } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(root, 'Contents/Info.plist')], { timeout: 15_000, maxBuffer: 1024 ** 2 });
  const plist = JSON.parse(stdout);
  if (plist.CFBundleIdentifier !== bundleId || plist.CFBundleShortVersionString !== version) throw fail('identité ou version de l’application');
  const executable = plist.CFBundleExecutable;
  if (typeof executable !== 'string' || !executable || basename(executable) !== executable || /[\\\x00-\x1f]/.test(executable)) throw fail('exécutable');
  const executablePath = join(root, 'Contents/MacOS', executable);
  if (!lstatSync(executablePath).isFile()) throw fail('exécutable absent');
  for (const resource of ['app.asar', 'engine.zip']) {
    if (!lstatSync(join(root, 'Contents/Resources', resource)).isFile()) throw fail('ressources du launcher incomplètes');
  }
  const architectures = (await run('/usr/bin/lipo', ['-archs', executablePath], { timeout: 15_000 })).stdout.trim().split(/\s+/);
  if (!architectures.includes('arm64') || !architectures.includes('x86_64')) throw fail('application universelle Intel et Apple Silicon requise');
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', root], { timeout: 60_000 });
}

export function installedLauncherBundle(execPath: string): string {
  const marker = '/Contents/MacOS/';
  const index = execPath.lastIndexOf(marker);
  if (index < 0) throw new Error('Installe SaturnFN dans Applications avant de mettre à jour le launcher.');
  const bundle = realpathSync(execPath.slice(0, index));
  if (!bundle.endsWith('.app') || bundle.startsWith('/Volumes/') || bundle.includes('/AppTranslocation/')) throw new Error('Déplace SaturnFN dans Applications puis relance-le pour activer la mise à jour automatique.');
  try { accessSync(bundle, constants.W_OK); accessSync(dirname(bundle), constants.W_OK); }
  catch { throw new Error('Ce dossier ne permet pas la mise à jour automatique. Installe SaturnFN dans un dossier Applications accessible en écriture.'); }
  return bundle;
}

/** The old bundle stays until the replacement confirms it has rendered a window. A failed launch restores it. */
export const LAUNCHER_INSTALL_HELPER = `#!/bin/sh
set -eu
parent="$1"; source="$2"; target="$3"; work="$4"; token="$5"; version="$6"
next="$(dirname "$target")/.saturnfn-update-$token.app"
old="$(dirname "$target")/.saturnfn-previous-$token.app"
confirm="$work/$token.confirm"
result="$work/install-result.txt"
exec >>"$work/install.log" 2>&1
swapped=0
copied=0
rollback() {
  /bin/rm -f "$work/install-active.json"
  if [ "$swapped" = 1 ] && [ -d "$old" ]; then
    /bin/rm -rf "$next"
    if [ -e "$target" ]; then /bin/mv "$target" "$next"; fi
    /bin/mv "$old" "$target"
  fi
  if [ "$copied" = 1 ]; then /bin/rm -rf "$next"; fi
  if [ -d "$target" ]; then /usr/bin/open "$target" || true; fi
}
fail() { printf '%s\\n' "$1" > "$result"; rollback; exit 1; }
trap 'fail "Installation interrompue : la version précédente a été conservée."' HUP INT TERM
# A helper must never replace an application which is still executing.
i=0
while kill -0 "$parent" 2>/dev/null; do
  i=$((i + 1)); [ "$i" -lt 120 ] || fail "Ferme SaturnFN puis réessaie la mise à jour."
  /bin/sleep 1
done
[ ! -e "$next" ] && [ ! -L "$next" ] && [ ! -e "$old" ] && [ ! -L "$old" ] || fail "Un dossier de mise à jour existe déjà."
copied=1
/usr/bin/ditto "$source" "$next" || fail "La copie du launcher a échoué."
# Preserve any existing macOS quarantine; updates do not remove system security attributes.
if quarantine=$(/usr/bin/xattr -px com.apple.quarantine "$target" 2>/dev/null); then
  /usr/bin/xattr -wx com.apple.quarantine "$quarantine" "$next" || fail "Les attributs de sécurité macOS n’ont pas pu être conservés."
fi
/usr/bin/codesign --verify --deep --strict "$next" || fail "La vérification du launcher a échoué."
/bin/mv "$target" "$old" || fail "Impossible de déplacer le launcher actuel."
swapped=1
/bin/mv "$next" "$target" || fail "Impossible d’installer le nouveau launcher."
# LaunchServices applies the system’s normal security checks, including Gatekeeper.
/usr/bin/open -n -W "$target" --args "--saturn-update-token=$token" &
opened=$!
# Once the replacement is live, only its exit or confirmation allows another swap.
trap '' HUP INT TERM
i=0
while [ ! -f "$confirm" ]; do
  kill -0 "$opened" 2>/dev/null || { wait "$opened" || true; fail "Le nouveau launcher n’a pas démarré. La version précédente a été restaurée."; }
  i=$((i + 1))
  if [ "$i" -ge 120 ]; then
    # Do not swap files below a running replacement. Restore only after it closes.
    printf '%s\\n' "Le lancement n’a pas été confirmé. Ferme SaturnFN pour restaurer la version précédente." > "$result"
    wait "$opened" || true
    fail "Le lancement n’a pas été confirmé. La version précédente a été restaurée."
  fi
  /bin/sleep 1
done
[ "$(/bin/cat "$confirm")" = "$version" ] || { wait "$opened" || true; fail "La version démarrée est incorrecte."; }
/bin/rm -rf "$old" "$source"
/bin/rm -f "$confirm" "$result" "$work/$token.json" "$work/install-active.json"
exit 0
`;

export async function startLauncherInstaller(options: { parentPid: number; source: string; target: string; work: string; token: string; version: string }): Promise<void> {
  const helper = join(options.work, 'install-launcher.sh');
  mkdirSync(options.work, { recursive: true, mode: 0o700 });
  writeFileSync(helper, LAUNCHER_INSTALL_HELPER, { mode: 0o700 });
  const child = spawn('/bin/sh', [helper, String(options.parentPid), options.source, options.target, options.work, options.token, options.version],
    { detached: true, stdio: 'ignore', cwd: options.work });
  await new Promise<void>((accept, reject) => { child.once('error', reject); child.once('spawn', accept); });
  try { writeFileSync(join(options.work, 'install-active.json'), JSON.stringify({ token: options.token, version: options.version, pid: child.pid }), { mode: 0o600 }); }
  catch (error) { child.kill('SIGTERM'); throw error; }
  child.unref();
}

/** A user may reopen the old app while its detached helper is copying. Hold that instance until the swap has finished. */
export function launcherInstallationInProgress(userData: string, version: string, argv: string[]): boolean {
  const marker = join(userData, 'launcher-updates/install-active.json');
  try {
    const active = JSON.parse(readFileSync(marker, 'utf8'));
    if (!Number.isSafeInteger(active.pid) || active.pid <= 1 || typeof active.token !== 'string') return false;
    try { process.kill(active.pid, 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') { rmSync(marker, { force: true }); return false; } }
    return active.version !== version || !argv.includes(`--saturn-update-token=${active.token}`);
  } catch { return false; }
}

/** Leftovers of earlier updates: downloaded zips, extracted launchers and installation plans. Launchers up to 1.2.x kept
 *  each zip and app (about 750 MB). An installation still running (its helper waits for a confirmation) keeps everything.
 *  At startup nothing is staged yet: a pending update is downloaded again. Returns the names removed. */
export function pruneLauncherUpdates(userData: string): string[] {
  const work = join(userData, 'launcher-updates');
  try {
    const active = JSON.parse(readFileSync(join(work, 'install-active.json'), 'utf8'));
    if (Number.isSafeInteger(active?.pid) && active.pid > 1) {
      try { process.kill(active.pid, 0); return []; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return []; }
    }
  } catch { /* no installation marker */ }
  let names: string[];
  try { names = readdirSync(work); } catch { return []; }
  const leftover = /^(?:staged-.+|launcher-.+\.zip|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(?:json|confirm)|install\.log)$/;
  const removed: string[] = [];
  for (const name of names.filter(name => leftover.test(name))) {
    try { rmSync(join(work, name), { recursive: true, force: true }); removed.push(name); } catch { /* retried at the next start */ }
  }
  return removed;
}

export function confirmLauncherUpdate(userData: string, version: string, argv: string[], execPath = process.execPath): void {
  const token = argv.find(arg => arg.startsWith('--saturn-update-token='))?.slice('--saturn-update-token='.length);
  if (!token || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token)) return;
  const work = join(userData, 'launcher-updates');
  try {
    const plan = JSON.parse(readFileSync(join(work, `${token}.json`), 'utf8'));
    if (plan.version !== version || plan.token !== token || plan.target !== installedLauncherBundle(execPath)) return;
    writeFileSync(join(work, `${token}.confirm`), version, { mode: 0o600, flag: 'wx' });
  } catch { /* An unrecognized launch argument cannot acknowledge an installation. */ }
}

/** HTTPS remains mandatory across redirects, including CDN downloads. */
function httpsFetch(fetchImpl: typeof fetch): typeof fetch {
  return async (input, options) => {
    let url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    for (let count = 0; count <= 5; count++) {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw fail('URL HTTPS requise');
      const response = await fetchImpl(url, { ...options, redirect: 'manual' });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw fail('redirection vide');
      url = new URL(location, url).href;
    }
    throw fail('trop de redirections');
  };
}

export function createLauncherUpdater(options: LauncherUpdaterOptions) {
  const work = join(options.userData, 'launcher-updates');
  const supported = (options.platform ?? process.platform) === 'darwin' && options.packaged;
  let state: LauncherUpdateState = { currentVersion: options.currentVersion, available: null, status: supported ? 'idle' : 'unsupported', error: null };
  let pending: Promise<void> | null = null, checking: Promise<LauncherUpdateState> | null = null, staged: string | null = null;
  let installing = false;
  let previousInstallError: string | null = null;
  const notify = (patch: Partial<LauncherUpdateState>) => { state = { ...state, ...patch }; options.onChange(); };
  const fetchImpl = httpsFetch(options.fetchImpl ?? fetch);
  const report = (progress: Omit<TaskProgress, 'task'>) => options.onProgress?.({ task: 'launcher', ...progress });
  const getState = (): LauncherUpdateState => ({ ...state, error: state.error ?? previousInstallError, available: state.available ? { ...state.available } : null });
  try {
    previousInstallError = readFileSync(join(work, 'install-result.txt'), 'utf8').trim() || null;
    if (previousInstallError) state = { ...state, status: 'error', error: previousInstallError };
  } catch { /* no previous install */ }
  if (supported) pruneLauncherUpdates(options.userData);

  async function downloadUpdate() {
    const release = state.available;
    if (!supported || !release || installing || state.status === 'ready' || state.status === 'installing') return;
    notify({ status: 'downloading', error: null });
    const zipPath = join(work, `launcher-${release.version}.zip`), staging = join(work, `staged-${release.version}`);
    try {
      await (options.download ?? downloadFile)({ url: release.url, dest: zipPath, size: release.size, sha256: release.sha256, fetchImpl,
        onProgress: p => report({ state: 'running', ...p, message: 'Téléchargement du nouveau launcher…' }) });
      const name = await validateLauncherZip(zipPath);
      rmSync(staging, { recursive: true, force: true });
      await extractZip({ zipPath, destDir: staging, layout: 'flat' });
      await (options.validateBundle ?? validateLauncherBundle)(join(staging, name), release.version, options.bundleId ?? 'fn.saturn.launcher');
      staged = join(staging, name);
      rmSync(zipPath, { force: true });
      notify({ status: 'ready', error: null }); report({ state: 'done', done: release.size, total: release.size });
    } catch (error) {
      staged = null; rmSync(staging, { recursive: true, force: true });
      notify({ status: 'error', error: (error as Error).message });
      report({ state: 'error', done: 0, total: release.size, message: (error as Error).message });
      throw error;
    }
  }
  const downloadLauncherUpdate = () => (pending ??= downloadUpdate().finally(() => { pending = null; }));
  async function check() {
    if (pending || installing || state.status === 'installing') return getState();
    if (supported) notify({ status: 'checking', error: null });
    try {
      // Only the launcher entry: a change to the rest of the manifest must never stop this version from updating.
      const release = await fetchLauncherUpdate(options.manifestUrl, fetchImpl);
      if (!release || !newerLauncherVersion(release.version, options.currentVersion)) {
        staged = null; notify({ available: null, status: supported ? 'idle' : 'unsupported', error: null });
      } else {
        const same = state.available?.version === release.version && state.available.sha256 === release.sha256;
        notify({ available: release, status: supported ? (same && staged ? 'ready' : 'available') : 'unsupported', error: null });
        if (supported && state.status !== 'ready') void downloadLauncherUpdate().catch(() => {});
      }
    } catch (error) { notify({ status: 'error', error: (error as Error).message }); }
    return getState();
  }
  const checkLauncherUpdate = () => (checking ??= check().finally(() => { checking = null; }));
  async function installLauncherUpdate() {
    if (installing) return;
    if (!supported || state.status !== 'ready' || !staged || !state.available) throw new Error('Le nouveau launcher n’est pas encore prêt.');
    installing = true;
    try {
      if (!await options.canInstall()) throw new Error('Ferme Fortnite et attends la fin des opérations en cours avant de redémarrer SaturnFN.');
      const target = installedLauncherBundle(options.execPath);
      const release = state.available;
      await (options.validateBundle ?? validateLauncherBundle)(target, options.currentVersion, options.bundleId ?? 'fn.saturn.launcher');
      await (options.validateBundle ?? validateLauncherBundle)(staged, release.version, options.bundleId ?? 'fn.saturn.launcher');
      notify({ status: 'installing', error: null });
      // Freeze new controller operations before the final guard; it catches any work started during native verification.
      if (!await options.canInstall()) throw new Error('Une opération est en cours. Réessaie après sa fin.');
      const token = randomUUID();
      mkdirSync(work, { recursive: true, mode: 0o700 });
      writeFileSync(join(work, `${token}.json`), JSON.stringify({ token, version: release.version, target }), { mode: 0o600 });
      await (options.startInstaller ?? startLauncherInstaller)({ parentPid: process.pid, source: staged, target, work, token, version: release.version });
      previousInstallError = null;
      options.quit();
    } catch (error) { notify({ status: staged ? 'ready' : 'error', error: (error as Error).message }); throw error; }
    finally { installing = false; }
  }
  return {
    getState, checkLauncherUpdate, downloadLauncherUpdate, installLauncherUpdate,
    startPolling(intervalMs = 4 * 60 * 60 * 1000) {
      void checkLauncherUpdate();
      const timer = setInterval(() => { void checkLauncherUpdate(); }, intervalMs); timer.unref?.();
      return () => clearInterval(timer);
    },
  };
}

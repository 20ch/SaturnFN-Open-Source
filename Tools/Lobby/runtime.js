'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Older launchers retain Saved across engine updates. Remove only generated build data from those older engines, and the
// offline lobby's files: a player's engine talks to the SaturnFN server, which keeps the locker, stats and settings.
const LEGACY_BUILD_DATA = ['keys.json', 'cosmetics.json', 'cosmetic-metadata.json', 'build-report.json', 'bot-cosmetics.txt',
  'profiles.json', 'stats.json', 'sessions.json', 'match-state.json', 'backend-output.log', 'backend-pid.json', 'accounts', 'cloudstorage'];
function purgeLegacyBuildData(folder) {
  for (const name of LEGACY_BUILD_DATA) fs.rmSync(path.join(folder, name), { recursive: true, force: true });
}

// Logs appended at every launch or match. Past the limit, the previous log moves to <name>.old, replacing the older one.
const LOG_LIMIT_BYTES = 20 * 1024 * 1024;
function capLog(file, limit = LOG_LIMIT_BYTES) {
  try {
    if (fs.statSync(file).size > limit) fs.renameSync(file, `${file}.old`);
  } catch { /* no log yet: nothing to cap */ }
}

// Fortnite keeps a backup of its log at every launch and never deletes one. Keep the most recent ones for crash reports.
const FORTNITE_LOG_BACKUPS_KEPT = 10;
function pruneFortniteLogBackups(folder = path.join(os.homedir(), 'Library/Logs/FortniteGame'), kept = FORTNITE_LOG_BACKUPS_KEPT) {
  let names;
  try { names = fs.readdirSync(folder).filter(name => /^FortniteGame-backup-[\d.-]+\.log$/.test(name)); } catch { return 0; }
  // The names carry the date as yyyy.mm.dd-hh.mm.ss: their order is the backups' order.
  const removed = names.sort().slice(0, Math.max(names.length - kept, 0));
  for (const name of removed) fs.rmSync(path.join(folder, name), { force: true });
  return removed.length;
}

function link(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const info = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!info) return fs.symlinkSync(source, target);
  if (info.isSymbolicLink()) {
    const current = fs.readlinkSync(target);
    if (current === source) return;
    // Older launchers copied Lite links with cpSync, resolving the build's link to its backing volume.
    if (fs.lstatSync(source).isSymbolicLink() && current === fs.realpathSync(source)) return;
  }
  throw new Error(`Runtime path already belongs to something else: ${target}`);
}
function mirror(source, target, exceptions = new Set(), skip = () => false) {
  fs.mkdirSync(target, { recursive: true });
  for (const name of fs.readdirSync(source)) {
    if (name.startsWith('._') || exceptions.has(name) || skip(name)) continue;
    link(path.join(source, name), path.join(target, name));
  }
}
function copyIfChanged(source, target) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const stat = fs.statSync(source);
  if (!fs.existsSync(target) || fs.statSync(target).size !== stat.size || fs.statSync(target).mtimeMs !== stat.mtimeMs) {
    // Through a temporary name, so an interrupted copy never looks complete.
    const partial = `${target}.partial`;
    fs.copyFileSync(source, partial); fs.chmodSync(partial, stat.mode); fs.utimesSync(partial, stat.atime, stat.mtime);
    fs.renameSync(partial, target);
  }
}
function lstat(file) {
  try { return fs.lstatSync(file); } catch { return null; }
}

const isMetalLibrary = name => name.endsWith('.metallib') && !name.startsWith('._');
const metalCacheRoot = () => path.join(os.homedir(), 'Library/Caches/SaturnFN/MetalLibraries');

/** Where the client reads its Metal libraries (3 GB). At startup Metal reads each one in millions of small pieces; from a build on
 *  another volume (a USB disk, often ExFAT) that took 55–60 s per launch against ~6 s from the Mac's own disk. Those builds get a
 *  copy in the user's local cache when it fits; builds on the home volume are read in place. */
function metalLibraryFolder(sourceContent, { cache = defaultMetalCache(sourceContent), reserve = 5e9 } = {}) {
  if (!cache) return sourceContent;
  const names = fs.readdirSync(sourceContent).filter(isMetalLibrary);
  let missing = 0;
  for (const name of names) {
    const source = fs.statSync(path.join(sourceContent, name)), copy = lstat(path.join(cache, name));
    if (!copy || copy.size !== source.size || copy.mtimeMs !== source.mtimeMs) missing += source.size;
  }
  if (missing) {
    fs.mkdirSync(cache, { recursive: true });
    const space = fs.statfsSync(cache);
    if (space.bavail * space.bsize < missing + reserve) {
      console.warn('Espace disque insuffisant pour copier les shaders Metal sur ce Mac : ils sont lus depuis la build (démarrage plus lent).');
      return sourceContent;
    }
    console.log(`Copie des shaders Metal sur le disque du Mac (${(missing / 1e9).toFixed(1)} Go, une seule fois) pour accélérer le démarrage…`);
  }
  for (const name of names) copyIfChanged(path.join(sourceContent, name), path.join(cache, name));
  return cache;
}
function defaultMetalCache(sourceContent) {
  if (process.env.SATURNFN_METAL_IN_PLACE === '1') return null;
  if (fs.statSync(sourceContent).dev === fs.statSync(os.homedir()).dev) return null;
  const build = crypto.createHash('sha256').update(fs.realpathSync(sourceContent)).digest('hex').slice(0, 16);
  return path.join(metalCacheRoot(), build);
}
/** A Metal library link may move between the build and a cache copy (only the link is replaced); a real file in its place is still refused. */
function linkMetalLibrary(source, target) {
  const info = lstat(target);
  if (info?.isSymbolicLink()) {
    const current = fs.readlinkSync(target);
    if (current === source) return;
    if (isMetalLibrary(path.basename(current))) fs.unlinkSync(target);
  }
  link(source, target);
}

/** SaturnFN's cosmetics add Metal programs (translated shaders) past the native shader map's capacity: 33 libraries
 *  of 10 000 programs. Their map then declares extra libraries, which the client opens by index at startup. Those
 *  programs carry their own source (compiled at runtime) and never read the library file, so each extra slot is a
 *  link to the build's global library, a valid Metal library already on disk. */
const NATIVE_METAL_LIBRARIES = 33, EXTRA_METAL_LIBRARIES = 4;
function linkMetalLibraries(sourceContent, content, libraries) {
  for (const name of fs.readdirSync(sourceContent).filter(isMetalLibrary))
    linkMetalLibrary(path.join(libraries, name), path.join(content, name));
  if (!fs.existsSync(path.join(sourceContent, 'Global_SF_METAL_SM5.0.metallib'))) return;
  const global = path.join(libraries, 'Global_SF_METAL_SM5.0.metallib');
  for (let index = NATIVE_METAL_LIBRARIES; index < NATIVE_METAL_LIBRARIES + EXTRA_METAL_LIBRARIES; index++) {
    const name = `FortniteGame_SF_METAL_SM5.${index}.metallib`;
    if (!fs.existsSync(path.join(sourceContent, name))) linkMetalLibrary(global, path.join(content, name));
  }
}

/** Metal parses every library eagerly, one function at a time, for programs built against a macOS SDK older than 13 (Fortnite
 *  13.40 declares 10.15). Declaring SDK 13 lets it read only each library's index: on an M1, startup to the mode screen went
 *  from 66 s to 43 s. Returns the patched executable, or null when it is not a 64-bit Mach-O or already declares SDK 13. */
const SDK_13 = 0x0d0000, LC_VERSION_MIN_MACOSX = 0x24, LC_BUILD_VERSION = 0x32;
function declareSdk13(binary) {
  if (binary.length < 32 || binary.readUInt32LE(0) !== 0xfeedfacf) return null;
  const patched = Buffer.from(binary), commands = binary.readUInt32LE(16);
  let offset = 32, changed = false;
  for (let index = 0; index < commands; index++) {
    if (offset + 8 > binary.length) return null;
    const command = binary.readUInt32LE(offset), size = binary.readUInt32LE(offset + 4);
    if (size < 8 || offset + size > binary.length) return null;
    const sdk = command === LC_VERSION_MIN_MACOSX ? offset + 12 : command === LC_BUILD_VERSION ? offset + 16 : -1;
    if (sdk > 0 && binary.readUInt32LE(sdk) < SDK_13) { patched.writeUInt32LE(SDK_13, sdk); changed = true; }
    offset += size;
  }
  return changed ? patched : null;
}
function codesign(file) {
  // Signed on its own, outside the app bundle: the runtime bundle links to the build's _CodeSignature, which must never be rewritten.
  const sign = spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', '--identifier', 'com.epicgames.com.chairentertainment.Fortnite', file], { encoding: 'utf8' });
  return sign.status === 0 && spawnSync('/usr/bin/codesign', ['--verify', file]).status === 0;
}
/** The runtime's executable: the build's, declared for SDK 13 and signed ad hoc (same UUID, same code), or a plain copy when
 *  that fails or SATURNFN_ORIGINAL_EXECUTABLE=1. A stamp beside the runtime records the source and the outcome. */
function prepareExecutable(source, target, runtime, { sign = codesign } = {}) {
  const stat = fs.statSync(source), wanted = process.env.SATURNFN_ORIGINAL_EXECUTABLE === '1' ? 'original' : 'sdk13-v1';
  const stampFile = path.join(runtime, '.executable.json');
  let previous = null;
  try { previous = JSON.parse(fs.readFileSync(stampFile, 'utf8')); } catch {}
  if (previous && previous.size === stat.size && previous.mtimeMs === stat.mtimeMs && previous.variant === wanted && fs.existsSync(target)) return previous.result;
  fs.rmSync(stampFile, { force: true });
  const patched = wanted === 'original' ? null : declareSdk13(fs.readFileSync(source));
  let result = 'original';
  if (patched) {
    const staging = path.join(runtime, '.executable-staging'), file = path.join(staging, path.basename(target));
    fs.rmSync(staging, { recursive: true, force: true }); fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(file, patched); fs.chmodSync(file, stat.mode);
    if (sign(file)) { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.renameSync(file, target); result = wanted; }
    else console.warn('Signature du client accéléré impossible : le client d’origine est utilisé (démarrage plus lent).');
    fs.rmSync(staging, { recursive: true, force: true });
  }
  if (result === 'original') { fs.rmSync(target, { force: true }); copyIfChanged(source, target); }
  fs.writeFileSync(stampFile, JSON.stringify({ size: stat.size, mtimeMs: stat.mtimeMs, variant: wanted, result }));
  return result;
}

function prepareRuntime(buildRoot, saved, { metalCache, sign } = {}) {
  const runtime = path.join(saved, 'Runtime');
  mirror(buildRoot, runtime, new Set(['FortniteGame']));
  const sourceGame = path.join(buildRoot, 'FortniteGame'), game = path.join(runtime, 'FortniteGame');
  mirror(sourceGame, game, new Set(['Binaries', 'Content', 'Saved']));
  const sourceContent = path.join(sourceGame, 'Content');
  mirror(sourceContent, path.join(game, 'Content'), new Set(['Paks']), isMetalLibrary);
  const libraries = metalLibraryFolder(sourceContent, metalCache === undefined ? undefined : { cache: metalCache });
  linkMetalLibraries(sourceContent, path.join(game, 'Content'), libraries);
  mirror(path.join(sourceGame, 'Content/Paks'), path.join(game, 'Content/Paks'));
  mirror(path.join(sourceGame, 'Binaries'), path.join(game, 'Binaries'), new Set(['Mac']));
  const mac = 'Binaries/Mac', app = 'FortniteClient-Mac-Shipping.app';
  mirror(path.join(sourceGame, mac), path.join(game, mac), new Set([app]));
  const original = path.join(sourceGame, mac, app, 'Contents'), contents = path.join(game, mac, app, 'Contents');
  mirror(original, contents, new Set(['MacOS', 'Info.plist', 'PkgInfo']));
  for (const file of ['Info.plist', 'PkgInfo']) copyIfChanged(path.join(original, file), path.join(contents, file));
  const binary = 'FortniteClient-Mac-Shipping';
  mirror(path.join(original, 'MacOS'), path.join(contents, 'MacOS'), new Set([binary]));
  const executable = path.join(contents, 'MacOS', binary);
  prepareExecutable(path.join(original, 'MacOS', binary), executable, runtime, { sign });
  return executable;
}
function prepareClientRuntime(buildRoot, { folder = require('./paths').saved, prebuilt = process.env.FORT_PREBUILT === '1' } = {}) {
  if (prebuilt) purgeLegacyBuildData(folder);
  const executable = prepareRuntime(buildRoot, folder);
  console.log('Build prêt pour le serveur SaturnFN.');
  return { saved: folder, buildRoot, executable };
}
if (require.main === module) {
  const { saved, defaultBuild } = require('./paths');
  try {
    prepareClientRuntime(process.argv[2] || defaultBuild, { folder: saved });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { prepareRuntime, prepareClientRuntime, purgeLegacyBuildData, capLog, pruneFortniteLogBackups, declareSdk13, metalLibraryFolder };

#!/usr/bin/env node
// Immutable artifacts first, atomic manifest last. No third-party runtime dependencies.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ENGINE_FILES, engineEntryAllowed, PROTECTED_HEADER } from './engine-layout.mjs';

export const USAGE = `Publier SaturnFN (depuis Launcher/)
  node scripts/publish-release.mjs --target deploy@192.0.2.71 \\
    --base-url https://saturnfn.invalid/releases --sudo \\
    --engine dist-engine/engine-<version>.zip [--dry-run]

  --engine FILE.zip        Moteur protégé ; version lue dans engine.json
  --launcher FILE.zip      ZIP universel contenant SaturnFN.app ; version lue dans Info.plist
  --dmg FILE.dmg           DMG facultatif de la même version (avec --launcher)
  --cosmetic A.pak[,B.pak] Paks SaturnFN (z_Saturn…_P.pak) que le launcher garde en cache par version
  --build-file FILE.zip    Héberger aussi le build du jeu (avec --build-version)
  --build-url HTTPS_URL    Build déjà hébergé (avec --build-version, --build-size, --build-sha256)
  --build-version VERSION  Version du build Fortnite ; aucun build inventé s'il n'est pas fourni
  --manifest FILE.json     Base locale pour initialiser ou préparer hors ligne
  --output FILE.json       Écrire aussi le manifeste généré localement
  --remote-dir PATH        Dossier servi par Caddy (défaut : /srv/saturnfn/releases)
  --port PORT              Port SSH (défaut : 22)
  --identity KEY           Clé SSH ; sinon configuration/agent SSH habituel
  --ssh-control SOCKET     Connexion SSH ouverte (ou variable SATURN_SSH_CONTROL)
  --sudo                   Utiliser sudo -n pour installer les fichiers sur le VPS
  --ignore-old-launchers   Accepter de passer à plus de 8 paks : les launchers jusqu’à 1.3.0-arena.36 ne pourront
                           plus lire le manifeste ni se mettre à jour (réinstallation du DMG à la main)
  --dry-run                Valider et afficher le plan ; aucun téléversement ni écriture distante

Les entrées existantes build/engine/launcher sont conservées si elles ne sont pas remplacées.
Sans --manifest, la base est lue en HTTPS depuis BASE_URL/manifest.json (404 = première publication).
Le premier manifeste exige un moteur ; le build du jeu et le launcher sont facultatifs.
SSH doit fonctionner sans mot de passe (clé ou agent). Les demandes interactives sont désactivées.`;
const VALUE_OPTIONS = new Set(['target', 'base-url', 'engine', 'launcher', 'dmg', 'cosmetic', 'build-file', 'build-url', 'build-version',
  'build-size', 'build-sha256', 'manifest', 'output', 'remote-dir', 'port', 'identity', 'ssh-control']);
const FLAGS = new Set(['dry-run', 'sudo', 'help', 'ignore-old-launchers']);
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
const SHA = /^[a-f0-9]{64}$/;
/** SaturnFN's own paks, as the launcher accepts them (src/main/manifest.ts). */
const COSMETIC_PAK = /^z_Saturn[A-Za-z0-9]+(?:_[1-9][0-9]*)?_P\.pak$/;
/** As MAX_COSMETIC_PAKS in src/main/manifest.ts. */
const MAX_COSMETIC_PAKS = 64;
/** Launchers up to 1.3.0-arena.36 check the whole manifest before updating themselves and refuse more paks than this. */
const OLD_LAUNCHER_MAX_COSMETIC_PAKS = 8;
const fail = message => { throw new Error(message); };
export const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
const sha256 = data => createHash('sha256').update(data).digest('hex');
export function httpsUrl(value, field = 'URL') {
  let url;
  try { url = new URL(value); } catch { fail(`${field} doit être une URL HTTPS.`); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) fail(`${field} doit être HTTPS, sans identifiant ni fragment.`);
  return url;
}
function version(value, field) {
  if (typeof value !== 'string' || !VERSION.test(value) || value.includes('..')) fail(`${field} invalide.`);
  return value;
}
function size(value, field) {
  if (!Number.isSafeInteger(value) || value <= 0) fail(`${field} doit être une taille positive en octets.`);
  return value;
}
export function validateManifest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.schema !== 1) fail('Manifeste schema 1 attendu.');
  for (const part of ['build', 'engine', 'launcher']) {
    const entry = value[part];
    if (part !== 'engine' && entry === undefined) continue;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail(`Entrée ${part} manquante ou invalide.`);
    version(entry.version, `${part}.version`);
    if (part === 'launcher' && !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(entry.version)) fail('launcher.version SemVer invalide.');
    httpsUrl(entry.url, `${part}.url`);
    if (typeof entry.sha256 !== 'string' || !SHA.test(entry.sha256)) fail(`${part}.sha256 invalide.`);
    if (part !== 'engine' || entry.size !== undefined) size(entry.size, `${part}.size`);
    if (part === 'launcher' && entry.dmgUrl !== undefined) httpsUrl(entry.dmgUrl, 'launcher.dmgUrl');
  }
  if (value.cosmetics !== undefined) {
    if (!Array.isArray(value.cosmetics) || value.cosmetics.length > MAX_COSMETIC_PAKS) fail('Entrée cosmetics invalide.');
    for (const pak of value.cosmetics) {
      if (!pak || typeof pak !== 'object' || !COSMETIC_PAK.test(pak.name ?? '')) fail('cosmetics.name invalide.');
      httpsUrl(pak.url, 'cosmetics.url');
      size(pak.size, 'cosmetics.size');
      if (typeof pak.sha256 !== 'string' || !SHA.test(pak.sha256)) fail('cosmetics.sha256 invalide.');
    }
    if (new Set(value.cosmetics.map(pak => pak.name)).size !== value.cosmetics.length) fail('cosmetics.name en double.');
  }
  return value;
}
export function parseArgs(args) {
  const options = { 'remote-dir': '/srv/saturnfn/releases', port: '22', 'ssh-control': process.env.SATURN_SSH_CONTROL }, seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const key = args[i].startsWith('--') ? args[i].slice(2) : '';
    if (!VALUE_OPTIONS.has(key) && !FLAGS.has(key)) fail(`Option inconnue : ${args[i]}. Utilise --help.`);
    if (seen.has(key)) fail(`Option répétée : --${key}.`);
    seen.add(key);
    if (FLAGS.has(key)) options[key] = true;
    else {
      if (!args[i + 1] || args[i + 1].startsWith('--')) fail(`Valeur manquante : --${key}.`);
      options[key] = args[++i];
    }
  }
  if (options.help) return options;
  const base = httpsUrl(options['base-url'], '--base-url');
  if (base.search) fail('--base-url ne doit pas contenir de paramètres.');
  options['base-url'] = base.href.replace(/\/+$/, '');
  if (!options['dry-run'] && !options.target) fail('--target est requis pour publier.');
  if (options.target && !/^(?:[A-Za-z0-9_][A-Za-z0-9_-]*@)?(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9a-fA-F:]+\])$/.test(options.target)) fail('--target SSH invalide.');
  if (!/^\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(options['remote-dir'])) fail('--remote-dir doit être un chemin absolu simple, sans espaces ni traversée.');
  if (!/^\d+$/.test(options.port) || Number(options.port) < 1 || Number(options.port) > 65535) fail('--port invalide.');
  if (!['engine', 'launcher', 'cosmetic', 'build-file', 'build-url'].some(key => options[key])) fail('Fournis au moins --engine, --launcher, --cosmetic, --build-file ou --build-url.');
  if (options['build-file'] && options['build-url']) fail('--build-file et --build-url sont incompatibles.');
  if ((options['build-file'] || options['build-url']) && !options['build-version']) fail('--build-version est requis avec un build.');
  if (options['build-url']) {
    httpsUrl(options['build-url'], '--build-url');
    size(Number(options['build-size']), '--build-size');
    if (!SHA.test(options['build-sha256'] ?? '')) fail('--build-sha256 est requis (64 caractères hexadécimaux minuscules).');
  } else if (options['build-size'] || options['build-sha256']) fail('--build-size et --build-sha256 ne servent qu’avec --build-url.');
  if (options['build-version'] && !options['build-file'] && !options['build-url']) fail('--build-version exige un build.');
  if (options.dmg && !options.launcher) fail('--dmg exige --launcher de la même version.');
  return options;
}
async function describeFile(file, extension) {
  const path = resolve(file), stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || !path.toLowerCase().endsWith(extension)) fail(`Fichier ${extension} régulier attendu : ${file}`);
  size(stat.size, file);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { path, size: stat.size, sha256: hash.digest('hex') };
}
function unzip(file, args, options = {}) {
  return execFileSync('/usr/bin/unzip', args.concat(file), { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...options });
}
function zipEntries(file) {
  const entries = unzip(file, ['-Z1']).trim().split('\n');
  const names = new Set();
  for (const entry of entries) {
    if (!entry || entry.startsWith('/') || entry.includes('\\') || entry.split('/').some(part => part === '..' || part === '.') || /[\x00-\x1f]/.test(entry)) fail(`Chemin ZIP dangereux : ${entry}`);
    if (names.has(entry)) fail(`Chemin ZIP répété : ${entry}`);
    names.add(entry);
  }
  return entries;
}
const readZipFile = (file, entry, encoding = 'utf8') => execFileSync('/usr/bin/unzip', ['-p', file, entry], { encoding, maxBuffer: 128 * 1024 * 1024 });
// Only the two explicitly inspected containers may be shipped.
const nestedArchive = /\.(?:zip|asar|tgz|tar|gz|7z|rar|dmg)$/i;
const protectedJavaScript = code => code.startsWith(PROTECTED_HEADER) && !/sourceMappingURL\s*=/.test(code);
function engineVersion(file) {
  const entries = zipEntries(file).filter(entry => !entry.endsWith('/'));
  for (const required of [...ENGINE_FILES, 'engine.json']) if (!entries.includes(required)) fail(`Moteur incomplet : ${required}`);
  for (const entry of entries) {
    if (!engineEntryAllowed(entry)) fail(`Fichier moteur inattendu : ${entry}`);
    if (entry.endsWith('.js') && !protectedJavaScript(readZipFile(file, entry))) fail(`Moteur non protégé : ${entry}`);
  }
  execFileSync('/usr/bin/unzip', ['-tq', file], { stdio: 'pipe' });
  return version(JSON.parse(readZipFile(file, 'engine.json')).version, 'engine.version');
}

// ASAR is an 8-byte Pickle containing the header size, a Pickle containing JSON,
// then file bytes. Read only this bounded layout; never extract archive paths.
// The publisher deliberately has no npm runtime dependencies.
function verifyLauncherAsar(bytes) {
  const invalid = () => fail('Archive app.asar invalide.');
  if (bytes.length < 16 || bytes.readUInt32LE(0) !== 4) invalid();
  const headerSize = bytes.readUInt32LE(4), jsonSize = bytes.readUInt32LE(12);
  if (headerSize < 8 || headerSize % 4 || headerSize > 16 * 1024 * 1024 || headerSize > bytes.length - 8 ||
      bytes.readUInt32LE(8) !== headerSize - 4 || jsonSize > headerSize - 8 ||
      Math.ceil(jsonSize / 4) * 4 !== headerSize - 8) invalid();
  let header;
  try { header = JSON.parse(bytes.subarray(16, 16 + jsonSize).toString('utf8')); } catch { invalid(); }
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  const entries = new Map(), ranges = [];
  const walk = (node, directory = '', depth = 0) => {
    if (!object(node) || !object(node.files) || depth > 64) invalid();
    for (const [name, child] of Object.entries(node.files)) {
      if (!name || name === '.' || name === '..' || /[\\/\x00-\x1f]/.test(name) || !object(child) || entries.size > 100_000) invalid();
      const entry = directory + name;
      if (Object.hasOwn(child, 'files')) { walk(child, `${entry}/`, depth + 1); continue; }
      const dependency = entry.startsWith('node_modules/');
      if (nestedArchive.test(entry)) fail(`Archive imbriquée inattendue : ${entry}`);
      if (/\.map$/i.test(entry)) fail(`Source map dans le launcher : ${entry}`);
      if (!dependency && entry !== 'package.json' && !entry.startsWith('out/')) fail(`Fichier launcher inattendu : ${entry}`);
      if (/\.(?:map|ts|tsx|cpp|cc|c|h|hpp|m|mm|command)$/i.test(entry) && !dependency)
        fail(`Source de développement dans le launcher : ${entry}`);
      // Unpacked or linked application code could bypass the checked ASAR bytes.
      if (child.link !== undefined || child.unpacked) {
        if (!dependency) fail(`Code launcher hors app.asar : ${entry}`);
        entries.set(entry, null);
        continue;
      }
      if (!Number.isSafeInteger(child.size) || child.size < 0 || typeof child.offset !== 'string' || !/^\d+$/.test(child.offset)) invalid();
      const offset = Number(child.offset), start = 8 + headerSize + offset, end = start + child.size;
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(end) || start < 8 + headerSize || end > bytes.length) invalid();
      if (child.size) ranges.push([start, end]);
      const content = bytes.subarray(start, end);
      if (!dependency && /\.(?:js|mjs|cjs)$/i.test(entry) && !protectedJavaScript(content.toString('utf8')))
        fail(`Launcher non protégé : ${entry}`);
      entries.set(entry, content);
    }
  };
  walk(header);
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) invalid();
  for (const required of ['package.json', 'out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html'])
    if (!entries.get(required)) fail(`Launcher incomplet dans app.asar : ${required}`);
  for (const part of ['main', 'preload', 'renderer'])
    if (![...entries.keys()].some(entry => entry.startsWith(`out/${part}/`) && entry.endsWith('.js')))
      fail(`JavaScript launcher manquant : ${part}`);
  let config;
  try { config = JSON.parse(entries.get('package.json').toString('utf8')); } catch { invalid(); }
  if (config.main !== 'out/main/index.js') fail('Point d’entrée launcher inattendu dans app.asar.');
}
export function launcherVersion(file, beta = false) {
  const product = beta ? 'SaturnFN Beta' : 'SaturnFN';
  const contents = `${product}.app/Contents/`;
  const entries = zipEntries(file);
  if (entries.some(entry => !entry.startsWith(`${product}.app/`) && !entry.startsWith('__MACOSX/'))) fail(`Le ZIP launcher doit contenir ${product}.app directement à sa racine.`);
  const resources = contents + 'Resources/';
  for (const required of [contents + 'Info.plist', contents + 'MacOS/' + product, `${resources}app.asar`, `${resources}engine.zip`])
    if (!entries.includes(required)) fail(`Launcher incomplet : ${required}`);
  for (const entry of entries) {
    if (nestedArchive.test(entry) && entry !== resources + 'app.asar' && entry !== resources + 'engine.zip')
      fail(`Archive imbriquée inattendue : ${entry}`);
    if (/\.map$/i.test(entry)) fail(`Source map hors app.asar : ${entry}`);
    if (entry.startsWith(contents + 'Frameworks/') || entry.startsWith(`${resources}app.asar.unpacked/node_modules/`)) continue;
    if (entry.startsWith(`${resources}app.asar.unpacked/out/`) || /\.(?:js|mjs|cjs|map|ts|tsx|cpp|cc|c|h|hpp|m|mm|command)$/i.test(entry))
      fail(`Source de développement hors app.asar : ${entry}`);
  }
  verifyLauncherAsar(readZipFile(file, `${resources}app.asar`, null));
  const plist = readZipFile(file, contents + 'Info.plist', null);
  const value = key => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', '-'], { input: plist, encoding: 'utf8' }).trim();
  if (value('CFBundleIdentifier') !== (beta ? 'fn.saturn.launcher.beta' : 'fn.saturn.launcher')) fail('Identifiant du launcher inattendu.');
  const appVersion = version(value('CFBundleShortVersionString'), 'launcher.version');
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(appVersion)) fail('Le launcher exige une version SemVer (ex. 1.0.1).');
  const temp = mkdtempSync(join(tmpdir(), 'saturnfn-launcher-verify-'));
  try {
    const executable = join(temp, 'SaturnFN');
    writeFileSync(executable, readZipFile(file, contents + 'MacOS/' + product, null));
    // Some Command Line Tools builds parse the second architecture as another input file.
    for (const arch of ['x86_64', 'arm64'])
      execFileSync('/usr/bin/lipo', [executable, '-verify_arch', arch], { stdio: 'pipe' });
    const embeddedEngine = join(temp, 'engine.zip');
    writeFileSync(embeddedEngine, readZipFile(file, `${resources}engine.zip`, null));
    engineVersion(embeddedEngine);
  } finally { rmSync(temp, { recursive: true, force: true }); }
  execFileSync('/usr/bin/unzip', ['-tq', file], { stdio: 'pipe' });
  return appVersion;
}
export async function buildPlan(options, base = { schema: 1 }, expectedManifest = null) {
  const manifest = structuredClone(base), artifacts = [];
  if (!manifest || manifest.schema !== 1) fail('La base du manifeste doit utiliser schema: 1.');
  async function artifact(file, extension, prefix, releaseVersion) {
    const data = await describeFile(file, extension);
    const name = `${prefix}-${version(releaseVersion, `${prefix}.version`)}-${data.sha256.slice(0, 16)}${extension}`;
    const entry = { version: releaseVersion, url: `${options['base-url']}/${name}`, sha256: data.sha256, size: data.size };
    artifacts.push({ ...data, name });
    return entry;
  }
  if (options.engine) manifest.engine = await artifact(options.engine, '.zip', 'engine', engineVersion(resolve(options.engine)));
  if (options.launcher) {
    const appVersion = launcherVersion(resolve(options.launcher));
    manifest.launcher = await artifact(options.launcher, '.zip', 'SaturnFN', appVersion);
    if (options.dmg) {
      const dmg = await artifact(options.dmg, '.dmg', 'SaturnFN', appVersion);
      manifest.launcher.dmgUrl = dmg.url;
    }
  }
  if (options.cosmetic) {
    // The launcher downloads each pak once into its cache (src/main/cosmetic-paks.ts). A release can list several,
    // separated by commas: the clear startup pak and the encrypted content pak (Tools/Cosmetics/Port/lib/release-paks.js).
    manifest.cosmetics = [];
    for (const file of options.cosmetic.split(',')) {
      const data = await describeFile(file, '.pak'), name = basename(resolve(file));
      if (!COSMETIC_PAK.test(name)) fail('--cosmetic doit être un pak SaturnFN (z_Saturn…_P.pak).');
      if (manifest.cosmetics.some(pak => pak.name === name)) fail(`--cosmetic cite deux fois ${name}.`);
      const stored = `${name.slice(0, -'.pak'.length)}-${data.sha256.slice(0, 16)}.pak`;
      artifacts.push({ ...data, name: stored });
      manifest.cosmetics.push({ name, url: `${options['base-url']}/${stored}`, size: data.size, sha256: data.sha256 });
    }
  }
  if (options['build-file']) manifest.build = await artifact(options['build-file'], '.zip', 'Fortnite', options['build-version']);
  if (options['build-url']) manifest.build = { version: options['build-version'], url: options['build-url'], size: Number(options['build-size']), sha256: options['build-sha256'] };
  validateManifest(manifest);
  const paks = value => value?.cosmetics?.length ?? 0;
  if (paks(base) <= OLD_LAUNCHER_MAX_COSMETIC_PAKS && paks(manifest) > OLD_LAUNCHER_MAX_COSMETIC_PAKS && !options['ignore-old-launchers']) {
    fail(`Plus de ${OLD_LAUNCHER_MAX_COSMETIC_PAKS} paks : les launchers jusqu’à 1.3.0-arena.36 refuseraient tout le manifeste et ne pourraient plus `
      + 'se mettre à jour. Attends que les joueurs soient passés en arena.37 ou plus, puis relance avec --ignore-old-launchers.');
  }
  const contents = JSON.stringify(manifest, null, 2) + '\n';
  return { manifest, artifacts, contents, manifestHash: sha256(contents), expectedManifest, remoteDir: options['remote-dir'] };
}
async function loadBase(options) {
  if (options.manifest) {
    const text = readFileSync(resolve(options.manifest), 'utf8');
    return { base: JSON.parse(text), expected: sha256(text) };
  }
  const response = await fetch(`${options['base-url']}/manifest.json`, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  if (response.status === 404) { await response.body?.cancel(); return { base: { schema: 1 }, expected: null }; }
  if (!response.ok) fail(`Lecture du manifeste actuel : HTTP ${response.status}. Utilise --manifest pour une préparation hors ligne.`);
  const text = await response.text();
  return { base: JSON.parse(text), expected: sha256(text) };
}
function sshArguments(options) {
  return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-p', options.port,
    ...(options['ssh-control'] ? ['-o', `ControlPath=${resolve(options['ssh-control'])}`] : []),
    ...(options.identity ? ['-i', resolve(options.identity)] : []), '--', options.target];
}
export function remotePublishScript(plan, upload, id) {
  if (!/^\/tmp\/saturnfn-release\.[A-Za-z0-9]+$/.test(upload) || !/^[a-f0-9-]{36}$/.test(id)) fail('Répertoire temporaire distant invalide.');
  const q = shellQuote;
  const lines = [
    'set -euo pipefail', 'die() { echo "$*" >&2; exit 1; }', 'umask 022', `root=${q(plan.remoteDir)}`, `upload=${q(upload)}`, `stage="$root/.publish-${id}"`,
    '[[ ! -L "$root" ]] || { echo "Dossier releases lié : publication refusée." >&2; exit 1; }',
    'install -d -m 755 "$root" || die "Création du dossier releases impossible."', 'exec 9>"$root/.publish.lock" || die "Verrou inaccessible."', 'flock -x 9 || die "Verrouillage impossible."',
    'trap \'rm -rf -- "$stage" "$upload"\' EXIT', 'install -d -m 700 "$stage" || die "Création du staging impossible."',
    '[[ ! -L "$root/manifest.json" ]] || { echo "Manifeste lié : publication refusée." >&2; exit 1; }',
  ];
  if (plan.expectedManifest === null) lines.push('[[ ! -e "$root/manifest.json" ]] || { echo "Manifeste distant apparu : relance pour préserver ses entrées." >&2; exit 1; }');
  else lines.push(`if [[ -e "$root/manifest.json" ]]; then [[ "$(sha256sum "$root/manifest.json" | cut -d' ' -f1)" == ${q(plan.expectedManifest)} ]] || { echo "Manifeste distant modifié : relance la publication." >&2; exit 1; }; fi`);
  const files = [...plan.artifacts, { name: 'manifest.json', size: Buffer.byteLength(plan.contents), sha256: plan.manifestHash }];
  for (const file of files) {
    const source = `${upload}/${file.name}`;
    lines.push(`[[ -f ${q(source)} && ! -L ${q(source)} ]] || { echo "Fichier transféré absent ou lié : ${file.name}" >&2; exit 1; }`,
      `[[ "$(stat -c %s ${q(source)})" == ${q(file.size)} ]] || { echo "Taille transférée incorrecte : ${file.name}" >&2; exit 1; }`,
      `[[ "$(sha256sum ${q(source)} | cut -d' ' -f1)" == ${q(file.sha256)} ]] || { echo "SHA256 transféré incorrect : ${file.name}" >&2; exit 1; }`,
      `install -m 644 ${q(source)} "$stage/${file.name}" || die "Préparation de ${file.name} impossible."`);
  }
  // Detect every conflict before moving any artifact, then expose only complete files.
  for (const file of plan.artifacts) lines.push(`if [[ -e "$root/${file.name}" || -L "$root/${file.name}" ]]; then [[ -f "$root/${file.name}" && ! -L "$root/${file.name}" && "$(sha256sum "$root/${file.name}" | cut -d' ' -f1)" == ${q(file.sha256)} ]] || { echo "Archive existante différente : ${file.name}" >&2; exit 1; }; fi`);
  for (const file of plan.artifacts) lines.push(`mv -f -- "$stage/${file.name}" "$root/${file.name}" || die "Publication de ${file.name} impossible."`);
  lines.push('mv -f -- "$stage/manifest.json" "$root/manifest.json" || die "Publication du manifeste impossible."', 'echo "Manifeste publié atomiquement."');
  return lines.join('\n') + '\n';
}
async function checkPublicArtifacts(options, plan) {
  for (const file of plan.artifacts) {
    const url = `${options['base-url']}/${file.name}`;
    const response = await fetch(url, { headers: { Range: 'bytes=0-0' }, signal: AbortSignal.timeout(20_000) });
    await response.body?.cancel();
    if (response.status !== 206 || response.headers.get('content-range') !== `bytes 0-0/${file.size}`) fail(`Archive publiée mais Range HTTPS non vérifié : ${url} (HTTP ${response.status}). Vérifie Caddy.`);
  }
  const response = await fetch(`${options['base-url']}/manifest.json`, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  if (!response.ok || sha256(await response.text()) !== plan.manifestHash) fail('Publication effectuée, mais le manifeste HTTPS retourné diffère. Vérifie Caddy et ses caches.');
}
export async function publish(options, plan) {
  const temp = mkdtempSync(join(tmpdir(), 'saturnfn-release-'));
  let upload;
  const ssh = sshArguments(options), id = randomUUID();
  try {
    const localManifest = join(temp, 'manifest.json');
    writeFileSync(localManifest, plan.contents);
    upload = execFileSync('ssh', [...ssh, 'umask 077; mktemp -d /tmp/saturnfn-release.XXXXXXXXXX'], { encoding: 'utf8' }).trim();
    if (!/^\/tmp\/saturnfn-release\.[A-Za-z0-9]+$/.test(upload)) fail('Répertoire temporaire SSH inattendu.');
    const scp = ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-P', options.port,
      ...(options['ssh-control'] ? ['-o', `ControlPath=${resolve(options['ssh-control'])}`] : []),
      ...(options.identity ? ['-i', resolve(options.identity)] : []), '--'];
    for (const file of [...plan.artifacts, { path: localManifest, name: 'manifest.json' }])
      execFileSync('scp', [...scp, file.path, `${options.target}:${upload}/${file.name}`], { stdio: 'inherit' });
    execFileSync('ssh', [...ssh, options.sudo ? 'sudo -n bash -s' : 'bash -s'], { input: remotePublishScript(plan, upload, id), stdio: ['pipe', 'inherit', 'inherit'] });
    upload = undefined;
    await checkPublicArtifacts(options, plan);
  } finally {
    rmSync(temp, { recursive: true, force: true });
    if (upload && /^\/tmp\/saturnfn-release\.[A-Za-z0-9]+$/.test(upload)) {
      try { execFileSync('ssh', [...ssh, `rm -rf -- ${shellQuote(upload)}`], { stdio: 'ignore', timeout: 20_000 }); } catch { /* An interrupted network may leave a private temporary folder. */ }
    }
  }
}
export async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  if (options.help) { console.log(USAGE); return; }
  const { base, expected } = await loadBase(options);
  const plan = await buildPlan(options, base, expected);
  console.log(plan.contents.trim());
  for (const file of plan.artifacts) console.log(`${basename(file.path)} → ${file.name} (${file.size} octets)`);
  console.log(`Destination : ${options.target ?? '(non définie)'}:${options['remote-dir']}`);
  if (options.output) { writeFileSync(resolve(options.output), plan.contents); console.log(`Manifeste écrit : ${resolve(options.output)}`); }
  if (options['dry-run']) { console.log('Simulation terminée : aucune écriture distante.'); return; }
  await publish(options, plan);
  console.log(`Publication vérifiée : ${options['base-url']}/manifest.json`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch(error => { console.error(`Publication refusée : ${error.message}`); process.exitCode = 1; });

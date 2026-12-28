'use strict';
// Rules of the isolated preproduction ("staging") backend package: what it may contain, and what it must never contain.
// Shared by build-package.js (on the Mac) and verify-package.js (on the Mac and on the staging VPS before installing).
// Everything here works offline: no network, no npm dependency.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');

const ENVIRONMENT = 'saturnfn-staging';
const PACKAGE_NAME = 'saturnfn-staging';

// The account service's modules (Server/Multiplayer), the same list as deploy/install.sh minus every discord-*.js:
// the staging backend has no Discord bot. server.js never requires a discord-*.js module (checked by requireClosure).
const SERVICE_FILES = [
  'server.js', 'client-version.js', 'name-defaults.js', 'store.js', 'profile.js', 'cosmetics.js', 'social.js', 'passwords.js',
  'admin.js', 'web-admin.js', 'game.js', 'game-profiles.js', 'matchmaking.js', 'match-config.js', 'relay.js', 'websocket.js',
  'xmpp.js', 'arena.js', 'fair-play.js', 'anti-cheat.js', 'match-replay.js', 'report-video.js', 'winterfest.js',
  'lategame-manager.js', 'lategame-matchmaking.js', 'lategame-teams.js', 'lategame-loadouts.js', 'lategame-storm.js',
  'lategame-spawns.js', 'lategame-scoring.js', 'lategame-rules.js', 'br-plan.js',
  'lategame-loadouts.json', 'lategame-settings.json', 'lategame-catalog.json',
];
// The lobby's code (Tools/Lobby), loaded by the service from <app>/lobby.
const LOBBY_FILES = ['profiles.js', 'season-progression.js', 'quests.js', 'season.js', 'arena.js', 'lategame.js',
  'cosmetic-ports.js', 'variant-ownership.js', 'shop-selection.js'];
// The lobby's content: one directory level each, one extension each (deploy.sh copies the same).
const LOBBY_CONTENT = [
  { from: 'Tools/Lobby/Season13', to: 'app/lobby/Season13', extension: '.json' },
  { from: 'Tools/Lobby/Season13/images', to: 'app/lobby/Season13/images', extension: '.png' },
  { from: 'Tools/Lobby/CloudStorage', to: 'app/lobby/CloudStorage', extension: '.ini' },
];
// The build's data that a Mac wrote when it prepared the build (Saved/Lobby, outside git). keys.json holds the build's pak
// keys the game asks the server for: game data, not a server credential, installed readable by the service only.
const GAME_DATA_REQUIRED = ['cosmetics.json', 'cosmetic-metadata.json', 'keys.json'];
const GAME_DATA_OPTIONAL = ['cosmetic-ports.json'];
// The staging tooling itself, shipped in deploy/.
const DEPLOY_FILES = ['install-staging.sh', 'backup.sh', 'restore.sh', 'staging-config.js', 'package-rules.js',
  'verify-package.js', 'staging.env.example', 'README.md'];

/** Every file of the package: [{ source, target, optional }]. `source` is absolute. */
function allowlist({ repo, gameData = path.join(repo, 'Saved/Lobby') }) {
  const entries = [];
  const add = (source, target, optional = false) => entries.push({ source, target, optional });
  for (const file of SERVICE_FILES) add(path.join(repo, 'Server/Multiplayer', file), `app/${file}`);
  for (const file of LOBBY_FILES) add(path.join(repo, 'Tools/Lobby', file), `app/lobby/${file}`);
  for (const { from, to, extension } of LOBBY_CONTENT) {
    const dir = path.join(repo, from);
    if (!fs.existsSync(dir)) throw new Error(`${from} absent du dépôt.`);
    for (const name of fs.readdirSync(dir).sort())
      if (name.endsWith(extension) && !name.startsWith('._') && !name.startsWith('.')) add(path.join(dir, name), `${to}/${name}`);
  }
  for (const file of GAME_DATA_REQUIRED) add(path.join(gameData, file), `app/${file}`);
  for (const file of GAME_DATA_OPTIONAL) add(path.join(gameData, file), `app/${file}`, true);
  for (const file of DEPLOY_FILES) add(path.join(repo, 'Tools/StagingVPS', file), `deploy/${file}`);
  return entries;
}

/** Every target path a package may hold (MANIFEST.json aside), whatever the optional files: for verify-package.js. */
function allowedTarget(target) {
  if (SERVICE_FILES.some(file => target === `app/${file}`)) return true;
  if (LOBBY_FILES.some(file => target === `app/lobby/${file}`)) return true;
  if ([...GAME_DATA_REQUIRED, ...GAME_DATA_OPTIONAL].some(file => target === `app/${file}`)) return true;
  if (DEPLOY_FILES.some(file => target === `deploy/${file}`)) return true;
  return LOBBY_CONTENT.some(({ to, extension }) => {
    const rest = target.startsWith(`${to}/`) ? target.slice(to.length + 1) : null;
    return rest !== null && !rest.includes('/') && rest.endsWith(extension) && !rest.startsWith('.');
  });
}

// File names that never belong in the package, even if someone adds them to a list above.
const FORBIDDEN_NAMES = [
  [/(^|\/)discord-[^/]*\.js$/, 'module du bot Discord'],
  [/\.env$/, 'fichier d’environnement (secrets)'],
  [/\.(db|sqlite|sqlite3|db-wal|db-shm)$/, 'base de données'],
  [/\.(pem|key|p12|pfx|crt)$/, 'certificat ou clé'],
  [/(^|\/)(id_rsa|id_ed25519|id_ecdsa|authorized_keys|known_hosts)/, 'clé SSH'],
  [/(^|\/)(\.DS_Store|\._[^/]*)$/, 'fichier système macOS'],
];

// sha256 of the production addresses (hosting provider, and the former hosting provider/hosting provider hosts): the package refuses them without
// carrying them in clear. Any other public IPv4 literal is refused too (see ipv4Problem).
const PRODUCTION_ADDRESS_HASHES = new Set([
  'a12ba2f64bfd7510c3f76ff99e653ed0a64ac91558c5ef3e24f7d0e8f2495763',
  '37f4874bb71eccbdfc6525084ccf9aec4826120547a3e8a8cadbc229d6740e2d',
  '82dda605d7bc1902d37620023208322b75df0aca9d5f1e75e78a44906fb623e7',
]);
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
const isProductionAddress = address => PRODUCTION_ADDRESS_HASHES.has(sha256(String(address).trim()));

/** Why an IPv4 literal may not appear in the package, or null. Loopback, unspecified, private and documentation ranges pass. */
function ipv4Problem(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part > 255)) return null;
  if (isProductionAddress(address)) return 'adresse IP de production';
  const [a, b, c] = parts;
  const local = a === 127 || a === 0 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 169 && b === 254) || (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) || a >= 224;
  return local ? null : 'adresse IP publique';
}

// Contents that never belong in the package: credentials, production endpoints, Discord identifiers.
const FORBIDDEN_CONTENT = [
  [/[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,}/, 'jeton de bot Discord'],
  [/discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/, 'webhook Discord'],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/, 'clé Stripe'],
  [/\bwhsec_[A-Za-z0-9]{10,}/, 'secret de webhook Stripe'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'clé privée'],
  [/\b(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+) AAAA[A-Za-z0-9+/]{20,}/, 'clé SSH'],
  [/^\s*(?:DISCORD_TOKEN|STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|SATURNFN_DISCORD_WEBHOOK|SATURN_SERVER_PASSWORD)=\S/m, 'secret affecté'],
  [/^\s*SATURNFN_[A-Z_]*KEY=[a-f0-9]{32,}/m, 'clé SaturnFN affectée'],
  [/^\s*SATURNFN_WEB_ADMIN_HASH=\S/m, 'empreinte du mot de passe admin'],
  [/^\s*SATURNFN_GAME_MONITOR_HOST=\S/m, 'surveillance de l’hôte de production'],
  // Discord IDs (snowflakes): channels, guild, roles. 17 to 20 digits on their own.
  [/(?<![\w.])\d{17,20}(?![\w.])/, 'identifiant Discord'],
];
const TEXT_EXTENSIONS = new Set(['.js', '.json', '.sh', '.ini', '.md', '.example', '.txt', '.service', '.timer']);
// Game data: numbers there are item stats and seeds, not Discord IDs, and the pak keys are 64-hex values by design.
const DATA_FILES = new Set(['app/cosmetics.json', 'app/cosmetic-metadata.json', 'app/keys.json', 'app/cosmetic-ports.json']);

/** The problems of one package file: [{ file, problem }]. */
function scanFile(target, data) {
  const problems = [];
  for (const [pattern, problem] of FORBIDDEN_NAMES) if (pattern.test(target)) problems.push({ file: target, problem });
  if (!TEXT_EXTENSIONS.has(path.extname(target))) return problems;
  const text = data.toString('utf8');
  for (const [pattern, problem] of FORBIDDEN_CONTENT) {
    if (problem === 'identifiant Discord' && (DATA_FILES.has(target) || target.startsWith('app/lobby/Season13/'))) continue;
    if (pattern.test(text)) problems.push({ file: target, problem });
  }
  for (const match of text.matchAll(/(?<![\d.])(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?![\d.])/g)) {
    const problem = ipv4Problem(match[1]);
    if (problem) { problems.push({ file: target, problem }); break; }
  }
  return problems;
}

/** Relative requires of every packaged module must resolve inside the package; bare ones must be Node's own modules. */
function requireClosure(files) {
  const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
  const problems = [];
  for (const [target, data] of files) {
    if (!target.endsWith('.js')) continue;
    const text = data.toString('utf8');
    for (const match of text.matchAll(/\brequire\(\s*(['"`])([^'"`]+)\1\s*\)/g)) {
      const request = match[2];
      if (request.startsWith('./') || request.startsWith('../')) {
        const base = path.posix.normalize(path.posix.join(path.posix.dirname(target), request));
        if (![base, `${base}.js`, `${base}.json`, `${base}/index.js`].some(candidate => files.has(candidate)))
          problems.push({ file: target, problem: `dépendance absente du paquet : ${request}` });
      } else if (!builtins.has(request)) {
        problems.push({ file: target, problem: `dépendance externe (npm) : ${request}` });
      }
    }
  }
  return problems;
}

/** Every package check on an in-memory file map (target -> Buffer). */
function checkFiles(files) {
  const problems = [];
  for (const [target, data] of files) {
    if (target !== 'MANIFEST.json' && !allowedTarget(target)) problems.push({ file: target, problem: 'hors liste blanche' });
    problems.push(...scanFile(target, data));
  }
  problems.push(...requireClosure(new Map([...files].filter(([target]) => target.startsWith('app/')))));
  for (const file of [...SERVICE_FILES, ...GAME_DATA_REQUIRED].map(file => `app/${file}`))
    if (!files.has(file)) problems.push({ file, problem: 'fichier requis absent' });
  return problems;
}

module.exports = {
  ENVIRONMENT, PACKAGE_NAME, SERVICE_FILES, LOBBY_FILES, DEPLOY_FILES, GAME_DATA_REQUIRED, GAME_DATA_OPTIONAL,
  allowlist, allowedTarget, scanFile, requireClosure, checkFiles, ipv4Problem, isProductionAddress, sha256,
};

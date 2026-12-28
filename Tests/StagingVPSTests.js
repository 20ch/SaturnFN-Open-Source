'use strict';
// Isolated preproduction backend (Tools/StagingVPS): package allowlist, production guards, configuration, rendered install,
// backup and restore. Everything runs offline in temporary directories; privileged commands are replaced by mocks.
//   node --disable-warning=ExperimentalWarning --test Tests/StagingVPSTests.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const repo = path.resolve(__dirname, '..');
const tools = path.join(repo, 'Tools/StagingVPS');
const rules = require(path.join(tools, 'package-rules.js'));
const stagingConfig = require(path.join(tools, 'staging-config.js'));
const { build } = require(path.join(tools, 'build-package.js'));
const { verify } = require(path.join(tools, 'verify-package.js'));

// A documentation address, assembled so that this file does not carry it as one literal either.
const PRODUCTION_ADDRESS = ['192', '0', '2', '73'].join('.');
const DEDICATED = '0123456789abcdef0123456789abcdef';
const nodeDir = path.dirname(process.execPath);

function temporary(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const write = (file, content, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content, mode ? { mode } : undefined); };

/** A small repository with the package's layout, plus files that must never be packaged. */
function fixtureRepo(t) {
  const root = temporary(t, 'staging-repo-');
  for (const file of rules.SERVICE_FILES) write(path.join(root, 'Server/Multiplayer', file), file.endsWith('.json') ? '{}\n' : `'use strict';\n`);
  write(path.join(root, 'Server/Multiplayer/server.js'), `'use strict';\nrequire('./store');\nrequire('node:fs');\n`);
  write(path.join(root, 'Server/Multiplayer/discord-bot.js'), `'use strict';\n`);
  for (const file of rules.LOBBY_FILES) write(path.join(root, 'Tools/Lobby', file), `'use strict';\n`);
  write(path.join(root, 'Tools/Lobby/season.js'), `'use strict';\nrequire('./arena');\n`);
  write(path.join(root, 'Tools/Lobby/Season13/catalog.json'), '{}\n');
  write(path.join(root, 'Tools/Lobby/Season13/notes.txt'), 'not json\n');
  write(path.join(root, 'Tools/Lobby/Season13/images/item.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  write(path.join(root, 'Tools/Lobby/Season13/images/._item.png'), 'apple double');
  write(path.join(root, 'Tools/Lobby/CloudStorage/DefaultEngine.ini'), '[Core]\nServerAddr="127.0.0.1"\n');
  for (const file of rules.GAME_DATA_REQUIRED) write(path.join(root, 'Saved/Lobby', file), '{}\n');
  write(path.join(root, 'Saved/Lobby/saturnfn.db'), 'not packaged');
  write(path.join(root, 'Saved/discord-bot.env'), 'DISCORD_TOKEN=not-a-real-token\n');
  for (const file of rules.DEPLOY_FILES) fs.copyFileSync(path.join(tools, file), path.join(root, 'Tools/StagingVPS', file) + (fs.mkdirSync(path.join(root, 'Tools/StagingVPS'), { recursive: true }), ''));
  return root;
}
const buildFixture = (t, root) => build({ repo: root, out: path.join(temporary(t, 'staging-out-'), 'out'), archive: true });

test('staging shell scripts pass syntax checks', () => {
  for (const script of ['install-staging.sh', 'backup.sh', 'restore.sh']) {
    const result = spawnSync('bash', ['-n', path.join(tools, script)], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${script}: ${result.stderr}`);
  }
});

test('the package holds exactly the allowlist: no bot, no .env, no base, no macOS metadata', t => {
  const root = fixtureRepo(t);
  const result = buildFixture(t, root);
  const expected = [
    ...rules.SERVICE_FILES.map(file => `app/${file}`), ...rules.LOBBY_FILES.map(file => `app/lobby/${file}`),
    'app/lobby/Season13/catalog.json', 'app/lobby/Season13/images/item.png', 'app/lobby/CloudStorage/DefaultEngine.ini',
    ...rules.GAME_DATA_REQUIRED.map(file => `app/${file}`), ...rules.DEPLOY_FILES.map(file => `deploy/${file}`),
  ].sort();
  const manifest = JSON.parse(fs.readFileSync(path.join(result.package, 'MANIFEST.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest.files).sort(), expected);
  assert.equal(manifest.environment, 'saturnfn-staging');
  const listing = spawnSync('tar', ['-tzf', result.archive], { encoding: 'utf8' }).stdout;
  assert.doesNotMatch(listing, /discord|\.env$|\.db$|\/\._|notes\.txt/m);
  assert.match(fs.readFileSync(`${result.archive}.sha256`, 'utf8'), new RegExp(`^${result.archiveSha256}  saturnfn-staging\\.tar\\.gz\\n$`));
  assert.equal(verify(result.package).ok, true);
});

test('the build refuses production addresses, credentials and Discord identifiers', async t => {
  const cases = [
    [`const host = '${PRODUCTION_ADDRESS}';`, 'adresse IP de production'],
    [`const host = '8.8.4.4';`, 'adresse IP publique'],
    [`const token = '${'M' + 'A'.repeat(23)}.${'b'.repeat(6)}.${'c'.repeat(27)}';`, 'jeton de bot Discord'],
    [`const hook = 'https://discord.com/api/webhooks/123/${'x'.repeat(20)}';`, 'webhook Discord'],
    [`const key = '${'sk_' + 'live_'}${'a'.repeat(24)}';`, 'clé Stripe'],
    [`const pem = '-----BEGIN ${'PRIVATE'} KEY-----';`, 'clé privée'],
    [`const channel = '${'1'.repeat(18)}';`, 'identifiant Discord'],
  ];
  for (const [line, problem] of cases) {
    await t.test(problem, t => {
      const root = fixtureRepo(t);
      fs.appendFileSync(path.join(root, 'Server/Multiplayer/game.js'), `${line}\n`);
      assert.throws(() => buildFixture(t, root), error => error.message.includes(`app/game.js : ${problem}`));
    });
  }
  await t.test('a secret assigned in a lobby setting', t => {
    const root = fixtureRepo(t);
    fs.appendFileSync(path.join(root, 'Tools/Lobby/CloudStorage/DefaultEngine.ini'), 'STRIPE_SECRET_KEY=abc\n');
    assert.throws(() => buildFixture(t, root), /DefaultEngine\.ini : secret affecté/);
  });
  // Documentation and private ranges stay allowed (examples, loopback).
  assert.equal(rules.ipv4Problem('203.0.113.10'), null);
  assert.equal(rules.ipv4Problem('127.0.0.1'), null);
  assert.equal(rules.isProductionAddress(PRODUCTION_ADDRESS), true);
});

test('the build refuses links, missing modules and npm dependencies', async t => {
  await t.test('symbolic link', t => {
    const root = fixtureRepo(t);
    const target = path.join(root, 'Server/Multiplayer/game.js');
    fs.rmSync(target); fs.symlinkSync(path.join(root, 'Saved/discord-bot.env'), target);
    assert.throws(() => buildFixture(t, root), /n’est pas un fichier ordinaire/);
  });
  await t.test('module outside the package (the Discord bot)', t => {
    const root = fixtureRepo(t);
    fs.appendFileSync(path.join(root, 'Server/Multiplayer/server.js'), `require('./discord-bot');\n`);
    assert.throws(() => buildFixture(t, root), /app\/server\.js : dépendance absente du paquet : \.\/discord-bot/);
  });
  await t.test('npm package', t => {
    const root = fixtureRepo(t);
    fs.appendFileSync(path.join(root, 'Server/Multiplayer/server.js'), `require('express');\n`);
    assert.throws(() => buildFixture(t, root), /dépendance externe \(npm\) : express/);
  });
  await t.test('missing game data', t => {
    const root = fixtureRepo(t);
    fs.rmSync(path.join(root, 'Saved/Lobby/keys.json'));
    assert.throws(() => buildFixture(t, root), /Fichiers absents : Saved\/Lobby\/keys\.json/);
  });
  await t.test('output folder already used', t => {
    const root = fixtureRepo(t);
    const out = temporary(t, 'staging-used-');
    fs.writeFileSync(path.join(out, 'old'), 'x');
    assert.throws(() => build({ repo: root, out }), /n’est pas vide/);
  });
});

test('verify-package detects a modified, an extra and a removed file', t => {
  const root = fixtureRepo(t);
  const { package: pkg } = buildFixture(t, root);
  fs.appendFileSync(path.join(pkg, 'app/store.js'), '// changed\n');
  fs.writeFileSync(path.join(pkg, 'app/discord-bot.js'), `'use strict';\n`);
  fs.rmSync(path.join(pkg, 'app/xmpp.js'));
  const problems = verify(pkg).problems.map(({ file, problem }) => `${file}: ${problem}`);
  assert.ok(problems.includes('app/store.js: contenu modifié (sha256)'), problems.join('\n'));
  assert.ok(problems.includes('app/discord-bot.js: fichier en trop'));
  assert.ok(problems.includes('app/discord-bot.js: hors liste blanche'));
  assert.ok(problems.includes('app/discord-bot.js: module du bot Discord'));
  assert.ok(problems.includes('app/xmpp.js: listé mais absent'));
});

const baseEnv = `SATURNFN_STAGING_DOMAIN=preprod.example.net\nSATURNFN_DEDICATED_HOSTS=${DEDICATED}:solo\nSATURNFN_RELEASE_MANIFEST=\n`;

test('the staging configuration refuses production settings and checks the dedicated account', () => {
  const ok = stagingConfig.validate(baseEnv);
  assert.equal(ok.domain, 'preprod.example.net');
  assert.deepEqual(ok.dedicated, [`${DEDICATED}:solo`]);
  const refused = [
    ['SATURNFN_STAGING_DOMAIN=saturnfn.invalid\n', /domaine de production/],
    ['SATURNFN_STAGING_DOMAIN=preprod.saturnfn.invalid\n', /domaine de production/],
    ['SATURNFN_STAGING_DOMAIN=203.0.113.10\n', /nom de domaine complet/],
    [`${baseEnv}DISCORD_TOKEN=x\n`, /DISCORD_TOKEN refusé : le bot Discord/],
    [`${baseEnv}SATURNFN_DISCORD_WEBHOOK=x\n`, /SATURNFN_DISCORD_WEBHOOK refusé/],
    [`${baseEnv}STRIPE_SECRET_KEY=x\n`, /aucun paiement/],
    [`${baseEnv}SATURNFN_GAME_MONITOR_HOST=x\n`, /surveillance/],
    [`${baseEnv}SATURNFN_PUBLIC_URL=https://x.example\n`, /fixé par install-staging\.sh/],
    [`${baseEnv}SATURNFN_SOMETHING=1\n`, /inconnu/],
    [`${baseEnv}SATURNFN_QOS_ADDRESS=${PRODUCTION_ADDRESS}\n`, /production refusée/],
    [`SATURNFN_STAGING_DOMAIN=preprod.example.net\nSATURNFN_DEDICATED_HOSTS=${DEDICATED},${DEDICATED}:duo\n`, /distincts/],
    [`SATURNFN_STAGING_DOMAIN=preprod.example.net\nSATURNFN_DEDICATED_HOSTS=bot-account\n`, /SATURNFN_DEDICATED_HOSTS/],
    [`${baseEnv}SATURNFN_RELEASE_MANIFEST=/srv/saturnfn/releases/manifest.json\n`, /SATURNFN_RELEASE_MANIFEST/],
    [`${baseEnv}SATURNFN_ANTICHEAT_EXEMPT="${DEDICATED}"\n`, /illisible/],
    [`${baseEnv}SATURNFN_STAGING_DOMAIN=other.example.net\n`, /deux fois/],
  ];
  for (const [text, message] of refused) assert.throws(() => stagingConfig.validate(text), message, text);
  // A first install has no dedicated account yet: accepted, with what remains to do.
  const first = stagingConfig.validate('SATURNFN_STAGING_DOMAIN=Preprod.Example.net\nSATURNFN_DEDICATED_HOSTS=\n');
  assert.equal(first.domain, 'preprod.example.net');
  assert.match(first.warnings.join('\n'), /set-dedicated/);
  // The summary never shows the arena key.
  const key = crypto.randomBytes(32).toString('hex');
  assert.doesNotMatch(JSON.stringify(stagingConfig.summary(stagingConfig.validate(`${baseEnv}SATURNFN_ARENA_RESULT_KEY=${key}\n`))), new RegExp(key));
});

test('set-dedicated and ensure-arena-key write a checked configuration atomically', t => {
  const dir = temporary(t, 'staging-env-');
  const file = path.join(dir, 'staging.env');
  fs.writeFileSync(file, 'SATURNFN_STAGING_DOMAIN=preprod.example.net\nSATURNFN_DEDICATED_HOSTS=\n', { mode: 0o600 });
  const cli = (...args) => spawnSync(process.execPath, [path.join(tools, 'staging-config.js'), ...args], { encoding: 'utf8' });
  assert.equal(cli('set-dedicated', file, 'not-an-id').status, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'SATURNFN_STAGING_DOMAIN=preprod.example.net\nSATURNFN_DEDICATED_HOSTS=\n');
  const set = cli('set-dedicated', file, `${DEDICATED}:duo`);
  assert.equal(set.status, 0, set.stderr);
  assert.match(fs.readFileSync(file, 'utf8'), new RegExp(`^SATURNFN_DEDICATED_HOSTS=${DEDICATED}:duo$`, 'm'));
  assert.equal(cli('ensure-arena-key', file).status, 0);
  const key = fs.readFileSync(file, 'utf8').match(/^SATURNFN_ARENA_RESULT_KEY=([a-f0-9]{64})$/m)?.[1];
  assert.ok(key);
  assert.equal(cli('ensure-arena-key', file).status, 0);
  assert.equal(fs.readFileSync(file, 'utf8').match(/SATURNFN_ARENA_RESULT_KEY=/g).length, 1, 'the key is never replaced');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.readdirSync(dir).length, 1, 'no temporary file left');
});

/** A built package from the fixture repository, with a staging.env next to it. */
function renderedInstall(t, { prefix = '', extraPath = '' } = {}) {
  const root = fixtureRepo(t);
  const { package: pkg } = buildFixture(t, root);
  const dir = temporary(t, 'staging-render-');
  fs.writeFileSync(path.join(dir, 'staging.env'), baseEnv);
  const out = path.join(dir, 'out');
  const result = spawnSync('bash', [path.join(pkg, 'deploy/install-staging.sh'), '--render', out, path.join(dir, 'staging.env')], {
    encoding: 'utf8', env: { ...process.env, PATH: `${extraPath}${extraPath && ':'}${nodeDir}:${process.env.PATH}`, SATURNFN_STAGING_PREFIX: prefix } });
  return { result, out, pkg };
}

test('the rendered install has no bot, a relay-only firewall and the staging domain only', t => {
  const { result, out } = renderedInstall(t);
  assert.equal(result.status, 0, result.stderr);
  const files = Object.fromEntries(fs.readdirSync(out).map(name => [name, fs.readFileSync(path.join(out, name), 'utf8')]));
  for (const [name, content] of Object.entries(files)) {
    // The unit description says it runs without the bot; nothing else may mention Discord.
    assert.doesNotMatch(content.replace('(sans bot Discord)', ''), /discord|stripe|saturnfn\.invalid|GAME_MONITOR/i, name);
    assert.deepEqual(rules.scanFile(`deploy/${name}.txt`, Buffer.from(content)), [], name);
  }
  assert.equal(files['ufw-rules'], '80/tcp\n443/tcp\n5222/tcp\n3552/udp\n');
  assert.match(files.Caddyfile, /^preprod\.example\.net \{$/m);
  assert.match(files.Caddyfile, /respond @saturnfn_internal 404/);
  assert.match(files.Caddyfile, /admin unix\/\/run\/caddy\/admin\.sock/);
  assert.match(files['saturnfn-staging.service'], /^EnvironmentFile=\/etc\/saturnfn-staging\/service\.env$/m);
  assert.match(files['saturnfn-staging.service'], /^User=saturnfn-staging$/m);
  assert.match(files['service.env'], /^SATURNFN_PUBLIC_URL=https:\/\/preprod\.example\.net$/m);
  assert.match(files['service.env'], new RegExp(`^SATURNFN_DEDICATED_HOSTS=${DEDICATED}:solo$`, 'm'));
  assert.match(files['service.env'], /^SATURNFN_RELEASE_MANIFEST=$/m);
  for (const line of files.targets.trim().split('\n')) assert.match(line, /^\S+ (600|644|755) \/(etc|usr\/local)\/\S+$/);

  // The real service reads this environment as intended: dedicated host parsed, no payment even if Stripe keys leak in.
  const env = Object.fromEntries(files['service.env'].split('\n').filter(line => /^[A-Z]/.test(line)).map(line => line.split(/=(.*)/s).slice(0, 2)));
  const { readConfig } = require(path.join(repo, 'Server/Multiplayer/server.js'));
  const config = readConfig({ ...env, STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' });
  assert.deepEqual(config.dedicatedHosts, [{ accountId: DEDICATED, format: 'solo' }]);
  assert.equal(config.stripe, undefined);
  assert.equal(config.publicUrl, 'https://preprod.example.net');
  assert.equal(config.releaseManifest, '');
  assert.equal(config.discordWebhook, null);
  assert.equal(config.discordInviteKey, null);
});

test('the installer refuses a production machine before any change', async t => {
  await t.test('production service present', t => {
    const prefix = temporary(t, 'staging-prod-');
    write(path.join(prefix, 'etc/systemd/system/saturnfn-discord.service'), '[Unit]\n');
    const { result, out } = renderedInstall(t, { prefix });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /saturnfn-discord\.service existe : cette machine porte la production/);
    assert.equal(fs.existsSync(out), false);
  });
  await t.test('production address on this machine', t => {
    const bin = temporary(t, 'staging-ip-');
    write(path.join(bin, 'ip'), `#!/usr/bin/env bash\necho "2: eth0    inet ${PRODUCTION_ADDRESS}/22 brd 0.0.0.0 scope global eth0"\n`, 0o755);
    const { result, out } = renderedInstall(t, { extraPath: bin });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /adresse IP de production/);
    assert.equal(fs.existsSync(out), false);
  });
  await t.test('modified package', t => {
    const root = fixtureRepo(t);
    const { package: pkg } = buildFixture(t, root);
    fs.appendFileSync(path.join(pkg, 'app/store.js'), '// changed\n');
    const dir = temporary(t, 'staging-mod-');
    fs.writeFileSync(path.join(dir, 'staging.env'), baseEnv);
    const result = spawnSync('bash', [path.join(pkg, 'deploy/install-staging.sh'), '--render', path.join(dir, 'out'), path.join(dir, 'staging.env')],
      { encoding: 'utf8', env: { ...process.env, PATH: `${nodeDir}:${process.env.PATH}` } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /paquet invalide/);
  });
});

/** A fake root for backup.sh and restore.sh: the staging layout, a base, and mocks for systemctl, curl and install. */
function backupSandbox(t) {
  const prefix = temporary(t, 'staging-backup-');
  const bin = path.join(prefix, 'mock-bin');
  const mock = (name, body) => write(path.join(bin, name), `#!/usr/bin/env bash\nset -euo pipefail\n${body}`, 0o755);
  mock('systemctl', 'printf "systemctl %s\\n" "$*" >> "$CALL_LOG"\n');
  mock('curl', 'printf "curl %s\\n" "$*" >> "$CALL_LOG"; exit "${CURL_FAIL:-0}"\n');
  mock('sleep', 'exit 0\n');
  mock('install', 'args=(); while (( $# )); do case "$1" in -o|-g) shift 2;; *) args+=("$1"); shift;; esac; done; exec /usr/bin/install "${args[@]}"\n');
  const data = path.join(prefix, 'var/lib/saturnfn-staging');
  fs.mkdirSync(data, { recursive: true });
  write(path.join(prefix, 'etc/saturnfn-staging/staging.env'), baseEnv);
  for (const file of ['staging-config.js', 'package-rules.js']) write(path.join(prefix, 'opt/saturnfn-staging/deploy', file), fs.readFileSync(path.join(tools, file)));
  write(path.join(prefix, 'opt/saturnfn-staging/MANIFEST.json'), '{"environment":"saturnfn-staging"}\n');
  const database = path.join(data, 'saturnfn.db');
  const db = new DatabaseSync(database);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE accounts (id TEXT PRIMARY KEY); INSERT INTO accounts VALUES ('first');");
  db.close();
  const calls = path.join(prefix, 'calls');
  const run = (script, args = [], extra = {}) => spawnSync('bash', [path.join(tools, script), ...args], { encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${nodeDir}:${process.env.PATH}`, SATURNFN_STAGING_PREFIX: prefix, CALL_LOG: calls, ...extra } });
  const rows = file => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare('SELECT id FROM accounts ORDER BY id').all().map(row => row.id); } finally { db.close(); } };
  const backups = path.join(prefix, 'var/backups/saturnfn-staging');
  const callLog = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '');
  return { prefix, database, backups, run, rows, callLog, calls };
}

test('backup and restore: round trip, tampered or production archives refused, rollback when the service fails', t => {
  const box = backupSandbox(t);
  const backup = box.run('backup.sh');
  assert.equal(backup.status, 0, backup.stderr);
  const archive = backup.stdout.match(/Sauvegarde : (\S+)/)[1];
  assert.match(path.basename(archive), /^staging-\d{8}T\d{6}Z\.tar\.gz$/);
  assert.equal(fs.statSync(archive).mode & 0o077, 0, 'archive private');
  const listing = spawnSync('tar', ['-tzf', archive], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).sort();
  assert.deepEqual(listing, ['./', './BACKUP.json', './package-manifest.json', './saturnfn.db', './staging.env']);

  // The base moves on after the backup; the restore brings back the backed-up state and keeps the current one aside.
  const db = new DatabaseSync(box.database); db.exec("INSERT INTO accounts VALUES ('second')"); db.close();
  const restore = box.run('restore.sh', [archive]);
  assert.equal(restore.status, 0, restore.stderr);
  assert.deepEqual(box.rows(box.database), ['first']);
  const kept = fs.readdirSync(box.backups).find(name => name.startsWith('before-restore-'));
  assert.deepEqual(box.rows(path.join(box.backups, kept, 'saturnfn.db')), ['first', 'second']);
  assert.match(box.callLog(), /systemctl stop saturnfn-staging\.service\nsystemctl start saturnfn-staging\.service\ncurl /);

  // A modified archive: refused before the service is touched.
  fs.writeFileSync(box.calls, '');
  const tampered = path.join(box.backups, 'staging-20000101T000000Z.tar.gz');
  const bytes = fs.readFileSync(archive); bytes[bytes.length - 20] ^= 0xff;
  fs.writeFileSync(tampered, bytes);
  fs.copyFileSync(`${archive}.sha256`, `${tampered}.sha256`);
  const refused = box.run('restore.sh', [tampered]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /sha256 différent/);
  assert.equal(box.callLog(), '');

  // A production base (another environment's mark), even with a correct sha256: refused before the service is touched.
  const work = fs.mkdtempSync(path.join(box.prefix, 'prod-'));
  fs.copyFileSync(box.database, path.join(work, 'saturnfn.db'));
  const sum = crypto.createHash('sha256').update(fs.readFileSync(path.join(work, 'saturnfn.db'))).digest('hex');
  fs.writeFileSync(path.join(work, 'BACKUP.json'), JSON.stringify({ environment: 'production', files: { 'saturnfn.db': sum } }));
  const production = path.join(box.backups, 'staging-20000102T000000Z.tar.gz');
  spawnSync('tar', ['-czf', production, '-C', work, '.']);
  fs.writeFileSync(`${production}.sha256`, `${crypto.createHash('sha256').update(fs.readFileSync(production)).digest('hex')}  x\n`);
  const prod = box.run('restore.sh', [production]);
  assert.equal(prod.status, 1);
  assert.match(prod.stderr, /une base de production ne se restaure pas en préproduction/);
  assert.equal(box.callLog(), '');
  assert.equal(box.run('restore.sh', [path.join(box.prefix, 'saturnfn-20261220-040000.db')]).status, 1, 'a raw production backup name is refused');

  // The service does not answer after the restore: the previous base comes back.
  const db2 = new DatabaseSync(box.database); db2.exec("INSERT INTO accounts VALUES ('third')"); db2.close();
  const failed = box.run('restore.sh', [archive], { CURL_FAIL: '7' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /restauration annulée : base précédente remise en place/);
  assert.deepEqual(box.rows(box.database), ['first', 'third']);
});

test('backup keeps the 14 latest archives', t => {
  const box = backupSandbox(t);
  fs.mkdirSync(box.backups, { recursive: true });
  for (let day = 1; day <= 15; day++) {
    const name = `staging-200001${String(day).padStart(2, '0')}T000000Z.tar.gz`;
    fs.writeFileSync(path.join(box.backups, name), 'old'); fs.writeFileSync(path.join(box.backups, `${name}.sha256`), 'old');
  }
  const result = box.run('backup.sh');
  assert.equal(result.status, 0, result.stderr);
  const archives = fs.readdirSync(box.backups).filter(name => name.endsWith('.tar.gz')).sort();
  assert.equal(archives.length, 14);
  assert.equal(archives[0], 'staging-20000103T000000Z.tar.gz');
  assert.ok(!fs.existsSync(path.join(box.backups, 'staging-20000102T000000Z.tar.gz.sha256')));
});

test('the real repository builds a clean package that starts offline', { skip: !fs.existsSync(path.join(repo, 'Saved/Lobby/cosmetics.json')) && 'Saved/Lobby absent (build non préparé sur ce Mac)' }, async t => {
  const result = build({ repo, out: path.join(temporary(t, 'staging-real-'), 'out'), archive: true });
  const check = verify(result.package);
  assert.equal(check.ok, true, JSON.stringify(check.problems));
  const targets = Object.keys(JSON.parse(fs.readFileSync(path.join(result.package, 'MANIFEST.json'), 'utf8')).files);
  assert.ok(!targets.some(target => /discord|\.env$|\.db$/.test(target)));
  // The packaged service starts from the package alone (no repository around it), on loopback, with a dedicated host.
  const data = temporary(t, 'staging-data-');
  const port = await new Promise(resolve => { const server = http.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); }); });
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(result.package, 'app/server.js')], {
    cwd: data, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, SATURNFN_DATA: data, SATURNFN_PORT: String(port), SATURNFN_XMPP_PORT: '0', SATURNFN_QOS_PORT: '0',
      SATURNFN_RELEASE_MANIFEST: '', SATURNFN_SHOP_SELECTION: path.join(data, 'shop.json'), SATURNFN_DEDICATED_HOSTS: `${DEDICATED}:solo` } });
  t.after(() => child.kill('SIGTERM'));
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
  let health = null;
  for (let attempt = 0; attempt < 80 && !health; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 250));
    health = await new Promise(resolve => http.get(`http://127.0.0.1:${port}/v1/health`, response => {
      let body = ''; response.on('data', chunk => { body += chunk; }); response.on('end', () => resolve(response.statusCode === 200 ? JSON.parse(body) : null));
    }).on('error', () => resolve(null)));
  }
  assert.ok(health, output);
  assert.equal(health.service, 'saturnfn');
  assert.equal(health.game, true, 'the lobby and the build data load from the package');
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const deploy = path.resolve(__dirname, '../Server/Multiplayer/deploy');
const security = fs.readFileSync(path.join(deploy, 'configure-security.sh'), 'utf8');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-deploy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mapped = relative => path.join(root, relative);
  for (const dir of ['etc/caddy', 'etc/systemd/system', 'run/lock', 'bin']) fs.mkdirSync(mapped(dir), { recursive: true });
  const original = 'unrelated.example {\n  respond "preserve this site"\n}\nsaturnfn.invalid {\n  reverse_proxy 127.0.0.1:3560\n}\n';
  fs.writeFileSync(mapped('etc/caddy/Caddyfile'), original);
  // Exercise the shell helper in temporary directories. Privileged operating-system
  // commands are replaced; the real script's file generation, checks and rollback run.
  const source = security.replace('[[ $EUID -eq 0 ]]', '[[ 0 -eq 0 ]]')
    .replaceAll('/etc/caddy', mapped('etc/caddy')).replaceAll('/etc/saturnfn', mapped('etc/saturnfn'))
    .replaceAll('/etc/systemd/system', mapped('etc/systemd/system')).replaceAll('/run/lock', mapped('run/lock'));
  const script = mapped('configure-security.sh');
  fs.writeFileSync(script, source);
  const mock = (name, body) => fs.writeFileSync(mapped(`bin/${name}`), '#!/usr/bin/env bash\nset -euo pipefail\n' + body, { mode: 0o755 });
  mock('install', 'args=(); while (( $# )); do case "$1" in -o|-g) shift 2;; *) args+=("$1"); shift;; esac; done; exec /usr/bin/install "${args[@]}"\n');
  mock('chown', 'exit 0\n');
  mock('flock', 'exit 0\n');
  mock('caddy', 'printf "caddy %s\\n" "$*" >> "$CALL_LOG"; exit "${FAIL_VALIDATE:-0}"\n');
  mock('systemctl', 'printf "systemctl %s\\n" "$*" >> "$CALL_LOG"; if [[ "$1" == reload-or-restart || "$*" == "restart caddy" ]]; then exit "${FAIL_RELOAD:-0}"; fi\n');
  fs.symlinkSync(process.execPath, mapped('bin/node'));
  const run = (extra, domain = 'saturnfn.invalid') => spawnSync('bash', [script, domain], { encoding: 'utf8',
    env: { ...process.env, PATH: `${mapped('bin')}:${process.env.PATH}`, CALL_LOG: mapped('calls'), ...extra } });
  return { mapped, original, run };
}

test('VPS shell scripts pass syntax checks', () => {
  const scripts = fs.readdirSync(deploy).filter(name => name.endsWith('.sh')).map(name => path.join(deploy, name));
  for (const script of scripts) {
    const result = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
    assert.equal(result.status, 0, `${script}: ${result.stderr}`);
  }
});

test('a new catalog delivery replaces its optional cosmetic manifest and removes an omitted old one', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-cosmetic-install-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'), app = path.join(root, 'app'), bin = path.join(root, 'bin');
  for (const directory of [source, app, bin]) fs.mkdirSync(directory);
  const installSource = fs.readFileSync(path.join(deploy, 'install.sh'), 'utf8');
  const helper = installSource.match(/^sync_cosmetic_ports\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(helper, 'the tested helper must come from the actual installer');
  // The installer runs as root on the VPS; this isolated test ignores owner
  // switches while exercising its real copy/remove branches in temporary dirs.
  fs.writeFileSync(path.join(bin, 'install'), '#!/usr/bin/env bash\nset -euo pipefail\nargs=(); while (( $# )); do case "$1" in -o|-g) shift 2;; *) args+=("$1"); shift;; esac; done; exec /usr/bin/install "${args[@]}"\n', { mode: 0o755 });
  const target = path.join(app, 'cosmetic-ports.json');
  fs.writeFileSync(target, '{"old":true}');
  fs.writeFileSync(path.join(app, 'cosmetics.json'), '["native catalog"]');
  fs.writeFileSync(path.join(source, 'cosmetic-ports.json'), '{"schemaVersion":1,"cosmetics":[]}');
  const run = () => spawnSync('bash', ['-c', `set -euo pipefail\n${helper}\nsync_cosmetic_ports "$SOURCE" "$APP"`],
    { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SOURCE: source, APP: app } });
  const first = run(); assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.readFileSync(target, 'utf8'), '{"schemaVersion":1,"cosmetics":[]}');
  fs.unlinkSync(path.join(source, 'cosmetic-ports.json'));
  const omitted = run(); assert.equal(omitted.status, 0, omitted.stderr);
  assert.equal(fs.existsSync(target), false, 'a removed manifest must not reintroduce obsolete ids at startup');
  assert.equal(run().status, 0, 'an already absent optional manifest is valid');
  assert.equal(fs.readFileSync(path.join(app, 'cosmetics.json'), 'utf8'), '["native catalog"]');
});

test('deploy.sh sends and install.sh installs every module the service and the admin command load', () => {
  const service = path.resolve(deploy, '..');
  const installed = new Set(fs.readFileSync(path.join(deploy, 'install.sh'), 'utf8').match(/^SERVICE_FILES="([^"]+)"$/m)[1].split(' '));
  const sent = new Set(fs.readFileSync(path.join(deploy, 'deploy.sh'), 'utf8').match(/^cp "\$ROOT"\/\{([^}]+)\}\.js "\$STAGE\/"$/m)[1]
    .split(',').map(name => `${name}.js`));
  const needed = new Set(['server.js', 'admin.js', 'discord-bot.js']), pending = [...needed];
  while (pending.length) {
    for (const [, name] of fs.readFileSync(path.join(service, pending.pop()), 'utf8').matchAll(/require\('\.\/([^']+)'\)/g)) {
      const file = name.endsWith('.js') ? name : `${name}.js`;
      if (!needed.has(file)) { needed.add(file); pending.push(file); }
    }
  }
  for (const file of needed) {
    assert.ok(sent.has(file), `deploy.sh n’envoie pas ${file}`);
    assert.ok(installed.has(file), `install.sh n’installe pas ${file}`);
  }
});

test('security helper preserves sites, keeps its secret private and stable, and never restarts the game', t => {
  const { mapped, run } = fixture(t);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const config = fs.readFileSync(mapped('etc/caddy/Caddyfile'), 'utf8');
  assert.ok(config.includes('unrelated.example {\n  respond "preserve this site"\n}'));
  assert.equal(config.split('import ').length - 1, 1);
  const secretFile = mapped('etc/saturnfn/arena.env'), secret = fs.readFileSync(secretFile, 'utf8');
  assert.match(secret, /^SATURNFN_ARENA_RESULT_KEY=[a-f0-9]{64}\n$/);
  assert.equal(fs.statSync(secretFile).mode & 0o777, 0o600);
  assert.ok(!`${first.stdout}${first.stderr}`.includes(secret.trim().split('=')[1]));
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readFileSync(secretFile, 'utf8'), secret);
  assert.equal(fs.readFileSync(mapped('etc/caddy/Caddyfile'), 'utf8'), config);
  const calls = fs.readFileSync(mapped('calls'), 'utf8');
  // The admin API moves to a private socket once: a restart, then nothing more to do.
  assert.equal(calls.match(/systemctl restart caddy/g)?.length, 1);
  assert.ok(!calls.includes('reload-or-restart caddy'));
  assert.ok(config.startsWith('{\n\tadmin unix//run/caddy/admin.sock\n}\n'));
  assert.match(fs.readFileSync(mapped('etc/systemd/system/caddy.service.d/saturnfn-admin.conf'), 'utf8'), /RuntimeDirectoryMode=0700/);
  assert.ok(!calls.includes('restart saturnfn'));
  assert.ok(!calls.includes('reload saturnfn'));
  assert.ok(calls.includes('systemctl daemon-reload'));
});

test('invalid Caddy configuration leaves the existing site and snippet untouched', t => {
  const { mapped, original, run } = fixture(t);
  const snippet = mapped('etc/caddy/saturnfn-security.caddy');
  fs.writeFileSync(snippet, '# previous security policy\n');
  const result = run({ FAIL_VALIDATE: '1' });
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(mapped('etc/caddy/Caddyfile'), 'utf8'), original);
  assert.equal(fs.readFileSync(snippet, 'utf8'), '# previous security policy\n');
  assert.ok(!/systemctl (reload|restart)/.test(fs.readFileSync(mapped('calls'), 'utf8')));
  assert.ok(!fs.existsSync(mapped('etc/saturnfn/arena.env')));
});

test('failed Caddy reload restores both previous files without restarting the game', t => {
  const { mapped, original, run } = fixture(t);
  const result = run({ FAIL_RELOAD: '1' });
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(mapped('etc/caddy/Caddyfile'), 'utf8'), original);
  assert.ok(!fs.existsSync(mapped('etc/caddy/saturnfn-security.caddy')));
  assert.ok(!fs.readFileSync(mapped('calls'), 'utf8').includes('saturnfn.service'));
});

test('security helper adds the private admin socket to an existing global block and reloads once it is there', t => {
  const { mapped, run } = fixture(t);
  fs.writeFileSync(mapped('etc/caddy/Caddyfile'), '# header\n{\n\temail ops@example.com\n}\n\nsaturnfn.invalid {\n  reverse_proxy 127.0.0.1:3560\n}\n');
  assert.equal(run().status, 0);
  const config = fs.readFileSync(mapped('etc/caddy/Caddyfile'), 'utf8');
  assert.ok(config.startsWith('# header\n{\n\tadmin unix//run/caddy/admin.sock\n\temail ops@example.com\n}\n'));
  assert.equal(config.split('admin ').length - 1, 1);
  fs.writeFileSync(mapped('calls'), '');
  fs.rmSync(mapped('etc/caddy/saturnfn-security.caddy'));
  assert.equal(run().status, 0);
  const calls = fs.readFileSync(mapped('calls'), 'utf8');
  assert.ok(calls.includes('reload-or-restart caddy') && !calls.includes('systemctl restart caddy'));
});

test('security helper rejects absent and duplicate sites before touching the active configuration', t => {
  const { mapped, run } = fixture(t);
  for (const config of ['unrelated.example {\n}\n', 'saturnfn.invalid {\n}\nsaturnfn.invalid {\n}\n', 'saturnfn.invalid {\n}\nold.example, saturnfn.invalid {\n}\n']) {
    fs.writeFileSync(mapped('etc/caddy/Caddyfile'), config);
    const result = run();
    assert.notEqual(result.status, 0);
    assert.equal(fs.readFileSync(mapped('etc/caddy/Caddyfile'), 'utf8'), config);
    assert.ok(!fs.existsSync(mapped('etc/caddy/saturnfn-security.caddy')));
  }
});

test('security helper finds the site that lists the domain beside the older one it replaced', t => {
  const { mapped, run } = fixture(t);
  const site = 'nighty.example {\n  respond "other"\n}\nsaturnfn.invalid, legacy.saturnfn.invalid {\n  reverse_proxy 127.0.0.1:3560\n}\nwww.saturnfn.invalid {\n\tredir https://saturnfn.invalid{uri} permanent\n}\n';
  fs.writeFileSync(mapped('etc/caddy/Caddyfile'), site);
  for (const domain of ['saturnfn.invalid', 'legacy.saturnfn.invalid']) {
    const result = run({}, domain);
    assert.equal(result.status, 0, result.stderr);
    const config = fs.readFileSync(mapped('etc/caddy/Caddyfile'), 'utf8');
    assert.equal(config.split('import ').length - 1, 1);
    assert.ok(config.includes(`saturnfn.invalid, legacy.saturnfn.invalid {\n\timport ${mapped('etc/caddy/saturnfn-security.caddy')}\n`));
    assert.ok(config.includes('www.saturnfn.invalid {\n\tredir https://saturnfn.invalid{uri} permanent\n}'));
  }
});

/** install.sh's Caddy site step (NODESITE) on a given Caddyfile: the new file and what it did. */
function siteStep(t, caddyfile, { domain = 'saturnfn.invalid', www = '0' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-site-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'Caddyfile'), output = path.join(root, 'staged');
  if (caddyfile !== null) fs.writeFileSync(file, caddyfile);
  const script = fs.readFileSync(path.join(deploy, 'install.sh'), 'utf8').split("<<'NODESITE'\n")[1].split('\nNODESITE')[0];
  const result = spawnSync(process.execPath, ['-', file, output, domain, MARKER, '3560', www], { input: script, encoding: 'utf8' });
  return { result, text: fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : null, state: result.stdout.trim() };
}
const MARKER = '# Géré par SaturnFN (Server/Multiplayer/deploy/install.sh)';

test('a new domain leads the SaturnFN site and the older one stays served for installed launchers', t => {
  const before = `${MARKER}\nlegacy.saturnfn.invalid {\n\timport /etc/caddy/saturnfn-website.caddy\n\timport /etc/caddy/saturnfn-security.caddy\n\treverse_proxy 127.0.0.1:3560\n}\n\nimport /etc/caddy/other.caddy\n`;
  const migrated = siteStep(t, before);
  assert.equal(migrated.result.status, 0, migrated.result.stderr);
  assert.equal(migrated.state, 'migrated legacy.saturnfn.invalid');
  assert.equal(migrated.text, before.replace('legacy.saturnfn.invalid {', 'saturnfn.invalid, legacy.saturnfn.invalid {'));
  const again = siteStep(t, migrated.text);
  assert.equal(again.state, 'present');
  assert.equal(again.text, migrated.text);
  const old = siteStep(t, migrated.text, { domain: 'legacy.saturnfn.invalid' });
  assert.equal(old.state, 'present', 'a deploy with the older domain keeps the site as it is');
  assert.equal(old.text, migrated.text);
});

test('the site step adds a first site, the www redirect once, and refuses a domain listed twice', t => {
  const fresh = siteStep(t, null);
  assert.equal(fresh.state, 'added');
  assert.equal(fresh.text, `\n${MARKER}\nsaturnfn.invalid {\n\treverse_proxy 127.0.0.1:3560\n}\n`);
  const foreign = 'other.example {\n\trespond "kept"\n}';
  const beside = siteStep(t, foreign);
  assert.equal(beside.text, `${foreign}\n\n${MARKER}\nsaturnfn.invalid {\n\treverse_proxy 127.0.0.1:3560\n}\n`);
  const www = siteStep(t, beside.text, { www: '1' });
  assert.equal(www.state, 'present');
  assert.ok(www.text.endsWith('www.saturnfn.invalid {\n\tredir https://saturnfn.invalid{uri} permanent\n}\n'));
  assert.equal(siteStep(t, www.text, { www: '1' }).text, www.text);
  const twice = siteStep(t, 'saturnfn.invalid {\n}\nold.example saturnfn.invalid {\n}\n');
  assert.notEqual(twice.result.status, 0);
  assert.match(twice.result.stderr, /ambigu/);
  assert.equal(twice.text, null);
});

test('the domain check accepts only names that lead to this VPS in IPv4, without a web proxy', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-dns-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const helper = fs.readFileSync(path.join(deploy, 'install.sh'), 'utf8').match(/^domain_points_here\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(helper, 'the tested helper must come from the actual installer');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'getent'), '#!/usr/bin/env bash\nfor a in $RESOLVED; do printf "%s  STREAM %s\\n%s  DGRAM\\n" "$a" "$2" "$a"; done\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'ip'), '#!/usr/bin/env bash\nfor a in $OWN; do printf "2: ens3    inet %s/32 metric 100 scope global dynamic ens3\\\\       valid_lft 1sec\\n" "$a"; done\n', { mode: 0o755 });
  const check = resolved => spawnSync('bash', ['-c', `set -euo pipefail\n${helper}\ndomain_points_here saturnfn.invalid`],
    { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RESOLVED: resolved, OWN: '203.0.113.10 198.51.100.7' } });
  assert.equal(check('203.0.113.10').status, 0);
  assert.equal(check('198.51.100.7 203.0.113.10').status, 0);
  const proxied = check('192.0.2.74 192.0.2.75');
  assert.equal(proxied.status, 1);
  assert.match(proxied.stderr, /pointe vers 192\.0\.2\.74, pas vers ce VPS \(203\.0\.113\.10 198\.51\.100\.7\).*DNS only/);
  assert.match(check('203.0.113.10 2001:db8::3').stderr, /IPv6 \(2001:db8::3\).*AAAA/);
  assert.equal(check('203.0.113.10 2001:db8::3').status, 1);
  const missing = check('');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /ne se résout pas/);
});

test('a malformed existing authority key is rejected without replacement or disclosure', t => {
  const { mapped, run } = fixture(t);
  fs.mkdirSync(mapped('etc/saturnfn'));
  const invalid = 'SATURNFN_ARENA_RESULT_KEY=private-invalid-value\n';
  fs.writeFileSync(mapped('etc/saturnfn/arena.env'), invalid, { mode: 0o600 });
  const result = run();
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(mapped('etc/saturnfn/arena.env'), 'utf8'), invalid);
  assert.ok(!`${result.stdout}${result.stderr}`.includes('private-invalid-value'));
  assert.ok(!fs.readFileSync(mapped('calls'), 'utf8').includes('restart saturnfn'));
});

test('installation preflight reads legacy match history and refuses a recent unfinished match', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-preflight-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'legacy.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE matches (started_at TEXT, ended_at TEXT); PRAGMA user_version = 8');
  const insert = db.prepare('INSERT INTO matches (started_at, ended_at) VALUES (?, ?)');
  const script = fs.readFileSync(path.join(deploy, 'install.sh'), 'utf8').split("<<'NODEIDLE'\n")[1].split('\nNODEIDLE')[0];
  const run = () => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-', file], { input: script, encoding: 'utf8' });
  try {
    assert.equal(run().status, 0);
    insert.run(new Date(Date.now() - 3 * 3600000).toISOString(), null);
    insert.run(new Date(Date.now() - 60000).toISOString(), new Date().toISOString());
    assert.equal(run().status, 0);
    insert.run(new Date(Date.now() - 60000).toISOString(), null);
    const rejected = run();
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /une partie est en cours/);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 8);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM matches').get().count, 3);
  } finally { db.close(); }
});

/** configure-system.sh in temporary directories, its system commands replaced; `key` gives the admin an SSH key. */
function systemFixture(t, { key = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-system-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mapped = relative => path.join(root, relative);
  for (const dir of ['etc/ssh/sshd_config.d', 'etc/sysctl.d', 'etc/apt/apt.conf.d', 'etc/systemd/system', 'usr/local/sbin', 'home/ubuntu/.ssh', 'bin'])
    fs.mkdirSync(mapped(dir), { recursive: true });
  if (key) fs.writeFileSync(mapped('home/ubuntu/.ssh/authorized_keys'), 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample admin@mac\n');
  let source = fs.readFileSync(path.join(deploy, 'configure-system.sh'), 'utf8').replace('[[ $EUID -eq 0 ]]', '[[ 0 -eq 0 ]]');
  for (const dir of ['/etc/ssh', '/etc/fail2ban', '/etc/sysctl.d', '/etc/needrestart', '/etc/apt/apt.conf.d', '/etc/systemd/system', '/usr/local/sbin', '/etc/saturnfn'])
    source = source.replaceAll(dir, mapped(dir.slice(1)));
  const script = mapped('configure-system.sh');
  fs.writeFileSync(script, source);
  const mock = (name, body) => fs.writeFileSync(mapped(`bin/${name}`), '#!/usr/bin/env bash\nset -euo pipefail\n' + body, { mode: 0o755 });
  mock('install', 'args=(); while (( $# )); do case "$1" in -o|-g) shift 2;; *) args+=("$1"); shift;; esac; done; exec /usr/bin/install "${args[@]}"\n');
  mock('getent', `echo "ubuntu:x:1000:1000::${mapped('home/ubuntu')}:/bin/bash"\n`);
  for (const name of ['sshd', 'systemctl', 'dpkg', 'apt-get', 'fail2ban-client', 'sysctl', 'nft'])
    mock(name, `printf "${name} %s\\n" "$*" >> "$CALL_LOG"; ${name === 'sshd' ? 'exit "${FAIL_SSHD:-0}"' : 'exit 0'}\n`);
  const run = (extra = {}) => spawnSync('bash', [script, '203.0.113.9'], { encoding: 'utf8',
    env: { ...process.env, PATH: `${mapped('bin')}:${process.env.PATH}`, CALL_LOG: mapped('calls'), SUDO_USER: 'ubuntu', ...extra } });
  const calls = () => fs.existsSync(mapped('calls')) ? fs.readFileSync(mapped('calls'), 'utf8') : '';
  return { mapped, run, calls };
}

test('the flood limits exempt the Linux match servers listed in guard-trusted', t => {
  const { mapped, run } = systemFixture(t);
  fs.mkdirSync(mapped('etc/saturnfn'), { recursive: true });
  fs.writeFileSync(mapped('etc/saturnfn/guard-trusted'), '# match servers\n198.51.100.7\n2001:db8::5 # second\n');
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const guard = fs.readFileSync(mapped('etc/saturnfn/guard.nft'), 'utf8');
  assert.match(guard, /set admin4 \{ type ipv4_addr; elements = \{ 203\.0\.113\.9,198\.51\.100\.7 \} \}/);
  assert.match(guard, /set admin6 \{ type ipv6_addr; elements = \{ 2001:db8::5 \} \}/);
  fs.writeFileSync(mapped('etc/saturnfn/guard-trusted'), 'not-an-address!\n');
  assert.notEqual(run().status, 0, 'an invalid trusted address stops the script');
});

test('system hardening turns SSH to keys only, bans password guessing and never restarts the game', t => {
  const { mapped, run, calls } = systemFixture(t);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const sshd = fs.readFileSync(mapped('etc/ssh/sshd_config.d/00-saturnfn.conf'), 'utf8');
  assert.match(sshd, /^PasswordAuthentication no$/m);
  assert.match(sshd, /^PermitRootLogin no$/m);
  assert.ok(calls().indexOf('sshd -t') < calls().indexOf('systemctl try-reload-or-restart ssh.service'), 'sshd checks the settings before the reload');
  assert.match(fs.readFileSync(mapped('etc/fail2ban/jail.d/saturnfn.local'), 'utf8'), /^ignoreip = 127\.0\.0\.1\/8 ::1 203\.0\.113\.9$/m);
  assert.match(fs.readFileSync(mapped('etc/needrestart/conf.d/saturnfn.conf'), 'utf8'), /qr\(\^saturnfn\)\} = 0/);
  assert.equal(fs.statSync(mapped('usr/local/sbin/saturnfn-maintenance')).mode & 0o777, 0o755);
  // Per-address flood limits: checked by nft before anything changes, the admin's address exempt, loaded at boot.
  const guard = fs.readFileSync(mapped('etc/saturnfn/guard.nft'), 'utf8');
  assert.match(guard, /set admin4 \{ type ipv4_addr; elements = \{ 203\.0\.113\.9 \} \}/);
  assert.match(guard, /set admin6 \{ type ipv6_addr;  \}\n/, 'no IPv6 admin: an empty set, no stray brace');
  assert.equal((guard.match(/\{/g) || []).length, (guard.match(/\}/g) || []).length, 'balanced braces');
  assert.match(guard, /ct state established,related accept/);
  assert.match(guard, /limit rate over 30\/second burst 120 packets/);
  assert.match(guard, /udp dport 3552 add @qos4/);
  assert.ok(calls().indexOf('nft -c -f') < calls().indexOf('systemctl restart saturn-flood-guard.service'), 'nft checks the rules before they load');
  assert.match(fs.readFileSync(mapped('etc/systemd/system/saturn-flood-guard.service'), 'utf8'), /ExecStart=\/usr\/sbin\/nft -f \S*etc\/saturnfn\/guard\.nft/);
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.equal(calls().match(/try-reload-or-restart ssh/g).length, 1, 'unchanged settings do not reload sshd again');
  assert.equal(calls().match(/restart saturn-flood-guard/g).length, 1, 'unchanged limits are not loaded again');
  assert.doesNotMatch(calls(), /(restart|reload|stop) (saturnfn|caddy)/);
});

test('system hardening keeps SSH passwords for an admin without a key', t => {
  const { mapped, run, calls } = systemFixture(t, { key: false });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /aucune clé SSH pour ubuntu/);
  assert.equal(fs.existsSync(mapped('etc/ssh/sshd_config.d/00-saturnfn.conf')), false);
  assert.doesNotMatch(calls(), /ssh\.service/);
});

test('settings sshd refuses are removed before any reload', t => {
  const { mapped, run, calls } = systemFixture(t);
  const result = run({ FAIL_SSHD: '1' });
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(mapped('etc/ssh/sshd_config.d/00-saturnfn.conf')), false);
  assert.doesNotMatch(calls(), /ssh\.service/);
});

test('night maintenance restarts the game only in its window and when nobody plays', t => {
  const { mapped, run } = systemFixture(t);
  assert.equal(run().status, 0);
  const maintenance = mapped('usr/local/sbin/saturnfn-maintenance');
  const bin = mapped('maintenance-bin');
  fs.mkdirSync(bin);
  const mock = (name, body) => fs.writeFileSync(path.join(bin, name), '#!/usr/bin/env bash\n' + body, { mode: 0o755 });
  mock('date', 'echo "${FAKE_HOUR:-4}"\n');
  mock('ss', '[[ -n "${PLAYERS:-}" ]] && echo "ESTAB 0 0 192.0.2.1:5222 198.51.100.7:50000"; exit 0\n');
  mock('needrestart', 'echo "NEEDRESTART-SVC: saturnfn.service"\n');
  mock('apt-get', 'exit 0\n');
  mock('curl', 'exit 0\n');
  mock('systemctl', 'printf "systemctl %s\\n" "$*" >> "$CALL_LOG"\n');
  const calls = mapped('maintenance-calls');
  const maintain = (extra = {}, args = []) => {
    fs.rmSync(calls, { force: true });
    const result = spawnSync('bash', [maintenance, ...args], { encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CALL_LOG: calls, ...extra } });
    assert.equal(result.status, 0, result.stderr);
    return { output: result.stdout, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '' };
  };
  assert.equal(maintain({ FAKE_HOUR: '14' }).calls, '', 'outside 03:00-06:00 nothing happens');
  const busy = maintain({ PLAYERS: '1' });
  assert.match(busy.output, /joueurs sont connectés/);
  assert.equal(busy.calls, '');
  const trustedFile = mapped('maintenance-trusted');
  fs.writeFileSync(trustedFile, '# Linux match servers\n198.51.100.7\n');
  const parked = maintain({ PLAYERS: '1', SATURNFN_TRUSTED_FILE: trustedFile });
  assert.doesNotMatch(parked.output, /joueurs sont connectés/, 'a parked match server is not a player');
  assert.equal(parked.calls, 'systemctl restart saturnfn.service\n');
  assert.equal(maintain({ FAKE_HOUR: '14' }, ['--now']).calls, 'systemctl restart saturnfn.service\n');
  assert.equal(maintain().calls, 'systemctl restart saturnfn.service\n');
});

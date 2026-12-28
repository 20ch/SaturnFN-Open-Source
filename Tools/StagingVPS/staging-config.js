#!/usr/bin/env node
'use strict';
// The preproduction backend's configuration (staging.env): a short allowlist of settings, checked offline, then rendered
// into the service's environment, systemd units, the Caddy site and the firewall rules that install-staging.sh installs.
//   node staging-config.js validate <staging.env>
//   node staging-config.js render <staging.env> <dossier> [--node <chemin-de-node>]
//   node staging-config.js service-env <staging.env>
//   node staging-config.js ensure-arena-key <staging.env>          (sur le VPS : crée la clé si elle manque)
//   node staging-config.js set-dedicated <staging.env> <id>[:solo|:duo][,…]
// No Discord bot, no Stripe, no production address, no production domain: they are refused, not ignored.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isProductionAddress, ipv4Problem } = require('./package-rules');

const PATHS = Object.freeze({
  app: '/opt/saturnfn-staging', data: '/var/lib/saturnfn-staging', backups: '/var/backups/saturnfn-staging',
  etc: '/etc/saturnfn-staging', user: 'saturnfn-staging', service: 'saturnfn-staging',
});
const PORTS = Object.freeze({ http: 3560, xmpp: 5222, qos: 3552 });
const PRODUCTION_DOMAIN = 'saturnfn.invalid';
const ACCOUNT = /^[a-f0-9]{32}$/;

const accountList = (name, value) => {
  const ids = value.split(',').map(entry => entry.trim()).filter(Boolean);
  if (ids.length > 16 || ids.some(id => !ACCOUNT.test(id))) throw new Error(`${name} : jusqu’à 16 identifiants de compte (32 caractères hexadécimaux), séparés par des virgules.`);
};
const integer = (min, max) => (name, value) => {
  if (!/^\d{1,4}$/.test(value) || Number(value) < min || Number(value) > max) throw new Error(`${name} : un entier de ${min} à ${max}.`);
};

function checkDomain(domain) {
  const name = String(domain ?? '').toLowerCase();
  if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(name))
    throw new Error('SATURNFN_STAGING_DOMAIN : un nom de domaine complet est requis (par exemple preprod.exemple.net), pas une adresse IP.');
  if (name === PRODUCTION_DOMAIN || name.endsWith(`.${PRODUCTION_DOMAIN}`))
    throw new Error(`SATURNFN_STAGING_DOMAIN : ${name} appartient au domaine de production ; utilise un domaine distinct.`);
  return name;
}

/** `<id>[:solo|:duo]` entries, as server.js reads SATURNFN_DEDICATED_HOSTS. */
function checkDedicatedHosts(value) {
  const entries = value.split(',').map(entry => entry.trim()).filter(Boolean);
  if (entries.length > 16 || entries.some(entry => !/^[a-f0-9]{32}(:(solo|duo))?$/.test(entry)) ||
      new Set(entries.map(entry => entry.slice(0, 32))).size !== entries.length)
    throw new Error('SATURNFN_DEDICATED_HOSTS : jusqu’à 16 identifiants de compte distincts (32 caractères hexadécimaux, suivis ou non de :solo ou :duo).');
  return entries;
}

const SETTINGS = {
  SATURNFN_STAGING_DOMAIN: (name, value) => checkDomain(value),
  SATURNFN_DEDICATED_HOSTS: (name, value) => checkDedicatedHosts(value),
  SATURNFN_ARENA_RESULT_KEY: (name, value) => { if (!/^[a-f0-9]{64}$/.test(value)) throw new Error(`${name} : 64 caractères hexadécimaux.`); },
  SATURNFN_QOS_ADDRESS: (name, value) => {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(value) || value.split('.').some(part => Number(part) > 255)) throw new Error(`${name} : une adresse IPv4.`);
    if (isProductionAddress(value)) throw new Error(`${name} : adresse du serveur de production refusée.`);
  },
  SATURNFN_ANTICHEAT_EXEMPT: accountList,
  SATURNFN_LATEGAME_RESERVED: accountList,
  SATURNFN_LATEGAME_RESERVED_MATCHES: integer(0, 100),
  SATURNFN_ANTICHEAT_BAN_DAYS: integer(1, 3650),
  SATURNFN_ANTICHEAT_HOST_BANS: integer(0, 100),
  SATURNFN_ANTICHEAT_AIM_BANS: (name, value) => { if (!['0', '1'].includes(value)) throw new Error(`${name} : 0 ou 1.`); },
  // Empty (the default): no launcher version check. Otherwise a manifest kept on the staging VPS itself.
  SATURNFN_RELEASE_MANIFEST: (name, value) => {
    if (value && !(/^\/(var\/lib|srv)\/saturnfn-staging\/[A-Za-z0-9._/-]+\.json$/.test(value) && !value.includes('..')))
      throw new Error(`${name} : vide, ou un fichier .json sous /var/lib/saturnfn-staging ou /srv/saturnfn-staging.`);
  },
};
const REFUSED = [
  [/^(DISCORD_|SATURNFN_DISCORD_)/, 'le bot Discord et ses webhooks n’existent pas en préproduction'],
  [/^STRIPE_/, 'aucun paiement en préproduction'],
  [/^SATURNFN_GAME_MONITOR_/, 'la surveillance des serveurs de production n’a pas sa place ici'],
  [/^SATURNFN_WEB_ADMIN_HASH$/, 'l’admin web n’accepte que l’origine de production ; utilise saturnfn-staging-admin'],
  [/^SATURNFN_TEST_LATEGAME_ACCOUNTS$/, 'réservé aux essais locaux sans adresse publique'],
  [/^SATURNFN_(HOST|PORT|DATA|PUBLIC_URL|XMPP_PORT|QOS_PORT|TLS_CERT|TLS_KEY|SHOP_SELECTION|TRUST_PROXY)$/, 'fixé par install-staging.sh'],
];
const SECRETS = new Set(['SATURNFN_ARENA_RESULT_KEY']);

/** KEY=value lines; # comments and blank lines ignored. No quotes, no spaces, no `export`, no duplicate. */
function parseEnv(text) {
  const values = new Map();
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim() || line.trim().startsWith('#')) return;
    const match = line.match(/^([A-Z][A-Z0-9_]*)=([^\s'"`$\\]*)$/);
    if (!match) throw new Error(`Ligne ${index + 1} illisible : KEY=valeur attendu, sans espace ni guillemet.`);
    if (values.has(match[1])) throw new Error(`${match[1]} apparaît deux fois.`);
    values.set(match[1], match[2]);
  });
  return values;
}

/** The checked settings; throws on the first refused or invalid one. `warnings` lists what still needs doing. */
function validate(text) {
  const values = parseEnv(text);
  for (const [name, value] of values) {
    const refused = REFUSED.find(([pattern]) => pattern.test(name));
    if (refused) throw new Error(`${name} refusé : ${refused[1]}.`);
    if (!SETTINGS[name]) throw new Error(`${name} inconnu : réglages acceptés : ${Object.keys(SETTINGS).join(', ')}.`);
    if (name !== 'SATURNFN_RELEASE_MANIFEST' && name !== 'SATURNFN_DEDICATED_HOSTS' && value === '') continue;
    SETTINGS[name](name, value);
    for (const address of value.match(/\d{1,3}(?:\.\d{1,3}){3}/g) ?? [])
      if (name !== 'SATURNFN_QOS_ADDRESS' && ipv4Problem(address)) throw new Error(`${name} : adresse IP refusée.`);
  }
  if (!values.get('SATURNFN_STAGING_DOMAIN')) throw new Error('SATURNFN_STAGING_DOMAIN manquant.');
  const domain = checkDomain(values.get('SATURNFN_STAGING_DOMAIN'));
  values.set('SATURNFN_STAGING_DOMAIN', domain);
  const dedicated = checkDedicatedHosts(values.get('SATURNFN_DEDICATED_HOSTS') ?? '');
  const warnings = [];
  if (!dedicated.length) warnings.push('SATURNFN_DEDICATED_HOSTS vide : aucun hôte dédié, LateGame Arena reste hébergé par les joueurs. Crée le compte du Mac M1 puis : staging-config.js set-dedicated.');
  if (!values.get('SATURNFN_ARENA_RESULT_KEY')) warnings.push('SATURNFN_ARENA_RESULT_KEY absent : install-staging.sh le génère sur le VPS.');
  return { values, domain, dedicated, warnings };
}

/** What may be shown: every setting, secrets masked. */
function summary({ values, domain, dedicated, warnings }) {
  return { domain, publicUrl: `https://${domain}`, dedicatedHosts: dedicated,
    settings: Object.fromEntries([...values].map(([name, value]) => [name, SECRETS.has(name) && value ? '(défini)' : value])), warnings };
}

/** The service's environment file (/etc/saturnfn-staging/service.env, root only). */
function serviceEnv({ values, domain }) {
  const fixed = {
    SATURNFN_HOST: '127.0.0.1', SATURNFN_PORT: PORTS.http, SATURNFN_DATA: PATHS.data, SATURNFN_PUBLIC_URL: `https://${domain}`,
    SATURNFN_XMPP_PORT: PORTS.xmpp, SATURNFN_QOS_PORT: PORTS.qos,
    SATURNFN_TLS_CERT: `${PATHS.data}/tls/fullchain.pem`, SATURNFN_TLS_KEY: `${PATHS.data}/tls/privkey.pem`,
    // Written by nobody in staging (no bot): the shop falls back to its own daily rotation.
    SATURNFN_SHOP_SELECTION: `${PATHS.data}/shop.json`,
    SATURNFN_RELEASE_MANIFEST: values.get('SATURNFN_RELEASE_MANIFEST') ?? '',
  };
  const lines = ['# Généré par staging-config.js depuis /etc/saturnfn-staging/staging.env. Ne pas modifier à la main.'];
  for (const [name, value] of Object.entries(fixed)) lines.push(`${name}=${value}`);
  for (const [name, value] of values)
    if (name !== 'SATURNFN_STAGING_DOMAIN' && name !== 'SATURNFN_RELEASE_MANIFEST' && value !== '') lines.push(`${name}=${value}`);
  return lines.join('\n') + '\n';
}

const HARDENING = `UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
LimitCORE=0`;

/** Every generated file: name -> { content, mode, target }. `target` is where install-staging.sh puts it. */
function render(config, { node = '/usr/bin/node' } = {}) {
  const { app, data, backups, etc, user, service } = PATHS;
  const flags = '--disable-warning=ExperimentalWarning';
  const domain = config.domain;
  const files = {};
  const add = (name, target, mode, content) => { files[name] = { target, mode, content }; };
  add('service.env', `${etc}/service.env`, 0o600, serviceEnv(config));
  add(`${service}.service`, `/etc/systemd/system/${service}.service`, 0o644, `[Unit]
Description=SaturnFN préproduction - service des comptes (sans bot Discord)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${user}
Group=${user}
EnvironmentFile=${etc}/service.env
ExecStart=${node} ${flags} ${app}/server.js
Restart=on-failure
RestartSec=2
${HARDENING}
PrivateDevices=yes
ReadWritePaths=${data}
InaccessiblePaths=-${backups} -${etc}
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=yes
LockPersonality=yes
CapabilityBoundingSet=
ProtectKernelLogs=yes
ProtectClock=yes
RestrictSUIDSGID=yes
RemoveIPC=yes
MemoryHigh=384M
MemoryMax=512M
TasksMax=128
LimitNOFILE=16384

[Install]
WantedBy=multi-user.target
`);
  // Root: the backup also keeps staging.env (root only). The script snapshots SQLite with VACUUM INTO, never a raw copy.
  add(`${service}-backup.service`, `/etc/systemd/system/${service}-backup.service`, 0o644, `[Unit]
Description=SaturnFN préproduction - sauvegarde (base, configuration)

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/${service}-backup
${HARDENING}
ReadWritePaths=${backups}
`);
  add(`${service}-backup.timer`, `/etc/systemd/system/${service}-backup.timer`, 0o644, `[Unit]
Description=SaturnFN préproduction - sauvegarde quotidienne

[Timer]
OnCalendar=*-*-* 04:30:00
RandomizedDelaySec=30min
Persistent=true

[Install]
WantedBy=timers.target
`);
  add(`${service}-tls-sync`, `/usr/local/sbin/${service}-tls-sync`, 0o755, `#!/usr/bin/env bash
# Copies Caddy's certificate for ${domain} to ${data}/tls for the game's XMPP (STARTTLS).
set -euo pipefail
CERT="$(find /var/lib/caddy -type f -name '${domain}.crt' -printf '%T@ %p\\n' 2>/dev/null | sort -nr | head -n 1 | cut -d' ' -f2- || true)"
[[ -n "$CERT" && -f "\${CERT%.crt}.key" ]] || { echo "Pas encore de certificat Caddy pour ${domain}."; exit 0; }
cmp -s "$CERT" "${data}/tls/fullchain.pem" && exit 0
install -o ${user} -g ${user} -m 600 "\${CERT%.crt}.key" "${data}/tls/privkey.pem"
install -o ${user} -g ${user} -m 600 "$CERT" "${data}/tls/fullchain.pem"
echo "Certificat de ${domain} copié pour le XMPP du jeu."
`);
  add(`${service}-tls-sync.service`, `/etc/systemd/system/${service}-tls-sync.service`, 0o644, `[Unit]
Description=SaturnFN préproduction - copie du certificat pour le XMPP du jeu

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/${service}-tls-sync
`);
  add(`${service}-tls-sync.timer`, `/etc/systemd/system/${service}-tls-sync.timer`, 0o644, `[Unit]
Description=SaturnFN préproduction - copie du certificat renouvelé

[Timer]
OnCalendar=*-*-* 03,15:30:00
Persistent=true

[Install]
WantedBy=timers.target
`);
  add(`${service}-admin`, `/usr/local/bin/${service}-admin`, 0o755, `#!/usr/bin/env bash
# saturnfn-admin of the staging backend, as its own user, on its own base.
set -euo pipefail
[[ $EUID -eq 0 ]] || exec sudo "$0" "$@"
cd /
exec runuser -u ${user} -- env SATURNFN_DATA=${data} ${node} ${flags} ${app}/admin.js "$@"
`);
  // The whole Caddyfile of this dedicated VPS: the staging site only, with production's hardening (configure-security.sh).
  add('Caddyfile', '/etc/caddy/Caddyfile', 0o644, `# Géré par SaturnFN préproduction (Tools/StagingVPS). Remplacé à chaque installation.
{
\tadmin unix//run/caddy/admin.sock
}

${domain} {
\t# Private result ingestion must never be reachable through the public proxy.
\t@saturnfn_internal path /internal /internal/*
\trespond @saturnfn_internal 404
\theader {
\t\t-Server
\t\tX-Content-Type-Options nosniff
\t\tStrict-Transport-Security "max-age=31536000"
\t\tReferrer-Policy no-referrer
\t\tX-SaturnFN-Environment staging
\t}
\trequest_body {
\t\tmax_size 4194304
\t}
\treverse_proxy 127.0.0.1:${PORTS.http}
}
`);
  add('caddy-admin.conf', '/etc/systemd/system/caddy.service.d/saturnfn-staging-admin.conf', 0o644, `[Service]
RuntimeDirectory=caddy
RuntimeDirectoryMode=0700
`);
  // Relay only: the game reaches this VPS (HTTPS, its WebSocket relay, XMPP, QoS) and nothing else. No game port is
  // opened for direct UDP; the dedicated Mac only makes outgoing connections. SSH ports are added at install time.
  add('ufw-rules', `${etc}/ufw-rules`, 0o600, ['80/tcp', '443/tcp', `${PORTS.xmpp}/tcp`, `${PORTS.qos}/udp`].join('\n') + '\n');
  return files;
}

function readConfig(file) { return validate(fs.readFileSync(file, 'utf8')); }

/** Replaces one setting in a staging.env, atomically, and checks the result before writing it. */
function setValue(file, name, value) {
  const text = fs.readFileSync(file, 'utf8');
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, 'm');
  const next = pattern.test(text) ? text.replace(pattern, line) : `${text}${text.endsWith('\n') || !text ? '' : '\n'}${line}\n`;
  const result = validate(next);
  const temporary = `${file}.${crypto.randomUUID()}`;
  fs.writeFileSync(temporary, next, { mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, file);
  return result;
}

function main([action, file, ...rest]) {
  if (!file) throw new Error('Usage : staging-config.js validate|render|service-env|ensure-arena-key|set-dedicated <staging.env> …');
  if (action === 'validate') return console.log(JSON.stringify(summary(readConfig(file)), null, 2));
  if (action === 'service-env') return process.stdout.write(serviceEnv(readConfig(file)));
  if (action === 'ensure-arena-key') {
    const config = readConfig(file);
    if (config.values.get('SATURNFN_ARENA_RESULT_KEY')) return console.log('Clé des résultats arène déjà présente.');
    setValue(file, 'SATURNFN_ARENA_RESULT_KEY', crypto.randomBytes(32).toString('hex'));
    return console.log('Clé des résultats arène générée sur ce VPS.');
  }
  if (action === 'set-dedicated') {
    if (rest.length !== 1) throw new Error('Usage : staging-config.js set-dedicated <staging.env> <id>[:solo|:duo][,…]');
    const result = setValue(file, 'SATURNFN_DEDICATED_HOSTS', rest[0]);
    return console.log(`Hôtes dédiés : ${result.dedicated.join(', ') || 'aucun'}. Applique avec : sudo bash ${PATHS.app}/deploy/install-staging.sh --apply-config`);
  }
  if (action === 'render') {
    const [out, flag, node] = rest;
    if (!out || (flag && flag !== '--node') || (flag && !node)) throw new Error('Usage : staging-config.js render <staging.env> <dossier> [--node <chemin>]');
    if (node && !path.isAbsolute(node)) throw new Error('--node : chemin absolu requis.');
    const config = readConfig(file);
    fs.mkdirSync(out, { recursive: true, mode: 0o700 });
    const files = render(config, { node: node || '/usr/bin/node' });
    for (const [name, { content, mode }] of Object.entries(files)) fs.writeFileSync(path.join(out, name), content, { mode });
    fs.writeFileSync(path.join(out, 'targets'), Object.entries(files).map(([name, { target, mode }]) => `${name} ${mode.toString(8)} ${target}`).join('\n') + '\n', { mode: 0o600 });
    for (const warning of config.warnings) console.error(`Attention : ${warning}`);
    return;
  }
  throw new Error(`Action inconnue : ${action}`);
}

if (require.main === module) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { PATHS, PORTS, parseEnv, validate, summary, serviceEnv, render, setValue, checkDomain, checkDedicatedHosts };

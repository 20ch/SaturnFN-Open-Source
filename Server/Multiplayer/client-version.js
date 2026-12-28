'use strict';
// Players must run the latest launcher and SaturnFN files: the newest versions are the live release manifest's
// (/srv/saturnfn/releases/manifest.json, what publish-release.mjs writes), so publishing a release is all it takes.
// The launcher names its version in X-SaturnFN-Launcher and, when it asks for Fortnite's login, its files in X-SaturnFN-Engine.
const fs = require('node:fs');

const DEFAULT_MANIFEST = '/srv/saturnfn/releases/manifest.json';
// The last launcher that sent no version: a request without the header is that launcher, so it stays welcome until the next one ships.
const LEGACY_LAUNCHER_VERSION = '1.3.0-arena.45';
// How long a manifest read is trusted before the file is looked at again.
const RECHECK_MS = 5000;

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
// Engine archives are named by their build time and commit: 2026.12.13.140322-2aae28b.
const ENGINE = /^\d{4}\.\d{2}\.\d{2}\.\d{6}-[0-9a-f]{7,40}$/;

/** SemVer precedence, as the launcher's updater compares (Launcher/src/main/launcher-update.ts newerLauncherVersion): -1, 0 or 1. */
function compareLauncherVersions(a, b) {
  const left = SEMVER.exec(a), right = SEMVER.exec(b);
  if (!left || !right) throw new Error('version invalide');
  for (let i = 1; i <= 3; i++) { const delta = BigInt(left[i]) - BigInt(right[i]); if (delta) return delta > 0n ? 1 : -1; }
  if (!left[4] || !right[4]) return !left[4] === !right[4] ? 0 : left[4] ? -1 : 1;
  const x = left[4].split('.'), y = right[4].split('.');
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined || y[i] === undefined) return x[i] === undefined ? -1 : 1;
    if (x[i] === y[i]) continue;
    const numericX = /^\d+$/.test(x[i]), numericY = /^\d+$/.test(y[i]);
    if (numericX && numericY) return BigInt(x[i]) > BigInt(y[i]) ? 1 : -1;
    if (numericX !== numericY) return numericX ? -1 : 1;
    return x[i] > y[i] ? 1 : -1;
  }
  return 0;
}
/** Engine versions start with their build time; the launcher installs the newest by that order too (engine.ts isNewerVersion). */
const engineBuildTime = version => version.split('-')[0];

const LAUNCHER_MESSAGE = version => `Une mise à jour de SaturnFN est obligatoire (${version}). Clique sur « Redémarrer et installer » `
  + 'dans le launcher, ou retélécharge-le sur saturnfn.invalid.';
const ENGINE_MESSAGE = 'Les fichiers du jeu SaturnFN ne sont pas à jour. Relance le launcher pour installer la mise à jour, puis réessaie.';
// Launchers from this one translate the French sentences above themselves (Launcher/src/shared/i18n.ts). Older ones show the
// server's text as it is, so they get both languages.
const TRANSLATING_LAUNCHER = '1.3.0-arena.47';
const ENGLISH = {
  [ENGINE_MESSAGE]: 'Your SaturnFN game files are out of date. Restart the launcher to install the update, then try again.',
};
const englishLauncherMessage = version => `A SaturnFN update is required (${version}). Click “Restart and install” in the launcher, `
  + 'or download it again from saturnfn.invalid.';

/** `check(req, { engine })` is null when the request's launcher (and, with `engine`, its files) are current, otherwise
 *  { code, message } to refuse it with. Without a readable manifest nothing is refused. */
function createVersionGate({ manifestPath = DEFAULT_MANIFEST, clock = Date.now, log = console.log } = {}) {
  let cached = { at: -Infinity, stamp: null, latest: null };
  const latest = () => {
    const time = clock();
    if (time - cached.at < RECHECK_MS) return cached.latest;
    cached.at = time;
    let stat;
    try { stat = fs.statSync(manifestPath); } catch { cached.stamp = null; cached.latest = null; return null; }
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    if (stamp === cached.stamp) return cached.latest;
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const launcher = typeof manifest?.launcher?.version === 'string' && SEMVER.test(manifest.launcher.version) ? manifest.launcher.version : null;
      const engine = typeof manifest?.engine?.version === 'string' && ENGINE.test(manifest.engine.version) ? manifest.engine.version : null;
      const before = cached.latest;
      cached = { at: time, stamp, latest: { launcher, engine } };
      if (before?.launcher !== launcher || before?.engine !== engine)
        log(`Versions exigées : launcher ${launcher ?? 'toutes'}, fichiers ${engine ?? 'tous'}.`);
    } catch { /* being rewritten: the last good read stays until the next look */ }
    return cached.latest;
  };
  return {
    check(req, { engine: checkEngine = false } = {}) {
      const required = latest();
      if (!required) return null;
      const header = req.headers['x-saturnfn-launcher'];
      const launcher = typeof header === 'string' && SEMVER.test(header) ? header : header === undefined ? LEGACY_LAUNCHER_VERSION : null;
      const bilingual = !launcher || compareLauncherVersions(launcher, TRANSLATING_LAUNCHER) < 0;
      const say = (french, english) => bilingual ? `${french} / ${english}` : french;
      if (required.launcher && (!launcher || compareLauncherVersions(launcher, required.launcher) < 0))
        return { code: 'outdated_launcher', message: say(LAUNCHER_MESSAGE(required.launcher), englishLauncherMessage(required.launcher)) };
      // A launcher running the repository's own files (developers) names none.
      const files = req.headers['x-saturnfn-engine'];
      if (checkEngine && required.engine && files !== undefined
          && (typeof files !== 'string' || !ENGINE.test(files) || engineBuildTime(files) < engineBuildTime(required.engine)))
        return { code: 'outdated_engine', message: say(ENGINE_MESSAGE, ENGLISH[ENGINE_MESSAGE]) };
      return null;
    },
  };
}

module.exports = { createVersionGate, compareLauncherVersions, LEGACY_LAUNCHER_VERSION, DEFAULT_MANIFEST, LAUNCHER_MESSAGE, ENGINE_MESSAGE, TRANSLATING_LAUNCHER };

// Builds the SaturnFN engine zip: minimal launch/native adapters and prebuilt binaries. Lobby, catalog extraction and pak keys stay off the release.
// Output: dist-engine/engine-<version>.zip (to host and list in the manifest) and resources/engine.zip (bundled in the app).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { formatEngineVersion } from './engine-version.mjs';
import { stageEngineFiles, verifyEnginePayload } from './engine-files.mjs';
import { PROTECTION_SCHEMA } from './engine-layout.mjs';
import { protectDirectory } from './protect-code.mjs';

const launcher = resolve(import.meta.dirname, '..'), repo = resolve(launcher, '..');
const staging = join(launcher, 'build/engine-staging');

// `player`: the host without LateGame Arena or dedicated hosting (Makefile.mac), staged as Binaries/Mac/FortExternalServer.
execFileSync('/usr/bin/make', ['-f', 'Makefile.mac', '-j4', 'player', 'Binaries/Mac/LocalServiceRedirect.dylib'], { cwd: repo, stdio: 'inherit' });
stageEngineFiles(repo, staging);
const scripts = protectDirectory(staging);
// Strip and re-sign only the release copies; keep the repo's binaries useful for debugging (a crash in the release decodes
// against Binaries/MacPlayer/FortExternalServer of the same commit). The host is an executable: a full strip leaves none of
// its C++ names. The dylib keeps the exported symbols the game loads it by.
for (const name of ['FortExternalServer', 'LocalServiceRedirect.dylib']) {
  const target = join(staging, 'Binaries/Mac', name);
  const source = join(repo, 'Binaries', name === 'FortExternalServer' ? 'MacPlayer' : 'Mac', name);
  execFileSync('/bin/bash', [join(launcher, 'scripts/archive-native.sh'), source], { stdio: 'inherit' });
  execFileSync('/usr/bin/strip', name === 'FortExternalServer' ? [target] : ['-S', '-x', target], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-',
    ...(name === 'FortExternalServer' ? ['--entitlements', join(repo, 'Tools/mac-server.entitlements.plist')] : []), target], { stdio: 'inherit' });
  if (name === 'LocalServiceRedirect.dylib')
    execFileSync('/bin/bash', [join(launcher, 'scripts/check-native.sh'), target], { stdio: 'inherit' });
}
const commit = execFileSync('/usr/bin/git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
const version = formatEngineVersion(new Date(), commit);
writeFileSync(join(staging, 'engine.json'), JSON.stringify({ version, commit, runtime: { serverPreparedMatches: 1 },
  protection: { schema: PROTECTION_SCHEMA, javascript: 'obfuscated', nativeDebug: 'stripped' } }, null, 2));
verifyEnginePayload(staging);
console.log(`Moteur protégé : ${scripts} scripts, sources natives exclues, informations de debug retirées.`);

const output = join(launcher, 'dist-engine', `engine-${version}.zip`);
mkdirSync(dirname(output), { recursive: true });
rmSync(output, { force: true });
execFileSync('/usr/bin/zip', ['-qry', '-X', output, '.'], { cwd: staging, stdio: 'inherit' });
mkdirSync(join(launcher, 'resources'), { recursive: true });
copyFileSync(output, join(launcher, 'resources/engine.zip'));

const hash = createHash('sha256');
for await (const chunk of createReadStream(output)) hash.update(chunk);
console.log(`Moteur ${version}`);
console.log(`  fichier : ${output}`);
console.log(`  taille  : ${statSync(output).size} octets`);
console.log(`  sha256  : ${hash.digest('hex')}`);

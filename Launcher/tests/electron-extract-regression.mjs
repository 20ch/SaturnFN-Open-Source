// Run with a compatible Node runtime: node tests/electron-extract-regression.mjs
// Add --launcher-zip <zip> --launcher-version <version> to validate a full update,
// and --installed-app <app> --installed-version <version> for its current target.
// This deliberately starts Electron's real main process, without RUN_AS_NODE or
// process.noAsar, since plain Node tests cannot reproduce its filesystem patch.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'rolldown';

const require = createRequire(import.meta.url);
const { createPackage } = require('@electron/asar');
const electron = require('electron');
const launcher = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspace = mkdtempSync(join(tmpdir(), 'saturn-electron-extract-'));
const run = promisify(execFile);
const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i], value = process.argv[i + 1];
  assert.ok(['--launcher-zip', '--launcher-version', '--installed-app', '--installed-version'].includes(key) && value,
    'Expected --launcher-zip <zip> --launcher-version <version> and/or --installed-app <app> --installed-version <version>');
  args.set(key, value);
}
assert.equal(args.has('--launcher-zip'), args.has('--launcher-version'), 'Launcher ZIP and version must be specified together');
assert.equal(args.has('--installed-app'), args.has('--installed-version'), 'Installed app and version must be specified together');

try {
  const asarSource = join(workspace, 'asar-source');
  mkdirSync(asarSource);
  writeFileSync(join(asarSource, 'payload.txt'), 'real Electron ASAR regression');
  const sourceAsar = join(workspace, 'source.asar');
  await createPackage(asarSource, sourceAsar);
  const harness = join(workspace, 'regression.ts');
  writeFileSync(harness, `
import assert from 'node:assert/strict';
import patchedFs from 'node:fs';
import diskFs from 'original-fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { app } from 'electron';
import { extractZip } from ${JSON.stringify(join(launcher, 'src/main/extract.ts'))};
import { validateLauncherBundle } from ${JSON.stringify(join(launcher, 'src/main/launcher-update.ts'))};
import { makeZip } from ${JSON.stringify(join(launcher, 'tests/helpers/zip.ts'))};

app.whenReady().then(async () => {
  assert.equal(process.type, 'browser', 'must execute in Electron main, not RUN_AS_NODE');
  assert.ok(process.versions.electron);
  assert.notEqual(process.noAsar, true, 'ASAR virtualization must stay enabled');
  const workspace = ${JSON.stringify(workspace)};
  const sourceAsar = ${JSON.stringify(sourceAsar)};
  // Prove that the runtime which caused the original failure is active.
  assert.equal(patchedFs.lstatSync(sourceAsar).isDirectory(), true);
  assert.equal(diskFs.lstatSync(sourceAsar).isFile(), true);
  const contents = diskFs.readFileSync(sourceAsar);
  const zipPath = join(workspace, 'launcher.zip');
  diskFs.writeFileSync(zipPath, makeZip([
    { name: 'SaturnFN.app/Contents/Resources/app.asar', data: contents },
    { name: 'SaturnFN.app/Contents/MacOS/SaturnFN', data: Buffer.from('#!/bin/sh\\n'), mode: 0o100755 },
    { name: 'SaturnFN.app/Contents/Frameworks/A/file', data: Buffer.from('framework') },
    { name: 'SaturnFN.app/Contents/Frameworks/Current', data: Buffer.from('A'), mode: 0o120777 },
  ]));
  const dest = join(workspace, 'staged');
  const result = await extractZip({ zipPath, destDir: dest, layout: 'flat' });
  assert.equal(result.root, dest);
  const extractedAsar = join(dest, 'SaturnFN.app/Contents/Resources/app.asar');
  assert.deepEqual(diskFs.readFileSync(extractedAsar), contents);
  assert.equal(diskFs.lstatSync(extractedAsar).isFile(), true);
  assert.equal(diskFs.lstatSync(extractedAsar).mode & 0o777, 0o644);
  assert.equal(diskFs.lstatSync(join(dest, 'SaturnFN.app/Contents/MacOS/SaturnFN')).mode & 0o777, 0o755);
  assert.equal(diskFs.readlinkSync(join(dest, 'SaturnFN.app/Contents/Frameworks/Current')), 'A');
  assert.equal(patchedFs.readFileSync(join(extractedAsar, 'payload.txt'), 'utf8'), 'real Electron ASAR regression');
  assert.notEqual(process.noAsar, true, 'extracting must not disable ASAR globally');

  const interrupted = join(workspace, 'interrupted');
  const abort = new AbortController();
  await assert.rejects(extractZip({ zipPath, destDir: interrupted, layout: 'flat', signal: abort.signal,
    onProgress: () => abort.abort() }), error => error.code === 'aborted');
  assert.equal(diskFs.existsSync(interrupted), false);
  // Retry must remove an incomplete extraction containing an app.asar file.
  const retry = await extractZip({ zipPath, destDir: interrupted, layout: 'flat' });
  assert.equal(retry.root, interrupted);
  assert.deepEqual(diskFs.readFileSync(join(interrupted, 'SaturnFN.app/Contents/Resources/app.asar')), contents);
  assert.equal(diskFs.existsSync(interrupted + '.extracting'), false);
  assert.notEqual(process.noAsar, true);
  console.log('Electron ' + process.versions.electron + ': ASAR extraction, permissions, symlinks and retry verified.');

  const installedApp = ${JSON.stringify(args.has('--installed-app') ? resolve(args.get('--installed-app')) : null)};
  if (installedApp) {
    await validateLauncherBundle(installedApp, ${JSON.stringify(args.get('--installed-version') ?? null)}, 'fn.saturn.launcher');
    const installedRequire = createRequire(join(installedApp, 'Contents/Resources/app.asar/package.json'));
    assert.equal(typeof installedRequire('yauzl').open, 'function', 'Installed archive reader and its runtime dependencies must load');
    console.log('Installed launcher identity, resources, architectures and signature verified without changing it.');
  }
  const releaseZip = ${JSON.stringify(args.has('--launcher-zip') ? resolve(args.get('--launcher-zip')) : null)};
  if (releaseZip) {
    const staged = join(workspace, 'real-launcher');
    await extractZip({ zipPath: releaseZip, destDir: staged, layout: 'flat' });
    await validateLauncherBundle(join(staged, 'SaturnFN.app'), ${JSON.stringify(args.get('--launcher-version') ?? null)}, 'fn.saturn.launcher');
    const packagedRequire = createRequire(join(staged, 'SaturnFN.app/Contents/Resources/app.asar/package.json'));
    assert.equal(typeof packagedRequire('yauzl').open, 'function', 'Packaged archive reader and its runtime dependencies must load');
    console.log('Full release ZIP extracted and staged launcher identity, resources, architectures and signature verified.');
  }
  app.exit(0);
}).catch(error => { console.error(error.stack || error); app.exit(1); });
`);
  const output = join(workspace, 'regression.cjs');
  await build({
    input: harness,
    platform: 'node',
    resolve: { alias: { '@shared': join(launcher, 'src/shared') } },
    external: ['electron', 'original-fs'],
    output: { file: output, format: 'cjs' },
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const { stdout, stderr } = await run(electron, [
    '--user-data-dir=' + join(workspace, 'electron-data'), output,
  ], { env, timeout: 120_000, maxBuffer: 1024 * 1024 });
  assert.match(stdout, /ASAR extraction, permissions, symlinks and retry verified/);
  process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
} finally {
  rmSync(workspace, { recursive: true, force: true });
}

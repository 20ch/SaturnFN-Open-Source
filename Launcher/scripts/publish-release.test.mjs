import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPackage } from '@electron/asar';
import { ENGINE_FILES, PROTECTED_HEADER } from './engine-layout.mjs';
import { buildPlan, parseArgs, remotePublishScript, shellQuote, validateManifest } from './publish-release.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const engine = { version: '2026.10.18.123456-abcdef0', url: 'https://example.com/engine.zip', sha256: 'a'.repeat(64), size: 1234 };
const build = { version: '13.40-CL-14190742-Mac', url: 'https://example.com/build.zip', sha256: 'b'.repeat(64), size: 51971424291 };
const launcher = { version: '1.0.1', url: 'https://example.com/SaturnFN.zip', sha256: 'c'.repeat(64), size: 123456 };
const defaults = () => ({ 'base-url': 'https://example.com/releases', 'remote-dir': '/srv/saturnfn/releases' });
const scriptDir = dirname(fileURLToPath(import.meta.url));

function fixture() {
  const temp = mkdtempSync(join(tmpdir(), 'saturnfn-publisher-test-'));
  const root = join(temp, 'payload');
  mkdirSync(root);
  for (const entry of ENGINE_FILES) {
    mkdirSync(dirname(join(root, entry)), { recursive: true });
    writeFileSync(join(root, entry), entry.endsWith('.js') ? `${PROTECTED_HEADER}\nconsole.log('fixture');` : 'fixture');
  }
  writeFileSync(join(root, 'engine.json'), JSON.stringify({ version: engine.version }));
  const zip = join(temp, 'engine.zip');
  const pack = () => { rmSync(zip, { force: true }); execFileSync('/usr/bin/zip', ['-qry', zip, '.'], { cwd: root }); };
  pack();
  return { temp, root, zip, pack, cleanup: () => rmSync(temp, { recursive: true, force: true }) };
}

async function launcherFixture(beta = false) {
  const name = beta ? 'SaturnFN Beta' : 'SaturnFN';
  const f = fixture(), source = join(f.temp, 'app-source'), payload = join(f.temp, 'launcher');
  const resources = join(payload, `${name}.app/Contents/Resources`), executable = join(payload, `${name}.app/Contents/MacOS/${name}`);
  mkdirSync(resources, { recursive: true }); mkdirSync(dirname(executable), { recursive: true });
  // Minimal Mach-O headers exercise the publisher's universal-architecture check.
  const slices = [0x01000007, 0x0100000c].map((cpu, index) => {
    const bytes = Buffer.alloc(32), file = join(f.temp, `slice-${index}`);
    bytes.writeUInt32LE(0xfeedfacf, 0); bytes.writeUInt32LE(cpu, 4); bytes.writeUInt32LE(index === 0 ? 3 : 0, 8); bytes.writeUInt32LE(2, 12);
    writeFileSync(file, bytes); return file;
  });
  execFileSync('/usr/bin/lipo', ['-create', ...slices, '-output', executable]);
  writeFileSync(join(payload, `${name}.app/Contents/Info.plist`), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>fn.saturn.launcher${beta ? '.beta' : ''}</string>
    <key>CFBundleShortVersionString</key><string>${launcher.version}</string></dict></plist>`);
  const files = {
    'package.json': JSON.stringify({ main: 'out/main/index.js' }),
    'out/main/index.js': `${PROTECTED_HEADER}\nconsole.log('main');`,
    'out/preload/index.js': `${PROTECTED_HEADER}\nconsole.log('preload');`,
    'out/renderer/index.html': '<html><script src="assets/index.js"></script></html>',
    'out/renderer/assets/index.js': `${PROTECTED_HEADER}\nconsole.log('renderer');`,
    'node_modules/public-dependency/index.js': 'module.exports = "public third-party code";',
  };
  const packAsar = async (changes = {}) => {
    rmSync(source, { recursive: true, force: true });
    for (const [entry, contents] of Object.entries({ ...files, ...changes })) {
      mkdirSync(dirname(join(source, entry)), { recursive: true }); writeFileSync(join(source, entry), contents);
    }
    await createPackage(source, join(resources, 'app.asar'));
  };
  const launcherZip = join(f.temp, 'launcher.zip');
  const packLauncher = () => {
    writeFileSync(join(resources, 'engine.zip'), readFileSync(f.zip));
    rmSync(launcherZip, { force: true }); execFileSync('/usr/bin/zip', ['-qr', launcherZip, '.'], { cwd: payload });
  };
  await packAsar(); packLauncher();
  return { ...f, source, resources, launcherZip, packAsar, packLauncher };
}

function remoteFixture() {
  const temp = mkdtempSync(join(tmpdir(), 'saturnfn-publisher-remote-test-'));
  const upload = `/tmp/saturnfn-release.${randomUUID().replaceAll('-', '')}`;
  mkdirSync(upload);
  const root = join(temp, 'releases'), bin = join(temp, 'bin'), moves = join(temp, 'moves');
  mkdirSync(root); mkdirSync(bin);
  // GNU tools are present on the VPS. Adapt only those three interfaces when tests run on macOS.
  if (process.platform === 'darwin') {
    writeFileSync(join(bin, 'stat'), '#!/bin/sh\nexec /usr/bin/stat -f %z "$3"\n', { mode: 0o755 });
    writeFileSync(join(bin, 'sha256sum'), '#!/bin/sh\nexec /usr/bin/shasum -a 256 "$@"\n', { mode: 0o755 });
    writeFileSync(join(bin, 'flock'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  writeFileSync(join(bin, 'mv'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${shellQuote(moves)}\nexec /bin/mv "$@"\n`, { mode: 0o755 });
  const bytes = 'complete engine archive';
  const artifact = { name: `engine-${engine.version}-${digest(bytes).slice(0, 16)}.zip`, size: Buffer.byteLength(bytes), sha256: digest(bytes) };
  const contents = JSON.stringify({ schema: 1, engine }) + '\n';
  const plan = { remoteDir: root, contents, artifacts: [artifact], manifestHash: digest(contents), expectedManifest: null };
  const stageUpload = () => {
    mkdirSync(upload, { recursive: true });
    writeFileSync(join(upload, artifact.name), bytes);
    writeFileSync(join(upload, 'manifest.json'), contents);
  };
  stageUpload();
  return { root, upload, artifact, plan, contents, moves, stageUpload,
    run: () => execFileSync('/bin/bash', ['-s'], { input: remotePublishScript(plan, upload, randomUUID()), env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8', stdio: 'pipe' }),
    cleanup: () => { rmSync(temp, { recursive: true, force: true }); rmSync(upload, { recursive: true, force: true }); } };
}

test('schema accepts engine-only initialization and optional build/launcher', () => {
  assert.deepEqual(validateManifest({ schema: 1, engine }), { schema: 1, engine });
  assert.doesNotThrow(() => validateManifest({ schema: 1, engine, build, launcher }));
  assert.throws(() => validateManifest({ schema: 1 }), /engine/);
  assert.throws(() => validateManifest({ schema: 1, engine, launcher: { ...launcher, size: undefined } }), /size/);
  assert.throws(() => validateManifest({ schema: 1, engine, launcher: { ...launcher, dmgUrl: 'http://example.com/a.dmg' } }), /HTTPS/);
});

test('CLI rejects shell injection, ambiguous options and incomplete build metadata', () => {
  const base = ['--base-url', 'https://example.com/releases', '--engine', 'file.zip', '--dry-run'];
  assert.equal(parseArgs(base)['base-url'], 'https://example.com/releases');
  for (const extra of [['--target', '-oProxyCommand=bad'], ['--target', 'user@host;bad'], ['--remote-dir', '/srv/../etc'],
    ['--port', '0'], ['--unknown'], ['--engine', 'again.zip'], ['--dmg', 'file.dmg'], ['--build-url', 'https://example.com/game.zip']])
    assert.throws(() => parseArgs([...base, ...extra]));
  assert.throws(() => parseArgs(['--base-url', 'http://example.com', '--engine', 'file.zip', '--dry-run']), /HTTPS/);
  assert.throws(() => parseArgs(['--base-url', 'https://user:password@example.com', '--engine', 'file.zip', '--dry-run']), /HTTPS/);
});

test('engine publication hashes bytes, infers version, and preserves existing build and launcher', async () => {
  const f = fixture();
  try {
    const plan = await buildPlan({ ...defaults(), engine: f.zip }, { schema: 1, engine, build, launcher });
    assert.deepEqual(plan.manifest.build, build);
    assert.deepEqual(plan.manifest.launcher, launcher);
    assert.equal(plan.manifest.engine.version, engine.version);
    assert.equal(plan.manifest.engine.sha256, digest(readFileSync(f.zip)));
    assert.equal(plan.manifest.engine.size, readFileSync(f.zip).length);
    assert.match(plan.manifest.engine.url, /\/engine-2026\.10\.18\.123456-abcdef0-[a-f0-9]{16}\.zip$/);
    assert.equal(plan.artifacts.length, 1);
    assert.equal(plan.manifestHash, digest(plan.contents));
  } finally { f.cleanup(); }
});

test('a SaturnFN cosmetic pak is published under its hash and listed for the launcher, other entries kept', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'saturnfn-cosmetic-test-'));
  try {
    const pak = join(temp, 'z_SaturnPickaxes_P.pak'), data = Buffer.from('axe pak');
    writeFileSync(pak, data);
    const plan = await buildPlan({ ...defaults(), cosmetic: pak }, { schema: 1, engine, launcher });
    assert.deepEqual(plan.manifest.engine, engine);
    assert.deepEqual(plan.manifest.launcher, launcher);
    assert.deepEqual(plan.manifest.cosmetics, [{ name: 'z_SaturnPickaxes_P.pak', size: data.length, sha256: digest(data),
      url: `https://example.com/releases/z_SaturnPickaxes_P-${digest(data).slice(0, 16)}.pak` }]);
    assert.deepEqual(plan.artifacts.map(artifact => artifact.name), [`z_SaturnPickaxes_P-${digest(data).slice(0, 16)}.pak`]);
    const other = join(temp, 'pakchunk0-Mac.pak'); writeFileSync(other, data);
    await assert.rejects(buildPlan({ ...defaults(), cosmetic: other }, { schema: 1, engine }), /pak SaturnFN/);
    // A release: the clear startup pak and the encrypted content pak, listed together.
    const content = join(temp, 'z_SaturnCosmeticsData_P.pak'), encrypted = Buffer.from('encrypted content'); writeFileSync(content, encrypted);
    const release = await buildPlan({ ...defaults(), cosmetic: `${pak},${content}` }, { schema: 1, engine });
    assert.deepEqual(release.manifest.cosmetics.map(entry => [entry.name, entry.size, entry.sha256]),
      [['z_SaturnPickaxes_P.pak', data.length, digest(data)], ['z_SaturnCosmeticsData_P.pak', encrypted.length, digest(encrypted)]]);
    await assert.rejects(buildPlan({ ...defaults(), cosmetic: `${pak},${pak}` }, { schema: 1, engine }), /deux fois/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('going past 8 cosmetic paks needs a flag: launchers up to 1.3.0-arena.36 refuse that manifest and cannot update', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'saturnfn-cosmetic-limit-'));
  try {
    const paks = Array.from({ length: 9 }, (_, i) => { const file = join(temp, `z_SaturnPak${i}_P.pak`); writeFileSync(file, `pak ${i}`); return file; });
    assert.equal((await buildPlan({ ...defaults(), cosmetic: paks.slice(0, 8).join(',') }, { schema: 1, engine })).manifest.cosmetics.length, 8);
    await assert.rejects(buildPlan({ ...defaults(), cosmetic: paks.join(',') }, { schema: 1, engine }), /arena\.36/);
    const nine = await buildPlan({ ...defaults(), cosmetic: paks.join(','), 'ignore-old-launchers': true }, { schema: 1, engine });
    assert.equal(nine.manifest.cosmetics.length, 9);
    // Past 8, those launchers cannot read the manifest anyway: later releases need no flag.
    assert.equal((await buildPlan(defaults(), nine.manifest)).manifest.cosmetics.length, 9);
    assert.equal(parseArgs(['--dry-run', '--base-url', 'https://example.com/releases', '--engine', 'e.zip', '--ignore-old-launchers'])['ignore-old-launchers'], true);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('a manifest lists at most 64 cosmetic paks', () => {
  const paks = Array.from({ length: 65 }, (_, i) => ({ name: `z_SaturnPak${i}_P.pak`, url: `https://example.com/${i}.pak`, size: 1, sha256: 'd'.repeat(64) }));
  assert.equal(validateManifest({ schema: 1, engine, cosmetics: paks.slice(0, 64) }).cosmetics.length, 64);
  assert.throws(() => validateManifest({ schema: 1, engine, cosmetics: paks }), /cosmetics/);
});

test('publication refuses unprotected engine files and unexpected payload', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.root, 'Tools/Lobby/launch.js'), 'raw source'); f.pack();
    await assert.rejects(buildPlan({ ...defaults(), engine: f.zip }), /non protégé/);
    writeFileSync(join(f.root, 'Tools/Lobby/launch.js'), PROTECTED_HEADER);
    writeFileSync(join(f.root, 'secret.txt'), 'must not ship'); f.pack();
    await assert.rejects(buildPlan({ ...defaults(), engine: f.zip }), /inattendu/);
  } finally { f.cleanup(); }
});

test('publication refuses source maps embedded after a protected engine marker', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.root, 'Tools/Lobby/launch.js'), `${PROTECTED_HEADER}\n//# sourceMappingURL=data:application/json;base64,e30=`); f.pack();
    await assert.rejects(buildPlan({ ...defaults(), engine: f.zip }), /non protégé/);
  } finally { f.cleanup(); }
});

test('launcher publication verifies genuine ASAR code and its bundled engine', { skip: process.platform !== 'darwin' }, async () => {
  const f = await launcherFixture();
  try {
    const plan = await buildPlan({ ...defaults(), launcher: f.launcherZip }, { schema: 1, engine });
    assert.equal(plan.manifest.launcher.version, launcher.version);
    assert.equal(plan.manifest.launcher.sha256, digest(readFileSync(f.launcherZip)));
    writeFileSync(join(f.root, 'Tools/Match/host.js'), 'private raw game script'); f.pack(); f.packLauncher();
    await assert.rejects(buildPlan({ ...defaults(), launcher: f.launcherZip }, { schema: 1, engine }), /Moteur non protégé/);
  } finally { f.cleanup(); }
});

test('launcher publication refuses raw code, inline maps and private sources inside the final ASAR', { skip: process.platform !== 'darwin' }, async () => {
  const f = await launcherFixture();
  try {
    for (const [entry, contents] of [
      ['out/main/index.js', 'const proprietaryCode = "readable";'],
      ['out/renderer/assets/index.js', `${PROTECTED_HEADER}\n//# sourceMappingURL=data:application/json;base64,e30=`],
      ['out/renderer/assets/index.js.map', '{"sourcesContent":["private source"]}'],
      ['out/main/source.ts', 'export const privateSource = 42;'],
      ['node_modules/example/index.js.map', '{"sourcesContent":["private source"]}'],
    ]) {
      await f.packAsar({ [entry]: contents }); f.packLauncher();
      await assert.rejects(buildPlan({ ...defaults(), launcher: f.launcherZip }, { schema: 1, engine }), /non protégé|Source de développement|Source map/);
    }
  } finally { f.cleanup(); }
});

test('launcher publication refuses malformed ASAR bounds and first-party code outside ASAR', { skip: process.platform !== 'darwin' }, async () => {
  const f = await launcherFixture();
  try {
    const malformed = readFileSync(join(f.resources, 'app.asar'));
    malformed.writeUInt32LE(0xffffffff, 4);
    writeFileSync(join(f.resources, 'app.asar'), malformed); f.packLauncher();
    await assert.rejects(buildPlan({ ...defaults(), launcher: f.launcherZip }, { schema: 1, engine }), /app.asar invalide/);
    await f.packAsar();
    const raw = join(f.resources, 'app.asar.unpacked/out/main/index.js');
    mkdirSync(dirname(raw), { recursive: true }); writeFileSync(raw, 'private raw script'); f.packLauncher();
    await assert.rejects(buildPlan({ ...defaults(), launcher: f.launcherZip }, { schema: 1, engine }), /hors app.asar/);
  } finally { f.cleanup(); }
});

test('publication refuses private pak tools, keys and local match preparation in an otherwise protected engine', async () => {
  for (const entry of ['Tools/Lobby/pak.js', 'Tools/Lobby/cosmetic-variants.js', 'Tools/Match/arguments.js',
    'Saved/Lobby/keys.json', 'Saved/Lobby/cosmetics.json', 'Saved/Lobby/cosmetic-metadata.json']) {
    const f = fixture();
    try {
      mkdirSync(dirname(join(f.root, entry)), { recursive: true });
      writeFileSync(join(f.root, entry), entry.endsWith('.js') ? PROTECTED_HEADER : '{}'); f.pack();
      await assert.rejects(buildPlan({ ...defaults(), engine: f.zip }), /inattendu/);
    } finally { f.cleanup(); }
  }
});

test('dry run produces an engine-only manifest without contacting SSH', () => {
  const f = fixture();
  try {
    const base = join(f.temp, 'base.json'), output = join(f.temp, 'manifest.json');
    writeFileSync(base, '{"schema":1}');
    const result = execFileSync(process.execPath, [resolve(scriptDir, 'publish-release.mjs'), '--engine', f.zip, '--base-url', 'https://example.com/releases',
      '--manifest', base, '--output', output, '--dry-run'], { encoding: 'utf8' });
    assert.match(result, /aucune écriture distante/);
    const manifest = JSON.parse(readFileSync(output, 'utf8'));
    assert.equal(manifest.engine.version, engine.version);
    assert.equal(manifest.build, undefined);
    assert.equal(manifest.launcher, undefined);
  } finally { f.cleanup(); }
});

test('remote commit exposes complete artifacts before manifest and cleans staging', () => {
  const f = remoteFixture();
  try {
    assert.match(f.run(), /atomiquement/);
    assert.equal(readFileSync(join(f.root, 'manifest.json'), 'utf8'), f.contents);
    assert.equal(readFileSync(join(f.root, f.artifact.name), 'utf8'), 'complete engine archive');
    const moves = readFileSync(f.moves, 'utf8').trim().split('\n');
    assert.equal(moves.length, 2);
    assert.match(moves[0], new RegExp(f.artifact.name.replaceAll('.', '\\.')));
    assert.match(moves[1], /manifest\.json/);
    assert.equal(existsSync(f.upload), false);
  } finally { f.cleanup(); }
});

test('corrupt upload fails before any existing manifest or artifact changes', () => {
  for (const corruption of ['corrupted transfer', 'x'.repeat('complete engine archive'.length)]) {
    const f = remoteFixture();
    try {
      const previous = 'previous manifest';
      writeFileSync(join(f.root, 'manifest.json'), previous);
      f.plan.expectedManifest = digest(previous);
      writeFileSync(join(f.upload, f.artifact.name), corruption);
      assert.throws(f.run, /Taille transférée incorrecte|SHA256 transféré incorrect/);
      assert.equal(readFileSync(join(f.root, 'manifest.json'), 'utf8'), previous);
      assert.equal(existsSync(join(f.root, f.artifact.name)), false);
      assert.equal(existsSync(f.moves), false);
    } finally { f.cleanup(); }
  }
});

test('concurrent manifest changes and immutable filename conflicts refuse publication', () => {
  const f = remoteFixture();
  try {
    writeFileSync(join(f.root, 'manifest.json'), 'new concurrent publication');
    f.plan.expectedManifest = digest('old base');
    assert.throws(f.run, /modifié/);
    assert.equal(readFileSync(join(f.root, 'manifest.json'), 'utf8'), 'new concurrent publication');
    f.stageUpload();
    f.plan.expectedManifest = digest('new concurrent publication');
    writeFileSync(join(f.root, f.artifact.name), 'different existing archive');
    assert.throws(f.run, /différente/);
    assert.equal(readFileSync(join(f.root, f.artifact.name), 'utf8'), 'different existing archive');
    assert.equal(existsSync(f.moves), false);
  } finally { f.cleanup(); }
});

test('first publication refuses to overwrite a manifest that appeared meanwhile', () => {
  const f = remoteFixture();
  try {
    writeFileSync(join(f.root, 'manifest.json'), 'new manifest');
    assert.throws(f.run, /apparu/);
    assert.equal(readFileSync(join(f.root, 'manifest.json'), 'utf8'), 'new manifest');
  } finally { f.cleanup(); }
});

for (const beta of [false, true]) {
  test(`final ZIP gate checks ${beta ? 'beta' : 'stable'} resources and nested payloads`, { skip: process.platform !== 'darwin' }, async () => {
    const { artifactBuildCompleted } = await import(beta ? '../../launcherbeta/scripts/check-archive.mjs' : './check-archive.mjs');
    const f = await launcherFixture(beta);
    const verify = () => artifactBuildCompleted({ file: f.launcherZip });
    try {
      verify();
      await f.packAsar({ 'node_modules/example/debug.zip': readFileSync(f.zip) });
      f.packLauncher();
      assert.throws(verify, /Archive imbriquée/);
      await f.packAsar();
      const unpacked = join(f.resources, 'app.asar.unpacked/node_modules/example');
      mkdirSync(unpacked, { recursive: true });
      writeFileSync(join(unpacked, 'debug.MAP'), '{}');
      f.packLauncher();
      assert.throws(verify, /Source map/);
    } finally { f.cleanup(); }
  });
}

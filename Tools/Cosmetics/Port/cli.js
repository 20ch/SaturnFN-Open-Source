#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const runtime = require('./lib/runtime'), { validateDescriptor } = require('./lib/schema');
function argumentsOf(argv) {
  const args = { positional: [] }, booleans = new Set(['install', 'register', 'update-launcher', 'prepare', 'no-download', 'no-setup', 'help']);
  const values = new Set(['source-build', 'target-build', 'source-keys', 'target-keys', 'work', 'mappings', 'tools', 'oodle-library', 'saved', 'output-pak']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]; if (!arg.startsWith('--')) { args.positional.push(arg); continue; }
    const key = arg.slice(2); if (booleans.has(key)) args[key] = true;
    else if (values.has(key) && argv[i + 1] && !argv[i + 1].startsWith('--')) args[key] = argv[++i];
    else throw Error('Unknown option or missing value: ' + arg);
  }
  return args;
}
function resolveConfig(descriptor, args) {
  const d = descriptor;
  const targetBuild = args['target-build'] || process.env.COSMETIC_TARGET_BUILD || d.target?.build || d.targetBuild || d.builds?.target?.path;
  const targetKeys = args['target-keys'] || process.env.COSMETIC_TARGET_KEYS || d.target?.keys || d.keys?.target;
  // Generated geometry uses only the target's bind pose and native packages.
  const generated = d.source?.generated === true;
  const sourceBuild = generated ? targetBuild : args['source-build'] || process.env.COSMETIC_SOURCE_BUILD || d.source?.build || d.sourceBuild || d.builds?.source?.path;
  if (!targetBuild || !sourceBuild) throw Error(generated ? 'Provide --target-build or COSMETIC_TARGET_BUILD' : 'Provide --source-build and --target-build (or COSMETIC_SOURCE_BUILD/COSMETIC_TARGET_BUILD)');
  return runtime.configure({ sourceBuild, targetBuild,
    sourceContainers: d.source?.containers,
    sourceOnDemand: d.source?.onDemand,
    sourceIoStoreOnly: d.source?.ioStoreOnly === true,
    sourceKeys: generated ? targetKeys : args['source-keys'] || process.env.COSMETIC_SOURCE_KEYS || d.source?.keys || d.keys?.source,
    targetKeys,
    mappings: args.mappings || process.env.COSMETIC_MAPPINGS || d.source?.mappings || d.mappings,
    workDir: args.work || d.workDir || path.join(runtime.root, 'Saved/Cosmetics', d.id),
    toolsDir: args.tools || process.env.COSMETIC_TOOLS,
    oodleLibrary: args['oodle-library'] || d.source?.oodleLibrary,
    savedDir: path.resolve(args.saved || d.backend?.savedDir || path.join(runtime.root, 'Saved/Lobby')),
  });
}
function cleanOutput(directory) {
  const marker = path.join(directory, '.cosmetic-port-output');
  if (fs.existsSync(directory) && fs.readdirSync(directory).length && !fs.existsSync(marker)) throw Error('Output directory is not owned by this tool; choose another --work: ' + directory);
  fs.mkdirSync(directory, { recursive: true });
  for (const entry of fs.readdirSync(directory)) if (entry !== '.cosmetic-port-output') fs.rmSync(path.join(directory, entry), { recursive: true, force: true });
  fs.writeFileSync(marker, 'Generated cosmetic port output\n');
}
async function main(argv = process.argv.slice(2)) {
  const args = argumentsOf(argv), [command, filename] = args.positional;
  if (args.help || !command) { console.log('Usage: node Tools/Cosmetics/Port/cli.js build|analyze <descriptor.json> --source-build <source> --target-build <13.40> --source-keys <keys.json> --target-keys <Saved/Lobby/keys.json> --mappings <mappings.usmap> [--install] [--register] [--prepare]\nCommands: build, analyze, setup, inspect <pak>, test. Analyze extracts source dependencies and reports blockers without producing or installing a pak. Build writes artifacts only unless a mutation flag is supplied.'); return; }
  if (command === 'test') {
    const files = fs.readdirSync(path.join(__dirname, 'tests')).filter(f => f.endsWith('.test.js')).map(f => path.join(__dirname, 'tests', f));
    const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }); if (result.status !== 0) throw Error('Port tool tests failed'); return;
  }
  if (command === 'inspect') {
    if (!filename) throw Error('A pak path is required');
    const pak = require('./lib/pak').readPak(filename); console.log(JSON.stringify({ mount: pak.mount, files: [...pak.files].map(([name, entry]) => ({ name, bytes: entry.uncompressed, compressed: entry.compressed, method: entry.method })) }, null, 2)); return;
  }
  if (!['build', 'setup', 'analyze'].includes(command) || !filename) throw Error('Expected build/setup/analyze and descriptor path');
  const descriptor = validateDescriptor(JSON.parse(fs.readFileSync(path.resolve(filename), 'utf8'))), config = resolveConfig(descriptor, args);
  if (!args['no-setup']) await require('./setup').ensureTools(config, { download: !args['no-download'], audio: command !== 'analyze' && descriptor.audio !== false, acl: command !== 'analyze' && descriptor.animations !== false });
  if (command === 'setup') { console.log('Native helpers and pinned dependencies ready: ' + config.toolsDir); return; }
  if (descriptor.source?.generated !== true && (!config.mappings || !fs.existsSync(config.mappings))) throw Error('A source .usmap mapping file is required (--mappings)');
  if (command === 'analyze') {
    if (descriptor.source?.generated) throw Error('Generated outfits have no source archive to analyze');
    if (['install', 'register', 'prepare', 'update-launcher'].some(flag => args[flag])) throw Error('Outfit analysis does not install or register assets');
    const extract = require('./lib/extract');
    try {
      const result = require('./lib/outfit-analysis').analyzeOutfits({ descriptor, config, workDir: config.workDir,
        sourceDir: config.sourceDir, tools: extract });
      console.log(JSON.stringify({ reportFile: result.reportFile, extractedFiles: result.report.extractedFiles,
        extractedBytes: result.report.extractedBytes, skins: result.report.skins.map(({ id, blockers }) => ({ id, blockers })) }, null, 2));
      return result;
    } finally { extract.close(); }
  }
  if (descriptor.analysisOnly) throw Error('This outfit descriptor is analysis-only: native asset conversion is not yet supported');
  const generatedPrevious = [], previousReport = path.join(config.workDir, 'build-report.json');
  if (fs.existsSync(previousReport)) {
    const previous = JSON.parse(fs.readFileSync(previousReport));
    for (const pak of [previous, previous.encryptedPak].filter(Boolean)) if (previous.descriptor === path.resolve(filename) && pak.path && fs.existsSync(pak.path)) {
      const actual = require('./lib/launcher').fingerprint(fs.readFileSync(pak.path));
      if (actual.sha256 === pak.sha256 && actual.size === pak.size) generatedPrevious.push(actual);
    }
  }
  cleanOutput(config.outputDir);
  const extract = require('./lib/extract');
  try {
    const recipe = require(path.join(__dirname, descriptor.recipe + '.js'));
    if (typeof recipe.build !== 'function') throw Error('Recipe must export build(context)');
    const context = { descriptor, config, workDir: config.workDir, sourceDir: config.sourceDir, targetDir: config.targetDir, outputDir: config.outputDir,
      tools: { ...extract, Package13: require('./lib/package13').Package13, cloneAsset: require('./lib/clone').cloneAsset,
        textures: require('./lib/textures'), audio: require('./lib/audio'), mesh: require('./lib/mesh'),
        metadata: require('./lib/metadata'), animations: require('./lib/animations'), montages: require('./lib/montages'),
        skeletons: require('./lib/skeletons'), decodeAnimations: require('./lib/decode-animations').decodeAnimations },
      extractSource: extract.extractSource, extractTarget: extract.extractTarget };
    const result = await recipe.build(context) || {};
    require('./lib/locker').updateLockerDefinitions(config.outputDir, result.cosmeticManifest, result.inheritedLockerDefinitions);
    const packageValidation = require('./validate').validatePackages(config.outputDir, extract.targetCatalog(), descriptor.forbiddenPaths || [], { shipped: result.shippedFiles, availablePackages: result.availablePackages });
    const { listFiles } = require('./lib/pak'), releasePaks = require('./lib/release-paks');
    const layout = releasePaks.releaseLayout(descriptor, runtime.root);
    const files = listFiles(config.outputDir), forbidden = descriptor.forbiddenPaths || descriptor.policy?.forbiddenPaths || [];
    for (const file of files) for (const pattern of forbidden) if (new RegExp(pattern, 'i').test(path.relative(config.outputDir, file))) throw Error('Forbidden override in cosmetic pak: ' + file);
    if (!files.length) throw Error('Recipe produced no assets');
    // iCloud Drive keeps a "name 2.ext" copy of a file rewritten while it syncs: such a copy must never be packed.
    const conflicts = files.filter(file => / \d+\.[A-Za-z0-9]+$/.test(path.basename(file)));
    if (conflicts.length) throw Error(`${conflicts.length} sync conflict copies in ${config.outputDir} (e.g. ${path.relative(config.outputDir, conflicts[0])}): build with --work outside iCloud Drive`);
    // "pakCompression": "zlib" compresses every file (the client reads zlib blocks); by default only the registry is.
    // With "encryption", the content goes to a second pak whose key only the server's keychain hands out.
    const name = layout.name, paks = releasePaks.writeReleasePaks({ outputDir: config.outputDir, directory: config.workDir, layout, outputPak: args['output-pak'] && path.resolve(args['output-pak']) });
    const artifact = paks.clear, encryptedPak = paks.encrypted;
    const launcher = require('./lib/launcher'), manifestFile = path.join(runtime.root, 'Launcher/src/main/cosmetic-paks.ts');
    if (args.register) {
      if (!result.cosmeticManifest) throw Error('Recipe must return cosmeticManifest to register backend metadata');
      require('../../Lobby/cosmetic-ports').registerCosmeticPorts(config.savedDir, result.cosmeticManifest);
    }
    if (args.prepare) require('../../Lobby/prepare').prepare(config.targetBuild, { savedDir: config.savedDir, keysFile: args['target-keys'] || process.env.COSMETIC_TARGET_KEYS || descriptor.target?.keys || descriptor.keys?.target });
    if (args.install) {
      // An exact copy of the verified base layer is also safe to upgrade on the first local install.
      const previous = generatedPrevious.slice();
      if (descriptor.base?.pak && path.basename(descriptor.base.pak) === name) {
        const base = launcher.fingerprint(fs.readFileSync(path.resolve(runtime.root, descriptor.base.pak)));
        if (base.sha256 === descriptor.base.sha256) previous.push(base);
      }
      launcher.installPak(artifact.path, path.join(config.savedDir, 'Runtime/FortniteGame/Content/Paks', name), manifestFile, previous);
      if (encryptedPak) {
        launcher.installPak(encryptedPak.path, path.join(config.savedDir, 'Runtime/FortniteGame/Content/Paks', layout.encrypted.name), manifestFile, generatedPrevious);
        // The local lobby serves Saved/Lobby/keys.json as its keychain; the server's keychain gets the key on deploy.
        releasePaks.addToKeychain(path.join(config.savedDir, 'keys.json'), layout.encrypted.keyFile);
      }
    }
    // Since launcher 1.3.0-arena.18 the SaturnFN server hands the pak out for each game session.
    if (args['update-launcher']) throw Error('The launcher no longer bundles cosmetic paks: publish this one on the VPS with Launcher/scripts/publish-release.mjs --cosmetic ' + artifact.path);
    const report = { descriptor: path.resolve(filename), ...artifact, encryptedPak: encryptedPak && { path: encryptedPak.path, files: encryptedPak.files, size: encryptedPak.size, sha256: encryptedPak.sha256, keyGuid: encryptedPak.keyGuid }, packageValidation, installed: !!args.install, registered: !!args.register, launcherUpdated: !!args['update-launcher'], cosmeticManifest: result.cosmeticManifest, report: result.report };
    fs.writeFileSync(path.join(config.workDir, 'build-report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2)); return report;
  } finally { extract.close(); }
}
module.exports = { main, argumentsOf, resolveConfig, cleanOutput };
if (require.main === module) main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });

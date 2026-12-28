#!/usr/bin/env node
'use strict';
// Experimental extraction/compilation bridge. Direct3D programs are research
// inputs, never installed as if they were compatible Unreal Metal shaders.
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const { argumentsOf, resolveConfig } = require('./cli');
const { validateDescriptor } = require('./lib/schema');
const extract = require('./lib/extract'), { parsePackage } = require('./lib/zen');
const { CONTENT_ROOTS } = require('./lib/zen-imports');
const { pakReader, fileReader, materialEvidence, direct3DContainer } = require('./lib/shader-source');
const { container, readChunk, decodeOodleBlocks } = require('./lib/chunks');
const { readIoStoreShaderArchive, ioStoreShaderExtractor } = require('./lib/iostore-shader-archive');
const { readMaterialResources43, decodeUniformExpressions43, decodeShaderObjects } = require('./lib/material-resources');
const { planMaterialUniforms43 } = require('./lib/material-uniforms43');
const json = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
function materialSourceFile(objectPath) {
  const root = Object.keys(CONTENT_ROOTS).find(prefix => objectPath.startsWith(prefix));
  const relative = root && objectPath.slice(root.length);
  if (!relative || !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(relative)) throw Error('Unsafe material source path');
  return CONTENT_ROOTS[root] + relative + '.uasset';
}
function parseArgs(argv) {
  const options = {}, rest = [], names = new Set(['archive', 'archive-file', 'shader-map', 'bundle', 'source-sha256', 'output', 'bindings', 'plan', 'group-decoder', 'dxil-compiler']);
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    if (argv[i].startsWith('--') && names.has(key)) { if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw Error('Missing --' + key); options[key] = argv[++i]; }
    else rest.push(argv[i]);
  }
  return { ...argumentsOf(rest), ...options };
}
function metalCheck(filename) {
  const root = require('./lib/runtime').root, directory = path.join(root, 'Saved/Cosmetics/Tools'); fs.mkdirSync(directory, { recursive: true });
  const source = path.join(__dirname, 'native/metal-check.mm'), helper = path.join(directory, 'metal-check');
  if (!fs.existsSync(helper) || fs.statSync(source).mtimeMs > fs.statSync(helper).mtimeMs) {
    const result = spawnSync('/usr/bin/clang++', ['-std=c++17', '-fobjc-arc', source, '-framework', 'Foundation', '-framework', 'Metal', '-o', helper], { encoding: 'utf8' });
    if (result.status !== 0) throw Error(result.stderr || 'Cannot build the Metal runtime checker');
  }
  const result = spawnSync(helper, [path.resolve(filename)], { encoding: 'utf8' });
  if (!result.stdout) throw Error(result.stderr || 'Metal checker failed');
  const report = JSON.parse(result.stdout); if (result.status !== 0) report.compiled = false; return report;
}
function writeJob(directory, descriptor, evidence, ioStore = false) {
  const job = { schemaVersion: 1, experimental: true, sourceMaterial: descriptor.shaderExperiment.sourceMaster,
    sourceSha256: evidence.sha256, sourceBuild: descriptor.source, targetBuild: descriptor.target,
    targetShaderFormat: 'SF_METAL_SM5', recoveredEditorGraph: false, runtimeCompatible: false,
    requiredInputs: ['Original shader programs with their verified material-resource association, signatures and parameter metadata, or the editable source graph.',
      'Exact source/target uniform layouts and native13 material/shader serialization.',
      'Metal shader code plus Unreal shader map, uniform-expression/binding metadata and all required skeletal-mesh permutations.'],
    stages: ['Verify the source material resource and extract its programs.', 'Translate raster programs to SPIR-V and native-texel-buffer MSL; validate Metal compilation.',
      'Adapt uniforms, CPU bindings, vertex semantics and runtime Metal headers against measured native13 metadata.',
      'Build a candidate material and Metal map; test render-pipeline links and the actual client before delivery.'],
    translationExperiment: [ioStore ? 'Select the translator for each program container. SM6 requires a DXIL translator.' :
      'vkd3d-compiler -x dxbc-tpf -b spirv-binary -o shader.spv shader.dxbc',
      'spirv-cross shader.spv --msl --msl-version 20100 --msl-texture-buffer-native --output shader.metal',
      'node Tools/Cosmetics/Port/shader-bridge.js metal-check shader.metal'],
    translationLimit: 'The translate command orchestrates locally supplied translators. Compilation alone does not establish a usable Unreal material; bind and candidate assembly require explicit verified metadata and runtime tests.' };
  json(path.join(directory, 'compile-job.json'), job);
  json(path.join(directory, 'bundle-template.json'), { schemaVersion: 1, kind: 'saturn-cooked-metal-material',
    source: { material: job.sourceMaterial, sha256: evidence.sha256 },
    target: { version: '13.40', changelist: 14190742, platform: 'Mac', shaderFormat: 'SF_METAL_SM5' }, files: [] });
  return job;
}
function decodeShaderGroup(workDir, executable, bytes, size) {
  if (!executable) return decodeOodleBlocks([[bytes, size]])[0];
  const temporary = fs.mkdtempSync(path.join(workDir, '.shader-group-')), input = path.join(temporary, 'group.bin');
  try {
    fs.writeFileSync(input, bytes);
    const result = spawnSync(path.resolve(executable), [input, String(size)], { maxBuffer: size + 1024 * 1024, timeout: 60000 });
    if (result.status !== 0) throw Error('Shader group decoder failed: ' + (result.stderr?.toString().trim() || result.error));
    return result.stdout;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
function ioStoreArchiveById(address) {
  const match = /^(pak[A-Za-z0-9_-]+):([a-f\d]{24})$/i.exec(address ?? '');
  if (!match) return null;
  const [, base, id] = match;
  const entry = container(base), chunkId = Buffer.from(id, 'hex');
  const index = entry.chunkIds.findIndex(chunk => chunk[11] === 8 && chunk.equals(chunkId));
  if (index === -1) throw Error('IoStore address does not identify a shader library in ' + base);
  return { container: entry, index };
}

function materialMaps43(data, pkg, objectPath) {
  const entry = pkg.exports.find(e => e.name === path.posix.basename(objectPath));
  if (!entry?.className || !/\.(Material|MaterialInstanceConstant)$/.test(entry.className)) throw Error('Expected one 43.11 material export');
  const { Cursor, readStruct } = require('./lib/unversioned');
  const cursor = new Cursor(data, pkg.names, entry.dataOffset);
  readStruct(cursor, require('./lib/usmap').read(), entry.className.split('.').pop());
  return readMaterialResources43(data, cursor.at, entry.dataOffset + entry.serialSize).map(resource => {
    const decoded = decodeUniformExpressions43(resource);
    const { preshaderBytecode, defaults, ...uniforms } = decoded;
    let uniformPlan;
    try { uniformPlan = planMaterialUniforms43(decoded); }
    catch (error) { uniformPlan = { unsupported: error.message }; }
    return { hash: resource.resourceHash, offset: resource.offset, platform: resource.platform, quality: resource.qualityLevel,
      featureLevel: resource.featureLevel, shaders: decodeShaderObjects(resource).shaders,
      uniforms: { ...uniforms, preshaderBytecode: preshaderBytecode.toString('hex'), defaults: defaults.toString('hex') }, uniformPlan };
  });
}
async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv), [command, file] = args.positional;
  if (!command || args.help) { console.log('Experimental: shader-bridge.js inspect|extract <descriptor.json> [Port build/key options] [--archive <catalog path>|--archive-file <file>] [--shader-map <hash>] [--group-decoder <executable>]\nshader-bridge.js translate <extract-report.json> --tools <translator directory> --output <new Saved/Cosmetics directory> [--bindings <metadata.json>] [--dxil-compiler <executable>]\nshader-bridge.js bind <shader.metal> --plan <bindings-plan.json> --output <new Saved/Cosmetics directory>\nshader-bridge.js metal-check <shader.metal>\nshader-bridge.js import <bundle.json> --source-sha256 <original master hash> --output <new staging folder>'); return; }
  if (command === 'bind') {
    if (!file || !args.plan || !args.output) throw Error('Binding requires an input MSL, --plan and --output');
    const source = fs.readFileSync(path.resolve(file), 'utf8'), planData = fs.readFileSync(path.resolve(args.plan));
    const bound = require('./lib/metal-bindings').bindMetalProgram(source, JSON.parse(planData));
    const output = require('./lib/metal-translate').newOutputDirectory(args.output);
    fs.writeFileSync(path.join(output, 'shader.metal'), bound.msl); fs.writeFileSync(path.join(output, 'shader.code'), bound.data);
    const metal = metalCheck(path.join(output, 'shader.metal'));
    const digest = b => require('node:crypto').createHash('sha256').update(b).digest('hex');
    const report = { schemaVersion: 1, experimental: true, installed: false, runtimeCompatible: false,
      inputSha256: digest(Buffer.from(source)), planSha256: digest(planData), codeSha1: bound.codeSha1, codeSha256: bound.codeSha256,
      header: bound.header, audit: bound.audit, entryPoint: bound.entryPoint, metal };
    json(path.join(output, 'bound-report.json'), report); console.log(JSON.stringify({ output, codeSha1: bound.codeSha1, metal }, null, 2));
    if (!metal.compiled) process.exitCode = 1; return report;
  }
  if (command === 'translate') {
    if (!file || !args.output || !args.tools) throw Error('Translation requires an extraction report, --tools and --output');
    let bindingsFile = args.bindings;
    if (!bindingsFile) {
      const report = require('./lib/dxbc-bindings').buildBindingsMetadata(path.resolve(file));
      bindingsFile = path.join(path.dirname(path.resolve(file)), 'bindings-metadata.json');
      json(bindingsFile, report);
    }
    const report = require('./lib/metal-translate').translatePrograms({ extractReportFile: path.resolve(file), bindingsFile,
      toolsDirectory: path.resolve(args.tools), outputDirectory: path.resolve(args.output), checkMetal: metalCheck,
      dxilCompiler: args['dxil-compiler'] });
    console.log(JSON.stringify(report.summary, null, 2)); if (!report.success) process.exitCode = 1; return report;
  }
  if (command === 'metal-check') { const report = metalCheck(file); console.log(JSON.stringify(report, null, 2)); if (!report.compiled) process.exitCode = 1; return report; }
  if (command === 'import') {
    if (!args.output || !/^[a-f0-9]{64}$/i.test(args['source-sha256'] || '')) throw Error('Import requires --output and --source-sha256 of the original master');
    const report = require('./lib/shader-import').stageBundle(file, path.resolve(args.output), { expectedSourceHash: args['source-sha256'] }); console.log(JSON.stringify(report, null, 2)); return report;
  }
  if (!['inspect', 'extract'].includes(command) || !file) throw Error('Expected inspect/extract <descriptor>, metal-check <MSL>, or import <bundle>');
  const descriptor = validateDescriptor(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (!descriptor.shaderExperiment?.sourceMaster) throw Error('Descriptor requires shaderExperiment.sourceMaster');
  const config = resolveConfig(descriptor, args), directory = path.join(config.workDir, 'shaders'); fs.mkdirSync(directory, { recursive: true });
  if (!args['no-setup']) await require('./setup').ensureTools(config, { download: !args['no-download'], audio: false, acl: false });
  let reader;
  try {
    const masterPath = descriptor.shaderExperiment.sourceMaster;
    const master = extract.readSource(materialSourceFile(masterPath)), parsed = parsePackage(master);
    const evidence = materialEvidence(master, parsed), materials = [];
    for (const p of [...new Set([masterPath, ...(descriptor.shaderExperiment.sourceMaterials || [])])]) {
      const data = p === masterPath ? master : extract.readSource(materialSourceFile(p));
      const relative = p.startsWith('/Game/') ? p.slice(6) : p.slice(1);
      const dest = path.join(directory, 'original', relative + '.uasset');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
      const pkg = p === masterPath ? parsed : parsePackage(data);
      const resources = descriptor.source?.version === '43.11' ? materialMaps43(data, pkg, p) : undefined;
      materials.push({ path: p, ...materialEvidence(data, pkg), ...(resources && { resources }) });
    }
    const catalog = extract.sourceCatalog(), archives = [...catalog.keys()].filter(p => /ShaderArchive.*\.ushaderbytecode$/.test(p));
    const selected = args.archive || archives.find(p => /FortniteGame_Chunk10-PCD3D_SM5/.test(p));
    const item = catalog.get(selected) ?? (!args['archive-file'] ? ioStoreArchiveById(selected) : null);
    const ioStore = !args['archive-file'] && Boolean(item?.container);
    if (args['archive-file']) reader = fileReader(path.resolve(args['archive-file']));
    else if (!item) throw Error('Choose --archive from the source shader archive inventory');
    else if (!ioStore) reader = pakReader(item);
    const { readShaderArchive, findShaderMap, extractShader } = require('./lib/shader-archive');
    const archive = ioStore ? readIoStoreShaderArchive(readChunk(item.container, item.index)) : readShaderArchive(reader);
    const declared = materials[0].resources;
    const candidates = declared ? declared.flatMap(resource => {
      const index = archive.shaderMapHashes.indexOf(resource.hash);
      return index === -1 ? [] : [{ hash: resource.hash, index, materialByteOffset: resource.offset,
        platform: resource.platform, association: 'cooked-material-resource' }];
    }) : archive.shaderMapHashes.flatMap((h, i) => {
      const at = master.indexOf(Buffer.from(h, 'hex'));
      return at < 0 ? [] : [{ hash: h, index: i, materialByteOffset: at, association: 'raw-hash-match; native material serialization not fully decoded' }];
    });
    const report = { schemaVersion: 1, experimental: true, runtimeCompatible: false, source: { material: masterPath, ...evidence }, materials,
      archives, selectedArchive: args['archive-file'] || selected, archive: { format: ioStore ? 'iostore' : 'serialized',
        version: archive.version, bytes: archive.size, shaderMaps: archive.shaderMapHashes.length, shaders: archive.shaderHashes.length },
      candidateShaderMaps: candidates, blockers: ['Source shader archive targets Direct3D; it is not a Metal library.',
        'Cooked material exports contain no recovered editable graph.', 'UE shader map, material expressions and parameter bindings must also match the target build.'], extracted: [] };
    if (command === 'extract') {
      if (!args['shader-map']) throw Error('Choose --shader-map <hash> explicitly from the inspect report');
      const map = findShaderMap(archive, args['shader-map']);
      if (!map) throw Error('Shader map hash is not present in the selected archive');
      const readShader = ioStore ? ioStoreShaderExtractor(archive, {
        readGroup: id => {
          const chunkId = Buffer.from(id, 'hex');
          const index = item.container.chunkIds.findIndex(chunk => chunk.equals(chunkId));
          if (index < 0) throw Error('IoStore shader group ' + id + ' is absent from ' + item.container.name);
          return readChunk(item.container, index);
        },
        decompress: (bytes, size) => decodeShaderGroup(config.workDir, args['group-decoder'], bytes, size),
      }) : index => extractShader(archive, index);
      const dest = path.join(directory, 'programs', map.hash); fs.mkdirSync(dest, { recursive: true });
      for (const index of [...new Set(map.shaderIndices)]) {
        const shader = readShader(index), stem = path.join(dest, shader.hash);
        const dxbc = direct3DContainer(shader.code);
        fs.writeFileSync(stem + '.uecode', shader.data); fs.writeFileSync(stem + '.code', shader.code);
        if (dxbc) fs.writeFileSync(stem + '.dxbc', dxbc.data);
        report.extracted.push({ index, hash: shader.hash, dataSha1: shader.dataSha1, hashVerification: shader.hashVerification, frequency: shader.frequency, bytes: shader.code.length, hashVerified: shader.hashVerified, optionalDataBytes: shader.optionalDataBytes,
          direct3D: dxbc && { offset: dxbc.offset, size: dxbc.size, chunks: dxbc.chunks } });
      }
      report.selectedShaderMap = map.hash;
    }
    report.compileJob = writeJob(directory, descriptor, evidence, ioStore); json(path.join(directory, command + '-report.json'), report);
    console.log(JSON.stringify(report, null, 2)); return report;
  } finally { reader?.close(); extract.close(); }
}
module.exports = { main, parseArgs, metalCheck, writeJob };
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });

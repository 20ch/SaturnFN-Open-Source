'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { spawnSync } = require('node:child_process');
const { root } = require('./runtime');
const { direct3DContainer } = require('./shader-source');
const { remapMetalSemantics } = require('./metal-semantics');
const { inspectModernMetalBindings } = require('./metal-modern-bindings');
const MODES = { vertex: 'vert', pixel: 'frag', compute: 'comp' };
const FREQUENCY_STAGES = { 0: 'vertex', 3: 'pixel', 5: 'compute' };
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
function checkOrdinaryFile(filename) {
  const stat = fs.lstatSync(filename); if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Expected an ordinary shader input file: ' + filename);
}
function newOutputDirectory(directory) {
  const output = path.resolve(directory), base = path.join(root, 'Saved/Cosmetics'), relative = path.relative(base, output);
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) throw Error('Metal translation must use a new directory under Saved/Cosmetics');
  if (fs.existsSync(output)) throw Error('Metal translation output already exists; choose a new directory');
  let current = root;
  for (const part of path.relative(root, path.dirname(output)).split(path.sep)) {
    current = path.join(current, part);
    if (fs.existsSync(current)) { const s = fs.lstatSync(current); if (!s.isDirectory() || s.isSymbolicLink()) throw Error('Unsafe translation output parent'); }
    else fs.mkdirSync(current);
  }
  fs.mkdirSync(output); return output;
}
function validateSpirv(bytes) {
  if (bytes.length < 20 || bytes.length % 4 || bytes.readUInt32LE() !== 0x07230203 || !bytes.readUInt32LE(12)) throw Error('Translator did not produce a bounded SPIR-V module');
}
function commandResult(executable, args) { return spawnSync(executable, args, { encoding: 'utf8', shell: false, timeout: 60000, maxBuffer: 8 * 1024 * 1024 }); }
function translatePrograms({ extractReportFile, bindingsFile, toolsDirectory, outputDirectory, checkMetal, dxilCompiler, runCommand = commandResult }) {
  if (![extractReportFile, toolsDirectory, outputDirectory].every(p => typeof p === 'string' && p))
    throw Error('Translation requires extract report, tools and output paths');
  checkOrdinaryFile(extractReportFile);
  const extracted = JSON.parse(fs.readFileSync(extractReportFile, 'utf8')), ioStore = extracted.archive?.format === 'iostore';
  const shaderHash = ioStore ? /^[a-f0-9]{16}$/ : /^[a-f0-9]{40}$/;
  let bindings;
  if (bindingsFile) {
    checkOrdinaryFile(bindingsFile);
    bindings = JSON.parse(fs.readFileSync(bindingsFile, 'utf8'));
  }
  if (!shaderHash.test(extracted.selectedShaderMap || '') || !Array.isArray(extracted.extracted) || !extracted.extracted.length ||
    extracted.extracted.length > 10000 || (!ioStore && !bindings) ||
    (bindings && (bindings.shaderMapCandidate !== extracted.selectedShaderMap || !Array.isArray(bindings.programs))))
    throw Error('Shader extraction and binding metadata do not identify the same map');
  const vkd3d = path.resolve(toolsDirectory, 'vkd3d-compiler'), cross = path.resolve(toolsDirectory, 'spirv-cross');
  const dxilPath = dxilCompiler && path.resolve(dxilCompiler);
  for (const executable of [vkd3d, cross, dxilPath].filter(Boolean)) { checkOrdinaryFile(executable); fs.accessSync(executable, fs.constants.X_OK); }
  const seen = new Set(), work = extracted.extracted.map(p => {
    if (!shaderHash.test(p.hash || '') || seen.has(p.hash)) throw Error('Invalid or duplicate extracted shader hash'); seen.add(p.hash);
    const file = path.join(path.dirname(path.resolve(extractReportFile)), 'programs', extracted.selectedShaderMap, p.hash + '.dxbc'); checkOrdinaryFile(file);
    const bytes = fs.readFileSync(file), container = direct3DContainer(bytes), matches = bindings?.programs.filter(m => m.hash === p.hash);
    if (!container || container.offset !== 0 || container.size !== bytes.length || (matches && matches.length !== 1))
      throw Error('Invalid stripped Direct3D program or missing signature metadata: ' + p.hash);
    const metadata = matches?.[0];
    if (metadata && metadata.frequency !== p.frequency) throw Error('Archive and signature shader frequency differ');
    const dxil = container.chunks.includes('DXIL'), stage = metadata?.stage ?? FREQUENCY_STAGES[p.frequency];
    const skip = dxil && (!ioStore || !dxilPath) ? 'DXIL translation requires an IoStore report and --dxil-compiler' :
      !MODES[stage] ? 'Unsupported target shader stage' : null;
    return { hash: p.hash, file, sourceSha256: sha256(bytes), metadata, stage, dxil, skip };
  });
  const output = newOutputDirectory(outputDirectory), provenanceFile = path.join(toolsDirectory, 'versions.json');
  const report = { schemaVersion: 1, experimental: true, sourceMaterial: extracted.source?.material || null, sourceSha256: extracted.source?.sha256 || null,
    shaderMap: extracted.selectedShaderMap, mslVersion: 20100, nativeTexelBuffer: true, installed: false, runtimeCompatible: false,
    tools: { vkd3d: { executableSha256: sha256(fs.readFileSync(vkd3d)) }, spirvCross: { executableSha256: sha256(fs.readFileSync(cross)) },
      ...(dxilPath && { dxil: { executableSha256: sha256(fs.readFileSync(dxilPath)) } }),
      provenance: fs.existsSync(provenanceFile) ? JSON.parse(fs.readFileSync(provenanceFile, 'utf8')) : null },
    programs: [], limitations: ['Compilation does not prove the Unreal material shader-map ABI.', 'Uniform-buffer layouts and shader resource bindings still require a compatible material/header bridge and runtime validation.'] };
  const save = () => fs.writeFileSync(path.join(output, 'translation-report.json'), JSON.stringify(report, null, 2) + '\n');
  const call = (executable, args, stage) => {
    const result = runCommand(executable, args);
    if (result.status !== 0 || result.error) { const error = Error(stage + ' failed: ' + String(result.stderr || result.error?.message || 'exit ' + result.status).slice(-8000)); error.stage = stage; throw error; }
    return result.stdout || '';
  };
  for (const program of work) {
    const record = { hash: program.hash, stage: program.stage, sourceSha256: program.sourceSha256, commands: [] }; report.programs.push(record);
    if (program.skip) { record.status = 'skipped'; record.reason = program.skip; save(); continue; }
    const stem = path.join(output, program.hash), spv = stem + '.spv';
    const command = (executable, args, stage) => { record.commands.push({ tool: path.basename(executable), arguments: args }); return call(executable, args, stage); };
    try {
      if (program.dxil) command(dxilPath, [program.file, '--output', spv], 'DXIL to SPIR-V');
      else command(vkd3d, ['-x', 'dxbc-tpf', '-b', 'spirv-binary', '-o', spv, program.file], 'DXBC to SPIR-V');
      checkOrdinaryFile(spv); validateSpirv(fs.readFileSync(spv));
      const reflectionText = command(cross, [spv, '--reflect'], 'SPIR-V reflection');
      const reflection = JSON.parse(reflectionText); fs.writeFileSync(stem + '.reflect.json', JSON.stringify(reflection, null, 2) + '\n');
      if (!reflection.entryPoints?.some(e => e.mode === MODES[program.stage])) throw Error('Reflected execution stage differs from source metadata');
      command(cross, [spv, '--msl', '--msl-version', '20100', '--msl-texture-buffer-native', '--output', stem + '.raw.metal'], 'SPIR-V to native-texel-buffer MSL');
      checkOrdinaryFile(stem + '.raw.metal');
      const raw = fs.readFileSync(stem + '.raw.metal', 'utf8');
      const remapped = program.metadata && remapMetalSemantics(raw, program.metadata, { reflection });
      const source = remapped?.source ?? raw;
      fs.writeFileSync(stem + '.metal', source);
      if (remapped) { record.remaps = remapped.remaps; record.vertexAttributeMask = remapped.vertexAttributeMask; }
      else record.bindingsVerified = false;
      if (ioStore && program.metadata) {
        try {
          record.sourceBindings = inspectModernMetalBindings(source, program.metadata, reflection);
        } catch (error) {
          record.sourceBindingsError = error.message;
        }
      }
      record.metalSha256 = sha256(Buffer.from(source)); record.status = 'translated';
      if (checkMetal) {
        const checked = checkMetal(stem + '.metal');
        if (!checked || typeof checked.compiled !== 'boolean') throw Error('Metal checker must return a synchronous compiled boolean report');
        record.metal = checked;
        if (!checked.compiled) { record.status = 'failed'; record.error = checked.error || 'Metal compilation failed'; record.failedStage = 'Metal compilation'; }
      } else record.metal = { compiled: null, reason: 'No GPU checker callback was supplied' };
    } catch (error) { record.status = 'failed'; record.failedStage = error.stage || 'translation validation'; record.error = error.message; }
    save();
  }
  report.summary = { translated: report.programs.filter(p => p.status === 'translated').length, skipped: report.programs.filter(p => p.status === 'skipped').length,
    failed: report.programs.filter(p => p.status === 'failed').length, metalCompiled: report.programs.filter(p => p.metal?.compiled === true).length };
  report.success = report.summary.translated > 0 && report.summary.failed === 0;
  save(); return { ...report, outputDirectory: output };
}
module.exports = { translatePrograms, validateSpirv, newOutputDirectory };

'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const runtime = require('./runtime');
const { Reader, props } = require('./readprops');
const { parsePackage } = require('./zen');
const { load } = require('./tagged');
const { readMaterialResources, decodeUniformExpressions } = require('./material-resources');
const { transplantMaterial13, encodeMaterialResources13 } = require('./material-bridge');
const { appendMetalResource } = require('./metal-map');
const { buildMetalInstance } = require('./metal-instance');
const { convertPackage } = require('./niagara-convert');
const usmap = require('./usmap');
const digest = (b, algorithm = 'sha256') => crypto.createHash(algorithm).update(b).digest('hex');
const within = (root, file) => { const rel = path.relative(root, file); return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel); };
function savedPath(file, root, { output = false } = {}) {
  if (typeof file !== 'string' || !file) throw Error('Expected a Saved file path');
  const resolved = path.resolve(root, file), saved = path.resolve(root, output ? 'Saved/Cosmetics' : 'Saved');
  if (!within(saved, resolved) || resolved === saved) throw Error('Candidate inputs must stay in Saved and outputs in Saved/Cosmetics');
  const realSaved = fs.realpathSync(saved);
  let existing = resolved;
  while (!fs.existsSync(existing)) {
    if (!output) throw Error('Candidate input does not exist: ' + file);
    const parent = path.dirname(existing); if (parent === existing) throw Error('Missing Saved root'); existing = parent;
  }
  if (!within(realSaved, fs.realpathSync(existing))) throw Error('Candidate path escapes Saved through a symlink');
  return resolved;
}
function pinnedFile(spec, root, label) {
  if (!spec || !/^[0-9a-f]{64}$/.test(spec.sha256 || '')) throw Error(label + ' needs an explicit SHA256');
  const file = savedPath(spec.file, root);
  if (!fs.lstatSync(file).isFile()) throw Error(label + ' must be an ordinary file');
  const data = fs.readFileSync(file), actual = digest(data);
  if (actual !== spec.sha256) throw Error(label + ' SHA256 mismatch');
  return { file, data, sha256: actual };
}
function json(data, label) { try { return JSON.parse(data.toString('utf8')); } catch { throw Error('Invalid JSON in ' + label); } }
function normalizedHash(value) {
  if (typeof value !== 'string' || !/^(?:0x)?[0-9a-f]{1,16}$/i.test(value)) throw Error('Expected an exact uint64 parameter name hash');
  return value.replace(/^0x/i, '').toLowerCase().padStart(16, '0');
}
function deriveParameterHashes({ sourceProperties, uniforms, targetUniforms, allowedFallbackNames = [] }) {
  const entries = sourceProperties?.CachedExpressionData?.Parameters?.RuntimeEntries;
  if (!Array.isArray(entries) || !Array.isArray(targetUniforms) || !Array.isArray(allowedFallbackNames)) throw Error('Original cached parameter metadata and native uniforms are required');
  const hashes = { None: '0000000000000000' }, provenance = { None: 'empty-parameter-name' };
  for (const entry of entries) {
    if (!entry) continue;
    if (!Array.isArray(entry.ParameterInfos) || !Array.isArray(entry.NameHashes) || entry.ParameterInfos.length !== entry.NameHashes.length) throw Error('Cached parameter names and hashes disagree');
    entry.ParameterInfos.forEach((info, i) => {
      if (!info || typeof info.Name !== 'string' || info.Association !== 'GlobalParameter' || info.Index !== -1) throw Error('Only verified global cached parameters are supported');
      const hash = normalizedHash(entry.NameHashes[i]);
      if (Object.hasOwn(hashes, info.Name) && hashes[info.Name] !== hash) throw Error('Conflicting cached parameter name hashes');
      Object.defineProperty(hashes, info.Name, { value: hash, enumerable: true, configurable: true }); provenance[info.Name] = 'source-CachedExpressionData';
    });
  }
  const rows = uniform => [...uniform.scalarParameters, ...uniform.vectorParameters, ...uniform.textureParameters.flat()];
  const native = new Map();
  for (const uniform of targetUniforms) for (const row of rows(uniform)) {
    const hash = normalizedHash(row.nameHash);
    if (native.has(row.name) && native.get(row.name) !== hash) throw Error('Native qualities disagree on a parameter name hash');
    native.set(row.name, hash);
  }
  for (const row of rows(uniforms)) if (!Object.hasOwn(hashes, row.name)) {
    if (!allowedFallbackNames.includes(row.name) || !native.has(row.name)) throw Error('Missing verified parameter name hash for ' + row.name);
    Object.defineProperty(hashes, row.name, { value: native.get(row.name), enumerable: true, configurable: true }); provenance[row.name] = 'explicit-native-template-fallback';
  }
  return { hashes, provenance };
}
function orderedTextureReferences(manifest, sourceProperties, imports) {
  const indices = sourceProperties?.CachedExpressionData?.ReferencedTextures;
  if (!Array.isArray(manifest) || !Array.isArray(indices) || manifest.length !== indices.length || !manifest.length) throw Error('Original referenced texture count disagrees with the manifest');
  return manifest.map((entry, i) => {
    const definition = entry.match || entry;
    if (entry.textureIndex !== i || entry.packageIndex !== indices[i] || !Number.isInteger(indices[i]) || indices[i] >= 0 || -indices[i] > imports.length) throw Error('Texture manifest order or source package indices disagree');
    const id = entry.globalImportId || definition.id;
    if (!/^[0-9a-f]{16}$/i.test(id || '') || imports[-indices[i] - 1].toString(16).padStart(16, '0') !== id.toLowerCase()) throw Error('Texture manifest does not match the original global import ID');
    const className = (definition.className || 'Texture2D').split('.').at(-1), assetPath = definition.path;
    if (!['Texture2D', 'CurveLinearColorAtlas'].includes(className) || !/^\/Game\/[A-Za-z0-9_/-]+$/.test(assetPath || '')) throw Error('Unsupported texture class or path in source manifest');
    return { path: assetPath, className };
  });
}
function readSourceMaterial(data, className) {
  const pkg = parsePackage(data), matching = pkg.exports.filter(e => e.className?.split('.').at(-1) === className);
  if (matching.length !== 1) throw Error('Expected exactly one source ' + className + ' export');
  const exp = matching[0], reader = new Reader(data, pkg.names, exp.dataOffset), values = props(reader, className), end = exp.dataOffset + exp.serialSize;
  if (reader.p + 4 > end || data.readUInt32LE(reader.p) !== 0) throw Error('Source material GUID payload needs a separate converter');
  return { pkg, exp, values, propertiesEnd: reader.p, nativeOffset: reader.p + 4, exportEnd: end };
}
/** A source material, or a material instance with its static permutation, as
 * a native13 package at its original path: its own properties (blend mode or
 * overrides, usage flags, parameters, texture references) around the
 * translated shader maps. */
function convertMaterialPackage({ source, className, exportName, packagePath, template, schema13, resourceData, resourceHash }) {
  if (!parsePackage(source).names.includes(packagePath) || path.posix.basename(packagePath) !== exportName) throw Error('A converted material keeps its source package path');
  const converted = convertPackage({ source, template, mappings: usmap.read(), schema13, nativeTails: { [exportName]: resourceData } });
  const checked = load(converted.uasset, converted.uexp), exp = checked.exports[0];
  if (checked.exports.length !== 1 || exp.className !== className || exp.props.some(p => p.error)) throw Error('Converted material failed tagged readback');
  const resources = readMaterialResources(checked.body, exp.propsEnd + 4, { format: 'fn13', end: exp.offset + exp.size });
  if (resources.end !== exp.offset + exp.size || resources.resources.some(r => r.resourceHash !== resourceHash)) throw Error('Converted material shader maps failed readback');
  return { ua: converted.uasset, ue: converted.uexp, report: { packagePath, className, ...converted.report, translatedResources: true, runtimeCompatible: false } };
}
/** 17.40 StateId → 13.40 StateId of each material parameter collection. */
function parameterCollectionIds(value = {}) {
  const guid = id => /^[a-f0-9]{32}$/.test(id);
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.entries(value).some(([from, to]) => !guid(from) || !guid(to))) throw Error('parameterCollections maps 17.40 collection StateIds to 13.40 ones');
  return value;
}
function buildMetalCandidate(job, { projectRoot = runtime.root, jobSha256 = null } = {}) {
  if (!job || job.schemaVersion !== 1) throw Error('Expected shader candidate job schemaVersion 1');
  const root = path.resolve(projectRoot), output = savedPath(job.outputDirectory, root, { output: true });
  if (fs.existsSync(output)) throw Error('Candidate output must be a new directory');
  if (!/^\/Game\/[A-Za-z0-9_/-]+$/.test(job.packagePath || '') || !Array.isArray(job.vertexFactoryTypes) || !job.vertexFactoryTypes.length || job.vertexFactoryTypes.some(t => !/^[a-f0-9]{16}$/.test(t))) throw Error('Explicit destination package and vertex factory types are required');
  // outputClass "Material" converts the source master itself (its properties
  // and texture references) around its translated shader maps.
  // "MaterialInstanceConstant" converts the source instance around the
  // translated shader maps of its own static permutation; the master then
  // only provides the parameter name hashes. By default the result is a
  // native13 material instance around the master's translated shader maps.
  if (job.outputClass !== undefined && !['Material', 'MaterialInstanceConstant'].includes(job.outputClass)) throw Error('outputClass is omitted (material instance), Material or MaterialInstanceConstant');
  const convertedOutput = job.outputClass !== undefined, instanceOutput = job.outputClass === 'MaterialInstanceConstant';
  const inputSpecs = { sourceMaster: job.sourceMaster, sourceMappings: job.sourceMappings, nativeUasset: job.nativeTemplate?.uasset, nativeUexp: job.nativeTemplate?.uexp, nativeMetalMap: job.nativeMetalMap, boundPrograms: job.boundPrograms,
    ...(convertedOutput ? { schema13: job.schema13 } : { referencedTextures: job.referencedTextures }),
    ...(job.outputClass !== 'Material' ? { sourceInstance: job.sourceInstance } : {}) };
  const collections = parameterCollectionIds(job.parameterCollections);
  const inputs = Object.fromEntries(Object.entries(inputSpecs).map(([name, spec]) => [name, pinnedFile(spec, root, name)]));
  const bound = json(inputs.boundPrograms.data, 'bound program report');
  if (!/^[a-f0-9]{40}$/.test(bound.sourceMap || '') || !Array.isArray(bound.programs) || !bound.programs.length || bound.programs.length > 10000) throw Error('Invalid bound shader program report');
  const codeIndices = {}, programs = bound.programs.map((program, index) => {
    if (!program.metal?.compiled || program.exitCode !== 0 || !/^[a-f0-9]{40}$/.test(program.codeSha1 || '') || !/^[a-f0-9]{64}$/.test(program.codeSha256 || '') || !Number.isSafeInteger(program.sourceResourceIndex) || program.sourceResourceIndex < 0 || Object.hasOwn(codeIndices, program.sourceResourceIndex)) throw Error('Every unique bound program must have compiled successfully and carry exact code hashes');
    const codeFile = savedPath(program.codeFile, root);
    if (!fs.lstatSync(codeFile).isFile()) throw Error('Bound Metal code must be an ordinary file');
    const data = fs.readFileSync(codeFile);
    if (digest(data) !== program.codeSha256 || digest(data, 'sha1') !== program.codeSha1) throw Error('Bound Metal code hash mismatch');
    codeIndices[program.sourceResourceIndex] = index;
    return { hash: program.codeSha1, frequency: program.frequency, data };
  });
  const converted = (job.convertedFiles || []).map((entry, i) => {
    const file = pinnedFile(entry, root, 'convertedFiles[' + i + ']');
    if (!/^FortniteGame\/Content\/[A-Za-z0-9_/-]+\.(uasset|uexp|ubulk)$/.test(entry.relativePath || '')) throw Error('Converted files need an explicit FortniteGame/Content package path');
    return { ...file, relativePath: entry.relativePath };
  });
  const cfg = job.runtime;
  if (!cfg || typeof cfg.sourceBuild !== 'string' || typeof cfg.targetBuild !== 'string') throw Error('Source and target build configuration is required');
  // Key material is loaded by runtime only; it is never written to the report.
  const sourceKeys = savedPath(cfg.sourceKeys, root), targetKeys = savedPath(cfg.targetKeys, root);
  runtime.configure({ ...cfg, sourceBuild: path.resolve(root, cfg.sourceBuild), targetBuild: path.resolve(root, cfg.targetBuild), sourceKeys, targetKeys, mappings: inputs.sourceMappings.file, workDir: path.join(root, 'Saved/Cosmetics') });
  const master = readSourceMaterial(inputs.sourceMaster.data, 'Material'), instance = inputs.sourceInstance ? readSourceMaterial(inputs.sourceInstance.data, 'MaterialInstanceConstant') : null;
  // The package whose cooked shader maps were translated.
  const shaderSource = instanceOutput ? { ...instance, data: inputs.sourceInstance.data } : { ...master, data: inputs.sourceMaster.data };
  const sourceResources = readMaterialResources(shaderSource.data, shaderSource.nativeOffset, { format: 'fn17', end: shaderSource.exportEnd });
  const sourceMatches = sourceResources.resources.filter(r => r.resourceHash === bound.sourceMap);
  if (sourceMatches.length !== 1) throw Error('Bound shader map does not uniquely match the original cooked source material');
  const source = sourceMatches[0], uniforms = decodeUniformExpressions(source);
  // A converted material or instance takes its CPU bindings from a native Material.
  const native = load(inputs.nativeUasset.data, inputs.nativeUexp.data), nativeExport = native.exports[0], nativeClass = convertedOutput ? 'Material' : 'MaterialInstanceConstant';
  if (native.exports.length !== 1 || nativeExport.className !== nativeClass || nativeExport.props.some(p => p.error) || native.body.readUInt32LE(nativeExport.propsEnd) !== 0) throw Error('Expected one readable native13 ' + nativeClass + ' without a GUID payload');
  const nativeResources = readMaterialResources(native.body, nativeExport.propsEnd + 4, { format: 'fn13', end: nativeExport.offset + nativeExport.size });
  const levels = job.targetQualityLevels;
  if (!Array.isArray(levels) || !levels.length || new Set(levels).size !== levels.length || levels.some(q => !Number.isInteger(q))) throw Error('Select explicit native target quality levels');
  const targets = levels.map(q => { const found = nativeResources.resources.filter(r => r.featureLevel === source.featureLevel && r.qualityLevel === q); if (found.length !== 1) throw Error('Missing or ambiguous native target quality level'); return found[0]; });
  const names = deriveParameterHashes({ sourceProperties: master.values, uniforms, targetUniforms: targets.map(decodeUniformExpressions), allowedFallbackNames: job.allowedNativeParameterHashFallbacks || [] });
  const resourceHash = digest(Buffer.concat(programs.map(p => Buffer.from(p.hash, 'hex'))), 'sha1');
  const metalMap = appendMetalResource(inputs.nativeMetalMap.data, { resourceHash, programs });
  const transplanted = targets.map(targetResource => {
    const result = transplantMaterial13({ sourceResource: source, targetResource, nameHashes: names.hashes, codeIndices, vertexFactoryTypes: job.vertexFactoryTypes, shaderTypes: job.shaderTypes ?? null, preshaderTextureSizes: job.preshaderTextureSizes, parameterCollections: collections });
    result.resource.resourceHash = resourceHash;
    result.resource.shaderMapId = digest(Buffer.from('SaturnNative13MetalCandidateV1:' + source.shaderMapId + ':' + targetResource.qualityLevel + ':' + resourceHash), 'sha1');
    return result;
  });
  const resourceData = encodeMaterialResources13(transplanted.map(t => t.resource)), readback = readMaterialResources(resourceData, 0, { format: 'fn13' });
  if (readback.resources.length !== targets.length || readback.resources.some(r => r.resourceHash !== resourceHash)) throw Error('Converted native material resources failed readback');
  let material, references = null;
  if (convertedOutput) material = convertMaterialPackage({ source: shaderSource.data, className: job.outputClass, exportName: shaderSource.exp.name, packagePath: job.packagePath, template: inputs.nativeUasset.data, schema13: json(inputs.schema13.data, 'schema13'), resourceData, resourceHash });
  else {
    references = orderedTextureReferences(json(inputs.referencedTextures.data, 'referenced textures'), master.values, master.pkg.imports);
    const textureParameters = uniforms.textureParameters.flat().filter(t => t.name !== 'None').map(t => {
      if (!Number.isInteger(t.textureIndex) || !references[t.textureIndex]) throw Error('Uniform texture index exceeds the ordered source references');
      return { ParameterInfo: { Name: t.name, Association: 'GlobalParameter', Index: -1 }, ParameterValue: references[t.textureIndex] };
    });
    material = buildMetalInstance({ uasset: inputs.nativeUasset.data, uexp: inputs.nativeUexp.data, packagePath: job.packagePath, sourceParameters: instance.values, referencedTextures: references, textureParameters, resourceData });
  }
  const outputs = [
    { relativePath: 'FortniteGame/Content/FortniteGame_SF_METAL_SM5.metalmap', data: metalMap.buffer },
    ...['uasset', 'uexp'].map((extension, index) => ({ relativePath: 'FortniteGame/Content/' + job.packagePath.slice(6) + '.' + extension, data: index ? material.ue : material.ua })),
    ...converted,
  ];
  if (new Set(outputs.map(o => o.relativePath)).size !== outputs.length) throw Error('Candidate output file paths collide');
  const report = {
    schemaVersion: 1, experimental: true, installed: false, runtimeCompatible: false, originalRenderingValidated: false,
    jobSha256, sourceMap: source.resourceHash, resourceHash, packagePath: job.packagePath,
    inputs: Object.fromEntries(Object.entries(inputs).map(([name, file]) => [name, { file: path.relative(root, file.file), sha256: file.sha256 }])),
    sourceResources: { masterPropertiesEnd: master.propertiesEnd, masterResourcesOffset: master.nativeOffset, instancePropertiesEnd: instance?.propertiesEnd ?? null },
    parameterHashProvenance: names.provenance, originalTextureOrder: references,
    programs: bound.programs.map(({ sourceHash, sourceResourceIndex, codeSha1, codeSha256, frequency }) => ({ sourceHash, sourceResourceIndex, codeSha1, codeSha256, frequency })),
    nativeMetalMap: metalMap.report, [job.outputClass === 'Material' ? 'material' : 'instance']: material.report,
    shaderTypes: job.shaderTypes ?? null, parameterCollections: collections,
    resources: transplanted.map(t => ({ qualityLevel: t.resource.qualityLevel, featureLevel: t.resource.featureLevel, shaderMapId: t.resource.shaderMapId, uniformReport: t.uniformReport })),
    files: outputs.map(o => ({ path: o.relativePath, size: o.data.length, sha256: digest(o.data) })),
    limitations: ['Only the explicitly selected native shader families and vertex factories are included.', 'GPU compilation and package readback do not establish rendering compatibility in the client.'],
  };
  // All conversion and readback succeeds before creating the new candidate.
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const temporary = fs.mkdtempSync(path.join(path.dirname(output), '.metal-candidate-'));
  try {
    for (const file of outputs) { const dest = path.join(temporary, file.relativePath); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, file.data, { flag: 'wx' }); }
    fs.writeFileSync(path.join(temporary, 'candidate-report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, output);
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
  return { outputDirectory: output, report };
}
function buildMetalCandidateFile(jobFile, options = {}) {
  const root = path.resolve(options.projectRoot || runtime.root), file = savedPath(jobFile, root), data = fs.readFileSync(file);
  return buildMetalCandidate(json(data, 'candidate job'), { ...options, projectRoot: root, jobSha256: digest(data) });
}
module.exports = { savedPath, pinnedFile, deriveParameterHashes, orderedTextureReferences, convertMaterialPackage, buildMetalCandidate, buildMetalCandidateFile };

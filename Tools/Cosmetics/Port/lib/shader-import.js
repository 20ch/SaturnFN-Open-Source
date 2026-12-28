'use strict';
// Structural checks for an externally cooked Mac material bundle. This is not
// a shader compiler, an authenticity proof or a runtime compatibility test.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { root } = require('./runtime');
const { parse } = require('./legacy');
const HASH = /^[a-f0-9]{64}$/;
const GAME_PATH = /^\/Game\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/;
const METAL_FILE = /^FortniteGame\/Content\/([A-Za-z][A-Za-z0-9_]*_SF_METAL_SM5)(?:\.(\d+)\.metallib|\.metalmap)$/;
const STAGING_ROOT = path.join(root, 'Saved/Cosmetics');
function safeRelative(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_./-]+$/.test(value) || path.posix.isAbsolute(value) || value.split('/').some(s => !s || s === '.' || s === '..')) throw Error('Unsafe shader bundle path');
  return value;
}
function regularFile(base, relative) {
  const parts = safeRelative(relative).split('/'); let current = base;
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part); const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink() || (i === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())) throw Error('Shader bundle paths must be ordinary files/directories: ' + relative);
  }
  return current;
}
function fileHash(filename) {
  const hash = crypto.createHash('sha256'), fd = fs.openSync(filename, 'r'), buffer = Buffer.alloc(1024 * 1024);
  try { for (;;) { const count = fs.readSync(fd, buffer); if (!count) break; hash.update(buffer.subarray(0, count)); } return hash.digest('hex'); }
  finally { fs.closeSync(fd); }
}
function prefix(filename, size) {
  const fd = fs.openSync(filename, 'r'), b = Buffer.alloc(Math.min(size, fs.fstatSync(fd).size));
  try { fs.readSync(fd, b, 0, b.length, 0); return b; } finally { fs.closeSync(fd); }
}
function inspectMetalLibrary(filename) {
  const b = prefix(filename, 88), size = fs.statSync(filename).size;
  if (b.length < 88 || b.toString('ascii', 0, 4) !== 'MTLB' || b.readBigUInt64LE(16) !== BigInt(size)) throw Error('Invalid native MTLB library header/length');
  for (let at = 24; at < 88; at += 16) {
    const start = b.readBigUInt64LE(at), bytes = b.readBigUInt64LE(at + 8);
    if ((bytes && start < 88n) || start + bytes > BigInt(size)) throw Error('Native MTLB section exceeds file bounds');
  }
  return { magic: 'MTLB', platform: b.readUInt16LE(4), version: [b.readUInt16LE(6), b.readUInt16LE(8)], bytes: size };
}
function inspectMetalMap(filename) {
  const b = prefix(filename, 64), length = b.length >= 4 ? b.readInt32LE() : 0;
  if (length !== 13 || b.length < 25 || b.toString('ascii', 4, 16) !== 'SF_METAL_SM5' || b[16] !== 0) throw Error('Expected a native SF_METAL_SM5 metalmap');
  const libraries = b.readInt32LE(17), shadersPerLibrary = b.readInt32LE(21);
  if (libraries < 1 || libraries > 10000 || shadersPerLibrary < 1 || shadersPerLibrary > 1000000) throw Error('Invalid metalmap library count');
  return { shaderFormat: 'SF_METAL_SM5', libraries, shadersPerLibrary, bytes: fs.statSync(filename).size };
}
function inspectMaterial(uasset, uexp, packagePath) {
  const ua = fs.readFileSync(uasset), ue = fs.readFileSync(uexp);
  if (ua.length < 24 || ua.readUInt32LE() !== 0x9e2a83c1 || ua.readInt32LE(4) !== -7) throw Error('Expected a legacy Mac 13.40 package, not a Zen/IoStore source package');
  let pkg; try { pkg = parse(ua); } catch (error) { throw Error('Malformed legacy material package: ' + error.message); }
  const s = pkg.summary;
  if (s.totalHeaderSize !== ua.length || ue.length < 4 || ue.readUInt32LE(ue.length - 4) !== 0x9e2a83c1 || !pkg.exports.length) throw Error('Invalid material package header/export trailer');
  if (!pkg.names.includes(packagePath)) throw Error('Material package path differs from its import destination');
  const leaf = path.posix.basename(packagePath), main = pkg.exports.find(e => e.name === leaf);
  if (!main || !['Material', 'MaterialInstanceConstant'].includes(main.className)) throw Error('Expected a Material or MaterialInstanceConstant primary export');
  for (const e of pkg.exports) {
    if (!['Material', 'MaterialInstanceConstant'].includes(e.className) || !Number.isSafeInteger(e.offset) || !Number.isSafeInteger(e.size) || e.size < 0 || e.offset < ua.length || e.offset + e.size > ua.length + ue.length - 4) throw Error('Unsupported material export class or serialized bounds');
    for (const ref of [e.cls, e.sup, e.tmpl, e.outer]) if (!Number.isInteger(ref) || ref < -pkg.imports.length || ref > pkg.exports.length) throw Error('Invalid material package reference');
  }
  return { packagePath, className: main.className, exports: pkg.exports.length, ue4Version: s.ue4, licenseeVersion: s.lic, shaderMapCompatibility: 'unverified' };
}
function inspectBundle(manifestFile, { expectedSourceHash, allowedMaterialPaths } = {}) {
  const filename = path.resolve(manifestFile);
  if (!fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink()) throw Error('Expected an ordinary shader bundle manifest file');
  const manifest = JSON.parse(fs.readFileSync(filename, 'utf8')), base = path.dirname(filename);
  if (manifest.schemaVersion !== 1 || manifest.kind !== 'saturn-cooked-metal-material') throw Error('Unsupported shader bundle manifest');
  if (!GAME_PATH.test(manifest.source?.material || '') || !HASH.test(manifest.source?.sha256 || '')) throw Error('Shader bundle must identify its source material and SHA-256');
  if (expectedSourceHash !== undefined && (!HASH.test(expectedSourceHash) || manifest.source.sha256 !== expectedSourceHash)) throw Error('Shader bundle source hash does not match the extracted original');
  const t = manifest.target;
  if (t?.version !== '13.40' || t.changelist !== 14190742 || t.platform !== 'Mac' || t.shaderFormat !== 'SF_METAL_SM5') throw Error('Shader bundle must declare the exact Mac 13.40 target and SF_METAL_SM5');
  if (!Array.isArray(manifest.files) || !manifest.files.length || manifest.files.length > 10000) throw Error('Empty or excessive shader bundle file list');
  const allowed = new Set(allowedMaterialPaths || [manifest.source.material, manifest.source.material + '_Inst']);
  if (![...allowed].every(p => GAME_PATH.test(p))) throw Error('Invalid material path allowlist');
  const files = [], seen = new Set(), materialFiles = new Map(), libraries = new Map(), maps = new Map();
  for (const entry of manifest.files) {
    const relative = safeRelative(entry.path), folded = relative.toLowerCase();
    if (seen.has(folded)) throw Error('Duplicate/case-colliding shader bundle path'); seen.add(folded);
    if (!HASH.test(entry.sha256 || '')) throw Error('Every shader bundle file requires a SHA-256');
    const metal = METAL_FILE.exec(relative), material = /^FortniteGame\/Content\/(.+)\.(uasset|uexp)$/.exec(relative);
    const packagePath = material && '/Game/' + material[1];
    if (!metal && (!material || !allowed.has(packagePath))) throw Error('File is outside the shader import allowlist: ' + relative);
    const file = regularFile(base, relative);
    if (fileHash(file) !== entry.sha256) throw Error('Shader bundle SHA-256 mismatch: ' + relative);
    const record = { path: relative, sha256: entry.sha256, bytes: fs.statSync(file).size }; files.push(record);
    if (material) { if (!materialFiles.has(packagePath)) materialFiles.set(packagePath, {}); materialFiles.get(packagePath)[material[2]] = file; }
    else if (metal[2] !== undefined) { const index = Number(metal[2]); if (!Number.isSafeInteger(index) || String(index) !== metal[2]) throw Error('Invalid native metal library index'); if (!libraries.has(metal[1])) libraries.set(metal[1], new Map()); libraries.get(metal[1]).set(index, inspectMetalLibrary(file)); }
    else maps.set(metal[1], inspectMetalMap(file));
  }
  if (!materialFiles.has(manifest.source.material) || !maps.size || !libraries.size) throw Error('A cooked source master, SF_METAL_SM5 metalmap and native metallib are required');
  const materials = [...materialFiles].map(([p, pair]) => { if (!pair.uasset || !pair.uexp) throw Error('Material package requires both uasset and uexp: ' + p); return inspectMaterial(pair.uasset, pair.uexp, p); });
  if (materials.find(m => m.packagePath === manifest.source.material).className !== 'Material') throw Error('The source master must remain a Material');
  for (const [name, map] of maps) {
    const bins = libraries.get(name);
    if (!bins || bins.size !== map.libraries || [...bins.keys()].some(i => i < 0 || i >= map.libraries)) throw Error('Metalmap library count/indices do not match supplied native libraries: ' + name);
  }
  for (const name of libraries.keys()) if (!maps.has(name)) throw Error('Native metallib has no matching metalmap: ' + name);
  return { schemaVersion: 1, experimental: true, source: manifest.source, target: t, sourceHashMatched: expectedSourceHash === undefined ? null : true,
    provenance: manifest.provenance || null, files, materials, shaderLibraries: [...maps].map(([name, map]) => ({ name, ...map })),
    validation: 'structural-only', runtimeCompatible: null, authenticRendering: null,
    limitations: ['The source hash identifies the input, not the authenticity of the supplied compiled output.', 'Declared target and legacy package framing do not prove the Fortnite 13.40 material shader-map ABI.', 'Metalmap index headers and metallib container bounds are checked; GPU code, resource bindings and shader-map linkage still require runtime validation.', 'Editable original graphs or a trusted source project and a compatible Unreal/Metal cook are required for an authentic shader port.'] };
}
function stagingDirectory(destination) {
  const result = path.resolve(destination), relative = path.relative(STAGING_ROOT, result);
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) throw Error('Shader imports must stage in a new directory under Saved/Cosmetics');
  let current = STAGING_ROOT;
  if (!fs.existsSync(current)) fs.mkdirSync(current, { recursive: true });
  if (fs.lstatSync(path.join(root, 'Saved')).isSymbolicLink() || fs.lstatSync(current).isSymbolicLink()) throw Error('Shader staging root must not be a symlink');
  for (const part of relative.split(path.sep).slice(0, -1)) {
    current = path.join(current, part);
    if (fs.existsSync(current)) { if (!fs.lstatSync(current).isDirectory() || fs.lstatSync(current).isSymbolicLink()) throw Error('Unsafe shader staging parent'); }
    else fs.mkdirSync(current);
  }
  if (fs.existsSync(result)) throw Error('Shader staging destination already exists; choose a new directory');
  return result;
}
function stageBundle(manifestFile, destination, options = {}) {
  if (!options.expectedSourceHash) throw Error('Staging requires the SHA-256 of the extracted original material');
  const report = inspectBundle(manifestFile, options), output = stagingDirectory(destination), parent = path.dirname(output);
  const temporary = fs.mkdtempSync(path.join(parent, '.shader-import-'));
  try {
    for (const file of report.files) {
      const from = regularFile(path.dirname(path.resolve(manifestFile)), file.path), to = path.join(temporary, file.path);
      fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      if (fileHash(to) !== file.sha256) throw Error('Shader input changed while staging: ' + file.path);
    }
    fs.writeFileSync(path.join(temporary, 'shader-import-report.json'), JSON.stringify(report, null, 2) + '\n');
    fs.renameSync(temporary, output); return { ...report, staged: output, installed: false };
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}
module.exports = { inspectBundle, stageBundle, inspectMaterial, inspectMetalLibrary, inspectMetalMap, fileHash, safeRelative, STAGING_ROOT };

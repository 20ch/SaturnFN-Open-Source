'use strict';
// Resolves the import map of a 17.40 zen package to object paths.
//
// Zen imports are 64-bit global ids. Script objects (/Script/...) come from the
// container's global script table. A package object's id is the CityHash64 of
// its path (lib/cityhash.js), so it is matched against the packages and object
// names the importing package mentions in its own name map; only the class of
// an imported object needs its package to be read, once per package.
const { parsePackage, scriptObjects } = require('./zen');
const { objectIndex, cityHash64 } = require('./cityhash');
const extract = require('./extract'), runtime = require('./runtime');
const { parse: parseLegacy } = require('./legacy');

const EXPORT_ENTRY = 72, GLOBAL_IMPORT_AT = 56;
// FPackageObjectIndex::Null: cooking leaves these slots for stripped imports,
// and unreferenced exports carry it as their own global id.
const NULL_INDEX = 0xffffffffffffffffn;
// A plugin mounts its content under its own name: FortWater (both builds) holds water textures effects reuse.
const CONTENT_ROOTS = { '/Game/': 'FortniteGame/Content/', '/Niagara/': 'Engine/Plugins/FX/Niagara/Content/', '/Engine/': 'Engine/Content/',
  '/FortWater/': 'FortniteGame/Plugins/FortWater/Content/', '/BRCosmetics/': 'FortniteGame/Plugins/GameFeatures/BRCosmetics/Content/' };
const ROOT_NAMES = Object.keys(CONTENT_ROOTS).map(root => root.slice(1, -1)).join('|');
const PACKAGE = new RegExp(`^\\/(?:${ROOT_NAMES})\\/[^.:]+$`), OBJECT = new RegExp(`^\\/(?:${ROOT_NAMES})\\/[^.:]+[.:]`);

/** Caches that live as long as one runtime configuration (one pair of builds). */
let generation = -1, scripts = null;
let packagePaths = null;
const packageCache = new Map();
function current() {
  const next = runtime.current().generation;
  if (next !== generation) { generation = next; scripts = null; packagePaths = null; packageCache.clear(); targetClasses.clear(); }
}

/** global id -> { path, name, outerPath, script } for every /Script object,
 * e.g. /Script/Niagara.NiagaraEmitter or /Script/Niagara.Default__NiagaraEmitter. */
function scriptCatalog() {
  current();
  if (scripts) return scripts;
  scripts = new Map();
  for (const [id, path] of scriptObjects()) {
    const split = path.lastIndexOf('.');
    scripts.set(id, { path, name: path.slice(split + 1), outerPath: split > 0 ? path.slice(0, split) : null, script: true });
  }
  return scripts;
}

function sourceFile(packagePath) {
  const root = Object.keys(CONTENT_ROOTS).find(prefix => packagePath.startsWith(prefix));
  return root ? CONTENT_ROOTS[root] + packagePath.slice(root.length) + '.uasset' : null;
}

/** A name map stores "/Game/X/Asset_1" as "/Game/X/Asset" with a number, which the map does not keep: a package
 *  path the build lacks stands for its numbered packages (Asset_0, Asset_1…) that it has. */
function numberedPackages(packagePath) {
  const has = p => !!sourceFile(p) && extract.hasSource(sourceFile(p));
  if (has(packagePath)) return [packagePath];
  const numbered = [];
  for (let n = 0; n < 64; n++) if (has(packagePath + '_' + n)) numbered.push(packagePath + '_' + n);
  return numbered.length ? numbered : [packagePath];
}

/** The exports of one 17.40 package by global id ({ path, name, packagePath, className }), or null when the build
 *  lacks the package. Read once per configuration. */
function packageExports(packagePath) {
  current();
  if (packageCache.has(packagePath)) return packageCache.get(packagePath);
  const file = sourceFile(packagePath);
  let exports = null;
  if (file && extract.hasSource(file)) {
    let data;
    try { data = extract.readSource(file); } catch (error) {
      // Zero-filled compressed blocks of a partial build fail to decode: the package is absent.
      if (/^Oodle:/.test(error.message)) { packageCache.set(packagePath, null); return null; }
      throw error;
    }
    let pkg;
    try { pkg = parsePackage(data); } catch (error) {
      // A zero-filled package of a partial build resolves like a missing one: only a real use of it fails.
      if (/^Zero-filled/.test(error.message)) { packageCache.set(packagePath, null); return null; }
      throw Error(packagePath + ': ' + error.message);
    }
    exports = new Map();
    // An object whose class the package itself defines (a blueprint's default object) names it by export index.
    const classOf = e => /^export:\d+$/.test(e.className) ? packagePath + '.' + pkg.exports[Number(e.className.slice('export:'.length))].name : e.className;
    pkg.exports.forEach((e, i) => {
      const id = e.publicHash ?? data.readBigUInt64LE(pkg.summary.exportOff + i * EXPORT_ENTRY + GLOBAL_IMPORT_AT);
      if (id !== NULL_INDEX) exports.set(id, { path: packagePath + '.' + e.name, name: e.name, packagePath, className: classOf(e) });
    });
  }
  packageCache.set(packagePath, exports);
  return exports;
}

/** The class ("/Script/Package.Class") of a top-level object of a package only 13.40 has, from its export table. */
const targetClasses = new Map();
function targetClassOf(packagePath, objectName) {
  const file = sourceFile(packagePath);
  if (!file || !extract.hasTarget(file)) return null;
  if (!targetClasses.has(packagePath)) {
    const header = parseLegacy(extract.readTarget(file)), classes = new Map();
    for (const e of header.exports) if (e.cls < 0) {
      const cls = header.imports[-e.cls - 1], outer = header.imports[-cls.outer - 1];
      classes.set(e.name, (outer?.name ?? '/Script/CoreUObject') + '.' + cls.name);
    }
    targetClasses.set(packagePath, classes);
  }
  return targetClasses.get(packagePath).get(objectName) ?? null;
}

/** imports[i] -> resolved entry ({ path, name, packagePath, className } or a script entry), { stripped } or null.
 * Candidate packages are the packages and object paths the package mentions in its own name map, plus any extras.
 * With `classes: false` the imported packages are not read and package entries carry no className. */
function resolveImports(pkg, { extraPackages = [], classes = true } = {}) {
  if (pkg.summary.format === 'ue5') return resolveImports5(pkg, { classes });
  const scriptsById = scriptCatalog();
  const named = [...pkg.names.filter(n => PACKAGE.test(n)), ...pkg.names.filter(n => OBJECT.test(n)).map(n => n.split(/[.:]/)[0])];
  const candidates = new Set([...named.flatMap(numberedPackages), ...extraPackages]);
  const wanted = new Set(pkg.imports.filter(id => id !== NULL_INDEX && !scriptsById.has(id)));
  const objectNames = [...new Set(pkg.names.filter(n => !n.startsWith('/')))];
  const byHash = new Map();
  for (const packagePath of candidates) {
    if (!wanted.size) break;
    const asset = packagePath.slice(packagePath.lastIndexOf('/') + 1);
    for (const name of [asset, asset + '_C', 'Default__' + asset + '_C', ...objectNames]) {
      const id = objectIndex(packagePath + '/' + name);
      if (wanted.has(id)) { byHash.set(id, { path: packagePath + '.' + name, name, packagePath }); wanted.delete(id); }
    }
  }
  // An object whose name the importer never writes: read the candidate packages' export tables.
  for (const packagePath of wanted.size ? candidates : []) for (const [id, entry] of packageExports(packagePath) || []) {
    if (wanted.delete(id)) byHash.set(id, { path: entry.path, name: entry.name, packagePath });
  }
  const missingPackages = [...candidates].filter(packagePath => !sourceFile(packagePath) || !extract.hasSource(sourceFile(packagePath)));
  const imports = pkg.imports.map(id => {
    if (id === NULL_INDEX) return { stripped: true };
    if (scriptsById.has(id)) return scriptsById.get(id);
    const entry = byHash.get(id);
    if (!entry) return null;
    if (!classes) return entry;
    const className = packageExports(entry.packagePath)?.get(id)?.className ?? targetClassOf(entry.packagePath, entry.name);
    return className ? { ...entry, className } : null;
  });
  return { imports, unresolved: pkg.imports.filter((id, i) => !imports[i]).map(id => '0x' + id.toString(16)), missingPackages };
}

function resolveImports5(pkg, { classes = true } = {}) {
  const scriptsById = scriptCatalog();
  if (!pkg.ioStore) throw Error('UE5 import resolution needs the owning IoStore container');
  if (!packagePaths) {
    packagePaths = new Map();
    for (const file of extract.sourceCatalog().keys()) if (/\.uasset$/.test(file)) {
      const root = Object.keys(CONTENT_ROOTS).find(root => file.startsWith(CONTENT_ROOTS[root]));
      if (!root) continue;
      const packagePath = root + file.slice(CONTENT_ROOTS[root].length, -7);
      packagePaths.set(cityHash64(Buffer.from(packagePath.toLowerCase(), 'utf16le')), packagePath);
    }
  }
  const { container: owner, index } = pkg.ioStore;
  const named = pkg.importedPackageNames;
  const store = named ? null : require('./package-store').packageStore(owner).get(owner.chunkIds[index].readBigUInt64LE());
  if (!store && !named) throw Error('Missing UE5 package store entry');
  const missingPackages = new Set();
  const imports = pkg.imports.map(id => {
    if (id === NULL_INDEX) return { stripped: true };
    if (scriptsById.has(id)) return scriptsById.get(id);
    if (id >> 62n !== 2n) return null;
    const packageIndex = Number((id & ((1n << 62n) - 1n)) >> 32n), hashIndex = Number(id & 0xffffffffn);
    const hash = pkg.publicHashes[hashIndex];
    const packageId = named ? cityHash64(Buffer.from((named[packageIndex] || '').toLowerCase(), 'utf16le')) : store.importedPackages[packageIndex];
    const packagePath = packagePaths.get(packageId);
    if (!packagePath) { missingPackages.add(`package:${packageId?.toString(16)}`); return null; }
    const entry = packageExports(packagePath)?.get(hash);
    return entry ? (classes ? entry : { path: entry.path, name: entry.name, packagePath }) : null;
  });
  return { imports, unresolved: pkg.imports.filter((id, i) => !imports[i]).map(id => '0x' + id.toString(16)), missingPackages: [...missingPackages] };
}

module.exports = { resolveImports, scriptCatalog, packageExports, numberedPackages, CONTENT_ROOTS };

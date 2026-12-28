'use strict';
// Converts a cooked 17.40 package (zen, unversioned properties) into a 13.40 cooked package (legacy, tagged
// properties). Each export becomes its properties, written with the 13.40 schema, then the class's native data,
// which a per-class "tail" converter rewrites; imports are rebuilt from what the data really references.
//
// A tail receives the cursor after the properties and the object GUID flag, and returns either the 13.40 bytes or
// { data, bulk, fixups }: `bulk` is appended to the package's .ubulk, and each fixup patches an int64 once the
// package is laid out ({ at, kind: 'exportOffset' | 'bulkOffset', value }: an offset inside this export's data, or
// a position inside its own bulk bytes, both turned into the file offsets 13.40 serializes).
const { parsePackage } = require('./zen');
const { Cursor, readStruct } = require('./unversioned');
const { resolveImports } = require('./zen-imports');
const { TaggedWriter, NameTable } = require('./tagged-writer');
const { writeLegacyPackage } = require('./legacy-writer');

const EXPORT_ENTRY = 72, FILTER_FLAGS_AT = 68;
const NOT_FOR_CLIENT = 1, NOT_FOR_SERVER = 2;
const indexType = id => Number(id >> 62n);           // 0 export, 1 script, 2 package, 3 null
const indexValue = id => id & ((1n << 62n) - 1n);
const int32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };

/** The 13.40 path of a 17.40 script object: the same path, or that of the one 13.40 object of the same name when the
 *  type moved to another module (PhysicalMaterial is in PhysicsCore in 17.40, in Engine in 13.40). */
function scriptRelocations(kinds) {
  const byName = new Map();
  for (const p of Object.keys(kinds)) {
    const m = /^\/Script\/[^.]+\.([^.]+)$/.exec(p);
    if (m) byName.set(m[1], byName.has(m[1]) ? null : p);
  }
  return path => {
    const m = /^\/Script\/[^.]+\.([^.]+)$/.exec(path || '');
    return !m || kinds[path] ? path : byName.get(m[1]) || path;
  };
}

class ImportTable {
  /** @param {Record<string, string>} substitutes 17.40 object path → native 13.40 object of the same class */
  /** @param {Record<string, string>} substituteClasses class path of a substitute whose class differs from the source object's */
  constructor(names, substitutes = {}, relocate = p => p, substituteClasses = {}) { this.names = names; this.substitutes = substitutes; this.relocate = relocate; this.substituteClasses = substituteClasses; this.entries = []; this.keys = new Map(); }
  add(classPackage, className, outer, name) {
    // A class living in another 13.40 module is imported from there.
    if (classPackage.startsWith('/Script/')) [classPackage, className] = this.relocate(classPackage + '.' + className).split('.');
    const key = [classPackage, className, outer, name].join('|');
    if (!this.keys.has(key)) {
      for (const n of [classPackage, className, name]) this.names.fname(n);
      this.entries.push({ classPackage, className, outer, name });
      this.keys.set(key, -this.entries.length);
    }
    return this.keys.get(key);
  }
  package(path) { return this.add('/Script/CoreUObject', 'Package', 0, path); }
  /** A resolved 17.40 import as 13.40 import entries; returns its index.
   * `classPath` names the class of a default subobject import. */
  resolved(entry, kinds, classPath) {
    if (entry.stripped) return 0;
    if (!entry.script) {
      const [classPackage, className] = (this.substituteClasses[entry.path] || entry.className).split('.');
      const [packagePath, name] = (this.substitutes[entry.path] || entry.path).split('.');
      return this.add(classPackage, className, this.package(packagePath), name);
    }
    if (!entry.outerPath) return this.package(entry.path);
    // A script object 13.40 has elsewhere (relocated), or replaced by another one (substitutes).
    const moved = this.substitutes[entry.path] || this.relocate(entry.path);
    if (moved !== entry.path) {
      if (!kinds[moved]) throw Error('Unknown 13.40 object kind for ' + moved);
      const [module, name] = moved.split('.');
      return this.add('/Script/CoreUObject', kinds[moved], this.package(module), name);
    }
    // The class default object lives in the 13.40 module of its class (Default__PhysicalMaterial in Engine).
    if (entry.name.startsWith('Default__')) {
      const className = entry.name.slice('Default__'.length), [module] = this.relocate(entry.outerPath + '.' + className).split('.');
      return this.add(module, className, this.package(module), entry.name);
    }
    // e.g. /Script/Niagara.Default__NiagaraParameterCollection.Default Instance
    const defaults = /^(\/Script\/[^.]+)\.(Default__([^.]+))$/.exec(entry.outerPath);
    if (defaults) {
      if (!classPath) throw Error('Unknown class of the default subobject ' + entry.path);
      const [, scriptPackage, defaultName, className] = defaults, [subobjectPackage, subobjectClass] = classPath.split('.');
      const outer = this.add(scriptPackage, className, this.package(scriptPackage), defaultName);
      return this.add(subobjectPackage, subobjectClass, outer, entry.name);
    }
    // A member of a script class or struct: a native function (/Script/Engine.Actor.K2_GetActorLocation).
    const memberOf = /^(\/Script\/[^.]+)\.([^.]+)$/.exec(entry.outerPath);
    if (memberOf && kinds[entry.outerPath] && entry.memberKind) {
      const outer = this.add('/Script/CoreUObject', kinds[entry.outerPath], this.package(memberOf[1]), memberOf[2]);
      return this.add('/Script/CoreUObject', entry.memberKind, outer, entry.name);
    }
    const kind = kinds[entry.path];
    if (!kind) throw Error('Unknown 13.40 object kind for ' + entry.path);
    return this.add('/Script/CoreUObject', kind, this.package(entry.outerPath), entry.name);
  }
}

/**
 * @param {object} options
 * @param {Buffer} options.source        17.40 zen package
 * @param {object} [options.sourceBulk]  its .ubulk / .uptnl chunks, by extension, for the tails that read them
 * @param {Buffer} options.template      native 13.40 .uasset providing the summary (versions, flags)
 * @param {object} options.mappings      17.40 usmap (the caller adds the schemas of classes the package defines)
 * @param {object} options.schema13      13.40 schema: { Struct: { properties } }, __kinds, optionally __enums (lib/target-schema.js)
 * @param {(packagePath: string) => boolean} [options.targetHasPackage] whether 13.40 (or our pak) provides a package
 * @param {Record<string, string>} [options.substitutes] imports to replace by native 13.40 objects, by object path
 * @param {Record<string, Function>} [options.rules] property rules by struct: (properties, writer, context) => properties
 * @param {Record<string, Function>} [options.tails] native data converters by class name
 * @param {Record<string, true>} [options.dropClasses] exports left out; references to them become null
 * @param {boolean} [options.requireAllImports] resolve source imports even if no converted field uses them
 * @param {(entry) => string} [options.structOf] struct an export's properties are read with (default: its class)
 * @param {(entry, index) => string} [options.memberKind] 13.40 kind of an imported script member (Function, …)
 * @param {(entry) => string|null} [options.retype] native 13.40 class ("/Script/Module.Class") an export is written as,
 *   for an instance of a source-only class (a blueprint notify becomes its native ancestor); its archetype becomes
 *   that class's default object
 * @param {Record<string, string>} [options.renameExports] new names of source exports, by their source name
 * @param {object[]} [options.generatedExports] native { name, classPath, outer, node } exports. References use
 *   source package indices, with generated exports numbered immediately after the source export table.
 */
function convertPackage({ source, sourceBulk = {}, template, mappings, schema13, targetHasPackage = () => true, substitutes = {},
  rules = {}, tails = {}, dropClasses = {}, structOf = e => e.className.split('.').pop(), memberKind = () => null, droppedTags = new Set(),
  tolerateUnresolved = false, requireAllImports = true, allowUE5 = false, retype = () => null, substituteClasses = {}, generatedExports = [], serializeLast = [], renameExports = {} }) {
  const pkg = parsePackage(source);
  // A package standing in for one the source build lacks takes that package's object names.
  for (const e of pkg.exports) if (Object.hasOwn(renameExports, e.name)) e.name = renameExports[e.name];
  if (pkg.summary.format === 'ue5' && !allowUE5) throw Error('UE5 native asset conversion needs explicit UE5 tail converters');
  const resolved = resolveImports(pkg);
  // An import the source build cannot resolve stops the package, unless the caller knows its references are not read
  // (`tolerateUnresolved`: they become null).
  if (resolved.unresolved.length && requireAllImports && !tolerateUnresolved) throw Error('Unresolved source imports: ' + resolved.unresolved.join(', '));

  // Imports are added when first referenced, so dropped references leave no
  // import behind for the loader to look for.
  const names = new NameTable(), kinds = schema13.__kinds || {}, imports = new ImportTable(names, substitutes, scriptRelocations(kinds), substituteClasses);
  const importPosition = new Map(pkg.imports.map((id, i) => [id, i]));
  // An import used as an export's archetype has that export's class.
  const archetypeClass = new Map(pkg.exports.filter(e => importPosition.has(e.tmpl) && importPosition.has(e.cls))
    .map(e => [importPosition.get(e.tmpl), resolved.imports[importPosition.get(e.cls)]?.path]));
  const importIndices = new Map();
  const importIndex = i => {
    if (!importIndices.has(i)) {
      const entry = resolved.imports[i];
      if (!entry) { if (tolerateUnresolved) return 0; throw Error('Unresolved source import ' + i + ' (0x' + pkg.imports[i].toString(16) + ')'); }
      const kind = entry.script ? memberKind(entry, i) : null;
      importIndices.set(i, imports.resolved(kind ? { ...entry, memberKind: kind } : entry, kinds, archetypeClass.get(i)));
    }
    return importIndices.get(i);
  };
  // 1-based 17.40 export index → 13.40 export index, 0 for dropped exports.
  const className = e => e.className.split('.').pop();
  // A dropped export takes the exports it owns (outer chain) with it: left behind, they would collide by name.
  const droppedExports = new Set(pkg.exports.flatMap((e, i) => dropClasses[className(e)] ? [i] : []));
  for (let changed = droppedExports.size > 0; changed;) {
    changed = false;
    pkg.exports.forEach((e, i) => {
      const outer = e.outer !== undefined && indexType(e.outer) === 0 ? Number(indexValue(e.outer)) : -1;
      if (!droppedExports.has(i) && droppedExports.has(outer)) { droppedExports.add(i); changed = true; }
    });
  }
  const kept = pkg.exports.map((e, i) => ({ e, i })).filter(({ i }) => !droppedExports.has(i));
  const exportIndex = new Map(kept.map(({ i }, position) => [i + 1, position + 1]));
  generatedExports.forEach((_, i) => exportIndex.set(pkg.exports.length + i + 1, kept.length + i + 1));
  const objectIndex = id => {
    switch (indexType(id)) {
      case 0: return exportIndex.get(Number(indexValue(id)) + 1) || 0;
      case 3: return 0;
      default:
        if (!importPosition.has(id)) throw Error('Export refers to an object outside the import map: 0x' + id.toString(16));
        return importIndex(importPosition.get(id));
    }
  };
  /** A package index of the 17.40 data (< 0 import, > 0 export) as a 13.40 index; recorded as a dependency. */
  let references = new Set();
  const reference = index => {
    const target = index < 0 ? importIndex(-index - 1) : exportIndex.get(index) || 0;
    if (target) references.add(target);
    return target;
  };
  const missingPackages = new Set();
  const isMissingImport = index => {
    const packagePath = index < 0 && resolved.imports[-index - 1]?.packagePath;
    if (!packagePath || targetHasPackage(packagePath)) return false;
    missingPackages.add(packagePath);
    return true;
  };

  /** A 13.40 import of an object the 17.40 package does not reference ("/Game/A/B.B" of class "/Script/Pkg.Class"),
   *  recorded as a dependency of the export being written. */
  const importObject = (objectPath, classPath) => {
    const [packagePath, name] = objectPath.split('.'), [classPackage, className] = classPath.split('.');
    const index = imports.add(classPackage, className, imports.package(packagePath), name);
    references.add(index);
    return index;
  };
  const context = { pkg, resolved, isMissingImport, export: null, reference, importObject, names, objectIndex };
  const ruleSet = Object.fromEntries(Object.entries(rules).map(([struct, rule]) => [struct, (properties, writer) => rule(properties, writer, context)]));
  const writer = new TaggedWriter({ names, mappings, rules: ruleSet, reference, schema: struct => schema13[struct]?.properties || null, targetEnums: schema13.__enums || null, droppedTags });
  const nativeIndices = (nativeClass, exportName) => {
    const [module, name] = nativeClass.split('.');
    if (kinds[nativeClass] !== 'Class') throw Error(`${exportName}: ${nativeClass} is not a 13.40 class`);
    const outer = imports.package(module);
    return [imports.add('/Script/CoreUObject', 'Class', outer, name), imports.add(module, name, outer, 'Default__' + name)];
  };

  const RF_TEMPLATE = 0x10 | 0x20;                              // RF_ClassDefaultObject | RF_ArchetypeObject
  const isTemplate = e => {
    for (let current = e; current; current = indexType(current.outer) === 0 ? pkg.exports[Number(indexValue(current.outer))] : null)
      if (current.flags & RF_TEMPLATE) return true;
    return false;
  };
  let bulkParts = [], bulkSize = 0;
  const exports = Array(kept.length);
  const deferred = new Set(serializeLast);
  const serializationOrder = deferred.size ? kept.filter(({ e }) => !deferred.has(className(e)))
    .concat(kept.filter(({ e }) => deferred.has(className(e)))) : kept;
  for (const { e, i } of serializationOrder) {
    const cursor = new Cursor(source, pkg.names, e.dataOffset), end = e.dataOffset + e.serialSize;
    references = new Set(); context.export = e;
    const properties = writer.writeStruct(readStruct(cursor, mappings, structOf(e)));
    // UObject::Serialize writes the object GUID flag only for objects that are not templates (class default
    // objects, archetypes and what they own).
    const guidFlag = isTemplate(e) ? Buffer.alloc(0) : int32(cursor.i32());
    const tail = tails[className(e)];
    let converted = tail ? tail(cursor, { mappings, writer, end, export: e, source, sourceBulk, names, reference, context }) : Buffer.alloc(0);
    if (cursor.at !== end) throw Error(className(e) + ' ' + e.name + ' has ' + (end - cursor.at) + ' unconverted native bytes');
    if (Buffer.isBuffer(converted)) converted = { data: converted };
    const prefix = properties.length + guidFlag.length;
    const fixups = (converted.fixups || []).map(f => ({ ...f, at: f.at + prefix, value: f.kind === 'bulkOffset' ? f.value + bulkSize : f.kind === 'exportOffset' ? f.value + prefix : f.value }));
    if (converted.bulk?.length) { bulkParts.push(converted.bulk); bulkSize += converted.bulk.length; }

    const nativeClass = retype(e);
    const [classIndex, templateIndex] = nativeClass ? nativeIndices(nativeClass, e.name) : [objectIndex(e.cls), objectIndex(e.tmpl)];
    const outerIndex = objectIndex(e.outer), superIndex = objectIndex(e.sup);
    const filter = source[pkg.summary.exportOff + i * EXPORT_ENTRY + FILTER_FLAGS_AT];
    names.fname(e.name);
    references.delete(exportIndex.get(i + 1));
    exports[exportIndex.get(i + 1) - 1] = {
      name: e.name, classIndex, superIndex, templateIndex, outerIndex, flags: e.flags,
      notForClient: !!(filter & NOT_FOR_CLIENT), notForServer: !!(filter & NOT_FOR_SERVER), isAsset: outerIndex === 0,
      data: Buffer.concat([properties, guidFlag, converted.data]), fixups,
      // Native EDL pattern: create what the data refers to before serializing
      // it; class and archetype, then the outer, before creating it.
      dependencies: [[], [...references], [classIndex, templateIndex, superIndex].filter(Boolean), outerIndex ? [outerIndex] : []],
    };
  }
  if (generatedExports.length) {
    const enums = Object.fromEntries(Object.entries(schema13.__enums).map(([name, entries]) =>
      [name, Object.fromEntries(entries.map(entry => [entry.value, entry.name]))]));
    const nativeWriter = new TaggedWriter({ names, mappings: { enums }, reference, schema: struct => schema13[struct]?.properties,
      targetEnums: schema13.__enums });
    for (const { name, classPath, outer, node } of generatedExports) {
      references = new Set();
      const [classIndex, templateIndex] = nativeIndices(classPath, name), outerIndex = exportIndex.get(outer);
      if (!outerIndex) throw Error(`${name}: missing outer export ${outer}`);
      const data = Buffer.concat([nativeWriter.writeStruct(node), Buffer.alloc(4)]);
      names.fname(name);
      exports.push({ name, classIndex, templateIndex, outerIndex, flags: 8, data,
        dependencies: [[], [...references], [classIndex, templateIndex], [outerIndex]] });
    }
  }

  // An object whose class or archetype is another export is created after that export is serialized (its third
  // group). That export must not in turn wait for it: a class never lists its default object, which would make
  // the loader's event graph a cycle.
  exports.forEach((e, i) => {
    const self = i + 1, instances = new Set(exports.map((x, j) => x.classIndex === self || x.templateIndex === self ? j + 1 : 0).filter(Boolean));
    e.dependencies = e.dependencies.map((group, g) => g < 2 ? group.filter(index => !instances.has(index)) : group);
  });
  const result = writeLegacyPackage({ template, names: names.names, imports: imports.entries, exports, bulk: Buffer.concat(bulkParts) });
  return { ...result, report: { exports: exports.length, imports: imports.entries.length, names: names.names.length,
    dropped: Object.fromEntries(writer.dropped), droppedSet: [...writer.droppedSet], droppedValues: Object.fromEntries(writer.droppedValues), droppedGameplayTags: [...writer.droppedTagsMet], incompatible: Object.fromEntries(writer.incompatible), texts: writer.texts,
    gameplayTags: [...writer.gameplayTags], droppedCollectionPackages: [...missingPackages], missingSourcePackages: resolved.missingPackages } };
}

module.exports = { scriptRelocations, convertPackage, ImportTable };

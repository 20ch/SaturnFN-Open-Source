'use strict';
// Blueprint classes (AnimBlueprintGeneratedClass, BlueprintGeneratedClass and their UFunctions), 17.40 → 13.40.
// Their native data is UStruct serialization — super struct, children, FField properties, bytecode — then the
// function or class fields; both builds lay it out the same way, so converting it means remapping every name,
// package index and property path, including those inside the bytecode (lib/kismet.js).
//
// A class's default object is serialized with the class's own properties: classSchemas() builds, from the class's
// FField list, the 17.40 schema its unversioned data is read with and the 13.40 one its tagged data is checked
// against. 17.40 anim blueprints copy node inputs through a PropertyAccess library; 13.40 (UE 4.25) reads one
// FExposedValueCopyRecord per copy: copyRecords() translates the first into the second.
const { readBytecode, rewriteBytecode, adaptNativeCalls, memorySize } = require('./kismet'), { applyShims } = require('./native-shims');

const int32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const uint32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const FUNC_NET = 0x40;
const OBJECT_FIELDS = new Set(['ObjectProperty', 'WeakObjectProperty', 'LazyObjectProperty', 'SoftObjectProperty', 'InterfaceProperty']);
const CLASS_FIELDS = new Set(['ClassProperty', 'SoftClassProperty']);
const DELEGATE_FIELDS = new Set(['DelegateProperty', 'MulticastDelegateProperty', 'MulticastInlineDelegateProperty', 'MulticastSparseDelegateProperty']);
const PLAIN_FIELDS = new Set(['IntProperty', 'FloatProperty', 'NameProperty', 'StrProperty', 'TextProperty', 'Int64Property', 'UInt32Property',
  'DoubleProperty', 'Int8Property', 'Int16Property', 'UInt16Property', 'UInt64Property']);

/** One FProperty as FField::SerializeSingleField writes it (its type name, then its data); null for None. */
function readField(cursor, type = cursor.name()) {
  if (type === 'None') return null;
  const f = { type, name: cursor.name(), flags: cursor.modernSoftPaths ? 0 : cursor.u32(), arrayDim: cursor.i32(), elementSize: cursor.i32(), propertyFlags: cursor.u64(),
    repIndex: cursor.u16(), repNotify: cursor.name(), repCondition: cursor.u8() };
  if (OBJECT_FIELDS.has(type)) f.propertyClass = cursor.object();
  else if (CLASS_FIELDS.has(type)) { f.propertyClass = cursor.object(); f.metaClass = cursor.object(); }
  else if (type === 'StructProperty') f.struct = cursor.object();
  else if (type === 'ByteProperty') f.enum = cursor.object();
  else if (type === 'EnumProperty') { f.enum = cursor.object(); f.underlying = readField(cursor); }
  else if (type === 'ArrayProperty' || type === 'SetProperty') f.inner = readField(cursor);
  else if (type === 'MapProperty') { f.key = readField(cursor); f.value = readField(cursor); }
  else if (type === 'BoolProperty') f.bool = cursor.take(6);
  else if (DELEGATE_FIELDS.has(type)) f.signature = cursor.object();
  else if (type === 'FieldPathProperty') f.fieldClass = cursor.name();
  else if (!PLAIN_FIELDS.has(type)) throw Error('Unsupported blueprint property type ' + type);
  return f;
}

/** The same FProperty for 13.40, through `map` ({ name(text) → 8-byte FName, object(index) → 13.40 index }). */
function writeField(f, map) {
  if (!f) return map.name('None');
  const head = Buffer.alloc(12), flags = Buffer.alloc(8), rep = Buffer.alloc(2);
  head.writeUInt32LE(f.flags >>> 0, 0); head.writeInt32LE(f.arrayDim, 4); head.writeInt32LE(f.elementSize, 8);
  flags.writeBigUInt64LE(f.propertyFlags); rep.writeUInt16LE(f.repIndex);
  const parts = [map.name(f.type), map.name(f.name), head, flags, rep, map.name(f.repNotify), Buffer.from([f.repCondition])];
  if (OBJECT_FIELDS.has(f.type)) parts.push(int32(map.object(f.propertyClass)));
  else if (CLASS_FIELDS.has(f.type)) parts.push(int32(map.object(f.propertyClass)), int32(map.object(f.metaClass)));
  else if (f.type === 'StructProperty') parts.push(int32(map.object(f.struct)));
  else if (f.type === 'ByteProperty') parts.push(int32(map.object(f.enum)));
  else if (f.type === 'EnumProperty') parts.push(int32(map.object(f.enum)), writeField(f.underlying, map));
  else if (f.type === 'ArrayProperty' || f.type === 'SetProperty') parts.push(writeField(f.inner, map));
  else if (f.type === 'MapProperty') parts.push(writeField(f.key, map), writeField(f.value, map));
  else if (f.type === 'BoolProperty') parts.push(f.bool);
  else if (DELEGATE_FIELDS.has(f.type)) parts.push(int32(map.object(f.signature)));
  else if (f.type === 'FieldPathProperty') parts.push(map.name(f.fieldClass));
  return Buffer.concat(parts);
}

/** UStruct::Serialize after the object part: super, children, properties, bytecode. */
function readStructNative(cursor) {
  const superStruct = cursor.object();
  const children = Array.from({ length: cursor.i32() }, () => cursor.object());
  const fields = Array.from({ length: cursor.i32() }, () => readField(cursor));
  const memorySize = cursor.i32(), storageSize = cursor.i32(), code = Buffer.from(cursor.take(storageSize));
  return { superStruct, children, fields, memorySize, code, bytecode: readBytecode(code) };
}

/** The remapping a converted package's tails use: names through its name table, indices through `reference`. */
function remapper({ names, reference }, sourceNames) {
  const sourceName = ({ index, number }) => (sourceNames[index] ?? `#${index}`) + (number ? `_${number - 1}` : '');
  return {
    name: text => names.fname(text),
    object: index => reference(index),
    // Bytecode references carry raw 17.40 name indices.
    bytecode: { name: ref => names.fname(sourceName(ref)), object: index => reference(index),
      field: ref => ({ names: ref.names.map(n => names.fname(sourceName(n))), owner: reference(ref.owner) }) },
  };
}

function writeStructNative(native, map) {
  return Buffer.concat([int32(map.object(native.superStruct)), int32(native.children.length), ...native.children.map(c => int32(map.object(c))),
    int32(native.fields.length), ...native.fields.map(f => writeField(f, map)),
    int32(native.memorySize), int32(native.code.length), rewriteBytecode(native.code, native.bytecode, map.bytecode)]);
}

/** 13.40 native function signatures from the client's reflection dump (MacReflectProbe schema-dump, kind Function):
 *  function path → its parameters in order, without the return value. */
function loadNativeSignatures(file) {
  const signatures = new Map(), fs = require('node:fs');
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"kind":"Function"')) continue;
    const value = JSON.parse(line), parm = p => (BigInt('0x' + p.flags) & 0x80n) !== 0n, ret = p => (BigInt('0x' + p.flags) & 0x400n) !== 0n;
    // FName lookups ignore case: 17.40's KismetMathLibrary.Abs is 13.40's abs.
    signatures.set(value.path.toLowerCase(), { name: value.path.split(/[.:]/).pop(), params: value.properties.filter(p => parm(p) && !ret(p)).map(p => {
      // A const reference (CPF_ConstParm 0x2) also carries CPF_OutParm: it is an input.
      const flags = BigInt('0x' + p.flags); return { name: p.name, out: (flags & 0x100n) !== 0n && (flags & 0x2n) === 0n };
    }) });
  }
  return signatures;
}
/** The function's bytecode with its native calls rewritten to their 13.40 parameter lists (kismet.adaptNativeCalls).
 *  `signatures` maps a /Script/ function path to its 13.40 parameters; a native function 13.40 lacks is refused. */
function adaptCalls(native, { signatures, imports, names, report, functionIndex = 0, exports = [] }) {
  if (!signatures) return native;
  // Natives 13.40 lacks but that have a bytecode equivalent (lib/native-shims.js) are rewritten first; the function
  // then has another size, which its in-memory size follows.
  const pathOf = c => c.kind === 'object' && c.target.index < 0 ? imports[-c.target.index - 1]?.path : null;
  const shimmed = applyShims(native.code, native.bytecode, pathOf, { imports, names, functionIndex,
    library: { has: name => exports.some(e => e.name === name && /\.Function$/.test(e.className)), hasLocal: name => native.fields.some(f => f.name === name) } });
  if (shimmed) {
    const bytecode = readBytecode(shimmed.code);
    native = { ...native, code: shimmed.code, bytecode, memorySize: memorySize(bytecode, [0, shimmed.code.length]) };
    report?.push(...shimmed.shimmed.map(path => ({ function: path.split('.').pop(), shim: true })));
  }
  const before = memorySize(native.bytecode, [0, native.code.length]);
  const signatureOf = c => {
    if (c.kind !== 'object') return null;
    const path = imports[-c.target.index - 1]?.path;
    if (!path?.startsWith('/Script/')) return null;
    const signature = signatures.get(path.toLowerCase());
    if (!signature) throw Error(`native function ${path} does not exist in 13.40`);
    // Out arguments are locals named after the 17.40 function: CallFunc_<17.40 name>_<parameter>.
    return { ...signature, name: path.split(/[.:]/).pop() };
  };
  const localName = ([start]) => {
    if (native.code[start] !== 0x00 && native.code[start] !== 0x48) return null;
    const ref = native.bytecode.references.find(r => r.at === start + 1 && r.kind === 'field');
    return ref ? names[ref.names[0].index] + (ref.names[0].number ? '_' + (ref.names[0].number - 1) : '') : null;
  };
  const adapted = adaptNativeCalls(native.code, native.bytecode, { signatureOf, localName });
  if (adapted.code === native.code) return native;
  const bytecode = readBytecode(adapted.code);
  if (memorySize(bytecode, [0, adapted.code.length]) !== before) throw Error('rewritten native calls changed the bytecode memory size');
  report?.push(...adapted.audit);
  return { ...native, code: adapted.code, bytecode };
}

/** UFunction native data: the struct, then flags, the event graph function and its call offset. */
function convertFunctionTail(cursor, options) {
  const map = remapper(options, options.context.pkg.names), ctx = options.plan?.ctx;
  const { pkg } = options.context;
  const native = adaptCalls(readStructNative(cursor), { signatures: ctx?.nativeSignatures, imports: options.context.resolved.imports, names: pkg.names, report: ctx?.nativeCallChanges,
    functionIndex: pkg.exports.indexOf(options.export) + 1, exports: pkg.exports });
  const flags = cursor.u32();
  if (flags & FUNC_NET) throw Error(`${options.export.name}: networked blueprint functions are not converted yet`);
  const eventGraph = cursor.object(), eventGraphOffset = cursor.i32();
  return Buffer.concat([writeStructNative(native, map), uint32(flags), int32(map.object(eventGraph)), int32(eventGraphOffset)]);
}

/** UClass native data: the struct, the function map, flags, outer class, config name, interfaces, then a fixed
 *  trailer (deprecated script-order flag, a reserved word, a None name, the cooked flag) and the default object. */
function convertClassTail(cursor, options) {
  const map = remapper(options, options.context.pkg.names), native = readStructNative(cursor);
  // A field whose struct the conversion replaces (lib/anim-passthrough.js) declares the 13.40 struct's size.
  const sizes = options.plan?.fieldSizes;
  if (sizes) native.fields = native.fields.map(f => sizes[f.name] ? { ...f, elementSize: sizes[f.name] } : f);
  const parts = [writeStructNative(native, map)];
  const functions = cursor.i32(); parts.push(int32(functions));
  for (let i = 0; i < functions; i++) parts.push(map.name(cursor.name()), int32(map.object(cursor.object())));
  parts.push(uint32(cursor.u32()), int32(map.object(cursor.object())), map.name(cursor.name()));   // class flags, within, config
  const interfaces = cursor.i32(); parts.push(int32(interfaces));
  for (let i = 0; i < interfaces; i++) parts.push(int32(map.object(cursor.object())), int32(cursor.i32()), uint32(cursor.u32()));
  parts.push(uint32(cursor.u32()), uint32(cursor.u32()), map.name(cursor.name()), uint32(cursor.u32()), int32(map.object(cursor.object())));
  return Buffer.concat(parts);
}

/** UUserDefinedStruct native data: the struct, its flags, then its default instance — unversioned properties in
 *  17.40, tagged properties in 13.40 — read and written with the struct's own schema (registerSchemas). */
function convertUserStructTail(cursor, options) {
  const { readStruct } = require('./unversioned');
  const map = remapper(options, options.context.pkg.names), native = readStructNative(cursor), flags = cursor.u32();
  const defaults = options.writer.writeStruct(readStruct(cursor, options.mappings, options.export.name));
  return Buffer.concat([writeStructNative(native, map), uint32(flags), defaults]);
}

/** A 17.40 FField as a usmap field, for reading unversioned data with it. `structName(index)` names a struct or
 *  enum import. */
function usmapField(f, structName) {
  const field = { type: f.type };
  if (f.type === 'StructProperty') field.struct = structName(f.struct);
  if (f.type === 'ByteProperty' && f.enum) field.enum = structName(f.enum);
  if (f.type === 'EnumProperty') { field.enum = structName(f.enum); field.inner = usmapField(f.underlying, structName); }
  if (f.type === 'ArrayProperty' || f.type === 'SetProperty') field.inner = usmapField(f.inner, structName);
  if (f.type === 'MapProperty') { field.inner = usmapField(f.key, structName); field.value = usmapField(f.value, structName); }
  return field;
}

/** For every class (or user struct) a package defines: its name, its super's name and its fields. */
function classSchemas(pkg, source, mappings, resolved) {
  const { Cursor, readStruct } = require('./unversioned');
  const structName = index => index < 0 ? resolved.imports[-index - 1]?.name : index > 0 ? pkg.exports[index - 1].name : null;
  return pkg.exports.filter(e => /\.(?:AnimBlueprintGeneratedClass|BlueprintGeneratedClass|UserDefinedStruct)$/.test(e.className)).map(e => {
    const cursor = new Cursor(source, pkg.names, e.dataOffset);
    readStruct(cursor, mappings, e.className.split('.').pop()); cursor.i32();
    const native = readStructNative(cursor);
    return { name: e.name, superName: structName(native.superStruct), superIndex: native.superStruct, fields: native.fields, structName,
      importOf: index => index < 0 ? resolved.imports[-index - 1] : null };
  });
}

/** The same for a 13.40 legacy package (lib/tagged.js load): the classes and structs it defines, with 13.40 fields. */
function targetClassSchemas(pkg) {
  const { Cursor } = require('./unversioned');
  const structName = index => index < 0 ? pkg.imports[-index - 1]?.name : index > 0 ? pkg.exports[index - 1].name : null;
  return pkg.exports.filter(e => /^(?:AnimBlueprintGeneratedClass|BlueprintGeneratedClass|UserDefinedStruct)$/.test(e.className)).map(e => {
    const native = readStructNative(new Cursor(pkg.body, pkg.names, e.propsEnd + 4));
    return { name: e.name, superName: structName(native.superStruct), fields: native.fields, structName };
  });
}

/** The fields nested in a field's containers, the field included. */
const nestedFields = f => f ? [f, ...[f.inner, f.key, f.value, f.underlying].flatMap(nestedFields)] : [];

/** The schemas (classSchemas) of the blueprint classes and user structs that `classes` derive from or use from
 *  other packages, followed recursively: unversioned data of those types can only be read with their own fields.
 *  `load(packagePath)` returns { pkg, source, resolved } for a 17.40 package. */
function dependencySchemas(classes, mappings, load, seen = new Set(classes.map(c => c.name))) {
  const found = [];
  const follow = (c, index) => {
    const name = c.structName(index), imported = c.importOf(index);
    if (!name || mappings.structs[name] || seen.has(name) || !imported?.packagePath?.startsWith('/Game/')) return;
    seen.add(name);
    const { pkg, source, resolved } = load(imported.packagePath), more = classSchemas(pkg, source, mappings, resolved);
    found.push(...more.map(m => ({ ...m, packagePath: imported.packagePath })));
    for (const m of more) visit(m);
  };
  const visit = c => {
    if (c.superIndex) follow(c, c.superIndex);
    for (const f of c.fields.flatMap(nestedFields)) if (f.type === 'StructProperty') follow(c, f.struct);
  };
  classes.forEach(visit);
  return found;
}

/** Copies of the 17.40 mappings and the 13.40 schema with `classes` (classSchemas) added: own fields first, then
 *  the super's properties, the order unversioned and tagged data follow. A class 13.40 already has natively is
 *  described for 13.40 by its own fields there (`targetClasses`, targetClassSchemas); the others are ported as
 *  they are in 17.40. */
function registerSchemas(classes, mappings, schema13, targetClasses = []) {
  const structs = { ...mappings.structs }, target = { ...schema13 };
  for (const c of classes) {
    const props = {}; let index = 0;
    for (const f of c.fields) for (let i = 0; i < f.arrayDim; i++, index++) props[index] = { index, name: f.name, ...usmapField(f, c.structName) };
    structs[c.name] = { name: c.name, super: c.superName, count: index, props };
  }
  const definitions = new Map([...classes, ...targetClasses].map(c => [c.name, c]));
  const define = name => {
    if (target[name] && !definitions.has(name)) return target[name];
    const c = definitions.get(name); if (!c) return null;
    definitions.delete(name);
    const own = Object.fromEntries(c.fields.map(f => [f.name, { type: f.type, owner: c.name, size: f.elementSize, arrayDim: f.arrayDim, field: usmapField(f, c.structName) }]));
    return (target[name] = { path: null, kind: 'Class', super: c.superName, properties: { ...own, ...((c.superName && define(c.superName))?.properties || {}) } });
  };
  for (const name of [...definitions.keys()]) define(name);
  return { mappings: { ...mappings, structs }, schema13: target };
}

/** The segments of a 17.40 property access path: [{ Name, Struct, Property: { path, owner }, ArrayIndex, Flags }]. */
function accessPath(library, path) {
  return library.PathSegments.slice(path.PathSegmentStartIndex, path.PathSegmentStartIndex + path.PathSegmentCount);
}

/** The 13.40 FExposedValueCopyRecord list of one exposed value handler. `library` and `handler` are plain values of
 *  the 17.40 PropertyAccessLibrary and ExposedValueHandler; `sizeOf(ownerIndex, propertyName)` gives a node
 *  property's element size in 13.40; `classIndex` is the anim blueprint class (owner of its member variables). */
function copyRecords(library, handler, { sizeOf, classIndex, postCopyName }) {
  const node = handler.ValueHandlerNodeProperty.path[0], unbatched = library.CopyBatches?.Copies || [];
  return (handler.CopyRecords || []).flatMap(record => {
    const copy = unbatched[record.CopyIndex];
    if (!copy) throw Error(`exposed input ${node}: copy ${record.CopyIndex} is not an unbatched internal copy`);
    if (!['Plain', 'Bool', 'Struct', 'Object', 'Name', 'Complex'].includes(String(copy.Type).split('::').pop())) throw Error(`exposed input ${node}: copy type ${copy.Type} has no 13.40 form`);
    const source = accessPath(library, library.SrcPaths[copy.AccessIndex]);
    if (!source.length || source.length > 2 || source.some(s => s.Function)) throw Error(`exposed input ${node}: source path ${source.map(s => s.Name).join('.')} has no 13.40 form`);
    const records = [];
    for (let d = copy.DestAccessStartIndex; d < copy.DestAccessEndIndex; d++) {
      const dest = accessPath(library, library.DestPaths[d]);
      // Destination: a member of this handler's node (node.Member), or of the instance itself (Member).
      const onNode = dest.length === 2 && dest[0].Name === node, onInstance = dest.length === 1;
      if (!onNode && !onInstance) throw Error(`exposed input ${node}: destination ${dest.map(s => s.Name).join('.')} has no 13.40 form`);
      const member = dest[dest.length - 1];
      records.push({
        SourcePropertyName: source[0].Name, SourceSubPropertyName: source[1]?.Name ?? 'None', SourceArrayIndex: Math.max(0, source[source.length - 1].ArrayIndex),
        bInstanceIsTarget: onInstance, PostCopyOperation: postCopyName(record.PostCopyOperation),
        DestProperty: { path: [member.Name], owner: member.Property.owner }, DestArrayIndex: Math.max(0, member.ArrayIndex),
        Size: sizeOf(member.Property.owner, member.Name),
        CachedSourceProperty: { path: [source[0].Name], owner: classIndex },
        CachedSourceStructSubProperty: source[1] ? { path: [source[1].Name], owner: source[1].Property.owner } : { path: [], owner: 0 },
      });
    }
    return records;
  });
}

module.exports = { loadNativeSignatures, adaptCalls, readField, writeField, readStructNative, writeStructNative, convertFunctionTail, convertClassTail, convertUserStructTail, classSchemas, targetClassSchemas, dependencySchemas, registerSchemas, usmapField, copyRecords, accessPath };

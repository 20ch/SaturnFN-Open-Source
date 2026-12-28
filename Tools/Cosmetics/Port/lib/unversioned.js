'use strict';
// Typed reader for UE4 unversioned property serialization (zen packages).
//
// Unlike readprops.js, which returns plain values for the assets it already
// converts, this keeps every property's type next to its value so the tree can
// be written back as 13.40 tagged properties. Structs that the engine writes
// with a native serializer have explicit binary readers below; anything else
// unknown fails loudly instead of being skipped.
const { schema } = require('./usmap');

class Cursor {
  constructor(buffer, names, at = 0) {
    this.buffer = buffer; this.names = names; this.at = at;
    this.largeWorldCoordinates = buffer.ioStore?.container.toc.version >= 4;
    this.modernSoftPaths = buffer.ioStore?.container.toc.version >= 10;
    // UE5.3+ (32.11, TOC v8) already writes soft paths as a top-level asset path (package and asset names) + UTF-8 sub-path.
    this.topLevelSoftPaths = buffer.ioStore?.container.toc.version >= 8;
  }
  take(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || this.at + bytes > this.buffer.length)
      throw Error('Truncated unversioned data at ' + this.at);
    const slice = this.buffer.subarray(this.at, this.at + bytes);
    this.at += bytes;
    return slice;
  }
  u8() { return this.take(1)[0]; }
  i8() { return this.take(1).readInt8(); }
  u16() { return this.take(2).readUInt16LE(); }
  i16() { return this.take(2).readInt16LE(); }
  u32() { return this.take(4).readUInt32LE(); }
  i32() { return this.take(4).readInt32LE(); }
  u64() { return this.take(8).readBigUInt64LE(); }
  i64() { return this.take(8).readBigInt64LE(); }
  f32() { return this.take(4).readFloatLE(); }
  f64() { return this.take(8).readDoubleLE(); }
  name() {
    const index = this.u32() & 0x3fffffff, number = this.u32();
    if (this.names[index] === undefined) throw Error('Invalid name index ' + index + ' at ' + (this.at - 8));
    return number ? this.names[index] + '_' + (number - 1) : this.names[index];
  }
  string() {
    const length = this.i32();
    if (!length) return '';
    if (Math.abs(length) > 1 << 20) throw Error('Invalid FString length at ' + (this.at - 4));
    return length < 0 ? this.take(-length * 2).toString('utf16le').slice(0, -1) : this.take(length).toString('utf8').slice(0, -1);
  }
  utf8String() {
    const length = this.i32();
    if (length < 0 || length > 1 << 20) throw Error('Invalid UTF-8 string length at ' + (this.at - 4));
    return this.take(length).toString('utf8').replace(/\0$/, '');
  }
  softPath() {
    const packageName = this.name();
    if (!this.topLevelSoftPaths) return { assetPathName: packageName, subPathString: this.string() };
    const assetName = this.name();
    return { assetPathName: packageName === 'None' || assetName === 'None' ? packageName : packageName + '.' + assetName,
      subPathString: this.utf8String() };
  }
  /** FPackageIndex: < 0 import, > 0 export (1-based), 0 null. */
  object() { return this.i32(); }
}

const vector = c => ({ x: c.f32(), y: c.f32(), z: c.f32() });
const vector4 = c => ({ x: c.f32(), y: c.f32(), z: c.f32(), w: c.f32() });
const real = c => c.largeWorldCoordinates ? c.f64() : c.f32();
const worldVector = c => ({ x: real(c), y: real(c), z: real(c) });
const worldVector4 = c => ({ ...worldVector(c), w: real(c) });
function perQuality(cursor, read) {
  const cooked = cursor.u32(), value = read(), count = cursor.i32();
  if (count < 0 || count > 1024) throw Error('Invalid per-quality property count');
  return { cooked, value, perQuality: Array.from({ length: count }, () => [cursor.i32(), read()]) };
}
function perPlatform(cursor, read) {
  const cooked = cursor.u32(), value = read();
  if (!cursor.modernSoftPaths || cooked) return { cooked, value };
  const overrides = readItems(cursor, () => ({ platform: cursor.name(), value: read() }));
  return { cooked, value, overrides };
}

/** Structs serialized natively (WithSerializer / immutable binary layout). */
const NATIVE_STRUCTS = {
  Vector: worldVector,
  Rotator: c => ({ pitch: real(c), yaw: real(c), roll: real(c) }),
  Vector2D: c => ({ x: real(c), y: real(c) }),
  Vector4: worldVector4,
  Quat: worldVector4,
  Plane: worldVector4,
  Vector2f: c => ({ x: c.f32(), y: c.f32() }),
  Vector3f: vector,
  Vector4f: vector4,
  Quat4f: vector4,
  Rotator3f: c => ({ pitch: c.f32(), yaw: c.f32(), roll: c.f32() }),
  LinearColor: c => ({ r: c.f32(), g: c.f32(), b: c.f32(), a: c.f32() }),
  Color: c => ({ b: c.u8(), g: c.u8(), r: c.u8(), a: c.u8() }),
  IntPoint: c => ({ x: c.i32(), y: c.i32() }),
  IntVector2: c => ({ x: c.i32(), y: c.i32() }),
  IntVector: c => ({ x: c.i32(), y: c.i32(), z: c.i32() }),
  Box: c => ({ min: worldVector(c), max: worldVector(c), isValid: c.u8() }),
  Box2D: c => ({ min: { x: real(c), y: real(c) }, max: { x: real(c), y: real(c) }, isValid: c.u8() }),
  Matrix: c => Array.from({ length: 16 }, () => real(c)),
  Guid: c => c.take(16).toString('hex'),
  FrameNumber: c => c.i32(),
  DateTime: c => c.i64().toString(),
  Timespan: c => c.i64().toString(),
  SoftObjectPath: c => c.softPath(),
  GameplayTagContainer: c => Array.from({ length: c.i32() }, () => c.name()),
  // FPerPlatformProperty: a 4-byte "cooked" bool, then the default value (cooked data has no per-platform map).
  PerPlatformFloat: c => perPlatform(c, () => c.f32()),
  PerPlatformInt: c => perPlatform(c, () => c.i32()),
  PerPlatformBool: c => perPlatform(c, () => c.u32()),
  PerQualityLevelInt: c => perQuality(c, () => c.i32()),
  PerQualityLevelFloat: c => perQuality(c, () => c.f32()),
  SmartName: c => c.name(),
  // A mesh sampling region (Niagara): triangles, vertices, bones, then an area-weighted triangle sampler.
  SkeletalMeshSamplingRegionBuiltData: c => { const start = c.at; for (let i = 0; i < 3; i++) c.take(c.i32() * 4); c.take(c.i32() * 4); c.take(c.i32() * 4); c.take(4);
    return { raw: Buffer.from(c.buffer.subarray(start, c.at)) }; },
  // FKeyHandleMap (a rich curve's key handles) serializes only into the undo buffer: nothing in cooked data.
  KeyHandleMap: () => ({}),
  // FSkeletalMeshAreaWeightedTriangleSampler: probabilities, alias table, total weight. Same bytes in both builds.
  SkeletalMeshSamplingLODBuiltData: c => { const start = c.at; c.take(c.i32() * 4); c.take(c.i32() * 4); c.take(4); return { raw: Buffer.from(c.buffer.subarray(start, c.at)) }; },
  SoftClassPath: c => c.softPath(),
  RichCurveKey: c => ({ interpMode: c.u8(), tangentMode: c.u8(), tangentWeightMode: c.u8(), time: c.f32(), value: c.f32(),
    arriveTangent: c.f32(), leaveTangent: c.f32(), arriveTangentWeight: c.f32(), leaveTangentWeight: c.f32() }),
  SimpleCurveKey: c => ({ time: c.f32(), value: c.f32() }),
  // 17.40 keeps a handle into the global type registry; its serializer
  // writes the full type definition, which 13.40 stores inline as TypeDef.
  NiagaraTypeDefinitionHandle: (c, mappings) => readStruct(c, mappings, 'NiagaraTypeDefinition'),
  NiagaraVariableBase: (c, mappings) => niagaraVariable(c, mappings),
  NiagaraVariableWithOffset: (c, mappings) => ({ ...niagaraVariable(c, mappings), offset: c.i32() }),
  NiagaraVariable: (c, mappings) => ({ ...niagaraVariable(c, mappings), data: c.take(c.i32()).toString('hex') }),
  // FExpressionInput::Serialize and its typed material inputs (UMaterial).
  ExpressionInput: expressionInput,
  MaterialAttributesInput: expressionInput,
  ScalarMaterialInput: c => ({ ...expressionInput(c), useConstant: !!c.i32(), constant: c.f32() }),
  ColorMaterialInput: c => ({ ...expressionInput(c), useConstant: !!c.i32(), constant: { b: c.u8(), g: c.u8(), r: c.u8(), a: c.u8() } }),
  VectorMaterialInput: c => ({ ...expressionInput(c), useConstant: !!c.i32(), constant: vector(c) }),
  Vector2MaterialInput: c => ({ ...expressionInput(c), useConstant: !!c.i32(), constant: { x: c.f32(), y: c.f32() } }),
};

function expressionInput(cursor) {
  return { outputIndex: cursor.i32(), inputName: cursor.name(), mask: cursor.i32(), maskR: cursor.i32(), maskG: cursor.i32(), maskB: cursor.i32(), maskA: cursor.i32(), expressionName: cursor.name() };
}

/** FNiagaraVariableBase::Serialize: the name, then the type definition. */
function niagaraVariable(cursor, mappings) {
  return { name: cursor.name(), typeDef: readStruct(cursor, mappings, 'NiagaraTypeDefinition') };
}

/** Unversioned header: fragments of (skip, count, hasZeroes), then a bitmask
 * marking which of the "maybe zero" properties are default-zero. */
function readHeader(cursor) {
  const fragments = [];
  let zeroCount = 0;
  for (;;) {
    const packed = cursor.u16();
    const fragment = { skip: packed & 0x7f, hasZeroes: !!(packed & 0x80), count: packed >> 9 };
    fragments.push(fragment);
    if (fragment.hasZeroes) zeroCount += fragment.count;
    if (packed & 0x100) break;
  }
  const maskBytes = !zeroCount ? 0 : zeroCount <= 8 ? 1 : zeroCount <= 16 ? 2 : Math.ceil(zeroCount / 32) * 4;
  return { fragments, zeroMask: maskBytes ? cursor.take(maskBytes) : null };
}

function zeroValue(field) {
  switch (field.type) {
    case 'ArrayProperty': case 'SetProperty': case 'MapProperty': return [];
    case 'StructProperty': return null;
    case 'NameProperty': return 'None';
    case 'StrProperty': return '';
    case 'BoolProperty': return false;
    case 'SoftObjectProperty': case 'SoftClassProperty': return { assetPathName: 'None', subPathString: '' };
    default: return 0;
  }
}

function readValue(cursor, mappings, field) {
  switch (field.type) {
    case 'BoolProperty': return !!cursor.u8();
    case 'ByteProperty': return cursor.u8();
    case 'Int8Property': return cursor.i8();
    case 'Int16Property': return cursor.i16();
    case 'UInt16Property': return cursor.u16();
    case 'IntProperty': return cursor.i32();
    case 'UInt32Property': return cursor.u32();
    case 'Int64Property': return cursor.i64().toString();
    case 'UInt64Property': return cursor.u64().toString();
    case 'FloatProperty': return cursor.f32();
    case 'DoubleProperty': return cursor.f64();
    case 'NameProperty': return cursor.name();
    case 'StrProperty': return cursor.string();
    case 'Utf8StrProperty': case 'VerseStringProperty': return cursor.utf8String();
    case 'TextProperty': return readText(cursor);
    // FFieldPath: the property's path of names from its owner struct, then that owner (a package index).
    case 'FieldPathProperty': return { path: readItems(cursor, () => cursor.name()), owner: cursor.object() };
    case 'ObjectProperty': case 'ClassProperty': case 'WeakObjectProperty': case 'InterfaceProperty': return cursor.object();
    case 'SoftObjectProperty': case 'SoftClassProperty': return NATIVE_STRUCTS.SoftObjectPath(cursor);
    case 'EnumProperty': {
      const raw = readValue(cursor, mappings, field.inner);
      return { raw, name: mappings.enums[field.enum]?.[raw] ?? null };
    }
    case 'StructProperty': return readStruct(cursor, mappings, field.struct);
    case 'ArrayProperty': return readItems(cursor, () => readValue(cursor, mappings, field.inner));
    case 'OptionalProperty': {
      const isSet = cursor.u32();
      if (isSet > 1) throw Error('Invalid optional property presence at ' + (cursor.at - 4));
      return isSet ? readValue(cursor, mappings, field.inner) : null;
    }
    case 'SetProperty': {
      const removed = readItems(cursor, () => readValue(cursor, mappings, field.inner));
      return { removed, items: readItems(cursor, () => readValue(cursor, mappings, field.inner)) };
    }
    case 'MapProperty': {
      const removed = readItems(cursor, () => readValue(cursor, mappings, field.inner));
      return { removed, entries: readItems(cursor, () => ({ key: readValue(cursor, mappings, field.inner), value: readValue(cursor, mappings, field.value) })) };
    }
    default: throw Error('Unsupported unversioned property type ' + field.type);
  }
}

/** FText: flags, then its history — a localized base text (namespace, key, English source), a culture-invariant
 *  string (history -1), or a string table entry (11). Generated texts (formats, numbers) are not cosmetic data. */
function readText(cursor) {
  const flags = cursor.u32(), history = cursor.i8();
  if (history === 0) return { flags, history, namespace: cursor.string(), key: cursor.string(), source: cursor.string() };
  if (history === -1) return { flags, history, source: cursor.i32() ? cursor.string() : null };
  if (history === 11) return { flags, history, table: cursor.name(), key: cursor.string() };
  throw Error('Unsupported FText history ' + history + ' at ' + (cursor.at - 1));
}

function readItems(cursor, readItem) {
  const count = cursor.i32();
  if (count < 0 || count > 1 << 20) throw Error('Invalid container size ' + count + ' at ' + (cursor.at - 4));
  return Array.from({ length: count }, readItem);
}

/** Reads one struct or class body. Returns { struct, native } for natively
 * serialized structs, otherwise { struct, properties: [{ name, index, field, value }] }
 * in schema order, where index is the static-array slot. */
function readStruct(cursor, mappings, structName) {
  if (NATIVE_STRUCTS[structName]) return { struct: structName, native: NATIVE_STRUCTS[structName](cursor, mappings) };
  if (cursor.topLevelSoftPaths && structName === 'InstancedStruct') {
    const type = cursor.object(), size = cursor.i32();
    if (size < 0) throw Error('Invalid instanced struct size');
    return { struct: structName, native: { type, data: cursor.take(size) } };
  }
  const fields = schema(mappings, structName), slot = new Map(), seen = new Map();
  fields.forEach((field, i) => { if (field) { slot.set(i, seen.get(field.name) || 0); seen.set(field.name, (seen.get(field.name) || 0) + 1); } });

  const { fragments, zeroMask } = readHeader(cursor), properties = [];
  let index = 0, zeroBit = 0;
  for (const fragment of fragments) {
    index += fragment.skip;
    for (let i = 0; i < fragment.count; i++, index++) {
      const field = fields[index];
      if (!field || field.name.startsWith('?')) throw Error('Schema ' + structName + ' has no property at index ' + index);
      const isZero = fragment.hasZeroes && !!(zeroMask[zeroBit >> 3] & (1 << (zeroBit & 7)));
      if (fragment.hasZeroes) zeroBit++;
      if (readStruct.trace) readStruct.trace(structName, field, cursor.at, isZero);
      try {
        properties.push({ name: field.name, index: slot.get(index), field, zero: isZero, value: isZero ? zeroValue(field) : readValue(cursor, mappings, field) });
      } catch (error) {
        throw Error(structName + '.' + field.name + ': ' + error.message);
      }
    }
  }
  return { struct: structName, properties };
}

module.exports = { Cursor, readStruct, NATIVE_STRUCTS };

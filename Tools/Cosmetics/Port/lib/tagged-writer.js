'use strict';
// Writes UE4 tagged properties (the 13.40 cooked format) from the typed tree
// produced by lib/unversioned.js.
//
// Each property becomes an FPropertyTag (name, type, size, array index and the
// type-specific header) followed by its value; a struct ends with "None".
// Properties the target schema does not declare are dropped and reported,
// every object reference goes through `reference()` so the caller can remap
// package indices and collect preload dependencies.

/** FName split the way the engine stores it: "Foo_3" is Foo with number 4. */
function splitNumber(name) {
  const match = /^(.*)_(0|[1-9]\d*)$/.exec(name);
  return match ? [match[1], Number(match[2]) + 1] : [name, 0];
}

class NameTable {
  constructor() { this.names = []; this.indices = new Map(); }
  add(text) {
    if (typeof text !== 'string') throw Error(`Name table entry is not a string (${text})`);
    if (!this.indices.has(text)) { this.indices.set(text, this.names.length); this.names.push(text); }
    return this.indices.get(text);
  }
  /** Adds the base name and returns its 8-byte FName (index, number). */
  fname(name) {
    const [base, number] = splitNumber(name), bytes = Buffer.alloc(8);
    bytes.writeInt32LE(this.add(base), 0); bytes.writeInt32LE(number, 4);
    return bytes;
  }
}

const int32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const uint32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const float32 = n => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const floats = values => Buffer.concat(values.map(float32));
function fstring(text) {
  if (!text) return int32(0);
  const wide = /[^\x00-\x7f]/.test(text), bytes = Buffer.from(text + '\0', wide ? 'utf16le' : 'utf8');
  return Buffer.concat([int32(wide ? -(text.length + 1) : bytes.length), bytes]);
}

/** Binary layouts of the structs both engines serialize natively. */
const NATIVE_WRITERS = {
  Vector: v => floats([v.x, v.y, v.z]),
  Rotator: v => floats([v.pitch, v.yaw, v.roll]),
  Vector2D: v => floats([v.x, v.y]),
  Vector4: v => floats([v.x, v.y, v.z, v.w]),
  Quat: v => floats([v.x, v.y, v.z, v.w]),
  Plane: v => floats([v.x, v.y, v.z, v.w]),
  LinearColor: v => floats([v.r, v.g, v.b, v.a]),
  Color: v => Buffer.from([v.b, v.g, v.r, v.a]),
  IntPoint: v => Buffer.concat([int32(v.x), int32(v.y)]),
  IntVector: v => Buffer.concat([int32(v.x), int32(v.y), int32(v.z)]),
  Box: v => Buffer.concat([floats([v.min.x, v.min.y, v.min.z, v.max.x, v.max.y, v.max.z]), Buffer.from([v.isValid])]),
  Box2D: v => Buffer.concat([floats([v.min.x, v.min.y, v.max.x, v.max.y]), Buffer.from([v.isValid])]),
  Matrix: v => floats(v),
  Guid: v => Buffer.from(v, 'hex'),
  FrameNumber: v => int32(v),
  RichCurveKey: v => Buffer.concat([Buffer.from([v.interpMode, v.tangentMode, v.tangentWeightMode]),
    floats([v.time, v.value, v.arriveTangent, v.leaveTangent, v.arriveTangentWeight, v.leaveTangentWeight])]),
  SimpleCurveKey: v => floats([v.time, v.value]),
  SkeletalMeshSamplingLODBuiltData: v => v.raw,
  KeyHandleMap: () => Buffer.alloc(0),
  SkeletalMeshSamplingRegionBuiltData: () => { throw Error('mesh sampling regions (Niagara) are not converted yet: their 13.40 layout is not verified'); },
};
/** Native structs that hold names (written through the name table) or a cooked flag. */
const NAME_STRUCTS = {
  GameplayTagContainer: (tags, names) => Buffer.concat([int32((tags || []).length), ...(tags || []).map(tag => names.fname(tag))]),
  PerPlatformFloat: v => Buffer.concat([uint32(v?.cooked ?? 1), float32(v?.value ?? 0)]),
  PerPlatformInt: v => Buffer.concat([uint32(v?.cooked ?? 1), int32(v?.value ?? 0)]),
  PerPlatformBool: v => Buffer.concat([uint32(v?.cooked ?? 1), uint32(v?.value ?? 0)]),
  SmartName: (name, names) => names.fname(name || 'None'),
};
const NATIVE_SIZES = { Vector: 12, Rotator: 12, Vector2D: 8, Vector4: 16, Quat: 16, Plane: 16, LinearColor: 16, Color: 4, IntPoint: 8,
  IntVector: 12, Box: 25, Box2D: 17, Matrix: 64, Guid: 16, FrameNumber: 4, RichCurveKey: 27, SimpleCurveKey: 8, SkeletalMeshSamplingLODBuiltData: 12, KeyHandleMap: 0 };

class TaggedWriter {
  /**
   * @param {object} options
   * @param {NameTable} options.names
   * @param {(index: number) => number} options.reference  source package index -> target index
   * @param {(struct: string) => (object|null)} options.schema  target properties by name, or null when unknown
   * @param {object} options.mappings  source usmap (enum names)
   * @param {object} [options.rules]  struct name -> (properties, writer) => properties, applied before writing
   */
  /**
   * @param {object} [options.targetEnums] 13.40 enum names by enum ({ EBlendMode: [{ name: 'BLEND_Opaque', value }] }):
   *   when given, an enumerator is written with the exact name 13.40 declares and a target property's own type
   *   (`field` in the schema) is followed where it differs from the source's (see adaptField).
   */
  constructor({ names, reference, schema, mappings, rules = {}, targetEnums = null, droppedTags = new Set() }) {
    Object.assign(this, { names, reference, schema, mappings, rules, targetEnums });
    this.dropped = new Map();
    this.incompatible = new Map();
    /** Dropped properties whose value was set (not the class default): what 13.40 cannot express. */
    this.droppedSet = new Set();
    /** The values of those set properties, by key, so a caller can judge whether dropping them matters. */
    this.droppedValues = new Map();
    /** Localized texts written (history 0), for the caller's string tables. */
    this.texts = [];
    /** Gameplay tags written (containers and single tags), so the caller can check 13.40 knows them. */
    this.gameplayTags = new Set();
    /** Tags left out of every tag container (features the target does not have), and those actually met. */
    this.droppedTags = droppedTags;
    this.droppedTagsMet = new Set();
  }

  /** Tagged property stream of a decoded struct or class body. */
  writeStruct(node) {
    let properties = node.properties;
    if (this.rules[node.struct]) properties = this.rules[node.struct](properties, this);
    if (node.struct === 'GameplayTag') for (const p of properties) if (p.name === 'TagName' && p.value && p.value !== 'None') this.gameplayTags.add(p.value);
    const target = this.schema(node.struct), parts = [];
    for (const property of properties) {
      const key = node.struct + '.' + property.name, targetName = target && matchName(target, property.name);
      if (target && !targetName) {
        this.dropped.set(key, (this.dropped.get(key) || 0) + 1);
        if (!property.zero && !isDefault(property.value)) {
          this.droppedSet.add(key);
          this.droppedValues.set(key, [...(this.droppedValues.get(key) || []), property.value]);
        }
        continue;
      }
      let { field, value } = property;
      const targetField = targetName ? target[targetName]?.field : null;
      if (targetField && this.targetEnums) {
        const adapted = adaptField(field, value, targetField);
        if (!adapted) { this.incompatible.set(key, `${describe(field)} → ${describe(targetField)}`); continue; }
        ({ field, value } = adapted);
      }
      parts.push(this.writeTag(property.name, field, value, property.index || 0, property.zero));
    }
    parts.push(this.names.fname('None'));
    return Buffer.concat(parts);
  }

  writeTag(name, field, value, arrayIndex = 0, zero = false) {
    const header = [], { type } = field;
    let data;
    switch (type) {
      case 'BoolProperty': header.push(Buffer.from([value ? 1 : 0])); data = Buffer.alloc(0); break;
      case 'StructProperty': header.push(this.names.fname(field.struct), Buffer.alloc(16)); data = this.structValue(field.struct, value, zero); break;
      case 'ByteProperty': header.push(this.names.fname(field.enum || 'None')); data = this.value(field, value); break;
      case 'EnumProperty': header.push(this.names.fname(field.enum)); data = this.value(field, value); break;
      case 'ArrayProperty': case 'SetProperty': header.push(this.names.fname(tagType(field.inner.type))); data = this.value(field, value, name); break;
      case 'MapProperty': header.push(this.names.fname(tagType(field.inner.type)), this.names.fname(tagType(field.value.type))); data = this.value(field, value, name); break;
      default: data = this.value(field, value);
    }
    return Buffer.concat([this.names.fname(name), this.names.fname(tagType(type)), int32(data.length), int32(arrayIndex), ...header, Buffer.from([0]), data]);
  }

  /** A struct value: native binary when both engines agree, nested tags otherwise. */
  structValue(struct, value, zero = false) {
    if (NATIVE_WRITERS[struct]) return zero || !value ? Buffer.alloc(NATIVE_SIZES[struct]) : NATIVE_WRITERS[struct](value.native);
    if (struct === 'SoftObjectPath' || struct === 'SoftClassPath') return zero || !value ? Buffer.concat([this.names.fname('None'), int32(0)]) : this.softPath(value.native);
    if (struct === 'GameplayTagContainer' && value?.native) {
      const kept = value.native.filter(tag => !this.droppedTags.has(tag) || (this.droppedTagsMet.add(tag), false));
      value = { ...value, native: kept };
      for (const tag of kept) this.gameplayTags.add(tag);
    }
    if (NAME_STRUCTS[struct]) return NAME_STRUCTS[struct](zero || !value ? null : value.native, this.names);
    if (zero || !value) return this.names.fname('None');
    if (value.native) return this.writeStruct(this.nativeAsTagged(struct, value.native));
    return this.writeStruct(value);
  }

  softPath(path) { return Buffer.concat([this.names.fname(path.assetPathName), fstring(path.subPathString)]); }

  /** FText as lib/unversioned.js reads it (the serialization is the same in both builds). */
  text(value) {
    const t = value || { flags: 0, history: -1, source: null }, head = Buffer.concat([uint32(t.flags || 0), Buffer.from([t.history & 255])]);
    if (t.history === 0) { this.texts.push(t); return Buffer.concat([head, fstring(t.namespace), fstring(t.key), fstring(t.source)]); }
    if (t.history === -1) return Buffer.concat([head, int32(t.source === null || t.source === undefined ? 0 : 1), ...(t.source === null || t.source === undefined ? [] : [fstring(t.source)])]);
    if (t.history === 11) return Buffer.concat([head, this.names.fname(t.table), fstring(t.key)]);
    throw Error('Cannot write FText history ' + t.history);
  }

  /** 17.40 native Niagara variables become the nested tags 13.40 expects. */
  nativeAsTagged(struct, native) {
    const property = (name, field, value) => ({ name, field, value, index: 0 });
    const base = [
      property('Name', { type: 'NameProperty' }, native.name),
      property('TypeDef', { type: 'StructProperty', struct: 'NiagaraTypeDefinition' }, native.typeDef),
    ];
    switch (struct) {
      case 'NiagaraVariableBase': return { struct, properties: base };
      case 'NiagaraVariableWithOffset': return { struct, properties: [property('Offset', { type: 'IntProperty' }, native.offset), ...base] };
      case 'NiagaraVariable': return { struct, properties: [...base, property('VarData', { type: 'ArrayProperty', inner: { type: 'ByteProperty' } }, [...Buffer.from(native.data, 'hex')])] };
      case 'NiagaraTypeDefinitionHandle': return native;
      default: throw Error('No tagged form for native struct ' + struct);
    }
  }

  value(field, value, name = '') {
    switch (field.type) {
      // Inside containers a bool is one byte; a top-level bool lives in its tag.
      case 'BoolProperty': return Buffer.from([value ? 1 : 0]);
      case 'ByteProperty': return field.enum ? this.names.fname(this.enumName(field.enum, value, field.unscoped, field.sourceEnum)) : Buffer.from([value]);
      case 'EnumProperty': return this.names.fname(this.enumName(field.enum, value.raw ?? value, false, field.sourceEnum));
      case 'Int8Property': { const b = Buffer.alloc(1); b.writeInt8(value); return b; }
      case 'Int16Property': { const b = Buffer.alloc(2); b.writeInt16LE(value); return b; }
      case 'UInt16Property': { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; }
      case 'IntProperty': return int32(value);
      case 'UInt32Property': return uint32(value);
      case 'Int64Property': { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(value)); return b; }
      case 'UInt64Property': { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); return b; }
      case 'FloatProperty': return float32(value);
      case 'DoubleProperty': { const b = Buffer.alloc(8); b.writeDoubleLE(value); return b; }
      case 'NameProperty': return this.names.fname(value);
      case 'StrProperty': return fstring(value);
      case 'TextProperty': return this.text(value);
      case 'FieldPathProperty': return Buffer.concat([int32((value?.path || []).length), ...(value?.path || []).map(n => this.names.fname(n)), int32(value?.owner ? this.reference(value.owner) : 0)]);
      // A value { target } is already a 13.40 index (an import the caller added, such as the SaturnFN series).
      case 'ObjectProperty': case 'ClassProperty': case 'WeakObjectProperty': case 'InterfaceProperty': return int32(typeof value === 'object' && value ? value.target : this.reference(value));
      case 'SoftObjectProperty': case 'SoftClassProperty': return this.softPath(value);
      case 'StructProperty': return this.structValue(field.struct, value);
      case 'ArrayProperty': return this.arrayValue(field.inner, value, name);
      case 'SetProperty': return Buffer.concat([int32(0), this.arrayValue(field.inner, value.items || [], name, false)]);
      case 'MapProperty': {
        const entries = value.entries || [];
        return Buffer.concat([int32(0), int32(entries.length), ...entries.map(e => Buffer.concat([this.value(field.inner, e.key), this.value(field.value, e.value)]))]);
      }
      default: throw Error('Cannot write tagged ' + field.type);
    }
  }

  /** Arrays of structs carry one inner tag describing every element. */
  arrayValue(inner, items, name, innerTag = true) {
    if (inner.type === 'ByteProperty' && !inner.enum) return Buffer.concat([int32(items.length), Buffer.from(items)]);
    const elements = items.map(item => inner.type === 'StructProperty' ? this.structValue(inner.struct, item) : this.value(inner, item));
    const body = Buffer.concat(elements);
    if (inner.type !== 'StructProperty' || !innerTag) return Buffer.concat([int32(items.length), body]);
    const tag = Buffer.concat([this.names.fname(name), this.names.fname('StructProperty'), int32(body.length), int32(0), this.names.fname(inner.struct), Buffer.alloc(16), Buffer.from([0])]);
    return Buffer.concat([int32(items.length), tag, body]);
  }

  /** An unscoped C++ enum (TEnumAsByte, e.g. EBlendMode) names its values
   * without the "Enum::" prefix that enum classes carry. */
  /** `sourceEnum` names the 17.40 enum when 13.40 calls it differently (ETextureGroup is TextureGroup there). */
  enumName(enumName, raw, unscoped = false, sourceEnum = enumName) {
    const entry = this.mappings.enums[sourceEnum]?.[raw];
    if (entry === undefined) throw Error('Unknown enumerator ' + raw + ' of ' + enumName);
    if (this.targetEnums?.[enumName]) {
      const bare = ENUM_ALIASES[enumName]?.[entry.split('::').pop()] ?? entry.split('::').pop();
      const target = this.targetEnums[enumName].find(n => n.name === bare || n.name.endsWith('::' + bare));
      if (!target) throw Error(`13.40 has no enumerator ${bare} in ${enumName}`);
      return target.name;
    }
    if (unscoped) return entry.split('::').pop();
    return entry.includes('::') ? entry : enumName + '::' + entry;
  }
}

/** True for a decoded value equal to its type's default (false, 0, empty, None, null). */
function isDefault(value) {
  if (value === undefined || value === null || value === false || value === 0 || value === '' || value === 'None') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value !== 'object') return false;
  if ('raw' in value) return value.raw === 0;
  if ('assetPathName' in value) return isDefault(value.assetPathName);
  if ('items' in value || 'entries' in value) return !(value.items || value.entries).length;
  if (value.properties) return value.properties.every(p => p.zero || isDefault(p.value));
  if ('native' in value) return isDefault(value.native);
  return Object.values(value).every(isDefault);
}

/** The schema's name for a property: FNames compare without case (13.40 InputRange has min/max, 17.40 Min/Max). */
const lowercaseNames = new WeakMap();
function matchName(target, name) {
  if (Object.hasOwn(target, name)) return name;
  if (!lowercaseNames.has(target)) lowercaseNames.set(target, new Map(Object.keys(target).map(k => [k.toLowerCase(), k])));
  return lowercaseNames.get(target).get(name.toLowerCase()) ?? null;
}

/** Enumerators 17.40 renamed, by enum: the 13.40 name of the same value. */
const ENUM_ALIASES = { EFortCustomPartType: { MiscOrTail: 'Charm' } };

/** The type a property tag names: FProperty::GetID(), which class properties share with their object kind
 *  (a soft class path is a SoftObjectProperty tag, a class reference an ObjectProperty tag). */
// FProperty::GetID, which the loader compares with the tag: a class is tagged as an object, a soft class as a soft
// object, and in this engine a weak pointer as an object too (13.40 reports "Previous (WeakObjectProperty)
// Current(ObjectProperty)" and then misreads the value).
const tagType = type => ({ SoftClassProperty: 'SoftObjectProperty', ClassProperty: 'ObjectProperty', WeakObjectProperty: 'ObjectProperty' })[type] || type;

const describe = field => field.type + (field.struct ? `<${field.struct}>` : field.inner ? `<${describe(field.inner)}>` : '');
// Same serialized package index under another tag: a weak or lazy pointer in one build, a plain one in the other.
const OBJECT_TYPES = new Set(['ObjectProperty', 'ClassProperty', 'WeakObjectProperty', 'LazyObjectProperty']), SOFT_TYPES = new Set(['SoftObjectProperty', 'SoftClassProperty']);

/** The 17.40 property `field`/`value` written with 13.40's own type `target`, or null when the two cannot carry
 *  the same value. Same layouts under another tag type (a TEnumAsByte that became an enum class, a soft class
 *  path stored in a soft object property) are retyped; containers adapt their elements. */
function adaptField(field, value, target) {
  if (field.type === target.type) {
    if (field.type === 'StructProperty') return field.struct === target.struct ? { field, value } : null;
    if (field.type === 'ArrayProperty' || field.type === 'SetProperty') {
      const items = field.type === 'SetProperty' ? value.items || [] : value || [];
      const adapted = items.map(item => adaptField(field.inner, item, target.inner));
      if (adapted.some(a => !a)) return null;
      const inner = adapted[0]?.field ?? (adaptField(field.inner, undefined, target.inner)?.field || target.inner);
      const values = adapted.map(a => a.value);
      return { field: { ...field, inner }, value: field.type === 'SetProperty' ? { ...value, items: values } : values };
    }
    if (field.type === 'MapProperty') {
      const entries = (value?.entries || []).map(e => ({ key: adaptField(field.inner, e.key, target.inner), value: adaptField(field.value, e.value, target.value) }));
      if (entries.some(e => !e.key || !e.value)) return null;
      return { field: { ...field, inner: entries[0]?.key.field ?? target.inner, value: entries[0]?.value.field ?? target.value },
        value: { ...value, entries: entries.map(e => ({ key: e.key.value, value: e.value.value })) } };
    }
    if (field.type === 'ByteProperty' && !field.enum !== !target.enum) return null;
    if ((field.type === 'ByteProperty' || field.type === 'EnumProperty') && field.enum && target.enum && field.enum !== target.enum) return { field: { ...field, enum: target.enum, sourceEnum: field.sourceEnum || field.enum }, value };
    return { field, value };
  }
  const raw = value && typeof value === 'object' && 'raw' in value ? value.raw : value;
  // The enumerator is written by name, so an enum may also carry another name in 13.40 (ETextureGroup/TextureGroup).
  const sourceEnum = field.sourceEnum || field.enum;
  if (field.type === 'EnumProperty' && target.type === 'ByteProperty' && target.enum) return { field: { type: 'ByteProperty', enum: target.enum, sourceEnum }, value: raw };
  if (field.type === 'ByteProperty' && field.enum && target.type === 'EnumProperty') return { field: { type: 'EnumProperty', enum: target.enum, sourceEnum, inner: target.inner }, value: { raw } };
  if (SOFT_TYPES.has(field.type) && SOFT_TYPES.has(target.type)) return { field: { ...field, type: target.type }, value };
  if (OBJECT_TYPES.has(field.type) && OBJECT_TYPES.has(target.type)) return { field: { ...field, type: target.type }, value };
  return null;
}

module.exports = { TaggedWriter, NameTable, splitNumber, fstring, adaptField, isDefault };

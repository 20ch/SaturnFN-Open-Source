'use strict';
// Reads the tagged properties of a cooked UE 4.26 package (.uasset header + .uexp exports): enough for quest definitions and
// small DataTables. Text values are left out ('<text>'); a property this reader does not decode is skipped by its size.

function reader(buffer) {
  let at = 0;
  return {
    get at() { return at; }, set at(value) { at = value; }, skip(size) { at += size; },
    i32() { const value = buffer.readInt32LE(at); at += 4; return value; },
    f32() { const value = buffer.readFloatLE(at); at += 4; return value; },
    u8() { return buffer[at++]; },
    string() {
      const length = buffer.readInt32LE(at); at += 4;
      if (!length) return '';
      if (length > 0) { const text = buffer.toString('latin1', at, at + length - 1); at += length; return text; }
      const text = buffer.toString('utf16le', at, at + (-length - 1) * 2); at += -length * 2; return text;
    },
  };
}

/** The package summary's name map and imports. */
function summary(asset) {
  const read = reader(asset);
  read.skip(4); read.i32(); read.i32(); read.i32(); read.i32();
  read.skip(read.i32() * 20); read.i32(); read.string(); read.i32();
  const nameCount = read.i32(), nameOffset = read.i32();
  read.skip(8);
  read.i32(); read.i32();
  const importCount = read.i32(), importOffset = read.i32();
  read.at = nameOffset;
  const names = Array.from({ length: nameCount }, () => { const name = read.string(); read.skip(4); return name; });
  read.at = importOffset;
  const imports = Array.from({ length: importCount }, () => {
    read.skip(16); read.i32();
    const name = read.i32(); read.i32();
    return names[name];
  });
  return { names, imports };
}

const NATIVE_STRUCTS = new Set(['Guid', 'Vector', 'Vector2D', 'Rotator', 'LinearColor', 'Color']);

/** The first export's properties; with `table`, also a DataTable's rows as `rows` ({ RowName: properties }). */
function readProperties(asset, exports, { table = false } = {}) {
  const { names, imports } = summary(asset), read = reader(exports);
  const name = () => { const index = read.i32(), number = read.i32(); return number ? `${names[index]}_${number - 1}` : names[index]; };
  const object = () => { const index = read.i32(); return index < 0 ? imports[-index - 1] ?? null : index > 0 ? `export:${index}` : null; };
  const element = (type, structName) => {
    switch (type) {
      case 'IntProperty': return read.i32();
      case 'FloatProperty': return read.f32();
      case 'NameProperty': case 'EnumProperty': return name();
      case 'StrProperty': return read.string();
      case 'ObjectProperty': return object();
      case 'SoftObjectProperty': { const path = name(); read.string(); return path; }
      case 'StructProperty':
        if (structName === 'GameplayTagContainer') return Array.from({ length: read.i32() }, () => name());
        if (structName === 'SoftObjectPath') { const path = name(); read.string(); return path; }
        if (structName === 'PrimaryAssetId') return `${name()}:${name()}`;
        return properties();
      default: return undefined;
    }
  };
  function value(type, size, tag) {
    if (type === 'BoolProperty') return tag.flag;
    if (type === 'ByteProperty') return tag.enumName && tag.enumName !== 'None' ? name() : read.u8();
    if (type === 'StructProperty' && NATIVE_STRUCTS.has(tag.structName)) return undefined;
    if (type === 'ArrayProperty') {
      const count = read.i32();
      let structName;
      if (tag.inner === 'StructProperty') { name(); name(); read.i32(); read.skip(4); structName = name(); read.skip(16); if (read.u8()) read.skip(16); }
      if (structName && NATIVE_STRUCTS.has(structName)) return undefined;
      const values = [];
      for (let index = 0; index < count; index++) {
        const item = element(tag.inner, structName);
        if (item === undefined) return undefined;
        values.push(item);
      }
      return values;
    }
    if (type === 'TextProperty') return '<text>';
    return element(type, tag.structName);
  }
  function properties() {
    const result = {};
    for (;;) {
      const key = name();
      if (key === 'None') return result;
      const type = name(), size = read.i32(), arrayIndex = read.i32(), tag = {};
      if (type === 'StructProperty') { tag.structName = name(); read.skip(16); }
      else if (type === 'BoolProperty') tag.flag = read.u8() !== 0;
      else if (type === 'ByteProperty' || type === 'EnumProperty') tag.enumName = name();
      else if (type === 'ArrayProperty' || type === 'SetProperty') tag.inner = name();
      else if (type === 'MapProperty') { name(); name(); }
      if (read.u8()) read.skip(16);
      const start = read.at;
      let decoded;
      try { decoded = value(type, size, tag); } catch { decoded = undefined; }
      read.at = start + size;
      if (decoded !== undefined) result[arrayIndex ? `${key}[${arrayIndex}]` : key] = decoded;
    }
  }
  const result = properties();
  if (table) {
    read.skip(4);
    result.rows = {};
    for (let count = read.i32(), index = 0; index < count; index++) { const row = name(); result.rows[row] = properties(); }
  }
  return result;
}

module.exports = { readProperties };

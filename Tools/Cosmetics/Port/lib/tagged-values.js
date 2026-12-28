'use strict';
// Plain values of 13.40 tagged properties, nested structs and arrays included: { Name: value } with object
// references as paths ("/Game/A/B.B", "/Script/Engine.Texture2D") and soft paths as strings. lib/tagged.js reads
// only the top-level tags; this follows them down, for comparing native assets with converted ones.
const { R } = require('./legacy');

const NATIVE_FLOATS = { Vector: 3, Rotator: 3, Vector2D: 2, Vector4: 4, Quat: 4, LinearColor: 4, Plane: 4 };
const NATIVE_BYTES = { Color: 4, Guid: 16, IntPoint: 8, IntVector: 12, Box: 25, Box2D: 17 };

/** The path of a package index of `pkg` (a parsed legacy package): imports by their outer chain, exports by name. */
function objectPath(pkg, index) {
  if (!index) return null;
  if (index > 0) return 'export:' + pkg.exports[index - 1].name;
  const parts = [];
  for (let i = index; i < 0; i = pkg.imports[-i - 1].outer) parts.unshift(pkg.imports[-i - 1].name);
  return parts.length > 1 ? parts[0] + '.' + parts.slice(1).join(':') : parts[0];
}

/** Values of the tagged properties of export `e` of a package loaded with lib/tagged.load. */
function readValues(pkg, e, at = e.offset) {
  const body = pkg.body, names = pkg.names, r = new R(body, at);
  const name = () => { const i = r.i32(), n = r.i32(); return (names[i] ?? `#${i}`) + (n ? `_${n - 1}` : ''); };
  const string = () => r.str();
  function struct(type) {
    if (type === 'GameplayTagContainer') return Array.from({ length: r.i32() }, name);
    if (type === 'SoftObjectPath' || type === 'SoftClassPath') { const n = name(); string(); return n; }
    if (type === 'PerPlatformFloat') { r.skip(4); const v = body.readFloatLE(r.p); r.p += 4; return v; }
    if (type === 'PerPlatformInt' || type === 'PerPlatformBool') { r.skip(4); return r.i32(); }
    if (NATIVE_FLOATS[type]) return Array.from({ length: NATIVE_FLOATS[type] }, () => { const v = body.readFloatLE(r.p); r.p += 4; return v; });
    if (NATIVE_BYTES[type]) { const v = body.subarray(r.p, r.p + NATIVE_BYTES[type]).toString('hex'); r.p += NATIVE_BYTES[type]; return v; }
    return properties();
  }
  function scalar(type, extra, size) {
    switch (type) {
      case 'IntProperty': return r.i32();
      case 'FloatProperty': { const v = body.readFloatLE(r.p); r.p += 4; return v; }
      case 'BoolProperty': return !!body[r.p++];
      case 'NameProperty': case 'EnumProperty': return name();
      case 'StrProperty': return string();
      case 'ObjectProperty': return objectPath(pkg, r.i32());
      case 'SoftObjectProperty': { const n = name(); string(); return n; }
      case 'ByteProperty': return extra.enum && extra.enum !== 'None' ? name() : body[r.p++];
      default: { const v = body.subarray(r.p, r.p + size).toString('hex'); r.p += size; return `<${type} ${v.slice(0, 32)}>`; }
    }
  }
  function properties() {
    const out = {};
    for (;;) {
      const field = name();
      if (field === 'None') return out;
      const type = name(), size = r.i32(), index = r.i32(), extra = {};
      if (type === 'StructProperty') { extra.struct = name(); r.skip(16); }
      else if (type === 'BoolProperty') extra.bool = body[r.p++];
      else if (type === 'ByteProperty' || type === 'EnumProperty') extra.enum = name();
      else if (type === 'ArrayProperty' || type === 'SetProperty') extra.inner = name();
      else if (type === 'MapProperty') { extra.inner = name(); extra.value = name(); }
      if (body[r.p++]) r.skip(16);
      const start = r.p;
      let value;
      if (type === 'BoolProperty') value = !!extra.bool;
      else if (type === 'StructProperty') value = struct(extra.struct);
      else if (type === 'ArrayProperty') {
        const count = r.i32();
        if (extra.inner === 'StructProperty') {
          name(); name(); r.i32(); r.i32(); const inner = name(); r.skip(16); if (body[r.p++]) r.skip(16);
          value = Array.from({ length: count }, () => struct(inner));
        } else value = Array.from({ length: count }, () => scalar(extra.inner, {}, count ? (size - 4) / count : 0));
      } else value = scalar(type, extra, size);
      r.p = start + size;
      out[field + (index ? `[${index}]` : '')] = value;
    }
  }
  return properties();
}

module.exports = { readValues, objectPath };

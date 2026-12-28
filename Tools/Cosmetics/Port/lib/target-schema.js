'use strict';
// The 13.40 reflection schema, read once from the running Mac client:
//
//   MacReflectProbe <pid> --with-host schema-dump:<file.jsonl>
//
// Each line is a native class or struct (own properties in declaration order, with their full type) or an enum (the
// names tagged properties write). loadTargetSchema() turns it into the shape package-convert expects
// ({ Struct: { path, properties: { Name: { type, owner, offset, size, field } } }, __kinds }), with inherited
// properties merged in, plus the typed fields and enum names the tagged writer needs to follow 13.40's own types.
const fs = require('node:fs');

const shortName = path => path.slice(path.lastIndexOf('.') + 1);

/** A dumped field type ({ type, struct, enum, inner, value, class }) in the usmap-like form the writers use. */
function fieldType(dumped) {
  const field = { type: dumped.type };
  if (dumped.struct) field.struct = shortName(dumped.struct);
  if (dumped.enum) field.enum = shortName(dumped.enum);
  if (dumped.inner) field.inner = fieldType(dumped.inner);
  if (dumped.value) field.value = fieldType(dumped.value);
  if (dumped.class) field.class = shortName(dumped.class);
  return field;
}

function parseSchemaDump(text) {
  const records = text.split('\n').filter(Boolean).map((line, i) => {
    try { return JSON.parse(line); } catch (error) { throw Error(`Schema dump line ${i + 1}: ${error.message}`); }
  });
  const byPath = new Map(records.filter(r => r.kind !== 'Enum').map(r => [r.path, r]));
  const schema = { __kinds: {}, __enums: {} };
  for (const record of records) {
    schema.__kinds[record.path] = record.kind;
    if (record.kind === 'Enum') { schema.__enums[shortName(record.path)] = record.names.map(([name, value]) => ({ name, value })); continue; }
    const properties = {};
    // Own properties first, then each super's: the order unversioned and tagged serialization walk.
    for (let current = record; current; current = byPath.get(current.super)) {
      for (const p of current.properties) if (!Object.hasOwn(properties, p.name))
        properties[p.name] = { type: p.field.type, owner: shortName(current.path), offset: p.offset, size: p.size, arrayDim: p.arrayDim, field: fieldType(p.field) };
    }
    schema[shortName(record.path)] = { path: record.path, kind: record.kind, super: record.super ? shortName(record.super) : null, size: record.size, properties };
  }
  return schema;
}

const loaded = new Map();
/** The parsed schema of a dump file, cached per file. */
function loadTargetSchema(file) {
  if (!loaded.has(file)) {
    if (!fs.existsSync(file)) throw Error(`Missing 13.40 schema dump ${file}: run MacReflectProbe <pid> --with-host schema-dump:${file}`);
    loaded.set(file, parseSchemaDump(fs.readFileSync(file, 'utf8')));
  }
  return loaded.get(file);
}

/** The name 13.40 gives an enum value (EFortCustomPartType::Body, BLEND_Opaque), or null when 13.40 lacks it. */
function enumName(schema, enumType, bareName) {
  const names = schema.__enums?.[enumType];
  if (!names) return null;
  const found = names.find(n => n.name === bareName || n.name.endsWith('::' + bareName));
  return found ? found.name : null;
}

module.exports = { loadTargetSchema, parseSchemaDump, fieldType, enumName };

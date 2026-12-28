'use strict';
const { load, readProps } = require('./lib/tagged');
const { R } = require('./lib/legacy');
const int = v => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
const float = v => { const b = Buffer.alloc(4); b.writeFloatLE(v); return b; };
const fname = (pkg, s) => Buffer.concat([int(pkg.nameIndex(s)), int(0)]);
const str = s => { const wide = /[^\x00-\x7f]/.test(s); return Buffer.concat([int(wide ? -s.length - 1 : Buffer.byteLength(s) + 1), Buffer.from(s + '\0', wide ? 'utf16le' : 'utf8')]); };
const soft = (pkg, s) => Buffer.concat([fname(pkg, s), int(0)]);
function propertyKey(name, index = 0) { return index === 0 ? name : `${name}[${index}]`; }
function property(pkg, name, type, value, detail, index = 0) {
  if (!Number.isInteger(index) || index < 0) throw Error('Invalid static property array index');
  let extra = Buffer.alloc(0);
  if (type === 'StructProperty') extra = Buffer.concat([fname(pkg, detail), Buffer.alloc(16)]);
  else if (['ByteProperty', 'EnumProperty', 'ArrayProperty', 'SetProperty'].includes(type)) extra = fname(pkg, detail || 'None');
  else if (type === 'MapProperty') extra = Buffer.concat(detail.map(s => fname(pkg, s)));
  else if (type === 'BoolProperty') extra = Buffer.from([value ? 1 : 0]);
  const data = type === 'BoolProperty' ? Buffer.alloc(0) : value;
  return Buffer.concat([fname(pkg, name), fname(pkg, type), int(data.length), int(index), extra, Buffer.from([0]), data]);
}
class Properties {
  constructor(pkg, index = 0) {
    this.pkg = pkg; this.index = index; this.loaded = load(pkg.ua, pkg.ue); this.e = this.loaded.exports[index];
    this.entries = new Map(); this.propertyNames = new Map();
    // UE static arrays serialize one tag per element with the same name and a
    // different ArrayIndex. Keeping only the name silently drops their values.
    for (const t of this.e.props) {
      const key = propertyKey(t.name, t.index);
      this.entries.set(key, Buffer.from(this.loaded.body.subarray(t.start, t.valueAt + t.size)));
      this.propertyNames.set(key, t.name);
    }
    this.tail = this.loaded.body.subarray(this.e.propsEnd, this.e.offset + this.e.size);
  }
  set(name, type, value, detail, index = 0) {
    const key = propertyKey(name, index);
    this.entries.set(key, property(this.pkg, name, type, value, detail, index)); this.propertyNames.set(key, name); return this;
  }
  remove(name) {
    // Callers also iterate entries.keys() to clear a template: a composite key
    // removes the complete property, just as its ordinary index-zero name does.
    const originalName = this.propertyNames.get(name) || name;
    for (const [key, propertyName] of this.propertyNames) if (propertyName === originalName) {
      this.entries.delete(key); this.propertyNames.delete(key);
    }
    return this;
  }
  finish() { this.pkg.replaceExport(this.index, Buffer.concat([...this.entries.values(), fname(this.pkg, 'None'), this.tail])); return this.pkg; }
}
function arrayStructRows(loaded, t) {
  const r = new R(loaded.body, t.valueAt), count = r.i32();
  if (count < 0 || count > 10000) throw Error('Invalid tagged struct array count');
  r.skip(49);
  const rows = [];
  for (let i = 0; i < count; i++) rows.push(readProps(r, loaded.names, loaded.ref).props);
  if (r.p !== t.valueAt + t.size) throw Error('Tagged struct array length mismatch');
  return rows;
}
function renameAsset(pkg, oldPath, newPath) {
  const oldName = oldPath.split('/').pop(), newName = newPath.split('/').pop();
  // Replace the full package path before its leaf name, so path components are never changed twice.
  pkg.names = pkg.names.map(n => n.split(oldPath).join(newPath));
  if (oldName !== newName) pkg.names = pkg.names.map(n => n.split(oldName).join(newName));
  return pkg;
}
module.exports = { int, float, fname, str, soft, property, propertyKey, Properties, arrayStructRows, renameAsset };

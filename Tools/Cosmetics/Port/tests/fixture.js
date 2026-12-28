'use strict';
const { nameEntry } = require('../lib/package13');
function syntheticPackage() {
  const names = ['None', '/Game/Test/Short', '/Script/CoreUObject', 'Package', '/Script/Engine', 'Class', 'Object', 'Asset', 'Default__Object'];
  const parts = [], fields = {}; let length = 0;
  const push = b => { parts.push(b); const at = length; length += b.length; return at; };
  const i32 = (v, key) => { const b = Buffer.alloc(4); b.writeInt32LE(v); const at = push(b); if (key) fields[key] = at; return at; };
  const i64 = (v, key) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); const at = push(b); if (key) fields[key] = at; return at; };
  const zeros = n => push(Buffer.alloc(n));
  const str = s => { i32(s.length + 1); push(Buffer.from(s + '\0')); };
  i32(0x9e2a83c1 | 0); i32(-7); i32(0); i32(0); i32(0); i32(0); i32(0, 'header'); str('None'); i32(0x80000000 | 0);
  i32(names.length); i32(0, 'names'); i32(0); i32(0); i32(1); i32(0, 'exports'); i32(3); i32(0, 'imports');
  i32(0, 'depends'); i32(0); i32(0); i32(0); i32(0); zeros(16); i32(0);
  zeros(10); str(''); zeros(10); str(''); i32(0); i32(0); i32(0); i32(0); i32(0); i64(0, 'bulk'); i32(0); i32(0); i32(2); i32(0, 'preload');
  const nameOffset = length; for (const name of names) push(nameEntry(name));
  const importOffset = length;
  const importRecord = (classPackage, className, outer, name) => {
    const b = Buffer.alloc(28); b.writeInt32LE(names.indexOf(classPackage)); b.writeInt32LE(names.indexOf(className), 8); b.writeInt32LE(outer, 16); b.writeInt32LE(names.indexOf(name), 20); push(b);
  };
  importRecord('/Script/CoreUObject', 'Package', 0, '/Script/Engine');
  importRecord('/Script/CoreUObject', 'Class', -1, 'Object');
  importRecord('/Script/Engine', 'Object', -1, 'Default__Object');
  const exportOffset = length, record = Buffer.alloc(104); record.writeInt32LE(-2); record.writeInt32LE(-3, 8); record.writeInt32LE(names.indexOf('Asset'), 16); record.writeUInt32LE(8, 24); record.writeBigInt64LE(12n, 28); record.writeInt32LE(1, 72); record.writeInt32LE(0, 84); record.writeInt32LE(2, 96); push(record);
  const dependsOffset = length; i32(0); const preloadOffset = length; i32(-2); i32(-3);
  const ua = Buffer.concat(parts); ua.writeInt32LE(ua.length, fields.header); ua.writeInt32LE(nameOffset, fields.names); ua.writeInt32LE(importOffset, fields.imports); ua.writeInt32LE(exportOffset, fields.exports); ua.writeInt32LE(dependsOffset, fields.depends); ua.writeInt32LE(preloadOffset, fields.preload); ua.writeBigInt64LE(BigInt(ua.length + 12), fields.bulk); ua.writeBigInt64LE(BigInt(ua.length), exportOffset + 36);
  const ue = Buffer.alloc(16); ue.writeInt32LE(names.indexOf('None')); ue.writeUInt32LE(0x9e2a83c1, 12);
  return { ua, ue, names };
}
module.exports = { syntheticPackage };

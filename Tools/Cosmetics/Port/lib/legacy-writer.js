'use strict';
// Builds a fresh 13.40 cooked package (.uasset header + .uexp body).
//
// The package summary (versions, custom versions, flags) is copied from a
// native template of the same kind; every table is generated. Section order
// matches native 13.40 cooks: names, imports, exports, depends, asset registry
// data, preload dependencies. Export data follows in .uexp, ended by the tag.
const { summaryFields, nameEntry } = require('./package13');
const { splitNumber } = require('./tagged-writer');

const PACKAGE_TAG = Buffer.from([0xc1, 0x83, 0x2a, 0x9e]);
const IMPORT_SIZE = 28, EXPORT_SIZE = 104;

const int32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };

/** `bulk` becomes the package's .ubulk. An export's `fixups` ({ at, kind, value }) patch an int64 of its data once
 *  laid out: 'exportOffset' turns an offset inside the export into a file offset, 'bulkOffset' a position inside the
 *  .ubulk into the offset 13.40 stores (relative to BulkDataStartOffset, the end of .uexp). */
function writeLegacyPackage({ template, names, imports, exports, bulk = Buffer.alloc(0) }) {
  const { fields } = summaryFields(template), nameIndex = new Map(names.map((n, i) => [n, i]));
  const fname = (buffer, at, name) => {
    const [base, number] = splitNumber(name);
    if (!nameIndex.has(base)) throw Error('Name missing from the name table: ' + base);
    buffer.writeInt32LE(nameIndex.get(base), at); buffer.writeInt32LE(number, at + 4);
  };

  const summary = Buffer.from(template.subarray(0, fields.nameOffset.value));
  const nameTable = Buffer.concat(names.map(n => nameEntry(n, /[^\x00-\x7f]/.test(n))));
  const importTable = Buffer.alloc(imports.length * IMPORT_SIZE);
  imports.forEach((entry, i) => {
    const at = i * IMPORT_SIZE;
    fname(importTable, at, entry.classPackage); fname(importTable, at + 8, entry.className);
    importTable.writeInt32LE(entry.outer, at + 16); fname(importTable, at + 20, entry.name);
  });

  const preload = [], firstDependency = [];
  for (const e of exports) { firstDependency.push(preload.length); for (const group of e.dependencies) preload.push(...group); }

  const importOffset = summary.length + nameTable.length, exportOffset = importOffset + importTable.length;
  const dependsOffset = exportOffset + exports.length * EXPORT_SIZE, assetRegistryOffset = dependsOffset + exports.length * 4;
  const preloadOffset = assetRegistryOffset + 4, totalHeaderSize = preloadOffset + preload.length * 4;

  let serialAt = totalHeaderSize;
  const exportTable = Buffer.alloc(exports.length * EXPORT_SIZE);
  exports.forEach((e, i) => {
    const at = i * EXPORT_SIZE;
    exportTable.writeInt32LE(e.classIndex, at); exportTable.writeInt32LE(e.superIndex || 0, at + 4);
    exportTable.writeInt32LE(e.templateIndex, at + 8); exportTable.writeInt32LE(e.outerIndex, at + 12);
    fname(exportTable, at + 16, e.name); exportTable.writeUInt32LE(e.flags >>> 0, at + 24);
    exportTable.writeBigInt64LE(BigInt(e.data.length), at + 28); exportTable.writeBigInt64LE(BigInt(serialAt), at + 36);
    exportTable.writeInt32LE(e.notForClient ? 1 : 0, at + 48); exportTable.writeInt32LE(e.notForServer ? 1 : 0, at + 52);
    exportTable.writeInt32LE(1, at + 76);                       // bNotAlwaysLoadedForEditorGame, as native cooks
    exportTable.writeInt32LE(e.isAsset ? 1 : 0, at + 80);
    exportTable.writeInt32LE(firstDependency[i], at + 84);
    e.dependencies.forEach((group, g) => exportTable.writeInt32LE(group.length, at + 88 + g * 4));
    serialAt += e.data.length;
  });

  const header = Buffer.concat([summary, nameTable, importTable, exportTable, Buffer.alloc(exports.length * 4), int32(0), Buffer.concat(preload.map(int32))]);
  if (header.length !== totalHeaderSize) throw Error('Package header size mismatch');
  const set = (field, value) => header.writeInt32LE(value, fields[field].at);
  set('totalHeaderSize', totalHeaderSize); set('nameCount', names.length);
  set('gatherCount', 0); set('gatherOffset', 0);
  set('exportCount', exports.length); set('exportOffset', exportOffset);
  set('importCount', imports.length); set('importOffset', importOffset);
  set('dependsOffset', dependsOffset); set('softCount', 0); set('softOffset', 0);
  set('searchableOffset', 0); set('thumbOffset', 0);
  set('assetRegistryOffset', assetRegistryOffset); set('worldTile', 0);
  set('preloadCount', preload.length); set('preloadOffset', preloadOffset);
  // Generations follow the package GUID: one entry of (export count, name count).
  const generationsAt = fields.thumbOffset.at + 4 + 16;
  if (header.readInt32LE(generationsAt) === 1) { header.writeInt32LE(exports.length, generationsAt + 4); header.writeInt32LE(names.length, generationsAt + 8); }

  const body = Buffer.concat(exports.map(e => e.data)), bulkDataStart = totalHeaderSize + body.length;
  header.writeBigInt64LE(BigInt(bulkDataStart), fields.bulkDataStart.at);
  let at = 0;
  for (const e of exports) {
    for (const fixup of e.fixups || []) {
      const value = fixup.kind === 'exportOffset' ? totalHeaderSize + at + fixup.value : fixup.kind === 'bulkOffset' ? fixup.value - bulkDataStart : null;
      if (value === null || fixup.at < 0 || fixup.at + 8 > e.data.length) throw Error('Invalid package fixup in ' + e.name);
      body.writeBigInt64LE(BigInt(value), at + fixup.at);
    }
    at += e.data.length;
  }
  return { uasset: header, uexp: Buffer.concat([body, PACKAGE_TAG]), ubulk: bulk };
}

module.exports = { writeLegacyPackage, PACKAGE_TAG };

'use strict';
// CArrayView offsets are relative to the view itself.
const { readChunk } = require('./chunks');
const cache = new WeakMap();
function parsePackageStore(buffer) {
  if (buffer.readUInt32LE(0) !== 0x496f436e) throw Error('Invalid UE5 container header signature');
  const version = buffer.readInt32LE(4);
  if (version < 0 || version > 5) throw Error(`Unsupported package store version ${version}`);
  const hasExportInfo = version < 3, stride = hasExportInfo ? 24 : 16;
  let at = version < 2 ? 20 : 16;
  const count = buffer.readUInt32LE(at); at += 4;
  if (count > (buffer.length - at) / 8) throw Error('Truncated package store IDs');
  const ids = Array.from({ length: count }, (_, i) => buffer.readBigUInt64LE(at + i * 8)); at += count * 8;
  const size = buffer.readUInt32LE(at); at += 4;
  const end = at + size;
  if (size < count * stride || end > buffer.length) throw Error('Truncated package store entries');
  const entries = new Map();
  for (const id of ids) {
    const exportCount = hasExportInfo ? buffer.readUInt32LE(at) : undefined;
    const exportBundleCount = hasExportInfo ? buffer.readUInt32LE(at + 4) : undefined;
    const view = hasExportInfo ? at + 8 : at;
    const length = buffer.readUInt32LE(view), offset = buffer.readInt32LE(view + 4), start = view + offset;
    if (length && (start < 0 || start + length * 8 > end)) throw Error('Invalid package store import view');
    const importedPackages = Array.from({ length }, (_, i) => buffer.readBigUInt64LE(start + i * 8));
    entries.set(id, { exportCount, exportBundleCount, importedPackages }); at += stride;
  }
  return entries;
}
function packageStore(container) {
  if (!cache.has(container)) {
    const index = container.chunkIds.findIndex(id => id[11] === 6);
    if (index < 0) throw Error(`Missing package store in ${container.name}`);
    cache.set(container, parsePackageStore(readChunk(container, index)));
  }
  return cache.get(container);
}
module.exports = { parsePackageStore, packageStore };

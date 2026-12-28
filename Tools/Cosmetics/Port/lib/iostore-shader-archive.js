'use strict';
// 43.11 FIoStoreShaderCodeArchive. The library stores 64-bit hashes and a
// directory. The programs live in separately addressed, compressed IoStore chunks.
const { createHash } = require('node:crypto');
const { Cursor } = require('./unversioned');
const { splitShaderCode } = require('./shader-archive');

function readIoStoreShaderArchive(bytes) {
  const cursor = new Cursor(bytes, []);
  const version = cursor.u32();
  if (version !== 1) throw Error('Unsupported IoStore shader archive version ' + version);
  const table = (width, read) => {
    const count = cursor.u32();
    if (count * width > bytes.length - cursor.at) throw Error('Truncated IoStore shader table');
    return Array.from({ length: count }, read);
  };
  const hash = length => cursor.take(length).toString('hex');
  const shaderMapHashes = table(8, () => hash(8));
  const shaderHashes = table(8, () => hash(8));
  const groupIds = table(12, () => hash(12));
  const shaderMapEntries = table(8, () => ({ shaderIndicesOffset: cursor.u32(), numShaders: cursor.u32() }));
  const shaderEntries = table(8, () => {
    const packed = cursor.u64();
    return { frequency: Number(packed & 15n), group: Number((packed >> 4n) & 0x3fffffffn), offset: Number(packed >> 34n) };
  });
  const groups = table(16, () => ({ shaderIndicesOffset: cursor.u32(), numShaders: cursor.u32(),
    uncompressedSize: cursor.u32(), compressedSize: cursor.u32() }));
  const shaderIndices = table(4, () => cursor.u32());
  if (cursor.at !== bytes.length || shaderMapHashes.length !== shaderMapEntries.length ||
    shaderHashes.length !== shaderEntries.length || groupIds.length !== groups.length) throw Error('Invalid IoStore shader archive tables');
  for (const entry of [...shaderMapEntries, ...groups]) {
    if (entry.shaderIndicesOffset + entry.numShaders > shaderIndices.length) throw Error('Invalid IoStore shader index range');
  }
  if (shaderIndices.some(index => index >= shaderEntries.length)) throw Error('Invalid IoStore shader index');
  if (shaderEntries.some(({ group, offset }) => !groups[group] || offset >= groups[group].uncompressedSize))
    throw Error('Invalid IoStore shader group offset');
  return { version, size: bytes.length, shaderMapHashes, shaderHashes, shaderMapEntries, shaderIndices, shaderEntries, groupIds, groups };
}

/** Cache the groups used by the requested shader map. Multiple programs in one
 * group share the same decompression and use the next program's offset as the end. */
function ioStoreShaderExtractor(archive, { readGroup, decompress }) {
  const cache = new Map();
  return index => {
    const entry = archive.shaderEntries[index];
    if (!Number.isInteger(index) || !entry) throw Error('Invalid IoStore shader index');
    const group = archive.groups[entry.group];
    if (!cache.has(entry.group)) {
      const id = archive.groupIds[entry.group];
      const raw = readGroup(id);
      if (!Buffer.isBuffer(raw) || raw.length !== group.compressedSize || group.uncompressedSize > 64 * 1024 ** 2 ||
        group.compressedSize > group.uncompressedSize) throw Error('Invalid IoStore shader group size for ' + id);
      const decoded = raw.length === group.uncompressedSize ? raw : decompress(raw, group.uncompressedSize);
      if (!Buffer.isBuffer(decoded) || decoded.length !== group.uncompressedSize)
        throw Error('IoStore shader group decompressed size mismatch for ' + id);
      const start = group.shaderIndicesOffset;
      const indices = archive.shaderIndices.slice(start, start + group.numShaders).sort((a, b) =>
        archive.shaderEntries[a].offset - archive.shaderEntries[b].offset);
      const ends = new Map();
      indices.forEach((shader, i) => {
        const current = archive.shaderEntries[shader];
        const next = archive.shaderEntries[indices[i + 1]]?.offset ?? decoded.length;
        if (current.group !== entry.group || current.offset >= next) throw Error('Invalid IoStore shader program range for ' + id);
        ends.set(shader, next);
      });
      cache.set(entry.group, { decoded, ends });
    }
    const { decoded, ends } = cache.get(entry.group);
    if (!ends.has(index)) throw Error('Shader group does not reference program ' + index);
    const data = decoded.subarray(entry.offset, ends.get(index)), split = splitShaderCode(data);
    return { data, ...split, index, hash: archive.shaderHashes[index], frequency: entry.frequency,
      dataSha1: createHash('sha1').update(data).digest('hex'), hashVerified: false, hashVerification: 'iostore-compiler-id' };
  };
}

module.exports = { readIoStoreShaderArchive, ioStoreShaderExtractor };

'use strict';
// UE4 FSerializedShaderArchive v2. Field layout reference:
// https://github.com/FabianFG/CUE4Parse/blob/master/CUE4Parse/UE4/Shaders/FSerializedShaderArchive.cs
// Read table metadata separately from code: Fortnite's Chunk10 exceeds 1 GiB.
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const sha1 = data => crypto.createHash('sha1').update(data).digest('hex');

function readerOf(input) {
  if (Buffer.isBuffer(input)) return { size: input.length, read: (offset, length) => input.subarray(offset, offset + length) };
  if (!input || !Number.isSafeInteger(input.size) || input.size < 0 || typeof input.read !== 'function') throw Error('Shader archive requires a Buffer or a sized random reader');
  return input;
}
function readExact(reader, offset, length) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > reader.size) throw Error('Truncated shader archive');
  const limit = 4 * 1024 * 1024;
  const range = (at, size) => {
    const bytes = reader.read(at, size);
    if (!Buffer.isBuffer(bytes) || bytes.length !== size) throw Error('Shader archive reader returned a short range');
    return bytes;
  };
  if (length <= limit) return range(offset, length);
  const result = Buffer.allocUnsafe(length);
  for (let done = 0; done < length; done += limit) range(offset + done, Math.min(limit, length - done)).copy(result, done);
  return result;
}
function readShaderArchive(input, { maxMetadataBytes = 128 * 1024 * 1024, maxEntries = 8_000_000 } = {}) {
  const reader = readerOf(input);
  let position = 0;
  const take = length => {
    if (!Number.isSafeInteger(length) || length < 0 || position + length > maxMetadataBytes) throw Error('Shader archive metadata exceeds limit');
    const bytes = readExact(reader, position, length); position += length; return bytes;
  };
  const version = take(4).readUInt32LE();
  if (version !== 2) throw Error('Unsupported shader archive version ' + version + '; expected UE4 version 2');
  const array = (stride, decode) => {
    const count = take(4).readInt32LE();
    if (count < 0 || count > maxEntries) throw Error('Invalid shader archive table count');
    const bytes = take(count * stride), result = [];
    for (let index = 0; index < count; index++) result.push(decode(bytes, index * stride));
    return result;
  };
  const hashes = () => array(20, (b, at) => b.subarray(at, at + 20).toString('hex'));
  const shaderMapHashes = hashes(), shaderHashes = hashes();
  const shaderMapEntries = array(16, (b, at) => ({ shaderIndicesOffset: b.readUInt32LE(at), numShaders: b.readUInt32LE(at + 4), firstPreloadIndex: b.readUInt32LE(at + 8), numPreloadEntries: b.readUInt32LE(at + 12) }));
  const shaderEntries = array(17, (b, at) => {
    const offset = b.readBigUInt64LE(at);
    if (offset > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Shader code offset exceeds safe integer range');
    return { offset: Number(offset), size: b.readUInt32LE(at + 8), uncompressedSize: b.readUInt32LE(at + 12), frequency: b[at + 16] };
  });
  const preloadEntries = array(16, (b, at) => {
    const offset = b.readBigInt64LE(at), size = b.readBigInt64LE(at + 8);
    if (offset < 0n || size < 0n || offset + size > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Invalid shader preload range');
    return { offset: Number(offset), size: Number(size) };
  });
  const shaderIndices = array(4, (b, at) => b.readUInt32LE(at)), codeOffset = position;
  if (shaderMapHashes.length !== shaderMapEntries.length || shaderHashes.length !== shaderEntries.length) throw Error('Shader archive hash/table count mismatch');
  for (const map of shaderMapEntries) {
    if (map.shaderIndicesOffset + map.numShaders > shaderIndices.length || map.firstPreloadIndex + map.numPreloadEntries > preloadEntries.length) throw Error('Shader map references an invalid table range');
  }
  for (const index of shaderIndices) if (index >= shaderEntries.length) throw Error('Shader map references an invalid shader index');
  for (const entry of shaderEntries) {
    if (!entry.size || !entry.uncompressedSize || entry.size > entry.uncompressedSize || codeOffset + entry.offset + entry.size > reader.size) throw Error('Shader entry has an invalid code range');
  }
  for (const entry of preloadEntries) if (codeOffset + entry.offset + entry.size > reader.size) throw Error('Shader preload exceeds archive bounds');
  return { version, size: reader.size, codeOffset, shaderMapHashes, shaderHashes, shaderMapEntries, shaderEntries, preloadEntries, shaderIndices, reader };
}

function findShaderMap(archive, hashOrIndex) {
  const index = typeof hashOrIndex === 'string' ? archive.shaderMapHashes.indexOf(hashOrIndex.toLowerCase()) : hashOrIndex;
  if (!Number.isInteger(index) || index < 0 || index >= archive.shaderMapEntries.length) return null;
  const entry = archive.shaderMapEntries[index];
  return { index, hash: archive.shaderMapHashes[index], entry, shaderIndices: archive.shaderIndices.slice(entry.shaderIndicesOffset, entry.shaderIndicesOffset + entry.numShaders) };
}

// FShaderCode appends tagged optional attachments and their total size (which
// includes the final int32). GenerateOutputHash excludes these attachments.
function splitShaderCode(data) {
  if (data.length < 4) return { code: data, optionalDataBytes: 0, optionalData: [] };
  const optionalDataBytes = data.readInt32LE(data.length - 4);
  if (optionalDataBytes < 4 || optionalDataBytes > data.length) return { code: data, optionalDataBytes: 0, optionalData: [] };
  const start = data.length - optionalDataBytes, end = data.length - 4, optionalData = [];
  let position = start;
  while (position < end) {
    if (position + 5 > end) return { code: data, optionalDataBytes: 0, optionalData: [] };
    const key = data[position], size = data.readUInt32LE(position + 1); position += 5;
    if (position + size > end) return { code: data, optionalDataBytes: 0, optionalData: [] };
    optionalData.push({ key, data: data.subarray(position, position + size) }); position += size;
  }
  return { code: data.subarray(0, start), optionalDataBytes, optionalData };
}

function decompressLz4(input, expectedSize) {
  const output = Buffer.alloc(expectedSize);
  let source = 0, target = 0;
  const length = initial => {
    let size = initial;
    if (initial === 15) {
      let next;
      do {
        if (source >= input.length) throw Error('Truncated LZ4 shader length');
        next = input[source++]; size += next;
        if (size > expectedSize) throw Error('LZ4 shader length exceeds output');
      } while (next === 255);
    }
    return size;
  };
  while (source < input.length) {
    const token = input[source++], literalSize = length(token >>> 4);
    if (source + literalSize > input.length || target + literalSize > output.length) throw Error('Invalid LZ4 shader literal');
    input.copy(output, target, source, source + literalSize); source += literalSize; target += literalSize;
    if (source === input.length) break;
    if (source + 2 > input.length) throw Error('Truncated LZ4 shader match');
    const distance = input.readUInt16LE(source); source += 2;
    const matchSize = length(token & 15) + 4;
    if (!distance || distance > target || target + matchSize > output.length) throw Error('Invalid LZ4 shader back reference');
    for (let index = 0; index < matchSize; index++) output[target + index] = output[target + index - distance];
    target += matchSize;
  }
  if (target !== expectedSize) throw Error('LZ4 shader decompressed size mismatch');
  return output;
}

function extractShader(archive, index, { decompress, verifyHash = false, maxShaderBytes = 64 * 1024 * 1024 } = {}) {
  const entry = archive.shaderEntries[index];
  if (!Number.isInteger(index) || !entry) throw Error('Invalid shader index');
  if (entry.uncompressedSize > maxShaderBytes) throw Error('Shader exceeds decompression limit');
  const encoded = readExact(archive.reader, archive.codeOffset + entry.offset, entry.size);
  let data, compression = 'none';
  if (entry.size === entry.uncompressedSize) data = Buffer.from(encoded);
  else if (decompress) {
    data = decompress(encoded, entry.uncompressedSize, { ...entry, index }); compression = 'custom';
  } else {
    try {
      data = zlib.inflateSync(encoded, { maxOutputLength: Math.min(maxShaderBytes, entry.uncompressedSize) });
      if (data.length !== entry.uncompressedSize) throw Error('zlib shader decompressed size mismatch');
      compression = 'zlib';
    } catch (error) {
      try { data = decompressLz4(encoded, entry.uncompressedSize); compression = 'lz4'; }
      catch (lz4Error) { throw Error('Shader decompression failed (zlib/LZ4); provide the archive codec callback: ' + lz4Error.message); }
    }
  }
  if (!Buffer.isBuffer(data) || data.length !== entry.uncompressedSize) throw Error('Shader decompressed size mismatch');
  const split = splitShaderCode(data), actual = sha1(split.code), hash = archive.shaderHashes[index], hashVerified = actual === hash;
  // ShaderHashes identify compiler outputs. Some builds hash additional
  // compiler information unavailable from this code archive. A mismatch of a
  // plain byte hash is therefore explicitly unverified, not proof of damage.
  if (verifyHash && !hashVerified) throw Error('Shader compiler identity cannot be verified from raw code SHA-1 at index ' + index);
  return { index, hash, claimedShaderHash: hash, frequency: entry.frequency, compressedSize: entry.size, uncompressedSize: data.length, compression, data, ...split, sha1: actual, dataSha1: sha1(data), hashVerified, hashVerification: hashVerified ? 'raw-code-match' : 'compiler-identity-unverified' };
}

module.exports = { readShaderArchive, findShaderMap, extractShader, splitShaderCode, decompressLz4 };

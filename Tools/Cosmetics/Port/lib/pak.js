'use strict';
// SaturnFN paks. Version 3 is the layout of our first paks (z_BubbleBuilds_P) and stays byte for byte what earlier
// builds wrote. Version 8 adds what the 13.40 client needs to defer a pak until its key arrives, as it does for the
// game's own encrypted chunks: the AES key GUID in the footer, an encrypted index and encrypted entries (AES-256-ECB,
// every compressed block padded to 16 bytes), compressed block offsets relative to their entry and named codecs.
// The client mounts such a pak once the keychain registers that GUID ("Deferring mount … until encryption key").
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), zlib = require('node:zlib');
const MAGIC = 0x5a6f12e1, AES_BLOCK = 16, CODEC_SLOTS = 5, CODEC_NAME = 32;
const FOOTER = { 3: 45, 8: 16 + 1 + 4 + 4 + 8 + 8 + 20 + CODEC_SLOTS * CODEC_NAME };
const sha1 = b => crypto.createHash('sha1').update(b).digest();
const string = s => { const bytes = Buffer.from(s + '\0', 'utf8'), b = Buffer.alloc(4 + bytes.length); b.writeInt32LE(bytes.length); bytes.copy(b, 4); return b; };
const align = n => Math.ceil(n / AES_BLOCK) * AES_BLOCK;
function safeName(name) { return typeof name === 'string' && name && !name.startsWith('/') && !name.includes('\\') && !name.split('/').some(n => !n || n === '.' || n === '..'); }

/** A pak encryption key: 32 random bytes and the GUID the keychain announces them under (32 hex digits). */
function checkKey(encryption) {
  if (!encryption) return null;
  const key = Buffer.isBuffer(encryption.key) ? encryption.key : Buffer.from(String(encryption.key || '').replace(/^0x/i, ''), 'hex');
  if (key.length !== 32 || key.every(b => !b)) throw Error('A pak encryption key is 32 bytes and not all zero');
  if (!/^[0-9a-f]{32}$/i.test(encryption.guid || '') || /^0+$/.test(encryption.guid)) throw Error('A pak encryption key GUID is 32 hex digits and not zero');
  return { key, guid: encryption.guid.toUpperCase() };
}
/** FGuid serializes as four little-endian uint32 words, in the order of its hex text. */
function guidBytes(hex) { const b = Buffer.alloc(16); for (let i = 0; i < 4; i++) b.writeUInt32LE(parseInt(hex.slice(i * 8, i * 8 + 8), 16), i * 4); return b; }
function guidHex(b) { return [0, 4, 8, 12].map(i => b.readUInt32LE(i).toString(16).padStart(8, '0')).join('').toUpperCase(); }
function aes(key, data, decrypt = false) {
  if (data.length % AES_BLOCK) throw Error('AES data must be padded to 16 bytes');
  const cipher = (decrypt ? crypto.createDecipheriv : crypto.createCipheriv)('aes-256-ecb', key, null); cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}
/** UnrealPak pads encrypted data by repeating it rather than with zeros, so the padding gives no known plaintext. */
function padded(data) {
  const size = align(data.length); if (size === data.length) return data;
  const out = Buffer.alloc(size); data.copy(out); for (let i = data.length; i < size; i++) out[i] = data[(i - data.length) % data.length];
  return out;
}

function entry({ offset, size, uncompressed, method, hash, blocks, blockSize, flags }) {
  const b = Buffer.alloc(53 + (method ? 4 + blocks.length * 16 : 0));
  b.writeBigUInt64LE(BigInt(offset)); b.writeBigUInt64LE(BigInt(size), 8); b.writeBigUInt64LE(BigInt(uncompressed), 16); b.writeUInt32LE(method, 24); hash.copy(b, 28);
  let p = 48;
  if (method) { b.writeInt32LE(blocks.length, p); p += 4; for (const [a, z] of blocks) { b.writeBigUInt64LE(BigInt(a), p); b.writeBigUInt64LE(BigInt(z), p + 8); p += 16; } }
  b[p++] = flags; b.writeUInt32LE(method ? blockSize : 0, p); return b;
}

/** Writes entries one at a time to `write` (a function taking a Buffer), then the index and the footer. */
class PakWriter {
  constructor(write, { mount = '../../../', compress = name => /(?:^|\/)AssetRegistry\.bin$|\.metalmap$/i.test(name), blockSize = 65536, version, encryption } = {}) {
    if (!(blockSize > 0 && blockSize <= 1024 * 1024)) throw Error('Invalid compression block size');
    this.encryption = checkKey(encryption);
    this.version = version ?? (this.encryption ? 8 : 3);
    if (![3, 8].includes(this.version)) throw Error('SaturnFN writes pak versions 3 and 8');
    if (this.encryption && this.version !== 8) throw Error('Encrypted paks need version 8 (key GUID in the footer)');
    Object.assign(this, { write, mount, compress, blockSize, position: 0, index: [], seen: new Set(), compressed: false });
  }
  emit(buffer) { this.write(buffer); this.position += buffer.length; }
  add(name, value) {
    if (!safeName(name) || this.seen.has(name.toLowerCase())) throw Error(`Unsafe or duplicate pak path: ${name}`); this.seen.add(name.toLowerCase());
    const data = Buffer.from(value), useCompression = data.length > 0 && (typeof this.compress === 'function' ? this.compress(name) : !!this.compress);
    // Version 3 output must stay identical to earlier builds, which used zlib's default level.
    const level = this.version === 3 ? zlib.constants.Z_DEFAULT_COMPRESSION : 9;
    const pieces = useCompression ? Array.from({ length: Math.ceil(data.length / this.blockSize) }, (_, i) => zlib.deflateSync(data.subarray(i * this.blockSize, (i + 1) * this.blockSize), { level })) : [data];
    if (useCompression) this.compressed = true;
    const encrypted = !!this.encryption && data.length > 0, stored = encrypted ? pieces.map(p => aes(this.encryption.key, padded(p))) : pieces;
    const method = useCompression ? 1 : 0, headerSize = 53 + (method ? 4 + pieces.length * 16 : 0), blocks = [], start = this.position;
    // Block ends exclude the AES padding; the next block starts after it. Version 8 counts from the entry's header.
    let at = start + headerSize;
    if (method) for (const [i, piece] of pieces.entries()) { const base = this.version >= 5 ? start : 0; blocks.push([at - base, at - base + piece.length]); at += stored[i].length; }
    const payload = Buffer.concat(stored), hash = sha1(payload), flags = encrypted ? 1 : 0;
    const fields = { size: method ? payload.length : data.length, uncompressed: data.length, method, hash, blocks, blockSize: this.blockSize, flags };
    this.emit(entry({ offset: 0, ...fields })); this.emit(payload);
    this.index.push(string(name), entry({ offset: start, ...fields }));
  }
  finish() {
    const count = Buffer.alloc(4); count.writeInt32LE(this.index.length / 2);
    const plain = Buffer.concat([string(this.mount), count, ...this.index]), offset = this.position;
    const indexData = this.encryption ? padded(plain) : plain, hash = sha1(indexData);
    this.emit(this.encryption ? aes(this.encryption.key, indexData) : indexData);
    if (this.version === 3) {
      const foot = Buffer.alloc(FOOTER[3]);
      foot.writeUInt32LE(MAGIC, 1); foot.writeInt32LE(3, 5); foot.writeBigUInt64LE(BigInt(offset), 9); foot.writeBigUInt64LE(BigInt(indexData.length), 17); hash.copy(foot, 25);
      this.emit(foot);
    } else {
      const foot = Buffer.alloc(FOOTER[8]);
      if (this.encryption) { guidBytes(this.encryption.guid).copy(foot, 0); foot[16] = 1; }
      foot.writeUInt32LE(MAGIC, 17); foot.writeInt32LE(8, 21); foot.writeBigUInt64LE(BigInt(offset), 25); foot.writeBigUInt64LE(BigInt(indexData.length), 33); hash.copy(foot, 41);
      if (this.compressed) foot.write('Zlib', 61, 'ascii');
      this.emit(foot);
    }
    return { files: this.index.length / 2, size: this.position, version: this.version, encrypted: !!this.encryption, keyGuid: this.encryption?.guid ?? null };
  }
}
const byName = (a, b) => a.localeCompare(b, 'en');

function buildPak(entries, options) {
  const parts = [], writer = new PakWriter(part => parts.push(part), options);
  for (const { name, data } of [...entries].sort((a, b) => byName(a.name, b.name))) writer.add(name, data);
  writer.finish();
  return Buffer.concat(parts);
}
function listFiles(root) {
  return fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en')).flatMap(e => {
    if (e.name.startsWith('.')) return [];
    if (e.isSymbolicLink()) throw Error('Symlink in pak input: ' + path.join(root, e.name));
    return e.isDirectory() ? listFiles(path.join(root, e.name)) : [path.join(root, e.name)];
  });
}
/** Streams the files of `root` (or `files`, paths under it) into `output`, so a pak never sits whole in memory. */
function writePak(root, output, options = {}) {
  const files = (options.files || listFiles(root)).map(file => ({ file, name: path.relative(root, file).split(path.sep).join('/') })).sort((a, b) => byName(a.name, b.name));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const temporary = output + '.partial', fd = fs.openSync(temporary, 'w'), digest = crypto.createHash('sha256');
  let info;
  try {
    const writer = new PakWriter(part => { fs.writeSync(fd, part); digest.update(part); }, options);
    for (const { file, name } of files) writer.add(name, fs.readFileSync(file));
    info = writer.finish();
  } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, output);
  return { path: output, ...info, sha256: digest.digest('hex') };
}

/** Reads `length` bytes at `offset` from a Buffer or an open file. */
function source(input) {
  if (Buffer.isBuffer(input)) return { size: input.length, at: (offset, length) => input.subarray(offset, offset + length), close() {} };
  const fd = fs.openSync(input, 'r'), size = fs.fstatSync(fd).size;
  return { size, at(offset, length) { const b = Buffer.alloc(length); fs.readSync(fd, b, 0, length, offset); return b; }, close() { fs.closeSync(fd); } };
}
function footer(src) {
  for (const version of [8, 3]) {
    const size = FOOTER[version]; if (src.size < size) continue;
    const foot = src.at(src.size - size, size), at = version === 8 ? 17 : 1;
    if (foot.readUInt32LE(at) !== MAGIC) continue;
    const found = foot.readInt32LE(at + 4);
    if (found !== version) throw Error(`Expected a SaturnFN pak (version 3 or 8), found version ${found}`);
    const guid = version === 8 && !foot.subarray(0, 16).every(b => !b) ? guidHex(foot.subarray(0, 16)) : null;
    const codecs = version === 8 ? Array.from({ length: CODEC_SLOTS }, (_, i) => foot.toString('ascii', 61 + i * CODEC_NAME, 61 + (i + 1) * CODEC_NAME).replace(/\0.*$/s, '')) : ['Zlib'];
    return { version, size, guid, encryptedIndex: !!foot[at - 1], offset: Number(foot.readBigUInt64LE(at + 8)), length: Number(foot.readBigUInt64LE(at + 16)), hash: foot.subarray(at + 24, at + 44), codecs };
  }
  throw Error('Expected an unsigned SaturnFN pak (version 3 or 8)');
}
/** Visits every entry of a pak, checking index and payload hashes and decrypting with `key` when needed.
 *  `keep` decides whether an entry's data is returned (all by default). */
function scanPak(input, { key, keep = () => true } = {}) {
  const src = source(input);
  try {
    const foot = footer(src), files = new Map();
    if (foot.offset < 0 || foot.offset + foot.length !== src.size - foot.size) throw Error('Invalid pak index bounds');
    if ((foot.guid || foot.encryptedIndex) && !key) throw Error(`Pak encrypted with key ${foot.guid}: a key is needed`);
    const secret = key ? checkKey({ key, guid: foot.guid || '1'.repeat(32) }).key : null;
    let idx = src.at(foot.offset, foot.length);
    if (foot.encryptedIndex) idx = aes(secret, idx, true);
    if (!sha1(idx).equals(foot.hash)) throw Error(foot.encryptedIndex ? 'Pak index hash mismatch (wrong key?)' : 'Pak index hash mismatch');
    let p = 0;
    const need = n => { if (n < 0 || p + n > idx.length) throw Error('Truncated pak index'); };
    const i32 = () => { need(4); const v = idx.readInt32LE(p); p += 4; return v; };
    const u64 = () => { need(8); const v = Number(idx.readBigUInt64LE(p)); p += 8; if (!Number.isSafeInteger(v)) throw Error('Pak offset too large'); return v; };
    const str = () => { const n = i32(); if (n <= 0 || n > 1048576) throw Error('Invalid pak string'); need(n); const s = idx.toString('utf8', p, p + n - 1); p += n; return s; };
    const mount = str(), count = i32(); if (count < 0 || count > 1000000) throw Error('Invalid pak file count');
    for (let i = 0; i < count; i++) {
      const name = str(); if (!safeName(name) || files.has(name)) throw Error('Invalid pak path');
      const offset = u64(), compressed = u64(), uncompressed = u64(), method = i32(); need(20); const hash = idx.subarray(p, p + 20); p += 20;
      const blocks = []; if (method) { const n = i32(); if (n < 1 || n > 1000000) throw Error('Invalid compressed block count'); for (let j = 0; j < n; j++) blocks.push([u64(), u64()]); }
      need(5); const flags = idx[p++], blockSize = idx.readUInt32LE(p); p += 4;
      const encrypted = !!(flags & 1), codec = method ? foot.codecs[method - 1] : null;
      if (flags & ~1 || method < 0 || (method && codec !== 'Zlib')) throw Error('Unsupported pak entry codec or flags: ' + name);
      if (encrypted && !secret) throw Error('Encrypted pak entry without a key: ' + name);
      const headerSize = 53 + (method ? 4 + blocks.length * 16 : 0), base = foot.version >= 5 ? offset : 0;
      const ranges = method ? blocks.map(([a, z]) => [base + a, z - a]) : [[offset + headerSize, uncompressed]];
      let at = offset + headerSize; const hasher = crypto.createHash('sha1'), out = [];
      for (const [start, length] of ranges) {
        if (start !== at || length < 0) throw Error('Invalid compression block bounds: ' + name);
        const stored = src.at(start, encrypted ? align(length) : length); at += stored.length; hasher.update(stored);
        const plain = encrypted ? aes(secret, stored, true).subarray(0, length) : stored;
        out.push(method ? zlib.inflateSync(plain) : plain);
      }
      if (at > foot.offset) throw Error('Pak payload outside data region');
      if (!hasher.digest().equals(hash)) throw Error('Pak payload hash mismatch: ' + name);
      if (at - offset - headerSize !== (method ? compressed : (encrypted ? align(compressed) : compressed))) throw Error('Pak entry size mismatch: ' + name);
      const data = Buffer.concat(out); if (data.length !== uncompressed) throw Error('Pak uncompressed size mismatch: ' + name);
      files.set(name, { data: keep(name) ? data : null, compressed, uncompressed, method, blocks, blockSize, encrypted });
    }
    if (p !== idx.length && !(foot.encryptedIndex && p > idx.length - AES_BLOCK)) throw Error('Trailing pak index bytes');
    return { mount, files, version: foot.version, keyGuid: foot.guid, encryptedIndex: foot.encryptedIndex };
  } finally { src.close(); }
}
function readPak(input, options = {}) { return scanPak(input, options); }
module.exports = { buildPak, writePak, readPak, scanPak, listFiles, safeName, PakWriter, guidBytes, guidHex };

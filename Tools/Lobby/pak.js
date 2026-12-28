'use strict';
// Read only the indexes and requested small files from the user's UE 4.26 paks.
const fs = require('node:fs');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

class Reader {
  constructor(buffer) { this.buffer = buffer; this.pos = 0; }
  take(size) {
    if (size < 0 || this.pos + size > this.buffer.length) throw new Error('Truncated pak index');
    const result = this.buffer.subarray(this.pos, this.pos + size); this.pos += size; return result;
  }
  i32() { return this.take(4).readInt32LE(); }
  u32() { return this.take(4).readUInt32LE(); }
  u64() {
    const value = this.take(8).readBigUInt64LE();
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Pak offset too large');
    return Number(value);
  }
  string() {
    const length = this.i32();
    if (Math.abs(length) > 1048576) throw new Error('Wrong AES key or invalid FString');
    if (!length) return '';
    const value = this.take(Math.abs(length) * (length < 0 ? 2 : 1));
    return value.subarray(0, value.length - (length < 0 ? 2 : 1)).toString(length < 0 ? 'utf16le' : 'utf8');
  }
}

function decrypt(data, key) {
  if (!/^(?:0x)?[a-f0-9]{64}$/i.test(key || '')) throw new Error('A 256-bit AES key is required');
  const cipher = crypto.createDecipheriv('aes-256-ecb', Buffer.from(key.replace(/^0x/i, ''), 'hex'), null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

class Pak {
  constructor(filename, keys) {
    this.filename = filename;
    this.fd = fs.openSync(filename, 'r');
    try {
      const size = fs.fstatSync(this.fd).size;
      const footer = this.readAt(size - 256, 256);
      const magic = footer.indexOf(Buffer.from('e1126f5a', 'hex'));
      if (magic < 17) throw new Error('Invalid pak footer');
      const version = footer.readUInt32LE(magic + 4);
      if (version !== 11) throw new Error(`Unsupported pak version ${version}; expected UE 4.26 v11`);
      this.guid = [0, 4, 8, 12].map(n => footer.readUInt32LE(magic - 17 + n).toString(16).padStart(8, '0')).join('').toUpperCase();
      this.key = this.guid === '0'.repeat(32) ? keys.main : keys.dynamic[this.guid];
      this.encrypted = footer[magic - 1] !== 0;
      const offset = Number(footer.readBigUInt64LE(magic + 8));
      const indexSize = Number(footer.readBigUInt64LE(magic + 16));
      const index = this.readIndex(offset, indexSize, footer.subarray(magic + 24, magic + 44));
      const reader = new Reader(index);
      this.mount = reader.string();
      this.count = reader.i32(); reader.take(8);
      if (reader.i32()) reader.take(36); // Path hash index; filenames come from the full directory.
      if (!reader.i32()) throw new Error('Pak has no full directory index');
      const directoryOffset = reader.u64(), directorySize = reader.u64(), directoryHash = reader.take(20);
      this.encoded = reader.take(reader.i32());
      const directory = new Reader(this.readIndex(directoryOffset, directorySize, directoryHash));
      this.files = new Map();
      const folders = directory.i32();
      if (folders < 0 || folders > 1000000) throw new Error('Invalid directory count');
      for (let i = 0; i < folders; i++) {
        const folder = directory.string(), entries = directory.i32();
        if (entries < 0 || entries > this.count) throw new Error('Invalid file count');
        for (let j = 0; j < entries; j++) this.files.set(folder + directory.string(), directory.i32());
      }
    } catch (error) { this.close(); throw error; }
  }
  readAt(offset, size) {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || size > 128 * 1024 * 1024) throw new Error('Invalid pak read range');
    const buffer = Buffer.alloc(size);
    if (fs.readSync(this.fd, buffer, 0, size, offset) !== size) throw new Error('Truncated pak file');
    return buffer;
  }
  readIndex(offset, size, hash) {
    const raw = this.readAt(offset, size), data = this.encrypted ? decrypt(raw, this.key) : raw;
    if (!crypto.createHash('sha1').update(data).digest().equals(hash)) throw new Error('Pak index hash mismatch (wrong AES key or damaged pak)');
    return data;
  }
  extract(filename) {
    const location = this.files.get(filename);
    if (location === undefined || location < 0) throw new Error(`No encoded entry for ${filename}`);
    const reader = new Reader(this.encoded); reader.pos = location;
    const flags = reader.u32();
    if ((flags & 63) === 63) reader.take(4);
    const offset = flags & 0x80000000 ? reader.u32() : reader.u64();
    // The full, unencoded entry also precedes the file payload.
    const header = new Reader(this.readAt(offset, 4096));
    header.take(8);
    const compressed = header.u64(), uncompressed = header.u64(), method = header.u32();
    header.take(20);
    const blocks = [];
    if (method) {
      const count = header.i32();
      for (let i = 0; i < count; i++) blocks.push([header.u64(), header.u64()]);
    }
    const encrypted = header.take(1)[0] & 1; header.take(4);
    const readPayload = (start, length) => {
      const data = this.readAt(start, encrypted ? Math.ceil(length / 16) * 16 : length);
      return (encrypted ? decrypt(data, this.key) : data).subarray(0, length);
    };
    if (!method) return readPayload(offset + header.pos, compressed).subarray(0, uncompressed);
    if (method !== 1) throw new Error(`Unsupported compression method ${method} for ${filename}`);
    return Buffer.concat(blocks.map(([start, end]) => zlib.inflateSync(readPayload(offset + start, end - start)))).subarray(0, uncompressed);
  }
  close() { if (this.fd !== undefined) { fs.closeSync(this.fd); this.fd = undefined; } }
}

function cosmeticTemplate(filename) {
  if (!filename.endsWith('.uasset') || !filename.includes('/Athena/Items/Cosmetics/')) return null;
  const name = filename.split('/').pop().slice(0, -7);
  if (/_Random$/i.test(name)) return null;
  const types = [
    [/^CID_/i, 'AthenaCharacter'], [/^BID_/i, 'AthenaBackpack'],
    [/^(?:Pickaxe_ID_|DefaultPickaxe$)/i, 'AthenaPickaxe'], [/^(?:Glider_ID_|DefaultGlider$|Umbrella_BuildABrella$)/i, 'AthenaGlider'],
    [/^EID_/i, 'AthenaDance'], [/^(?:Trails_ID_|DefaultContrail$)/i, 'AthenaSkyDiveContrail'],
    [/^Wrap_/i, 'AthenaItemWrap'], [/^LSID_/i, 'AthenaLoadingScreen'], [/^MusicPack_/i, 'AthenaMusicPack'],
    [/^SPID_/i, 'AthenaSpray'], [/^Emoji_/i, 'AthenaEmoji'], [/^TOY_/i, 'AthenaToy'], [/^PetCarrier_/i, 'AthenaPetCarrier'],
  ];
  const match = types.find(([pattern]) => pattern.test(name));
  return match ? `${match[1]}:${name}` : null;
}

module.exports = { Pak, Reader, decrypt, cosmeticTemplate };

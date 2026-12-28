'use strict';
const fs = require('node:fs'), path = require('node:path');
const { Toc, aes, aesCtr } = require('./toc');
const runtime = require('./runtime');
class Reader {
  constructor(b) { this.b = b; this.p = 0; }
  u8() { return this.b[this.p++]; } u32() { const v = this.b.readUInt32LE(this.p); this.p += 4; return v; }
  i32() { const v = this.b.readInt32LE(this.p); this.p += 4; return v; }
  str() { const l = this.i32(); if (!l) return ''; const s = l < 0 ? this.b.toString('utf16le', this.p, this.p - l * 2 - 2) : this.b.toString('latin1', this.p, this.p + l - 1); this.p += l < 0 ? -l * 2 : l; return s; }
}
const be5 = (b, o) => b[o] * 2 ** 32 + b.readUInt32BE(o + 1);
class Container {
  constructor(utoc, keys = runtime.current().sourceKeys) {
    const t = this.toc = new Toc(utoc), b = t.buf;
    this.name = path.basename(utoc, '.utoc'); this.ucas = utoc.replace(/\.utoc$/, '.ucas');
    let p = t.headerSize;
    this.chunkIds = []; for (let i = 0; i < t.entryCount; i++, p += 12) this.chunkIds.push(b.subarray(p, p + 12));
    this.offLen = []; for (let i = 0; i < t.entryCount; i++, p += 10) this.offLen.push([be5(b, p), be5(b, p + 5)]);
    // UE5 puts the perfect-hash tables between the chunk ranges and compressed blocks.
    if (t.version >= 4) p += t.seedsCount * 4;
    if (t.version >= 5) p += t.noHashCount * 4;
    this.blocks = [];
    for (let i = 0; i < t.blockCount; i++, p += 12) {
      const off = b.readUInt32LE(p) + b[p + 4] * 2 ** 32;
      const csize = b[p + 5] | b[p + 6] << 8 | b[p + 7] << 16, usize = b[p + 8] | b[p + 9] << 8 | b[p + 10] << 16;
      this.blocks.push({ off, csize, usize, method: b[p + 11] });
    }
    const ivCount = t.encryptionMethod === 2 ? t.blockCount + Number(!!(t.flags & 8)) : 0;
    if (t.encryptionIVCount !== ivCount || t.encryptionMethod > 2)
      throw Error(`Unsupported encryption layout in ${this.name}`);
    this.ivs = b.subarray(p, p + ivCount * 12);
    p += ivCount * 12;
    this.methods = []; for (let i = 0; i < t.methodCount; i++, p += t.methodLength) this.methods.push(b.toString('latin1', p, p + t.methodLength).replace(/\0.*$/s, ''));
    if (t.flags & 4) { const hs = b.readInt32LE(p); p += 4 + hs * 2 + t.blockCount * 20; }
    this.key = t.flags & 2 ? (t.guid === '0'.repeat(32) ? keys.main : keys.dynamic?.[t.guid]) : null;
    if (p + t.dirSize > b.length) throw Error(`Truncated directory index in ${this.name}`);
    const dir = this.decrypt(b.subarray(p, p + t.dirSize), t.blockCount);
    this.files = new Map();
    if (dir.length) this.parseDir(new Reader(dir));
  }
  decrypt(data, block) {
    if (!(this.toc.flags & 2) || !data.length) return data;
    if (!this.key) throw Error(`no key for ${this.name} ${this.toc.guid}`);
    const key = this.key.replace(/^0x/i, '');
    return this.toc.encryptionMethod === 2
      ? aesCtr(data, key, this.ivs.subarray(block * 12, (block + 1) * 12))
      : aes(data, key);
  }
  parseDir(r) {
    const mount = r.str();
    const dirs = []; for (let n = r.u32(), i = 0; i < n; i++) dirs.push([r.u32(), r.u32(), r.u32(), r.u32()]);
    const files = []; for (let n = r.u32(), i = 0; i < n; i++) files.push([r.u32(), r.u32(), r.u32()]);
    const strings = []; for (let n = r.u32(), i = 0; i < n; i++) strings.push(r.str());
    const NONE = 0xffffffff;
    const walk = (d, prefix) => {
      for (let i = d; i !== NONE; i = dirs[i][2]) {
        const [name, child, , file] = dirs[i];
        const p = name === NONE ? prefix : prefix + strings[name] + '/';
        for (let f = file; f !== NONE; f = files[f][1]) this.files.set(p + strings[files[f][0]], files[f][2]);
        if (child !== NONE) walk(child, p);
      }
    };
    walk(0, mount.replace(/^(\.\.\/)+/, ''));
  }
}
module.exports = { Container, Reader };

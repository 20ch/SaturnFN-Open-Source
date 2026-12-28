'use strict';
const fs = require('node:fs'), crypto = require('node:crypto');
const aes = (buf, key) => { const d = crypto.createDecipheriv('aes-256-ecb', Buffer.from(key, 'hex'), null); d.setAutoPadding(false); return Buffer.concat([d.update(buf), d.final()]); };
class Toc {
  constructor(file) {
    this.file = file; const b = this.buf = fs.readFileSync(file);
    if (b.toString('latin1', 0, 16) !== '-==--==--==--==-') throw new Error('bad toc magic');
    this.version = b[16]; this.headerSize = b.readUInt32LE(20); this.entryCount = b.readUInt32LE(24);
    this.blockCount = b.readUInt32LE(28); this.blockEntrySize = b.readUInt32LE(32);
    this.methodCount = b.readUInt32LE(36); this.methodLength = b.readUInt32LE(40); this.blockSize = b.readUInt32LE(44);
    this.dirSize = b.readUInt32LE(48); this.partitionCount = b.readUInt32LE(52);
    this.containerId = b.readBigUInt64LE(56);
    this.guid = [0, 4, 8, 12].map(n => b.readUInt32LE(64 + n).toString(16).padStart(8, '0')).join('').toUpperCase();
    this.flags = b[80]; this.seedsCount = b.readUInt32LE(84); this.partitionSize = b.readBigUInt64LE(88);
    this.noHashCount = b.readUInt32LE(96);
    this.encryptionMethod = this.version >= 10 ? b[81] : this.flags & 2 ? 1 : 0;
    this.encryptionIVCount = this.version >= 10 ? b.readUInt32LE(104) : 0;
  }
}
function aesCtr(buffer, key, prefix) {
  if (prefix.length !== 12) throw Error('Invalid IoStore counter prefix');
  const iv = Buffer.alloc(16);
  prefix.copy(iv);
  const decipher = crypto.createDecipheriv('aes-256-ctr', Buffer.from(key, 'hex'), iv);
  return Buffer.concat([decipher.update(buffer), decipher.final()]);
}
module.exports = { Toc, aes, aesCtr };
if (require.main === module) {
  const dir = process.argv[2];
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.utoc') && !n.startsWith('._')).sort()) {
    const t = new Toc(dir + '/' + f);
    console.log(`${f} v${t.version} hdr=${t.headerSize} entries=${t.entryCount} blocks=${t.blockCount}/${t.blockEntrySize} methods=${t.methodCount}x${t.methodLength} bs=${t.blockSize} dir=${t.dirSize} parts=${t.partitionCount} flags=${t.flags} guid=${t.guid} seeds=${t.seedsCount} nohash=${t.noHashCount}`);
  }
}

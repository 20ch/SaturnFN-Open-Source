'use strict';
// Copy the 17.40 source mips into the 13.40 template textures, level by level, same sizes and formats.
const crypto = require('node:crypto');
const { Properties, fname } = require('../properties');
const fs = require('node:fs'), path = require('node:path');
const { parse } = require('./legacy'), { load } = require('./tagged'), { parsePackage } = require('./zen');
function mips(b, start, end, format) {
  const tag = Buffer.concat([Buffer.alloc(4), Buffer.from(format + '\0')]); tag.writeInt32LE(format.length + 1, 0);
  let p = b.indexOf(tag, start); if (p < 0 || p > end) throw new Error('no ' + format);
  const sizeX = b.readInt32LE(p - 12), sizeY = b.readInt32LE(p - 8); p += tag.length;
  const first = b.readInt32LE(p), count = b.readInt32LE(p + 4); p += 8;
  const list = [];
  for (let i = 0; i < count; i++) {
    const m = { at: p }; p += 4; m.flags = b.readUInt32LE(p); m.count = b.readInt32LE(p + 4); m.size = b.readInt32LE(p + 8);
    m.offset = Number(b.readBigInt64LE(p + 12)); p += 20;
    if (m.flags & 0x40) { m.inlineAt = p; p += m.size; }
    m.x = b.readInt32LE(p); m.y = b.readInt32LE(p + 4); p += 12; list.push(m);
  }
  return { sizeX, sizeY, first, list, end: p };
}
function swap(toothBase, histAsset, format, outBase) {
  const ua = fs.readFileSync(toothBase + '.uasset'), ue = fs.readFileSync(toothBase + '.uexp');
  const bulk = fs.existsSync(toothBase + '.ubulk') ? fs.readFileSync(toothBase + '.ubulk') : null;
  const t = load(ua, ue), e = t.exports[0], body = Buffer.from(t.body), bulkStart = parse(ua).summary.bulkDataStart;
  const tm = mips(body, e.propsEnd, e.offset + e.size, format);
  const hb = fs.readFileSync(histAsset), hp = parsePackage(hb), he = hp.exports[0];
  const hm = mips(hb, he.dataOffset, he.dataOffset + he.serialSize, format);
  const hbase = histAsset.replace(/\.uasset$/, ''), files = {
    ubulk: fs.existsSync(hbase + '.ubulk') ? fs.readFileSync(hbase + '.ubulk') : null,
    uptnl: fs.existsSync(hbase + '.uptnl') ? fs.readFileSync(hbase + '.uptnl') : null,
  };
  const source = m => m.flags & 0x40 ? hb.subarray(m.inlineAt, m.inlineAt + m.size)
    : (m.flags & 0x800 ? files.uptnl : files.ubulk).subarray(m.offset, m.offset + m.size);
  const outBulk = bulk && Buffer.from(bulk), report = [];
  for (const m of tm.list) {
    const h = hm.list.find(x => x.x === m.x && x.y === m.y);
    if (!h || h.size !== m.size) throw new Error(`${format} ${m.x}x${m.y}: no matching source mip`);
    const data = source(h); if (data.length !== m.size) throw new Error('short mip ' + m.x);
    if (m.flags & 0x40) data.copy(body, m.inlineAt); else data.copy(outBulk, m.offset + bulkStart);
    report.push(`${m.x}${m.flags & 0x40 ? 'i' : ''}`);
  }
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  fs.writeFileSync(outBase + '.uasset', body.subarray(0, ua.length)); fs.writeFileSync(outBase + '.uexp', body.subarray(ua.length)); if (outBulk) fs.writeFileSync(outBase + '.ubulk', outBulk);
  return `${path.basename(toothBase)} ${tm.sizeX}px first ${tm.first}: ${report.join(' ')} (source ${hm.sizeX}px)`;
}
function writeInlineTexture(pkg, destination, pixels, format, mask = false) {
  const props = new Properties(pkg), { e, loaded } = props;
  const { list } = mips(loaded.body, e.propsEnd, e.offset + e.size, format);
  if (list.length !== 1 || !list[0].inlineAt || list[0].size !== pixels.length) throw Error('Incompatible inline texture');
  props.set('LightingGuid', 'StructProperty', crypto.createHash('md5').update(pixels).digest(), 'Guid');
  if (mask) {
    props.set('SRGB', 'BoolProperty', false);
    props.set('CompressionSettings', 'ByteProperty', fname(pkg, 'TC_Masks'), 'TextureCompressionSettings');
  }
  props.tail = Buffer.from(props.tail);
  pixels.copy(props.tail, list[0].inlineAt - e.propsEnd);
  const { ua, ue } = props.finish().build(), moved = load(ua, ue), exp = moved.exports[0];
  const mip = mips(moved.body, exp.propsEnd, exp.offset + exp.size, format).list[0];
  ue.writeBigInt64LE(BigInt(mip.inlineAt), mip.at + 16 - ua.length);
  ue.writeBigInt64LE(BigInt(exp.offset + exp.size - 8), exp.propsEnd + 20 - ua.length);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination + '.uasset', ua);
  fs.writeFileSync(destination + '.uexp', ue);
}

module.exports = { mips, swap, writeInlineTexture };

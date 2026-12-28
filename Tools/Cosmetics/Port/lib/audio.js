'use strict';
// Replace 13.40 OPUS SoundWaves (template) with 17.40 OGG waves (source), re-encoded as 13.40's UE4OPUS 60 ms packets.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const { load } = require('./tagged'), { parsePackage } = require('./zen');
const { Cursor, readStruct } = require('./unversioned');
const runtime = require('./runtime');
// Streamed audio platform data: NumChunks, format FName, chunks { bCooked, bulk header, [inline payload], DataSize, AudioDataSize }.
function chunks(b, start, end, formatIndex) {
  const tag = Buffer.alloc(8); tag.writeUInt32LE(formatIndex, 0);
  for (let p = start; p < end - 12; p++) {
    if (b.readInt32LE(p) < 1 || b.readInt32LE(p) > 64 || !b.subarray(p + 4, p + 12).equals(tag)) continue;
    const count = b.readInt32LE(p), list = []; let q = p + 12;
    try {
      for (let i = 0; i < count; i++) {
        const c = { at: q, cooked: b.readUInt32LE(q), flags: b.readUInt32LE(q + 4), count: b.readInt32LE(q + 8), size: b.readInt32LE(q + 12), offset: Number(b.readBigInt64LE(q + 16)) };
        q += 24; if (c.flags & 0x40) { c.inlineAt = q; q += c.size; }
        c.dataSizeAt = q; c.dataSize = b.readUInt32LE(q); c.audioSize = b.readUInt32LE(q + 4); q += 8; list.push(c);
      }
    } catch { continue; }
    if (q === end) return { at: p, list };
  }
  throw new Error('no streamed audio chunks');
}
function ogg17(asset) {
  const b = fs.readFileSync(asset), p = parsePackage(b), e = p.exports[0], bulkFile = asset.replace(/\.uasset$/, '.ubulk');
  const { list } = chunks(b, e.dataOffset, e.dataOffset + e.serialSize, p.names.indexOf('OGG'));
  // Short sounds keep every chunk inline and have no .ubulk at all.
  const ub = list.every(c => c.flags & 0x40) ? null : fs.readFileSync(bulkFile);
  const data = Buffer.concat(list.map(c => c.flags & 0x40 ? b.subarray(c.inlineAt, c.inlineAt + c.size) : ub.subarray(c.offset, c.offset + c.size)));
  if (data.toString('latin1', 0, 4) !== 'OggS') throw new Error('not Ogg: ' + asset);
  return data;
}

/** Reads a cooked 43.11 RADA SoundWave, including the streamed IoStore bulk chunks. */
function rada43(asset, mappings, readBulk) {
  const pkg = parsePackage(asset), e = pkg.exports.find(e => e.className === '/Script/Engine.SoundWave');
  if (!e || !pkg.bulkData?.length) throw Error('Expected a 43.11 SoundWave with bulk data');
  const c = new Cursor(asset, pkg.names, e.dataOffset), end = e.dataOffset + e.serialSize;
  readStruct(c, mappings, 'SoundWave');
  const objectGuid = c.u32(), cookedFlags = c.u32(), cuePoints = c.u32();
  if (objectGuid !== 0 || ![1, 11].includes(cookedFlags) || cuePoints !== 0)
    throw Error(`${e.name}: unsupported SoundWave flags or cue points`);
  c.take(16); // CompressedDataGuid
  const count = c.i32();
  if (count < 1 || count > pkg.bulkData.length || c.name() !== 'RADA') throw Error(`${e.name}: invalid RADA stream header`);
  let bulk;
  const chunks = Array.from({ length: count }, () => {
    const flags = c.u32(), info = pkg.bulkData[c.i32()];
    if (!(flags & 1) || (flags & ~7) || !info || info.cookedIndex) throw Error(`${e.name}: invalid audio bulk entry`);
    let bytes;
    if (flags & 4) {
      if (!(info.flags & 0x40)) throw Error(`${e.name}: expected inline audio data`);
      bytes = c.take(info.size);
    } else {
      bulk ??= readBulk();
      if (!(info.flags & 0x100) || info.offset + info.size > bulk.length) throw Error(`${e.name}: invalid streamed audio range`);
      bytes = bulk.subarray(info.offset, info.offset + info.size);
    }
    const dataSize = c.i32(), audioSize = c.i32();
    if (audioSize < 0 || audioSize > dataSize || dataSize > bytes.length) throw Error(`${e.name}: invalid streamed audio size`);
    if (flags & 2) c.u32(); // Seek offset in frames
    return bytes.subarray(0, audioSize);
  });
  if (c.at !== end || chunks[0].toString('ascii', 0, 4) !== 'ADAR') throw Error(`${e.name}: invalid RADA payload`);
  return Buffer.concat(chunks);
}

function oggPackets(buf) {
  const packets = []; let cur = [], serial;
  for (let p = 0; p < buf.length;) {
    if (p + 27 > buf.length) throw new Error('truncated Ogg page header');
    if (buf.toString('latin1', p, p + 4) !== 'OggS') throw new Error('bad Ogg page at ' + p);
    if (buf[p + 4] !== 0) throw new Error('unsupported Ogg version');
    if (!!(buf[p + 5] & 1) !== !!cur.length) throw new Error('broken Ogg packet continuation');
    const nextSerial = buf.readUInt32LE(p + 14);
    if (serial !== undefined && serial !== nextSerial) throw new Error('multiplexed Ogg streams are unsupported');
    serial = nextSerial;
    const segs = buf[p + 26], table = buf.subarray(p + 27, p + 27 + segs); let q = p + 27 + segs;
    if (table.length !== segs || q + table.reduce((a, b) => a + b, 0) > buf.length) throw new Error('truncated Ogg page body');
    for (const len of table) { cur.push(buf.subarray(q, q + len)); q += len; if (len < 255) { packets.push(Buffer.concat(cur)); cur = []; } }
    p = q;
  }
  if (cur.length) throw new Error('truncated Ogg packet');
  return packets;
}
function ue4Opus(enc) {
  if (!Number.isInteger(enc.rate) || enc.rate < 1 || enc.rate > 65535 || !Number.isInteger(enc.frames) || enc.frames < 0 || enc.frames > 0xffffffff || ![1, 2].includes(enc.channels) || !Array.isArray(enc.packets) || enc.packets.length > 65535) throw Error('Unsupported UE4OPUS dimensions');
  const header = Buffer.alloc(17); header.write('UE4OPUS'); header.writeUInt16LE(enc.rate, 8); header.writeUInt32LE(enc.frames, 10); header[14] = enc.channels; header.writeUInt16LE(enc.packets.length, 15);
  const data = Buffer.concat(enc.packets.flatMap(packet => { if (!Buffer.isBuffer(packet) || packet.length > 65535) throw Error('Invalid Opus packet'); const size = Buffer.alloc(2); size.writeUInt16LE(packet.length); return [size, packet]; }));
  return { header, data };
}
// 13.40 streams long sounds (emote music) in chunks of at most 256 KiB, each holding whole packets.
const STREAM_CHUNK = 262144;
/** Splits a UE4OPUS stream as the 13.40 cook does: the first chunk starts with the 17-byte header, every chunk holds
 *  whole u16-length-prefixed packets and stays within `chunkSize`. */
function splitStreamedOpus(header, packets, chunkSize = STREAM_CHUNK) {
  const chunks = []; let current = [header], size = header.length;
  for (const packet of packets) {
    if (packet.length > 65535) throw Error('Invalid Opus packet');
    const framed = Buffer.alloc(2 + packet.length); framed.writeUInt16LE(packet.length); packet.copy(framed, 2);
    if (framed.length + (chunks.length ? 0 : header.length) > chunkSize) throw Error('Opus packet larger than a stream chunk');
    if (size + framed.length > chunkSize) { chunks.push(Buffer.concat(current)); current = []; size = 0; }
    current.push(framed); size += framed.length;
  }
  chunks.push(Buffer.concat(current));
  return chunks;
}
function encode(ogg, work, name, binaries = {}) {
  fs.mkdirSync(work, { recursive: true });
  const o = path.join(work, name + '.ogg'), w = path.join(work, name + '.wav');
  fs.writeFileSync(o, ogg);
  execFileSync(binaries.oggdec || runtime.executable('oggdec'), ['-Q', '-o', w, o]);
  return encodeWav(w, path.join(work, name + '.opus'), binaries);
}

function encodeWav(file, opusFile, binaries = {}) {
  const wav = fs.readFileSync(file);
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw Error('Expected a RIFF WAVE file: ' + file);
  let fmt, frames;
  for (let offset = 12; offset < wav.length;) {
    if (offset + 8 > wav.length) throw Error('Truncated WAV chunk header: ' + file);
    const id = wav.toString('ascii', offset, offset + 4), size = wav.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > wav.length) throw Error('Truncated WAV chunk: ' + file);
    if (id === 'fmt ' && size >= 16) fmt = { channels: wav.readUInt16LE(start + 2), rate: wav.readUInt32LE(start + 4), bits: wav.readUInt16LE(start + 14) };
    if (id === 'data' && fmt) frames = size / (fmt.channels * fmt.bits / 8);
    offset = start + size + (size & 1);
  }
  if (!Number.isInteger(frames) || frames < 1) throw Error('Invalid WAV sample count: ' + file);
  execFileSync(binaries.opusenc || runtime.executable('opusenc'), ['--quiet', '--framesize', '60', '--bitrate', '192', '--comp', '10', file, opusFile]);
  const packets = oggPackets(fs.readFileSync(opusFile)).slice(2); // OpusHead, OpusTags
  return { ...fmt, frames, packets };
}
function writeWave(toothBase, enc, outBase) {
  const opus = ue4Opus(enc);
  const ua = fs.readFileSync(toothBase + '.uasset'), ue = fs.readFileSync(toothBase + '.uexp');
  const t = load(ua, ue), e = t.exports[0], body = Buffer.from(t.body);
  for (const prop of e.props) {
    if (prop.name === 'NumChannels') body.writeInt32LE(enc.channels, prop.valueAt);
    if (prop.name === 'SampleRate') body.writeInt32LE(enc.rate, prop.valueAt);
    if (prop.name === 'Duration') body.writeFloatLE(enc.frames / enc.rate, prop.valueAt);
  }
  const { at, list } = chunks(body, e.propsEnd, e.offset + e.size, t.names.indexOf('OPUS'));
  const [head, audio] = list;
  crypto.createHash('sha256').update(JSON.stringify([enc.rate, enc.channels, enc.frames])).update(Buffer.concat(enc.packets)).digest().subarray(0, 16).copy(body, at - 16); // CompressedDataGuid: a new sound, no stale caches
  const h = body.subarray(head.inlineAt, head.inlineAt + head.size);
  if (h.toString('latin1', 0, 7) !== 'UE4OPUS' || head.size !== 17) throw new Error('unexpected OPUS header');
  opus.header.copy(h);
  const frames = opus.data;
  body.writeInt32LE(frames.length, audio.at + 8); body.writeInt32LE(frames.length, audio.at + 12);
  body.writeUInt32LE(frames.length, audio.dataSizeAt); body.writeUInt32LE(frames.length, audio.dataSizeAt + 4);
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  fs.writeFileSync(outBase + '.uasset', body.subarray(0, ua.length)); fs.writeFileSync(outBase + '.uexp', body.subarray(ua.length)); fs.writeFileSync(outBase + '.ubulk', frames);
  return `${path.basename(toothBase)}: ${enc.channels}ch ${enc.rate} Hz ${(enc.frames / enc.rate).toFixed(3)} s, ${enc.packets.length} packets, ${frames.length} bytes`;
}
module.exports = { chunks, ogg17, rada43, encode, encodeWav, writeWave, oggPackets, ue4Opus, splitStreamedOpus, STREAM_CHUNK };

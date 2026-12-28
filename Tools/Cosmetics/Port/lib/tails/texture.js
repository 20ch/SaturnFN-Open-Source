'use strict';
// UTexture2D native data (cooked platform data), 17.40 → 13.40. Both builds write the same FTexturePlatformData:
// sizes, packed slice count, pixel format, first mip and the mips, each an FByteBulkData then its dimensions,
// ended by bIsVirtual and a None pixel format. What differs is where the payloads live: 17.40 keeps the top mips
// in .ubulk (and an optional high-resolution mip in .uptnl) at file offsets without fixup; 13.40 reads every
// streamed mip from .ubulk at an offset relative to the end of .uexp. Inline mips stay inline.
const BULK = Object.freeze({ ForceInline: 0x40, SingleUse: 0x08, InSeparateFile: 0x100, AtEndOfFile: 0x01, ForceNotInline: 0x400, Optional: 0x800 });
const INLINE_FLAGS = BULK.ForceInline | BULK.SingleUse;                                         // 0x48, as 13.40 cooks
const STREAMED_FLAGS = BULK.AtEndOfFile | BULK.InSeparateFile | BULK.ForceNotInline;           // 0x501
const HAS_OPT_DATA = 1 << 30;

const int32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const uint32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const int64 = n => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
function fstring(text) { const b = Buffer.from(text + '\0', 'latin1'); return Buffer.concat([int32(b.length), b]); }

/** Swap the green and blue channels of BC1/2/3 colour blocks while preserving their selector and alpha modes. */
function swapGreenBlue(format, payload) {
  const bc1 = format === 'PF_DXT1';
  if (!bc1 && !['PF_DXT3', 'PF_DXT5'].includes(format)) throw Error('Unsupported packed mask format: ' + format);
  const stride = bc1 ? 8 : 16, colorOffset = bc1 ? 0 : 8;
  if (payload.length % stride) throw Error('Packed mask is not a whole number of BC blocks');
  const result = Buffer.from(payload);
  const swap = endpoint => {
    const green = (endpoint >> 5) & 63, blue = endpoint & 31;
    return (endpoint & 0xf800) | (((blue << 1) | (blue >> 4)) << 5) | (green >> 1);
  };
  for (let at = colorOffset; at < result.length; at += stride) {
    const first = result.readUInt16LE(at), second = result.readUInt16LE(at + 2);
    let a = swap(first), b = swap(second);
    if (bc1 && (first > second) !== (a > b)) {
      const selectors = result.readUInt32LE(at + 4);
      if (a === b) result.writeUInt32LE(0, at + 4);
      else {
        [a, b] = [b, a];
        // In BC1 three-colour mode, the midpoint and transparent selectors keep their indices.
        const flip = first > second ? 0x55555555 : 0x55555555 & ~(selectors >>> 1);
        result.writeUInt32LE((selectors ^ flip) >>> 0, at + 4);
      }
    }
    result.writeUInt16LE(a, at);
    result.writeUInt16LE(b, at + 2);
  }
  return result;
}

/** Reads one 17.40 mip and returns its dimensions and payload. */
function readMip(cursor, sourceBulk, label) {
  if (cursor.u32() !== 1) throw Error(`${label}: uncooked texture mip`);
  const flags = cursor.u32(), count = cursor.i32(), size = cursor.i32(), offset = Number(cursor.i64());
  if (count !== size || size < 0) throw Error(`${label}: compressed or invalid mip bulk data`);
  let payload;
  if (!(flags & BULK.InSeparateFile) && !(flags & BULK.Optional)) payload = cursor.take(size);
  else {
    const file = flags & BULK.Optional ? sourceBulk.uptnl : sourceBulk.ubulk;
    if (!file || offset + size > file.length) throw Error(`${label}: mip payload missing from ${flags & BULK.Optional ? '.uptnl' : '.ubulk'}`);
    payload = file.subarray(offset, offset + size);
  }
  const x = cursor.i32(), y = cursor.i32(), z = cursor.i32();
  return { inline: !(flags & (BULK.InSeparateFile | BULK.Optional)), payload, x, y, z };
}

/** The 13.40 tail of a Texture2D (or a subclass such as CurveLinearColorAtlas) from its 17.40 one. */
function convertTextureTail(cursor, { sourceBulk = {}, names, export: e }) {
  const label = e?.name || 'texture', parts = [], fixups = [], bulk = [];
  let length = 0, bulkLength = 0;
  const push = buffer => { parts.push(buffer); length += buffer.length; };
  push(cursor.take(4));                                        // FStripDataFlags of UTexture and UTexture2D
  const cooked = cursor.u32(); push(uint32(cooked));
  if (cooked !== 1) throw Error(`${label}: texture without cooked platform data`);
  for (;;) {
    const format = cursor.name(); push(names.fname(format));
    if (format === 'None') break;
    cursor.i64();                                              // skip offset: rewritten below
    const skipAt = length; push(int64(0));
    const sizeX = cursor.i32(), sizeY = cursor.i32(), packed = cursor.u32(), pixelFormat = cursor.string();
    if (packed & HAS_OPT_DATA) throw Error(`${label}: texture tail data (OptData) has no 13.40 form`);
    push(Buffer.concat([int32(sizeX), int32(sizeY), uint32(packed), fstring(pixelFormat)]));
    const firstMip = cursor.i32(), count = cursor.i32();
    push(Buffer.concat([int32(firstMip), int32(count)]));
    for (let i = 0; i < count; i++) {
      const mip = readMip(cursor, sourceBulk, label);
      const header = Buffer.concat([uint32(1), uint32(mip.inline ? INLINE_FLAGS : STREAMED_FLAGS), int32(mip.payload.length), int32(mip.payload.length)]);
      push(header);
      if (mip.inline) {
        fixups.push({ at: length, kind: 'exportOffset', value: length + 8 }); push(int64(0)); push(Buffer.from(mip.payload));
      } else {
        fixups.push({ at: length, kind: 'bulkOffset', value: bulkLength }); push(int64(0));
        bulk.push(mip.payload); bulkLength += mip.payload.length;
      }
      push(Buffer.concat([int32(mip.x), int32(mip.y), int32(mip.z)]));
    }
    const isVirtual = cursor.u32(); push(uint32(isVirtual));
    if (isVirtual) throw Error(`${label}: virtual textures have no 13.40 form`);
    // The skip offset points at the next pixel format name.
    fixups.push({ at: skipAt, kind: 'exportOffset', value: length });
  }
  return { data: Buffer.concat(parts), bulk: Buffer.concat(bulk), fixups };
}

module.exports = { convertTextureTail, readMip, swapGreenBlue, BULK };

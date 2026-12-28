/** A 64-bit Mach-O header with a single LC_UUID command. */
export function makeMachO(uuid: string): Buffer {
  const buffer = Buffer.alloc(32 + 24);
  buffer.writeUInt32LE(0xfeedfacf, 0); buffer.writeUInt32LE(0x01000007, 4); buffer.writeUInt32LE(3, 8);
  buffer.writeUInt32LE(2, 12); buffer.writeUInt32LE(1, 16); buffer.writeUInt32LE(24, 20);
  buffer.writeUInt32LE(0x1b, 32); buffer.writeUInt32LE(24, 36);
  Buffer.from(uuid.replace(/-/g, ''), 'hex').copy(buffer, 40);
  return buffer;
}

/** A universal binary: big-endian fat header, each slice aligned to 4 KiB. */
export function makeFat(slices: Array<{ cpuType: number; data: Buffer }>): Buffer {
  const header = Buffer.alloc(8 + 20 * slices.length);
  header.writeUInt32BE(0xcafebabe, 0); header.writeUInt32BE(slices.length, 4);
  const parts: Buffer[] = [];
  let offset = 4096;
  slices.forEach((slice, index) => {
    const at = 8 + 20 * index;
    header.writeUInt32BE(slice.cpuType, at); header.writeUInt32BE(3, at + 4);
    header.writeUInt32BE(offset, at + 8); header.writeUInt32BE(slice.data.length, at + 12); header.writeUInt32BE(12, at + 16);
    parts.push(slice.data);
    offset += Math.ceil(slice.data.length / 4096) * 4096;
  });
  const out = Buffer.alloc(offset);
  header.copy(out, 0);
  let cursor = 4096;
  for (const part of parts) { part.copy(out, cursor); cursor += Math.ceil(part.length / 4096) * 4096; }
  return out;
}

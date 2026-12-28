'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const runtime = require('./runtime');

const types = [
  'ByteProperty', 'BoolProperty', 'IntProperty', 'FloatProperty', 'ObjectProperty', 'NameProperty',
  'DelegateProperty', 'DoubleProperty', 'ArrayProperty', 'StructProperty', 'StrProperty', 'TextProperty',
  'InterfaceProperty', 'MulticastDelegateProperty', 'WeakObjectProperty', 'LazyObjectProperty',
  'AssetObjectProperty', 'SoftObjectProperty', 'UInt64Property', 'UInt32Property', 'UInt16Property',
  'Int64Property', 'Int16Property', 'Int8Property', 'MapProperty', 'SetProperty', 'EnumProperty',
  'FieldPathProperty', 'OptionalProperty', 'Utf8StrProperty', 'AnsiStrProperty', 'ClassProperty',
  'MulticastInlineDelegateProperty', 'SoftClassProperty', 'VerseStringProperty', 'VerseDynamicProperty',
  'VerseFunctionProperty',
];

function decompress(file, offset, packedSize, unpackedSize, method) {
  const packed = file.subarray(offset, offset + packedSize);
  if (packed.length !== packedSize) throw Error('Truncated usmap payload');
  let data;
  switch (method) {
    case 0: data = packed; break;
    case 1: {
      const cfg = runtime.current(), hash = crypto.createHash('sha256').update(file).digest('hex');
      const input = path.join(cfg.workDir, 'mapping-' + hash + '.compressed');
      const output = path.join(cfg.workDir, 'mapping-' + hash + '.raw');
      if (!fs.existsSync(output) || fs.statSync(output).size !== unpackedSize) {
        const header = Buffer.alloc(8);
        header.writeUInt32LE(packedSize);
        header.writeUInt32LE(unpackedSize, 4);
        fs.writeFileSync(input, Buffer.concat([header, packed]));
        const job = spawnSync(cfg.oodleHelper || path.join(cfg.toolsDir, 'oodle'), [cfg.oodleLibrary, input, output], { encoding: 'utf8' });
        if (job.status !== 0) throw Error(job.stderr || job.error?.message || 'Oodle usmap decompression failed');
      }
      data = fs.readFileSync(output);
      break;
    }
    case 2: data = zlib.brotliDecompressSync(packed); break;
    case 3: {
      if (zlib.zstdDecompressSync) {
        data = zlib.zstdDecompressSync(packed);
        break;
      }
      const job = spawnSync(runtime.executable('zstd'), ['-dqc'], { input: packed, maxBuffer: unpackedSize + 1 });
      if (job.status !== 0) throw Error(job.stderr?.toString() || job.error?.message || 'Zstandard usmap decompression failed');
      data = job.stdout;
      break;
    }
    default: throw Error('Unsupported usmap compression ' + method);
  }
  if (data.length !== unpackedSize) throw Error('Unexpected usmap decompressed length');
  return data;
}

function read(file = runtime.current().mappings) {
  const b = fs.readFileSync(file);
  if (b.length < 12 || b.readUInt16LE(0) !== 0x30c4 || b[2] > 5) throw Error('Invalid usmap header');
  const version = b[2], methodAt = version ? 7 : 3;
  if (version && b.readUInt32LE(3)) throw Error('Version info in usmap headers is unsupported');
  const data = decompress(b, methodAt + 9, b.readUInt32LE(methodAt + 1), b.readUInt32LE(methodAt + 5), b[methodAt]);
  let at = 0;
  const u8 = () => data.readUInt8(at++);
  const u16 = () => { const value = data.readUInt16LE(at); at += 2; return value; };
  const u32 = () => { const value = data.readUInt32LE(at); at += 4; return value; };
  const i32 = () => { const value = data.readInt32LE(at); at += 4; return value; };
  const i64 = () => { const value = data.readBigInt64LE(at); at += 8; return value; };
  const names = Array.from({ length: u32() }, () => {
    const size = version >= 2 ? u16() : u8();
    if (at + size > data.length) throw Error('Truncated usmap name');
    const name = data.toString('utf8', at, at + size);
    at += size;
    return name;
  });
  const name = () => names[i32()] ?? null;
  const enums = Object.create(null);
  for (let n = u32(); n--;) {
    const key = name(), entries = version >= 4 ? Object.create(null) : [];
    const count = version >= 3 ? u16() : u8();
    for (let i = 0; i < count; i++) {
      const value = version >= 4 ? i64().toString() : i;
      entries[value] = name();
    }
    if (version >= 4) enums[key] ??= entries;
    else enums[key] = entries;
  }
  function type() {
    const property = { type: types[u8()] };
    switch (property.type) {
      case 'StructProperty': property.struct = name(); break;
      case 'ArrayProperty': case 'SetProperty': case 'OptionalProperty': property.inner = type(); break;
      case 'EnumProperty': property.inner = type(); property.enum = name(); break;
      case 'MapProperty': property.inner = type(); property.value = type(); break;
    }
    return property;
  }
  const structs = Object.create(null);
  for (let n = u32(); n--;) {
    const struct = { name: name(), super: name(), count: u16(), props: {} };
    for (let m = u16(); m--;) {
      const index = u16(), arrayDim = u8(), key = name(), descriptor = type();
      for (let j = 0; j < arrayDim; j++) struct.props[index + j] = { index: index + j, name: key, ...descriptor };
    }
    structs[struct.name] = struct;
  }
  return { structs, enums };
}

function schema(mappings, name) {
  const struct = mappings.structs[name];
  if (!struct) throw Error('schema missing ' + name);
  const props = Array.from({ length: struct.count }, (_, i) => struct.props[i] ?? { index: i, name: '?' + i });
  return struct.super ? props.concat(schema(mappings, struct.super)) : props;
}
module.exports = { read, schema };
if (require.main === module) {
  const mappings = read();
  for (const name of process.argv.slice(2)) console.log(name, JSON.stringify(schema(mappings, name), null, 2));
}

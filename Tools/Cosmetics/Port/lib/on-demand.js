'use strict';
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const runtime = require('./runtime');

function readManifest(filename, name) {
  const data = fs.readFileSync(filename), headerSize = 128, entrySize = 128;
  if (data.length < headerSize || data.toString('ascii', 0, 16) !== 'UE ON-DEMAND TOC' ||
      data.readUInt16LE(16) !== 1 || data.readUInt16LE(18) !== 2)
    throw Error('Unsupported partitioned IoStore manifest: ' + filename);
  const stringsEnd = headerSize + data.readUInt32LE(72), containerCount = data.readUInt32LE(76);
  const tableEnd = stringsEnd + containerCount * entrySize;
  if (tableEnd > data.length) throw Error('Truncated IoStore manifest tables: ' + filename);
  const stringAt = offset => {
    const start = headerSize + data.readUInt32LE(offset), end = start + data.readUInt32LE(offset + 4);
    if (end > stringsEnd) throw Error('Invalid IoStore manifest string');
    return data.toString('utf8', start, end);
  };
  const directory = stringAt(48);
  if (!/^[\w-]+(?:\/[\w-]+)*$/.test(directory)) throw Error('Invalid IoStore CDN directory');
  let entry = stringsEnd;
  while (entry < tableEnd && stringAt(entry + 24) !== name) entry += entrySize;
  if (entry === tableEnd) throw Error('Missing container in IoStore manifest: ' + name);
  const containerId = data.readBigUInt64LE(entry + 16);
  const tocHash = data.toString('hex', entry + 64, entry + 84);
  const partitionTable = tableEnd + data.readUInt32LE(entry + 36), partitionCount = data.readUInt32LE(entry + 92);
  const count = data.readUInt32LE(entry + 44);
  const chunkIds = partitionTable + partitionCount * 24, chunks = chunkIds + count * 12;
  if (chunks + count * 36 > data.length) throw Error('Truncated IoStore manifest chunks');
  const indexes = new Map();
  for (let i = 0; i < count; i++) {
    const at = chunkIds + i * 12;
    indexes.set(data.toString('hex', at, at + 12), i);
  }
  function chunk(id) {
    const index = indexes.get(id.toString('hex'));
    if (index === undefined) throw Error('Chunk missing from IoStore manifest: ' + id.toString('hex'));
    const at = chunks + index * 36, partition = data.readUInt32LE(at + 12);
    const offset = data.readUInt32LE(at + 16), rawSize = data.readUInt32LE(at + 20), size = data.readUInt32LE(at + 24);
    if (partition >= partitionCount) throw Error('IoStore manifest chunk has no partition');
    const part = partitionTable + partition * 24, partitionSize = data.readUInt32LE(part + 20);
    if (offset + size > partitionSize) throw Error('IoStore manifest chunk exceeds its partition');
    return { offset, rawSize, size, partitionSize, hash: data.toString('hex', part, part + 20) };
  }
  return { directory, containerId, tocHash, count, chunk };
}

function download(cache, url, expectedSize) {
  const filename = path.join(cache, path.posix.basename(url.pathname));
  if (fs.existsSync(filename) && (!expectedSize || fs.statSync(filename).size === expectedSize)) return filename;
  const temporary = fs.mkdtempSync(path.join(cache, '.download-')), output = path.join(temporary, 'download');
  try {
    const result = spawnSync(runtime.executable('curl'), ['-fSs', '--connect-timeout', '10', '--max-time', '120',
      '--retry', '2', '--max-filesize', String(expectedSize || 256 * 1024 ** 2), '-o', output, url.href], { encoding: 'utf8' });
    if (result.status !== 0) throw Error(`IoStore CDN download failed for ${url.pathname}: ${result.stderr || result.error}`);
    if (expectedSize && fs.statSync(output).size !== expectedSize) throw Error('IoStore CDN partition size mismatch');
    fs.renameSync(output, filename);
    return filename;
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

function open(config, name, host) {
  const origin = new URL(host);
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') throw Error('Expected an HTTPS IoStore CDN origin');
  const manifest = readManifest(path.join(config.sourcePaks, name + '.uondemandtoc'), name);
  const cache = path.join(config.workDir, 'iostore-on-demand', name);
  fs.mkdirSync(cache, { recursive: true });
  const url = suffix => new URL('/' + manifest.directory + '/' + suffix, origin);
  const filename = download(cache, url(manifest.tocHash + '.utoc'));
  return {
    filename, name,
    checkContainer(toc) {
      if (toc.containerId !== manifest.containerId || toc.entryCount !== manifest.count)
        throw Error('IoStore TOC does not match its install manifest: ' + name);
    },
    openChunk(id, length) {
      const { offset, rawSize, size, hash, partitionSize } = manifest.chunk(id);
      if (rawSize !== length) throw Error('IoStore manifest raw chunk size mismatch');
      const file = download(cache, url('chunks/' + hash.slice(0, 2) + '/' + hash + '.iopart'), partitionSize);
      return { fd: fs.openSync(file, 'r'), offset, size };
    },
  };
}

module.exports = { open };

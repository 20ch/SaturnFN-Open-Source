'use strict';
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const { Container } = require('./iostore');
const runtime = require('./runtime');
const cache = new Map(); let generation = -1;
function configured() { const cfg = runtime.current(); if (generation !== cfg.generation) { cache.clear(); generation = cfg.generation; } return cfg; }
function container(name) {
  const cfg = configured();
  if (!cache.has(name)) {
    const manifest = cfg.sourceOnDemand?.[name];
    const onDemand = manifest && require('./on-demand').open(cfg, name, manifest);
    const c = new Container(onDemand?.filename || path.join(cfg.sourcePaks, name + '.utoc'));
    if (onDemand) {
      onDemand.checkContainer(c.toc);
      c.name = onDemand.name;
      c.onDemand = onDemand;
    }
    cache.set(name, c);
  }
  return cache.get(name);
}
function decodeOodleBlocks(blocks) {
  if (!blocks.length) return [];
  const cfg = runtime.current(), temporary = fs.mkdtempSync(path.join(cfg.workDir, '.oo-'));
  const input = path.join(temporary, 'in'), output = path.join(temporary, 'out');
  try {
    const jobs = blocks.flatMap(([data, size]) => {
      const header = Buffer.alloc(8);
      header.writeUInt32LE(data.length, 0); header.writeUInt32LE(size, 4);
      return [header, data];
    });
    fs.writeFileSync(input, Buffer.concat(jobs));
    const result = spawnSync(cfg.oodleHelper || path.join(cfg.toolsDir, 'oodle'), [cfg.oodleLibrary, input, output], { encoding: 'utf8' });
    if (result.status !== 0) throw Error('Oodle: ' + (result.stderr || result.error));
    const bytes = fs.readFileSync(output);
    let offset = 0;
    const data = blocks.map(([, size]) => {
      const start = offset;
      offset += size;
      return bytes.subarray(start, offset);
    });
    if (bytes.length !== offset) throw Error('Oodle output size mismatch');
    return data;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
function readChunk(c, index) {
  const [off, len] = c.offLen[index], bs = c.toc.blockSize;
  const first = Math.floor(off / bs), last = Math.floor((off + len - 1) / bs);
  const fds = new Map(), parts = [], jobs = [];
  const streamed = c.onDemand?.openChunk(c.chunkIds[index], len);
  let streamedOffset = streamed?.offset;
  try {
    for (let i = first; i <= last; i++) {
      const b = c.blocks[i], encrypted = !!(c.toc.flags & 2);
      const size = encrypted || streamed ? Math.ceil(b.csize / 16) * 16 : b.csize;
      let fd, offset;
      if (streamed) {
        fd = streamed.fd; offset = streamedOffset; streamedOffset += size;
        if (streamedOffset > streamed.offset + streamed.size) throw Error('IoStore block exceeds on-demand chunk');
      } else {
        const partitionSize = c.toc.partitionCount > 1 ? Number(c.toc.partitionSize) : Infinity;
        const partition = Math.floor(b.off / partitionSize);
        offset = partition ? b.off % partitionSize : b.off;
        if (!fds.has(partition)) fds.set(partition, fs.openSync(partition ? c.ucas.replace(/\.ucas$/, `_s${partition}.ucas`) : c.ucas, 'r'));
        fd = fds.get(partition);
      }
      let raw = Buffer.alloc(size);
      if (fs.readSync(fd, raw, 0, size, offset) !== size) throw Error(`Truncated IoStore block ${i} in ${c.name}`);
      if (encrypted) raw = c.decrypt(raw, i);
      raw = raw.subarray(0, b.csize);
      if (!b.method) parts.push({ raw: raw.subarray(0, b.usize) });
      else { if (c.methods[b.method - 1] !== 'Oodle') throw new Error('method ' + c.methods[b.method - 1]); const part = { job: jobs.length }; jobs.push([raw, b.usize]); parts.push(part); }
    }
    if (streamed && streamedOffset !== streamed.offset + streamed.size) throw Error('IoStore on-demand chunk size mismatch');
  } finally {
    if (streamed) fs.closeSync(streamed.fd);
    for (const fd of fds.values()) fs.closeSync(fd);
  }
  const decoded = decodeOodleBlocks(jobs);
  const data = Buffer.concat(parts.map(x => x.raw ?? decoded[x.job]));
  const start = off - first * bs;
  const result = data.subarray(start, start + len);
  // UE5 package imports refer to the package store entry in their owning container.
  if (c.toc.version >= 4 && c.chunkIds[index][11] === 1) result.ioStore = { container: c, index };
  return result;
}
function readFile(containerName, file) {
  const c = container(containerName), idx = c.files.get(file);
  if (idx === undefined) throw new Error('not found ' + file);
  return readChunk(c, idx);
}
module.exports = { container, readChunk, readFile, decodeOodleBlocks, get PAKS() { return runtime.current().sourcePaks; } };

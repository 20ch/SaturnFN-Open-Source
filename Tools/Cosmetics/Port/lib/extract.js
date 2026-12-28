'use strict';
const fs = require('node:fs'), path = require('node:path');
const runtime = require('./runtime'), { container, readChunk } = require('./chunks');
const { Pak, Reader, decrypt } = require('../../../Lobby/pak');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
let source, target, sourcePaks, generation = -1;
function reset() {
  const cfg = runtime.current();
  if (generation !== cfg.generation) {
    if (target) for (const pak of new Set([...target.values()].map(v => v.pak))) pak.close();
    if (sourcePaks) for (const pak of sourcePaks) pak.close();
    source = target = sourcePaks = undefined; generation = cfg.generation;
  }
  return cfg;
}
function relativeContent(file) {
  const match = /(?:^|\/)Content\/(.+)$/.exec(file);
  if (!match || match[1].split('/').includes('..')) throw Error(`Not a safe content path: ${file}`);
  return match[1];
}
function sourceCatalog() {
  const cfg = reset(); if (source) return source;
  source = new Map(); sourcePaks = [];
  const selected = n => !cfg.sourceContainers || cfg.sourceContainers.includes(n.replace(/\.(pak|utoc)$/, ''));
  const archives = fs.readdirSync(cfg.sourcePaks).filter(n => !n.startsWith('._') && selected(n)).sort();
  for (const name of archives.filter(n => !cfg.sourceIoStoreOnly && n.endsWith('.pak'))) {
    const pak = new Pak(path.join(cfg.sourcePaks, name), cfg.sourceKeys); sourcePaks.push(pak);
    for (const file of pak.files.keys()) source.set((pak.mount + file).replace(/^(?:\.\.\/)+/, ''), { pak, file });
  }
  const onDemand = Object.keys(cfg.sourceOnDemand || {}).filter(n => selected(n)).sort();
  for (const name of archives.filter(n => n.endsWith('.utoc') && n !== 'global.utoc' && !onDemand.includes(n.slice(0, -5)))) {
    const c = container(name.slice(0, -5));
    for (const [file, index] of c.files) source.set(file, { container: c, index });
  }
  for (const name of onDemand) {
    const c = container(name);
    for (const [file, index] of c.files) source.set(file, { container: c, index });
  }
  return source;
}
function targetCatalog() {
  const cfg = reset(); if (target) return target;
  target = new Map();
  for (const name of fs.readdirSync(cfg.targetPaks).filter(n => n.endsWith('.pak') && !n.startsWith('._')).sort()) {
    const pak = new Pak(path.join(cfg.targetPaks, name), cfg.targetKeys);
    for (const file of pak.files.keys()) target.set((pak.mount + file).replace(/^(?:\.\.\/)+/, ''), { pak, file });
  }
  return target;
}
function extractSource(pattern, destination = runtime.current().sourceDir) {
  const re = pattern instanceof RegExp ? pattern : new RegExp(pattern), found = [];
  for (const [file, item] of sourceCatalog()) {
    re.lastIndex = 0; if (!re.test(file)) continue;
    const out = path.join(destination, relativeContent(file));
    fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, (item.pak ? readPakAsset(item.pak, item.file) : readChunk(item.container, item.index))); found.push(out);
  }
  return found;
}
function extractTarget(pattern, destination = runtime.current().targetDir) {
  const re = pattern instanceof RegExp ? pattern : new RegExp(pattern), found = [];
  for (const [file, item] of targetCatalog()) {
    re.lastIndex = 0; if (!re.test(file)) continue;
    const out = path.join(destination, relativeContent(file));
    fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, item.pak.extract(item.file)); found.push(out);
  }
  return found;
}
// Unreal paths ignore case ("Items/Datatables" names "Items/DataTables"): lookups fall back to a lowercase index.
const lowercase = new WeakMap();
function find(catalog, file) {
  if (catalog.has(file)) return catalog.get(file);
  if (!lowercase.has(catalog)) lowercase.set(catalog, new Map([...catalog.keys()].map(key => [key.toLowerCase(), key])));
  const actual = lowercase.get(catalog).get(file.toLowerCase());
  return actual === undefined ? undefined : catalog.get(actual);
}
/** Whether a build has a file, whatever the case of its path. */
const hasSource = file => find(sourceCatalog(), file.replace(/^\/Game\//, 'FortniteGame/Content/')) !== undefined;
const hasTarget = file => find(targetCatalog(), file.replace(/^\/Game\//, 'FortniteGame/Content/')) !== undefined;
function readTarget(file) {
  const canonical = file.replace(/^\/Game\//, 'FortniteGame/Content/');
  const item = find(targetCatalog(), canonical); if (!item) throw Error(`Target package missing: ${file}`);
  return item.pak.extract(item.file);
}
function readSource(file) {
  const canonical = file.replace(/^\/Game\//, 'FortniteGame/Content/');
  const item = find(sourceCatalog(), canonical); if (!item) throw Error(`Source package missing: ${file}`);
  return (item.pak ? readPakAsset(item.pak, item.file) : readChunk(item.container, item.index));
}
/** The codec names a v8+ pak footer lists (five 32-byte names at its very end). */
const codecs = new WeakMap();
function compressionMethods(pak) {
  if (!codecs.has(pak)) {
    const size = fs.fstatSync(pak.fd).size, table = pak.readAt(size - 160, 160);
    codecs.set(pak, Array.from({ length: 5 }, (_, i) => table.toString('latin1', i * 32, i * 32 + 32).replace(/\0.*$/s, '')));
  }
  return codecs.get(pak);
}
function readPakAsset(pak, file) {
  const location = pak.files.get(file); if (location === undefined || location < 0) throw Error('Missing pak entry '+file);
  const r = new Reader(pak.encoded); r.pos = location; const flags = r.u32(); if ((flags & 63) === 63) r.take(4); const offset = flags & 0x80000000 ? r.u32() : r.u64();
  const h = new Reader(pak.readAt(offset, Math.min(65536,fs.fstatSync(pak.fd).size-offset))); h.take(8); const compressed = h.u64(), uncompressed = h.u64(), method = h.u32(); h.take(20);
  const blocks = []; if (method) for(let n=h.i32();n--;) blocks.push([h.u64(),h.u64()]); const encrypted = h.take(1)[0]&1; const blockSize=h.u32();
  const raw = (at,size) => { const b=pak.readAt(at,encrypted?Math.ceil(size/16)*16:size); return (encrypted?decrypt(b,pak.key):b).subarray(0,size); };
  if(!method)return raw(offset+h.pos,compressed).subarray(0,uncompressed);
  // The method is 1-based into this pak's own codec table: paks list Zlib and Oodle in either order.
  const codec=compressionMethods(pak)[method-1];
  if(codec==='Zlib')return Buffer.concat(blocks.map(([a,z])=>zlib.inflateSync(raw(offset+a,z-a)))).subarray(0,uncompressed);
  if(codec!=='Oodle')throw Error('Unsupported legacy pak codec '+(codec||method));
  const cfg=runtime.current(),tmp=fs.mkdtempSync(path.join(cfg.workDir,'.pak-oodle-')),input=path.join(tmp,'input'),output=path.join(tmp,'output');
  const parts=blocks.map(([a,z],i)=>{const b=raw(offset+a,z-a),head=Buffer.alloc(8);head.writeUInt32LE(b.length);head.writeUInt32LE(Math.min(blockSize,uncompressed-i*blockSize),4);return Buffer.concat([head,b]);});
  fs.writeFileSync(input,Buffer.concat(parts));try{const job=spawnSync(cfg.oodleHelper||path.join(cfg.toolsDir,'oodle'),[cfg.oodleLibrary,input,output],{encoding:'utf8'});if(job.status!==0)throw Error(job.stderr||'Oodle failed');const data=fs.readFileSync(output);if(data.length!==uncompressed)throw Error('Oodle pak output size mismatch');return data;}finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
function close() { if (target) for (const pak of new Set([...target.values()].map(v => v.pak))) pak.close(); if(sourcePaks)for(const pak of sourcePaks)pak.close(); target = source = sourcePaks = undefined; }
module.exports = { sourceCatalog, targetCatalog, extractSource, extractTarget, readSource, readTarget, hasSource, hasTarget, relativeContent, readPakAsset, close };

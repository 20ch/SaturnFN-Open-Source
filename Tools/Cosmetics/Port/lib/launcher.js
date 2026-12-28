'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const fingerprint = bytes => ({ size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
function fingerprints(text) { return [...text.matchAll(/size:\s*([\d_]+),\s*sha256:\s*['"]([a-f0-9]{64})['"]/g)].map(m => ({ size: Number(m[1].replaceAll('_', '')), sha256: m[2] })); }
function updateManifest(text, name, next) {
  const start = text.indexOf('export const SATURN_COSMETIC_FILES = ['), end = text.indexOf('] as const;', start);
  if (start < 0 || end < 0) throw Error('Unsupported cosmetic launcher manifest shape');
  const open = text.indexOf('[', start), body = text.slice(open + 1, end), entries = [];
  let depth = 0, quote = '', escaped = false, begin;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '{') { if (depth++ === 0) begin = i; }
    if (c === '}' && --depth === 0) entries.push(body.slice(begin, i + 1));
  }
  let previous = [], found = false;
  const replacement = old => {
    previous = fingerprints(old).filter(f => f.sha256 !== next.sha256 || f.size !== next.size);
    previous = previous.filter((f, i) => previous.findIndex(p => p.size === f.size && p.sha256 === f.sha256) === i);
    return `{\n    name: '${name}', size: ${next.size.toLocaleString('en').replaceAll(',', '_')}, sha256: '${next.sha256}',\n    previous: [${previous.length ? '\n' + previous.map(f => `      { size: ${f.size.toLocaleString('en').replaceAll(',', '_')}, sha256: '${f.sha256}' },`).join('\n') + '\n    ' : ''}],\n  }`;
  };
  const updated = entries.map(e => {
    const match = /name:\s*['"]([^'"]+)['"]/.exec(e); if (!match) throw Error('Unnamed launcher pack entry');
    if (match[1] !== name) return e; found = true; return replacement(e);
  });
  if (!found) updated.push(replacement(''));
  return { text: text.slice(0, open + 1) + '\n  ' + updated.join(',\n  ') + ',\n' + text.slice(end), previous };
}
function atomicCopy(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  if (fs.existsSync(destination) && !fs.lstatSync(destination).isFile()) throw Error('Refusing non-file destination: ' + destination);
  const temporary = path.join(path.dirname(destination), '.cosmetic-port-' + process.pid + '-' + crypto.randomBytes(6).toString('hex'));
  try { fs.copyFileSync(source, temporary, fs.constants.COPYFILE_EXCL); fs.renameSync(temporary, destination); }
  finally { fs.rmSync(temporary, { force: true }); }
}
function installPak(pakPath, destination, manifestFile, generatedPrevious = []) {
  if (fs.existsSync(destination)) {
    if (!fs.lstatSync(destination).isFile()) throw Error('Refusing non-file runtime pak');
    const old = fingerprint(fs.readFileSync(destination)), next = fingerprint(fs.readFileSync(pakPath));
    const known = (manifestFile && fs.existsSync(manifestFile) ? fingerprints(fs.readFileSync(manifestFile, 'utf8')) : []).concat(generatedPrevious);
    if (!(old.size === next.size && old.sha256 === next.sha256) && !known.some(f => f.size === old.size && f.sha256 === old.sha256)) throw Error('Unexpected runtime pak; preserve it before installing: ' + destination);
  }
  atomicCopy(pakPath, destination);
}
function updateLauncher({ pakPath, name, manifestFile, resourceDirectory }) {
  const next = fingerprint(fs.readFileSync(pakPath)), old = fs.readFileSync(manifestFile, 'utf8'), updated = updateManifest(old, name, next);
  atomicCopy(pakPath, path.join(resourceDirectory, name)); fs.writeFileSync(manifestFile, updated.text);
  return { ...next, previous: updated.previous };
}
module.exports = { fingerprint, fingerprints, updateManifest, installPak, updateLauncher };

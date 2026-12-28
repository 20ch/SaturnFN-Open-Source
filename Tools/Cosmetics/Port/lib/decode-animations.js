'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { spawnSync } = require('node:child_process');
const runtime = require('./runtime'), { readACLD } = require('./animations');
function decodeAnimations(metadata, directory) {
  const cfg = runtime.current(), decoder = cfg.aclDecoder || path.join(cfg.toolsDir, 'decode-acl');
  fs.mkdirSync(directory, { recursive: true });
  const manifest = [];
  for (const entry of metadata.filter(m => m.className.endsWith('.AnimSequence'))) {
    const output = path.join(directory, entry.name + '.acld');
    const result = spawnSync(decoder, [entry.file, output], { encoding: 'utf8' });
    if (result.status !== 0) throw Error(`${entry.name}: ${result.stderr || result.error?.message}`);
    const stats = JSON.parse(result.stdout), decoded = readACLD(output);
    const sha = b => crypto.createHash('sha256').update(b).digest('hex');
    manifest.push({ name: entry.name, ...stats, sourceSha256: sha(fs.readFileSync(entry.file)), decodedSha256: sha(decoded.b), output });
  }
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
module.exports = { decodeAnimations };

#!/usr/bin/env node
'use strict';
// Checks a built staging package, offline, before it is installed: every file is in MANIFEST.json with its sha256, nothing
// else is present, and the allowlist, content scan and dependency checks of package-rules.js still pass.
//   node verify-package.js <dossier-du-paquet>
const fs = require('node:fs');
const path = require('node:path');
const rules = require('./package-rules');

function walk(root, relative = '', out = new Map()) {
  for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
    const target = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(root, target, out);
    else if (entry.isFile()) out.set(target, fs.readFileSync(path.join(root, target)));
    else out.set(target, null);
  }
  return out;
}

function verify(root) {
  const problems = [];
  const files = walk(root);
  for (const [target, data] of files) if (data === null) problems.push({ file: target, problem: 'ni fichier ni dossier (lien symbolique ?)' });
  let manifest;
  try { manifest = JSON.parse(files.get('MANIFEST.json')?.toString('utf8') ?? ''); }
  catch { return { ok: false, problems: [{ file: 'MANIFEST.json', problem: 'absent ou illisible' }] }; }
  if (manifest.environment !== rules.ENVIRONMENT) problems.push({ file: 'MANIFEST.json', problem: `environnement ${manifest.environment} au lieu de ${rules.ENVIRONMENT}` });
  const listed = manifest.files && typeof manifest.files === 'object' ? manifest.files : {};
  for (const [target, { sha256, size } = {}] of Object.entries(listed)) {
    const data = files.get(target);
    if (!data) problems.push({ file: target, problem: 'listé mais absent' });
    else if (data.length !== size || rules.sha256(data) !== sha256) problems.push({ file: target, problem: 'contenu modifié (sha256)' });
  }
  for (const target of files.keys())
    if (target !== 'MANIFEST.json' && !(target in listed)) problems.push({ file: target, problem: 'fichier en trop' });
  const contents = new Map([...files].filter(([, data]) => data !== null));
  problems.push(...rules.checkFiles(contents));
  return { ok: problems.length === 0, files: contents.size - 1, sourceCommit: manifest.sourceCommit ?? null, problems };
}

if (require.main === module) {
  const root = process.argv[2];
  if (!root) { console.error('Usage : node verify-package.js <dossier-du-paquet>'); process.exitCode = 1; }
  else {
    const result = verify(path.resolve(root));
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  }
}

module.exports = { verify };

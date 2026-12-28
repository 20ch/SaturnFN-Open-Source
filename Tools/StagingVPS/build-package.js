#!/usr/bin/env node
'use strict';
// Builds the isolated preproduction backend package on the Mac, offline, from an explicit allowlist (package-rules.js):
//   node Tools/StagingVPS/build-package.js --out <empty-or-new-dir> [--game-data <dir>] [--repo <dir>] [--no-archive]
// Writes <out>/saturnfn-staging/ (with MANIFEST.json), <out>/saturnfn-staging.tar.gz and its .sha256.
// Never copies a Discord bot module, an .env file, a database or a credential; refuses production addresses.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const rules = require('./package-rules');

function parseArgs(argv) {
  const options = { repo: path.resolve(__dirname, '../..'), archive: true };
  for (let index = 0; index < argv.length; index++) {
    const name = argv[index];
    const value = () => { const next = argv[++index]; if (!next) throw new Error(`${name} attend une valeur.`); return path.resolve(next); };
    if (name === '--out') options.out = value();
    else if (name === '--repo') options.repo = value();
    else if (name === '--game-data') options.gameData = value();
    else if (name === '--no-archive') options.archive = false;
    else throw new Error(`Option inconnue : ${name}`);
  }
  if (!options.out) throw new Error('Usage : node Tools/StagingVPS/build-package.js --out <dossier> [--game-data <dossier>] [--repo <dossier>] [--no-archive]');
  return options;
}

/** The repository's commit and whether any packaged source differs from it (offline: local git only). */
function sourceState(repo, sources) {
  const git = args => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  const head = git(['rev-parse', 'HEAD']);
  if (head.status !== 0) return { commit: null, modified: [] };
  const relative = sources.map(source => path.relative(repo, source)).filter(file => !file.startsWith('..'));
  const status = git(['status', '--porcelain', '--untracked-files=all', '--', ...relative]);
  return { commit: head.stdout.trim(), modified: status.stdout.split('\n').filter(Boolean).map(line => line.slice(3)) };
}

function build(options) {
  const { repo, out } = options;
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} n’est pas vide : choisis un nouveau dossier.`);
  const entries = rules.allowlist({ repo, gameData: options.gameData });
  const files = new Map();
  const missing = [];
  for (const { source, target, optional } of entries) {
    let stat;
    try { stat = fs.lstatSync(source); } catch { if (!optional) missing.push(path.relative(repo, source)); continue; }
    // A symbolic link could bring in anything from outside the allowlist.
    if (!stat.isFile()) throw new Error(`${source} n’est pas un fichier ordinaire (lien symbolique ou dossier refusé).`);
    if (files.has(target)) throw new Error(`Cible en double : ${target}`);
    files.set(target, fs.readFileSync(source));
  }
  if (missing.length) throw new Error(`Fichiers absents : ${missing.join(', ')}. Pour les données du build : prépare le build sur ce Mac (node Tools/Lobby/prepare.js) ou indique --game-data.`);
  const problems = rules.checkFiles(files);
  if (problems.length) throw new Error(`Paquet refusé :\n${problems.map(({ file, problem }) => `  ${file} : ${problem}`).join('\n')}`);

  const source = sourceState(repo, entries.map(entry => entry.source));
  const manifest = {
    environment: rules.ENVIRONMENT,
    format: 1,
    sourceCommit: source.commit,
    modifiedSources: source.modified,
    files: Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b))
      .map(([target, data]) => [target, { sha256: rules.sha256(data), size: data.length }])),
  };
  const root = path.join(out, rules.PACKAGE_NAME);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const [target, data] of files) {
    const file = path.join(root, target);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, data, { mode: target.endsWith('.sh') ? 0o700 : 0o600, flag: 'wx' });
  }
  fs.writeFileSync(path.join(root, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  const result = { package: root, files: files.size, sourceCommit: source.commit, modifiedSources: source.modified };
  if (options.archive) {
    const archive = path.join(out, `${rules.PACKAGE_NAME}.tar.gz`);
    // No macOS metadata (._ files, extended attributes) in the archive the VPS extracts.
    const tar = spawnSync('tar', ['--no-xattrs', '--no-mac-metadata', '-czf', archive, '-C', out, rules.PACKAGE_NAME],
      { env: { ...process.env, COPYFILE_DISABLE: '1' }, encoding: 'utf8' });
    if (tar.status !== 0) {
      const plain = spawnSync('tar', ['-czf', archive, '-C', out, rules.PACKAGE_NAME], { env: { ...process.env, COPYFILE_DISABLE: '1' }, encoding: 'utf8' });
      if (plain.status !== 0) throw new Error(`tar a échoué : ${tar.stderr || plain.stderr}`);
    }
    const digest = rules.sha256(fs.readFileSync(archive));
    fs.writeFileSync(`${archive}.sha256`, `${digest}  ${path.basename(archive)}\n`, { mode: 0o600 });
    Object.assign(result, { archive, archiveSha256: digest });
  }
  return result;
}

if (require.main === module) {
  try {
    const result = build(parseArgs(process.argv.slice(2)));
    console.log(JSON.stringify(result, null, 2));
    if (result.modifiedSources.length) console.error(`Attention : ${result.modifiedSources.length} source(s) diffèrent du commit ${result.sourceCommit}.`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { build, parseArgs };

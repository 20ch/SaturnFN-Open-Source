'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const { root, executable } = require('./lib/runtime');
const dependencies = [
  { name: 'acl', version: '2.1.0', sha256: '0ac8473cd30eb768bae1ef58558e3088242d6fef81f727ce7b5ff5af9be74fce' },
  { name: 'rtm', version: '2.2.0', sha256: 'e627c46de1895b78eee63612ce4e5ade3af28e040edab6ec6f6521366b4e8b9b' },
];
function run(command, args) { execFileSync(command, args, { stdio: 'inherit' }); }
function newer(output, inputs) { return fs.existsSync(output) && inputs.every(file => fs.statSync(file).mtimeMs <= fs.statSync(output).mtimeMs); }
async function ensureTools(config, { download = true, audio = true, acl = true } = {}) {
  const directory = config.toolsDir, vendor = path.join(directory, 'vendor'); fs.mkdirSync(vendor, { recursive: true });
  const oodleSource = path.join(__dirname, 'native/oodle.c'), oodle = path.join(directory, 'oodle');
  if (!newer(oodle, [oodleSource])) run(executable('clang'), ['-arch', 'x86_64', '-O2', oodleSource, '-o', oodle]);
  // COSMETIC_OODLE_HELPER: a helper with the same protocol that also decodes streams Oodle 2.5.5 cannot
  // (32.11 compresses some chunks and its .usmap with Leviathan).
  config.oodleHelper = process.env.COSMETIC_OODLE_HELPER ? path.resolve(process.env.COSMETIC_OODLE_HELPER) : oodle;
  if (!fs.existsSync(config.oodleLibrary)) throw Error('The target build Oodle dylib is missing: ' + config.oodleLibrary);
  if (audio) { executable('oggdec'); executable('opusenc'); }
  if (acl) {
    for (const dep of dependencies) {
      const basename = `${dep.name}-${dep.version}.tar.gz`, archive = path.join(vendor, basename), unpacked = path.join(vendor, `${dep.name}-${dep.version}`);
      if (!fs.existsSync(archive)) {
        const cache = path.join(root, 'Saved/Port/work/vendor', basename);
        if (fs.existsSync(cache)) fs.copyFileSync(cache, archive);
        else {
          if (!download) throw Error('Missing pinned dependency; run setup with downloads enabled: ' + basename);
          const response = await fetch(`https://codeload.github.com/nfrechette/${dep.name}/tar.gz/refs/tags/v${dep.version}`);
          if (!response.ok) throw Error(`Dependency download failed (${response.status}): ${dep.name}`);
          fs.writeFileSync(archive, Buffer.from(await response.arrayBuffer()));
        }
      }
      const actual = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
      if (actual !== dep.sha256) throw Error('Pinned dependency checksum mismatch: ' + basename);
      if (!fs.existsSync(unpacked)) run(executable('tar'), ['-xzf', archive, '-C', vendor]);
    }
    const aclSource = path.join(__dirname, 'native/decode-acl.cpp'), decoder = path.join(directory, 'decode-acl');
    const includes = dependencies.map(({ name, version }) => path.join(vendor, `${name}-${version}/includes`));
    if (!newer(decoder, [aclSource, __filename])) run(executable('clang++'), ['-std=c++14', '-O2',
      '-Wno-missing-template-arg-list-after-template-kw', ...includes.map(dir => '-I' + dir), aclSource, '-o', decoder]);
    config.aclDecoder = decoder;
  }
  fs.writeFileSync(path.join(directory, 'tool-versions.json'), JSON.stringify({ oodle: 'target build library (not redistributed)', dependencies, node: process.version }, null, 2) + '\n');
  return { oodleHelper: config.oodleHelper, aclDecoder: config.aclDecoder };
}
module.exports = { ensureTools, dependencies };

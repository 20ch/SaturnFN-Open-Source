'use strict';
const fs = require('node:fs'), path = require('node:path');
let configuration, generation = 0;
const root = path.resolve(__dirname, '../../../..');
function loadKeys(value, label) {
  if (value && typeof value === 'object') return value;
  if (!value) throw Error(`${label}: specify a key-file path; keys are never bundled`);
  return JSON.parse(fs.readFileSync(path.resolve(value), 'utf8'));
}
function configure(options) {
  const sourceBuild = path.resolve(options.sourceBuild), targetBuild = path.resolve(options.targetBuild);
  const workDir = path.resolve(options.workDir || path.join(root, 'Saved/Cosmetics/Port'));
  fs.mkdirSync(workDir, { recursive: true });
  configuration = { ...options, sourceBuild, targetBuild, workDir, generation: ++generation,
    sourceKeys: loadKeys(options.sourceKeys, 'sourceKeys'), targetKeys: loadKeys(options.targetKeys, 'targetKeys'),
    sourcePaks: path.join(sourceBuild, 'FortniteGame/Content/Paks'), targetPaks: path.join(targetBuild, 'FortniteGame/Content/Paks'),
    sourceDir: path.join(workDir, 'source'), targetDir: path.join(workDir, 'target'),
    outputDir: path.join(workDir, 'out'), toolsDir: path.resolve(options.toolsDir || path.join(root, 'Saved/Cosmetics/Tools')),
    mappings: options.mappings && path.resolve(options.mappings),
    ...(!options.oodleHelper && process.env.COSMETIC_OODLE_HELPER && { oodleHelper: path.resolve(process.env.COSMETIC_OODLE_HELPER) }),
    oodleLibrary: path.resolve(options.oodleLibrary || path.join(targetBuild, 'FortniteGame/Binaries/Mac/liboo2coremac64.2.5.5.dylib')),
  };
  return configuration;
}
function current() { if (!configuration) throw Error('Call runtime.configure() with build and key-file paths first'); return configuration; }
function executable(name) {
  const candidates = (process.env.PATH || '').split(path.delimiter).concat(['/opt/homebrew/bin', '/usr/local/bin']).map(d => path.join(d, name));
  const found = candidates.find(f => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
  if (!found) throw Error(`Missing executable ${name}; install it and add its directory to PATH`);
  return found;
}
module.exports = { configure, current, executable, root };

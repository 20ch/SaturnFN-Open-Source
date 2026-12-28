// Runs locally at packaging time. No source is sent to an obfuscation service.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import JavaScriptObfuscator from 'javascript-obfuscator';
import { OWNERSHIP_NOTICE, PROTECTED_HEADER } from './engine-layout.mjs';

export { OWNERSHIP_NOTICE, PROTECTED_HEADER } from './engine-layout.mjs';

export function filesIn(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink()) throw new Error(`Symlink in release payload: ${join(root, entry.name)}`);
    const file = join(root, entry.name);
    return entry.isDirectory() ? filesIn(file) : [file];
  }).sort();
}

export function protectSource(source, target = 'node', name = '') {
  if (/sourceMappingURL\s*=/.test(source)) throw new Error(`Source map reference in ${name}`);
  if (source.startsWith(PROTECTED_HEADER)) return source;
  if (source.startsWith('/* SaturnFN protected JavaScript v'))
    throw new Error(`Old JavaScript protection in ${name}; rebuild from source`);
  // Keep copyright and licence notices, while dropping implementation comments.
  const notices = [OWNERSHIP_NOTICE, ...(source.match(/\/\*[\s\S]*?\*\//g) ?? []).filter(comment => (comment.startsWith('/*!') || /@(?:license|preserve)\b/.test(comment)) && comment !== OWNERSHIP_NOTICE)];
  const seed = createHash('sha256').update(name).update(source).digest().readUInt32BE(0) || 1;
  const browser = target === 'browser';
  const result = JavaScriptObfuscator.obfuscate(source, {
    target: browser ? 'browser-no-eval' : 'node',
    compact: true,
    seed,
    identifierNamesGenerator: 'hexadecimal',
    renameGlobals: true,
    renameProperties: false, // Export names, Electron IPC and game protocol fields are public contracts.
    transformObjectKeys: !browser,
    ignoreImports: true,
    controlFlowFlattening: !browser,
    controlFlowFlatteningThreshold: 0.4,
    deadCodeInjection: false,
    debugProtection: false,
    selfDefending: false,
    disableConsoleOutput: false,
    numbersToExpressions: !browser,
    stringArray: true,
    stringArrayEncoding: ['rc4'],
    stringArrayThreshold: 1,
    stringArrayCallsTransform: !browser,
    stringArrayWrappersCount: 2,
    stringArrayWrappersType: browser ? 'variable' : 'function',
    splitStrings: !browser,
    splitStringsChunkLength: 8,
    sourceMap: false,
  }).getObfuscatedCode();
  return `${PROTECTED_HEADER}\n${notices.join('\n')}\n${result}\n`;
}

export function protectDirectory(root, target = 'node') {
  let count = 0;
  for (const file of filesIn(root)) {
    if (file.endsWith('.map')) throw new Error(`Source map in release payload: ${file}`);
    if (!file.endsWith('.js')) continue;
    writeFileSync(file, protectSource(readFileSync(file, 'utf8'), target, relative(root, file)));
    count++;
  }
  if (!count) throw new Error(`No JavaScript to protect in ${root}`);
  return count;
}

export function verifyProtectedJavaScript(root) {
  let count = 0;
  for (const file of filesIn(root)) {
    if (file.endsWith('.map')) throw new Error(`Source map in release payload: ${file}`);
    if (!file.endsWith('.js')) continue;
    const source = readFileSync(file, 'utf8');
    if (!source.startsWith(PROTECTED_HEADER) || !source.includes(OWNERSHIP_NOTICE) || /sourceMappingURL\s*=/.test(source))
      throw new Error(`Unprotected JavaScript in release payload: ${file}`);
    count++;
  }
  if (!count) throw new Error(`No protected JavaScript in ${root}`);
  return count;
}

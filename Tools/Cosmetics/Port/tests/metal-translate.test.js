'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { root } = require('../lib/runtime');
const { translatePrograms, validateSpirv } = require('../lib/metal-translate');
function container(kind) {
  const bytes = Buffer.alloc(48); bytes.write('DXBC'); bytes.writeUInt32LE(1, 20); bytes.writeUInt32LE(48, 24); bytes.writeUInt32LE(1, 28); bytes.writeUInt32LE(36, 32); bytes.write(kind, 36); bytes.writeUInt32LE(4, 40); return bytes;
}
function fixture(t) {
  const base = path.join(root, 'Saved/Cosmetics'); fs.mkdirSync(base, { recursive: true });
  const directory = fs.mkdtempSync(path.join(base, 'test-metal-translate-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const map = 'a'.repeat(40), raster = 'b'.repeat(40), ray = 'c'.repeat(40), programs = path.join(directory, 'programs', map), tools = path.join(directory, 'tools'); fs.mkdirSync(programs, { recursive: true }); fs.mkdirSync(tools);
  fs.writeFileSync(path.join(programs, raster + '.dxbc'), container('SHEX')); fs.writeFileSync(path.join(programs, ray + '.dxbc'), container('DXIL'));
  for (const file of ['vkd3d-compiler', 'spirv-cross']) fs.writeFileSync(path.join(tools, file), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const extractReportFile = path.join(directory, 'extract-report.json'), bindingsFile = path.join(directory, 'bindings.json');
  fs.writeFileSync(extractReportFile, JSON.stringify({ source: { material: '/Game/Test/Master' }, selectedShaderMap: map, extracted: [{ hash: raster, frequency: 0 }, { hash: ray, frequency: 8 }] }));
  fs.writeFileSync(bindingsFile, JSON.stringify({ shaderMapCandidate: map, programs: [{ hash: raster, frequency: 0, stage: 'vertex', inputs: [{ register: 4, name: 'ATTRIBUTE', semanticIndex: 14 }], outputs: [{ register: 0, name: 'TEXCOORD', semanticIndex: 10 }] }, { hash: ray, frequency: 8, stage: 'ray-hit-group' }] }));
  const runCommand = (executable, args) => {
    if (executable.endsWith('vkd3d-compiler')) { const spirv = Buffer.alloc(20); spirv.writeUInt32LE(0x07230203); spirv.writeUInt32LE(1, 12); fs.writeFileSync(args[args.indexOf('-o') + 1], spirv); }
    else if (args.includes('--reflect')) return { status: 0, stdout: JSON.stringify({ entryPoints: [{ mode: 'vert' }], inputs: [{ location: 4 }], outputs: [{ location: 0 }] }) };
    else { assert(args.includes('--msl-texture-buffer-native')); fs.writeFileSync(args[args.indexOf('--output') + 1], 'struct In { uint4 v [[attribute(4)]]; }; struct Out { float4 uv [[user(locn0)]]; };'); }
    return { status: 0, stdout: '' };
  };
  return { extractReportFile, bindingsFile, toolsDirectory: tools, outputDirectory: path.join(directory, 'output'), runCommand, directory };
}
test('translation runs real command contracts, preserves source identity, remaps semantics and explicitly skips DXIL', t => {
  const options = fixture(t); let checked = 0;
  const report = translatePrograms({ ...options, checkMetal(filename) { const source = fs.readFileSync(filename, 'utf8'); assert.match(source, /attribute\(14\)/); assert.match(source, /user\(TEXCOORD10\)/); checked++; return { compiled: true, functions: ['main0'] }; } });
  assert.equal(checked, 1); assert.equal(report.success, true); assert.deepEqual(report.summary, { translated: 1, skipped: 1, failed: 0, metalCompiled: 1 });
  assert.equal(report.installed, false); assert.equal(report.runtimeCompatible, false); assert.equal(report.programs[0].sourceSha256.length, 64);
  assert.match(report.programs[1].reason, /DXIL/); assert.equal(report.programs[0].vertexAttributeMask, 1 << 14);
  assert.throws(() => translatePrograms(options), /already exists/);
});
test('translation records compiler failures and does not pretend unchecked MSL compiled on a GPU', t => {
  const failed = fixture(t), failure = translatePrograms({ ...failed, runCommand: () => ({ status: 1, stderr: 'unsupported instruction' }) });
  assert.equal(failure.success, false); assert.equal(failure.summary.failed, 1); assert.equal(failure.summary.metalCompiled, 0); assert.match(failure.programs[0].error, /unsupported instruction/);
  const unchecked = fixture(t), report = translatePrograms(unchecked); assert.equal(report.programs[0].metal.compiled, null); assert.equal(report.summary.metalCompiled, 0);
});
test('translation rejects mismatched binding maps and malformed SPIR-V before claiming output', t => {
  const options = fixture(t); fs.writeFileSync(options.bindingsFile, JSON.stringify({ shaderMapCandidate: 'd'.repeat(40), programs: [] }));
  assert.throws(() => translatePrograms(options), /same map/); assert.equal(fs.existsSync(options.outputDirectory), false);
  assert.throws(() => validateSpirv(Buffer.alloc(20)), /SPIR-V/);
  assert.throws(() => validateSpirv(Buffer.from([3, 2, 35, 7])), /SPIR-V/);
});

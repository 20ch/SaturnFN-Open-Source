'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { remapMetalSemantics } = require('../lib/metal-semantics');
const row = (register, name, semanticIndex = 0, systemValue = 0) => ({ register, name, semanticIndex, systemValue });
test('remaps skinned vertex attributes to their ATTRIBUTE semantics and preserves builtins/comments', () => {
  const source = '// [[attribute(99)]]\nstruct In { uint4 bones [[attribute(4)]]; float4 weights [[attribute(6)]]; };\nstruct Out { float4 uv [[user(locn0)]]; float4 pos [[position]]; };';
  const result = remapMetalSemantics(source, { stage: 'vertex', inputs: [row(4, 'ATTRIBUTE', 14), row(6, 'ATTRIBUTE', 15)], outputs: [row(0, 'TEXCOORD', 10)] }, { reflection: { entryPoints: [{ mode: 'vert' }], inputs: [{ location: 4 }, { location: 6 }], outputs: [{ location: 0 }] } });
  assert.match(result.source, /bones \[\[attribute\(14\)\]\]/); assert.match(result.source, /weights \[\[attribute\(15\)\]\]/);
  assert.match(result.source, /user\(TEXCOORD10\)/); assert.match(result.source, /\[\[position\]\]/); assert.match(result.source, /\/\/ \[\[attribute\(99\)\]\]/);
  assert.equal(result.vertexAttributeMask, (1 << 14) | (1 << 15));
});
test('links stage varyings by semantic even when velocity and primitive registers differ', () => {
  const vs = remapMetalSemantics('float4 prev [[user(locn4)]];', { stage: 'vertex', outputs: [row(4, 'VELOCITY_PREV_POS')] });
  const ps = remapMetalSemantics('float4 prev [[user(locn5), centroid_perspective]]; float4 color [[color(0)]];', { stage: 'pixel', inputs: [row(4, 'PRIMITIVE_ID'), row(5, 'VELOCITY_PREV_POS')] });
  assert.match(vs.source, /user\(VELOCITY_PREV_POS0\)/); assert.match(ps.source, /user\(VELOCITY_PREV_POS0\), centroid_perspective/); assert.match(ps.source, /color\(0\)/);
});
test('rejects unknown, duplicate, builtin or unsupported mappings instead of guessing', () => {
  const meta = { stage: 'vertex', inputs: [row(0, 'ATTRIBUTE', 0)], outputs: [] };
  assert.throws(() => remapMetalSemantics('float x [[attribute(2)]];', meta), /Unknown/);
  assert.throws(() => remapMetalSemantics('float x [[attribute(0)]]; float y [[attribute(0)]];', meta), /Duplicate/);
  assert.throws(() => remapMetalSemantics('float x [[user(locn0)]];', { stage: 'pixel', inputs: [row(0, 'SV_Position', 0, 1)] }), /builtin/);
  assert.throws(() => remapMetalSemantics('float x [[user(TEXCOORD0)]];', { stage: 'pixel', inputs: [row(0, 'TEXCOORD')] }), /unmodified/);
  assert.throws(() => remapMetalSemantics('float x [[attribute(0)]];', meta, { reflection: { entryPoints: [{ mode: 'frag' }] } }), /stage differs/);
  // Two elements packed in one register are fine (a shadow VS writes its depth beside a varying); one semantic twice is not.
  assert.doesNotThrow(() => remapMetalSemantics('', { stage: 'vertex', inputs: [row(0, 'ATTRIBUTE'), row(0, 'ATTRIBUTE', 1)] }));
  assert.throws(() => remapMetalSemantics('', { stage: 'vertex', inputs: [row(0, 'ATTRIBUTE'), row(1, 'ATTRIBUTE')] }), /Duplicate/);
});

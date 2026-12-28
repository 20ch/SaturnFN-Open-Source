'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const sp = require('../lib/shader-port');

test('FHashedName matches the hashes both clients store for shader types, vertex factories and parameter names', () => {
  // Measured: 13.40 Mac executable type table, 17.40 shader maps, Historian's cached parameter hashes.
  assert.equal(sp.hashedName('TBasePassVSFSimpleNoLightmapLightingPolicy'), '0adf3b1c9455df34');
  assert.equal(sp.hashedName('TBasePassPSFNoLightMapPolicy'), '4507f03a199c6526');
  assert.equal(sp.hashedName('TGPUSkinVertexFactoryDefault'), '391c2b78c893a52a');
  assert.equal(sp.hashedName('FGPUSkinPassthroughVertexFactory'), '6d6c883da8081eec');
  assert.equal(sp.hashedName('SphereMaskHardness'), '02a87e8734b3926f');
  assert.equal(sp.hashedName('spheremaskhardness'), '02a87e8734b3926f', 'names hash upper-cased');
  assert.deepEqual(sp.BASE_PASS, ['e99e2d4408e39e36', '4507f03a199c6526']);
});

test('a parameter collection maps by name: scalars by four, then vectors; a 17.40-only parameter reads its default', () => {
  const source = sp.collectionValues({ StateId: 'a'.repeat(32), ScalarParameters: [{ ParameterName: 'Time', DefaultValue: 0 }, { ParameterName: 'New17', DefaultValue: 2.5 }, { ParameterName: 'Wind', DefaultValue: 1 }],
    VectorParameters: [{ ParameterName: 'Sun', DefaultValue: { r: 1, g: 0.5, b: 0, a: 1 } }] });
  const target = sp.collectionValues({ StateId: 'b'.repeat(32), ScalarParameters: [{ ParameterName: 'Time', DefaultValue: 0 }, { ParameterName: 'Wind', DefaultValue: 1 }],
    VectorParameters: [{ ParameterName: 'Sun', DefaultValue: [1, 0.5, 0, 1] }] });
  const layout = sp.collectionLayout({ source, target });
  assert.equal(layout.sourceStateId, 'a'.repeat(32)); assert.equal(layout.targetStateId, 'b'.repeat(32));
  assert.deepEqual(layout.lanes.get(0), { target: 0 });           // Time
  assert.deepEqual(layout.lanes.get(8), { target: 4 });           // Wind moved up one lane
  assert.equal(layout.lanes.get(4).missing, 'New17');
  assert.deepEqual(layout.lanes.get(16), { target: 16 });         // Sun.r: vectors start after one float4 of scalars
  const plan = sp.collectionUniform('cb2_2', 32, layout);
  const constant = plan.constants.find(c => c.sourceOffset === 4);
  assert.equal(new Float32Array(new Uint32Array([constant.bits]).buffer)[0], 2.5);
  assert.equal(plan.targetBytes, 32);
});

test('pass buffers flatten nested structures and map resources by member path, in offset order', () => {
  const read = name => ({
    FOuter: { members: [{ name: 'Shared', offset: 0, baseType: 18, shaderType: 'FShared' }, { name: 'Mask', offset: 32, baseType: 9, shaderType: 'Texture2D' }, { name: 'Fresh', offset: 40, baseType: 9, shaderType: 'Texture2D' }] },
    FShared: { members: [{ name: 'Fog', offset: 0, baseType: 4 }, { name: 'Profiles', offset: 16, baseType: 5, shaderType: 'Texture2D' }, { name: 'Profile2', offset: 24, baseType: 8, shaderType: 'SamplerState' }] },
    FOuter13: { members: [{ name: 'Shared', offset: 0, baseType: 16, structType: 'FShared13' }, { name: 'Mask', offset: 32, baseType: 5, rows: 1, columns: 1, elements: 0 }] },
    FShared13: { members: [{ name: 'Fog', offset: 0, baseType: 4, rows: 1, columns: 4, elements: 0 }, { name: 'Profiles', offset: 16, baseType: 5, rows: 1, columns: 1, elements: 0 }, { name: 'Profile2', offset: 24, baseType: 8, rows: 1, columns: 1, elements: 0 }] },
  })[name];
  const source = sp.flattenLayout('FOuter', read), target = sp.flattenLayout('FOuter13', read);
  assert.deepEqual(source.map(m => m.path), ['Shared.Fog', 'Shared.Profiles', 'Shared.Profile2', 'Mask', 'Fresh']);
  const pass = sp.passLayout(source, target);
  assert.deepEqual([...pass.resources].map(([i, r]) => [i, r.name, r.targetResourceIndex]), [[0, 'Shared.Profiles', 0], [1, 'Shared.Profile2', 1], [2, 'Mask', 2], [3, 'Fresh', null]]);
  assert.deepEqual(pass.lanes.get(4), { target: 4 });
  assert.equal(pass.targetBytes, 48);
  assert.throws(() => sp.flattenLayout('FMissing', read), /No measured layout/);
});

test('a View lane 13.40 lacks becomes an explicit zero with its reason', () => {
  const view = { lanes: new Map([[0, { target: 0 }], [4, { target: 4 }], [8, { missing: 'ForceDrawAllVelocities' }], [12, { target: 12 }]]), targetBytes: 4032 };
  const plan = sp.viewUniform('cb0_0', 16, view);
  assert.equal(plan.ranges.length, 3); assert.equal(plan.constants.length, 1);
  assert.deepEqual([plan.constants[0].sourceOffset, plan.constants[0].bits], [8, 0]);
  assert.match(plan.constants[0].reason, /ForceDrawAllVelocities/);
  assert.throws(() => sp.viewUniform('cb0_0', 32, view), /outside the measured/);
});

test('each 13.40 quality level renders with the same 17.40 level, otherwise the nearest above', () => {
  const sources = [{ qualityLevel: 0, id: 'low' }, { qualityLevel: 3, id: 'epic' }];
  assert.equal(sp.sourceQualityFor(sources, 0).id, 'low');
  assert.equal(sp.sourceQualityFor(sources, 1).id, 'epic');
  assert.equal(sp.sourceQualityFor([{ qualityLevel: 4, id: 'all' }], 1).id, 'all');
});

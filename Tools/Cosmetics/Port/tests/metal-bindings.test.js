'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { remapMetalBindings, inlineStructuredFloat4Resource, zeroVertexDeltaStreams, adaptTriangleVertexOutput, adaptLinearTextures, adaptNativeDepthPrepass, remapResourceTable, tableRows, computeUniformLayoutHash, bindMetalProgram } = require('../lib/metal-bindings');
const { decodeMetalCode } = require('../lib/metal-code');
const fragment = body => 'struct cb2_struct { float4 _m0[2]; };\nfragment float4 main0(constant cb2_struct& cb0_0 [[buffer(0)]], texture2d<float> t0 [[texture(0)]], sampler s0 [[sampler(0)]]) { ' + body + ' }\n';
const resources = [{ name: 'cb0_0', kind: 'buffer', from: 0, to: 5 }, { name: 't0', kind: 'texture', from: 0, to: 1 }, { name: 's0', kind: 'sampler', from: 0, to: 2 }];
test('binding swaps are simultaneous and untouched comments remain unchanged', () => {
  const result = remapMetalBindings('// cb0_0 [[buffer(99)]]\n' + fragment('return cb0_0._m0[0u];'), { resources });
  assert.match(result.source, /cb0_0 \[\[buffer\(5\)\]\]/); assert.match(result.source, /t0 \[\[texture\(1\)\]\]/); assert.match(result.source, /s0 \[\[sampler\(2\)\]\]/);
  assert.match(result.source, /^\/\/ cb0_0 \[\[buffer\(99\)\]\]/); assert.equal(result.runtimeCompatible, false);
});
test('constant uniform lane remap handles split vectors, swizzles and explicit absent-field values', () => {
  const result = remapMetalBindings(fragment('return cb0_0._m0[1u].xyzw + cb0_0._m0[0u].yyyy;'), { resources,
    uniforms: [{ name: 'cb0_0', sourceBytes: 32, targetBytes: 48,
      ranges: [{ sourceOffset: 0, targetOffset: 32, bytes: 16 }, { sourceOffset: 16, targetOffset: 4, bytes: 8 }, { sourceOffset: 24, targetOffset: 20, bytes: 4 }],
      constants: [{ sourceOffset: 28, bits: 0, reason: 'The target engine has no force-velocity flag.' }] }] });
  assert.match(result.source, /struct Saturn13_cb0_0_struct[\s\S]*float4 _m0\[3\]/);
  assert.match(result.source, /constant Saturn13_cb0_0_struct& cb0_0/);
  assert.match(result.source, /float4\(cb0_0\._m0\[0u\]\.y, cb0_0\._m0\[0u\]\.z, cb0_0\._m0\[1u\]\.y, as_type<float>\(0u\)\)/);
  assert.match(result.source, /cb0_0\._m0\[2u\]\.yyyy/);
  assert.equal(result.audit.filter(x => x.kind === 'uniform-read').length, 2);
});
test('uniform and resource plans fail closed on incomplete or unsupported interfaces', () => {
  assert.throws(() => remapMetalBindings(fragment('return cb0_0._m0[0u];'), { resources: resources.slice(1) }), /cover/);
  assert.throws(() => remapMetalBindings(fragment('return cb0_0._m0[0u];'), { resources: resources.map(r => ({ ...r, from: 1 })) }), /differs/);
  const uniform = { name: 'cb0_0', sourceBytes: 32, targetBytes: 16, ranges: [{ sourceOffset: 20, targetOffset: 0, bytes: 4 }] };
  assert.throws(() => remapMetalBindings(fragment('return cb0_0._m0[0u];'), { resources, uniforms: [uniform] }), /Unmapped/);
  assert.throws(() => remapMetalBindings(fragment('return cb0_0._m0[dynamicIndex];'), { resources, uniforms: [uniform] }), /Dynamic/);
  assert.throws(() => remapMetalBindings(fragment('return readOther(cb0_0);'), { resources, uniforms: [uniform] }), /pointer\/member/);
  assert.throws(() => remapMetalBindings(fragment('return cb0_0._m0[1u].y;'), { resources, uniforms: [{ ...uniform, constants: [{ sourceOffset: 0, bits: 0 }] }] }), /reason/);
});
test('resource token remap rebuilds slot offset headers and keeps individual UB member indices', () => {
  const token = (ub, member, binding) => ((ub << 24) | (member << 8) | binding) >>> 0;
  const table = { ResourceTableBits: 4, ResourceTableLayoutHashes: [17, 0, 18],
    ShaderResourceViewMap: [0, 0, 0, 0xffffffff], SamplerMap: [0, 0, 3, token(2, 1, 0), token(2, 3, 1), 0xffffffff],
    UnorderedAccessViewMap: [0, 0, 0, 0xffffffff], TextureMap: [0, 0, 3, token(2, 0, 0), token(2, 2, 1), 0xffffffff] };
  const converted = remapResourceTable(table, { uniformBuffers: [{ from: 0, to: 1, layoutHash: 20 }, { from: 2, to: 4, layoutHash: 21 }],
    resources: [{ kind: 'texture', from: 0, to: 3 }, { kind: 'texture', from: 1, to: 2 }, { kind: 'sampler', from: 0, to: 2 }, { kind: 'sampler', from: 1, to: 3 }] });
  assert.equal(converted.ResourceTableBits, 16); assert.deepEqual(converted.ResourceTableLayoutHashes, [0, 20, 0, 0, 21]);
  assert.deepEqual(converted.TextureMap, [0, 0, 0, 0, 5, token(4, 0, 3), token(4, 2, 2), 0xffffffff]);
  assert.deepEqual(tableRows(converted.SamplerMap, 16), [{ uniformBufferIndex: 4, resourceIndex: 1, binding: 2 }, { uniformBufferIndex: 4, resourceIndex: 3, binding: 3 }]);
  assert.throws(() => remapResourceTable(table, { uniformBuffers: [] }), /Unmapped/);
  assert.throws(() => tableRows([0, 0, 2, token(2, 0, 0), 0xffffffff], 4), /offset header/);
});
test('uniform layout hashes reproduce measured native13 and source17 material layouts', () => {
  const layout = (constantBufferSize, count, first) => ({ constantBufferSize, staticSlot: 255, resources: Array.from({ length: count }, (_, i) => ({ memberOffset: first + i * 8, memberType: i >= count - 2 || i % 2 ? 8 : 5 })) });
  assert.equal(computeUniformLayoutHash(layout(1088, 16, 960)), 0x04400dff);
  assert.equal(computeUniformLayoutHash(layout(304, 14, 192)), 0x043d08f7);
  assert.throws(() => computeUniformLayoutHash({ constantBufferSize: 16, staticSlot: 255, resources: [{ memberOffset: 4, memberType: 5 }] }), /Unaligned/);
});
test('structured float4 reads retain the exact vector values when the target stores them inline', () => {
  const source = 'fragment float4 main0(constant cb_struct& view [[buffer(0)]], texture_buffer<uint> sky [[texture(0)]]) {\n' +
    'uint base = (uint(2) * 4u) + (uint(0) >> 2u);\n' +
    'return as_type<float4>(uint4(sky.read(uint(base)).x, sky.read(uint((base + 1u))).x, sky.read(uint((base + 2u))).x, sky.read(uint((base + 3u))).x)); }';
  const result = inlineStructuredFloat4Resource(source, { resourceName: 'sky', uniformName: 'view', targetByteOffset: 2896, vectorCount: 7 });
  assert.match(result.source, /return view\._m0\[183u\];/); assert.doesNotMatch(result.source, /\bsky\b|\bbase\b/);
  assert.equal(result.audit[0].targetByteOffset, 2928);
  assert.throws(() => inlineStructuredFloat4Resource(source, { resourceName: 'sky', uniformName: 'view', targetByteOffset: 2896, vectorCount: 2 }), /exceeds/);
  assert.throws(() => inlineStructuredFloat4Resource(source.replace('return as_type', 'sky.read(dynamic); return as_type'), { resourceName: 'sky', uniformName: 'view', targetByteOffset: 2896, vectorCount: 7 }), /Unsupported/);
});
test('a three-lane structured read becomes the xyz of the inline vector', () => {
  const source = 'fragment float4 main0(constant cb_struct& view [[buffer(0)]], texture_buffer<uint> sky [[texture(0)]]) {\n' +
    'uint base = (uint(6) * 4u) + (uint(0) >> 2u);\n' +
    'return float4(as_type<float3>(uint3(sky.read(uint(base)).x, sky.read(uint((base + 1u))).x, sky.read(uint((base + 2u))).x)), 1.0); }';
  const result = inlineStructuredFloat4Resource(source, { resourceName: 'sky', uniformName: 'view', targetByteOffset: 2896, vectorCount: 7 });
  assert.match(result.source, /return float4\(view\._m0\[187u\]\.xyz, 1\.0\);/); assert.equal(result.audit[0].lanes, 3);
});
test('the absent native vertex delta streams are replaced only by an explicit mesh-scoped plan', () => {
  const source = 'struct In { float3 pre [[attribute(11)]]; float3 post [[attribute(12)]]; float4 position [[attribute(0)]]; };\nvertex float4 main0(In in [[stage_in]]) { return in.position + float4(in.pre + in.post, 0.0); }';
  const result = zeroVertexDeltaStreams(source, { attributes: [11, 12], reason: 'The converted mesh has no pre/post-skinning deltas.' });
  assert.doesNotMatch(result.source, /\[\[attribute\(1[12]\)\]\]|\bin\.(pre|post)\b/);
  assert.match(result.source, /float4\(float3\(0\.0\) \+ float3\(0\.0\), 0\.0\)/);
  assert.equal(result.removedAttributeMask, (1 << 11) | (1 << 12));
  assert.throws(() => zeroVertexDeltaStreams(source, { attributes: [0], reason: 'Position is not a delta.' }), /attributes 11\/12/);
});
test('a proven inline-resource conversion removes only its exact table token and mask bit', () => {
  const table = { ResourceTableBits: 5, ResourceTableLayoutHashes: [1, 0, 2],
    ShaderResourceViewMap: [3, 0, 0, 13056, 0xffffffff], SamplerMap: [0, 0, 3, 33554688, 0xffffffff],
    UnorderedAccessViewMap: [0, 0, 0, 0xffffffff], TextureMap: [0, 0, 3, 33554433, 0xffffffff] };
  const converted = remapResourceTable(table, { uniformBuffers: [{ from: 0, to: 0, layoutHash: 3 }, { from: 2, to: 2, layoutHash: 4 }],
    resources: [{ kind: 'texture', from: 1, to: 1 }, { kind: 'sampler', from: 0, to: 0 }],
    omittedResources: [{ kind: 'srv', uniformBufferIndex: 0, resourceIndex: 51, binding: 0, reason: 'The same data is supplied by the native View constants.' }] });
  assert.equal(converted.ResourceTableBits, 4); assert.deepEqual(converted.ShaderResourceViewMap, [0, 0, 0, 0xffffffff]);
  assert.deepEqual(converted.TextureMap, table.TextureMap);
});
test('bound runtime program accepts only explicitly matching native packed-global metadata', () => {
  const source = 'struct C { float4 _m0[2]; };\nstruct In { float4 p [[attribute(0)]]; };\nvertex float4 main0(In in [[stage_in]], constant C& globals [[buffer(0)]]) { return in.p * globals._m0[1u].y; }';
  const plan = { resources: [{ name: 'globals', kind: 'buffer', from: 0, to: 3 }],
    uniforms: [{ name: 'globals', sourceBytes: 32, targetBytes: 16, ranges: [{ sourceOffset: 20, targetOffset: 0, bytes: 4 }] }],
    header: { Frequency: 0, Bindings: { PackedGlobalArrays: [{ Size: 16, TypeName: 104, TypeIndex: 3 }], ConstantBuffers: 8, LinearBuffer: 0, InOutMask: 1, NumSamplers: 0, NumUniformBuffers: 0, bDiscards: false } } };
  const encoded = bindMetalProgram(source, plan), decoded = decodeMetalCode(encoded.data);
  assert.equal(decoded.offlineCompiled, 0); assert.deepEqual(decoded.header.Bindings.PackedGlobalArrays, plan.header.Bindings.PackedGlobalArrays);
  assert.match(encoded.msl, /globals\._m0\[0u\]\.x/); assert.match(encoded.entryPoint, /^Main_[0-9a-f]{8}_[0-9a-f]{8}$/);
  assert.equal(encoded.runtimeCompatible, false); assert.match(encoded.codeSha1, /^[0-9a-f]{40}$/);
  assert.throws(() => bindMetalProgram(source, { ...plan, header: { ...plan.header, Bindings: { ...plan.header.Bindings, ConstantBuffers: 4 } } }), /buffer masks/);
  assert.throws(() => bindMetalProgram(source, { ...plan, header: { ...plan.header, Bindings: { ...plan.header.Bindings, PackedGlobalArrays: [{ Size: 32, TypeName: 104, TypeIndex: 3 }] } } }), /allocation differs/);
});
test('bound runtime headers cannot silently omit samplers or shader outputs', () => {
  const source = 'struct O { float4 c [[color(0)]]; };\nfragment O main0(texture2d<float> t0 [[texture(0)]], sampler s0 [[sampler(0)]]) { O o; o.c=t0.sample(s0,float2(0)); return o; }';
  const plan = { resources: [{ name: 't0', kind: 'texture', from: 0, to: 0 }, { name: 's0', kind: 'sampler', from: 0, to: 0 }],
    header: { Frequency: 3, Bindings: { ConstantBuffers: 0, LinearBuffer: 0, InOutMask: 1, NumSamplers: 1, NumUniformBuffers: 0, bDiscards: false } } };
  assert.equal(bindMetalProgram(source, plan).header.Bindings.InOutMask, 1);
  assert.throws(() => bindMetalProgram(source, { ...plan, header: { ...plan.header, Bindings: { ...plan.header.Bindings, NumSamplers: 0 } } }), /active Metal sampler/);
  assert.throws(() => bindMetalProgram(source, { ...plan, header: { ...plan.header, Bindings: { ...plan.header.Bindings, InOutMask: 3 } } }), /input\/output mask/);
});
test('triangle topology removes only the translator default point-size output', () => {
  const source = 'struct O { float4 p [[position]]; float size [[point_size]]; };\nvertex O main0() { O o; o.p=float4(0); o.size = 1.0; return o; }';
  const result = adaptTriangleVertexOutput(source);
  assert.doesNotMatch(result.source, /point_size|o\.size/);
  assert.match(result.source, /o\.p=float4\(0\)/);
  assert.equal(result.audit[0].topology, 'triangle');
  assert.throws(() => adaptTriangleVertexOutput(source.replace('o.size = 1.0', 'o.size = 2.0')), /non-default/);
  assert.throws(() => adaptTriangleVertexOutput(source.replace('return o;', 'o.p.x=o.size; return o;')), /outside/);
  assert.throws(() => adaptTriangleVertexOutput('fragment float4 main0() { return float4(0); }'), /vertex shader/);
});
test('buffer SRVs read the 2D linear textures that the Metal 2.0 runtime binds', () => {
  const source = 'vertex float4 main0(texture_buffer<float> bones [[texture(0)]], texture_buffer<uint> ids [[texture(1)]]) {\n' +
    '    return bones.read(uint(ids.read(uint(3)).x)) + bones.read(uint((7 + 1)));\n}\n';
  const result = adaptLinearTextures(source);
  assert.match(result.source, /texture2d<float, access::read> bones \[\[texture\(0\)\]\]/);
  assert.match(result.source, /texture2d<uint, access::read> ids \[\[texture\(1\)\]\]/);
  assert.match(result.source, /saturn13_linear_read\(bones, uint\(saturn13_linear_read\(ids, uint\(3\)\)\.x\)\) \+ saturn13_linear_read\(bones, uint\(\(7 \+ 1\)\)\)/);
  assert.match(result.source, /index % width, index \/ width/);
  assert.doesNotMatch(result.source, /texture_buffer|\.read\(uint\(/);
  assert.equal(result.slots, 0b11);
  assert.deepEqual(result.audit.map(a => [a.name, a.reads]), [['bones', 2], ['ids', 1]]);
  assert.deepEqual(adaptLinearTextures('fragment float4 main0() { return float4(0); }').slots, 0);
  assert.throws(() => adaptLinearTextures(source.replace('return', 'uint n = bones.get_width(); return')), /Unsupported texture buffer use/);
});
test('base-pass depth moves just towards the camera to pass the native prepass test', () => {
  const source = 'struct O { float4 gl_Position [[position]]; };\nvertex O main0() {\n    O out = {};\n    out.gl_Position = float4(1.0);\n    return out;\n}\n';
  const result = adaptNativeDepthPrepass(source);
  assert.match(result.source, /out\.gl_Position\.z \*= 1\.0000152587890625;\n    return out;/);
  assert.equal(result.audit.scale, 1 + 2 ** -16);
  assert.throws(() => adaptNativeDepthPrepass(source.replace('return out;', 'if (true) return out;\n    return out;')), /one return/);
  assert.throws(() => adaptNativeDepthPrepass('fragment float4 main0() { return float4(0); }'), /vertex shader/);
  const plan = { resources: [], nativeDepthPrepass: true, header: { Frequency: 0, Bindings: { ConstantBuffers: 0, LinearBuffer: 0, InOutMask: 0, NumSamplers: 0, NumUniformBuffers: 0, bDiscards: false } } };
  assert.match(bindMetalProgram(source, plan).msl, /gl_Position\.z \*= 1\.0000152587890625;/);
  assert.equal(bindMetalProgram(source, plan).audit.find(a => a.kind === 'native-depth-prepass').scale, 1 + 2 ** -16);
});
test('bound programs declare their converted linear textures in the native header', () => {
  const source = 'struct In { uint4 i [[attribute(3)]]; };\nvertex float4 main0(In in [[stage_in]], texture_buffer<float> t0 [[texture(0)]]) { return t0.read(uint(in.i.x * 3u)); }';
  const plan = { resources: [{ name: 't0', kind: 'texture', from: 0, to: 0 }],
    header: { Frequency: 0, Bindings: { ConstantBuffers: 0, LinearBuffer: 1, InOutMask: 8, NumSamplers: 0, NumUniformBuffers: 0, bDiscards: false } } };
  const result = bindMetalProgram(source, plan);
  assert.match(result.msl, /texture2d<float, access::read> t0 \[\[texture\(0\)\]\]/);
  assert.equal(result.audit.find(a => a.kind === 'linear-textures').textures[0].name, 't0');
  assert.throws(() => bindMetalProgram(source, { ...plan, header: { ...plan.header, Bindings: { ...plan.header.Bindings, LinearBuffer: 0 } } }), /buffer masks/);
});
test('bound triangle programs remove point-size metadata before native code encoding', () => {
  const source = 'struct O { float4 p [[position]]; float size [[point_size]]; };\nvertex O main0() { O o; o.p=float4(0); o.size=1.0; return o; }';
  const plan = { resources: [], triangleTopology: true, header: { Frequency: 0, Bindings: { ConstantBuffers: 0, LinearBuffer: 0, InOutMask: 0, NumSamplers: 0, NumUniformBuffers: 0, bDiscards: false } } };
  const result = bindMetalProgram(source, plan), native = decodeMetalCode(result.data);
  assert.doesNotMatch(native.body.toString('utf8'), /point_size/);
  assert.equal(result.audit.at(-1).kind, 'triangle-vertex-output');
});

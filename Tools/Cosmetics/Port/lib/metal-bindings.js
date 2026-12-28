'use strict';
// Adapts translated 17.40 Metal programs to the Fortnite 13.40 Mac runtime.
//
// Only the GPU/CPU interface changes: resource slots, uniform byte offsets and
// the few runtime ABI differences documented on each adapter below. Every byte
// mapping is an explicit input measured from both builds' shader metadata, and
// anything the plan does not cover fails instead of being guessed.
const crypto = require('node:crypto');
const { maskCommentsAndStrings } = require('./metal-semantics');
const { encodeRuntimeMetal, encodeMetalCode, decodeMetalCode } = require('./metal-code');

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENTRY_POINT = /\b(?:vertex|fragment|kernel)\s+[^;{]*\b[A-Za-z_][A-Za-z0-9_]*\s*\(/;
const VERTEX_ENTRY = /\bvertex\s+(\w+)\s+\w+\(/;
const RESOURCE_DECLARATION = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\[\[\s*(buffer|texture|sampler)\s*\(\s*(\d+)\s*\)\s*\]\]/g;
const LANES = 'xyzw';

// ---------------------------------------------------------------------------
// Source editing
// ---------------------------------------------------------------------------

function uint(value, max, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw Error('Invalid ' + label);
  return value;
}

const bit = slot => (1 << slot) >>> 0;
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Applies non-overlapping { start, end, text } edits, all expressed against
 * the original source, from the last to the first. */
function applyEdits(source, edits) {
  let end = source.length;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    if (edit.start < 0 || edit.end > end || edit.start > edit.end) throw Error('Overlapping Metal binding edits');
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
    end = edit.start;
  }
  return source;
}

const insertion = (at, text) => ({ start: at, end: at, text });
const removal = (at, text) => ({ start: at, end: at + text.length, text: '' });

/** Declarations generated before the entry point stay visible to it. */
function beforeEntryPoint(masked, text, purpose) {
  const entry = ENTRY_POINT.exec(masked);
  if (!entry) throw Error('Cannot place ' + purpose + ' before the Metal entry point');
  return insertion(entry.index, text);
}

/** Body of the struct a vertex entry point returns, as offsets in `masked`. */
function vertexOutput(masked, missingEntry) {
  const entry = VERTEX_ENTRY.exec(masked);
  if (!entry) throw Error(missingEntry);
  const structure = new RegExp('\\bstruct\\s+' + entry[1] + '\\s*\\{([\\s\\S]*?)\\}\\s*;').exec(masked);
  if (!structure) return { entry, body: null };
  return { entry, body: structure[1], bodyAt: structure.index + structure[0].indexOf('{') + 1 };
}

// ---------------------------------------------------------------------------
// Resource slots and uniform byte offsets
// ---------------------------------------------------------------------------

/** source byte → { target byte } or { bits, reason } for a field that only
 * exists in the source engine and gets an explicit compatibility constant. */
function uniformLanes(uniform) {
  uint(uniform.sourceBytes, 1024 * 1024, 'source uniform size');
  uint(uniform.targetBytes, 1024 * 1024, 'target uniform size');
  if (!uniform.sourceBytes || !uniform.targetBytes || uniform.sourceBytes % 16 || uniform.targetBytes % 16) throw Error('Uniform sizes must be nonzero float4 multiples');

  const lanes = new Map();
  for (const range of uniform.ranges || []) {
    const from = uint(range.sourceOffset, uniform.sourceBytes - 4, 'source uniform offset');
    const to = uint(range.targetOffset, uniform.targetBytes - 4, 'target uniform offset');
    const bytes = uint(range.bytes, uniform.sourceBytes, 'uniform range size');
    if (!bytes || from % 4 || to % 4 || bytes % 4 || from + bytes > uniform.sourceBytes || to + bytes > uniform.targetBytes) throw Error('Uniform range exceeds its aligned buffer');
    for (let i = 0; i < bytes; i += 4) {
      if (lanes.has(from + i)) throw Error('Overlapping source uniform ranges');
      lanes.set(from + i, { target: to + i });
    }
  }
  for (const constant of uniform.constants || []) {
    const from = uint(constant.sourceOffset, uniform.sourceBytes - 4, 'uniform constant offset');
    if (from % 4 || lanes.has(from)) throw Error('Overlapping or unaligned uniform constant');
    lanes.set(from, { bits: uint(constant.bits, 0xffffffff, 'uniform constant bits'), reason: constant.reason || '' });
    if (typeof constant.reason !== 'string' || !constant.reason.trim()) throw Error('Compatibility constants require an explicit reason');
  }
  return lanes;
}

/** MSL reading the remapped lanes: one swizzle when they share a float4,
 * otherwise a constructor of individual lanes and constants. */
function laneExpression(name, lanes) {
  const vector = lane => Math.floor(lane.target / 16), component = lane => LANES[(lane.target % 16) / 4];
  if (lanes.every(lane => lane.target !== undefined && vector(lane) === vector(lanes[0]))) {
    const swizzle = lanes.map(component).join('');
    return name + '._m0[' + vector(lanes[0]) + 'u]' + (swizzle === LANES ? '' : '.' + swizzle);
  }
  const values = lanes.map(lane => lane.target === undefined
    ? 'as_type<float>(' + lane.bits + 'u)'
    : name + '._m0[' + vector(lane) + 'u].' + component(lane));
  return values.length === 1 ? values[0] : 'float' + values.length + '(' + values.join(', ') + ')';
}

function remapResourceSlots(masked, resources, edits, audit) {
  const declarations = new Map();
  for (const match of masked.matchAll(RESOURCE_DECLARATION)) {
    const [text, name, kind, index] = match;
    if (declarations.has(name)) throw Error('Duplicate Metal resource name ' + name);
    declarations.set(name, { kind, from: Number(index), start: match.index, end: match.index + text.length });
  }
  if (declarations.size !== resources.length) throw Error('Resource plan does not cover every Metal binding declaration');

  const planned = new Set(), destinations = new Set();
  const maxSlot = { buffer: 30, texture: 127, sampler: 15 };
  for (const resource of resources) {
    if (!IDENT.test(resource.name || '') || !Object.hasOwn(maxSlot, resource.kind) || planned.has(resource.name)) throw Error('Invalid or duplicate resource plan entry');
    planned.add(resource.name);
    uint(resource.from, 31, 'source Metal binding');
    uint(resource.to, maxSlot[resource.kind], 'target Metal binding');

    const declaration = declarations.get(resource.name);
    if (!declaration || declaration.kind !== resource.kind || declaration.from !== resource.from) throw Error('Metal resource declaration differs from the explicit plan: ' + resource.name);
    const destination = resource.kind + ':' + resource.to;
    if (destinations.has(destination)) throw Error('Metal resource binding collision at ' + destination);
    destinations.add(destination);

    edits.push({ start: declaration.start, end: declaration.end, text: `${resource.name} [[${resource.kind}(${resource.to})]]` });
    audit.push({ kind: 'resource', name: resource.name, bindingKind: resource.kind, from: resource.from, to: resource.to });
  }
}

/** Retypes one generated float4-array constant buffer to its target size and
 * rewrites every constant-index read through the lane map. */
function remapUniformReads(masked, uniform, edits, audit) {
  const lanes = uniformLanes(uniform);
  const definition = new RegExp('\\bconstant\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*&\\s*(' + uniform.name + ')\\s*\\[\\[buffer\\(').exec(masked);
  if (!definition) throw Error('Uniform is not a generated constant-buffer reference: ' + uniform.name);
  const type = definition[1];
  const structure = new RegExp('\\bstruct\\s+' + type + '\\s*\\{\\s*float4\\s+_m0\\s*\\[\\s*(\\d+)\\s*\\]\\s*;\\s*\\}\\s*;').exec(masked);
  if (!structure || Number(structure[1]) * 16 !== uniform.sourceBytes) throw Error('Uniform source struct differs from its verified float4-array size: ' + uniform.name);

  const targetType = 'Saturn13_' + uniform.name + '_struct';
  if (new RegExp('\\b' + targetType + '\\b').test(masked)) throw Error('Generated target uniform struct already exists');
  const typeAt = definition.index + definition[0].indexOf(type);
  edits.push({ start: typeAt, end: typeAt + type.length, text: targetType });

  const covered = [{ start: definition.index, end: definition.index + definition[0].length }];
  const reads = new RegExp('\\b' + uniform.name + '\\s*\\.\\s*_m0\\s*\\[\\s*([^\\]]+)\\s*\\](?:\\s*\\.\\s*([xyzwrgba]{1,4})\\b)?', 'g');
  for (const read of masked.matchAll(reads)) {
    const index = /^(\d+)[uU]?$/.exec(read[1].trim());
    if (!index) throw Error('Dynamic uniform reads need an explicit indexed ABI adapter: ' + uniform.name);
    const offset = Number(index[1]) * 16;
    if (!Number.isSafeInteger(offset) || offset >= uniform.sourceBytes) throw Error('Uniform read exceeds the verified source buffer');

    const components = (read[2] || LANES).split('').map(c => LANES.includes(c) ? LANES.indexOf(c) : 'rgba'.indexOf(c));
    const readLanes = components.map(component => {
      const at = offset + component * 4, lane = lanes.get(at);
      if (!lane) throw Error('Unmapped uniform read ' + uniform.name + ' at byte ' + at);
      return { source: at, ...lane };
    });
    edits.push({ start: read.index, end: read.index + read[0].length, text: laneExpression(uniform.name, readLanes) });
    covered.push({ start: read.index, end: read.index + read[0].length });
    audit.push({ kind: 'uniform-read', name: uniform.name, lanes: readLanes });
  }
  for (const use of masked.matchAll(new RegExp('\\b' + uniform.name + '\\b', 'g'))) {
    if (!covered.some(range => use.index >= range.start && use.index < range.end)) throw Error('Unsupported uniform pointer/member use: ' + uniform.name);
  }
  return 'struct ' + targetType + '\n{\n    float4 _m0[' + (uniform.targetBytes / 16) + '];\n};\n';
}

/** resources covers every generated [[buffer/texture/sampler(N)]] declaration.
 * uniforms maps float4-array reads, including scalar lanes split by a changed
 * struct layout. Unknown/dynamic reads fail instead of reusing stale offsets. */
function remapMetalBindings(msl, { resources, uniforms = [] } = {}) {
  if (typeof msl !== 'string' || !msl || !Array.isArray(resources)) throw Error('Metal bindings require source and an explicit resource plan');
  const masked = maskCommentsAndStrings(msl), edits = [], audit = [];
  remapResourceSlots(masked, resources, edits, audit);

  const remapped = new Set(), structures = [];
  for (const uniform of uniforms) {
    if (!IDENT.test(uniform.name || '') || remapped.has(uniform.name) || !resources.some(r => r.name === uniform.name && r.kind === 'buffer')) throw Error('Invalid or unbound uniform plan');
    remapped.add(uniform.name);
    structures.push(remapUniformReads(masked, uniform, edits, audit));
  }
  // The retyped structs must precede their first use: the entry signature.
  if (structures.length) edits.push(beforeEntryPoint(masked, structures.join('\n') + '\n', 'target uniform declarations'));
  return { source: applyEdits(msl, edits), audit, runtimeCompatible: false, validation: 'explicit-resource-bindings-and-uniform-byte-ranges' };
}

// ---------------------------------------------------------------------------
// Runtime ABI adapters
// ---------------------------------------------------------------------------

/** A structured float4 buffer was an inline float4 array in the older engine.
 * Accept only the scalar texel-read form emitted by this SPIRV-Cross pipeline,
 * with constant vector indices, so byte addressing is proved rather than guessed.
 * Apply after ordinary uniform byte remapping: targetByteOffset is native. */
function inlineStructuredFloat4Resource(msl, { resourceName, uniformName, targetByteOffset, vectorCount } = {}) {
  if (typeof msl !== 'string' || !IDENT.test(resourceName || '') || !IDENT.test(uniformName || '')) throw Error('Invalid structured-buffer inline plan');
  uint(targetByteOffset, 1024 * 1024, 'inline array target offset');
  uint(vectorCount, 65535, 'inline array vector count');
  if (targetByteOffset % 16 || !vectorCount) throw Error('Inline float4 arrays require aligned nonempty storage');

  const masked = maskCommentsAndStrings(msl), edits = [], covered = [], audit = [];
  const declaration = new RegExp(',\\s*texture_buffer<uint>\\s+' + resourceName + '\\s*\\[\\[texture\\((\\d+)\\)\\]\\]').exec(masked);
  if (!declaration || !new RegExp('\\bconstant\\s+\\w+\\s*&\\s*' + uniformName + '\\s*\\[\\[buffer\\(').test(masked)) throw Error('Inline buffer requires its exact generated texture and target UB declarations');
  edits.push(removal(declaration.index, declaration[0]));
  covered.push({ start: declaration.index, end: declaration.index + declaration[0].length });

  // Each vector is read as four uint lanes from `base = vector * 4`, or as
  // its first three lanes when the shader only needs xyz.
  for (const base of masked.matchAll(/\buint\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\(uint\((\d+)\)\s*\*\s*4u\)\s*\+\s*\(uint\(0\)\s*>>\s*2u\)\s*;/g)) {
    const name = base[1], vectorIndex = Number(base[2]);
    const lane = offset => resourceName + '\\s*\\.\\s*read\\(uint\\(' + (offset ? '\\(' + name + '\\s*\\+\\s*' + offset + 'u\\)' : name) + '\\)\\)\\s*\\.x';
    const vectorRead = lanes => new RegExp('as_type<float' + lanes + '>\\(uint' + lanes + '\\(' + [0, 1, 2, 3].slice(0, lanes).map(lane).join('\\s*,\\s*') + '\\)\\)', 'g');
    let count = 0;
    for (const [lanes, swizzle] of [[4, ''], [3, '.xyz']]) for (const read of masked.matchAll(vectorRead(lanes))) {
      if (vectorIndex >= vectorCount) throw Error('Structured resource read exceeds the native inline float4 array');
      edits.push({ start: read.index, end: read.index + read[0].length, text: uniformName + '._m0[' + (targetByteOffset / 16 + vectorIndex) + 'u]' + swizzle });
      covered.push({ start: read.index, end: read.index + read[0].length });
      audit.push({ resourceName, vectorIndex, lanes, uniformName, targetByteOffset: targetByteOffset + vectorIndex * 16 });
      count++;
    }
    if (!count) continue;
    const baseEnd = base.index + base[0].length;
    for (const use of masked.matchAll(new RegExp('\\b' + name + '\\b', 'g'))) {
      const inBase = use.index >= base.index && use.index < baseEnd;
      if (!inBase && !covered.some(range => use.index >= range.start && use.index < range.end)) throw Error('Structured read base is reused outside its verified byte-load expression');
    }
    edits.push(removal(base.index, base[0]));
  }
  if (!audit.length) throw Error('Structured resource has no verified float4 reads');
  for (const use of masked.matchAll(new RegExp('\\b' + resourceName + '\\b', 'g'))) {
    if (!covered.some(range => use.index >= range.start && use.index < range.end)) throw Error('Unsupported structured resource read; refusing inline conversion');
  }
  return { source: applyEdits(msl, edits), removedTextureBinding: Number(declaration[1]), audit, runtimeCompatible: false };
}

/** Mesh-scoped compatibility adapter for vertex streams that the older vertex
 * factory supplies as the zero-delta null stream. Never use for position,
 * normal, weight or arbitrary user attributes. */
function zeroVertexDeltaStreams(msl, { attributes, reason } = {}) {
  const valid = typeof msl === 'string' && Array.isArray(attributes) && attributes.length && new Set(attributes).size === attributes.length
    && attributes.every(a => [11, 12].includes(a)) && typeof reason === 'string' && reason.trim();
  if (!valid) throw Error('Zero-delta stream adapter requires attributes 11/12 and an explicit reason');

  const masked = maskCommentsAndStrings(msl), entry = /\bvertex\s+\w+\s+\w+\(\s*(\w+)\s+(\w+)\s*\[\[stage_in\]\]/.exec(masked);
  if (!entry) throw Error('Zero-delta stream adapter requires a generated vertex entry point');
  const [, inputType, inputName] = entry;
  const structure = new RegExp('\\bstruct\\s+' + inputType + '\\s*\\{([\\s\\S]*?)\\}\\s*;').exec(masked);
  if (!structure) throw Error('Vertex input struct is missing');

  const edits = [], audit = [];
  for (const attribute of attributes) {
    const field = new RegExp('\\bfloat3\\s+(\\w+)\\s*\\[\\[attribute\\(' + attribute + '\\)\\]\\]\\s*;').exec(structure[1]);
    if (!field) throw Error('Expected a float3 delta stream at attribute ' + attribute);
    edits.push(removal(structure.index + structure[0].indexOf('{') + 1 + field.index, field[0]));
    let uses = 0;
    for (const use of masked.matchAll(new RegExp('\\b' + inputName + '\\s*\\.\\s*' + field[1] + '\\b', 'g'))) {
      edits.push({ start: use.index, end: use.index + use[0].length, text: 'float3(0.0)' });
      uses++;
    }
    if (!uses) throw Error('Delta stream has no verified vertex shader reads');
    audit.push({ attribute, field: field[1], replacement: 'float3(0.0)', reason, uses });
  }
  return { source: applyEdits(msl, edits), audit, removedAttributeMask: attributes.reduce((mask, n) => mask | (1 << n), 0), runtimeCompatible: false };
}

/** vkd3d emits a default point size even for a DXBC triangle vertex shader.
 * Metal rejects that output when the render pipeline declares triangles. */
function adaptTriangleVertexOutput(msl) {
  if (typeof msl !== 'string') throw Error('Triangle adapter requires Metal source');
  const masked = maskCommentsAndStrings(msl), output = vertexOutput(masked, 'Triangle output adapter requires a generated vertex shader');
  if (!output.body) throw Error('Vertex output struct is missing');
  const field = /\bfloat\s+(\w+)\s*\[\[point_size\]\]\s*;/.exec(output.body);
  if (!field) return { source: msl, audit: [], runtimeCompatible: false };

  const assignment = new RegExp('\\b(\\w+)\\.' + field[1] + '\\s*=\\s*1\\.0\\s*;').exec(masked);
  if (!assignment) throw Error('Unsupported non-default Metal point-size output');
  const uses = [...masked.matchAll(new RegExp('\\b\\w+\\.' + field[1] + '\\b', 'g'))];
  if (uses.length !== 1 || uses[0].index !== assignment.index) throw Error('Point-size output is used outside its default assignment');
  return { source: applyEdits(msl, [removal(output.bodyAt + field.index, field[0]), removal(assignment.index, assignment[0])]),
    audit: [{ field: field[1], removedDefault: '1.0', topology: 'triangle', reason: 'Remove the translator default point-size output from the original DXBC triangle shader.' }], runtimeCompatible: false };
}

/**
 * Fortnite 13.40 Mac cooks Metal 2.0 shaders (header version 3), so its RHI
 * leaves EMetalFeaturesTextureBuffers off. A buffer SRV, such as the GPU-skin
 * BoneMatrices, is then bound as a 2D linear texture: width = element count,
 * folded into rows past the device's maximum texture width. Read through a
 * texture_buffer declaration, that binding returns zeros, which collapses
 * every skinned vertex onto one point and leaves nothing to rasterize.
 *
 * Each texture_buffer becomes the texture2d the runtime binds, and every
 * element read goes through a helper that unfolds the linear index.
 */
const LINEAR_READ = 'saturn13_linear_read';
const LINEAR_READ_HELPER = `// Fortnite 13.40 binds buffer SRVs as row-major 2D linear textures.
template <typename T>
static inline vec<T, 4> ${LINEAR_READ}(texture2d<T, access::read> texture, uint index)
{
    const uint width = texture.get_width();
    return texture.read(uint2(index % width, index / width));
}
`;
function adaptLinearTextures(msl) {
  if (typeof msl !== 'string') throw Error('Linear texture adapter requires Metal source');
  const masked = maskCommentsAndStrings(msl);
  const declarations = [...masked.matchAll(/\btexture_buffer<(\w+)>\s+(\w+)\s*\[\[texture\((\d+)\)\]\]/g)];
  if (!declarations.length) return { source: msl, slots: 0, audit: [] };
  if (new RegExp('\\b' + LINEAR_READ + '\\b').test(masked)) throw Error('Linear texture helper already exists');

  const edits = [], audit = [];
  let slots = 0;
  for (const declaration of declarations) {
    const [text, type, name, slot] = declaration;
    edits.push({ start: declaration.index, end: declaration.index + text.length, text: `texture2d<${type}, access::read> ${name} [[texture(${slot})]]` });
    slots = (slots | bit(Number(slot))) >>> 0;

    // texture_buffer::read takes a single uint, so the call keeps its
    // argument and closing parenthesis: only the receiver moves inside.
    const declaredAt = declaration.index + text.indexOf(name, text.indexOf('>') + 1);
    let reads = 0;
    for (const use of masked.matchAll(new RegExp('\\b' + name + '\\b', 'g'))) {
      if (use.index === declaredAt) continue;
      const call = new RegExp('^' + name + '\\s*\\.\\s*read\\s*\\(').exec(masked.slice(use.index));
      if (!call) throw Error('Unsupported texture buffer use of ' + name + '; only element reads can be unfolded');
      edits.push({ start: use.index, end: use.index + call[0].length, text: `${LINEAR_READ}(${name}, ` });
      reads++;
    }
    audit.push({ name, slot: Number(slot), elementType: type, reads });
  }
  edits.push(beforeEntryPoint(masked, LINEAR_READ_HELPER + '\n', 'the linear texture helper'));
  return { source: applyEdits(msl, edits), slots, audit };
}

/**
 * With r.EarlyZPass 2, the depth prepass of an opaque material without WPO
 * runs the default material's native vertex shader. Our translated base-pass
 * vertex shader computes the same position with a different instruction
 * sequence, so the base pass CF_DepthNearOrEqual test fails wherever it
 * lands a ULP behind, leaving unlit, z-fighting patches. Reversed Z makes a
 * larger depth nearer: scaling clip z by 1 + 2^-16 keeps a ~128 ULP margin
 * over those rounding differences, far below any real occluder distance.
 */
const PREPASS_DEPTH_SCALE = 1 + 2 ** -16;
function adaptNativeDepthPrepass(msl) {
  if (typeof msl !== 'string') throw Error('Depth prepass adapter requires Metal source');
  const masked = maskCommentsAndStrings(msl), output = vertexOutput(masked, 'Depth prepass adapter requires a generated vertex shader');
  const position = output.body && /\bfloat4\s+(\w+)\s*\[\[position\]\]/.exec(output.body);
  if (!position) throw Error('Vertex output has no clip-space position');
  const returns = [...masked.slice(output.entry.index).matchAll(/\breturn\s+(\w+)\s*;/g)];
  if (returns.length !== 1) throw Error('Depth prepass adapter expects one return in the vertex shader');

  const [, result] = returns[0], scale = PREPASS_DEPTH_SCALE.toPrecision(17).replace(/0+$/, '');
  return { source: applyEdits(msl, [insertion(output.entry.index + returns[0].index, `${result}.${position[1]}.z *= ${scale};\n    `)]),
    audit: { position: position[1], scale: PREPASS_DEPTH_SCALE, reason: 'Pass the native default-material depth prepass with CF_DepthNearOrEqual.' } };
}

// ---------------------------------------------------------------------------
// Shader resource tables
// ---------------------------------------------------------------------------
// A table is a token stream: one offset per uniform-buffer slot up to the
// highest set bit, then (UB << 24 | resource << 8 | binding) rows sorted by
// slot, then 0xffffffff. Each offset points at the first row of its slot.

const TABLES = { srv: 'ShaderResourceViewMap', sampler: 'SamplerMap', uav: 'UnorderedAccessViewMap', texture: 'TextureMap' };
const slotCount = bits => 32 - Math.clz32(bits >>> 0);

function tableRows(tokens, bits) {
  if (!Array.isArray(tokens) || !tokens.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff)) throw Error('Invalid resource table token stream');
  if (!tokens.length) return [];
  const count = slotCount(bits);
  if (!count || tokens.length < count + 1 || tokens[tokens.length - 1] !== 0xffffffff) throw Error('Resource table has no valid offset header or terminator');

  const rows = tokens.slice(count, -1).map(token => ({ uniformBufferIndex: token >>> 24, resourceIndex: (token >>> 8) & 65535, binding: token & 255 }));
  for (let slot = 0; slot < count; slot++) {
    const first = rows.findIndex(row => row.uniformBufferIndex === slot);
    if (tokens[slot] !== (first < 0 ? 0 : count + first)) throw Error('Resource table offset header does not address its token rows');
  }
  const sorted = rows.every((row, i) => !i || row.uniformBufferIndex >= rows[i - 1].uniformBufferIndex);
  if (!sorted || rows.some(row => !((bits >>> row.uniformBufferIndex) & 1))) throw Error('Resource table rows are unsorted or outside their uniform-buffer mask');
  return rows;
}

function rowTokens(rows, bits) {
  if (!bits) return [];
  const tokens = Array(slotCount(bits)).fill(0);
  const ordered = [...rows].sort((a, b) => a.uniformBufferIndex - b.uniformBufferIndex || a.resourceIndex - b.resourceIndex || a.binding - b.binding);
  for (const row of ordered) {
    if (!tokens[row.uniformBufferIndex]) tokens[row.uniformBufferIndex] = tokens.length;
    tokens.push(((row.uniformBufferIndex << 24) | (row.resourceIndex << 8) | row.binding) >>> 0);
  }
  tokens.push(0xffffffff);
  return tokens;
}

function uniformBufferPlan(uniformBuffers) {
  const plan = new Map(), targets = new Set();
  for (const ub of uniformBuffers) {
    uint(ub.from, 31, 'source UB index'); uint(ub.to, 31, 'target UB index'); uint(ub.layoutHash, 0xffffffff, 'target UB layout hash');
    if (plan.has(ub.from) || targets.has(ub.to)) throw Error('Duplicate source or target UB slot');
    let resourceIndices;
    if (ub.resourceIndices !== undefined) {
      if (!Array.isArray(ub.resourceIndices)) throw Error('Invalid uniform resource-member mapping');
      resourceIndices = new Map();
      for (const member of ub.resourceIndices) {
        uint(member.from, 65535, 'source UB resource member'); uint(member.to, 65535, 'target UB resource member');
        if (resourceIndices.has(member.from)) throw Error('Duplicate UB resource member mapping');
        resourceIndices.set(member.from, member.to);
      }
    }
    plan.set(ub.from, { ...ub, resourceIndices });
    targets.add(ub.to);
  }
  return plan;
}

function bindingPlan(resources) {
  const plan = Object.fromEntries(Object.keys(TABLES).map(kind => [kind, new Map()]));
  for (const resource of resources) {
    if (!plan[resource.kind]) throw Error('Invalid resource table binding kind');
    uint(resource.from, 255, 'source resource binding'); uint(resource.to, 255, 'target resource binding');
    if (plan[resource.kind].has(resource.from)) throw Error('Duplicate resource binding mapping');
    plan[resource.kind].set(resource.from, resource.to);
  }
  return plan;
}

/** Rebuild offset/token arrays when CPU UB slots differ across game builds.
 * The resourceIndex within an individual uniform buffer is preserved. */
function remapResourceTable(table, { uniformBuffers, resources = [], omittedResources = [] } = {}) {
  if (!table || !Array.isArray(uniformBuffers) || !Array.isArray(resources)) throw Error('Resource table remapping requires an explicit UB plan');
  uint(table.ResourceTableBits, 0xffffffff, 'resource table bits');
  const ubs = uniformBufferPlan(uniformBuffers), bindings = bindingPlan(resources);

  let bits = 0;
  for (let slot = 0; slot < 32; slot++) if ((table.ResourceTableBits >>> slot) & 1) {
    if (!ubs.has(slot)) throw Error('Unmapped resource-table UB slot ' + slot);
    bits = (bits | bit(ubs.get(slot).to)) >>> 0;
  }
  const hashes = [];
  for (const ub of uniformBuffers) { while (hashes.length <= ub.to) hashes.push(0); hashes[ub.to] = ub.layoutHash; }
  const out = { ResourceTableBits: bits, ResourceTableLayoutHashes: hashes };

  const omitted = new Set();
  const isOmitted = (kind, row) => {
    const index = omittedResources.findIndex(omit => omit.kind === kind && omit.uniformBufferIndex === row.uniformBufferIndex && omit.resourceIndex === row.resourceIndex && omit.binding === row.binding);
    if (index < 0) return false;
    if (omitted.has(index) || typeof omittedResources[index].reason !== 'string' || !omittedResources[index].reason.trim()) throw Error('Invalid or duplicate resource omission');
    omitted.add(index);
    return true;
  };
  for (const [kind, field] of Object.entries(TABLES)) {
    const rows = tableRows(table[field], table.ResourceTableBits).filter(row => !isOmitted(kind, row)).map(row => {
      const binding = bindings[kind].get(row.binding);
      if (binding === undefined) throw Error('Unmapped ' + kind + ' resource-table binding ' + row.binding);
      const ub = ubs.get(row.uniformBufferIndex);
      const resourceIndex = ub.resourceIndices ? ub.resourceIndices.get(row.resourceIndex) : row.resourceIndex;
      if (resourceIndex === undefined) throw Error('Unmapped resource member inside UB slot ' + row.uniformBufferIndex + ': ' + row.resourceIndex);
      return { ...row, resourceIndex, uniformBufferIndex: ub.to, binding };
    });
    out[field] = rowTokens(rows, bits);
    tableRows(out[field], bits);
  }
  if (omitted.size !== omittedResources.length) throw Error('Explicit resource omission did not match the input table');

  // Omitting the last resource of a slot also drops that slot from the mask.
  if (omitted.size) {
    const rows = Object.values(TABLES).flatMap(field => tableRows(out[field], bits));
    const usedBits = rows.reduce((mask, row) => (mask | bit(row.uniformBufferIndex)) >>> 0, 0);
    for (const field of Object.values(TABLES)) out[field] = rowTokens(tableRows(out[field], bits), usedBits);
    out.ResourceTableBits = usedBits;
  }
  return out;
}

// FRHIUniformBufferLayout::ComputeHash. Checked independently against cooked
// Mac13 (0x04400dff) and Windows17 (0x043d08f7) material layouts.
function computeUniformLayoutHash({ constantBufferSize, staticSlot, resources }) {
  uint(constantBufferSize, 65535, 'uniform layout size'); uint(staticSlot, 255, 'uniform static slot');
  if (!Array.isArray(resources) || resources.length > 8192) throw Error('Invalid uniform layout resources');
  let hash = (constantBufferSize << 16) | staticSlot;
  for (const resource of resources) {
    uint(resource.memberOffset, 65535, 'uniform resource offset'); uint(resource.memberType, 255, 'uniform resource type');
    if (resource.memberOffset % 8 || resource.memberOffset + 8 > constantBufferSize) throw Error('Unaligned uniform resource outside layout');
    hash ^= resource.memberOffset;
  }
  let n = resources.length;
  while (n >= 4) {
    hash ^= resources[--n].memberType;
    hash ^= resources[--n].memberType << 8;
    hash ^= resources[--n].memberType << 16;
    hash ^= resources[--n].memberType << 24;
  }
  while (n >= 2) { hash ^= resources[--n].memberType; hash ^= resources[--n].memberType << 16; }
  while (n) hash ^= resources[--n].memberType;
  return hash >>> 0;
}

// ---------------------------------------------------------------------------
// Native program encoding
// ---------------------------------------------------------------------------

/** Every adaptation the plan asks for, in dependency order. */
function adaptProgram(msl, plan) {
  const remapped = remapMetalBindings(msl, plan), audit = [...remapped.audit];
  let source = remapped.source;
  for (const resource of plan.inlineStructuredResources || []) {
    const inlined = inlineStructuredFloat4Resource(source, resource);
    source = inlined.source;
    audit.push({ kind: 'structured-buffer-to-inline-uniform', removedTextureBinding: inlined.removedTextureBinding, reads: inlined.audit });
  }
  if (plan.zeroDeltaStreams) {
    const replaced = zeroVertexDeltaStreams(source, plan.zeroDeltaStreams);
    source = replaced.source;
    audit.push({ kind: 'zero-delta-streams', replacements: replaced.audit });
  }
  if (plan.triangleTopology === true) {
    const adapted = adaptTriangleVertexOutput(source);
    source = adapted.source;
    audit.push({ kind: 'triangle-vertex-output', replacements: adapted.audit });
  }
  // After inlining: the structured buffers it removes are not linear textures.
  const linear = adaptLinearTextures(source);
  source = linear.source;
  if (linear.audit.length) audit.push({ kind: 'linear-textures', textures: linear.audit });
  if (plan.nativeDepthPrepass === true) {
    const adapted = adaptNativeDepthPrepass(source);
    source = adapted.source;
    audit.push({ kind: 'native-depth-prepass', ...adapted.audit });
  }
  return { source, audit, linearTextures: linear.slots };
}

/** Bit masks the runtime derives from a header, measured from the final MSL. */
function interfaceMasks(masked, bindings) {
  let buffers = 0, attributes = 0, colors = 0;
  for (const declaration of masked.matchAll(RESOURCE_DECLARATION)) {
    const slot = Number(declaration[3]);
    if (declaration[2] === 'buffer') {
      if (slot > 30) throw Error('Native buffer slot exceeds Metal limits');
      buffers = (buffers | bit(slot)) >>> 0;
    }
    if (declaration[2] === 'sampler' && slot >= bindings.NumSamplers) throw Error('Native header omits an active Metal sampler');
  }
  for (const attribute of masked.matchAll(/\[\[attribute\((\d+)\)\]\]/g)) {
    const slot = Number(attribute[1]);
    if (slot > 15) throw Error('Native vertex attribute mask exceeds its bit width');
    attributes |= bit(slot);
  }
  for (const color of masked.matchAll(/\[\[color\((\d+)\)\]\]/g)) {
    const slot = Number(color[1]);
    if (slot > 7) throw Error('Native color output exceeds render target limits');
    colors |= bit(slot);
  }
  return { buffers, attributes, colors };
}

/** A native packed-global array is retained only when its slot and size are
 * explicit and match the final MSL buffer declaration. */
function checkPackedGlobals(masked, bindings, buffers) {
  const slots = new Set();
  for (const packed of bindings.PackedGlobalArrays || []) {
    uint(packed.Size, 65535, 'native packed global size'); uint(packed.TypeIndex, 30, 'native packed global buffer slot');
    if (packed.TypeName !== 104 || !packed.Size || packed.Size % 16 || slots.has(packed.TypeIndex) || !((buffers >>> packed.TypeIndex) & 1)) throw Error('Unsupported or unbound native packed global array');
    slots.add(packed.TypeIndex);
    const declaration = new RegExp('\\bconstant\\s+(\\w+)\\s*&\\s*\\w+\\s*\\[\\[buffer\\(' + packed.TypeIndex + '\\)\\]\\]').exec(masked);
    const type = declaration && new RegExp('\\bstruct\\s+' + escape(declaration[1]) + '\\s*\\{\\s*float4\\s+_m0\\[(\\d+)\\]').exec(masked);
    if (!type || Number(type[1]) * 16 !== packed.Size) throw Error('Packed global allocation differs from its adapted MSL struct');
  }
  return slots;
}

/** Encode an explicitly adapted interface into a native runtime Metal program.
 * The supplied header must describe the adapted MSL exactly. */
function bindMetalProgram(msl, plan) {
  if (!plan || !plan.header || !plan.header.Bindings) throw Error('Bound Metal program requires an explicit native header');
  const { source, audit, linearTextures } = adaptProgram(msl, plan);
  const bindings = structuredClone(plan.header.Bindings), masked = maskCommentsAndStrings(source);
  if (bindings.PackedUniformBuffers?.length || plan.header.UniformBuffersCopyInfo?.length || plan.header.Tessellation?.length) throw Error('Bound Metal encoder does not infer packed UB copies or tessellation metadata');

  const masks = interfaceMasks(masked, bindings);
  if ((bindings.ConstantBuffers >>> 0) !== masks.buffers || (bindings.LinearBuffer >>> 0) !== linearTextures) throw Error('Native header buffer masks differ from the adapted MSL');
  const inOut = { 0: masks.attributes, 3: masks.colors }[plan.header.Frequency];
  if (inOut !== undefined && bindings.InOutMask !== inOut) throw Error('Native header input/output mask differs from the adapted MSL');

  const packedSlots = checkPackedGlobals(masked, bindings, masks.buffers);
  uint(bindings.NumUniformBuffers, 31, 'native uniform-buffer count');
  for (let slot = 0; slot <= 30; slot++) {
    if (((masks.buffers >>> slot) & 1) && !packedSlots.has(slot) && slot >= bindings.NumUniformBuffers) throw Error('Native header omits an ordinary uniform buffer');
  }
  if (bindings.ShaderResourceTable?.ResourceTableLayoutHashes?.length > bindings.NumUniformBuffers) throw Error('Resource table contains a UB slot outside the native header');
  if (bindings.bDiscards !== /\bdiscard_fragment\s*\(/.test(masked)) throw Error('Native discard flag differs from the adapted MSL');

  // Entry naming/CRC is shared with the narrow ordinary-UB encoder. Packed
  // metadata is restored only after the explicit interface validation above.
  const encoded = encodeRuntimeMetal(source, { ...plan.header, Bindings: { ...bindings, PackedGlobalArrays: [] } });
  encoded.header.Bindings = bindings;
  const body = Buffer.from(encoded.msl + '\0');
  const data = encodeMetalCode({ offlineCompiled: 0, header: encoded.header, body, optionalData: plan.header.OptionalData || [] });
  if (!decodeMetalCode(data).body.equals(body)) throw Error('Bound Metal code serialization readback failed');

  const digest = algorithm => crypto.createHash(algorithm).update(data).digest('hex');
  return { ...encoded, data, audit, codeSha1: digest('sha1'), codeSha256: digest('sha256'),
    runtimeCompatible: false, validation: 'explicit-native-bindings-and-roundtrip' };
}

module.exports = {
  remapMetalBindings, inlineStructuredFloat4Resource, zeroVertexDeltaStreams, adaptTriangleVertexOutput,
  adaptLinearTextures, adaptNativeDepthPrepass, remapResourceTable, tableRows, computeUniformLayoutHash, bindMetalProgram,
};

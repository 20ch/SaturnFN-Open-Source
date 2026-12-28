'use strict';
// Native cooked UE5 and later data rewritten for the 13.40 Mac serializer.
const { Cursor } = require('../unversioned');
const { convertSkeletonTail } = require('./skeleton');
const { convertTextureTail, swapGreenBlue } = require('./texture');
const { limitBones, restoreDuplicateBuffers } = require('./bone-palettes');
const { appendOutlines } = require('./outline');
const { splitElements } = require('./elements');
const { readMorphBuffer, remapMorphs } = require('./morph43');
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const f32 = n => { if (!Number.isFinite(n) || Math.abs(n) > 3.402823466e38) throw Error('UE5 real is outside the target float range'); const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
function count(c, label, limit = 1 << 20) { const n = c.i32(); if (n < 0 || n > limit) throw Error(`Invalid ${label} count ${n} at ${c.at - 4}`); return n; }
function reals(c, n) { return Buffer.concat(Array.from({ length: n }, () => f32(c.f64()))); }
function refSkeleton(c, name = () => c.take(8), info = null) {
  const parts = [];
  const bones = count(c, 'reference bones', 65536); parts.push(i32(bones));
  for (let i = 0; i < bones; i++) {
    parts.push(name(i), c.take(4));
    if (info) info.push(parts[parts.length - 1].readInt32LE(0));
  }
  const poses = count(c, 'reference poses', 65536); if (poses !== bones) throw Error('UE5 reference bone and pose counts differ');
  parts.push(i32(poses)); for (let i = 0; i < poses; i++) parts.push(reals(c, 10));
  const mapped = count(c, 'reference map', 65536); parts.push(i32(mapped));
  for (let i = 0; i < mapped; i++) parts.push(name(), c.take(4));
  return Buffer.concat(parts);
}
function skeleton(c, options) {
  const parts = [refSkeleton(c)], sources = count(c, 'retarget sources', 65536); parts.push(i32(sources));
  for (let i = 0; i < sources; i++) {
    parts.push(c.take(16)); const poses = count(c, 'retarget poses', 65536); parts.push(i32(poses));
    for (let j = 0; j < poses; j++) parts.push(reals(c, 10));
  }
  if (c.modernSoftPaths || c.topLevelSoftPaths) {
    if (process.env.UE5_DEBUG) console.error('skeleton tail', c.at, options.end, c.buffer.subarray(c.at, Math.min(options.end, c.at + 96)).toString('hex'));
    parts.push(c.take(16), i32(0)); // 32.11/43.11 store curve metadata separately from the old smart-name map.
    if (!c.modernSoftPaths && c.i32() !== 0) throw Error('Unexpected 32.11 skeleton smart names'); // 32.11 keeps an empty map
    const strip = c.take(2);
    if (!(strip[0] & 1) || c.at !== options.end) throw Error('Unexpected UE5 skeleton marker data');
    parts.push(Buffer.from([1, 0]));
  } else parts.push(c.take(options.end - c.at));
  const narrowed = Buffer.concat(parts), legacy = new Cursor(narrowed, c.names);
  const result = convertSkeletonTail(legacy, options);
  if (legacy.at !== narrowed.length) throw Error('Unconverted UE5 skeleton data');
  if ((c.modernSoftPaths || c.topLevelSoftPaths) && options.animationCurves) {
    const curves = [...options.animationCurves], { names } = options;
    // UE4 montage evaluation looks up SmartName UIDs on the owning skeleton.
    const entries = curves.flatMap(([name, meta]) => {
      const bones = (meta?.LinkedBones || []).map(bone => names.fname(bone.BoneName));
      return [names.fname(name), u32(!!meta?.Type?.bMaterial), u32(!!meta?.Type?.bMorphtarget),
        i32(bones.length), ...bones, Buffer.from([meta?.MaxLOD ?? 255])];
    });
    return Buffer.concat([result.subarray(0, -6), i32(1), names.fname('AnimationCurves'),
      i32(curves.length), ...entries, result.subarray(-2)]);
  }
  return result;
}
function section(c, dropCloth = false, state = {}) {
  const strip = c.take(2), material = c.take(2), indices = c.take(8), tangent = c.take(4);
  c.take(1); // recompute tangents mask, absent from 13.40
  const shadow = c.take(4); c.take(4); // ray tracing visibility, absent from 13.40
  const baseVertex = c.take(4), cloth = count(c, 'cloth mapping', 1 << 20);
  if (cloth && !dropCloth) throw Error('UE5 cloth mapping needs a cloth simulation converter');
  // dropCloth: the section keeps its skin weights and loses its simulation mapping (one array per LOD bias of
  // FMeshToMeshVertData: three FVector4f, four uint16 indices, weight, padding = 64 bytes).
  for (let lod = 0; lod < cloth; lod++) { const n = count(c, 'cloth mapping vertices', 1 << 24); c.take(n * 64); if (n) state.cloth = true; }
  const bones = count(c, 'section bones', 65536), boneMap = c.take(bones * 2);
  const vertices = c.take(4), influences = c.take(4);
  let asset = c.i16(), clothing = c.take(20);
  if (asset !== -1 && !dropCloth) throw Error('UE5 simulated cloth section is unsupported');
  if (asset !== -1) { asset = -1; clothing = Buffer.alloc(20); }
  let duplicated = Buffer.alloc(8);
  if (!(strip[1] & 1)) {
    const n = count(c, 'duplicated vertices'), data = c.take(n * 4), m = count(c, 'duplicated indices'), index = c.take(m * 8);
    duplicated = Buffer.concat([i32(n), data, i32(m), index]);
  }
  const disabled = c.take(4), signed = Buffer.alloc(2); signed.writeInt16LE(asset);
  // Target sections always serialize the duplicated-vertex arrays.
  const targetStrip = Buffer.from(strip); targetStrip[1] &= ~1;
  return Buffer.concat([targetStrip, material, indices, tangent, shadow, baseVertex, i32(0), i32(bones), boneMap,
    vertices, influences, signed, clothing, duplicated, disabled]);
}
function bulkArray(c, label) {
  const stride = count(c, `${label} stride`, 65536), n = count(c, label, 1 << 26);
  if (!stride && n) throw Error(`Zero ${label} stride`);
  return Buffer.concat([i32(stride), i32(n), c.take(stride * n)]);
}
function streamed(c, { hasColors = false, inlined = false, names, weights16Bit = false, modern = false, preserveMorphs = false, hasCloth = false } = {}) {
  const parts = [], strip = c.take(2); const targetStrip = Buffer.from(strip); targetStrip[1] |= 1;
  parts.push(targetStrip, c.take(1), bulkArray(c, 'indices'));
  parts.push(c.take(8), bulkArray(c, 'positions'));
  parts.push(c.take(18), bulkArray(c, 'tangents'), bulkArray(c, 'UVs'));
  const weightStrip = c.take(2), variable = c.u32(), max = c.u32(), bones = c.u32(), vertices = c.u32(), index16 = c.u32(), weight16 = weights16Bit ? c.u32() : 0;
  if (variable || index16 || max > 8) throw Error(`Unsupported UE5 skin weights: variable=${variable} index16=${index16} max=${max}`);
  const stride = c.i32(), weightBytes = count(c, 'skin weight bytes', 1 << 28), data = c.take(weightBytes);
  if (stride !== 1 || weightBytes !== vertices * max * (weight16 ? 3 : 2)) throw Error(`UE5 skin weight buffer size mismatch: stride=${stride}, bytes=${weightBytes}, vertices=${vertices}, max=${max}, weight16=${weight16}, bones=${bones}, at=${c.at - weightBytes}`);
  let weights = data;
  if (weight16) {
    weights = Buffer.alloc(vertices * max * 2);
    for (let v = 0; v < vertices; v++) {
      const start = v * max * 3, out = v * max * 2;
      data.copy(weights, out, start, start + max);
      const values = Array.from({ length: max }, (_, i) => data.readUInt16LE(start + max + i * 2)), sum = values.reduce((a, b) => a + b, 0);
      let used = 0, largest = 0;
      for (let i = 0; i < max; i++) { const value = sum ? Math.round(values[i] * 255 / sum) : 0; weights[out + max + i] = value; used += value; if (values[i] > values[largest]) largest = i; }
      if (sum) weights[out + max + largest] += 255 - used;
    }
  }
  parts.push(weightStrip, u32(variable), u32(max), u32(bones), u32(vertices), u32(index16), i32(1), i32(weights.length), weights);
  parts.push(c.take(6), bulkArray(c, 'skin lookup'));
  if (hasColors) parts.push(c.take(10), bulkArray(c, 'vertex colors'));
  if (hasCloth) {
    // FSkeletalMeshVertexClothBuffer of a section whose cloth mapping was dropped: strip flags, vertex data, index mapping.
    if (process.env.UE5_DEBUG) console.error('cloth buffer', c.at, c.buffer.subarray(c.at, c.at + 64).toString('hex'));
    c.take(2); bulkArray(c, 'cloth vertices');
    c.take(count(c, 'cloth index mappings', 1 << 20) * 12);
  }
  const profiles = count(c, 'skin weight profiles', 1024);
  parts.push(i32(profiles));
  for (let i = 0; i < profiles; i++) {
    const name = inlined ? c.name() : c.string();
    const arrays = [];
    for (let j = 0; j < 2; j++) { const n = count(c, 'skin profile bytes', 1 << 28); arrays.push(i32(n), c.take(n)); }
    const influences = c.take(1), pairs = count(c, 'skin profile indices', 1 << 24), indices = c.take(pairs * 8);
    if (!names) throw Error('Skin profiles require a target name table');
    parts.push(names.fname(name), ...arrays, influences, i32(pairs), indices);
  }
  // The desktop source writes ray-tracing bytes and a morph-target availability flag; neither exists in 13.40.
  if (process.env.UE5_DEBUG) console.error('streamed tail', c.at, c.buffer.length, c.buffer.subarray(c.at, c.at + 64).toString('hex'));
  // 32.11 (UE5.5) still writes the ray-tracing geometry as a plain byte array, then the 43.11 morph,
  // vertex-attribute and half-edge blocks.
  if (modern && !c.modernSoftPaths) c.take(count(c, 'ray tracing bytes', 1 << 28));
  else if (modern) {
    c.take(24);
    bulkArray(c, 'ray tracing bytes');
  } else {
    const rayBytes = count(c, 'ray tracing bytes', 1 << 28);
    c.take(rayBytes);
  }
  const morph = c.u32();
  let morphBuffer;
  if (morph) {
    if (!modern) throw Error('Compressed UE5 morph render data requires conversion');
    if (preserveMorphs) morphBuffer = readMorphBuffer(c);
    else {
      for (const stride of [4, 16, 16, 4, 4]) c.take(count(c, 'morph render data') * stride);
      c.take(12);
    }
  }
  if (modern) {
    for (let entries = count(c, 'vertex attributes', 1024); entries--;) {
      if (inlined) c.name(); else c.string();
      c.take(16);
    }
    const strip = c.take(2);
    if (!(strip[1] & 1)) for (let i = 0; i < 2; i++) c.take(count(c, 'half-edge indices', 1 << 26) * 4);
  }
  return { data: Buffer.concat(parts), vertices, maxInfluences: max, weight16: !!weight16,
    profileCount: profiles, compressedMorphs: !!morph, morphBuffer };
}
function modernBulk(c, map, sourceBulk) {
  const index = c.i32(), entry = map[index];
  if (!entry || !Number.isSafeInteger(entry.offset) || !Number.isSafeInteger(entry.size) || entry.cookedIndex)
    throw Error(`Invalid UE5 bulk map index ${index}`);
  const { flags, offset, size } = entry, inline = !!(flags & 0x40);
  if (!size) return { inline, data: Buffer.alloc(0) };
  if (inline) return { inline, data: c.take(size) };
  const file = flags & 0x800 ? sourceBulk.uptnl : sourceBulk.ubulk;
  if (!(flags & 0x100) || !file || offset + size > file.length)
    throw Error(`Missing UE5 bulk data at ${offset}, length ${size}`);
  return { inline, data: file.subarray(offset, offset + size) };
}
// Parallel deformation chains: 43.00 rigs skin some limbs to a copy of the arm or leg chain (Luffy's rt_upperarm_l,
// Peter Griffin's deform_lowerarm_l, Cha Hae-In's heel_foot_l) that a control rig drives from the real joints. The
// 13.40 animation only poses the real names, so a copied chain stays in its reference pose under its anchor (arms
// frozen in an A pose). A bone named <prefix>_<joint> whose <joint> is in the same skeleton but not among its
// ancestors is weighted to <joint> instead; its undriven descendants (twist, elbow and finger helpers without a real
// counterpart) to the joint of their nearest remapped ancestor. Skinning reads each bone's own inverse bind pose,
// so the reference pose is unchanged.
function parallelBoneRemap(names, parents) {
  if (names.length !== parents.length) throw Error(`Bone remap needs one parent per bone (${names.length} names, ${parents.length} parents)`);
  const byName = new Map(names.map((name, index) => [name, index])), direct = new Map(), remap = new Map();
  const isAncestor = (ancestor, bone) => { for (let b = parents[bone]; b >= 0; b = parents[b]) if (b === ancestor) return true; return false; };
  for (const [bone, name] of names.entries()) {
    const match = /^[a-z]+_(.+)$/i.exec(name), joint = match ? byName.get(match[1]) : undefined;
    if (joint !== undefined && joint !== bone && !isAncestor(joint, bone)) direct.set(bone, joint);
  }
  const joints = new Set(direct.values());
  for (let bone = 0; bone < names.length; bone++) { // parents precede children in a reference skeleton
    const parent = parents[bone];
    if (direct.has(bone)) remap.set(bone, remap.get(direct.get(bone)) ?? direct.get(bone));
    else if (parent >= 0 && remap.has(parent) && !joints.has(bone)) remap.set(bone, remap.get(parent));
  }
  return remap;
}
function remapSectionBones(section, remap, used = new Set()) {
  const bones = section.readInt32LE(28);
  for (let i = 0; i < bones; i++) {
    const at = 32 + i * 2, target = remap.get(section.readUInt16LE(at));
    if (target !== undefined) { section.writeUInt16LE(target, at); used.add(target); }
  }
  return used;
}
// The engine only computes skinning matrices for a LOD's active bones (its required bones drive the pose): a joint
// that weighed nothing in the source (Peter Griffin's real arms) is in neither list, and its remapped vertices took
// uninitialised matrices (stretched geometry, client crashes). Adds the bones and their ancestors, kept sorted.
function withBones(list, bones, parents) {
  const set = new Set(Array.from({ length: list.length / 2 }, (_, i) => list.readUInt16LE(i * 2)));
  for (let bone of bones) for (; bone >= 0 && !set.has(bone); bone = parents[bone]) set.add(bone);
  const sorted = [...set].sort((a, b) => a - b), out = Buffer.alloc(sorted.length * 2);
  sorted.forEach((bone, i) => out.writeUInt16LE(bone, i * 2));
  return out;
}
function readMeshMaterials(c) {
  const bounds = Buffer.concat([c.take(2), reals(c, 7)]);
  const materials = Array.from({ length: count(c, 'materials', 1024) }, () => {
    const reference = c.i32(), name = c.name(), imported = c.u32();
    const importedName = imported ? c.name() : undefined;
    const uvData = c.take(24), overlay = c.modernSoftPaths ? c.i32() : 0;
    return { reference, name, imported, importedName, uvData, overlay };
  });
  return { bounds, materials };
}

function mesh(c, { names, reference, sourceBulk = {}, export: e, end, context, hasColors = false, outlines, boneAliases, morphLods, eyelashMaterial, dropCloth = false, hiddenSlots, remapParallelBones = false, elementSlots }) {
  // UE5.3-5.5 (32.11) already addresses LOD buffers through the package bulk data map, like 43.11.
  const modern = c.modernSoftPaths || c.topLevelSoftPaths, bulkMap = context?.pkg?.bulkData;
  const { bounds, materials } = readMeshMaterials(c);
  const lashes = new Map();
  for (const [index, slot] of materials.entries()) {
    const ref = eyelashMaterial?.(slot.reference);
    if (ref) lashes.set(index, ref);
  }
  // elementSlots: Map<material index, [{ element, reference, outlineReference, disabled }]> (see ./elements). A group
  // a style toggles gets a material slot of its own after the source slots (its default material is the visible or
  // the invisible alias); a group no style shows stays on its slot, in a disabled section.
  const elementTable = [], elementPlan = new Map();
  for (const [slot, groups] of elementSlots || []) {
    if (!materials[slot]) throw Error(`${e.name}: element split on missing material slot ${slot}`);
    elementPlan.set(slot, groups.map(group => {
      if (group.disabled) return { element: group.element, material: slot, disabled: true };
      const material = materials.length + elementTable.length;
      elementTable.push({ slot, material, ...group });
      return { element: group.element, material };
    }));
  }
  const outlineEntries = [...(outlines || [])].map(([slot, outline]) => ({ key: slot, slot, reference: outline.reference, width: outline.width, name: materials.length === 1 ? 'Outline' : `${materials[slot].name}_Outline` }));
  for (const group of elementTable) {
    const outline = outlines?.get(group.slot);
    if (!outline) continue;
    if (group.outlineReference === undefined) throw Error(`${e.name}: element ${group.element} of slot ${group.slot} has no outline alias`);
    outlineEntries.push({ key: group.material, slot: group.slot, reference: group.outlineReference, width: outline.width, name: `${materials[group.slot].name}_E0${group.element}_Outline` });
  }
  const sourceSlots = materials.length + elementTable.length;
  const parts = [bounds, i32(sourceSlots + outlineEntries.length + lashes.size)];
  for (const slot of materials) {
    parts.push(i32(reference(slot.reference)), names.fname(slot.name), u32(slot.imported));
    if (slot.imported) parts.push(names.fname(slot.importedName));
    parts.push(slot.uvData);
  }
  for (const group of elementTable)
    parts.push(i32(group.reference), names.fname(`${materials[group.slot].name}_E0${group.element}`), u32(0), materials[group.slot].uvData);
  const outlineSlots = new Map();
  for (const outline of outlineEntries) {
    const material = sourceSlots + outlineSlots.size;
    parts.push(i32(outline.reference), names.fname(outline.name), i32(0), Buffer.alloc(24));
    outlineSlots.set(outline.key, { material, width: outline.width });
  }
  const eyelashSlots = new Map();
  for (const [slot, ref] of lashes) {
    eyelashSlots.set(slot, sourceSlots + outlineSlots.size + eyelashSlots.size);
    parts.push(i32(ref), names.fname(materials[slot].name + '_Lashes'), i32(0), materials[slot].uvData);
  }
  const lashIndices = new Set(eyelashSlots.values());
  const boneNames = [], boneParents = [];
  parts.push(refSkeleton(c, index => {
    const source = c.name();
    if (index !== undefined) boneNames.push(source); // the name map after the bones repeats them
    return names.fname(boneAliases?.get(source) ?? source);
  }, boneParents));
  const boneRemap = remapParallelBones ? parallelBoneRemap(boneNames, boneParents) : new Map();
  const cooked = c.u32(), mobileLOD = c.u32(); if (cooked !== 1) throw Error('UE5 mesh has no cooked render data');
  parts.push(u32(cooked));
  const lods = count(c, 'LODs', 16), audit = []; parts.push(i32(lods));
  for (let l = 0; l < lods; l++) {
    const strip = c.take(2), cookedOut = c.u32(), inline = c.u32(); if (cookedOut) throw Error('Cooked-out UE5 LOD');
    const required = count(c, 'required bones', 65536);
    let requiredBones = c.take(required * 2);
    const sections = count(c, 'sections', 1024);
    const clothState = {};
    const convertedSections = Array.from({ length: sections }, () => section(c, dropCloth, clothState));
    const remapped = new Set();
    if (boneRemap.size) for (const s of convertedSections) remapSectionBones(s, boneRemap, remapped);
    const active = count(c, 'active bones', 65536);
    let activeBones = c.take(active * 2);
    if (remapped.size) { requiredBones = withBones(requiredBones, remapped, boneParents); activeBones = withBones(activeBones, remapped, boneParents); }
    const size = c.u32();
    let payload;
    if (modern) {
      if (inline && !c.modernSoftPaths) {
        // 32.11 keeps the smallest LODs inline, in the export itself.
        if (process.env.UE5_DEBUG) console.error('inline lod', l, c.at, c.buffer.subarray(c.at, c.at + 48).toString('hex'));
        payload = streamed(c, { names, hasColors, weights16Bit: true, modern: true, inlined: true, preserveMorphs: !!morphLods });
      } else {
      const { data } = modernBulk(c, bulkMap, sourceBulk);
      if (!data.length) throw Error(`Mesh LOD ${l} has no render buffers`);
      const input = new Cursor(data, c.names);
      // Bulk buffers carry no IoStore tag: they read with the layout of the export that addresses them.
      input.modernSoftPaths = c.modernSoftPaths; input.topLevelSoftPaths = c.topLevelSoftPaths;
      payload = streamed(input, { names, hasColors, weights16Bit: true, modern: true, preserveMorphs: !!morphLods, hasCloth: !!clothState.cloth });
      if (input.at !== data.length) throw Error(`UE5 LOD ${l} has ${data.length - input.at} unconverted bulk bytes`);
      }
      if (process.env.UE5_DEBUG) console.error('lod meta', l, c.at, c.buffer.subarray(c.at, c.at + 160).toString('hex'));
      if (!(inline && !c.modernSoftPaths)) { // an inline 32.11 LOD carries no streaming metadata
        c.take(5 + 16 + 8 + 8 + 28);
        for (let n = count(c, 'profile metadata', 1024); n--;) c.name();
        if (c.modernSoftPaths) c.take(24); // ray-tracing metadata (43.11; absent from 32.11)
      }
    } else if (inline) payload = streamed(c, { inlined: true, names });
    else {
      const flags = c.u32(), elements = c.i32(), bytes = c.i32(), offset = Number(c.i64()), file = flags & 0x800 ? sourceBulk.uptnl : sourceBulk.ubulk;
      if (!(flags & 0x100) || elements !== bytes || !file || offset < 0 || offset + bytes > file.length) throw Error(`Missing UE5 mesh LOD ${l} bulk (${flags.toString(16)}, ${offset}, ${bytes})`);
      const input = new Cursor(file.subarray(offset, offset + bytes), c.names);
      payload = streamed(input, { names }); if (input.at !== bytes) throw Error(`UE5 LOD ${l} has ${bytes - input.at} unconverted bulk bytes`);
      c.take(5 + 16 + 8 + 8 + 24); // metadata: indices, UV/tangent, position, color, weights/lookup
      for (let n = count(c, 'profile metadata', 1024); n--;) c.name();
    }
    const targetStrip = Buffer.from(strip); targetStrip[1] |= 1;
    const limited = limitBones(convertedSections, payload.data, 75, hasColors, eyelashSlots);
    const grouped = elementPlan.size ? splitElements(limited.sections, limited.data, elementPlan, hasColors) : { ...limited, split: [] };
    const draw = outlineSlots.size ? appendOutlines(grouped.sections, grouped.data, outlineSlots, hasColors)
      : { ...limited, sections: grouped.sections, data: grouped.data };
    const targetSections = modern ? restoreDuplicateBuffers(draw.sections, draw.data, hasColors) : draw.sections;
    // hiddenSlots: sections of these material slots stay in the buffers but are flagged bDisabled (not drawn).
    let hiddenSections = 0;
    if (hiddenSlots?.size) for (const s of targetSections) if (hiddenSlots.has(s.readUInt16LE(2))) { s.writeUInt32LE(1, s.length - 4); hiddenSections++; }
    if (morphLods) {
      if (!payload.morphBuffer) throw Error(`${e.name}: missing cooked morph data for LOD ${l}`);
      morphLods.push(remapMorphs(payload.morphBuffer, payload.vertices, limited.sourceVertices,
        outlineSlots.size ? draw.sourceVertices : undefined, targetSections, draw.vertices || payload.vertices));
    }
    parts.push(targetStrip, u32(0), u32(1), i32(requiredBones.length / 2), requiredBones, i32(targetSections.length), ...targetSections,
      i32(activeBones.length / 2), activeBones, u32(draw.data.length - payload.profileCount * 8), draw.data);
    audit.push({ lod: l, ...(hiddenSections && { hiddenSections }), ...(grouped.split.length && { elementSections: grouped.split }), ...(l === 0 && boneRemap.size && { remappedBones: boneRemap.size }), sourceBufferBytes: size, targetBufferBytes: draw.data.length, vertices: draw.vertices || payload.vertices, maxSectionBones: limited.maxBones, sectionsSplit: limited.split, sourceWeights16Bit: payload.weight16, compressedMorphs: payload.compressedMorphs,
      ...(lashIndices.size && { eyelashTriangles: targetSections.reduce((sum, section) =>
        sum + (lashIndices.has(section.readUInt16LE(2)) ? section.readUInt32LE(8) : 0), 0) }),
      ...(outlineSlots.size && { outlineSections: draw.outlines }),
      ...(outlineSlots.size === 1 && { outlineWidthCm: outlineSlots.values().next().value.width }),
      ...(outlineSlots.size > 1 && { outlineWidthsCm: [...outlineSlots.values()].map(slot => slot.width) }) });
  }
  if (eyelashSlots.size && !audit[0]?.eyelashTriangles) throw Error(e.name + ': missing eyelash cards on LOD 0');
  if (modern) {
    c.take(2);
    if (c.u32() || modernBulk(c, bulkMap, sourceBulk).data.length ||
        c.take(end - c.at - 6).some(byte => byte !== 0)) throw Error(`${e.name}: unsupported Nanite render data`);
  }
  c.take(2); const trailing = c.u32(); if (trailing !== 0 || c.at !== end) throw Error(`${e.name}: unexpected UE5 mesh trailer ${trailing}, remaining ${end - c.at}`);
  parts.push(Buffer.from([lods, 0]), u32(0));
  if (context) context.ue5MeshAudit = { mobileLOD, lods: audit };
  return Buffer.concat(parts);
}
function texture(c, options) {
  // Normalize the UE5 platform header/mip headers, then use the tested 17→13 bulk relocation code.
  if (process.env.UE5_DEBUG) console.error('texture tail', c.at, c.buffer.subarray(c.at, c.at + 160).toString('hex'));
  const parts = [c.take(8)]; // strip flags and cooked flag
  const modern = c.modernSoftPaths || c.topLevelSoftPaths, middle = !c.modernSoftPaths && c.topLevelSoftPaths;
  if (modern && c.u32() !== 1) throw Error('UE5 texture uses an external mip data provider');
  for (;;) {
    const at = c.at, format = c.name(); parts.push(c.buffer.subarray(at, c.at));
    if (format === 'None') break;
    parts.push(c.take(8));
    c.take(16); // UE5 filtered cooks reserve a placeholder derived-data handle.
    const start = c.at;
    c.take(8);
    const packed = c.u32(); c.string();
    if (packed & 0x60000000) throw Error('UE5 optional texture platform data requires conversion');
    const header = Buffer.from(c.buffer.subarray(start, c.at)); parts.push(header);
    const first = c.i32(), n = count(c, 'texture mips', 32), countAt = parts.length; parts.push(i32(first), i32(n));
    const missing = options.sourceBulk?.missing; let kept = 0, top;
    for (let i = 0; i < n; i++) {
      if (modern) {
        const map = options.context?.pkg?.bulkData, entry = map?.[c.buffer.readInt32LE(c.at)];
        if (entry && !(entry.flags & 0x40) && entry.size && missing?.has(entry.flags & 0x800 ? 'uptnl' : 'ubulk')) {
          c.take(16); continue;                                   // mip stored in a file absent from the source build
        }
        let { data } = modernBulk(c, map, options.sourceBulk || {});
        if (!data.length) throw Error('UE5 mip has no texture data');
        if (options.swapSpecularChannels) data = swapGreenBlue(format, data);
        const dimensions = c.take(12);
        // options.transformMip(format, payload, width, height) rewrites a mip's pixels (same size and format).
        if (options.transformMip) {
          const next = options.transformMip(format, data, dimensions.readInt32LE(0), dimensions.readInt32LE(4));
          if (next.length !== data.length) throw Error('Transformed mip changed size');
          data = next;
        }
        parts.push(u32(1), u32(0x48), i32(data.length), i32(data.length), Buffer.alloc(8), data, dimensions);
        kept++; top ||= dimensions;
      } else {
        const head = c.at, flags = c.u32(), elements = c.i32(), bytes = c.i32(); c.i64();
        if (options.transformMip) throw Error('Mip transforms need a modern (IoStore) texture');
        if (elements !== bytes || bytes < 0 || flags & 0x2000) throw Error('Unsupported UE5 texture bulk header');
        const inline = !(flags & (0x100 | 0x800)), payload = inline ? c.take(bytes) : null, dimensions = c.take(12);
        if (!inline && missing?.has(flags & 0x800 ? 'uptnl' : 'ubulk')) continue;
        parts.push(u32(1), c.buffer.subarray(head, head + 20));
        if (payload) parts.push(payload);
        parts.push(dimensions);
        kept++; top ||= dimensions;
      }
    }
    if (!kept) throw Error('UE5 texture has no mip left in the source build');
    if (kept !== n || (middle && first)) {
      // 32.11 cooks skip the top mips (FirstMip > 0) and may lose more with the absent optional files: write
      // the kept mips from 0 and make the platform size follow the largest kept one.
      parts[countAt] = i32(0); parts[countAt + 1] = i32(kept);
      top.copy(header, 0, 0, 8);
    }
    parts.push(c.take(4));
  }
  const normalized = Buffer.concat(parts), input = new Cursor(normalized, c.names);
  return convertTextureTail(input, options);
}
module.exports = { mesh, parallelBoneRemap, withBones, readMeshMaterials, skeleton, texture, section, streamed, refSkeleton, reals, modernBulk };

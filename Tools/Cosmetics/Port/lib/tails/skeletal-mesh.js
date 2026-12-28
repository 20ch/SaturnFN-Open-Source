'use strict';
// USkeletalMesh native data, 17.40 → 13.40. Both write: strip flags, imported bounds, the material slots, the
// reference skeleton, a cooked flag, then the render data — one FSkeletalMeshLODRenderData per LOD — and the counts
// of inlined and non-optional LODs. The LOD payload (index, position, tangent/UV, skin weight, colour, cloth and skin
// weight profile buffers: SerializeStreamedData) is the same bytes in both builds. What differs:
//   - 17.40 streams its top LODs: the payload lives in .ubulk and the LOD carries only availability info (each
//     buffer's sizes); 13.40 here keeps every LOD inline, so the payload is copied back in;
//   - a 17.40 render section has the recompute-tangent vertex colour mask channel (one byte) that 13.40 lacks;
//   - 17.40 writes one more uint32 (0 or 1) after the cooked flag.
const int32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const uint32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const uint16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const int16 = n => { const b = Buffer.alloc(2); b.writeInt16LE(n); return b; };
const BULK_IN_SEPARATE_FILE = 0x100, BULK_OPTIONAL = 0x800, CLASS_ADJACENCY_STRIPPED = 1, CLOTH_MAPPING_SIZE = 0x5c;

function count(cursor, limit, label) {
  const n = cursor.i32();
  if (n < 0 || n > limit) throw Error(`Invalid skeletal mesh ${label} count ${n}`);
  return n;
}

/** FSkelMeshRenderSection, read in the 17.40 layout and written in the 13.40 one. */
function convertSection(cursor) {
  const strip = cursor.take(2), materialIndex = cursor.u16(), baseIndex = cursor.u32(), numTriangles = cursor.u32();
  const recomputeTangent = cursor.u32();
  const maskChannel = cursor.u8();
  const castShadow = cursor.u32(), baseVertexIndex = cursor.u32();
  const clothMappings = count(cursor, 1 << 22, 'cloth mapping'), clothMapping = cursor.take(clothMappings * CLOTH_MAPPING_SIZE);
  const bones = count(cursor, 1 << 16, 'bone map'), boneMap = cursor.take(bones * 2);
  const numVertices = cursor.u32(), maxInfluences = cursor.i32(), clothAsset = cursor.i16(), clothGuid = cursor.take(16), clothLod = cursor.i32();
  const duplicated = count(cursor, 1 << 24, 'duplicated vertex'), duplicatedData = cursor.take(duplicated * 4);
  const duplicatedIndices = count(cursor, 1 << 24, 'duplicated index'), duplicatedIndexData = cursor.take(duplicatedIndices * 8);
  const disabled = cursor.u32();
  if (clothMappings || clothAsset >= 0) throw Error('a render section is simulated as cloth, which this port does not convert yet');
  return { maskChannel, data: Buffer.concat([strip, uint16(materialIndex), uint32(baseIndex), uint32(numTriangles), uint32(recomputeTangent), uint32(castShadow), uint32(baseVertexIndex),
    int32(clothMappings), clothMapping, int32(bones), boneMap, uint32(numVertices), int32(maxInfluences), int16(clothAsset), clothGuid, int32(clothLod),
    int32(duplicated), duplicatedData, int32(duplicatedIndices), duplicatedIndexData, uint32(disabled)]) };
}

/** The skin weight profiles that end a LOD payload, rewritten for 13.40: a map of profile name → overrides (bone
 *  ids, weights, weights per vertex, vertex → influence map), the same bytes in both builds except the key, which
 *  17.40 streams as a string and an inline LOD (and 13.40) writes as an FName. Keys are not counted in the LOD's
 *  buffers size. `profileNames` are the names the mesh declares, `sourceName(index, number)` reads an inline 17.40
 *  FName. Returns { data, sourceKeyBytes }, or null when the payload does not end with these profiles. */
function convertSkinWeightProfiles(payload, { profileNames, sourceName, fname }) {
  const i32 = at => (at >= 0 && at + 4 <= payload.length ? payload.readInt32LE(at) : -1);
  const overridesEnd = at => {
    for (let i = 0; i < 2; i++) { const n = i32(at); if (n < 0 || at + 4 + n > payload.length) return -1; at += 4 + n; }   // bone ids, weights
    const pairs = i32(at + 1);                                                                                         // after weights per vertex
    return pairs < 0 || at + 5 + pairs * 8 > payload.length ? -1 : at + 5 + pairs * 8;
  };
  const streamedKey = at => { const n = i32(at); return n > 1 && n <= 1024 && payload[at + 3 + n] === 0 ? { name: payload.toString('latin1', at + 4, at + 3 + n), end: at + 4 + n } : null; };
  const inlineKey = at => { const name = sourceName(i32(at), i32(at + 4)); return name ? { name, end: at + 8 } : null; };
  const parse = (start, key) => {
    const count = i32(start);
    if (count < 1 || count > profileNames.length) return null;
    const parts = [int32(count)]; let at = start + 4, keyBytes = 0;
    for (let i = 0; i < count; i++) {
      const k = key(at), end = k && profileNames.includes(k.name) ? overridesEnd(k.end) : -1;
      if (end < 0) return null;
      parts.push(fname(k.name), payload.subarray(k.end, end)); keyBytes += k.end - at; at = end;
    }
    return at === payload.length ? { data: Buffer.concat([payload.subarray(0, start), ...parts]), sourceKeyBytes: keyBytes } : null;
  };
  for (const name of profileNames) {
    const marker = Buffer.concat([int32(name.length + 1), Buffer.from(name + '\0', 'latin1')]), at = payload.lastIndexOf(marker);
    const found = at >= 4 && parse(at - 4, streamedKey);
    if (found) return found;
  }
  // An inline LOD: the map count, then an FName naming one of the profiles.
  for (let start = payload.length - 21; start >= 0; start--) {
    const count = payload[start + 1] | payload[start + 2] | payload[start + 3] ? 0 : payload[start];
    if (count < 1 || count > profileNames.length || !profileNames.includes(sourceName(i32(start + 4), i32(start + 8)))) continue;
    const found = parse(start, inlineKey);
    if (found) return found;
  }
  return null;
}

/** Skips the availability info of a streamed 17.40 LOD: the sizes of each buffer whose bytes are in .ubulk.
 *  Returns the names of the skin weight profiles the LOD carries. */
function skipAvailabilityInfo(cursor, adjacencyStripped, hasCloth) {
  cursor.take(5);                                       // index buffer: element size (uint8), count
  if (!adjacencyStripped) cursor.take(5);               // adjacency index buffer
  cursor.take(16);                                      // static mesh vertex buffer: texcoords, vertices, full UVs, high tangents
  cursor.take(8);                                       // position vertex buffer: stride, vertices
  cursor.take(8);                                       // colour vertex buffer: stride, vertices
  cursor.take(24);                                      // skin weights: variable, max influences, bones, vertices, 16-bit; lookup vertices
  if (hasCloth) throw Error('a streamed LOD carries a cloth vertex buffer, which this port does not convert yet');
  return Array.from({ length: count(cursor, 1 << 10, 'skin weight profile') }, () => cursor.name());
}

/** The 13.40 tail of a SkeletalMesh from its 17.40 one; `reference` remaps object indices, `names` the FNames. */
function convertSkeletalMeshTail(cursor, { names, reference, sourceBulk = {}, export: e }) {
  const label = e?.name || 'skeletal mesh', parts = [], name = () => names.fname(cursor.name());
  parts.push(cursor.take(2), cursor.take(28));                                                  // strip flags, bounds
  const materials = count(cursor, 1024, 'material'); parts.push(int32(materials));
  for (let i = 0; i < materials; i++) {
    parts.push(int32(reference(cursor.i32())), name());                                            // material, slot name
    const imported = cursor.u32(); parts.push(uint32(imported));
    if (imported) parts.push(name());                                                           // imported slot name
    parts.push(cursor.take(24));                                                                // UV channel data
  }
  const bones = count(cursor, 1 << 16, 'bone'); parts.push(int32(bones));
  for (let i = 0; i < bones; i++) parts.push(name(), cursor.take(4));
  const poses = count(cursor, 1 << 16, 'pose'); parts.push(int32(poses), cursor.take(poses * 40));
  const mapped = count(cursor, 1 << 16, 'bone name'); parts.push(int32(mapped));
  for (let i = 0; i < mapped; i++) parts.push(name(), cursor.take(4));
  // 17.40 writes one more uint32 (0 or 1) after the cooked flag; the LODs follow either way, and 13.40 has no such field.
  const cooked = cursor.u32(), extra = cursor.u32();
  if (cooked !== 1 || extra > 1) throw Error(`${label}: skeletal mesh without cooked render data (cooked ${cooked}, then ${extra})`);
  parts.push(uint32(cooked));
  const lods = count(cursor, 16, 'LOD'); parts.push(int32(lods));
  const profileNames = new Set();
  const sourceName = (index, number) => cursor.names[index] === undefined ? null : cursor.names[index] + (number ? `_${number - 1}` : '');
  for (let l = 0; l < lods; l++) {
    const strip = cursor.take(2), cookedOut = cursor.u32(), inlined = cursor.u32();
    if (cookedOut) throw Error(`${label}: LOD ${l} is cooked out`);
    const required = count(cursor, 1 << 16, 'required bone'), requiredBones = cursor.take(required * 2);
    const sections = Array.from({ length: count(cursor, 1024, 'section') }, () => convertSection(cursor));
    const active = count(cursor, 1 << 16, 'active bone'), activeBones = cursor.take(active * 2);
    const buffersSize = cursor.u32();
    let payload;
    if (inlined) {
      // An inline LOD's profile keys (FNames) follow the counted bytes: take the extent that ends with the profiles.
      let size = buffersSize;
      for (let k = 1; k <= profileNames.size; k++) {
        const probe = cursor.buffer.subarray(cursor.at, cursor.at + buffersSize + 8 * k);
        if (probe.length === buffersSize + 8 * k && convertSkinWeightProfiles(probe, { profileNames: [...profileNames], sourceName, fname: () => Buffer.alloc(8) })?.sourceKeyBytes === 8 * k) { size = probe.length; break; }
      }
      payload = cursor.take(size);
    }
    else {
      const flags = cursor.u32(), elements = cursor.i32(), size = cursor.i32(), offset = Number(cursor.i64());
      const file = flags & BULK_OPTIONAL ? sourceBulk.uptnl : sourceBulk.ubulk;
      if (!(flags & BULK_IN_SEPARATE_FILE) || elements !== size || !file || offset + size > file.length) throw Error(`${label}: LOD ${l} payload is not in the package bulk data`);
      payload = file.subarray(offset, offset + size);
      for (const profile of skipAvailabilityInfo(cursor, (strip[1] & CLASS_ADJACENCY_STRIPPED) === CLASS_ADJACENCY_STRIPPED, false)) profileNames.add(profile);
    }
    // The profile keys are not counted in the buffers size; a LOD without overrides ends with an empty map.
    const profiles = profileNames.size && payload.length !== buffersSize
      ? convertSkinWeightProfiles(Buffer.from(payload), { profileNames: [...profileNames], sourceName, fname: text => names.fname(text) }) : null;
    if (payload.length - (profiles?.sourceKeyBytes || 0) !== buffersSize) throw Error(`${label}: LOD ${l} payload size disagrees with its buffers size (${payload.length} vs ${buffersSize})`);
    parts.push(strip, uint32(0), uint32(1), int32(required), requiredBones, int32(sections.length), ...sections.map(s => s.data),
      int32(active), activeBones, uint32(buffersSize), Buffer.from(profiles?.data || payload));
  }
  cursor.u8(); cursor.u8();                                                                     // 17.40 inlined / non-optional LOD counts
  const trailing = cursor.u32();
  if (trailing !== 0) throw Error(`${label}: unexpected skeletal mesh trailer ${trailing}`);
  // Every LOD is inline now: 13.40 cooks the inlined count, then 0, then 0.
  parts.push(Buffer.from([lods, 0]), uint32(0));
  return Buffer.concat(parts);
}

module.exports = { convertSkeletalMeshTail, convertSection, skipAvailabilityInfo, convertSkinWeightProfiles };

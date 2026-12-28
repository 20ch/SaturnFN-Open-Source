'use strict';
const { Properties, int, float } = require('../properties');
const { head, parse13 } = require('../lib/skelmesh');
const { writePayload, restoreDuplicateBuffers } = require('../lib/tails/bone-palettes');
const { load } = require('../lib/tagged');
const { basename } = require('node:path');

const strip = Buffer.from([1, 0]), inline = Buffer.from([1, 1]);
function shorts(values) {
  const b = Buffer.alloc(values.length * 2);
  values.forEach((v, i) => b.writeUInt16LE(v, i * 2));
  return b;
}

function referencePose(props) {
  const b = props.loaded.body, { h, c } = head(b, props.e.propsEnd + 4);
  if (h.cooked !== 1 || c.i32() !== 4 || h.boneCount !== h.poseCount) throw Error('Expected four cooked LODs');
  const bones = Array.from({ length: h.boneCount }, (_, i) => ({
    name: props.loaded.names[b.readInt32LE(h.skelAt + 4 + 12*i)].toLowerCase(),
    parent: b.readInt32LE(h.skelAt + 12 + 12*i),
    pose: Array.from({ length: 10 }, (_, j) => b.readFloatLE(h.posesAt + 4 + 40*i + 4*j)),
  }));
  return { h, bones };
}

function geometry(parts, bones) {
  const vertices = [], normals = [], triangles = [], skin = [], palette = [];
  for (const [joint, points, faces] of parts) {
    const bone = bones.findIndex(b => b.name === joint);
    if (bone < 0) throw Error('Missing bind joint ' + joint);
    if (!palette.includes(bone)) palette.push(bone);
    const offset = vertices.length;
    for (const v of points) {
      if (v.length !== 3 || !v.every(Number.isFinite)) throw Error('Invalid vertex');
      vertices.push(v);
      normals.push([0, 0, 0]);
      skin.push(palette.indexOf(bone));
    }
    for (const [a, b, c] of faces) {
      const origin = points[a], u = points[b].map((x, i) => x - origin[i]), v = points[c].map((x, i) => x - origin[i]);
      const cross = [u[1]*v[2] - u[2]*v[1], u[2]*v[0] - u[0]*v[2], u[0]*v[1] - u[1]*v[0]];
      for (const index of [a, b, c]) for (let k = 0; k < 3; k++) normals[offset + index][k] += cross[k];
      triangles.push(offset + a, offset + c, offset + b);
    }
  }
  if (!vertices.length || vertices.length > 65535 || palette.length > 75) throw Error('Mesh exceeds Mac section limits');
  return { vertices, triangles, normals, skin, palette };
}

function renderLod(parts, bones) {
  const { vertices, normals, triangles, skin, palette } = geometry(parts, bones);
  const n = vertices.length, positions = Buffer.alloc(12*n), weights = Buffer.alloc(8*n);
  const tangents = Buffer.alloc(8*n), uvs = Buffer.alloc(8*n);
  vertices.forEach(([x, y, z], i) => {
    [x, y, z].forEach((v, k) => positions.writeFloatLE(v, 12*i + 4*k));
    const length = Math.hypot(...normals[i]);
    if (!length) throw Error('Undefined surface normal at ' + i);
    const normal = normals[i].map(v => v / length);
    const tangent = Math.abs(normal[1]) < .99 ? [normal[2], 0, -normal[0]] : [0, normal[2], -normal[1]];
    const scale = Math.hypot(...tangent);
    [...tangent.map(v => v / scale), 0, ...normal, 1].forEach((v, k) => tangents.writeInt8(Math.round(v*127), 8*i + k));
    // Project the weave continuously across adjacent pieces. Diffuse and masks wrap.
    uvs.writeFloatLE((x + .32*y) / 27, 8*i);
    uvs.writeFloatLE((z + .51*y) / 27, 8*i + 4);
    weights[8*i] = skin[i];
    weights[8*i + 4] = 255;
  });
  const bulk = (stride, data) => ({ stride, data });
  const data = writePayload({
    indexHeader: Buffer.from([1, 1, 2]), indices: bulk(2, shorts(triangles)),
    positionHeader: Buffer.concat([int(12), int(n)]), positions: bulk(12, positions),
    vertexHeader: Buffer.concat([strip, int(1), int(n), int(1), int(0)]),
    tangents: bulk(8, tangents), uvs: bulk(8, uvs),
    weightStrip: strip, weightHeader: [0, 4, 4*n, n, 0], weights: bulk(1, weights),
    lookupHeader: Buffer.concat([strip, int(0)]), lookup: bulk(4, Buffer.alloc(0)), profiles: [],
  });
  const section = Buffer.concat([
    strip, shorts([0]), int(0), int(triangles.length / 3), int(0), int(1), int(0), int(0),
    int(palette.length), shorts(palette), int(n), int(1), shorts([65535]), Buffer.alloc(16), int(-1),
    int(0), int(0), int(0),
  ]);
  const active = new Set();
  for (const bone of palette) for (let i = bone; i >= 0; i = bones[i].parent) active.add(i);
  const list = Buffer.concat([int(active.size), shorts([...active].sort((a, b) => a - b))]);
  return Buffer.concat([inline, int(0), int(1), list, int(1), ...restoreDuplicateBuffers([section], data, false),
    list, int(data.length), data]);
}

function writeMesh(pkg, lods, material, destination) {
  const props = new Properties(pkg), { h, bones } = referencePose(props), b = props.loaded.body;
  const ref = pkg.assetImport(material, basename(material), 'MaterialInstanceConstant');
  pkg.addDependency(0, 1, ref);
  const slots = Buffer.from(h.materials);
  for (let i = 4; i < slots.length; i += 40) slots.writeInt32LE(ref, i);
  const min = [Infinity, Infinity, Infinity], max = min.map(x => -x);
  for (const parts of lods) for (const [, points] of parts) for (const v of points)
    v.forEach((n, k) => { min[k] = Math.min(min[k], n); max[k] = Math.max(max[k], n); });
  const center = min.map((x, i) => (max[i]+x)/2), extent = min.map((x, i) => (max[i]-x)/2 + 3);
  props.remove('bHasVertexColors').remove('SamplingInfo');
  props.tail = Buffer.concat([int(0), h.strip, ...[...center, ...extent, Math.hypot(...extent)].map(float), slots,
    b.subarray(h.skelAt, h.skelEnd), int(1), int(lods.length), ...lods.map(parts => renderLod(parts, bones)),
    Buffer.from([lods.length, 0]), int(0)]);
  const { ua, ue } = props.finish().write(destination);
  const parsed = load(ua, ue), e = parsed.exports[0], result = parse13(parsed.body, e.propsEnd + 4);
  if (result.tailAt !== e.offset + e.size - 6 || result.lodCount !== 4 ||
      !parsed.body.subarray(result.skelAt, result.skelEnd).equals(b.subarray(h.skelAt, h.skelEnd)))
    throw Error('Unexpected rig or mesh trailer');
  return result.lods.map(({ secs: [s] }) => ({ vertices: s.numVertices, triangles: s.numTriangles, bones: s.boneMap.length }));
}
module.exports = { referencePose, renderLod, writeMesh };

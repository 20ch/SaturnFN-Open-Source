'use strict';
// SerializeStreamedData of FSkeletalMeshLODRenderData (4.26): parse and report each buffer.
const { C } = require('./lod');
function bulk(c, label, log) { const es = c.i32(), n = c.i32(); log(`${label}: elem ${es} x ${n} = ${es * n}`); const data = c.take(es * n); return { es, n, data }; }
function streamed(b, p, { hasColors = false } = {}) {
  const c = C(b, p), out = [], log = s => out.push(`  @${c.p} ${s}`), r = { start: p };
  r.strip = [c.u8(), c.u8()]; log(`strip ${r.strip}`);
  r.indexSize = c.u8(); r.indices = bulk(c, `indices (type ${r.indexSize})`, log);
  r.posStride = c.u32(); r.posCount = c.u32(); log(`positions stride ${r.posStride} count ${r.posCount}`); r.positions = bulk(c, 'positions', log);
  r.smStrip = [c.u8(), c.u8()]; r.numTex = c.u32(); r.smVerts = c.u32(); r.fullUV = c.u32(); r.highTangent = c.u32();
  log(`static vb strip ${r.smStrip} tex ${r.numTex} verts ${r.smVerts} fullUV ${r.fullUV} highTangent ${r.highTangent}`);
  r.tangents = bulk(c, 'tangents', log); r.texcoords = bulk(c, 'texcoords', log);
  r.swStrip = [c.u8(), c.u8()]; log(`skin weight strip ${r.swStrip} next ${b.subarray(c.p, c.p + 40).toString('hex')}`);
  r.swAt = c.p;
  return { r, c, out };
}
module.exports = { streamed, bulk };
function tail(b, p) {
  const { C } = require('./lod'); const c = C(b, p), out = [], log = s => out.push(`  @${c.p} ${s}`);
  const r = {};
  r.variable = c.u32(); r.maxInf = c.u32(); r.numWeights = c.u32(); r.numVerts = c.u32(); r.use16 = c.u32();
  log(`skin data variable ${r.variable} maxInf ${r.maxInf} weights ${r.numWeights} verts ${r.numVerts} use16 ${r.use16}`);
  r.weights = bulk(c, 'weights', log);
  log(`lookup next ${b.subarray(c.p, c.p + 24).toString('hex')}`);
  r.lookStrip = [c.u8(), c.u8()]; r.lookVerts = c.u32(); r.lookup = bulk(c, `lookup (strip ${r.lookStrip}, verts ${r.lookVerts})`, log);
  log(`after lookup: ${b.subarray(c.p, c.p + 48).toString('hex')}`);
  r.end = c.p; return { r, out };
}
module.exports.tail = tail;

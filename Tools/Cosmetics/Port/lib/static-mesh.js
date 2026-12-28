'use strict';
// Rewrites the native data of a cooked 17.40 UStaticMesh (after its tagged
// properties and GUID flag) in the 13.40 layout. Both builds share the render
// data format except for what the Windows 17.40 cook adds:
//
// - an int32 after the sockets (0 for the meshes ported so far);
// - a fourth bool per section;
// - ray tracing geometry in every LOD (13.40 Mac strips it: class flag 8);
// - distance field volumes, dropped here (a Niagara mesh never uses them).
//
// Layout measured on SM_Cratebot_ReviveBeam (13.40) and SM_Pickaxe_HistorianMale_Ice (17.40), see NIAGARA.md.

const { Cursor } = require('./unversioned');
const { modernBulk, reals } = require('./tails/ue5');

const RAY_TRACING_STRIPPED = 8, REVERSED_INDICES_STRIPPED = 4, ADJACENCY_STRIPPED = 1, EDITOR_DATA_STRIPPED = 1;
const SCREEN_SIZES = 8;

class Output {
  constructor() { this.parts = []; }
  bytes(buffer) { this.parts.push(Buffer.from(buffer)); }
  u8(...values) { this.bytes(values); }
  i32(value) { const b = Buffer.alloc(4); b.writeInt32LE(value); this.bytes(b); }
  get buffer() { return Buffer.concat(this.parts); }
}

/** Copies the next `size` bytes unchanged. */
const copy = (cursor, out, size) => out.bytes(cursor.take(size));
/** TResourceArray bulk serialization: element size, count, data. */
function copyBulk(cursor, out) {
  const elementSize = cursor.i32(), count = cursor.i32();
  out.i32(elementSize); out.i32(count); copy(cursor, out, elementSize * count);
}
const skipBulk = cursor => { const elementSize = cursor.i32(), count = cursor.i32(); cursor.take(elementSize * count); };
/** FRawStaticIndexBuffer: b32Bit, index bytes, bShouldExpandTo32Bit. */
function copyIndexBuffer(cursor, out) { out.i32(cursor.i32()); copyBulk(cursor, out); out.i32(cursor.i32()); }
/** FWeightedRandomSampler: Prob, Alias, TotalWeight. */
function copySampler(cursor, out) {
  for (let array = 0; array < 2; array++) { const count = cursor.i32(); out.i32(count); copy(cursor, out, count * 4); }
  copy(cursor, out, 4);
}
function expect(value, wanted, what) {
  if (value !== wanted) throw Error(`17.40 static mesh: ${what} is ${value}, only ${wanted} is supported`);
  return value;
}

function copyLodBuffers(cursor, out, sections, modern = false) {
  const [global, classFlags] = [cursor.u8(), cursor.u8()];
  out.u8(global, classFlags | RAY_TRACING_STRIPPED | (modern ? ADJACENCY_STRIPPED : 0));
  copy(cursor, out, 8); copyBulk(cursor, out);              // positions: stride, vertex count, data
  copy(cursor, out, 2 + 16); copyBulk(cursor, out); copyBulk(cursor, out); // tangents and texture coordinates
  copy(cursor, out, 2 + 4);                                  // colors: strip flags, stride
  const colors = cursor.i32();
  out.i32(colors);
  if (colors > 0) copyBulk(cursor, out);
  copyIndexBuffer(cursor, out);
  if (!(classFlags & REVERSED_INDICES_STRIPPED)) copyIndexBuffer(cursor, out);
  copyIndexBuffer(cursor, out);                              // depth only
  if (!(classFlags & REVERSED_INDICES_STRIPPED)) copyIndexBuffer(cursor, out);
  if (!(global & EDITOR_DATA_STRIPPED)) copyIndexBuffer(cursor, out); // wireframe
  if (!modern && !(classFlags & ADJACENCY_STRIPPED)) copyIndexBuffer(cursor, out);
  if (!(classFlags & RAY_TRACING_STRIPPED)) {
    if (modern) cursor.take(6 * 4);                          // ray tracing raw data header
    skipBulk(cursor);
  }
  for (let i = 0; i <= sections; i++) copySampler(cursor, out); // one per section, then the whole mesh
}

function copyLod(cursor, out) {
  const [lodGlobal, lodClass] = [cursor.u8(), cursor.u8()];
  out.u8(lodGlobal, lodClass | RAY_TRACING_STRIPPED);
  const sections = cursor.i32();
  out.i32(sections);
  for (let i = 0; i < sections; i++) {
    copy(cursor, out, 8 * 4);                                // material, first index, triangles, vertex range and three flags
    cursor.i32();                                           // fourth flag, 17.40 only
  }
  copy(cursor, out, 4);                                      // MaxDeviation
  out.i32(expect(cursor.i32(), 0, 'bIsLODCookedOut'));
  out.i32(expect(cursor.i32(), 1, 'bInlined'));
  copyLodBuffers(cursor, out, sections);
  copy(cursor, out, 3 * 4);                                  // serialized, depth-only and reversed buffer sizes
}

/** FDistanceFieldVolumeData: compressed volume, size, local box, min/max, three flags. */
function skipDistanceField(cursor) {
  cursor.take(cursor.i32());
  cursor.take(12 + 25 + 8 + 12);
}

/**
 * @param {import('./unversioned').Cursor} cursor at the native data, after the GUID flag
 * @param {number} end end of the export data
 * @param {{ reference: (index: number) => number, name: (name: string) => Buffer }} remap
 */
function copyHeader(cursor, out, reference, cooked) {
  copy(cursor, out, 2);                                      // strip flags
  out.i32(cooked(cursor.i32(), 1, 'bCooked'));
  out.i32(reference(cursor.i32()));                          // BodySetup
  out.i32(reference(cursor.i32()));                          // NavCollision
  copy(cursor, out, 16);                                     // LightingGuid
  const sockets = cursor.i32();
  out.i32(sockets);
  for (let i = 0; i < sockets; i++) out.i32(reference(cursor.i32()));
}

function copyMaterials(cursor, out, { reference, name }, modern = false) {
  const materials = cursor.i32();
  out.i32(materials);
  for (let i = 0; i < materials; i++) {
    out.i32(reference(cursor.i32()));                        // MaterialInterface
    out.bytes(name(cursor.name()));                          // MaterialSlotName
    copy(cursor, out, 2 * 4 + 4 * 4);                        // UV channel data: flags, densities
    if (modern) expect43(cursor.i32(), 0, 'overlay material reference');
  }
}

function convertStaticMeshTail(cursor, end, remap) {
  const out = new Output();
  copyHeader(cursor, out, remap.reference, expect);
  expect(cursor.i32(), 0, 'the int32 after the sockets');

  const lods = cursor.i32();
  out.i32(lods);
  for (let lod = 0; lod < lods; lod++) copyLod(cursor, out);

  copy(cursor, out, 1);                                      // NumInlinedLODs
  copy(cursor, out, 2);                                      // distance field strip flags
  for (let lod = 0; lod < lods; lod++) {
    if (cursor.i32()) skipDistanceField(cursor);
    out.i32(0);
  }
  copy(cursor, out, 28 + 4);                                 // Bounds, bLODsShareStaticLighting
  copy(cursor, out, SCREEN_SIZES * 8);                       // FPerPlatformFloat ScreenSize[8]
  out.i32(expect(cursor.i32(), 0, 'bHasSpeedTreeWind'));
  copy(cursor, out, 4);

  copyMaterials(cursor, out, remap);
  if (cursor.at !== end) throw Error('17.40 static mesh has ' + (end - cursor.at) + ' unread native bytes');
  return out.buffer;
}

function expect43(value, wanted, label) {
  if (value !== wanted) throw Error(`43.11 static mesh: ${label} is ${value}, expected ${wanted}`);
  return value;
}

function flag43(cursor, label) {
  const value = cursor.i32();
  if (value !== 0 && value !== 1) throw Error(`43.11 static mesh: invalid ${label} flag ${value}`);
  return value;
}

function readLod43(cursor, out, bulk) {
  const [global, classFlags] = [cursor.u8(), cursor.u8()];
  expect43(global & 2, 0, 'stripped render data');
  out.u8(global, classFlags | ADJACENCY_STRIPPED | RAY_TRACING_STRIPPED);
  const sections = cursor.i32();
  if (sections < 1 || sections > 1024) throw Error(`43.11 static mesh: invalid section count ${sections}`);
  out.i32(sections);
  for (let i = 0; i < sections; i++) {
    copy(cursor, out, 8 * 4);
    cursor.take(2 * 4);                                     // ray tracing visibility and distance field lighting
  }
  cursor.take(7 * 8);                                       // LWC source bounds, additional to the shared render bounds
  copy(cursor, out, 4);                                     // MaxDeviation
  out.i32(expect43(cursor.i32(), 0, 'bIsLODCookedOut'));
  const inline = flag43(cursor, 'bInlined');
  flag43(cursor, 'bHasRayTracingGeometry');
  out.i32(1);
  if (inline) {
    copyLodBuffers(cursor, out, sections, true);
  } else {
    const data = bulk(cursor);
    const buffers = new Cursor(data, cursor.names);
    copyLodBuffers(buffers, out, sections, true);
    expect43(data.length - buffers.at, 0, 'unread streamed buffer bytes');
    cursor.take(8 + 16 + 8 + 8 + 5 * 8 + 24);              // streamed render buffer metadata
  }
  copy(cursor, out, 3 * 4);
  return inline;
}

function skipModernRenderRepresentations(cursor, lods, bulk) {
  const naniteFlags = cursor.u8();
  cursor.u8();                                              // Nanite class strip flags
  if (!(naniteFlags & 2)) {
    expect43(cursor.u32(), 0, 'Nanite resource flags');
    expect43(bulk(cursor).length, 0, 'Nanite streamed data size');
    for (let table = 0; table < 9; table++) expect43(cursor.i32(), 0, 'Nanite table size');
    cursor.take(7 * 4 + 7 * 4 + 8);                         // bounds, root/precision/input counts and voxel material mask
  }
  if (flag43(cursor, 'ray tracing proxy presence')) {
    const global = cursor.u8();
    cursor.u8();                                            // ray tracing proxy class strip flags
    expect43(cursor.i32(), 1, 'ray tracing proxy uses render LODs');
    if (!(global & 2)) {
      expect43(cursor.i32(), lods, 'ray tracing proxy LOD count');
      for (let lod = 0; lod < lods; lod++) {
        expect43(cursor.i32(), 0, 'ray tracing proxy owns vertex buffers');
        const ownsRay = flag43(cursor, 'ray tracing geometry ownership');
        expect43(cursor.i32(), 0, 'inline ray tracing proxy');
        bulk(cursor);
        if (ownsRay) cursor.take(8 + 6 * 4);                // offline BVH range and raw data header
      }
    }
  }
  const [cardGlobal, cardClass] = [cursor.u8(), cursor.u8()];
  if (!(cardGlobal & 2) && !(cardClass & 2)) {
    for (let lod = 0; lod < lods; lod++) {
      if (!flag43(cursor, 'Lumen card presence')) continue;
      cursor.take(6 * 8 + 1 + 4);                          // LWC box and two-sided flag
      cursor.take(cursor.i32() * (5 * 3 * 4 + 1));        // card orientation, origin, extent and axis
    }
  }
  const [distanceGlobal, distanceClass] = [cursor.u8(), cursor.u8()];
  if (!(distanceGlobal & 2) && !(distanceClass & 1)) {
    for (let lod = 0; lod < lods; lod++) {
      if (!flag43(cursor, 'distance field presence')) continue;
      cursor.take(7 * 4 + 1 + 3 * 56);                     // local box, two-sided flag and three sparse mips
      cursor.take(cursor.i32());                           // lowest-resolution mip bytes
      bulk(cursor);
    }
  }
}

/** Converts the UE5 render LODs of a render-only Niagara mesh into inline 13.40 LODs. */
function convertStaticMesh43Tail(cursor, { end, reference, names, context, sourceBulk }) {
  const out = new Output();
  copyHeader(cursor, out, reference, expect43);
  expect43(cursor.i32(), 0, 'mobile minimum LOD');
  const lods = cursor.i32();
  if (lods < 1 || lods > SCREEN_SIZES) throw Error(`43.11 static mesh: invalid LOD count ${lods}`);
  const bulk = c => modernBulk(c, context.pkg.bulkData, sourceBulk).data;
  out.i32(lods);
  let inlined = 0;
  for (let lod = 0; lod < lods; lod++) inlined += readLod43(cursor, out, bulk);
  expect43(cursor.u8(), inlined, 'inline LOD count');
  out.u8(lods);

  skipModernRenderRepresentations(cursor, lods, bulk);
  out.u8(1, 0);                                            // distance field strip flags
  for (let lod = 0; lod < lods; lod++) out.i32(0);
  out.bytes(reals(cursor, 7));                              // render bounds
  out.i32(cursor.u8() & 1);                                  // bLODsShareStaticLighting
  for (let lod = 0; lod < SCREEN_SIZES; lod++) {
    const cooked = flag43(cursor, 'cooked screen size');
    out.i32(1);
    copy(cursor, out, 4);
    if (!cooked) expect43(cursor.i32(), 0, 'screen size platform overrides');
  }
  cursor.take(2);                                           // UE5 render data strip flags
  out.i32(expect43(cursor.i32(), 0, 'bHasSpeedTreeWind'));
  out.i32(0);                                               // legacy cook trailer before materials
  copyMaterials(cursor, out, { reference, name: name => names.fname(name) }, true);
  expect43(end - cursor.at, 0, 'unread native bytes');
  return out.buffer;
}

module.exports = { convertStaticMeshTail, convertStaticMesh43Tail };

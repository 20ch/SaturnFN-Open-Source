'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { flatPixels } = require('../outfit43');
const { decodeDxt1 } = require('../lib/dxt');

test('flat anime colours become one sRGB DXT1 colour', () => {
  // One Piece hair (Ms. All Sunday): Color_Lit is a near-black linear vector.
  const size = 8, pixels = flatPixels({ r: 0.021835, g: 0.024067, b: 0.031, a: 1 }, size);
  assert.equal(pixels.length, size * size / 2);
  const rgba = decodeDxt1(pixels, size, size);
  const first = [...rgba.subarray(0, 4)];
  for (let i = 0; i < size * size; i++) assert.deepEqual([...rgba.subarray(i * 4, i * 4 + 4)], first);
  // sRGB of the linear values is about (41, 43, 49); DXT1 keeps 5-6-5 bits.
  for (const [channel, expected] of [[0, 41], [1, 43], [2, 49]]) assert.ok(Math.abs(first[channel] - expected) <= 5, `channel ${channel}: ${first[channel]}`);
});

test('flat colours clamp out-of-range vectors', () => {
  const rgba = decodeDxt1(flatPixels({ r: 4, g: -1, b: 1, a: 1 }, 4), 4, 4);
  assert.deepEqual([...rgba.subarray(0, 3)], [255, 0, 255]);
});

const { parallelBoneRemap } = require('../lib/tails/ue5');
const { elementOf, triangleElement } = require('../lib/tails/elements');
const { superLevelColours, superLevelMip, recolour } = require('../lib/superlevel');
const { encodeDxt1 } = require('../lib/dxt');

test('parallel limb chains are weighted to the real joints', () => {
  // Luffy: rt_upperarm_l copies upperarm_l under clavicle_l; its twist helper has no real counterpart.
  const names = ['root', 'clavicle_l', 'upperarm_l', 'lowerarm_l', 'rt_upperarm_l', 'rt_upperarm_twist_l', 'rt_lowerarm_l', 'base_katana_l', 'dyn_katana_l'];
  const parents = [-1, 0, 1, 2, 1, 4, 4, 0, 7];
  const remap = parallelBoneRemap(names, parents);
  assert.deepEqual([...remap].sort((a, b) => a[0] - b[0]), [[4, 2], [5, 2], [6, 3]]);
  // Every target is a bone of the same skeleton.
  for (const target of remap.values()) assert.ok(target >= 0 && target < names.length);
});

test('a joint copy under its own joint is no parallel chain', () => {
  // deform_upperarm_l parented to upperarm_l already follows it.
  assert.equal(parallelBoneRemap(['root', 'upperarm_l', 'deform_upperarm_l'], [-1, 0, 1]).size, 0);
});

test('the bone remap refuses names that are not one per bone', () => {
  // A reference skeleton's name map repeats the bone names: reading them as bones once remapped onto missing
  // indices and crashed the client (Luffy, Cha Hae-In).
  assert.throws(() => parallelBoneRemap(['root', 'a_root', 'root', 'a_root'], [-1, 0]), /one parent per bone/);
});

test('vertex colour red selects the hide element', () => {
  const colors = { data: Buffer.from([0, 0, 25, 255, 0, 0, 51, 255, 0, 0, 255, 255]) };
  assert.deepEqual([0, 1, 2].map(v => elementOf(colors, v)), [1, 2, 10]);
  assert.equal(triangleElement([2, 2, 1]), 2);
  assert.equal(triangleElement([1, 2, 2]), 2);
  assert.equal(triangleElement([0, 1, 2]), -1);
});

test('SuperLevel tiers read their tints from the instance chain', () => {
  const row = (name, r, g, b) => ({ ParameterInfo: { Name: name }, ParameterValue: { r, g, b, a: 1 } });
  assert.equal(superLevelColours([row('BaseTint', 1, 0, 0)]), null);
  const colours = superLevelColours([row('BaseTint', 0.1, 0.21, 0.224), row('EmissiveTint1_Primary', 0, 0.358, 0.365)]);
  assert.deepEqual(colours.web.map(v => +v.toFixed(3)), [0, 0.981, 1]);
  assert.ok(colours.panel.every((v, i) => v < colours.base[i]));
});

test('the SuperLevel bake recolours each mask region and keeps the mip size', () => {
  const colours = { base: [0.5, 0, 0], panel: [0, 0, 0.5], accent: [0, 0.5, 0], web: [1, 1, 1] };
  const diffuse = Buffer.alloc(4 * 4 * 4, 128), mask = Buffer.alloc(4 * 4 * 4, 0);
  for (let i = 0; i < 16; i++) { diffuse[i * 4 + 3] = mask[i * 4 + 3] = 255; }
  mask[1 * 4 + 1] = 255; mask[2 * 4 + 2] = 255; mask[3 * 4] = 255; // web, panel, accent pixels
  const out = recolour(diffuse, mask, 4, 4, colours);
  const pixel = i => [...out.subarray(i * 4, i * 4 + 3)];
  assert.deepEqual(pixel(1), [255, 255, 255]);
  assert.ok(pixel(0)[0] > 150 && pixel(0)[1] === 0 && pixel(0)[2] === 0);
  assert.ok(pixel(2)[2] > 150 && pixel(2)[0] === 0);
  assert.ok(pixel(3)[1] > 150 && pixel(3)[0] === 0);
  const mip = superLevelMip({ rgba: mask, width: 4, height: 4 }, colours);
  const source = encodeDxt1(diffuse, 4, 4);
  assert.equal(mip('PF_DXT1', source, 4, 4).length, source.length);
  assert.equal(mip('PF_DXT1', source.subarray(0, 8), 2, 2).length, 8); // tail mips are one padded block
  assert.throws(() => mip('PF_DXT5', source, 4, 4), /not DXT1/);
});

test('remapped joints join the LOD bone lists with their ancestors', () => {
  const { withBones } = require('../lib/tails/ue5');
  const list = bones => { const b = Buffer.alloc(bones.length * 2); bones.forEach((v, i) => b.writeUInt16LE(v, i * 2)); return b; };
  const read = b => Array.from({ length: b.length / 2 }, (_, i) => b.readUInt16LE(i * 2));
  // root 0, pelvis 1, spine 2, clavicle 3, upperarm 4, lowerarm 5, deform chain 6..7 under spine
  const parents = [-1, 0, 1, 2, 3, 4, 2, 6];
  assert.deepEqual(read(withBones(list([0, 1, 2, 6, 7]), new Set([5]), parents)), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(read(withBones(list([0, 1, 2]), new Set(), parents)), [0, 1, 2]);
});

test('a switched-on skin effect paints its veins and halo over the diffuse in its emissive colour', () => {
  const { glow, glowColour, glowMip } = require('../lib/superlevel');
  const colour = glowColour([{ ParameterInfo: { Name: 'Emissive Color' }, ParameterValue: { r: 0.991, g: 0.976, b: 0.155, a: 1 } }]);
  assert.deepEqual(colour.map(v => +v.toFixed(3)), [1, 0.985, 0.156]);
  assert.equal(glowColour([]), null);
  const diffuse = Buffer.from([10, 20, 30, 255, 10, 20, 30, 255, 10, 20, 30, 255]);
  const mask = Buffer.from([255, 128, 0, 255, 0, 255, 0, 255, 0, 0, 0, 255]);
  const out = glow(diffuse, mask, 3, 1, [1, 1, 0]);
  assert.deepEqual([...out.subarray(0, 3)], [255, 255, 0]);                // vein: the glow colour
  assert.deepEqual([...out.subarray(4, 7)], [157, 161, 12]);               // halo: 60 % of it
  assert.deepEqual([...out.subarray(8, 11)], [10, 20, 30]);                // untouched
  assert.throws(() => glowMip({ rgba: Buffer.alloc(64), width: 4, height: 4 }, [1, 1, 0])('PF_DXT5', Buffer.alloc(16), 4, 4), /not DXT1/);
  assert.equal(glowMip({ rgba: Buffer.alloc(64, 255), width: 4, height: 4 }, [1, 1, 0])('PF_DXT1', Buffer.alloc(8), 4, 4).length, 8);
});

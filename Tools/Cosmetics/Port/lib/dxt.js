'use strict';
// DXT1 (BC1) for opaque UI art: each 4x4 block keeps two RGB565 end colors and
// a 2-bit index per pixel into four colors interpolated between them.

const to565 = ([r, g, b]) => (Math.round(r * 31 / 255) << 11) | (Math.round(g * 63 / 255) << 5) | Math.round(b * 31 / 255);
const from565 = v => [((v >> 11) & 31) * 255 / 31, ((v >> 5) & 63) * 255 / 63, (v & 31) * 255 / 31];

/** The four colors of a block whose first end color is the larger (opaque mode). */
function palette(c0, c1) {
  const a = from565(c0), b = from565(c1);
  return [a, b, a.map((v, i) => (2 * v + b[i]) / 3), a.map((v, i) => (v + 2 * b[i]) / 3)];
}

const distance = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;

/** End colors along the main axis of the block's colors, from the extreme projections. */
function endColors(pixels) {
  const mean = [0, 1, 2].map(i => pixels.reduce((sum, p) => sum + p[i], 0) / pixels.length);
  const covariance = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of pixels) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) covariance[i][j] += (p[i] - mean[i]) * (p[j] - mean[j]);
  let axis = [1, 1, 1];
  for (let step = 0; step < 8; step++) {
    const next = [0, 1, 2].map(i => covariance[i][0] * axis[0] + covariance[i][1] * axis[1] + covariance[i][2] * axis[2]);
    const length = Math.hypot(...next);
    if (length < 1e-6) break;
    axis = next.map(v => v / length);
  }
  const project = p => (p[0] - mean[0]) * axis[0] + (p[1] - mean[1]) * axis[1] + (p[2] - mean[2]) * axis[2];
  let low = pixels[0], high = pixels[0];
  for (const p of pixels) { if (project(p) < project(low)) low = p; if (project(p) > project(high)) high = p; }
  return [high, low];
}

function encodeBlock(pixels) {
  let [c0, c1] = endColors(pixels).map(to565);
  if (c0 < c1) [c0, c1] = [c1, c0];
  const block = Buffer.alloc(8);
  block.writeUInt16LE(c0, 0); block.writeUInt16LE(c1, 2);
  // Equal end colors would select the three-color mode; every index 0 is that color.
  if (c0 === c1) return block;
  const colors = palette(c0, c1);
  let indices = 0;
  pixels.forEach((p, i) => {
    let best = 0;
    for (let k = 1; k < 4; k++) if (distance(p, colors[k]) < distance(p, colors[best])) best = k;
    indices |= best << (2 * i);
  });
  block.writeUInt32LE(indices >>> 0, 4);
  return block;
}

/** Encodes RGBA pixels (alpha ignored) whose width and height are multiples of 4. */
function encodeDxt1(rgba, width, height) {
  if (width % 4 || height % 4) throw Error('DXT1 needs dimensions that are multiples of 4');
  const blocks = [];
  for (let by = 0; by < height; by += 4) for (let bx = 0; bx < width; bx += 4) {
    const pixels = [];
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const at = ((by + y) * width + bx + x) * 4; pixels.push([rgba[at], rgba[at + 1], rgba[at + 2]]); }
    blocks.push(encodeBlock(pixels));
  }
  return Buffer.concat(blocks);
}

/** Opaque-mode decoder, used to check the encoder's output against the source image. */
function decodeDxt1(data, width, height) {
  const rgba = Buffer.alloc(width * height * 4, 255);
  let at = 0;
  for (let by = 0; by < height; by += 4) for (let bx = 0; bx < width; bx += 4, at += 8) {
    const c0 = data.readUInt16LE(at), c1 = data.readUInt16LE(at + 2), indices = data.readUInt32LE(at + 4);
    const colors = c0 > c1 ? palette(c0, c1) : [from565(c0), from565(c1), from565(c0).map((v, i) => (v + from565(c1)[i]) / 2), [0, 0, 0]];
    for (let i = 0; i < 16; i++) {
      const color = colors[(indices >>> (2 * i)) & 3], out = ((by + (i >> 2)) * width + bx + (i & 3)) * 4;
      for (let k = 0; k < 3; k++) rgba[out + k] = Math.round(color[k]);
    }
  }
  return rgba;
}

module.exports = { encodeDxt1, decodeDxt1 };

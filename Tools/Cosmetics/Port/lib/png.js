'use strict';
// Minimal PNG reader for the tool's own art: 8-bit RGB or RGBA, not interlaced.
const zlib = require('node:zlib');

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CHANNELS = { 2: 3, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Returns { width, height, rgba } with one opaque alpha byte added to RGB images. */
function readPng(buffer) {
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) throw Error('Not a PNG file');
  let width, height, channels;
  const data = [];
  for (let at = 8; at < buffer.length;) {
    const length = buffer.readUInt32BE(at), type = buffer.toString('latin1', at + 4, at + 8), body = buffer.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4); channels = CHANNELS[body[9]];
      if (body[8] !== 8 || !channels || body[12] !== 0) throw Error('Only 8-bit, non-interlaced RGB or RGBA PNG images are supported');
    } else if (type === 'IDAT') data.push(body);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (!width || !data.length) throw Error('PNG without image data');
  const raw = zlib.inflateSync(Buffer.concat(data)), stride = width * channels, pixels = Buffer.alloc(stride * height);
  if (raw.length !== (stride + 1) * height) throw Error('Unexpected PNG data size');
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[row + x - channels] : 0, up = y ? pixels[row - stride + x] : 0;
      const upLeft = y && x >= channels ? pixels[row - stride + x - channels] : 0;
      const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][filter];
      if (predicted === undefined) throw Error('Unknown PNG filter ' + filter);
      pixels[row + x] = (line[x] + predicted) & 255;
    }
  }
  if (channels === 4) return { width, height, rgba: pixels };
  const rgba = Buffer.alloc(width * height * 4, 255);
  for (let i = 0; i < width * height; i++) pixels.copy(rgba, i * 4, i * 3, i * 3 + 3);
  return { width, height, rgba };
}

module.exports = { readPng };

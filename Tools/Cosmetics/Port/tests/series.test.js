'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), zlib = require('node:zlib');
const { syntheticPackage } = require('./fixture'), { Package13 } = require('../lib/package13'), { load } = require('../lib/tagged');
const { arrayStructRows, property, int, fname } = require('../properties');
const { readPng } = require('../lib/png'), { encodeDxt1, decodeDxt1 } = require('../lib/dxt');
const { readLocalization, writeLocalization, addLocalization, localizationHash13 } = require('../item-definition');
const { readSeries, seriesText, textureParameterValues } = require('../series');

/** A PNG whose rows use the given filters; `pixels` are RGB bytes, row after row. */
function png(width, height, pixels, filters) {
  const crc = bytes => { let c = ~0; for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; };
  const chunk = (type, body) => { const head = Buffer.alloc(4), tail = Buffer.alloc(4), typed = Buffer.concat([Buffer.from(type), body]); head.writeUInt32BE(body.length); tail.writeUInt32BE(crc(typed)); return Buffer.concat([head, typed, tail]); };
  const stride = width * 3, rows = [];
  for (let y = 0; y < height; y++) {
    const line = pixels.subarray(y * stride, (y + 1) * stride), filtered = Buffer.from(line);
    if (filters[y] === 1) for (let x = 3; x < stride; x++) filtered[x] = (line[x] - line[x - 3]) & 255;
    if (filters[y] === 2) for (let x = 0; x < stride; x++) filtered[x] = (line[x] - pixels[(y - 1) * stride + x]) & 255;
    rows.push(Buffer.from([filters[y]]), filtered);
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test('PNG rows decode through none, sub and up filters into opaque RGBA', () => {
  const pixels = Buffer.from(Array.from({ length: 4 * 3 * 3 }, (_, i) => (i * 37) & 255));
  const image = readPng(png(4, 3, pixels, [0, 1, 2]));
  assert.equal(image.width, 4); assert.equal(image.height, 3);
  for (let i = 0; i < 12; i++) { assert.deepEqual([...image.rgba.subarray(i * 4, i * 4 + 3)], [...pixels.subarray(i * 3, i * 3 + 3)]); assert.equal(image.rgba[i * 4 + 3], 255); }
  assert.throws(() => readPng(Buffer.from('not a png')), /Not a PNG/);
});

test('DXT1 keeps a smooth gradient within a few levels per channel', () => {
  const width = 16, height = 8, rgba = Buffer.alloc(width * height * 4, 255);
  // Colors along one line in RGB, as in a vertical or horizontal fade.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set([x * 12, 40 + x * 8, 200 - x * 6], (y * width + x) * 4);
  const blocks = encodeDxt1(rgba, width, height), decoded = decodeDxt1(blocks, width, height);
  assert.equal(blocks.length, (width / 4) * (height / 4) * 8);
  for (let i = 0; i < rgba.length; i++) assert(Math.abs(decoded[i] - rgba[i]) <= 12, `channel ${i}: ${decoded[i]} vs ${rgba[i]}`);
  // A flat block stores the same end color twice and every index 0.
  const flat = encodeDxt1(Buffer.alloc(64, 128), 4, 4);
  assert.equal(flat.readUInt16LE(0), flat.readUInt16LE(2)); assert.equal(flat.readUInt32LE(4), 0);
  assert.throws(() => encodeDxt1(Buffer.alloc(36), 3, 3), /multiples of 4/);
});

test('a texture parameter override reads back as a native TextureParameterValues row', () => {
  const { ua, ue } = syntheticPackage(), pkg = new Package13(ua, ue);
  const texture = pkg.assetImport('/Game/UI/T_Background', 'T_Background', 'Texture2D');
  pkg.replaceExport(0, Buffer.concat([property(pkg, 'TextureParameterValues', 'ArrayProperty', textureParameterValues(pkg, [{ name: 'SeriesTexture', texture }]), 'StructProperty'), fname(pkg, 'None'), int(0)]));
  const built = pkg.build(), parsed = load(built.ua, built.ue), tag = parsed.exports[0].props.find(t => t.name === 'TextureParameterValues');
  const [row] = arrayStructRows(parsed, tag), value = row.find(t => t.name === 'ParameterValue');
  assert.equal(row.find(t => t.name === 'ParameterInfo').struct, 'MaterialParameterInfo');
  assert.equal(parsed.body.readInt32LE(value.valueAt), texture);
  assert.equal(parsed.imports[-texture - 1].name, 'T_Background');
});

test('own texts are added with hashes the Mac client checks, without touching native entries', () => {
  const native = { namespace: '', namespaceHash: 0, key: 'Native', keyHash: localizationHash13('Native'), sourceHash: 7, value: 'Natif' };
  const base = new Map([['\0Native', native]]); base.version = 2;
  const series = readSeries('saturnfn'), name = seriesText(series);
  const { buffer } = addLocalization(writeLocalization(base), [{ ...name, value: series.name.fr }]);
  const check = readLocalization(buffer), entry = check.get(name.namespace + '\0' + name.key);
  assert.deepEqual(check.get('\0Native'), native);
  assert.equal(entry.value, 'Série SaturnFN');
  assert.equal(entry.sourceHash, localizationHash13('SaturnFN Series'));
  assert.equal(entry.namespaceHash, localizationHash13('SaturnFN'));
  assert.equal(entry.keyHash, localizationHash13(name.key));
});

test('the SaturnFN series descriptor is complete and invalid ones are refused', () => {
  const series = readSeries('saturnfn');
  assert.equal(series.id, 'SaturnFNSeries'); assert.equal(path.posix.basename(series.path), series.id);
  assert.deepEqual(series.name, { namespace: 'SaturnFN', key: 'SaturnFNSeries_DisplayName', en: 'SaturnFN Series', fr: 'Série SaturnFN' });
  const image = readPng(fs.readFileSync(series.image)); assert.deepEqual([image.width, image.height], [512, 512]);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'series-'));
  try {
    fs.writeFileSync(path.join(directory, 'broken.json'), JSON.stringify({ ...series, colors: { Color1: [1, 1, 1] } }));
    assert.throws(() => readSeries('broken', directory), /Color1\.\.Color5/);
    assert.throws(() => readSeries('../saturnfn', directory), /series name/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

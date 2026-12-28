'use strict';
// node Tools/Lobby/build-lobby-background-pak.js [build-directory] [output.pak]
const fs = require('node:fs');
const path = require('node:path');
const { defaultBuild, saved } = require('./paths');
const { Pak } = require('./pak');
const { load } = require('../Cosmetics/Port/lib/tagged');
const { mips } = require('../Cosmetics/Port/lib/textures');
const { readPng } = require('../Cosmetics/Port/lib/png');
const { encodeDxt1 } = require('../Cosmetics/Port/lib/dxt');
const { buildPak, readPak } = require('../Cosmetics/Port/lib/pak');

const texture = 'Environments/FrontEnd/BackPlates/Textures/T_BP13_Lobby';
const packagePath = `FortniteGame/Content/${texture}`;
const pakName = 'z_SaturnLobbyWinter_P.pak';
const image = path.join(__dirname, 'Art/lobby-winter.png');

function replacePixels(ua, ue, art) {
  const { body, exports: [asset] } = load(ua, ue);
  if (asset.className !== 'Texture2D') throw new Error('The season 13 lobby asset must be a Texture2D.');
  const { list } = mips(body, asset.propsEnd, asset.offset + asset.size, 'PF_DXT1');
  const [mip] = list;
  if (list.length !== 1 || mip?.x !== 2048 || mip.y !== 2048 || !(mip.flags & 0x40) || mip.offset !== mip.inlineAt) {
    throw new Error('Expected one inline 2048×2048 DXT1 lobby mip.');
  }

  // At 16:9 the lobby camera sees the lower part of the square backplate, 1640 texels wide. Wider art keeps its
  // proportions and runs into the overscan; edge pixels fill the rest.
  const width = 1640 * (art.width / art.height) / (16 / 9);
  const frame = { left: (mip.x - width) / 2, top: 700, width, height: mip.y - 700 };
  const samples = (length, start, span, size) => Array.from({ length }, (_, index) => {
    const pixel = Math.max(0, Math.min(size - 1, (index + 0.5 - start) * size / span - 0.5));
    const low = Math.floor(pixel);
    return { low, high: Math.min(low + 1, size - 1), fraction: pixel - low };
  });
  const xs = samples(mip.x, frame.left, frame.width, art.width);
  const ys = samples(mip.y, frame.top, frame.height, art.height);
  const scaled = Buffer.alloc(mip.x * mip.y * 4, 255);
  for (const [y, v] of ys.entries()) {
    const top = v.low * art.width * 4;
    const bottom = v.high * art.width * 4;
    for (const [x, u] of xs.entries()) {
      const out = (y * mip.x + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const left = u.low * 4 + channel;
        const right = u.high * 4 + channel;
        const a = art.rgba[top + left] * (1 - u.fraction) + art.rgba[top + right] * u.fraction;
        const b = art.rgba[bottom + left] * (1 - u.fraction) + art.rgba[bottom + right] * u.fraction;
        scaled[out + channel] = Math.round(a * (1 - v.fraction) + b * v.fraction);
      }
    }
  }

  const encoded = encodeDxt1(scaled, mip.x, mip.y);
  const offset = mip.inlineAt - ua.length;
  if (encoded.length !== mip.size || offset < 0 || offset + mip.size > ue.length) throw new Error('Invalid lobby mip bounds.');
  const patched = Buffer.from(ue);
  encoded.copy(patched, offset);
  return patched;
}

function writePakAtomically(file, bytes, preserveExisting = false) {
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true });
  const staging = fs.mkdtempSync(path.join(directory, '.lobby-background-'));
  const staged = path.join(staging, 'background.pak');
  try {
    fs.writeFileSync(staged, bytes);
    if (!preserveExisting) fs.renameSync(staged, file);
    else {
      try { fs.linkSync(staged, file); }
      catch (error) { if (error.code !== 'EEXIST' || !fs.readFileSync(file).equals(bytes)) throw error; }
    }
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}

function build({ buildRoot, output, backup, keys }) {
  if (path.resolve(output) === path.resolve(backup)) throw new Error('The output and backup paths must be different.');
  const source = new Pak(path.join(buildRoot, 'FortniteGame/Content/Paks/pakchunk10_s3-MacClient.pak'), keys);
  let ua, ue;
  try {
    ua = source.extract(`${texture}.uasset`);
    ue = source.extract(`${texture}.uexp`);
  } finally { source.close(); }
  const entries = pixels => [{ name: `${packagePath}.uasset`, data: ua }, { name: `${packagePath}.uexp`, data: pixels }];
  const original = buildPak(entries(ue));
  const patched = buildPak(entries(replacePixels(ua, ue, readPng(fs.readFileSync(image)))));
  readPak(patched);

  writePakAtomically(backup, original, true);
  writePakAtomically(output, patched);
  return { output, backup };
}

if (require.main === module) {
  try {
    console.log(build({
      buildRoot: process.argv[2] || defaultBuild,
      output: process.argv[3] || path.join(saved, pakName),
      backup: path.join(saved, 'lobby-background-original', 'lobby-season13-original.pak'),
      keys: require(path.join(saved, 'keys.json')),
    }));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

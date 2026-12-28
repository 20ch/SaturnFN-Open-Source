'use strict';
// node Tools/Lobby/build-login-title-pak.js <13.40 build directory> [font file]
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Pak } = require('./pak');
const { project, saved, defaultBuild } = require('./paths');
const { nameEntry } = require('../Cosmetics/Port/lib/package13');
const { load } = require('../Cosmetics/Port/lib/tagged');
const { mips } = require('../Cosmetics/Port/lib/textures');
const { buildPak, readPak } = require('../Cosmetics/Port/lib/pak');

const oldName = 'T-Logo-Wordmark-1024x256', newName = 'T-Logo-SaturnFN-1024x256';
const folder = 'UI/Foundation/Textures/Logo/', content = 'FortniteGame/Content/';
const widgets = [
  'UI/Login/SplashScreen/SplashScreenWidget',
  'UI/Login/Status/StatusWidget',
  // Activated immediately after login, even on the way to the lobby.
  'UI/Login/SubGameSelect/SubgameSelectScreen',
];
const pakName = 'z_SaturnLoginTitle_P.pak';

// Equal length FNames keep cooked offsets intact. Leave the shared texture alone.
function redirect(header) {
  const out = Buffer.from(header);
  for (const prefix of ['', '/Game/' + folder]) {
    const from = nameEntry(prefix + oldName), to = nameEntry(prefix + newName);
    const at = out.indexOf(from);
    if (from.length !== to.length || at < 0 || at !== out.lastIndexOf(from)) throw Error('Unexpected login title reference');
    to.copy(out, at);
  }
  return out;
}

// BC3: fixed white RGB, eight alpha values for anti-aliased edges.
function encodeTitle(mask) {
  if (mask.length !== 1024 * 256) throw Error('Expected a 1024x256 alpha mask');
  const out = Buffer.alloc(mask.length);
  let at = 0;
  for (let y = 0; y < 256; y += 4) for (let x = 0; x < 1024; x += 4) {
    out[at] = 255;
    for (let i = 0; i < 16; i++) {
      const a = mask[(y + (i >> 2)) * 1024 + x + (i & 3)];
      const step = Math.round((255 - a) * 7 / 255);
      const code = step === 0 ? 0 : step === 7 ? 1 : step + 1;
      const pos = at + 2 + ((3 * i) >> 3), shift = (3 * i) & 7;
      out[pos] |= code << shift;
      if (shift > 5) out[pos + 1] |= code >> (8 - shift);
    }
    out.writeUInt16LE(0xffff, at + 8);
    at += 16;
  }
  return out;
}

const tabs = [
  ['Athena/UI/Frontend/AthenaFrontend', '37020CCD402F073607D9D4A9561EF035'],
  ['UI/Frontend/TopBar/TopBar', 'E0DD02F84847DD2AB7803AB9F70BA825'],
];

// Replace only the two known FText records. A fresh key has no translation,
// so every culture uses SATURN. Shorten the key to keep both exports in place.
function renameTab(data, key) {
  function record(id, label) {
    const string = text => Buffer.concat([Buffer.from([text.length + 1, 0, 0, 0]), Buffer.from(text), Buffer.alloc(1)]);
    return Buffer.concat([Buffer.alloc(5), string(''), string(id), string(label)]);
  }
  const before = record(key, 'PLAY'), after = record('SaturnLobbyTab' + key.slice(0, 16), 'SATURN');
  const at = data.indexOf(before);
  if (at < 0 || at !== data.lastIndexOf(before) || before.length !== after.length)
    throw Error('Unexpected lobby tab text');
  const out = Buffer.from(data);
  after.copy(out, at);
  return out;
}

function build(source, mask, frontend) {
  const entries = [];
  function add(base, ua, ue) {
    entries.push({ name: content + base + '.uasset', data: redirect(ua) },
      { name: content + base + '.uexp', data: ue });
  }
  function read(base) {
    return ['.uasset', '.uexp'].map(ext => source.extract(content + base + ext));
  }
  for (const base of widgets) add(base, ...read(base));
  const [header, data] = read(folder + oldName);
  const { body, exports: assets } = load(header, data);
  const asset = assets[0];
  if (assets.length !== 1 || asset.className !== 'Texture2D') throw Error('Unexpected login texture');
  const { list } = mips(body, asset.propsEnd, asset.offset + asset.size, 'PF_DXT5');
  const [m] = list;
  if (list.length !== 1 || m.x !== 1024 || m.y !== 256 || !(m.flags & 64) ||
      m.offset !== m.inlineAt || m.size !== 262144 || m.offset < header.length || m.offset + m.size > body.length)
    throw Error('Unexpected login title layout');
  encodeTitle(mask).copy(body, m.offset);
  add(folder + newName, header, body.subarray(header.length));
  for (const [base, key] of tabs) {
    entries.push({ name: content + base + '.uasset', data: frontend.extract(base + '.uasset') },
      { name: content + base + '.uexp', data: renameTab(frontend.extract(base + '.uexp'), key) });
  }
  const bytes = buildPak(entries), result = readPak(bytes);
  if (result.files.size !== entries.length || entries.some(e => !result.files.get(e.name)?.data.equals(e.data)))
    throw Error('Login title package failed readback');
  return bytes;
}

if (require.main === module) {
  const root = process.argv[2] || defaultBuild;
  const font = process.argv[3] || path.join(project, 'SaturnFNMotion/public/ad/fonts/BurbankBigCondensed-Black.ttf');
  const mask = execFileSync('swift', [path.join(__dirname, 'RenderLoginTitle.swift'), font]);
  const source = new Pak(path.join(root, content, 'Paks/pakchunk10-MacClient.pak'), require(path.join(saved, 'keys.json')));
  let frontend;
  try {
    frontend = new Pak(path.join(root, content, 'Paks/pakchunk10_s3-MacClient.pak'), require(path.join(saved, 'keys.json')));
    const output = path.join(saved, pakName);
    fs.writeFileSync(output, build(source, mask, frontend));
    console.log(output);
  } finally { frontend?.close(); source.close(); }
}
module.exports = { redirect, encodeTitle, build, renameTab };

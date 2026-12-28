'use strict';
// SaturnFN ships one cosmetics pak. A new port is built as a layer over the pak already published: its files are
// kept byte for byte, and the files every port shares (the asset registry, the French and English game texts) are
// read from it and extended, never rebuilt from the native build, so the items of earlier ports stay registered.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { readPak } = require('./pak');

const MOUNT = '../../../';
const SHARED = Object.freeze({
  registry: 'FortniteGame/AssetRegistry.bin',
  text: language => `FortniteGame/Content/Localization/Fortnite/${language}/Fortnite.locres`,
});

/** Writes the files of the published pak `pak` into `outputDir` and returns them by pak path. The pak must match
 *  `sha256`, so a layer is never built over an unknown base. */
function applyBaseLayer({ pak, sha256, outputDir }) {
  const bytes = fs.readFileSync(pak), actual = crypto.createHash('sha256').update(bytes).digest('hex');
  if (!/^[a-f0-9]{64}$/.test(sha256 || '')) throw Error('The base layer needs the SHA-256 of the published pak');
  if (actual !== sha256) throw Error(`Base pak ${pak} has SHA-256 ${actual}, expected ${sha256}`);
  const { mount, files } = readPak(bytes);
  if (mount !== MOUNT) throw Error(`Unexpected base pak mount point ${mount}`);
  for (const [name, { data }] of files) {
    const file = path.join(outputDir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data);
  }
  return { pak, sha256, files: new Map([...files].map(([name, { data }]) => [name, data])) };
}

/** The current content of a shared file: the base layer's copy when it has one, otherwise the native build's. */
function sharedFile(base, name, readNative) { return base?.files.get(name) ?? readNative(name); }

module.exports = { applyBaseLayer, sharedFile, SHARED, MOUNT };

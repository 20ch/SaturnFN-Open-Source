'use strict';
// A SaturnFN release is two paks. The game reads a few files before the player logs in (the asset registry, its
// texts, the Metal shader map), so they stay in a clear pak. Everything else (meshes, textures, materials,
// animations, sounds, effects) goes into a pak encrypted with a key only the SaturnFN server hands out: the client
// defers that pak and mounts it when the keychain of a logged-in session registers the key. A copied pak is then
// useless without an account on the server, and players can keep it between sessions.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { listFiles, writePak, scanPak } = require('./pak');

/** Files the 13.40 client opens at startup, before the keychain: they must not be in the encrypted pak. */
const STARTUP_FILE = /^FortniteGame\/AssetRegistry\.bin$|^FortniteGame\/Content\/Localization\/|\.metalmap$/i;
const PAK_NAME = /^z_Saturn[A-Za-z0-9]+(?:_[1-9][0-9]*)?_P\.pak$/;

/** Reads the key of an encrypted pak, creating it on first use. The file holds the only copy outside the server. */
function loadPakKey(file, { create = true } = {}) {
  if (!fs.existsSync(file)) {
    if (!create) throw Error('Missing pak key file ' + file);
    const value = { guid: crypto.randomBytes(16).toString('hex').toUpperCase(), key: '0x' + crypto.randomBytes(32).toString('hex'), created: new Date().toISOString() };
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  }
  if (fs.statSync(file).mode & 0o077) throw Error('Pak key file must be readable by its owner only (chmod 600): ' + file);
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!/^[0-9A-F]{32}$/.test(value.guid || '') || !/^0x[0-9a-f]{64}$/.test(value.key || '')) throw Error('Invalid pak key file ' + file);
  return { guid: value.guid, key: Buffer.from(value.key.slice(2), 'hex') };
}

/** The descriptor's release layout, checked before anything is written. */
function releaseLayout(descriptor, root) {
  const name = descriptor.pakName || 'z_SaturnPickaxes_P.pak', encryption = descriptor.encryption;
  if (descriptor.pakCompression !== undefined && descriptor.pakCompression !== 'zlib') throw Error('pakCompression must be "zlib"');
  if (!encryption) return { name, compression: descriptor.pakCompression, encrypted: null };
  if (!PAK_NAME.test(name) || !PAK_NAME.test(encryption.pakName || '') || encryption.pakName === name) throw Error('encryption.pakName is a second z_Saturn…_P.pak name');
  const keyFile = path.resolve(root, encryption.keyFile || '');
  const saved = path.resolve(root, 'Saved') + path.sep;
  if (!keyFile.startsWith(saved)) throw Error('encryption.keyFile must stay under Saved/ (it is never committed)');
  return { name, compression: descriptor.pakCompression, encrypted: { name: encryption.pakName, keyFile } };
}

/** Writes the release paks of `outputDir` into `directory` and checks them by reading every entry back. */
function writeReleasePaks({ outputDir, directory, layout, outputPak }) {
  const compress = layout.compression === 'zlib' ? () => true : undefined, files = listFiles(outputDir);
  const relative = file => path.relative(outputDir, file).split(path.sep).join('/');
  if (!layout.encrypted) {
    const pak = writePak(outputDir, outputPak || path.join(directory, layout.name), { compress, files });
    if (scanPak(pak.path, { keep: () => false }).files.size !== pak.files) throw Error('Pak verification file count mismatch');
    return { clear: pak, encrypted: null };
  }
  const key = loadPakKey(layout.encrypted.keyFile);
  const startup = files.filter(file => STARTUP_FILE.test(relative(file))), content = files.filter(file => !STARTUP_FILE.test(relative(file)));
  if (!startup.length || !content.length) throw Error('A release needs startup files and content');
  const clear = writePak(outputDir, outputPak || path.join(directory, layout.name), { compress, files: startup });
  const encrypted = writePak(outputDir, path.join(directory, layout.encrypted.name), { compress, files: content, encryption: key });
  if (scanPak(clear.path, { keep: () => false }).files.size !== clear.files) throw Error('Clear pak verification failed');
  const check = scanPak(encrypted.path, { key: key.key, keep: () => false });
  if (check.files.size !== encrypted.files || check.keyGuid !== key.guid || !check.encryptedIndex) throw Error('Encrypted pak verification failed');
  return { clear, encrypted };
}

/** Adds the key to a keychain file (`{ main, dynamic: { GUID: "0x…" } }`, as Saved/Lobby/keys.json and the server's). */
function addToKeychain(keysFile, keyFile) {
  const key = loadPakKey(keyFile, { create: false }), keys = JSON.parse(fs.readFileSync(keysFile, 'utf8'));
  if (!keys || typeof keys.dynamic !== 'object') throw Error('Unexpected keychain file ' + keysFile);
  const value = '0x' + key.key.toString('hex');
  if (keys.dynamic[key.guid] === value) return false;
  if (keys.dynamic[key.guid]) throw Error('The keychain already holds another key under ' + key.guid);
  keys.dynamic[key.guid] = value;
  const temporary = keysFile + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(keys, null, 2) + '\n', { mode: fs.statSync(keysFile).mode & 0o777 }); fs.renameSync(temporary, keysFile);
  return true;
}

module.exports = { STARTUP_FILE, loadPakKey, releaseLayout, writeReleasePaks, addToKeychain };

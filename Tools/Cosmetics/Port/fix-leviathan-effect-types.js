'use strict';
// Retarget the four shipped systems to the 13.40 EffectType used by the native Celestial pickaxe.
// Start from the released data pak so the translated particle shaders, assets and other ports are kept.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { load } = require('./lib/tagged');
const { Package13 } = require('./lib/package13');
const { PakWriter, scanPak } = require('./lib/pak');
const { loadPakKey } = require('./lib/release-paks');

const directory = 'FortniteGame/Content/Weapons/FORT_Melee/Pickaxe_HistorianMale/FX';
const systems = new Map([['Idle', 'Looping'], ['Swing', 'Looping'], ['AnimTrail', 'Looping'], ['Impact', 'Burst']]);
const nativeType = 'FN_DefaultEffectType', nativePackage = '/Game/Effects/Niagara/EffectTypes/' + nativeType;

function retarget(uasset, uexp, suffix) {
  const type = 'FXType_Pickaxe_' + suffix, packageName = '/Game/Effects/Niagara/FXTypes/' + type;
  const cooked = load(uasset, uexp), system = cooked.exports.find(e => e.className === 'NiagaraSystem');
  const property = system?.props.find(p => p.name === 'EffectType' && p.type === 'ObjectProperty' && p.size === 4);
  const index = property ? -cooked.body.readInt32LE(property.valueAt) - 1 : -1;
  const imported = cooked.imports[index];
  const importedPackage = imported && cooked.imports[-imported.outer - 1]?.name;
  if (imported?.className === 'NiagaraEffectType' && imported.name === nativeType && importedPackage === nativePackage)
    return uasset;
  if (imported?.name !== type || imported.className !== 'NiagaraEffectType' || importedPackage !== packageName)
    throw Error('Unexpected packaged EffectType for ' + (system?.name || suffix));
  // Both FPackageIndex values stay the same. The shipped Niagara code and preload order stay intact.
  const pkg = new Package13(uasset, uexp);
  pkg.rename(packageName, nativePackage);
  pkg.rename(type, nativeType);
  const { ua, ue } = pkg.build(), result = load(ua, ue);
  if (!ue.equals(uexp) || result.imports[index].name !== nativeType || result.imports[-imported.outer - 1].name !== nativePackage)
    throw Error('Unexpected change while retargeting ' + system.name);
  return ua;
}

function fixLeviathanEffectTypes(read, write) {
  let changed = 0;
  for (const [system, suffix] of systems) {
    const stem = directory + '/NS_Pickaxe_HistorianMale_' + system;
    const asset = read(stem + '.uasset'), exports = read(stem + '.uexp');
    if (!asset || !exports) throw Error('Missing released system ' + stem);
    const corrected = retarget(asset, exports, suffix);
    if (corrected === asset) continue;
    write(stem + '.uasset', corrected);
    changed++;
  }
  return changed;
}

function main([base, expectedHash, keyFile, output]) {
  if (!output || !/^[a-f0-9]{64}$/.test(expectedHash || '') || path.resolve(base) === path.resolve(output))
    throw Error('Usage: node fix-leviathan-effect-types.js <released data pak> <sha256> <key file> <output pak>');
  const input = fs.readFileSync(base);
  if (crypto.createHash('sha256').update(input).digest('hex') !== expectedHash) throw Error('Unexpected base pak SHA-256');
  const encryption = loadPakKey(keyFile, { create: false });
  const { files, mount, keyGuid, encryptedIndex } = scanPak(input, { key: encryption.key });
  if (mount !== '../../../' || keyGuid !== encryption.guid || !encryptedIndex) throw Error('Unexpected data pak layout');
  const changed = fixLeviathanEffectTypes(name => files.get(name)?.data, (name, data) => { files.get(name).data = data; });

  fs.mkdirSync(path.dirname(output), { recursive: true });
  const temporary = output + '.' + process.pid + '.partial';
  try {
    const handle = fs.openSync(temporary, 'wx', 0o600);
    try {
      const writer = new PakWriter(part => fs.writeSync(handle, part), { mount, encryption, compress: name => files.get(name).method !== 0 });
      for (const [name, { data }] of files) writer.add(name, data);
      writer.finish();
    } finally { fs.closeSync(handle); }
    const verify = scanPak(temporary, { key: encryption.key, keep: name => name.startsWith(directory + '/') });
    if (verify.keyGuid !== keyGuid || verify.files.size !== files.size) throw Error('Unexpected output pak layout');
    for (const [name, { data }] of verify.files) if (data && !data.equals(files.get(name).data)) throw Error('Output verification failed for ' + name);
    fs.renameSync(temporary, output);
  } finally { fs.rmSync(temporary, { force: true }); }
  console.log(path.resolve(output) + ' (' + changed + ' Niagara systems retargeted)');
}

module.exports = { directory, fixLeviathanEffectTypes };
if (require.main === module) try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }

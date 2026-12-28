#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const { parse } = require('./lib/legacy'), { listFiles } = require('./lib/pak'), { root } = require('./lib/runtime');
function verifyGame(work, pid) {
  const directory = path.resolve(work), out = path.join(directory, 'out');
  pid = Number(pid || JSON.parse(fs.readFileSync(path.join(root, 'Saved/Lobby/client-pid.json'))).pid);
  if (!Number.isSafeInteger(pid) || pid < 1) throw Error('Invalid client PID');
  const assets = listFiles(out).filter(f => f.endsWith('.uasset')).map(file => {
    const pkg = parse(fs.readFileSync(file)), leaf = path.basename(file, '.uasset');
    const exp = pkg.exports.find(e => e.name === leaf + '_C') || pkg.exports.find(e => e.name === leaf);
    if (!exp) throw Error('No matching primary export in ' + file);
    const packagePath = '/Game/' + path.relative(path.join(out, 'FortniteGame/Content'), file).replaceAll(path.sep, '/').slice(0, -7);
    return { object: packagePath + '.' + exp.name, className: exp.className };
  });
  const order = ['AthenaPickaxeItemDefinition', 'FortWeaponMeleeDualWieldItemDefinition', 'SkeletalMesh', 'MaterialInstanceConstant', 'Texture2D', 'NiagaraSystem', 'SoundCue', 'SoundWave'];
  const priority = a => { const n = order.indexOf(a.className); return n < 0 ? 99 : n; };
  assets.sort((a, b) => priority(a) - priority(b) || a.object.localeCompare(b.object));
  const logFile = path.join(directory, 'game-load-check.log'), results = [];
  fs.writeFileSync(logFile, `Cosmetic port live check; PID=${pid}; ${new Date().toISOString()}\n`);
  for (const asset of assets) {
    const r = spawnSync(path.join(root, 'Binaries/Mac/MacReflectProbe'), [String(pid), '--with-host', 'load-asset:' + asset.object], { encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
    fs.appendFileSync(logFile, (r.stdout || '') + (r.stderr || ''));
    const passed = r.status === 0 && (r.stdout || '').includes(asset.className + ' ' + asset.object);
    results.push({ ...asset, passed, status: r.status, error: r.error?.message });
    fs.writeFileSync(path.join(directory, 'game-load-check.json'), JSON.stringify(results, null, 2));
    console.log(`${passed ? 'PASS' : 'FAIL'} ${asset.className} ${asset.object}`);
    if (!passed) throw Error('Live asset loading failed; inspect ' + logFile);
  }
  return results;
}
module.exports = { verifyGame };
if (require.main === module) { try { console.log(verifyGame(process.argv[2], process.argv[3]).length + ' assets loaded'); } catch (error) { console.error(error.message); process.exitCode = 1; } }

'use strict';
const fs = require('node:fs'), path = require('node:path');
const audio = require('./lib/audio'), { cloneAsset } = require('./lib/clone'), { Package13 } = require('./lib/package13'), { load } = require('./lib/tagged');
const { Properties, property, fname, int, float, soft, renameAsset } = require('./properties');
function soundNodeTail(waveReference) { return Buffer.concat([int(0), Buffer.from([1, 0]), ...(waveReference === undefined ? [] : [int(waveReference)])]); }
function buildSounds(ctx, descriptor) {
  const output = p => path.join(ctx.outputDir, 'FortniteGame/Content', p), reports = [];
  const scratch = path.join(ctx.workDir, 'audio'); fs.mkdirSync(scratch, { recursive: true });
  for (const group of descriptor.groups) {
    const waves = [];
    for (const i of group.waveIndices || Array.from({ length: group.count }, (_, i) => i + 1)) {
      const name = `PA_Historian_${group.name}_${String(i).padStart(2, '0')}`, source = path.join(ctx.sourceDir, descriptor.sourceDirectory, name + '.uasset');
      const encoded = audio.encode(audio.ogg17(source), scratch, name), converted = path.join(scratch, name);
      audio.writeWave(path.join(ctx.targetDir, group.templateWave), encoded, converted);
      const destination = descriptor.destinationDirectory + '/' + name;
      cloneAsset({ templateBase: converted, outBase: output(destination), replacements: [
        ['/Game/' + group.templateWave, '/Game/' + destination], [path.posix.basename(group.templateWave), name],
      ] });
      waves.push({ index: i, name, path: '/Game/' + destination, duration: encoded.frames / encoded.rate });
    }
    const indices = group.cueIndices || waves.map(w => w.index), choices = indices.map(i => waves.find(w => w.index === i));
    if (choices.some(v => !v)) throw Error('Invalid sound cue wave mapping');
    const pkg = Package13.read(path.join(ctx.targetDir, group.templateCue)), parsed = load(pkg.ua, pkg.ue);
    const cuePath = '/Game/' + descriptor.destinationDirectory + '/' + group.cue;
    renameAsset(pkg, '/Game/' + group.templateCue, cuePath);
    const engine = pkg.importIndex({ classPackage: '/Script/CoreUObject', className: 'Package', outer: 0, name: '/Script/Engine' });
    const nodeType = type => ({ cls: pkg.importIndex({ classPackage: '/Script/CoreUObject', className: 'Class', outer: engine, name: type }), tmpl: pkg.importIndex({ classPackage: '/Script/Engine', className: type, outer: engine, name: 'Default__' + type }) });
    const players = choices.map((wave, i) => {
      const waveRef = pkg.assetImport(wave.path, wave.name, 'SoundWave');
      // UObject GUID flag, stripped SoundNode data, then the cooked hard SoundWave reference.
      const data = Buffer.concat([property(pkg, 'SoundWaveAssetPtr', 'SoftObjectProperty', soft(pkg, wave.path + '.' + wave.name)), fname(pkg, 'None'), soundNodeTail(waveRef)]);
      const reference = pkg.appendExport({ name: 'HistorianWavePlayer_' + i, ...nodeType('SoundNodeWavePlayer'), outer: 1 }, data);
      pkg.addDependency(reference - 1, 1, waveRef); return reference;
    });
    const random = pkg.appendExport({ name: 'HistorianRandom_0', ...nodeType('SoundNodeRandom'), outer: 1 }, Buffer.concat([
      property(pkg, 'Weights', 'ArrayProperty', Buffer.concat([int(players.length), ...players.map(() => float(1))]), 'FloatProperty'),
      property(pkg, 'ChildNodes', 'ArrayProperty', Buffer.concat([int(players.length), ...players.map(int)]), 'ObjectProperty'), fname(pkg, 'None'), soundNodeTail(),
    ]));
    players.forEach(p => pkg.addDependency(random - 1, 1, p));
    const attenuation = parsed.exports.findIndex(e => e.className === 'SoundNodeAttenuation');
    if (attenuation >= 0) {
      new Properties(pkg, attenuation).set('ChildNodes', 'ArrayProperty', Buffer.concat([int(1), int(random)]), 'ObjectProperty').finish();
      pkg.addDependency(attenuation, 1, random);
    }
    new Properties(pkg).set('FirstNode', 'ObjectProperty', int(attenuation >= 0 ? attenuation + 1 : random))
      .set('Duration', 'FloatProperty', float(Math.max(...choices.map(w => w.duration)))).finish();
    pkg.addDependency(0, 1, attenuation >= 0 ? attenuation + 1 : random);
    pkg.write(output(descriptor.destinationDirectory + '/' + group.cue));
    reports.push({ group: group.name, waves, cue: cuePath, alternatives: choices.map(w => w.name) });
  }
  return reports;
}
module.exports = { buildSounds, soundNodeTail };

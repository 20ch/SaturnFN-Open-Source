'use strict';
// Native data of sound cues and their node graphs, the same bytes in 17.40 and 13.40 (measured on the T-800 foley and
// the superhero emote music): after the object GUID flag, the stripped editor graph (FStripDataFlags, 2 bytes); a
// wave player then holds its wave as a hard reference. Used through lib/package-convert.js tails.

const STRIP_FLAGS = 2;
function stripped(cursor, { end, export: e }) {
  if (end - cursor.at !== STRIP_FLAGS) throw Error(`${e?.name}: unexpected sound node native data (${end - cursor.at} bytes)`);
  return Buffer.from(cursor.take(STRIP_FLAGS));
}
function wavePlayer(cursor, { end, reference, export: e }) {
  if (end - cursor.at !== STRIP_FLAGS + 4) throw Error(`${e?.name}: unexpected wave player native data (${end - cursor.at} bytes)`);
  const strip = Buffer.from(cursor.take(STRIP_FLAGS)), wave = Buffer.alloc(4);
  wave.writeInt32LE(reference(cursor.i32()));
  return Buffer.concat([strip, wave]);
}
const NODES = ['Attenuation', 'Branch', 'Concatenator', 'Delay', 'DistanceCrossFade', 'Doppler', 'Enveloper', 'GroupControl', 'Looping', 'Mixer',
  'Modulator', 'ModulatorContinuous', 'Oscillator', 'ParamCrossFade', 'QualityLevel', 'Random', 'SoundClass', 'Switch', 'WaveParam'];
/** Tail converters by export class. */
const SOUND_TAILS = Object.freeze({ SoundCue: stripped, SoundNodeWavePlayer: wavePlayer, ...Object.fromEntries(NODES.map(n => ['SoundNode' + n, stripped])) });

module.exports = { SOUND_TAILS };

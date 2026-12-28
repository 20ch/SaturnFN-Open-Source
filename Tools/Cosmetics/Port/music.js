'use strict';
// Emote sounds. A 17.40 EmoteMusic/EmoteMusic3P/EmoteFoley cue (often behind a licensed-content switcher that
// plays a silence instead) becomes a native 13.40 emote SoundCue of the same shape — a loop, a sound played once, or
// an intro followed by a delayed loop — re-encoded as 13.40's streamed OPUS. Streamer mode keeps its meaning through
// the montage notify's CopyrightedAudio flag, which 13.40 reads itself.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const audio = require('./lib/audio'), { Package13 } = require('./lib/package13'), { load } = require('./lib/tagged'), { parse } = require('./lib/legacy');
const { parsePackage } = require('./lib/zen'), { Reader, props } = require('./lib/readprops');
const { Properties, int, float, renameAsset } = require('./properties');

// What the switcher plays when copyrighted music must not be heard; 13.40 mutes those notifies on its own.
const SILENCE = '/Game/Sounds/Fort_Test_Sounds/5_seconds_silence';
// UE's INDEFINITELY_LOOPING_DURATION: the Duration of a cue that never ends.
const LOOPING_DURATION = 10000;
const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };

/** What a cue's node graph plays, from its wave players ({ node, wave, looping }) and delays ({ min, max, children }),
 *  nodes being 1-based export indices. The silence of a licensed-content switcher is left out. A shape a native 13.40
 *  emote cue cannot express stops the port with the cue's name. */
function soundShape(name, players, delays) {
  const heard = players.filter(p => p.wave && p.wave !== SILENCE);
  const waves = [...new Map(heard.map(p => [p.wave + (p.looping ? ':loop' : ''), p])).values()];
  const loops = waves.filter(p => p.looping), once = waves.filter(p => !p.looping);
  const describe = () => waves.map(p => p.wave + (p.looping ? ' (loop)' : '')).join(', ') || 'no sound';
  if (!delays.length && waves.length === 1) return loops.length ? { kind: 'loop', wave: loops[0].wave } : { kind: 'oneShot', wave: once[0].wave };
  if (loops.length === 1 && once.length === 1 && delays.length === 1) {
    const [delay] = delays;
    if (delay.min !== delay.max || !(delay.min > 0)) throw Error(`${name}: the loop starts after a random delay (${delay.min}–${delay.max} s), which this port does not convert yet`);
    if (delay.children.length !== 1 || delay.children[0] !== loops[0].node) throw Error(`${name}: the delay is not on the loop (${describe()})`);
    return { kind: 'introLoop', intro: once[0].wave, wave: loops[0].wave, delay: delay.min };
  }
  throw Error(`${name}: this port converts a loop, a sound played once or an intro then a loop; found ${describe()} with ${delays.length} delay(s)`);
}

/** What a 17.40 emote cue plays and its volume, read from its own exports. */
function readEmoteSound(file) {
  const bytes = fs.readFileSync(file), pkg = parsePackage(bytes), root = pkg.exports[0];
  const read = e => props(new Reader(bytes, pkg.names, e.dataOffset), e.className.split('.').pop());
  const nodes = pkg.exports.map((e, i) => ({ e, node: i + 1, className: e.className.split('.').pop() }));
  const players = nodes.filter(n => n.className === 'SoundNodeWavePlayer').map(({ e, node }) => {
    const values = read(e);
    return { node, wave: values.SoundWaveAssetPtr?.assetPathName?.split('.')[0], looping: !!values.bLooping };
  });
  const delays = nodes.filter(n => n.className === 'SoundNodeDelay').map(({ e }) => {
    const values = read(e);
    return { min: values.DelayMin ?? 0, max: values.DelayMax ?? 0, children: values.ChildNodes || [] };
  });
  return { name: root.name, className: root.className.split('.').pop(), volume: read(root).VolumeMultiplier ?? 1, ...soundShape(root.name, players, delays) };
}

/** The waves a sound read by readEmoteSound plays. */
const soundWaves = sound => [sound.intro, sound.wave].filter(Boolean);

/** Writes `encoded` (audio.encode output) as a streamed 13.40 OPUS SoundWave at `packagePath`, from a native streamed
 *  wave template. The first chunk stays inline in the export; the others go to the .ubulk, padded to a full chunk as
 *  the 13.40 cook stores them. The template's spectral analysis describes its own music and is dropped. */
function writeStreamedWave({ templateBase, templatePath, packagePath, encoded, outBase }) {
  const pkg = Package13.read(templateBase), template = load(pkg.ua, pkg.ue), e = template.exports[0];
  const table = audio.chunks(template.body, e.propsEnd, e.offset + e.size, template.names.indexOf('OPUS'));
  const [inline, ...streamed] = table.list;
  if (!(inline.flags & 0x40) || !streamed.length || streamed.some(c => !(c.flags & 0x100))) throw Error('Template is not a streamed OPUS SoundWave: ' + templateBase);
  const { header } = audio.ue4Opus(encoded), parts = audio.splitStreamedOpus(header, encoded.packets);
  renameAsset(pkg, templatePath, packagePath);

  // UObject GUID flag and bCooked as in the template, a CompressedDataGuid of its own, then the chunk table.
  const prefix = Buffer.from(template.body.subarray(e.propsEnd, table.at));
  crypto.createHash('sha256').update(JSON.stringify([encoded.rate, encoded.channels, encoded.frames])).update(Buffer.concat(encoded.packets)).digest().copy(prefix, prefix.length - 16, 0, 16);
  const format = template.body.subarray(table.at + 4, table.at + 12);
  const chunk = (flags, size, payload, audioSize) => Buffer.concat([int(1), u32(flags), int(size), int(size), Buffer.alloc(8), payload, u32(size), u32(audioSize)]);
  const records = parts.map((part, i) => i === 0 ? chunk(inline.flags, part.length, part, part.length) : chunk(streamed[0].flags, audio.STREAM_CHUNK, Buffer.alloc(0), part.length));

  const properties = new Properties(pkg);
  properties.set('NumChannels', 'IntProperty', int(encoded.channels)).set('SampleRate', 'IntProperty', int(encoded.rate))
    .set('Duration', 'FloatProperty', float(encoded.frames / encoded.rate)).set('TotalSamples', 'FloatProperty', float(encoded.frames))
    .remove('CookedSpectralTimeData').remove('FrequenciesToAnalyze');
  properties.tail = Buffer.concat([prefix, int(parts.length), format, ...records]);
  properties.finish();
  const built = pkg.build(), start = parse(built.ua).summary.bulkDataStart;
  if (start !== built.ua.length + built.ue.length - 4) throw Error('Unexpected BulkDataStartOffset for a streamed wave');

  // Offsets follow the final layout: the inline payload's absolute position, streamed ones relative to BulkDataStartOffset.
  const placed = load(built.ua, built.ue), we = placed.exports[0], ue = Buffer.from(built.ue);
  audio.chunks(placed.body, we.propsEnd, we.offset + we.size, placed.names.indexOf('OPUS')).list.forEach((c, i) =>
    ue.writeBigInt64LE(BigInt(i === 0 ? c.inlineAt : (i - 1) * audio.STREAM_CHUNK - start), c.at + 16 - built.ua.length));
  const ubulk = Buffer.concat(parts.slice(1).map(part => Buffer.concat([part, Buffer.alloc(audio.STREAM_CHUNK - part.length)])));
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  fs.writeFileSync(outBase + '.uasset', built.ua); fs.writeFileSync(outBase + '.uexp', ue);
  // Music short enough for the inline chunk has no .ubulk, as in a native cook.
  if (ubulk.length) fs.writeFileSync(outBase + '.ubulk', ubulk);
  return { path: packagePath, seconds: encoded.frames / encoded.rate, channels: encoded.channels, rate: encoded.rate, chunks: parts.length, bytes: parts.reduce((n, p) => n + p.length, 0) };
}

/** The wave players and delays of a native 13.40 cue, in soundShape's terms (export indices are 1-based). */
function nativeSoundGraph(loaded) {
  const value = (e, name) => e.props.find(p => p.name === name);
  const players = [], delays = [];
  loaded.exports.forEach((e, i) => {
    if (e.className === 'SoundNodeWavePlayer') {
      const pointer = value(e, 'SoundWaveAssetPtr');
      players.push({ node: i + 1, index: i, wave: pointer && loaded.names[loaded.body.readInt32LE(pointer.valueAt)]?.split('.')[0], looping: !!value(e, 'bLooping')?.value });
    } else if (e.className === 'SoundNodeDelay') {
      const children = value(e, 'ChildNodes'), count = children ? loaded.body.readInt32LE(children.valueAt) : 0;
      delays.push({ index: i, min: value(e, 'DelayMin')?.value ?? 0, max: value(e, 'DelayMax')?.value ?? 0,
        children: Array.from({ length: count }, (_, k) => loaded.body.readInt32LE(children.valueAt + 4 + 4 * k)) });
    }
  });
  return { players, delays };
}

/** A native 13.40 emote cue of the sound's shape (its own sound class, concurrency and attenuation) that plays the
 *  ported waves. A sound played once reports its wave's `duration`; a cue with a loop never ends. */
function writeSoundCue({ templateBase, templatePath, packagePath, sound, duration, outBase }) {
  const pkg = Package13.read(templateBase), graph = nativeSoundGraph(load(pkg.ua, pkg.ue));
  const native = soundShape(templatePath, graph.players, graph.delays);
  if (native.kind !== sound.kind) throw Error(`${templatePath} plays a ${native.kind}, not the ${sound.kind} of ${packagePath}`);
  if (sound.kind === 'oneShot' && !(duration > 0)) throw Error(`${packagePath}: a sound played once needs its wave's duration`);
  renameAsset(pkg, templatePath, packagePath);
  for (const role of ['intro', 'wave']) if (sound[role]) renameAsset(pkg, native[role], sound[role]);

  const root = new Properties(pkg).set('VolumeMultiplier', 'FloatProperty', float(sound.volume));
  if (sound.kind === 'oneShot') root.set('Duration', 'FloatProperty', float(duration));
  if (sound.kind === 'introLoop') root.set('Duration', 'FloatProperty', float(LOOPING_DURATION + sound.delay));
  root.finish();
  if (sound.kind === 'introLoop') new Properties(pkg, graph.delays[0].index).set('DelayMin', 'FloatProperty', float(sound.delay)).set('DelayMax', 'FloatProperty', float(sound.delay)).finish();

  const result = pkg.write(outBase), reread = load(result.ua, result.ue), waves = soundWaves(sound);
  for (const wave of waves) if (!reread.imports.some(i => i.className === 'SoundWave' && i.name === path.posix.basename(wave))) throw Error(`${packagePath} lost its reference to ${wave}`);
  const leftover = [templatePath, ...soundWaves(native)].map(p => path.posix.basename(p)).filter(leaf => result.names.some(n => n.includes(leaf)));
  if (leftover.length) throw Error(`${packagePath} still names its template's ${leftover.join(', ')}`);
  return { path: packagePath, kind: sound.kind, waves, volume: sound.volume, ...(sound.delay && { delay: sound.delay }), ...(duration && sound.kind === 'oneShot' && { duration }) };
}

module.exports = { readEmoteSound, soundShape, soundWaves, writeStreamedWave, writeSoundCue, SILENCE, LOOPING_DURATION };

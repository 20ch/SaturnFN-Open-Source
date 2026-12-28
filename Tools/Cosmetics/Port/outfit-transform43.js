'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { convertPackage } = require('./lib/package-convert');
const { Cursor, readStruct } = require('./lib/unversioned');
const { resolveImports } = require('./lib/zen-imports');
const { sequenceWriter } = require('./lobby-animations43');
const { plain, synthesize } = require('./outfit22');
const { TEMPLATES } = require('./emote');
const { encodeWav } = require('./lib/audio');
const { writeStreamedWave } = require('./music');
const { objectPath, write, nslocText } = require('./lib/collection');
const { serializeAssetBundles } = require('./asset-registry');

const STATE_NOTIFY = 'FortAnimNotifyState_CycleCharacterVariants';
const SOUND_NOTIFY = 'FortAnimNotifyState_EmoteSound';
const NATIVE_NOTIFY = '/Script/FortniteGame.FortAnimNotify_CycleCharacterVariants';
const MONTAGE_FIELDS = new Set(['Skeleton', 'SequenceLength', 'RateScale', 'BlendIn', 'BlendOut',
  'CompositeSections', 'SlotAnimTracks', 'BlendOutTriggerTime', 'bEnableAutoBlendOut', 'SyncGroup', 'SyncSlotIndex', 'Notifies']);
const LINK_FIELDS = new Set(['LinkedMontage', 'SlotIndex', 'SegmentIndex', 'LinkMethod', 'CachedLinkMethod',
  'SegmentBeginTime', 'SegmentLength', 'LinkValue', 'LinkedSequence']);
const RETURN_TAG = 'Cosmetics.Variant.Property.Stage2';
const packageOf = object => object.split('.')[0];
const className = e => e.className.split('.').pop();
const member = (properties, name) => properties.find(p => p.name === name)?.value;
const property = (name, field, value) => ({ name, field, value, index: 0 });
const named = (name, value) => property(name, { type: 'NameProperty' }, value);
const soft = (name, value) => property(name, { type: 'SoftObjectProperty' }, { assetPathName: value, subPathString: '' });
const tag = (name, value) => property(name, { type: 'StructProperty', struct: 'GameplayTag' }, {
  struct: 'GameplayTag', properties: [named('TagName', value)],
});
const structArray = (name, struct, values) => property(name, { type: 'ArrayProperty', inner: { type: 'StructProperty', struct } },
  values.map(properties => ({ struct, properties })));

function writeAssets(ctx, fileOf, target, converted) {
  if (Object.keys(converted.report.incompatible).length || converted.report.droppedSet.length)
    throw Error(target + ': incompatible transformation data ' + JSON.stringify(converted.report));
  for (const [extension, bytes] of [['.uasset', converted.uasset], ['.uexp', converted.uexp]])
    write(path.join(ctx.outputDir, fileOf(target, extension)), bytes);
}

function writeFoley(ctx, montage, { load, legacyOptions, fileOf, inPort, decodedAudio }) {
  const { mappings } = legacyOptions;
  const values = (item, e) => plain(readStruct(new Cursor(item.data, item.pkg.names, e.dataOffset), mappings, className(e)));
  const imports = resolveImports(montage.pkg).imports;
  const cueRefs = new Set(montage.pkg.exports.filter(e => className(e) === SOUND_NOTIFY).flatMap(e => {
    const { EmoteSound1P, EmoteSound3P } = values(montage, e);
    return [EmoteSound1P, EmoteSound3P].filter(Boolean);
  }));
  const work = path.join(ctx.workDir, 'outfit-transformation');
  const templatePath = '/Game/' + TEMPLATES.wave, waveTemplate = path.join(work, 'wave-template');
  for (const ext of ['.uasset', '.uexp']) fs.writeFileSync(waveTemplate + ext, ctx.tools.readTarget(fileOf(templatePath, ext)));
  return new Map([...cueRefs].map(index => {
    const cueImport = imports[-index - 1];
    const cue = load(cueImport.packagePath);
    if (cue.kind !== 'EmoteFoley') throw Error(cue.source + ': expected an EmoteFoley cue');
    const waves = new Map();
    for (const node of cue.pkg.exports.filter(e => className(e) === 'SoundNodeWavePlayer')) {
      const source = packageOf(values(cue, node).SoundWaveAssetPtr.assetPathName);
      if (waves.has(source)) continue;
      const wave = load(source);
      const encoded = encodeWav(path.join(decodedAudio, wave.main.name + '.wav'), path.join(work, wave.main.name + '.opus'));
      if (Math.abs(encoded.frames / encoded.rate - wave.values.Duration) > 0.05)
        throw Error(source + ': decoded waveform duration differs from the source');
      const target = inPort(source);
      waves.set(source, writeStreamedWave({ templateBase: waveTemplate, templatePath, packagePath: target,
        encoded, outBase: path.join(ctx.outputDir, fileOf(target, '')) }));
    }
    const target = inPort(cue.source);
    // The 43.11 strip flags carry an extra bit. Wave players also write a native hard reference after them.
    const nodeFlags = cursor => {
      if (cursor.u16() !== 5) throw Error(cue.source + ': unexpected cooked sound strip flags');
      return Buffer.from([1, 0]);
    };
    const converted = convertPackage({ source: cue.data, ...legacyOptions, allowUE5: true, tolerateUnresolved: true,
      retype: e => e === cue.main ? '/Script/Engine.SoundCue' : null,
      dropClasses: { FortSoundCueTemplateDefaults: true },
      rules: {
        EmoteFoley: properties => properties.filter(p => ['FirstNode', 'VolumeMultiplier', 'Duration'].includes(p.name)),
        SoundNodeWavePlayer: properties => {
          const source = packageOf(member(properties, 'SoundWaveAssetPtr').assetPathName);
          const wave = waves.get(source);
          if (!wave) throw Error(cue.source + ': unresolved Foley wave');
          return [soft('SoundWaveAssetPtr', objectPath(wave.path))];
        },
      }, tails: {
        EmoteFoley: nodeFlags,
        SoundNodeRandom: nodeFlags,
        SoundNodeWavePlayer: (cursor, { context }) => {
          const bytes = Buffer.concat([nodeFlags(cursor), Buffer.alloc(4)]);
          const source = context.resolved.imports[-cursor.i32() - 1]?.packagePath;
          const wave = waves.get(source);
          if (!wave) throw Error(cue.source + ': unresolved cooked Foley wave');
          bytes.writeInt32LE(context.importObject(objectPath(wave.path), '/Script/Engine.SoundWave'), 2);
          return bytes;
        },
      } });
    writeAssets(ctx, fileOf, target, converted);
    return [index, { cue: target, waves: [...waves.values()] }];
  }));
}

function transformationMetaTags(stage) {
  const container = { type: 'StructProperty', struct: 'GameplayTagContainer' };
  return property('MetaTags', { type: 'StructProperty', struct: 'CosmeticMetaTagContainer' }, {
    struct: 'CosmeticMetaTagContainer',
    properties: [property(stage === 'Stage2' ? 'MetaTagsToApply' : 'MetaTagsToRemove', container, { native: [RETURN_TAG] })],
  });
}

function buildOutfitTransformation(ctx, spec, { outfit, outfitPath, load, imported, visit, fileOf, inPort, legacyOptions, registry }) {
  const { id, icon, largeIcon, decodedAudio } = spec;
  const { values } = outfit;
  if (values.BuiltInEmotes?.length !== 1) throw Error('Expected one built-in emote on ' + outfit.source);
  const emote = load(imported(outfit, values.BuiltInEmotes[0]).packagePath);
  if (emote.main.name !== id ||
      packageOf(emote.values.RequiredEmoteParent.assetPathName) !== outfit.source)
    throw Error('Unexpected built-in outfit emote on ' + outfit.source);
  const montage = load(packageOf(emote.values.AnimationFemaleOverride.assetPathName));
  const sections = montage.values.CompositeSections;
  if (sections.length !== 2 || sections[0].SectionName !== 'Default' || sections[1].SectionName !== 'Return' ||
      montage.values.SlotAnimTracks.length !== 1) throw Error('Unexpected transformation montage sections: ' + montage.source);
  const clips = montage.values.SlotAnimTracks[0].AnimTrack.AnimSegments.map(a => imported(montage, a.AnimReference));
  if (clips.length !== 2) throw Error('Expected the forward and reverse transformation clips');
  const writeSequence = sequenceWriter(ctx, { load, imported, fileOf, inPort }, 'outfit-transformation');
  const sequences = clips.map(clip => writeSequence(load(clip.packagePath)));
  const sounds = decodedAudio ? writeFoley(ctx, montage, { load, legacyOptions, fileOf, inPort, decodedAudio }) : new Map();
  const notifies = new Set(montage.pkg.exports.flatMap((e, index) => className(e) === STATE_NOTIFY ? [index + 1] : []));
  const soundNotifies = new Set(montage.pkg.exports.flatMap((e, index) =>
    sounds.size && className(e) === SOUND_NOTIFY ? [index + 1] : []));
  if (notifies.size !== 2) throw Error('Expected both transformation notifications in ' + montage.source);
  const transitions = [];
  const droppedClasses = Object.fromEntries(montage.pkg.exports.map(className)
    .filter(name => name !== 'AnimMontage' && name !== STATE_NOTIFY && !(sounds.size && name === SOUND_NOTIFY)).map(name => [name, true]));
  const targetMontage = inPort(montage.source), definition = '/Game/Athena/Items/Cosmetics/Dances/' + id;
  const result = convertPackage({ source: montage.data, ...legacyOptions, allowUE5: true, tolerateUnresolved: true,
    substitutes: Object.fromEntries(clips.map((clip, index) => [clip.path, objectPath(sequences[index].sequence)])),
    dropClasses: droppedClasses, retype: e => className(e) === STATE_NOTIFY ? NATIVE_NOTIFY : null,
    rules: {
      AnimMontage: properties => properties.filter(p => MONTAGE_FIELDS.has(p.name)).map(p => {
        if (p.name !== 'Notifies') return p;
        return { ...p, value: p.value.filter(event => {
          const ref = member(event.properties, 'NotifyStateClass');
          return notifies.has(ref) || soundNotifies.has(ref);
        }) };
      }),
      AnimNotifyEvent: properties => {
        const state = member(properties, 'NotifyStateClass');
        if (soundNotifies.has(state)) return properties.filter(p => p.name !== 'bCanBeFilteredViaRequest');
        const link = member(properties, 'EndLink').properties;
        transitions.push({ export: state, time: member(link, 'LinkValue') });
        const removed = new Set(['Notify', 'NotifyStateClass', 'Duration', 'EndLink', 'EndTriggerTimeOffset', 'bCanBeFilteredViaRequest']);
        return [...properties.filter(p => !LINK_FIELDS.has(p.name) && !removed.has(p.name)),
          ...link.filter(p => LINK_FIELDS.has(p.name)),
          property('Notify', { type: 'ObjectProperty' }, state)];
      },
      CompositeSection: properties => properties.map(p => p.name === 'NextSectionName' ? { ...p, value: 'None' } : p),
      FortCosmeticVariantSwapData: properties => properties.map(p => p.name === 'ItemToManage' ? soft(p.name, objectPath(outfitPath)) : p),
      [SOUND_NOTIFY]: (properties, writer, context) => properties.map(p => {
        if (!['EmoteSound1P', 'EmoteSound3P'].includes(p.name) || !p.value) return p;
        const sound = sounds.get(p.value);
        if (!sound) throw Error(montage.source + ': unresolved Foley cue');
        return { ...p, value: { target: context.importObject(objectPath(sound.cue), '/Script/Engine.SoundCue') } };
      }),
    }, tails: { AnimMontage: cursor => cursor.take(16) } });
  if (transitions.length !== 2) throw Error(montage.source + ': expected both transformation events');
  writeAssets(ctx, fileOf, targetMontage, result);
  const animation = objectPath(targetMontage);
  const previews = [icon, largeIcon].map(p => {
    visit(p);
    return objectPath(inPort(p));
  });
  synthesize(ctx, definition, 'AthenaDanceItemDefinition', [
    soft('Animation', animation), soft('AnimationFemaleOverride', animation), soft('RequiredEmoteParent', objectPath(outfitPath)),
    property('bNeverPersisted', { type: 'BoolProperty' }, true), property('bHolsterWeapon', { type: 'BoolProperty' }, true),
    property('EmoteCooldownSecs', { type: 'FloatProperty' }, emote.values.EmoteCooldownSecs),
    property('DisplayName', { type: 'TextProperty' }, emote.values.ItemName),
    property('Description', { type: 'TextProperty' }, emote.values.ItemDescription),
    soft('SmallPreviewImage', previews[0]), soft('LargePreviewImage', previews[1]),
    structArray('MotageSelectionGroups', 'VariantSwapMontageData', [
      [tag('VariantMetaTagRequired', RETURN_TAG), named('MontageSectionName', 'Return')],
    ]),
  ], legacyOptions);
  registry.additions.push({ templateObjectPath: objectPath('/Game/Athena/Items/Cosmetics/Dances/EID_TnTina'),
    newObjectPath: objectPath(definition), tags: { DisplayName: nslocText(emote.values.ItemName),
      PrimaryAssetType: 'AthenaDance', ItemType: 'AthenaDance', bNeverPersisted: 'True',
      AssetBundleData: serializeAssetBundles({ AvatarDisplay: [animation] }) } });
  registry.dependencies.push({ packageName: definition, hard: [], soft: [targetMontage, outfitPath, ...previews.map(packageOf)] });
  return { definition, montage: targetMontage, sequences: sequences.map(s => s.sequence), transitions, sounds: [...sounds.values()] };
}

module.exports = { buildOutfitTransformation, transformationMetaTags };

'use strict';
// Emote port, 43.11 Windows (UE5 IoStore) → 13.40 Mac. The descriptor lists emote ids; the recipe follows each
// definition to the montages it plays (player and lobby, male and female), the definitions a synced emote starts on
// its partner, the sequences and sounds of those montages, the props they spawn (mesh, skeleton, material, textures,
// animation blueprint and the montage the prop plays) and the effects of their notifies. Everything is written
// under PORT_ROOT except the definitions, which keep the 13.40 dance path the locker and the probes load.
//
// What 13.40 cannot run is replaced explicitly, never silently:
// - MetaSound sources become native SoundCues of the same shape (loop, intro then loop, played once) on 13.40 OPUS
//   waves; the waves come from the RAD Audio streams decoded beforehand (`source.decodedAudio`, checked against the
//   source durations).
// - A blueprint notify (FN_TimedNiagaraNotify) becomes its native ancestor; its Niagara system, which the 13.40 VM
//   cannot run, is replaced by the native effect the descriptor chooses for it (`effects`).
// - A prop spawned on a bone 13.40 lacks is attached to the root when the source animation keeps that bone at a
//   constant offset from the root (the same place, checked on every frame).
// - Subobjects 13.40 has no class for (beat metadata, synced alignment) are left out, with their notify events.
const fs = require('node:fs'), path = require('node:path');
const runtime = require('./lib/runtime');
const { parsePackage } = require('./lib/zen'), { resolveImports, CONTENT_ROOTS } = require('./lib/zen-imports');
const { convertPackage, ImportTable } = require('./lib/package-convert');
const { Cursor, readStruct } = require('./lib/unversioned'), { loadTargetSchema } = require('./lib/target-schema');
const { NameTable, TaggedWriter } = require('./lib/tagged-writer'), { writeLegacyPackage } = require('./lib/legacy-writer');
const { load: loadTagged } = require('./lib/tagged'), { readBytecode, memorySize } = require('./lib/kismet');
const bp = require('./lib/blueprint'), tails = require('./lib/tails/ue5'), usmap = require('./lib/usmap');
const { readACLD } = require('./lib/animations'), audio = require('./lib/audio'), music = require('./music');
const { openCollection, TEMPLATES: EMOTE_TEMPLATES } = require('./emote'), { TEMPLATES: SKIN_TEMPLATES } = require('./skin');
const { plain, synthesize } = require('./outfit22'), { readDependencies } = require('./outfit43');
const { DEFINITION } = require('./lib/locker');
const { sequenceWriter } = require('./lobby-animations43');
const { objectPath, nslocText, write, writeRegistry } = require('./lib/collection');
const { serializeAssetBundles } = require('./asset-registry');
const { prepareOriginalEffects } = require('./effects43');

const PORT_ROOT = '/Game/SaturnFN/Emotes4311/';
const SOURCE_DANCES = '/BRCosmetics/Athena/Items/Cosmetics/Dances/', DANCES = '/Game/Athena/Items/Cosmetics/Dances/';
const MONTAGE_FIELDS = ['Animation', 'AnimationFemaleOverride', 'FrontEndAnimation', 'FrontEndAnimationFemaleOverride'];
const PARTNER_FIELDS = ['GroupEmoteToStartLeader', 'GroupEmoteToStartFollower', 'GroupEmoteToStartLeaderIfBothOwn', 'GroupEmoteToStartFollowerIfBothOwn'];
// 43.11 fields copied as they are: 13.40 has each of them with the same type.
const COPIED_FIELDS = ['bMovingEmote', 'bMoveForwardOnly', 'bMoveFollowingOnly', 'WalkForwardSpeed', 'bGroupEmote', 'bGroupAnimationSync',
  'bUseHighPreviewCamera', 'GroupEmotePositionOffset', 'PreviewLoops', 'PreviewLength', 'EmoteCooldownSecs', 'CustomDanceAbility'];
const TEXT_FIELDS = { ItemName: 'DisplayName', ItemShortDescription: 'ShortDescription', ItemDescription: 'Description' };
// 43.11 fields 13.40 lacks or this port leaves out (large body montages, loadout variants, item preview actor).
const LEFT_OUT_FIELDS = new Set(['AnimationOverrides', 'FrontEndAnimationOverrides', 'ItemVariants', 'StaticToTraversalBlendTime',
  'TraversalToStaticBlendTime', 'PreviewPawnRotationOffset', 'GroupEmotePositionOffsetTolerance', 'bLockGroupEmoteLeaderRotation',
  'ItemPreviewActorClass', 'DataList', 'Series']);
/** GroupEmoteLeaderRotationYawOffset standing in for bLockGroupEmoteLeaderRotation, which 13.40 lacks. 43.11 keeps the
 *  leader's heading and places the follower at `offset` from it; 13.40 first turns the leader to the follower, who then
 *  could not walk through them to a place behind. Turned by this yaw, the leader already has the follower on that side. */
function lockedLeaderYaw(offset) {
  const yaw = -Math.atan2(offset?.y || 0, offset?.x || 0) * 180 / Math.PI;
  return yaw <= -180 ? yaw + 360 : yaw || 0;
}
const DROPPED_SUBOBJECTS = { BeatSyncedEmoteMetaData: true, FortAnimNotifyState_OnetimeSyncWithOffset: true, FortAnimNotifyState_SyncedEmoteAlign: true };
// Fields 13.40 lacks whose loss changes nothing a player sees on a single emote.
const TOLERATED_DROPS = /^(?:AnimMontage\.CommonTargetFrameRate|AnimNotifyEvent\.bCanBeFilteredViaRequest|FortAnimNotifyState_EmoteSound\.bEmoteLeaderOnly)$/;
// Effect notifies: the native class a replacement effect is played with, by the kind of notify (state or one-shot).
const EFFECT_NOTIFIES = {
  particleSystem: { state: 'AnimNotifyState_TimedParticleEffect', event: 'AnimNotify_PlayParticleEffect', field: 'PSTemplate', type: '/Script/Engine.ParticleSystem' },
  // The engine's timed notify: Fortnite's variant subclass attaches the system to the character mesh, where the effect's
  // skeletal mesh interfaces then miss the prop's sockets and bones.
  niagaraSystem: { state: 'AnimNotifyState_TimedNiagaraEffect', event: 'AnimNotify_PlayNiagaraEffect', field: 'Template', type: '/Script/Niagara.NiagaraSystem' },
};
const TEXTURE_FIELDS = ['AddressX', 'AddressY', 'ImportedSize', 'LightingGuid', 'CompressionSettings', 'LODGroup', 'SRGB', 'Filter', 'NeverStream'];
const PROP_ANIM_TEMPLATE = '/Game/Animation/Props/Silver_Trophy/Meshes/Silver_Trophy_Gadget_AnimBP';

const packageOf = object => object.split('.')[0];
const inPort = source => source.replace(/^\/(?:Game|BRCosmetics)\//, PORT_ROOT);
// Lobby copies of original effects (effects43.js `frontEnd`), same names in their own folder.
const frontEndPath = ported => ported.replace(PORT_ROOT, PORT_ROOT + 'FrontEnd/');
const className = e => e.className?.split('.').pop();
const property = (name, field, value) => ({ name, field, value, index: 0 });
const select = (properties, names) => properties.filter(p => names.includes(p.name));
const valueOf = (properties, name) => properties.find(p => p.name === name)?.value;
const soft = object => ({ assetPathName: object, subPathString: '' });

function fileOf(packagePath, extension = '.uasset') {
  const prefix = Object.keys(CONTENT_ROOTS).find(key => packagePath.startsWith(key));
  if (!prefix || packagePath.split('/').some(p => p === '..' || p === '.')) throw Error('Unsupported asset path ' + packagePath);
  return CONTENT_ROOTS[prefix] + packagePath.slice(prefix.length) + extension;
}

/** Reads 43.11 packages: their main export's properties (`values`) and resolved imports. */
function sourceReader(tools, mappings) {
  const assets = new Map();
  const load = source => {
    if (assets.has(source)) return assets.get(source);
    const data = tools.readSource(fileOf(source)), pkg = parsePackage(data);
    const main = pkg.exports.find(e => e.name === path.posix.basename(source));
    if (!main?.className?.startsWith('/Script/')) throw Error('Unresolved class for ' + source);
    const cursor = new Cursor(data, pkg.names, main.dataOffset);
    const item = { source, data, pkg, main, kind: className(main), values: plain(readStruct(cursor, mappings, className(main))), propertiesEnd: cursor.at };
    assets.set(source, item);
    return item;
  };
  const imported = (asset, reference) => {
    asset.imports ??= resolveImports(asset.pkg).imports;
    const entry = asset.imports[-reference - 1];
    if (!entry?.packagePath || !entry.className) throw Error(`${asset.source}: unresolved package import ${reference}`);
    return entry;
  };
  const bulkOf = source => Object.fromEntries(['ubulk', 'uptnl'].filter(ext => tools.hasSource(fileOf(source, '.' + ext)))
    .map(ext => [ext, tools.readSource(fileOf(source, '.' + ext))]));
  // A blueprint package, whose main export is its generated class (Name_C).
  const loadPackage = source => { const data = tools.readSource(fileOf(source)); return { source, data, pkg: parsePackage(data) }; };
  return { load, loadPackage, imported, bulkOf, mappings, tools };
}

/** A 43.11 blueprint class: the schemas that read its instances and its first ancestor 13.40 has natively. */
function blueprintClasses(source, schema13) {
  const known = new Map();
  return reference => {
    if (known.has(reference.packagePath)) return known.get(reference.packagePath);
    const read = p => { const data = source.tools.readSource(fileOf(p)), pkg = parsePackage(data); return { pkg, source: data, resolved: resolveImports(pkg) }; };
    const own = read(reference.packagePath), classes = bp.classSchemas(own.pkg, own.source, source.mappings, own.resolved);
    const all = [...classes, ...bp.dependencySchemas(classes, source.mappings, read)];
    let ancestor = all.find(c => c.name === reference.name)?.superName;
    while (ancestor && !schema13[ancestor]) ancestor = all.find(c => c.name === ancestor)?.superName;
    if (!ancestor) throw Error(`${reference.path}: no 13.40 ancestor`);
    const result = { name: reference.name, ancestor, structs: bp.registerSchemas(all, source.mappings, {}).mappings.structs };
    known.set(reference.packagePath, result);
    return result;
  };
}

/** Every package the emotes need, by kind, found by following the definitions. */
function planEmotes(descriptor, source, singleNodeProps = new Set(descriptor.singleNodeProps || [])) {
  const { load, imported } = source;
  const plan = { definitions: new Map(), montages: new Map(), sequences: new Set(), cues: new Set(), icons: new Set(), effects: new Set(),
    effectPaths: new Map(), props: new Map(), droppedActors: new Set() };
  // frontEnd: the lobby plays it (FrontEndAnimation*, or a prop montage such a montage spawns).
  const visitMontage = (p, role, frontEnd) => {
    if (plan.montages.has(p)) return;
    const montage = load(p);
    plan.montages.set(p, { path: p, role, frontEnd });
    montage.imports ??= resolveImports(montage.pkg).imports;
    for (const entry of montage.imports.filter(e => e?.packagePath)) {
      const kind = entry.className?.split('.').pop();
      if (kind === 'AnimSequence') plan.sequences.add(entry.packagePath);
      else if (kind === 'MetaSoundSource') plan.cues.add(entry.packagePath);
      else if (kind === 'NiagaraSystem') { plan.effects.add(entry.name); plan.effectPaths.set(entry.name, entry.packagePath); }
    }
    for (const e of montage.pkg.exports.filter(e => className(e) === 'FortAnimNotifyState_SpawnProp')) {
      const values = plain(readStruct(new Cursor(montage.data, montage.pkg.names, e.dataOffset), source.mappings, 'FortAnimNotifyState_SpawnProp'));
      if (values.ActorProp) plan.droppedActors.add(imported(montage, values.ActorProp).path);
      if (!values.SkeletalMeshProp) continue;
      const mesh = imported(montage, values.SkeletalMeshProp).packagePath;
      const prop = plan.props.get(mesh) || { mesh, animClasses: new Set() };
      plan.props.set(mesh, prop);
      if (values.SkeletalMeshPropAnimClass && !singleNodeProps.has(mesh))
        prop.animClasses.add(imported(montage, values.SkeletalMeshPropAnimClass).packagePath);
      if (values.SkeletalMeshPropAnimation) {
        const animation = imported(montage, values.SkeletalMeshPropAnimation);
        if (!animation.className.endsWith('.AnimMontage')) throw Error(`${p}: prop animation ${animation.path} is not a montage`);
        visitMontage(animation.packagePath, 'prop', frontEnd);
      }
    }
  };
  const queue = descriptor.emotes.map(e => SOURCE_DANCES + e.id);
  while (queue.length) {
    const p = queue.shift();
    if (plan.definitions.has(p)) continue;
    const definition = load(p), v = definition.values;
    if (definition.kind !== 'AthenaDanceItemDefinition') throw Error(`${p} is a ${definition.kind}, not an emote`);
    plan.definitions.set(p, definition);
    for (const field of PARTNER_FIELDS) if (v[field]) queue.push(imported(definition, v[field]).packagePath);
    for (const field of MONTAGE_FIELDS) if (v[field]?.assetPathName) visitMontage(packageOf(v[field].assetPathName), 'player', field.startsWith('FrontEnd'));
    // Icons live in the definition's item components (DataList), which 13.40 does not have: their names are listed.
    const icons = definition.pkg.names.filter(n => /^\/BRCosmetics\/UI\/.*\/T_Icon_Emotes_[^/]+$/.test(n));
    if (!!v.ItemName?.source !== (icons.length === 2)) throw Error(`${p}: an item needs its small and large icons (found ${icons.length})`);
    icons.forEach(icon => plan.icons.add(icon));
  }
  for (const effect of plan.effects) if (!descriptor.effects?.[effect]) throw Error(`The descriptor has no 13.40 replacement for the effect ${effect}`);
  for (const actor of plan.droppedActors) if (!descriptor.droppedActorProps?.includes(actor.split('.').pop()))
    throw Error(`A montage spawns the actor ${actor}; list it in droppedActorProps to leave it out`);
  return plan;
}

/** Bone `name` of a 43.11 skeleton: its index and its parent's. */
function sourceBone(skeleton, name) {
  const c = new Cursor(skeleton.data, skeleton.pkg.names, skeleton.propertiesEnd + 4);
  const bones = Array.from({ length: c.i32() }, () => [c.name(), c.i32()]);
  const index = bones.findIndex(([bone]) => bone === name);
  return index < 0 ? null : { index, parent: bones[index][1] };
}

/** Rebinds a prop spawned on a 43.11 bone 13.40 lacks to the skeleton root when every frame of the montage's
 *  animations keeps that bone at the authored offset's opposite from the root: the prop then sits at the root. */
function rootAttachment({ source, decoded, targetBones }) {
  return (properties, montage) => {
    const socket = valueOf(properties, 'SocketName'), offsetProperty = properties.find(p => p.name === 'LocationOffset');
    if (!socket || socket === 'None' || targetBones.has(socket.toLowerCase())) return properties;
    const offset = offsetProperty?.value?.native || { x: 0, y: 0, z: 0 };
    const clips = new Set(montage.values.SlotAnimTracks.flatMap(s => s.AnimTrack.AnimSegments.map(a => source.imported(montage, a.AnimReference).packagePath)));
    for (const clip of [...clips].map(source.load)) {
      const skeleton = source.load(source.imported(clip, clip.values.Skeleton).packagePath), bone = sourceBone(skeleton, socket);
      if (!bone || bone.parent !== 0) throw Error(`${montage.source}: ${socket} is not a child of the root`);
      const c = new Cursor(clip.data, clip.pkg.names, clip.propertiesEnd + 30), tracks = Array.from({ length: c.i32() }, () => c.i32());
      const track = tracks.indexOf(bone.index), data = readACLD(decoded(clip.main.name));
      if (track < 0 || tracks.length !== data.tracks) throw Error(`${clip.source}: no ${socket} track`);
      const expected = [0, 0, 0, 1, -offset.x, -offset.y, -offset.z, 1, 1, 1];
      for (let frame = 0; frame < data.frames; frame++) for (let i = 0; i < 10; i++) {
        const value = data.b.readFloatLE(16 + (frame * data.tracks + track) * 40 + i * 4);
        if (Math.abs((i === 3 ? Math.abs(value) : value) - expected[i]) > 1e-4) throw Error(`${clip.source}: ${socket} moves relative to the root`);
      }
    }
    return properties.map(p => p.name === 'SocketName' ? { ...p, value: 'root' }
      : p === offsetProperty ? { ...p, value: { ...p.value, native: { x: 0, y: 0, z: 0 } } } : p);
  };
}

/** Converts a montage a player or a prop plays (see the file comment for what is replaced). */
function convertMontage(ctx, item, { effects, blueprintClass, attach, legacyOptions, isPorted, singleNodeProps, frontEnd = false, frontEndEffects = {} }) {
  const { imports } = resolveImports(item.pkg), byId = new Map(item.pkg.imports.map((id, i) => [id, imports[i]]));
  const classImport = e => byId.get(e.cls);
  const isBlueprint = e => classImport(e)?.className === '/Script/Engine.BlueprintGeneratedClass';
  const nativeBlueprint = e => isBlueprint(e) && ctx.tools.hasTarget(fileOf(classImport(e).packagePath));
  const portedBlueprint = e => isBlueprint(e) && !nativeBlueprint(e) ? blueprintClass(classImport(e)) : null;
  const dropped = new Set(item.pkg.exports.flatMap((e, i) => DROPPED_SUBOBJECTS[className(e)] ? [i + 1] : []));
  const report = { effects: [], notifiesLeftOut: [] }, retyped = new Map();
  const mappings = { ...legacyOptions.mappings, structs: { ...legacyOptions.mappings.structs } };
  for (const e of item.pkg.exports) { const notify = portedBlueprint(e); if (notify) Object.assign(mappings.structs, notify.structs); }

  const rules = {
    // Montage metadata (beat sync) has no 13.40 class; the events of left-out notifies go with them.
    AnimMontage: properties => properties.filter(p => p.name !== 'MetaData').map(p => p.name !== 'Notifies' ? p : { ...p, value: p.value.filter(event => {
      const reference = [valueOf(event.properties, 'Notify'), valueOf(event.properties, 'NotifyStateClass')].find(r => r > 0);
      if (!dropped.has(reference)) return true;
      report.notifiesLeftOut.push(valueOf(event.properties, 'NotifyName'));
      return false;
    }) }),
    FortAnimNotifyState_SpawnProp: properties => {
      const mesh = imports[-valueOf(properties, 'SkeletalMeshProp') - 1]?.packagePath;
      // Use the same native single-node playback as the lobby with the prop montage still assigned.
      const singleNode = singleNodeProps.has(mesh);
      return attach(properties.filter(p => p.name !== 'ActorProp' && !(singleNode && p.name === 'SkeletalMeshPropAnimClass')), item);
    },
    FortAnimNotifyState_EmoteSound: (properties, writer, c) => properties.map(p => {
      if (!['EmoteSound1P', 'EmoteSound3P'].includes(p.name) || !p.value) return p;
      const sound = imports[-p.value - 1];
      if (!sound?.className?.endsWith('.MetaSoundSource')) throw Error(`${item.source}: ${p.name} is a ${sound?.className}`);
      return { ...p, value: { target: c.importObject(inPort(sound.path), '/Script/Engine.SoundCue') } };
    }),
    FloatCurve: properties => properties.map(p => p.name === 'CurveName'
      ? { ...p, name: 'Name', field: { type: 'StructProperty', struct: 'SmartName' }, value: { native: p.value } } : p),
  };
  for (const e of item.pkg.exports) {
    const notify = portedBlueprint(e);
    if (!notify) continue;
    rules[notify.name] = (properties, writer, c) => {
      // The effect an instance plays; for a notify class whose effect the build does not resolve (a prop's generic
      // spawn puff, in a container this port does not read), the class stands for it.
      const template = valueOf(properties, 'Template'), effect = (template < 0 && imports[-template - 1]?.name) || notify.name;
      // An original 43.11 system (effects43.js) is played from its place under the port root.
      const original = effects[effect]?.original && template < 0
        ? { niagaraSystem: (frontEnd && frontEndEffects[effect] ? frontEndPath : p => p)(inPort(imports[-template - 1].path)) } : null;
      if (effects[effect]?.original && !original) throw Error(`effects.${effect}: the notify ${c.export.name} names no system to port`);
      const choice = original || effects[effect], kind = Object.keys(choice || {}).find(k => EFFECT_NOTIFIES[k]);
      if (!kind) throw Error(`effects.${effect}: give a particleSystem, a niagaraSystem or "original": true`);
      const isState = /NotifyState/.test(notify.ancestor), nativeName = EFFECT_NOTIFIES[kind][isState ? 'state' : 'event'];
      const target = ctx.schema13[nativeName]?.properties, nativeClass = ctx.schema13[nativeName]?.path;
      if (!target) throw Error(`13.40 has no ${nativeName}`);
      retyped.set(c.export, nativeClass);
      report.effects.push({ notify: c.export.name, effect, [kind]: choice[kind], as: nativeClass });
      return properties.filter(p => p.name !== 'Template' && target[p.name]).concat(property(EFFECT_NOTIFIES[kind].field,
        { type: 'ObjectProperty' }, { target: c.importObject(choice[kind], EFFECT_NOTIFIES[kind].type) }));
    };
  }
  const structOf = e => nativeBlueprint(e) ? 'AnimNotifyState' : portedBlueprint(e)?.name ?? className(e);
  const substitutes = Object.fromEntries(imports.filter(r => r?.path && isPorted(r.packagePath)).map(r => [r.path, inPort(r.path)]));
  const converted = convertPackage({ source: item.data, ...legacyOptions, mappings, allowUE5: true, tolerateUnresolved: true, substitutes,
    rules, dropClasses: DROPPED_SUBOBJECTS, structOf, retype: e => retyped.get(e) ?? null, tails: { AnimMontage: c => c.take(16) } });
  const unexpected = converted.report.droppedSet.filter(key => !TOLERATED_DROPS.test(key));
  if (Object.keys(converted.report.incompatible).length || unexpected.length)
    throw Error(`${item.source}: incompatible montage fields ${JSON.stringify({ incompatible: converted.report.incompatible, dropped: unexpected })}`);
  const target = inPort(item.source);
  for (const [ext, data] of [['.uasset', converted.uasset], ['.uexp', converted.uexp]]) write(path.join(ctx.outputDir, fileOf(target, ext)), data);
  return { source: item.source, target, ...report, droppedFields: converted.report.droppedSet };
}

/** The prop's animation blueprint rebuilt as a native 13.40 graph: the root, its slots and the moving/still switch
 *  (13.40 runs no 43.11 property access), with the source blend durations. 43.11 derives it from FortPropAnimInstance,
 *  which no 13.40 prop uses and whose native update crashes on a spawned prop; it derives here from `instanceClass`
 *  (the native trophy prop's CustomCharacterPartAnimInstance), which reads the same bIsMoving2D from the owning pawn. */
function writePropAnimBlueprint(ctx, item, { mappings, schema13, instanceClass }) {
  const { pkg, data: source } = item, resolved = resolveImports(pkg);
  const sourceClass = pkg.exports[0].name, sourceCDO = pkg.exports.find(e => e.name === 'Default__' + sourceClass);
  const structName = index => index < 0 ? resolved.imports[-index - 1]?.name : pkg.exports[index - 1]?.name;
  const structures = [];
  // The class and the constant/mutable data structs it defines (the default object's properties use them).
  for (const e of [pkg.exports[0], ...pkg.exports.filter(e => className(e) === 'ScriptStruct')]) {
    const c = new Cursor(source, pkg.names, e.dataOffset); readStruct(c, mappings, className(e));
    if (c.u32() !== 0) throw Error(`${item.source}: unexpected ${e.name} layout`);
    const superIndex = c.i32(); for (let n = c.i32(); n--;) c.i32();
    structures.push({ name: e.name, superName: structName(superIndex), fields: Array.from({ length: c.i32() }, () => bp.readField(c)), structName });
  }
  const registered = bp.registerSchemas(structures, mappings, schema13), cdo = new Cursor(source, pkg.names, sourceCDO.dataOffset);
  const values = plain(readStruct(cdo, registered.mappings, sourceClass));
  const nodes = structures[0].fields.filter(f => f.name.startsWith('AnimGraphNode_')), kinds = nodes.map(f => structName(f.struct));
  if (kinds[0] !== 'AnimNode_Root' || kinds.slice(1).some(k => !['AnimNode_Slot', 'AnimNode_BlendListByBool'].includes(k)) || kinds.filter(k => k === 'AnimNode_BlendListByBool').length > 1)
    throw Error(`${item.source}: graph ${kinds.join(', ')} has no native form here`);
  if (structures[0].superName !== 'FortPropAnimInstance') throw Error(`${item.source}: derives from ${structures[0].superName}`);
  const ancestor = instanceClass, ancestorModule = schema13[ancestor]?.path?.split('.')[0];
  if (!ancestorModule) throw Error(`13.40 has no ${ancestor}`);
  const switchIndex = kinds.indexOf('AnimNode_BlendListByBool'), switchProperty = 'bIsMoving2D';
  const switchField = schema13[ancestor].properties[switchProperty];
  if (switchIndex > 0 && (!pkg.names.includes(switchProperty) || switchField?.type !== 'BoolProperty'))
    throw Error(`${item.source}: the switch is not driven by ${switchProperty}`);
  // The blend durations are in the graph handler data the source writes after the default object's properties
  // (a TArray<float> of the two poses).
  const handlerData = source.subarray(cdo.at, sourceCDO.dataOffset + sourceCDO.serialSize);
  const blendAt = switchIndex > 0 ? handlerData.indexOf(Buffer.from('02000000', 'hex')) : -1;
  const blendTimes = blendAt < 0 ? [0, 0] : [handlerData.readFloatLE(blendAt + 4), handlerData.readFloatLE(blendAt + 8)];
  if (switchIndex > 0 && (blendAt < 0 || blendTimes.some(t => !(t >= 0 && t < 5)))) throw Error(`${item.source}: unreadable blend durations`);

  const names = new NameTable(), imports = new ImportTable(names), core = '/Script/CoreUObject';
  const get = (module, kind, name) => imports.add(core, kind, imports.package(module), name);
  const classOf = (module, name) => get(module, 'Class', name), structOf = (module, name) => get(module, 'ScriptStruct', name);
  const defaultOf = (module, name) => imports.add(module, name, imports.package(module), 'Default__' + name);
  const blueprintClass = classOf('/Script/Engine', 'AnimBlueprintGeneratedClass'), blueprintDefault = defaultOf('/Script/Engine', 'AnimBlueprintGeneratedClass');
  const superClass = classOf(ancestorModule, ancestor), superDefault = defaultOf(ancestorModule, ancestor);
  const functionClass = classOf(core, 'Function'), functionDefault = defaultOf(core, 'Function'), within = classOf(core, 'Object');
  const skeletonSource = resolved.imports.find(r => r?.className === '/Script/Engine.Skeleton')?.packagePath;
  if (!skeletonSource) throw Error(`${item.source}: no skeleton`);
  const skeletonPath = inPort(skeletonSource);
  const skeleton = imports.add('/Script/Engine', 'Skeleton', imports.package(skeletonPath), path.posix.basename(skeletonPath));
  const sizes = { AnimNode_Root: 56, AnimNode_Slot: 80, AnimNode_BlendListByBool: 160, PoseLink: 24 };
  const nativeNodes = nodes.map((f, i) => ({ ...f, type: 'StructProperty', flags: 1, elementSize: sizes[kinds[i]], struct: structOf(schema13[kinds[i]].path.split('.')[0], kinds[i]) }));
  const field = (kind, name, value) => { const def = schema13[kind]?.properties?.[name]; if (!def) throw Error(kind + ' has no ' + name); return { name, field: def.field, value, index: 0 }; };
  const struct = (kind, data) => ({ struct: kind, properties: Object.entries(data).map(([name, value]) => field(kind, name, value)) });
  const pose = LinkID => struct('PoseLink', { LinkID });
  const handlers = switchIndex > 0 ? [struct('ExposedValueHandler', {
    BoundFunction: 'None', Function: 0, ValueHandlerNodeProperty: { path: [nodes[switchIndex].name], owner: 1 },
    CopyRecords: [struct('ExposedValueCopyRecord', {
      SourcePropertyName: switchProperty, SourceSubPropertyName: 'None', SourceArrayIndex: 0, bInstanceIsTarget: false,
      // A bit of a packed byte: copied as a bool, not as the byte it shares with other flags.
      CopyType: { raw: schema13.__enums.ECopyType.find(e => e.name === 'ECopyType::BoolProperty').value },
      DestProperty: { path: ['bActiveValue'], owner: nativeNodes[switchIndex].struct }, DestArrayIndex: 0, Size: 1,
      CachedSourceProperty: { path: [switchProperty], owner: superClass }, CachedSourceStructSubProperty: { path: [], owner: 0 } })] })] : [];
  // ECopyType is written by its 13.40 numbering (the source mappings may number it differently or lack it).
  const copyTypes = Object.fromEntries(schema13.__enums.ECopyType.map(e => [e.value, e.name]));
  const writer = new TaggedWriter({ names, mappings: { ...registered.mappings, enums: { ...registered.mappings.enums, ECopyType: copyTypes } },
    reference: i => i, schema: key => schema13[key]?.properties });
  const classProperties = struct('AnimBlueprintGeneratedClass', { TargetSkeleton: skeleton, EvaluateGraphExposedInputs: handlers });
  const defaults = { struct: sourceClass, properties: nodes.map((f, i) => {
    const node = values[f.name];
    const value = kinds[i] === 'AnimNode_Root' ? { Result: pose(node.Result.LinkID), Name: 'AnimGraph', Group: 'None' }
      : kinds[i] === 'AnimNode_Slot' ? { Source: pose(node.Source.LinkID), SlotName: node.SlotName, bAlwaysUpdateSourcePose: false }
        : { BlendPose: node.BlendPose.map(p => pose(p.LinkID)), BlendTime: blendTimes, bActiveValue: false };
    return { name: f.name, field: { type: 'StructProperty', struct: kinds[i] }, value: struct(kinds[i], value), index: 0 };
  }) };
  const int = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
  const map = { name: n => names.fname(n), object: i => i, bytecode: { name: n => names.fname(String(n)), object: i => i, field: r => r } };
  // The AnimGraph function only returns its pose: EX_Return EX_Nothing EX_EndOfScript.
  const code = Buffer.from([0x04, 0x0b, 0x53]), script = readBytecode(code);
  const resultField = { ...nativeNodes[0], name: 'AnimGraph', elementSize: sizes.PoseLink, propertyFlags: 384n, struct: structOf('/Script/Engine', 'PoseLink') };
  const native = (superStruct, children, fields, body = Buffer.alloc(0)) => bp.writeStructNative({ superStruct, children, fields, code: body,
    bytecode: readBytecode(body), memorySize: body.length ? memorySize(script, [0, body.length]) : 0 }, map);
  const classTail = Buffer.concat([native(superClass, [2], nativeNodes), int(1), names.fname('AnimGraph'), int(2), int(0x00840818), int(within),
    names.fname('Engine'), int(0), int(0), int(0), names.fname('None'), int(1), int(3)]);
  const functionTail = Buffer.concat([native(0, [], [resultField], code), int(0x0c400000), int(0), int(0)]);
  const tagged = (props, guid = true) => Buffer.concat([writer.writeStruct(props), Buffer.alloc(guid ? 4 : 0)]);
  const exported = [
    { name: sourceClass, classIndex: blueprintClass, superIndex: superClass, templateIndex: blueprintDefault, outerIndex: 0, flags: 9, isAsset: true,
      dependencies: [[], [skeleton], [blueprintClass, superClass, blueprintDefault], []], data: Buffer.concat([tagged(classProperties), classTail]) },
    { name: 'AnimGraph', classIndex: functionClass, superIndex: 0, templateIndex: functionDefault, outerIndex: 1, flags: 1, isAsset: false,
      dependencies: [[], [], [functionClass, functionDefault], [1]], data: Buffer.concat([names.fname('None'), int(0), functionTail]) },
    { name: sourceCDO.name, classIndex: 1, superIndex: 0, templateIndex: superDefault, outerIndex: 0, flags: 49, isAsset: false,
      dependencies: [[], [], [1, superDefault], []], data: tagged(defaults, false) },
  ];
  if (writer.droppedSet.size || writer.incompatible.size) throw Error(`${item.source}: ${JSON.stringify([...writer.droppedSet, ...writer.incompatible])}`);
  for (const e of exported) names.fname(e.name);
  const result = writeLegacyPackage({ template: ctx.tools.readTarget(fileOf(PROP_ANIM_TEMPLATE)), names: names.names, imports: imports.entries, exports: exported });
  const check = loadTagged(result.uasset, result.uexp);
  if (check.exports[2].props.map(p => p.name).join() !== nodes.map(f => f.name).join()) throw Error(`${item.source}: rewritten graph did not read back`);
  const target = inPort(item.source);
  for (const [ext, bytes] of [['.uasset', result.uasset], ['.uexp', result.uexp]]) write(path.join(ctx.outputDir, fileOf(target, ext)), bytes);
  return { source: item.source, target, instanceClass: ancestor, slots: nodes.filter((_, i) => kinds[i] === 'AnimNode_Slot').map(f => values[f.name].SlotName),
    switch: switchIndex > 0 ? { property: switchProperty, blendTimes } : null };
}

/** A MetaSound emote source as the native cue shape it plays: its waves, whether the loop waits for the intro and
 *  who hears it (music: the perspective its name gives; foley: everyone once, or third person in a loop). */
function soundOf(source, item) {
  const inputs = new Map(item.values.RootMetasoundDocument.RootGraph.Interface.Inputs.map(i => [i.Name, i.Defaults?.[0]?.Literal]));
  const foley = inputs.has('Foley.Sounds'), prefix = foley ? 'Foley' : 'Music';
  const wave = parameter => {
    const value = inputs.get(parameter)?.AsUObject;
    if (!value?.length) return null;
    if (value.length !== 1) throw Error(`${item.source}: ${parameter} picks among several waves`);
    return source.imported(item, value[0]).packagePath;
  };
  const intro = wave(prefix + '.Sounds'), loop = wave(prefix + '.Loop.Sounds');
  if (!intro && !loop) throw Error(`${item.source}: no wave`);
  return { kind: loop ? (intro ? 'introLoop' : 'loop') : 'oneShot', intro, loop, delayByIntro: !!inputs.get('DelayLoopByStart')?.AsBoolean?.[0],
    perspective: foley ? (loop ? '3P' : 'Both') : /_1p$/i.test(item.source) ? '1P' : '3P' };
}

/** Bone names of the native 13.40 player skeleton, lower-cased. */
function playerBones(tools) {
  const skeleton = '/Game/' + EMOTE_TEMPLATES.skeleton, pkg = loadTagged(tools.readTarget(fileOf(skeleton)), tools.readTarget(fileOf(skeleton, '.uexp')));
  const c = new Cursor(pkg.body, pkg.names, pkg.exports.find(e => e.className === 'Skeleton').propsEnd + 4), bones = new Set();
  for (let n = c.i32(); n--;) { bones.add(c.name().toLowerCase()); c.i32(); }
  return bones;
}

async function build(ctx) {
  const { descriptor: d, tools } = ctx;
  if (!Array.isArray(d.emotes) || !d.emotes.length || d.emotes.some(e => !/^EID_[A-Za-z0-9_]+$/.test(e?.id || ''))) throw Error('The descriptor needs emotes: [{ "id": "EID_…" }]');
  const { base, series } = openCollection(ctx);
  const { availablePackages, retained: inheritedLockerDefinitions } = readDependencies(d, name => DEFINITION.test(name));
  if (!base || !availablePackages.has(fileOf(series.path))) throw Error('The SaturnFN startup pak and series are required');
  const mappings = usmap.read(), schema13 = loadTargetSchema(path.resolve(runtime.root, d.target.schema));
  ctx.schema13 = schema13;
  const legacyOptions = { mappings, schema13, template: tools.readTarget(fileOf(SKIN_TEMPLATES.summary)) };
  const singleNodeProps = new Set(d.singleNodeProps || []);
  const source = sourceReader(tools, mappings), plan = planEmotes(d, source, singleNodeProps);
  for (const [kind, effect] of Object.entries(d.effects).flatMap(([, choice]) => Object.entries(choice).filter(([k]) => EFFECT_NOTIFIES[k])))
    if (!tools.hasTarget(fileOf(packageOf(effect)))) throw Error(`The ${kind} ${effect} is not in 13.40`);
  const originalSystems = new Map([...plan.effectPaths].filter(([name]) => d.effects[name]?.original));
  const ported = new Set([...plan.montages.keys(), ...plan.sequences, ...plan.cues, ...plan.icons]);
  const report = { emotes: [], effects: d.effects, droppedActorProps: [...plan.droppedActors] };
  const template = p => {
    const base = path.join(ctx.workDir, 'templates', p.replace(/^\/Game\//, ''));
    for (const ext of ['.uasset', '.uexp']) if (!fs.existsSync(base + ext)) write(base + ext, tools.readTarget(fileOf(p, ext)));
    return base;
  };
  const converted = (item, options) => {
    const result = convertPackage({ source: item.data, ...legacyOptions, allowUE5: true, ...options });
    if (Object.keys(result.report.incompatible).length || result.report.droppedSet.length)
      throw Error(`${item.source}: ${JSON.stringify({ incompatible: result.report.incompatible, dropped: result.report.droppedSet })}`);
    const target = inPort(item.source);
    for (const [ext, data] of [['.uasset', result.uasset], ['.uexp', result.uexp], ['.ubulk', result.ubulk]])
      if (data?.length) write(path.join(ctx.outputDir, fileOf(target, ext)), data);
    return target;
  };
  const substitutes = item => Object.fromEntries(resolveImports(item.pkg).imports.filter(r => r?.path && ported.has(r.packagePath)).map(r => [r.path, inPort(r.path)]));
  const texture = item => converted(item, { sourceBulk: source.bulkOf(item.source), tolerateUnresolved: true,
    dropClasses: { OodleTextureStorageProviderFactory: true }, rules: { Texture2D: properties => select(properties, TEXTURE_FIELDS) }, tails: { Texture2D: tails.texture } });

  console.log('Converting icons');
  report.icons = [...plan.icons].map(icon => texture(source.load(icon)));

  console.log('Converting props');
  report.props = [];
  for (const prop of plan.props.values()) {
    const mesh = source.load(prop.mesh), skeleton = source.load(source.imported(mesh, mesh.values.Skeleton).packagePath);
    const materials = resolveImports(mesh.pkg).imports.filter(r => r?.className === '/Script/Engine.MaterialInstanceConstant').map(r => source.load(r.packagePath));
    const parent = d.propMaterial?.parent, aliases = new Map(Object.entries(d.propMaterial?.parameters || {}));
    if (materials.length && (!parent || !aliases.size)) throw Error(`${prop.mesh}: give propMaterial.parent and parameters for its materials`);
    for (const p of [mesh.source, skeleton.source, ...materials.map(m => m.source), ...prop.animClasses]) ported.add(p);
    for (const material of materials) {
      for (const t of resolveImports(material.pkg).imports.filter(r => r?.className === '/Script/Engine.Texture2D' && r.packagePath.startsWith('/BRCosmetics/'))) {
        ported.add(t.packagePath);
        texture(source.load(t.packagePath));
      }
      // The 43.11 parent material is replaced by the native character master; its textures keep their roles.
      converted(material, { substitutes: substitutes(material), tolerateUnresolved: true, tails: { MaterialInstanceConstant: (cursor, { end }) => { cursor.at = end; return Buffer.alloc(0); } },
        rules: { MaterialInstanceConstant: (properties, writer, c) => {
          const textures = properties.find(p => p.name === 'TextureParameterValues');
          const kept = textures.value.flatMap(row => {
            const info = valueOf(row.properties, 'ParameterInfo'), name = aliases.get(valueOf(info.properties, 'Name'));
            return name ? [{ ...row, properties: row.properties.map(f => f.name === 'ParameterInfo' ? { ...f, value: { ...info, properties: info.properties.map(k => k.name === 'Name' ? { ...k, value: name } : k) } } : f) }] : [];
          });
          return [property('Parent', { type: 'ObjectProperty' }, { target: c.importObject(parent, '/Script/Engine.Material') }), { ...textures, value: kept }];
        } } });
    }
    const meshRules = {
      Skeleton: properties => select(properties, ['BoneTree', 'VirtualBoneGuid', 'VirtualBones', 'Sockets', 'SlotGroups']),
      SkeletalMesh: properties => [...select(properties, ['Skeleton', 'bHasVertexColors']), property('LODInfo',
        { type: 'ArrayProperty', inner: { type: 'StructProperty', struct: 'SkeletalMeshLODInfo' } }, valueOf(properties, 'SourceModels').map(model => ({
          struct: 'SkeletalMeshLODInfo', properties: select(model.properties, ['ScreenSize', 'LODHysteresis', 'LODMaterialMap', 'bAllowCPUAccess'])
            .map(p => p.name === 'ScreenSize' ? { ...p, value: { ...p.value, native: { cooked: 1, value: p.value.native.value } } } : p) })))],
    };
    for (const item of [skeleton, mesh]) converted(item, { sourceBulk: source.bulkOf(item.source), substitutes: substitutes(item), rules: meshRules,
      dropClasses: { AnimCurveMetaData: true, MorphTarget: true },
      tails: { Skeleton: tails.skeleton, SkeletalMesh: (c, o) => tails.mesh(c, { ...o, hasColors: !!mesh.values.bHasVertexColors }) } });
    const controllers = [...prop.animClasses].map(p => writePropAnimBlueprint(ctx, source.loadPackage(p),
      { mappings, schema13, instanceClass: d.propAnimInstance || 'CustomCharacterPartAnimInstance' }));
    report.props.push({ mesh: inPort(prop.mesh), skeleton: inPort(skeleton.source), materials: materials.map(m => inPort(m.source)), controllers });
  }

  console.log('Decoding and re-encoding animations');
  const writeSequence = sequenceWriter(ctx, { load: source.load, imported: source.imported, fileOf, inPort }, 'emote-sequences');
  report.sequences = [...plan.sequences].map(p => { const r = writeSequence(source.load(p)); return { name: r.name, frames: r.frames, droppedBones: r.droppedBones }; });

  console.log('Re-encoding the sounds as 13.40 OPUS cues');
  if (!d.source.decodedAudio) throw Error('source.decodedAudio: the directory of the decoded RAD Audio waves');
  const decodedAudio = path.resolve(runtime.root, d.source.decodedAudio);
  const sounds = [...plan.cues].map(p => ({ path: p, ...soundOf(source, source.load(p)) }));
  const waves = new Map(), opusDir = path.join(ctx.workDir, 'audio');
  fs.mkdirSync(opusDir, { recursive: true });
  for (const wave of new Set(sounds.flatMap(s => [s.intro, s.loop]).filter(Boolean))) {
    const item = source.load(wave), file = path.join(decodedAudio, item.main.name + '.wav');
    if (!fs.existsSync(file)) throw Error(`${wave}: decode its RAD Audio stream (lib/audio.js rada43) to ${file}`);
    const encoded = audio.encodeWav(file, path.join(opusDir, item.main.name + '.opus'));
    const seconds = encoded.frames / encoded.rate;
    if (item.values.Duration && Math.abs(seconds - item.values.Duration) > 0.05) throw Error(`${file} lasts ${seconds} s, the source ${item.values.Duration} s`);
    const templatePath = '/Game/' + EMOTE_TEMPLATES.wave;
    waves.set(wave, music.writeStreamedWave({ templateBase: template(templatePath), templatePath, packagePath: inPort(wave), encoded,
      outBase: path.join(ctx.outputDir, fileOf(inPort(wave), '')) }));
  }
  report.cues = sounds.map(s => {
    const name = EMOTE_TEMPLATES[s.kind + s.perspective], wave = s.loop || s.intro;
    if (!name) throw Error(`${s.path}: no native cue plays a ${s.kind} in ${s.perspective}`);
    const templatePath = '/Game/' + name, delay = s.kind === 'introLoop' && s.delayByIntro ? waves.get(s.intro).seconds : 0;
    music.writeSoundCue({ templateBase: template(templatePath), templatePath, packagePath: inPort(s.path), duration: waves.get(wave).seconds,
      sound: { kind: s.kind, wave: inPort(wave), volume: 1, ...(s.kind === 'introLoop' && { intro: inPort(s.intro), delay }) },
      outBase: path.join(ctx.outputDir, fileOf(inPort(s.path), '')) });
    return { path: inPort(s.path), kind: s.kind, perspective: s.perspective, delay };
  });

  if (originalSystems.size) {
    console.log('Converting the original effects');
    report.originalEffects = prepareOriginalEffects({ systems: originalSystems, settings: d.originalEffects, tools, mappings, schema13,
      outputDir: ctx.outputDir, fileOf, inPort, write, frontEndPath, convertTexture: p => { ported.add(p); return texture(source.load(p)); } });
  }

  console.log('Converting montages');
  const attach = rootAttachment({ source, targetBones: playerBones(tools), decoded: name => path.join(ctx.workDir, 'emote-sequences', name + '.decoded') });
  const blueprintClass = blueprintClasses(source, schema13);
  report.montages = [...plan.montages.values()].map(m => convertMontage(ctx, source.load(m.path),
    { effects: d.effects, blueprintClass, attach, legacyOptions, isPorted: p => ported.has(p), singleNodeProps,
      frontEnd: m.frontEnd, frontEndEffects: d.originalEffects?.frontEnd || {} }));

  console.log('Writing emote definitions');
  const registry = { additions: [], dependencies: [] }, cosmetics = [];
  const definitionPath = p => DANCES + path.posix.basename(p), schema = schema13.AthenaDanceItemDefinition.properties;
  const leaderYaws = new Map([...plan.definitions.values()].filter(i => i.values.GroupEmoteToStartLeader && i.values.GroupEmoteToStartFollower).map(i => {
    const [leader, follower] = ['GroupEmoteToStartLeader', 'GroupEmoteToStartFollower'].map(f => source.imported(i, i.values[f]).packagePath);
    return [leader, lockedLeaderYaw(plan.definitions.get(follower).values.GroupEmotePositionOffset)];
  }));
  for (const [p, item] of plan.definitions) {
    const v = item.values, id = path.posix.basename(p), target = definitionPath(p), persisted = !!v.ItemName?.source;
    const leaderYaw = v.bLockGroupEmoteLeaderRotation ? leaderYaws.get(p) : 0;
    const unknown = Object.keys(v).filter(k => !COPIED_FIELDS.includes(k) && !MONTAGE_FIELDS.includes(k) && !PARTNER_FIELDS.includes(k) && !TEXT_FIELDS[k] && !LEFT_OUT_FIELDS.has(k));
    if (unknown.length) throw Error(`${p}: fields ${unknown.join(', ')} have no conversion`);
    const icons = [...plan.icons].filter(i => item.pkg.names.includes(i)).sort((a, b) => a.length - b.length).map(i => objectPath(inPort(i)));
    const montages = MONTAGE_FIELDS.filter(f => v[f]?.assetPathName).map(f => [f, objectPath(inPort(packageOf(v[f].assetPathName)))]);
    const partners = PARTNER_FIELDS.filter(f => v[f]).map(f => [f, definitionPath(source.imported(item, v[f]).packagePath)]);
    synthesize(ctx, target, 'AthenaDanceItemDefinition', addImport => [
      ...COPIED_FIELDS.filter(f => f in v).map(f => property(f, schema[f].field, f === 'GroupEmotePositionOffset' ? { native: v[f] } : v[f])),
      ...(leaderYaw ? [property('GroupEmoteLeaderRotationYawOffset', schema.GroupEmoteLeaderRotationYawOffset.field, leaderYaw)] : []),
      ...montages.map(([f, object]) => property(f, { type: 'SoftObjectProperty' }, soft(object))),
      ...partners.map(([f, partner]) => property(f, { type: 'ObjectProperty' }, addImport(objectPath(partner), '/Script/FortniteGame.AthenaDanceItemDefinition'))),
      ...Object.entries(TEXT_FIELDS).filter(([f]) => v[f]).map(([f, name]) => property(name, { type: 'TextProperty' }, v[f])),
      ...(icons.length ? [property('SmallPreviewImage', { type: 'SoftObjectProperty' }, soft(icons[0])), property('LargePreviewImage', { type: 'SoftObjectProperty' }, soft(icons[1]))] : []),
      // A partner's half of a synced emote is never an item: no profile, locker or shop holds it.
      ...(persisted ? [property('Series', { type: 'ObjectProperty' }, addImport(objectPath(series.path), '/Script/FortniteGame.FortItemSeriesDefinition'))]
        : [property('bNeverPersisted', { type: 'BoolProperty' }, true)]),
    ], legacyOptions);
    const animations = montages.map(([, object]) => object);
    registry.additions.push({ templateObjectPath: objectPath('/Game/' + EMOTE_TEMPLATES.definition), newObjectPath: objectPath(target), tags: {
      ...(persisted && { DisplayName: nslocText(v.ItemName) }), PrimaryAssetType: 'AthenaDance', ItemType: 'AthenaDance',
      bNeverPersisted: persisted ? 'False' : 'True', AssetBundleData: serializeAssetBundles({ AvatarDisplay: animations }) } });
    registry.dependencies.push({ packageName: target, hard: [...(persisted ? [series.path] : []), ...partners.map(([, partner]) => partner)],
      soft: [...animations, ...icons].map(packageOf) });
    const traversal = { moving: !!v.bMovingEmote, forwardOnly: !!v.bMoveForwardOnly, walkSpeed: v.WalkForwardSpeed ?? null };
    report.emotes.push({ id, item: persisted, name: v.ItemName?.source || null, montages: Object.fromEntries(montages), partners: Object.fromEntries(partners), traversal });
    if (persisted) cosmetics.push({ templateId: 'AthenaDance:' + id, path: objectPath(target),
      name: { en: v.ItemName.source, fr: v.ItemName.source }, description: { en: v.ItemDescription?.source || '', fr: v.ItemDescription?.source || '' },
      // 43.11 leaves out a rarity equal to the item default, Uncommon (as the 17.40 port reads it).
      rarity: 'Uncommon', series: { id: series.id, path: objectPath(series.path), name: { en: series.name.en, fr: series.name.fr } },
      icon: icons[0], icons: { small: icons[0], large: icons[1] }, variants: [],
      source: { build: `Fortnite ${d.source.version} CL-${d.source.changelist}`, package: p, traversal } });
  }
  report.registry = writeRegistry(ctx, base, registry);
  const cosmeticManifest = { schemaVersion: 1, cosmetics };
  write(path.join(ctx.workDir, 'cosmetic-manifest.json'), JSON.stringify(cosmeticManifest, null, 2) + '\n');
  write(path.join(ctx.workDir, 'conversion-report.json'), JSON.stringify(report, null, 2) + '\n');
  return { cosmeticManifest, report, availablePackages, inheritedLockerDefinitions, shippedFiles: new Set(base.files.keys()) };
}

module.exports = { build, planEmotes, lockedLeaderYaw, rootAttachment, soundOf, PORT_ROOT, EFFECT_NOTIFIES };

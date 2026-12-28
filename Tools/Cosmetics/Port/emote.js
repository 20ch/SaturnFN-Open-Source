'use strict';
// Universal emote port, 17.40 Windows → 13.40 Mac. The descriptor only lists emote ids: everything else is read from
// the source build by following each emote's references — its definition, the montages it plays (male, female and
// lobby), their sequences and female additive corrections, the first- and third-person sounds (a music loop, an
// intro then a loop, or a sound played once) and their waves, and the icons. Traversal emotes keep their movement
// fields; a synced emote brings the definitions it starts. Each package is written at its source path on a native
// 13.40 template of the same class, and the emotes are added as a layer over the published SaturnFN cosmetics pak,
// so the items already shipped keep their files and registry entries.
const fs = require('node:fs'), path = require('node:path');
const { parsePackage } = require('./lib/zen'), { parse } = require('./lib/legacy');
const { applyBaseLayer } = require('./lib/layers'), { sourceImports } = require('./lib/montages');
const { readSourceAsset, buildDanceDefinition, DANCE_FIELDS } = require('./item-definition');
const { serializeAssetBundles } = require('./asset-registry');
const { readSeries, seriesTemplates, buildSeries } = require('./series');
const { objectPath, nslocText, sourceTexts, writeTexts, writeRegistry, write } = require('./lib/collection');
const { texture } = require('./art'), music = require('./music'), runtime = require('./lib/runtime');

/** Native 13.40 packages the converted ones are written on. "Out West" (EID_JulyBooks) has every part an emote can
 *  have: male and female montages with holster, retargeting and music notifies, an additive female correction,
 *  streamed 1P/3P music and both icons. Montages list their templates in order of preference: each takes the first
 *  that fits it (chooseMontageTemplate) — "Art Giant" has no retargeting notify, "Luchador" plays one cue in both
 *  perspectives. Each sound has the native cue of its shape and of the perspective the montage plays it in: "Out
 *  West" loops, "Triple Scoop" plays an intro then a delayed loop, "Breakdance" plays music once, and "Switch the
 *  Witch" plays once a sound both perspectives hear (17.40 EmoteFoley). A descriptor may override any of them. */
const TEMPLATES = Object.freeze({
  definition: 'Athena/Items/Cosmetics/Dances/EID_JulyBooks',
  montage: ['Animation/Game/MainPlayer/Emotes/JulyBooks/Emote_JulyBooks_CMM_M', 'Animation/Game/MainPlayer/Emotes/ArtGiant/ArtGiant_CMM_M',
    'Animation/Game/MainPlayer/Emotes/Luchador/Emote_Luchador_CMM_M'],
  femaleMontage: ['Animation/Game/MainPlayer/Emotes/JulyBooks/Emote_JulyBooks_CMF_M', 'Animation/Game/MainPlayer/Emotes/ArtGiant/ArtGiant_CMF_M',
    'Animation/Game/MainPlayer/Emotes/Luchador/Emote_Luchador_CMF_M'],
  sequence: 'Animation/Game/MainPlayer/Emotes/JulyBooks/Emote_JulyBooks_CMM',
  additiveSequence: 'Animation/Game/MainPlayer/Emotes/JulyBooks/Emote_JulyBooks_CMF',
  loop1P: 'Athena/Sounds/Emotes/July_Books/Emote_July_Books_Music_Cue',
  loop3P: 'Athena/Sounds/Emotes/July_Books/Emote_July_Books_Music_3P_Cue',
  introLoop1P: 'Athena/Sounds/Emotes/Triple_Scoop/Emote_Triple_Scoop_Music_Cue',
  introLoop3P: 'Athena/Sounds/Emotes/Triple_Scoop/Emote_Triple_Scoop_Music_3p_Cue',
  oneShot1P: 'Athena/Sounds/Emotes/Athena_Emote_Breakdance_Music_Cue',
  oneShot3P: 'Athena/Sounds/Emotes/Athena_Emote_Breakdance_Music_3P_Cue',
  oneShotBoth: 'Athena/Sounds/Emotes/Switch_The_Witch/Emote_Switch_The_Witch_Good_3P_Cue',
  wave: 'Athena/Sounds/Emotes/July_Books/Emote_July_Books_Loop',
  icon: 'UI/Foundation/Textures/Icons/Emotes/T-Icon-Emotes-E-JulyBooks',
  largeIcon: 'UI/Foundation/Textures/Icons/Emotes/T-Icon-Emotes-E-JulyBooks-L',
  skeleton: 'Characters/Player/Male/Male_Avg_Base/Fortnite_M_Avg_Player_Skeleton',
});
const DANCES = '/Game/Athena/Items/Cosmetics/Dances/';
// Classes the walk converts. A montage reference of any other class that 13.40 lacks stops the port with its name.
const CONVERTED = { AnimMontage: 'montages', AnimSequence: 'sequences', EmoteMusic: 'cues', EmoteMusic3P: 'cues', EmoteFoley: 'cues', SoundCue: 'cues', SoundWave: 'waves', Texture2D: 'icons' };
// 17.40 cue classes of the FortSoundCueTemplates plugin, which 13.40 does not have: their packages become SoundCues.
const CLASS_RENAMES = { EmoteMusic: 'SoundCue', EmoteMusic3P: 'SoundCue', EmoteFoley: 'SoundCue' };
// Classes whose montage template imports are renamed to the montage's own references (encodeMontage).
const REUSED_IMPORTS = ['AnimSequence', 'SoundCue'];
// Notify states 13.40 has natively, that a montage template may lack and that reference no other asset.
const APPENDABLE_NOTIFIES = new Set(['FortAnimNotifyState_EmoteRetargeting']);
const MONTAGE_FIELDS = ['Animation', 'AnimationFemaleOverride', 'FrontEndAnimation', 'FrontEndAnimationFemaleOverride'];
// The 17.40 string tables the definitions' texts come from.
const DEFAULT_LOCALIZATION = ['Fortnite_locchunk10', 'Fortnite'];

const content = p => p.replace(/^\/Game\//, '');
const packageOf = object => object.split('.')[0];
const assetPath = value => value?.assetPathName && value.assetPathName !== 'None' ? value.assetPathName : null;
const escapeRegex = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const isNativePackage = (ctx, p) => ctx.tools.targetCatalog().has('FortniteGame/Content/' + content(p) + '.uasset');
/** The 13.40 sound class a 17.40-only emote one is: 17.40 renamed Fort_DanceMusic* to Fort_Music_Emote* (same
 *  1P/3P split, the volume slider players set for emote music). Null when 13.40 has no class of that name. */
function soundClassTwin(ctx, packagePath) {
  const renamed = packagePath.replace('/Fort_Music_Emote', '/Fort_DanceMusic');
  return [renamed, renamed.replace(/_PSM$/, '')].find(p => p !== packagePath && isNativePackage(ctx, p)) || null;
}
/** A 17.40 cue converted as it is (lib/package-convert.js with the sound node tails): what it plays, its envelopes and
 *  random choices, its sound class and attenuation. `template` provides the package summary; `available(p)` says
 *  whether a package it references is native or ported here. */
function convertGenericCue(ctx, cue, { template, output, available }) {
  const { convertPackage } = require('./lib/package-convert'), { loadTargetSchema } = require('./lib/target-schema'), usmap = require('./lib/usmap');
  const { SOUND_TAILS } = require('./lib/sound-tails');
  const schema13 = loadTargetSchema(path.resolve(runtime.root, ctx.descriptor.target?.schema || 'Saved/Cosmetics/schema13/schema13-full.jsonl'));
  // Sound classes 13.40 has under their former names (soundClassTwin).
  const { parsePackage } = require('./lib/zen'), names = parsePackage(fs.readFileSync(cue.file)).names, substitutes = {};
  for (const p of names.filter(n => /^\/Game\/[^.]*Fort_Music_Emote/.test(n))) {
    const twin = soundClassTwin(ctx, p);
    if (twin) substitutes[p + '.' + path.posix.basename(p)] = twin + '.' + path.posix.basename(twin);
  }
  const result = convertPackage({ source: fs.readFileSync(cue.file), template: fs.readFileSync(template + '.uasset'), mappings: usmap.read(), schema13,
    tails: SOUND_TAILS, substitutes, targetHasPackage: p => available(p) || Object.keys(substitutes).some(s => s.startsWith(p + '.')) });
  if (Object.keys(result.report.incompatible).length) throw Error(`${cue.path}: ${Object.keys(result.report.incompatible).join(', ')} cannot change type`);
  write(output(cue.path) + '.uasset', result.uasset); write(output(cue.path) + '.uexp', result.uexp);
  if (result.ubulk.length) write(output(cue.path) + '.ubulk', result.ubulk);
  return { path: cue.path, generic: true, droppedSet: result.report.droppedSet };
}

/** Every source package the emotes need, by kind, found by following their references from the definitions. */
function planEmotes(ctx, ids) {
  const plan = { definitions: new Map(), montages: new Map(), sequences: new Map(), cues: new Map(), waves: new Map(), icons: new Map() };
  const file = p => path.join(ctx.sourceDir, content(p) + '.uasset');
  const isNative = p => ctx.tools.targetCatalog().has('FortniteGame/Content/' + content(p) + '.uasset');
  const extract = p => {
    if (!fs.existsSync(file(p)) && !ctx.extractSource(new RegExp('Content/' + escapeRegex(content(p)) + '\\.(?:uasset|uexp|ubulk|uptnl)$')).length) throw Error('Missing source package ' + p);
    return file(p);
  };
  const classOf = p => parsePackage(fs.readFileSync(extract(p))).exports[0].className.split('.').pop();
  const packagesUsedBy = p => parsePackage(fs.readFileSync(file(p))).names.filter(n => n.startsWith('/Game/') && !n.includes('.') && n !== p);

  function visit(p, role, from) {
    const className = classOf(p), kind = CONVERTED[className];
    if (!kind) throw Error(`${from} uses ${p} (${className}), which this port does not convert yet`);
    const known = plan[kind].get(p);
    if (known) { if (role) known.roles.add(role); return; }
    plan[kind].set(p, { path: p, file: file(p), className, roles: new Set(role ? [role] : []) });
    if (kind === 'montages') for (const used of packagesUsedBy(p)) if (!isNative(used)) visit(used, null, p);
    // A female additive correction names the male sequence it is applied on.
    if (kind === 'sequences') for (const used of packagesUsedBy(p)) if (!isNative(used) && classOf(used) === 'AnimSequence') visit(used, null, p);
    if (kind === 'cues') {
      // A cue of a shape the native emote cues cannot take (several sounds, envelopes, random choices) is converted as
      // it is (convertGenericCue): its graph is plain SoundCue nodes, its waves are re-encoded with the others.
      let sound = null;
      try { sound = music.readEmoteSound(file(p)); } catch (error) { if (!/this port converts|delay/.test(error.message)) throw error; }
      if (sound) { plan.cues.get(p).sound = sound; for (const wave of music.soundWaves(sound)) visit(wave, null, p); }
      else {
        plan.cues.get(p).generic = true;
        for (const used of packagesUsedBy(p).filter(u => !isNative(u))) {
          if (classOf(used) === 'SoundClass' && soundClassTwin(ctx, used)) continue;
          if (classOf(used) !== 'SoundWave') throw Error(`${p} uses ${used} (${classOf(used)}), which a converted cue cannot reference yet`);
          visit(used, null, p);
        }
      }
    }
  }

  const queue = ids.map(id => DANCES + id);
  while (queue.length) {
    const p = queue.shift();
    if (plan.definitions.has(p)) continue;
    const definition = readSourceAsset(extract(p));
    if (!definition.className.endsWith('.AthenaDanceItemDefinition')) throw Error(`${p} is a ${definition.className}, not an emote`);
    plan.definitions.set(p, { path: p, file: file(p), definition });
    for (const field of DANCE_FIELDS.SoftObjectProperty) { const asset = assetPath(definition.properties[field]); if (asset) visit(packageOf(asset), field, p); }
    // A synced emote names the definitions it starts on its partner: they are ported with it.
    for (const partner of packagesUsedBy(p).filter(n => n.startsWith(DANCES))) { extract(partner); queue.push(partner); }
  }
  return plan;
}

/** Gameplay tags the 13.40 build knows: its tag ini and tag tables, and the tags its own emotes use. */
function knownGameplayTags(ctx) {
  const tags = new Set(), isTag = n => /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/.test(n);
  for (const [file, item] of ctx.tools.targetCatalog()) {
    if (/Config\/(?:Default)?GameplayTags\.ini$|Config\/Tags\/[^/]+\.ini$/i.test(file)) for (const m of item.pak.extract(item.file).toString('utf8').matchAll(/Tag="([^"]+)"/g)) tags.add(m[1]);
    else if (/Content\/(?:Balance\/GameplayTags\/|Athena\/Items\/Cosmetics\/Dances\/EID_)[^/]+\.uasset$/i.test(file)) for (const n of parse(item.pak.extract(item.file)).names) if (isTag(n)) tags.add(n);
  }
  return tags;
}

// A cooked subobject is named after its class with a number (FortAnimNotifyState_EmoteSound_1).
const subobjectClass = name => name.replace(/_\d+$/, '');

/** Pairs a montage template's subobjects (`templateExports`, names) with the source's: by name, else by the class the
 *  name carries. Template subobjects the source lacks cannot be filled; source notify states the template lacks are
 *  appended only when 13.40 has them natively and they reference no asset. Returns encodeMontage's `subobjects`
 *  (template name → source name) and `appendExports`. */
function montageExports(meta, templateExports) {
  const unpaired = meta.exports.slice(1), subobjects = {}, missing = [];
  const take = test => { const i = unpaired.findIndex(test); return i < 0 ? null : unpaired.splice(i, 1)[0]; };
  for (const name of templateExports) {
    const source = take(e => e.name === name) || take(e => subobjectClass(e.name) === subobjectClass(name));
    if (source) subobjects[name] = source.name; else missing.push(name);
  }
  if (missing.length) throw Error(`${meta.name}: the montage template has subobjects the source lacks (${missing.join(', ')}); choose another template`);
  const appendExports = unpaired.map(e => {
    const [classPackage, className] = e.className.split('.');
    if (!APPENDABLE_NOTIFIES.has(className)) throw Error(`${meta.name}: notify ${e.name} (${e.className}) is not supported yet`);
    return { source: e.name, className, classPackage };
  });
  return { subobjects, appendExports };
}

/** The first montage template (`candidates`: { base, exports, imports }, in order of preference) the source fits: its
 *  subobjects pair with the source's (montageExports), and it imports no more sequences or cues (`imports`, counts by
 *  class) than the source references (`references`), so each template import becomes one of the montage's own and
 *  none keeps pointing at the template's assets. */
function chooseMontageTemplate(meta, candidates, references = {}) {
  const reasons = [];
  for (const candidate of candidates) {
    const surplus = REUSED_IMPORTS.filter(c => (candidate.imports?.[c] || 0) > (references[c] || 0));
    if (surplus.length) { reasons.push(`${path.basename(candidate.base)}: imports more ${surplus.join(' and ')} than the montage references`); continue; }
    try { return { ...candidate, ...montageExports(meta, candidate.exports) }; } catch (error) { reasons.push(`${path.basename(candidate.base)}: ${error.message}`); }
  }
  throw Error(`${meta.name} fits none of its montage templates — ${reasons.join(' / ')}`);
}

/** Converts the emotes `ids` into ctx.outputDir: icons, waves, sequences, cues, montages and definitions. Returns
 *  what they add to the files the cosmetics pak shares (keyed texts, registry records) and their catalog items. */
async function convertEmotes(ctx, { ids, templates: overrides = {}, series, seriesShipped }) {
  const templates = { ...TEMPLATES, ...overrides };
  const source = p => path.join(ctx.sourceDir, content(p)), target = p => path.join(ctx.targetDir, content(p));
  const output = p => path.join(ctx.outputDir, 'FortniteGame/Content', content(p));
  const report = { emotes: [], stages: {} };

  console.log('Extracting native templates and following the emotes through the 17.40 build');
  const templatePackages = [...Object.values(templates).flat(), ...(seriesShipped ? [] : seriesTemplates(series))];
  ctx.extractTarget(new RegExp('Content/(?:' + templatePackages.map(escapeRegex).join('|') + ')\\.(?:uasset|uexp|ubulk|uptnl)$', 'i'));
  for (const p of templatePackages) if (!fs.existsSync(target(p) + '.uasset')) throw Error('Missing native template: ' + p);
  ctx.extractSource(new RegExp('Content/' + escapeRegex(templates.skeleton) + '\\.uasset$'));
  const plan = planEmotes(ctx, ids);
  report.stages.plan = Object.fromEntries(Object.entries(plan).map(([kind, entries]) => [kind, [...entries.keys()]]));
  for (const entries of Object.values(plan)) for (const p of entries.keys())
    if (ctx.tools.targetCatalog().has('FortniteGame/Content/' + content(p) + '.uasset')) throw Error(`${p} exists in 13.40: a port never replaces a native package`);

  console.log('Converting icons');
  report.stages.icons = [...plan.icons.values()].map(icon => {
    texture({ templateBase: target(icon.roles.has('LargePreviewImage') ? templates.largeIcon : templates.icon), sourceAsset: icon.file, sourcePath: icon.path,
      outBase: output(icon.path), format: /PF_[A-Za-z0-9_]+/.exec(fs.readFileSync(icon.file).toString('latin1'))?.[0], srgb: true });
    return icon.path;
  });

  console.log('Re-encoding the music as streamed 13.40 OPUS');
  const scratch = path.join(ctx.workDir, 'music');
  report.stages.waves = [...plan.waves.values()].map(wave => music.writeStreamedWave({
    templateBase: target(templates.wave), templatePath: '/Game/' + templates.wave, packagePath: wave.path,
    encoded: ctx.tools.audio.encode(ctx.tools.audio.ogg17(wave.file), scratch, path.posix.basename(wave.path)), outBase: output(wave.path) }));

  console.log('Decoding ACL and writing native sequences and montages');
  const folders = [...new Set([...plan.montages.keys(), ...plan.sequences.keys()].map(p => path.dirname(source(p))))];
  const metadata = ctx.tools.metadata.animationMetadata({ assetDirectories: folders, skeletonFile: source(templates.skeleton) + '.uasset', outputFile: path.join(ctx.workDir, 'animation-metadata.json') });
  const animations = metadata.animations.filter(m => plan.montages.has(m.path) || plan.sequences.has(m.path));
  const isMontage = m => m.className.endsWith('.AnimMontage');
  const bone = ctx.tools.skeletons.compareSkeletons({ targetBase: target(templates.skeleton), sourceSkeleton: metadata.skeleton, sourceSkeletonFile: source(templates.skeleton) + '.uasset',
    metadata: animations, outDir: path.join(ctx.workDir, 'skeleton-check') });
  const decoded = path.join(ctx.workDir, 'decoded-acl');
  ctx.tools.decodeAnimations(animations, decoded);
  const importsOf = meta => sourceImports(meta, animations, [ctx.sourceDir]);
  report.stages.sequences = animations.filter(m => !isMontage(m)).map(m => {
    const additive = !!m.properties.AdditiveAnimType && m.properties.AdditiveAnimType !== 'AAT_None';
    const refPosePath = additive && m.properties.RefPoseSeq ? importsOf(m)[m.properties.RefPoseSeq]?.path : undefined;
    if (additive && m.properties.RefPoseSeq && !refPosePath) throw Error(`${m.name}: its additive base pose is not part of the port`);
    return ctx.tools.animations.convertSequence(m, path.join(decoded, m.name + '.acld'), output(m.path),
      { boneRemap: bone.boneRemap, refPosePath, templateBase: target(additive ? templates.additiveSequence : templates.sequence) });
  });

  // The music notify says which cue plays in first and third person: each cue gets the native cue of its shape and
  // perspective. A cue both perspectives play (a 17.40 EmoteFoley) keeps its attenuation and its plain emote class.
  const perspectives = new Map();
  for (const m of animations.filter(isMontage)) {
    const imports = importsOf(m);
    for (const values of Object.values(m.exportProperties)) for (const [field, perspective] of [['EmoteSound1P', '1P'], ['EmoteSound3P', '3P']]) {
      const cue = imports[values?.[field]]?.path;
      if (cue) perspectives.set(cue, new Set([...(perspectives.get(cue) || []), perspective]));
    }
  }
  const perspectiveOf = cue => {
    const heard = perspectives.get(cue.path);
    if (heard?.size === 2) return 'Both';
    return heard ? [...heard][0] : { EmoteMusic3P: '3P', EmoteFoley: 'Both' }[cue.className] || '1P';
  };
  const waveSeconds = new Map(report.stages.waves.map(w => [w.path, w.seconds]));
  report.stages.cues = [...plan.cues.values()].map(cue => {
    if (cue.generic) return convertGenericCue(ctx, cue, { template: target(templates.wave), output, available: p => isNativePackage(ctx, p) || plan.waves.has(p) });
    const perspective = perspectiveOf(cue), template = templates[cue.sound.kind + perspective];
    if (!template) throw Error(`${cue.path}: no native cue template plays a ${cue.sound.kind} in perspective ${perspective}`);
    return { ...music.writeSoundCue({ templateBase: target(template), templatePath: '/Game/' + template, packagePath: cue.path, sound: cue.sound,
      duration: waveSeconds.get(cue.sound.wave), outBase: output(cue.path) }), perspective, template: path.posix.basename(template) };
  });

  const female = p => [...plan.montages.get(p).roles].some(role => /Female/.test(role));
  const countByClass = classes => Object.fromEntries(REUSED_IMPORTS.map(c => [c, classes.filter(k => k === c).length]));
  const montageTemplate = t => {
    const header = parse(fs.readFileSync(target(t) + '.uasset'));
    return { base: target(t), exports: header.exports.slice(1).map(e => e.name), imports: countByClass(header.imports.map(i => i.className)) };
  };
  report.stages.montages = animations.filter(isMontage).map(m => {
    const references = new Map(Object.values(importsOf(m)).map(i => [i.path, CLASS_RENAMES[i.className] ?? i.className]));
    const chosen = chooseMontageTemplate(m, [templates[female(m.path) ? 'femaleMontage' : 'montage']].flat().map(montageTemplate), countByClass([...references.values()]));
    const result = ctx.tools.montages.encodeMontage(m, chosen.base, output(m.path), { metadata: animations, catalogRoots: [ctx.sourceDir],
      classRenames: CLASS_RENAMES, reuseTemplateImports: REUSED_IMPORTS, subobjects: chosen.subobjects, appendExports: chosen.appendExports });
    if (result.leftoverTemplateImports.length) console.warn(`${m.name} still imports ${result.leftoverTemplateImports.join(', ')} from its template`);
    return { name: m.name, path: m.path, template: path.basename(chosen.base), importsResolved: Object.keys(result.resolved).length };
  });

  console.log('Writing emote definitions');
  const knownTags = knownGameplayTags(ctx), seriesPath = series.path;
  const definitions = [...plan.definitions.values()].map(({ path: packagePath, file, definition }) => {
    const imports = sourceImports({ file }, [], [ctx.sourceDir]);
    const emoteImport = index => { const partner = imports[index]?.path; return partner && plan.definitions.has(partner) ? { path: partner } : null; };
    const built = buildDanceDefinition({ templateBase: target(templates.definition), source: definition, outBase: output(packagePath), packagePath, seriesPath, knownTags, emoteImport });
    return { packagePath, definition, report: built.report };
  });

  const keyed = definitions.flatMap(({ definition: { properties: p } }) => [p.DisplayName, p.ShortDescription, p.Description, p.ChatTriggerCommandName]).filter(t => t?.key);
  const montagesOf = p => MONTAGE_FIELDS.map(field => assetPath(p[field])).filter(Boolean);
  const registry = {
    additions: definitions.map(({ packagePath, definition: { properties: p } }) => ({ templateObjectPath: objectPath('/Game/' + templates.definition), newObjectPath: objectPath(packagePath), tags: {
      DisplayName: nslocText(p.DisplayName), PrimaryAssetType: 'AthenaDance', ItemType: 'AthenaDance', bNeverPersisted: p.bNeverPersisted ? 'True' : 'False',
      // The locker and the item preview load this bundle before they play the emote.
      AssetBundleData: serializeAssetBundles({ AvatarDisplay: montagesOf(p) }),
    } })),
    dependencies: definitions.map(({ packagePath, definition: { properties: p }, report: r }) => ({ packageName: packagePath, hard: [seriesPath, ...r.startsEmotes.map(s => s.path)],
      soft: [...montagesOf(p), assetPath(p.SmallPreviewImage), assetPath(p.LargePreviewImage)].filter(Boolean).map(packageOf) })),
  };

  // A definition the game never persists (the half of a synced emote its partner plays) ships in the pak and the
  // registry, but is not an item: no profile, locker or storefront ever holds it.
  const items = localized => definitions.flatMap(({ packagePath, definition: { name, properties: p }, report: r }) => {
    const icon = assetPath(p.SmallPreviewImage), largeIcon = assetPath(p.LargePreviewImage);
    const traversal = { moving: !!p.bMovingEmote, forwardOnly: !!p.bMoveForwardOnly, followingOnly: !!p.bMoveFollowingOnly, walkSpeed: p.WalkForwardSpeed ?? null };
    report.emotes.push({ id: name, name: localized(p.DisplayName), item: !p.bNeverPersisted, traversal, synced: { group: !!p.bGroupEmote, starts: r.startsEmotes }, droppedTags: r.droppedTags, notIn13: r.notIn13 });
    if (p.bNeverPersisted) return [];
    return { templateId: 'AthenaDance:' + name, path: objectPath(packagePath), name: localized(p.DisplayName), description: localized(p.Description),
      // An unversioned 17.40 package leaves out a rarity equal to the item definition's default, Uncommon.
      rarity: (p.Rarity || 'EFortRarity::Uncommon').split('::').pop(), series: { id: series.id, path: objectPath(seriesPath), name: { en: series.name.en, fr: series.name.fr } },
      ...(icon && { icon, icons: { small: icon, ...(largeIcon && { large: largeIcon }) } }), variants: [],
      source: { build: `Fortnite ${ctx.descriptor.source.version} CL-${ctx.descriptor.source.changelist}`, package: packagePath, traversal } };
  });
  // The packages this build writes: an outfit whose built-in emote is ported here finds it (skin.js planSkins).
  const packages = [plan.icons, plan.waves, plan.montages, plan.sequences, plan.cues, plan.definitions].flatMap(m => [...m.keys()]);
  return { keyed, registry, items, report, packages };
}

/** Applies the descriptor's base layer (the published pak) and reads the series: what every family builds on. */
function openCollection(ctx) {
  const d = ctx.descriptor;
  const base = d.base && applyBaseLayer({ pak: path.resolve(runtime.root, d.base.pak), sha256: d.base.sha256, outputDir: ctx.outputDir });
  const series = readSeries(d.series || 'saturnfn');
  const seriesShipped = !!base?.files.has('FortniteGame/Content/' + content(series.path) + '.uasset');
  return { base, series, seriesShipped, report: base ? { pak: d.base.pak, sha256: base.sha256, files: base.files.size } : null };
}

async function build(ctx) {
  const d = ctx.descriptor;
  if (!Array.isArray(d.emotes) || !d.emotes.length || d.emotes.some(e => !/^EID_[A-Za-z0-9_]+$/.test(e?.id || ''))) throw Error('The descriptor needs emotes: [{ "id": "EID_…" }]');
  const target = p => path.join(ctx.targetDir, content(p)), output = p => path.join(ctx.outputDir, 'FortniteGame/Content', content(p));
  const collection = openCollection(ctx), { base, series, seriesShipped } = collection;
  const emotes = await convertEmotes(ctx, { ids: d.emotes.map(e => e.id), templates: d.templates, series, seriesShipped });
  const report = { base: collection.report, emotes: emotes.report.emotes, stages: emotes.report.stages };

  console.log('Writing emote texts and registry entries');
  if (!seriesShipped) report.stages.series = buildSeries(series, { target, output });
  const texts = sourceTexts(ctx, d.source?.localization || DEFAULT_LOCALIZATION);
  const { untranslated, localize } = writeTexts(ctx, base, { keyed: emotes.keyed, texts, series: seriesShipped ? null : series });
  report.stages.untranslated = untranslated;
  report.stages.registry = writeRegistry(ctx, base, emotes.registry);

  const cosmeticManifest = { schemaVersion: 1, cosmetics: emotes.items(localize) };
  write(path.join(ctx.workDir, 'cosmetic-manifest.json'), JSON.stringify(cosmeticManifest, null, 2) + '\n');
  write(path.join(ctx.workDir, 'conversion-report.json'), JSON.stringify(report, null, 2) + '\n');
  // The base layer's packages shipped and were checked in game; the validator only judges what this layer adds.
  return { cosmeticManifest, report, shippedFiles: new Set(base?.files.keys()) };
}

module.exports = { build, convertEmotes, openCollection, planEmotes, montageExports, chooseMontageTemplate, knownGameplayTags, TEMPLATES, CLASS_RENAMES, REUSED_IMPORTS, DEFAULT_LOCALIZATION };

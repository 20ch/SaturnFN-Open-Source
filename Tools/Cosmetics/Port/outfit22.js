'use strict';
// Outfit compatibility recipe for 22.40: original geometry, mips and styles; native 13.40 rendering/animation.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const runtime = require('./lib/runtime'), { parsePackage } = require('./lib/zen'), { resolveImports, CONTENT_ROOTS } = require('./lib/zen-imports');
const { Cursor, readStruct } = require('./lib/unversioned'), { convertPackage, ImportTable } = require('./lib/package-convert');
const { NameTable, TaggedWriter } = require('./lib/tagged-writer'), { writeLegacyPackage } = require('./lib/legacy-writer');
const { loadTargetSchema } = require('./lib/target-schema'), usmap = require('./lib/usmap');
const tails = require('./lib/tails/ue5'), { openCollection, knownGameplayTags } = require('./emote');
const { sourceTexts, writeTexts, writeRegistry, write, objectPath, nslocText } = require('./lib/collection');
const { serializeAssetBundles } = require('./asset-registry'), { variantBundles, heroBundles, TEMPLATES } = require('./skin');
const { cosmeticInfo } = require('../../Lobby/cosmetic-variants'), { scanPak } = require('./lib/pak');
const { loadPakKey } = require('./lib/release-paks');
const { Package13 } = require('./lib/package13'), { parse: parseLegacy } = require('./lib/legacy');
const { configureRigidBody } = require('./lib/rigid-body13');
const fileOf = (p, extension = '.uasset') => {
  const root = Object.keys(CONTENT_ROOTS).find(root => p.startsWith(root));
  if (!root || p.split('/').includes('..')) throw Error('Unsupported outfit path ' + p);
  return CONTENT_ROOTS[root] + p.slice(root.length) + extension;
};
const plain = v => Array.isArray(v) ? v.map(plain) : v && typeof v === 'object' ? v.properties
  ? Object.fromEntries(v.properties.map(p => [p.name, plain(p.value)])) : 'native' in v ? v.native
    : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v;
const soft = v => v?.assetPathName && v.assetPathName !== 'None' ? v.assetPathName : null;
const property = (name, field, value) => ({ name, field, value, zero: false, index: 0 });
const softProperty = (name, value) => property(name, { type: 'SoftObjectProperty' }, { assetPathName: value, subPathString: '' });
const softArray = (name, values) => property(name, { type: 'ArrayProperty', inner: { type: 'SoftObjectProperty' } }, values.map(v => ({ assetPathName: v, subPathString: '' })));
// Marketing IDs and editor-only mesh reduction settings have no runtime equivalent in 13.40.
const OMITTED_PROPERTIES = new Set([
  'AthenaCharacterItemDefinition.BaseShotGridId', 'AthenaCharacterItemDefinition.VariantShotGridIds',
  'AthenaCharacterItemDefinition.ShotGridIds', 'SkeletalMeshOptimizationSettings.bMergeCoincidentVertBones',
  'SkeletalMeshLODInfo.MorphTargetPositionErrorTolerance',
]);

function source(ctx, p, mappings) {
  const data = ctx.tools.readSource(fileOf(p)), pkg = parsePackage(data), resolved = resolveImports(pkg);
  if (resolved.unresolved.length) throw Error(`${p}: unresolved imports ${resolved.unresolved.join(', ')}`);
  const exports = pkg.exports.map(e => ({ ...e, values: plain(readStruct(new Cursor(data, pkg.names, e.dataOffset), mappings, e.className.split('.').pop())) }));
  return { data, pkg, resolved, exports, main: exports.find(e => e.name === path.posix.basename(p)) || exports[0] };
}

function synthesize(ctx, p, kind, properties, { mappings, schema13, template }) {
  const names = new NameTable(), imports = new ImportTable(names), module = imports.package('/Script/FortniteGame');
  const cls = imports.add('/Script/CoreUObject', 'Class', module, kind), tmpl = imports.add('/Script/FortniteGame', kind, module, 'Default__' + kind);
  const references = [];
  const importObject = (object, type) => {
    const [objectPackage, objectName] = object.split('.'), [classPackage, className] = type.split('.');
    const target = imports.add(classPackage, className, imports.package(objectPackage), objectName);
    references.push(target);
    return { target };
  };
  const writer = new TaggedWriter({ names, mappings, reference: i => i, schema: n => schema13[n]?.properties, targetEnums: schema13.__enums });
  const fields = typeof properties === 'function' ? properties(importObject) : properties;
  const data = Buffer.concat([writer.writeStruct({ struct: kind, properties: fields }), Buffer.alloc(4)]); names.fname(path.posix.basename(p));
  const result = writeLegacyPackage({ template, names: names.names, imports: imports.entries,
    exports: [{ name: path.posix.basename(p), classIndex: cls, templateIndex: tmpl, outerIndex: 0, flags: 11, isAsset: true, data, dependencies: [[], references, [cls, tmpl], []] }] });
  for (const [ext, bytes] of [['.uasset', result.uasset], ['.uexp', result.uexp]]) write(path.join(ctx.outputDir, fileOf(p, ext)), bytes);
}

function cloneAnimation(ctx, templateObject, object, skeletonPath, { slot, poseAsset, rigidBody } = {}) {
  const from = templateObject.split('.')[0], to = object.split('.')[0];
  if (!ctx.tools.hasTarget(fileOf(from))) throw Error('Missing native animation template ' + from);
  const pkg = new Package13(ctx.tools.readTarget(fileOf(from)), ctx.tools.readTarget(fileOf(from, '.uexp')));
  if (!pkg.pkg.exports.some(e => e.className === 'AnimBlueprintGeneratedClass') || !pkg.names.some(n => n.includes('CopyPoseFromMesh')))
    throw Error('The native animation template must contain a CopyPoseFromMesh graph');
  const skeletons = pkg.pkg.imports.filter(i => i.className === 'Skeleton');
  if (skeletons.length !== 1) throw Error('The native animation template must have one skeleton');
  const imported = skeletons[0], oldPath = pkg.pkg.imports[-imported.outer - 1]?.name;
  if (!oldPath) throw Error('Invalid animation skeleton import');
  pkg.renameContaining(from, to); pkg.renameContaining(path.posix.basename(from), path.posix.basename(to));
  pkg.renameContaining(oldPath, skeletonPath); pkg.renameContaining(imported.name, path.posix.basename(skeletonPath));
  if (poseAsset) {
    const poses = pkg.pkg.imports.filter(i => i.className === 'PoseAsset');
    const pose = poses[0], posePackage = pose && pkg.pkg.imports[-pose.outer - 1]?.name;
    if (poses.length !== 1 || !posePackage) throw Error('Expected one native facial pose asset');
    pkg.rename(posePackage, poseAsset);
    pkg.rename(pose.name, path.posix.basename(poseAsset));
  }
  if (slot) {
    if (!pkg.names.includes('FaceSlot')) throw Error('Native animation template has no facial montage slot');
    pkg.rename('FaceSlot', slot);
  }
  if (rigidBody) configureRigidBody(pkg, rigidBody);
  const result = pkg.build();
  const check = parseLegacy(result.ua);
  if (!check.exports.some(e => e.name === path.posix.basename(to) + '_C') || !check.imports.some(i => i.name === skeletonPath))
    throw Error('Native animation alias lost its class name or skeleton import');
  if (poseAsset && !check.imports.some(i => i.name === poseAsset))
    throw Error('Native animation alias lost its facial pose import');
  if (rigidBody && !check.imports.some(i => i.name === rigidBody.physics))
    throw Error('Native animation alias lost its physics import');
  write(path.join(ctx.outputDir, fileOf(to)), result.ua); write(path.join(ctx.outputDir, fileOf(to, '.uexp')), result.ue);
  return { path: to, template: from, skeleton: skeletonPath };
}

async function build(ctx) {
  const d = ctx.descriptor;
  if (d.source?.version !== '22.40' || d.compatibility?.materials !== 'native-parent') throw Error('outfit22 requires source 22.40 and an explicit native-parent material policy');
  const { base, series } = openCollection(ctx), mappings = usmap.read(), schema13 = loadTargetSchema(path.resolve(runtime.root, d.target.schema));
  if (!base) throw Error('An outfit layer requires the published startup pak as its base');
  const availablePackages = new Set(), requiredPaks = [];
  for (const dependency of d.dependencies || []) {
    const file = path.resolve(runtime.root, dependency.pak), bytes = fs.readFileSync(file), sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (sha !== dependency.sha256) throw Error('Published dependency hash mismatch: ' + dependency.pak);
    const key = dependency.keyFile ? loadPakKey(path.resolve(runtime.root, dependency.keyFile), { create: false }).key : undefined;
    const pak = scanPak(bytes, { key, keep: () => false });
    for (const name of pak.files.keys()) if (name.endsWith('.uasset')) availablePackages.add(name);
    requiredPaks.push({ name: path.basename(file), sha256: sha, files: pak.files.size });
  }
  if (!availablePackages.has(fileOf(series.path))) throw Error('The published dependency must supply the existing SaturnFN series');
  const known = knownGameplayTags(ctx), droppedTags = new Set();
  const cache = new Map(), load = p => { if (!cache.has(p)) cache.set(p, source(ctx, p, mappings)); return cache.get(p); };
  const records = [], additions = [], dependencies = [], items = [], keyed = [], planned = new Set(), adaptations = [], generated = new Set(), animationAliases = new Map();
  const template = ctx.tools.readTarget(fileOf(TEMPLATES.summary));
  for (const skin of d.skins || []) {
    const p = '/Game/Athena/Items/Cosmetics/Characters/' + skin.id, definition = load(p), values = definition.main.values;
    const heroPath = definition.resolved.imports[-values.HeroDefinition - 1]?.packagePath;
    if (!heroPath || !values.BaseCharacterParts?.length) throw Error('22.40 outfit has no hero or base character parts');
    const parts = values.BaseCharacterParts.map(soft).filter(Boolean), specialization = '/Game/Athena/Heroes/Specializations/HS_' + skin.id;
    const meta = { skin, p, definition, heroPath, parts, specialization }; items.push(meta);
    function visit(packagePath) {
      if (planned.has(packagePath) || ctx.tools.hasTarget(fileOf(packagePath))) return;
      planned.add(packagePath);
      const entry = load(packagePath), kind = entry.main.className.split('.').pop();
      if (!['AthenaCharacterItemDefinition', 'FortHeroType', 'CustomCharacterPart', 'SkeletalMesh', 'Skeleton', 'MaterialInstanceConstant', 'Texture2D'].includes(kind))
        throw Error('Unsupported 22.40 outfit dependency: ' + kind + ' ' + packagePath);
      const v = entry.main.values, refs = [];
      if (kind === 'AthenaCharacterItemDefinition') refs.push(heroPath, ...parts.map(x => x.split('.')[0]));
      if (kind === 'FortHeroType') refs.push(...[v.SmallPreviewImage, v.LargePreviewImage].map(soft).filter(Boolean).map(x => x.split('.')[0]));
      if (kind === 'CustomCharacterPart') refs.push(...[v.SkeletalMesh, ...(v.MaterialOverrides || []).map(x => x.OverrideMaterial)].map(soft).filter(Boolean).map(x => x.split('.')[0]));
      if (kind === 'SkeletalMesh') refs.push(...entry.resolved.imports.filter(x => x?.className?.endsWith('.MaterialInstanceConstant') || x?.className?.endsWith('.Skeleton')).map(x => x.packagePath));
      if (kind === 'MaterialInstanceConstant') {
        const parent = entry.resolved.imports[-v.Parent - 1]?.packagePath;
        if (!parent || !ctx.tools.hasTarget(fileOf(parent))) throw Error('The material has no native 13.40 parent: ' + packagePath);
        refs.push(...(v.TextureParameterValues || []).map(t => entry.resolved.imports[-t.ParameterValue - 1]?.packagePath).filter(Boolean));
      }
      // Style swaps include their preview icons, materials and parameter textures.
      if (kind === 'AthenaCharacterItemDefinition') for (const n of entry.pkg.names) if (/^\/Game\/.+\.[^.]+$/.test(n)) {
        const target = n.split('.')[0]; if (/\/Materials\/|\/Textures\/|\/Textrues\/|\/Variants\//.test(target)) refs.push(target);
      }
      for (const ref of new Set(refs)) visit(ref);
    }
    visit(p);
    synthesize(ctx, specialization, 'FortHeroSpecialization', [softArray('CharacterParts', parts)], { mappings, schema13, template });
    planned.add(specialization); generated.add(specialization);
    for (const part of parts.map(x => x.split('.')[0])) {
      if (ctx.tools.hasTarget(fileOf(part))) continue;
      const entry = load(part), v = entry.main.values, data = entry.exports.find(e => e.name !== entry.main.name);
      const kind = data?.className.split('.').pop(), native = kind === 'CustomCharacterBodyPartData' ? d.compatibility.bodyAnimation : kind === 'CustomCharacterFaceData' ? d.compatibility.accessoryAnimation : null;
      const original = soft(data?.values.AnimClass);
      if (!native || !original) continue;
      const mesh = load(soft(v.SkeletalMesh).split('.')[0]), skeletonPath = mesh.resolved.imports[-mesh.main.values.Skeleton - 1]?.packagePath;
      if (!skeletonPath) throw Error('The outfit mesh must name its skeleton');
      const alias = cloneAnimation(ctx, native, original, skeletonPath);
      animationAliases.set(part, original); planned.add(alias.path); generated.add(alias.path); adaptations.push({ type: 'native-copy-pose-animation', ...alias });
    }
  }
  const isAvailable = p => planned.has(p) || ctx.tools.hasTarget(fileOf(p)) || availablePackages.has(fileOf(p));
  for (const p of planned) {
    if (generated.has(p)) continue;
    const entry = load(p), kind = entry.main.className.split('.').pop(), meta = items.find(x => x.p === p || x.heroPath === p);
    const stripFields = (properties, fields) => properties.filter(x => !fields.includes(x.name));
    const rules = {
      AthenaCharacterItemDefinition: (properties, writer, c) => [
        ...stripFields(properties, ['BaseCharacterParts', 'Series', 'FoleyLibraries', 'VariantChannelsToNeverSendToMCP']),
        property('Series', { type: 'ObjectProperty' }, { target: c.importObject(objectPath(series.path), '/Script/FortniteGame.FortItemSeriesDefinition') })],
      FortHeroType: properties => [...stripFields(properties, ['Specializations', 'FrontendAnimMontageIdleOverride']), softArray('Specializations', [objectPath(meta.specialization)])],
      CustomCharacterBodyPartData: properties => [...stripFields(properties, ['AnimClass']), softProperty('AnimClass', animationAliases.get(p))],
      CustomCharacterFaceData: properties => [...stripFields(properties, ['AnimClass']), softProperty('AnimClass', animationAliases.get(p))],
      SkeletalMesh: properties => stripFields(properties, ['PhysicsAsset', 'ShadowPhysicsAsset', 'PostProcessAnimBlueprint', 'MinQualityLevelLOD']),
      MaterialInstanceConstant: properties => [...stripFields(properties, ['bHasStaticPermutationResource', 'CachedReferencedTextures', 'StaticParameters', 'StaticParametersRuntime']),
        property('bHasStaticPermutationResource', { type: 'BoolProperty' }, false)],
    };
    for (const e of entry.exports) {
      const gather = v => {
        if (typeof v === 'string' && /^(?:Cosmetics\.|SoundLibrary\.)/.test(v) && !known.has(v)) droppedTags.add(v);
        else if (Array.isArray(v)) v.forEach(gather); else if (v && typeof v === 'object') Object.values(v).forEach(gather);
      }; gather(e.values);
    }
    const sourceBulk = {};
    for (const ext of ['ubulk', 'uptnl']) if (ctx.tools.hasSource(fileOf(p, '.' + ext))) sourceBulk[ext] = ctx.tools.readSource(fileOf(p, '.' + ext));
    const result = convertPackage({ source: entry.data, sourceBulk, template, mappings, schema13, rules,
      tails: { SkeletalMesh: tails.mesh, Skeleton: tails.skeleton, Texture2D: tails.texture, MaterialInstanceConstant: (c, { end }) => { c.at = end; return Buffer.alloc(0); } },
      targetHasPackage: isAvailable, droppedTags, allowUE5: true });
    if (Object.keys(result.report.incompatible).length) throw Error(`${p}: incompatible properties ${JSON.stringify(result.report.incompatible)}`);
    const unsupported = result.report.droppedSet.filter(field => !OMITTED_PROPERTIES.has(field));
    if (unsupported.length) throw Error(`${p}: unsupported properties ${unsupported.join(', ')}`);
    if (result.report.texts.length) { const header = parseLegacy(result.uasset); result.uasset.writeUInt32LE((header.summary.flags | 0x40000) >>> 0, header.summary.flagsAt); }
    for (const tag of result.report.gameplayTags) if (!known.has(tag) && !droppedTags.has(tag)) throw Error(`${p}: unknown gameplay tag ${tag}`);
    for (const [ext, bytes] of [['.uasset', result.uasset], ['.uexp', result.uexp], ['.ubulk', result.ubulk]]) if (bytes.length) write(path.join(ctx.outputDir, fileOf(p, ext)), bytes);
    keyed.push(...result.report.texts); records.push({ path: p, className: kind, bytes: result.uasset.length + result.uexp.length + result.ubulk.length, ...result.report });
    if (kind === 'MaterialInstanceConstant') adaptations.push({ package: p, type: 'native-parent-shaders', parent: entry.resolved.imports[-entry.main.values.Parent - 1]?.path, originalTextureParameters: entry.main.values.TextureParameterValues?.length || 0 });
  }
  for (const { skin, p, definition, heroPath, parts, specialization } of items) {
    const v = definition.main.values, hero = load(heroPath).main.values, variants = definition.exports.filter(e => e !== definition.main).map(e => e.values);
    const preview = variantBundles(variants), heroInfo = heroBundles({ ...hero, FrontendAnimMontageIdleOverride: null, Specializations: [{ assetPathName: objectPath(specialization) }] });
    additions.push({ templateObjectPath: objectPath(TEMPLATES.character), newObjectPath: objectPath(p), tags: {
      DisplayName: nslocText(v.DisplayName), PrimaryAssetType: 'AthenaCharacter', ItemType: 'AthenaCharacter', bNeverPersisted: 'False',
      AssetBundleData: serializeAssetBundles({ ...preview, AvatarDisplay: [objectPath(specialization)], ItemDetails: [objectPath(specialization)] }) } });
    additions.push({ templateObjectPath: objectPath(TEMPLATES.hero), newObjectPath: objectPath(heroPath), tags: { PrimaryAssetType: 'Hero', ItemType: 'Hero', bNeverPersisted: 'True', AssetBundleData: serializeAssetBundles(heroInfo.bundles) } });
    additions.push({ templateObjectPath: objectPath(TEMPLATES.specialization), newObjectPath: objectPath(specialization), tags: { AssetBundleData: serializeAssetBundles({ Server: parts, AvatarDisplay: parts }) } });
    for (const partPath of parts.map(x => x.split('.')[0])) {
      const values = load(partPath).main.values;
      additions.push({ templateObjectPath: objectPath(TEMPLATES.part), newObjectPath: objectPath(partPath), tags: { SkeletalMesh: soft(values.SkeletalMesh) || '',
        CharacterPartType: values.CharacterPartType?.name || 'Head', GenderPermitted: values.GenderPermitted?.name || 'Both', BodyTypesPermitted: values.BodyTypesPermitted?.name || 'All' } });
    }
    dependencies.push({ packageName: p, hard: [heroPath, series.path], soft: [] }, { packageName: heroPath, hard: [], soft: [specialization] }, { packageName: specialization, hard: [], soft: parts.map(x => x.split('.')[0]) });
    const out = path.join(ctx.outputDir, fileOf(p).replace(/\.uasset$/, ''));
    const info = cosmeticInfo(fs.readFileSync(out + '.uasset'), fs.readFileSync(out + '.uexp'));
    if (info.variants.length !== 1 || info.variants[0].owned.length !== 2) throw Error('Both original Polo Prodigy material styles must be present');
    skin.variants = info.variants;
  }
  const { localize, untranslated } = writeTexts(ctx, base, { keyed, texts: sourceTexts(ctx, d.source.localization), series: null });
  const registry = writeRegistry(ctx, base, { additions, dependencies });
  const cosmeticManifest = { schemaVersion: 1, cosmetics: items.map(({ skin, p, definition, heroPath }) => {
    const v = definition.main.values, hero = load(heroPath).main.values;
    return { templateId: 'AthenaCharacter:' + skin.id, path: objectPath(p), name: localize(v.DisplayName), description: localize(v.Description), rarity: v.Rarity?.name || 'Uncommon',
      series: { id: series.id, path: objectPath(series.path), name: { en: series.name.en, fr: series.name.fr } },
      icon: soft(hero.SmallPreviewImage), icons: { small: soft(hero.SmallPreviewImage), large: soft(hero.LargePreviewImage) }, variants: skin.variants,
      source: { build: 'Fortnite 22.40 CL-23070899', package: p } };
  }) };
  const report = { skins: cosmeticManifest.cosmetics.map(x => ({ id: x.templateId.split(':')[1], variants: x.variants })), packages: records,
    compatibility: { ...d.compatibility, adaptations, defaultLobbyPose: true, clothSimulation: 'native 13.40 animation; UE5 deformation rigs and Chaos simulation omitted' }, requiredPaks, registry, untranslated };
  write(path.join(ctx.workDir, 'conversion-report.json'), JSON.stringify(report, null, 2) + '\n');
  write(path.join(ctx.workDir, 'cosmetic-manifest.json'), JSON.stringify(cosmeticManifest, null, 2) + '\n');
  return { cosmeticManifest, report, availablePackages, shippedFiles: new Set(base.files.keys()) };
}
module.exports = { build, source, synthesize, cloneAnimation, plain };

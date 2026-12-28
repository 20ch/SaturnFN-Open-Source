'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const runtime = require('./lib/runtime');
const { parsePackage } = require('./lib/zen');
const { parse: parseLegacy } = require('./lib/legacy');
const { Package13 } = require('./lib/package13');
const { resolveImports, CONTENT_ROOTS } = require('./lib/zen-imports');
const { convertPackage } = require('./lib/package-convert');
const { Cursor, readStruct } = require('./lib/unversioned');
const { loadTargetSchema } = require('./lib/target-schema');
const { openCollection } = require('./emote');
const { objectPath, nslocText, write, writeRegistry } = require('./lib/collection');
const { serializeAssetBundles } = require('./asset-registry');
const { loadPakKey } = require('./lib/release-paks');
const { scanPak } = require('./lib/pak');
const { TEMPLATES } = require('./skin');
const { cosmeticInfo } = require('../../Lobby/cosmetic-variants');
const { cloneAnimation, plain, synthesize } = require('./outfit22');
const { readLobbyMontages, buildLobbyAnimations } = require('./lobby-animations43');
const { buildOutfitTransformation, transformationMetaTags } = require('./outfit-transform43');
const { facePoseRules } = require('./face-pose43');
const tails = require('./lib/tails/ue5');
const { legacyMorphTail } = require('./lib/tails/morph43');
const { physicsRules, physicsTail, bodyTail } = require('./lib/tails/physics43');
const usmap = require('./lib/usmap');
const { load: loadTagged } = require('./lib/tagged');
const { writeInlineTexture } = require('./lib/textures');
const { encodeDxt1, decodeDxt1 } = require('./lib/dxt');
const { superLevelColours, superLevelMip, glowColour, glowMip } = require('./lib/superlevel');
const { renameAsset } = require('./properties');
const { readValues } = require('./lib/tagged-values');

const CHARACTERS = 'Athena/Items/Cosmetics/Characters/';
const PORT_ROOT = '/Game/SaturnFN/DDLC/';
const MESH_PROPERTIES = ['Skeleton', 'bHasVertexColors', 'Sockets'];
const PART_PROPERTIES = ['GenderPermitted', 'BodyTypesPermitted', 'CharacterPartType', 'SkeletalMesh', 'AdditionalData', 'bAttachToSocket'];
const TEXTURE_PARAMETERS = new Map([['Color_Lit_Map', 'Diffuse'], ['Normals', 'Normals']]);
const BLACK_TEXTURE = '/Engine/EngineResources/Black.Black';
// A masked material whose opacity mask is zero, compiled for skeletal meshes: the hidden side of an element swap.
const INVISIBLE_MATERIAL = '/Game/Packages/Fortress_SharedMaterials/M_Invis.M_Invis';
const FLAT_NORMAL = '/Game/Packages/Fortress_SharedMaterials/Textures/FlatNormalBlue.FlatNormalBlue';
const BLACK_MASK = '/Game/Packages/Fortress_SharedMaterials/Textures/Black_MASK.Black_MASK';
// A native 13.40 sRGB texture with one inline 512x512 DXT1 mip: flat anime colours are cloned from it.
const FLAT_TEXTURE_TEMPLATE = '/Game/Athena/UI/Series/Art/DCU-Series/T_Ui_CreatorsCollab_Bg';
const FLAT_TEXTURE_SIZE = 512;
const packageOf = object => object.split('.')[0];
const partType = name => name === 'MiscOrTail' ? 'Charm' : name || 'Head';
const valueOf = (properties, name) => properties.find(p => p.name === name)?.value;
const select = (properties, names) => properties.filter(p => names.includes(p.name));
const property = (name, field, value) => ({ name, field, value, index: 0 });
const softValue = assetPathName => ({ assetPathName, subPathString: '' });
const soft = (name, value) => property(name, { type: 'SoftObjectProperty' }, softValue(value));
const object = (name, value) => property(name, { type: 'ObjectProperty' }, value);
const softArray = (name, values) => property(name, { type: 'ArrayProperty', inner: { type: 'SoftObjectProperty' } }, values.map(softValue));
const scalarField = { type: 'ArrayProperty', inner: { type: 'StructProperty', struct: 'ScalarParameterValue' } };
const textureField = { type: 'ArrayProperty', inner: { type: 'StructProperty', struct: 'TextureParameterValue' } };

const parameterInfo = name => property('ParameterInfo', { type: 'StructProperty', struct: 'MaterialParameterInfo' }, {
  struct: 'MaterialParameterInfo', properties: [
    property('Name', { type: 'NameProperty' }, name),
    property('Association', { type: 'EnumProperty', enum: 'EMaterialParameterAssociation', inner: { type: 'ByteProperty' } }, { raw: 2 }),
    property('Index', { type: 'IntProperty' }, -1),
  ],
});

function scalarParameter(name, value) {
  return { struct: 'ScalarParameterValue', properties: [parameterInfo(name), property('ParameterValue', { type: 'FloatProperty' }, value)] };
}
/** DXT1 pixels of one flat sRGB colour; colour is the linear { r, g, b } of a material vector. */
function flatPixels(colour, size = FLAT_TEXTURE_SIZE) {
  const srgb = c => { const v = Math.min(1, Math.max(0, c)); return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)); };
  const pixel = [srgb(colour.r), srgb(colour.g), srgb(colour.b), 255];
  const rgba = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) rgba.set(pixel, i * 4);
  return encodeDxt1(rgba, size, size);
}

function fileOf(packagePath, extension = '.uasset') {
  const prefix = Object.keys(CONTENT_ROOTS).find(key => packagePath.startsWith(key));
  if (!prefix || packagePath.split('/').some(p => p === '..' || p === '.')) throw Error('Unsupported asset path ' + packagePath);
  return CONTENT_ROOTS[prefix] + packagePath.slice(prefix.length) + extension;
}

function verifyConversion(source, { report }) {
  if (Object.keys(report.incompatible).length || report.droppedSet.length)
    throw Error(`${source}: incompatible properties ${JSON.stringify(report.incompatible)} / ${report.droppedSet.join(', ')}`);
}

const packageRefs = refs => [...new Set(refs.map(ref => ref?.assetPathName).filter(ref => ref && ref !== 'None').map(packageOf))];

// 43.11 style channels 13.40 has no gameplay tag for (an unknown tag loads as None and the style never applies),
// by default renamed to a 13.40 channel the outfit does not use; compatibility.channelTags overrides.
const CHANNEL_TAGS = { Outfit: 'Pattern' };

// skipped (an array): lenient mode. A channel 13.40 cannot show is listed there and left out instead of failing the
// outfit; the outfit keeps its other channels (none left: no styles).
function readStyles(item, fields, channelTags = CHANNEL_TAGS, particleChannels, skipped = null) {
  const parts = [], icons = [], materials = [], textures = [], channels = new Map(), indices = [], kinds = new Set();
  // hides: option name -> { channel, rows: [{ material, element, value }] } for the "Hide Element 01".."09" scalars
  // of the 43.00 anime shaders (see the element split in lib/tails/elements.js).
  const hides = new Map();
  for (const index of item.values.ItemVariants || []) {
    const entry = item.pkg.exports[index - 1], { kind, values } = fields(item, entry);
    if (kind === 'FortCosmeticPropertyVariant' && values.ProductTags?.length &&
        values.ProductTags.every(t => t.TagName === 'Product.Juno')) continue;
    const reject = reason => { if (!skipped) throw Error(reason); skipped.push({ kind, reason }); };
    // A particle channel converts when its options only retune materials (Yeat's On/Off); particle systems would not.
    // compatibility.particleStyleChannels "materials": the channel keeps its material changes and loses its particle
    // systems (13.40 character parts have no idle effect to swap).
    if (kind === 'FortCosmeticParticleVariant' && particleChannels !== 'materials' && (values.ParticleOptions || []).some(o =>
      o.VariantParticles?.length || o.VariantParticleParams?.length || o.InitialParticleSystemData?.length)) {
      reject('Unsupported particle style channel with particle systems on ' + item.source);
      continue;
    }
    const options = {
      FortCosmeticCharacterPartVariant: values.PartOptions,
      FortCosmeticMaterialVariant: values.MaterialOptions,
      FortCosmeticParticleVariant: values.ParticleOptions,
    }[kind];
    // Lenient: locked options are owned through the profile anyway, and the lobby takes the first option as default.
    if (!Array.isArray(options) || options.length < 2 || (!skipped &&
        (options.filter(o => o.bIsDefault).length !== 1 || !options.every(o => o.bStartUnlocked)))) {
      reject('Unsupported outfit style channel ' + kind + ' on ' + item.source);
      continue;
    }
    const sourceChannel = values.VariantChannelTag.TagName.split('.').pop(), channel = channelTags[sourceChannel] || sourceChannel;
    if (channels.has(channel)) { reject(`Style channel ${channel} is used twice on ${item.source}`); continue; }
    const name = o => o.CustomizationVariantTag.TagName.split('.').pop();
    indices.push(index);
    kinds.add(kind);
    channels.set(channel, { channel, active: name(options.find(o => o.bIsDefault) || options[0]), owned: [...new Set(options.map(name))] });
    for (const option of options) {
      const hideRows = (option.VariantMaterialParams || []).flatMap(row => (row.FloatParams || []).flatMap(param => {
        const element = /^Hide Element 0([1-9])$/.exec(param.ParamName)?.[1];
        return element ? (row.MaterialsToAlter || []).map(m => ({ material: packageOf(m.assetPathName), element: +element, value: param.Value })) : [];
      }));
      // Swap rows are added by option name: an option name in two channels is only allowed without hidden elements.
      const known = hides.get(name(option));
      if (known && (known.rows.length || hideRows.length)) throw Error(`Style option ${name(option)} hides elements in two channels on ${item.source}`);
      if (!known) hides.set(name(option), { channel, rows: hideRows });
      parts.push(...(option.VariantParts || []));
      icons.push(option.PreviewImage);
      for (const row of option.VariantMaterials || []) materials.push(row.MaterialToSwap, row.OverrideMaterial);
      for (const row of option.VariantMaterialParams || []) {
        if (!row.MaterialsToAlter?.length) continue; // The UE5-only colour preview tile has no outfit material.
        materials.push(...row.MaterialsToAlter);
        textures.push(...row.TextureParams.map(param => param.Value));
      }
    }
  }
  if (!channels.size) { if (skipped) return null; throw Error('Expected outfit styles on ' + item.source); }
  return { channels, indices, kinds, hides, parts: packageRefs(parts), icons: packageRefs(icons), materials: packageRefs(materials), textures: packageRefs(textures) };
}

function styleRules(inPort, partObject, transformation, channelTags = CHANNEL_TAGS, extraParts = new Map(), elementSwaps = new Map()) {
  const channelFields = ['VariantChannelName', 'VariantChannelTag'];
  const renameChannel = p => {
    if (p.name !== 'VariantChannelTag') return p;
    const tag = valueOf(p.value.properties, 'TagName'), channel = tag.split('.').pop();
    return channelTags[channel] ? { ...p, value: { ...p.value, properties: p.value.properties.map(k => k.name === 'TagName'
      ? { ...k, value: 'Cosmetics.Variant.Channel.' + channelTags[channel] } : k) } } : p;
  };
  const optionFields = ['VariantParts', 'VariantMaterials', 'VariantMaterialParams', 'PreviewImage', 'VariantName',
    'CustomizationVariantTag', 'bStartUnlocked', 'bIsDefault'];
  const optionName = properties => valueOf(valueOf(properties, 'CustomizationVariantTag').properties, 'TagName').split('.').pop();
  // Rows this converter adds already name their target (the element swaps below).
  const remap = value => value.assetPathName.startsWith('/Game/SaturnFN/') ? softValue(value.assetPathName) : softValue(inPort(value.assetPathName));
  const swapRow = ([from, to]) => ({ struct: 'MaterialVariants', properties: [soft('MaterialToSwap', from),
    property('MaterialOverrideIndex', { type: 'IntProperty' }, 0), soft('OverrideMaterial', to)] });
  // "Hide Element" scalars do nothing in 13.40: the groups they hide are split sections, swapped by elementSwaps.
  const withoutHides = row => ({ ...row, properties: row.properties.map(p => p.name !== 'FloatParams' ? p
    : { ...p, value: p.value.filter(param => !/^Hide Element \d\d$/.test(valueOf(param.properties, 'ParamName'))) }) });
  const option = properties => withSwaps(properties, select(properties, optionFields).flatMap(p => {
    if (p.name === 'VariantParts') return [{ ...p, value: p.value.map(part => softValue(partObject(packageOf(part.assetPathName)))) }];
    if (p.name === 'PreviewImage') return p.value.assetPathName === 'None' ? [] : [soft(p.name, inPort(p.value.assetPathName))];
    if (p.name !== 'VariantMaterialParams') return [p];
    const rows = p.value.flatMap(row => {
      const materials = valueOf(row.properties, 'MaterialsToAlter') || [];
      const params = select(row.properties, ['CascadeMaterialName', 'ColorParams', 'TextureParams', 'FloatParams']);
      return materials.map(material => withoutHides({ ...row, properties: [soft('MaterialToAlter', inPort(material.assetPathName)), ...params] }));
    }).filter(row => row.properties.some(p => /Params$/.test(p.name) && p.value?.length));
    return rows.length ? [{ ...p, value: rows }] : [];
  }));
  function withSwaps(properties, fields) {
    const swaps = elementSwaps.get(optionName(properties));
    if (!swaps?.length) return fields;
    const rows = swaps.map(swapRow), index = fields.findIndex(field => field.name === 'VariantMaterials');
    if (index < 0) return [...fields, property('VariantMaterials', { type: 'ArrayProperty', inner: { type: 'StructProperty', struct: 'MaterialVariants' } }, rows)];
    return fields.map((field, i) => i === index ? { ...field, value: field.value.concat(rows) } : field);
  }
  return {
    FortCosmeticCharacterPartVariant: properties => select(properties, [...channelFields, 'PartOptions']).map(renameChannel),
    FortCosmeticMaterialVariant: properties => select(properties, [...channelFields, 'MaterialOptions']).map(renameChannel),
    // 13.40 spells the option struct ParticlVariantDef; its material fields are those of MaterialVariantDef.
    FortCosmeticParticleVariant: properties => select(properties, [...channelFields, 'ParticleOptions']).map(renameChannel).map(p =>
      p.name !== 'ParticleOptions' ? p : { ...p, field: { ...p.field, inner: { ...p.field.inner, struct: 'ParticlVariantDef' } },
        value: p.value.map(option => ({ ...option, struct: 'ParticlVariantDef' })) }),
    ParticleVariantDef: option,
    ParticlVariantDef: option,
    PartVariantDef: properties => {
      const variant = optionName(properties), extra = extraParts.get(variant);
      const fields = option(properties);
      if (extra) {
        const index = fields.findIndex(field => field.name === 'VariantParts');
        const parts = softArray('VariantParts', extra.map(partObject));
        if (index < 0) fields.push(parts);
        else fields[index] = { ...fields[index], value: fields[index].value.concat(parts.value) };
      }
      return transformation ? [...fields, transformationMetaTags(variant)] : fields;
    },
    MaterialVariantDef: option,
    MaterialVariants: properties => select(properties, ['MaterialToSwap', 'OverrideMaterial', 'ComponentToOverride',
      'CascadeMaterialName', 'MaterialOverrideIndex']).map(p => /^(MaterialToSwap|OverrideMaterial)$/.test(p.name)
      ? { ...p, value: remap(p.value) } : p),
    MaterialTextureVariant: properties => properties.map(p => p.name === 'Value' ? { ...p, value: remap(p.value) } : p),
  };
}

function readDependencies(descriptor, keep = () => false) {
  const availablePackages = new Set(), retained = new Map();
  for (const spec of descriptor.dependencies) {
    const filename = path.resolve(runtime.root, spec.pak);
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
    if (sha256 !== spec.sha256) throw Error('Dependency hash mismatch ' + spec.pak);
    const key = loadPakKey(path.resolve(runtime.root, spec.keyFile), { create: false }).key;
    for (const [name, { data }] of scanPak(filename, { key, keep }).files) {
      if (name.endsWith('.uasset')) availablePackages.add(name);
      if (data) retained.set(name, data);
    }
  }
  return { availablePackages, retained };
}

function build(ctx) {
  const { descriptor, tools } = ctx;
  const compatibility = descriptor.compatibility;
  const root = descriptor.portRoot || PORT_ROOT;
  if (!/^\/Game\/SaturnFN\/[A-Za-z0-9_]+\/$/.test(root)) throw Error('Invalid outfit port root');
  const inPort = source => source.replace(/^\/(?:Game|BRCosmetics)\//, root);
  const nativeParts = new Map(Object.entries(compatibility.nativeParts || {}));
  const partObject = source => nativeParts.get(source) ?? objectPath(inPort(source));
  for (const object of nativeParts.values()) {
    if (!tools.hasTarget(fileOf(packageOf(object)))) throw Error('Missing native character part ' + object);
  }
  const outlineEnabled = compatibility.outlines !== false;
  const textureParameters = compatibility.textureParameters ? new Map(Object.entries(compatibility.textureParameters)) : TEXTURE_PARAMETERS;
  const { base, series } = openCollection(ctx);
  const { availablePackages } = readDependencies(descriptor);
  if (!base || !availablePackages.has(fileOf(series.path))) throw Error('The SaturnFN startup pak and series are required');
  const mappings = usmap.read();
  const schema13 = loadTargetSchema(path.resolve(runtime.root, descriptor.target.schema));
  const template = tools.readTarget(fileOf(TEMPLATES.summary));
  const legacyOptions = { mappings, schema13, template };
  const nativeMaterial = compatibility.material;
  const lashParent = compatibility.eyelashMaterial;
  const lashMaterials = new Map();
  const nativeMaterials = new Map();
  // compatibility.byGender: { Male: {...}, Female: {...} } overrides lobby table, animations, material and
  // copy-pose exclusions per outfit gender, so one layer can hold outfits of both genders.
  const genderBlocks = Object.values(compatibility.byGender || {});
  const materialParents = new Map();
  let skinCompatibility = compatibility;
  for (const material of new Set([nativeMaterial, ...genderBlocks.map(b => b.material).filter(Boolean),
    ...Object.values(compatibility.materialOverrides || {}), ...(lashParent ? [lashParent] : [])])) {
    const file = fileOf(packageOf(material));
    if (!tools.hasTarget(file)) throw Error('Missing native outfit material ' + material);
    const asset = parseLegacy(tools.readTarget(file)).exports.find(e => e.name === material.split('.')[1]);
    if (!['Material', 'MaterialInstanceConstant'].includes(asset?.className)) throw Error('Invalid native material parent ' + material);
    nativeMaterials.set(material, '/Script/Engine.' + asset.className);
  }
  const lobbyHeroOf = c => [
    soft('OverridePawnClass', c.lobbyPawn),
    soft('FrontEndAnimClass', c.lobbyAnimation),
    soft('DefaultMontageLookupTable', c.lobbyMontageTable),
  ];
  for (const c of [compatibility, ...genderBlocks.map(b => ({ ...compatibility, ...b }))])
    for (const { value } of lobbyHeroOf(c))
      if (!tools.hasTarget(fileOf(packageOf(value.assetPathName))))
        throw Error('Missing native lobby asset ' + value.assetPathName);
  // Match the native Athena hero key used to initialize movement and other gameplay attributes.
  const attributeInitKey = property('AttributeInitKey', { type: 'StructProperty', struct: 'FortAttributeInitializationKey' }, {
    struct: 'FortAttributeInitializationKey', properties: [
      property('AttributeInitCategory', { type: 'NameProperty' }, 'AthenaHero'),
      property('AttributeInitSubCategory', { type: 'NameProperty' }, 'Defaults'),
    ],
  });
  // The native default hero's tier, level caps and level/stat tables: with the key alone, attribute registration
  // applied nothing (walk speed 0), and the engine's HID_001 fallbacks only fill heroes without a key.
  const nativeHeroPath = '/Game/Athena/Heroes/HID_001_Athena_Commando_F';
  const nativeHeroPackage = loadTagged(tools.readTarget(fileOf(nativeHeroPath)), tools.readTarget(fileOf(nativeHeroPath, '.uexp')));
  const nativeHero = readValues(nativeHeroPackage, nativeHeroPackage.exports.find(e => e.name === path.posix.basename(nativeHeroPath)));
  const tierOf = name => {
    const entry = Object.entries(mappings.enums.EFortItemTier).find(([, n]) => n === name.split('::').pop());
    if (!entry) throw Error('Unknown hero tier ' + name);
    return { raw: Number(entry[0]), name: entry[1] };
  };
  const rowHandle = (name, struct, tableField, tableClass, addImport) => {
    const handle = nativeHero[name];
    if (!handle?.[tableField] || !handle.RowName) throw Error('Native hero has no ' + name);
    return property(name, { type: 'StructProperty', struct }, { struct, properties: [
      object(tableField, addImport(handle[tableField], tableClass)),
      property('RowName', { type: 'NameProperty' }, handle.RowName),
    ] });
  };
  const heroLevelData = addImport => [
    property('Tier', { type: 'EnumProperty', enum: 'EFortItemTier', inner: { type: 'ByteProperty' } }, tierOf(nativeHero.Tier)),
    property('MaxTier', { type: 'EnumProperty', enum: 'EFortItemTier', inner: { type: 'ByteProperty' } }, tierOf(nativeHero.MaxTier)),
    property('MaxLevel', { type: 'IntProperty' }, nativeHero.MaxLevel),
    rowHandle('LegacyStatHandle', 'DataTableRowHandle', 'DataTable', '/Script/Engine.DataTable', addImport),
    rowHandle('LevelToXpHandle', 'CurveTableRowHandle', 'CurveTable', '/Script/Engine.CurveTable', addImport),
    rowHandle('LevelToSacrificeXpHandle', 'CurveTableRowHandle', 'CurveTable', '/Script/Engine.CurveTable', addImport),
    rowHandle('RatingLookup', 'CurveTableRowHandle', 'CurveTable', '/Script/Engine.CurveTable', addImport),
  ];
  if (!Number.isInteger(nativeHero.MaxLevel)) throw Error('Native hero has no MaxLevel');
  const assets = new Map(), visited = new Set(), animationAliases = new Map(), meshOutlines = new Map(), outlineMaterials = new Map();
  const meshHiddenSlots = new Map(), sectionOutlines = new Map();
  // Element split (lib/tails/elements.js): mesh source -> Map<slot, groups>, and alias source -> { base, hidden }.
  const meshElements = new Map(), elementAliases = new Map(), elementChains = new Map();
  // SuperLevel tiers (see lib/superlevel.js): instance -> baked diffuse alias, alias -> { mask, colours }.
  const superLevelDiffuse = new Map(), superLevelTextures = new Map();
  const excludedBonesOf = c => Object.fromEntries(['Head', 'Body'].map(type => [
    type, new Map((c[type.toLowerCase() + 'CopyPoseExcludedBones'] || []).map(name => [name, 'saturnfn_' + name])),
  ]));
  const rigAliases = new Map(), facePoses = new Map();
  const specularMasks = new Set();
  const registry = { additions: [], dependencies: [] }, cosmetics = [], reports = [], transformations = [], rigidBodies = [];
  const registeredParts = new Set(); // parts shared by several skins are registered once
  const styleReports = [];
  const lobbyMontages = [], partMontages = new Map(), bodyIdles = new Map(), skeletonCurves = new Map();

  function fields(item, entry) {
    const cursor = new Cursor(item.data, item.pkg.names, entry.dataOffset);
    const kind = entry.className.split('.').pop();
    const values = plain(readStruct(cursor, mappings, kind));
    return { kind, values, propertiesEnd: cursor.at };
  }

  function load(source) {
    if (assets.has(source)) return assets.get(source);
    // A character part the partial 32.11 archive zero-filled is rebuilt from an intact part of the same type
    // (compatibility.partDonors: { part, mesh }) with its own name and skeletal mesh.
    const donor = compatibility.partDonors?.[source];
    let data, pkg, renameExports;
    try { data = tools.readSource(fileOf(source)); pkg = parsePackage(data); } catch (error) {
      if (!donor || !/Oodle|Zero-filled/.test(error.message)) throw error;
      data = tools.readSource(fileOf(donor.part)); pkg = parsePackage(data);
      const main = pkg.exports.find(e => e.name === path.posix.basename(donor.part));
      if (!main) throw Error('Missing main export in part donor ' + donor.part);
      renameExports = { [main.name]: path.posix.basename(source) };
      main.name = path.posix.basename(source);
      console.warn(`  ! ${source}: absent from the source build, rebuilt from ${donor.part}`);
    }
    const main = pkg.exports.find(e => e.name === path.posix.basename(source));
    if (!main?.className?.startsWith('/Script/')) throw Error('Unresolved class for ' + source);
    const item = { source, data, pkg, main, renameExports, ...fields({ data, pkg }, main) };
    if (renameExports) {
      if (item.kind !== 'CustomCharacterPart') throw Error('Part donor is not a character part: ' + donor.part);
      if (item.values.MaterialOverrides?.length) throw Error('Part donor has material overrides: ' + donor.part);
      item.partMesh = donor.mesh;
      item.values.SkeletalMesh = { ...item.values.SkeletalMesh, assetPathName: donor.mesh };
    }
    assets.set(source, item);
    return item;
  }

  function imported(asset, reference) {
    asset.imports ??= resolveImports(asset.pkg).imports;
    const entry = asset.imports[-reference - 1];
    if (!entry?.packagePath || !entry.className) throw Error(`${asset.source}: unresolved package import ${reference}`);
    return entry;
  }

  // 2021-2022 anime outfits (Naruto, Dragon Ball) draw their ink line as a mesh section whose material is an
  // M_AnimeOutline instance. 13.40 has no such shader: converted as is, the section covers the outfit with an
  // opaque default-textured shell. It is hidden; with outlines it is rebuilt as a reversed hull like the overlays.
  function isSectionOutline(material) {
    if (sectionOutlines.has(material)) return sectionOutlines.get(material);
    let result = false;
    for (let current = material, depth = 0; current && depth < 8; depth++) {
      if (/\/Anime_Master_Material\/M_AnimeOutline$/.test(current)) { result = true; break; }
      if (!current.startsWith('/BRCosmetics/') && !current.startsWith('/Game/Characters/')) break;
      const item = load(current);
      if (item.kind !== 'MaterialInstanceConstant') break;
      current = imported(item, item.values.Parent).packagePath;
    }
    sectionOutlines.set(material, result);
    return result;
  }
  function meshSlots(mesh) {
    const cursor = new Cursor(mesh.data, mesh.pkg.names, mesh.propertiesEnd);
    if (cursor.i32()) throw Error('Unexpected mesh object GUID on ' + mesh.source);
    return tails.readMeshMaterials(cursor).materials.map(slot => ({ ...slot,
      material: slot.reference ? imported(mesh, slot.reference).packagePath : null }));
  }

  // The 13.40 Diffuse takes the outfit's real colour. Anime masters (M_MASTER_AnimeShading) keep it in LitDiffuse and
  // leave Diffuse on /Engine/EngineMaterials/DefaultDiffuse (Beerus) or drop it (Uraraka); Jujutsu Kaisen uses Color_Lit_Map.
  const DIFFUSE_SOURCES = ['LitDiffuse', 'Color_Lit_Map', 'Diffuse'];
  // First value pick() finds on the instance or its instance parents (the 2023 anime defaults live in /Game/Global).
  function chainValue(item, pick) {
    for (let current = item, depth = 0; current && depth < 8; depth++) {
      const value = pick(current.values);
      if (value !== undefined) return value;
      if (current.kind !== 'MaterialInstanceConstant') break;
      const parent = imported(current, current.values.Parent);
      if (parent.className !== '/Script/Engine.MaterialInstanceConstant') break;
      current = load(parent.packagePath);
    }
    return undefined;
  }
  // The 2023 anime shader (One Piece hair) colours a part with the Color_Lit vector when UseColorLitMap is off;
  // its Color_Lit_Map is then a white placeholder.
  function flatColour(item) {
    if (item.kind !== 'MaterialInstanceConstant') return null;
    const useMap = chainValue(item, v => v.StaticParametersRuntime?.StaticSwitchParameters?.find(p => p.ParameterInfo.Name === 'UseColorLitMap')?.Value);
    if (useMap !== false) return null;
    return chainValue(item, v => v.VectorParameterValues?.find(p => p.ParameterInfo.Name === 'Color_Lit')?.ParameterValue) ?? null;
  }
  function textureMap(item) {
    const flat = flatColour(item);
    const rows = (item.values.TextureParameterValues || []).filter(row => row.ParameterValue && !(flat && row.ParameterInfo.Name === 'Color_Lit_Map'));
    const map = new Map(rows.filter(row => textureParameters.has(row.ParameterInfo.Name))
      .map(row => [row.ParameterInfo.Name, textureParameters.get(row.ParameterInfo.Name)]));
    const colour = DIFFUSE_SOURCES.find(name => rows.some(row => row.ParameterInfo.Name === name &&
      !imported(item, row.ParameterValue).packagePath.startsWith('/Engine/')));
    if (colour) {
      for (const [name, target] of map) if (target === 'Diffuse') map.delete(name);
      map.set(colour, 'Diffuse');
    }
    return map;
  }

  function inheritedMaterial(item) {
    if (!compatibility.inheritMaterials || compatibility.materialOverrides?.[item.main.name]) return null;
    // An ink outline keeps the native parent: inheriting from its body instance would colour the hull with the body.
    if (outlineMaterials.has(item.source)) return null;
    item.imports ??= resolveImports(item.pkg).imports;
    const parent = item.imports[-item.values.Parent - 1];
    return parent?.className === '/Script/Engine.MaterialInstanceConstant' && parent.packagePath.startsWith('/BRCosmetics/')
      ? parent : null;
  }

  function curveRegistry(skeleton) {
    const curves = new Map();
    for (const e of skeleton.pkg.exports.filter(e => e.className === '/Script/Engine.AnimCurveMetaData')) {
      const cursor = new Cursor(skeleton.data, skeleton.pkg.names, e.dataOffset);
      const meta = plain(readStruct(cursor, mappings, 'AnimCurveMetaData'));
      for (const { key, value } of meta.CurveMetaData?.entries || []) curves.set(key, value);
    }
    const known = new Set([...curves.keys()].map(name => name.toLowerCase()));
    for (const name of skeletonCurves.get(skeleton.source) || []) {
      if (known.has(name.toLowerCase())) continue;
      curves.set(name, null);
      known.add(name.toLowerCase());
    }
    return curves;
  }

  // "Use Vertex Colors for Mask" and the "Hide Element 01".."09" values an instance and its instance parents resolve.
  // White (red 255, "element 10") is the unpainted rest of a mesh: Piccolo's ears carry it under a "Hide Element 10"
  // of 1 and are drawn, so only the groups 01..09 are split.
  function elementChain(material) {
    if (elementChains.has(material)) return elementChains.get(material);
    const values = new Map();
    let mask;
    for (let current = load(material), depth = 0; current && depth < 8; depth++) {
      if (mask === undefined) mask = current.values.StaticParametersRuntime?.StaticSwitchParameters
        ?.find(p => p.ParameterInfo.Name === 'Use Vertex Colors for Mask')?.Value;
      for (const row of current.values.ScalarParameterValues || []) {
        const element = /^Hide Element 0([1-9])$/.exec(row.ParameterInfo.Name)?.[1];
        if (element && !values.has(+element)) values.set(+element, row.ParameterValue);
      }
      if (current.kind !== 'MaterialInstanceConstant') break;
      const parent = imported(current, current.values.Parent);
      if (parent.className !== '/Script/Engine.MaterialInstanceConstant') break;
      current = load(parent.packagePath);
    }
    const chain = { mask: mask === true, hidden: element => (values.get(element) ?? 0) >= 0.5 };
    elementChains.set(material, chain);
    return chain;
  }
  // A SuperLevel tier instance (an SL_Mask and tint vectors) draws a copy of its Diffuse with the recolour baked in.
  function superLevelOf(item) {
    const rows = item.values.TextureParameterValues || [];
    const mask = rows.find(row => row.ParameterInfo.Name === 'SL_Mask' && row.ParameterValue);
    if (!mask) return null;
    // A head tier is an instance of its body tier and inherits the tints it does not set.
    const vectors = [];
    for (let current = item, depth = 0; current && depth < 8; depth++) {
      for (const row of current.values.VectorParameterValues || [])
        if (!vectors.some(known => known.ParameterInfo.Name === row.ParameterInfo.Name)) vectors.push(row);
      const parent = current.values.Parent && imported(current, current.values.Parent);
      current = parent?.className === '/Script/Engine.MaterialInstanceConstant' ? load(parent.packagePath) : null;
    }
    const colours = superLevelColours(vectors);
    if (!colours) throw Error('SuperLevel instance without tint vectors: ' + item.source);
    const diffuse = [...textureMap(item)].find(([, target]) => target === 'Diffuse')?.[0];
    const row = diffuse && rows.find(r => r.ParameterInfo.Name === diffuse);
    if (!row) throw Error('SuperLevel instance without a diffuse: ' + item.source);
    const texture = imported(item, row.ParameterValue).packagePath;
    const alias = texture + '_' + path.posix.basename(item.source);
    if (!superLevelTextures.has(alias)) {
      superLevelTextures.set(alias, { mask: imported(item, mask.ParameterValue).packagePath, colours });
      assets.set(alias, load(texture));
      visited.add(alias);
      owners.set(alias, currentSkin);
    }
    superLevelDiffuse.set(item.source, alias);
    return { parameter: diffuse, alias };
  }
  // An instance switching a skin effect on (own MaterialCurveA/B of 1, Izuku's Full Cowl) over a chain with a
  // SkinFX_Mask and an Emissive Color draws a copy of the chain's Diffuse with the glowing veins baked in. Its
  // inherited parent (the base instance, curves at 0) keeps the plain texture.
  function skinEffectOf(item) {
    const own = item.values.ScalarParameterValues || [];
    if (!own.some(row => /^MaterialCurve[AB]$/.test(row.ParameterInfo.Name) && row.ParameterValue >= 0.5)) return null;
    let mask, diffuse, holder;
    const vectors = [];
    for (let current = item, depth = 0; current && depth < 8; depth++) {
      const rows = current.values.TextureParameterValues || [];
      const fx = rows.find(row => row.ParameterInfo.Name === 'SkinFX_Mask' && row.ParameterValue);
      if (!mask && fx) mask = imported(current, fx.ParameterValue).packagePath;
      const name = !diffuse && [...textureMap(current)].find(([, target]) => target === 'Diffuse')?.[0];
      const row = name && rows.find(r => r.ParameterInfo.Name === name && r.ParameterValue);
      if (row) { diffuse = imported(current, row.ParameterValue).packagePath; holder = current === item ? name : undefined; }
      for (const vector of current.values.VectorParameterValues || [])
        if (!vectors.some(known => known.ParameterInfo.Name === vector.ParameterInfo.Name)) vectors.push(vector);
      const parent = current.values.Parent && imported(current, current.values.Parent);
      current = parent?.className === '/Script/Engine.MaterialInstanceConstant' ? load(parent.packagePath) : null;
    }
    const colour = glowColour(vectors);
    if (!mask || !diffuse || !colour) return null;
    const alias = diffuse + '_' + path.posix.basename(item.source);
    if (!superLevelTextures.has(alias)) {
      superLevelTextures.set(alias, { mask, glow: colour });
      assets.set(alias, load(diffuse));
      visited.add(alias);
      owners.set(alias, currentSkin);
    }
    superLevelDiffuse.set(item.source, alias);
    return { parameter: holder, alias };
  }
  // The top mip of a DXT1 source texture, decoded: { rgba, width, height }.
  function decodedTexture(source) {
    const item = load(source), size = item.values.ImportedSize;
    const bulk = {};
    for (const extension of ['ubulk', 'uptnl']) if (tools.hasSource(fileOf(source, '.' + extension))) bulk[extension] = tools.readSource(fileOf(source, '.' + extension));
    let best = null;
    for (const entry of item.pkg.bulkData || []) {
      if (!entry.size || (best && entry.size <= best.size)) continue;
      const file = entry.flags & 0x40 ? item.data : entry.flags & 0x800 ? bulk.uptnl : bulk.ubulk;
      if (file) best = { ...entry, file };
    }
    if (!best || !size) throw Error('No decodable mip in ' + source);
    const scale = Math.sqrt(best.size * 2 / (size.x * size.y));
    const width = Math.round(size.x * scale), height = Math.round(size.y * scale);
    if (width * height / 2 !== best.size)
      throw Error(`${source}: top mip of ${best.size} bytes is not DXT1 at ${size.x}x${size.y}`);
    return { rgba: decodeDxt1(best.file.subarray(best.offset, best.offset + best.size), width, height), width, height };
  }
  function elementAlias(base, suffix, hidden, outline) {
    const alias = base + suffix;
    const known = elementAliases.get(alias);
    if (known) { if (known.base !== base || known.hidden !== hidden) throw Error('Conflicting element alias ' + alias); return alias; }
    elementAliases.set(alias, { base, hidden });
    assets.set(alias, load(base));
    visited.add(alias);
    owners.set(alias, currentSkin);
    if (outline) outlineMaterials.set(alias, outlineMaterials.get(base));
    return alias;
  }
  // Plans the split of the skin's meshes and returns the swap rows of its style options: option -> [[from, to]].
  // A style option sets each group it names; the other options of its channel put back the instance's own value
  // (43.00 recreates the instance on a style change, 13.40 only swaps what a row names).
  // A part whose material overrides change the groups of its mesh (Neko Miku's Life outfit hides 01 where the base
  // hides 02) gets a copy of the mesh split for its own materials.
  function planElements(skinParts, style) {
    const toggles = new Map(), channelGroups = new Map();
    for (const [, { channel, rows }] of style?.hides || []) for (const { material, element } of rows) {
      if (!material.startsWith('/BRCosmetics/') && !material.startsWith('/Game/Characters/')) continue;
      if (!elementChain(material).mask) continue;
      if (!toggles.has(material)) toggles.set(material, new Set());
      toggles.get(material).add(element);
      if (!channelGroups.has(channel)) channelGroups.set(channel, new Set());
      channelGroups.get(channel).add(material + '#' + element);
    }
    const groupsOf = material => {
      if (!material || isSectionOutline(material) || !elementChain(material).mask) return [];
      const chain = elementChain(material), toggled = toggles.get(material) || new Set();
      return [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(element => toggled.has(element) || chain.hidden(element))
        .map(element => ({ material, element, hidden: chain.hidden(element), toggled: toggled.has(element) }));
    };
    const pairs = new Map(); // material#element -> [[visible, hidden]...] sources
    for (const part of skinParts) {
      const partItem = load(part);
      const meshPath = packageOf(partItem.partMesh ?? partItem.values.SkeletalMesh?.assetPathName ?? 'None');
      if (!visited.has(meshPath) || load(meshPath).kind !== 'SkeletalMesh') continue;
      const overrides = new Map(compatibility.partMaterialOverrides ? (partItem.values.MaterialOverrides || [])
        .map(row => [row.MaterialOverrideIndex, packageOf(row.OverrideMaterial.assetPathName)]) : []);
      const slots = meshSlots(load(meshPath));
      const own = slots.map(slot => groupsOf(slot.material)), used = slots.map((slot, index) => groupsOf(overrides.get(index) ?? slot.material));
      if (used.every(groups => !groups.length)) continue;
      const shape = list => JSON.stringify(list.map(groups => groups.map(g => [g.element, g.hidden, g.toggled])));
      let target = meshPath;
      if (overrides.size && (shape(own) !== shape(used) || used.some((groups, i) => groups.some(g => g.toggled && g.material !== slots[i].material)))) {
        target = meshPath + '_' + path.posix.basename(part);
        if (!assets.has(target)) {
          assets.set(target, load(meshPath));
          visited.add(target);
          owners.set(target, currentSkin);
          if (meshOutlines.has(meshPath)) meshOutlines.set(target, meshOutlines.get(meshPath));
          if (meshHiddenSlots.has(meshPath)) meshHiddenSlots.set(target, meshHiddenSlots.get(meshPath));
          if (rigAliases.has(meshPath)) rigAliases.set(target, rigAliases.get(meshPath));
        }
        partItem.partMesh = objectPath(target);
      }
      const outlines = meshOutlines.get(meshPath), plan = new Map();
      for (const [slot, groups] of used.entries()) {
        if (!groups.length) continue;
        plan.set(slot, groups.map(({ material, element, hidden, toggled }) => {
          if (!toggled) return { element, disabled: true };
          const visible = elementAlias(material, `_E0${element}`, false), invisible = elementAlias(material, `_E0${element}_Hidden`, true);
          const outline = outlines?.get(slot)?.source;
          const hull = outline && [elementAlias(outline, `_${path.posix.basename(material)}_E0${element}`, false, true),
            elementAlias(outline, `_${path.posix.basename(material)}_E0${element}_Hidden`, true, true)];
          const key = material + '#' + element;
          if (!pairs.has(key)) pairs.set(key, []);
          for (const pair of [[visible, invisible], ...(hull ? [hull] : [])])
            if (!pairs.get(key).some(known => known[0] === pair[0])) pairs.get(key).push(pair);
          return { element, defaultAlias: hidden ? invisible : visible, ...(hull && { outlineAlias: hidden ? hull[1] : hull[0] }) };
        }));
      }
      const known = meshElements.get(target);
      if (known && JSON.stringify([...known]) !== JSON.stringify([...plan])) throw Error(`${target}: split differently by two outfits`);
      meshElements.set(target, plan);
    }
    const swaps = new Map();
    for (const [option, { channel, rows }] of style?.hides || []) {
      const groups = channelGroups.get(channel);
      if (!groups) continue;
      const list = [];
      for (const key of groups) {
        const at = key.lastIndexOf('#'), material = key.slice(0, at), element = +key.slice(at + 1);
        const row = rows.filter(r => r.material === material && r.element === element).pop();
        const hidden = row ? row.value >= 0.5 : elementChain(material).hidden(element);
        for (const [visible, invisible] of pairs.get(key) || [])
          list.push(hidden ? [visible, invisible] : [invisible, visible]);
      }
      if (list.length) swaps.set(option, list.map(pair => pair.map(alias => objectPath(inPort(alias)))));
    }
    return swaps;
  }

  function prepareOutlines(part, mesh) {
    const overlay = part.values.OverlayMaterialData?.HighQualityMaterial?.assetPathName;
    const materials = meshSlots(mesh);
    const sectionOutline = materials.find(slot => slot.material && isSectionOutline(slot.material))?.material;
    const slots = new Map();
    for (const [index, slot] of materials.entries()) {
      if (slot.material && isSectionOutline(slot.material)) continue; // the hidden ink section itself
      const source = slot.overlay ? imported(mesh, slot.overlay).packagePath : overlay ? packageOf(overlay) : sectionOutline;
      if (!source) continue;
      const outline = load(source);
      const thickness = new Map();
      for (let current = outline; current?.kind === 'MaterialInstanceConstant';) {
        for (const row of current.values.ScalarParameterValues || []) {
          // The 2022-2023 anime outlines (Jujutsu Kaisen…) spell the far width LineThicknessFar.
          const name = row.ParameterInfo.Name === 'LineThicknessFar' ? 'LineThickness_Far' : row.ParameterInfo.Name;
          if (!thickness.has(name)) thickness.set(name, row.ParameterValue);
        }
        if (thickness.has('LineThickness') && thickness.has('LineThickness_Far')) break;
        const parent = imported(current, current.values.Parent);
        current = parent.className === '/Script/Engine.MaterialInstanceConstant' ? load(parent.packagePath) : null;
      }
      let near = thickness.get('LineThickness'), far = thickness.get('LineThickness_Far');
      // Screen-space outline masters (M_AnimeOutline, Dragon Ball 2023) have no hull widths: use the
      // inverted-hull defaults of the same era (Jujutsu Kaisen: 0.05 near, 0.4 far).
      if (compatibility.defaultOutlineThickness) {
        const [defaultNear, defaultFar] = compatibility.defaultOutlineThickness;
        near ??= Math.min(defaultNear, far ?? defaultNear); // My Hero Academia 2023 overrides only the far width
        far ??= Math.max(near, defaultFar);
      }
      if (!(near > 0 && far >= near)) throw Error('Invalid outline thickness on ' + source);
      slots.set(index, { object: objectPath(inPort(source)), width: Math.sqrt(near * far), source });
      outlineMaterials.set(source, outline.values.TextureParameterValues?.some(p => p.ParameterInfo.Name === 'DFL_Color_Map')
        ? 'DFL_Color_Map' : 'STT_Map');
      visit(source);
    }
    // A part without any outline source (Naruto's head inks its lines into the texture) keeps no hull.
    if (!slots.size) {
      if (!sectionOutline && !overlay && materials.every(slot => !slot.overlay)) return;
      throw Error('Missing anime outline on ' + part.source);
    }
    meshOutlines.set(mesh.source, slots);
  }

  // Each package remembers the first outfit that needed it, so a failure names its outfit.
  const owners = new Map();
  let currentSkin = null;
  const tagged = (error, id) => id && !error.message.startsWith('[outfit ')
    ? Object.assign(Error(`[outfit ${id}] ${error.message}`, { cause: error }), { stack: `Error: [outfit ${id}] ${error.stack}` }) : error;
  // An empty placeholder mesh the 13.40 client already ships (styles hiding a hat use /Game/Accessories/Hats/Mesh/Hat_Empty).
  const nativeEmptyMesh = mesh => /^\/Game\//.test(mesh) && /(?:^|_)Empty(?:_|$)/i.test(path.posix.basename(mesh)) && tools.hasTarget(fileOf(mesh));
  function visit(source) {
    if (visited.has(source)) return;
    const item = load(source);
    visited.add(source);
    owners.set(source, currentSkin);
    if (item.kind === 'CustomCharacterPart') {
      const mesh = packageOf(item.values.SkeletalMesh.assetPathName);
      if (!outlineEnabled && item.values.MaterialOverrides?.length && !compatibility.partMaterialOverrides)
        throw Error('Unsupported character part material overrides: ' + source);
      if (compatibility.partMaterialOverrides)
        for (const row of item.values.MaterialOverrides || []) visit(packageOf(row.OverrideMaterial.assetPathName));
      if (!item.partMesh && nativeEmptyMesh(mesh)) return;
      if (outlineEnabled) prepareOutlines(item, load(mesh));
      visit(mesh);
      return;
    }
    if (item.kind === 'SkeletalMesh') {
      visit(imported(item, item.values.Skeleton).packagePath);
      if (compatibility.sourcePhysicsAssets) for (const key of ['PhysicsAsset', 'ShadowPhysicsAsset']) {
        if (!item.values[key]) continue;
        const physics = imported(item, item.values[key]).packagePath;
        if (!(physics.startsWith('/Game/') && tools.hasTarget(fileOf(physics)))) visit(physics);
      }
      const hidden = new Set(meshSlots(item).flatMap((slot, index) => slot.material && isSectionOutline(slot.material) ? [index] : []));
      if (hidden.size) meshHiddenSlots.set(source, hidden);
      item.imports ??= resolveImports(item.pkg).imports;
      const materials = item.imports.filter(entry => entry?.className === '/Script/Engine.MaterialInstanceConstant');
      const baseMaterial = materials.find(entry => !/_InvHullOutline$/i.test(entry.name));
      // Placeholder meshes (Beerus' "Empty_Head") carry no material instance of their own.
      if (!baseMaterial && !/_Empty_/i.test(source)) throw Error('Missing surface material for ' + source);
      for (const entry of materials)
        if (!/_InvHullOutline$/i.test(entry.name)) visit(entry.packagePath);
      return;
    }
    if (item.kind === 'MaterialInstanceConstant') {
      if (!materialParents.has(source)) materialParents.set(source, skinCompatibility.material);
      const outline = outlineMaterials.get(source);
      const parent = inheritedMaterial(item);
      if (parent) visit(parent.packagePath);
      if (lashParent && item.values.StaticParametersRuntime?.StaticSwitchParameters?.some(p =>
        p.ParameterInfo.Name === 'UseEyelashes' && p.Value)) {
        const mask = item.values.TextureParameterValues?.find(p => p.ParameterInfo.Name === 'EyelashMask');
        if (!mask?.ParameterValue) throw Error('Missing eyelash mask on ' + source);
        visit(imported(item, mask.ParameterValue).packagePath);
        const alias = source + '_Lashes';
        if (assets.has(alias)) throw Error('Duplicate eyelash material ' + alias);
        assets.set(alias, item);
        visited.add(alias);
        lashMaterials.set(source, alias);
      }
      const textures = textureMap(item);
      const superLevel = !outline && (superLevelOf(item) || skinEffectOf(item));
      for (const parameter of item.values.TextureParameterValues || []) {
        const name = parameter.ParameterInfo.Name;
        if (superLevel && name === superLevel.parameter) continue;
        if (parameter.ParameterValue && (outline ? name === outline && outline === 'DFL_Color_Map' : textures.has(name))) {
          const texture = imported(item, parameter.ParameterValue).packagePath;
          if (compatibility.swapSpecularChannels && name === 'SRM' && textures.get(name) === 'SpecularMasks')
            specularMasks.add(texture);
          visit(texture);
        }
      }
      return;
    }
    if (item.kind !== 'Texture2D' && item.kind !== 'Skeleton' && item.kind !== 'PhysicsAsset')
      throw Error(`Unsupported dependency ${source} (${item.kind})`);
  }

  try { for (const skin of descriptor.skins) {
    currentSkin = skin.id;
    const item = load('/BRCosmetics/' + CHARACTERS + skin.id);
    const v = item.values;
    skinCompatibility = { ...compatibility, ...compatibility.byGender?.[v.Gender?.name?.split('::').pop() || 'Female'] };
    const lobbyHero = lobbyHeroOf(skinCompatibility), excludedBones = excludedBonesOf(skinCompatibility);
    if (v.ItemName?.source !== skin.name || !v.BaseCharacterParts?.length || v.BaseCharacterParts.length > 6)
      throw Error('Unexpected 43.11 outfit ' + skin.id);
    const parts = v.BaseCharacterParts.map(o => packageOf(o.assetPathName));
    // A /Game/ part the 13.40 client already ships (CP_Athena_Head_M_EmptyHead…) stays native.
    for (const part of parts) if (part.startsWith('/Game/') && !nativeParts.has(part) && tools.hasTarget(fileOf(part)))
      nativeParts.set(part, objectPath(part));
    const skippedStyles = compatibility.lenientStyles ? [] : null;
    const style = skin.styles && readStyles(item, fields, { ...CHANNEL_TAGS, ...compatibility.channelTags }, compatibility.particleStyleChannels, skippedStyles);
    if (skippedStyles?.length) styleReports.push({ skin: skin.id, skipped: skippedStyles });
    const allParts = [...new Set([...parts, ...(style?.parts || [])])].filter(part => !nativeParts.has(part));
    allParts.forEach(visit);
    const dynamics = new Map(), extraParts = new Map();
    for (const spec of skin.rigidBodies || []) {
      let part = allParts.find(part => path.posix.basename(part) === spec.part);
      if (!part || !compatibility.rigidBodyAnimation || !compatibility.sourcePhysicsAssets)
        throw Error('Invalid rigid-body character part ' + spec.part);
      if (spec.variant) {
        if (!style?.channels.get('Parts')?.owned.includes(spec.variant)) throw Error('Invalid rigid-body style ' + spec.variant);
        const alias = part + '_' + spec.variant;
        if (assets.has(alias)) throw Error('Duplicate rigid-body part ' + alias);
        assets.set(alias, load(part));
        visited.add(alias);
        allParts.push(alias);
        if (!extraParts.has(spec.variant)) extraParts.set(spec.variant, []);
        extraParts.get(spec.variant).push(alias);
        part = alias;
      }
      if (dynamics.has(part)) throw Error('Duplicate rigid-body configuration for ' + part);
      visit(spec.physics);
      const state = 'OnGround_Standing';
      const values = spec.parameters && load(spec.parameters).values;
      const stateIndex = values && values.StateNames.indexOf(state);
      if (values && (stateIndex < 0 || !values.RigidBodyAnimNodeParameters[stateIndex]))
        throw Error('Missing ' + state + ' rigid-body parameters for ' + part);
      dynamics.set(part, { physics: inPort(spec.physics), baseBone: spec.baseBone,
        settings: values?.RigidBodyAnimNodeParameters[stateIndex], gravity: values?.GravityOverrideParameters[stateIndex]?.GravityOverride });
      rigidBodies.push({ part: inPort(part), physics: spec.physics, ...(values && { parameters: spec.parameters, state }) });
    }
    let idleSource = v.FrontendAnimMontageIdleOverride?.assetPathName ||
      parts.filter(p => !nativeParts.has(p)).map(p => load(p).values.FrontendAnimMontageIdleOverride?.assetPathName).find(Boolean);
    if (!idleSource && !skin.nativeLobbyIdle) throw Error('Missing source lobby animation on ' + skin.id);
    let tracks = [];
    try { tracks = idleSource ? readLobbyMontages(load(packageOf(idleSource)), load, imported) : []; } catch (error) {
      // compatibility.nativeIdleFallback: a lobby montage in a codec the converter lacks leaves the native idle.
      if (!compatibility.nativeIdleFallback || !/codec/.test(error.message)) throw error;
      console.warn(`  ! ${skin.id}: ${error.message}; native lobby idle kept`);
      idleSource = null;
    }
    const idle = idleSource ? inPort(idleSource) : null;
    lobbyMontages.push(...tracks);
    const variantIdles = new Set();
    for (const part of (skin.styleLobbyAnimations && style?.parts) || []) {
      if (nativeParts.has(part)) continue;
      const variantIdle = load(part).values.FrontendAnimMontageIdleOverride?.assetPathName;
      if (!variantIdle || variantIdle === 'None' || variantIdle === idleSource) continue;
      bodyIdles.set(part, inPort(variantIdle));
      if (variantIdles.has(variantIdle)) continue;
      variantIdles.add(variantIdle);
      lobbyMontages.push(...readLobbyMontages(load(packageOf(variantIdle)), load, imported));
    }
    for (const { montage, sequence, curveNames } of tracks.slice(1)) {
      const rig = imported(sequence, sequence.values.Skeleton).packagePath;
      if (!skeletonCurves.has(rig)) skeletonCurves.set(rig, new Set());
      for (const name of curveNames) skeletonCurves.get(rig).add(name);
      const part = parts.find(p => {
        const mesh = load(packageOf(load(p).values.SkeletalMesh.assetPathName));
        return imported(mesh, mesh.values.Skeleton).packagePath === rig;
      });
      if (!part) throw Error('No character part for synced montage ' + montage.source);
      partMontages.set(part, { object: objectPath(inPort(montage.source)), slot: montage.values.SlotAnimTracks[0].SlotName });
    }
    for (const part of allParts) {
      const item = load(part), montage = partMontages.get(part);
      const type = item.values.CharacterPartType?.name?.split('::').pop() || 'Head';
      const rigidBody = dynamics.get(part);
      const animation = rigidBody ? compatibility.rigidBodyAnimation
        : montage || (compatibility.animateHead && type === 'Head') ? compatibility.headAnimation
          : { Body: skinCompatibility.bodyAnimation, Face: skinCompatibility.accessoryAnimation }[type];
      if (!animation) continue;
      const alias = inPort(part) + '_AnimBP', animClass = alias + '.' + path.posix.basename(alias) + '_C';
      const mesh = load(packageOf(item.values.SkeletalMesh.assetPathName));
      const sourceRig = imported(mesh, mesh.values.Skeleton).packagePath;
      const aliases = excludedBones[type] || new Map();
      if (aliases.size) {
        // Some shared names point to different joints in the older pose driver.
        // Keep these helpers at their original local offsets under the animated parent.
        rigAliases.set(mesh.source, aliases);
        rigAliases.set(sourceRig, aliases);
      }
      const skeleton = inPort(sourceRig);
      if (!skeletonCurves.has(sourceRig)) skeletonCurves.set(sourceRig, new Set());
      const curves = skeletonCurves.get(sourceRig);
      for (const name of tracks[0]?.curveNames || []) curves.add(name);
      const poseSource = type === 'Head' && skin.headPoseAsset;
      if (poseSource) {
        const pose = load(poseSource);
        if (pose.kind !== 'PoseAsset' || imported(pose, pose.values.Skeleton).packagePath !== sourceRig)
          throw Error('Facial poses do not match the head skeleton of ' + skin.id);
        facePoses.set(poseSource, facePoseRules(pose.values, aliases));
        visited.add(poseSource);
        for (const name of pose.values.PoseContainer.PoseFNames) curves.add(name.toLowerCase());
      }
      cloneAnimation(ctx, animation, animClass, skeleton, {
        slot: montage?.slot, poseAsset: poseSource ? inPort(poseSource) : undefined, rigidBody,
      });
      animationAliases.set(part, animClass);
    }
    const code = skin.id.slice('Character_'.length);
    const icon = skin.icon || '/BRCosmetics/UI/Foundation/Textures/Icons/Heroes/Athena/Soldier/' + (skin.iconSeason || 'S43') + '/T_Soldier_' + code;
    const largeIcon = skin.largeIcon || icon + '_L';
    visit(icon);
    visit(largeIcon);
    if (style) [...style.icons, ...style.materials, ...style.textures].forEach(visit);
    const definition = '/Game/' + CHARACTERS + skin.id;
    const hero = '/Game/Athena/Heroes/HID_' + skin.id;
    const specialization = '/Game/Athena/Heroes/Specializations/HS_' + skin.id;
    const partObjects = parts.map(partObject);
    const iconObjects = [objectPath(inPort(icon)), objectPath(inPort(largeIcon))];
    const text = (name, value) => property(name, { type: 'TextProperty' }, value);
    const display = text('DisplayName', v.ItemName), description = text('Description', v.ItemDescription);
    const previews = [soft('SmallPreviewImage', iconObjects[0]), soft('LargePreviewImage', iconObjects[1])];
    const gender = v.Gender && property('Gender',
      { type: 'EnumProperty', enum: 'EFortCustomGender', inner: { type: 'ByteProperty' } }, v.Gender);
    const rarity = Object.entries(mappings.enums.EFortRarity).find(([, name]) => name.split('::').pop() === 'Epic');
    if (!rarity) throw Error('Source mapping has no Epic rarity');
    const transformation = skin.transformationEmote && buildOutfitTransformation(ctx, skin.transformationEmote, {
      outfit: item, outfitPath: definition, load, imported, visit, fileOf, inPort, legacyOptions, registry,
    });
    if (transformation) transformations.push(transformation);
    const definitionFields = addImport => [
      object('HeroDefinition', addImport(objectPath(hero), '/Script/FortniteGame.FortHeroType')),
      object('Series', addImport(objectPath(series.path), '/Script/FortniteGame.FortItemSeriesDefinition')),
      property('Rarity', { type: 'EnumProperty', enum: 'EFortRarity', inner: { type: 'ByteProperty' } }, { raw: Number(rarity[0]) }),
      ...(gender ? [gender] : []),
      display, description, ...previews,
      ...(transformation ? [property('BuiltInEmotes', { type: 'ArrayProperty', inner: { type: 'ObjectProperty' } },
        [addImport(objectPath(transformation.definition), '/Script/FortniteGame.AthenaDanceItemDefinition')])] : []),
    ];
    const elementSwaps = planElements(allParts, style);
    let variants = [];
    if (style) {
      const converted = convertPackage({ source: item.data, ...legacyOptions, allowUE5: true, tolerateUnresolved: true,
        rules: {
          AthenaCharacterItemDefinition: (properties, writer, c) => [
            ...definitionFields((asset, type) => ({ target: c.importObject(asset, type) })),
            ...select(properties, ['ItemVariants']).map(p => ({ ...p, value: style.indices })),
          ],
          ...styleRules(inPort, partObject, transformation, { ...CHANNEL_TAGS, ...compatibility.channelTags }, extraParts, elementSwaps),
        }, dropClasses: { FortCosmeticPropertyVariant: true, ...Object.fromEntries((skippedStyles || [])
          .filter(({ kind }) => !style.kinds.has(kind)).map(({ kind }) => [kind, true])) } });
      verifyConversion(item.source, converted);
      for (const [ext, bytes] of [['.uasset', converted.uasset], ['.uexp', converted.uexp]])
        write(path.join(ctx.outputDir, fileOf(definition, ext)), bytes);
      variants = cosmeticInfo(converted.uasset, converted.uexp).variants;
      if (variants.length !== style.channels.size || variants.some(v => JSON.stringify(v) !== JSON.stringify(style.channels.get(v.channel))))
        throw Error('Converted outfit styles do not match the source: ' + item.source);
    } else {
      synthesize(ctx, definition, 'AthenaCharacterItemDefinition', definitionFields, legacyOptions);
    }
    synthesize(ctx, hero, 'FortHeroType', addImport => [
      softArray('Specializations', [objectPath(specialization)]), ...lobbyHero, attributeInitKey, ...heroLevelData(addImport),
      // The legacy lobby derives compatible character parts from the hero, whose default is Female.
      ...(gender ? [gender] : []),
      ...(idle ? [soft('FrontendAnimMontageIdleOverride', idle)] : []), display, description, ...previews,
    ], legacyOptions);
    synthesize(ctx, specialization, 'FortHeroSpecialization', [softArray('CharacterParts', partObjects)], legacyOptions);
    const styleAssets = style ? [...style.parts, ...style.materials, ...style.textures, ...[...extraParts.values()].flat()] : [];
    const styledParts = styleAssets.map(partObject), idleAssets = [...(idle ? [idle] : []), ...[...variantIdles].map(inPort)];
    const avatar = serializeAssetBundles({ AvatarDisplay: [objectPath(specialization), ...idleAssets, ...styledParts],
      ItemDetails: [objectPath(specialization), ...idleAssets, ...styledParts], Menu: [...idleAssets, ...(style?.icons || []).map(p => objectPath(inPort(p)))],
      ...(style && { Equipped: styledParts }) });
    registry.additions.push(
      { templateObjectPath: objectPath(TEMPLATES.character), newObjectPath: objectPath(definition), tags: {
        PrimaryAssetType: 'AthenaCharacter', ItemType: 'AthenaCharacter', DisplayName: nslocText(v.ItemName), bNeverPersisted: 'False', AssetBundleData: avatar } },
      { templateObjectPath: objectPath(TEMPLATES.hero), newObjectPath: objectPath(hero), tags: {
        PrimaryAssetType: 'Hero', ItemType: 'Hero', DisplayName: nslocText(v.ItemName), bNeverPersisted: 'True', AssetBundleData: avatar } },
      { templateObjectPath: objectPath(TEMPLATES.specialization), newObjectPath: objectPath(specialization), tags: {
        AssetBundleData: serializeAssetBundles({ Server: partObjects, AvatarDisplay: partObjects }) } },
    );
    registry.dependencies.push(
      { packageName: definition, hard: [hero, series.path, ...(transformation ? [transformation.definition] : [])],
        soft: styleAssets.concat(style?.icons || []).map(p => packageOf(partObject(p))) },
      { packageName: hero, hard: [], soft: [specialization, ...idleAssets.map(packageOf), ...lobbyHero.map(p => packageOf(p.value.assetPathName))] },
      { packageName: specialization, hard: [], soft: partObjects.map(packageOf) },
    );
    for (const part of allParts) {
      if (registeredParts.has(part)) continue;
      registeredParts.add(part);
      const values = load(part).values;
      const montage = partMontages.get(part)?.object || bodyIdles.get(part);
      registry.additions.push({ templateObjectPath: objectPath(TEMPLATES.part), newObjectPath: objectPath(inPort(part)), tags: {
        SkeletalMesh: inPort(values.SkeletalMesh.assetPathName), CharacterPartType: partType(values.CharacterPartType?.name),
        GenderPermitted: values.GenderPermitted?.name || 'Both', BodyTypesPermitted: values.BodyTypesPermitted?.name || 'All',
        ...(montage && { AssetBundleData: serializeAssetBundles({ AvatarDisplay: [montage], Menu: [montage] }) }),
      } });
    }
    cosmetics.push({ templateId: 'AthenaCharacter:' + skin.id, path: objectPath(definition),
      name: { en: skin.name, fr: skin.name }, description: { en: v.ItemDescription.source, fr: v.ItemDescription.source },
      rarity: 'Epic', series: { id: series.id, path: objectPath(series.path), name: { en: series.name.en, fr: series.name.fr } },
      icon: iconObjects[0], icons: { small: iconObjects[0], large: iconObjects[1] }, variants,
      source: { build: `Fortnite ${descriptor.source.version} CL-${descriptor.source.changelist}`, package: item.source },
    });
  } } catch (error) { throw tagged(error, currentSkin); }

  // Flat colour textures written for anime parts whose colour is a material vector (see flatTexture).
  const generatedPackages = new Set();
  const flatTemplate = [fileOf(FLAT_TEXTURE_TEMPLATE), fileOf(FLAT_TEXTURE_TEMPLATE, '.uexp')];
  if (outlineEnabled && !flatTemplate.every(file => tools.hasTarget(file))) throw Error('Missing flat texture template ' + FLAT_TEXTURE_TEMPLATE);
  function flatTexture(materialSource, colour) {
    const target = inPort(materialSource) + '_Flat';
    if (!generatedPackages.has(target)) {
      const pkg = renameAsset(new Package13(...flatTemplate.map(file => tools.readTarget(file))), FLAT_TEXTURE_TEMPLATE, target);
      writeInlineTexture(pkg, path.join(ctx.outputDir, fileOf(target, '')), flatPixels(colour), 'PF_DXT1');
      generatedPackages.add(target);
      reports.push({ source: materialSource, kind: 'Texture2D', target, flatColour: colour });
    }
    return objectPath(target);
  }
  const targetHasPackage = p => visited.has(p) || generatedPackages.has(p) || availablePackages.has(fileOf(p)) || tools.hasTarget(fileOf(p));
  for (const source of visited) try {
    const item = load(source), sourceBulk = {};
    const resolved = resolveImports(item.pkg);
    const substitutes = Object.fromEntries(resolved.imports.filter(e => e?.packagePath &&
      visited.has(e.packagePath)).map(e => [e.path, inPort(e.path)]));
    for (const extension of ['ubulk', 'uptnl']) {
      const file = fileOf(item.source, '.' + extension);
      if (tools.hasSource(file)) {
        try { sourceBulk[extension] = tools.readSource(file); } catch (error) {
          // Partial source builds (32.11 archive) ship zero-filled bulk files: drop the mips that live there.
          if (!/Oodle|Zero-filled/.test(error.message)) throw Error(file + ': ' + error.message);
          (sourceBulk.missing ||= new Set()).add(extension);
          console.warn(`  ! ${file}: bulk data absent from the source build, its mips are dropped`);
        }
      }
    }
    const animation = animationAliases.get(source);
    const partMontage = partMontages.get(source)?.object || bodyIdles.get(source);
    const morphTargets = compatibility.sourceMorphs && item.values.MorphTargets?.length ? item.values.MorphTargets : null;
    const morphLods = morphTargets && [];
    const rules = {
      CustomCharacterPart: properties => [
        ...select(properties, PART_PROPERTIES).map(p => p.name !== 'SkeletalMesh' ? p
          : soft(p.name, !item.partMesh && nativeEmptyMesh(packageOf(p.value.assetPathName)) ? p.value.assetPathName : inPort(item.partMesh ?? p.value.assetPathName))),
        ...select(properties, ['MasterSkeletalMeshes']).flatMap(p => {
          const native = p.value.filter(mesh => mesh.assetPathName?.startsWith('/Game/') &&
            tools.hasTarget(fileOf(packageOf(mesh.assetPathName))));
          return native.length ? [{ ...p, value: native }] : [];
        }),
        ...(partMontage ? [soft('FrontendAnimMontageIdleOverride', partMontage)] : []),
        ...(compatibility.partMaterialOverrides ? select(properties, ['MaterialOverrides', 'MaterialOverrideFlags']).map(p =>
          p.name !== 'MaterialOverrides' ? p : { ...p, value: p.value.map(row => ({ ...row, properties: select(row.properties,
            ['MaterialOverrideIndex', 'OverrideMaterial']).map(f => f.name === 'OverrideMaterial'
            ? soft(f.name, inPort(f.value.assetPathName)) : f) })) }) : []),
      ],
      CustomCharacterBodyPartData: () => animation ? [soft('AnimClass', animation)] : [],
      CustomCharacterFaceData: properties => [
        ...(outlineEnabled ? [] : select(properties, ['PartAttachedToOverride', 'AttachSocketName'])),
        ...(animation ? [soft('AnimClass', animation)] : []),
      ],
      CustomCharacterHeadData: () => animation ? [soft('AnimClass', animation)] : [],
      CustomCharacterCharmData: properties => select(properties, ['PartAttachedToOverride', 'AttachSocketName']),
      SkeletalMeshSocket: properties => select(properties, ['SocketName', 'BoneName', 'RelativeLocation', 'RelativeRotation', 'RelativeScale']),
      Skeleton: properties => select(properties, ['BoneTree', 'VirtualBoneGuid', 'VirtualBones', 'Sockets', 'SlotGroups']),
      SkeletalMesh: properties => {
        // 43.11 lists the LODs as SourceModels; UE5.3-5.5 (32.11) still cooks the LODInfo array itself.
        const models = valueOf(properties, 'SourceModels') ?? valueOf(properties, 'LODInfo');
        if (!models) throw Error(source + ': skeletal mesh without SourceModels or LODInfo');
        const lodInfo = models.map(model => ({ struct: 'SkeletalMeshLODInfo', properties: select(model.properties, [
          'ScreenSize', 'LODHysteresis', 'LODMaterialMap', 'bAllowCPUAccess',
        ]).map(p => p.name === 'ScreenSize' ? { ...p, value: { ...p.value, native: { cooked: 1, value: p.value.native.value } } } : p) }));
        return [...select(properties, MESH_PROPERTIES), ...(morphTargets ? select(properties, ['MorphTargets']) : []),
          ...(compatibility.sourcePhysicsAssets ? select(properties, ['PhysicsAsset', 'ShadowPhysicsAsset']) : []), property('LODInfo',
          { type: 'ArrayProperty', inner: { type: 'StructProperty', struct: 'SkeletalMeshLODInfo' } }, lodInfo)];
      },
      MaterialInstanceConstant: (properties, writer, c) => {
        const elementAlias = elementAliases.get(source);
        if (elementAlias?.hidden) return [object('Parent', { target: c.importObject(INVISIBLE_MATERIAL, '/Script/Engine.Material') })];
        // A visible element alias converts exactly as the instance it copies.
        const base = elementAlias?.base ?? source;
        const outline = outlineMaterials.get(base);
        const sourceTextures = properties.find(p => p.name === 'TextureParameterValues');
        const lashes = lashMaterials.get(item.source) === source;
        const eyes = lashMaterials.has(base);
        const textures = textureMap(item);
        const texture = (value, name, override) => ({ ...value, properties: value.properties.map(p => {
          if (p.name === 'ParameterInfo')
            return { ...p, value: { ...p.value, properties: p.value.properties.map(field => field.name === 'Name' ? { ...field, value: name } : field) } };
          if (p.name === 'ParameterValue' && override)
            return { ...p, value: { target: c.importObject(override, '/Script/Engine.Texture2D') } };
          return p;
        }) });
        const textureValues = (sourceTextures?.value || []).flatMap(value => {
          const info = valueOf(value.properties, 'ParameterInfo');
          const sourceName = valueOf(info.properties, 'Name');
          // The native two-sided permutation clips on SkinFX_Mask.R. Replace the donor's
          // surface inputs too, or its fabric and normal detail show through the lash cards.
          if (lashes) return sourceName !== 'EyelashMask' ? [] : [
            texture(value, 'SkinFX_Mask'), texture(value, 'Diffuse', BLACK_TEXTURE),
            texture(value, 'M', BLACK_MASK), texture(value, 'Layer Mask', BLACK_MASK),
            texture(value, 'Normals', FLAT_NORMAL), texture(value, 'SpecularMasks', BLACK_MASK),
          ];
          // The iris normal is in cornea space. Sampling it with head-atlas UVs tilts both eyes.
          if (eyes && sourceName === 'Eye Iris Normal') return [texture(value, 'Normals', FLAT_NORMAL)];
          const name = outline ? sourceName === outline && 'Diffuse' : textures.get(sourceName);
          if (!name || (outline !== 'STT_Map' && !valueOf(value.properties, 'ParameterValue'))) return [];
          const baked = !outline && name === 'Diffuse' && superLevelDiffuse.get(base);
          if (baked) return [texture(value, name, objectPath(inPort(baked)))];
          return [texture(value, name, outline === 'STT_Map' && BLACK_TEXTURE)];
        });
        const nativeParent = lashes ? lashParent : compatibility.materialOverrides?.[item.main.name] || materialParents.get(base) || nativeMaterial;
        const parent = !lashes && !eyes && inheritedMaterial(item)
          ? object('Parent', item.values.Parent)
          : object('Parent', { target: c.importObject(nativeParent, nativeMaterials.get(nativeParent)) });
        const defaults = compatibility.materialScalarDefaults?.[item.main.name] || {};
        const aliases = compatibility.materialScalarParameters || {};
        const scalarValues = new Map(Object.entries(defaults));
        if (!outlineEnabled && !lashes) for (const row of item.values.ScalarParameterValues || []) {
          const name = row.ParameterInfo.Name, target = aliases[name] || (/^Hide Element \d\d$/.test(name) && name);
          if (target) scalarValues.set(target, row.ParameterValue);
        }
        // A flat-coloured anime part (UseColorLitMap off): its Color_Lit vector becomes a one-colour Diffuse.
        // The 13.40 cartoon shader's own Base Color blend is compiled out of the cooked permutation.
        const flat = outlineEnabled && !outline && !lashes && flatColour(item);
        const placeholder = flat && (sourceTextures?.value || []).find(value =>
          valueOf(valueOf(value.properties, 'ParameterInfo').properties, 'Name') === 'Color_Lit_Map');
        if (placeholder && !textureValues.some(value => valueOf(valueOf(value.properties, 'ParameterInfo').properties, 'Name') === 'Diffuse'))
          textureValues.push(texture(placeholder, 'Diffuse', flatTexture(base, flat)));
        // A baked effect diffuse on an instance that inherits its textures (Izuku's cowl) is set on the instance itself.
        const bakedDiffuse = !outline && !lashes && superLevelDiffuse.get(base);
        if (bakedDiffuse && !textureValues.some(value => valueOf(valueOf(value.properties, 'ParameterInfo').properties, 'Name') === 'Diffuse'))
          textureValues.push({ struct: 'TextureParameterValue', properties: [parameterInfo('Diffuse'), object('ParameterValue',
            { target: c.importObject(objectPath(inPort(bakedDiffuse)), '/Script/Engine.Texture2D') })] });
        return [
          parent,
          ...(sourceTextures ? [{ ...sourceTextures, value: textureValues }]
            : textureValues.length ? [property('TextureParameterValues', textureField, textureValues)] : []),
          ...(scalarValues.size ? [property('ScalarParameterValues', scalarField,
            [...scalarValues].map(([name, value]) => scalarParameter(name, value)))] : []),
        ];
      },
      Texture2D: properties => select(properties, ['AddressX', 'AddressY', 'ImportedSize', 'LightingGuid',
        'CompressionSettings', 'LODGroup', 'SRGB', 'Filter', 'NeverStream']),
      ...physicsRules,
      ...facePoses.get(source),
    };
    const meshReport = {};
    const boneAliases = rigAliases.get(source);
    const converted = convertPackage({ source: item.data, sourceBulk, ...legacyOptions, targetHasPackage, renameExports: item.renameExports,
      allowUE5: true, tolerateUnresolved: true, substitutes, rules,
      dropClasses: { AnimCurveMetaData: true, MorphTarget: !morphTargets, DNAAsset: true, DNAAssetUserData: true, OodleTextureStorageProviderFactory: true,
        // compatibility.dropCloth: cloth simulation assets (UE4 ClothingAssetCommon, Chaos cloth assets) stay behind.
        ...(compatibility.dropCloth && { ClothingAssetCommon: true, ChaosClothAssetSKMClothingAsset: true }) },
      serializeLast: morphTargets ? ['MorphTarget'] : [],
      tails: { SkeletalMesh: (cursor, options) => {
        const slots = meshOutlines.get(source);
        const outlines = slots && new Map([...slots].map(([index, { object, width }]) => [index, {
          reference: options.context.importObject(object, '/Script/Engine.MaterialInstanceConstant'), width,
        }]));
        const data = tails.mesh(cursor, { ...options, hasColors: !!item.values.bHasVertexColors, boneAliases,
          dropCloth: !!compatibility.dropCloth, hiddenSlots: meshHiddenSlots.get(source), remapParallelBones: true,
          elementSlots: meshElements.has(source) ? new Map([...meshElements.get(source)].map(([slot, groups]) => [slot, groups.map(group => ({
            element: group.element, disabled: group.disabled,
            ...(group.defaultAlias && { reference: options.context.importObject(objectPath(inPort(group.defaultAlias)), '/Script/Engine.MaterialInstanceConstant') }),
            ...(group.outlineAlias && { outlineReference: options.context.importObject(objectPath(inPort(group.outlineAlias)), '/Script/Engine.MaterialInstanceConstant') }),
          }))])) : undefined,
          eyelashMaterial: ref => {
            const alias = lashMaterials.get(item.imports[-ref - 1]?.packagePath);
            return alias && options.context.importObject(objectPath(inPort(alias)), '/Script/Engine.MaterialInstanceConstant');
          },
          outlines, morphLods });
        Object.assign(meshReport, options.context.ue5MeshAudit);
        return data;
      }, MorphTarget: (cursor, { end, export: entry }) => {
        const index = morphTargets.indexOf(item.pkg.exports.findIndex(e => e.name === entry.name) + 1);
        if (index < 0 || !morphLods.length || morphLods.some(lod => lod.length !== morphTargets.length))
          throw Error('MorphTarget export order does not match the cooked buffers: ' + entry.name);
        const lods = morphLods.map(lod => lod[index]);
        meshReport.morphs ??= [];
        meshReport.morphs.push({ name: entry.name, lods: lods.map(lod => ({ sourceDeltas: lod.sourceDeltas, targetDeltas: lod.records.length })) });
        return legacyMorphTail(cursor, end, lods);
      }, PhysicsAsset: (cursor, options) => physicsTail(cursor, options, item.values.SkeletalBodySetups?.length ?? 0),
      SkeletalBodySetup: bodyTail,
      Skeleton: (cursor, options) => tails.skeleton(cursor, { ...options, animationCurves: curveRegistry(item), boneAliases }),
      PoseAsset: cursor => cursor.take(16),
      Texture2D: (cursor, options) => {
        const superLevel = superLevelTextures.get(source);
        const transformMip = superLevel && (superLevel.glow ? glowMip(decodedTexture(superLevel.mask), superLevel.glow)
          : superLevelMip(decodedTexture(superLevel.mask), superLevel.colours));
        try { return tails.texture(cursor, { ...options, swapSpecularChannels: specularMasks.has(source), transformMip }); }
        catch (error) { throw Error(source + ': ' + error.message, { cause: error }); }
      },
      MaterialInstanceConstant: (cursor, { end }) => { cursor.at = end; return Buffer.alloc(0); } },
    });
    verifyConversion(source, converted);
    if (item.source !== source) {
      const alias = new Package13(converted.uasset, converted.uexp);
      alias.rename(item.main.name, path.posix.basename(source));
      const { ua, ue } = alias.build();
      converted.uasset = ua;
      converted.uexp = ue;
    }
    for (const [extension, bytes] of [['.uasset', converted.uasset], ['.uexp', converted.uexp], ['.ubulk', converted.ubulk]])
      if (bytes.length) write(path.join(ctx.outputDir, fileOf(inPort(source), extension)), bytes);
    reports.push({ source, kind: item.kind, target: inPort(source), ...(meshReport.lods && { lods: meshReport.lods }),
      ...(meshReport.morphs && { morphs: meshReport.morphs }),
      ...(item.kind === 'PhysicsAsset' && { bodies: item.values.SkeletalBodySetups?.length ?? 0, constraints: item.values.ConstraintSetup?.length ?? 0 }),
      ...(boneAliases && { copyPoseBoneAliases: Object.fromEntries(boneAliases) }),
      ...(specularMasks.has(source) && { specularChannels: 'Specular, Metallic, Roughness' }),
      ...(superLevelTextures.has(source) && { superLevelBake: { ...superLevelTextures.get(source) } }) });
  } catch (error) { throw tagged(error, owners.get(source)); }

  const animations = buildLobbyAnimations(ctx, lobbyMontages, { load, imported, fileOf, inPort, legacyOptions });
  const registryReport = writeRegistry(ctx, base, registry);
  const cosmeticManifest = { schemaVersion: 1, cosmetics };
  const report = { skins: cosmetics.map(c => ({ id: c.templateId.split(':')[1], variants: c.variants })),
    packages: reports, animations, ...(transformations.length ? { transformations } : {}), ...(styleReports.length && { skippedStyles: styleReports }), registry: registryReport,
    compatibility: { material: nativeMaterial, materialOverrides: compatibility.materialOverrides,
      outlines: outlineEnabled ? 'Reversed skeletal sections with source outline colors and baked widths' : null,
      sourceMorphs: !!compatibility.sourceMorphs, sourceAnimationBlueprintsAndPhysics: false,
      ...(compatibility.sourcePhysicsAssets && { sourcePhysicsAssets: 'Collision bodies and constraints using the target PhysX solver' }),
      ...(rigidBodies.length && { rigidBodies }),
      ...(facePoses.size && { sourceFacialPoses: [...facePoses.keys()] }),
      localization: 'Original English descriptions' } };
  write(path.join(ctx.workDir, 'cosmetic-manifest.json'), JSON.stringify(cosmeticManifest, null, 2) + '\n');
  write(path.join(ctx.workDir, 'conversion-report.json'), JSON.stringify(report, null, 2) + '\n');
  return { cosmeticManifest, report, availablePackages, shippedFiles: new Set(base.files.keys()) };
}
module.exports = { build, readDependencies, flatPixels };

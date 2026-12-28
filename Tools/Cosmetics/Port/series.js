'use strict';
// SaturnFN's own cosmetic series. Ported items reference it instead of their
// original series, so the locker, the shop and the item preview show the
// SaturnFN name, colors and background. Every package is a clone of a native
// 13.40 one whose cooked Mac shaders already exist: only names, texture
// references, parameter values and the background pixels change.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { Package13 } = require('./lib/package13');
const { load } = require('./lib/tagged');
const { mips } = require('./lib/textures');
const { readPng } = require('./lib/png'), { encodeDxt1 } = require('./lib/dxt');
const { material } = require('./art');
const { int, float, fname, property, Properties, renameAsset } = require('./properties');
const { text, tag, struct } = require('./item-definition');

const ASSET = /^\/Game\/[A-Za-z0-9_/-]+$/;
const COLORS = ['Color1', 'Color2', 'Color3', 'Color4', 'Color5'];
const objectPath = p => p + '.' + path.posix.basename(p);
const packagePath = object => object.slice(0, object.lastIndexOf('.'));
const isColor = c => Array.isArray(c) && c.length === 4 && c.every(v => typeof v === 'number' && v >= 0 && v <= 16);

/** Reads series/<name>.json; the background image sits next to it. */
function readSeries(name, directory = path.join(__dirname, 'series')) {
  if (!/^[a-z0-9-]+$/.test(name || '')) throw Error('A series name such as "saturnfn" is required');
  const file = path.join(directory, name + '.json'), s = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!/^[A-Za-z0-9_]+$/.test(s.id || '')) throw Error(`${file}: invalid id`);
  for (const p of [s.path, s.background?.path, s.card?.path, s.backgroundMaterial?.path]) if (!ASSET.test(p || '')) throw Error(`${file}: invalid package path ${p}`);
  if (path.posix.basename(s.path) !== s.id) throw Error(`${file}: the series package must be named after its id`);
  if (!s.name?.key || !s.name.en || !s.name.fr) throw Error(`${file}: name needs a key and English and French text`);
  if (!COLORS.every(c => isColor(s.colors?.[c]))) throw Error(`${file}: colors needs Color1..Color5 as [r, g, b, a]`);
  for (const [field, color] of Object.entries(s.card?.vectorParameters || {})) if (!isColor(color)) throw Error(`${file}: invalid card color ${field}`);
  return { ...s, image: path.join(directory, s.background.image) };
}

/** Native template packages the build must extract from the target build. */
const seriesTemplates = s => [s.template, s.background.template, s.card.template, s.backgroundMaterial.template];

/** The FText of the series name; its English text is the source the locres entries are checked against. */
const seriesText = s => ({ flags: 0, history: 0, namespace: s.name.namespace || '', key: s.name.key, source: s.name.en });

/** Clones a single-mip inline DXT1 UI texture and replaces its pixels with the PNG's. */
function backgroundTexture({ templateBase, image, targetPath, outBase }) {
  const { width, height, rgba } = readPng(fs.readFileSync(image));
  const pkg = Package13.read(templateBase), loaded = load(pkg.ua, pkg.ue), exp = loaded.exports[0];
  if (exp.className !== 'Texture2D') throw Error('The background template must be a Texture2D');
  const mip = mips(loaded.body, exp.propsEnd, exp.offset + exp.size, 'PF_DXT1').list;
  if (mip.length !== 1 || !(mip[0].flags & 0x40) || mip[0].x !== width || mip[0].y !== height)
    throw Error(`The background template must hold one inline ${width}x${height} DXT1 mip`);
  renameAsset(pkg, loaded.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + exp.name)), targetPath);
  const props = new Properties(pkg);
  props.set('LightingGuid', 'StructProperty', crypto.createHash('md5').update(targetPath).digest(), 'Guid');
  props.tail = Buffer.from(props.tail);
  encodeDxt1(rgba, width, height).copy(props.tail, mip[0].inlineAt - exp.propsEnd);
  props.finish();
  // Inline bulk data and the platform-data skip offset are absolute file
  // positions: the longer name table moved them.
  const result = pkg.build(), reread = load(result.ua, result.ue), re = reread.exports[0], ue = Buffer.from(result.ue);
  const moved = mips(reread.body, re.propsEnd, re.offset + re.size, 'PF_DXT1').list[0];
  ue.writeBigInt64LE(BigInt(moved.inlineAt), moved.at + 16 - result.ua.length);
  ue.writeBigInt64LE(BigInt(re.offset + re.size - 8), re.propsEnd + 20 - result.ua.length);
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  fs.writeFileSync(outBase + '.uasset', result.ua); fs.writeFileSync(outBase + '.uexp', ue);
  return { path: targetPath, size: [width, height], format: 'PF_DXT1', image: path.basename(image) };
}

/** The value of MaterialInstance.TextureParameterValues: global texture parameters set to imported textures. */
function textureParameterValues(pkg, parameters) {
  const rows = parameters.map(({ name, texture }) => Buffer.concat([
    property(pkg, 'ParameterInfo', 'StructProperty', Buffer.concat([
      property(pkg, 'Name', 'NameProperty', fname(pkg, name)),
      property(pkg, 'Association', 'ByteProperty', fname(pkg, 'GlobalParameter'), 'EMaterialParameterAssociation'),
      property(pkg, 'Index', 'IntProperty', int(-1)),
      fname(pkg, 'None')]), 'MaterialParameterInfo'),
    property(pkg, 'ParameterValue', 'ObjectProperty', int(texture)),
    fname(pkg, 'None')]));
  // An array of structs stores one property tag describing all its elements before them.
  return Buffer.concat([int(parameters.length), property(pkg, 'TextureParameterValues', 'StructProperty', Buffer.concat(rows), 'TextureParameterValue')]);
}

/** Clones a series background material instance and points its SeriesTexture parameter at the SaturnFN texture. */
function backgroundMaterial({ templateBase, targetPath, texturePath, outBase }) {
  const pkg = Package13.read(templateBase), loaded = load(pkg.ua, pkg.ue), exp = loaded.exports[0];
  if (exp.className !== 'MaterialInstanceConstant' || exp.props.some(t => t.name === 'TextureParameterValues'))
    throw Error('The background material template must be a material instance without texture overrides');
  renameAsset(pkg, loaded.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + exp.name)), targetPath);
  const texture = pkg.assetImport(texturePath, path.posix.basename(texturePath), 'Texture2D');
  pkg.addDependency(0, 1, texture);
  new Properties(pkg).set('TextureParameterValues', 'ArrayProperty', textureParameterValues(pkg, [{ name: 'SeriesTexture', texture }]), 'StructProperty').finish();
  const result = pkg.write(outBase), reread = load(result.ua, result.ue);
  if (reread.exports[0].props.some(t => t.error)) throw Error('Rewritten background material did not parse');
  return { path: targetPath, seriesTexture: texturePath };
}

/** Clones a native series definition with SaturnFN's name, colors, card and backgrounds. */
function seriesDefinition({ templateBase, series, outBase }) {
  const pkg = Package13.read(templateBase), loaded = load(pkg.ua, pkg.ue), exp = loaded.exports[0];
  if (exp.className !== 'FortItemSeriesDefinition') throw Error('Expected a native FortItemSeriesDefinition');
  const references = { BackgroundTexture: series.background.path, ItemCardMaterial: series.card.path, BackgroundMaterial: series.backgroundMaterial.path };
  // Rename the template's references before the template itself: their names contain the template series name.
  for (const [field, target] of Object.entries(references)) {
    const t = exp.props.find(p => p.name === field);
    if (t?.type !== 'SoftObjectProperty') throw Error(`The series template needs ${field}`);
    renameAsset(pkg, packagePath(loaded.names[loaded.body.readInt32LE(t.valueAt)]), target);
  }
  renameAsset(pkg, loaded.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + exp.name)), series.path);
  const colors = Buffer.concat([...COLORS.map(c => struct(pkg, c, 'LinearColor', Buffer.concat(series.colors[c].map(float)))), fname(pkg, 'None')]);
  const parts = exp.props.map(t => t.name === 'DisplayName' ? tag(pkg, 'DisplayName', 'TextProperty', text(seriesText(series)))
    : t.name === 'Colors' ? struct(pkg, 'Colors', 'FortColorPalette', colors) : loaded.body.subarray(t.start, t.valueAt + t.size));
  pkg.replaceExport(0, Buffer.concat([...parts, fname(pkg, 'None'), loaded.body.subarray(exp.propsEnd, exp.offset + exp.size)]));
  const result = pkg.write(outBase), reread = load(result.ua, result.ue);
  if (reread.exports[0].props.some(t => t.error)) throw Error('Rewritten series definition did not parse');
  for (const [field, target] of Object.entries(references)) {
    const t = reread.exports[0].props.find(p => p.name === field);
    if (reread.names[reread.body.readInt32LE(t.valueAt)] !== objectPath(target)) throw Error(`Series ${field} does not point at ${target}`);
  }
  return { path: series.path, references };
}

/** Writes the four series packages; `target` and `output` map a content path to the extracted template and the pak tree. */
function buildSeries(series, { target, output }) {
  const card = series.card, art = series.background;
  return {
    background: backgroundTexture({ templateBase: target(art.template), image: series.image, targetPath: art.path, outBase: output(art.path) }),
    card: material({ templateBase: target(card.template), targetPath: card.path, outBase: output(card.path),
      textureMappings: { [card.seriesTexture]: art.path }, vectorParameters: { ...card.vectorParameters } }),
    backgroundMaterial: backgroundMaterial({ templateBase: target(series.backgroundMaterial.template), targetPath: series.backgroundMaterial.path,
      texturePath: art.path, outBase: output(series.backgroundMaterial.path) }),
    series: seriesDefinition({ templateBase: target(series.template), series, outBase: output(series.path) }),
  };
}

module.exports = { readSeries, seriesTemplates, seriesText, buildSeries, backgroundTexture, backgroundMaterial, seriesDefinition, textureParameterValues, objectPath };

'use strict';
// Assemble a native13 MI around explicitly converted material resources. The
// original texture index order matters even when a parameter's name suggests
// a different texture; do not infer that order from naming conventions.
const path = require('node:path');
const { Package13 } = require('./package13');
const { load, readProps } = require('./tagged');
const { R } = require('./legacy');
const { property, int, float, fname, Properties, renameAsset, arrayStructRows } = require('../properties');

function parameterInfo(pkg, info) {
  if (!info || typeof info.Name !== 'string' || !['GlobalParameter', 'EMaterialParameterAssociation::GlobalParameter'].includes(info.Association) || info.Index !== -1) throw Error('Only verified global material parameters are supported');
  return Buffer.concat([
    property(pkg, 'Name', 'NameProperty', fname(pkg, info.Name)),
    property(pkg, 'Association', 'ByteProperty', fname(pkg, 'GlobalParameter'), 'EMaterialParameterAssociation'),
    property(pkg, 'Index', 'IntProperty', int(-1)), fname(pkg, 'None'),
  ]);
}
function parameterArray(pkg, name, kind, parameters, importTexture) {
  if (!['Scalar', 'Vector', 'Texture'].includes(kind) || !Array.isArray(parameters) || parameters.length > 10000) throw Error('Invalid material parameter array');
  const rows = parameters.map(p => {
    const fields = [property(pkg, 'ParameterInfo', 'StructProperty', parameterInfo(pkg, p.ParameterInfo), 'MaterialParameterInfo')];
    if (kind === 'Scalar') {
      if (!Number.isFinite(p.ParameterValue)) throw Error('Invalid scalar parameter');
      fields.push(property(pkg, 'ParameterValue', 'FloatProperty', float(p.ParameterValue)));
    } else if (kind === 'Vector') {
      const v = p.ParameterValue, channels = ['r', 'g', 'b', 'a'].map(k => v?.[k]);
      if (!channels.every(Number.isFinite)) throw Error('Invalid vector parameter');
      fields.push(property(pkg, 'ParameterValue', 'StructProperty', Buffer.concat(channels.map(float)), 'LinearColor'));
    } else {
      if (typeof importTexture !== 'function') throw Error('Texture parameters require explicit target imports');
      fields.push(property(pkg, 'ParameterValue', 'ObjectProperty', int(importTexture(p.ParameterValue))));
    }
    // Source-reader GUID strings contain the original 16 archive bytes.
    const guid = p.ExpressionGUID && !(typeof p.ExpressionGUID === 'object' && Object.keys(p.ExpressionGUID).length === 0) ? p.ExpressionGUID : '';
    if (guid && !/^[a-f0-9]{32}$/i.test(guid)) throw Error('Invalid material expression GUID');
    fields.push(property(pkg, 'ExpressionGUID', 'StructProperty', guid ? Buffer.from(guid, 'hex') : Buffer.alloc(16), 'Guid'), fname(pkg, 'None'));
    return Buffer.concat(fields);
  });
  return Buffer.concat([int(rows.length), property(pkg, name, 'StructProperty', Buffer.concat(rows), kind + 'ParameterValue')]);
}
function buildMetalInstance({ uasset, uexp, packagePath, sourceParameters, referencedTextures, textureParameters = [], resourceData }) {
  const pkg = new Package13(uasset, uexp), parsed = load(pkg.ua, pkg.ue), exp = parsed.exports[0];
  if (parsed.exports.length !== 1 || exp.className !== 'MaterialInstanceConstant' || !/^\/Game\/[A-Za-z0-9_/-]+$/.test(packagePath)) throw Error('Expected one native13 material instance and a Game destination');
  if (!Buffer.isBuffer(resourceData) || resourceData.length < 16 || !Array.isArray(referencedTextures) || !referencedTextures.length) throw Error('Converted resources and original ordered texture references are required');
  const ownPath = parsed.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + exp.name));
  if (!ownPath) throw Error('Native instance package path is missing');
  renameAsset(pkg, ownPath, packagePath);
  const imports = new Map();
  function textureImport(texture) {
    if (!texture || !/^\/Game\/[A-Za-z0-9_/-]+$/.test(texture.path) || !['Texture2D', 'CurveLinearColorAtlas'].includes(texture.className)) throw Error('Texture imports require explicit supported class and Game path');
    const key = texture.className + ':' + texture.path;
    if (!imports.has(key)) {
      const index = pkg.assetImport(texture.path, path.posix.basename(texture.path), texture.className);
      pkg.addDependency(0, 1, index); imports.set(key, index);
    }
    return imports.get(key);
  }
  const props = new Properties(pkg);
  props.set('bHasStaticPermutationResource', 'BoolProperty', true);
  props.set('ScalarParameterValues', 'ArrayProperty', parameterArray(pkg, 'ScalarParameterValues', 'Scalar', sourceParameters.ScalarParameterValues || []), 'StructProperty');
  props.set('VectorParameterValues', 'ArrayProperty', parameterArray(pkg, 'VectorParameterValues', 'Vector', sourceParameters.VectorParameterValues || []), 'StructProperty');
  props.set('TextureParameterValues', 'ArrayProperty', parameterArray(pkg, 'TextureParameterValues', 'Texture', textureParameters, textureImport), 'StructProperty');
  const references = referencedTextures.map(textureImport);
  props.set('CachedReferencedTextures', 'ArrayProperty', Buffer.concat([int(references.length), ...references.map(int)]), 'ObjectProperty');
  // UObject's optional-GUID flag precedes the material resource array. Each
  // resource has its own cooked/valid flags inside resourceData.
  if (props.tail.readUInt32LE() !== 0) throw Error('Material-instance GUID payload needs an explicit converter');
  props.tail = Buffer.concat([Buffer.from(props.tail.subarray(0, 4)), resourceData]); props.finish();
  const result = pkg.build(), checked = load(result.ua, result.ue), ce = checked.exports[0];
  if (ce.props.some(t => t.error)) throw Error('Converted material-instance tags failed readback');
  const ref = ce.props.find(t => t.name === 'CachedReferencedTextures');
  if (!ref || checked.body.readInt32LE(ref.valueAt) !== references.length) throw Error('Converted texture order failed readback');
  for (const name of ['ScalarParameterValues', 'VectorParameterValues', 'TextureParameterValues']) {
    const a = ce.props.find(t => t.name === name);
    const rows = arrayStructRows(checked, a);
    for (const row of rows) {
      const info = row.find(t => t.name === 'ParameterInfo');
      readProps(new R(checked.body, info.valueAt), checked.names, checked.ref);
    }
  }
  return { ...result, report: { packagePath, className: ce.className, originalTextureOrder: referencedTextures.map(t => t.path),
    scalarParameters: sourceParameters.ScalarParameterValues?.length || 0, vectorParameters: sourceParameters.VectorParameterValues?.length || 0,
    translatedResources: true, parentMaterialRetained: true, runtimeCompatible: false } };
}
module.exports = { parameterInfo, parameterArray, buildMetalInstance };

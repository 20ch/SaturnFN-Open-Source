'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { Package13 } = require('./lib/package13');
const { load, readProps } = require('./lib/tagged');
const { R, parse } = require('./lib/legacy');
const { parsePackage } = require('./lib/zen');
const { mips } = require('./lib/textures');
const { int, fname, str, Properties, renameAsset, arrayStructRows } = require('./properties');

function texture({ templateBase, sourceAsset, sourcePath, targetPath = sourcePath, outBase, format, srgb, lodBias = 0 }) {
  const pkg = Package13.read(templateBase), target = load(pkg.ua, pkg.ue), exp = target.exports[0];
  const originalPath = target.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + exp.name));
  renameAsset(pkg, originalPath, targetPath);
  // A cooked curve atlas carries ordinary Texture2D platform/mip data. Its
  // editable curve objects are not needed when the shader samples that atlas.
  const source = fs.readFileSync(sourceAsset), sp = parsePackage(source), se = sp.exports.find(e => /\.(?:Texture2D|CurveLinearColorAtlas)$/.test(e.className));
  if (!se) throw Error('Source is not a Texture2D: ' + sourceAsset);
  const tm = mips(target.body, exp.propsEnd, exp.offset + exp.size, format), sm = mips(source, se.dataOffset, se.dataOffset + se.serialSize, format);
  const prefixSize = tm.list[0].at - 8 - (4 + format.length + 1) - 12 - exp.propsEnd;
  if (prefixSize !== 28) throw Error('Unsupported cooked texture platform prefix: ' + prefixSize);
  const prefix = Buffer.from(target.body.subarray(exp.propsEnd, exp.propsEnd + prefixSize));
  const sidecar = ext => { const f = sourceAsset.replace(/\.uasset$/, ext); return fs.existsSync(f) ? fs.readFileSync(f) : null; };
  const ubulk = sidecar('.ubulk'), uptnl = sidecar('.uptnl');
  const read = mip => {
    const bytes = mip.flags & 0x40 ? source.subarray(mip.inlineAt, mip.inlineAt + mip.size)
      : (mip.flags & 0x800 ? uptnl : ubulk)?.subarray(mip.offset, mip.offset + mip.size);
    if (!bytes || bytes.length !== mip.size) throw Error('Missing source texture mip payload');
    return bytes;
  };
  const external = tm.list.some(m => !(m.flags & 0x40)), bulk = [], mipData = [];
  for (const m of sm.list) {
    const inline = !external || m.x <= 64, header = Buffer.alloc(24), payload = read(m);
    header.writeInt32LE(1); header.writeUInt32LE(inline ? 72 : 1281, 4); header.writeInt32LE(m.size, 8); header.writeInt32LE(m.size, 12);
    mipData.push(header); if (inline) mipData.push(payload); else bulk.push(payload);
    mipData.push(int(m.x), int(m.y), int(1));
  }
  const native = Buffer.concat([prefix, int(sm.sizeX), int(sm.sizeY), int(1), str(format), int(sm.first), int(sm.list.length), ...mipData, target.body.subarray(tm.end, exp.offset + exp.size)]);
  const props = new Properties(pkg);
  if (props.entries.has('ImportedSize')) props.set('ImportedSize', 'StructProperty', Buffer.concat([int(sm.sizeX), int(sm.sizeY)]), 'IntPoint');
  props.set('LODBias', 'IntProperty', int(lodBias));
  if (srgb !== undefined) props.set('SRGB', 'BoolProperty', srgb);
  props.tail = native; props.finish();
  const result = pkg.build(), reread = load(result.ua, result.ue), re = reread.exports[0];
  const rm = mips(reread.body, re.propsEnd, re.offset + re.size, format);
  const ue = Buffer.from(result.ue); let bulkPosition = 0;
  for (const m of rm.list) {
    const off = m.flags & 0x40 ? m.inlineAt : bulkPosition - reread.summary.bulkDataStart;
    ue.writeBigInt64LE(BigInt(off), m.at + 16 - result.ua.length);
    if (!(m.flags & 0x40)) bulkPosition += m.size;
  }
  // FTexturePlatformData's skip offset points at the terminating PixelFormat=None.
  ue.writeBigInt64LE(BigInt(re.offset + re.size - 8), re.propsEnd + 20 - result.ua.length);
  const outputBulk = Buffer.concat(bulk);
  assert.equal(bulkPosition, outputBulk.length);
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  fs.writeFileSync(outBase + '.uasset', result.ua); fs.writeFileSync(outBase + '.uexp', ue);
  if (outputBulk.length) fs.writeFileSync(outBase + '.ubulk', outputBulk);
  const combined = Buffer.concat([result.ua, ue]);
  rm.list.forEach((m, i) => {
    const offset = Number(combined.readBigInt64LE(m.at + 16)) + reread.summary.bulkDataStart;
    const data = m.flags & 0x40 ? combined.subarray(m.inlineAt, m.inlineAt + m.size) : outputBulk.subarray(offset, offset + m.size);
    assert.deepEqual(data, read(sm.list[i]), 'Texture mip must match original source bytes');
  });
  return { path: targetPath, format, size: [sm.sizeX, sm.sizeY], firstMip: sm.first, mips: rm.list.length, bytes: result.ua.length + ue.length + outputBulk.length };
}

function material({ templateBase, targetPath, textureMappings, vectorParameters = {}, scalarParameters = {}, outBase }) {
  const pkg = Package13.read(templateBase), p = load(pkg.ua, pkg.ue), e = p.exports[0];
  renameAsset(pkg, p.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + e.name)), targetPath);
  for (const [from, to] of Object.entries(textureMappings)) renameAsset(pkg, from, to);
  const data = pkg.exportData(0);
  for (const tag of e.props.filter(t => ['ScalarParameterValues', 'VectorParameterValues'].includes(t.name))) {
    for (const row of arrayStructRows(p, tag)) {
      const info = row.find(t => t.name === 'ParameterInfo'), value = row.find(t => t.name === 'ParameterValue');
      const parameter = readProps(new R(p.body, info.valueAt), p.names, p.ref).props.find(t => t.name === 'Name').value;
      if (tag.name === 'ScalarParameterValues' && scalarParameters[parameter] !== undefined) data.writeFloatLE(scalarParameters[parameter], value.valueAt - e.offset);
      if (tag.name === 'VectorParameterValues' && vectorParameters[parameter]) vectorParameters[parameter].forEach((v, i) => data.writeFloatLE(v, value.valueAt - e.offset + i * 4));
    }
  }
  pkg.replaceExport(0, data); pkg.write(outBase);
  return { path: targetPath, template: templateBase, vectorParameters, scalarParameters, preservedCookedShaderPermutation: true };
}
module.exports = { texture, material };

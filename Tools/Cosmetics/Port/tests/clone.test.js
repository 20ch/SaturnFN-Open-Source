'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { syntheticPackage } = require('./fixture'), { Package13 } = require('../lib/package13'), { load } = require('../lib/tagged');
const { cloneAsset } = require('../lib/clone'), { mips } = require('../lib/textures'), { fname, int, str } = require('../properties');
function textureFixture(directory, external) {
  const { ua, ue } = syntheticPackage(), pkg = new Package13(ua, ue);
  pkg.rename('Object', 'Texture2D'); pkg.rename('Default__Object', 'Default__Texture2D');
  const prefix = Buffer.alloc(28), mip = Buffer.alloc(24), payload = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  mip.writeInt32LE(1); mip.writeUInt32LE(external ? 1281 : 72, 4); mip.writeInt32LE(8, 8); mip.writeInt32LE(8, 12);
  pkg.replaceExport(0, Buffer.concat([fname(pkg, 'None'), prefix, int(4), int(4), int(1), str('PF_DXT1'), int(0), int(1), mip, ...(external ? [] : [payload]), int(4), int(4), int(1), fname(pkg, 'None')]));
  const built = pkg.build(), parsed = load(built.ua, built.ue), exp = parsed.exports[0], list = mips(parsed.body, exp.propsEnd, exp.offset + exp.size, 'PF_DXT1').list;
  built.ue.writeBigInt64LE(BigInt(exp.offset + exp.size - 8), exp.propsEnd + 20 - built.ua.length);
  built.ue.writeBigInt64LE(BigInt(external ? -parsed.summary.bulkDataStart : list[0].inlineAt), list[0].at + 16 - built.ua.length);
  const base = path.join(directory, 'Texture'); fs.writeFileSync(base + '.uasset', built.ua); fs.writeFileSync(base + '.uexp', built.ue);
  if (external) fs.writeFileSync(base + '.ubulk', payload);
  return { base, payload, originalHeaderSize: built.ua.length };
}
for (const external of [false, true]) test(`renaming a ${external ? 'streamed' : 'fully inline'} texture relocates its platform skip pointer`, t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmetic-texture-clone-')); t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const fixture = textureFixture(directory, external), output = path.join(directory, 'Renamed');
  const result = cloneAsset({ templateBase: fixture.base, outBase: output, replacements: [['Asset', 'HistorianTextureWithALongerName']], format: 'PF_DXT1' });
  const parsed = load(result.ua, result.ue), exp = parsed.exports[0], mip = mips(parsed.body, exp.propsEnd, exp.offset + exp.size, 'PF_DXT1').list[0];
  assert(result.ua.length > fixture.originalHeaderSize); assert.equal(result.relocatedTextureSkips, 1);
  assert.equal(Number(parsed.body.readBigInt64LE(exp.propsEnd + 20)), exp.offset + exp.size - 8);
  if (external) {
    assert.equal(mip.offset + parsed.summary.bulkDataStart, 0); assert.equal(result.relocatedBulkFields, 1);
    assert.deepEqual(fs.readFileSync(output + '.ubulk'), fixture.payload);
  } else assert.deepEqual(parsed.body.subarray(mip.inlineAt, mip.inlineAt + mip.size), fixture.payload);
});

'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { renderLod } = require('../skeleton/mesh');
const { portrait } = require('../skeleton/art');
const { C, section } = require('../lib/lod');
const { readPayload } = require('../lib/tails/bone-palettes');
const { parse13 } = require('../lib/skelmesh');
const { load } = require('../lib/tagged');
const { readValues, objectPath } = require('../lib/tagged-values');
const { readLocalization } = require('../item-definition');
const { SHARED } = require('../lib/layers');
const descriptor = require('../configs/skeleton.json');

test('Skeleton keeps the parent chain and rigid weights in the native Mac vertex buffers', () => {
  const bones = [{ name: 'root', parent: -1 }, { name: 'spine', parent: 0 }, { name: 'head', parent: 1 }];
  const triangle = ['head', [[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 1, 2]]];
  const buffer = renderLod([triangle], bones), c = C(buffer, 10);
  const indices = () => Array.from({ length: c.i32() }, c.u16);
  assert.deepEqual(indices(), [0, 1, 2]);
  assert.equal(c.i32(), 1);
  const s = section(c, false);
  assert.deepEqual(s.boneMap, [2]);
  assert.equal(s.numVertices, 3);
  assert.equal(s.numTriangles, 1);
  c.take(c.i32()*4);
  assert.equal(c.i32(), 3);
  c.take(3*8 + 4);
  assert.deepEqual(indices(), [0, 1, 2]);
  const payload = readPayload(c.take(c.i32()));
  assert.equal(c.p, buffer.length);
  assert.deepEqual([...payload.indices.data], [0, 0, 2, 0, 1, 0]);
  for (let i = 0; i < 3; i++) {
    assert.equal(payload.tangents.data.readInt8(i*8+6), 127);
    assert.deepEqual([...payload.weights.data.subarray(i*8, i*8+8)], [0, 0, 0, 0, 255, 0, 0, 0]);
  }
  assert.throws(() => renderLod([triangle], bones.slice(0, 2)), /Missing bind joint/);
});

test('Skeleton BC3 locker portraits preserve a transparent corner and an opaque forehead', () => {
  for (const size of [128, 512]) {
    const image = portrait(size);
    assert.equal(image.length, size*size);
    assert.equal(image[0], 0);
    assert.equal(image[(size/4)*size + (size/2)*4], 255);
  }
});

test('Skeleton white has a different diffuse and preview without changing the portrait alpha', () => {
  const { carbon } = require('../skeleton/art');
  assert.notDeepEqual(carbon(false), carbon(false, true));
  const original = portrait(128), white = portrait(128, true);
  assert.notDeepEqual(original, white);
  for (let i = 0; i < original.length; i += 16)
    assert.deepEqual(white.subarray(i, i + 8), original.subarray(i, i + 8));
});

const work = process.env.SKELETON_WORK;
test('built Skeleton resolves both parts, all LODs, French bio and native pawn', { skip: !work }, () => {
  const read = p => fs.readFileSync(path.join(work, 'out', p.replace(/^\/Game\//, 'FortniteGame/Content/')));
  const asset = p => load(read(p + '.uasset'), read(p + '.uexp'));
  const values = obj => {
    const [name, leaf] = obj.split('.'), pkg = asset(name);
    return readValues(pkg, pkg.exports.find(e => e.name === leaf));
  };
  const [entry] = JSON.parse(fs.readFileSync(path.join(work, 'cosmetic-manifest.json'))).cosmetics;
  assert.equal(entry.templateId, 'AthenaCharacter:' + descriptor.skin.id);
  const item = values(entry.path), hero = values(item.HeroDefinition);
  assert.deepEqual(entry.variants, [{ channel: 'Material', active: 'Mat1', owned: ['Mat1', 'Mat2'] }]);
  const cid = asset(entry.path.split('.')[0]);
  const channel = cid.exports.find(e => e.className === 'FortCosmeticMaterialVariant');
  assert.deepEqual(item.ItemVariants, ['export:' + channel.name]);
  const options = readValues(cid, channel).MaterialOptions;
  assert.deepEqual(options.map(o => o.bIsDefault), [true, false]);
  assert.deepEqual(options.map(o => o.CustomizationVariantTag.TagName), ['Cosmetics.Variant.Property.Mat1', 'Cosmetics.Variant.Property.Mat2']);
  assert.ok(options.every(o => o.bStartUnlocked));
  const [swap] = options[1].VariantMaterials;
  assert.match(swap.MaterialToSwap, /MI_Skeleton_Carbon$/);
  const diffuse = values(swap.OverrideMaterial).TextureParameterValues.find(p => p.ParameterInfo.Name === 'Diffuse');
  assert.match(diffuse.ParameterValue, /T_Skeleton_White_D$/);
  assert.equal(item.Series, entry.series.path);
  assert.equal(item.SmallPreviewImage, entry.icons.small);
  assert.equal(item.LargePreviewImage, entry.icons.large);
  assert.equal(hero.OverridePawnClass, '/Game/Athena/PlayerPawn_Athena.PlayerPawn_Athena_C');
  assert.equal(hero.LegacyStatHandle.RowName, 'PlayerLoadout_AthenaPlayer');
  const parts = values(hero.Specializations[0]).CharacterParts.map(values);
  assert.equal(parts.length, 2);
  const body = asset(parts.find(p => p.CharacterPartType === 'EFortCustomPartType::Body').SkeletalMesh.split('.')[0]);
  const nativeReference = name => {
    const tag = body.exports[0].props.find(t => t.name === name);
    return objectPath(body, body.body.readInt32LE(tag.valueAt));
  };
  assert.match(nativeReference('Skeleton'), /\/SK_M_Med_Soldier_04_Skeleton\.SK_M_Med_Soldier_04_Skeleton$/);
  assert.match(nativeReference('PhysicsAsset'), /\/M_MED_Soldier_04_CapeColliders\.M_MED_Soldier_04_CapeColliders$/);
  for (const part of parts) {
    const pkg = asset(part.SkeletalMesh.split('.')[0]), e = pkg.exports[0];
    const mesh = parse13(pkg.body, e.propsEnd + 4);
    assert.equal(mesh.lodCount, 4);
    let last = Infinity;
    for (const lod of mesh.lods) {
      const [s] = lod.secs;
      assert.ok(s.numTriangles > 0 && s.numTriangles < last);
      last = s.numTriangles;
      assert.ok(s.boneMap.length <= 75 && s.boneMap.every(i => lod.active.includes(i)));
      const data = readPayload(pkg.body.subarray(lod.dataAt, lod.dataEnd));
      assert.equal(data.indices.n, s.numTriangles*3);
      assert.equal(data.positions.n, s.numVertices);
      for (let i = 0; i < data.indices.n; i++) assert.ok(data.indices.data.readUInt16LE(i*2) < s.numVertices);
      for (let i = 0; i < s.numVertices; i++) {
        assert.ok(data.weights.data[i*8] < s.boneMap.length);
        assert.equal(data.weights.data[i*8 + 4], 255);
      }
    }
  }
  const loc = readLocalization(read(SHARED.text('fr')));
  assert.equal(loc.get('SaturnFN\0' + descriptor.skin.id + '_Description').value, descriptor.skin.description.fr);
});

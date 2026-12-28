'use strict';
// Skin port building blocks, on small synthetic data (no build or key needed).
const test = require('node:test'), assert = require('node:assert/strict');
const { Cursor } = require('../lib/unversioned'), { NameTable, adaptField } = require('../lib/tagged-writer');
const { readBytecode, rewriteBytecode } = require('../lib/kismet');
const { copyRecords, readField, writeField } = require('../lib/blueprint');
const { convertSkeletonTail } = require('../lib/tails/skeleton');
const { convertTextureTail } = require('../lib/tails/texture');
const { convertSection } = require('../lib/tails/skeletal-mesh');
const { permutationKey, permutationOf } = require('../lib/material-donors');
const { variantBundles, heroBundles } = require('../skin');

const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const fname = (index, number = 0) => Buffer.concat([u32(index), u32(number)]);
const i64 = n => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(n)); return b; };
const fstr = s => Buffer.concat([i32(s.length + 1), Buffer.from(s + '\0', 'latin1')]);

// BlueprintUpdateAnimation of a 17.40 anim blueprint: LetValueOnPersistentFrame K2Node_Event_DeltaTimeX <- DeltaTimeX,
// then the ubergraph called at entry 10.
const updateAnimation = Buffer.concat([Buffer.from([0x64]), i32(1), fname(0x7b), i32(1), Buffer.from([0x00]), i32(1), fname(0x55), i32(2),
  Buffer.from([0x46]), i32(1), Buffer.from([0x1d]), i32(10), Buffer.from([0x16, 0x04, 0x0b, 0x53])]);

test('bytecode references are found and remapped without moving any other byte', () => {
  assert.equal(updateAnimation.length, 48);
  const walked = readBytecode(updateAnimation);
  assert.deepEqual(walked.references.map(r => r.kind), ['field', 'field', 'object']);
  const identity = { name: r => fname(r.index, r.number), object: i => i, field: r => ({ names: r.names.map(n => fname(n.index, n.number)), owner: r.owner }) };
  assert.deepEqual(rewriteBytecode(updateAnimation, walked, identity), updateAnimation);
  const moved = rewriteBytecode(updateAnimation, walked, { ...identity, object: i => -i - 5, field: r => ({ names: r.names.map(() => fname(3)), owner: r.owner + 1 }) });
  assert.equal(moved.length, updateAnimation.length);
  assert.equal(moved.readInt32LE(walked.references[2].at), -6);
  assert.equal(moved.readUInt32LE(walked.references[0].at + 4), 3);
  assert.throws(() => readBytecode(Buffer.from([0x37])), /Unknown bytecode token 0x37/);
});

test('a property access copy becomes a 13.40 exposed value copy record', () => {
  const library = {
    PathSegments: [
      { Name: 'head_lift', Property: { path: ['head_lift'], owner: 4 }, ArrayIndex: -1, Flags: 2, Function: 0 },
      { Name: 'AnimGraphNode_ModifyBone', Property: { path: ['AnimGraphNode_ModifyBone'], owner: 4 }, ArrayIndex: -1, Flags: 1, Function: 0 },
      { Name: 'Alpha', Property: { path: ['Alpha'], owner: -24 }, ArrayIndex: -1, Flags: 2, Function: 0 }],
    SrcPaths: [{ PathSegmentStartIndex: 0, PathSegmentCount: 1 }], DestPaths: [{ PathSegmentStartIndex: 1, PathSegmentCount: 2 }],
    CopyBatches: { Copies: [{ AccessIndex: 0, DestAccessStartIndex: 0, DestAccessEndIndex: 1, Type: 'EPropertyAccessCopyType::Plain' }] },
  };
  const handler = { ValueHandlerNodeProperty: { path: ['AnimGraphNode_ModifyBone'], owner: 4 }, CopyRecords: [{ CopyIndex: 0, PostCopyOperation: 'None' }] };
  const [record] = copyRecords(library, handler, { sizeOf: (owner, name) => owner === -24 && name === 'Alpha' ? 4 : 0, classIndex: 4, postCopyName: () => 0 });
  assert.deepEqual(record, { SourcePropertyName: 'head_lift', SourceSubPropertyName: 'None', SourceArrayIndex: 0, bInstanceIsTarget: false, PostCopyOperation: 0,
    DestProperty: { path: ['Alpha'], owner: -24 }, DestArrayIndex: 0, Size: 4, CachedSourceProperty: { path: ['head_lift'], owner: 4 },
    CachedSourceStructSubProperty: { path: [], owner: 0 } });
  library.CopyBatches.Copies[0].Type = 'EPropertyAccessCopyType::PromoteBoolToFloat';
  assert.throws(() => copyRecords(library, handler, { sizeOf: () => 4, classIndex: 4, postCopyName: () => 0 }), /has no 13.40 form/);
});

test('a blueprint property is written back with remapped names and objects', () => {
  const names = ['None', 'FloatProperty', 'cloth_lift'];
  const float = Buffer.concat([fname(1), fname(2), u32(1), i32(1), i32(4), i64(0x94), Buffer.from([0, 0]), fname(0), Buffer.from([0])]);
  const field = readField(new Cursor(float, names, 0));
  assert.deepEqual([field.type, field.name, field.elementSize], ['FloatProperty', 'cloth_lift', 4]);
  const table = new NameTable(), written = writeField(field, { name: n => table.fname(n), object: i => i });
  assert.equal(written.length, float.length);
  assert.deepEqual(readField(new Cursor(written, table.names, 0)), field);
});

test('a skeleton tail keeps its bones, poses and curves with names moved to the new table', () => {
  const names = ['None', 'root', 'pelvis', 'AnimationCurves', 'jaw_open'], pose = Buffer.alloc(40, 1);
  const tail = Buffer.concat([i32(2), fname(1), i32(-1), fname(2), i32(0), i32(2), pose, pose, i32(2), fname(1), i32(0), fname(2), i32(1), i32(0),
    Buffer.alloc(16, 7), i32(1), fname(3), i32(1), fname(4), u32(0), u32(1), i32(0), Buffer.from([2]), Buffer.from([1, 0])]);
  const table = new NameTable(), cursor = new Cursor(tail, names, 0);
  const out = convertSkeletonTail(cursor, { names: table });
  assert.equal(cursor.at, tail.length);
  assert.equal(out.length, tail.length);
  assert.deepEqual(table.names.slice(0, 2), ['root', 'pelvis']);
  assert.throws(() => convertSkeletonTail(new Cursor(Buffer.concat([tail.subarray(0, -2), Buffer.from([0, 0])]), names, 0), { names: new NameTable() }), /terminator/);
});

test('texture mips keep their payloads: inline ones in the export, streamed and optional ones in .ubulk', () => {
  const names = ['None', 'PF_DXT1'], big = Buffer.alloc(32, 9), small = Buffer.alloc(8, 5);
  const mip = (flags, size, offset, inline, x) => Buffer.concat([u32(1), u32(flags), i32(size), i32(size), i64(offset), inline || Buffer.alloc(0), i32(x), i32(x), i32(1)]);
  const tail = Buffer.concat([Buffer.from([1, 0, 1, 0]), u32(1), fname(1), i64(0), i32(8), i32(8), u32(1), fstr('PF_DXT1'), i32(0), i32(2),
    mip(0x10d01, 32, 0, null, 8), mip(0x48, 8, 0, small, 4), u32(0), fname(0)]);
  const cursor = new Cursor(tail, names, 0), table = new NameTable();
  const result = convertTextureTail(cursor, { names: table, sourceBulk: { uptnl: big }, export: { name: 'T' } });
  assert.equal(cursor.at, tail.length);
  assert.deepEqual(result.bulk, big);
  assert.deepEqual(result.fixups.map(f => f.kind), ['bulkOffset', 'exportOffset', 'exportOffset']);
  assert.equal(result.data.readUInt32LE(result.fixups[0].at - 12), 0x501);           // cooked, flags, count, size, then the offset
  assert.deepEqual(result.data.subarray(result.fixups[1].value, result.fixups[1].value + 8), small);
});

test('a 17.40 render section loses its tangent mask channel byte; cloth sections stop the port', () => {
  const section = cloth => Buffer.concat([Buffer.from([0, 0]), Buffer.from([0, 0]), u32(0), u32(12), u32(0), Buffer.from([3]), u32(1), u32(0), i32(0), i32(2), Buffer.from([0, 0, 1, 0]),
    u32(9), i32(4), Buffer.from(cloth ? [0, 0] : [0xff, 0xff]), Buffer.alloc(16), i32(0), i32(0), i32(0), u32(0)]);
  const converted = convertSection(new Cursor(section(false), [], 0));
  assert.equal(converted.maskChannel, 3);
  assert.equal(converted.data.length, section(false).length - 1);
  assert.throws(() => convertSection(new Cursor(section(true), [], 0)), /cloth/);
});

test('a static permutation reads the same from 13.40 tags and 17.40 values', () => {
  const nativeValues = { StaticParameters: { StaticSwitchParameters: [{ ParameterInfo: { Name: 'Use Cloth fuzz' }, Value: true, bOverride: true }],
    StaticComponentMaskParameters: [{ ParameterInfo: { Name: 'Cloth Channel' }, R: true, G: false, B: false, A: false, bOverride: true }] },
    BasePropertyOverrides: { ShadingModel: 'MSM_FromMaterialExpression', OpacityMaskClipValue: 0.3333 } };
  const sourceValues = { ...nativeValues, BasePropertyOverrides: { bOverride_TwoSided: false, ShadingModel: 'EMaterialShadingModel::MSM_FromMaterialExpression' } };
  const parent = '/Game/Packages/Fortress_SharedMaterials/MaterialInstances/CharacterShader_Male.CharacterShader_Male';
  assert.equal(permutationKey(permutationOf(nativeValues, parent)), permutationKey(permutationOf(sourceValues, parent.split('.')[0])));
  const twoSided = { ...sourceValues, BasePropertyOverrides: { bOverride_TwoSided: true, TwoSided: true } };
  assert.notEqual(permutationKey(permutationOf(twoSided, parent)), permutationKey(permutationOf(nativeValues, parent)));
});

test('outfit bundles follow 13.40: style previews and swapped textures for menus, specializations for the avatar', () => {
  const soft = p => ({ assetPathName: p, subPathString: '' });
  const variants = [{ PartOptions: [{ PreviewImage: soft('/Game/I/A.A'), VariantMaterialParams: [{ TextureParams: [{ ParamName: 'Diffuse', Value: soft('/Game/T/D.D') }] }] },
    { PreviewImage: soft('/Game/I/B.B') }] }];
  assert.deepEqual(variantBundles(variants), { Menu: ['/Game/I/A.A', '/Game/T/D.D', '/Game/I/B.B'], Equipped: ['/Game/T/D.D'] });
  const hero = heroBundles({ Specializations: [soft('/Game/H/HS.HS')], FrontendAnimMontageIdleOverride: soft('/Game/M/Idle.Idle') });
  assert.deepEqual(hero.bundles, { ItemDetails: ['/Game/H/HS.HS', '/Game/M/Idle.Idle'], AvatarDisplay: ['/Game/H/HS.HS', '/Game/M/Idle.Idle'], Menu: ['/Game/M/Idle.Idle'] });
});

test('a 17.40 value is written with the type 13.40 declares for the same property', () => {
  assert.deepEqual(adaptField({ type: 'EnumProperty', enum: 'ETextureGroup', inner: { type: 'ByteProperty' } }, { raw: 2 }, { type: 'ByteProperty', enum: 'TextureGroup' }),
    { field: { type: 'ByteProperty', enum: 'TextureGroup', sourceEnum: 'ETextureGroup' }, value: 2 });
  assert.equal(adaptField({ type: 'SoftObjectProperty' }, {}, { type: 'SoftClassProperty' }).field.type, 'SoftClassProperty');
  assert.equal(adaptField({ type: 'WeakObjectProperty' }, -3, { type: 'ObjectProperty' }).field.type, 'ObjectProperty');
  assert.equal(adaptField({ type: 'FloatProperty' }, 1, { type: 'IntProperty' }), null);
});

const { convertSkinWeightProfiles } = require('../lib/tails/skeletal-mesh');
const { scriptRelocations } = require('../lib/package-convert');
const { NATIVE_STRUCTS } = require('../lib/unversioned');
const { NOT_IN_13, TAGS_NOT_IN_13 } = require('../skin');

// The override block of one skin weight profile: bone ids, weights, weights per vertex, vertex → influence map.
const overrides = Buffer.concat([i32(2), Buffer.from([3, 4]), i32(2), Buffer.from([200, 55]), Buffer.from([8]), i32(1), u32(7), u32(0)]);

test('skin weight profile keys become FNames, streamed (string) or inline (17.40 FName)', () => {
  const names = new NameTable(), fnameOf = text => names.fname(text), buffers = Buffer.from('vertex data');
  const streamed = Buffer.concat([buffers, i32(1), fstr('Alternative'), overrides]);
  const converted = convertSkinWeightProfiles(streamed, { profileNames: ['Alternative'], sourceName: () => null, fname: fnameOf });
  assert.equal(converted.sourceKeyBytes, 16);
  assert.deepEqual(converted.data, Buffer.concat([buffers, i32(1), fname(names.add('Alternative')), overrides]));
  const inline = Buffer.concat([buffers, i32(1), fname(5), overrides]);
  const fromInline = convertSkinWeightProfiles(inline, { profileNames: ['Alternative'], sourceName: index => index === 5 ? 'Alternative' : null, fname: fnameOf });
  assert.equal(fromInline.sourceKeyBytes, 8);
  assert.deepEqual(fromInline.data, converted.data);
  // A payload that does not end with a declared profile is not touched.
  assert.equal(convertSkinWeightProfiles(Buffer.concat([buffers, i32(0)]), { profileNames: ['Alternative'], sourceName: () => null, fname: fnameOf }), null);
});

test('a script type that moved to another module is imported from where 13.40 has it', () => {
  const relocate = scriptRelocations({ '/Script/Engine.PhysicalMaterial': 'Class', '/Script/Engine.Actor': 'Class', '/Script/A.Twin': 'Class', '/Script/B.Twin': 'Class' });
  assert.equal(relocate('/Script/PhysicsCore.PhysicalMaterial'), '/Script/Engine.PhysicalMaterial');
  assert.equal(relocate('/Script/Engine.Actor'), '/Script/Engine.Actor');
  assert.equal(relocate('/Script/C.Twin'), '/Script/C.Twin');             // ambiguous: left as is (and reported missing)
});

test('the default object of a moved class is imported from the class 13.40 module', () => {
  // The client refused F_MED_Kepler_PhysMat: "Missing Dependency, request for /Script/PhysicsCore.Default__PhysicalMaterial".
  const { ImportTable } = require('../lib/package-convert'), kinds = { '/Script/Engine.PhysicalMaterial': 'Class' };
  const table = new ImportTable(new NameTable(), {}, scriptRelocations(kinds));
  const index = table.resolved({ script: true, path: '/Script/PhysicsCore.Default__PhysicalMaterial', outerPath: '/Script/PhysicsCore', name: 'Default__PhysicalMaterial' }, kinds);
  const entry = table.entries[-index - 1], outer = table.entries[-entry.outer - 1];
  assert.deepEqual([entry.classPackage, entry.className, entry.name], ['/Script/Engine', 'PhysicalMaterial', 'Default__PhysicalMaterial']);
  assert.equal(outer.name, '/Script/Engine');
});

test('dropped 4.26 settings are tolerated only with the values that change nothing in 13.40', () => {
  const retargeting = enabled => ({ struct: 'RotationRetargetingInfo', properties: [{ name: 'bEnabled', value: enabled }] });
  const { harmless } = NOT_IN_13['AnimNode_AnimDynamics.RetargetingSettings'];
  assert.equal(harmless(retargeting(false)), true);
  assert.equal(harmless(retargeting(true)), false);
  assert.ok(TAGS_NOT_IN_13['Cosmetics.FrontEndPose.IsRebirth']);
  // A rich curve's key handle map is serialized only into the undo buffer: no bytes in cooked data.
  assert.deepEqual(NATIVE_STRUCTS.KeyHandleMap(new Cursor(Buffer.alloc(0), [])), {});
});

test('a weak pointer is tagged as an object, as the 13.40 cooker writes it', () => {
  const { TaggedWriter } = require('../lib/tagged-writer');
  const names = new NameTable(), writer = new TaggedWriter({ names, reference: index => index, schema: () => null, mappings: { structs: {} } });
  const tag = writer.writeTag('SourceMeshComponent', { type: 'WeakObjectProperty' }, -2);
  // name, type, size, array index, has-guid byte, value
  assert.equal(names.names[tag.readInt32LE(8)], 'ObjectProperty');
  assert.equal(tag.readInt32LE(16), 4);
  assert.equal(tag.readInt32LE(tag.length - 4), -2);
});

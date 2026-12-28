'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { passthroughNodes, rigPackages, passthroughProperty, rigBytecodeUses, PASSTHROUGH } = require('../lib/anim-passthrough');
const { ImportTable } = require('../lib/package-convert'), { NameTable } = require('../lib/tagged-writer');

// Dude's anim blueprint (M_MED_Cashier_AnimBP): a root, two Control Rig deformers, then physics.
const imports = [
  { path: '/Script/Engine.AnimNode_Root' }, { path: '/Script/ControlRig.AnimNode_ControlRig' }, { path: '/Script/AnimGraphRuntime.AnimNode_RigidBody' },
  { path: '/Game/M_MED_Cashier_Deform_CtrlRig_twists_2.M_MED_Cashier_Deform_CtrlRig_twists_2_C', packagePath: '/Game/M_MED_Cashier_Deform_CtrlRig_twists_2', className: '/Script/ControlRig.ControlRigBlueprintGeneratedClass' },
  { path: '/Game/M_MED_Cashier_Deform_CtrlRig_twists_2.DataSourceRegistry', packagePath: '/Game/M_MED_Cashier_Deform_CtrlRig_twists_2', className: '/Script/ControlRig.AnimationDataSourceRegistry' },
];
const field = (name, struct) => ({ type: 'StructProperty', name, struct });
const animBlueprint = (fields) => ({ name: 'M_MED_Cashier_AnimBP_C', fields, importOf: index => imports[-index - 1] });

test('Control Rig nodes are found among the anim node fields, and their rigs among the imports', () => {
  const nodes = passthroughNodes([animBlueprint([field('AnimGraphNode_Root', -1), field('AnimGraphNode_ControlRig', -2), field('AnimGraphNode_ControlRig_1', -2), field('AnimGraphNode_RigidBody', -3)])]);
  assert.deepEqual(nodes.map(n => [n.field, n.struct, n.structIndex]), [['AnimGraphNode_ControlRig', 'AnimNode_ControlRig', -2], ['AnimGraphNode_ControlRig_1', 'AnimNode_ControlRig', -2]]);
  assert.deepEqual(rigPackages(imports), ['/Game/M_MED_Cashier_Deform_CtrlRig_twists_2']);
  // A Control Rig node this port does not know is refused by name rather than guessed.
  const unknown = [{ path: '/Script/ControlRig.AnimNode_ControlRigFuture' }];
  assert.throws(() => passthroughNodes([{ name: 'X_C', fields: [field('Node', -1)], importOf: i => unknown[-i - 1] }]), /AnimNode_ControlRigFuture has no 13.40 passthrough/);
});

test('a Control Rig node becomes a root node fed by the same pose link; its rig settings go', () => {
  const link = { name: 'Source', field: { type: 'StructProperty', struct: 'PoseLink' }, value: { struct: 'PoseLink', properties: [{ name: 'LinkID', field: { type: 'IntProperty' }, value: 7 }] } };
  const node = { name: 'AnimGraphNode_ControlRig', index: 0, field: { type: 'StructProperty', struct: 'AnimNode_ControlRig' },
    value: { struct: 'AnimNode_ControlRig', properties: [link, { name: 'ControlRigClass', field: { type: 'ObjectProperty' }, value: -4 }, { name: 'Alpha', field: { type: 'FloatProperty' }, value: 1 }] } };
  const root = passthroughProperty(node);
  assert.deepEqual(root.field, { type: 'StructProperty', struct: 'AnimNode_Root' });
  assert.equal(root.name, 'AnimGraphNode_ControlRig', 'the node keeps its place, so pose link indices stay valid');
  assert.deepEqual(root.value.properties.map(p => [p.name, p.value.properties[0].value]), [['Result', 7]]);
  assert.equal(JSON.stringify(root).includes('ControlRigClass'), false, 'the rig class is no longer referenced');
  // A node fed by an input pose node reads InputPose instead.
  const input = passthroughProperty({ name: 'N', field: { type: 'StructProperty', struct: 'AnimNode_ControlRigInputPose' }, value: { struct: 'AnimNode_ControlRigInputPose', properties: [{ ...link, name: 'InputPose' }] } });
  assert.equal(input.value.properties[0].name, 'Result');
});

test('blueprint code reading a node member or calling into a rig is detected', () => {
  const bytecode = { references: [{ kind: 'field', owner: -3, names: [] }, { kind: 'object', index: -1 }] };
  const rigs = new Set(rigPackages(imports)), rigImport = index => rigs.has(imports[-index - 1]?.packagePath);
  assert.equal(rigBytecodeUses(bytecode, { structIndices: new Set([-2]), rigImport }).length, 0);
  assert.equal(rigBytecodeUses({ references: [{ kind: 'field', owner: -2, names: [] }] }, { structIndices: new Set([-2]), rigImport }).length, 1);
  assert.equal(rigBytecodeUses({ references: [{ kind: 'object', index: -5 }] }, { structIndices: new Set([-2]), rigImport }).length, 1);
});

test('the node struct import is replaced by the 13.40 root node struct', () => {
  const kinds = { '/Script/Engine.AnimNode_Root': 'ScriptStruct' }, table = new ImportTable(new NameTable(), { '/Script/ControlRig.AnimNode_ControlRig': PASSTHROUGH.path }, p => p);
  const index = table.resolved({ script: true, path: '/Script/ControlRig.AnimNode_ControlRig', outerPath: '/Script/ControlRig', name: 'AnimNode_ControlRig' }, kinds);
  const entry = table.entries[-index - 1], outer = table.entries[-entry.outer - 1];
  assert.deepEqual([entry.classPackage, entry.className, entry.name, outer.name], ['/Script/CoreUObject', 'ScriptStruct', 'AnimNode_Root', '/Script/Engine']);
  assert.throws(() => new ImportTable(new NameTable(), { '/Script/A.B': '/Script/Engine.Missing' }).resolved({ script: true, path: '/Script/A.B', outerPath: '/Script/A', name: 'B' }, kinds), /Unknown 13.40 object kind/);
});

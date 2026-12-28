'use strict';

const { load, readProps } = require('./tagged');
const { R } = require('./legacy');

function configureRigidBody(pkg, { physics, settings, gravity, baseBone }) {
  const tagged = load(pkg.ua, pkg.ue);
  const index = tagged.exports.findIndex(entry => entry.name.startsWith('Default__') && entry.className.endsWith('_C'));
  const defaults = tagged.exports[index];
  const nodes = defaults?.props.filter(prop => prop.struct === 'AnimNode_RigidBody') ?? [];
  const assets = tagged.imports.filter(entry => entry.className === 'PhysicsAsset');
  if (nodes.length !== 1 || assets.length !== 1) throw Error('Expected one native RigidBody node and physics asset');

  const properties = at => readProps(new R(tagged.body, at), tagged.names, tagged.ref).props;
  const node = properties(nodes[0].valueAt);
  const asset = assets[0], oldPackage = tagged.imports[-asset.outer - 1]?.name;
  if (!oldPackage || node.find(prop => prop.name === 'OverridePhysicsAsset')?.value !== asset.name)
    throw Error('The native RigidBody node must use an explicit physics asset');
  pkg.rename(oldPackage, physics);
  pkg.rename(asset.name, physics.split('/').pop());

  const bytes = pkg.exportData(index);
  const field = (props, name, type, size) => {
    const prop = props.find(prop => prop.name === name);
    if (!prop || prop.type !== type || prop.size !== size) throw Error('Unexpected RigidBody field ' + name);
    return prop.valueAt - defaults.offset;
  };
  const vector = (props, name, value) => {
    const at = field(props, name, 'StructProperty', 12);
    for (const [axis, component] of ['x', 'y', 'z'].entries())
      bytes.writeFloatLE(value[component], at + axis * 4);
  };
  const bone = properties(node.find(prop => prop.name === 'BaseBoneRef').valueAt);
  const boneAt = field(bone, 'BoneName', 'NameProperty', 8);
  bytes.writeInt32LE(pkg.nameIndex(baseBone), boneAt);
  bytes.writeInt32LE(0, boneAt + 4);
  const override = field(node, 'bOverrideWorldGravity', 'BoolProperty', 0);
  // The cooked bool value precedes the property-GUID flag.
  bytes[override - 2] = gravity ? 1 : 0;
  if (gravity) vector(node, 'OverrideWorldGravity', gravity);
  for (const name of ['ComponentLinearAccScale', 'ComponentLinearVelScale'])
    if (settings?.[name]) vector(node, name, settings[name]);

  const sim = settings?.SimSpaceSettings;
  if (sim) {
    const fields = properties(node.find(prop => prop.name === 'SimSpaceSettings').valueAt);
    const floats = { ...sim, MasterAlpha: sim.WorldAlpha };
    // The 13.40 field represents a single drag value.
    const drag = sim.ExternalLinearDragV;
    if (drag && drag.x === drag.y && drag.y === drag.z) floats.ExternalLinearDrag = drag.x;
    for (const { name, valueAt } of fields.filter(prop => prop.type === 'FloatProperty' && Number.isFinite(floats[prop.name])))
      bytes.writeFloatLE(floats[name], valueAt - defaults.offset);
    for (const name of ['ExternalLinearVelocity', 'ExternalAngularVelocity'])
      if (sim[name]) vector(fields, name, sim[name]);
  }
  pkg.replaceExport(index, bytes);
}

module.exports = { configureRigidBody };

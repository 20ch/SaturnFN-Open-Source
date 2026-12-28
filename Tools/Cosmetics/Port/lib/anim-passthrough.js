'use strict';
// Control Rig (UE 4.26 rig graphs, /Script/ControlRig) does not exist in 13.40. Season 17 outfits run it from their
// animation blueprints for deformation helpers: twist bones, muscle volumes, corrective "sculpt" bones, all driven
// from the animated skeleton. Each Control Rig node of an anim graph becomes a root node (FAnimNode_Root) that
// passes its input pose through. The outfit then animates as in 17.40 except for those helper bones, which follow
// their parent in their reference pose: no twist spread along the forearm, no corrective bulge.
//
// The anim graph links nodes by their index among the class's anim node properties (FPoseLink::LinkID): the node
// keeps its place in the class, its struct alone changes, so every link stays valid. The rig classes it ran are
// no longer referenced and are not ported.

/** 17.40 Control Rig anim nodes, with the pose link that feeds them. */
const PASSTHROUGH_NODES = Object.freeze({
  AnimNode_ControlRig: 'Source', AnimNode_ControlRigBase: 'Source', AnimNode_ControlRig_ExternalSource: 'Source', AnimNode_ControlRigInputPose: 'InputPose',
});
const MODULE = '/Script/ControlRig.', PASSTHROUGH = { struct: 'AnimNode_Root', path: '/Script/Engine.AnimNode_Root', pose: 'Result' };
const RIG_CLASS = '/Script/ControlRig.ControlRigBlueprintGeneratedClass';

/** The Control Rig nodes among the fields of `classes` (lib/blueprint.js classSchemas): [{ className, field,
 *  struct, structIndex }]. A Control Rig struct this port does not know is refused by name. */
function passthroughNodes(classes) {
  const nodes = [];
  for (const c of classes) for (const f of c.fields) {
    if (f.type !== 'StructProperty') continue;
    const imported = c.importOf(f.struct);
    if (!imported?.path?.startsWith(MODULE)) continue;
    const struct = imported.path.slice(MODULE.length);
    if (!PASSTHROUGH_NODES[struct]) throw Error(`${c.name}.${f.name}: Control Rig struct ${struct} has no 13.40 passthrough`);
    nodes.push({ className: c.name, field: f.name, struct, structIndex: f.struct });
  }
  return nodes;
}

/** The rig packages a 17.40 package imports a Control Rig class from (resolved imports, lib/zen-imports.js). */
function rigPackages(imports) {
  return [...new Set(imports.filter(i => i?.className === RIG_CLASS).map(i => i.packagePath))];
}

/** A decoded Control Rig node property (lib/unversioned.js readStruct) as the 13.40 root node that replaces it. */
function passthroughProperty(property) {
  const struct = property.value?.struct ?? property.field.struct, pose = property.value?.properties?.find(p => p.name === PASSTHROUGH_NODES[struct]);
  return { ...property, field: { type: 'StructProperty', struct: PASSTHROUGH.struct },
    value: { struct: PASSTHROUGH.struct, properties: pose ? [{ ...pose, name: PASSTHROUGH.pose }] : [] } };
}

/** The bytecode references (lib/kismet.js) that read into a Control Rig node or touch a rig package: the node
 *  becomes another struct and the rig is not ported, so a blueprint that does either cannot be converted.
 *  `structIndices` are the node structs' import indices, `rigImport(index)` whether an import is in a rig package. */
function rigBytecodeUses(bytecode, { structIndices, rigImport }) {
  return bytecode.references.filter(r => (r.kind === 'field' && structIndices.has(r.owner)) || (r.kind === 'object' && r.index < 0 && rigImport(r.index)));
}

module.exports = { PASSTHROUGH_NODES, PASSTHROUGH, RIG_CLASS, passthroughNodes, rigPackages, passthroughProperty, rigBytecodeUses };

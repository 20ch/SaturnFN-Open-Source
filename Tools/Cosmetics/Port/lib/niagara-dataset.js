'use strict';

const TYPE_SUBSTITUTES_43 = {
  '/Script/Niagara.NiagaraPosition': '/Script/CoreUObject.Vector',
  '/Script/CoreUObject.Vector2f': '/Script/CoreUObject.Vector2D',
  '/Script/CoreUObject.Vector3f': '/Script/CoreUObject.Vector',
  '/Script/CoreUObject.Vector4f': '/Script/CoreUObject.Vector4',
  '/Script/CoreUObject.Quat4f': '/Script/CoreUObject.Quat',
};

/** UE5 packs the per-type byte-offset and register-offset arrays together.
 * The six arrays in 13.40 use the same order inside each type. */
function splitComponentOffsets({ NumFloatComponents: floats = 0, NumInt32Components: ints = 0,
  NumHalfComponents: halves = 0, ComponentsOffsets: offsets = [] }) {
  const groups = [['Float', floats], ['Int32', ints], ['Half', halves]];
  if (!groups.every(([, count]) => Number.isInteger(count) && count >= 0) || offsets.length !== (floats + ints + halves) * 2)
    throw Error('Unrecognized Niagara dataset component layout');
  let at = 0;
  const layout = {};
  for (const [type, count] of groups) {
    layout[type + 'ComponentByteOffsets'] = offsets.slice(at, at + count);
    layout[type + 'ComponentRegisterOffsets'] = offsets.slice(at + count, at + count * 2);
    at += count * 2;
  }
  return layout;
}

function normalizeDataSet(dataSet) {
  const { Variables: variables = [], VariableLayouts: layouts = [] } = dataSet;
  if (variables.length !== layouts.length) throw Error('Niagara dataset variables do not match their layouts');
  return { ...dataSet, VariableLayouts: layouts.map(layout => ({ ...layout, LayoutInfo: splitComponentOffsets(layout.LayoutInfo) })) };
}

module.exports = { splitComponentOffsets, normalizeDataSet, TYPE_SUBSTITUTES_43 };

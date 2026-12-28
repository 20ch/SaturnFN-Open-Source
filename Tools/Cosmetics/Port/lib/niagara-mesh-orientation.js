'use strict';
const { decode, ProgramWriter } = require('./vectorvm');
const { tablesFor } = require('./niagara-constants');

const ROTATED_ORIENTATION = 'SaturnMeshOrientation';

function meshPitchDataSet(dataSet) {
  const index = dataSet.Variables.findIndex(attr => attr.name === 'MeshOrientation');
  if (index < 0) throw Error('Mesh renderer has no quaternion particle attribute');
  const original = dataSet.VariableLayouts[index];
  if (original.LayoutInfo.FloatComponentByteOffsets.length !== 4) throw Error('Mesh orientation is not a float4');
  const variable = { ...dataSet.Variables[index], name: ROTATED_ORIENTATION };
  const target = dataSet.TotalFloatComponents;
  return { source: original.FloatComponentStart, target, variable, dataSet: {
    ...dataSet, Variables: [...dataSet.Variables, variable], TotalFloatComponents: target + 4,
    VariableLayouts: [...dataSet.VariableLayouts, { ...original, FloatComponentStart: target,
      Int32ComponentStart: dataSet.TotalInt32Components, HalfComponentStart: dataSet.TotalHalfComponents ?? 0 }],
  } };
}

/** Compose the per-mesh pitch with the particle orientation in the renderer's
 * own attribute. Other renderers and simulation continue using the source quat. */
function writeMeshPitch({ bytecode, literals, bindings, registers, externalSize, usage }, { source, target }) {
  const ops = decode(bytecode, bindings);
  const writes = ops.filter(op => op.op === 'outputdata_float' && op.fields[0] === 0 && op.fields[1] >= source && op.fields[1] < source + 4);
  const start = ops.indexOf(writes[0]), end = ops.indexOf(writes.at(-1));
  if (writes.length !== 4 || new Set(writes.map(op => op.fields[1])).size !== 4 ||
    ops.slice(start, end + 1).some(op => !op.op.startsWith('outputdata_')))
    throw Error('Could not isolate the four Niagara mesh orientation outputs');
  const row = writes[0].sources[0];
  if (row.constant || writes.some(op => op.sources[0].constant || op.sources[0].value !== row.value))
    throw Error('Niagara mesh orientation outputs address different particle rows');
  const literalOffset = tablesFor(usage, externalSize).reduce((total, table) => total + table.target, literals.length);
  const writer = new ProgramWriter(registers, literalOffset);
  const [x, y, z, w] = writes.sort((a, b) => a.fields[1] - b.fields[1]).map(op => {
    const input = op.sources[1];
    return input.constant ? { value: input.value, constant: true } : input.value;
  });
  const half = writer.literal(Math.SQRT1_2);
  const result = [writer.op('add', x, z), writer.op('sub', y, w), writer.op('sub', z, x), writer.op('add', w, y)];
  result.forEach((value, i) => writer.output('float', target + i, row.value, writer.op('mul', value, half)));
  const fragment = writer.finish(), at = ops[end + 1].at;
  return { bytecode: Buffer.concat([bytecode.subarray(0, at), fragment.bytecode, bytecode.subarray(at)]),
    literals: Buffer.concat([literals, fragment.literals]), registers: fragment.numTempRegisters };
}

module.exports = { ROTATED_ORIENTATION, meshPitchDataSet, writeMeshPitch };

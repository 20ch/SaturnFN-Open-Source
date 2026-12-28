'use strict';
const { decode, ProgramWriter } = require('./vectorvm');

function matrixToQuaternion(writer, inputs) {
  const m = [inputs.slice(0, 3), inputs.slice(4, 7), inputs.slice(8, 11)];
  const zero = writer.literal(0), one = writer.literal(1), half = writer.literal(0.5);
  const minimum = writer.literal(1e-12);
  const op = (name, ...args) => writer.op(name, ...args);
  const add = (a, b) => op('add', a, b), sub = (a, b) => op('sub', a, b), mul = (a, b) => op('mul', a, b);
  const diagonal = [m[0][0], m[1][1], m[2][2]], trace = diagonal.reduce(add);
  const difference = [sub(m[1][2], m[2][1]), sub(m[2][0], m[0][2]), sub(m[0][1], m[1][0])];
  const inverse = number => mul(half, op('rsq', op('max', number, minimum)));
  const traceTerm = add(trace, one), traceScale = inverse(traceTerm);
  const positiveTrace = [...difference.map(lane => mul(lane, traceScale)), mul(traceTerm, traceScale)];
  const axisCases = diagonal.map((diag, i) => {
    const j = (i + 1) % 3, k = (i + 2) % 3;
    const term = add(sub(sub(diag, diagonal[j]), diagonal[k]), one), scale = inverse(term);
    const lanes = [];
    lanes[i] = mul(term, scale);
    lanes[j] = mul(add(m[i][j], m[j][i]), scale);
    lanes[k] = mul(add(m[i][k], m[k][i]), scale);
    return [...lanes, mul(difference[i], scale)];
  });
  const useY = op('cmpgt', diagonal[1], diagonal[0]);
  const useZ = op('cmpgt', diagonal[2], op('max', diagonal[0], diagonal[1]));
  const useTrace = op('cmpgt', trace, zero);
  const validRows = m.map(row => row.map(lane => op('cmple', op('abs', lane), writer.literal(1e-4)))
    .reduce((a, b) => op('logic_and', a, b)));
  const isDegenerate = validRows.reduce((a, b) => op('logic_or', a, b));
  return positiveTrace.map((positive, i) => {
    const largestAxis = op('select', useZ, axisCases[2][i], op('select', useY, axisCases[1][i], axisCases[0][i]));
    return op('select', isDegenerate, i === 3 ? one : zero, op('select', useTrace, positive, largestAxis));
  });
}

/** The 43.11 matrix call consumes 16 scalars. The 13.40 builtin with the
 * same name consumes a different number and leaves the VM mid-instruction. */
function lowerMatrixCalls(program, bindings, literalStart) {
  const matrix = binding => binding.OwnerName === 'FastPathLibrary' && binding.Name === 'FastMatrixToQuaternion';
  const converted = new Set(bindings.flatMap((binding, index) => matrix(binding) ? [index] : []));
  if (!converted.size) return { ...program, externalIndices: bindings.map((_, i) => i) };
  const externalIndices = bindings.flatMap((_, i) => converted.has(i) ? [] : [i]);
  const signatures = bindings.map(binding => ({ inputs: binding.InputParamLocations?.length ?? 0, outputs: binding.NumOutputs }));
  const instructions = decode(program.bytecode, signatures), parts = [];
  const writer = new ProgramWriter(program.numTempRegisters, literalStart + program.literals.length);
  for (const [index, instruction] of instructions.entries()) {
    const bytes = program.bytecode.subarray(instruction.at, instructions[index + 1]?.at ?? program.bytecode.length);
    if (instruction.op !== 'external_func_call') { parts.push(bytes); continue; }
    const [external] = instruction.fields;
    if (!converted.has(external)) {
      const call = Buffer.from(bytes);
      call[1] = externalIndices.indexOf(external);
      parts.push(call);
      continue;
    }
    if (instruction.sources.length !== 16 || instruction.outputs.length !== 4) throw Error('Unexpected 43.11 matrix call signature');
    const first = writer.bytes.length;
    const quat = matrixToQuaternion(writer, instruction.sources.map(s => s.constant ? { constant: true, value: s.value } : s.value));
    instruction.outputs.forEach((dst, lane) => {
      if (dst !== 0xffff) writer.writeRegister(dst, 'bit_or', quat[lane], quat[lane]);
    });
    parts.push(...writer.bytes.slice(first));
  }
  const fragment = writer.finish(), bytecode = Buffer.concat(parts);
  decode(bytecode, externalIndices.map(i => signatures[i]));
  return { ...program, bytecode, literals: Buffer.concat([program.literals, fragment.literals]),
    numTempRegisters: fragment.numTempRegisters, externalIndices };
}

module.exports = { lowerMatrixCalls };

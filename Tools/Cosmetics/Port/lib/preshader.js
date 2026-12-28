'use strict';
// UE4's bytecode VM predates the GPU program. Numeric operator IDs follow
// MaterialShared.h and are cross-checked against native13 assets. Keep a
// narrow accepted set: texture/name operands are folded from verified fixed
// texture dimensions rather than relying on their cross-version name ABI.
const names = 'Nop ConstantZero Constant ScalarParameter VectorParameter Add Sub Mul Div Fmod Min Max Clamp Sin Cos Tan Asin Acos Atan Atan2 Dot Cross Sqrt Length Saturate Abs Floor Ceil Round Trunc Sign Frac Fractional Log2 Log10 ComponentSwizzle AppendVector TextureSize TexelSize ExternalTextureCoordinateScaleRotation ExternalTextureCoordinateOffset RuntimeVirtualTextureUniform'.split(' ');
const binary = new Set([5, 6, 7, 8, 9, 10, 11, 19, 20, 21, 36]);
const unary = new Set([13, 14, 15, 16, 17, 18, 22, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35]);

function decodeProgram(uniforms, header) {
  const bytes = uniforms.preshaderBytecode;
  if (!Buffer.isBuffer(bytes)) throw Error('Preshader bytecode must be a Buffer');
  const start = header.opcodeOffset, end = start + header.opcodeSize;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > bytes.length || header.opcodeSize < 1) throw Error('Preshader program exceeds bytecode bounds');
  const operations = []; let at = start, stack = 0, maxStack = 0;
  const take = length => { if (at + length > end) throw Error('Truncated preshader operand'); const p = at; at += length; return p; };
  while (at < end) {
    const offset = at, opcode = bytes[take(1)], name = names[opcode]; let args = null, pop = 0, push = 0;
    if (opcode === 1) push = 1;
    else if (opcode === 2) { const p = take(16); args = Array.from({ length: 4 }, (_, i) => bytes.readFloatLE(p + i * 4)); push = 1; }
    else if (opcode === 3 || opcode === 4) {
      const p = take(2), index = bytes.readUInt16LE(p), parameters = opcode === 3 ? uniforms.scalarParameters : uniforms.vectorParameters;
      if (index >= parameters.length) throw Error('Preshader parameter index exceeds its parameter array');
      args = { index, name: parameters[index].name }; push = 1;
    }
    else if (binary.has(opcode)) { pop = 2; push = 1; }
    else if (unary.has(opcode)) { pop = 1; push = 1; }
    else if (opcode === 12) { pop = 3; push = 1; }
    else if (opcode === 37 || opcode === 38) {
      const p = take(11), nameIndex = bytes.readUInt16LE(p);
      if (nameIndex >= uniforms.preshaderNames.length) throw Error('Preshader name index exceeds its name array');
      args = { nameIndex, name: uniforms.preshaderNames[nameIndex], index: bytes.readInt32LE(p + 2), association: bytes[p + 6], textureIndex: bytes.readInt32LE(p + 7) }; push = 1;
    }
    else throw Error('Unsupported preshader opcode: ' + (name ?? opcode));
    if (opcode === 20 || opcode === 21) args = { valueType: bytes[take(1)] };
    if (opcode === 36) { args = { componentsFromFirst: bytes[take(1)] }; if (args.componentsFromFirst < 1 || args.componentsFromFirst > 4) throw Error('Invalid preshader append-vector width'); }
    if (opcode === 35) {
      const p = take(5), count = bytes[p], components = [...bytes.subarray(p + 1, p + 5)];
      if (count < 1 || count > 4 || components.slice(0, count).some(c => c > 3)) throw Error('Invalid preshader component swizzle');
      args = { count, components };
    }
    if (stack < pop) throw Error('Preshader operand stack underflow');
    stack += push - pop; maxStack = Math.max(maxStack, stack);
    operations.push({ offset, size: at - offset, opcode, name, args });
  }
  if (stack !== 1) throw Error('Preshader must produce exactly one value');
  return { header, operations, maxStack };
}

function auditPreshaders(uniforms) {
  if (!uniforms || !Buffer.isBuffer(uniforms.preshaderBytecode) || !['scalarPreshaders', 'vectorPreshaders', 'scalarParameters', 'vectorParameters', 'preshaderNames'].every(name => Array.isArray(uniforms[name]))) throw Error('Preshader audit requires decoded uniform expressions');
  const programs = [], coverage = new Uint8Array(uniforms.preshaderBytecode.length), used = new Map();
  for (const [family, list] of [['scalar', uniforms.scalarPreshaders], ['vector', uniforms.vectorPreshaders]]) {
    list.forEach((header, index) => {
      const program = decodeProgram(uniforms, header);
      for (let p = header.opcodeOffset; p < header.opcodeOffset + header.opcodeSize; p++) { if (coverage[p]) throw Error('Preshader programs overlap'); coverage[p] = 1; }
      program.operations.forEach(op => used.set(op.opcode, op.name)); programs.push({ family, index, ...program });
    });
  }
  if (coverage.some(n => !n)) throw Error('Preshader bytecode contains unreferenced bytes');
  return { programs, opcodes: [...used].sort((a, b) => a[0] - b[0]).map(([opcode, name]) => ({ opcode, name })),
    scalarParameters: uniforms.scalarParameters.length, vectorParameters: uniforms.vectorParameters.length };
}

function foldPreshaderTextures13(uniforms, fixedTextureSizes = {}) {
  const audit = auditPreshaders(uniforms), parts = [], folded = [], headers = { scalar: [], vector: [] }; let size = 0;
  for (const program of [...audit.programs].sort((a, b) => a.header.opcodeOffset - b.header.opcodeOffset)) {
    const operations = program.operations.map(op => {
      if (op.opcode !== 37 && op.opcode !== 38) return uniforms.preshaderBytecode.subarray(op.offset, op.offset + op.size);
      const a = op.args, dimensions = Object.hasOwn(fixedTextureSizes, a.textureIndex) ? fixedTextureSizes[a.textureIndex] : undefined;
      if (a.name !== 'None' || a.index !== -1 || a.association !== 2 || a.textureIndex < 0 || !Array.isArray(dimensions) || dimensions.length !== 3 || dimensions.some((n, i) => !Number.isSafeInteger(n) || n < (i < 2 ? 1 : 0) || n > 0xffffff)) throw Error('Preshader texture dimensions must be verified for an unnamed fixed texture: ' + a.textureIndex);
      const vector = op.opcode === 37 ? [...dimensions, 0] : [1 / dimensions[0], 1 / dimensions[1], dimensions[2] ? 1 / dimensions[2] : 0, 0];
      const data = Buffer.alloc(17); data[0] = 2; vector.forEach((n, i) => data.writeFloatLE(n, 1 + i * 4));
      folded.push({ family: program.family, index: program.index, sourceOffset: op.offset, operation: op.name, textureIndex: a.textureIndex, value: vector }); return data;
    });
    const bytes = Buffer.concat(operations); headers[program.family][program.index] = { opcodeOffset: size, opcodeSize: bytes.length }; parts.push(bytes); size += bytes.length;
  }
  const value = { ...uniforms, scalarPreshaders: headers.scalar, vectorPreshaders: headers.vector, preshaderBytecode: Buffer.concat(parts) };
  const output = auditPreshaders(value);
  return { value, report: { sourceOpcodes: audit.opcodes, outputOpcodes: output.opcodes, folded, parameterOrderPreserved: true, mathBytecodePreserved: true,
    sourceBytes: uniforms.preshaderBytecode.length, outputBytes: value.preshaderBytecode.length, runtimeVerified: false } };
}
/** Indices (in the material's referenced texture list) of the fixed textures whose size the preshaders read. */
function fixedTextureIndices(uniforms) {
  const indices = new Set();
  for (const program of auditPreshaders(uniforms).programs) for (const op of program.operations) if ((op.opcode === 37 || op.opcode === 38) && op.args.name === 'None') indices.add(op.args.textureIndex);
  return [...indices];
}
module.exports = { decodeProgram, auditPreshaders, foldPreshaderTextures13, fixedTextureIndices };

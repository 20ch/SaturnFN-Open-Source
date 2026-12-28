'use strict';
// Decoder for the original VectorVM bytecode that CPU Niagara scripts run.
//
// Every operand is a u16: a temp register, or a byte offset into the constant
// tables when the operand-type bits (or a clear bit 15 for external function
// inputs) say so. The decoder lists each instruction with its operands so a converter can
// check or remap constant offsets between engine versions.

const OPCODES = ['done', 'add', 'sub', 'mul', 'div', 'mad', 'lerp', 'rcp', 'rsq', 'sqrt', 'neg', 'abs', 'exp', 'exp2', 'log', 'log2',
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'ceil', 'floor', 'fmod', 'frac', 'trunc', 'clamp', 'min', 'max', 'pow', 'round',
  'sign', 'step', 'random', 'noise', 'cmplt', 'cmple', 'cmpgt', 'cmpge', 'cmpeq', 'cmpneq', 'select', 'addi', 'subi', 'muli', 'divi',
  'clampi', 'mini', 'maxi', 'absi', 'negi', 'signi', 'randomi', 'cmplti', 'cmplei', 'cmpgti', 'cmpgei', 'cmpeqi', 'cmpneqi', 'bit_and',
  'bit_or', 'bit_xor', 'bit_not', 'bit_lshift', 'bit_rshift', 'logic_and', 'logic_or', 'logic_xor', 'logic_not', 'f2i', 'i2f', 'f2b',
  'b2f', 'i2b', 'b2i', 'inputdata_float', 'inputdata_int32', 'inputdata_half', 'inputdata_noadvance_float', 'inputdata_noadvance_int32',
  'inputdata_noadvance_half', 'outputdata_float', 'outputdata_int32', 'outputdata_half', 'acquireindex', 'external_func_call',
  'exec_index', 'noise2D', 'noise3D', 'enter_stat_scope', 'exit_stat_scope', 'update_id', 'acquire_id'];

const UNARY = new Set(['rcp', 'rsq', 'sqrt', 'neg', 'abs', 'exp', 'exp2', 'log', 'log2', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan',
  'ceil', 'floor', 'frac', 'trunc', 'round', 'sign', 'random', 'absi', 'negi', 'signi', 'randomi', 'bit_not', 'logic_not',
  'f2i', 'i2f', 'f2b', 'b2f', 'i2b', 'b2i']);
const TERNARY = new Set(['mad', 'lerp', 'clamp', 'select', 'clampi']);
const BINARY = new Set(OPCODES.slice(1, 77).filter(op => !UNARY.has(op) && !TERNARY.has(op) && op !== 'noise'));
// External function inputs carry their kind in bit 15: set for a register.
const EXTERNAL_REGISTER = 0x8000;

/**
 * @param {Buffer|number[]} code
 * @param {{ inputs: number, outputs: number }[]} externalFunctions per CalledVMExternalFunctions entry
 * @param {{ wideExternalFunctionIndices?: boolean }} options 43.11 stores external function indices as uint16
 * @returns {{ at: number, op: string, fields: number[], sources: { constant: boolean, value: number, at: number }[] }[]}
 */
function decode(code, externalFunctions = [], { wideExternalFunctionIndices = false } = {}) {
  const bytes = Buffer.from(code), instructions = [];
  let at = 0;
  const u8 = () => { if (at >= bytes.length) throw Error('Truncated VectorVM bytecode'); return bytes[at++]; };
  const u16 = () => u8() | u8() << 8;
  // Typed sources: bit i of the operand-type byte marks source i as a constant.
  const sources = (types, count) => Array.from({ length: count }, (_, i) => ({ at, value: u16(), constant: !!(types >> i & 1) }));

  for (;;) {
    const start = at, opcode = u8(), op = OPCODES[opcode];
    if (op === undefined) throw Error('Unknown VectorVM opcode ' + opcode + ' at ' + start);
    const instruction = { at: start, op, sources: [], fields: [] };
    instructions.push(instruction);
    if (op === 'done') break;

    if (UNARY.has(op) || BINARY.has(op) || TERNARY.has(op)) {
      instruction.sources = sources(u8(), UNARY.has(op) ? 1 : TERNARY.has(op) ? 3 : 2);
      instruction.fields = [u16()];                                          // destination register
    } else if (op.startsWith('inputdata_')) {
      instruction.fields = [u16(), u16(), u16()];                            // data set, input register, destination
    } else if (op.startsWith('outputdata_')) {
      // SRCOP_RRC here means a constant value: bit 0 is the second source.
      const types = u8();
      instruction.fields = [u16()];                                          // data set
      instruction.sources = sources((types & 1) << 1 | (types & 2) >> 1, 2); // instance index, value
      instruction.fields.push(u16());                                        // destination register
    } else if (op === 'acquireindex') {
      const types = u8();
      instruction.fields = [u16()];                                          // data set
      instruction.sources = sources(types, 1);                               // valid test
      instruction.fields.push(u16());                                        // destination
    } else if (op === 'external_func_call') {
      const index = wideExternalFunctionIndices ? u16() : u8();
      const binding = externalFunctions[index];
      if (!binding) throw Error('External function ' + index + ' is not in CalledVMExternalFunctions');
      instruction.fields = [index];
      instruction.sources = Array.from({ length: binding.inputs }, () => {
        const operandAt = at, value = u16();
        return { at: operandAt, value: value & ~EXTERNAL_REGISTER, constant: !(value & EXTERNAL_REGISTER), external: true };
      });
      instruction.outputs = Array.from({ length: binding.outputs }, u16);
    } else if (op === 'enter_stat_scope') {
      instruction.sources = [{ at, value: u16(), constant: true }];          // scope index, read from the literals
    } else if (op === 'exec_index') {
      instruction.fields = [u16()];
    } else if (op === 'update_id' || op === 'acquire_id') {
      instruction.fields = [u16(), u16(), u16()];
    } else if (op !== 'exit_stat_scope') {
      throw Error('VectorVM opcode ' + op + ' is not supported by the decoder');
    }
  }
  if (at !== bytes.length) throw Error('VectorVM bytecode has ' + (bytes.length - at) + ' bytes after done');
  return instructions;
}

/** Rewrite the call index encoding. The caller still has to remap constants and verify the bindings. */
function narrowExternalFunctionIndices(code, externalFunctions) {
  const bytes = Buffer.from(code), parts = [];
  let start = 0;
  for (const instruction of decode(bytes, externalFunctions, { wideExternalFunctionIndices: true })) {
    if (instruction.op !== 'external_func_call') continue;
    if (instruction.fields[0] > 0xff)
      throw Error('External function index exceeds the UE4 range: ' + instruction.fields[0]);
    parts.push(bytes.subarray(start, instruction.at + 2));
    start = instruction.at + 3;
  }
  parts.push(bytes.subarray(start));
  return Buffer.concat(parts);
}

/** Every constant operand with the byte offset it reads. */
const constantOperands = instructions => instructions.flatMap(i => i.sources.filter(s => s.constant).map(s => ({ ...s, op: i.op })));

/** Emits register operations and dataset accesses in the 13.40 CPU format. */
class ProgramWriter {
  constructor(tempRegisters, literalOffset) {
    this.tempRegisters = tempRegisters;
    this.literalOffset = literalOffset;
    this.bytes = [];
    this.literals = [];
    this.literalIndices = new Map();
  }

  register() {
    if (this.tempRegisters >= EXTERNAL_REGISTER) throw Error('VectorVM temporary register limit exceeded');
    return this.tempRegisters++;
  }

  literal(value, integer = false) {
    const bytes = Buffer.alloc(4);
    if (integer) bytes.writeInt32LE(value);
    else bytes.writeFloatLE(value);
    const bits = bytes.readUInt32LE();
    if (!this.literalIndices.has(bits)) {
      const offset = this.literalOffset + this.literals.length * 4;
      if (!Number.isInteger(offset) || offset < 0 || offset % 4 || offset > 0xfffc)
        throw Error('VectorVM literal is outside the constant table');
      this.literalIndices.set(bits, offset);
      this.literals.push(bytes);
    }
    return { constant: true, value: this.literalIndices.get(bits) };
  }

  append(op, prefix, ...words) {
    const bytes = Buffer.alloc(prefix.length + 1 + words.length * 2);
    bytes[0] = OPCODES.indexOf(op);
    bytes.set(prefix, 1);
    words.forEach((word, i) => bytes.writeUInt16LE(word, prefix.length + 1 + i * 2));
    this.bytes.push(bytes);
  }

  op(op, ...sources) {
    return this.writeRegister(this.register(), op, ...sources);
  }

  writeRegister(dest, op, ...sources) {
    const count = UNARY.has(op) ? 1 : BINARY.has(op) ? 2 : TERNARY.has(op) ? 3 : 0;
    if (!count || count !== sources.length) throw Error('Invalid VectorVM operation ' + op);
    const types = sources.reduce((bits, source, i) => source?.constant ? bits | (1 << i) : bits, 0);
    this.append(op, [types], ...sources.map(source => source?.constant ? source.value : source), dest);
    return dest;
  }

  input(type, column, dataset = 0) {
    const dest = this.register();
    this.append('inputdata_' + type, [], dataset, column, dest);
    return dest;
  }

  output(type, column, index, value, dataset = 0) {
    this.append('outputdata_' + type, [value?.constant ? 1 : 0], dataset, index,
      value?.constant ? value.value : value, column);
  }

  /** Index of the instance row a dataset write goes to; -1 (not written) where `valid` is false. */
  acquireIndex(valid, dataset = 0) {
    const dest = this.register();
    this.append('acquireindex', [valid?.constant ? 1 : 0], dataset, valid?.constant ? valid.value : valid, dest);
    return dest;
  }

  /** The instance index inside the current execution (0 for the first spawned particle of a burst). */
  execIndex() {
    const dest = this.register();
    this.append('exec_index', [], dest);
    return dest;
  }

  finish() {
    return { bytecode: Buffer.concat(this.bytes), literals: Buffer.concat(this.literals), numTempRegisters: this.tempRegisters };
  }
}

/** Register operand positions of one decoded instruction: { uses, defs } byte offsets. */
function registerSlots(instruction) {
  const { op, at, sources } = instruction;
  const uses = sources.filter(source => !source.constant).map(source => source.at);
  if (UNARY.has(op) || BINARY.has(op) || TERNARY.has(op)) return { uses, defs: [at + 2 + sources.length * 2] };
  if (op.startsWith('inputdata_')) return { uses, defs: [at + 5] };
  if (op.startsWith('outputdata_')) return { uses, defs: [] };
  if (op === 'acquireindex') return { uses, defs: [at + 6] };
  if (op === 'exec_index') return { uses, defs: [at + 1] };
  if (op === 'done' || op === 'enter_stat_scope' || op === 'exit_stat_scope') return { uses: [], defs: [] };
  throw Error('Register compaction does not support ' + op);
}

/** Reassign the temporary registers of a straight-line program in which every register is written once before it
 *  is read (ProgramWriter output): a register is reused once its value is dead, so the program needs few. */
function compactRegisters(code) {
  const bytes = Buffer.from(code), instructions = decode(bytes), slots = instructions.map(registerSlots);
  const lastUse = new Map(), defined = new Set();
  slots.forEach(({ uses, defs }, index) => {
    for (const at of uses) {
      const register = bytes.readUInt16LE(at);
      if (!defined.has(register)) throw Error('VectorVM register ' + register + ' is read before it is written');
      lastUse.set(register, index);
    }
    for (const at of defs) {
      const register = bytes.readUInt16LE(at);
      if (defined.has(register)) throw Error('VectorVM register ' + register + ' is written twice');
      defined.add(register);
    }
  });
  const assigned = new Map(), free = [];
  let count = 0;
  const release = register => { free.push(assigned.get(register)); free.sort((a, b) => a - b); };
  slots.forEach(({ uses, defs }, index) => {
    const dying = new Set();
    for (const at of uses) {
      const register = bytes.readUInt16LE(at);
      bytes.writeUInt16LE(assigned.get(register), at);
      if (lastUse.get(register) === index) dying.add(register);
    }
    for (const at of defs) {
      const register = bytes.readUInt16LE(at), target = free.length ? free.shift() : count++;
      assigned.set(register, target);
      bytes.writeUInt16LE(target, at);
      // A value nobody reads is released at once.
      if (!lastUse.has(register)) dying.add(register);
    }
    dying.forEach(release);
  });
  return { bytecode: bytes, numTempRegisters: count };
}

module.exports = { decode, narrowExternalFunctionIndices, constantOperands, compactRegisters, OPCODES, EXTERNAL_REGISTER, ProgramWriter };

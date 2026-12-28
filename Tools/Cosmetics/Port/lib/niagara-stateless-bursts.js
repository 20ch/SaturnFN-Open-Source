'use strict';
const { decode, ProgramWriter } = require('./vectorvm');
const { TARGET } = require('./niagara-constants');

/** Add the authored start bursts to the live System VM outputs. 13.40 drives
 * each CPU emitter from its execution-state and NiagaraSpawnInfo columns. */
function addStatelessBursts(prepared, scripts, emitters) {
  if (!emitters.length) return prepared;
  const { Variables, VariableLayouts, TotalFloatComponents, TotalInt32Components } = prepared.dataSet;
  const find = predicate => {
    const index = Variables.findIndex(variable => predicate(variable.name));
    if (index < 0) throw Error('System has no native variable type for a stateless burst');
    return { variable: Variables[index], layout: VariableLayouts[index] };
  };
  const age = find(name => name === 'System.Age').layout.FloatComponentStart;
  const countInfo = find(name => name.endsWith('.SpawnOutputInfo'));
  const executionState = find(name => name === 'System.ExecutionState');
  const integer = find(name => name === 'Emitter.RandomSeed');
  let floatCount = TotalFloatComponents, intCount = TotalInt32Components;
  const columns = [];
  const add = (name, type) => {
    const { LayoutInfo } = type.layout;
    const layout = { FloatComponentStart: floatCount, Int32ComponentStart: intCount,
      HalfComponentStart: prepared.dataSet.TotalHalfComponents ?? 0, LayoutInfo };
    floatCount += LayoutInfo.FloatComponentByteOffsets.length;
    intCount += LayoutInfo.Int32ComponentByteOffsets.length;
    const column = { variable: { name, typeDef: type.variable.typeDef }, layout };
    columns.push(column);
    return column;
  };
  const burstEmitters = emitters.map(({ name, schedule: { duration, bursts } }) => {
    if (bursts.length !== 1 || bursts[0].time !== 0) throw Error('Expected a single authored start burst for ' + name);
    return { name, duration, count: bursts[0].count, state: add(name + '.ExecutionState', executionState),
      started: add(name + '.SaturnBurstStarted', integer), info: add(name + '.SpawnBurst.SpawnOutputInfo', countInfo) };
  });
  for (const [index, program] of prepared.programs.entries()) {
    const { vm, externalSize } = scripts[index];
    const bindings = (vm.CalledVMExternalFunctions ?? []).map(b => ({ inputs: b.InputParamLocations?.length ?? 0, outputs: b.NumOutputs }));
    const ops = decode(program.bytecode, bindings);
    const acquire = ops.findIndex(op => op.op === 'acquireindex' && op.fields[0] === 0);
    if (acquire < 0) throw Error('System VM does not allocate a row for the stateless emitter');
    const writeIndex = ops[acquire].fields[1], byteIndex = ops[acquire + 1].at;
    const writer = new ProgramWriter(program.numTempRegisters, TARGET.Global + externalSize + program.literals.length);
    const spawn = program.usage === 'SystemSpawnScript';
    const intZero = writer.literal(0, true), floatZero = writer.literal(0);
    const currentAge = spawn ? null : writer.op('add', writer.input('float', age), { value: 0, constant: true });
    for (const emitter of burstEmitters) {
      const write = (column, value, type = 'int32') => writer.output(type, column, writeIndex, value);
      const state = emitter.state.layout.Int32ComponentStart, started = emitter.started.layout.Int32ComponentStart;
      const { Int32ComponentStart: ints, FloatComponentStart: floats } = emitter.info.layout;
      const pending = spawn ? null : writer.op('cmpeqi', writer.input('int32', started), intZero);
      const count = spawn ? intZero : writer.op('select', pending, writer.literal(emitter.count, true), intZero);
      const inactive = spawn ? null : writer.op('cmpge', currentAge, writer.literal(emitter.duration));
      write(state, spawn ? intZero : writer.op('select', inactive, writer.literal(1, true), intZero));
      write(started, spawn ? intZero : writer.literal(1, true));
      write(ints, count);
      write(ints + 1, intZero);
      write(floats, floatZero, 'float');
      write(floats + 1, floatZero, 'float');
    }
    const fragment = writer.finish();
    program.bytecode = Buffer.concat([program.bytecode.subarray(0, byteIndex), fragment.bytecode, program.bytecode.subarray(byteIndex)]);
    program.literals = Buffer.concat([program.literals, fragment.literals]);
    program.numTempRegisters = fragment.numTempRegisters;
    program.attributes = [...program.attributes, ...columns.map(column => column.variable)];
    decode(program.bytecode, bindings);
  }
  prepared.dataSet = { ...prepared.dataSet, Variables: [...Variables, ...columns.map(c => c.variable)],
    VariableLayouts: [...VariableLayouts, ...columns.map(c => c.layout)], TotalFloatComponents: floatCount, TotalInt32Components: intCount };
  prepared.statelessBursts = burstEmitters;
  return prepared;
}

module.exports = { addStatelessBursts };

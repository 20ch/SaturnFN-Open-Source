'use strict';
const { decode, ProgramWriter } = require('./vectorvm');
const { remapConstants, tablesFor } = require('./niagara-constants');
const { normalizeDataSet } = require('./niagara-dataset');

const seedName = emitter => `${emitter}.SaturnInstanceSeed`;
const bindingsOf = vm => (vm.CalledVMExternalFunctions ?? []).map(binding => ({
  inputs: binding.InputParamLocations?.length ?? 0, outputs: binding.NumOutputs ?? 0,
}));

function readsInstanceSeed(bytecode, bindings, usage, externalSize) {
  let offset = 0;
  const seeds = new Set();
  for (const table of tablesFor(usage, externalSize, '43.11') ?? []) {
    if (table.name === 'Emitter') seeds.add(offset + 20);
    offset += table.source;
  }
  return decode(bytecode, bindings, { wideExternalFunctionIndices: true })
    .some(op => op.sources.some(source => source.constant && seeds.has(source.value)));
}

function bindInstanceSeed(store, variable, usage) {
  const { ParameterSize: size, ParameterData: data = [], SortedParameterOffsets: parameters = [] } = store;
  const frames = usage === 'ParticleSpawnScriptInterpolated' ? 2 : 1;
  if (!Number.isInteger(size) || size < 0 || size * frames !== data.length || parameters.some(p => p.name === variable.name))
    throw Error('Invalid Niagara parameter store for ' + variable.name);
  const offset = Math.ceil(size / 4) * 4;
  const targetSize = offset + 4;
  const resized = parameters.map(parameter => {
    if (frames === 1 || !parameter.name.startsWith('PREV_')) return parameter;
    if (!Number.isInteger(parameter.offset) || parameter.offset < size || parameter.offset >= size * frames)
      throw Error('Invalid Niagara previous-frame parameter ' + parameter.name);
    return { ...parameter, offset: parameter.offset + targetSize - size };
  });
  const parameterOrder = ({ name }) => name.toLowerCase();
  const sorted = [...resized, { ...variable, offset }].sort((a, b) => {
    const left = parameterOrder(a), right = parameterOrder(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const parameterData = Array.from({ length: frames }, (_, frame) => [
    ...data.slice(frame * size, (frame + 1) * size), ...Buffer.alloc(targetSize - size),
  ]).flat();
  return { offset, store: { ...store, ParameterSize: targetSize,
    SortedParameterOffsets: sorted, ParameterData: parameterData } };
}

/** The spawn script draws one integer per system instance and per emitter. The
 * update script copies those integer columns on each tick. Niagara binds the
 * dataset columns to the particle script parameter stores by name and type. */
function prepareInstanceSeeds(dataSet, scripts, emitters, systemInput = {}) {
  const { Variables, VariableLayouts, TotalInt32Components, TotalFloatComponents } = dataSet;
  const integer = Variables.find(variable => /^Emitter\.RandomSeed$/i.test(variable.name));
  if (!integer || Variables.length !== VariableLayouts.length)
    throw Error('Missing Niagara System dataset integer template');
  const names = new Set(Variables.map(variable => variable.name.toLowerCase()));
  const owners = [...new Set(emitters)];
  if (Object.keys(systemInput).length) owners.push('System');
  const columns = owners.map((emitter, i) => {
    const name = seedName(emitter);
    if (names.has(name.toLowerCase())) throw Error('Duplicate Niagara instance seed ' + name);
    names.add(name.toLowerCase());
    return { emitter, variable: { name, typeDef: integer.typeDef }, index: TotalInt32Components + i };
  });
  const variables = columns.map(c => c.variable);
  const variableLayouts = columns.map(({ index }) => ({
    FloatComponentStart: TotalFloatComponents, Int32ComponentStart: index, HalfComponentStart: dataSet.TotalHalfComponents ?? 0,
    LayoutInfo: { FloatComponentByteOffsets: [], FloatComponentRegisterOffsets: [],
      Int32ComponentByteOffsets: [0], Int32ComponentRegisterOffsets: [0], HalfComponentByteOffsets: [], HalfComponentRegisterOffsets: [] },
  }));
  const legacy = normalizeDataSet(dataSet);
  const updatedDataSet = { ...legacy, Variables: [...Variables, ...variables],
    VariableLayouts: [...legacy.VariableLayouts, ...variableLayouts], TotalInt32Components: TotalInt32Components + variables.length };
  const programs = scripts.map(({ index, vm, usage, externalSize }) => {
    const spawn = usage === 'SystemSpawnScript';
    if (!spawn && usage !== 'SystemUpdateScript') throw Error('Instance seeds require Niagara system scripts');
    const bindings = bindingsOf(vm), sourceLiterals = Buffer.from(vm.ScriptLiterals ?? []);
    const original = Buffer.from(remapConstants(vm.ByteCode.Data, { usage, sourceVersion: '43.11', externalSize,
      literalSize: sourceLiterals.length, externalFunctions: bindings }));
    const ops = decode(original, bindings), acquires = ops.filter(op => op.op === 'acquireindex' && op.fields[0] === 0);
    for (const { op, at, fields } of ops) {
      if (!['inputdata_int32', 'inputdata_noadvance_int32'].includes(op) || fields[0] !== 1 || fields[1] !== systemInput[usage]) continue;
      if (spawn) throw Error('System spawn reads the engine seed before initializing its replacement');
      original.writeUInt16LE(0, at + 1);
      original.writeUInt16LE(columns.at(-1).index, at + 3);
    }
    if (acquires.length !== 1) throw Error('Expected one Niagara System dataset allocation');
    const acquire = acquires[0], after = ops[ops.indexOf(acquire) + 1].at;
    const writer = new ProgramWriter(vm.NumTempRegisters, 16 + externalSize + sourceLiterals.length);
    for (const { index: column } of columns) {
      const seed = spawn ? writer.op('randomi', writer.literal(1 << 23, true)) : writer.input('int32', column);
      writer.output('int32', column, acquire.fields[1], seed);
    }
    const fragment = writer.finish();
    const bytecode = Buffer.concat([original.subarray(0, after), fragment.bytecode, original.subarray(after)]);
    decode(bytecode, bindings);
    return { index, usage, bytecode, literals: Buffer.concat([sourceLiterals, fragment.literals]),
      numTempRegisters: fragment.numTempRegisters, attributes: [...vm.Attributes, ...variables] };
  });
  return { columns, programs, dataSet: updatedDataSet };
}

function detachEngineSystemSeed(compiled) {
  const inputRegisters = {}, bindings = {};
  for (const phase of ['Spawn', 'Update']) {
    const bindingName = phase + 'InstanceSystemBinding';
    const binding = compiled?.[bindingName];
    if (!binding) continue;
    const dataSet = compiled[phase + 'InstanceParamsDataSetCompiledData'];
    const wanted = dataSet.Variables.findIndex(variable => variable.name === 'Engine.System.RandomSeed');
    if (wanted < 0) continue;
    const column = dataSet.VariableLayouts[wanted].Int32ComponentStart;
    const offsets = binding.Int32Offsets;
    if (!offsets?.some(row => row.ParameterOffset === 36 && row.DataSetComponentOffset === column))
      throw Error('Missing the 43.11 engine system seed binding');
    inputRegisters[`System${phase}Script`] = column;
    bindings[bindingName] = { ...binding, Int32Offsets: offsets.filter(row => row.ParameterOffset !== 36) };
  }
  return { inputRegisters, bindings };
}

module.exports = { seedName, readsInstanceSeed, bindInstanceSeed, prepareInstanceSeeds, detachEngineSystemSeed };

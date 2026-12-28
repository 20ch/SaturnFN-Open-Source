'use strict';
const { decode, OPCODES } = require('./vectorvm');
const { remapConstants, tablesFor, useOriginWorldTile } = require('./niagara-constants');
const { parsePackage } = require('./zen');
const { Cursor, readStruct } = require('./unversioned');
const { seedName, readsInstanceSeed, bindInstanceSeed, prepareInstanceSeeds, detachEngineSystemSeed } = require('./niagara-instance-seed');
const { lowerMatrixCalls } = require('./vectorvm-matrix');

const SPRITE_INTERFACE = 'NiagaraDataInterfaceSpriteRendererInfo';
const PLATFORM_INTERFACE = 'NiagaraDataInterfacePlatformSet';
const hasBoneScale = binding => binding.outputs === 13 && /^GetSkinnedBoneData(?:WS)?(?:Interpolated)?$/.test(binding.name);
const hasTraceOptions = binding => binding.name === 'PerformCollisionQueryAsyncCPU' && binding.inputs === 11 && binding.outputs === 12;
// UE5 array interfaces read through per-instance data: their VM functions take the user pointer index first. The
// 13.40 (UE 4.26) arrays read the interface's own data and name the two read functions differently.
const ARRAY_INTERFACES = new Set(['NiagaraDataInterfaceArrayFloat', 'NiagaraDataInterfaceArrayFloat2', 'NiagaraDataInterfaceArrayFloat3',
  'NiagaraDataInterfaceArrayFloat4', 'NiagaraDataInterfaceArrayColor', 'NiagaraDataInterfaceArrayQuat', 'NiagaraDataInterfaceArrayInt32',
  'NiagaraDataInterfaceArrayBool']);
const ARRAY_READS = { Length: { name: 'GetNum', inputs: 1, outputs: 1 }, Get: { name: 'GetValue', inputs: 2 } };
// A bone or socket sample replaced by a fixed point of the system's own frame (`placements`): 43.11 outputs
// position (3), rotation (4), scale (3), velocity (3). The owner struct starts after Global (32) and System (64)
// in a particle script's first (current frame) table set; LocalToWorld (row-major) is at +0, Rotation at +384 and
// Velocity at +416, the same prefix in 13.40.
const OWNER_43 = 96, OWNER_ROTATION = 384, OWNER_VELOCITY = 416;
const isBoneSample = binding => binding.outputs === 13 && /^GetSkinnedBoneData(?:WS)?(?:Interpolated)?$/.test(binding.name);
const arrayRead = binding => {
  const read = ARRAY_READS[binding.name];
  return read && binding.inputs === read.inputs && (read.outputs === undefined || binding.outputs === read.outputs) ? read : null;
};

function spriteOutputs(renderer) {
  const { bSubImageBlend = false, SubImageSize: { x = 1, y = 1 } = {} } = renderer ?? {};
  if (typeof bSubImageBlend !== 'boolean' || !Number.isFinite(Math.fround(x)) || !Number.isFinite(Math.fround(y)) || x < 1 || y < 1)
    throw Error('Invalid Niagara sprite sheet settings');
  const result = Buffer.alloc(12);
  result.writeInt32LE(bSubImageBlend ? -1 : 0);
  result.writeFloatLE(x, 4);
  result.writeFloatLE(y, 8);
  return result;
}

function platformMask(platforms) {
  const { QualityLevelMask: mask = -1, ...conditions } = platforms ?? {};
  if (Object.values(conditions).some(value => !Array.isArray(value) || value.length))
    throw Error('Niagara platform query uses per-profile or console-variable conditions');
  if (!Number.isInteger(mask) || (mask | 0) !== mask) throw Error('Invalid Niagara quality-level mask');
  return mask;
}

function platformOutput(platforms, qualityLevel) {
  if (!Number.isInteger(qualityLevel) || qualityLevel < 0 || qualityLevel > 31)
    throw Error('Niagara platform query requires a quality level for this emitter variant');
  const mask = platformMask(platforms);
  const result = Buffer.alloc(4);
  result.writeInt32LE((mask & (1 << qualityLevel)) !== 0 ? -1 : 0);
  return result;
}

/**
 * Specialize 43.11 CPU script calls that read immutable sprite renderer settings
 * or a platform mask at a specified quality level. Output still uses 43.11
 * constant addresses and call widths, ready for the engine table conversion.
 * `interfaces` maps binding owner names to resolved cooked interface objects.
 */
function specializeNiagaraInterfaces({ bytecode, literals, usage, externalSize, bindings, interfaces, qualityLevel, arrays = new Set(),
  placement = null }) {
  const code = Buffer.from(bytecode);
  const literalData = Buffer.from(literals);
  const tables = tablesFor(usage, externalSize, '43.11');
  if (!tables || literalData.length % 4) throw Error('Invalid Niagara script constant tables');
  const literalStart = tables.reduce((total, table) => total + table.source, 0);
  const values = new Map();
  const added = [];
  const literalFor = bits => {
    if (!values.has(bits)) {
      const offset = literalStart + literalData.length + added.length * 4;
      if (offset > 0xffff) throw Error('Niagara interface literal is outside the VM constant range');
      const bytes = Buffer.alloc(4);
      bytes.writeUInt32LE(bits);
      values.set(bits, offset);
      added.push(bytes);
    }
    return values.get(bits);
  };
  const resolve = binding => {
    const data = interfaces.get(binding.owner);
    if (!data) return null;
    if (data.type === SPRITE_INTERFACE && binding.name === 'GetSubUVDetails' && binding.inputs === 0 && binding.outputs === 3)
      return spriteOutputs(data.renderer);
    if (data.type === PLATFORM_INTERFACE && binding.name === 'IsActive' && binding.inputs === 0 && binding.outputs === 1)
      return platformOutput(data.platforms, qualityLevel);
    throw Error(`Unsupported Niagara interface signature ${data.type}.${binding.name}`);
  };
  const ops = decode(code, bindings, { wideExternalFunctionIndices: true });
  const folded = new Map(bindings.map((binding, index) => [index, resolve(binding)]).filter(([, value]) => value !== null));
  const placed = new Set(placement ? bindings.flatMap((binding, index) => isBoneSample(binding) ? [index] : []) : []);
  if (placement && (usage === 'ParticleSpawnScriptInterpolated' || usage === 'ParticleSpawnScript' || usage === 'ParticleUpdateScript') === false)
    throw Error('A placed bone sample needs a particle script');
  const float = value => { const b = Buffer.alloc(4); b.writeFloatLE(value); return b.readUInt32LE(); };
  const op = (name, types, operands) => {
    const b = Buffer.alloc(2 + operands.length * 2);
    b[0] = OPCODES.indexOf(name); b[1] = types;
    operands.forEach((value, i) => b.writeUInt16LE(value, 2 + i * 2));
    return b;
  };
  /** World point = offset × LocalToWorld (row-major: x·row0 + y·row1 + z·row2 + row3), rotation and velocity of the owner. */
  const placedOutputs = instruction => instruction.outputs.flatMap((destination, output) => {
    if (destination === 0xffff) return [];
    const matrix = (row, column) => OWNER_43 + (row * 4 + column) * 4;
    if (output < 3) return [
      op('mad', 7, [literalFor(float(placement[0])), matrix(0, output), matrix(3, output), destination]),
      op('mad', 3, [literalFor(float(placement[1])), matrix(1, output), destination, destination]),
      op('mad', 3, [literalFor(float(placement[2])), matrix(2, output), destination, destination]),
    ];
    const source = output < 7 ? OWNER_43 + OWNER_ROTATION + (output - 3) * 4 : output < 10 ? literalFor(float(1)) : OWNER_43 + OWNER_VELOCITY + (output - 10) * 4;
    return [op('bit_or', 3, [source, source, destination])];
  });
  const kept = [], indices = new Map(), parts = [];
  bindings.forEach((binding, index) => {
    if (folded.has(index) || placed.has(index)) return;
    indices.set(index, kept.length);
    if (arrays.has(binding.owner)) {
      const read = arrayRead(binding);
      if (!read) throw Error(`Unsupported Niagara array function ${binding.name} (${binding.inputs} inputs)`);
      kept.push({ ...binding, name: read.name, inputs: binding.inputs - 1, dropFirstInput: true });
    } else if (hasBoneScale(binding)) kept.push({ ...binding, outputs: 10 });
    else if (hasTraceOptions(binding)) kept.push({ ...binding, inputs: 10, outputs: 11 });
    else kept.push(binding);
  });
  for (let at = 0; at < ops.length; at++) {
    const instruction = ops[at], end = ops[at + 1]?.at ?? code.length;
    const bytes = code.subarray(instruction.at, end);
    if (instruction.op !== 'external_func_call') {
      parts.push(bytes);
      continue;
    }
    const [index] = instruction.fields;
    if (placed.has(index)) { parts.push(...placedOutputs(instruction)); continue; }
    const replacement = folded.get(index);
    if (!replacement) {
      const call = Buffer.from(bytes);
      call.writeUInt16LE(indices.get(index), 1);
      const binding = bindings[index];
      if (arrays.has(binding.owner)) {
        // The first input is the UE5 user pointer index, a constant 13.40 has no use for.
        if (!instruction.sources[0]?.constant) throw Error('A 43.11 Niagara array read takes a computed instance index');
        parts.push(call.subarray(0, 3), call.subarray(5));
      } else if (hasBoneScale(binding)) {
        // UE4 exposes position, orientation and velocity. UE5 inserted scale
        // between orientation and velocity. These effect scripts discard it.
        if (instruction.outputs.slice(7, 10).some(destination => destination !== 0xffff))
          throw Error('A 43.11 Niagara script uses skeletal bone scale');
        const scaleAt = 3 + (instruction.sources.length + 7) * 2;
        parts.push(call.subarray(0, scaleAt), call.subarray(scaleAt + 6));
      } else if (hasTraceOptions(binding)) {
        const flags = instruction.sources.at(-1), offset = flags.value - literalStart;
        if (!flags.constant || offset < 0 || offset + 4 > literalData.length || literalData.readInt32LE(offset) || instruction.outputs.at(-1) !== 0xffff)
          throw Error('A 43.11 Niagara script uses a newer collision trace option or material index');
        const lastInput = 3 + (binding.inputs - 1) * 2;
        parts.push(call.subarray(0, lastInput), call.subarray(lastInput + 2, call.length - 2));
      } else parts.push(call);
      continue;
    }
    instruction.outputs.forEach((destination, output) => {
      if (destination === 0xffff) return;
      const constant = literalFor(replacement.readUInt32LE(output * 4));
      // Raw bitwise copy works for bool masks and float words with the same opcode.
      const copy = Buffer.from([OPCODES.indexOf('bit_or'), 3, 0, 0, 0, 0, 0, 0]);
      copy.writeUInt16LE(constant, 2);
      copy.writeUInt16LE(constant, 4);
      copy.writeUInt16LE(destination, 6);
      parts.push(copy);
    });
  }
  return { bytecode: Buffer.concat(parts), literals: Buffer.concat([literalData, ...added]), bindings: kept };
}

/** Owners (interface names) of the array interfaces a script's calls read, from its cooked parameter store. */
function arrayOwners(bindings, store, exported) {
  const arrays = new Set();
  for (const binding of bindings.filter(b => ARRAY_READS[b.name])) {
    const owner = '.' + binding.owner.replace(/^Emitter\./, '');
    const parameters = store.SortedParameterOffsets.filter(p => p.name.startsWith('__INTERNAL__.') && p.name.endsWith(owner));
    const iface = parameters.length === 1 && exported.get(store.DataInterfaces[parameters[0].offset]);
    if (iface && ARRAY_INTERFACES.has(iface.kind)) arrays.add(binding.owner);
  }
  return arrays;
}

/** System programs (13.40 encoding, one-byte call indices): array reads lose the UE5 user pointer input and take
 *  the 13.40 names, recorded in bindingOverrides by original binding index. */
function lowerArrayReads(program, bindings, arrays) {
  const reads = new Map(bindings.flatMap((b, i) => {
    const read = arrays.has(b.OwnerName) && arrayRead({ name: b.Name, inputs: b.InputParamLocations?.length ?? 0, outputs: b.NumOutputs });
    return read ? [[i, read.name]] : [];
  }));
  if (!reads.size) return program;
  const signature = i => ({ inputs: bindings[i].InputParamLocations?.length ?? 0, outputs: bindings[i].NumOutputs });
  const instructions = decode(program.bytecode, program.externalIndices.map(signature)), parts = [];
  for (const [index, instruction] of instructions.entries()) {
    const bytes = program.bytecode.subarray(instruction.at, instructions[index + 1]?.at ?? program.bytecode.length);
    if (instruction.op !== 'external_func_call' || !reads.has(program.externalIndices[instruction.fields[0]])) { parts.push(bytes); continue; }
    if (!instruction.sources[0]?.constant) throw Error('A 43.11 Niagara array read takes a computed instance index');
    parts.push(bytes.subarray(0, 2), bytes.subarray(4));
  }
  const bytecode = Buffer.concat(parts);
  decode(bytecode, program.externalIndices.map(i => ({ ...signature(i), inputs: signature(i).inputs - (reads.has(i) ? 1 : 0) })));
  return { ...program, bytecode, bindingOverrides: Object.fromEntries([...reads].map(([i, name]) => [i, { name, dropFirstInput: true }])) };
}

/** Rebuild the ordered execution-store and default interface arrays together.
 * UE4 indexes its compile-info array and execution-store interfaces in lockstep. */
function legacyInterfaceBindings(store, runtime, foldedOwners, functions, arrays = new Set()) {
  const removed = new Set(), byOffset = new Map();
  const parameters = store.SortedParameterOffsets ?? [];
  for (const data of runtime?.ResolvedDataInterfaces ?? []) {
    const parameter = parameters.find(p => p.name === data.ParameterStoreVariable?.name);
    if (!parameter || store.DataInterfaces[parameter.offset] !== data.ResolvedDataInterface || byOffset.has(parameter.offset))
      throw Error('Unresolved Niagara execution parameter ' + data.CompileName);
    byOffset.set(parameter.offset, { parameter, data });
    if (foldedOwners.has(data.CompileName)) {
      if (data.UserPtrIdx !== -1) throw Error('Cannot fold a Niagara interface with live instance data');
      removed.add(parameter.name);
    }
  }
  const renamedOffsets = new Map(), cachedDefaultDataInterfaces = [], compileInfo = [], interfaces = [];
  for (const [index, reference] of (store.DataInterfaces ?? []).entries()) {
    const binding = byOffset.get(index);
    if (!binding) throw Error('Niagara execution interface has no cooked binding at ' + index);
    const { parameter, data } = binding;
    if (removed.has(parameter.name)) continue;
    renamedOffsets.set(parameter.name, interfaces.length);
    interfaces.push(reference);
    // A 13.40 array keeps no instance data, so its functions take no user pointer.
    const info = { Name: data.CompileName, Type: data.ResolvedVariable.typeDef, UserPtrIdx: arrays.has(data.CompileName) ? -1 : data.UserPtrIdx,
      RegisteredParameterMapRead: data.bIsInternal ? 'None' : data.ResolvedVariable.name,
      RegisteredParameterMapWrite: 'None' };
    cachedDefaultDataInterfaces.push({ ...info, DataInterface: reference });
    compileInfo.push(info);
  }
  for (const fn of functions) {
    if (fn.owner !== 'FastPathLibrary' && !compileInfo.some(info => info.Name === fn.owner))
      throw Error('No legacy interface binding for ' + fn.owner);
  }
  const remapped = parameters.filter(p => !removed.has(p.name))
    .map(p => renamedOffsets.has(p.name) ? { ...p, offset: renamedOffsets.get(p.name) } : p);
  return { store: { ...store, DataInterfaces: interfaces, SortedParameterOffsets: remapped }, cachedDefaultDataInterfaces, compileInfo };
}

/** Extract the converted script variants and the masks each target emitter must
 * use, from the real cooked parameter stores. Package serialization is separate. */
function prepareNiagaraInterfaces(source, mappings, { originWorldTile = false, placements = {}, dropStateless = false } = {}) {
  const { plain } = require('../outfit22');
  const pkg = parsePackage(source);
  if (pkg.summary.format !== 'ue5') throw Error('Expected a 43.11 Niagara package');
  const exported = new Map(), classes = new Set(['NiagaraSystem', 'NiagaraEmitter', 'NiagaraScript',
    'NiagaraSpriteRendererProperties', SPRITE_INTERFACE, PLATFORM_INTERFACE, ...ARRAY_INTERFACES]);
  pkg.exports.forEach((entry, index) => {
    const kind = entry.className?.split('.').at(-1);
    if (!classes.has(kind)) return;
    const cursor = new Cursor(source, pkg.names, entry.dataOffset);
    const properties = plain(readStruct(cursor, mappings, kind));
    if (cursor.at > entry.dataOffset + entry.serialSize) throw Error('Niagara properties run past ' + entry.name);
    exported.set(index + 1, { kind, properties, name: entry.name });
  });
  const system = [...exported.values()].find(e => e.kind === 'NiagaraSystem')?.properties;
  if (!system?.ScriptRuntimeCookedDataMap?.entries) throw Error('Missing 43.11 Niagara script runtime data');
  const stores = system.ScriptRuntimeCookedDataMap.entries;
  const variants = [], seedEmitters = new Set();
  const dataset = system.SystemCompiledData?.DataSetCompiledData;
  const integer = dataset?.Variables.find(variable => variable.name === 'Emitter.RandomSeed');
  for (const { Id, VersionedInstance, Name: handleName } of system.EmitterHandles) {
    if (!VersionedInstance?.Emitter) continue;
    const entry = exported.get(VersionedInstance.Emitter);
    const versions = entry?.properties.VersionData ?? [];
    const guid = VersionedInstance.Version ?? entry?.properties.ExposedVersion;
    const data = guid ? versions.find(version => version.Version?.VersionGuid === guid) :
      versions.length === 1 ? versions[0] : undefined;
    if (!data) throw Error('Unresolved Niagara emitter version ' + guid);
    for (const props of [data.SpawnScriptProps, data.UpdateScriptProps]) {
      const script = exported.get(props?.Script), vm = script?.properties.CachedScriptVM, usage = script?.properties.Usage?.name;
      if (!vm?.ByteCode?.Data?.length) continue;
      const bindings = (vm?.CalledVMExternalFunctions ?? []).map((b, index) =>
        ({ name: b.Name, owner: b.OwnerName, inputs: b.InputParamLocations?.length ?? 0, outputs: b.NumOutputs, index }));
      const relevant = bindings.filter(b => ['GetSubUVDetails', 'IsActive'].includes(b.name));
      const runtime = stores.find(({ key }) => key.EmitterHandleId === Id && key.ScriptUsage.name === usage)?.value;
      const store = runtime?.CookedExecutionParameterStore;
      if (!store) throw Error('Missing Niagara parameter store for ' + script.name);
      const seeded = readsInstanceSeed(vm.ByteCode.Data, bindings, usage, store.ParameterSize);
      const emitterName = entry.properties.UniqueEmitterName ?? entry.name;
      let instanceSeed;
      if (seeded) {
        if (!integer) throw Error('System dataset cannot type the instance seed');
        seedEmitters.add(emitterName);
        instanceSeed = bindInstanceSeed(store, { name: seedName(emitterName), typeDef: integer.typeDef }, usage);
      }
      const interfaces = new Map(), arrays = new Set();
      for (const binding of bindings.filter(b => ARRAY_READS[b.name])) {
        const owner = '.' + binding.owner.replace(/^Emitter\./, '');
        const parameters = store.SortedParameterOffsets.filter(p => p.name.startsWith('__INTERNAL__.') && p.name.endsWith(owner));
        const iface = parameters.length === 1 && exported.get(store.DataInterfaces[parameters[0].offset]);
        if (iface && ARRAY_INTERFACES.has(iface.kind)) arrays.add(binding.owner);
      }
      for (const binding of relevant) {
        const owner = '.' + binding.owner.replace(/^Emitter\./, '');
        const parameters = store.SortedParameterOffsets.filter(p => p.name.startsWith('__INTERNAL__.') && p.name.endsWith(owner));
        const iface = parameters.length === 1 && exported.get(store.DataInterfaces[parameters[0].offset]);
        if (!iface || ![SPRITE_INTERFACE, PLATFORM_INTERFACE].includes(iface.kind))
          throw Error('Unresolved Niagara data interface ' + binding.owner);
        if (iface.kind === SPRITE_INTERFACE) {
          const ref = iface.properties.SpriteRenderer ?? 0, renderer = exported.get(ref);
          if (ref && renderer?.kind !== 'NiagaraSpriteRendererProperties') throw Error('Unresolved Niagara sprite renderer ' + ref);
          interfaces.set(binding.owner, { type: iface.kind, renderer: renderer?.properties });
        } else interfaces.set(binding.owner, { type: iface.kind, platforms: iface.properties.Platforms });
      }
      const emitterPlatforms = data.Platforms ?? {};
      let masks = [platformMask({ QualityLevelMask: emitterPlatforms.QualityLevelMask })];
      for (const { type, platforms } of interfaces.values()) {
        if (type !== PLATFORM_INTERFACE) continue;
        const queryMask = platformMask(platforms);
        masks = masks.flatMap(mask => [mask & ~queryMask, mask & queryMask]).filter(Boolean);
      }
      for (const qualityMask of masks) {
        const qualityLevel = 31 - Math.clz32(qualityMask & -qualityMask);
        const specialized = specializeNiagaraInterfaces({ bytecode: vm.ByteCode.Data, literals: vm.ScriptLiterals ?? [], usage,
          externalSize: store.ParameterSize, bindings, interfaces, qualityLevel, arrays, placement: placements[handleName] ?? null });
        const program = originWorldTile ? useOriginWorldTile({ ...specialized, usage, externalSize: store.ParameterSize }) : specialized;
        const legacy = legacyInterfaceBindings(instanceSeed?.store ?? store, runtime.CookedScriptRuntimeCompiledData,
          new Set(interfaces.keys()), specialized.bindings, arrays);
        const variant = { emitter: entry.name, script: script.name, scriptIndex: props.Script, usage, qualityMask, emitterPlatforms,
          ...program, bindings: specialized.bindings, dependencies: [...interfaces.keys()], instanceSeedOffset: instanceSeed?.offset, legacy };
        try {
          variant.targetBytecode = Buffer.from(remapConstants(variant.bytecode, { usage, externalSize: store.ParameterSize,
            literalSize: variant.literals.length, externalFunctions: variant.bindings, sourceVersion: '43.11',
            instanceSeedOffset: instanceSeed?.offset }));
        } catch (error) {
          if (!error.message.includes('no 13.40 equivalent')) throw error;
          variant.remainingParameter = error.message;
        }
        variants.push(variant);
      }
    }
  }
  for (const handle of system.EmitterHandles) {
    if (handle.StatelessEmitter && !dropStateless) seedEmitters.add(handle.Name);
  }
  const systemScripts = [system.SystemSpawnScript, system.SystemUpdateScript].map(index => {
    const { CachedScriptVM: vm, Usage: { name: usage } } = exported.get(index).properties;
    const runtime = stores.find(({ key }) => key.ScriptUsage.name === usage)?.value;
    const store = runtime?.CookedExecutionParameterStore;
    if (!store) throw Error('Missing Niagara system parameter store for ' + usage);
    const functions = (vm.CalledVMExternalFunctions ?? []).map(b => ({ owner: b.OwnerName }));
    const arrays = arrayOwners((vm.CalledVMExternalFunctions ?? []).map(b => ({ name: b.Name, owner: b.OwnerName })), store, exported);
    const legacy = legacyInterfaceBindings(store, runtime.CookedScriptRuntimeCompiledData, new Set(), functions, arrays);
    return { index, usage, vm, externalSize: store.ParameterSize, legacy, arrays };
  });
  const systemSeed = detachEngineSystemSeed(system.SystemCompiledData);
  const instanceSeeds = seedEmitters.size || Object.keys(systemSeed.bindings).length
    ? prepareInstanceSeeds(dataset, systemScripts, seedEmitters, systemSeed.inputRegisters) : null;
  if (instanceSeeds) {
    instanceSeeds.systemBindings = systemSeed.bindings;
    instanceSeeds.programs.forEach((program, i) => { program.legacy = systemScripts[i].legacy; });
    if (!dropStateless && system.EmitterHandles.some(handle => handle.StatelessEmitter)) {
      const { prepareStatelessEmitters } = require('./niagara-stateless');
      const { addStatelessBursts } = require('./niagara-stateless-bursts');
      const byReference = new Map(prepareStatelessEmitters(source, mappings).map(emitter => [emitter.reference, emitter]));
      const stateless = system.EmitterHandles.filter(handle => handle.StatelessEmitter && handle.bIsEnabled).map(handle => ({
        name: handle.Name, schedule: byReference.get(handle.StatelessEmitter).schedule,
      }));
      addStatelessBursts(instanceSeeds, systemScripts, stateless);
    }
    instanceSeeds.programs = instanceSeeds.programs.map((program, i) => lowerArrayReads(lowerMatrixCalls(program,
      systemScripts[i].vm.CalledVMExternalFunctions ?? [], 16 + systemScripts[i].externalSize),
      systemScripts[i].vm.CalledVMExternalFunctions ?? [], systemScripts[i].arrays));
  }
  return { variants, instanceSeeds };
}

module.exports = { specializeNiagaraInterfaces, prepareNiagaraInterfaces };

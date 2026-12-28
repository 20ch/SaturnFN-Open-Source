'use strict';
// Moves the constant operands of cooked VectorVM bytecode to the 13.40 layout.
//
// A CPU particle script reads its constants from consecutive tables: one set
// [Global, System, Owner, Emitter, External] (two sets, current then previous
// frame, for interpolated spawn), then its literals. A system script reads
// [Global, External, literals]. The engine structs grew between the builds;
// sizes were measured from cooked bytecode of both versions (NIAGARA.md).
const { decode, narrowExternalFunctionIndices, constantOperands } = require('./vectorvm');

const SOURCE = { Global: 32, System: 48, Owner: 496, Emitter: 32 };
const SOURCE_43 = { Global: 32, System: 64, Owner: 512, Emitter: 32 };
const TARGET = { Global: 16, System: 32, Owner: 496, Emitter: 32 };
const ENGINE_TABLES = Object.keys(SOURCE);

/** Byte offset inside each engine struct (source → target). Fields absent
 * from 13.40 map to the closest one or are rejected. */
const FIELD_MAPS = {
  // WorldDeltaTime, EngineDeltaTime, EngineInvDeltaTime, EngineTime stay; 17.40
  // adds EngineRealTime and QualityLevel at 16 and 20.
  Global: offset => offset < TARGET.Global ? offset : null,
  // Only +12 (EngineSystemAge) is verified: native 13.40 impacts
  // (NS_SpaceWanderer_Impact_*) run the same module, add(Emitter+12) then
  // mad(System+12, -5), as the Leviathan impact. Other fields stay rejected.
  System: offset => offset === 12 ? 12 : null,
  Owner: offset => offset,
  // 17.40 added EmitterInstanceSeed at +20; EmitterRandomSeed (+16) seeds the
  // same random streams in 13.40.
  Emitter: offset => offset < 20 ? offset : offset === 20 ? 16 : null,
};
const layouts = {
  '17.40': { sizes: SOURCE, fields: FIELD_MAPS },
  '43.11': { sizes: SOURCE_43, fields: {
    ...FIELD_MAPS,
    // 43.11 Global: WorldDeltaTime, EngineDeltaTime, EngineInvDeltaTime, EngineTime, EngineRealTime, QualityLevel.
    // 13.40 (UE 4.26): EngineDeltaTime, EngineInvDeltaTime, EngineTime, EngineRealTime. Measured in the 13.40 lobby:
    // an emitter age summed from +4 grew by the frame rate each frame (the inverse delta time).
    Global: offset => ({ 0: 0, 4: 0, 8: 4, 12: 8, 16: 12 })[offset] ?? null,
    // Preserve the transform prefix. The LWC tile and per-instance seed have no
    // equivalent field in the 13.40 VM.
    Owner: offset => offset < TARGET.Owner ? offset : null,
    Emitter: offset => offset < 20 ? offset : null,
  } },
};

const PARTICLE_USAGES = new Set(['ParticleSpawnScript', 'ParticleUpdateScript', 'ParticleEventScript']);
const SYSTEM_USAGES = new Set(['SystemSpawnScript', 'SystemUpdateScript']);

/** Table sequence (name, source size, target size) of a script, or null for
 * usages that never run on the VM. */
function tablesFor(usage, externalSize, sourceVersion = '17.40', instanceSeedOffset) {
  const layout = layouts[sourceVersion];
  if (!layout) throw Error('Unsupported Niagara source version ' + sourceVersion);
  if (!Number.isSafeInteger(externalSize) || externalSize < 0) throw Error('Invalid Niagara parameter table size');
  if (instanceSeedOffset !== undefined && (sourceVersion !== '43.11' || SYSTEM_USAGES.has(usage) ||
    !Number.isSafeInteger(instanceSeedOffset) || instanceSeedOffset < externalSize || instanceSeedOffset % 4))
    throw Error('Invalid 13.40 instance seed parameter offset');
  const external = { name: 'External', source: externalSize, target: instanceSeedOffset === undefined ? externalSize : instanceSeedOffset + 4 };
  const engine = (name, precedingFrameBytes = 0) => ({ name, source: layout.sizes[name], target: TARGET[name], sourceVersion,
    map: name === 'Emitter' && instanceSeedOffset !== undefined
      ? offset => offset === 20 ? TARGET.Emitter + instanceSeedOffset - precedingFrameBytes : layout.fields[name](offset)
      : layout.fields[name] });
  const particleFrame = (precedingFrameBytes = 0) => [...ENGINE_TABLES.map(name => engine(name, precedingFrameBytes)), external];
  if (SYSTEM_USAGES.has(usage)) return [engine('Global'), external];
  if (usage === 'ParticleSpawnScriptInterpolated') {
    const current = particleFrame();
    // The seed is independent of frame time, even when the previous store has
    // not yet received its initial parameter copy.
    return [...current, ...particleFrame(current.reduce((sum, table) => sum + table.target, 0))];
  }
  if (PARTICLE_USAGES.has(usage)) return particleFrame();
  return null;
}

/** The corresponding 13.40 byte offset of one source constant. */
function remapOffset(offset, tables, literalSize) {
  let sourceStart = 0, targetStart = 0;
  for (const table of tables) {
    if (offset < sourceStart + table.source) {
      const local = offset - sourceStart, mapped = table.map ? table.map(local) : local;
      if (mapped === null) throw Error(`${table.sourceVersion} ${table.name} parameter at +${local} has no 13.40 equivalent`);
      return targetStart + mapped;
    }
    sourceStart += table.source; targetStart += table.target;
  }
  if (offset >= sourceStart + literalSize) throw Error(`Constant offset ${offset} is past the script literals`);
  return targetStart + offset - sourceStart;
}

/** On a single-tile target map, lower the recognized UE5
 * tile * tileSize + localPosition conversions. */
function useOriginWorldTile({ bytecode, literals, bindings, usage, externalSize }) {
  const tables = tablesFor(usage, externalSize, '43.11') ?? [];
  const tiles = new Map();
  let start = 0;
  for (const table of tables) {
    if (table.name === 'Owner') {
      const base = start + TARGET.Owner;
      for (let i = 0; i < 16; i += 4) tiles.set(base + i, base);
    }
    start += table.source;
  }
  const instructions = decode(bytecode, bindings, { wideExternalFunctionIndices: true });
  if (!constantOperands(instructions).some(source => tiles.has(source.value))) return { bytecode, literals, conversions: 0 };
  const code = Buffer.from(bytecode), zeroOffset = start + literals.length;
  let conversions = 0;
  for (const { op, sources } of instructions) {
    const tileReads = sources.filter(source => source.constant && tiles.has(source.value));
    if (!tileReads.length) continue;
    const [coordinate, scale, offset] = sources;
    const base = tiles.get(coordinate?.value);
    if (op !== 'mad' || tileReads.length !== 2 || !coordinate.constant || !scale.constant || base === undefined ||
      coordinate.value > base + 8 || scale.value !== base + 12 || (offset.constant && tiles.has(offset.value)))
      throw Error('Unrecognized Niagara world-tile conversion');
    code.writeUInt16LE(zeroOffset, coordinate.at);
    code.writeUInt16LE(zeroOffset, scale.at);
    conversions++;
  }
  return { bytecode: code, literals: Buffer.concat([literals, Buffer.alloc(4)]), conversions };
}

/**
 * @param {number[]|Buffer} code source bytecode
 * @param {{ usage: string, externalSize: number, literalSize: number, externalFunctions: { inputs: number, outputs: number }[], sourceVersion?: string }} script
 * @returns {number[]} the same program with every constant operand at its 13.40 offset
 */
function remapConstants(code, { usage, externalSize, literalSize, externalFunctions, sourceVersion = '17.40', instanceSeedOffset }) {
  const tables = tablesFor(usage, externalSize, sourceVersion, instanceSeedOffset);
  if (!tables || !code.length) return code;
  const remapped = sourceVersion === '43.11' ? narrowExternalFunctionIndices(code, externalFunctions) : Buffer.from(code);
  for (const { sources } of decode(remapped, externalFunctions)) {
    for (const source of sources) {
      if (!source.constant) continue;
      const offset = remapOffset(source.value, tables, literalSize);
      if (source.external && offset > 0x7fff) throw Error('External function constant offset exceeds the 13.40 range');
      remapped.writeUInt16LE(offset, source.at);
    }
  }
  return [...remapped];
}

module.exports = { remapConstants, remapOffset, tablesFor, useOriginWorldTile, SOURCE, TARGET };

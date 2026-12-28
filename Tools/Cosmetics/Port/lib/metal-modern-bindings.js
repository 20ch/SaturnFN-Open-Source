'use strict';
const { maskCommentsAndStrings } = require('./metal-semantics');

/** Correlate the original Direct3D registers and UE resource table with the
 * generated Metal arguments. SPIRV-Cross allocates Metal slots independently
 * for each resource kind, so its slots need not equal either reflection's
 * binding numbers or the cooked shader's registers. */
function inspectModernMetalBindings(msl, metadata, reflection) {
  const masked = maskCommentsAndStrings(msl);
  const args = [...masked.matchAll(/\b(\w+)\s*\[\[(buffer|texture|sampler)\((\d+)\)\]\]/g)]
    .map(([, name, kind, slot]) => ({ name, kind, slot: Number(slot) }));
  const used = new Set();
  const useArgument = (name, kind) => {
    const argument = args.find(arg => arg.name === name && (!kind || arg.kind === kind));
    if (!argument || used.has(argument)) throw Error('Unmatched Metal resource ' + name);
    used.add(argument);
    return argument;
  };
  const dxil = metadata.direct3DKind === 'DXIL';
  const names = metadata.uniformBufferNames;
  const validRegister = register => {
    if (!Number.isSafeInteger(register) || register < 0 || register > 255) throw Error('Invalid original shader register');
    return register;
  };
  const uniformBuffers = (reflection.ubos ?? []).map(resource => {
    if (resource.set !== 0) throw Error('Unsupported shader uniform descriptor set');
    const type = reflection.types[resource.type]?.name;
    if (!type || !/^\w+$/.test(type)) throw Error('Missing reflected shader uniform type');
    const peers = dxil ? [] : reflection.ubos.filter(ubo => reflection.types[ubo.type]?.name === type)
      .sort((a, b) => a.binding - b.binding);
    const occurrence = peers.indexOf(resource);
    const metalType = occurrence > 0 ? `${type}_${occurrence}` : type;
    const argumentsOfType = [...masked.matchAll(new RegExp(`\\bconstant\\s+${metalType}\\s*&\\s*(\\w+)\\s*\\[\\[buffer\\(`, 'g'))];
    const [argument] = argumentsOfType;
    if (argumentsOfType.length !== 1) throw Error('Ambiguous Metal argument for ' + type);
    const metal = useArgument(argument[1], 'buffer');
    const register = validRegister(dxil ? resource.binding : Number(/^cb(\d+)(?:_|$)/.exec(metal.name)?.[1]));
    const name = names[register];
    if (!name && name !== '') throw Error('Missing cooked uniform-buffer name at register ' + register);
    const lanes = new Set();
    let dynamicRead = false;
    const reads = new RegExp(`\\b${metal.name}\\s*\\.\\s*_m0\\s*\\[\\s*([^\\]]+)\\s*\\](?:\\s*\\.\\s*([xyzw]{1,4})\\b)?`, 'g');
    for (const [, index, swizzle = 'xyzw'] of masked.matchAll(reads)) {
      if (!/^\d+u?$/.test(index.trim())) { dynamicRead = true; continue; }
      for (const lane of swizzle) {
        const offset = parseInt(index, 10) * 16 + 'xyzw'.indexOf(lane) * 4;
        if (offset >= resource.block_size) throw Error('Shader reads outside the reflected uniform buffer');
        lanes.add(offset);
      }
    }
    return { name: name || null, register, metal, bytes: resource.block_size,
      hash: metadata.resourceTable.ResourceTableLayoutHashes[register] ?? 0,
      scalarOffsets: [...lanes].sort((a, b) => a - b), dynamicRead };
  });
  const resources = [
    ['separate_images', 'texture', 't', ['TextureMapDecoded', 'ShaderResourceViewMapDecoded']],
    ['separate_samplers', 'sampler', 's', ['SamplerMapDecoded']],
    ['images', 'texture', 'u', ['UnorderedAccessViewMapDecoded']],
    ['ssbos', 'buffer', 'u', ['UnorderedAccessViewMapDecoded']],
  ].flatMap(([key, kind, prefix, tokenKinds]) => (reflection[key] ?? []).map(resource => {
    if (resource.set !== 0) throw Error('Unsupported shader resource descriptor set');
    const metal = useArgument(resource.name, kind);
    const register = validRegister(dxil ? resource.binding : Number(new RegExp(`^${prefix}(\\d+)$`).exec(resource.name)?.[1]));
    const tokens = tokenKinds.flatMap(table => metadata.resourceTable[table].filter(token => token.binding === register)
      .map(token => ({ table, buffer: names[token.uniformBufferIndex] || null, ...token })));
    return { register, metal, type: resource.type, tokens };
  }));
  return { uniformBuffers, resources, unmatchedArguments: args.filter(arg => !used.has(arg)) };
}

module.exports = { inspectModernMetalBindings };

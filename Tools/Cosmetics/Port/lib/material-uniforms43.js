'use strict';

/** Preshader parameters are loaded before the VM runs. Resource slots must be
 * bound as textures and samplers even when a compact copy spans their bytes. */
function planMaterialUniforms43(uniforms) {
  const { defaults, evaluations, numericParameters, preshaderVectors, uniformBuffer, compactVertexUniforms } = uniforms;
  const numericBytes = preshaderVectors * 16;
  if (!Number.isSafeInteger(numericBytes) || numericBytes < 0 || numericBytes > uniformBuffer.constantBufferSize)
    throw Error('Invalid 43.11 preshader uniform buffer size');

  const directWrites = evaluations.map(({ parameterIndex, byteOffset, components }) => {
    const parameter = numericParameters[parameterIndex];
    const width = { 0: 1, 1: 4 }[parameter?.type];
    if (!width || components < 1 || components > width || (parameter.defaultOffset & 3) ||
        parameter.defaultOffset + width * 4 > defaults.length || byteOffset + components * 4 > numericBytes)
      throw Error('Unsupported 43.11 numeric parameter evaluation');
    const defaultValue = Array.from({ length: components }, (_, index) => defaults.readFloatLE(parameter.defaultOffset + index * 4));
    if (defaultValue.some(value => !Number.isFinite(value))) throw Error('Invalid 43.11 numeric parameter default');
    return { parameterIndex, byteOffset, defaultValue };
  });
  const parameters = new Map(uniformBuffer.resources.map(resource => [resource.offset, resource]));
  const vertexBuffers = compactVertexUniforms.map(({ buffer, vectors, copies }) => {
    const destination = new Map(buffer.resources.map(resource => [resource.offset, resource]));
    const numeric = [], resources = [];
    const written = new Set();
    for (const { sourceOffset, destinationOffset, size } of copies) {
      const unaligned = (sourceOffset | destinationOffset | size) & 3;
      if (!size || unaligned ||
          sourceOffset + size > uniformBuffer.constantBufferSize || destinationOffset + size > buffer.constantBufferSize)
        throw Error('Invalid compact 43.11 material copy');
      for (let offset = destinationOffset; offset < destinationOffset + size; offset += 4) {
        if (written.has(offset)) throw Error('Overlapping compact 43.11 material copies');
        written.add(offset);
      }
      const count = Math.max(0, Math.min(size, numericBytes - sourceOffset));
      if (count) {
        if (destinationOffset + count > vectors * 16) throw Error('Compact 43.11 numeric copy overlaps resource storage');
        numeric.push({ sourceOffset, destinationOffset, size: count });
      }
      for (let offset = count; offset < size; offset += 8) {
        const source = parameters.get(sourceOffset + offset), target = destination.get(destinationOffset + offset);
        if (!source || !target || source.type !== target.type || offset + 8 > size || target.offset < vectors * 16)
          throw Error('Compact 43.11 material copy has an unpaired resource');
        resources.push({ sourceOffset: source.offset, destinationOffset: target.offset, type: target.type });
        destination.delete(target.offset);
      }
    }
    if (destination.size) throw Error('Compact 43.11 material has an unbound resource');
    return { name: buffer.name, numericBytes: vectors * 16, numeric, resources };
  });
  return { numericBytes, directWrites, vertexBuffers, requiresPreshaderExecution: uniforms.preshaderBytecode.length > 0 };
}

module.exports = { planMaterialUniforms43 };

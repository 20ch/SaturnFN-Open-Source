'use strict';
const types = new Set(['cosmetics', 'pickaxe', 'skin', 'backpack', 'glider', 'emote', 'wrap', 'AthenaPickaxe', 'AthenaCharacter', 'AthenaBackpack', 'AthenaGlider', 'AthenaDance', 'AthenaItemWrap']);
function validateDescriptor(value) {
  if (!value || value.schemaVersion !== 1) throw Error('Cosmetic descriptor schemaVersion must be 1');
  if (!/^[A-Za-z0-9_]+$/.test(value.id || '')) throw Error('A safe cosmetic ID is required');
  if (!types.has(value.type)) throw Error('Unsupported cosmetic type: ' + value.type);
  const recipe = typeof value.recipe === 'string' ? value.recipe : value.recipe?.module;
  if (!recipe || !/^[a-zA-Z0-9_-]+$/.test(recipe)) throw Error('A recipe module name is required');
  if (value.pakName && !/^z_[A-Za-z0-9_-]+_P\.pak$/.test(value.pakName)) throw Error('Unsafe pakName');
  if (value.source?.containers !== undefined && (!Array.isArray(value.source.containers) || !value.source.containers.length ||
      value.source.containers.some(name => typeof name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(name))))
    throw Error('Source containers must be a nonempty list of container names without extensions');
  if (value.source?.onDemand !== undefined &&
      (!value.source.onDemand || typeof value.source.onDemand !== 'object' || Array.isArray(value.source.onDemand) ||
        Object.entries(value.source.onDemand).some(([name, url]) => !/^[A-Za-z0-9_-]+$/.test(name) || typeof url !== 'string')))
    throw Error('On-demand source containers must map container names to CDN origins');
  return { ...value, recipe };
}
module.exports = { validateDescriptor, types };

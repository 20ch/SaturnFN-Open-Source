'use strict';
const { parsePackage } = require('./zen');
const { Cursor, readStruct } = require('./unversioned');
const { plain } = require('../outfit22');
const { convertPackage } = require('./package-convert');
const { prepareNiagaraInterfaces } = require('./niagara-interfaces');
const { normalizeDataSet, TYPE_SUBSTITUTES_43 } = require('./niagara-dataset');
const { decode } = require('./vectorvm');
const { prepareStatelessEmitters } = require('./niagara-stateless');
const { buildStatelessEmitter } = require('./niagara-stateless-emitter');
const { ROTATED_ORIENTATION, meshPitchDataSet, writeMeshPitch } = require('./niagara-mesh-orientation');

const get = (properties, name) => properties.find(property => property.name === name)?.value;
const nativeStructs = new Set(['Box', 'Guid', 'LinearColor', 'Quat', 'Vector', 'Vector2D', 'Vector4']);

/** Assemble a local package for one effects quality. Stateful UE5 emitters
 * retain their original VM, native geometry and imported materials. */
function assembleStatefulSystem({ source, template, mappings, schema13, targetHasPackage, tails, quality, originWorldTile, substitutes,
  overrides = {}, placements = {}, dropStateless = false, convertStateless = false, substituteClasses = {}, spriteSheet = () => null }) {
  if (!Number.isInteger(quality) || quality < 0 || quality > 4) throw Error('Select an effects quality from 0 to 4');
  if (dropStateless && convertStateless) throw Error('Cannot both drop and convert lightweight emitters');
  const pkg = parsePackage(source);
  const indexByOffset = new Map();
  const propertiesByIndex = new Map(pkg.exports.map((entry, i) => {
    const type = entry.className.split('.').at(-1);
    indexByOffset.set(entry.dataOffset, i + 1);
    return [i + 1, readStruct(new Cursor(source, pkg.names, entry.dataOffset), mappings, type)];
  }));
  const rootIndex = [...propertiesByIndex].find(([, p]) => p.struct === 'NiagaraSystem')?.[0];
  const root = propertiesByIndex.get(rootIndex);
  const system = root && plain(root);
  if (!system || (!dropStateless && !convertStateless && system.EmitterHandles.some(handle => handle.StatelessEmitter)))
    throw Error('The native assembler requires stateful Niagara emitters or explicit lightweight emitter handling');
  const keptHandles = system.EmitterHandles.map(handle => !handle.StatelessEmitter || convertStateless && handle.bIsEnabled);
  const { variants, instanceSeeds } = prepareNiagaraInterfaces(source, mappings, { originWorldTile, placements, dropStateless });
  const particleScripts = new Map(variants.filter(v => v.qualityMask & (1 << quality)).map(v => [v.scriptIndex, v]));
  const systemScripts = new Map((instanceSeeds?.programs ?? []).map(p => [p.index, p]));
  const scriptUsage = index => plain(propertiesByIndex.get(index)).Usage.name;
  const handles = new Map(system.EmitterHandles.filter(handle => handle.VersionedInstance?.Emitter)
    .map(handle => [handle.VersionedInstance.Emitter, handle.VersionedInstance]));
  const renderers = new Map(), rotationByRenderer = new Map(), rotationByScript = new Map(), rotationByHandle = new Map();
  const entry = pkg.exports[rootIndex - 1], cursor = new Cursor(source, pkg.names, entry.dataOffset);
  readStruct(cursor, mappings, 'NiagaraSystem');
  if (cursor.i32() !== 0 || cursor.i32() !== system.EmitterHandles.length) throw Error('Unexpected Niagara emitter compilation table');
  const compiled = system.EmitterHandles.map(() => readStruct(cursor, mappings, 'NiagaraEmitterCompiledData'));
  if (cursor.at !== entry.dataOffset + entry.serialSize) throw Error('Unread Niagara emitter compilation data');
  const versionOf = (properties, index) => {
    const versions = get(properties, 'VersionData');
    const guid = handles.get(index).Version ?? get(properties, 'ExposedVersion')?.native;
    const version = guid ? versions.find(v => get(get(v.properties, 'Version').properties, 'VersionGuid')?.native === guid)
      : versions.length === 1 ? versions[0] : null;
    if (!version) throw Error('Missing selected Niagara emitter version');
    return version;
  };
  for (const index of handles.keys()) {
    const emitter = plain(versionOf(propertiesByIndex.get(index).properties, index));
    const scripts = [emitter.SpawnScriptProps.Script, emitter.UpdateScriptProps.Script];
    for (const renderer of emitter.RendererProperties.filter(Boolean)) {
      renderers.set(renderer, scripts);
      const property = propertiesByIndex.get(renderer);
      if (property.struct !== 'NiagaraMeshRendererProperties') continue;
      const { Rotation: rotation } = plain(property).Meshes?.[0] ?? {};
      if (!rotation) continue;
      if (rotation.pitch !== 90 || rotation.yaw || rotation.roll || plain(property).MeshOrientationBinding?.ParamMapVariable)
        throw Error('Unsupported Niagara per-mesh rotation or particle rotation source');
      const handle = system.EmitterHandles.findIndex(item => item.VersionedInstance?.Emitter === index);
      const plan = rotationByHandle.get(handle) ?? meshPitchDataSet(normalizeDataSet(plain(compiled[handle]).DataSetCompiledData));
      rotationByHandle.set(handle, plan);
      rotationByRenderer.set(renderer, plan.variable);
      scripts.forEach(script => rotationByScript.set(script, plan));
    }
  }

  const value = (field, input) => {
    if (input == null) return input;
    if (field.type === 'ArrayProperty') return input.map(item => value(field.inner, item));
    if (field.type !== 'StructProperty') return input;
    const { struct } = field;
    if (input.struct || input.native !== undefined) return input;
    if (/^NiagaraVariable(?:Base|WithOffset)?$/.test(struct)) return { struct, native: { data: '', ...input } };
    if (nativeStructs.has(struct)) return { struct, native: input };
    return node(struct, input);
  };
  const property = (struct, name, input) => {
    const field = schema13[struct]?.properties[name]?.field;
    if (!field) throw Error(`Missing 13.40 property ${struct}.${name}`);
    return { name, field, value: value(field, input), index: 0 };
  };
  const node = (struct, fields) => ({ struct, properties: Object.entries(fields).flatMap(([name, input]) =>
    schema13[struct]?.properties[name] && input !== undefined ? [property(struct, name, input)] : []) });
  const replace = (properties, struct, fields) => [
    ...properties.filter(p => !Object.hasOwn(fields, p.name)),
    ...Object.entries(fields).map(([name, input]) => property(struct, name, input)),
  ];
  const indexOf = context => indexByOffset.get(context.export.dataOffset);
  const generatedExports = [], generatedEmitters = new Map(), generatedRenderers = new Map();
  if (convertStateless) {
    const byReference = new Map(prepareStatelessEmitters(source, mappings).map(emitter => [emitter.reference, emitter]));
    const data = instanceSeeds?.dataSet;
    const systemVariable = name => {
      const index = data.Variables.findIndex(variable => variable.name === name);
      if (index < 0) return null;
      return { typeDef: data.Variables[index].typeDef,
        components: data.VariableLayouts[index].LayoutInfo.FloatComponentByteOffsets.length };
    };
    for (const handle of system.EmitterHandles.filter(handle => handle.StatelessEmitter && handle.bIsEnabled)) {
      const reference = handle.StatelessEmitter, emitter = byReference.get(reference);
      const renderers = emitter.renderers.map(({ reference }) => plain(propertiesByIndex.get(reference)));
      const types = new Map(emitter.particleDataSet.Variables.map(variable => [variable.name, variable.typeDef]));
      const sheet = renderers.map(renderer => spriteSheet(renderer.Material)).find(Boolean);
      const frameCount = sheet ? sheet[0] * sheet[1] : 0;
      const plan = buildStatelessEmitter(emitter, { name: handle.Name, systemVariable, renderers, frameCount, typeDefs: {
        float: types.get('CameraOffset'), int: systemVariable('Emitter.RandomSeed').typeDef,
        position: types.get('Position'), color: types.get('Color'), vec3: types.get('Velocity'),
        vec2: types.get('SpriteSize'), quat: types.get('MeshOrientation'), vec4: types.get('DynamicMaterialParameter'),
      } });
      const addScript = (name, program, update) => {
        const usage = schema13.__enums.ENiagaraScriptUsage.find(entry => entry.name.endsWith('::' + program.usage)).value;
        const compiled = schema13.__enums.ENiagaraScriptCompileStatus.find(entry => entry.name.endsWith('::NCS_UpToDate')).value;
        generatedExports.push({ name, classPath: '/Script/Niagara.NiagaraScript', outer: reference, node: node('NiagaraScript', {
          Usage: usage, CachedScriptVMId: { ScriptUsageType: usage, bInterpolatedSpawn: false },
          ScriptExecutionParamStore: plan.store, CachedScriptVM: {
            ByteCode: [...program.bytecode], ScriptLiterals: [...program.literals], NumTempRegisters: program.numTempRegisters,
            Attributes: plan.attributes, DataUsage: { bReadsAttributeData: update }, LastCompileStatus: compiled,
          },
        }) });
        return { Script: pkg.exports.length + generatedExports.length };
      };
      const properties = node('NiagaraEmitter', {
        UniqueEmitterName: handle.Name, bLocalSpace: true, bInterpolatedSpawning: false, SimTarget: 0,
        SpawnScriptProps: addScript('SpawnScript', plan.spawn, false), UpdateScriptProps: addScript('UpdateScript', plan.update, true),
        RendererProperties: emitter.renderers.map(renderer => renderer.reference),
      }).properties;
      generatedEmitters.set(reference, { plan, properties });
      emitter.renderers.forEach(renderer => generatedRenderers.set(renderer.reference, plan));
    }
  }
  const generatedBindings = (plan, names) => Object.fromEntries(Object.entries(names).flatMap(([binding, attribute]) => {
    const variable = plan.attributes.find(item => item.name === attribute);
    return variable ? [[binding + 'Binding', { BoundVariable: { ...variable, name: 'Particles.' + attribute }, DataSetVariable: variable }]] : [];
  }));
  const sharedBindings = { Position: 'Position', Color: 'Color', Velocity: 'Velocity', MaterialRandom: 'MaterialRandom',
    NormalizedAge: 'NormalizedAge', CameraOffset: 'CameraOffset', DynamicMaterial: 'DynamicMaterialParameter' };
  const rules = {
    NiagaraStatelessEmitter(properties, writer, context) {
      return generatedEmitters.get(indexOf(context)).properties;
    },
    NiagaraEmitter(properties, writer, context) {
      const version = versionOf(properties, indexOf(context));
      const data = plain(version);
      const fields = version.properties.filter(p => schema13.NiagaraEmitter.properties[p.name]);
      return [...properties.filter(p => !['VersionData', 'ExposedVersion'].includes(p.name)), ...fields,
        property('NiagaraEmitter', 'bInterpolatedSpawning', scriptUsage(data.SpawnScriptProps.Script) === 'ParticleSpawnScriptInterpolated')];
    },
    NiagaraEmitterHandle(properties) {
      const lightweight = get(properties, 'StatelessEmitter');
      const instance = generatedEmitters.has(lightweight) ? lightweight
        : get(get(properties, 'VersionedInstance')?.properties ?? [], 'Emitter') ?? 0;
      if (!instance && get(properties, 'bIsEnabled')) throw Error('Enabled legacy emitter has no instance');
      return replace(properties, 'NiagaraEmitterHandle', { Instance: instance });
    },
    NiagaraDataSetCompiledData(properties) {
      const data = plain({ struct: 'NiagaraDataSetCompiledData', properties });
      return node('NiagaraDataSetCompiledData', data.VariableLayouts?.some(layout => layout.LayoutInfo?.ComponentsOffsets)
        ? normalizeDataSet(data) : data).properties;
    },
    NiagaraSystemCompiledData(properties) {
      if (!instanceSeeds) return properties;
      return replace(properties, 'NiagaraSystemCompiledData', { DataSetCompiledData: instanceSeeds.dataSet, ...instanceSeeds.systemBindings });
    },
    NiagaraMeshRendererProperties(properties, writer, context) {
      const renderer = plain({ struct: 'NiagaraMeshRendererProperties', properties });
      const [mesh] = renderer.Meshes ?? [];
      const rotated = rotationByRenderer.get(indexOf(context));
      const generated = generatedRenderers.get(indexOf(context));
      if (generated) return replace(properties.filter(p => p.name !== 'Meshes'), 'NiagaraMeshRendererProperties', {
        ParticleMesh: mesh.Mesh, ...generatedBindings(generated, { ...sharedBindings, Scale: 'Scale',
          MeshOrientation: 'MeshOrientation', CustomSorting: 'NormalizedAge' }),
      });
      // A renderer of a left-out lightweight emitter is never drawn: only its mesh reference is kept.
      if (!renderers.has(indexOf(context)))
        return replace(properties.filter(p => p.name !== 'Meshes'), 'NiagaraMeshRendererProperties', { ParticleMesh: mesh?.Mesh ?? 0 });
      if (!mesh?.Mesh || (mesh.Rotation && !rotated) || mesh.PivotOffset || mesh.bUseLODRange ||
        Object.values(mesh.Scale ?? {}).some(component => component !== 1))
        throw Error('Mesh renderer uses unsupported per-mesh settings');
      if (renderer.Meshes.length > 1) {
        const scripts = renderers.get(indexOf(context));
        if (!scripts || renderer.MeshIndexBinding?.ParamMapVariable || scripts.some(index =>
          plain(propertiesByIndex.get(index)).CachedScriptVM.Attributes.some(attr => attr.name === 'MeshIndex' || attr.name.endsWith('.MeshIndex'))))
          throw Error('Mesh renderer selects multiple meshes at runtime');
      }
      const output = replace(properties.filter(p => p.name !== 'Meshes'), 'NiagaraMeshRendererProperties', { ParticleMesh: mesh.Mesh });
      return rotated ? replace(output, 'NiagaraMeshRendererProperties', { MeshOrientationBinding: {
        BoundVariable: { ...rotated, name: 'Particles.' + ROTATED_ORIENTATION }, DataSetVariable: rotated,
      } }) : output;
    },
    NiagaraSpriteRendererProperties(properties, writer, context) {
      const generated = generatedRenderers.get(indexOf(context));
      return generated ? replace(properties, 'NiagaraSpriteRendererProperties', generatedBindings(generated, {
        ...sharedBindings, SpriteRotation: 'SpriteRotation', SpriteSize: 'SpriteSize', SubImageIndex: 'SubImageIndex',
      })) : properties;
    },
    NiagaraVariableAttributeBinding(properties) {
      const binding = plain({ struct: 'NiagaraVariableAttributeBinding', properties });
      if (!binding.ParamMapVariable?.typeDef || !binding.DataSetName) return properties;
      return replace(properties, 'NiagaraVariableAttributeBinding', { BoundVariable: binding.ParamMapVariable,
        DataSetVariable: { ...binding.ParamMapVariable, name: binding.DataSetName } });
    },
    NiagaraScript(properties, writer, context) {
      const index = indexOf(context), legacy = (particleScripts.get(index) ?? systemScripts.get(index))?.legacy;
      if (!legacy) throw Error('Missing native script execution store for ' + context.export.name);
      return replace(properties, 'NiagaraScript', {
        ScriptExecutionParamStore: legacy.store, CachedDefaultDataInterfaces: legacy.cachedDefaultDataInterfaces,
      });
    },
    NiagaraVMExecutableData(properties, writer, context) {
      const index = indexOf(context), particle = particleScripts.get(index), system = systemScripts.get(index);
      let bytecode = system?.bytecode ?? particle?.targetBytecode;
      let literals = system?.literals ?? particle?.literals, registers = system?.numTempRegisters ?? get(properties, 'NumTempRegisters');
      const legacy = (particle ?? system)?.legacy;
      if (!bytecode) throw Error('Missing native Niagara bytecode for ' + context.export.name);
      const functions = get(properties, 'CalledVMExternalFunctions') ?? [];
      const kept = particle ? particle.bindings.map(binding => {
        const fn = functions[binding.index];
        const inputs = get(fn.properties, 'InputParamLocations') ?? [];
        // A renamed call (13.40 array reads) drops its first input, the UE5 user pointer; other calls drop trailing ones.
        const kept = binding.dropFirstInput ? inputs.slice(1) : inputs.slice(0, binding.inputs);
        const renamed = get(fn.properties, 'Name') !== binding.name ? { Name: binding.name } : {};
        return get(fn.properties, 'NumOutputs') === binding.outputs && inputs.length === binding.inputs && !renamed.Name ? fn
          : { ...fn, properties: replace(fn.properties, fn.struct, { ...renamed, NumOutputs: binding.outputs, InputParamLocations: kept }) };
      }) : system.externalIndices.map(i => {
        // System array reads renamed by lowerArrayReads (13.40 GetNum/GetValue, no user pointer input).
        const fn = functions[i], override = system.bindingOverrides?.[i];
        if (!override) return fn;
        const inputs = get(fn.properties, 'InputParamLocations') ?? [];
        return { ...fn, properties: replace(fn.properties, fn.struct, { Name: override.name, InputParamLocations: inputs.slice(1) }) };
      });
      const signatures = kept.map(fn => ({ inputs: get(fn.properties, 'InputParamLocations')?.length ?? 0,
        outputs: get(fn.properties, 'NumOutputs') ?? 0 }));
      let attributes = system?.attributes ?? plain({ struct: 'NiagaraVMExecutableData', properties }).Attributes;
      const pitch = rotationByScript.get(index);
      if (pitch) {
        ({ bytecode, literals, registers } = writeMeshPitch({ bytecode, literals, registers, bindings: signatures, usage: particle.usage,
          externalSize: legacy.store.ParameterSize }, pitch));
        attributes = [...attributes, pitch.variable];
      }
      const converted = replace(properties, 'NiagaraVMExecutableData', { ByteCode: [...bytecode],
        ScriptLiterals: [...literals], DataInterfaceInfo: legacy.compileInfo, Attributes: attributes, NumTempRegisters: registers,
        DataUsage: { bReadsAttributeData: decode(bytecode, signatures).some(op => op.op.startsWith('inputdata_') && op.fields[0] === 0) },
      });
      return converted.filter(p => p.name !== 'OptimizedByteCode').map(p => p.name === 'CalledVMExternalFunctions' ? { ...p, value: kept } : p);
    },
    // 43.11 keeps vector arrays as InternalFloatData (FVector3f); 13.40 reads FloatData (FVector).
    NiagaraDataInterfaceArrayFloat3(properties) {
      const data = plain({ struct: 'NiagaraDataInterfaceArrayFloat3', properties }).InternalFloatData;
      return data ? replace(properties.filter(p => p.name !== 'InternalFloatData'), 'NiagaraDataInterfaceArrayFloat3', { FloatData: data }) : properties;
    },
    NiagaraVMExecutableDataId(properties, writer, context) {
      return replace(properties, 'NiagaraVMExecutableDataId', { bInterpolatedSpawn: scriptUsage(indexOf(context)) === 'ParticleSpawnScriptInterpolated' });
    },
  };
  // Caller rules by struct (renderer settings), applied after the assembler's own: (properties, { set, context }).
  if (keptHandles.includes(false)) {
    rules.NiagaraSystem = properties => properties
      .map(p => p.name === 'EmitterHandles' ? { ...p, value: p.value.filter((_, i) => keptHandles[i]) } : p);
  }
  for (const [struct, override] of Object.entries(overrides)) {
    const own = rules[struct];
    rules[struct] = (properties, writer, context) => override(own ? own(properties, writer, context) : properties,
      { context, set: (list, fields) => replace(list, struct, fields) });
  }
  const nativeTails = { ...tails, NiagaraSystem(cursor, { writer, end }) {
    const output = [Buffer.alloc(4)];
    output[0].writeInt32LE(keptHandles.filter(Boolean).length);
    for (const [index, emitter] of compiled.entries()) {
      if (!keptHandles[index]) continue;
      const handle = system.EmitterHandles[index], generated = generatedEmitters.get(handle.StatelessEmitter);
      const plan = rotationByHandle.get(index);
      const fields = generated ? { SpawnAttributes: [generated.plan.spawnAttribute],
        DataSetCompiledData: { ...generated.plan.dataSet, ID: { Name: handle.IdName, Type: 0 } } }
        : plan ? { DataSetCompiledData: plan.dataSet } : null;
      const data = fields ? { ...emitter, properties: replace(emitter.properties, emitter.struct, fields) } : emitter;
      output.push(writer.writeStruct(data));
    }
    cursor.at = end;
    return Buffer.concat(output);
  } };
  return convertPackage({ source, template, mappings, schema13, targetHasPackage, tails: nativeTails, rules, allowUE5: true,
    requireAllImports: false, substitutes: { ...TYPE_SUBSTITUTES_43, ...substitutes }, substituteClasses, generatedExports,
    retype: entry => generatedEmitters.has(indexByOffset.get(entry.dataOffset)) ? '/Script/Niagara.NiagaraEmitter' : null,
    dropClasses: { NiagaraDataInterfacePlatformSet: true, NiagaraDataInterfaceSpriteRendererInfo: true,
      // Left-out lightweight emitters and their modules (UE5 classes 13.40 lacks).
      ...Object.fromEntries(dropStateless || convertStateless ? pkg.exports.map(e => e.className.split('.').at(-1))
        .filter(name => name.startsWith('NiagaraStateless') && (dropStateless || name !== 'NiagaraStatelessEmitter'))
        .map(name => [name, true]) : []) } });
}

module.exports = { assembleStatefulSystem };

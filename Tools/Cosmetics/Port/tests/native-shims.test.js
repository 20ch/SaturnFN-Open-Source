'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { readBytecode, TOKENS: T } = require('../lib/kismet'), { applyShims } = require('../lib/native-shims');

const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const FUNCTION = 5;                                                   // package index of the function being converted
const local = name => Buffer.concat([Buffer.from([T.LocalVariable]), u32(1), u32(name), u32(0), u32(FUNCTION)]);
// The library's names and imports (17.40 FortAnimationBPFunctionLibrary, trimmed).
const baseNames = () => ['GameTimeInSeconds', 'TimeOffset', 'PerlinScale', 'Frequency', 'Amplitude', 'Offset', 'Result', 'CharacterPartAnimInstance', 'JointName', '__WorldContext', 'Reoriented', 'AlignVectorWithJointFunction'];
const baseImports = () => [{ path: '/Script/FortniteGame.FortAnimationBlueprintLibrary.GetRandomWindVector', name: 'GetRandomWindVector', script: true },
  { path: '/Script/FortniteGame.FortAnimationBlueprintLibrary.ReorientWindVector', name: 'ReorientWindVector', script: true },
  { path: '/Script/Engine.KismetMathLibrary.PerlinNoise1D', name: 'PerlinNoise1D', script: true }, { path: '/Script/CoreUObject.Vector', name: 'Vector', script: true }];
const call = (importIndex, ...args) => Buffer.concat([Buffer.from([T.CallMath]), u32(importIndex), ...args, Buffer.from([T.EndFunctionParms])]);
const letLocal = (name, value) => Buffer.concat([Buffer.from([T.Let]), u32(1), u32(name), u32(0), u32(FUNCTION), local(name), value]);
// RandomVectorFunction: Result = GetRandomWindVector(...); Reoriented = ReorientWindVector(Result, AnimInstance, JointName).
const randomVector = () => Buffer.concat([letLocal(6, call(-1, local(0), local(1), local(2), local(3), local(4), local(5))), letLocal(10, call(-2, local(6), local(7), local(8))),
  Buffer.from([T.Return, T.Nothing, T.EndOfScript])]);
const context = (imports, names) => ({ imports, names, functionIndex: FUNCTION, library: { has: n => n === 'AlignVectorWithJointFunction', hasLocal: n => n === '__WorldContext' } });
const pathOf = imports => c => c.kind === 'object' && c.target.index < 0 ? imports[-c.target.index - 1]?.path : null;

test('the wind noise becomes 13.40 math calls: one Perlin-scaled sine per axis, then the joint reorientation through the library', () => {
  const imports = baseImports(), names = baseNames(), code = randomVector();
  const out = applyShims(code, readBytecode(code), pathOf(imports), context(imports, names));
  assert.deepEqual(out.shimmed.map(p => p.split('.').pop()), ['GetRandomWindVector', 'ReorientWindVector']);
  const parsed = readBytecode(out.code), called = parsed.calls.map(c => c.kind === 'object' ? imports[-c.target.index - 1].name : names[parsed.references.find(r => r.at === c.start + 1).index]);
  assert.equal(called.filter(n => n === 'Sin').length, 3);
  assert.equal(called.filter(n => n === 'PerlinNoise1D').length, 3);
  // Calls are listed as they end: the vector is made last, around the three axes.
  const make = parsed.calls[called.indexOf('MakeVector')];
  assert.equal(make.args.length, 3);
  assert.ok(parsed.calls.filter(c => c.statement === make.statement).every(c => c.start >= make.start && c.end <= make.end));
  assert.ok(called.includes('AlignVectorWithJointFunction'));
  // Only what the package lacked was added; the existing Perlin import is reused.
  assert.deepEqual(imports.slice(4).map(i => i.name).sort(), ['Add_FloatFloat', 'MakeVector', 'Multiply_FloatFloat', 'Sin']);
  assert.deepEqual(names.slice(12), ['X', 'Y', 'Z']);
  // The reorientation passes the anim instance, joint, vector, world context, then the assignment's target as out.
  const align = parsed.calls.find(c => c.kind === 'name'), fieldName = ([s]) => names[parsed.references.find(r => r.at === s + 1).names[0].index];
  assert.deepEqual(align.args.map(fieldName), ['CharacterPartAnimInstance', 'JointName', 'Result', '__WorldContext', 'Reoriented']);
});

test('a shim refuses what it cannot rewrite faithfully', () => {
  const imports = baseImports(), names = baseNames();
  // An argument that is not a plain variable read would be evaluated three times.
  const computed = Buffer.concat([letLocal(6, call(-1, call(-3, local(0)), local(1), local(2), local(3), local(4), local(5))), Buffer.from([T.Return, T.Nothing, T.EndOfScript])]);
  assert.throws(() => applyShims(computed, readBytecode(computed), pathOf(imports), context(imports, names)), /not a variable read/);
  // An ubergraph is entered at offsets other functions hold: it is never resized.
  const ubergraph = Buffer.concat([randomVector().subarray(0, -3), Buffer.from([T.ComputedJump]), local(0), Buffer.from([T.Return, T.Nothing, T.EndOfScript])]);
  assert.throws(() => applyShims(ubergraph, readBytecode(ubergraph), pathOf(imports), context(imports, names)), /ubergraph/);
  // Outside the library, the reorientation has no AlignVectorWithJointFunction to call.
  const elsewhere = { ...context(imports, names), library: { has: () => false, hasLocal: () => true } }, code = randomVector();
  assert.throws(() => applyShims(code, readBytecode(code), pathOf(imports), elsewhere), /only inside FortAnimationBPFunctionLibrary/);
  // A function calling none of them is left alone.
  const plain = Buffer.from([T.Return, T.Nothing, T.EndOfScript]);
  assert.equal(applyShims(plain, readBytecode(plain), pathOf(imports), context(imports, names)), null);
});

test('jumps and context skips follow a rewrite; the per-cloth Chaos API reads as a mesh without Chaos cloth', () => {
  const { editBytecode, memorySize } = require('../lib/kismet');
  const imports = [{ path: '/Script/ClothingSystemRuntimeInterface.ClothingSimulationInteractor.GetClothingInteractor', name: 'GetClothingInteractor', script: true },
    { path: '/Script/ChaosCloth.ChaosClothingInteractor', name: 'ChaosClothingInteractor', script: true },
    { path: '/Script/ChaosCloth.ChaosClothingInteractor.SetWind', name: 'SetWind', script: true }];
  const names = ['Simulation', 'Interactor', 'AsChaos', 'Name', 'Wind'];
  const final = (index, ...args) => Buffer.concat([Buffer.from([T.FinalFunction]), u32(index), ...args, Buffer.from([T.EndFunctionParms])]);
  const field = name => Buffer.concat([u32(1), u32(name), u32(0), u32(FUNCTION)]);
  const ctx = (object, expr, cleared) => Buffer.concat([Buffer.from([T.ContextFailSilent]), object, u32(memorySize(readBytecode(expr), [0, expr.length])), field(cleared), expr]);
  // Interactor = Simulation.GetClothingInteractor(Name); AsChaos = Cast<ChaosClothingInteractor>(Interactor);
  // if AsChaos: AsChaos.SetWind(Wind); return.
  const s1 = Buffer.concat([Buffer.from([T.LetObj]), local(1), ctx(local(0), final(-1, local(3)), 1)]);
  const s2 = Buffer.concat([Buffer.from([T.LetObj]), local(2), Buffer.from([T.DynamicCast]), u32(-2), local(1)]);
  const s4 = ctx(local(2), final(-3, local(4)), 2), tail = Buffer.from([T.Return, T.Nothing, T.EndOfScript]);
  const end = (head, body) => memorySize(readBytecode(Buffer.concat([...head, body])), [0, Buffer.concat([...head, body]).length]);
  const jump = target => Buffer.concat([Buffer.from([T.JumpIfNot]), u32(target), local(2)]);
  // The JumpIfNot skips the SetWind statement: its target is the memory offset of the return.
  const before = [s1, s2]; let s3 = jump(0); const target = end([...before, s3], s4); s3 = jump(target);
  const code = Buffer.concat([s1, s2, s3, s4, tail]);
  const out = applyShims(code, readBytecode(code), pathOf(imports), context(imports, names)), parsed = readBytecode(out.code);
  assert.deepEqual(out.shimmed.sort(), ['/Script/ChaosCloth.ChaosClothingInteractor.SetWind', '/Script/ClothingSystemRuntimeInterface.ClothingSimulationInteractor.GetClothingInteractor', 'DynamicCast'].sort());
  // Nothing refers to the classes 13.40 lacks; the cast and the call read None; SetWind is gone.
  assert.ok(parsed.references.filter(r => r.kind === 'object').every(r => r.index >= -1 || r.index < -3));
  assert.equal(parsed.calls.length, 0);
  // The jump now lands on the return, which moved; the remaining context's skip matches its new expression.
  const jumpAt = parsed.offsets.find(o => o.kind === 'absolute').at, returnAt = parsed.statements[parsed.statements.length - 2][0];
  assert.equal(out.code.readUInt32LE(jumpAt), memorySize(parsed, [0, returnAt]));
  for (const o of parsed.offsets.filter(o => o.kind === 'skip')) assert.equal(out.code.readUInt32LE(o.at), memorySize(parsed, o.span));
  assert.equal(editBytecode(code, readBytecode(code), []).equals(code), true, 'no edit, same bytes');
});

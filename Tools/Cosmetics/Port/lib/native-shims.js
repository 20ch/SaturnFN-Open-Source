'use strict';
// Native functions 17.40 blueprints call that 13.40 does not have, rewritten as bytecode over 13.40's own natives.
// Each was read in the 17.40 Windows client (FortniteClient-Win64-Shipping.exe, CL 17269705: its native table gives
// the exec thunk, which calls the implementation) so the rewrite computes the same values in the same order.
//
// A shim replaces the call's bytes, or the statement it belongs to; lib/kismet.js editBytecode moves the function's
// jumps and skips after it. Arguments it reuses are copied, so each must be a plain variable read (it may be
// evaluated more than once).
const { readBytecode, editBytecode, memorySize, TOKENS: T } = require('./kismet');

const u8 = n => Buffer.from([n]);
const i32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const f32 = n => { const b = Buffer.alloc(4); b.writeFloatLE(n); return b; };
const MATH = '/Script/Engine.KismetMathLibrary.', VECTOR = '/Script/CoreUObject.Vector', ROTATOR = '/Script/CoreUObject.Rotator';
/** Expressions a shim may evaluate several times: reads of a variable. */
const PLAIN = new Set([T.LocalVariable, T.InstanceVariable, T.DefaultVariable, T.LocalOutVariable]);

/**
 * Bytecode in the 17.40 package's own index space (the converter remaps it when it writes the function). Imports
 * and names the package lacks are appended to its tables, which the remapper reads when it writes.
 * @param {object[]} imports resolved 17.40 imports (lib/zen-imports.js), extended in place
 * @param {string[]} names the package's names, extended in place
 * @param {number} functionIndex package index of the function being rewritten (owner of its locals)
 */
function builder({ imports, names, functionIndex }) {
  const importOf = path => {
    let i = imports.findIndex(x => x?.path === path);
    if (i < 0) { const dot = path.lastIndexOf('.'); imports.push({ path, name: path.slice(dot + 1), outerPath: path.slice(0, dot), script: true }); i = imports.length - 1; }
    return -i - 1;
  };
  const name = text => {
    let i = names.indexOf(text);
    if (i < 0) { names.push(text); i = names.length - 1; }
    const b = Buffer.alloc(8); b.writeUInt32LE(i); return b;
  };
  const fieldPath = (member, owner) => Buffer.concat([i32(1), name(member), i32(owner)]);
  const call = (token, path, args) => Buffer.concat([u8(token), i32(importOf(path)), ...args, u8(T.EndFunctionParms)]);
  return {
    importOf, name,
    math: (fn, ...args) => call(T.CallMath, MATH + fn, args),
    final: (path, ...args) => call(T.FinalFunction, path, args),
    float: v => Buffer.concat([u8(T.FloatConst), f32(v)]),
    none: () => u8(T.NoObject),
    member: (struct, field, expr) => Buffer.concat([u8(T.StructMemberContext), fieldPath(field, importOf(struct)), expr]),
    local: field => Buffer.concat([u8(T.LocalVariable), fieldPath(field, functionIndex)]),
    localVirtual: (fn, ...args) => Buffer.concat([u8(T.LocalVirtualFunction), name(fn), ...args, u8(T.EndFunctionParms)]),
    cast: (classPath, expr) => Buffer.concat([u8(T.DynamicCast), i32(importOf(classPath)), expr]),
    // Calls `expr` on the object `object` evaluates; when it is None, skips it and clears the result through
    // `cleared` (a property path of the result's type). The skip is the expression's size in memory.
    context: (object, expr, cleared) => Buffer.concat([u8(T.ContextFailSilent), object, u32(memorySize(readBytecode(expr), [0, expr.length])), cleared, expr]),
  };
}

/** UFortAnimationBlueprintLibrary::GetRandomWindVector (17.40 0x141b96e50; GetRandomWindRotator 0x144745f74 is the
 *  same per component), for each axis of `struct`:
 *    (PerlinNoise1D(Time) * PerlinScale + 1) * sin(Time * Frequency + TimeOffset) * Amplitude + Offset */
function windAxes(k, [time, timeOffset, perlinScale, frequency, amplitude, offset], struct, axes) {
  const scale = () => k.math('Add_FloatFloat', k.math('Multiply_FloatFloat', k.math('PerlinNoise1D', time), perlinScale), k.float(1));
  return axes.map(axis => k.math('Add_FloatFloat',
    k.math('Multiply_FloatFloat',
      k.math('Multiply_FloatFloat', scale(), k.math('Sin', k.math('Add_FloatFloat', k.math('Multiply_FloatFloat', time, k.member(struct, axis, frequency)), timeOffset))),
      k.member(struct, axis, amplitude)),
    k.member(struct, axis, offset)));
}

/** Shims by 13.40-less native function path: (k, call) → { expression } replacing the call, or { statement }
 *  replacing the statement it belongs to (an empty one removes it). `call.args` are the argument bytes,
 *  `call.assigned` the statement's target when the call is the value of an assignment ({ target: its
 *  expression bytes, field: its property path bytes }), `call.library` what the package defines. */
/** The arguments a shim copies, each a plain variable read (they may be evaluated more than once). */
const plain = (name, args) => { for (const a of args) if (!PLAIN.has(a[0])) throw Error(`${name}: an argument is not a variable read`); return args; };
const SHIMS = {
  '/Script/FortniteGame.FortAnimationBlueprintLibrary.GetRandomWindVector':
    (k, { args }) => ({ expression: k.math('MakeVector', ...windAxes(k, plain('GetRandomWindVector', args), VECTOR, ['X', 'Y', 'Z'])) }),
  '/Script/FortniteGame.FortAnimationBlueprintLibrary.GetRandomWindRotator': (k, { args }) => {
    const [pitch, yaw, roll] = windAxes(k, plain('GetRandomWindRotator', args), ROTATOR, ['Pitch', 'Yaw', 'Roll']);
    return { expression: k.math('MakeRotator', roll, pitch, yaw) };
  },
  // ReorientWindVector (17.40 exec 0x14230c778) rotates the vector by GetSocketRotation(Joint) of the part's owner
  // mesh (FRotator::RotateVector), or returns it as it is without a mesh. The same library's
  // AlignVectorWithJointFunction computes Forward·X + Right·Y + Up·Z from that rotation, which is the same rotation;
  // it differs only without an owner mesh (zero instead of the vector), which an equipped part always has.
  '/Script/FortniteGame.FortAnimationBlueprintLibrary.ReorientWindVector': (k, { args, assigned, library }) => {
    const [vector, animInstance, joint] = plain('ReorientWindVector', args);
    if (!assigned) throw Error('ReorientWindVector is rewritten only as the value of an assignment');
    if (!library.has('AlignVectorWithJointFunction') || !library.hasLocal('__WorldContext')) throw Error('ReorientWindVector is rewritten only inside FortAnimationBPFunctionLibrary');
    return { statement: k.localVirtual('AlignVectorWithJointFunction', animInstance, joint, vector, k.local('__WorldContext'), assigned.target) };
  },
  // UCustomCharacterPartAnimInstance::GetOwnerFortPlayerAnimInstance (17.40 exec 0x1452a80f4): the owner mesh's
  // anim instance (USkeletalMeshComponent::AnimScriptInstance) when it is a UFortPlayerAnimInstance, else None.
  '/Script/FortniteGame.CustomCharacterPartAnimInstance.GetOwnerFortPlayerAnimInstance': (k, { args, assigned }) => {
    if (args.length || !assigned?.field) throw Error('GetOwnerFortPlayerAnimInstance is rewritten only as the value of an assignment');
    const owner = k.final('/Script/FortniteGame.CustomCharacterPartAnimInstance.GetOwnerSkeletalMeshComponent');
    return { expression: k.cast('/Script/FortniteGame.FortPlayerAnimInstance', k.context(owner, k.final('/Script/Engine.SkeletalMeshComponent.GetAnimInstance'), assigned.field)) };
  },
  // Per-cloth interactors (UClothingInteractor, Chaos cloth tuning) came after 13.40, which has only the
  // simulation-wide one. 17.40 returns None for a mesh without Chaos cloth; the port ships no Chaos cloth, so every
  // part sees exactly that.
  '/Script/ClothingSystemRuntimeInterface.ClothingSimulationInteractor.GetClothingInteractor': k => ({ expression: k.none() }),
};
/** Natives of classes 13.40 lacks whose object is always None in 13.40 (see TYPE_SUBSTITUTES): a call to them,
 *  as a statement on its own, does nothing and is removed. */
const ABSENT_CLASSES = ['/Script/ChaosCloth.ChaosClothingInteractor', '/Script/ClothingSystemRuntimeInterface.ClothingInteractor'];
/** Types of variables that hold those objects: declared as plain objects in 13.40 (they only ever hold None). */
const TYPE_SUBSTITUTES = Object.fromEntries(ABSENT_CLASSES.map(c => [c, '/Script/CoreUObject.Object']));
const shimOf = path => SHIMS[path] || (ABSENT_CLASSES.some(c => path?.startsWith(c + '.')) ? () => ({ statement: Buffer.alloc(0) }) : null);

/** The variable an assignment statement at [s, e) writes: { target, field } as bytes, or null. */
function assignment(code, parsed, [s]) {
  let at = s + 1;
  if (code[s] === T.Let) at += parsed.references.find(r => r.at === s + 1 && r.kind === 'field')?.size ?? NaN;
  else if (code[s] !== T.LetObj && code[s] !== T.LetBool && code[s] !== T.LetWeakObjPtr) return null;
  if (!PLAIN.has(code[at])) return null;
  const field = parsed.references.find(r => r.at === at + 1 && r.kind === 'field');
  return field ? { target: code.subarray(at, at + 1 + field.size), field: code.subarray(at + 1, at + 1 + field.size) } : null;
}

/**
 * The function's bytecode with every call to a shimmed native rewritten (SHIMS), and every cast to a class 13.40
 * lacks evaluated as None, or null when it has neither.
 * @param {Buffer} code serialized 17.40 bytecode, @param parsed its readBytecode()
 * @param {(call) => string|null} pathOf the /Script/ path a call (or cast) targets
 * @param {object} context { imports, names, functionIndex, library: { has(export), hasLocal(name) } }
 */
function applyShims(code, parsed, pathOf, context) {
  const calls = parsed.calls.filter(c => shimOf(pathOf(c)));
  const casts = parsed.casts.filter(c => ABSENT_CLASSES.includes(pathOf({ kind: 'object', target: c.target })));
  if (!calls.length && !casts.length) return null;
  const k = builder(context), edits = [];
  for (const c of calls) {
    const path = pathOf(c);
    const statement = parsed.statements[c.statement];
    const replacement = shimOf(path)(k, { args: c.args.map(([a, b]) => code.subarray(a, b)), assigned: assignment(code, parsed, statement), library: context.library });
    edits.push(replacement.statement ? { start: statement[0], end: statement[1], data: replacement.statement } : { start: c.start, end: c.end, data: replacement.expression });
  }
  for (const c of casts) edits.push({ start: c.start, end: c.end, data: k.none() });
  // A removed statement takes the calls inside it along.
  const kept = edits.filter(e => !edits.some(o => o !== e && o.start <= e.start && o.end >= e.end && (o.end - o.start) > (e.end - e.start)));
  return { code: editBytecode(code, parsed, kept), shimmed: [...calls.map(pathOf), ...casts.map(() => 'DynamicCast')] };
}

module.exports = { SHIMS, ABSENT_CLASSES, TYPE_SUBSTITUTES, applyShims, builder };

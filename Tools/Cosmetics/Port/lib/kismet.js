'use strict';
// Blueprint (Kismet) bytecode as cooked packages store it, the same token set in 17.40 and 13.40 (EExprToken of
// UE 4.25/4.26). On disk an object is a package index (4 bytes), a name an FName (8), a property an FFieldPath (a
// name count, the names, the owner's package index); in memory each is a pointer, so jump offsets — which count
// memory bytes — do not change when a package's indices and names are remapped. readBytecode() walks the
// serialized expressions and lists every reference with its position; rewriteBytecode() writes them back through
// the caller's remapping, keeping every other byte.

const T = Object.freeze({
  LocalVariable: 0x00, InstanceVariable: 0x01, DefaultVariable: 0x02, Return: 0x04, Jump: 0x06, JumpIfNot: 0x07, Assert: 0x09, Nothing: 0x0b,
  Let: 0x0f, ClassContext: 0x12, MetaCast: 0x13, LetBool: 0x14, EndParmValue: 0x15, EndFunctionParms: 0x16, Self: 0x17, Skip: 0x18,
  Context: 0x19, ContextFailSilent: 0x1a, VirtualFunction: 0x1b, FinalFunction: 0x1c, IntConst: 0x1d, FloatConst: 0x1e, StringConst: 0x1f,
  ObjectConst: 0x20, NameConst: 0x21, RotationConst: 0x22, VectorConst: 0x23, ByteConst: 0x24, IntZero: 0x25, IntOne: 0x26, True: 0x27,
  False: 0x28, TextConst: 0x29, NoObject: 0x2a, TransformConst: 0x2b, IntConstByte: 0x2c, NoInterface: 0x2d, DynamicCast: 0x2e,
  StructConst: 0x2f, EndStructConst: 0x30, SetArray: 0x31, EndArray: 0x32, PropertyConst: 0x33, UnicodeStringConst: 0x34, Int64Const: 0x35,
  UInt64Const: 0x36, PrimitiveCast: 0x38, SetSet: 0x39, EndSet: 0x3a, SetMap: 0x3b, EndMap: 0x3c, SetConst: 0x3d, EndSetConst: 0x3e,
  MapConst: 0x3f, EndMapConst: 0x40, StructMemberContext: 0x42, LetMulticastDelegate: 0x43, LetDelegate: 0x44, LocalVirtualFunction: 0x45,
  LocalFinalFunction: 0x46, LocalOutVariable: 0x48, DeprecatedOp4A: 0x4a, InstanceDelegate: 0x4b, PushExecutionFlow: 0x4c,
  PopExecutionFlow: 0x4d, ComputedJump: 0x4e, PopExecutionFlowIfNot: 0x4f, Breakpoint: 0x50, InterfaceContext: 0x51, ObjToInterfaceCast: 0x52,
  EndOfScript: 0x53, CrossInterfaceCast: 0x54, InterfaceToObjCast: 0x55, WireTracepoint: 0x5a, SkipOffsetConst: 0x5b,
  AddMulticastDelegate: 0x5c, ClearMulticastDelegate: 0x5d, Tracepoint: 0x5e, LetObj: 0x5f, LetWeakObjPtr: 0x60, BindDelegate: 0x61,
  RemoveMulticastDelegate: 0x62, CallMulticastDelegate: 0x63, LetValueOnPersistentFrame: 0x64, ArrayConst: 0x65, EndArrayConst: 0x66,
  SoftObjectConst: 0x67, CallMath: 0x68, SwitchValue: 0x69, InstrumentationEvent: 0x6a, ArrayGetByRef: 0x6b, ClassSparseDataVariable: 0x6c,
  FieldPathConst: 0x6d,
});
const INLINE_EVENT = 4;                                 // EScriptInstrumentation::InlineEvent carries an event name

/** Walks serialized bytecode. Returns { references: [{ kind: 'name'|'object'|'field', at, ... }], tokens } where a
 *  name is an FName ({ index, number }), an object a package index, a field an FFieldPath ({ names, owner }). */
function readBytecode(code) {
  let at = 0;
  const references = [], tokens = new Map();
  const need = n => { if (at + n > code.length) throw Error(`Truncated bytecode at ${at}`); };
  const u8 = () => { need(1); return code[at++]; };
  const u16 = () => { need(2); at += 2; return code.readUInt16LE(at - 2); };
  const u32 = () => { need(4); at += 4; return code.readUInt32LE(at - 4); };
  const i32 = () => { need(4); at += 4; return code.readInt32LE(at - 4); };
  const skip = n => { need(n); at += n; };
  const name = () => { need(8); references.push({ kind: 'name', at, index: code.readUInt32LE(at), number: code.readUInt32LE(at + 4) }); skip(8); };
  const object = () => { need(4); references.push({ kind: 'object', at, index: code.readInt32LE(at) }); skip(4); };
  const field = () => {
    const start = at, count = i32();
    if (count < 0 || count > 64) throw Error(`Invalid property path length ${count} at ${start}`);
    const names = []; for (let i = 0; i < count; i++) { need(8); names.push({ index: code.readUInt32LE(at), number: code.readUInt32LE(at + 4) }); skip(8); }
    references.push({ kind: 'field', at: start, names, owner: i32(), size: at - start });
  };
  const until = end => { while (expr() !== end); };
  // A call's arguments, each as [start, end) in the serialized code, up to its EndFunctionParms.
  const calls = [];
  let statement = 0;
  const call = (start, kind) => {
    const target = references[references.length - 1], args = [];
    for (;;) { const s = at; if (expr() === T.EndFunctionParms) break; args.push([s, at]); }
    calls.push({ start, kind, target, args, end: at, statement });
  };
  // Code offsets (editBytecode moves them): an absolute in-memory target (jumps, flow stack, switch cases), or the
  // in-memory size of the expression that follows (a context's skip), with that expression's serialized span.
  const offsets = [], casts = [];
  const absolute = () => { offsets.push({ at, kind: 'absolute' }); u32(); };
  const skipOver = then => { const offset = { at, kind: 'skip' }; u32(); then(); const start = at; expr(); offset.span = [start, at]; offsets.push(offset); };
  const ansi = () => { const end = code.indexOf(0, at); if (end < 0) throw Error('Unterminated bytecode string'); at = end + 1; };
  const utf16 = () => { for (;;) { if (!u16()) return; } };
  function expr() {
    const start = at, token = u8();
    tokens.set(token, (tokens.get(token) || 0) + 1);
    switch (token) {
      case T.LocalVariable: case T.InstanceVariable: case T.DefaultVariable: case T.LocalOutVariable: case T.PropertyConst: case T.ClassSparseDataVariable: field(); break;
      case T.Return: case T.ComputedJump: case T.PopExecutionFlowIfNot: case T.InterfaceContext: case T.SoftObjectConst: case T.FieldPathConst:
      case T.ClearMulticastDelegate: expr(); break;
      case T.Jump: case T.PushExecutionFlow: case T.SkipOffsetConst: absolute(); break;
      case T.JumpIfNot: absolute(); expr(); break;
      case T.Skip: skipOver(() => {}); break;
      case T.Assert: u16(); u8(); expr(); break;
      case T.Nothing: case T.EndParmValue: case T.EndFunctionParms: case T.Self: case T.IntZero: case T.IntOne: case T.True: case T.False:
      case T.NoObject: case T.NoInterface: case T.EndStructConst: case T.EndArray: case T.EndSet: case T.EndMap: case T.EndSetConst:
      case T.EndMapConst: case T.EndArrayConst: case T.PopExecutionFlow: case T.Breakpoint: case T.EndOfScript: case T.WireTracepoint:
      case T.Tracepoint: case T.DeprecatedOp4A: break;
      case T.Let: field(); expr(); expr(); break;
      case T.LetBool: case T.LetObj: case T.LetWeakObjPtr: case T.LetDelegate: case T.LetMulticastDelegate: case T.AddMulticastDelegate:
      case T.RemoveMulticastDelegate: case T.ArrayGetByRef: expr(); expr(); break;
      case T.ClassContext: case T.Context: case T.ContextFailSilent: expr(); skipOver(field); break;
      case T.MetaCast: case T.DynamicCast: case T.ObjToInterfaceCast: case T.CrossInterfaceCast: case T.InterfaceToObjCast: {
        object(); const target = references[references.length - 1]; expr();
        if (token === T.DynamicCast) casts.push({ start, target, end: at, statement });
        break;
      }
      case T.VirtualFunction: case T.LocalVirtualFunction: name(); call(start, 'name'); break;
      case T.FinalFunction: case T.LocalFinalFunction: case T.CallMath: case T.CallMulticastDelegate: object(); call(start, 'object'); break;
      case T.IntConst: case T.FloatConst: skip(4); break;
      case T.StringConst: ansi(); break;
      case T.UnicodeStringConst: utf16(); break;
      case T.ObjectConst: object(); break;
      case T.NameConst: case T.InstanceDelegate: name(); break;
      case T.RotationConst: case T.VectorConst: skip(12); break;
      case T.TransformConst: skip(40); break;
      case T.ByteConst: case T.IntConstByte: skip(1); break;
      case T.Int64Const: case T.UInt64Const: skip(8); break;
      case T.TextConst: {
        const kind = u8();
        if (kind === 1) { expr(); expr(); expr(); }                 // localized: source, key, namespace
        else if (kind === 2 || kind === 3) expr();                    // invariant text, literal string
        else if (kind === 4) { object(); expr(); expr(); }            // string table entry: table, then its keys
        else if (kind !== 0) throw Error(`Unknown text literal kind ${kind} at ${start}`);
        break;
      }
      case T.StructConst: object(); i32(); until(T.EndStructConst); break;
      case T.SetArray: expr(); until(T.EndArray); break;
      case T.SetSet: expr(); i32(); until(T.EndSet); break;
      case T.SetMap: expr(); i32(); until(T.EndMap); break;
      case T.SetConst: field(); i32(); until(T.EndSetConst); break;
      case T.MapConst: field(); field(); i32(); until(T.EndMapConst); break;
      case T.ArrayConst: field(); i32(); until(T.EndArrayConst); break;
      case T.PrimitiveCast: u8(); expr(); break;
      case T.StructMemberContext: case T.LetValueOnPersistentFrame: field(); expr(); break;
      case T.BindDelegate: name(); expr(); expr(); break;
      case T.SwitchValue: {
        const cases = u16(); absolute(); expr();
        for (let i = 0; i < cases; i++) { expr(); absolute(); expr(); }
        expr();
        break;
      }
      case T.InstrumentationEvent: if (u8() === INLINE_EVENT) name(); break;
      default: throw Error(`Unknown bytecode token 0x${token.toString(16)} at ${start}`);
    }
    return token;
  }
  const statements = [];
  while (at < code.length) { const s = at; expr(); statements.push([s, at]); statement++; }
  return { references, tokens, calls, statements, offsets, casts };
}

/**
 * The bytecode with `edits` ([{ start, end, data }]: serialized spans replaced by whole expressions or statements)
 * applied, every code offset following them: an absolute target moves by the in-memory size change of the edits
 * before it, a context's skip by that of the edits inside the expression it skips. An ubergraph is entered at
 * fixed offsets other functions hold (EX_ComputedJump): it is never resized.
 */
function editBytecode(code, parsed, edits) {
  edits = [...edits].sort((a, b) => a.start - b.start);
  for (let i = 1; i < edits.length; i++) if (edits[i].start < edits[i - 1].end) throw Error('overlapping bytecode edits');
  const changes = edits.map(e => ({ ...e, memoryStart: memorySize(parsed, [0, e.start]), memoryEnd: memorySize(parsed, [0, e.end]),
    delta: memorySize(readBytecode(e.data), [0, e.data.length]) - memorySize(parsed, [e.start, e.end]) }));
  if (parsed.tokens.get(T.ComputedJump) && changes.some(c => c.delta)) throw Error('an ubergraph is entered at fixed offsets: it is not resized');
  const out = Buffer.from(code);
  for (const offset of parsed.offsets) {
    if (edits.some(e => offset.at >= e.start && offset.at < e.end)) continue;             // rewritten with its expression
    const value = code.readUInt32LE(offset.at);
    let moved = value;
    if (offset.kind === 'absolute') {
      for (const c of changes) {
        if (value > c.memoryStart && value < c.memoryEnd) throw Error(`a jump lands inside rewritten bytecode (${value})`);
        if (c.memoryStart < value) moved += c.delta;
      }
    } else {
      const [from, to] = offset.span;
      for (const c of changes) {
        if (c.start >= from && c.end <= to) moved += c.delta;
        else if (c.start < to && c.end > from) throw Error('an edit crosses the end of a skipped expression');
      }
    }
    out.writeUInt32LE(moved, offset.at);
  }
  let result = out;
  for (const e of [...edits].reverse()) result = Buffer.concat([result.subarray(0, e.start), e.data, result.subarray(e.end)]);
  return result;
}

/** Bytes an expression span takes in memory: names grow to 12 bytes, objects and property paths to 8-byte pointers. */
function memorySize(parsed, [start, end]) {
  let size = end - start;
  for (const r of parsed.references) if (r.at >= start && r.at < end) size += r.kind === 'field' ? 8 - r.size : 4;
  return size;
}

/**
 * Native functions read their arguments straight from the bytecode stream, in their own parameter order: a call
 * compiled against a 17.40 signature desynchronises the 13.40 VM when the function's parameters changed. Each such
 * call is rewritten to the 13.40 list: arguments are matched by name (an out argument is a local named
 * CallFunc_<Function>_<Parameter>), the others in order; an argument 13.40 no longer takes is removed and the bytes it
 * took in memory become EX_Nothing after its statement, so no jump target moves.
 * @param {(call) => ({ name: string, params: { name: string, out: boolean }[] } | null)} signatureOf 13.40 signature of a native callee
 * @param {(span) => (string | null)} localName name of the local variable an argument span reads, if it is one
 */
function adaptNativeCalls(code, parsed, { signatureOf, localName }) {
  const edits = [], padding = new Map(), audit = [];
  for (const c of parsed.calls) {
    const signature = signatureOf(c);
    if (!signature) continue;
    const params = signature.params;
    const byName = new Map(), positional = [];
    for (const span of c.args) {
      const local = localName(span), prefix = `CallFunc_${signature.name}_`;
      if (local?.startsWith(prefix)) byName.set(local.slice(prefix.length).replace(/_\d+$/, ''), span); else positional.push(span);
    }
    if (c.args.length === params.length && params.every(p => !p.out || byName.has(p.name) || !c.args.some(span => localName(span)?.startsWith(`CallFunc_${signature.name}_`)))) continue;
    const used = new Set(), ordered = params.map(p => {
      let span = byName.get(p.name);
      if (!span && !p.out) span = positional.find(x => !used.has(x));
      if (!span) throw Error(`${signature.name}: 13.40 takes a parameter ${p.name} the 17.40 call does not pass`);
      used.add(span); return span;
    });
    const dropped = c.args.filter(span => !used.has(span));
    if (!dropped.length && ordered.every((span, i) => span === c.args[i])) continue;
    const first = c.args[0][0], last = c.args[c.args.length - 1][1];
    edits.push({ start: first, end: last, data: Buffer.concat(ordered.map(([a, b]) => code.subarray(a, b))) });
    const statementEnd = parsed.statements[c.statement][1];
    padding.set(statementEnd, (padding.get(statementEnd) || 0) + dropped.reduce((n, span) => n + memorySize(parsed, span), 0));
    audit.push({ function: signature.name, dropped: dropped.map(span => localName(span) || 'constant'), reordered: !dropped.length });
  }
  if (!edits.length) return { code, audit };
  for (const [at, n] of padding) if (n) edits.push({ start: at, end: at, data: Buffer.alloc(n, T.Nothing) });
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  for (let i = 1; i < edits.length; i++) if (edits[i].end > edits[i - 1].start) throw Error('nested native calls whose parameters changed are not rewritten yet');
  let out = code;
  for (const e of edits) out = Buffer.concat([out.subarray(0, e.start), e.data, out.subarray(e.end)]);
  return { code: out, audit };
}

/** The bytecode with every reference written through `remap`: name({ index, number }) → 8-byte FName,
 *  object(index) → package index, field({ names, owner }) → { names: [8-byte FNames], owner }. */
function rewriteBytecode(code, { references }, remap) {
  const parts = [];
  let at = 0;
  for (const reference of references) {
    parts.push(code.subarray(at, reference.at));
    if (reference.kind === 'name') { parts.push(remap.name(reference)); at = reference.at + 8; }
    else if (reference.kind === 'object') { const b = Buffer.alloc(4); b.writeInt32LE(remap.object(reference.index)); parts.push(b); at = reference.at + 4; }
    else {
      const mapped = remap.field(reference), head = Buffer.alloc(4), owner = Buffer.alloc(4);
      head.writeInt32LE(mapped.names.length); owner.writeInt32LE(mapped.owner);
      parts.push(head, ...mapped.names, owner); at = reference.at + reference.size;
    }
  }
  parts.push(code.subarray(at));
  return Buffer.concat(parts);
}

module.exports = { readBytecode, rewriteBytecode, adaptNativeCalls, editBytecode, memorySize, TOKENS: T };

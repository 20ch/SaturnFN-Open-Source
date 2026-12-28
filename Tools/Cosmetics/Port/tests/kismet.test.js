'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { readBytecode, adaptNativeCalls, memorySize, TOKENS: T } = require('../lib/kismet');

const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
// A local variable read: token, then the FFieldPath (one name, its owner).
const local = nameIndex => Buffer.concat([Buffer.from([T.LocalVariable]), u32(1), u32(nameIndex), u32(0), u32(1)]);
const NAMES = ['CallFunc_CheckForBackbling_bIsWearingBackbling', 'CallFunc_CheckForBackbling_bIsBackblingACape', 'CallFunc_CheckForBackbling_bIsBackblingLong'];

/** The 17.40 call Michonne's animation blueprint makes, then a return statement. */
function michonneCall() {
  return Buffer.concat([Buffer.from([T.FinalFunction]), u32(-1 >>> 0), local(0), local(1), local(2), Buffer.from([T.FloatConst]), Buffer.from([0, 0, 0x48, 0x42]),
    Buffer.from([T.EndFunctionParms]), Buffer.from([T.Return, T.Nothing, T.EndOfScript])]);
}
const signature = { name: 'CheckForBackbling', params: [{ name: 'bIsWearingBackbling', out: true }, { name: 'bIsBackblingLong', out: true }, { name: 'LongBackblingThreshold', out: false }] };
const options = code => {
  const parsed = readBytecode(code);
  return { signatureOf: () => signature, localName: ([start]) => code[start] === T.LocalVariable ? NAMES[parsed.references.find(r => r.at === start + 1).names[0].index] : null };
};

test('a native call follows its 13.40 parameters: the 17.40-only argument goes, its memory bytes become no-ops after the statement', () => {
  const code = michonneCall(), parsed = readBytecode(code), before = readBytecode(code);
  const { code: out, audit } = adaptNativeCalls(code, parsed, options(code));
  const after = readBytecode(out);
  assert.deepEqual(audit, [{ function: 'CheckForBackbling', dropped: ['CallFunc_CheckForBackbling_bIsBackblingACape'], reordered: false }]);
  assert.equal(memorySize(after, [0, out.length]), memorySize(before, [0, code.length]), 'the memory layout keeps its size');
  assert.equal(after.calls[0].args.length, 3);
  // The next statement (EX_Return) starts at the same memory offset: jumps and entry points stay valid.
  const returnMemory = parsed => memorySize(parsed, [0, parsed.statements[1][0]]);
  const padding = out.subarray(after.statements[0][1], after.statements[0][1] + 9);
  assert(padding.every(b => b === T.Nothing), 'nine EX_Nothing replace the dropped 9-byte local read');
  assert.equal(memorySize(after, [0, after.statements[1 + 9][0]]), returnMemory(before));
});

test('a call that already matches is left untouched; a 13.40 parameter nobody passes is refused', () => {
  const code = michonneCall(), parsed = readBytecode(code);
  const same = { name: 'CheckForBackbling', params: [{ name: 'bIsWearingBackbling', out: true }, { name: 'bIsBackblingACape', out: true }, { name: 'bIsBackblingLong', out: true }, { name: 'Threshold', out: false }] };
  assert.equal(adaptNativeCalls(code, parsed, { ...options(code), signatureOf: () => same }).code, code);
  const extra = { name: 'CheckForBackbling', params: [...signature.params, { name: 'bIsBackblingHood', out: true }] };
  assert.throws(() => adaptNativeCalls(code, parsed, { ...options(code), signatureOf: () => extra }), /bIsBackblingHood/);
});

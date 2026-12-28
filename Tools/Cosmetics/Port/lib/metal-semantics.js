'use strict';
// SPIRV-Cross locations originate in D3D registers. UE Metal vertex factories
// bind ATTRIBUTE semantic indices instead; linked stage varyings use semantics.
function maskCommentsAndStrings(source) {
  let out = '', state = 'code';
  for (let i = 0; i < source.length; i++) {
    const c = source[i], next = source[i + 1];
    if (state === 'line') { out += c === '\n' ? '\n' : ' '; if (c === '\n') state = 'code'; continue; }
    if (state === 'block') { if (c === '*' && next === '/') { out += '  '; i++; state = 'code'; } else out += c === '\n' ? '\n' : ' '; continue; }
    if (state === 'string' || state === 'char') {
      if (c === '\\' && next !== undefined) { out += '  '; i++; }
      else { out += c === '\n' ? '\n' : ' '; if (c === (state === 'string' ? '"' : "'")) state = 'code'; }
      continue;
    }
    if (c === '/' && next === '/') { out += '  '; i++; state = 'line'; }
    else if (c === '/' && next === '*') { out += '  '; i++; state = 'block'; }
    else if (c === '"' || c === "'") { out += ' '; state = c === '"' ? 'string' : 'char'; }
    else out += c;
  }
  if (state === 'block' || state === 'string' || state === 'char') throw Error('Unterminated comment/string in Metal source');
  return out;
}
function isBuiltin(row) { return /^SV_/i.test(row.name || '') || !!row.systemValue; }
function rowsByRegister(rows, kind) {
  const result = new Map(), semantics = new Set();
  for (const row of rows || []) {
    // A system value outside the registers (SV_Depth: 0xFFFFFFFF) is a Metal builtin, never a location.
    if (row.register === 0xffffffff && isBuiltin(row)) continue;
    if (!Number.isSafeInteger(row.register) || row.register < 0 || row.register > 255 || !Number.isSafeInteger(row.semanticIndex) || row.semanticIndex < 0 || row.semanticIndex > 255 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(row.name || '')) throw Error('Invalid DXBC signature row');
    const semantic = row.name.toUpperCase() + row.semanticIndex;
    // Direct3D packs elements into one register by components (a shadow VS writes its depth next to a varying).
    // SPIRV-Cross keeps one location per register: it takes the name of its first non-system element, the same in
    // the vertex and pixel shaders translated together.
    if (result.has(row.register)) {
      if (semantics.has(semantic)) throw Error('Duplicate ' + kind + ' signature semantic');
      if (isBuiltin(result.get(row.register)) && !isBuiltin(row)) result.set(row.register, { ...row, semantic, packed: true });
      semantics.add(semantic); continue;
    }
    if (semantics.has(semantic)) throw Error('Duplicate ' + kind + ' signature semantic');
    result.set(row.register, { ...row, semantic }); semantics.add(semantic);
  }
  return result;
}
function remapMetalSemantics(msl, metadata, { reflection } = {}) {
  if (typeof msl !== 'string' || !metadata || !['vertex', 'pixel', 'compute'].includes(metadata.stage)) throw Error('Metal remapping requires source and a raster/compute DXBC signature');
  const stage = metadata.stage, inputs = rowsByRegister(metadata.inputs, 'input'), outputs = rowsByRegister(metadata.outputs, 'output');
  const varying = stage === 'vertex' ? outputs : stage === 'pixel' ? inputs : new Map();
  const varyingRows = (stage === 'vertex' ? metadata.outputs : metadata.inputs) ?? [];
  const varyingDirection = stage === 'vertex' ? 'outputs' : 'inputs';
  const expectedMode = { vertex: 'vert', pixel: 'frag', compute: 'comp' }[stage];
  if (reflection?.entryPoints?.length && !reflection.entryPoints.some(e => e.mode === expectedMode)) throw Error('SPIR-V reflection stage differs from the DXBC signature');
  const reflected = direction => reflection && new Set((reflection[direction] || []).map(r => r.location).filter(Number.isInteger));
  const reflectedInputs = reflected('inputs'), reflectedVaryings = reflected(varyingDirection);
  const masked = maskCommentsAndStrings(msl), edits = [], remaps = [], seenAttributes = new Set(), seenVaryings = new Set(); let vertexAttributeMask = 0;
  const block = /\[\[([\s\S]*?)\]\]/g; let match;
  while ((match = block.exec(masked))) {
    const body = match[1], base = match.index + 2;
    const attributes = /\battribute\s*\(\s*(\d+)\s*\)/g; let a;
    while ((a = attributes.exec(body))) {
      const from = Number(a[1]), row = inputs.get(from);
      if (stage !== 'vertex' || !row || isBuiltin(row) || row.name.toUpperCase() !== 'ATTRIBUTE' || row.semanticIndex > 15 || (reflectedInputs && !reflectedInputs.has(from))) throw Error('Unknown or unsupported Metal vertex attribute location ' + from);
      if (seenAttributes.has(from)) throw Error('Duplicate Metal vertex attribute location ' + from); seenAttributes.add(from);
      vertexAttributeMask |= 1 << row.semanticIndex;
      edits.push({ start: base + a.index, end: base + a.index + a[0].length, text: 'attribute(' + row.semanticIndex + ')' });
      remaps.push({ kind: 'vertex-attribute', from, to: row.semanticIndex, semantic: row.semantic });
    }
    const users = /\buser\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/g; let u;
    while ((u = users.exec(body))) {
      const field = /\b(\w+)\s*$/.exec(masked.slice(0, match.index))?.[1];
      const clip = /^clip(\d+)$/.exec(u[1]);
      if (clip && field === 'gl_ClipDistance_' + clip[1] && varyingRows.some(r => /^SV_ClipDistance$/i.test(r.name))) continue;
      const location = /^locn(\d+)(?:_(\d+))?$/.exec(u[1]);
      if (!location) throw Error('Expected unmodified SPIRV-Cross user(locnN) attributes; found ' + u[1]);
      const from = Number(location[1]);
      const split = reflection?.[varyingDirection]?.filter(r => r.location === from) ?? [];
      let row = varying.get(from);
      if (split.length > 1 || location[2] !== undefined) {
        // DXIL may put multiple distinct semantics into one location. Use the
        // reflected variable name to join each Metal field to its D3D row.
        const candidates = varyingRows.filter(r => r.register === from && !isBuiltin(r) &&
          (field === r.name + '_' + r.semanticIndex || (r.semanticIndex === 0 && field === r.name)));
        if (candidates.length !== 1 || !split.some(r => r.name === field))
          throw Error('Cannot identify packed Metal varying ' + u[1] + ' ' + field);
        const match = candidates[0];
        row = { ...match, semantic: match.name.toUpperCase() + match.semanticIndex };
      }
      if (!row || isBuiltin(row) || (reflectedVaryings && !reflectedVaryings.has(from))) throw Error('Unknown or builtin Metal varying location ' + from);
      if (seenVaryings.has(row.semantic)) throw Error('Duplicate Metal varying semantic ' + row.semantic); seenVaryings.add(row.semantic);
      edits.push({ start: base + u.index, end: base + u.index + u[0].length, text: 'user(' + row.semantic + ')' });
      remaps.push({ kind: 'stage-varying', direction: stage === 'vertex' ? 'output' : 'input', from, to: row.semantic });
    }
  }
  let source = msl;
  for (const edit of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  return { source, stage, remaps, vertexAttributeMask, validation: 'DXBC-signatures-and-optional-SPIRV-reflection',
    notes: ['Apply once to unmodified SPIRV-Cross output.', 'This does not verify uniform-buffer layouts or resource binding indices.'] };
}
module.exports = { remapMetalSemantics, maskCommentsAndStrings };

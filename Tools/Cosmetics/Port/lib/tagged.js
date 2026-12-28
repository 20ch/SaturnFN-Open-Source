'use strict';
// Tagged property reader for 13.40 cooked packages (uasset header + uexp body).
const { parse, R } = require('./legacy');
function readProps(r, names, ref, depth = 0, out = []) {
  const N = () => { const i = r.i32(), n = r.i32(); return (names[i] ?? `#${i}`) + (n ? `_${n - 1}` : ''); };
  for (;;) {
    const start = r.p, name = N(); if (name === 'None') return { props: out, end: r.p };
    const type = N(), size = r.i32(), index = r.i32(); const tag = { name, type, size, index, start };
    if (type === 'StructProperty') { tag.struct = N(); r.skip(16); }
    else if (type === 'BoolProperty') { tag.value = r.b[r.p++]; }
    else if (type === 'ByteProperty' || type === 'EnumProperty') tag.enum = N();
    else if (type === 'ArrayProperty' || type === 'SetProperty') tag.inner = N();
    else if (type === 'MapProperty') { tag.inner = N(); tag.valueType = N(); }
    if (r.b[r.p++]) r.skip(16);
    tag.valueAt = r.p;
    const v = new R(r.b, r.p);
    if (type === 'ObjectProperty' || type === 'SoftObjectProperty' && false) tag.value = ref(v.i32());
    else if (type === 'NameProperty') tag.value = N.call(null, (r.p = r.p, 0)) ;
    else if (type === 'IntProperty') tag.value = v.i32();
    else if (type === 'FloatProperty') tag.value = r.b.readFloatLE(r.p);
    else if ((type === 'ByteProperty' || type === 'EnumProperty') && size === 8) { const i = v.i32(), n = v.i32(); tag.value = (names[i] ?? i) + (n ? `_${n - 1}` : ''); }
    r.p = tag.valueAt + size; out.push(tag);
    if (r.p > r.b.length) throw new Error('overrun');
  }
}
function load(uasset, uexp) {
  const pkg = parse(uasset), body = Buffer.concat([uasset, uexp]);
  const exports = pkg.exports.map(e => {
    const r = new R(body, e.offset);
    let props = [], end = e.offset;
    try { ({ props, end } = readProps(r, pkg.names, pkg.ref)); } catch (err) { props = [{ error: err.message }]; }
    return { ...e, props, propsEnd: end, body };
  });
  return { ...pkg, exports, body };
}
module.exports = { load, readProps };
if (require.main === module) {
  const fs = require('node:fs'), base = process.argv[2];
  const p = load(fs.readFileSync(base + '.uasset'), fs.readFileSync(base + '.uexp'));
  console.log('imports:', p.imports.map((m, i) => `${-i - 1}:${m.name}<${m.className}>`).join(', '));
  for (const e of p.exports) {
    console.log(`== ${e.name} <${e.className}> offset=${e.offset} size=${e.size} propsEnd=${e.propsEnd} native=${e.offset + e.size - e.propsEnd}`);
    for (const t of e.props) console.log(`   ${t.name}[${t.index}] ${t.type}${t.struct ? '<' + t.struct + '>' : ''}${t.inner ? '<' + t.inner + '>' : ''} size=${t.size}${t.value !== undefined ? ' = ' + t.value : ''}`);
  }
}

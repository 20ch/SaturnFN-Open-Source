'use strict';
const fs = require('node:fs');
const { Package13 } = require('./package13'), { load } = require('./tagged'), { parse } = require('./legacy');
const { mips } = require('./textures'), { chunks } = require('./audio');
// Legacy external bulk offsets are relative to BulkDataStartOffset, even when
// the payload lives in a separate .ubulk file. Preserve their resolved positions.
function relocatedOffset(offset, oldStart, newStart) { return BigInt(offset) + BigInt(oldStart) - BigInt(newStart); }
function bulkFields(pkg, format) {
  const parsed = load(pkg.ua, pkg.ue), fields = [];
  for (let index = 0; index < parsed.exports.length; index++) {
    const e = parsed.exports[index]; let rows = [];
    if (e.className === 'Texture2D') {
      const f = format || /PF_[A-Za-z0-9_]+/.exec(parsed.body.toString('latin1', e.propsEnd, e.offset + e.size))?.[0];
      if (!f) throw Error('Cannot determine texture pixel format for bulk relocation');
      rows = mips(parsed.body, e.propsEnd, e.offset + e.size, f).list.map(m => ({ flags: m.flags, offset: m.offset, at: m.at + 16 }));
    } else if (e.className === 'SoundWave') {
      const opus = parsed.names.indexOf('OPUS'); if (opus < 0) throw Error('Only OPUS SoundWave bulk relocation is supported');
      rows = chunks(parsed.body, e.propsEnd, e.offset + e.size, opus).list.map(c => ({ flags: c.flags, offset: c.offset, at: c.at + 16 }));
    }
    for (const row of rows) if (!(row.flags & 0x40) && row.flags & 0x100) fields.push({ exportIndex: index, at: row.at - e.offset, offset: row.offset });
  }
  return fields;
}
function cloneAsset({ templateBase, outBase, replacements = [], format, relocateBulk = true }) {
  const pkg = Package13.read(templateBase), oldStart = pkg.pkg.summary.bulkDataStart;
  const source = load(pkg.ua, pkg.ue), textureSkips = source.exports.flatMap((e, index) => {
    if (e.className !== 'Texture2D') return [];
    const at = e.propsEnd + 20;
    if (at + 8 > e.offset + e.size) throw Error('Truncated cooked texture platform header');
    const offset = source.body.readBigInt64LE(at);
    if (offset < BigInt(at + 8) || offset > BigInt(e.offset + e.size)) throw Error('Unsupported cooked texture platform skip offset');
    return [{ exportIndex: index, at: at - e.offset, offset }];
  });
  const fields = relocateBulk && fs.existsSync(templateBase + '.ubulk') ? bulkFields(pkg, format) : [];
  for (const pair of Array.isArray(replacements) ? replacements : Object.entries(replacements)) pkg.renameContaining(pair[0], pair[1]);
  const first = pkg.build(), target = parse(first.ua), newStart = target.summary.bulkDataStart;
  // FTexturePlatformData records an absolute end-of-platform-data position.
  // It must move even when all mip payloads are inline and no .ubulk exists.
  for (const field of textureSkips) {
    const delta = target.exports[field.exportIndex].offset - source.exports[field.exportIndex].offset;
    const data = pkg.exportData(field.exportIndex); data.writeBigInt64LE(field.offset + BigInt(delta), field.at); pkg.replaceExport(field.exportIndex, data);
  }
  for (const field of fields) {
    const data = pkg.exportData(field.exportIndex); data.writeBigInt64LE(relocatedOffset(field.offset, oldStart, newStart), field.at); pkg.replaceExport(field.exportIndex, data);
  }
  const result = pkg.write(outBase);
  for (const ext of ['.ubulk', '.uptnl']) if (fs.existsSync(templateBase + ext)) fs.copyFileSync(templateBase + ext, outBase + ext);
  return { ...result, relocatedBulkFields: fields.length, relocatedTextureSkips: textureSkips.length };
}
module.exports = { cloneAsset, bulkFields, relocatedOffset };

'use strict';
const { Reader } = require('./pak');

/** Tagged structs holding a rich colour channel's default colour (FortCosmeticRichColorVariant.InlineVariant). */
const RICH_COLOR_STRUCTS = new Set(['RichColorVariantDef', 'RichColorVariant']);
const { ownsVariant } = require('./variant-ownership');

// This build cooks tagged UE4 properties. Read actual variant exports, rather
// than combining unrelated tags from the package's name table or previews.
// Rarity is only cooked when it differs from the item definition's Uncommon default.
function cosmeticInfo(asset, exports) {
  const r = new Reader(asset);
  if (r.u32() !== 0x9e2a83c1 || r.i32() !== -7) throw new Error('Unsupported cosmetic package');
  r.take(12);
  r.take(r.i32() * 20); // custom versions
  const headerSize = r.i32(); r.string(); r.take(4);
  const nameCount = r.i32(), nameOffset = r.i32();
  r.take(8); // gatherable text
  const exportCount = r.i32(), exportOffset = r.i32();
  r.take(8); // imports
  const dependsOffset = r.i32();
  if (nameCount < 0 || nameCount > 100000 || exportCount < 1 || exportCount > 10000) throw new Error('Invalid cosmetic tables');
  const names = []; r.pos = nameOffset;
  for (let i = 0; i < nameCount; i++) { names.push(r.string()); r.take(4); }
  const fname = p => {
    if (p < 0 || p + 8 > exports.length) throw new Error('Truncated cosmetic FName');
    const index = exports.readInt32LE(p), number = exports.readInt32LE(p + 4);
    if (index < 0 || index >= names.length || number < 0) throw new Error('Invalid cosmetic FName');
    return number ? `${names[index]}_${number - 1}` : names[index];
  };
  function tag(p, limit) {
    const name = fname(p);
    if (name === 'None') return { name, end: p + 8 };
    const type = fname(p + 8), size = exports.readInt32LE(p + 16);
    let data = p + 24, inner, value;
    if (type === 'StructProperty') { inner = fname(data); data += 24; }
    else if (['ArrayProperty', 'SetProperty', 'EnumProperty', 'ByteProperty', 'MapProperty'].includes(type)) {
      inner = fname(data); data += type === 'MapProperty' ? 16 : 8;
    } else if (type === 'BoolProperty') value = exports[data++] !== 0;
    if (exports[data++] !== 0) data += 16; // optional property GUID
    if (size < 0 || data + size > limit || !type.endsWith('Property')) throw new Error('Invalid cosmetic property');
    return { name, type, inner, value, data, end: data + size };
  }
  // A cooked FText keeps its localization key and English source string (Base history), or a culture-invariant string.
  function text(p, limit) {
    const t = new Reader(exports.subarray(p, limit));
    t.take(4); // flags
    const history = t.take(1).readInt8();
    if (history === 0) return { namespace: t.string(), key: t.string(), source: t.string() };
    if (history === -1 && t.i32()) return { source: t.string() };
    return null;
  }
  function bag(p, limit, depth = 0) {
    if (depth > 16) throw new Error('Cosmetic nesting limit');
    const fields = {};
    while (p < limit) {
      const t = tag(p, limit); p = t.end;
      if (t.name === 'None') return { fields, end: p };
      let value = t.value;
      if (t.type === 'NameProperty' || (['EnumProperty', 'ByteProperty'].includes(t.type) && t.inner !== 'None' && t.end - t.data === 8)) value = fname(t.data);
      else if (t.type === 'IntProperty' && t.end - t.data === 4) value = exports.readInt32LE(t.data);
      else if (t.type === 'TextProperty') value = text(t.data, t.end);
      else if (t.type === 'StructProperty' && t.inner === 'GameplayTag') value = bag(t.data, t.end, depth + 1).fields.TagName;
      else if (t.type === 'StructProperty' && RICH_COLOR_STRUCTS.has(t.inner)) value = bag(t.data, t.end, depth + 1).fields;
      // The client writes a colour as its four float bit patterns (RichColor.%08X%08X%08X%08X).
      else if (t.type === 'StructProperty' && t.inner === 'LinearColor' && t.end - t.data === 16)
        value = [0, 4, 8, 12].map(o => exports.readUInt32LE(t.data + o).toString(16).toUpperCase().padStart(8, '0')).join('');
      else if (t.type === 'ArrayProperty' && t.inner === 'StructProperty') {
        const count = exports.readInt32LE(t.data);
        if (count < 0 || count > 10000) throw new Error('Invalid cosmetic array');
        const element = tag(t.data + 4, t.end);
        value = []; let next = element.data;
        for (let i = 0; i < count; i++) { const item = bag(next, t.end, depth + 1); value.push(item.fields); next = item.end; }
      }
      fields[t.name] = value;
    }
    throw new Error('Missing cosmetic property terminator');
  }
  const stride = (dependsOffset - exportOffset) / exportCount;
  if (!Number.isInteger(stride) || stride < 44) throw new Error('Invalid cosmetic exports');
  const channels = [];
  let rarity = 'Uncommon', displayName = null;
  for (let i = 0; i < exportCount; i++) {
    const entry = exportOffset + i * stride;
    const size = Number(asset.readBigInt64LE(entry + 28));
    const start = Number(asset.readBigInt64LE(entry + 36)) - headerSize;
    if (start < 0 || size < 0 || start + size > exports.length) throw new Error('Invalid cosmetic export range');
    const fields = bag(start, start + size).fields;
    if (typeof fields.Rarity === 'string' && fields.Rarity.startsWith('EFortRarity::')) rarity = fields.Rarity.slice('EFortRarity::'.length);
    if (fields.DisplayName?.source && !displayName) displayName = fields.DisplayName;
    // A rich colour channel (13.40 colour picker): the client reads `RichColor.<colour>` as the RichColor property
    // with the colour as custom data, and only accepts it when the profile owns `RichColor`. A channel left at the
    // class default is Cosmetics.Variant.Channel.RichColor (as 13.40's Build-A-Brella cooks its first channel).
    const rich = fields.InlineVariant?.RichColorVar;
    if (rich) {
      const channel = (fields.VariantChannelTag || 'Cosmetics.Variant.Channel.RichColor').slice('Cosmetics.Variant.Channel.'.length);
      channels.push({ channel, active: `RichColor.${rich.DefaultStartingColor || '0'.repeat(32)}`, owned: ['RichColor'] });
      continue;
    }
    const channelTag = fields.VariantChannelTag;
    if (!channelTag?.startsWith('Cosmetics.Variant.Channel.')) continue;
    if (channelTag === 'Cosmetics.Variant.Channel.Numeric' && fields.ZerosDigitParamName && fields.TensDigitParamName) {
      // Native defaults verified in 13.40's FortCosmeticNumericalVariant CDO.
      const min = fields.MinNumericalValue ?? 0, max = fields.MaxNumbericalValue ?? 99;
      const active = fields.DefaultStartingNumeric ?? 14;
      if (min < 0 || max < min || max > 9999 || active < min || active > max) throw new Error('Invalid numerical cosmetic variant');
      channels.push({ channel: 'Numeric', active: `Numeric.${active}`, owned: Array.from({ length: max - min + 1 }, (_, i) => `Numeric.${min + i}`) });
      continue;
    }
    const options = Object.values(fields).filter(Array.isArray).flat().filter(v => v.CustomizationVariantTag?.startsWith('Cosmetics.Variant.Property.'));
    const owned = [...new Set(options.map(v => v.CustomizationVariantTag.slice('Cosmetics.Variant.Property.'.length)))];
    if (owned.length) channels.push({ channel: channelTag.slice('Cosmetics.Variant.Channel.'.length), active: (options.find(v => v.bIsDefault) || options[0]).CustomizationVariantTag.slice('Cosmetics.Variant.Property.'.length), owned });
  }
  return { variants: channels, rarity, displayName };
}
const cosmeticVariants = (asset, exports) => cosmeticInfo(asset, exports).variants;
module.exports = { cosmeticInfo, cosmeticVariants, ownsVariant };

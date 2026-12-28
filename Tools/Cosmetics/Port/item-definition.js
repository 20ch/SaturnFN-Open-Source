'use strict';
// Athena cosmetic and series definitions, converted from unversioned source
// properties to the target build's tagged serialization. No source keys here.
const fs = require('node:fs'), path = require('node:path');
const { Package13 } = require('./lib/package13');
const { load } = require('./lib/tagged');
const { Reader } = require('./lib/readprops');
const { schema } = require('./lib/usmap');

function readSourceAsset(file) {
  const buffer = Buffer.isBuffer(file) ? file : fs.readFileSync(file), { parsePackage } = require('./lib/zen'), { read } = require('./lib/usmap');
  const pkg = parsePackage(buffer), exp = pkg.exports[0], data = readSourceProperties(buffer, pkg.names, exp.dataOffset, exp.className.split('.').pop(), read());
  if (data.end + 4 !== exp.dataOffset + exp.serialSize) throw Error('Unexpected native tail for source item ' + exp.name);
  return { name: exp.name, packagePath: pkg.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + exp.name)), className: exp.className, ...data, names: pkg.names };
}

function readText(r) {
  const flags = r.u32(), history = r.u8();
  if (history === 0) return { flags, history, namespace: r.str(), key: r.str(), source: r.str() };
  if (history === 255) return { flags, history: -1, source: r.i32() ? r.str() : '' };
  throw Error('Unsupported FText history ' + history);
}
function readSourceProperties(buffer, names, offset, className, mappings) {
  const r = new Reader(buffer, names, offset);
  function zero(t) { if (t.type === 'ArrayProperty') return []; if (t.type === 'StructProperty') return {}; if (t.type === 'NameProperty') return 'None'; if (t.type === 'TextProperty') return { source: '' }; return 0; }
  function value(t) {
    switch (t.type) {
      case 'BoolProperty': return !!r.u8();
      case 'ByteProperty': return r.u8();
      case 'EnumProperty': { const n = value(t.inner); return `${t.enum}::${mappings.enums[t.enum]?.[n] ?? n}`; }
      case 'IntProperty': case 'ObjectProperty': return r.i32();
      case 'FloatProperty': return r.float();
      case 'NameProperty': return r.name();
      case 'StrProperty': return r.str();
      case 'TextProperty': return readText(r);
      case 'SoftObjectProperty': case 'SoftClassProperty': return { assetPathName: r.name(), subPathString: r.str() };
      case 'ArrayProperty': { const n = r.i32(); if (n < 0 || n > 100000) throw Error('Invalid source array'); return Array.from({ length: n }, () => value(t.inner)); }
      case 'SetProperty': { const removed = r.i32(); if (removed < 0 || removed > 100000) throw Error('Invalid source set removals'); const removedKeys = Array.from({ length: removed }, () => value(t.inner)); const n = r.i32(); if (n < 0 || n > 100000) throw Error('Invalid source set'); return { removedKeys, entries: Array.from({ length: n }, () => value(t.inner)) }; }
      case 'MapProperty': { const mapValue = type => type.type === 'EnumProperty' ? r.name() : value(type); const removed = r.i32(); if (removed < 0 || removed > 100000) throw Error('Invalid source map removals'); const removedKeys = Array.from({ length: removed }, () => mapValue(t.inner)); const n = r.i32(); if (n < 0 || n > 100000) throw Error('Invalid source map'); return { removedKeys, entries: Array.from({ length: n }, () => ({ key: mapValue(t.inner), value: mapValue(t.value) })) }; }
      case 'StructProperty': {
        if (['Vector', 'Rotator'].includes(t.struct)) return { x: r.float(), y: r.float(), z: r.float() };
        if (t.struct === 'LinearColor') return { r: r.float(), g: r.float(), b: r.float(), a: r.float() };
        if (t.struct === 'GameplayTagContainer') { const n = r.i32(); if (n < 0 || n > 10000) throw Error('Invalid gameplay tag count'); return Array.from({ length: n }, () => r.name()); }
        if (t.struct === 'SoftObjectPath') return { assetPathName: r.name(), subPathString: r.str() };
        return props(t.struct);
      }
      default: throw Error('Unsupported source definition field ' + JSON.stringify(t));
    }
  }
  function props(type) {
    const fields = schema(mappings, type), fragments = []; let zeros = 0;
    for (;;) { const h = r.u16(), f = { skip: h & 127, zero: !!(h & 128), num: h >> 9 }; fragments.push(f); if (f.zero) zeros += f.num; if (h & 256) break; }
    let mask, bit = 0, index = 0;
    if (zeros) { const n = zeros <= 8 ? 1 : zeros <= 16 ? 2 : Math.ceil(zeros / 32) * 4; mask = buffer.subarray(r.p, r.p + n); r.p += n; }
    const out = {};
    for (const f of fragments) { index += f.skip; for (let j = 0; j < f.num; j++, index++) { const field = fields[index]; if (!field) throw Error('Missing definition schema ' + type + ':' + index); const isZero = f.zero && !!(mask[bit >> 3] & (1 << (bit & 7))); if (f.zero) bit++; try { out[field.name] = isZero ? zero(field) : value(field); } catch (error) { throw Error(`${type}.${field.name}: ${error.message}`); } } }
    return out;
  }
  const properties = props(className); return { properties, end: r.p };
}

const int = v => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
const float = v => { const b = Buffer.alloc(4); b.writeFloatLE(v); return b; };
function string(value) { const s = String(value ?? ''); if (!s) return int(0); const wide = /[^\x00-\x7f]/.test(s), b = Buffer.from(s + '\0', wide ? 'utf16le' : 'utf8'); return Buffer.concat([int(wide ? -(s.length + 1) : b.length), b]); }
function text(value) { const t = typeof value === 'string' ? { source: value } : value; const flags = int(t.flags ?? 0); if (!t.key) return Buffer.concat([flags, Buffer.from([255]), int(t.source ? 1 : 0), ...(t.source ? [string(t.source)] : [])]); return Buffer.concat([flags, Buffer.from([0]), string(t.namespace), string(t.key), string(t.source)]); }
function fname(pkg, name) { return Buffer.concat([int(pkg.nameIndex(name)), int(0)]); }
function tag(pkg, name, type, data, extra = Buffer.alloc(0)) { return Buffer.concat([fname(pkg, name), fname(pkg, type), int(data.length), int(0), extra, Buffer.from([0]), data]); }
function struct(pkg, name, structName, data) { return tag(pkg, name, 'StructProperty', data, Buffer.concat([fname(pkg, structName), Buffer.alloc(16)])); }
function vector(v) { return Buffer.concat([float(v.x ?? 0), float(v.y ?? 0), float(v.z ?? 0)]); }
function soft(pkg, value) { const p = typeof value === 'string' ? value : value.assetPathName; return Buffer.concat([fname(pkg, p), string(value.subPathString || '')]); }
function cameraBounds(pkg, bounds) { return Buffer.concat([struct(pkg, 'Origin', 'Vector', vector(bounds.Origin || {})), tag(pkg, 'CylinderHalfHeight', 'FloatProperty', float(bounds.CylinderHalfHeight ?? 0)), tag(pkg, 'CylinderRadius', 'FloatProperty', float(bounds.CylinderRadius ?? 0)), fname(pkg, 'None')]); }

/** Clone a native AthenaPickaxeItemDefinition and assign source-authentic data.
 * Object references (weapon, series) are passed as paths so target imports and
 * EDL dependencies can be rebuilt instead of copying source import indices. */
function buildDefinition({ templateBase, sourceMetadata, outBase, packagePath, weaponPath, seriesPath, iconSmall, iconLarge, omittedTags = [], previewIdle, previewSwing }) {
  const pkg = Package13.read(templateBase), parsed = load(pkg.ua, pkg.ue), exp = parsed.exports[0];
  if (exp.className !== 'AthenaPickaxeItemDefinition') throw Error('Expected a native AthenaPickaxeItemDefinition template');
  const p = sourceMetadata.properties || sourceMetadata, name = path.posix.basename(packagePath);
  pkg.rename(exp.name, name); const ownPath = pkg.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + exp.name)); if (!ownPath) throw Error('Missing template package path'); pkg.rename(ownPath, packagePath);
  const weapon = pkg.assetImport(weaponPath, path.posix.basename(weaponPath), 'FortWeaponMeleeDualWieldItemDefinition', '/Script/FortniteGame'); pkg.addDependency(0, 1, weapon);
  const properties = [tag(pkg, 'WeaponDefinition', 'ObjectProperty', int(weapon))];
  for (const field of ['PickaxeImpactFXPreviewOffset', 'PickaxeDualWieldPreviewOffset', 'PickaxeDualWieldPreviewRotation', 'CameraFramingBoundsCenterOffset', 'FrontendPreviewPivotOffset', 'FrontendPreviewInitialRotation']) if (p[field] !== undefined) properties.push(struct(pkg, field, /Rotation$/.test(field) ? 'Rotator' : 'Vector', vector(p[field])));
  if (p.CameraFramingBounds) properties.push(struct(pkg, 'CameraFramingBounds', 'FortUICameraFrameTargetBounds', cameraBounds(pkg, p.CameraFramingBounds)));
  if (p.Rarity) properties.push(tag(pkg, 'Rarity', 'EnumProperty', fname(pkg, p.Rarity), fname(pkg, 'EFortRarity')));
  for (const field of ['DisplayName', 'ShortDescription', 'Description']) if (p[field]) properties.push(tag(pkg, field, 'TextProperty', text(p[field])));
  const tags = (p.GameplayTags || []).filter(t => !omittedTags.includes(t));
  properties.push(struct(pkg, 'GameplayTags', 'GameplayTagContainer', Buffer.concat([int(tags.length), ...tags.map(t => fname(pkg, t))])));
  if (p.FrontendPreviewScale !== undefined) properties.push(tag(pkg, 'FrontendPreviewScale', 'FloatProperty', float(p.FrontendPreviewScale)));
  if (seriesPath) { const series = pkg.assetImport(seriesPath, path.posix.basename(seriesPath), 'FortItemSeriesDefinition', '/Script/FortniteGame'); pkg.addDependency(0, 1, series); properties.push(tag(pkg, 'Series', 'ObjectProperty', int(series))); }
  for (const [field, value] of [['SmallPreviewImage', iconSmall], ['LargePreviewImage', iconLarge], ['PreviewIdleMontage', previewIdle], ['PreviewSwingMontage', previewSwing]]) if (value) properties.push(tag(pkg, field, 'SoftObjectProperty', soft(pkg, value)));
  // Featured storefront display assets are optional. Do not retain the native
  // template's unrelated bundle or advertise an unavailable built-in emote.
  properties.push(fname(pkg, 'None'), parsed.body.subarray(exp.propsEnd, exp.offset + exp.size));
  pkg.replaceExport(0, Buffer.concat(properties));
  const result = pkg.write(outBase), reread = load(result.ua, result.ue);
  if (reread.exports[0].props.some(t => t.error)) throw Error('Rewritten cosmetic definition did not parse');
  return { ...result, packagePath, name, properties: p, omittedTags, weaponPath, seriesPath };
}

/** How each 17.40 AthenaDanceItemDefinition field reaches 13.40 (checked against the 13.40 binary's property names).
 *  Absent13 fields do not exist in 13.40: a set value is reported, since that build cannot express it. NeedsPort
 *  fields point at assets this converter does not port yet: a set value stops the port. A field in no list stops it
 *  too, so that a new 17.40 field is always looked at rather than silently dropped. */
const DANCE_FIELDS = {
  BoolProperty: ['bMovingEmote', 'bMovingEmoteSkipLandingFX', 'bMoveForwardOnly', 'bMoveFollowingOnly', 'bGroupEmote', 'bGroupAnimationSync',
    'bUseHighPreviewCamera', 'bMontageContainsFacialAnimation', 'bPlayRandomSection', 'bSwitchToHarvestingToolOnUse', 'bHolsterWeapon',
    'bHolsterWeaponIfDualWieldPickaxe', 'bNeverPersisted'],
  FloatProperty: ['WalkForwardSpeed', 'GroupEmoteLeaderRotationYawOffset', 'GroupEmoteFollowerRotationYawOffset', 'PreviewLength', 'EmoteCooldownSecs',
    'FrontendPreviewScale'],
  IntProperty: ['PreviewLoops'],
  // Montages and icons keep their source paths: the port writes those packages at the same paths.
  SoftObjectProperty: ['Animation', 'AnimationFemaleOverride', 'FrontEndAnimation', 'FrontEndAnimationFemaleOverride', 'SmallPreviewImage', 'LargePreviewImage'],
  Vector: ['GroupEmotePositionOffset'],
  // Synced emotes start their partner's emote: hard references to other ported definitions.
  Emote: ['GroupEmoteToStartLeader', 'GroupEmoteToStartFollower', 'GroupEmoteToStartLeaderIfBothOwn', 'GroupEmoteToStartFollowerIfBothOwn'],
  TextProperty: ['DisplayName', 'ShortDescription', 'Description', 'ChatTriggerCommandName'],
  NameArray: ['PlayRandomSectionByName'],
  Rarity: ['Rarity'], GameplayTags: ['GameplayTags'], Series: ['Series'],
  Absent13: ['bUsesSecondaryFireInput', 'GroupSyncAnimOffset', 'GroupEmotePositionOffsetTolerance', 'GroupEmoteFollowDistance', 'bLockGroupEmoteLeaderRotation',
    'bIncludeAudioWithAnimDuration', 'AccessData', 'VisibilityData', 'EmoteWheelExclusiveTags', 'TagsWhichIndicateEmoteParent'],
  NeedsPort: ['AnimationOverrides', 'MotageSelectionGroups', 'CustomDanceAbility', 'RequiredEmoteParent'],
};
const DANCE_FIELD_KIND = new Map(Object.entries(DANCE_FIELDS).flatMap(([kind, fields]) => fields.map(field => [field, kind])));
/** True for a value that leaves its field at the class default (what 17.40 writes for an untouched field). */
function isUnset(value) {
  if (value === undefined || value === null || value === false || value === 0 || value === '' || value === 'None') return true;
  if (Array.isArray(value)) return !value.length;
  if (typeof value !== 'object') return false;
  if ('assetPathName' in value) return isUnset(value.assetPathName);
  if ('entries' in value) return !value.entries.length;
  if ('source' in value && !value.key) return !value.source;
  return Object.values(value).every(isUnset);
}
/** The soft object paths a 17.40 emote definition needs ported with it (montages, icons). */
function danceAssetPaths(properties) {
  return DANCE_FIELDS.SoftObjectProperty.map(field => properties[field]?.assetPathName).filter(p => p && p !== 'None');
}

/** Clone a native AthenaDanceItemDefinition and give it the 17.40 emote's own fields.
 * `knownTags` filters gameplay tags the target build lacks; `emoteImport(sourceIndex)` returns { path, name } of a
 * ported definition a synced emote starts. Returns the conversion report with the 13.40 limitations met. */
function buildDanceDefinition({ templateBase, source, outBase, packagePath, seriesPath, knownTags, emoteImport }) {
  const pkg = Package13.read(templateBase), parsed = load(pkg.ua, pkg.ue), exp = parsed.exports[0];
  if (exp.className !== 'AthenaDanceItemDefinition') throw Error('Expected a native AthenaDanceItemDefinition template');
  const name = path.posix.basename(packagePath);
  pkg.rename(exp.name, name);
  const ownPath = pkg.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + exp.name)); if (!ownPath) throw Error('Missing template package path');
  pkg.rename(ownPath, packagePath);
  const hardImport = (objectPath, className) => {
    const reference = pkg.assetImport(objectPath, path.posix.basename(objectPath), className, '/Script/FortniteGame');
    pkg.addDependency(0, 1, reference); return int(reference);
  };
  const report = { droppedTags: [], notIn13: [], startsEmotes: [] }, properties = [];
  for (const [field, value] of Object.entries(source.properties)) {
    const kind = DANCE_FIELD_KIND.get(field);
    if (!kind) throw Error(`${name}: the 17.40 field ${field} has no 13.40 conversion yet`);
    if (kind === 'Absent13') { if (!isUnset(value)) report.notIn13.push(field); continue; }
    if (kind === 'NeedsPort') { if (!isUnset(value)) throw Error(`${name}: ${field} points at assets this port does not convert yet`); continue; }
    switch (kind) {
      case 'BoolProperty': properties.push(tag(pkg, field, 'BoolProperty', Buffer.alloc(0), Buffer.from([value ? 1 : 0]))); break;
      case 'FloatProperty': properties.push(tag(pkg, field, 'FloatProperty', float(value))); break;
      case 'IntProperty': properties.push(tag(pkg, field, 'IntProperty', int(value))); break;
      case 'SoftObjectProperty': properties.push(tag(pkg, field, 'SoftObjectProperty', soft(pkg, value))); break;
      case 'Vector': properties.push(struct(pkg, field, 'Vector', vector(value))); break;
      case 'TextProperty': properties.push(tag(pkg, field, 'TextProperty', text(value))); break;
      case 'NameArray': properties.push(tag(pkg, field, 'ArrayProperty', Buffer.concat([int(value.length), ...value.map(v => fname(pkg, v))]), fname(pkg, 'NameProperty'))); break;
      case 'Rarity': properties.push(tag(pkg, field, 'EnumProperty', fname(pkg, value), fname(pkg, 'EFortRarity'))); break;
      case 'Emote': {
        if (!value) break;
        const target = emoteImport?.(value); if (!target) throw Error(`${name}: ${field} starts an emote that is not part of this port`);
        properties.push(tag(pkg, field, 'ObjectProperty', hardImport(target.path, 'AthenaDanceItemDefinition'))); report.startsEmotes.push({ field, path: target.path });
        break;
      }
      case 'GameplayTags': {
        const tags = value.filter(t => !knownTags || knownTags.has(t));
        report.droppedTags = value.filter(t => !tags.includes(t));
        properties.push(struct(pkg, field, 'GameplayTagContainer', Buffer.concat([int(tags.length), ...tags.map(t => fname(pkg, t))])));
        break;
      }
      case 'Series': if (seriesPath) properties.push(tag(pkg, field, 'ObjectProperty', hardImport(seriesPath, 'FortItemSeriesDefinition'))); break;
    }
  }
  if (seriesPath && !('Series' in source.properties)) properties.push(tag(pkg, 'Series', 'ObjectProperty', hardImport(seriesPath, 'FortItemSeriesDefinition')));
  properties.push(fname(pkg, 'None'), parsed.body.subarray(exp.propsEnd, exp.offset + exp.size));
  pkg.replaceExport(0, Buffer.concat(properties));
  const result = pkg.write(outBase), reread = load(result.ua, result.ue);
  if (reread.exports[0].props.some(t => t.error)) throw Error('Rewritten emote definition did not parse');
  return { ...result, packagePath, name, report };
}

const LOCRES_MAGIC = Buffer.from('0e147475674a03fc4a15909dc3377f1b', 'hex');
function readLocalization(buffer) {
  if (!buffer.subarray(0, 16).equals(LOCRES_MAGIC) || ![2, 3].includes(buffer[16])) throw Error('Expected localization version 2 or 3');
  const r = new Reader(buffer, [], 25), stringsAt = Number(buffer.readBigInt64LE(17)), tableAt = r.p;
  r.p = stringsAt; const count = r.i32(); if (count < 0 || count > 10000000) throw Error('Invalid localization string count');
  const strings = Array.from({ length: count }, () => { const value = r.str(); r.i32(); return value; });
  r.p = tableAt; const total = r.i32(), namespaces = r.u32(), entries = new Map();
  for (let i = 0; i < namespaces; i++) { const namespaceHash = r.u32(), namespace = r.str(), n = r.u32(); for (let j = 0; j < n; j++) { const keyHash = r.u32(), key = r.str(), sourceHash = r.u32(), index = r.i32(); if (index < 0 || index >= strings.length) throw Error('Invalid localization string index'); entries.set(namespace + '\0' + key, { namespace, namespaceHash, key, keyHash, sourceHash, value: strings[index] }); } }
  if (r.p !== stringsAt || entries.size !== total) throw Error('Localization table size/count mismatch');
  entries.version = buffer[16]; return entries;
}
function writeLocalization(entries) {
  const namespaces = new Map(), values = [], indices = new Map(), refs = [];
  for (const entry of entries.values()) { let group = namespaces.get(entry.namespace); if (!group) namespaces.set(entry.namespace, group = []); group.push(entry); if (!indices.has(entry.value)) { indices.set(entry.value, values.length); values.push(entry.value); refs.push(0); } refs[indices.get(entry.value)]++; }
  const parts = [int(entries.size), int(namespaces.size)], uint = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
  for (const [namespace, group] of namespaces) { parts.push(uint(group[0].namespaceHash), string(namespace), int(group.length)); for (const e of group) parts.push(uint(e.keyHash), string(e.key), uint(e.sourceHash), int(indices.get(e.value))); }
  const table = Buffer.concat(parts), header = Buffer.alloc(25); LOCRES_MAGIC.copy(header); header[16] = entries.version || 2; header.writeBigInt64LE(BigInt(25 + table.length), 17);
  return Buffer.concat([header, table, int(values.length), ...values.flatMap((v, i) => [string(v), int(refs[i])])]);
}
function localizationHash13(value) {
  let crc = 0xffffffff;
  for (let i = 0; i < value.length; i++) { let ch = value.charCodeAt(i); for (let byte = 0; byte < 4; byte++, ch >>>= 8) { crc ^= ch & 255; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } }
  return (~crc) >>> 0;
}
function mergeLocalization(targetBuffer, sourceBuffer, texts) {
  const target = readLocalization(targetBuffer), source = sourceBuffer instanceof Map ? sourceBuffer : readLocalization(sourceBuffer), added = [];
  for (const text of texts.filter(t => t?.key)) { const key = (text.namespace || '') + '\0' + text.key, original = source.get(key); if (!original) throw Error('Missing source localization key ' + text.key); const entry = { ...original }; if (target.version === 2) { entry.namespaceHash = localizationHash13(entry.namespace); entry.keyHash = localizationHash13(entry.key); } target.set(key, entry); added.push(entry); }
  const buffer = writeLocalization(target), readback = readLocalization(buffer);
  if (readback.size !== target.size) throw Error('Localization merge lost entries');
  for (const [key, value] of target) if (JSON.stringify(readback.get(key)) !== JSON.stringify(value)) throw Error('Localization merge changed ' + key);
  return { buffer, added };
}
/** Adds SaturnFN's own texts ({ namespace, key, source, value }) to a Mac v2 resource. The game shows `value` only
 * while the FText's English `source` still hashes to the entry's source hash, so both come from the same text. */
function addLocalization(targetBuffer, texts) {
  const target = readLocalization(targetBuffer);
  if (target.version !== 2) throw Error('Own texts are written for the Mac v2 localization format');
  const added = texts.map(({ namespace = '', key, source, value }) => {
    const entry = { namespace, namespaceHash: localizationHash13(namespace), key, keyHash: localizationHash13(key), sourceHash: localizationHash13(source), value };
    target.set(namespace + '\0' + key, entry);
    return entry;
  });
  const buffer = writeLocalization(target);
  if (readLocalization(buffer).size !== target.size) throw Error('Localization update lost entries');
  return { buffer, added };
}

module.exports = { readText, readSourceProperties, readSourceAsset, buildDefinition, buildDanceDefinition, DANCE_FIELDS, isUnset, danceAssetPaths, readLocalization, writeLocalization, mergeLocalization, addLocalization, localizationHash13, int, float, string, text, fname, tag, struct, vector, soft };

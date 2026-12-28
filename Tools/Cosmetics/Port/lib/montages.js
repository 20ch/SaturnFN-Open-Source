'use strict';
// AnimMontage conversion. The 17.40 montage's own properties (sections, slot tracks, notifies, curves) are written
// as 13.40 tagged properties onto a native montage whose exports have the same classes. Object references become
// 13.40 imports; none of the template's montage data is kept.
const fs = require('node:fs'), path = require('node:path');
const { parsePackage } = require('./zen');
const { Package13 } = require('./package13');
const { read, schema } = require('./usmap');
const runtime = require('./runtime');
// Native13 declares these as TEnumAsByte, while the 17.40 schema only records
// their semantic enum type. Match the known13 property tag during reload.
const byteEnums13 = new Set(['EAnimLinkMethod', 'EAnimNotifyEventType', 'EMontageNotifyTickType', 'ENotifyFilterType', 'ERichCurveExtrapolation']);

const zeros = n => Buffer.alloc(n), cat = parts => Buffer.concat(parts);
function int(v) { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; }
function float(v) { const b = Buffer.alloc(4); b.writeFloatLE(v); return b; }

/** The source package's imports that point at exports of the catalog's packages, as { [-index]: { path, className } }. */
function sourceImports(source, metadata, roots) {
  const catalog = new Map(), files = metadata.map(d => d.file);
  const visit = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, entry.name); if (entry.isDirectory()) visit(file); else if (file.endsWith('.uasset') && !entry.name.startsWith('._')) files.push(file); } };   // ._ = AppleDouble on exFAT
  for (const directory of roots) visit(directory);
  for (const file of new Set(files)) {
    const bytes = fs.readFileSync(file), pkg = parsePackage(bytes);
    for (let i = 0; i < pkg.exports.length; i++) {
      const e = pkg.exports[i], full = pkg.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + e.name));
      if (full) catalog.set(bytes.readBigUInt64LE(pkg.summary.exportOff + i * 72 + 56).toString(), { path: full, className: e.className.split('.').pop() });
    }
  }
  const parsed = parsePackage(fs.readFileSync(source.file)), resolved = {};
  parsed.imports.forEach((id, i) => { const target = catalog.get(id.toString()); if (target) resolved[-i - 1] = { ...target, globalImportIndex: '0x' + id.toString(16) }; });
  return resolved;
}

/** Tagged-property serialization into `pkg`, typed by the 17.40 schema. `object` maps a source object index to the
 *  package's own (import < 0, export > 0). */
function taggedWriter(pkg, mappings, object) {
  function name(v) {
    if (v === undefined || v === null) v = 'None';
    let number = 0, index = pkg.names.indexOf(v);
    if (index < 0) {
      const match = /^(.*)_(\d+)$/.exec(v);
      if (match && pkg.names.includes(match[1])) { v = match[1]; number = Number(match[2]) + 1; }
      index = pkg.nameIndex(v);
    }
    return cat([int(index), int(number)]);
  }
  function rawValue(t, v, key) {
    switch (t.type) {
      case 'BoolProperty': return zeros(0);
      case 'IntProperty': return int(v ?? 0);
      case 'FloatProperty': return float(v ?? 0);
      case 'ObjectProperty': return int(object(v ?? 0));
      case 'NameProperty': return name(v);
      case 'EnumProperty': return name(t.enum + '::' + (typeof v === 'number' ? mappings.enums[t.enum][v] : v));
      case 'ByteProperty': return Buffer.from([v ?? 0]);
      case 'ArrayProperty': {
        const entries = (v ?? []).map(x => rawValue(t.inner, x, key)), body = cat(entries);
        const head = t.inner.type === 'StructProperty' ? [name(key), name('StructProperty'), int(body.length), int(0), name(t.inner.struct), zeros(16), zeros(1)] : [];
        return cat([int(entries.length), ...head, body]);
      }
      case 'StructProperty':
        if (t.struct === 'SmartName') return name(v);
        if (t.struct === 'GameplayTag') return props('GameplayTag', typeof v === 'string' ? { TagName: v } : v);
        if (t.struct === 'RichCurveKey') return cat([Buffer.from([v.InterpMode, v.TangentMode, v.TangentWeightMode]), float(v.Time), float(v.Value), float(v.ArriveTangent), float(v.LeaveTangent), float(v.ArriveTangentWeight), float(v.LeaveTangentWeight)]);
        return props(t.struct, v);
      default: throw Error('type ' + JSON.stringify(t));
    }
  }
  function props(struct, values) {
    const entries = Object.entries(values ?? {});
    // Blueprint classes (the holster notify) have no schema, and their instances serialize no property.
    if (!entries.length) return name('None');
    const fields = schema(mappings, struct), parts = [];
    for (const [key, v] of entries) {
      if (key === 'MetaData') continue;
      const f = fields.find(field => field.name === key); if (!f) throw Error('field ' + struct + '.' + key);
      const data = rawValue(f, v, key);
      let extra = [];
      if (f.type === 'StructProperty') extra = [name(f.struct), zeros(16)];
      else if (f.type === 'ArrayProperty') extra = [name(f.inner.type)];
      else if (f.type === 'EnumProperty') extra = [name(f.enum)];
      else if (f.type === 'ByteProperty') extra = [name('None')];
      else if (f.type === 'BoolProperty') extra = [Buffer.from([v ? 1 : 0])];
      const tagType = f.type === 'EnumProperty' && byteEnums13.has(f.enum) ? 'ByteProperty' : f.type;
      parts.push(name(key), name(tagType), int(data.length), int(0), ...extra, zeros(1), data);
    }
    parts.push(name('None'));
    return cat(parts);
  }
  return { name, props };
}

/** Asset imports of the template that only its montage properties use: the converted montage takes them over for its
 *  own references, so it never loads the template's sequences or sounds. */
function reusableImports(pkg, classes) {
  const used = new Set(pkg.pkg.exports.flatMap(e => [e.cls, e.sup, e.tmpl, e.outer]));
  return pkg.pkg.imports.map((imp, i) => ({ imp, index: -i - 1, outer: pkg.pkg.imports[-imp.outer - 1] }))
    .filter(({ imp, index, outer }) => classes.includes(imp.className) && !used.has(index) && imp.outer < 0 &&
      outer?.className === 'Package' && outer.name.startsWith('/Game/'));
}

/**
 * Converts `source` (an animation metadata entry) onto the native 13.40 montage `template`, written to `output`.
 * options.metadata / catalogRoots: the source packages that resolve the montage's imports.
 * options.imports: [{ source, path, name, className, classPackage }] for imports the catalog cannot resolve, or whose
 *   class differs in 13.40 (a 17.40 EmoteMusic becomes a SoundCue).
 * options.appendExports: [{ source, className, classPackage }] for source subobjects the template has no export for.
 * options.subobjects: { [template subobject]: source subobject } when their names differ (the same notify cooked as
 *   FortAnimNotifyState_EmoteSound_0 in one build and _1 in the other); unlisted subobjects pair by name.
 * options.reuseTemplateImports: classes (e.g. ['AnimSequence', 'SoundCue']) whose unused template imports are renamed
 *   to the montage's own references instead of being left behind.
 * options.classRenames: { [17.40 class]: 13.40 class } for referenced assets whose class changed between the builds.
 */
function encodeMontage(source, template, output, options = {}) {
  const mappings = options.mappings || read(), metadata = options.metadata || runtime.current().animationMetadata;
  if (!metadata) throw Error('Montage conversion requires the source animation metadata catalog');
  const pkg = Package13.read(template), own = pkg.pkg.exports[0].name;
  pkg.rename(own, source.name);
  const ownPath = pkg.names.find(n => n.startsWith('/Game/') && n.endsWith('/' + own)); if (ownPath) pkg.rename(ownPath, source.path);

  const spare = reusableImports(pkg, options.reuseTemplateImports || []);
  function assetImport({ path: packagePath, name, className, classPackage = '/Script/Engine' }) {
    const imports = [...pkg.pkg.imports, ...pkg.extraImports];
    const existing = imports.findIndex(imp => imp.name === name && imp.className === className && imports[-imp.outer - 1]?.name === packagePath);
    if (existing >= 0) return -existing - 1;
    const slot = spare.findIndex(s => s.imp.className === className && s.imp.classPackage === classPackage);
    if (slot < 0) return pkg.assetImport(packagePath, name, className, classPackage);
    const [{ imp, index, outer }] = spare.splice(slot, 1);
    pkg.rename(outer.name, packagePath); pkg.rename(imp.name, name);
    outer.name = packagePath; imp.name = name;
    return index;
  }

  const resolved = sourceImports(source, metadata, options.catalogRoots || [runtime.current().sourceDir]), refMap = new Map([[0, 0]]);
  const className = source => options.classRenames?.[source] ?? source;
  for (const [index, target] of Object.entries(resolved)) refMap.set(Number(index), assetImport({ path: target.path, name: target.path.split('/').pop(), className: className(target.className) }));
  for (const extra of options.imports || []) refMap.set(extra.source, assetImport(extra));
  for (const target of new Set(refMap.values())) if (target < 0) pkg.addDependency(0, 1, target);

  // Template subobjects keep their names; `subobjects` (template name → source name) says whose values each takes.
  const sourceNameOf = templateName => options.subobjects?.[templateName] ?? templateName;
  const templateNameOf = new Map(pkg.pkg.exports.slice(1).map(t => [sourceNameOf(t.name), t.name]));
  const exportMap = new Map();
  source.exports.forEach((e, i) => { const j = i === 0 ? 0 : pkg.pkg.exports.findIndex(t => t.name === templateNameOf.get(e.name)); if (j >= 0) exportMap.set(i + 1, j + 1); });
  const object = v => {
    if (v > 0) { const mapped = exportMap.get(v); if (mapped === undefined) throw Error('unmapped export ' + v + ' ' + source.exports[v - 1].name); return mapped; }
    if (!refMap.has(v)) throw Error('unmapped import ' + v);
    return refMap.get(v);
  };
  const { props } = taggedWriter(pkg, mappings, object);

  for (const extra of options.appendExports || []) {
    const sourceIndex = source.exports.findIndex(e => e.name === extra.source);
    if (sourceIndex < 0) throw Error('Missing source export ' + extra.source);
    const script = pkg.importIndex({ classPackage: '/Script/CoreUObject', className: 'Package', outer: 0, name: extra.classPackage });
    const cls = pkg.importIndex({ classPackage: '/Script/CoreUObject', className: 'Class', outer: script, name: extra.className });
    const tmpl = pkg.importIndex({ classPackage: extra.classPackage, className: extra.className, outer: script, name: 'Default__' + extra.className });
    const added = pkg.appendExport({ cls, tmpl, outer: 1, name: extra.source, flags: 8 }, cat([props(extra.className, source.exportProperties[extra.source]), zeros(4)]));
    exportMap.set(sourceIndex + 1, added); pkg.addDependency(0, 1, added);
  }

  for (let i = 0; i < pkg.pkg.exports.length; i++) {
    const target = pkg.pkg.exports[i], sourceName = i === 0 ? source.name : sourceNameOf(target.name);
    const values = source.exportProperties[sourceName];
    if (!values || values.error) throw Error('missing values ' + sourceName + ' ' + JSON.stringify(values));
    // The montage keeps the template's UObject/UAnimationAsset native tail (GUID flag, virtual bone GUID).
    const native = i === 0 ? pkg.exportData(i).subarray(-20) : zeros(4);
    pkg.replaceExport(i, cat([props(target.className, values), native]));
  }
  const result = pkg.write(output);
  console.log(source.name, 'names', result.names.length, 'uexp', result.ue.length, 'output', output);
  return { ...result, resolved, leftoverTemplateImports: spare.map(s => s.outer.name + '.' + s.imp.name) };
}
module.exports = { encodeMontage, sourceImports, taggedWriter };

'use strict';
// Runtime AssetRegistry version 6, used by Fortnite Mac 13.40. Preserve the
// complete original registry and append new asset records and dependencies.
const { nameEntry } = require('./lib/package13');
const MAGIC = Buffer.from('e79e7f713a49b0e93291b3880781381b', 'hex');
const int = v => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
function string(s) { if (!s) return int(0); const wide = /[^\x00-\x7f]/.test(s), bytes = Buffer.from(s + '\0', wide ? 'utf16le' : 'utf8'); return Buffer.concat([int(wide ? -(s.length + 1) : bytes.length), bytes]); }
class Reader {
  constructor(b, p = 0) { this.b = b; this.p = p; }
  take(n) { if (!Number.isSafeInteger(n) || n < 0 || this.p + n > this.b.length) throw Error('Truncated AssetRegistry'); const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
  int() { return this.take(4).readInt32LE(); }
  count(limit = 10000000) { const n = this.int(); if (n < 0 || n > limit) throw Error('Invalid AssetRegistry array count'); return n; }
  string() { const n = this.int(); if (Math.abs(n) > 10000000) throw Error('Invalid AssetRegistry string length'); if (!n) return ''; const wide = n < 0, b = this.take(Math.abs(n) * (wide ? 2 : 1)); return b.toString(wide ? 'utf16le' : 'utf8', 0, b.length - (wide ? 2 : 1)); }
  name(names) { const index = this.int(), number = this.int(); if (index < 0 || index >= names.length || number < 0) throw Error('Invalid AssetRegistry FName'); return names[index] + (number ? '_' + (number - 1) : ''); }
}
function readRegistry(buffer, select = () => false) {
  if (!Buffer.isBuffer(buffer) || !buffer.subarray(0, 16).equals(MAGIC) || buffer.readInt32LE(16) !== 6) throw Error('Expected AssetRegistry version 6');
  const namesOffset = Number(buffer.readBigInt64LE(20)); if (namesOffset < 36 || namesOffset + 4 > buffer.length) throw Error('Invalid AssetRegistry name-table offset');
  const nr = new Reader(buffer, namesOffset), nameCount = nr.count(), names = Array.from({ length: nameCount }, () => { const value = nr.string(); nr.take(4); return value; });
  if (nr.p !== buffer.length) throw Error('Unexpected AssetRegistry name-table tail');
  const r = new Reader(buffer, 28), assetCount = r.count(), assets = [];
  for (let i = 0; i < assetCount; i++) {
    const start = r.p, objectPath = r.name(names), packagePath = r.name(names), assetClass = r.name(names), packageName = r.name(names), assetName = r.name(names), tags = {};
    for (let n = r.count(100000); n--;) tags[r.name(names)] = r.string();
    const chunks = Array.from({ length: r.count(100000) }, () => r.int()), flags = r.int();
    const asset = { index: i, start, end: r.p, objectPath, packagePath, assetClass, packageName, assetName, tags, chunks, flags };
    if (select(asset)) assets.push(asset);
  }
  const dependsOffset = r.p, dependencyCount = r.count(), dependencies = [];
  for (let i = 0; i < dependencyCount; i++) {
    const start = r.p, bits = r.take(1)[0], identifier = {};
    if (bits & ~15) throw Error('Invalid AssetRegistry dependency identifier');
    for (const [bit, field] of ['packageName', 'primaryAssetType', 'objectName', 'valueName'].entries()) if (bits & (1 << bit)) identifier[field] = r.name(names);
    const counts = Array.from({ length: 6 }, () => r.count()), groups = counts.map(n => Array.from({ length: n }, () => r.int()));
    if (groups.flat().some(index => index < 0 || index >= dependencyCount)) throw Error('Invalid AssetRegistry dependency reference');
    dependencies.push({ index: i, start, end: r.p, identifier, groups });
  }
  const dependsEnd = r.p, packageCount = r.count();
  // Version6 package data = FName, int64 disk size, GUID, bool MD5valid, optional MD5.
  for (let i = 0; i < packageCount; i++) { r.name(names); r.take(8 + 16); if (r.int()) r.take(16); }
  if (r.p !== namesOffset) throw Error('AssetRegistry section boundaries disagree');
  return { buffer, names, nameCount, namesOffset, assetCount, assets, dependsOffset, dependencyCount, dependencies, dependsEnd, packageCount };
}
function objectParts(objectPath) {
  const dot = objectPath.lastIndexOf('.'); if (dot < 1 || !objectPath.startsWith('/')) throw Error('Expected full Unreal object path');
  const packageName = objectPath.slice(0, dot), assetName = objectPath.slice(dot + 1), slash = packageName.lastIndexOf('/');
  if (!assetName || slash < 1) throw Error('Invalid Unreal object path'); return { objectPath, packageName, assetName, packagePath: packageName.slice(0, slash) };
}
function encodeAsset(asset, name) { const tags = Object.entries(asset.tags || {}); return Buffer.concat([name(asset.objectPath), name(asset.packagePath), name(asset.assetClass), name(asset.packageName), name(asset.assetName), int(tags.length), ...tags.flatMap(([k, v]) => [name(k), string(v)]), int(asset.chunks?.length || 0), ...(asset.chunks || []).map(int), int(asset.flags ?? 0x40000)]); }
function encodeDependency(node, name) {
  const fields = ['packageName', 'primaryAssetType', 'objectName', 'valueName']; let bits = 0; const values = [];
  fields.forEach((field, i) => { if (node.identifier[field]) { bits |= 1 << i; values.push(name(node.identifier[field])); } });
  return Buffer.concat([Buffer.from([bits]), ...values, ...node.groups.map(g => int(g.length)), ...node.groups.flat().map(int)]);
}
/** additions = [{templateObjectPath,newObjectPath,tags,assetClass?,chunks?}]
 * dependencies = [{packageName,hard:[packagePath],soft:[packagePath]}]. */
function patchRegistry(buffer, { additions, dependencies = [] }) {
  if (!Array.isArray(additions) || !additions.length) throw Error('No registry additions requested');
  const wanted = new Set(additions.flatMap(a => [a.templateObjectPath, a.newObjectPath]));
  const original = readRegistry(buffer, a => wanted.has(a.objectPath));
  const newNames = [], nameIndices = new Map(original.names.map((s, i) => [s, i]));
  const name = s => { let index = nameIndices.get(s); if (index === undefined) { index = original.nameCount + newNames.length; nameIndices.set(s, index); newNames.push(s); } return Buffer.concat([int(index), int(0)]); };
  const added = [], seen = new Set(original.assets.map(a => a.objectPath));
  for (const spec of additions) {
    if (seen.has(spec.newObjectPath)) throw Error('Registry asset already exists: ' + spec.newObjectPath);
    const template = original.assets.find(a => a.objectPath === spec.templateObjectPath);
    if (!template) throw Error('Registry template missing: ' + spec.templateObjectPath);
    const asset = { ...template, ...objectParts(spec.newObjectPath), assetClass: spec.assetClass || template.assetClass, tags: { ...template.tags, ...spec.tags }, chunks: spec.chunks || [], flags: spec.flags ?? template.flags };
    if (asset.tags.PrimaryAssetType) asset.tags.PrimaryAssetName = asset.assetName;
    added.push(asset); seen.add(asset.objectPath);
  }
  const assetBytes = Buffer.concat(added.map(a => encodeAsset(a, name)));
  const nodes = [], nodeIndices = new Map(original.dependencies.filter(n => n.identifier.packageName).map(n => [n.identifier.packageName, n.index]));
  const packageNode = packageName => { let index = nodeIndices.get(packageName); if (index === undefined) { index = original.dependencyCount + nodes.length; nodeIndices.set(packageName, index); nodes.push({ index, identifier: { packageName }, groups: [[], [], [], [], [], []] }); } return index; };
  for (const dep of dependencies) { packageNode(dep.packageName); for (const p of [...(dep.hard || []), ...(dep.soft || [])]) packageNode(p); }
  for (const dep of dependencies) {
    const index = packageNode(dep.packageName), node = nodes.find(n => n.index === index);
    if (!node) throw Error('Refusing to mutate existing dependency graph node: ' + dep.packageName);
    node.groups[0] = [...new Set((dep.hard || []).map(packageNode))]; node.groups[1] = [...new Set((dep.soft || []).map(packageNode))];
    for (const ref of node.groups[0].concat(node.groups[1])) { const target = nodes.find(n => n.index === ref); if (target && !target.groups[5].includes(index)) target.groups[5].push(index); }
  }
  for (const asset of added.filter(a => a.tags.PrimaryAssetType)) {
    const packageIndex = packageNode(asset.packageName), index = original.dependencyCount + nodes.length;
    nodes.push({ index, identifier: { primaryAssetType: asset.tags.PrimaryAssetType, objectName: asset.assetName }, groups: [[], [], [], [], [packageIndex], []] });
    nodes.find(n => n.index === packageIndex)?.groups[5].push(index);
  }
  const dependencyBytes = Buffer.concat(nodes.map(n => encodeDependency(n, name)));
  const header = Buffer.from(buffer.subarray(0, 28)); header.writeBigInt64LE(BigInt(original.namesOffset + assetBytes.length + dependencyBytes.length), 20);
  const output = Buffer.concat([header, int(original.assetCount + added.length), buffer.subarray(32, original.dependsOffset), assetBytes, int(original.dependencyCount + nodes.length), buffer.subarray(original.dependsOffset + 4, original.dependsEnd), dependencyBytes, buffer.subarray(original.dependsEnd, original.namesOffset), int(original.nameCount + newNames.length), buffer.subarray(original.namesOffset + 4), ...newNames.map(n => nameEntry(n, /[^\x00-\xff]/.test(n)))]);
  const reread = readRegistry(output, a => added.some(n => n.objectPath === a.objectPath));
  if (reread.assetCount !== original.assetCount + added.length || reread.assets.length !== added.length) throw Error('Registry patch readback failed');
  return { buffer: output, report: { version: 6, beforeAssets: original.assetCount, afterAssets: reread.assetCount, originalAssetsPreserved: true, added: reread.assets.map(({ objectPath, assetClass, tags }) => ({ objectPath, assetClass, tags })), addedDependencyNodes: nodes.length, addedNames: newNames.length, bytes: output.length } };
}
/** Small deterministic registry fixture builder, also useful for format tests. */
function createRegistry(assets) {
  const names = [], indices = new Map(), name = s => { if (!indices.has(s)) { indices.set(s, names.length); names.push(s); } return Buffer.concat([int(indices.get(s)), int(0)]); };
  const records = Buffer.concat(assets.map(a => encodeAsset({ ...objectParts(a.objectPath), ...a }, name))), header = Buffer.alloc(28); MAGIC.copy(header); header.writeInt32LE(6, 16); header.writeBigInt64LE(BigInt(32 + records.length + 8), 20);
  return Buffer.concat([header, int(assets.length), records, int(0), int(0), int(names.length), ...names.map(n => nameEntry(n, /[^\x00-\xff]/.test(n)))]);
}

/** Read soft references from the cooked target WID, rather than copying the
 * source build's unsupported AnimBP or a native template's old bundles. */
function readWeaponBundleProperties(uasset, uexp) {
  const { load } = require('./lib/tagged'), { R } = require('./lib/legacy');
  const p = load(uasset, uexp), e = p.exports.find(e => /^FortWeapon.*ItemDefinition$/.test(e.className));
  if (!e) throw Error('Expected a cooked weapon item definition');
  const fields = {};
  const soft = r => { const index = r.i32(), number = r.i32(); if (index < 0 || index >= p.names.length) throw Error('Invalid weapon soft reference'); const assetPathName = p.names[index] + (number ? '_' + (number - 1) : ''); return { assetPathName, subPathString: r.str() }; };
  for (const t of e.props) {
    const r = new R(p.body, t.valueAt);
    if (['SoftObjectProperty', 'SoftClassProperty'].includes(t.type)) fields[t.name] = soft(r);
    else if (t.type === 'ArrayProperty' && ['SoftObjectProperty', 'SoftClassProperty'].includes(t.inner)) {
      const count = r.i32(); if (count < 0 || count > 100000) throw Error('Invalid weapon soft-reference array');
      fields[t.name] = Array.from({ length: count }, () => soft(r));
    } else if (t.type === 'MapProperty' && ['SoftObjectProperty', 'SoftClassProperty'].includes(t.valueType)) {
      if (!['ByteProperty', 'EnumProperty', 'NameProperty'].includes(t.inner)) throw Error('Unsupported weapon bundle map key ' + t.inner);
      const removed = r.i32(); if (removed < 0 || removed > 100000) throw Error('Invalid weapon map removals'); r.skip(removed * 8);
      const count = r.i32(); if (count < 0 || count > 100000) throw Error('Invalid weapon soft-reference map');
      fields[t.name] = Array.from({ length: count }, () => { r.skip(8); return soft(r); });
    } else continue;
    if (r.p !== t.valueAt + t.size) throw Error('Weapon bundle property size mismatch: ' + t.name);
  }
  return fields;
}
function weaponAssetBundles(properties) {
  const paths = value => {
    if (typeof value === 'string') return value.startsWith('/Game/') || value.startsWith('/Engine/') ? [value] : [];
    if (Array.isArray(value)) return value.flatMap(paths);
    if (value?.assetPathName) return paths(value.assetPathName);
    if (value && typeof value === 'object') return Object.values(value).flatMap(paths);
    return [];
  };
  const unique = values => [...new Set(values)];
  const get = name => paths(properties[name]);
  const cosmetic = Object.entries(properties).filter(([name]) => /^(?:WeaponMesh(?:Offhand)?Override|WeaponMaterialOverrides$|AnimClass|IdleEffect|SwingEffect|AnimTrails|Offhand(?:GenericImpact|Impact|PrimaryFire)|GenericImpactSound|Impact(?:Physical|Niagara)|ReloadSoundsMap|PrimaryFireSoundMap)/.test(name)).flatMap(([, value]) => paths(value));
  const actor = get('WeaponActorClass'), ability = get('PrimaryFireAbility');
  if (!actor.length || !ability.length || !get('WeaponMeshOverride').length) throw Error('Weapon bundles require the main mesh, actor and ability');
  return {
    EquippedCosmetic: unique(cosmetic),
    Equipped: unique([...actor, ...get('BaseAlteration'), ...get('BaseCosmeticAlteration'), ...ability]),
    ClientAthenaPreload: unique([...actor, ...ability]),
    ServerAthenaPreload: unique(actor),
    ItemsInInventoryInZone: unique(ability),
    DroppedItem: unique([...get('PickupSkeletalMesh'), ...get('DropSound')]),
    ServerAthena: unique(actor),
  };
}
function serializeAssetBundles(bundles) {
  const entries = Object.entries(bundles).map(([name, assets]) => {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || !Array.isArray(assets) || assets.some(p => !/^\/(?:Game|Engine)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9_-]+$/.test(p))) throw Error('Invalid asset bundle name/path');
    return `(BundleName="${name}",BundleAssets=(${[...new Set(assets)].join(',')}))`;
  });
  return `(Bundles=(${entries.join(',')}))`;
}
function readAssetBundles(value) {
  if (!/^\(Bundles=\(/.test(value) || !/\)\)$/.test(value)) throw Error('Invalid AssetBundleData');
  const result = {}, body = value.slice(10, -2), re = /\(BundleName="([A-Za-z][A-Za-z0-9_]*)",BundleAssets=\(([^()]*)\)\)/g;
  let at = 0, match;
  while ((match = re.exec(body))) { if (body.slice(at, match.index) !== (at ? ',' : '')) throw Error('Invalid AssetBundleData separator'); if (result[match[1]]) throw Error('Duplicate asset bundle'); result[match[1]] = match[2] ? match[2].split(',') : []; at = re.lastIndex; }
  if (at !== body.length || !Object.keys(result).length) throw Error('Invalid AssetBundleData entries');
  return result;
}
module.exports = { readRegistry, patchRegistry, createRegistry, objectParts, readWeaponBundleProperties, weaponAssetBundles, serializeAssetBundles, readAssetBundles };

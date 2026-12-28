'use strict';
// Regenerates Server/Multiplayer/lategame-catalog.json from the 13.40 paks: which items exist in this build and which the season's
// loot tables can actually drop. Developer tool, never shipped: run it after changing the candidate list.
//   node Tools/Lobby/lategame-catalog.js [paks folder]
const fs = require('node:fs');
const path = require('node:path');
const { Pak } = require('./pak');
const { saved, project } = require('./paths');

const PAKS = process.argv[2] || '/Volumes/ExampleDrive/13.40-CL-14190742-Mac/FortniteGame/Content/Paks';
const OUTPUT = path.join(project, 'Server/Multiplayer/lategame-catalog.json');
const PACKAGES = 'Items/Datatables/AthenaLootPackages_Client', TIERS = 'Items/Datatables/AthenaLootTierData_Client';
// The groups a player meets in a normal match; event and creative tables are left out.
const GROUPS = /^Loot_(AthenaFloorLoot|AthenaTreasure|ApolloTreasure|ApolloAmmoBox|AthenaIceBox|AthenaLlama|AthenaSupplyDrop|AthenaSharkLoot|AthenaAmmoLarge)/;
const CANDIDATE = /^(WID_(Shotgun|Assault|Sniper|Pistol|Launcher|Athena_SMG)|Athena_(Bandage|Medkit|ShieldSmall|Shields|SuperMedkit|ChillBronco|Grenade|ShockGrenade)|WID_Athena_(AppleSun|Flopper)|AthenaAmmoData|AmmoData)/;
const RARITY = { C: 'common', UC: 'uncommon', R: 'rare', VR: 'epic', SR: 'legendary', UR: 'mythic' };

const category = id => /Shotgun/.test(id) ? 'shotgun' : /Assault/.test(id) ? 'assault' : /Sniper/.test(id) ? 'sniper' :
  /SMG|PDW|AutoHeavy/.test(id) ? 'smg' : /Pistol/.test(id) ? 'pistol' : /Launcher/.test(id) ? 'explosive' :
  /Ammo/.test(id) ? 'ammo' : /AppleSun|ShockGrenade/.test(id) ? 'utility' : /Grenade/.test(id) ? 'explosive' : 'heal';
const rarity = id => {
  // The consumable has no rarity suffix; its cooked definition specifies EFortRarity::Epic.
  if (id === 'Athena_ShockGrenade') return 'epic';
  const match = /_(C|UC|R|VR|SR|UR)(_|$)/.exec(id);
  return match ? RARITY[match[1]] : null;
};

function reader(buffer) {
  let at = 0;
  return { get at() { return at; }, set at(value) { at = value; }, skip(size) { at += size; },
    i32() { const value = buffer.readInt32LE(at); at += 4; return value; }, f32() { const value = buffer.readFloatLE(at); at += 4; return value; },
    u8() { return buffer[at++]; },
    string() {
      const length = buffer.readInt32LE(at); at += 4;
      if (!length) return '';
      if (length > 0) { const text = buffer.toString('latin1', at, at + length - 1); at += length; return text; }
      const text = buffer.toString('utf16le', at, at + (-length - 1) * 2); at += -length * 2; return text;
    } };
}
function nameMap(asset) {
  const read = reader(asset);
  read.skip(4); read.i32(); read.i32(); read.i32(); read.i32();
  read.skip(read.i32() * 20); read.i32(); read.string(); read.i32();
  const count = read.i32(); read.at = read.i32();
  return Array.from({ length: count }, () => { const name = read.string(); read.skip(4); return name; });
}
/** A cooked DataTable: tagged properties, then a row count and its rows. Only the property types the loot tables use are decoded. */
function dataTable(asset, exports) {
  const names = nameMap(asset), read = reader(exports);
  const name = () => { const index = read.i32(), number = read.i32(); return number ? `${names[index]}_${number - 1}` : names[index]; };
  const properties = () => {
    const row = {};
    for (;;) {
      const key = name();
      if (key === 'None') return row;
      const type = name(), size = read.i32();
      read.skip(4);
      let flag;
      if (type === 'StructProperty') { name(); read.skip(16); }
      else if (type === 'BoolProperty') flag = read.u8();
      else if (['ByteProperty', 'EnumProperty', 'ArrayProperty', 'SetProperty'].includes(type)) name();
      else if (type === 'MapProperty') { name(); name(); }
      if (read.u8()) read.skip(16);
      const start = read.at;
      if (type === 'FloatProperty') row[key] = read.f32();
      else if (type === 'IntProperty') row[key] = read.i32();
      else if (type === 'NameProperty') row[key] = name();
      else if (type === 'StrProperty') row[key] = read.string();
      else if (type === 'BoolProperty') row[key] = Boolean(flag);
      else if (type === 'SoftObjectProperty') { row[key] = name(); read.string(); }
      read.at = start + size;
    }
  };
  properties();
  read.skip(4);
  return Array.from({ length: read.i32() }, () => { const row = name(); return { row, ...properties() }; });
}

/** Items a player can receive, walking the packages from the tier groups through every positive weight. */
function reachable(packages, tiers) {
  const byId = new Map();
  for (const row of packages) { if (!byId.has(row.LootPackageID)) byId.set(row.LootPackageID, []); byId.get(row.LootPackageID).push(row); }
  const found = new Set(), seen = new Set();
  const walk = id => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const row of byId.get(id) ?? []) {
      if (!(row.Weight > 0)) continue;
      if (row.LootPackageCall) walk(row.LootPackageCall);
      if (row.ItemDefinition && row.ItemDefinition !== 'None') found.add(row.ItemDefinition.split('.').pop());
    }
  };
  for (const tier of tiers) if (tier.Weight > 0 && GROUPS.test(tier.TierGroup) && tier.LootPackage) walk(tier.LootPackage);
  return found;
}

function main() {
  const keys = JSON.parse(fs.readFileSync(path.join(saved, 'keys.json')));
  const paks = fs.readdirSync(PAKS).filter(name => name.endsWith('.pak') && !name.startsWith('._')).map(name => new Pak(path.join(PAKS, name), keys));
  const files = new Map();
  for (const pak of paks) for (const file of pak.files.keys())
    // Game feature plugins hold their own tables under the same relative names.
    if (file.startsWith('FortniteGame/Content/')) files.set(file.slice('FortniteGame/Content/'.length), [pak, file]);
  const extract = short => { const [pak, file] = files.get(short); return pak.extract(file); };
  const table = base => dataTable(extract(`${base}.uasset`), extract(`${base}.uexp`));
  const pool = reachable(table(PACKAGES), table(TIERS));
  const items = {};
  for (const short of [...files.keys()].sort()) {
    if (!short.endsWith('.uasset') || !/^Athena\/Items\/(Weapons|Consumables|Ammo)\//.test(short) || /\/Seasonal\/|\/Prototype\/|\/Boss\//.test(short)) continue;
    const id = path.basename(short, '.uasset');
    if (!CANDIDATE.test(id) || (short.includes('/LTM/') && !pool.has(id))) continue;
    const object = `/Game/${short.slice(0, -'.uasset'.length)}.${id}`;
    items[id] = { path: object, category: category(id), rarity: rarity(id), pool: pool.has(id) };
  }
  for (const pak of paks) pak.close();
  fs.writeFileSync(OUTPUT, `${JSON.stringify({ build: '13.40-CL-14190742', items }, null, 1)}\n`);
  const counts = Object.values(items).reduce((sum, item) => sum + item.pool, 0);
  console.log(`${Object.keys(items).length} objets, ${counts} dans le loot pool : ${OUTPUT}`);
}

if (require.main === module) main();
module.exports = { dataTable, reachable };

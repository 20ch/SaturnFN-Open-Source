'use strict';
// Regenerates Season13/quest-rules.json from the 13.40 paks: the daily quests the lobby hands out and, for those and the Season 13
// challenges, how the match host can count each objective (FortQuests.h). Developer tool, never shipped:
//   node Tools/Lobby/quest-rules.js [paks folder]
// An objective gets a rule only when the host sees everything its stat asks for (who, which weapon, how far, which container).
// A quest is listed only when every one of its objectives has a rule: the others could never be completed.
const fs = require('node:fs');
const path = require('node:path');
const { Pak } = require('./pak');
const { readProperties } = require('./uasset');
const { saved } = require('./paths');

const PAKS = process.argv[2] || '/Volumes/ExampleDrive/13.40-CL-14190742-Mac/FortniteGame/Content/Paks';
const OUTPUT = path.join(__dirname, 'Season13/quest-rules.json');
const DAILY_FOLDER = 'FortniteGame/Content/Athena/Items/Quests/RepeatableQuests/';
const SEASON_XP = 'accountresource:athenaseasonalxp';

// Any match context the host is in; a POI, a vehicle or another mode is not.
const CONTEXTS = new Set(['athena.playlist', 'athena.gameon']);
const WEAPONS = [[/^(item\.)?weapon\.ranged\.shotgun$/, 'shotgun'], [/^(item\.)?weapon\.ranged\.assault$/, 'assault'],
  [/^(item\.)?weapon\.ranged\.sniper$/, 'sniper'], [/^(item\.)?weapon\.ranged\.pistol$/, 'pistol'], [/^(item\.)?weapon\.ranged\.smg$/, 'smg'],
  [/^weapon\.melee\.impact\.pickaxe$/, 'pickaxe']];
const RARITIES = { 'rarity.common': 'common', 'rarity.uncommon': 'uncommon', 'rarity.rare': 'rare', 'rarity.veryrare': 'epic', 'rarity.superrare': 'legendary' };
const RESOURCES = { 'building.resource.wood': 'wood', 'building.resource.stone': 'stone', 'building.resource.metal': 'metal' };
const EXPLOSIVE = /^(Source\.Tags HasTag (Weapon\.Ranged\.Heavy\.(rocket_launcher|grenade_launcher|grenade|C4)|Weapon\.Ranged\.Crossbow\.Explosive|Gameplay\.Damage\.Physical\.Explosive)( \|\| |$))+$/;

/** How the host counts one objective, or null. */
function ruleOf(objective) {
  const stats = objective.InlineObjectiveStats;
  if (!Array.isArray(stats) || stats.length !== 1 || (objective.ObjectiveStatHandle?.RowName ?? 'None') !== 'None' ||
      (objective.AlternativeStatHandles ?? []).length) return null;
  const stat = stats[0], type = String(stat.Type).split('::')[1];
  const tags = { Context: [], Source: [], Target: [] };
  for (const condition of stat.TagConditions ?? []) {
    const kind = String(condition.Type).split('::')[1], tag = String(condition.Tag?.TagName ?? '').toLowerCase();
    if (!condition.Require || !tags[kind] || !tag) return null;
    tags[kind].push(tag);
  }
  if (tags.Context.some(tag => !CONTEXTS.has(tag)) || (stat.TemplateIds ?? []).length) return null;
  const condition = String(stat.Condition ?? '').trim();
  const source = tags.Source.filter(tag => tag !== 'homebase.class');
  if (type === 'Kill') {
    if (tags.Target.length !== 1 || tags.Target[0] !== 'homebase.class') return null;
    const rule = { stat: 'kill' };
    for (const tag of source) {
      const weapon = WEAPONS.find(([pattern]) => pattern.test(tag));
      if (weapon && !rule.weapon) rule.weapon = weapon[1];
      else if (RARITIES[tag] && !rule.rarity) rule.rarity = RARITIES[tag];
      else return null;
    }
    const distance = /^Athena\.KillDistance\s*(<=|>=)\s*(\d+)$/.exec(condition);
    if (distance) rule[distance[1] === '<=' ? 'maxDistance' : 'minDistance'] = Number(distance[2]);
    else if (EXPLOSIVE.test(condition) && !rule.weapon) rule.weapon = 'explosive';
    else if (condition) return null;
    return rule;
  }
  if (condition) return null;
  if (type === 'Land' && objective.BackendName === 'quest_s13_feat_land_firsttime_obj0' &&
      !source.length && !tags.Target.length) return { stat: 'land' };
  if (type === 'Interact' && !source.length && tags.Target.length === 1) {
    if (tags.Target[0] === 'building.type.container.treasurechest') return { stat: 'chest' };
    if (tags.Target[0] === 'building.type.container.ammobox') return { stat: 'ammobox' };
    return null;
  }
  if (type === 'Collect' && !source.length && tags.Target.length === 1 && RESOURCES[tags.Target[0]])
    return { stat: 'harvest', resource: RESOURCES[tags.Target[0]] };
  if (type === 'ComplexCustom' && !tags.Target.length && source.length === 1 && source[0] === 'athena.quests.survivestormcircles')
    return { stat: 'storm' };
  return null;
}

function main() {
  const keys = JSON.parse(fs.readFileSync(path.join(saved, 'keys.json')));
  const files = new Map(), byName = new Map();
  for (const name of fs.readdirSync(PAKS).filter(name => /^pakchunk(0|10|11)[-_]/.test(name) && name.endsWith('.pak'))) {
    let pak;
    try { pak = new Pak(path.join(PAKS, name), keys); } catch { continue; }
    for (const file of pak.files.keys()) if (file.includes('/Quests/')) {
      files.set(file, pak);
      if (file.endsWith('.uasset')) byName.set(path.basename(file, '.uasset').toLowerCase(), file);
    }
  }
  const read = (file, options) => { const pak = files.get(file); return readProperties(pak.extract(file), pak.extract(file.replace(/\.uasset$/, '.uexp')), options); };
  const objectPath = file => { const asset = file.replace(/^FortniteGame\/Content\//, '/Game/').replace(/\.uasset$/, ''); return `${asset}.${path.basename(asset)}`; };
  const tables = new Map();
  const tableXp = name => {
    if (!tables.has(name)) {
      const file = byName.get(String(name).toLowerCase());
      const rows = file ? Object.values(read(file, { table: true }).rows) : [];
      tables.set(name, rows.filter(row => String(row.TemplateId).toLowerCase() === SEASON_XP).reduce((sum, row) => sum + (row.Quantity || 0), 0));
    }
    return tables.get(name);
  };
  const describe = (file, xp) => {
    const quest = read(file), objectives = {};
    for (const objective of quest.Objectives ?? []) {
      const rule = ruleOf(objective);
      if (!rule || !Number.isInteger(objective.Count) || objective.Count < 1) return null;
      objectives[String(objective.BackendName).toLowerCase()] = { count: objective.Count, rule };
    }
    if (!Object.keys(objectives).length) return null;
    return { path: objectPath(file), xp: xp ?? (quest.RewardsTable ? tableXp(quest.RewardsTable) : 0), objectives };
  };

  const quests = {};
  let dailies = 0, season = 0;
  for (const [name, file] of [...byName].sort()) {
    if (!file.startsWith(DAILY_FOLDER) || file.slice(DAILY_FOLDER.length).includes('/')) continue;
    const quest = describe(file);
    if (!quest) continue;
    quests[`quest:${name}`] = { templateId: `Quest:${path.basename(file, '.uasset')}`, daily: true, ...quest };
    dailies++;
  }
  const seasonQuests = JSON.parse(fs.readFileSync(path.join(__dirname, 'Season13/quests.json'), 'utf8')).Quests;
  for (const quest of Object.values(seasonQuests)) {
    const name = quest.templateId.split(':')[1].toLowerCase(), file = byName.get(name);
    const xp = (quest.rewards ?? []).filter(reward => reward.templateId.toLowerCase() === SEASON_XP).reduce((sum, reward) => sum + reward.quantity, 0);
    const described = file && describe(file, xp);
    if (!described) continue;
    quests[`quest:${name}`] = { templateId: quest.templateId, daily: false, ...described };
    season++;
  }
  fs.writeFileSync(OUTPUT, JSON.stringify({ season: 13, quests }, null, 1) + '\n');
  console.log(`${dailies} daily and ${season} season quests the host can count → ${path.relative(process.cwd(), OUTPUT)}`);
}

if (require.main === module) main();
module.exports = { ruleOf };

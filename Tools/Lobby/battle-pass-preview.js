'use strict';
const { Package13 } = require('../Cosmetics/Port/lib/package13');
const { load, readProps } = require('../Cosmetics/Port/lib/tagged');
const { R } = require('../Cosmetics/Port/lib/legacy');
const { Properties, arrayStructRows, int, soft, fname } = require('../Cosmetics/Port/properties');
const { readProperties } = require('./uasset');

const SCHEDULES = { free: 'BookXpScheduleFree', paid: 'BookXpSchedulePaid' };
const CURRENCY = '/Game/Items/Currency/MtxGiveaway.MtxGiveaway';
// battlepass.json owns every visible reward. The native banners, outfit styles and umbrella parts belong to the original pass.
const isManaged = reward => reward.RewardType === 'EAthenaRewardItemType::Normal';
const itemAndQuantity = ({ ItemDefinition, Quantity }) => [ItemDefinition, Quantity];
const sameRewards = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function rawTag(source, tag) {
  return source.body.subarray(tag.start, tag.valueAt + tag.size);
}

function replaceArray(source, tag, rows) {
  // Keep the cooked array and inner struct tags. The inner size covers the row data only.
  const header = Buffer.from(source.body.subarray(tag.start, tag.valueAt + 53));
  const values = Buffer.concat(rows);
  header.writeInt32LE(53 + values.length, 16);
  header.writeInt32LE(rows.length, tag.valueAt - tag.start);
  header.writeInt32LE(values.length, tag.valueAt - tag.start + 20);
  return Buffer.concat([header, values]);
}

function replaceReward(source, pkg, fields, [item, quantity]) {
  const values = { ItemDefinition: soft(pkg, item), Quantity: int(quantity) };
  const properties = fields.map(field => {
    const value = Object.hasOwn(values, field.name) && values[field.name];
    if (!value) return rawTag(source, field);
    if (value.length !== field.size) throw new Error(`Unexpected Battle Pass field size: ${field.name}`);
    return Buffer.concat([source.body.subarray(field.start, field.valueAt), value]);
  });
  return Buffer.concat([...properties, fname(pkg, 'None')]);
}

function patchBattlePass(ua, ue, pass, assets) {
  const before = readProperties(ua, ue), source = load(ua, ue), pkg = new Package13(ua, ue), props = new Properties(pkg);
  const struct = tags => Buffer.concat([...tags, fname(pkg, 'None')]);
  const expected = {};
  let changed = false;
  for (const [row, name] of Object.entries(SCHEDULES)) {
    const schedule = source.exports[0].props.find(tag => tag.name === name);
    const fields = readProps(new R(source.body, schedule.valueAt), source.names, source.ref).props;
    const levelsTag = fields.find(tag => tag.name === 'Levels');
    const levels = arrayStructRows(source, levelsTag);
    const native = before[name].Levels;
    if (levels.length !== pass.maxLevel + 1 || levels.length !== native.length) throw new Error(`Unexpected Battle Pass schedule: ${name}`);
    const rewardsTags = levels.map(level => level.find(tag => tag.name === 'Rewards'));
    const originalRewards = rewardsTags.map((tag, tier) => arrayStructRows(source, tag)
      .map((fields, index) => ({ fields, reward: native[tier].Rewards[index] })));
    const sample = originalRewards.flat().find(({ reward }) =>
      isManaged(reward) && reward.ItemDefinition !== CURRENCY && !reward.IsChaseReward)?.fields;
    const desired = expected[name] = native.map((level, tier) => {
      if (tier === 0) return level.Rewards.filter(isManaged).map(itemAndQuantity);
      const config = pass.tiers[tier]?.[row];
      const items = (config?.cosmetics ?? []).map(id => {
        const item = assets.get(id.toLowerCase());
        if (!item) throw new Error(`Battle Pass cosmetic absent from build: ${id} (${row}, tier ${tier})`);
        return [item, 1];
      });
      if (config?.vbucks) items.push([CURRENCY, config.vbucks]);
      return items;
    });
    const rows = levels.map((level, tier) => {
      const original = originalRewards[tier], tag = rewardsTags[tier];
      const managed = original.filter(({ reward }) => isManaged(reward));
      if (sameRewards(desired[tier], managed.map(({ reward }) => itemAndQuantity(reward))))
        return struct(level.map(field => rawTag(source, field)));
      changed = true;
      const rewritten = desired[tier].map(([item, quantity], index) => {
        const match = managed.find(({ reward }) => reward.ItemDefinition === item);
        const fields = match?.fields ?? managed[index]?.fields ?? sample;
        if (!fields) throw new Error(`No reference reward in Battle Pass schedule: ${name}`);
        return replaceReward(source, pkg, fields, [item, quantity]);
      });
      // Hidden quest and token rewards use these same native schedules.
      for (const { fields, reward } of original)
        if (!isManaged(reward)) rewritten.push(struct(fields.map(field => rawTag(source, field))));
      return struct(level.map(field => field === tag ? replaceArray(source, tag, rewritten) : rawTag(source, field)));
    });
    const value = struct(fields.map(tag => tag === levelsTag ? replaceArray(source, tag, rows) : rawTag(source, tag)));
    props.set(name, 'StructProperty', value, schedule.struct);
  }
  if (!changed) return null;
  props.finish();
  const result = pkg.build(), after = readProperties(result.ua, result.ue);
  for (const name of Object.values(SCHEDULES)) {
    const schedule = after[name]?.Levels;
    const managed = schedule?.map(level => level.Rewards.filter(isManaged).map(itemAndQuantity));
    const extras = levels => levels.map(level => level.Rewards.filter(reward => !isManaged(reward)));
    if (!sameRewards(managed, expected[name]) || !sameRewards(extras(schedule), extras(before[name].Levels)))
      throw new Error(`Battle Pass preview readback failed: ${name}`);
  }
  return result;
}

module.exports = { patchBattlePass };

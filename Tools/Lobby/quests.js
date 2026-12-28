'use strict';
// Daily quests and in-match quest progress on the athena profile. Season13/quest-rules.json (Tools/Lobby/quest-rules.js) lists the
// quests the match host can count and how; the host reports, per objective, what its player did in the match
// (FFortQuests, Source/FortniteGame/Public/Gameplay/FortQuests.h), and only quests of that list ever progress here.
const crypto = require('node:crypto');

/** Season 13's repeatable Quick Challenges: five slots, boosted once per slot and UTC day. */
const MAX_DAILY_QUESTS = 5, DAILY_REROLLS = 1;
/** What the host gets to count in one match: the dailies first, then the season quests closest to completion. */
const MAX_TRACKED_QUESTS = 64;
const RULE_KEYS = ['weapon', 'rarity', 'minDistance', 'maxDistance', 'resource'];

const utcDay = time => String(time).slice(0, 10);
const ruleOf = (rules, item) => rules.quests[String(item?.templateId).toLowerCase()];
const isDaily = (rules, item) => ruleOf(rules, item)?.daily === true;
const completion = (item, name) => { const value = item.attributes[`completion_${name}`]; return Number.isInteger(value) && value > 0 ? value : 0; };
const finished = (rule, item) => Object.entries(rule.objectives).every(([name, objective]) => completion(item, name) >= objective.count);

function dailyItem(quest, time, scalar = 1) {
  return { templateId: quest.templateId, quantity: 1, attributes: { creation_time: time, level: -1, item_seen: false, playlists: [],
    sent_new_notification: false, challenge_bundle_id: '', xp_reward_scalar: scalar, challenge_linked_quest_given: '', quest_pool: '',
    quest_state: 'Active', bucket: '', last_state_change_time: time, challenge_linked_quest_parent: '', max_level_bonus: 0, xp: 0,
    quest_rarity: 'uncommon', favorite: false,
    ...Object.fromEntries(Object.keys(quest.objectives).map(name => [`completion_${name}`, 0])) } };
}

/** A daily the profile does not hold yet, or null when every one is taken. */
function drawDaily(rules, items, random) {
  const held = new Set(Object.values(items).filter(item => isDaily(rules, item)).map(item => item.templateId.toLowerCase()));
  const candidates = Object.values(rules.quests).filter(quest => quest.daily && !held.has(quest.templateId.toLowerCase()));
  return candidates.length ? candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))] : null;
}

/** Replace the old S12 dailies with native S13 quests. Completed quick challenges free a slot at login;
 *  replacements award 1/10 XP until the next day's five boosted slots. Existing active progress survives. */
function grantDailyQuests(athena, rules, { time = new Date().toISOString(), random = Math.random } = {}) {
  const attributes = athena.stats.attributes, items = athena.items;
  const manager = attributes.quest_manager && typeof attributes.quest_manager === 'object' ? attributes.quest_manager : {};
  attributes.quest_manager = manager;
  const today = utcDay(time);
  let changed = false;
  for (const [id, item] of Object.entries(items)) {
    if (!/^quest:quest_s\d+_(daily|repeatable)_/i.test(item.templateId)) continue;
    const rule = ruleOf(rules, item);
    if (!rule?.daily || item.attributes.quest_state === 'Claimed') {
      delete items[id]; changed = true;
    }
  }
  // A new profile's quest manager already carries today's date (profiles.js): a profile without any daily gets its first ones now.
  const newDay = utcDay(manager.dailyLoginInterval) !== today || manager.quickChallengesVersion !== 13;
  if (newDay) {
    manager.dailyLoginInterval = time; manager.dailyQuestRerolls = DAILY_REROLLS; manager.quickChallengesVersion = 13;
    manager.quickChallengeBoostsGranted = 0;
    for (const item of Object.values(items).filter(item => isDaily(rules, item))) {
      item.attributes.xp_reward_scalar = 1; manager.quickChallengeBoostsGranted++;
    }
    changed = true;
  }
  const active = Object.values(items).filter(item => isDaily(rules, item)).length;
  for (let held = active; held < MAX_DAILY_QUESTS; held++) {
    const quest = drawDaily(rules, items, random);
    if (!quest) break;
    const boosted = manager.quickChallengeBoostsGranted < MAX_DAILY_QUESTS;
    items[crypto.randomUUID()] = dailyItem(quest, time, boosted ? 1 : 0.1);
    if (boosted) manager.quickChallengeBoostsGranted++;
    changed = true;
  }
  if (changed && !items[attributes.pinned_quest]) attributes.pinned_quest = '';
  return changed;
}

/** FortRerollDailyQuest: replaces an active daily with another one, once a day. */
function rerollDailyQuest(athena, rules, questId, { time = new Date().toISOString(), random = Math.random } = {}) {
  const manager = athena.stats.attributes.quest_manager, item = athena.items[questId];
  if (!manager || !(manager.dailyQuestRerolls > 0)) throw new Error('Plus de changement de défi du jour aujourd’hui.');
  if (!isDaily(rules, item) || item.attributes.quest_state === 'Claimed') throw new Error('Défi du jour introuvable.');
  const quest = drawDaily(rules, athena.items, random);
  if (!quest) throw new Error('Aucun autre défi du jour disponible.');
  delete athena.items[questId];
  athena.items[crypto.randomUUID()] = dailyItem(quest, time, item.attributes.xp_reward_scalar);
  manager.dailyQuestRerolls--;
}

/** The active quests the host counts in the next match, with each objective's progress, target and rule. */
function trackedQuests(athena, rules) {
  const quests = [];
  for (const [id, item] of Object.entries(athena.items)) {
    const rule = ruleOf(rules, item);
    if (!rule || item.attributes.quest_state !== 'Active' || finished(rule, item)) continue;
    // Native feats are tracked separately for every reserved player, outside the host's 64 slots.
    if (rule.nativeFeat) continue;
    const objectives = Object.entries(rule.objectives).map(([name, objective]) => ({ name, progress: Math.min(completion(item, name), objective.count),
      count: objective.count, stat: objective.rule.stat, ...Object.fromEntries(RULE_KEYS.filter(key => objective.rule[key] !== undefined).map(key => [key, objective.rule[key]])) }));
    const left = objectives.reduce((sum, objective) => sum + (objective.count - objective.progress) / objective.count, 0);
    quests.push({ id, path: rule.path, xp: Math.round(rule.xp * (rule.daily ? item.attributes.xp_reward_scalar ?? 1 : 1)), daily: rule.daily, left, objectives });
  }
  quests.sort((a, b) => Number(b.daily) - Number(a.daily) || a.left - b.left || a.id.localeCompare(b.id));
  return quests.slice(0, MAX_TRACKED_QUESTS).map(({ left, daily, ...quest }) => quest);
}

/** The objectives the host may report and how each is counted (the same backend name can serve several quests). */
function objectiveRules(rules) {
  const objectives = new Map();
  for (const quest of Object.values(rules.quests)) for (const [name, objective] of Object.entries(quest.objectives)) objectives.set(name, objective.rule);
  return objectives;
}

/** Adds `added` ({ objective: count }) to every active quest with that objective. A quest whose objectives are all reached is
 *  completed (Claimed), its bundle counts it, and its XP is returned with the completed templates. */
function applyQuestProgress(athena, rules, added, { time = new Date().toISOString() } = {}) {
  let xp = 0, changed = false;
  const completed = [];
  for (const item of Object.values(athena.items)) {
    const rule = ruleOf(rules, item);
    if (!rule || item.attributes.quest_state !== 'Active') continue;
    for (const [name, objective] of Object.entries(rule.objectives)) {
      const count = added[name];
      if (!Number.isInteger(count) || count <= 0) continue;
      const before = completion(item, name), after = Math.min(objective.count, before + count);
      if (after !== before) { item.attributes[`completion_${name}`] = after; changed = true; }
    }
    if (rule.nativeFeat) {
      if (!Object.keys(rule.objectives).some(name => added[name] > 0)) continue;
      if (Object.entries(rule.objectives).filter(([name, obj]) => completion(item, name) >= obj.count).length < rule.required) continue;
    } else if (!finished(rule, item)) continue;
    Object.assign(item.attributes, { quest_state: 'Claimed', last_state_change_time: time });
    xp += Math.round(rule.xp * (rule.daily ? item.attributes.xp_reward_scalar ?? 1 : 1));
    completed.push(item.templateId);
    const bundle = athena.items[item.attributes.challenge_bundle_id];
    if (bundle?.attributes) bundle.attributes.num_quests_completed = (Number.isInteger(bundle.attributes.num_quests_completed) ? bundle.attributes.num_quests_completed : 0) + 1;
    changed = true;
  }
  return { xp, completed, changed };
}

module.exports = { MAX_DAILY_QUESTS, MAX_TRACKED_QUESTS, grantDailyQuests, rerollDailyQuest, trackedQuests, objectiveRules, applyQuestProgress };

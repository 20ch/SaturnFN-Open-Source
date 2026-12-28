'use strict';
// The bot writes only tomorrow's draft/approval here. Both public shop routes read
// the approved day from this file, without giving the bot access to player data.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SECTIONS = ['featured', 'daily'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const selectionFile = (env = process.env) => env.SATURNFN_SHOP_SELECTION || path.resolve(__dirname, '../../Saved/Discord/shop.json');
const emptyState = () => ({ schemaVersion: 1, days: {} });
const validDay = day => /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  Number.isFinite(Date.parse(`${day}T00:00:00.000Z`)) && new Date(`${day}T00:00:00.000Z`).toISOString().slice(0, 10) === day;
const selectionShape = value => record(value) && SECTIONS.every(section => Array.isArray(value[section]) &&
  value[section].length <= 100 && value[section].every(item => typeof item === 'string' && item.length > 0 && item.length <= 256));

function checkState(state) {
  if (!record(state) || state.schemaVersion !== 1 || !record(state.days))
    throw new Error('Invalid shop selection state: expected schemaVersion 1 and days.');
  for (const [day, entry] of Object.entries(state.days)) {
    if (!validDay(day) || !record(entry) || !Number.isSafeInteger(entry.revision) || entry.revision < 0 ||
        !selectionShape(entry.draft) || !(entry.approved === null || selectionShape(entry.approved)) ||
        !(entry.approvedBy === null || typeof entry.approvedBy === 'string') ||
        !(entry.approvedAt === null || (typeof entry.approvedAt === 'string' && Number.isFinite(Date.parse(entry.approvedAt)))) ||
        !(entry.messageId === null || typeof entry.messageId === 'string'))
      throw new Error(`Invalid shop selection state for day ${day}.`);
  }
  return state;
}

function readSelections(file = selectionFile()) {
  let source;
  try { source = fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return emptyState(); throw error; }
  return checkState(JSON.parse(source));
}

function writeSelections(file, state) {
  checkState(state);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o750 });
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o640);
    // systemd starts the bot with UMask=0077. The game server's shared group
    // must nevertheless retain read access to each replacement file.
    fs.fchmodSync(descriptor, 0o640);
    fs.writeFileSync(descriptor, JSON.stringify(state) + '\n', 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor); descriptor = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    fs.rmSync(temporary, { force: true });
  }
}

function eligibleTemplates({ templates, metadata = {} }, config) {
  const types = new Set(SECTIONS.flatMap(section => Object.entries(config[section] || {})
    .filter(([, count]) => count > 0).map(([type]) => type)));
  const excluded = (config.exclude || []).map(part => part.toLowerCase());
  return [...new Set(templates)].filter(template => typeof template === 'string' && types.has(template.split(':')[0]) &&
    metadata[template]?.rarity !== 'Common' && !excluded.some(part => template.toLowerCase().includes(part))).sort();
}

function validateSelection(selection, pool, config) {
  if (!selectionShape(selection)) throw new Error('Choose a featured list and a daily list of item IDs.');
  const eligible = new Map(eligibleTemplates(pool, config).map(template => [template.toLowerCase(), template]));
  const available = new Set(pool.templates), picked = new Set(), result = {};
  for (const section of SECTIONS) {
    const label = section === 'featured' ? 'Featured' : 'Daily', counts = config[section] || {};
    const expected = Object.values(counts).reduce((sum, count) => sum + count, 0);
    if (selection[section].length !== expected) throw new Error(`${label} needs exactly ${expected} items; found ${selection[section].length}.`);
    const actual = new Map();
    result[section] = selection[section].map(input => {
      const template = eligible.get(input.trim().toLowerCase());
      if (!template) throw new Error(available.has(input) ? `${input} cannot be sold in the shop.` : `${input} is not an eligible item in this build.`);
      if (picked.has(template)) throw new Error(`${template} is selected twice. Each item can appear only once in the shop.`);
      picked.add(template);
      const type = template.split(':')[0];
      actual.set(type, (actual.get(type) || 0) + 1);
      return template;
    });
    for (const type of new Set([...Object.keys(counts), ...actual.keys()])) {
      if ((actual.get(type) || 0) !== (counts[type] || 0))
        throw new Error(`${label} needs exactly ${counts[type] || 0} ${type} items; found ${actual.get(type) || 0}.`);
    }
  }
  return result;
}

module.exports = { selectionFile, readSelections, writeSelections, eligibleTemplates, validateSelection };

'use strict';
const fs = require('node:fs');
const path = require('node:path');

// The cosmetic types a SaturnFN account can own: the build's Athena items (Saved/Lobby/cosmetics.json on the Mac).
const TYPES = ['AthenaCharacter', 'AthenaBackpack', 'AthenaPetCarrier', 'AthenaPickaxe', 'AthenaGlider', 'AthenaDance', 'AthenaSpray',
  'AthenaEmoji', 'AthenaToy', 'AthenaSkyDiveContrail', 'AthenaItemWrap', 'AthenaLoadingScreen', 'AthenaMusicPack'];
const TEMPLATE = new RegExp(`^(?:${TYPES.join('|')}):[A-Za-z0-9_.-]{1,100}$`);
const ID = /^[A-Za-z0-9_.-]{1,100}$/;
// The type of a bare id, from the 13.40 build's naming (every id has a single type there).
const PREFIXES = [[/^CID_/i, 'AthenaCharacter'], [/^BID_/i, 'AthenaBackpack'], [/^PetCarrier_/i, 'AthenaPetCarrier'],
  [/^(?:Pickaxe_|DefaultPickaxe$)/i, 'AthenaPickaxe'], [/^(?:Glider_|DefaultGlider$)/i, 'AthenaGlider'], [/^EID_/i, 'AthenaDance'],
  [/^SPID_/i, 'AthenaSpray'], [/^Emoji_/i, 'AthenaEmoji'], [/^TOY_/i, 'AthenaToy'], [/^(?:Trails_|DefaultContrail$)/i, 'AthenaSkyDiveContrail'],
  [/^Wrap_/i, 'AthenaItemWrap'], [/^LSID_/i, 'AthenaLoadingScreen'], [/^MusicPack_/i, 'AthenaMusicPack']];

const isTemplate = value => typeof value === 'string' && TEMPLATE.test(value);
const readJSON = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
// Case and accents do not matter when the admin types a name: "hache leviathan" is « Hache Léviathan ».
const fold = text => String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/** The build's cosmetics and the items ported for SaturnFN, from the folder where the game reads them (deploy.sh copies them next
 *  to the service), or null when absent (the admin then types exact ids). */
function loadCatalog(dir = __dirname) {
  const list = readJSON(path.join(dir, 'cosmetics.json'));
  if (!Array.isArray(list)) return null;
  const ports = readJSON(path.join(dir, 'cosmetic-ports.json'))?.cosmetics ?? [];
  return [...new Set([...list, ...ports.map(port => port?.templateId)])].filter(isTemplate);
}

/** The FR/EN names players see, by Type:Id; `saturnfn` marks the items ported for SaturnFN (Série SaturnFN). */
function loadNames(dir = __dirname) {
  const names = new Map();
  const add = (template, entry, saturnfn) => {
    if (isTemplate(template) && typeof entry?.name?.en === 'string' && typeof entry.name.fr === 'string')
      names.set(template, { en: entry.name.en, fr: entry.name.fr, saturnfn });
  };
  for (const [template, entry] of Object.entries(readJSON(path.join(dir, 'cosmetic-metadata.json')) ?? {})) add(template, entry, false);
  for (const port of readJSON(path.join(dir, 'cosmetic-ports.json'))?.cosmetics ?? []) add(port?.templateId, port, true);
  return names;
}

/** The catalog's SaturnFN items: the ones ported from newer seasons into this build. */
const saturnfnItems = (catalog, names = new Map()) => (catalog ?? []).filter(template => names.get(template)?.saturnfn);

/** Type:Id of an item the admin typed (Type:Id, a bare id such as CID_434_…, or its name in the game), checked against the build
 *  when the catalog is there. */
function resolveItem(input, catalog, names = new Map()) {
  const value = String(input).trim();
  if (catalog) {
    const key = value.toLowerCase();
    const found = catalog.find(template => template.toLowerCase() === key) ?? catalog.find(template => template.split(':')[1].toLowerCase() === key);
    if (found) return found;
    const named = catalog.filter(template => [names.get(template)?.en, names.get(template)?.fr].some(name => name && fold(name) === fold(value)));
    if (named.length === 1) return named[0];
    if (named.length > 1) throw new Error(`Plusieurs objets s’appellent « ${value} » : ${named.join(', ')}. Donne celui que tu veux par son identifiant.`);
    const close = searchCatalog(catalog, value, 5, names);
    throw new Error(`Objet absent du build : ${value}.${close.length ? ` Tu voulais peut-être : ${close.join(', ')}` : ' Cherche-le avec : saturnfn-admin search <texte>'}`);
  }
  if (isTemplate(value)) return value;
  const rule = ID.test(value) ? PREFIXES.find(([pattern]) => pattern.test(value)) : null;
  if (rule) return `${rule[1]}:${value}`;
  throw new Error(`Objet inconnu : ${value}. Écris-le comme AthenaCharacter:CID_… (ou CID_…, Pickaxe_…, Glider_…, EID_…).`);
}

/** Catalog items whose Type:Id or name contains every word of `text`, ignoring case and accents. */
function searchCatalog(catalog, text, limit = 40, names = new Map()) {
  const words = fold(text).split(/\s+/).filter(Boolean);
  return catalog.filter(template => {
    const searchable = fold([template, names.get(template)?.en, names.get(template)?.fr].filter(Boolean).join(' '));
    return words.every(word => searchable.includes(word));
  }).slice(0, limit);
}

module.exports = { TYPES, isTemplate, loadCatalog, loadNames, saturnfnItems, resolveItem, searchCatalog };

'use strict';
const { Reader } = require('./pak');

// The build's compiled string tables (Localization/<target>/<culture>/<target>.locres), read to name cosmetics in the
// player's language. UE 4.26 writes version 3: a magic GUID, then the strings at an offset and the namespace/key table.
const MAGIC = Buffer.from('0e147475674a03fc4a15909dc3377f1b', 'hex');
const LANGUAGES = ['en', 'fr'];

/** Namespace\0key → localized string for one .locres file. */
function readLocres(buffer) {
  const r = new Reader(buffer), entries = new Map();
  if (!r.take(16).equals(MAGIC)) throw new Error('Unsupported localization file');
  const version = r.take(1)[0];
  if (version < 2 || version > 3) throw new Error(`Unsupported localization version ${version}`);
  const stringsOffset = Number(r.take(8).readBigInt64LE());
  const tableStart = r.pos;
  r.pos = stringsOffset;
  const count = r.i32();
  if (count < 0 || count > 10000000) throw new Error('Invalid localization string count');
  const strings = [];
  for (let i = 0; i < count; i++) { strings.push(r.string()); r.take(4); } // reference count
  r.pos = tableStart;
  r.take(4); // entry count
  const namespaces = r.u32();
  for (let i = 0; i < namespaces; i++) {
    r.take(4); const namespace = r.string(), keys = r.u32();
    for (let j = 0; j < keys; j++) {
      r.take(4); const key = r.string(); r.take(4); // key hash, source string hash
      const index = r.i32();
      if (index >= 0 && index < strings.length) entries.set(`${namespace}\0${key}`, strings[index]);
    }
  }
  return entries;
}

/** The language of one of the game's string tables (Fortnite.locres and its per-chunk Fortnite_locchunkN.locres), else null. */
function isGameLocres(file) {
  const match = /\/Content\/Localization\/(Fortnite(?:_locchunk\d+)?)\/([a-z]{2})\/\1\.locres$/i.exec(file);
  return match && LANGUAGES.includes(match[2]) ? match[2] : null;
}

/** A cosmetic's name in each language: the localized string for its key, else the English source the asset carries. */
function localizedName(displayName, tables) {
  if (!displayName?.source?.trim()) return null;
  const id = `${displayName.namespace ?? ''}\0${displayName.key ?? ''}`;
  return Object.fromEntries(LANGUAGES.map(language => [language,
    ((displayName.key && tables[language]?.get(id)) || displayName.source).trim().replace(/\s+/g, ' ')]));
}

module.exports = { LANGUAGES, readLocres, isGameLocres, localizedName };

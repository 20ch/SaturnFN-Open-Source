'use strict';
// The files every port of the SaturnFN cosmetics pak shares: the asset registry and the French and English game
// texts. Each family (emotes, skins) converts its own packages and returns what it adds to them; these helpers read
// the published base layer's copies once and write them extended, so one build can hold several families.
const fs = require('node:fs'), path = require('node:path');
const { sharedFile, SHARED } = require('./layers');
const { readLocalization, mergeLocalization, addLocalization } = require('../item-definition');
const { patchRegistry } = require('../asset-registry');
const { seriesText } = require('../series');

const LANGUAGES = ['en', 'fr'];
const objectPath = p => p + '.' + path.posix.basename(p);
const textKey = t => (t.namespace || '') + '\0' + t.key;
const nslocText = t => `NSLOCTEXT("${t.namespace || ''}", "${t.key}", "${t.source.replace(/["'\\]/g, c => '\\' + c)}")`;
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };

/** The 17.40 French and English texts by namespace and key, from the localization targets named. */
function sourceTexts(ctx, targets) {
  return Object.fromEntries(LANGUAGES.map(language => {
    const table = new Map();
    for (const target of targets) {
      const entries = readLocalization(ctx.tools.readSource(`FortniteGame/Content/Localization/${target}/${language}/${target}.locres`));
      for (const [key, entry] of entries) if (!table.has(key)) table.set(key, entry);
    }
    return [language, table];
  }));
}

/** Adds the keyed 17.40 texts (`keyed`: FText values with a key) and, when the series is new, its own name to the
 *  base's Fortnite.locres. A text 17.40 itself leaves untranslated keeps the engine's fallback: the game shows its
 *  source string. Returns the untranslated sources by language and a localize(text) helper. */
function writeTexts(ctx, base, { keyed, texts, series = null }) {
  const unique = [...new Map(keyed.filter(t => t?.key).map(t => [textKey(t), t])).values()], untranslated = {};
  for (const language of LANGUAGES) {
    const available = unique.filter(t => texts[language].has(textKey(t)));
    untranslated[language] = unique.filter(t => !available.includes(t)).map(t => t.source);
    let locres = mergeLocalization(sharedFile(base, SHARED.text(language), ctx.tools.readTarget), texts[language], available).buffer;
    if (series) locres = addLocalization(locres, [{ ...seriesText(series), value: series.name[language] }]).buffer;
    write(path.join(ctx.outputDir, SHARED.text(language)), locres);
  }
  const localize = t => Object.fromEntries(LANGUAGES.map(language => [language, (t?.key && texts[language].get(textKey(t))?.value) ?? t?.source ?? '']));
  return { untranslated, localize };
}

/** Appends registry records ({ templateObjectPath, newObjectPath, tags }) and dependency nodes to the base's
 *  AssetRegistry.bin. */
function writeRegistry(ctx, base, { additions, dependencies }) {
  const registry = patchRegistry(sharedFile(base, SHARED.registry, ctx.tools.readTarget), { additions, dependencies });
  write(path.join(ctx.outputDir, SHARED.registry), registry.buffer);
  return registry.report;
}

module.exports = { LANGUAGES, objectPath, textKey, nslocText, sourceTexts, writeTexts, writeRegistry, write };

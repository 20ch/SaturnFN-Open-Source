'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Pak, cosmeticTemplate } = require('./pak');
const { cosmeticInfo } = require('./cosmetic-variants');
const { LANGUAGES, readLocres, isGameLocres, localizedName } = require('./localization');
const { readCosmeticPorts, mergeCosmeticPorts } = require('./cosmetic-ports');

const { project, saved, defaultBuild } = require('./paths');

function prepare(buildRoot = defaultBuild, { savedDir = saved, keysFile = path.join(savedDir, 'keys.json'),
  portManifest = path.join(savedDir, 'cosmetic-ports.json') } = {}) {
  const keys = JSON.parse(fs.readFileSync(keysFile));
  const paks = path.join(buildRoot, 'FortniteGame/Content/Paks');
  const templates = new Set(), report = [], metadata = {}, errors = [], displayNames = {};
  const tables = Object.fromEntries(LANGUAGES.map(language => [language, new Map()]));
  for (const filename of fs.readdirSync(paks).filter(name => name.endsWith('.pak') && !name.startsWith('._')).sort()) {
    const pak = new Pak(path.join(paks, filename), keys);
    try {
      for (const asset of pak.files.keys()) {
        const canonicalPath = (pak.mount + asset).replace(/^(?:\.\.\/)+/, '');
        const language = isGameLocres(canonicalPath);
        if (language) {
          try { for (const [key, value] of readLocres(pak.extract(asset))) tables[language].set(key, value); }
          catch (error) { errors.push(`${asset}: ${error.message}`); }
          continue;
        }
        const template = cosmeticTemplate(canonicalPath);
        if (template) {
          templates.add(template);
          const object = canonicalPath.slice('FortniteGame/Content'.length, -7);
          const name = object.split('/').pop();
          try {
            const { displayName, ...info } = cosmeticInfo(pak.extract(asset), pak.extract(asset.replace(/\.uasset$/, '.uexp')));
            metadata[template] = { path: `/Game${object}.${name}`, ...info };
            displayNames[template] = displayName;
          } catch (error) { errors.push(`${asset}: ${error.message}`); }
        }
      }
      report.push({ filename, guid: pak.guid, files: pak.files.size });
    } finally { pak.close(); }
  }
  if (errors.length) throw new Error(`Lecture des cosmétiques incomplète (${errors.length} fichiers) : ${errors.slice(0, 4).join('; ')}`);
  // Names are resolved once every pak's string tables are read: an item and its locchunk can sit in different paks.
  for (const [template, displayName] of Object.entries(displayNames)) {
    const name = localizedName(displayName, tables);
    if (name) metadata[template].name = name;
  }
  const registered = mergeCosmeticPorts(templates, metadata, readCosmeticPorts(portManifest));
  fs.mkdirSync(savedDir, { recursive: true });
  fs.writeFileSync(path.join(savedDir, 'cosmetics.json'), JSON.stringify(registered.templates, null, 2));
  fs.writeFileSync(path.join(savedDir, 'cosmetic-metadata.json'), JSON.stringify(registered.metadata));
  const counts = {};
  for (const template of registered.templates) counts[template.split(':')[0]] = (counts[template.split(':')[0]] || 0) + 1;
  fs.writeFileSync(path.join(savedDir, 'build-report.json'), JSON.stringify({ buildRoot, paks: report, cosmetics: counts,
    ports: registered.manifest.cosmetics.map(entry => entry.templateId) }, null, 2));
  console.log(`Index AES vérifiés : ${report.length} paquets. Cosmétiques disponibles : ${registered.templates.length}.`, counts);
  return { saved: savedDir, buildRoot, count: registered.templates.length };
}

if (require.main === module) {
  try { prepare(process.argv[2]); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { prepare, project, saved, defaultBuild };

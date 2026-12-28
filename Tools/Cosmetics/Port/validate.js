'use strict';
const fs = require('node:fs'), path = require('node:path');
const { load } = require('./lib/tagged'), { listFiles } = require('./lib/pak');
/** Structural checks of every package under `directory`, and of its hard dependencies. `shipped` lists pak paths of
 *  an already published layer: those keep the structural checks, but the dependencies they shipped with (verified in
 *  game, such as a 17.40 import 13.40 ignores) are not judged again. */
function validatePackages(directory, targetCatalog, forbidden = [], { shipped = new Set(), availablePackages = new Set() } = {}) {
  const files = listFiles(directory), packages = new Set();
  const canonical = name => name.replace(/^.*?Content\//, '').replace(/\.uasset$/, '').toLowerCase();
  for (const file of targetCatalog.keys()) if (file.endsWith('.uasset')) packages.add(canonical(file));
  for (const file of availablePackages) if (file.endsWith('.uasset')) packages.add(canonical(file));
  for (const file of files) if (file.endsWith('.uasset')) packages.add(canonical(path.relative(directory, file)));
  let assets = 0, dependencies = 0, shippedAssets = 0;
  for (const file of files) {
    for (const pattern of forbidden) if (new RegExp(pattern, 'i').test(path.relative(directory, file))) throw Error('Forbidden cosmetic override: ' + file);
    if (!file.endsWith('.uasset')) continue;
    const ua = fs.readFileSync(file), ue = fs.readFileSync(file.replace(/\.uasset$/, '.uexp')), p = load(ua, ue);
    if (p.summary.totalHeaderSize !== ua.length) throw Error('Header size mismatch: ' + file);
    const valid = n => Number.isInteger(n) && n >= -p.imports.length && n <= p.exports.length;
    if (p.summary.preloadOffset + p.summary.preloadCount * 4 > ua.length) throw Error('Preload table exceeds package: ' + file);
    for (let i = 0; i < p.summary.preloadCount; i++) if (!valid(ua.readInt32LE(p.summary.preloadOffset + i * 4))) throw Error('Invalid preload reference: ' + file);
    for (const e of p.exports) {
      if (e.offset < ua.length || e.offset + e.size > ua.length + ue.length || e.props.some(t => t.error)) throw Error('Invalid export bounds/properties: ' + file + ':' + e.name);
      if (![e.cls, e.sup, e.tmpl, e.outer].every(valid)) throw Error('Invalid export reference: ' + file);
    }
    const published = shipped.has(path.relative(directory, file).split(path.sep).join('/'));
    for (const imp of p.imports) {
      if (!valid(imp.outer)) throw Error('Invalid import outer: ' + file);
      if (imp.className === 'Package' && imp.name.startsWith('/Game/') && !published) {
        dependencies++;
        if (!packages.has(imp.name.slice(6).toLowerCase())) throw Error('Missing hard package dependency ' + imp.name + ' in ' + file);
      }
    }
    assets++; if (published) shippedAssets++;
  }
  return { assets, shippedAssets, files: files.length, hardDependenciesChecked: dependencies, forbiddenOverrides: 0 };
}
module.exports = { validatePackages };

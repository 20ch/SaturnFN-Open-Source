'use strict';
// Read-only dependency analysis: source bytes are extracted to --work; no target package is generated.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const usmap = require('./usmap'), { nativeDonors } = require('./material-donors');
const { CONTENT_ROOTS } = require('./zen-imports');
const { planSkins } = require('../skin');

function sourceFile(packagePath, extension) {
  const root = Object.keys(CONTENT_ROOTS).find(root => packagePath.startsWith(root));
  if (!root) return null;
  const file = CONTENT_ROOTS[root] + packagePath.slice(root.length) + extension;
  if (file.split('/').some(part => part === '..' || part === '.')) throw Error('Unsafe outfit dependency path');
  return file;
}

function analyzeOutfits(ctx) {
  const ids = ctx.descriptor.skins?.map(skin => skin.id);
  if (!ids?.length || ids.some(id => !/^(?:CID_|Character_)[A-Za-z0-9_]+$/.test(id || '')))
    throw Error('Outfit analysis needs skins with CID_ or Character_ identifiers');
  const mappings = usmap.read();
  let donors;
  ctx.sourceMappings = () => mappings;
  ctx.materialDonors = () => (donors ??= nativeDonors(ctx, path.join(ctx.workDir, 'material-donors.json')));
  console.log(`Following ${ids.length} outfit(s) through source build ${ctx.descriptor.source?.version || ''}`);
  const plan = planSkins(ctx, ids);
  ctx.saveSignatures?.();
  const packages = [...plan.nodes.values()].map(node => ({ path: node.path, className: node.className,
    status: node.status, reason: node.reason, references: node.references, files: [] }));
  for (const entry of packages) {
    if (entry.status === 'native') continue;
    for (const extension of ['.uasset', '.ubulk', '.uptnl']) {
      const file = sourceFile(entry.path, extension);
      if (!file || !ctx.tools.hasSource(file)) continue;
      const data = ctx.tools.readSource(file), destination = path.join(ctx.sourceDir, file);
      fs.mkdirSync(path.dirname(destination), { recursive: true }); fs.writeFileSync(destination, data);
      entry.files.push({ path: file, bytes: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') });
    }
  }
  const report = { schemaVersion: 1, operation: 'outfit-analysis', source: ctx.descriptor.source?.version,
    target: ctx.descriptor.target?.version, extractedFiles: packages.reduce((sum, entry) => sum + entry.files.length, 0),
    extractedBytes: packages.reduce((sum, entry) => sum + entry.files.reduce((n, file) => n + file.bytes, 0), 0),
    skins: plan.skins, packages };
  const reportFile = path.join(ctx.workDir, 'outfit-analysis.json');
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
  return { reportFile, report };
}
module.exports = { analyzeOutfits, sourceFile };

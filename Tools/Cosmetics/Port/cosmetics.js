'use strict';
// The whole SaturnFN cosmetics pak in one build: the published Leviathan pak as the base layer, then every ported
// emote (emote.js) and outfit (skin.js) the descriptor lists. Each family converts its own packages; their texts and
// registry records are added to the shared files once, so one descriptor reproduces the pak players download.
const fs = require('node:fs'), path = require('node:path');
const { appendMetalResources } = require('./lib/metal-map');
const METAL_MAP = 'FortniteGame/Content/FortniteGame_SF_METAL_SM5.metalmap';
const { convertEmotes, openCollection, DEFAULT_LOCALIZATION } = require('./emote');
const { convertSkins, SKIN_LOCALIZATION } = require('./skin');
const { sourceTexts, writeTexts, writeRegistry, write } = require('./lib/collection');
const { buildSeries } = require('./series');
const { directory: leviathanFX, fixLeviathanEffectTypes } = require('./fix-leviathan-effect-types');
const runtime = require('./lib/runtime');

async function build(ctx) {
  const d = ctx.descriptor, emotes = d.emotes || [], skins = d.skins || [];
  if (!emotes.length && !skins.length) throw Error('The descriptor lists no emote and no skin');
  const collection = openCollection(ctx), { base, series, seriesShipped } = collection;
  const report = { base: collection.report, emotes: null, skins: null, stages: {} };
  if (base && [...base.files.keys()].some(name => name.startsWith(leviathanFX + '/NS_Pickaxe_HistorianMale_'))) {
    report.stages.leviathanEffectTypes = fixLeviathanEffectTypes(name => base.files.get(name),
      (name, data) => write(path.join(ctx.outputDir, name), data));
  }

  const families = [];
  if (emotes.length) families.push(await convertEmotes(ctx, { ids: emotes.map(e => e.id), templates: d.templates, series, seriesShipped }));
  // Outfits may use the emotes just ported (BuiltInEmotes): their packages count as available to them.
  ctx.portedPackages = new Set(families.flatMap(f => f.packages || []).map(p => p.toLowerCase()));
  if (skins.length) {
    const schemaFile = path.resolve(runtime.root, d.target?.schema || 'Saved/Cosmetics/schema13/schema13-full.jsonl');
    // Instances whose permutation 13.40 never compiled get their own shaders translated for Metal (lib/shader-port.js).
    const at = p => path.resolve(runtime.root, p), metalMap = base?.files.get(METAL_MAP);
    const shaders = d.shaders && metalMap ? { research: at(d.shaders.research), layouts: at(d.shaders.layouts), tools: at(d.shaders.tools), checker: at(d.shaders.checker), metalMap } : null;
    families.push(await convertSkins(ctx, { ids: skins.map(s => s.id), series, schemaFile, shaders }));
  }
  if (emotes.length) report.emotes = families[0].report;
  if (skins.length) report.skins = families[families.length - 1].report;
  // Written now too: a build that converts nothing still says why each outfit stayed out.
  write(path.join(ctx.workDir, 'conversion-report.json'), JSON.stringify(report, null, 2) + '\n');
  const translated = skins.length ? families[families.length - 1] : null;
  if (translated?.shaderMaps?.length) {
    // One rebuild of the Metal map with every translated program; the client compiles their MSL when first drawn.
    const file = path.join(ctx.outputDir, METAL_MAP), maps = translated.shaderMaps.map(m => ({ resourceHash: m.resourceHash,
      programs: m.programs.map(p => ({ ...p, data: fs.readFileSync(path.join(translated.shaderCache, p.hash + '.code')) })) }));
    const appended = appendMetalResources(fs.readFileSync(file), maps, { extraLibraries: d.shaders?.extraLibraries || 0 });
    fs.writeFileSync(file, appended.buffer);
    report.stages.metal = appended.report;
  }

  const target = p => path.join(ctx.targetDir, p.replace(/^\/Game\//, '')), output = p => path.join(ctx.outputDir, 'FortniteGame/Content', p.replace(/^\/Game\//, ''));
  if (!seriesShipped) report.stages.series = buildSeries(series, { target, output });
  const texts = sourceTexts(ctx, d.source?.localization || [...new Set([...DEFAULT_LOCALIZATION, ...SKIN_LOCALIZATION])]);
  const { untranslated, localize } = writeTexts(ctx, base, { keyed: families.flatMap(f => f.keyed), texts, series: seriesShipped ? null : series });
  report.stages.untranslated = untranslated;
  report.stages.registry = writeRegistry(ctx, base, { additions: families.flatMap(f => f.registry.additions), dependencies: families.flatMap(f => f.registry.dependencies) });

  const cosmeticManifest = { schemaVersion: 1, cosmetics: families.flatMap(f => f.items(localize)) };
  write(path.join(ctx.workDir, 'cosmetic-manifest.json'), JSON.stringify(cosmeticManifest, null, 2) + '\n');
  write(path.join(ctx.workDir, 'conversion-report.json'), JSON.stringify(report, null, 2) + '\n');
  return { cosmeticManifest, report, shippedFiles: new Set(base?.files.keys()) };
}

module.exports = { build };

#!/usr/bin/env node
'use strict';
// Converts original 17.40 Niagara systems, and the assets they use, into 13.40
// cooked packages.
//
//   node Tools/Cosmetics/Port/niagara.js <pak root> <17.40 package path>[=<13.40 template>]... \
//     --source-build <17.40> --target-build <13.40> --source-keys <keys17.json> --target-keys <keys.json> \
//     --mappings <17.40 .usmap> --schema13 <schema13.json> --template <default native 13.40 package> \
//     [--substitute <17.40 object path>=<native 13.40 object path>]...
// For 43.11 render-only StaticMesh packages use --source-version 43.11 and
// optionally --source-containers <comma-separated local IoStore container names>.
// For 43.11 Niagara systems, --prepare-interfaces writes the specialized VM
// programs and their quality masks under the output directory.
// For single-tile target maps, --origin-world-tile lowers UE5 tile offsets.
// Use --prepare-stateless to convert burst schedules and cooked lookup curves.
// Add --motion-fragments for the supported stateless update instructions.
// Use --prepare-stateful --quality <0-4> for a native package and import audit.
// With --template and --schema13, also write native packages for those curves.
//
// The template only provides the package summary, so it should be a native
// asset of the same kind. Packages are written to <pak root>/FortniteGame/
// Content/... in order: a referenced package counts as available when 13.40
// ships it or the pak root already contains it (ported assets), see NIAGARA.md.
const fs = require('node:fs'), path = require('node:path');
const runtime = require('./lib/runtime'), extract = require('./lib/extract'), usmap = require('./lib/usmap');
const { convertPackage } = require('./lib/niagara-convert');
const { CONTENT_ROOTS } = require('./lib/zen-imports');
const { load } = require('./lib/tagged');
const { loadTargetSchema } = require('./lib/target-schema');

const OPTIONS = ['source-build', 'target-build', 'source-keys', 'target-keys', 'mappings', 'schema13', 'template', 'work'];
const OPTIONAL = ['source-version', 'source-containers', 'source-on-demand', 'substitute', 'quality'];

function parseArguments(argv) {
  const options = { substitutes: {} }, positional = [];
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { positional.push(argv[i]); continue; }
    if (argv[i] === '--origin-world-tile') { options.originWorldTile = true; continue; }
    if (argv[i] === '--motion-fragments') { options.motionFragments = true; continue; }
    if (['--prepare-interfaces', '--prepare-stateless', '--prepare-stateful'].includes(argv[i])) {
      if (options.prepare) throw Error('Select one Niagara preparation mode');
      options.prepare = argv[i]; continue;
    }
    const key = argv[i].slice(2), value = argv[i + 1];
    if (!(OPTIONS.includes(key) || OPTIONAL.includes(key)) || !value) throw Error('Unknown option or missing value: ' + argv[i]);
    // --substitute <source object path>=<13.40 object path>, repeatable
    if (key === 'substitute') { const [from, to] = value.split('='); options.substitutes[from] = to; } else options[key] = value;
    i++;
  }
  const missing = OPTIONS.filter(key => key !== 'work' &&
    !(options.prepare && options.prepare !== '--prepare-stateful' && ['schema13', 'template'].includes(key)) && !options[key]);
  if (options.prepare === '--prepare-stateful' && options.quality === undefined) missing.push('quality');
  if (positional.length < 2) missing.push('packages');
  if (missing.length) throw Error('Missing ' + missing.join(', ') + '; see the header of niagara.js');
  return { options, pakRoot: path.resolve(positional[0]), packages: positional.slice(1) };
}

/** '/Game/A/B' → 'FortniteGame/Content/A/B.uasset', the pak and catalog layout. */
function contentFile(packagePath) {
  const root = Object.keys(CONTENT_ROOTS).find(prefix => packagePath.startsWith(prefix));
  if (!root) throw Error('No content root for package ' + packagePath);
  return CONTENT_ROOTS[root] + packagePath.slice(root.length) + '.uasset';
}

function writeInterfaceVariants(pakRoot, packagePath, source, mappings, options) {
  const { prepareNiagaraInterfaces } = require('./lib/niagara-interfaces');
  const { variants, instanceSeeds } = prepareNiagaraInterfaces(source, mappings, options);
  const directory = path.join(pakRoot, path.basename(packagePath));
  fs.mkdirSync(directory, { recursive: true });
  const report = variants.map(({ bytecode, targetBytecode, literals, ...variant }) => {
    const stem = path.join(directory, variant.scriptIndex + '-' + (variant.qualityMask >>> 0).toString(16));
    fs.writeFileSync(stem + '.43.vm', bytecode);
    fs.writeFileSync(stem + '.literals', literals);
    if (targetBytecode) fs.writeFileSync(stem + '.13.vm', targetBytecode);
    return { ...variant, targetReady: !!targetBytecode };
  });
  if (instanceSeeds) {
    const { programs, ...dataset } = instanceSeeds;
    const scripts = programs.map(({ bytecode, literals, ...script }) => {
      const stem = path.join(directory, script.index + '-system');
      fs.writeFileSync(stem + '.13.vm', bytecode);
      fs.writeFileSync(stem + '.literals', literals);
      return script;
    });
    fs.writeFileSync(path.join(directory, 'instance-seeds.json'), JSON.stringify({ ...dataset, scripts }, null, 2) + '\n');
  }
  fs.writeFileSync(path.join(directory, 'interfaces.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ package: packagePath, variants: report.length,
    targetPrograms: report.filter(v => v.targetReady).length, directory }));
}

function writeStatelessEmitters(pakRoot, packagePath, source, mappings, options) {
  const { prepareStatelessEmitters, serializeStatelessCurves } = require('./lib/niagara-stateless');
  const { compileStatelessMotion } = require('./lib/niagara-stateless-motion');
  const emitters = prepareStatelessEmitters(source, mappings);
  if (!emitters.length) throw Error('No stateless emitters in ' + packagePath);
  const directory = path.join(pakRoot, path.basename(packagePath));
  let curvePackage;
  if (options.template || options.schema13) {
    if (!options.template || !options.schema13) throw Error('Native curve packages require both --template and --schema13');
    const template = extract.readTarget(contentFile(options.template)), schema13 = loadTargetSchema(options.schema13);
    const published = serializeStatelessCurves(emitters, template, schema13);
    curvePackage = '/Game/SaturnFN/FX/Curves/' + path.basename(packagePath) + '_Curves';
    const asset = path.join(pakRoot, contentFile(curvePackage));
    fs.mkdirSync(path.dirname(asset), { recursive: true });
    fs.writeFileSync(asset, published.uasset);
    fs.writeFileSync(asset.replace(/\.uasset$/, '.uexp'), published.uexp);
  }
  fs.mkdirSync(directory, { recursive: true });
  for (const emitter of options.motionFragments ? emitters : []) {
    const { bytecode, literals, ...motion } = compileStatelessMotion(emitter.modules, { sampleSpawnValues: true, rendererParameters: true });
    const stem = emitter.reference + '-motion';
    const program = stem + '.13.vm-fragment', literalFile = stem + '.literals';
    fs.writeFileSync(path.join(directory, program), bytecode);
    fs.writeFileSync(path.join(directory, literalFile), literals);
    emitter.motion = { ...motion, program, literalFile };
  }
  const file = path.join(directory, 'emitters.json');
  fs.writeFileSync(file, JSON.stringify({ package: packagePath, curvePackage, emitters }, (_, value) =>
    typeof value === 'bigint' ? value.toString() : value, 2) + '\n');
  const curves = emitters.flatMap(emitter => emitter.modules.flatMap(module => module.curves));
  console.log(JSON.stringify({ package: packagePath, emitters: emitters.length, curves: curves.length, file }));
}

function writeStatefulSystem(pakRoot, packagePath, source, mappings, options) {
  const { assembleStatefulSystem } = require('./lib/niagara-stateful');
  const { TAILS } = require('./lib/niagara-convert');
  const template = extract.readTarget(contentFile(options.template));
  const schema13 = loadTargetSchema(options.schema13);
  const targetHasPackage = p => extract.hasTarget(contentFile(p));
  const quality = Number(options.quality);
  const result = assembleStatefulSystem({ source, template, mappings, schema13, targetHasPackage, tails: TAILS,
    quality, originWorldTile: options.originWorldTile, substitutes: options.substitutes });
  const parsed = load(result.uasset, result.uexp);
  if (parsed.exports.some(entry => entry.props.some(prop => prop.error))) throw Error('13.40 Niagara package failed readback');
  const seen = new Set(), missing = [];
  const importsOf = object => object.imports.filter(item => item.name.startsWith('/') && !item.name.startsWith('/Script/')).map(item => item.name);
  const inspectImport = p => {
    if (seen.has(p)) return;
    seen.add(p);
    if (Object.keys(CONTENT_ROOTS).some(prefix => p.startsWith(prefix))) {
      const asset = path.join(pakRoot, contentFile(p)), exportFile = asset.replace(/\.uasset$/, '.uexp');
      if (fs.existsSync(asset) && fs.existsSync(exportFile)) {
        importsOf(load(fs.readFileSync(asset), fs.readFileSync(exportFile))).forEach(inspectImport);
        return;
      }
      if (targetHasPackage(p)) return;
    }
    missing.push(p);
  };
  importsOf(parsed).forEach(inspectImport);
  const name = path.basename(packagePath), directory = path.join(pakRoot, name), filename = path.join(directory, name);
  fs.mkdirSync(directory, { recursive: true });
  const report = { packagePath, quality, missing, ...result.report };
  fs.writeFileSync(filename + '.json', JSON.stringify(report, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2) + '\n');
  if (Object.keys(report.incompatible).length) throw Error('Native Niagara export has incompatible properties: ' + filename + '.json');
  fs.writeFileSync(filename + '.uasset', result.uasset);
  fs.writeFileSync(filename + '.uexp', result.uexp);
  console.log(JSON.stringify({ package: packagePath, exports: result.report.exports, missing, directory }));
}

function main() {
  const { options, pakRoot, packages } = parseArguments(process.argv.slice(2));
  const sourceVersion = options['source-version'] ?? '17.40', modern = sourceVersion === '43.11';
  runtime.configure({
    sourceBuild: options['source-build'], targetBuild: options['target-build'],
    sourceKeys: options['source-keys'], targetKeys: options['target-keys'],
    mappings: options.mappings, workDir: options.work,
    sourceIoStoreOnly: modern, sourceContainers: options['source-containers']?.split(','),
    sourceOnDemand: options['source-on-demand'] && JSON.parse(fs.readFileSync(options['source-on-demand'], 'utf8')),
  });
  const mappings = usmap.read();
  if (options.prepare) {
    if (!modern) throw Error(options.prepare + ' requires --source-version 43.11');
    const prepare = { '--prepare-interfaces': writeInterfaceVariants, '--prepare-stateless': writeStatelessEmitters,
      '--prepare-stateful': writeStatefulSystem }[options.prepare];
    try {
      for (const packagePath of packages)
        prepare(pakRoot, packagePath, extract.readSource(contentFile(packagePath)), mappings, options);
    } finally { extract.close(); }
    return;
  }
  const schema13 = modern
    ? loadTargetSchema(options.schema13) : JSON.parse(fs.readFileSync(options.schema13, 'utf8'));
  const targetHasPackage = packagePath => {
    const file = contentFile(packagePath);
    return extract.targetCatalog().has(file) || fs.existsSync(path.join(pakRoot, file));
  };

  for (const argument of packages) {
    const [packagePath, templatePath = options.template] = argument.split('=');
    const template = extract.readTarget(contentFile(templatePath));
    const file = contentFile(packagePath), sourceBulk = {};
    if (modern) for (const extension of ['ubulk', 'uptnl']) {
      const bulk = file.replace(/\.uasset$/, '.' + extension);
      if (extract.hasSource(bulk)) sourceBulk[extension] = extract.readSource(bulk);
    }
    const result = convertPackage({ source: extract.readSource(file), sourceVersion, sourceBulk, template, mappings,
      schema13, targetHasPackage, substitutes: options.substitutes });
    const reread = load(result.uasset, result.uexp), unreadable = reread.exports.filter(e => e.props[0]?.error);
    if (unreadable.length) throw Error(packagePath + ': the 13.40 reader rejects ' + unreadable.map(e => e.name).join(', '));

    const out = path.join(pakRoot, contentFile(packagePath));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, result.uasset);
    fs.writeFileSync(out.replace(/\.uasset$/, '.uexp'), result.uexp);
    const unavailable = reread.imports.filter(i => i.className === 'Package' && !i.name.startsWith('/Script/') && !targetHasPackage(i.name)).map(i => i.name);
    console.log(JSON.stringify({ package: packagePath, ...result.report, reread: reread.exports.length, unavailablePackages: unavailable }, null, 1));
  }
  extract.close();
}

main();

#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { readPEUniformLayout, parseProbeUniformLayout } = require('./lib/uniform-layout');
function main(argv) {
  const command = argv.shift(), options = {};
  if (!['source', 'probe'].includes(command)) throw Error('Usage: uniform-layout.js source --exe <client.exe> --struct <FName> --output <report.json> | probe --log <probe.log> --struct <FName> --output <report.json>');
  for (let i = 0; i < argv.length; i += 2) {
    if (!/^--(exe|log|struct|output)$/.test(argv[i]) || !argv[i + 1] || Object.hasOwn(options, argv[i].slice(2))) throw Error('Unknown, missing or duplicate uniform-layout option');
    options[argv[i].slice(2)] = argv[i + 1];
  }
  if (!options.struct || !options.output || !(command === 'source' ? options.exe : options.log) || (command === 'source' ? options.log : options.exe)) throw Error('Missing or conflicting uniform-layout arguments');
  const layout = command === 'source' ? readPEUniformLayout(fs.readFileSync(options.exe), options.struct) : parseProbeUniformLayout(fs.readFileSync(options.log, 'utf8'), options.struct);
  fs.writeFileSync(options.output, JSON.stringify(layout, null, 2) + '\n', { flag: 'wx' });
  process.stdout.write(JSON.stringify({ struct: layout.struct, members: layout.memberCount, resources: layout.resourceCount, output: options.output }) + '\n');
}
if (require.main === module) try { main(process.argv.slice(2)); } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
module.exports = { main };

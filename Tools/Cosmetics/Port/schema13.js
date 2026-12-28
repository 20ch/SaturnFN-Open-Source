#!/usr/bin/env node
'use strict';
// Adds 13.40 reflection schemas, read from the running game, to a schema file
// used by niagara.js:
//
//   node Tools/Cosmetics/Port/schema13.js <client pid> <schema13.json> /Script/Engine.MaterialInstanceConstant ...
//
// Each entry is { path, properties: { Name: { type, owner, offset, size } } }
// and __kinds records whether a path is a Class or a ScriptStruct.
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');

const PROBE = path.resolve(__dirname, '../../../Binaries/Mac/MacReflectProbe');
const MEMBER = /^\s+\[(\w+)\] (\S+) (\w+) \+0x([0-9a-f]+) size=(\d+)$/;
const HEADER = /^\s+(Class|ScriptStruct) (\S+)$/;

/** Parses `struct:` blocks of the probe output into schema entries. */
function parseProbeOutput(text) {
  const schemas = {}, kinds = {};
  let current = null;
  for (const line of text.split('\n')) {
    const header = HEADER.exec(line), member = MEMBER.exec(line);
    if (header) {
      const [, kind, objectPath] = header;
      current = { path: objectPath, properties: {} };
      schemas[objectPath.split('.').pop()] = current;
      kinds[objectPath] = kind;
    } else if (member && current) {
      const [, owner, type, name, offset, size] = member;
      current.properties[name] = { type, owner, offset: parseInt(offset, 16), size: Number(size) };
    } else if (line.startsWith('==')) current = null;
  }
  return { schemas, kinds };
}

function main() {
  const [pid, file, ...objects] = process.argv.slice(2);
  if (!pid || !file || !objects.length) throw Error('Usage: schema13.js <client pid> <schema13.json> <object path>...');
  const probe = spawnSync(PROBE, [pid, '--with-host', ...objects.map(o => 'struct:' + o)], { encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
  if (probe.status !== 0) throw Error('MacReflectProbe failed: ' + (probe.stderr || probe.status));
  const { schemas, kinds } = parseProbeOutput(probe.stdout);
  const missing = objects.filter(o => !kinds[o]);
  if (missing.length) throw Error('Not found in the running game: ' + missing.join(', '));

  const schema = JSON.parse(fs.readFileSync(file, 'utf8'));
  Object.assign(schema, schemas);
  schema.__kinds = { ...schema.__kinds, ...kinds };
  fs.writeFileSync(file, JSON.stringify(schema));
  console.log('Added ' + Object.keys(schemas).join(', '));
}

if (require.main === module) main();
module.exports = { parseProbeOutput };

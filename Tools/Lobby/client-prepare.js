'use strict';
// Packaged as prepare.js for launchers released before the server started preparing match configurations.
// This bridge mirrors the installed build only; the pak extractor remains a private development tool.
const paths = require('./paths');
const { prepareClientRuntime } = require('./runtime');

if (require.main === module) {
  try { prepareClientRuntime(process.argv[2] || paths.defaultBuild); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { prepare: prepareClientRuntime, ...paths };

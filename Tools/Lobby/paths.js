'use strict';
const path = require('node:path');

// Shared client paths only. Catalog extraction and pak keys stay in the development tools.
const project = path.resolve(__dirname, '../..');
const saved = path.join(project, 'Saved/Lobby');


module.exports = { project, saved };

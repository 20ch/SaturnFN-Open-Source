'use strict';
const path = require('node:path');

// Shared client paths only. Catalog extraction and pak keys stay in the development tools.
const project = path.resolve(__dirname, '../..');
const saved = path.join(project, 'Saved/Lobby');
const defaultBuild = '/Volumes/ExampleDrive/13.40-CL-14190742-Mac';

module.exports = { project, saved, defaultBuild };

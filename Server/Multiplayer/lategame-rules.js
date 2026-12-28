'use strict';
const fs = require('node:fs');
const path = require('node:path');
// deploy.sh places the shared rules beside the other lobby modules, as for the Arena (arena.js).
const deployed = path.join(__dirname, 'lobby', 'lategame.js');
module.exports = { ...require(fs.existsSync(deployed) ? deployed : '../../Tools/Lobby/lategame'), MAX_HYPE: 2147483647 };

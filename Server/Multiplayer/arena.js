'use strict';
const fs = require('node:fs');
const path = require('node:path');
// deploy.sh places this small rules module beside the other lobby modules.
const deployed = path.join(__dirname, 'lobby', 'arena.js');
const rules = require(fs.existsSync(deployed) ? deployed : '../../Tools/Lobby/arena');

function validateResult(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report) ||
      Object.keys(report).some(key => !['matchId', 'results'].includes(key)) ||
      typeof report.matchId !== 'string' || !/^[a-f0-9]{32}$/.test(report.matchId) ||
      !Array.isArray(report.results) || report.results.length < 2 || report.results.length > 100)
    throw new Error('Rapport arène invalide.');
  const placements = new Set(), accounts = new Set();
  let eliminations = 0;
  const results = report.results.map(player => {
    if (!player || typeof player !== 'object' || Array.isArray(player) ||
        Object.keys(player).some(key => !['accountId', 'placement', 'eliminations'].includes(key)) ||
        typeof player.accountId !== 'string' || !/^[a-f0-9]{32}$/.test(player.accountId) ||
        accounts.has(player.accountId) || placements.has(player.placement)) throw new Error('Joueur arène invalide.');
    rules.score({ ...player, participants: report.results.length });
    accounts.add(player.accountId); placements.add(player.placement); eliminations += player.eliminations;
    return { accountId: player.accountId, placement: player.placement, eliminations: player.eliminations };
  }).sort((a, b) => a.accountId.localeCompare(b.accountId));
  if (eliminations > results.length - 1) throw new Error('Trop d’éliminations pour cette partie.');
  return { matchId: report.matchId, results };
}

module.exports = { rules, validateResult };

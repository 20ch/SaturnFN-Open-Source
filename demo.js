'use strict';
const { createLateGame } = require('./Server/Multiplayer/lategame-manager');
const game = createLateGame();
const players = Array.from({ length: 6 }, (_, i) => ({
  accountId: (i + 1).toString(16).padStart(32, '0'),
  partyKey: null
}));
const plan = game.plan('lategame_duo', 'a'.repeat(32), players, process.argv[2] || 'saturn');
console.log('SaturnFN  /  LateGame Duo');
console.table(plan.players.map(({ accountId, team, loadout }) => ({
  joueur: parseInt(accountId, 16), équipe: team, équipement: loadout
})));
console.table(plan.storm.circles.map(({ kind, radius }) => ({
  phase: kind, 'rayon (m)': Math.round(radius / 100)
})));

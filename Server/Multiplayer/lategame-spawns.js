'use strict';
// LateGameSpawnManager: where each player appears in the air. Always inside the first circle, so the storm cannot catch anyone before
// they land; teammates close together. The host measures the ground and adds the height, the VPS only knows x and y.

/** { accountId: { x, y } } for `teams` (arrays of account IDs), teams spread evenly around the first circle's center. */
function buildSpawns(teams, firstCircle, { drop }, random = Math.random) {
  const reach = firstCircle.radius * drop.spawnRadiusFactor;
  const spawns = {}, start = random() * Math.PI * 2;
  teams.forEach((team, index) => {
    const angle = start + index / teams.length * Math.PI * 2 + (random() - 0.5) * 0.3;
    // Outer half of the usable disc for teams, so they do not land on each other. The team's spread stays inside `reach`.
    const distance = Math.max(0, reach - drop.teamSpreadCm) * (0.5 + random() * 0.5);
    const center = { x: firstCircle.x + Math.cos(angle) * distance, y: firstCircle.y + Math.sin(angle) * distance };
    team.forEach((accountId, seat) => {
      const around = seat / team.length * Math.PI * 2;
      const spread = team.length > 1 ? drop.teamSpreadCm / 2 : 0;
      spawns[accountId] = { x: Math.round(center.x + Math.cos(around) * spread), y: Math.round(center.y + Math.sin(around) * spread) };
    });
  });
  return spawns;
}

/** One more player's spawn: next to `mates` (their spawns), otherwise in the widest gap between the `taken` ones. */
function addSpawn(mates, taken, firstCircle, { drop }, random = Math.random) {
  const reach = firstCircle.radius * drop.spawnRadiusFactor;
  if (mates.length) {
    const angle = random() * Math.PI * 2, spread = drop.teamSpreadCm / 2;
    const x = mates[0].x + Math.cos(angle) * spread - firstCircle.x, y = mates[0].y + Math.sin(angle) * spread - firstCircle.y;
    const scale = Math.min(1, reach / Math.max(Math.hypot(x, y), 1));
    return { x: Math.round(firstCircle.x + x * scale), y: Math.round(firstCircle.y + y * scale) };
  }
  const angles = taken.map(spawn => Math.atan2(spawn.y - firstCircle.y, spawn.x - firstCircle.x)).sort((a, b) => a - b);
  let angle = random() * Math.PI * 2, widest = 0;
  angles.forEach((start, index) => {
    const gap = (index + 1 < angles.length ? angles[index + 1] : angles[0] + Math.PI * 2) - start;
    if (gap > widest) { widest = gap; angle = start + gap / 2; }
  });
  const distance = Math.max(0, reach - drop.teamSpreadCm) * (0.5 + random() * 0.5);
  return { x: Math.round(firstCircle.x + Math.cos(angle) * distance), y: Math.round(firstCircle.y + Math.sin(angle) * distance) };
}

module.exports = { buildSpawns, addSpawn };

'use strict';
// LateGameStormManager: draws one match's circles. The host applies them to the game's own storm, which damages, draws and
// replicates it to every player. Units are Unreal's: 100 uu = 1 m.

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const nearest = (point, points) => points.reduce((best, other) => distance(point, other) < distance(point, best) ? other : best, points[0]);

/** A point `reach` away from `from`, in the first direction near `heading` that stays over land; the closest such point otherwise. */
function nextCenter(from, reach, heading, { landPoints, landToleranceUu }, random) {
  const spread = Math.PI / 12;
  const offsets = [0, ...Array.from({ length: 12 }, (_, step) => [(step + 1) * spread, -(step + 1) * spread]).flat()];
  let fallback = null, fallbackGap = Infinity;
  for (const offset of offsets) {
    const angle = heading + offset + (random() - 0.5) * spread;
    const point = { x: from.x + Math.cos(angle) * reach, y: from.y + Math.sin(angle) * reach, angle };
    const gap = distance(point, nearest(point, landPoints));
    if (gap <= landToleranceUu) return point;
    if (gap < fallbackGap) { fallbackGap = gap; fallback = point; }
  }
  return fallback;
}

/** The circles of one match, first (already advanced, random location) to last. */
function buildStorm({ storm }, random = Math.random) {
  const { phases, landPoints, landToleranceUu, firstCenterJitterUu } = storm;
  const land = landPoints[Math.floor(random() * landPoints.length)];
  const jitter = random() * Math.PI * 2, offset = random() * firstCenterJitterUu;
  let center = { x: land.x + Math.cos(jitter) * offset, y: land.y + Math.sin(jitter) * offset };
  let heading = random() * Math.PI * 2, previous = null;
  const circles = phases.map((phase, index) => {
    if (index) {
      // Half in, half out: the next circle sits on the current edge. Moving: it keeps leaving the current circle in the same general direction.
      const reach = phase.kind === 'half-in-half-out' ? previous.radius : previous.radius * (phase.reachFactor ?? 0.85);
      const point = nextCenter(center, reach, heading, storm, random);
      heading = point.angle; center = { x: point.x, y: point.y };
    }
    previous = { radius: phase.radius };
    return { phase: phase.phase, kind: phase.kind, radius: phase.radius, x: Math.round(center.x), y: Math.round(center.y),
      holdSeconds: phase.holdSeconds, shrinkSeconds: phase.shrinkSeconds, damage: phase.damage };
  });
  return { graceSeconds: storm.graceSeconds, circles };
}

/** Every problem of the storm settings. Empty when valid. */
function stormProblems(storm) {
  const problems = [];
  if (!Array.isArray(storm?.phases) || storm.phases.length < 2) return ['Il faut au moins 2 phases de tempête.'];
  if (!Array.isArray(storm.landPoints) || !storm.landPoints.length || storm.landPoints.some(point => !Number.isFinite(point?.x) || !Number.isFinite(point?.y)))
    problems.push('Points de terre invalides.');
  let last = Infinity;
  for (const phase of storm.phases) {
    if (!(phase.radius >= 0) || phase.radius >= last) problems.push(`Rayon non décroissant à la phase ${phase.phase}.`);
    last = phase.radius;
    if (!(phase.holdSeconds >= 0) || !(phase.shrinkSeconds > 0) || !(phase.damage >= 0)) problems.push(`Durées invalides à la phase ${phase.phase}.`);
  }
  if (!(storm.graceSeconds > 0) || storm.graceSeconds >= storm.phases[0].holdSeconds + storm.phases[0].shrinkSeconds) problems.push('Sécurité d’atterrissage invalide.');
  return problems;
}

module.exports = { buildStorm, stormProblems };

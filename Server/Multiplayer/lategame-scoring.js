'use strict';
const { rules: arena } = require('./arena');

/** The Arena's own scale: placement tiers (only with more entrants than the tier) and points per elimination. */
function scoreResult({ placement, eliminations, entrants }) {
  const placementPoints = arena.PLACEMENTS.filter(tier => entrants > tier.placement && placement <= tier.placement)
    .reduce((sum, tier) => sum + tier.points, 0);
  const eliminationPoints = eliminations * arena.ELIMINATION_POINTS;
  return { placementPoints, eliminationPoints, earned: placementPoints + eliminationPoints };
}

module.exports = { scoreResult };

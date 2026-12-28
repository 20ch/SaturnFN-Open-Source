'use strict';
// LateGameTeamManager: who plays with whom. The VPS decides; the host only seats each account on the team the plan names.

/** Groups players by lobby party, in arrival order. `players`: { accountId, partyKey } (null: alone). Parties larger than a team are split. */
function groupsOf(players, teamSize) {
  const byParty = new Map(), groups = [];
  for (const player of players) {
    if (!player.partyKey) { groups.push([player.accountId]); continue; }
    let group = byParty.get(player.partyKey);
    if (!group || group.length >= teamSize) { group = []; byParty.set(player.partyKey, group); groups.push(group); }
    group.push(player.accountId);
  }
  return groups;
}

/** Teams for one match. Largest groups first, each into the emptiest team that fits it, so parties stay whole and teams even out.
 *  Two players alone become two opponents rather than one team with nobody to fight. */
function formTeams(players, { teamSize, minTeams }) {
  const groups = groupsOf(players, teamSize);
  if (teamSize === 1) return groups;
  const total = players.length;
  let count = Math.max(Math.ceil(total / teamSize), groups.length > 1 ? minTeams : 1);
  for (;;) {
    const teams = Array.from({ length: count }, () => []);
    const fits = [...groups].sort((a, b) => b.length - a.length).every(group => {
      const team = teams.filter(candidate => candidate.length + group.length <= teamSize).sort((a, b) => a.length - b.length)[0];
      if (team) team.push(...group);
      return Boolean(team);
    });
    if (fits) return teams.filter(team => team.length);
    ++count; // 2+2 in teams of 3: whole parties need one more team than the head count alone.
  }
}

module.exports = { groupsOf, formTeams };

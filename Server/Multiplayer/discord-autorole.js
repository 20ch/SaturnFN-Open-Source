'use strict';
// Gives every member of the SaturnFN guild the ┃Community role: each newcomer at once (after the rules screen when the
// server has one), and everybody still without it in a sweep of the whole member list at start and every few hours.
// Bots are left alone. Needs the Server Members intent (gateway GUILD_MEMBER_* events and the member list).
const { setTimeout: wait } = require('node:timers/promises');

const COMMUNITY_ROLE = '9000000000097166161';
const SWEEP_MS = 6 * 60 * 60000, REFUSED_MS = 10 * 60000;
// The role route allows about ten changes per ten seconds: a sweep of a few hundred members stays well under it.
const SPACING_MS = 350;
const PAGE = 1000;

function createAutoRole({ api, guild, role = COMMUNITY_ROLE, canSend = () => true, now = Date.now, sleep = wait,
  log = console.log, error = console.error }) {
  // Members who joined but have not accepted the rules screen yet: they get the role when they do.
  const screening = new Set(), adding = new Set();
  let sweeping = false, nextSweep = 0, refusedUntil = 0;

  const eligible = member => member?.user && !member.user.bot && !member.roles?.includes(role);

  async function add(member, reason) {
    const id = member.user.id;
    if (adding.has(id) || now() < refusedUntil) return false;
    adding.add(id);
    const route = `/guilds/${guild}/members/${id}/roles/${role}`;
    try {
      for (let attempt = 0; ; attempt++) {
        try { await api('PUT', route); return true; }
        catch (failure) {
          if (!failure.retryAfter || attempt >= 3) throw failure;
          await sleep(failure.retryAfter * 1000);
        }
      }
    } catch (failure) {
      if (failure.status === 403) {
        refusedUntil = now() + REFUSED_MS;
        error(`Rôle Community refusé (${reason}) : le bot a besoin de « Gérer les rôles » et d’un rôle au-dessus de ${role}.`);
      } else if (failure.status !== 404) error(`Rôle Community pour ${id} : ${failure.message}`);
      return false;
    } finally { adding.delete(id); }
  }

  async function sweep() {
    if (sweeping || !canSend() || now() < Math.max(nextSweep, refusedUntil)) return null;
    sweeping = true;
    const result = { members: 0, added: 0, screening: 0 };
    try {
      const missing = [];
      for (let after = '0'; ;) {
        const page = await api('GET', `/guilds/${guild}/members?limit=${PAGE}&after=${after}`);
        result.members += page.length;
        for (const member of page) {
          if (!eligible(member)) continue;
          if (member.pending) { screening.add(member.user.id); result.screening++; } else missing.push(member);
        }
        if (page.length < PAGE) break;
        after = page[page.length - 1].user.id;
      }
      for (const [index, member] of missing.entries()) {
        if (index) await sleep(SPACING_MS);
        if (await add(member, 'rattrapage')) result.added++;
        else if (now() < refusedUntil) break;
      }
      nextSweep = now() + SWEEP_MS;
      if (result.added || missing.length) log(`Rôle Community : ${result.added}/${missing.length} membres rattrapés sur ${result.members}` +
        `${result.screening ? `, ${result.screening} attendent l’écran des règles` : ''}.`);
      return result;
    } catch (failure) {
      nextSweep = now() + REFUSED_MS;
      if (failure.status === 403) error('Liste des membres refusée : active « Server Members Intent » dans le portail développeur (Bot).');
      else error(`Rattrapage du rôle Community : ${failure.message}`);
      return null;
    } finally { sweeping = false; }
  }

  async function memberAdd(member) {
    if (!eligible(member)) return;
    if (member.pending) { screening.add(member.user.id); return; }
    if (await add(member, 'arrivée')) log(`Rôle Community donné à ${member.user.username ?? member.user.id}.`);
  }

  // Sent when a member passes the rules screen (pending → false), among other changes.
  async function memberUpdate(member) {
    const id = member?.user?.id;
    if (!id || !screening.has(id) || member.pending) return;
    screening.delete(id);
    if (eligible(member) && await add(member, 'règles acceptées')) log(`Rôle Community donné à ${member.user.username ?? id}.`);
  }

  const memberRemove = data => { if (data?.user?.id) screening.delete(data.user.id); };

  return { sweep, memberAdd, memberUpdate, memberRemove, tick: sweep };
}

module.exports = { createAutoRole, COMMUNITY_ROLE, SWEEP_MS, POLL_MS: 5 * 60000 };

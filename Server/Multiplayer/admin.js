'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { AccountStore } = require('./store');
const { hashPassword } = require('./passwords');
const { loadCatalog, loadNames, saturnfnItems, resolveItem, searchCatalog } = require('./cosmetics');
const { gamePaths } = require('./game-profiles');
const { readConfig } = require('./server');
const { SUSPICIOUS } = require('./fair-play');
const { BAN_DAYS, CHECKS, LATEGAME_LABELS, banMessage, sanitizeText } = require('./anti-cheat');

const USAGE = `Administration du service SaturnFN

  saturnfn-admin invite [nombre]          crée 1 à 50 codes d'invitation à usage unique
  saturnfn-admin invites                  liste les codes et qui les a utilisés
  saturnfn-admin discord-invites          liste les codes donnés par le bot Discord : membre, code, compte créé
  saturnfn-admin winterfest               cadeaux Winterfest ouverts depuis Discord, jour par jour
  saturnfn-admin discord-passwords        mots de passe changés avec /reset-password sur Discord (50 derniers)
  saturnfn-admin discord-reset <id>       laisse un membre Discord redemander un code (son code inutilisé est supprimé)
  saturnfn-admin accounts                 liste les comptes
  saturnfn-admin reset-password <compte>  donne un mot de passe temporaire et ferme ses sessions
  saturnfn-admin disable <compte>         bloque un compte et ferme ses sessions
  saturnfn-admin enable <compte>          débloque un compte
  saturnfn-admin backup [dossier]         copie la base (par défaut /var/backups/saturnfn), garde les 14 dernières
  saturnfn-admin vbucks <compte> <montant> ajoute des V-Bucks au compte (identifiant, pseudo ou ID)

Casier (ce que chaque compte possède ; sans rien, un compte a seulement les objets de base) :
  saturnfn-admin locker <compte>           montre ce que le compte possède
  saturnfn-admin locker <compte> full      offre tout le casier en cadeau de SaturnFN, même en jeu
  saturnfn-admin locker <compte> base      retire le casier complet : objets de base + objets donnés
  saturnfn-admin locker <compte> reset     retire tout ce qui a été donné : objets de base uniquement
  saturnfn-admin locker-all                dit si tous les comptes reçoivent le casier complet
  saturnfn-admin locker-all full           offre le casier complet à tous les comptes, et à chaque nouveau compte
  saturnfn-admin locker-all off            les nouveaux comptes n'ont plus que les objets de base (personne ne perd rien)
  saturnfn-admin give <compte> <objet>...  donne des objets, par ex. CID_434_Athena_Commando_F_StealthHonor Pickaxe_ID_138_Gnome
                                           ou par leur nom en jeu entre guillemets, par ex. "Hache Léviathan"
                                           (saturnfn : tous les objets de la Série SaturnFN d’un coup)
  saturnfn-admin take <compte> <objet>...  reprend des objets donnés
  saturnfn-admin search <texte>            cherche un objet par son nom en jeu ou son nom de code (ex. search léviathan)
  saturnfn-admin saturnfn                  liste les objets de la Série SaturnFN (portés depuis d’autres saisons)

Le full locker arrive en cadeau de SaturnFN sans relancer le jeu (en partie, l’écran cadeau peut attendre le retour au lobby).
Hors ligne, le cadeau attend la prochaine connexion. Une commande full répétée ne crée pas de doublon.

Triche (l’hôte d’une partie est le Mac d’un joueur : le VPS ne paie que ce qu’une vraie partie peut rapporter) :
  saturnfn-admin rewards [jours]           récompenses des parties hébergées (7 jours par défaut), rapports réduits d’abord
  saturnfn-admin hosting <compte> [on|off] montre ou change si le compte peut être élu hôte
                                           (off : invité seulement, ou seul contre des bots, et plus aucune récompense)

Bans (le jeu montre son propre écran de ban ; le joueur quitte aussitôt sa partie ; message sur le Discord de l’admin) :
  saturnfn-admin ban <compte> [jours|perm] [raison...]  banni 30 jours par défaut, « perm » pour toujours
  saturnfn-admin unban <compte>            lève les bans en cours du compte
  saturnfn-admin bans [all]                bans en cours (all : aussi les anciens et levés)
  saturnfn-admin cheats [jours]            signalements de l’anti-triche des parties (7 jours par défaut)

LateGame Arena (le VPS ne paie que ce que les jeux des invités confirment ; détail sur le Discord de l’admin) :
  saturnfn-admin lategame [jours]          parties LateGame (2 jours par défaut) : verdict, points, ce qui a été retiré
  saturnfn-admin lategame-match <partie>   tout ce que le VPS a reçu pour une partie (6 premiers caractères suffisent)
  saturnfn-admin lategame-revert <partie>  reprend les points d’une partie payée, à tous ses joueurs
  saturnfn-admin lategame-adjust <compte> <solo|duo> <points> [raison...]  corrige la Hype à la main (points négatifs pour retirer)`;

const REASONS = { kills_over_players: 'plus de kills que de joueurs', kills_too_fast: 'kills trop rapides',
  victory_too_early: 'victoire trop tôt', daily_limit: 'limite du jour atteinte', host_blocked: 'hébergement interdit', banned: 'compte banni' };
const ACTIONS = { ban: 'banni', review: 'à vérifier', ignore: 'déjà banni' };
const plural = (count, word) => `${count} ${word}${count > 1 ? 's' : ''}`;

const PASSWORD_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const stamp = (date = new Date()) => date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const when = time => new Date(time).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Paris' });
const banLine = ban => `${ban.username} (pseudo ${ban.displayName}) : ${ban.expiresAt === null ? 'définitif' : `jusqu’au ${when(ban.expiresAt)}`}, ` +
  `${ban.source === 'anticheat' ? `anti-triche (${CHECKS[ban.reason]?.label ?? ban.reason})` : `admin : ${ban.reason}`}, le ${when(ban.createdAt)}` +
  (ban.liftedAt ? `, levé le ${when(ban.liftedAt)}` : '');

// An item and the name players see, plus its series when it is one of SaturnFN's own.
const itemLine = (template, names) => {
  const name = names.get(template);
  if (!name) return template;
  return `${template}  ${name.fr}${name.en !== name.fr ? ` / ${name.en}` : ''}${name.saturnfn ? '  (Série SaturnFN)' : ''}`;
};

async function run(args, { store, print = console.log, backupDir = '/var/backups/saturnfn', catalog, names } = {}) {
  // The same build data as the game routes; a caller that passes its own catalog also passes its names.
  if (catalog === undefined) { const { data } = gamePaths(); catalog = loadCatalog(data); names ??= loadNames(data); }
  names ??= new Map();
  const label = template => names.has(template) ? `${names.get(template).fr} (${template})` : template;
  const [command, value] = args;
  const items = () => {
    if (!value || args.length < 3) throw new Error(`Indique le compte et au moins un objet : saturnfn-admin ${command} <compte> <objet>...`);
    return args.slice(2).flatMap(item => {
      if (item.toLowerCase() !== 'saturnfn') return [resolveItem(item, catalog, names)];
      const own = saturnfnItems(catalog, names);
      if (!own.length) throw new Error('Aucun objet de la Série SaturnFN sur ce VPS : relance deploy.sh depuis un Mac qui a préparé les ports.');
      return own;
    });
  };
  const lateGameLabel = value => LATEGAME_LABELS[value] ?? value;
  const STATUS = { settled: 'payée', disputed: 'contestée', void: 'sans points', aborted: 'annulée', pending: 'en cours' };
  switch (command) {
    case 'lategame': {
      if (args.length > 2 || !/^\d{1,2}$/.test(value ?? '2') || Number(value ?? 2) < 1 || Number(value ?? 2) > 90)
        throw new Error('Nombre de jours : 1 à 90 (saturnfn-admin lategame [jours]).');
      const days = Number(value ?? 2), matches = store.listLateGameMatches(days);
      print(`Parties LateGame, ${plural(days, 'dernier')} ${days > 1 ? 'jours' : 'jour'} :`);
      if (!matches.length) print('  aucune.');
      for (const match of matches) {
        print(`  ${when(match.startedAt)} ${match.matchId.slice(0, 8)} ${match.format}, hôte ${match.hostName} : ${STATUS[match.status] ?? match.status}` +
          (match.reason ? ` (${lateGameLabel(match.reason)})` : '') + (match.revertedAt ? `, points repris le ${when(Date.parse(match.revertedAt))}` : ''));
        const names = new Map(match.players.map(player => [player.accountId, player.name]));
        for (const result of match.results ?? [])
          print(`    ${names.get(result.accountId)} : ${result.placement === 1 ? "1er" : `${result.placement}ᵉ`}, ${plural(result.kills, 'kill')}, +${result.earned}` +
            (Number.isInteger(result.delta) ? ` (Hype ${result.delta >= 0 ? '+' : ''}${result.delta})` : '') + (result.forfeit ? ', par abandon' : ''));
        if (match.flags.length) print(`    à vérifier : ${match.flags.map(lateGameLabel).join(' ; ')}`);
      }
      return;
    }
    case 'lategame-match': {
      if (!value || args.length > 2) throw new Error('Indique la partie : saturnfn-admin lategame-match <partie>');
      const match = store.findLateGameMatch(value);
      const names = new Map(store.listLateGameMatches(3650).find(entry => entry.matchId === match.matchId)?.players.map(player => [player.accountId, player.name]) ?? []);
      const name = accountId => names.get(accountId) ?? accountId.slice(0, 8);
      const offset = time => `+${Math.round((time - match.startedAt) / 1000)} s`;
      print(`Partie ${match.matchId} (LateGame ${match.format}), lancée le ${when(match.startedAt)}, hôte ${name(match.hostId)}`);
      print(`  verdict : ${STATUS[match.status] ?? match.status}${match.reason ? `, ${lateGameLabel(match.reason)}` : ''}${match.revertedAt ? ', points repris' : ''}`);
      print(`  équipes : ${match.roster.map(player => `${name(player.accountId)} (${player.team})`).join(', ')}`);
      if (match.flags.length) print(`  à vérifier : ${match.flags.map(lateGameLabel).join(' ; ')}`);
      for (const result of match.results ?? []) print(`  ${name(result.accountId)} : ${result.placement === 1 ? "1er" : `${result.placement}ᵉ`}, ${plural(result.kills, 'kill')}, +${result.earned}`);
      for (const [accountId, departure] of store.lateGameDepartures(match.matchId))
        print(`  départ : ${name(accountId)} à ${offset(departure.leftAt)} (${departure.cause})`);
      print('  rapports reçus :');
      for (const entry of store.lateGameReportLog(match.matchId))
        print(`    ${offset(entry.receivedAt)} ${name(entry.reporterId)}${entry.reporterId === match.hostId ? ' (hôte)' : ''}${entry.report.final ? ' FINAL' : ''} : ` +
          entry.report.players.map(row => `${name(row.account)} ${row.kills}k/${row.place || '-'}`).join(', '));
      if (match.evidence) print(`  preuves : ${JSON.stringify(match.evidence)}`);
      return;
    }
    case 'lategame-revert': {
      if (!value || args.length > 2) throw new Error('Indique la partie : saturnfn-admin lategame-revert <partie>');
      const match = store.findLateGameMatch(value);
      const results = store.transaction(() => {
        const reverted = store.revertLateGameMatch(match.matchId);
        if (reverted) store.queueModeration('lategame', { event: 'reverted', matchId: match.matchId, format: match.format,
          results: reverted.map(result => ({ name: result.accountId.slice(0, 8), placement: result.placement, kills: result.kills, earned: result.earned })) });
        return reverted;
      });
      print(results ? `Partie ${match.matchId.slice(0, 8)} : points repris à ${plural(results.length, 'joueur')}.`
        : `Partie ${match.matchId.slice(0, 8)} : rien à reprendre (${match.revertedAt ? 'déjà reprise' : STATUS[match.status] ?? match.status}).`);
      return;
    }
    case 'lategame-adjust': {
      if (!value || !['solo', 'duo'].includes(args[2]) || !/^-?\d{1,6}$/.test(args[3] ?? ''))
        throw new Error('saturnfn-admin lategame-adjust <compte> <solo|duo> <points> [raison...]');
      const account = store.findAccount(value), points = Number(args[3]), reason = sanitizeText(args.slice(4).join(' '), 160) || 'correction de l’admin';
      const hype = store.transaction(() => {
        const updated = store.adjustLateGameHype(account.accountId, args[2], points, reason);
        store.queueModeration('lategame', { event: 'adjusted', format: args[2], accountId: account.accountId, displayName: account.displayName, points, note: reason });
        return updated;
      });
      print(`${account.username} (pseudo ${account.displayName}) : LateGame ${args[2]} ${points > 0 ? '+' : ''}${points}, Hype maintenant ${hype}.`);
      return;
    }
    case 'vbucks': {
      if (args.length !== 3 || !value || !/^[0-9]+$/.test(args[2]))
        throw new Error('Indique le compte et un montant entier positif : saturnfn-admin vbucks <compte> <montant>');
      const grant = store.grantVbucks(value, Number(args[2]));
      print(`${value} : +${grant.amount} V-Bucks, ajout gardé pour la prochaine mise à jour du profil en jeu.`);
      return;
    }
    case 'locker': {
      if (!value) throw new Error('Indique le compte : saturnfn-admin locker <compte> [full|base|reset]');
      if (args[2] === 'reset') {
        store.resetLocker(value);
        print(`${value} : casier remis aux objets de base uniquement. Full locker, objets donnés et cadeaux de casier retirés.`);
        return;
      }
      if (args[2] === 'full' || args[2] === 'base') {
        const changed = store.setFullLocker(value, args[2] === 'full');
        print(args[2] === 'full' ? (changed ? `${value} : casier complet offert par SaturnFN. Cadeau envoyé en jeu, ou gardé pour sa prochaine connexion.`
          : `${value} : casier complet déjà débloqué, aucun nouveau cadeau.`) : `${value} : objets de base et objets donnés seulement.`);
        return;
      }
      if (args[2] !== undefined) throw new Error('Choix possibles : saturnfn-admin locker <compte> full ou base ou reset');
      const locker = store.locker(store.accountIdOf(value));
      print(locker.fullLocker ? `${value} : casier complet (tous les objets du build).` : `${value} : objets de base + ${locker.items.length} objet${locker.items.length > 1 ? 's' : ''} donné${locker.items.length > 1 ? 's' : ''}.`);
      for (const item of locker.items) print(`  ${item}`);
      if (locker.fullLocker && locker.items.length) print(`  (${locker.items.length} objets donnés gardés pour un retour à « base »)`);
      return;
    }
    case 'locker-all': {
      if (value === undefined) {
        print(store.fullLockerForEveryone() ? 'Tous les comptes, nouveaux compris, ont le casier complet.'
          : 'Casier complet seulement pour les comptes à qui il a été offert.');
        return;
      }
      if (value !== 'full' && value !== 'off') throw new Error('Choix possibles : saturnfn-admin locker-all full ou off');
      if (value === 'off') {
        store.setFullLockerForEveryone(false);
        print('Les nouveaux comptes n’ont plus que les objets de base. Les casiers déjà offerts sont gardés.');
        return;
      }
      const granted = store.setFullLockerForEveryone(true);
      print(`Casier complet offert à ${granted} compte${granted > 1 ? 's' : ''} (cadeau en jeu, ou à la prochaine connexion). Chaque nouveau compte le reçoit aussi.`);
      return;
    }
    case 'give': {
      const added = store.grantItems(value, items());
      print(added.length ? `Donné à ${value} : ${added.map(label).join(', ')}` : `${value} possédait déjà ces objets.`);
      return;
    }
    case 'take': {
      const removed = store.revokeItems(value, items());
      print(removed.length ? `Repris à ${value} : ${removed.map(label).join(', ')}` : `${value} n’avait pas reçu ces objets (les objets de base ne se reprennent pas).`);
      return;
    }
    case 'search': {
      if (!catalog) throw new Error('Liste des objets absente sur ce VPS : relance deploy.sh depuis le Mac (il copie Saved/Lobby/cosmetics.json).');
      const text = args.slice(1).join(' ');
      if (!text.trim()) throw new Error('Indique un texte : saturnfn-admin search <texte>');
      const found = searchCatalog(catalog, text, 40, names);
      if (!found.length) print('Aucun objet trouvé.');
      for (const item of found) print(itemLine(item, names));
      if (found.length === 40) print('(40 premiers résultats : précise ta recherche)');
      return;
    }
    case 'saturnfn': {
      const own = saturnfnItems(catalog, names);
      if (!own.length) { print('Aucun objet de la Série SaturnFN sur ce VPS : relance deploy.sh depuis un Mac qui a préparé les ports.'); return; }
      print(`Série SaturnFN : ${own.length} objet${own.length > 1 ? 's' : ''}. Donne-les avec : saturnfn-admin give <compte> saturnfn (ou un seul par son nom).`);
      for (const item of own) print(`  ${itemLine(item, names)}`);
      return;
    }
    case 'invite': {
      const count = value === undefined ? 1 : Number(value);
      if (!Number.isInteger(count) || count < 1 || count > 50) throw new Error('Nombre de codes : 1 à 50.');
      for (let i = 0; i < count; i++) print(store.createInvite());
      return;
    }
    case 'invites':
      for (const invite of store.listInvites()) {
        const state = invite.discord?.revokedAt ? 'révoqué' : invite.usedBy ? `utilisé par ${invite.usedBy} le ${invite.usedAt}` : invite.usedAt ? `utilisé le ${invite.usedAt} (compte supprimé)` : 'libre';
        print(`${invite.code}  ${state}${invite.discord ? `  Discord ${invite.discord.name || '?'} (${invite.discord.id})` : ''}`);
      }
      return;
    case 'winterfest': {
      const claims = store.winterfestClaims();
      if (!claims.length) print('Aucun cadeau Winterfest ouvert.');
      for (const claim of claims) print(`${claim.day}  ${claim.username ?? '?'}  Discord ${claim.discordId}  ` +
        (claim.reward.kind === 'vbucks' ? `${claim.reward.amount} V-Bucks${claim.reward.alreadyOwned ? ` (avait déjà ${claim.reward.alreadyOwned})` : ''}` : claim.reward.name));
      return;
    }
    case 'discord-passwords': {
      const resets = store.discordPasswordResets();
      if (!resets.length) print('Aucun mot de passe changé depuis Discord.');
      for (const reset of resets) print(`${new Date(reset.resetAt).toISOString()}  ${reset.username ?? '?'}  Discord ${reset.discordId}`);
      return;
    }
    case 'discord-invites': {
      const list = store.listDiscordInvites();
      if (!list.length) print('Aucun code demandé au bot Discord.');
      for (const invite of list) {
        const state = invite.revokedAt ? `révoqué le ${new Date(invite.revokedAt).toISOString()}`
          : invite.usedAt ? `compte ${invite.account?.username ?? '(supprimé)'}${invite.banned ? ' (banni)' : invite.disabled ? ' (bloqué)' : ''}` : 'pas encore utilisé';
        print(`${invite.discordId}  ${invite.discordName || '?'}  ${invite.code}  ${state}  donné le ${new Date(invite.createdAt).toISOString()}` +
          (invite.sentCount > 1 ? `  envoyé ${invite.sentCount} fois` : ''));
      }
      return;
    }
    case 'discord-reset': {
      if (!value || args.length > 2) throw new Error('Indique l’identifiant Discord du membre : saturnfn-admin discord-reset <id>');
      const removed = store.resetDiscordInvite(value);
      if (!removed) { print(`Aucun code donné par le bot à ${value}.`); return; }
      print(removed.account ? `${value} peut redemander un code ; ${removed.code} reste lié au compte ${removed.account.username}.`
        : `${value} peut redemander un code ; ${removed.code} est supprimé.`);
      return;
    }
    case 'accounts':
      for (const account of store.listAccounts()) print(`${account.username}  pseudo=${account.displayName}  ${account.status}  créé le ${account.createdAt}  id=${account.accountId}` +
        (account.hostingBlocked ? '  hébergement interdit' : ''));
      return;
    case 'hosting': {
      if (!value || args.length > 3) throw new Error('Indique le compte : saturnfn-admin hosting <compte> [on|off]');
      if (args[2] === undefined) {
        print(store.hostingBlocked([store.accountIdOf(value)]).size ? `${value} : hébergement interdit, joue seulement comme invité (ou seul contre des bots, sans récompense).`
          : `${value} : peut héberger.`);
        return;
      }
      if (!['on', 'off'].includes(args[2])) throw new Error('Choix possibles : saturnfn-admin hosting <compte> on ou off');
      store.setHosting(value, args[2] === 'on');
      print(args[2] === 'on' ? `${value} : peut de nouveau être élu hôte.`
        : `${value} : ne sera plus élu hôte d’une partie avec d’autres joueurs, et ses propres rapports ne rapportent plus rien (la partie en cours continue).`);
      return;
    }
    case 'rewards': {
      if (args.length > 2 || !/^\d{1,2}$/.test(value ?? '7') || Number(value ?? 7) < 1 || Number(value ?? 7) > 90)
        throw new Error('Nombre de jours : 1 à 90 (saturnfn-admin rewards [jours]).');
      const days = Number(value ?? 7);
      const suspicious = entry => Object.entries(entry.flags).reduce((sum, [flag, count]) => sum + (SUSPICIOUS.has(flag) ? count : 0), 0);
      const summary = store.rewardSummary(days).sort((a, b) => suspicious(b) - suspicious(a) || b.vbucks - a.vbucks);
      print(`Parties hébergées, ${plural(days, 'dernier')} ${days > 1 ? 'jours' : 'jour'} (UTC), rapports réduits d’abord :`);
      if (!summary.length) print('  aucune récompense de partie.');
      for (const entry of summary) {
        print(`${entry.username} (pseudo ${entry.displayName}) : ${plural(entry.matches, 'partie')}, ${entry.reportedKills} kills déclarés, ` +
          `${entry.paidKills} payés, ${plural(entry.wins, 'victoire')} payée${entry.wins > 1 ? 's' : ''}, ${entry.vbucks} V-Bucks` +
          (entry.hostingBlocked ? ', hébergement interdit' : ''));
        const reasons = Object.entries(entry.flags).map(([flag, count]) => `${REASONS[flag] ?? flag} ×${count}`);
        if (reasons.length) print(`  réduit : ${reasons.join(', ')}`);
      }
      return;
    }
    case 'ban': {
      if (!value) throw new Error('Indique le compte : saturnfn-admin ban <compte> [jours|perm] [raison...]');
      const length = args[2] ?? String(BAN_DAYS);
      if (length !== 'perm' && (!/^\d{1,4}$/.test(length) || Number(length) < 1 || Number(length) > 3650))
        throw new Error('Durée : un nombre de jours de 1 à 3650, ou perm (saturnfn-admin ban <compte> [jours|perm] [raison...]).');
      const account = store.findAccount(value), reason = sanitizeText(args.slice(3).join(' '), 160) || 'triche';
      const ban = store.transaction(() => {
        const created = store.ban(account.accountId, { days: length === 'perm' ? null : Number(length), reason, source: 'admin' });
        store.queueModeration('ban', { accountId: account.accountId, displayName: account.displayName, reason,
          expiresAt: created.expiresAt, days: length === 'perm' ? null : Number(length) });
        return created;
      });
      print(`${account.username} (pseudo ${account.displayName}) : banni ${ban.expiresAt === null ? 'définitivement' : `jusqu’au ${when(ban.expiresAt)}`}.`);
      print(`  En jeu : « ${banMessage(ban)} ». Le service le retire de sa partie dans la seconde.`);
      return;
    }
    case 'unban': {
      if (!value || args.length > 2) throw new Error('Indique le compte : saturnfn-admin unban <compte>');
      const account = store.findAccount(value);
      const lifted = store.transaction(() => {
        const count = store.unban(account.accountId, 'admin');
        if (count) store.queueModeration('unban', { accountId: account.accountId, displayName: account.displayName, reason: 'levé par l’admin' });
        return count;
      });
      print(lifted ? `${account.username} (pseudo ${account.displayName}) : débanni, peut rejouer tout de suite.` : `${account.username} n’avait pas de ban en cours.`);
      return;
    }
    case 'bans': {
      if (args.length > 2 || (value !== undefined && value !== 'all')) throw new Error('saturnfn-admin bans [all]');
      const bans = store.listBans({ all: value === 'all' });
      print(value === 'all' ? 'Tous les bans (200 derniers) :' : 'Bans en cours :');
      if (!bans.length) print('  aucun.');
      for (const ban of bans) print(`  ${banLine(ban)}`);
      return;
    }
    case 'cheats': {
      if (args.length > 2 || !/^\d{1,2}$/.test(value ?? '7') || Number(value ?? 7) < 1 || Number(value ?? 7) > 90)
        throw new Error('Nombre de jours : 1 à 90 (saturnfn-admin cheats [jours]).');
      const days = Number(value ?? 7), reports = store.cheatReports(days);
      print(`Signalements de l’anti-triche, ${plural(days, 'dernier')} ${days > 1 ? 'jours' : 'jour'} :`);
      if (!reports.length) print('  aucun.');
      for (const report of reports) {
        print(`  ${when(report.createdAt)} ${report.accused} : ${CHECKS[report.check]?.label ?? report.check}, ${report.verdict === 'cheat' ? 'triche' : 'suspicion'} ` +
          `signalée par ${report.reporter === report.accused ? 'son propre Mac' : `l’hôte ${report.reporter}`} → ${ACTIONS[report.action] ?? report.action}` +
          ` (partie ${report.matchId.slice(0, 8)})`);
        const evidence = Object.entries(report.details.evidence ?? {}).map(([key, number]) => `${key}=${number}`).join(' ');
        if (report.details.detail || evidence) print(`    ${[report.details.detail, evidence].filter(Boolean).join(' · ')}`);
      }
      return;
    }
    case 'reset-password': {
      if (!value) throw new Error('Indique le compte : saturnfn-admin reset-password <compte>');
      const password = Array.from({ length: 16 }, () => PASSWORD_ALPHABET[crypto.randomInt(PASSWORD_ALPHABET.length)]).join('');
      store.setPassword(value, await hashPassword(password));
      print(`Mot de passe temporaire de ${value} : ${password}`);
      return;
    }
    case 'disable': case 'enable':
      if (!value) throw new Error(`Indique le compte : saturnfn-admin ${command} <compte>`);
      store.setStatus(value, command === 'disable' ? 'disabled' : 'active');
      print(`${value} : ${command === 'disable' ? 'désactivé' : 'réactivé'}.`);
      return;
    case 'backup': {
      const dir = value || backupDir;
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const target = path.join(dir, `saturnfn-${stamp()}.db`);
      store.backup(target);
      const old = fs.readdirSync(dir).filter(name => /^saturnfn-\d{8}-\d{6}\.db$/.test(name)).sort().slice(0, -14);
      for (const name of old) fs.rmSync(path.join(dir, name));
      print(`Sauvegarde : ${target}`);
      return;
    }
    default:
      print(USAGE);
      if (command && command !== 'help') throw new Error(`Commande inconnue : ${command}`);
  }
}

if (require.main === module) {
  let store;
  (async () => {
    store = new AccountStore(readConfig().database);
    await run(process.argv.slice(2), { store });
  })().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => store?.close());
}

module.exports = { run };

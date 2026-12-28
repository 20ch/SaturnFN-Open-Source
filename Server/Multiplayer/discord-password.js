'use strict';
// /reset-password: a member whose Discord created their SaturnFN account (an invite code from the bot) chooses a new password
// in a form only they see. The account service (POST /internal/discord/password) checks the link, keeps one reset per 24 hours
// per member and per account, hashes the password and closes every session. Nothing here is ever posted publicly.
const { PANEL_CHANNEL } = require('./discord-invites');

const EPHEMERAL = 1 << 6;
const COMMAND = 'reset-password', SUBMIT = 'password:submit';
const COLORS = { done: 0x2ecc71, nope: 0x5d6d7e, error: 0xe74c3c };
const MIN = 8, MAX = 128;

/** Account commands registered on the SaturnFN guild. */
const COMMANDS = [{
  name: COMMAND, type: 1, contexts: [0], integration_types: [0],
  description: 'Choose a new password for your SaturnFN account (once every 24 hours)',
  description_localizations: { fr: 'Choisis un nouveau mot de passe pour ton compte SaturnFN (une fois toutes les 24 heures)' },
}, {
  name: 'pseudo', type: 1, contexts: [0], integration_types: [0],
  description: 'Change your SaturnFN display name (first change free)',
  description_localizations: { fr: 'Change ton pseudo SaturnFN (premier changement gratuit)' },
  options: [{ name: 'pseudo', type: 3, required: true, min_length: 3, max_length: 16,
    description: 'New display name (letters A-Z, numbers, _ or -)',
    description_localizations: { fr: 'Nouveau pseudo (lettres A-Z, chiffres, _ ou -)' } }],
}];

const at = (time, style = 'R') => `<t:${Math.floor(time / 1000)}:${style}>`;
const embed = (color, title, description) => ({ embeds: [{ color, title, description }], flags: EPHEMERAL, allowed_mentions: { parse: [] } });
const label = (text, description, component) => ({ type: 18, label: text, description, component });
const input = id => ({ type: 4, custom_id: id, style: 1, min_length: MIN, max_length: MAX, required: true });

function formModal(account) {
  return {
    custom_id: SUBMIT,
    title: account?.username ? `New password · ${account.username}`.slice(0, 45) : 'New SaturnFN password',
    components: [
      label('New password', `${MIN} to ${MAX} characters. Only you can see this form.`, input('password')),
      label('Type it again', 'Same password, to be sure.', input('confirm')),
    ],
  };
}

function readPasswords(components = []) {
  const inputs = components.flatMap(component => component.component ? [component.component] : component.components || []);
  // Never trimmed: a space can be part of a password.
  const value = id => String(inputs.find(item => item.custom_id === id)?.value ?? '');
  return { password: value('password'), confirm: value('confirm') };
}

/** The private answer for a service result (or a local refusal). */
function resultMessage(result, inviteChannel = PANEL_CHANNEL) {
  const name = result.account?.username ? `**${result.account.username}**` : 'your account';
  switch (result.status) {
    case 'reset':
      return embed(COLORS.done, '🔑 Password changed', [
        `The password of ${name} has been changed.`,
        '',
        '• You are signed out everywhere: sign in again in the launcher with your username and the new password',
        `• Next reset possible ${at(result.nextAt)}`,
        '• Didn\'t do this? Tell the staff right away.'].join('\n'));
    case 'cooldown':
      return embed(COLORS.nope, '⏳ Not yet', `The password of ${name} was already reset in the last 24 hours.\n\n` +
        `You can reset it again ${at(result.nextAt)} (${at(result.nextAt, 'f')}).`);
    case 'not_linked':
      return embed(COLORS.nope, '🔗 No linked account',
        `Your Discord isn't linked to a SaturnFN account. Accounts are linked when they're created with an invite code from <#${inviteChannel}>.\n\n` +
        'Created yours another way? Ask the staff to reset your password.');
    case 'blocked':
      return embed(COLORS.nope, '🚫 Not available', `${name[0].toUpperCase()}${name.slice(1)} is banned or disabled: its password can't be reset from Discord. Ask the staff.`);
    case 'invalid_password':
      return embed(COLORS.nope, '✏️ Invalid password', `Your password must be ${MIN} to ${MAX} characters. Run /${COMMAND} again.`);
    case 'mismatch':
      return embed(COLORS.nope, '✏️ The two passwords differ', `Nothing was changed. Run /${COMMAND} again and type the same password twice.`);
    case 'busy':
      return embed(COLORS.nope, '⏳ One moment', 'Your password is already being changed.');
    default:
      return embed(COLORS.error, '😵 Something went wrong', 'Nothing was changed. Try again in a minute.');
  }
}

function renameReply({ status, displayName, remaining }, fr) {
  const balance = fr ? `Changements restants : ${remaining}.` : `Changes left: ${remaining}.`;
  switch (status) {
    case 'renamed': return fr
      ? `Ton pseudo SaturnFN est maintenant \`${displayName}\`. Ton identifiant de connexion reste le même. ${balance}`
      : `Your SaturnFN display name is now \`${displayName}\`. Your login stays the same. ${balance}`;
    case 'no_renames': return fr
      ? 'Tu as utilisé tous tes changements de pseudo. Pack de 3 pour 5 € sur <https://saturnfn.invalid/shop/>.'
      : 'You have no name changes left. Get 3 for €5 at <https://saturnfn.invalid/shop/>.';
    case 'unchanged': return (fr ? 'Tu utilises déjà ce pseudo. ' : 'You already use that name. ') + balance;
    case 'not_linked': return fr ? 'Aucun compte SaturnFN lié à ton Discord.' : 'No SaturnFN account linked to your Discord.';
    case 'blocked': return fr ? 'Ce compte est suspendu ou désactivé.' : 'This account is banned or disabled.';
    case 'display_name_taken': return fr ? 'Ce pseudo est déjà pris.' : 'That name is taken.';
    case 'invalid_display_name': return fr ? 'Utilise 3 à 16 caractères (A-Z, a-z, 0-9, _ ou -).' : 'Use 3–16 characters (A-Z, a-z, 0-9, _ or -).';
    default: return fr ? 'Impossible de confirmer le changement. Vérifie ton profil.' : 'Could not confirm the change. Check your profile.';
  }
}

function createPasswordService({ url, key, fetchImpl = fetch, timeoutMs = 2000 }) {
  const call = async (body, timeout, action = 'password') => {
    const response = await fetchImpl(`${url}/internal/discord/${action}`, { method: 'POST', signal: AbortSignal.timeout(timeout),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': 'saturnfn-discord-bot' },
      body: JSON.stringify(body) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) { const error = new Error(`${action} : ${response.status} ${payload.error ?? ''}`.trim()); error.status = response.status; throw error; }
    return payload;
  };
  return {
    rename: (discordId, displayName) => call({ discordId, displayName }, timeoutMs, 'rename'),
    // Before the form: Discord waits 3 seconds for it, so this check is short.
    check: discordId => call({ discordId }, timeoutMs),
    // scrypt on the service side: more time.
    reset: (discordId, password) => call({ discordId, password }, timeoutMs * 4),
  };
}

function createPasswordController({ api, guild, service, inviteChannel = PANEL_CHANNEL, log = console.log }) {
  const pending = new Set();

  /** Replaces every command of the application: register both guild commands together. */
  async function register(applicationId) {
    await api('PUT', `/applications/${applicationId}/commands`, []);
    await api('PUT', `/applications/${applicationId}/guilds/${guild}/commands`, COMMANDS);
    log(`Commandes Discord : /${COMMAND} et /pseudo enregistrées, anciennes commandes globales supprimées.`);
  }

  async function interaction(event) {
    const command = event.type === 2 && event.data?.name === COMMAND, submit = event.type === 5 && event.data?.custom_id === SUBMIT;
    const rename = event.type === 2 && event.data?.name === 'pseudo';
    if (!command && !submit && !rename) return false;
    const respond = body => api('POST', `/interactions/${event.id}/${event.token}/callback`, body);
    const finish = body => api('PATCH', `/webhooks/${event.application_id}/${event.token}/messages/@original`, body);
    const user = event.member?.user;
    try {
      if (rename) {
        if (event.guild_id !== guild || !user?.id || user.bot) return false;
        await respond({ type: 5, data: { flags: EPHEMERAL } });
        const name = event.data.options?.find(option => option.name === 'pseudo')?.value;
        let result;
        try { result = await service.rename(user.id, name); }
        catch { result = { status: 'error' }; }
        await finish({ content: renameReply(result, event.locale === 'fr'), allowed_mentions: { parse: [] } });
        return true;
      }
      if (event.guild_id !== guild || !user?.id || user.bot) { await respond({ type: 4, data: resultMessage({ status: 'error' }, inviteChannel) }); return true; }
      if (pending.has(user.id)) { await respond({ type: 4, data: resultMessage({ status: 'busy' }, inviteChannel) }); return true; }
      if (command) {
        let check = null;
        try { check = await service.check(user.id); }
        catch (error) { log('Service de mot de passe Discord indisponible.'); }
        // Unreachable service: the form opens anyway, the reset checks everything again.
        if (check && check.status !== 'ready') { await respond({ type: 4, data: resultMessage(check, inviteChannel) }); return true; }
        await respond({ type: 9, data: formModal(check?.account) });
        return true;
      }
      const { password, confirm } = readPasswords(event.data.components);
      const length = [...password].length;
      if (length < MIN || length > MAX) { await respond({ type: 4, data: resultMessage({ status: 'invalid_password' }, inviteChannel) }); return true; }
      if (password !== confirm) { await respond({ type: 4, data: resultMessage({ status: 'mismatch' }, inviteChannel) }); return true; }
      pending.add(user.id);
      try {
        await respond({ type: 5, data: { flags: EPHEMERAL } });
        let result;
        try { result = await service.reset(user.id, password); }
        catch (error) { log('Service de mot de passe Discord indisponible.'); result = { status: 'error' }; }
        log(result.status === 'reset' ? 'Discord : mot de passe modifié.' : 'Discord : mot de passe inchangé.');
        const { flags, ...message } = resultMessage(result, inviteChannel);
        await finish(message);
      } finally { pending.delete(user.id); }
    } catch (error) { log('Échec de la commande de compte Discord.'); }
    return true;
  }

  return { register, interaction };
}

module.exports = { COMMAND, COMMANDS, SUBMIT, formModal, readPasswords, resultMessage, createPasswordService, createPasswordController };

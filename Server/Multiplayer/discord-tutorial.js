'use strict';
// One public getting-started guide. Extra button replies are private so the tutorial channel stays readable.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TUTORIAL_CHANNEL = '9000000000002801795';
const INVITE_CHANNEL = '9000000000047593572', DOWNLOAD_CHANNEL = '9000000000074678536', BUGS_CHANNEL = '9000000000092888027';
const SITE = 'https://saturnfn.invalid';
const POLL_MS = 60000, REFUSED_MS = 10 * 60000;
const IS_COMPONENTS_V2 = 1 << 15, EPHEMERAL = 1 << 6;
const RUNTIME_APP = '$HOME/Library/Application Support/SaturnFN/engine/Saved/Lobby/Runtime/FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app';
const RUNTIME_BINARY = `${RUNTIME_APP}/Contents/MacOS/FortniteClient-Mac-Shipping`;
const ID = { commands: 'tutorial:commands', help: 'tutorial:help' };
const text = content => ({ type: 10, content });
const separator = () => ({ type: 14, divider: true, spacing: 1 });
const row = (...components) => ({ type: 1, components });
const link = (label, url) => ({ type: 2, style: 5, label, url });
const button = (label, custom_id) => ({ type: 2, style: 2, label, custom_id });
const shell = commands => '```bash\n' + commands + '\n```';
const message = components => ({ flags: IS_COMPONENTS_V2, allowed_mentions: { parse: [] },
  components: [{ type: 17, accent_color: 0x5865f2, components }] });
const channelUrl = (guild, channel) => `https://discord.com/channels/${guild}/${channel}`;

function tutorialMessage({ guild = '9000000000030621040', inviteChannel = INVITE_CHANNEL } = {}) {
  return message([
    text('# 🪐 SaturnFN — play on Mac from A to Z\nFortnite Chapter 2 · Season 3 · **13.40 (Mac)**\nFollow these steps in order. Use the buttons for detailed commands and troubleshooting.'),
    separator(),
    text('## 1 · Download and install\nYou need an **Intel or Apple Silicon Mac**, Internet access and enough free space for the game and its setup. Download the launcher from **' + SITE + '** or <#' + DOWNLOAD_CHANNEL + '>. Open the **.dmg**, drag **SaturnFN into Applications**, then eject the disk image. Launch SaturnFN from Applications.'),
    text('## 2 · Allow the launcher if macOS blocks it\nTry opening the app, then go to **System Settings → Privacy & Security → Open Anyway**. If needed, open **Terminal** using ⌘ + Space, paste this block and press Enter:\n' + shell('xattr -dr com.apple.quarantine "/Applications/SaturnFN.app"\nchmod +x "/Applications/SaturnFN.app/Contents/MacOS/SaturnFN"\nopen "/Applications/SaturnFN.app"') + '\nThese commands remove quarantine from this app and make its executable runnable. Use the copy from the official website.'),
    text('## 3 · Get an account\nRead the server rules and allow DMs from this server. In <#' + inviteChannel + '>, click **Request an invite code**, complete the form and check your DMs. In the launcher, choose **I have an invitation code**, pick a username and password, paste your code, then sign in. Each code creates one account; keep it private. Already have an account? Sign in directly.'),
    text('## 4 · Install Fortnite and Rosetta\nIn **Library**, download the game if offered, or click **I already have the game** and select your **13.40-CL-14190742-Mac** folder containing **FortniteGame**. A Windows build will not work. Keep this folder in place, then go to **Settings → Game installation → Prepare game** and wait until it finishes.\nOn **Apple Silicon only**, install Rosetta if prompted: **Settings → Game installation → Install Rosetta**, or use Terminal:\n' + shell('sudo /usr/sbin/softwareupdate --install-rosetta') + '\nRead and accept the license shown. Your administrator password stays invisible while you type it; press Enter to confirm.'),
    text('## 5 · Fix game permissions if needed\nAfter preparation (**Settings → Game installation → Verify and prepare → Prepare game**), quit the game and paste:\n' + shell('chmod +x "' + RUNTIME_BINARY + '"\nxattr -drs com.apple.quarantine "' + RUNTIME_APP + '"') + '\n**$HOME** automatically replaces `/Users/your_name`: no edits needed. Keep the quotation marks. If the path is missing, finish step 4 first. The **Detailed commands** button explains errors and engine quarantine.'),
    text('## 6 · Play\nRelaunch SaturnFN, click **Play** and wait: the first launch with Rosetta may take several minutes. In the lobby, choose your mode and start matchmaking. **Keep the launcher open throughout the match**; you can minimize it. To play together, add your friends and form a party in the game.'),
    separator(),
    row(link('Download SaturnFN', SITE), link('Get an invite code', channelUrl(guild, inviteChannel))),
    row(button('🖥️ Detailed commands', ID.commands), button('🛠️ Troubleshooting', ID.help), link('Report a problem', channelUrl(guild, BUGS_CHANNEL))),
    text('-# Button replies are visible only to you. There is no need to disable macOS protections system-wide.'),
  ]);
}

function commandsMessage() {
  return message([
    text('# 🖥️ macOS commands — how to use them\nOpen **Terminal** using ⌘ + Space. Copy the commands from each block, paste them and press **Enter**. A command that finishes without a message has usually succeeded.'),
    text('## A · Launcher in Applications\nQuit SaturnFN, then run:\n' + shell('xattr -dr com.apple.quarantine "/Applications/SaturnFN.app"\nchmod +x "/Applications/SaturnFN.app/Contents/MacOS/SaturnFN"\nopen "/Applications/SaturnFN.app"') + '\n`xattr -d` removes only the quarantine attribute; `-r` applies it recursively within this app. `chmod +x` makes its executable runnable. If the path is missing, drag the app from the DMG into Applications first. If access to this app is denied, an administrator can rerun the affected command with `sudo` in front; the password will not appear while typing.'),
    separator(),
    text('## B · Rosetta — Apple Silicon only\nIf the launcher reports that Rosetta is missing:\n' + shell('sudo /usr/sbin/softwareupdate --install-rosetta') + '\nEnter your administrator password, confirm, then follow the license prompt. Skip this step on an Intel Mac.'),
    text('## C · Engine and game — after preparation\nQuit Fortnite and SaturnFN before running these commands. The engine must already be installed and the game prepared.\nRemove engine quarantine without following its links into the imported build:\n' + shell('xattr -drs com.apple.quarantine "$HOME/Library/Application Support/SaturnFN/engine"') + '\nMake the actual game executable runnable:\n' + shell('chmod +x "' + RUNTIME_BINARY + '"') + '\nRemove quarantine from the game app bundle:\n' + shell('xattr -drs com.apple.quarantine "' + RUNTIME_APP + '"') + '\n`-s` acts on symbolic links themselves. These commands target only SaturnFN. Relaunch the game using **Play** in the launcher.'),
    text('## D · Check the path\n' + shell('ls -l "' + RUNTIME_BINARY + '"') + '\nThe `x` permission letters mean the file is executable. **No such file or directory**: finish importing and preparing the game; do not create a dummy Runtime folder. **No such xattr: com.apple.quarantine**: the attribute is already absent. **Permission denied / Operation not permitted**: see Troubleshooting.\n`$HOME` automatically selects your account, even if your username is not `ar`. Keep the spaces and quotation marks. Use these repairs when something is blocked, not before every match.'),
  ]);
}

function helpMessage() {
  return message([
    text('# 🛠️ SaturnFN troubleshooting\nBefore trying again, quit Fortnite and then the launcher; relaunch SaturnFN from **Applications**.'),
    separator(),
    text('## “App is damaged” / “unidentified developer”\nRepeat step 2 of the guide. Download a fresh official copy if the problem persists. Fix **an invalid signature** by reinstalling the official launcher; do not manually re-sign it.'),
    text('## “No such file or directory”\nFor `/Applications/SaturnFN.app`, copy the app out of the DMG first. For the `engine/.../Runtime` path, import the correct build, then use **Settings → Game installation → Verify and prepare → Prepare game**. The launcher generates the Runtime; it does not exist before preparation.'),
    text('## “Permission denied” / “Operation not permitted”\nCheck the path and quotation marks, then run the guide’s `chmod +x` command on the exact executable. If the build folder is no longer accessible, select it again under **Settings → Fortnite folder → Choose folder**. Allow access if macOS asks for it. For an app in Applications owned by another user, ask an administrator; do not use `chmod 777`.'),
    text('## “No such xattr: com.apple.quarantine”\nThis attribute has already been removed: continue to the next step. Resolve any other error or access denial before continuing.'),
    text('## “Bad CPU type” / Rosetta missing\nOn Apple Silicon, install Rosetta from the launcher settings or with the guide’s command, then relaunch SaturnFN. Check that your build is **Mac 13.40**, not Windows.'),
    text('## Import rejected / game not found\nChoose the folder containing **FortniteGame**, for **13.40-CL-14190742-Mac**. Wait for validation and preparation. If you move the build later, select its new location in settings and prepare it again. Keep any external drive containing the build connected.'),
    text('## Invite code / sign-in\nAllow DMs from the server and check your message requests. If your code already created your account, sign in with that account. Each code creates only one account. Forgot your password? Type `/reset-password` (once every 24 hours) if the bot\'s code created your account; otherwise ask staff. Never post your password or code.'),
    text('## The game opens slowly / cannot join a match\nThe first launch under Rosetta may take several minutes. Keep SaturnFN open, check your Internet connection and read the server status announcements. If an error appears, copy its exact wording.'),
    separator(),
    text('## Still stuck?\nIn <#' + BUGS_CHANNEL + '>, include your Mac model, chip (Intel/M1/M2/…), macOS version, launcher version, the step that failed and the error text or a screenshot. Open the game logs folder with:\n' + shell('open "$HOME/Library/Application Support/SaturnFN/engine/Saved/Lobby"') + '\nThe launcher log is at `~/Library/Application Support/SaturnFN/launcher.log`. Hide codes and passwords before sharing an excerpt.'),
  ]);
}

const versionOf = body => crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
function hasGuide(components = []) {
  return components.some(component => component.custom_id === ID.commands || hasGuide(component.components || []));
}

function createTutorialController({ api, guild, stateFile, channel = TUTORIAL_CHANNEL, botId = () => null,
  inviteChannel = INVITE_CHANNEL, canSend = () => true, clock = Date.now, log = console.log }) {
  let busy = false, retryAt = 0;
  const read = () => {
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (!state || typeof state !== 'object' || Array.isArray(state) || typeof state.channel !== 'string' || typeof state.guild !== 'string' ||
        (state.messageId !== undefined && !/^\d{17,20}$/.test(state.messageId))) throw new Error('état du tutoriel invalide');
      return state;
    } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  };
  const write = state => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };
  // Also recover after a lost response/state file, or a move between local execution and the VPS.
  async function findGuide() {
    let before;
    for (;;) {
      const messages = await api('GET', `/channels/${channel}/messages?limit=100${before ? `&before=${before}` : ''}`);
      if (!Array.isArray(messages)) throw new Error('historique du salon invalide');
      const found = messages.find(item => item.author?.id === botId() && hasGuide(item.components));
      if (found) return found;
      if (messages.length < 100) return null;
      const cursor = messages.at(-1)?.id;
      if (!cursor || cursor === before) throw new Error('pagination de l’historique invalide');
      before = cursor;
    }
  }

  async function tick() {
    if (busy || !canSend() || !botId() || clock() < retryAt) return;
    busy = true;
    try {
      const body = tutorialMessage({ guild, inviteChannel }), version = versionOf(body);
      let state = read();
      if (state.guild !== guild || state.channel !== channel) state = { guild, channel };
      if (state.deleted) return;
      if (!state.messageId) {
        const existing = await findGuide();
        if (existing) {
          state = { guild, channel, messageId: existing.id, version: null };
          // Save the recovered ID before editing: any failure must never create a second guide.
          write(state);
        } else {
          const nonce = crypto.createHash('sha256').update(`saturnfn-tutorial:${guild}:${channel}`).digest('hex').slice(0, 24);
          write({ guild, channel, pending: true, nonce });
          const sent = await api('POST', `/channels/${channel}/messages`, { ...body, nonce, enforce_nonce: true });
          if (!/^\d{17,20}$/.test(sent?.id)) throw new Error('identifiant du tutoriel publié invalide');
          write({ guild, channel, messageId: sent.id, version });
          log(`Tutoriel SaturnFN publié une fois dans ${channel} (${sent.id}).`);
          return;
        }
      }
      if (state.version !== version) {
        try {
          await api('PATCH', `/channels/${channel}/messages/${state.messageId}`, body);
          write({ ...state, version });
          log(`Tutoriel SaturnFN mis à jour dans ${channel}.`);
        } catch (error) {
          // Once means once, even if a moderator deliberately deletes the guide.
          if (error.status !== 404) throw error;
          write({ ...state, version, deleted: true });
          log(`Tutoriel ${state.messageId} supprimé : aucun nouvel envoi automatique.`);
        }
      }
    } catch (error) {
      retryAt = clock() + (error.retryAfter ? error.retryAfter * 1000 : error.status === 403 ? REFUSED_MS : POLL_MS);
      log(error.status === 403 ? `Tutoriel Discord : autorise Voir le salon, Voir l’historique et Envoyer des messages dans ${channel}.`
        : `Tutoriel Discord : ${error.message}`);
    } finally { busy = false; }
  }

  async function interaction(data) {
    if (data.type !== 3 || data.guild_id !== guild || data.channel_id !== channel) return false;
    const body = data.data?.custom_id === ID.commands ? commandsMessage() : data.data?.custom_id === ID.help ? helpMessage() : null;
    if (!body) return false;
    try {
      await api('POST', `/interactions/${data.id}/${data.token}/callback`, { type: 4, data: { ...body, flags: IS_COMPONENTS_V2 | EPHEMERAL } });
    } catch (error) { log(`Bouton du tutoriel Discord : ${error.message}`); }
    return true;
  }
  return { tick, interaction };
}

module.exports = { TUTORIAL_CHANNEL, POLL_MS, IS_COMPONENTS_V2, tutorialMessage, commandsMessage, helpMessage, createTutorialController };

'use strict';
// #📁・bug-reports: every 5 h the bot reposts one rule reminder (the previous one is removed so the channel stays readable),
// and keeps a copy of every report, files included, in the staff bug archive: the copy survives an edit or a deletion.
const fs = require('node:fs');
const path = require('node:path');

const BUGS_CHANNEL = '9000000000092888027', ARCHIVE_CHANNEL = '9000000000017957334', GENERAL_CHANNEL = '9000000000028837367';
const REMINDER_MS = 5 * 60 * 60000, POLL_MS = 60000, REFUSED_MS = 10 * 60000;
// The bot's upload limit on a server without boosts; larger files are kept as links.
const MAX_FILE_BYTES = 8 * 1024 * 1024, MAX_FILES = 10;
const ID = /^\d{17,20}$/;
// Default and reply messages: joins, pins and boosts are not reports.
const REPORT_TYPES = new Set([0, 19]);
const clip = (value, max) => value.length > max ? value.slice(0, max - 1) + '…' : value;

function reminderMessage({ general = GENERAL_CHANNEL } = {}) {
  return {
    allowed_mentions: { parse: [] },
    content: [
      '🐞 **This channel is for bug reports only.**',
      'Please include, when you can:',
      '• a **screenshot** or a short clip',
      '• the **steps to reproduce** it: what you did, what happened, what you expected',
      '• the mode (Solo, Duo, LateGame) and your launcher version',
      `Questions and chat go in <#${general}>.`,
      '⚠️ **Any troll or fake report is a ban.**',
      '',
      '🇫🇷 Uniquement des bugs ici, avec un screen et les étapes pour le reproduire si possible. **Tout troll = ban.**',
    ].join('\n'),
  };
}

function isReport(message, { channel = BUGS_CHANNEL, guild, botId } = {}) {
  if (!message || message.channel_id !== channel || (guild && message.guild_id !== guild)) return false;
  if (message.author?.bot || message.webhook_id || message.author?.id === botId) return false;
  if (!REPORT_TYPES.has(message.type ?? 0)) return false;
  return Boolean(message.content?.trim() || message.attachments?.length);
}

function archiveBody(message, guild, keptFiles, linkedFiles) {
  const author = message.author || {};
  const name = author.global_name || author.username || 'Unknown';
  const jump = `https://discord.com/channels/${guild}/${message.channel_id}/${message.id}`;
  const description = clip(message.content?.trim() || '*(no text, files only)*', 3800) +
    (linkedFiles.length ? '\n\n**Files too large to copy:**\n' + linkedFiles.map(file => `[${clip(file.filename || 'file', 80)}](${file.url})`).join('\n') : '');
  const image = keptFiles.find(file => file.content_type?.startsWith('image/'));
  return {
    allowed_mentions: { parse: [] },
    content: `Bug report from <@${author.id}> · [original message](${jump})`,
    embeds: [{
      color: 0xe5484d,
      author: { name: clip(`${name}${author.username && author.username !== name ? ` (@${author.username})` : ''}`, 250) },
      description,
      footer: { text: `User ID ${author.id}` },
      timestamp: message.timestamp || new Date().toISOString(),
      ...(image && { image: { url: `attachment://${image.upload}` } }),
    }],
    attachments: keptFiles.map((file, index) => ({ id: index, filename: file.upload })),
  };
}

function createBugsController({ api, guild, stateFile, channel = BUGS_CHANNEL, archive = ARCHIVE_CHANNEL, general = GENERAL_CHANNEL,
  botId = () => null, canSend = () => true, download = defaultDownload, clock = Date.now, log = console.log, interval = REMINDER_MS }) {
  let busy = false, retryAt = 0, archiving = Promise.resolve(), archiveRefusedUntil = 0;
  const seen = new Set();
  const read = () => {
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (!state || typeof state !== 'object' || Array.isArray(state) || (state.messageId !== undefined && !ID.test(state.messageId)) ||
        (state.lastAt !== undefined && !Number.isFinite(state.lastAt))) throw new Error('état du rappel bugs invalide');
      return state;
    } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  };
  const write = state => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };

  async function tick() {
    if (busy || !canSend() || !botId() || clock() < retryAt) return;
    busy = true;
    try {
      let state = read();
      if (state.channel !== channel) state = { channel };
      if (state.lastAt && clock() - state.lastAt < interval) return;
      if (state.messageId) {
        try { await api('DELETE', `/channels/${channel}/messages/${state.messageId}`); }
        catch (error) { if (error.status !== 404) throw error; }
      }
      // Saved before sending: a crash right after the send waits for the next slot instead of posting twice.
      write({ channel, lastAt: clock() });
      const sent = await api('POST', `/channels/${channel}/messages`, reminderMessage({ general }));
      if (!ID.test(sent?.id)) throw new Error('identifiant du rappel publié invalide');
      write({ channel, lastAt: clock(), messageId: sent.id });
      log(`Rappel du salon bugs publié dans ${channel}.`);
    } catch (error) {
      retryAt = clock() + (error.retryAfter ? error.retryAfter * 1000 : error.status === 403 ? REFUSED_MS : POLL_MS);
      log(error.status === 403 ? `Rappel bugs : autorise Voir le salon, Envoyer et Gérer les messages dans ${channel}.` : `Rappel bugs : ${error.message}`);
    } finally { busy = false; }
  }

  async function copy(message) {
    const kept = [], linked = [];
    for (const file of (message.attachments || []).slice(0, MAX_FILES)) {
      if (!file?.url) continue;
      if (Number(file.size) > MAX_FILE_BYTES) { linked.push(file); continue; }
      try {
        const bytes = await download(file.url);
        if (bytes.byteLength > MAX_FILE_BYTES) { linked.push(file); continue; }
        const safe = String(file.filename || 'file').replace(/[^\w.-]+/g, '_').slice(-80) || 'file';
        kept.push({ ...file, bytes, upload: `${kept.length}_${safe}` });
      } catch { linked.push(file); }
    }
    for (const file of (message.attachments || []).slice(MAX_FILES)) linked.push(file);
    const body = archiveBody(message, guild, kept, linked);
    let payload = body;
    if (kept.length) {
      payload = new FormData();
      payload.append('payload_json', JSON.stringify(body));
      kept.forEach((file, index) => payload.append(`files[${index}]`, new Blob([file.bytes], { type: file.content_type || 'application/octet-stream' }), file.upload));
    }
    for (let attempt = 0; ; attempt++) {
      try { await api('POST', `/channels/${archive}/messages`, payload); break; }
      catch (error) {
        if (!error.retryAfter || attempt >= 3) throw error;
        await new Promise(resolve => setTimeout(resolve, error.retryAfter * 1000));
      }
    }
    log(`Bug de ${message.author?.id} archivé dans ${archive} (${kept.length} fichier(s)).`);
  }

  // Reports are copied one after another so the archive keeps their order.
  function message(data) {
    if (!isReport(data, { channel, guild, botId: botId() }) || seen.has(data.id)) return false;
    seen.add(data.id);
    if (seen.size > 1000) seen.delete(seen.values().next().value);
    archiving = archiving.then(async () => {
      if (clock() < archiveRefusedUntil) { log(`Bug ${data.id} non archivé : accès au salon ${archive} refusé.`); return; }
      try { await copy(data); }
      catch (error) {
        if (error.status === 403) { archiveRefusedUntil = clock() + REFUSED_MS; log(`Archive bugs : autorise Voir le salon, Envoyer des messages, Intégrer des liens et Joindre des fichiers dans ${archive}.`); }
        else log(`Archive bugs : ${error.message}`);
      }
    });
    return true;
  }

  return { tick, message, idle: () => archiving };
}

async function defaultDownload(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`fichier ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

module.exports = { BUGS_CHANNEL, ARCHIVE_CHANNEL, REMINDER_MS, POLL_MS, MAX_FILE_BYTES, reminderMessage, isReport, archiveBody, createBugsController };

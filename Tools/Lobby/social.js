'use strict';
const fs = require('node:fs');
const path = require('node:path');

// The lobby's bridge to the SaturnFN server's social side (architecture §3.2, §6). The game's friends, parties and
// lookups of other accounts go to the VPS (/epic/...); its events (/v1/events) come back to the game as XMPP stanzas.
// The token is the launcher's short game token (Saved/Lobby/accounts/<id>/game-session.json), never its own session.

const escapeXML = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const sleep = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); });
const unavailableError = Buffer.from(JSON.stringify({ errorCode: 'errors.com.epicgames.common.server_error',
  errorMessage: 'Le serveur SaturnFN est injoignable pour les amis et les groupes.', messageVars: [], numericErrorCode: 503, originatingService: 'social', intent: 'prod' }));

/** The SaturnFN server of a signed-in account (account.json written by the launcher), or null for the local account. */
function readServer(saved) {
  try {
    const { accountId, server } = JSON.parse(fs.readFileSync(path.join(saved, 'account.json'), 'utf8'));
    return typeof accountId === 'string' && /^[a-f0-9]{32}$/.test(accountId) && typeof server === 'string' && /^https?:\/\/[^/\s]+$/.test(server) ? server : null;
  } catch { return null; }
}

class SocialBridge {
  constructor({ folder, accountId, server, fetchImpl = fetch, log = console.log, refreshMs = 6 * 3600 * 1000, retryMs = 15000, clock = Date.now }) {
    Object.assign(this, { folder, accountId, server, fetchImpl, log, refreshMs, retryMs, clock });
    this.file = path.join(folder, 'game-session.json');
    this.clients = new Set(); this.pending = []; this.stopped = true; this.lastPresence = null;
  }
  /** The game token the launcher left for this server, while it is valid. */
  session() {
    try {
      const value = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (value?.server === this.server && /^[a-f0-9]{64}$/.test(value.token) && Date.parse(value.expiresAt) > this.clock()) return value;
    } catch { /* none yet */ }
    return null;
  }
  async post(route, body) {
    const current = this.session();
    if (!current) return null;
    try {
      const response = await this.fetchImpl(this.server + route, { method: 'POST', headers: { Authorization: `Bearer ${current.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
      return response.status;
    } catch { return null; }
  }
  /** One game request for the VPS: its answer, or null without a game token (the lobby then answers locally). */
  async forward(method, pathAndQuery, body, contentType) {
    const current = this.session();
    if (!current) return null;
    try {
      const response = await this.fetchImpl(`${this.server}/epic${pathAndQuery}`, { method, signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${current.token}`, ...(body?.length ? { 'Content-Type': contentType || 'application/json' } : {}) },
        body: body?.length && !['GET', 'HEAD'].includes(method) ? body : undefined });
      return { status: response.status, body: Buffer.from(await response.arrayBuffer()), contentType: response.headers.get('content-type') || 'application/json' };
    } catch { return { status: 503, body: unavailableError, contentType: 'application/json' }; }
  }
  /** The friends' ids, for the XMPP roster. */
  async friendIds() {
    const result = await this.forward('GET', `/friends/api/v1/${this.accountId}/friends`);
    try { return result?.status === 200 ? JSON.parse(result.body).map(friend => friend.accountId).filter(id => /^[a-f0-9]{32}$/.test(id)) : []; } catch { return []; }
  }
  presence(presence) {
    this.lastPresence = presence;
    return this.post('/v1/presence', presence);
  }
  message(to, resource, body) { return this.post('/v1/messages', { to, resource, body }); }

  /** An XMPP session of the game, bound to its JID. Events that arrived before it are delivered now. */
  attach(client) {
    this.clients.add(client);
    for (const event of this.pending.splice(0)) this.deliver(client, event);
    return () => this.clients.delete(client);
  }
  dispatch(event) {
    if (!this.clients.size) { if (event.type !== 'hello') this.pending = [...this.pending, event].slice(-100); return; }
    for (const client of this.clients) this.deliver(client, event);
  }
  deliver(client, event) {
    const { domain, jid } = client;
    if (event.type === 'message' && typeof event.body === 'string')
      client.send(`<message xmlns="jabber:client" from="xmpp-admin@${escapeXML(domain)}" to="${escapeXML(jid)}"><body>${escapeXML(event.body)}</body></message>`);
    else if (event.type === 'presence' && /^[a-f0-9]{32}$/.test(event.from)) {
      const from = `${event.from}@${domain}/${event.resource || 'V2:Fortnite:MAC::'}`;
      client.send(`<presence xmlns="jabber:client" from="${escapeXML(from)}" to="${escapeXML(jid)}"${event.available ? '' : ' type="unavailable"'}>` +
        `${event.show ? `<show>${escapeXML(event.show)}</show>` : ''}${event.status ? `<status>${escapeXML(event.status)}</status>` : ''}</presence>`);
    } else if (event.type === 'chat' && /^[a-f0-9]{32}$/.test(event.from) && typeof event.body === 'string')
      client.send(`<message xmlns="jabber:client" type="chat" from="${escapeXML(`${event.from}@${domain}/${event.resource || 'V2:Fortnite:MAC::'}`)}" to="${escapeXML(jid)}"><body>${escapeXML(event.body)}</body></message>`);
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    void this.listen();
    void this.refreshLoop();
  }
  stop() { this.stopped = true; this.abort?.abort(); }
  /** The VPS's event stream, reopened after a cut (1 s, then up to 30 s) and after a new game token. */
  async listen() {
    let backoff = 1000;
    while (!this.stopped) {
      const current = this.session();
      if (!current) { await sleep(this.retryMs); continue; }
      this.abort = new AbortController();
      try {
        const response = await this.fetchImpl(`${this.server}/v1/events`, { headers: { Authorization: `Bearer ${current.token}`, Accept: 'text/event-stream' }, signal: this.abort.signal });
        if (response.status === 401) { await sleep(this.retryMs); continue; }
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
        backoff = 1000;
        this.log('Amis et groupes : connecté au serveur SaturnFN.');
        // The server may have restarted and forgotten this player's presence.
        if (this.lastPresence) void this.post('/v1/presence', this.lastPresence);
        const reader = response.body.getReader(), decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          if (buffer.length > 4 * 1024 * 1024) throw new Error('flux trop gros');
          let end;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const chunk = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            const data = chunk.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
            if (data) { try { this.dispatch(JSON.parse(data)); } catch { /* one bad event never ends the stream */ } }
          }
        }
      } catch { /* cut: reconnect below */ }
      if (this.stopped) break;
      await sleep(backoff); backoff = Math.min(backoff * 2, 30000);
    }
  }
  /** Renews the game token before its end; the launcher renews it too at each launch. */
  async refreshLoop() {
    while (!this.stopped) {
      await sleep(this.refreshMs);
      const current = this.session();
      if (this.stopped || !current) continue;
      try {
        const response = await this.fetchImpl(`${this.server}/v1/auth/game-token/refresh`, { method: 'POST', headers: { Authorization: `Bearer ${current.token}` }, signal: AbortSignal.timeout(10000) });
        const next = response.ok ? await response.json() : null;
        if (/^[a-f0-9]{64}$/.test(next?.token ?? '') && typeof next.expiresAt === 'string') {
          fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ server: this.server, token: next.token, expiresAt: next.expiresAt }), { mode: 0o600 });
          fs.renameSync(`${this.file}.tmp`, this.file);
        }
      } catch { /* the launcher issues a new one at the next launch */ }
    }
  }
}

module.exports = { SocialBridge, readServer, escapeXML };

'use strict';
// The game's XMPP connection, now on the SaturnFN server (Tools/Lobby/xmpp.js and social.js before 17/10/2026). The Mac client uses
// libstrophe over TCP; with `bUseSSL=true` in the hotfix it asks for STARTTLS, and this server then requires it, with the domain's
// certificate (Caddy's Let's Encrypt one, copied by deploy/install.sh). Login is SASL PLAIN with the game's access token.
// Friends' presence, party notifications and peer messages come from social.js; the player's presence and messages go to it.
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const tls = require('node:tls');
const { Duplex } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');

const ID = /^[a-f0-9]{32}$/;
const BUFFER_LIMIT = 1024 * 1024;
const escapeXML = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const unescapeXML = value => String(value).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** The certificate and key files' TLS context, reread when the certificate file changes (Caddy renews it every two months). */
function certificateLoader(certFile, keyFile) {
  let cached = null, stamp = null;
  return () => {
    const mtime = fs.statSync(certFile).mtimeMs;
    if (!cached || stamp !== mtime) { cached = tls.createSecureContext({ cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) }); stamp = mtime; }
    return cached;
  };
}

/** One XMPP stream: `send` writes text, `close` ends it, `startTls` switches the socket to TLS (null without a certificate). */
function session({ store, social, send, close, startTls, log, onAuthenticated = () => {} }) {
  let secure = false, authenticated = false, ended = false, account = null, resource = 'Fortnite', domain = 'saturnfn', detach = null;
  let bound = false, announced = false;
  const deliver = event => {
    const jid = `${account.accountId}@${domain}/${resource}`;
    if (event.type === 'message' && typeof event.body === 'string')
      send(`<message xmlns="jabber:client" from="xmpp-admin@${escapeXML(domain)}" to="${escapeXML(jid)}"><body>${escapeXML(event.body)}</body></message>`);
    else if (event.type === 'presence' && ID.test(event.from)) {
      const from = `${event.from}@${domain}/${event.resource || 'V2:Fortnite:MAC::'}`;
      send(`<presence xmlns="jabber:client" from="${escapeXML(from)}" to="${escapeXML(jid)}"${event.available ? '' : ' type="unavailable"'}>` +
        `${event.show ? `<show>${escapeXML(event.show)}</show>` : ''}${event.status ? `<status>${escapeXML(event.status)}</status>` : ''}</presence>`);
    } else if (event.type === 'chat' && ID.test(event.from) && typeof event.body === 'string')
      send(`<message xmlns="jabber:client" type="chat" from="${escapeXML(`${event.from}@${domain}/${event.resource || 'V2:Fortnite:MAC::'}`)}" to="${escapeXML(jid)}"><body>${escapeXML(event.body)}</body></message>`);
  };
  // libstrophe hands the game no stanza that arrives between the bind and the session results, so the stream subscribes
  // to its notifications at the session (or at the next stanza, for a client that skips it).
  const open = () => { if (bound && !detach && !ended) detach = social.connect(account.accountId, deliver, { friends: false }); };
  const receive = text => {
    if (ended) return false;
    if (/<stream:stream\b/.test(text)) {
      // The domain the game asked for (the hotfix's Domain), so its JIDs and the server's match.
      const asked = text.match(/\bto=['"]([A-Za-z0-9.-]{1,253})['"]/)?.[1];
      if (asked) domain = asked;
      send(`<?xml version="1.0"?><stream:stream xmlns="jabber:client" xmlns:stream="http://etherx.jabber.org/streams" from="${escapeXML(domain)}" id="${crypto.randomUUID()}" version="1.0">`);
      if (authenticated) send('<stream:features><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"/><session xmlns="urn:ietf:params:xml:ns:xmpp-session"/></stream:features>');
      else if (startTls && !secure) send('<stream:features><starttls xmlns="urn:ietf:params:xml:ns:xmpp-tls"><required/></starttls></stream:features>');
      else send('<stream:features><mechanisms xmlns="urn:ietf:params:xml:ns:xmpp-sasl"><mechanism>PLAIN</mechanism></mechanisms></stream:features>');
    } else if (/^<starttls\b/.test(text) && startTls && !secure) {
      send('<proceed xmlns="urn:ietf:params:xml:ns:xmpp-tls"/>');
      secure = true; startTls();
      // Stop this plaintext reader immediately. Subsequent stanzas must come from the TLS decoder.
      return false;
    } else if (/^<auth\b/.test(text)) {
      // The token only travels encrypted when the server has a certificate.
      const encoded = text.match(/<auth[^>]*>([^<]+)<\/auth>/)?.[1] || '';
      const token = Buffer.from(encoded, 'base64').toString().split('\0').at(-1);
      account = (startTls && !secure) || authenticated ? null : store.sessionAccount(token, ['game']);
      if (!account) { send('<failure xmlns="urn:ietf:params:xml:ns:xmpp-sasl"><not-authorized/></failure>'); ended = true; close(); return false; }
      authenticated = true;
      onAuthenticated();
      send('<success xmlns="urn:ietf:params:xml:ns:xmpp-sasl"/>');
      log(`${new Date().toISOString()} XMPP connecté`);
    } else if (/^<iq\b/.test(text) && authenticated) {
      const id = escapeXML(text.match(/\bid=['"]([^'"]+)/)?.[1] || 'saturnfn');
      if (text.includes('xmpp-bind')) {
        resource = unescapeXML(text.match(/<resource>([^<]+)/)?.[1] || resource).slice(0, 256);
        send(`<iq xmlns="jabber:client" type="result" id="${id}"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><jid>${escapeXML(`${account.accountId}@${domain}/${resource}`)}</jid></bind></iq>`);
        bound = true;
      } else if (text.includes('jabber:iq:roster')) {
        open();
        // Friends as roster items, so the game accepts their presence.
        const friends = store.friendships(account.accountId).friends;
        send(`<iq xmlns="jabber:client" type="result" id="${id}"><query xmlns="jabber:iq:roster">` +
          friends.map(friend => `<item jid="${friend.accountId}@${escapeXML(domain)}" subscription="both"/>`).join('') + '</query></iq>');
      } else { send(`<iq xmlns="jabber:client" type="result" id="${id}" from="${escapeXML(domain)}"/>`); open(); }
    } else if (/^<presence\b/.test(text) && authenticated) {
      open();
      const type = text.match(/^<presence\b[^>]*\btype=['"]([^'"]+)/)?.[1];
      if (type && type !== 'unavailable') return; // subscriptions belong to the friends service
      social.setPresence(account.accountId, { available: type !== 'unavailable', resource, status: unescapeXML(text.match(/<status>([\s\S]*?)<\/status>/)?.[1] ?? ''),
        show: text.match(/<show>([a-z]{2,4})<\/show>/)?.[1] ?? '' });
      // The friends already online answer the game's first presence, as on any XMPP server: sent earlier, at the bind, the game
      // dropped them, and a player who logged in second never saw a friend already there until that friend's status changed.
      if (!announced && !type && detach) { announced = true; for (const event of social.onlineFriends(account.accountId)) deliver(event); }
    } else if (/^<message\b/.test(text) && authenticated) {
      open();
      const to = text.match(/^<message\b[^>]*\bto=['"]([a-f0-9]{32})@[^/'"]+(?:\/([^'"]+))?['"]/), body = text.match(/<body>([\s\S]*?)<\/body>/)?.[1];
      if (to && body !== undefined && !/\btype=['"]groupchat['"]/.test(text)) {
        try { social.relay(account.accountId, to[1], unescapeXML(to[2] ?? ''), unescapeXML(body)); } catch { /* not a friend nor a party member */ }
      }
    } else if (/^<\/stream:stream>/.test(text)) { send('</stream:stream>'); ended = true; close(); return false; }
  };
  receive.end = () => { ended = true; detach?.(); detach = null; };
  return receive;
}

/** Splits the byte stream into top-level stanzas, as libstrophe sends them. `limit()` is the most characters one connection may
 *  leave unparsed. An incomplete stanza's search resumes where it stopped (`scanned`, its opening tag once found), so a stanza
 *  sent a byte at a time costs linear time instead of rescanning the whole buffer on every packet. */
function stanzaReader(receive, destroy, limit = () => BUFFER_LIMIT) {
  const decoder = new StringDecoder('utf8');
  let buffer = '', scanned = 0, opening = null;
  return data => {
    buffer += decoder.write(data);
    if (buffer.length > limit()) return destroy();
    while (buffer.length) {
      if (!scanned) buffer = buffer.trimStart();
      if (!buffer) return;
      if (buffer.startsWith('<?xml')) {
        const end = buffer.indexOf('?>', Math.max(scanned, 5));
        if (end < 0) { scanned = buffer.length - 1; return; }
        buffer = buffer.slice(end + 2); scanned = 0; continue;
      }
      if (!buffer.startsWith('<')) return destroy();
      if (!opening) {
        const close = buffer.indexOf('>', scanned);
        if (close < 0) { scanned = buffer.length; return; }
        const tag = buffer.slice(0, close + 1).match(/^<(\/?[\w:-]+)\b[^>]*>$/);
        if (!tag) return destroy();
        opening = { name: tag[1], end: close + 1, empty: tag[0].endsWith('/>') };
        scanned = opening.end;
      }
      const { name } = opening; let end = opening.end;
      if (name !== 'stream:stream' && name !== '/stream:stream' && !opening.empty) {
        const closing = `</${name}>`, position = buffer.indexOf(closing, scanned);
        if (position < 0) { scanned = Math.max(opening.end, buffer.length - closing.length + 1); return; }
        end = position + closing.length;
      }
      const stanza = buffer.slice(0, end); buffer = buffer.slice(end); opening = null; scanned = 0;
      if (receive(stanza) === false) { buffer = ''; return; }
    }
  };
}

/** The XMPP server: `secureContext()` (certificateLoader) makes STARTTLS required; without it, plain TCP (development on 127.0.0.1).
 *  Connections not signed in yet have their own, smaller quotas: Internet scanners and floods can fill those, never the players' slots. */
function createXmppServer({ store, social, secureContext = null, log = console.log,
  maxConnections = 256, maxConnectionsPerAddress = 32, maxAnonymous = 64, maxAnonymousPerAddress = 8, anonymousBufferLimit = 16 * 1024,
  authTimeoutMs = 30000, idleTimeoutMs = 3 * 60 * 1000, writeLimit = 1024 * 1024 }) {
  const sockets = new Set(), addresses = new Map(), anonymous = new Set(), anonymousAddresses = new Map();
  const count = (map, key, change) => { const value = (map.get(key) || 0) + change; if (value > 0) map.set(key, value); else map.delete(key); };
  const server = net.createServer(raw => {
    raw.on('error', () => {});
    const address = raw.remoteAddress || '';
    if (sockets.size >= maxConnections || (addresses.get(address) || 0) >= maxConnectionsPerAddress ||
        anonymous.size >= maxAnonymous || (anonymousAddresses.get(address) || 0) >= maxAnonymousPerAddress) return raw.destroy();
    sockets.add(raw); count(addresses, address, 1);
    anonymous.add(raw); count(anonymousAddresses, address, 1);
    const signedIn = () => { if (anonymous.delete(raw)) count(anonymousAddresses, address, -1); };
    // Before the login, a stream needs only a few hundred characters (stream header, STARTTLS, SASL token).
    const bufferLimit = () => anonymous.has(raw) ? anonymousBufferLimit : BUFFER_LIMIT;
    // This deadline is absolute: whitespace or a slow TLS handshake cannot keep an anonymous slot forever.
    const authTimer = setTimeout(() => raw.destroy(), authTimeoutMs);
    authTimer.unref();
    // The game pings every minute (urn:xmpp:ping). Three silent minutes mean a Mac that slept or lost its network without
    // closing the connection: its friends must stop seeing it online.
    raw.setTimeout(idleTimeoutMs, () => raw.destroy());
    let current = raw, reader;
    const receive = session({ store, social, log, onAuthenticated: () => { clearTimeout(authTimer); signedIn(); },
      send: text => {
        const backlog = raw.writableLength + (current === raw ? 0 : current.writableLength);
        if (raw.destroyed || current.destroyed) return;
        if (backlog + Buffer.byteLength(text) > writeLimit) return raw.destroy();
        current.write(text);
      }, close: () => current.end(),
      startTls: secureContext ? () => {
        let context;
        // No certificate yet (a first install, before Caddy got one): this connection ends, the next ones retry.
        try { context = secureContext(); } catch (error) { log(`XMPP sans certificat : ${error.message}`); raw.destroy(); return; }
        // The TLS bytes go through a JS stream, so nothing the socket already read is lost to the switch.
        raw.removeListener('data', reader);
        const tunnel = new Duplex({ read() {}, write(chunk, encoding, callback) {
          if (raw.destroyed || raw.writableLength + chunk.length > writeLimit) {
            raw.destroy(); callback(new Error('XMPP output limit')); return;
          }
          raw.write(chunk, callback);
        }, final(callback) { raw.end(); callback(); } });
        tunnel.on('error', () => raw.destroy());
        raw.on('data', chunk => tunnel.push(chunk));
        raw.on('end', () => tunnel.push(null));
        const secure = new tls.TLSSocket(tunnel, { isServer: true, secureContext: context });
        secure.on('error', () => raw.destroy());
        reader = stanzaReader(receive, () => raw.destroy(), bufferLimit);
        secure.on('data', reader);
        current = secure;
      } : null });
    raw.on('close', () => {
      clearTimeout(authTimer); sockets.delete(raw);
      count(addresses, address, -1); signedIn();
      if (current !== raw) current.destroy();
      receive.end();
    });
    reader = stanzaReader(receive, () => raw.destroy(), bufferLimit);
    raw.on('data', reader);
  });
  server.closeClients = () => { for (const socket of sockets) socket.destroy(); };
  return server;
}

/** The QoS echo the game's region check pings (UDP, Tools/Lobby/qos.js): small packets only, a few per second and per address,
 *  and at most `maxPerSecond` in all, so forged source addresses cannot turn it into a reflector. */
function createQosServer({ dgram = require('node:dgram'), clock = Date.now, maxAddresses = 10000, maxPerSecond = 1000 } = {}) {
  const socket = dgram.createSocket('udp4'), recent = new Map();
  let nextSweep = 0, second = -Infinity, sent = 0;
  socket.on('message', (data, remote) => {
    // A game pings from an ephemeral port. Below 1024 are other services (echo, chargen, DNS, NTP): a forged
    // source there would bounce packets between this echo and that service.
    if (data.length > 1024 || remote.port < 1024) return;
    const time = clock();
    let entry = recent.get(remote.address);
    if (!entry) {
      if (recent.size >= maxAddresses && time >= nextSweep) {
        for (const [address, value] of recent) if (time - value.since > 10000) recent.delete(address);
        nextSweep = time + 1000;
      }
      // Preserve existing counters under a source-address flood; never evict one to reset its rate limit.
      if (recent.size >= maxAddresses) return;
      entry = { since: time, count: 0 };
      recent.set(remote.address, entry);
    }
    if (time - entry.since > 10000) { entry.since = time; entry.count = 0; }
    if (++entry.count > 40) return;
    if (time - second >= 1000) { second = time; sent = 0; }
    if (++sent > maxPerSecond) return;
    socket.send(data, remote.port, remote.address);
  });
  return socket;
}

module.exports = { createXmppServer, createQosServer, certificateLoader, session, escapeXML };

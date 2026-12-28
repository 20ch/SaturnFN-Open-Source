'use strict';
const crypto = require('node:crypto');
const net = require('node:net');
const { ACCOUNT_ID, now } = require('./profiles');

function frame(text, opcode = 1) {
  const payload = Buffer.from(text), length = payload.length;
  const header = Buffer.alloc(length < 126 ? 2 : length <= 65535 ? 4 : 10);
  header[0] = 0x80 | opcode;
  if (length < 126) header[1] = length;
  else if (length <= 65535) { header[1] = 126; header.writeUInt16BE(length, 2); }
  else { header[1] = 127; header.writeBigUInt64BE(BigInt(length), 2); }
  return Buffer.concat([header, payload]);
}
const escapeXML = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const unescapeXML = value => String(value).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** One game XMPP connection. With `social` (Tools/Lobby/social.js, a SaturnFN server account), its presence and peer
 *  messages go to the VPS and the VPS's notifications, friends' presence and messages come back on it. */
function session(tokens, send, close, websocket = true, social = null) {
  let authenticated = false, resource = 'Fortnite', accountId = ACCOUNT_ID, domain = 'localhost', detach = null;
  const receive = text => {
    if (/<(?:open|stream:stream)\b/.test(text)) {
      const id = crypto.randomUUID();
      // The domain the game asked for (to="prod.ol.epicgames.com"), so its JIDs and the server's match.
      const asked = text.match(/\bto=['"]([A-Za-z0-9.-]{1,253})['"]/)?.[1];
      if (asked) domain = asked;
      send(websocket ? `<open xmlns="urn:ietf:params:xml:ns:xmpp-framing" from="${domain}" id="${id}" version="1.0"/>` : `<?xml version="1.0"?><stream:stream xmlns="jabber:client" xmlns:stream="http://etherx.jabber.org/streams" from="${domain}" id="${id}" version="1.0">`);
      send(authenticated ? '<stream:features xmlns:stream="http://etherx.jabber.org/streams"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"/><session xmlns="urn:ietf:params:xml:ns:xmpp-session"/></stream:features>' : '<stream:features xmlns:stream="http://etherx.jabber.org/streams"><mechanisms xmlns="urn:ietf:params:xml:ns:xmpp-sasl"><mechanism>PLAIN</mechanism></mechanisms></stream:features>');
    } else if (/<auth\b/.test(text)) {
      const encoded = text.match(/<auth[^>]*>([^<]+)<\/auth>/)?.[1] || '';
      const parts = Buffer.from(encoded, 'base64').toString().split('\0');
      if (!tokens.has(parts.at(-1))) { send('<failure xmlns="urn:ietf:params:xml:ns:xmpp-sasl"><not-authorized/></failure>'); return close(); }
      authenticated = true; accountId = tokens.get(parts.at(-1)) || ACCOUNT_ID;
      send('<success xmlns="urn:ietf:params:xml:ns:xmpp-sasl"/>');
      console.log(`${now()} XMPP authenticated`);
    } else if (/<iq\b/.test(text) && authenticated) {
      const id = escapeXML(text.match(/\bid=['"]([^'"]+)/)?.[1] || 'local');
      if (text.includes('xmpp-bind')) {
        resource = unescapeXML(text.match(/<resource>([^<]+)/)?.[1] || resource);
        const jid = `${accountId}@${domain}/${resource}`;
        send(`<iq xmlns="jabber:client" type="result" id="${id}"><bind xmlns="urn:ietf:params:xml:ns:xmpp-bind"><jid>${escapeXML(jid)}</jid></bind></iq>`);
        if (social) { detach?.(); detach = social.attach({ domain, jid, send }); }
      } else if (text.includes('jabber:iq:roster')) {
        if (!social) return send(`<iq xmlns="jabber:client" type="result" id="${id}"><query xmlns="jabber:iq:roster"/></iq>`);
        // Friends as roster items, so the game accepts their presence.
        void social.friendIds().then(ids => send(`<iq xmlns="jabber:client" type="result" id="${id}"><query xmlns="jabber:iq:roster">` +
          ids.map(friend => `<item jid="${friend}@${escapeXML(domain)}" subscription="both"/>`).join('') + '</query></iq>'));
      } else send(`<iq xmlns="jabber:client" type="result" id="${id}" from="${escapeXML(domain)}"/>`);
    } else if (/^<presence\b/.test(text) && authenticated && social) {
      const type = text.match(/^<presence\b[^>]*\btype=['"]([^'"]+)/)?.[1];
      if (type && type !== 'unavailable') return; // subscriptions belong to the friends service
      social.presence({ available: type !== 'unavailable', resource, status: unescapeXML(text.match(/<status>([\s\S]*?)<\/status>/)?.[1] ?? ''),
        show: text.match(/<show>([a-z]{2,4})<\/show>/)?.[1] ?? '' });
    } else if (/^<message\b/.test(text) && authenticated && social) {
      const to = text.match(/^<message\b[^>]*\bto=['"]([a-f0-9]{32})@[^/'"]+(?:\/([^'"]+))?['"]/), body = text.match(/<body>([\s\S]*?)<\/body>/)?.[1];
      if (to && body !== undefined && !/\btype=['"]groupchat['"]/.test(text)) void social.message(to[1], unescapeXML(to[2] ?? ''), unescapeXML(body));
    } else if (/<close\b|<\/stream:stream>/.test(text)) {
      send(websocket ? '<close xmlns="urn:ietf:params:xml:ns:xmpp-framing"/>' : '</stream:stream>'); close();
    }
  };
  /** The connection closed: no more events for it. */
  receive.end = () => { detach?.(); detach = null; };
  return receive;
}

// The Mac client uses libstrophe's TCP transport, rather than the Windows WebSocket transport.
function createTcpXmpp(tokens, { social = null } = {}) {
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {}); socket.setEncoding('utf8');
    let buffer = '';
    const receive = session(tokens, text => socket.write(text), () => socket.end(), false, social);
    socket.on('close', () => receive.end());
    socket.on('data', data => {
      buffer += data;
      if (Buffer.byteLength(buffer) > 1048576) return socket.destroy();
      while (buffer.length) {
        buffer = buffer.trimStart();
        if (!buffer) return;
        if (buffer.startsWith('<?xml')) {
          const end = buffer.indexOf('?>'); if (end < 0) return;
          buffer = buffer.slice(end + 2); continue;
        }
        const opening = buffer.match(/^<(\/?[\w:-]+)\b[^>]*>/);
        if (!opening) return;
        const name = opening[1]; let end = opening[0].length;
        if (name !== 'stream:stream' && name !== '/stream:stream' && !opening[0].endsWith('/>')) {
          const closing = `</${name}>`, position = buffer.indexOf(closing, end);
          if (position < 0) return;
          end = position + closing.length;
        }
        const stanza = buffer.slice(0, end); buffer = buffer.slice(end); receive(stanza);
      }
    });
  });
  server.closeClients = () => { for (const socket of sockets) socket.destroy(); };
  return server;
}

function installXmpp(server, tokens, { social = null } = {}) {
  server.on('upgrade', (req, socket, head) => {
    // The matchmaking transport has its own authentication and JSON protocol.
    if (new URL(req.url, 'http://localhost').pathname === '/local/matchmaking') return;
    const key = req.headers['sec-websocket-key'];
    if (!key) return socket.destroy();
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: xmpp\r\n\r\n`);
    let buffer = head;
    const send = text => socket.write(frame(text));
    const receive = session(tokens, send, () => socket.end(), true, social);
    socket.on('close', () => receive.end());
    const parse = () => {
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 15, masked = buffer[1] & 128;
        let length = buffer[1] & 127, offset = 2;
        if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
        if (length === 127) { if (buffer.length < 10) return; const big = buffer.readBigUInt64BE(2); if (big > 1048576n) return socket.destroy(); length = Number(big); offset = 10; }
        if (length > 1048576) return socket.destroy();
        if (buffer.length < offset + (masked ? 4 : 0) + length) return;
        const mask = masked ? buffer.subarray(offset, offset + 4) : null; offset += masked ? 4 : 0;
        const payload = Buffer.from(buffer.subarray(offset, offset + length)); buffer = buffer.subarray(offset + length);
        if (mask) for (let i = 0; i < length; i++) payload[i] ^= mask[i % 4];
        if (opcode === 1) receive(payload.toString());
        else if (opcode === 8) { socket.end(frame('', 8)); return; }
        else if (opcode === 9) socket.write(frame(payload, 10));
      }
    };
    socket.on('data', data => { buffer = Buffer.concat([buffer, data]); parse(); });
    socket.on('error', () => {}); parse();
  });
}
module.exports = { frame, installXmpp, createTcpXmpp };

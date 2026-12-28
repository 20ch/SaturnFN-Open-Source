'use strict';
// The server end of RFC 6455 shared by the game's matchmaking socket (matchmaking.js) and the match relay (relay.js).
// Each keeps its own frame reader: they accept different opcodes, sizes and rates.
const crypto = require('node:crypto');

/** A client's Sec-WebSocket-Key: 16 bytes in base64. */
const isWebSocketKey = key => typeof key === 'string' && /^[A-Za-z0-9+/]{22}==$/.test(key);

/** Answers an upgrade this server will not serve, before any WebSocket byte. */
const refuseUpgrade = socket => socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');

/** Completes the handshake for a key that passed isWebSocketKey. */
function acceptWebSocket(socket, key) {
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay?.(true);
  socket.on('error', () => {});
}

/** One unmasked, unfragmented server frame: opcode 1 text, 2 binary, 8 close, 9 ping, 10 pong.
 *  Built in one allocation: the relay frames every game packet, so the payload is copied once, not twice. */
function frame(payload, opcode) {
  const data = typeof payload === 'string' || !(payload instanceof Uint8Array) ? Buffer.from(payload) : payload, length = data.length;
  const headerLength = length < 126 ? 2 : length <= 65535 ? 4 : 10, out = Buffer.allocUnsafe(headerLength + length);
  out[0] = 0x80 | opcode;
  if (length < 126) out[1] = length;
  else if (length <= 65535) { out[1] = 126; out.writeUInt16BE(length, 2); }
  else { out[1] = 127; out.writeBigUInt64BE(BigInt(length), 2); }
  out.set(data, headerLength);
  return out;
}

module.exports = { isWebSocketKey, refuseUpgrade, acceptWebSocket, frame };

'use strict';
// Authenticated game transport. Only participants reserved by matchmaking can use it;
// no client can choose an Internet destination or another match's peer.
const crypto = require('node:crypto');
const { isWebSocketKey, refuseUpgrade, acceptWebSocket, frame } = require('./websocket');

const MAX_DATAGRAM = 65507;
const MAX_BUFFER = 2 * 1024 * 1024;
const MAX_CONTROL_FRAMES_PER_SECOND = 64;
const MAX_PACKETS_PER_SECOND = 8000;
const MAX_BYTES_PER_SECOND = 8 * 1024 * 1024;
// A match's peers: its host and up to 100 players (a Linux match server hosts without playing).
const MAX_PEERS = 101;
// The host carries every guest's traffic: its limits grow by one step for each 16 guests.
const GUESTS_PER_HOST_STEP = 16;
const hostScale = match => Math.max(1, Math.ceil((match.peers.size - 1) / GUESTS_PER_HOST_STEP));

class RelayHub {
  constructor({ onConnect = () => {}, onDisconnect = () => {}, isAuthorized = () => true } = {}) {
    this.matches = new Map(); this.jobs = new Map(); this.tokens = new Map();
    Object.assign(this, { onConnect, onDisconnect, isAuthorized });
  }

  create(matchId, hostJobId, jobIds) {
    if (typeof matchId !== 'string' || !matchId || this.matches.has(matchId) || !Array.isArray(jobIds) ||
        jobIds.length < 2 || jobIds.length > MAX_PEERS || new Set(jobIds).size !== jobIds.length ||
        !jobIds.includes(hostJobId) || jobIds.some(id => typeof id !== 'string' || !id || this.jobs.has(id)))
      throw new Error('Invalid relay reservation.');
    const match = { id: matchId, peers: new Map(), removing: false, nextPeerId: 0 };
    const result = new Map();
    for (const jobId of [hostJobId, ...jobIds.filter(id => id !== hostJobId)]) result.set(jobId, this.reserve(match, jobId));
    this.matches.set(matchId, match);
    return result;
  }

  /** One more guest of a match that still takes players. A departed guest's number is never given again: the host may still
   *  hold its connection. */
  add(matchId, jobId) {
    const match = this.matches.get(matchId);
    if (!match || typeof jobId !== 'string' || !jobId || this.jobs.has(jobId) || match.nextPeerId >= MAX_PEERS) throw new Error('Invalid relay reservation.');
    return this.reserve(match, jobId);
  }

  reserve(match, jobId) {
    const peerId = match.nextPeerId++, token = crypto.randomBytes(32).toString('hex'), role = peerId === 0 ? 'host' : 'guest';
    const peer = { jobId, peerId, token, role, match, socket: null, timer: null, authorizedUntil: 0,
      inbound: { windowStart: Date.now(), packets: 0, bytes: 0 } };
    match.peers.set(peerId, peer); this.jobs.set(jobId, peer); this.tokens.set(token, peer);
    return { token, peerId, role };
  }

  authorized(peer, fresh = false) {
    if (!peer) return false;
    const time = Date.now();
    if (!fresh && time < peer.authorizedUntil) return true;
    peer.authorizedUntil = 0;
    try { if (this.isAuthorized(peer.jobId) !== true) return false; }
    catch { return false; }
    // Cache packet-traffic checks for one second, including the destination.
    // Handshakes and readiness checks always revalidate the session.
    peer.authorizedUntil = time + 1000;
    return true;
  }

  ready(jobId) {
    const peer = this.jobs.get(jobId), socket = peer?.socket;
    return Boolean(socket && !socket.destroyed && !socket.writableEnded && this.authorized(peer, true));
  }

  removePeer(jobId) {
    const peer = this.jobs.get(jobId);
    if (!peer) return;
    if (peer.role === 'host') { this.remove(peer.match.id); return; }
    peer.removed = true;
    this.jobs.delete(jobId); this.tokens.delete(peer.token); peer.match.peers.delete(peer.peerId);
    clearInterval(peer.timer); peer.socket?.destroy();
  }

  remove(matchId) {
    const match = this.matches.get(matchId);
    if (!match) return;
    match.removing = true; this.matches.delete(matchId);
    for (const peer of match.peers.values()) {
      this.jobs.delete(peer.jobId); this.tokens.delete(peer.token); clearInterval(peer.timer);
      peer.socket?.destroy();
    }
  }

  upgrade(req, socket, head = Buffer.alloc(0)) {
    let url;
    try { url = new URL(req.url, 'http://localhost'); }
    catch { refuseUpgrade(socket); return true; }
    if (url.pathname !== '/v1/matchmaking/relay') return false;
    const peer = this.tokens.get(url.searchParams.get('ticket') || ''), key = req.headers['sec-websocket-key'];
    if (!peer || peer.socket || !this.authorized(peer, true) || req.method !== 'GET' || req.headers['sec-websocket-version'] !== '13' || !isWebSocketKey(key) ||
        !String(req.headers.upgrade || '').toLowerCase().includes('websocket') ||
        !String(req.headers.connection || '').toLowerCase().split(/\s*,\s*/).includes('upgrade')) {
      refuseUpgrade(socket); return true;
    }
    // A capability is consumed at the handshake; disconnected transports need a new reservation.
    this.tokens.delete(peer.token); peer.socket = socket;
    acceptWebSocket(socket, key);
    let buffer = Buffer.alloc(0), lastActivity = Date.now(), windowStart = Date.now(), packets = 0, bytes = 0, controls = 0;
    peer.timer = setInterval(() => {
      if (!this.authorized(peer, true) || Date.now() - lastActivity > 60000) return socket.destroy();
      if (socket.writableLength < MAX_BUFFER) socket.write(frame(Buffer.alloc(0), 9));
    }, 20000);
    peer.timer.unref?.();
    socket.once('close', () => {
      clearInterval(peer.timer); peer.socket = null;
      if (!peer.match.removing && !peer.removed) this.onDisconnect(peer.jobId);
    });
    const receive = data => {
      if (peer.removed || peer.match.removing || socket.destroyed || socket.writableEnded) return;
      if (!this.authorized(peer)) return socket.destroy();
      // Most reads hold whole frames: only a partial frame left from the last read needs a copy.
      buffer = buffer.length ? Buffer.concat([buffer, data]) : data;
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 15, code = buffer[1] & 127;
        if ((buffer[0] & 0xf0) !== 0x80 || !(buffer[1] & 128) || ![2, 8, 9, 10].includes(opcode) || code === 127)
          return socket.destroy();
        let length = code, offset = 2;
        if (code === 126) {
          if (buffer.length < 4) break;
          length = buffer.readUInt16BE(2); offset = 4;
          if (length < 126) return socket.destroy();
        }
        if (length > MAX_DATAGRAM + 2 || (opcode !== 2 && (length > 125 || (opcode === 8 && length === 1)))) return socket.destroy();
        if (buffer.length < offset + 4 + length) break;
        // Count every frame, including empty pings/pongs, before copying or replying.
        if (Date.now() - windowStart >= 1000) { windowStart = Date.now(); packets = bytes = controls = 0; }
        const scale = peer.role === 'host' ? hostScale(peer.match) : 1;
        if (++packets > MAX_PACKETS_PER_SECOND * scale || (bytes += offset + 4 + length) > MAX_BYTES_PER_SECOND * scale ||
            (opcode !== 2 && ++controls > MAX_CONTROL_FRAMES_PER_SECOND)) return socket.destroy();
        const mask = buffer.subarray(offset, offset + 4); offset += 4;
        const payload = Buffer.from(buffer.subarray(offset, offset + length)); buffer = buffer.subarray(offset + length);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        lastActivity = Date.now();
        if (opcode === 8) { socket.end(frame(payload, 8)); return; }
        if (opcode === 9) { if (socket.writableLength < MAX_BUFFER) socket.write(frame(payload, 10)); continue; }
        if (opcode === 10) continue;
        if (payload.length < 3) return socket.destroy();
        const peerId = payload.readUInt16BE(0);
        if (peerId === 0 || (peer.role === 'guest' && peerId !== peer.peerId)) return socket.destroy();
        const target = peer.match.peers.get(peer.role === 'host' ? peerId : 0);
        // Replies already emitted by Unreal may race a guest's departure.
        if (!target && peer.role === 'host') continue;
        if (!target || target === peer) return socket.destroy();
        if (!target.socket || target.socket.destroyed || target.socket.writableEnded || target.socket.writableLength >= MAX_BUFFER) continue;
        if (!this.authorized(target)) { target.socket.destroy(); continue; }
        // Several guests must not multiply the elected host's allowed inbound load.
        // Drop excess UDP traffic rather than disconnecting an innocent participant
        // that happens to arrive after somebody else exhausted this target's window.
        const inbound = target.inbound, targetScale = target.role === 'host' ? hostScale(target.match) : 1;
        if (Date.now() - inbound.windowStart >= 1000) { inbound.windowStart = Date.now(); inbound.packets = inbound.bytes = 0; }
        if (inbound.packets >= MAX_PACKETS_PER_SECOND * targetScale || inbound.bytes + payload.length > MAX_BYTES_PER_SECOND * targetScale) continue;
        inbound.packets++; inbound.bytes += payload.length;
        target.socket.write(frame(payload, 2));
      }
      if (buffer.length > MAX_DATAGRAM + 10) socket.destroy();
    };
    socket.on('data', receive);
    this.onConnect(peer.jobId);
    if (head.length) receive(head);
    return true;
  }

  close() { for (const id of [...this.matches.keys()]) this.remove(id); }
}

module.exports = { RelayHub, MAX_DATAGRAM, MAX_PEERS };

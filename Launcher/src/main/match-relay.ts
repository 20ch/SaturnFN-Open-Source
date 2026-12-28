import dgram, { type Socket as DatagramSocket } from 'node:dgram';

/** `direct`: the VPS's mark on a guest of a Linux match server, which may also take this guest's packets over plain UDP. */
export type MatchRelayConfig = { url: string; role: 'host' | 'guest'; peerId: number; direct?: boolean };
export type MatchRelay = { address: '127.0.0.1'; port: number; close(): void; closed: Promise<void> };
const MAX_DATAGRAM = 65507;
/** The highest guest number: a LateGame match on a Linux match server has 100 players, all relay guests (the server is peer 0). */
export const MAX_RELAY_PEER = 100;
const MAX_BUFFER = 2 * 1024 * 1024;
// Unreal opens its UDP driver after the lobby travel. An early packet can receive
// an ICMP refusal; local UDP buffer pressure also drops individual datagrams.
const DROPPED_DATAGRAM_ERRORS = new Set(['ECONNREFUSED', 'ENOBUFS', 'EAGAIN', 'EWOULDBLOCK']);
// Direct UDP to a Linux match server (Tools/Darling/match-server.js openHostRelay speaks the other side). Over TCP, one lost
// packet holds back every later one, and the VPS adds a hop: a guest asks the server through the relay (DIRECT_PING, every 2 s),
// receives its address, port and a token (DIRECT_OFFER), and says HELLO with that token over UDP. Once the server acknowledges,
// the game's packets go straight to it; without an acknowledgement for DIRECT_FRESH_MS they go through the VPS again.
// Datagrams: [0][game packet], HELLO [1][peer u16][token], ACK [2][peer u16].
const DIRECT_MAGIC = Buffer.from('SaturnFN-direct\0', 'latin1');
const DIRECT_PING = 1, DIRECT_OFFER = 2, DIRECT_DATA = 0, DIRECT_HELLO = 1, DIRECT_ACK = 2;
const DIRECT_TOKEN_BYTES = 32, DIRECT_INTERVAL_MS = 2000, DIRECT_FRESH_MS = 5000;
const isDirectControl = (data: Buffer, type: number) => data.length > DIRECT_MAGIC.length && data[DIRECT_MAGIC.length] === type &&
  data.subarray(0, DIRECT_MAGIC.length).equals(DIRECT_MAGIC);

/** An address on the Internet: never a private, loopback, link-local, carrier-grade NAT or multicast one. */
export function isPublicIPv4(address: string): boolean {
  const parts = address.split('.');
  if (parts.length !== 4 || parts.some(part => !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255)) return false;
  const [a, b] = parts.map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168));
}

/** Carries Unreal's ordinary UDP packets over one outbound authenticated WebSocket.
 *  Each guest gets a distinct local UDP source on the host, preserving NetDriver connections. */
export function openMatchRelay(config: MatchRelayConfig, signal: AbortSignal): Promise<MatchRelay> {
  return new Promise((resolve, reject) => {
    let url: URL;
    try { url = new URL(config.url); } catch { reject(new Error('Adresse du relais invalide.')); return; }
    if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/v1/matchmaking/relay' ||
        !['host', 'guest'].includes(config.role) || !Number.isInteger(config.peerId) || config.peerId < 0 || config.peerId > MAX_RELAY_PEER ||
        (config.role === 'host') !== (config.peerId === 0) || (url.protocol === 'ws:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) {
      reject(new Error('Configuration du relais invalide.')); return;
    }
    if (signal.aborted) { reject(new Error('Connexion au relais annulée.')); return; }
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch { reject(new Error('Le relais de partie est inaccessible.')); return; }
    ws.binaryType = 'arraybuffer';
    const sockets = new Map<number, DatagramSocket>(), pending = new Map<number, Buffer[]>();
    let guest: DatagramSocket | null = null, guestPort = 0, gamePort = 0, settled = false, stopped = false, connected = false;
    let finishClosed: () => void = () => {};
    const closed = new Promise<void>(done => { finishClosed = done; });
    // Direct UDP, for a guest the VPS marked: the server's endpoint once offered, and when it last acknowledged a HELLO.
    const wantsDirect = config.role === 'guest' && config.direct === true;
    // A local test relay (ws://127.0.0.1, checked above) may offer the loopback address; a real one only a public address.
    const localRelay = url.protocol === 'ws:';
    type DirectPath = { socket: DatagramSocket; address: string; port: number; hello: Buffer; ackAt: number };
    let direct: DirectPath | null = null, directTimer: ReturnType<typeof setInterval> | null = null;
    const ignore = () => {};
    const closeDirect = () => {
      const current = direct; direct = null;
      if (current) { try { current.socket.close(); } catch { /* not bound */ } }
    };
    const stop = (reason?: string) => {
      if (stopped) return;
      stopped = true; clearTimeout(timer); signal.removeEventListener('abort', abort);
      if (directTimer) clearInterval(directTimer);
      closeDirect();
      for (const socket of sockets.values()) { try { socket.close(); } catch { /* not bound */ } }
      if (guest) { try { guest.close(); } catch { /* not bound */ } }
      sockets.clear(); pending.clear();
      try { ws.close(); } catch { /* handshake failed */ }
      if (!settled) { settled = true; reject(new Error(reason || 'Connexion au relais annulée.')); }
      finishClosed();
    };
    const abort = () => stop();
    const timer = setTimeout(() => stop('Le relais de partie ne répond pas.'), 15000);
    timer.unref?.();
    signal.addEventListener('abort', abort, { once: true });
    const send = (peerId: number, data: Buffer) => {
      if (stopped || ws.readyState !== WebSocket.OPEN || data.length < 1 || data.length > MAX_DATAGRAM || ws.bufferedAmount > MAX_BUFFER) return;
      const packet = Buffer.allocUnsafe(data.length + 2); packet.writeUInt16BE(peerId); data.copy(packet, 2);
      try { ws.send(packet); } catch { stop('La connexion au relais a été interrompue.'); }
    };
    const directUp = () => direct !== null && Date.now() - direct.ackAt < DIRECT_FRESH_MS;
    // The game's packet for the server: straight over UDP while the server acknowledges, otherwise through the VPS.
    const forward = (data: Buffer) => {
      if (direct && directUp() && data.length < MAX_DATAGRAM) {
        const packet = Buffer.allocUnsafe(data.length + 1); packet[0] = DIRECT_DATA; data.copy(packet, 1);
        direct.socket.send(packet, direct.port, direct.address, ignore);
        return;
      }
      send(config.peerId, data);
    };
    const directPing = Buffer.concat([DIRECT_MAGIC, Buffer.from([DIRECT_PING])]);
    const directTick = () => {
      send(config.peerId, directPing);
      if (direct) direct.socket.send(direct.hello, direct.port, direct.address, ignore);
    };
    // The server's offer: magic, type, port u16, token, address length, address.
    const acceptOffer = (data: Buffer) => {
      const base = DIRECT_MAGIC.length + 1, tokenEnd = base + 2 + DIRECT_TOKEN_BYTES;
      if (data.length < tokenEnd + 2) return;
      const port = data.readUInt16BE(base), length = data[tokenEnd];
      const address = data.subarray(tokenEnd + 1).toString('latin1');
      if (data.length !== tokenEnd + 1 + length || port < 1024 || !(isPublicIPv4(address) || (localRelay && address === '127.0.0.1'))) return;
      const hello = Buffer.alloc(3 + DIRECT_TOKEN_BYTES);
      hello[0] = DIRECT_HELLO; hello.writeUInt16BE(config.peerId, 1); data.copy(hello, 3, base + 2, tokenEnd);
      if (direct && direct.address === address && direct.port === port) { direct.hello = hello; return; }
      closeDirect();
      const socket = dgram.createSocket('udp4');
      const current: DirectPath = { socket, address, port, hello, ackAt: 0 };
      direct = current;
      // A network that refuses UDP only leaves this guest on the VPS relay.
      socket.on('error', () => { if (direct === current) closeDirect(); });
      socket.on('message', (message, remote) => {
        if (direct !== current || remote.address !== address || remote.port !== port || message.length < 2) return;
        if (message[0] === DIRECT_ACK && message.length === 3 && message.readUInt16BE(1) === config.peerId) current.ackAt = Date.now();
        else if (message[0] === DIRECT_DATA && guest && gamePort) guest.send(message.subarray(1), gamePort, '127.0.0.1', datagramError);
      });
      socket.bind(0, () => { if (direct === current && !stopped) socket.send(current.hello, port, address, ignore); });
    };
    const resolveReady = () => {
      if (!connected || stopped || settled || (config.role === 'guest' && guestPort === 0)) return;
      settled = true; clearTimeout(timer);
      resolve({ address: '127.0.0.1', port: config.role === 'host' ? 7777 : guestPort, close: () => stop(), closed });
    };
    const datagramError = (error: Error | null) => {
      if (error && !DROPPED_DATAGRAM_ERRORS.has((error as NodeJS.ErrnoException).code || ''))
        stop('Le transport local de la partie a échoué.');
    };
    const sendToHost = (peerId: number, data: Buffer) => {
      const existing = sockets.get(peerId);
      if (existing) {
        const queue = pending.get(peerId);
        if (queue) { if (queue.length < 32) queue.push(data); }
        else existing.send(data, datagramError);
        return;
      }
      const socket = dgram.createSocket('udp4'); sockets.set(peerId, socket); pending.set(peerId, [data]);
      socket.on('error', datagramError);
      socket.on('message', reply => send(peerId, reply));
      socket.bind(0, '127.0.0.1', () => {
        if (stopped) return;
        socket.connect(7777, '127.0.0.1', () => {
          if (stopped) return;
          const queue = pending.get(peerId) || []; pending.delete(peerId);
          for (const packet of queue) socket.send(packet, datagramError);
        });
      });
    };
    if (config.role === 'guest') {
      guest = dgram.createSocket('udp4');
      guest.on('error', datagramError);
      guest.on('message', (data, remote) => {
        if (remote.address !== '127.0.0.1' || (gamePort && gamePort !== remote.port)) return;
        gamePort = remote.port; forward(data);
      });
      guest.bind(0, '127.0.0.1', () => {
        if (stopped || !guest) return;
        const address = guest.address(); guestPort = typeof address === 'string' ? 0 : address.port;
        // The native lobby conversion reserves this exact destination for the host.
        if (guestPort === 7777) { stop('Le port local du relais est indisponible.'); return; }
        resolveReady();
      });
    }
    ws.addEventListener('open', () => {
      connected = true;
      if (wantsDirect && !stopped) { directTick(); directTimer = setInterval(directTick, DIRECT_INTERVAL_MS); directTimer.unref?.(); }
      resolveReady();
    });
    ws.addEventListener('error', () => stop('Le relais de partie est inaccessible.'));
    ws.addEventListener('close', () => stop('La connexion au relais a été interrompue.'));
    ws.addEventListener('message', event => {
      if (stopped || !(event.data instanceof ArrayBuffer)) { stop('Paquet du relais invalide.'); return; }
      const packet = Buffer.from(event.data);
      if (packet.length < 3 || packet.length > MAX_DATAGRAM + 2) { stop('Paquet du relais invalide.'); return; }
      const peerId = packet.readUInt16BE(0), data = packet.subarray(2);
      if (peerId === 0 || peerId > MAX_RELAY_PEER || (config.role === 'guest' && peerId !== config.peerId)) { stop('Participant du relais invalide.'); return; }
      if (config.role === 'host') sendToHost(peerId, data);
      else if (wantsDirect && isDirectControl(data, DIRECT_OFFER)) acceptOffer(data);
      else if (guest && gamePort) guest.send(data, gamePort, '127.0.0.1', datagramError);
    });
  });
}

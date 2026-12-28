'use strict';
const fs = require('node:fs');
const { open, rename, stat, unlink, statfs } = fs.promises;
const { join } = require('node:path');
const { randomBytes } = require('node:crypto');
const { pipeline } = require('node:stream/promises');

const MB = 1024 * 1024, MINUTE = 60000;
const UPLOAD = 15 * MINUTE, KEEP = 48 * 60 * MINUTE, LINK = 10 * MINUTE;
const ID = /^[a-f0-9]{24}$/;

// AVAssetWriter and AVAssetExportSession emit ordinary nonfragmented MP4s.
// Walk box headers only. Never decode untrusted media inside the game service.
async function movie(file, size) {
  let at = 0, video = false, index = false;
  const box = Buffer.alloc(8);
  for (let count = 0; at < size && count < 64; count++) {
    if ((await file.read(box, 0, 8, at)).bytesRead !== 8) return false;
    const name = box.toString('latin1', 4);
    let length = box.readUInt32BE(), header = 8;
    // Apple uses an extended 64-bit size for mdat even in very short recordings.
    if (length === 1) {
      if ((await file.read(box, 0, 8, at + 8)).bytesRead !== 8) return false;
      length = Number(box.readBigUInt64BE());
      header = 16;
    }
    if (length < header || at + length > size || (!at && name !== 'ftyp')) return false;
    if (name === 'moov' && length > header) index = true;
    if (name === 'mdat' && length > header) video = true;
    at += length;
  }
  return at === size && video && index;
}

function reportVideos(dir, store) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const links = new Map(), busy = new Map(), transfers = new Map();
  const file = (id, ext = 'mp4') => join(dir, id + '.' + ext);
  const info = path => stat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
  async function sweep() {
    const now = store.clock();
    for (const [token, link] of links) if (link.expires <= now) links.delete(token);
    for (const name of await fs.promises.readdir(dir)) {
      const match = /^([a-f0-9]{24})\.(part|mp4)$/.exec(name);
      if (!match || busy.has(match[1])) continue;
      const path = join(dir, name), metadata = await info(path);
      if (metadata && !busy.has(match[1]) && now - metadata.mtimeMs >= (match[2] === 'part' ? UPLOAD : KEEP)) {
        transfers.delete(match[1]);
        await unlink(path).catch(() => {});
      }
    }
  }
  const clean = () => sweep().catch(() => console.error('Nettoyage des vidéos de signalement impossible.'));
  void clean();
  const timer = setInterval(clean, MINUTE);
  timer.unref();

  async function put(req, id, accountId) {
    if (!ID.test(id) || !store.statement('SELECT 1 FROM player_reports WHERE id=? AND accused_id=? AND created_at>?')
      .get(id, accountId, store.clock() - UPLOAD)) return 403;
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(req.headers['content-range']);
    if (!range || req.headers['content-type'] !== 'video/mp4') return 400;
    const [start, end, total] = range.slice(1).map(Number), length = end - start + 1;
    if (total > 512 * MB || end >= total || start > end || length !== Math.min(MB, total - start) ||
        start % MB || Number(req.headers['content-length']) !== length) return 400;
    if (busy.has(id) || busy.size >= 8) return 429;
    busy.set(id, null);
    try {
      const disk = await statfs(dir);
      if (disk.bavail * disk.bsize < 4096 * MB) return 507;
      const part = file(id, 'part'), complete = file(id);
      const finished = await info(complete);
      if (finished) { req.resume(); return finished.size === total ? 204 : 409; }
      const offset = (await info(part))?.size ?? 0;
      if (transfers.has(id) && transfers.get(id).total !== total) return 409;
      if (offset === end + 1 && end + 1 < total) { req.resume(); return 204; }
      if (offset !== start) return 409;
      // Start from the persisted offset, so a retry never counts the same bytes twice.
      const transfer = { total, received: offset, updated: store.clock() };
      busy.set(id, transfer);
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
        transfer.received += chunk.length;
        transfer.updated = store.clock();
      }
      const data = Buffer.concat(chunks);
      if (data.length !== length || (!start && (length < 8 || data.toString('latin1', 4, 8) !== 'ftyp'))) return 400;
      const output = await open(part, start ? 'r+' : 'w+', 0o600);
      let valid = false;
      try {
        if ((await output.write(data, 0, length, start)).bytesWritten !== length) throw Error('Incomplete chunk');
        if (end + 1 !== total) {
          transfers.set(id, transfer);
          return 204;
        }
        valid = await movie(output, total);
      } finally { await output.close(); }
      transfers.delete(id);
      if (!valid) { await unlink(part); return 400; }
      await rename(part, complete);
      return 204;
    } finally { busy.delete(id); }
  }

  async function link(id, messageId) {
    if (typeof id !== 'string' || !ID.test(id) || typeof messageId !== 'string') return null;
    const report = store.statement('SELECT created_at FROM player_reports WHERE id=? AND message_id=?').get(id, messageId);
    if (!report) return null;
    const transfer = busy.get(id) ?? transfers.get(id), metadata = await info(file(id)), now = store.clock();
    if (!metadata) {
      if (now >= report.created_at + UPLOAD + KEEP) return { status: 'expired' };
      if (now >= report.created_at + UPLOAD) return { status: 'unavailable' };
      if (transfer) {
        const percent = Math.min(99, Math.floor(100 * transfer.received / transfer.total));
        return { status: now - transfer.updated >= MINUTE ? 'stalled' : 'uploading', percent };
      }
      // An interrupted upload can outlive a service restart. Wait for the next range before reporting a percentage.
      return { status: await info(file(id, 'part')) ? 'stalled' : 'missing' };
    }
    if (metadata.mtimeMs + KEEP <= now) return { status: 'expired' };
    const key = randomBytes(32).toString('hex');
    links.set(key, { id, expires: Math.min(now + LINK, metadata.mtimeMs + KEEP) });
    return { status: 'ready', key };
  }

  async function stream(req, res, key) {
    const grant = links.get(key);
    const metadata = grant && grant.expires > store.clock() && await info(file(grant.id));
    res.setHeader('Cache-Control', 'private, no-store');
    if (!metadata) { res.writeHead(404); res.end(); return; }
    const size = metadata.size, range = req.headers.range;
    let start = 0, end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        start = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0);
        if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
      }
      if (!match || start > end) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }); res.end(); return; }
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
    }
    res.writeHead(range ? 206 : 200, { 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1,
      'Content-Disposition': 'inline; filename="replay.mp4"', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; media-src 'self'; sandbox", 'Accept-Ranges': 'bytes' });
    if (req.method === 'HEAD') return res.end();
    await pipeline(fs.createReadStream(file(grant.id), { start, end }), res).catch(() => res.destroy());
  }
  return { put, link, stream, sweep, close: () => clearInterval(timer) };
}

module.exports = { reportVideos };

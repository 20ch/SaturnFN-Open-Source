'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ACCOUNT_ID } = require('./profiles');

// Keep locally issued sessions valid when the backend is restarted while the
// client is still open. Only token hashes are saved; Epic credentials are never
// involved. Sessions of another account (the player switched accounts) are dropped.
class LocalSessions {
  constructor(saved, clock = Date.now, accountId = ACCOUNT_ID) {
    this.file = path.join(saved, 'sessions.json');
    this.clock = clock; this.accountId = accountId;
    this.entries = new Map();
    let data;
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('Impossible de lire les sessions locales.'); }
    if (data !== undefined) {
      if (data.version !== 1 || !Array.isArray(data.tokens)) throw new Error('Sessions locales invalides.');
      for (const entry of data.tokens) {
        if (typeof entry?.digest === 'string' && /^[a-f0-9]{64}$/.test(entry.digest) &&
            entry.accountId === accountId && Number.isFinite(entry.expiresAt) && entry.expiresAt > this.clock())
          this.entries.set(entry.digest, { accountId, expiresAt: entry.expiresAt });
      }
    }
  }
  digest(token) {
    return typeof token === 'string' && /^[a-f0-9]{64}$/.test(token) ? crypto.createHash('sha256').update(token).digest('hex') : null;
  }
  entry(token) {
    const digest = this.digest(token), entry = this.entries.get(digest);
    if (entry && entry.expiresAt <= this.clock()) { this.entries.delete(digest); this.save(); return undefined; }
    return entry;
  }
  has(token) { return this.entry(token) !== undefined; }
  get(token) { return this.entry(token)?.accountId; }
  expiresAt(token) { return this.entry(token)?.expiresAt; }
  set(token, accountId, expiresAt) {
    const digest = this.digest(token);
    if (!digest || accountId !== this.accountId || !Number.isFinite(expiresAt) || expiresAt <= this.clock())
      throw new Error('Session locale invalide.');
    this.entries.set(digest, { accountId, expiresAt }); this.save(); return this;
  }
  delete(token) {
    const removed = this.entries.delete(this.digest(token));
    if (removed) this.save();
    return removed;
  }
  save() {
    for (const [digest, entry] of this.entries) if (entry.expiresAt <= this.clock()) this.entries.delete(digest);
    const data = { version: 1, tokens: [...this.entries].map(([digest, entry]) => ({ digest, ...entry })) };
    const temporary = `${this.file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, this.file);
    } finally { try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  }
}
module.exports = { LocalSessions };

'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);
const N = 16384, R = 8, P = 1, KEY_BYTES = 64;

// The same password typed on two Macs can reach us in two Unicode forms (é as one or two code points).
const normalize = password => String(password).normalize('NFC');

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(normalize(password), salt, KEY_BYTES, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [n, r, p] = parts.slice(1, 4).map(Number);
  // Bounded parameters: a tampered hash must not make one login allocate gigabytes.
  if (!Number.isInteger(n) || n < 2 || n > 2 ** 17 || (n & (n - 1)) !== 0 || !Number.isInteger(r) || r < 1 || r > 16 ||
      !Number.isInteger(p) || p < 1 || p > 4) return false;
  const salt = Buffer.from(parts[4], 'base64'), expected = Buffer.from(parts[5], 'base64');
  if (!salt.length || expected.length < 16 || expected.length > 128) return false;
  const key = await scrypt(normalize(password), salt, expected.length, { N: n, r, p, maxmem: 256 * n * r + 1024 * 1024 });
  return crypto.timingSafeEqual(key, expected);
}

// Compared against when the username does not exist, so a wrong username costs as long as a wrong password.
let dummy;
const dummyHash = () => (dummy ??= hashPassword(crypto.randomBytes(16).toString('hex')));

module.exports = { hashPassword, verifyPassword, dummyHash };

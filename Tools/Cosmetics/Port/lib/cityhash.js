'use strict';
// CityHash64 v1.1 (Google), the hash IoStore uses for global object ids. A 17.40 import names an object by
// FPackageObjectIndex: two type bits over the CityHash64 of its lowercase UTF-16 path, outers joined by "/"
// ("/game/x/asset/asset", "/script/engine/actor"). Computing it resolves imports without reading the packages
// they live in.
const MASK = (1n << 64n) - 1n;
const K0 = 0xc3a5c85c97cb3127n, K1 = 0xb492b66fbe98f273n, K2 = 0x9ae16a3b2f90404fn, K_MUL = 0x9ddfea08eb382d69n;
const mul = (a, b) => (a * b) & MASK;
const add = (...values) => values.reduce((sum, v) => (sum + v) & MASK, 0n);
const rotate = (v, shift) => shift === 0n ? v : ((v >> shift) | (v << (64n - shift))) & MASK;
const shiftMix = v => v ^ (v >> 47n);
const fetch64 = (s, at) => s.readBigUInt64LE(at);
const fetch32 = (s, at) => BigInt(s.readUInt32LE(at));
function byteSwap(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b.readBigUInt64BE(0); }

function hashLen16(u, v, multiplier = K_MUL) {
  let a = mul(u ^ v, multiplier); a ^= a >> 47n;
  let b = mul(v ^ a, multiplier); b ^= b >> 47n;
  return mul(b, multiplier);
}
function hashLen0to16(s, n) {
  const length = BigInt(n);
  if (n >= 8) {
    const m = add(K2, length * 2n), a = add(fetch64(s, 0), K2), b = fetch64(s, n - 8);
    return hashLen16(add(mul(rotate(b, 37n), m), a), mul(add(rotate(a, 25n), b), m), m);
  }
  if (n >= 4) return hashLen16(add(length, (fetch32(s, 0) << 3n) & MASK), fetch32(s, n - 4), add(K2, length * 2n));
  if (n > 0) {
    const y = add(BigInt(s[0]), BigInt(s[n >> 1]) << 8n), z = add(length, BigInt(s[n - 1]) << 2n);
    return mul(shiftMix(mul(y, K2) ^ mul(z, K0)), K2);
  }
  return K2;
}
function hashLen17to32(s, n) {
  const m = add(K2, BigInt(n) * 2n), a = mul(fetch64(s, 0), K1), b = fetch64(s, 8), c = mul(fetch64(s, n - 8), m), d = mul(fetch64(s, n - 16), K2);
  return hashLen16(add(rotate(add(a, b), 43n), rotate(c, 30n), d), add(a, rotate(add(b, K2), 18n), c), m);
}
function hashLen33to64(s, n) {
  const m = add(K2, BigInt(n) * 2n);
  let a = mul(fetch64(s, 0), K2), b = fetch64(s, 8);
  const c = fetch64(s, n - 24), d = fetch64(s, n - 32), e = mul(fetch64(s, 16), K2), f = mul(fetch64(s, 24), 9n), g = fetch64(s, n - 8), h = mul(fetch64(s, n - 16), m);
  const u = add(rotate(add(a, g), 43n), mul(add(rotate(b, 30n), c), 9n)), v = add(add(a, g) ^ d, f, 1n), w = add(byteSwap(mul(add(u, v), m)), h);
  const x = add(rotate(add(e, f), 42n), c), y = mul(add(byteSwap(mul(add(v, w), m)), g), m), z = add(e, f, c);
  a = add(byteSwap(add(mul(add(x, z), m), y)), b);
  b = mul(shiftMix(add(mul(add(z, a), m), d, h)), m);
  return add(b, x);
}
function weakHashLen32WithSeeds(s, at, a, b) {
  const w = fetch64(s, at), x = fetch64(s, at + 8), y = fetch64(s, at + 16), z = fetch64(s, at + 24);
  a = add(a, w); b = rotate(add(b, a, z), 21n);
  const c = a; a = add(a, x, y); b = add(b, rotate(a, 44n));
  return [add(a, z), add(b, c)];
}

/** CityHash64 of a byte buffer, as an unsigned 64-bit BigInt. */
function cityHash64(s) {
  let n = s.length;
  if (n <= 32) return n <= 16 ? hashLen0to16(s, n) : hashLen17to32(s, n);
  if (n <= 64) return hashLen33to64(s, n);
  let x = fetch64(s, n - 40), y = add(fetch64(s, n - 16), fetch64(s, n - 56)), z = hashLen16(add(fetch64(s, n - 48), BigInt(n)), fetch64(s, n - 24));
  let v = weakHashLen32WithSeeds(s, n - 64, BigInt(n), z), w = weakHashLen32WithSeeds(s, n - 32, add(y, K1), x);
  x = add(mul(x, K1), fetch64(s, 0));
  let at = 0;
  n = (n - 1) & ~63;
  do {
    x = mul(rotate(add(x, y, v[0], fetch64(s, at + 8)), 37n), K1);
    y = mul(rotate(add(y, v[1], fetch64(s, at + 48)), 42n), K1);
    x ^= w[1]; y = add(y, v[0], fetch64(s, at + 40)); z = mul(rotate(add(z, w[0]), 33n), K1);
    v = weakHashLen32WithSeeds(s, at, mul(v[1], K1), add(x, w[0]));
    w = weakHashLen32WithSeeds(s, at + 32, add(z, w[1]), add(y, fetch64(s, at + 16)));
    [z, x] = [x, z]; at += 64; n -= 64;
  } while (n !== 0);
  return hashLen16(add(hashLen16(v[0], w[0]), mul(shiftMix(y), K1), z), add(hashLen16(v[1], w[1]), x));
}

const TYPE = { export: 0n, script: 1n, package: 2n };
/** The FPackageObjectIndex an import of `objectPath` carries ("/Game/A/B.B" or "/Game/A/B/B", "/Script/X.Y"). */
function objectIndex(objectPath, type = objectPath.startsWith('/Script/') ? 'script' : 'package') {
  const canonical = objectPath.replace(/[.:]/g, '/').toLowerCase();
  return (TYPE[type] << 62n) | (cityHash64(Buffer.from(canonical, 'utf16le')) & ((1n << 62n) - 1n));
}

module.exports = { cityHash64, objectIndex };

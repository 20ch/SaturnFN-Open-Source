// Dev capture only: the first 16-byte randomBytes calls return FIX_RB values, so the LateGame plan is reproducible.
const crypto = require('crypto'); const orig = crypto.randomBytes;
const queue = (process.env.FIX_RB || '').split(',').filter(Boolean);
crypto.randomBytes = function (n, cb) { if (n === 16 && !cb && queue.length) return Buffer.from(queue.shift(), 'hex'); return orig.apply(this, arguments); };

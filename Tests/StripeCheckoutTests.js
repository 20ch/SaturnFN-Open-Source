'use strict';
// No Stripe connection, credentials or actual players. Only loopback HTTP and a disposable SQLite file.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer, readConfig } = require('../Server/Multiplayer/server');
const { AccountStore } = require('../Server/Multiplayer/store');
const { GameProfiles } = require('../Server/Multiplayer/game-profiles');
const { BASE_ITEMS } = require('../Tools/Lobby/profiles');
const CROWN = 'AthenaPickaxe:Pickaxe_SaturnFN_StarCrown';
const SKELETON = 'AthenaCharacter:CID_SaturnFN_Skeleton';
const now = () => Math.floor(Date.now() / 1000);
const signature = (secret, raw, time = now()) => 't=' + time + ',v1=' +
  crypto.createHmac('sha256', secret).update(time + '.' + raw).digest('hex');

async function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-checkout-'));
  const file = path.join(dir, 'store.db');
  const env = { STRIPE_SECRET_KEY: 'sk_test_' + crypto.randomBytes(10).toString('hex'),
    STRIPE_WEBHOOK_SECRET: 'whsec_' + crypto.randomBytes(20).toString('hex'),
    SATURNFN_PUBLIC_URL: 'http://localhost:4000', ...options.env };
  const f = { env, requests: [], logs: [], sessions: new Map() };
  let server, root;
  async function mockStripe(url, init) {
    const params = init.body && Object.fromEntries(init.body);
    f.requests.push({ url, init, params });
    if (f.fail) throw new Error(env.STRIPE_SECRET_KEY + ' confidential');
    if (params) {
      const id = (options.live ? 'cs_live_' : 'cs_test_') + f.requests.length;
      const session = { object: 'checkout.session', id, status: 'open', mode: 'payment', livemode: !!options.live,
        currency: 'eur', payment_status: 'unpaid', client_reference_id: params.client_reference_id,
        metadata: { product: params['metadata[product]'] }, amount_total: Number(params['line_items[0][price_data][unit_amount]']),
        expires_at: Number(params.expires_at), url: 'https://checkout.stripe.com/c/pay/' + id, ...f.override };
      f.sessions.set(id, session);
      return Response.json(session);
    }
    const id = new URL(url).pathname.split('/').pop(), session = f.sessions.get(id);
    const line = { quantity: 1, amount_total: session.amount_total, price: { unit_amount: session.amount_total, currency: 'eur' } };
    return Response.json({ ...session, line_items: { data: [line], has_more: false }, ...f.override });
  }
  async function close() {
    if (server) await new Promise(resolve => server.close(resolve));
    f.store?.close();
  }
  t.after(async () => { await close(); fs.rmSync(dir, { force: true, recursive: true }); });
  f.start = async () => {
    await close();
    const store = f.store = new AccountStore(file);
    const templates = [...BASE_ITEMS, ...(options.missing ? [] : options.noCrown ? [SKELETON] : [SKELETON, CROWN])];
    const profiles = f.profiles = new GameProfiles({ store, game: { lobby: path.resolve(__dirname, '../Tools/Lobby'),
      templates, metadata: Object.fromEntries(templates.map(key => [key, {}])) } });
    if (options.base) profiles.baseItems = [...BASE_ITEMS, SKELETON];
    const { stripe } = readConfig(env);
    server = createServer({ store, stripe: stripe && { ...stripe, fetchImpl: mockStripe },
      game: { profiles, close() {} }, log: line => f.logs.push(line) });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    root = 'http://127.0.0.1:' + server.address().port + '/api/shop/';
  };
  await f.start();
  const a = f.store.register({ username: 'LoginHidden', invite: f.store.createInvite(), passwordHash: 'fixture' });
  f.account = options.unused ? a : f.store.rename(a.accountId, 'PublicPilot');
  f.id = a.accountId;
  f.post = async (route, body, headers = {}) => {
    const res = await fetch(root + route, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });
    return [res.status, await res.json()];
  };
  f.buy = (product = 'skeleton', username = ' publicPILOT ', extra = {}) =>
    f.post('checkout', JSON.stringify({ product, username, ...extra }), { host: 'untrusted.invalid' });
  f.paid = (id = 'cs_test_1') => {
    const session = f.sessions.get(id);
    Object.assign(session, { payment_status: 'paid', status: 'complete', payment_intent: 'pi_' + id.slice(8) });
    return structuredClone({ id: 'evt_' + id.slice(8), object: 'event', type: 'checkout.session.completed',
      livemode: !!options.live, data: { object: session } });
  };
  f.notify = (event, sign = raw => signature(env.STRIPE_WEBHOOK_SECRET, raw)) => {
    const raw = JSON.stringify(event, null, 2);
    return f.post('webhook', raw, { 'stripe-signature': sign(raw) });
  };
  f.locker = () => f.store.locker(f.id);
  return f;
}

const missing = [404, { error: 'account_not_found' }], owned = [409, { error: 'already_owned' }];
const offline = [503, { error: 'unavailable' }], invalid = [400, { error: 'unavailable' }];
const ack = [200, { received: true }];

test('Checkout stays off without both sandbox settings, with live credentials or a public game server', async t => {
  for (const env of [{ STRIPE_SECRET_KEY: '' }, { STRIPE_WEBHOOK_SECRET: '' }, { STRIPE_SECRET_KEY: 'sk_live_invalid' },
    { STRIPE_WEBHOOK_SECRET: 'invalid' }, { SATURNFN_PUBLIC_URL: 'https://game.example.org' }]) {
    const f = await fixture(t, { env });
    assert.deepEqual(await f.buy(), offline);
    assert.deepEqual(await f.post('webhook', '{}'), offline);
    assert.equal(f.requests.length, 0);
    assert.equal(f.store.statement("SELECT count(*) AS n FROM sqlite_master WHERE name = 'stripe_shop_checkouts'").get().n, 0);
  }
});

test('Public display name only, no account or login data in Stripe, reply or logs. Server fixes price and return URLs', async t => {
  for (const [product, cents] of [['full-locker', '1000'], ['skeleton', '500'], ['rename-pack', '500']]) {
    const f = await fixture(t);
    assert.deepEqual(await f.buy(product, 'LoginHidden'), missing);
    assert.deepEqual(await f.buy(product, 'Nobody'), missing);
    assert.deepEqual(await f.buy(product), [200, { url: 'https://checkout.stripe.com/c/pay/cs_test_1' }]);
    assert.equal(f.requests.length, 1);
    const { url, init, params } = f.requests[0];
    assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer ' + f.env.STRIPE_SECRET_KEY);
    assert.equal(params['line_items[0][price_data][unit_amount]'], cents);
    assert.equal(params['line_items[0][price_data][currency]'], 'eur');
    assert.equal(params['line_items[0][quantity]'], '1');
    assert.equal(params['metadata[product]'], product);
    assert.equal(params.mode, 'payment');
    assert.equal(params.success_url, 'http://localhost:4000/shop?checkout=success');
    assert.equal(params.cancel_url, 'http://localhost:4000/shop?checkout=cancel');
    assert.match(params.client_reference_id, /^[0-9a-f-]{36}$/);
    assert.doesNotMatch(JSON.stringify([params, f.logs]), new RegExp('PublicPilot|LoginHidden|sk_test_|whsec_|' + f.id, 'i'));
    assert.deepEqual(f.locker(), { fullLocker: false, items: [] });
  }
});

test('Refuses client pricing, unknown products, invalid input and repeated probes', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.buy('skeleton', 'PublicPilot', { amount: 1 }), invalid);
  assert.deepEqual(await f.buy('__proto__'), invalid);
  assert.deepEqual(await f.buy('skeleton', { username: 'PublicPilot' }), invalid);
  assert.deepEqual(await f.post('checkout', '{'), invalid);
  assert.equal((await f.post('checkout', '{}', { 'content-type': 'text/plain' }))[0], 415);
  assert.equal((await f.post('checkout', 'x'.repeat(1200)))[0], 413);
  assert.deepEqual(await f.buy(), [429, { error: 'unavailable' }]);
  assert.equal(f.requests.length, 0);
});

test('Ownership includes base items, earlier grants and full lockers. Missing build and blocked accounts fail closed', async t => {
  const f = await fixture(t);
  f.store.grantItems('LoginHidden', [SKELETON.replace('Skeleton', 'skeleton')]);
  assert.deepEqual(await f.buy(), owned);
  f.store.setFullLocker('LoginHidden', true);
  assert.deepEqual(await f.buy(), owned);
  assert.deepEqual(await f.buy('full-locker'), owned);
  f.store.ban(f.id, { days: 1, reason: 'test', source: 'admin' });
  assert.deepEqual(await f.buy(), missing);
  f.store.unban(f.id);
  f.store.db.exec("UPDATE accounts SET status = 'disabled'");
  assert.deepEqual(await f.buy(), missing);
  assert.equal(f.requests.length, 0);
  assert.deepEqual(await (await fixture(t, { missing: true })).buy(), offline);
  assert.deepEqual(await (await fixture(t, { base: true })).buy(), owned);
});

test('Provider failures and foreign URLs never expose secrets or open a local order', async t => {
  const f = await fixture(t);
  for (const override of [{ url: 'https://checkout.stripe.com.evil.invalid' }, { livemode: true }, { amount_total: 0 },
    { client_reference_id: 'foreign' }, { id: 'cs_live_invalid' }]) {
    f.override = override;
    assert.deepEqual(await f.buy(), offline);
  }
  f.fail = true;
  assert.deepEqual(await f.buy(), offline);
  assert.doesNotMatch(f.logs.join(' '), /sk_test_|confidential/);
  assert.equal(f.store.pendingStripeCheckout(f.id), undefined);
});

test('Exact signed bytes, timestamp and v1 required. Invalid notifications never reach Stripe', async t => {
  const f = await fixture(t);
  await f.buy();
  const event = f.paid(), sign = (raw, time) => signature(f.env.STRIPE_WEBHOOK_SECRET, raw, time);
  for (const bad of [() => '', raw => sign(raw + ' '), raw => sign(raw, now() - 301), raw => sign(raw, now() + 400),
    raw => sign(raw).replace('v1=', 'v0='), raw => signature('wrong', raw), raw => sign(raw) + ',t=1']) {
    assert.deepEqual(await f.notify(event, bad), invalid);
  }
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.locker().items, []);
  assert.deepEqual(await f.notify(event, raw => 'v1=' + '0'.repeat(64) + ',' + sign(raw)), ack);
  assert.deepEqual(f.locker().items.sort(), [SKELETON, CROWN].sort());
});

test('Even signed events need an existing order, matching product, reference, mode, amount, currency and payment', async t => {
  const f = await fixture(t);
  await f.buy();
  const event = f.paid();
  for (const change of [{ id: 'cs_test_foreign' }, { client_reference_id: f.id }, { metadata: { product: 'full-locker' } },
    { mode: 'setup' }, { currency: 'usd' }, { amount_total: 499 }, { livemode: true }, { status: 'open' },
    { payment_status: 'no_payment_required' }, { payment_intent: null }]) {
    assert.deepEqual(await f.notify({ ...event, data: { object: { ...event.data.object, ...change } } }), invalid);
  }
  assert.deepEqual(await f.notify({ ...event, livemode: true }), invalid);
  assert.deepEqual(await f.notify({ ...event, account: 'acct_unrelated' }), invalid);
  assert.deepEqual(await f.notify({ ...event, type: 'other' }), ack);
  assert.equal(f.requests.length, 1);
  for (const override of [{ id: 'cs_test_other' }, { payment_intent: 'pi_other' }, { payment_status: 'unpaid' }, { amount_total: 1 },
    { line_items: { data: [{ quantity: 2 }], has_more: false } }, { line_items: { data: [], has_more: true } }]) {
    f.override = override;
    assert.deepEqual(await f.notify(event), offline);
  }
  assert.deepEqual(f.locker(), { fullLocker: false, items: [] });
});

test('Delayed payment follows the original account across rename and restart. Disabled accounts wait for retry', async t => {
  const f = await fixture(t);
  f.store.statement('UPDATE rename_balances SET remaining = 1 WHERE account_id = ?').run(f.id);
  await f.buy();
  const session = f.sessions.get('cs_test_1');
  const event = f.paid();
  const unpaid = { ...event, data: { object: { ...session, payment_status: 'unpaid' } } };
  assert.deepEqual(await f.notify(unpaid), ack);
  assert.deepEqual(f.locker().items, []);
  f.store.rename(f.id, 'Renamed');
  const other = f.store.register({ username: 'PublicPilot', invite: f.store.createInvite(), passwordHash: 'fixture' });
  await f.start();
  f.store.statement("UPDATE accounts SET status = 'disabled' WHERE account_id = ?").run(f.id);
  const paid = { ...event, id: 'evt_delayed', type: 'checkout.session.async_payment_succeeded' };
  assert.deepEqual(await f.notify(paid), offline);
  assert.deepEqual(f.locker().items, []);
  f.store.statement("UPDATE accounts SET status = 'active' WHERE account_id = ?").run(f.id);
  assert.deepEqual(await f.notify(paid), ack);
  assert.deepEqual(f.locker().items.sort(), [SKELETON, CROWN].sort());
  assert.deepEqual(f.store.locker(other.accountId).items, []);
  assert.ok(f.profiles.get({ accountId: f.id, displayName: 'Renamed' }).owned.has(SKELETON));
  assert.match(f.requests.at(-1).url, /cs_test_1\?expand\[\]=line_items$/);
});

test('Full locker and receipt roll back together. Concurrent retries, new event IDs and restarts grant only once', async t => {
  const f = await fixture(t);
  f.store.grantItems('LoginHidden', [SKELETON]);
  await f.buy('full-locker');
  const event = f.paid();
  f.store.db.exec("CREATE TRIGGER fail_receipt BEFORE UPDATE ON stripe_shop_checkouts BEGIN SELECT RAISE(ABORT, 'disk error'); END");
  assert.deepEqual(await f.notify(event), offline);
  assert.equal(f.locker().fullLocker, false);
  assert.deepEqual(f.store.pendingLockerGifts(f.id), []);
  f.store.db.exec('DROP TRIGGER fail_receipt');
  const replies = await Promise.all(Array.from({ length: 8 }, () => f.notify(event)));
  for (const reply of replies) assert.deepEqual(reply, ack);
  assert.equal(f.locker().fullLocker, true);
  assert.equal(f.store.pendingLockerGifts(f.id).length, 1);
  assert.equal(f.store.stripeCheckout('cs_test_1').outcome, 'granted');
  f.store.resetLocker('LoginHidden');
  await f.start();
  const count = f.requests.length;
  assert.deepEqual(await f.notify({ ...event, id: 'evt_repeated' }), ack);
  assert.equal(f.requests.length, count);
  assert.equal(f.locker().fullLocker, false);
  assert.deepEqual(f.store.pendingLockerGifts(f.id), []);
});

test('Simultaneous starts expose only one link per account. An expired session can be replaced', async t => {
  const f = await fixture(t);
  const replies = await Promise.all([f.buy(), f.buy('full-locker')]);
  assert.deepEqual(replies.map(r => r[0]).sort(), [200, 503]);
  await f.start();
  assert.deepEqual(await f.buy(), offline);
  const order = f.store.pendingStripeCheckout(f.id);
  const session = f.sessions.get(order.session_id);
  session.status = 'expired';
  const event = { id: 'evt_expired', object: 'event', type: 'checkout.session.expired', livemode: false, data: { object: session } };
  assert.deepEqual(await f.notify(event), ack);
  assert.equal((await f.buy())[0], 200);
  assert.deepEqual(await f.notify(event), ack);
  assert.deepEqual(await f.buy(), offline);
});

test('An item acquired while Checkout is open is recorded without duplicate delivery or a later replay', async t => {
  const f = await fixture(t);
  await f.buy();
  const event = f.paid();
  f.store.setFullLocker('LoginHidden', true);
  assert.deepEqual(await f.notify(event), ack);
  assert.equal(f.store.stripeCheckout('cs_test_1').outcome, 'already_owned');
  assert.deepEqual(f.locker().items, []);
  f.store.resetLocker('LoginHidden');
  assert.deepEqual(await f.notify(event), ack);
  assert.deepEqual(f.locker().items, []);
});

test('Missed expiry notification: timeout alone never releases the pending order, Stripe must confirm', async t => {
  const f = await fixture(t);
  await f.buy();
  f.store.db.exec('UPDATE stripe_shop_checkouts SET expires_at = 1');
  assert.deepEqual(await f.buy(), offline);
  assert.equal(f.requests.at(-1).init.method, 'GET');
  assert.equal(f.sessions.size, 1);
  f.sessions.get('cs_test_1').status = 'expired';
  assert.equal((await f.buy())[0], 200);
  assert.equal(f.sessions.size, 2);
  assert.deepEqual(await f.notify(f.paid('cs_test_1')), invalid);
  assert.deepEqual(f.locker().items, []);
});

test('A second order cannot reuse a payment or event ID, even across restarts and matching provider responses', async t => {
  const f = await fixture(t);
  await f.buy();
  const first = f.paid();
  assert.deepEqual(await f.notify(first), ack);
  await f.start();
  assert.equal((await f.buy('full-locker'))[0], 200);
  const id = f.store.pendingStripeCheckout(f.id).session_id;
  const second = f.paid(id);
  assert.deepEqual(await f.notify({ ...second, id: first.id }), offline);
  f.sessions.get(id).payment_intent = first.data.object.payment_intent;
  assert.deepEqual(await f.notify({ ...second, data: { object: f.sessions.get(id) } }), offline);
  assert.equal(f.locker().fullLocker, false);
  assert.deepEqual(f.store.pendingLockerGifts(f.id), []);
  f.sessions.get(id).payment_intent = second.data.object.payment_intent;
  assert.deepEqual(await f.notify(second), ack);
  assert.equal(f.locker().fullLocker, true);
});

test('Production accepts only the correct Stripe mode for both products and grants once', async t => {
  const env = { SATURNFN_PUBLIC_URL: 'https://saturnfn.invalid', STRIPE_SECRET_KEY: 'rk_live_fixture' };
  for (const product of ['skeleton', 'full-locker']) {
    const f = await fixture(t, { live: true, env });
    assert.equal((await f.buy(product))[0], 200);
    assert.equal(f.requests[0].params.success_url, env.SATURNFN_PUBLIC_URL + '/shop?checkout=success');
    const event = f.paid('cs_live_1');
    assert.deepEqual(await f.notify({ ...event, livemode: false }), invalid);
    assert.deepEqual(await f.notify(event), ack);
    assert.deepEqual(await f.notify(event), ack);
    assert.deepEqual(await f.buy(product), owned);
    assert.equal(f.store.stripeCheckout('cs_live_1').outcome, 'granted');
  }
  const sandbox = await fixture(t, { env: { SATURNFN_PUBLIC_URL: env.SATURNFN_PUBLIC_URL } });
  assert.deepEqual(await sandbox.buy(), offline);
});

test('Skeleton includes Star Crown for 500 cents and requires both assets', async t => {
  assert.deepEqual(await (await fixture(t, { noCrown: true })).buy(), offline);
  const f = await fixture(t);
  await f.buy();
  const event = f.paid();
  assert.equal(event.data.object.amount_total, 500);
  f.store.grantItems('LoginHidden', [SKELETON]);
  assert.deepEqual(await f.notify(event), ack);
  assert.deepEqual(await f.notify(event), ack);
  assert.deepEqual(f.locker().items.sort(), [SKELETON, CROWN].sort());
});

test('Three renames per paid pack, shared with the launcher, survive restarts and duplicate callbacks', async t => {
  const f = await fixture(t);
  assert.equal(f.store.renameBalance(f.id), 0);
  assert.equal((await f.buy('rename-pack'))[0], 200);
  assert.equal(f.store.renameBalance(f.id), 0);
  const paid = f.paid();
  assert.deepEqual(await Promise.all([f.notify(paid), f.notify(paid)]), [ack, ack]);
  await f.start();
  assert.deepEqual(await f.notify({ ...paid, id: 'evt_repeat' }), ack);
  assert.equal(f.store.renameBalance(f.id), 3);
  assert.deepEqual(f.locker(), { fullLocker: false, items: [] });
  assert.throws(() => f.store.rename(f.id, 'bad name'));
  for (const name of ['First', 'Second', 'Third']) f.store.rename(f.id, name);
  assert.throws(() => f.store.rename(f.id, 'Fourth'), e => e.code === 'no_renames');
  assert.equal((await f.buy('rename-pack', 'Third'))[0], 200);
  assert.deepEqual(await f.notify(f.paid([...f.sessions.keys()].at(-1))), ack);
  assert.equal(f.store.renameBalance(f.id), 3);
});

test('Buying before the free change keeps it, including for full locker owners', async t => {
  const f = await fixture(t, { unused: true });
  f.store.setFullLocker('LoginHidden', true);
  assert.equal((await f.buy('rename-pack', 'LoginHidden'))[0], 200);
  assert.deepEqual(await f.notify(f.paid()), ack);
  assert.equal(f.store.renameBalance(f.id), 4);
});

test('Version 18 migration keeps pending Stripe purchases and initializes the free change', async t => {
  const f = await fixture(t);
  await f.buy();
  const event = f.paid();
  f.store.db.exec('DROP TABLE rename_balances; PRAGMA user_version = 18');
  await f.start();
  assert.equal(f.store.renameBalance(f.id), 1);
  assert.deepEqual(await f.notify(event), ack);
  assert.deepEqual(f.locker().items.sort(), [SKELETON, CROWN].sort());
  assert.equal((await f.buy('rename-pack'))[0], 200);
});

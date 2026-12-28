'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDailyShopPost, DAILY_SHOP_CHANNEL } = require('../Server/Multiplayer/discord-shop');
const season = require('../Tools/Lobby/season');
const selections = require('../Tools/Lobby/shop-selection');

const GUILD = '9000000000030621040';
const TYPES = ['AthenaCharacter', 'AthenaBackpack', 'AthenaPickaxe', 'AthenaGlider', 'AthenaDance', 'AthenaItemWrap'];
const pool = { templates: TYPES.flatMap(type => Array.from({ length: 60 }, (_, index) => `${type}:Item_${index}`)) };
pool.metadata = Object.fromEntries(pool.templates.map(template => [template, { rarity: 'Rare', name: { en: `English ${template}` } }]));
const flatten = components => (components || []).flatMap(item => [item, ...flatten(item.components), ...(item.accessory ? [item.accessory] : [])]);
const textOf = body => flatten(body.components).filter(item => item.type === 10).map(item => item.content).join('\n');
const galleryUrls = body => flatten(body.components).filter(item => item.type === 12).flatMap(item => item.items.map(tile => tile.media.url));
const iconOf = template => `https://fortnite-api.com/images/cosmetics/br/${template.split(':')[1].toLowerCase()}/icon.png`;
const catalogIds = catalog => Object.fromEntries([['featured', 'BRWeeklyStorefront'], ['daily', 'BRDailyStorefront']].map(([section, storefront]) =>
  [section, catalog.storefronts.find(item => item.name === storefront).catalogEntries.map(item => item.itemGrants[0].templateId)]));
const reaction = vote => `/channels/${DAILY_SHOP_CHANNEL}/messages/1/reactions/${encodeURIComponent(vote)}/@me`;

function fixture(t, overrides = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-discord-daily-shop-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const stateFile = path.join(directory, 'daily-shop.json'), selectionFile = path.join(directory, 'shop.json');
  const calls = [], logs = [], waits = [];
  let now = Date.parse('2026-11-11T14:30:00Z'), permitted = true, nextMessage = 1;
  const failures = [];
  const options = { api: async (method, route, body) => {
    calls.push({ method, route, body: body && structuredClone(body) });
    const index = failures.findIndex(failure => failure.method === method && failure.route.test(route));
    if (index >= 0) { const [{ error }] = failures.splice(index, 1); throw error; }
    return method === 'POST' ? { id: String(nextMessage++) } : null;
  }, guild: GUILD, stateFile, selectionFile, pool, season, selections, clock: () => now, canSend: () => permitted,
  log: line => logs.push(line), info: () => {}, iconExists: async () => true, wait: async ms => { waits.push(ms); }, ...overrides };
  let post = createDailyShopPost(options);
  return { calls, logs, waits, stateFile, selectionFile,
    vote: (id, values, extra = {}) => post.interaction({ type: 3, guild_id: GUILD, channel_id: DAILY_SHOP_CHANNEL,
      member: { user: { id } }, message: { id: '2' }, data: { custom_id: 'community:2026-11-12', values }, ...extra }),
    poll: day => selections.readSelections(selectionFile).community[day || '2026-11-12'],
    tick: async (advance = 0) => { now += advance; await post.tick(); },
    reload: () => { post = createDailyShopPost(options); },
    setTime: value => { now = Date.parse(value); },
    allow: value => { permitted = value; },
    failNext: (method, route, error) => failures.push({ method, route, error }),
    posts: () => calls.filter(call => call.method === 'POST' && call.route === `/channels/${DAILY_SHOP_CHANNEL}/messages`),
    reactions: () => calls.filter(call => call.method === 'PUT').map(call => call.route),
    saved: () => JSON.parse(fs.readFileSync(stateFile, 'utf8')),
  };
}
const failure = (status, retryAfter) => Object.assign(new Error(`HTTP ${status}`), { status, ...(retryAfter && { retryAfter }) });

test('posts today’s shop once per UTC day with ✅ then ❌ reactions, also across restarts', async t => {
  const f = fixture(t);
  await f.tick(); await f.tick(30000);
  assert.equal(f.posts().length, 1);
  assert.deepEqual(f.reactions(), [reaction('✅'), reaction('❌')]);
  // Spaced out for Discord's reaction rate limit, which refused ❌ live when sent right after ✅.
  assert.deepEqual(f.waits, [350]);
  assert.deepEqual(f.saved(), { schemaVersion: 1, day: '2026-11-11', messageId: '1', reactions: ['✅', '❌'] });
  f.reload(); await f.tick();
  assert.equal(f.posts().length, 1);
  assert.equal(f.reactions().length, 2);
  f.setTime('2026-11-12T00:00:10Z'); await f.tick();
  assert.equal(f.posts().length, 2);
  assert.match(textOf(f.posts()[1].body), /Thursday 12 November/);
  assert.equal(f.saved().day, '2026-11-12');
  assert.equal(f.reactions().length, 4);
});

test('shows exactly the shop the game serves: the day’s random draw, or today’s approved selection', async t => {
  const f = fixture(t);
  const random = catalogIds(season.catalog(pool, new Date('2026-11-11T14:30:00Z'), { selection: null }));
  await f.tick();
  const body = f.posts()[0].body;
  assert.deepEqual(galleryUrls(body), [...random.featured, ...random.daily].map(iconOf));
  // Names are Markdown-escaped: Item_0 is written Item\_0.
  for (const template of [...random.featured, ...random.daily]) assert.ok(textOf(body).includes(`English ${template.replace('_', '\\_')}`), template);

  const chosen = catalogIds(season.catalog(pool, new Date('2026-11-20T00:00:00Z'), { selection: null }));
  assert.notDeepEqual(chosen, random);
  selections.writeSelections(f.selectionFile, { schemaVersion: 1, days: { '2026-11-12': { revision: 1, draft: chosen, approved: chosen,
    approvedBy: '42', approvedAt: '2026-11-11T20:00:00.000Z', messageId: null } } });
  f.setTime('2026-11-12T00:00:05Z'); await f.tick();
  // The game's storefront route reads the same file at the same time.
  assert.deepEqual(catalogIds(season.catalog(pool, new Date('2026-11-12T00:00:05Z'), { selectionFile: f.selectionFile })), chosen);
  assert.deepEqual(galleryUrls(f.posts()[1].body), [...chosen.featured, ...chosen.daily].map(iconOf));
});

test('the post is a Components V2 message with the vote prompt, no mentions and a per-day nonce', async t => {
  const f = fixture(t); await f.tick();
  const body = f.posts()[0].body;
  assert.equal(body.flags, 1 << 15);
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.equal(body.enforce_nonce, true);
  assert.match(body.nonce, /^[a-f0-9]{24}$/);
  const shown = textOf(body);
  assert.match(shown, /Item Shop · Wednesday 11 November/);
  assert.match(shown, /Do you like today's shop\?\*\* React ✅ if you do, ❌ if you don't/);
  assert.match(shown, new RegExp(`<t:${Date.parse('2026-11-12T00:00:00Z') / 1000}:F>`)); // The next rotation.
  assert.match(shown, /Featured[\s\S]*Daily/);
  assert.ok(flatten(body.components).length <= 40);
});

test('a refused reaction is retried later without posting the shop again', async t => {
  const f = fixture(t);
  f.failNext('PUT', /%E2%9D%8C/, failure(429, 2));
  await f.tick();
  assert.deepEqual(f.saved().reactions, ['✅']);
  await f.tick(1000);
  assert.equal(f.reactions().length, 2);
  await f.tick(1500);
  assert.equal(f.posts().length, 1);
  assert.deepEqual(f.reactions(), [reaction('✅'), reaction('❌'), reaction('❌')]);
  assert.deepEqual(f.saved().reactions, ['✅', '❌']);
});

test('missing permissions back off for 10 minutes; a waiting bot posts nothing', async t => {
  const f = fixture(t);
  f.allow(false); await f.tick();
  assert.equal(f.calls.length, 0);
  f.allow(true);
  f.failNext('POST', /\/messages$/, failure(403));
  await f.tick();
  assert.match(f.logs.at(-1), /Ajouter des réactions dans 9000000000039609500/);
  await f.tick(9 * 60000);
  assert.equal(f.posts().length, 1);
  await f.tick(60001);
  assert.equal(f.posts().length, 2);
  assert.equal(f.reactions().length, 2);
});

test('a post a moderator deleted is not sent again that day', async t => {
  const f = fixture(t);
  f.failNext('PUT', /%E2%9C%85/, failure(404));
  await f.tick(); await f.tick(30000); await f.tick(30000);
  assert.equal(f.posts().length, 1);
  assert.equal(f.reactions().length, 1);
  assert.deepEqual(f.saved().reactions, ['✅', '❌']);
});

test('Community Shop posts after the shop, replaces ballots and applies both winning emotes at midnight without the bot', async t => {
  const f = fixture(t, { community: true });
  await f.tick();
  assert.equal(f.posts().length, 2);
  assert.match(textOf(f.posts()[0].body), /Item Shop/);
  const menu = flatten(f.posts()[1].body.components).find(item => item.type === 3);
  assert.equal(menu.custom_id, 'community:2026-11-12');
  assert.equal(menu.max_values, 2);
  assert.equal(menu.options.length, 10);
  const { choices } = f.poll();
  await f.vote('Alice', ['0', '1']);
  f.reload(); await f.tick();
  assert.equal(f.posts().length, 2);
  await f.vote('Alice', ['4', '5']);
  await f.vote('Bob', ['4']);
  await f.vote('Bob', ['4']);
  await f.vote('Alice', ['9', '9']);
  await f.vote('Alice', ['10']);
  await f.vote('Alice', ['1'], { message: { id: 'wrong' } });
  await f.vote('Alice', ['1'], { channel_id: 'other' });
  assert.deepEqual(f.poll().counts, [0, 0, 0, 0, 2, 1, 0, 0, 0, 0]);
  assert.deepEqual(f.poll().winners, choices.slice(4, 6));
  const date = new Date('2026-11-12T00:00:00Z');
  const approved = catalogIds(season.catalog(pool, date, { selection: null }));
  const state = selections.readSelections(f.selectionFile);
  state.days['2026-11-12'] = { revision: 1, draft: approved, approved, approvedBy: 'staff', approvedAt: date.toISOString(), messageId: null };
  selections.writeSelections(f.selectionFile, state);
  const catalog = season.catalog(pool, date, { selectionFile: f.selectionFile });
  const main = catalogIds(catalog);
  selections.validateSelection(main, pool, season.shopConfig());
  assert.ok(f.poll().winners.every(id => Object.values(main).flat().includes(id)));
  assert.deepEqual(main.featured.slice(0, 5), approved.featured.slice(0, 5));
  const items = catalog.storefronts.filter(front => season.SHOP_STOREFRONTS[front.name])
    .flatMap(front => front.catalogEntries.map(entry => entry.itemGrants[0].templateId));
  assert.equal(new Set(items).size, 24);
  f.setTime(date.toISOString());
  await f.vote('Alice', ['1']);
  assert.deepEqual(f.poll().winners, choices.slice(4, 6));
  await f.tick();
  assert.match(textOf(f.posts()[2].body), /🏆 \*\*Community Shop/);
  assert.equal(f.poll().ballots, undefined);
  assert.match(textOf(f.calls.find(call => call.method === 'PATCH').body), /Voting closed/);
  assert.deepEqual(f.poll('2026-11-13').winners, []);
});

test('three weeks of mixed ballots rotate favorites and avoid recent choices and today’s offers', async t => {
  const templates = [...pool.templates, ...season.shopConfig().favorites];
  const data = { pool: { templates, metadata: Object.fromEntries(templates.map(id =>
    [id, { name: { en: id }, rarity: 'Rare' }])) } };
  const f = fixture(t, { ...data, community: true }), history = [];
  const favorites = new Set(season.shopConfig().favorites);
  for (let i = 0; i < 21; i++) {
    const date = new Date(Date.UTC(2026, 10, 11 + i));
    f.setTime(date.toISOString());
    await f.tick();
    const { choices } = f.poll(season.nextRotation(date).toISOString().slice(0, 10));
    const today = season.catalog(data.pool, date, { selectionFile: f.selectionFile }).storefronts
      .filter(front => season.SHOP_STOREFRONTS[front.name]).flatMap(front => front.catalogEntries.map(entry => entry.itemGrants[0].templateId));
    assert.equal(new Set(choices).size, 10);
    assert.equal(choices.filter(id => id.startsWith('AthenaCharacter:')).length, 4);
    assert.ok(choices.filter(id => favorites.has(id)).length >= 3);
    assert.ok(choices.every(id => !history.slice(-14).flat().includes(id) && !today.includes(id)));
    history.push(choices);
  }
});

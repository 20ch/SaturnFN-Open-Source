'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createShopController, SHOP_CHANNEL } = require('../Server/Multiplayer/discord-shop');
const season = require('../Tools/Lobby/season');
const selections = require('../Tools/Lobby/shop-selection');

const GUILD = '9000000000030621040', USER = '42';
const TYPES = ['AthenaCharacter', 'AthenaBackpack', 'AthenaPickaxe', 'AthenaGlider', 'AthenaDance', 'AthenaItemWrap'];
const pool = { templates: TYPES.flatMap(type => Array.from({ length: 60 }, (_, index) => `${type}:Item_${index}`)) };
pool.templates.push('AthenaCharacter:Item_Common', 'AthenaCharacter:Item_NPC');
pool.metadata = Object.fromEntries(pool.templates.map(template => [template, {
  rarity: template.endsWith('_Common') ? 'Common' : 'Rare',
  name: { en: `English ${template}`, fr: `Français ${template}` },
}]));
const settle = () => new Promise(resolve => setImmediate(resolve));
const V2 = 1 << 15, EPHEMERAL = 1 << 6;
const flatten = components => (components || []).flatMap(item => [item, ...flatten(item.components), ...(item.accessory ? [item.accessory] : [])]);
const textOf = body => flatten(body.components).filter(item => item.type === 10).map(item => item.content).join('\n');
const selectOf = body => flatten(body.components).find(item => item.type === 3);
const buttonsOf = body => flatten(body.components).filter(item => item.type === 2);
const galleriesOf = body => flatten(body.components).filter(item => item.type === 12);
const containerOf = body => body.components.find(item => item.type === 17);
const LOGO = 'https://saturnfn.invalid/assets/saturn-logo.png';
const iconOf = template => `https://fortnite-api.com/images/cosmetics/br/${template.split(':')[1].toLowerCase()}/icon.png`;
const catalogIds = catalog => Object.fromEntries([['featured', 'BRWeeklyStorefront'], ['daily', 'BRDailyStorefront']].map(([section, storefront]) =>
  [section, catalog.storefronts.find(item => item.name === storefront).catalogEntries.map(item => item.itemGrants[0].templateId)]));

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'saturn-discord-shop-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const stateFile = path.join(directory, 'shop.json'), calls = [], logs = [];
  let now = Date.parse('2026-11-03T12:00:00Z'), permitted = true, nextMessage = 1, nextEvent = 1, fail = null, gate = null;
  const missingIcons = new Set();
  const options = { api: async (method, route, body) => {
    const call = { method, route, body: structuredClone(body) }; calls.push(call);
    if (gate?.predicate(call)) { const pending = gate; gate = null; pending.enter(); await pending.wait; }
    if (fail?.predicate(call)) { const error = fail.error; fail = null; throw error; }
    return { id: String(nextMessage++) };
  }, guild: GUILD, channel: SHOP_CHANNEL, stateFile, pool, season, selections,
  clock: () => now, canSend: () => permitted, log: line => logs.push(line), iconExists: async url => !missingIcons.has(url) };
  let controller = createShopController(options);
  const day = () => season.nextRotation(new Date(now)).toISOString().slice(0, 10);
  const saved = () => selections.readSelections(stateFile);
  const entry = (date = day()) => saved().days[date];
  const callbacks = () => calls.filter(call => call.route.startsWith('/interactions/'));
  const event = (action, { date = day(), revision = entry(date)?.revision, slot, values, type = 3, ...extra } = {}) => ({
    id: String(nextEvent++), token: 'interaction-token', type, guild_id: GUILD, channel_id: SHOP_CHANNEL,
    member: { user: { id: USER }, permissions: String(1 << 10) }, message: { id: entry(date)?.messageId },
    data: { custom_id: ['shop', action, date, revision, slot].filter(value => value !== undefined).join(':'), ...(values && { values }) },
    ...extra,
  });
  const send = async (action, extra) => {
    const handled = await controller.interaction(event(action, extra));
    await settle(); await controller.tick(); await settle();
    return { handled, response: callbacks().at(-1)?.body };
  };
  return { calls, logs, stateFile, options, saved, entry, day, event, callbacks, missingIcons,
    controller: () => controller, send,
    tick: async (advance = 0) => { now += advance; await controller.tick(); await settle(); },
    now: () => now,
    setTime: value => { now = Date.parse(value); },
    allow: value => { permitted = value; },
    reload: () => { controller = createShopController(options); },
    posts: () => calls.filter(call => call.method === 'POST' && call.route === `/channels/${SHOP_CHANNEL}/messages`),
    failNext: (predicate, error) => { fail = { predicate, error }; },
    holdNext: predicate => {
      let enter, release;
      const entered = new Promise(resolve => { enter = resolve; });
      const wait = new Promise(resolve => { release = resolve; });
      gate = { predicate, enter, wait }; return { entered, release };
    },
  };
}

async function search(f, slot = 'featured.0', query = 'Français') {
  const opened = await f.send('edit', { values: [slot] });
  assert.equal(opened.response.type, 9);
  const modal = opened.response.data;
  const result = await f.send('search', { type: 5, slot, data: { custom_id: modal.custom_id,
    components: [{ type: 18, component: { type: 4, custom_id: 'query', value: query } }] } });
  return result.response;
}

async function changeFirstOutfit(f) {
  const response = await search(f);
  const menu = selectOf(response.data);
  const selected = menu.options.find(item => item.value !== f.entry().draft.featured[0]);
  assert.ok(selected);
  const result = await f.send('pick', { slot: 'featured.0', data: { custom_id: menu.custom_id, values: [selected.value] } });
  assert.match(textOf(result.response.data), /draft updated/i);
  return selected.value;
}

test('posts one daily panel and preserves its message and draft across restarts', async t => {
  const f = fixture(t);
  await f.tick(); await f.tick(); await f.tick(30000);
  assert.equal(f.posts().length, 1);
  const original = f.entry();
  assert.ok(original.messageId);
  assert.equal(original.approved, null);
  assert.equal(original.draft.featured.length, 6);
  assert.equal(original.draft.daily.length, 6);
  f.reload(); await f.tick();
  assert.equal(f.posts().length, 1);
  assert.deepEqual(f.entry(), original);
  const panel = f.posts()[0].body;
  assert.match(textOf(panel), /Wednesday 4 November/);
  assert.match(textOf(panel), /Without approval/);
  assert.equal(panel.enforce_nonce, true);
  assert.match(panel.nonce, /^[a-f0-9]{24}$/);
  assert.equal(selectOf(panel).options.length, 12);
});

test('a draft stays random until explicitly approved and applies only on its UTC date', async t => {
  const f = fixture(t); await f.tick();
  const today = new Date(f.now()), tomorrow = new Date('2026-11-04T00:00:00Z');
  const todayRandom = season.catalog(pool, today, { selection: null });
  const tomorrowRandom = season.catalog(pool, tomorrow, { selection: null });
  const chosen = await changeFirstOutfit(f);
  assert.deepEqual(season.catalog(pool, tomorrow, { selectionFile: f.stateFile }), tomorrowRandom);
  const approved = await f.send('approve');
  assert.match(textOf(approved.response.data), /approved for 2026-11-04 at 00:00 UTC/i);
  assert.equal(f.entry().approvedBy, USER);
  assert.equal(f.entry().approvedAt, new Date(f.now()).toISOString());
  assert.equal(f.entry().approved.featured[0], chosen);
  assert.deepEqual(catalogIds(season.catalog(pool, tomorrow, { selectionFile: f.stateFile })), f.entry().approved);
  assert.deepEqual(season.catalog(pool, today, { selectionFile: f.stateFile }), todayRandom);
  f.reload(); await f.tick();
  assert.equal(f.entry().approved.featured[0], chosen);
});

test('only members able to view the exact guild channel can change the shared shop', async t => {
  const f = fixture(t); await f.tick();
  const original = f.saved();
  for (const extra of [
    { guild_id: 'another-guild' }, { channel_id: 'another-channel' },
    { member: { user: { id: USER }, permissions: '0' } },
    { member: { user: { id: USER }, permissions: 'invalid' } },
    { member: { user: { id: USER, bot: true }, permissions: '1024' } },
    { member: null },
  ]) {
    const denied = await f.send('approve', extra);
    assert.match(textOf(denied.response.data), /only available to members/);
    assert.deepEqual(f.saved(), original);
  }
  assert.equal(await f.controller().interaction({ data: { custom_id: 'other:feature' } }), false);
  // View Channel alone authorizes participation, even without Send Messages or an administrative role.
  await f.send('approve');
  assert.ok(f.entry().approved);
  await f.send('random', { channel_id: undefined, channel: { id: SHOP_CHANNEL },
    member: { user: { id: 'administrator' }, permissions: '8' } });
  assert.equal(f.entry().approved, null);
});

test('search accepts new modal Label inputs, English/French names and exact IDs', async t => {
  const f = fixture(t); await f.tick();
  const opened = await f.send('edit', { values: ['featured.0'] });
  assert.equal(opened.response.type, 9);
  assert.equal(opened.response.data.components[0].type, 18);
  assert.equal(opened.response.data.components[0].component.custom_id, 'query');
  for (const query of ['English', 'Français', f.entry().draft.featured[0]]) {
    const result = await search(f, 'featured.0', query);
    assert.equal(result.type, 4);
    assert.equal(result.data.flags, V2 | EPHEMERAL);
    const menu = selectOf(result.data);
    assert.ok(menu.options.length > 0 && menu.options.length <= 25);
    assert.ok(menu.options.every(item => item.value.startsWith('AthenaCharacter:')));
    assert.ok(menu.options.every(item => !/Common|NPC/.test(item.value)));
    if (query === 'English') assert.match(textOf(result.data), /First 25/);
  }
  const invalid = await search(f, 'featured.0', 'unavailable-name');
  assert.match(textOf(invalid.data), /No matching item/);
  const tooShort = await search(f, 'featured.0', 'x');
  assert.match(textOf(tooShort.data), /at least 2 characters/);
});

test('search excludes items already in another slot and rejected picks never persist', async t => {
  const f = fixture(t); await f.tick();
  const original = f.saved(), other = f.entry().draft.featured[1];
  const unavailable = await search(f, 'featured.0', other);
  assert.match(textOf(unavailable.data), /No matching item/);
  for (const template of [other, f.entry().draft.daily[0], 'AthenaDance:Item_1',
    'AthenaCharacter:Unknown', 'AthenaCharacter:Item_Common', 'AthenaCharacter:Item_NPC']) {
    const result = await f.send('pick', { slot: 'featured.0', values: [template] });
    assert.match(textOf(result.response.data), /could not be saved|correct type/);
    assert.deepEqual(f.saved(), original);
  }
});

test('editing an approved shop requires fresh approval; Use random cancels the selection', async t => {
  const f = fixture(t); await f.tick(); await f.send('approve');
  await changeFirstOutfit(f);
  assert.equal(f.entry().approved, null);
  assert.equal(f.entry().approvedBy, null);
  assert.equal(f.entry().approvedAt, null);
  await f.send('approve');
  assert.ok(f.entry().approved);
  const result = await f.send('random');
  assert.match(textOf(result.response.data), /No custom shop is scheduled/);
  assert.equal(f.entry().approved, null);
  assert.deepEqual(f.entry().draft, catalogIds(season.catalog(pool, new Date('2026-11-04T00:00:00Z'), { selection: null })));
});

test('stale revisions, wrong panel messages and midnight-crossing forms are rejected', async t => {
  const f = fixture(t); await f.tick();
  const stale = f.event('approve');
  const modal = await f.send('edit', { values: ['featured.0'] });
  await f.send('approve');
  const original = f.saved();
  await f.controller().interaction(stale);
  assert.match(textOf(f.callbacks().at(-1).body.data), /out of date/);
  await f.send('random', { message: { id: 'wrong-message' } });
  assert.match(textOf(f.callbacks().at(-1).body.data), /latest daily panel/);
  assert.deepEqual(f.saved(), original);
  f.setTime('2026-11-04T00:00:00Z');
  await f.send('search', { type: 5, data: { custom_id: modal.response.data.custom_id,
    components: [{ type: 18, component: { custom_id: 'query', value: 'English' } }] } });
  assert.match(textOf(f.callbacks().at(-1).body.data), /out of date/);
  assert.deepEqual(f.saved().days['2026-11-04'].approved, original.days['2026-11-04'].approved);
});

test('rotation preserves today’s approved shop and opens the following daily panel', async t => {
  const f = fixture(t); await f.tick(); await f.send('approve');
  const approved = f.entry().approved, oldMessage = f.entry().messageId;
  f.setTime('2026-11-04T00:00:00Z'); await f.tick();
  assert.equal(f.posts().length, 2);
  assert.deepEqual(f.saved().days['2026-11-04'].approved, approved);
  assert.equal(f.saved().days['2026-11-04'].closed, true);
  assert.equal(f.entry().approved, null);
  const closed = f.calls.find(call => call.route === `/channels/${SHOP_CHANNEL}/messages/${oldMessage}` && /closed/.test(textOf(call.body)));
  assert.ok(closed);
  assert.equal(closed.body.flags, V2);
  assert.equal(closed.body.content, null);
  assert.deepEqual(closed.body.embeds, []);
  assert.deepEqual(buttonsOf(closed.body), []);
  assert.equal(selectOf(closed.body), undefined);
  assert.deepEqual(catalogIds(season.catalog(pool, new Date(f.now()), { selectionFile: f.stateFile })), approved);
  f.setTime('2026-11-05T00:00:00Z'); await f.tick();
  assert.equal(f.saved().days['2026-11-04'], undefined);
});

test('concurrent clicks on the same revision preserve the first saved decision', async t => {
  const f = fixture(t); await f.tick();
  const first = f.event('approve'), second = f.event('random');
  const held = f.holdNext(call => call.route.startsWith(`/interactions/${first.id}/`));
  const pending = f.controller().interaction(first);
  await held.entered;
  assert.ok(f.entry().approved, 'the decision is saved before yielding to Discord');
  await f.controller().interaction(second);
  assert.match(textOf(f.callbacks().at(-1).body.data), /out of date/);
  held.release(); await pending; await settle();
  assert.ok(f.entry().approved);
  assert.equal(f.entry().revision, 1);
});

test('long cosmetic IDs fit Discord select values and resolve back to the full item', async t => {
  const f = fixture(t), template = `AthenaCharacter:CID_${'A'.repeat(90)}`;
  assert.ok(template.length > 100);
  f.options.pool = { templates: [...pool.templates, template], metadata: { ...pool.metadata,
    [template]: { rarity: 'Epic', name: { en: 'Long imported outfit', fr: 'Tenue importée longue' } },
  } };
  f.reload(); await f.tick();
  // The seeded preview may already contain this valid imported item. Search in
  // that slot if present, so another slot's duplicate filter cannot hide it.
  const section = ['featured', 'daily'].find(key => f.entry().draft[key].includes(template));
  const slot = section ? `${section}.${f.entry().draft[section].indexOf(template)}` : 'featured.0';
  const found = await search(f, slot, 'imported');
  const menu = selectOf(found.data);
  assert.equal(menu.options.length, 1);
  assert.ok(menu.options[0].value.length <= 100);
  assert.notEqual(menu.options[0].value, template);
  const changed = await f.send('pick', { slot, data: { custom_id: menu.custom_id, values: [menu.options[0].value] } });
  assert.match(textOf(changed.response.data), /draft updated/i);
  const [key, index] = slot.split('.');
  assert.equal(f.entry().draft[key][Number(index)], template);
  await f.send('approve');
  assert.equal(f.entry().approved[key][Number(index)], template);
});

test('a mutation during a delayed panel update immediately refreshes the newest revision', async t => {
  const f = fixture(t); await f.tick();
  const route = `/channels/${SHOP_CHANNEL}/messages/${f.entry().messageId}`;
  const held = f.holdNext(call => call.method === 'PATCH' && call.route === route);
  const updating = f.tick(5 * 60000);
  await held.entered;
  await f.controller().interaction(f.event('approve'));
  assert.equal(f.entry().revision, 1);
  assert.ok(f.entry().approved);
  const pending = f.calls.filter(call => call.method === 'PATCH' && call.route === route);
  assert.equal(pending.length, 1);
  assert.match(textOf(pending[0].body), /\*\*Draft\*\*/);
  held.release(); await updating; await settle();
  // No manual tick or clock advance: resolving the in-flight update must flush
  // its queued refresh, with buttons that accept the newly persisted revision.
  const refreshed = f.calls.filter(call => call.method === 'PATCH' && call.route === route);
  assert.equal(refreshed.length, 2);
  assert.match(textOf(refreshed[1].body), /\*\*Approved\*\*/);
  assert.match(buttonsOf(refreshed[1].body)[0].custom_id, /:1$/);
});

test('Discord permission failures back off and deleted panels are recreated', async t => {
  const f = fixture(t);
  f.failNext(call => call.route === `/channels/${SHOP_CHANNEL}/messages`, Object.assign(new Error('forbidden'), { status: 403 }));
  await f.tick();
  assert.equal(f.posts().length, 1);
  assert.match(f.logs.at(-1), /autorise Voir le salon/);
  await f.tick(9 * 60000);
  assert.equal(f.posts().length, 1);
  await f.tick(60000);
  assert.equal(f.posts().length, 2);
  const oldMessage = f.entry().messageId;
  f.failNext(call => call.method === 'PATCH' && call.route.endsWith(`/${oldMessage}`), Object.assign(new Error('deleted'), { status: 404 }));
  await f.tick(5 * 60000);
  assert.equal(f.posts().length, 3);
  assert.notEqual(f.entry().messageId, oldMessage);
  assert.equal(f.posts().at(-1).body.nonce, f.posts()[0].body.nonce);
});

test('stays quiet until ready and sends private interaction responses without mentions', async t => {
  const f = fixture(t); f.allow(false); await f.tick();
  assert.equal(f.calls.length, 0);
  f.allow(true); await f.tick();
  await search(f); await f.send('approve');
  for (const call of f.calls) {
    if (call.route.startsWith('/interactions/')) {
      if (call.body.type === 9) continue;
      assert.equal(call.body.data.flags, V2 | EPHEMERAL);
      assert.deepEqual(call.body.data.allowed_mentions, { parse: [] });
      const menu = selectOf(call.body.data);
      if (menu) {
        assert.ok(menu.options.length <= 25);
        assert.ok(menu.options.every(item => item.label.length <= 100 && item.description.length <= 100));
      }
    } else {
      assert.deepEqual(call.body.allowed_mentions, { parse: [] });
      assert.equal(call.body.flags, V2);
    }
  }
});

test('the panel is a Components V2 message within Discord limits, and legacy panels are converted', async t => {
  const f = fixture(t);
  // The longest names, made of characters that markdown escaping doubles.
  f.options.pool = { templates: pool.templates, metadata: Object.fromEntries(pool.templates.map(template =>
    [template, { rarity: 'Legendary', name: { en: '*_'.repeat(60), fr: '*_'.repeat(60) } }])) };
  f.reload(); await f.tick();
  const posted = f.posts()[0].body;
  assert.equal(posted.flags, V2);
  assert.ok(!('content' in posted) && !('embeds' in posted), 'a new V2 message refuses content and embeds');
  assert.equal(posted.components.length, 1);
  assert.equal(containerOf(posted).type, 17);
  assert.ok(flatten(posted.components).length <= 40, 'Discord allows 40 components');
  assert.ok(textOf(posted).length <= 4000, 'Discord allows 4000 characters');
  await f.tick(5 * 60000);
  const edited = f.calls.filter(call => call.method === 'PATCH').at(-1).body;
  // Today's panel may predate Components V2: the edit must clear what V2 forbids.
  assert.equal(edited.flags, V2);
  assert.equal(edited.content, null);
  assert.deepEqual(edited.embeds, []);
});

test('the panel previews each section with icons, rarities and prices', async t => {
  const f = fixture(t); await f.tick();
  const panel = f.posts()[0].body, { draft } = f.entry();
  assert.deepEqual(galleriesOf(panel).map(gallery => gallery.items.map(item => item.media.url)),
    [draft.featured.map(iconOf), draft.daily.map(iconOf)]);
  assert.ok(galleriesOf(panel).every(gallery => gallery.items.every(item => item.description.startsWith('English'))));
  assert.match(textOf(panel), /`1` 🟦 \*\*English AthenaCharacter:Item\\_\d+\*\* · Outfit · 1,200 V-Bucks/);
  const [approve, random] = buttonsOf(panel);
  assert.equal(containerOf(panel).accent_color, 0xfee75c);
  assert.equal(approve.disabled, false);
  assert.equal(approve.style, 3);
  assert.equal(random.label, 'Use random');
  assert.ok(selectOf(panel).options.every(option => option.emoji?.name && /^(Featured|Daily) \d · /.test(option.label)));
});

test('an approved panel names its approver without a ping and cannot be approved twice', async t => {
  const f = fixture(t); await f.tick(); await f.send('approve');
  const panel = f.calls.filter(call => call.method === 'PATCH').at(-1).body;
  assert.equal(containerOf(panel).accent_color, 0x57f287);
  assert.match(textOf(panel), new RegExp(`Approved\\*\\* by <@${USER}> <t:\\d+:R>`));
  assert.deepEqual(panel.allowed_mentions, { parse: [] });
  assert.equal(buttonsOf(panel)[0].disabled, true);
  assert.equal(buttonsOf(panel)[1].disabled, undefined);
});

test('a cosmetic without a public icon keeps its tile, with the logo in its place', async t => {
  const f = fixture(t);
  const day = f.day();
  const expected = catalogIds(season.catalog(pool, new Date(`${day}T00:00:00Z`), { selection: null }));
  f.missingIcons.add(iconOf(expected.featured[2]));
  await f.tick();
  const [featured, daily] = galleriesOf(f.posts()[0].body);
  assert.equal(featured.items[2].media.url, LOGO);
  assert.equal(featured.items.length, 6);
  assert.deepEqual(daily.items.map(item => item.media.url), expected.daily.map(iconOf));
});

test('search shows a preview of the results and a pick updates that private message in place', async t => {
  const f = fixture(t); await f.tick();
  const results = await search(f, 'featured.0', 'English');
  const menu = selectOf(results.data), [preview] = galleriesOf(results.data);
  assert.equal(preview.items.length, 9);
  assert.deepEqual(preview.items.map(item => item.media.url), menu.options.slice(0, 9).map(option => iconOf(option.value)));
  assert.match(menu.options[0].label, /^1 · /);
  assert.match(menu.options[0].description, /Rare · 1,200 V-Bucks/);
  assert.equal(menu.options[0].emoji.name, '🟦');
  const chosen = menu.options.find(option => option.value !== f.entry().draft.featured[0]);
  const { response } = await f.send('pick', { slot: 'featured.0', data: { custom_id: menu.custom_id, values: [chosen.value] } });
  assert.equal(response.type, 7);
  // An update keeps the message's ephemeral state: only the V2 flag belongs here.
  assert.equal(response.data.flags, V2);
  assert.equal(selectOf(response.data), undefined);
  assert.equal(flatten(response.data.components).find(item => item.type === 11).media.url, iconOf(chosen.value));
});

test('the slot editor names the item being replaced', async t => {
  const f = fixture(t); await f.tick();
  const { response } = await f.send('edit', { values: ['daily.1'] });
  assert.match(response.data.title, /^Replace Daily 2 · /);
  assert.ok(response.data.title.length <= 45);
  assert.match(response.data.components[0].description, /^Currently: English /);
  assert.ok(response.data.components[0].description.length <= 100);
});

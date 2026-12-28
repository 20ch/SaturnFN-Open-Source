'use strict';
// Tomorrow's shared shop draft, drawn with Components V2. Gateway components work without Message Content.
// Each day, today's live shop is also posted in a public channel, with ✅/❌ reactions for members to vote.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { gamePaths } = require('./game-profiles');
const { searchCatalog } = require('./cosmetics');
const { guildEmojis } = require('./discord-status');

const SHOP_CHANNEL = '9000000000074227089', DAILY_SHOP_CHANNEL = '9000000000039609500';
const POLL_MS = 30000, REFUSED_MS = 10 * 60000;
// Discord accepts about one reaction per 0.25 s on a channel: the second one waits.
const VOTES = ['✅', '❌'], VOTE_GAP_MS = 350;
const SECTIONS = { featured: 'Featured', daily: 'Daily' };
const STOREFRONTS = { featured: 'BRWeeklyStorefront', daily: 'BRDailyStorefront' };
const TYPES = { AthenaCharacter: 'Outfit', AthenaBackpack: 'Back bling', AthenaPickaxe: 'Pickaxe', AthenaGlider: 'Glider',
  AthenaDance: 'Emote', AthenaItemWrap: 'Wrap', AthenaSkyDiveContrail: 'Contrail', AthenaMusicPack: 'Music' };
const TYPE_MARKS = { AthenaCharacter: '👤', AthenaBackpack: '🎒', AthenaPickaxe: '🪓', AthenaGlider: '🪂',
  AthenaDance: '💃', AthenaItemWrap: '🎨', AthenaSkyDiveContrail: '🌠', AthenaMusicPack: '🎵' };
const RARITY_MARKS = { Common: '⬜', Uncommon: '🟩', Rare: '🟦', Epic: '🟪', Legendary: '🟧' };
const COLORS = { draft: 0xfee75c, approved: 0x57f287, info: 0x5865f2, refused: 0xed4245, closed: 0x4f545c };
const LOGO = 'https://saturnfn.invalid/assets/saturn-logo.png';
const IS_COMPONENTS_V2 = 1 << 15, EPHEMERAL = 1 << 6;
// Discord displays at most 10 images per gallery; the search preview keeps its grid square.
const GALLERY_MAX = 10, PREVIEW_MAX = 9;
const short = (value, limit = 100) => String(value).slice(0, limit);
const safe = value => String(value).replace(/([\\`*_~|>\[\]])/g, '\\$1');
const seconds = time => Math.floor(Date.parse(time) / 1000);
const dayTitle = day => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
  .format(new Date(`${day}T00:00:00Z`)).replace(',', '');
// A guild emoji is written <:name:id> in text, but buttons need its parts.
const emojiPart = emoji => { const match = /^<a?:(\w+):(\d+)>$/.exec(emoji); return match ? { name: match[1], id: match[2] } : { name: emoji }; };

const row = (...components) => ({ type: 1, components });
const text = content => ({ type: 10, content });
const divider = () => ({ type: 14, divider: true, spacing: 1 });
const box = (accent, components) => ({ type: 17, accent_color: accent, components });
const headed = (content, url, description) => ({ type: 9, components: [text(content)], accessory: { type: 11, media: { url }, description } });
const gallery = tiles => ({ type: 12, items: tiles.map(({ url, description }) => ({ media: { url }, description })) });
const message = (components, flags = IS_COMPONENTS_V2) => ({ flags, components, allowed_mentions: { parse: [] } });
const edit = body => ({ ...body, content: null, embeds: [] }); // A panel sent before Components V2 still holds these.
/** The item templates of a catalog's two shop sections, in shop order. */
const catalogItems = catalog => Object.fromEntries(Object.entries(STOREFRONTS).map(([section, storefront]) =>
  [section, catalog.storefronts.find(entry => entry.name === storefront).catalogEntries.map(entry => entry.itemGrants[0].templateId)]));

/** Discord fetches gallery images itself, and shows a broken tile for an address that does not exist. */
async function iconAvailable(url) {
  try { return (await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(4000) })).status !== 404; }
  catch { return true; } // Unknown is not missing: keep the real icon.
}

/** Only public cosmetic data: the bot must never read the game's pak keys. */
function loadShopData(paths = gamePaths()) {
  const read = name => JSON.parse(fs.readFileSync(path.join(paths.data, name), 'utf8'));
  const { readCosmeticPorts, mergeCosmeticPorts } = require(path.join(paths.lobby, 'cosmetic-ports.js'));
  const pool = mergeCosmeticPorts(read('cosmetics.json'), read('cosmetic-metadata.json'),
    readCosmeticPorts(path.join(paths.data, 'cosmetic-ports.json')));
  return { pool, season: require(path.join(paths.lobby, 'season.js')),
    selections: require(path.join(paths.lobby, 'shop-selection.js')) };
}

/** How shop items look on Discord (names, prices, icons, section galleries): the draft panel and the daily post share it. */
function createShopView({ pool, season, getEmojis, iconExists }) {
  const name = template => pool.metadata[template]?.name?.en || template.split(':')[1];
  const typeLabel = template => TYPES[template.split(':')[0]] || template.split(':')[0];
  const rarityMark = template => RARITY_MARKS[pool.metadata[template]?.rarity] ?? '⬜';
  const price = template => {
    const prices = season.shopConfig().prices?.[template.split(':')[0]] || {};
    return (prices[pool.metadata[template]?.rarity] ?? prices.Uncommon ?? 500).toLocaleString('en-US');
  };
  const details = template => [typeLabel(template), pool.metadata[template]?.rarity, `${price(template)} V-Bucks`].filter(Boolean).join(' · ');
  const missingIcons = new Set(), checkedIcons = new Set();
  const publicIcon = template => `https://fortnite-api.com/images/cosmetics/br/${encodeURIComponent(template.split(':')[1].toLowerCase())}/icon.png`;
  const icon = template => missingIcons.has(template) ? LOGO : publicIcon(template);
  const tile = template => ({ url: icon(template), description: short(name(template), 1024) });

  async function checkIcons(templates) {
    await Promise.all(templates.filter(template => !checkedIcons.has(template)).map(async template => {
      checkedIcons.add(template);
      if (!await iconExists(publicIcon(template))) missingIcons.add(template);
    }));
  }

  /** Featured then Daily: a heading, an icon gallery and one line per item. */
  function sections(items) {
    const e = getEmojis(), marks = { featured: e.star, daily: e.bolt };
    return Object.keys(SECTIONS).flatMap(section => [divider(), text(`### ${marks[section]} ${SECTIONS[section]}`), ...(items[section].length
      ? [gallery(items[section].slice(0, GALLERY_MAX).map(tile)),
        text(items[section].map((template, index) => `\`${index + 1}\` ${rarityMark(template)} **${safe(short(name(template)))}** · ${typeLabel(template)} · ${price(template)} V-Bucks`).join('\n'))]
      : [text('No slots')])]);
  }
  return { name, typeLabel, rarityMark, price, details, icon, tile, checkIcons, sections };
}

function createShopController({ api, guild, channel = SHOP_CHANNEL, stateFile, pool, season, selections,
  canSend = () => true, getEmojis = guildEmojis, iconExists = iconAvailable, clock = Date.now, log = console.error }) {
  stateFile ||= selections.selectionFile();
  const view = createShopView({ pool, season, getEmojis, iconExists });
  const { name, typeLabel, rarityMark, price, details, icon, tile } = view;
  const tomorrow = () => season.nextRotation(new Date(clock())).toISOString().slice(0, 10);
  const id = (action, day, revision, slot) => ['shop', action, day, revision, slot].filter(v => v !== undefined).join(':');
  const names = new Map(Object.entries(pool.metadata).map(([template, info]) => [template, info.name ?? {}]));
  // Discord select values are limited to 100 characters, including for ported items.
  const valueFor = template => template.length <= 100 ? template : `#${crypto.createHash('sha256').update(template).digest('hex')}`;
  const templatesByValue = new Map([...pool.templates].map(template => [valueFor(template), template]));
  const slots = draft => Object.keys(SECTIONS).flatMap(section => draft[section].map((template, index) => ({
    section, index, template, key: `${section}.${index}`, type: template.split(':')[0],
  })));
  const read = () => selections.readSelections(stateFile);
  const write = state => selections.writeSelections(stateFile, state);
  const slotName = slot => `${SECTIONS[slot.section]} ${slot.index + 1}`;
  const notice = (content, accent) => message([box(accent, [text(content)])], IS_COMPONENTS_V2 | EPHEMERAL);
  let busy = false, refreshPending = false, refusedUntil = 0, shown = null, nextSync = 0;

  const randomDraft = day => catalogItems(season.catalog(pool, new Date(`${day}T00:00:00Z`), { selection: null }));

  function panel(day, entry) {
    const e = getEmojis(), rotation = seconds(`${day}T00:00:00Z`), approved = Boolean(entry.approved);
    const status = approved ? `🟢 **Approved** by <@${entry.approvedBy}> <t:${seconds(entry.approvedAt)}:R> — this selection goes live at rotation.`
      : '🟡 **Draft** — not scheduled yet. Without approval, the automatic random shop is used.';
    const sections = view.sections(entry.draft);
    const options = slots(entry.draft).map(slot => ({ label: short(`${slotName(slot)} · ${name(slot.template)}`), value: slot.key,
      description: short(details(slot.template)), emoji: { name: TYPE_MARKS[slot.type] ?? '🛍️' } }));
    return message([box(approved ? COLORS.approved : COLORS.draft, [
      headed(`## ${e.planet} Shop for ${dayTitle(day)}\nOpens <t:${rotation}:F> · <t:${rotation}:R>\n${status}`, LOGO, 'SaturnFN'),
      ...sections,
      divider(),
      ...(options.length ? [row({ type: 3, custom_id: id('edit', day, entry.revision), placeholder: 'Replace an item…', min_values: 1, max_values: 1, options })] : []),
      row({ type: 2, style: 3, label: approved ? 'Approved' : 'Approve shop', custom_id: id('approve', day, entry.revision), disabled: approved, emoji: emojiPart(e.yes) },
        { type: 2, style: 2, label: 'Use random', custom_id: id('random', day, entry.revision), emoji: emojiPart(e.refresh) }),
      text('-# Anyone with access to this channel can edit and approve · editing an approved shop requires approving it again · Community Shop winners replace up to two matching slots at 00:00 UTC'),
    ])]);
  }

  function closedPanel(day, entry) {
    const e = getEmojis();
    return edit(message([box(COLORS.closed, [text(`### ${e.locked} Shop selection closed · ${dayTitle(day)}\n${entry.approved
      ? `${e.yes} The approved selection was scheduled.` : `${e.refresh} No shop was approved; the automatic random shop was used.`}`)])]));
  }

  async function tick() {
    if (busy || !canSend() || clock() < refusedUntil) return;
    busy = true;
    try {
      const day = tomorrow(), today = new Date(clock()).toISOString().slice(0, 10);
      let state = read(), entry = state.days[day];
      if (!entry) {
        entry = state.days[day] = { revision: 0, draft: randomDraft(day), approved: null,
          approvedBy: null, approvedAt: null, messageId: null };
        // Keep today's approval while preparing tomorrow, including after a restart.
        for (const old of Object.keys(state.days)) if (old < today) delete state.days[old];
        write(state);
      }
      for (const [oldDay, old] of Object.entries(state.days)) {
        if (oldDay >= day || !old.messageId || old.closed) continue;
        try { await api('PATCH', `/channels/${channel}/messages/${old.messageId}`, closedPanel(oldDay, old)); }
        catch (error) { if (error.status !== 404) throw error; }
        const latest = read();
        if (latest.days[oldDay]) { latest.days[oldDay].closed = true; write(latest); }
      }
      const key = `${day}:${entry.messageId}:${entry.revision}`;
      if (key === shown && clock() < nextSync) return;
      await view.checkIcons(slots(entry.draft).map(slot => slot.template));
      if (entry.messageId) {
        try { await api('PATCH', `/channels/${channel}/messages/${entry.messageId}`, edit(panel(day, entry))); }
        catch (error) {
          if (error.status !== 404) throw error;
          entry.messageId = null;
        }
      }
      if (!entry.messageId) {
        const nonce = crypto.createHash('sha256').update(`${guild}:${channel}:${day}`).digest('hex').slice(0, 24);
        const message = await api('POST', `/channels/${channel}/messages`, { ...panel(day, entry), nonce, enforce_nonce: true });
        // A Discord call yielded: never overwrite a newer edit with an old snapshot.
        const latest = read();
        if (latest.days[day]) { latest.days[day].messageId = message.id; write(latest); }
        entry.messageId = message.id;
      }
      shown = `${day}:${entry.messageId}:${entry.revision}`;
      nextSync = clock() + 5 * 60000;
    } catch (error) {
      refusedUntil = clock() + (error.retryAfter ? error.retryAfter * 1000 : error.status === 403 ? REFUSED_MS : POLL_MS);
      log(error.status === 403 ? `Boutique Discord : autorise Voir le salon, Envoyer des messages et Intégrer des liens dans ${channel}.`
        : `Boutique Discord : ${error.message}`);
    } finally {
      busy = false;
      if (refreshPending) { refreshPending = false; void tick(); }
    }
  }

  async function interaction(event) {
    const custom = event.data?.custom_id;
    if (typeof custom !== 'string' || !custom.startsWith('shop:')) return false;
    const respond = body => api('POST', `/interactions/${event.id}/${event.token}/callback`, body);
    const reply = (content, accent = COLORS.refused) => respond({ type: 4, data: notice(content, accent) });
    try {
      let permissions = 0n;
      try { permissions = BigInt(event.member?.permissions ?? '0'); } catch { /* invalid permission field */ }
      if (event.guild_id !== guild || (event.channel_id ?? event.channel?.id) !== channel || !event.member?.user?.id ||
          event.member.user.bot || !(permissions & ((1n << 10n) | 8n))) {
        await reply('Shop selection is only available to members who can view the shop selection channel.'); return true;
      }
      const [, action, day, revision, slotKey, extra] = custom.split(':');
      const state = read(), entry = state.days[day];
      if (extra !== undefined || day !== tomorrow() || !entry || String(entry.revision) !== revision) {
        await reply('This selection is out of date. Use the latest daily panel and try again.'); return true;
      }
      if (['edit', 'approve', 'random'].includes(action) && (event.type !== 3 || event.message?.id !== entry.messageId)) {
        await reply('Use the latest daily panel to change the shop.'); return true;
      }
      const config = season.shopConfig();
      const slot = slots(entry.draft).find(item => item.key === (action === 'edit' ? event.data.values?.[0] : slotKey));
      if (action === 'edit' && slot) {
        await respond({ type: 9, data: { custom_id: id('search', day, entry.revision, slot.key), title: short(`Replace ${slotName(slot)} · ${typeLabel(slot.template)}`, 45),
          components: [{ type: 18, label: 'English/French name or cosmetic ID', description: short(`Currently: ${name(slot.template)}`),
            component: { type: 4, custom_id: 'query', style: 1, min_length: 2, max_length: 100, required: true,
              placeholder: 'Type a name or an ID from this build' } }] } });
        return true;
      }
      if (action === 'search' && event.type === 5 && slot) {
        const inputs = event.data.components?.flatMap(component => component.component ? [component.component] : component.components || []) || [];
        const query = inputs.find(input => input.custom_id === 'query')?.value?.trim();
        if (!query || query.length < 2 || query.length > 100) { await reply('Enter at least 2 characters of a name or ID.'); return true; }
        const eligible = selections.eligibleTemplates(pool, config).filter(template => template.startsWith(`${slot.type}:`) &&
          (!slots(entry.draft).some(other => other.template === template && other.key !== slot.key)));
        const matches = searchCatalog(eligible, query, 26, names);
        if (!matches.length) { await reply('No matching item is available for this slot. Try another name or ID.'); return true; }
        const shownMatches = matches.slice(0, 25), previews = shownMatches.slice(0, PREVIEW_MAX), e = getEmojis();
        await respond({ type: 4, data: message([box(COLORS.info, [
          text(`### ${e.search} Replace ${slotName(slot)}\nNow: ${rarityMark(slot.template)} **${safe(short(name(slot.template)))}** · ${details(slot.template)}\n` +
            (matches.length > 25 ? 'First 25 matches. Refine your search if needed, then choose an item.' : `${matches.length} match${matches.length === 1 ? '' : 'es'}. Choose an item for the shared draft.`)),
          gallery(previews.map(tile)),
          row({ type: 3, custom_id: id('pick', day, entry.revision, slot.key), placeholder: 'Choose the new item…', min_values: 1, max_values: 1,
            options: shownMatches.map((template, index) => ({ label: short(`${index + 1} · ${name(template)}`), value: valueFor(template),
              description: short(`${details(template)} · ${template.split(':')[1]}`), emoji: { name: rarityMark(template) } })) }),
          text(`-# The images show the first ${previews.length} results, in order. You must approve the shop after editing.`),
        ])], IS_COMPONENTS_V2 | EPHEMERAL) });
        return true;
      }
      let confirm;
      if (action === 'pick' && event.type === 3 && slot) {
        const template = templatesByValue.get(event.data.values?.[0]);
        if (typeof template !== 'string' || !template.startsWith(`${slot.type}:`)) { await reply('Choose an available item of the correct type.'); return true; }
        const draft = structuredClone(entry.draft);
        draft[slot.section][slot.index] = template;
        entry.draft = selections.validateSelection(draft, pool, config);
        entry.approved = entry.approvedBy = entry.approvedAt = null;
        // Replaces the private search results: their menu is out of date from now on.
        confirm = () => respond({ type: 7, data: message([box(COLORS.approved, [
          headed(`### ${getEmojis().yes} Shared draft updated\n${rarityMark(template)} **${safe(short(name(template)))}** now fills ${slotName(slot)}.\n${details(template)}`, icon(template), short(name(template), 1024)),
          text('-# Approve the shop in the daily panel to schedule it; otherwise the random shop is used.'),
        ])]) });
      } else if (action === 'approve') {
        entry.approved = selections.validateSelection(entry.draft, pool, config);
        entry.approvedBy = event.member.user.id;
        entry.approvedAt = new Date(clock()).toISOString();
        confirm = () => reply(`### ${getEmojis().yes} Shop approved\nApproved for ${day} at 00:00 UTC (<t:${seconds(`${day}T00:00:00Z`)}:R>). Editing it will require approval again.`, COLORS.approved);
      } else if (action === 'random') {
        entry.draft = randomDraft(day);
        entry.approved = entry.approvedBy = entry.approvedAt = null;
        confirm = () => reply(`### ${getEmojis().refresh} Random shop selected\nThe automatic shop will run for ${day}. No custom shop is scheduled.`, COLORS.info);
      } else { await reply('Use the latest daily panel to change the shop.'); return true; }
      // No await between reading, checking revision and persisting: concurrent members cannot lose an edit.
      entry.revision++;
      write(state);
      await confirm();
      shown = null;
      if (busy) refreshPending = true; else void tick();
    } catch (error) {
      log(`Choix boutique Discord : ${error.message}`);
      // Validation errors are local, controlled messages; filesystem/API details stay in the journal.
      try { await reply('The change could not be saved. Check that the item is available and not already in the shop, then try the latest panel.'); }
      catch { /* The callback may already have succeeded, or Discord is unreachable. */ }
    }
    return true;
  }
  return { tick, interaction };
}

// A category with only one slot can only appear once, even when both winners
// belong to the same category. Rotate favorites separately from the wider pool.
function communityChoices(pool, season, day, history, today) {
  const config = season.shopConfig(), favorites = new Set(config.favorites);
  const last = new Map();
  for (const date of Object.keys(history).sort())
    for (const item of history[date].choices) last.set(item, date);
  const names = new Set(), choices = [];
  const candidates = season.shopPool(pool, config).filter(item => !today.has(item) && pool.metadata[item]?.name?.en);
  const rank = new Map(candidates.map(item => [item, crypto.createHash('sha256').update(day + item).digest('hex')]));
  const recent = new Date(Date.parse(day) - 14 * 86400000).toISOString().slice(0, 10);
  const plan = { AthenaCharacter: 4, AthenaDance: 2, AthenaPickaxe: 1, AthenaGlider: 1, AthenaItemWrap: 1, AthenaBackpack: 1 };
  for (const [type, count] of Object.entries(plan)) {
    const slots = (config.featured[type] || 0) + (config.daily[type] || 0);
    const available = candidates.filter(item => item.startsWith(type + ':'));
    for (let i = 0; i < (slots > 1 ? count : slots); i++) {
      const prefer = i < (type === 'AthenaCharacter' ? 2 : 1);
      const score = item => last.get(item) >= recent ? 2 : prefer && favorites.has(item) ? 0 : 1;
      const item = available.filter(id => !names.has(pool.metadata[id].name.en.toLowerCase()))
        .sort((a, b) => score(a) - score(b) || (last.get(a) || '').localeCompare(last.get(b) || '') ||
          rank.get(a).localeCompare(rank.get(b)))[0];
      if (!item) break;
      names.add(pool.metadata[item].name.en.toLowerCase());
      choices.push(item);
    }
  }
  return choices;
}

function createCommunityShop({ api, guild, channel, selectionFile, pool, season, selections, view, clock, log }) {
  const read = () => selections.readSelections(selectionFile);
  const write = state => selections.writeSelections(selectionFile, state);
  const tomorrow = () => season.nextRotation(new Date(clock())).toISOString().slice(0, 10);
  const route = `/channels/${channel}/messages`;
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  const { name, details, tile, rarityMark } = view;

  function panel(day, poll) {
    const end = seconds(day), choices = poll.choices;
    return message([box(0x995cff, [
      text(`## 🗳️ Community Shop · ${dayTitle(day)}\nPick **up to two** items for tomorrow’s shop. The two most voted items win!\nVoting closes <t:${end}:R> · <t:${end}:F>`),
      gallery(choices.map(tile)),
      text(choices.map((item, i) => `\`${i + 1}\` ${rarityMark(item)} **${safe(short(name(item), 60))}** · ${details(item)}`).join('\n')),
      row({ type: 3, custom_id: `community:${day}`, placeholder: 'Choose one or two items…', min_values: 1, max_values: 2,
        options: choices.map((item, i) => ({ label: short(`${i + 1} · ${name(item)}`), description: short(details(item)),
          value: String(i), emoji: { name: TYPE_MARKS[item.split(':')[0]] } })) }),
      text('-# Vote again to replace your picks. Ties are settled by a seeded draw. Only items with votes can win.'),
    ])]);
  }

  async function tick(today) {
    const day = tomorrow();
    let state = read();
    state.community ||= {};
    for (const [date, old] of Object.entries(state.community)) {
      if (date >= day || !old.messageId || old.closed) continue;
      const result = old.winners.map(item => `🏆 **${safe(short(name(item)))}** · ${old.counts[old.choices.indexOf(item)]} vote(s)`).join('\n');
      try {
        await api('PATCH', `${route}/${old.messageId}`, edit(message([box(COLORS.approved, [
          text(`## Community Shop · ${dayTitle(date)} · Voting closed\n${result || 'No votes this round.'}`),
          ...(old.winners.length ? [gallery(old.winners.map(tile))] : []),
        ])])));
      } catch (error) {
        if (error.status !== 404) {
          log(`Community Shop Discord : ${error.message}`);
          continue;
        }
      }
      state = read();
      state.community[date].closed = true;
      delete state.community[date].ballots;
      write(state);
    }
    if (state.community[day]?.messageId || day !== tomorrow()) return;
    const cutoff = new Date(Date.parse(day) - 35 * 86400000).toISOString().slice(0, 10);
    for (const date of Object.keys(state.community)) if (date < cutoff) delete state.community[date];
    const choices = communityChoices(pool, season, day, state.community, today());
    if (choices.length < 2) return;
    const poll = { choices, ballots: {}, counts: choices.map(() => 0), winners: [] };
    await view.checkIcons(choices);
    if (day !== tomorrow()) return;
    const nonce = hash(`${guild}:${channel}:community:${day}`).slice(0, 24);
    poll.messageId = (await api('POST', route, { ...panel(day, poll), nonce, enforce_nonce: true })).id;
    const latest = read();
    latest.community = { ...state.community, [day]: poll };
    write(latest);
  }

  async function interaction(event) {
    const id = event.data?.custom_id;
    if (typeof id !== 'string' || !id.startsWith('community:')) return false;
    const day = id.slice('community:'.length), user = event.member?.user, values = event.data.values;
    const reply = content => api('POST', `/interactions/${event.id}/${event.token}/callback`,
      { type: 4, data: { flags: EPHEMERAL, content, allowed_mentions: { parse: [] } } });
    try {
      const state = read(), poll = state.community?.[day];
      if (day !== tomorrow() || !poll?.messageId || poll.messageId !== event.message?.id ||
          event.guild_id !== guild || (event.channel_id ?? event.channel?.id) !== channel ||
          !user?.id || user.bot || event.type !== 3 || !Array.isArray(values) ||
          ![1, 2].includes(values.length) || new Set(values).size !== values.length ||
          !values.every(value => typeof value === 'string' && /^[0-9]$/.test(value) && poll.choices[value])) {
        await reply('This ballot is unavailable. Use the latest Community Shop menu.');
        return true;
      }
      const key = hash(`${day}:${user.id}`);
      for (const i of poll.ballots[key] || []) poll.counts[i]--;
      poll.ballots[key] = values;
      for (const i of values) poll.counts[i]++;
      poll.winners = poll.choices.map((item, i) => ({ item, count: poll.counts[i] }))
        .filter(entry => entry.count > 0)
        .sort((a, b) => b.count - a.count || hash(day + a.item).localeCompare(hash(day + b.item)))
        .slice(0, 2).map(entry => entry.item);
      // Publish the running result atomically. Midnight needs no bot job.
      write(state);
      await reply(`✅ Vote saved for **${values.map(i => safe(short(name(poll.choices[i])))).join('** and **')}**. Vote again to change your picks.`);
    } catch (error) {
      log(`Community Shop Discord : ${error.message}`);
    }
    return true;
  }
  return { tick, interaction };
}

/** Once per UTC day, the shop players see in game today, posted publicly with ✅ and ❌ for members to vote. */
function createDailyShopPost({ api, guild, channel = DAILY_SHOP_CHANNEL, community = false, stateFile, selectionFile, pool, season, selections,
  canSend = () => true, getEmojis = guildEmojis, iconExists = iconAvailable, clock = Date.now, log = console.error, info = console.log,
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  selectionFile ||= selections.selectionFile();
  const view = createShopView({ pool, season, getEmojis, iconExists });
  const communityShop = community && createCommunityShop({ api, guild, channel, selectionFile, pool, season, selections, view, clock, log });
  const valid = state => state?.schemaVersion === 1 && typeof state.day === 'string' &&
    (state.messageId === null || typeof state.messageId === 'string') && Array.isArray(state.reactions);
  const read = () => { try { const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); return valid(state) ? state : null; } catch { return null; } };
  const write = state => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };
  let busy = false, refusedUntil = 0;

  function post(day, items) {
    let winners = [];
    if (communityShop) {
      try {
        const poll = selections.readSelections(selectionFile).community?.[day];
        winners = (poll?.winners || []).filter(item => Object.values(items).flat().includes(item))
          .map(item => `**${safe(short(view.name(item)))}** (${poll.counts[poll.choices.indexOf(item)]} votes)`);
      } catch (error) { log(`Community Shop Discord : ${error.message}`); }
    }
    const e = getEmojis(), end = seconds(season.nextRotation(new Date(`${day}T00:00:00Z`)).toISOString());
    return message([box(COLORS.info, [
      headed(`## ${e.planet} Item Shop · ${dayTitle(day)}\nAvailable until <t:${end}:F> (<t:${end}:R>)`, LOGO, 'SaturnFN'),
      ...(winners.length ? [text('🏆 **Community Shop** · ' + winners.join(' · '))] : []),
      ...view.sections(items),
      divider(),
      text(`**Do you like today's shop?** React ${VOTES[0]} if you do, ${VOTES[1]} if you don't.`),
      text('-# A new shop every day at 00:00 UTC'),
    ])]);
  }

  async function tick() {
    if (busy || !canSend() || clock() < refusedUntil) return;
    busy = true;
    try {
      const day = new Date(clock()).toISOString().slice(0, 10);
      let state = read();
      if (state?.day !== day) state = { schemaVersion: 1, day, messageId: null, reactions: [] };
      if (!state.messageId) {
        // The same catalog as the game's storefront route: today's approved selection, or the day's random draw.
        const items = catalogItems(season.catalog(pool, new Date(`${day}T00:00:00Z`), { selectionFile }));
        await view.checkIcons(Object.values(items).flat());
        const nonce = crypto.createHash('sha256').update(`${guild}:${channel}:daily:${day}`).digest('hex').slice(0, 24);
        state.messageId = (await api('POST', `/channels/${channel}/messages`, { ...post(day, items), nonce, enforce_nonce: true })).id;
        write(state);
        info(`Boutique du jour ${day} publiée dans ${channel}.`);
      }
      let voteError;
      if (communityShop && day === new Date(clock()).toISOString().slice(0, 10)) {
        await communityShop.tick(() => new Set(season.catalog(pool, new Date(clock()), { selectionFile }).storefronts
          .filter(front => Object.hasOwn(season.SHOP_STOREFRONTS, front.name))
          .flatMap(front => front.catalogEntries.map(entry => entry.itemGrants[0].templateId)))).catch(error => { voteError = error; });
      }
      let reacted = false;
      for (const vote of VOTES) {
        if (state.reactions.includes(vote)) continue;
        if (reacted) await wait(VOTE_GAP_MS);
        reacted = true;
        try { await api('PUT', `/channels/${channel}/messages/${state.messageId}/reactions/${encodeURIComponent(vote)}/@me`); }
        catch (error) {
          if (error.status !== 404) throw error;
          // A moderator deleted today's post: it is not sent again.
          state.reactions = [...VOTES]; write(state); break;
        }
        state.reactions.push(vote); write(state);
      }
      if (voteError) throw voteError;
    } catch (error) {
      refusedUntil = clock() + (error.retryAfter ? error.retryAfter * 1000 : error.status === 403 ? REFUSED_MS : POLL_MS);
      log(error.status === 403 ? `Boutique du jour Discord : autorise Voir le salon, Envoyer des messages, Intégrer des liens, Voir l’historique des messages et Ajouter des réactions dans ${channel}.`
        : `Boutique du jour Discord : ${error.message}`);
    } finally { busy = false; }
  }
  return { tick, interaction: communityShop ? communityShop.interaction : async () => false };
}

module.exports = { SHOP_CHANNEL, DAILY_SHOP_CHANNEL, VOTES, POLL_MS, loadShopData, createShopController, createDailyShopPost };

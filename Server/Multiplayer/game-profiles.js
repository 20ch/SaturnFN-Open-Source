'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { profilesFromDocument } = require('./profile');
const { banStatus } = require('./anti-cheat');

// A service identity, resolved by the game's account lookup, so gifts show a stable sender without a player account or login.
const GIFT_SENDER = { accountId: '00000000000000000000000000000002', displayName: 'SaturnFN' };
const GIFT_WRAPS = new Set(['GiftBox:gb_giftwrap1', 'GiftBox:gb_giftwrap2', 'GiftBox:gb_giftwrap3', 'GiftBox:gb_giftwrap4']);
const ACCOUNT_ID = /^[a-f0-9]{32}$/;
const touch = (profile, time) => { profile.rvn++; profile.commandRevision++; profile.updated = time; };

class ShopError extends Error {
  constructor(code, message, status = 409) { super(message); this.code = code; this.status = status; }
}

// Presentation comes from the cooked assets/locres (including explicit ports),
// while the real in-game item still resolves its own definition in the pak.
const itemPresentation = asset => ({
  ...(typeof asset?.name?.en === 'string' && typeof asset.name.fr === 'string' ? { name: { en: asset.name.en, fr: asset.name.fr } } : {}),
  ...(typeof asset?.description?.en === 'string' && typeof asset.description.fr === 'string'
    ? { description: { en: asset.description.en, fr: asset.description.fr } } : {}),
  ...(typeof asset?.rarity === 'string' ? { rarity: asset.rarity } : {}),
  ...(asset?.series ? { series: structuredClone(asset.series) } : {}),
  ...(typeof asset?.icon === 'string' ? { icon: asset.icon } : {}),
  ...(asset?.icons && typeof asset.icons === 'object' ? { icons: structuredClone(asset.icons) } : {}),
});

/** Only real, current offers granting cosmetics present in this build can be sold. */
function shopEntries(season, build, options) {
  const catalog = season.catalog(build, new Date(), options);
  const sections = season.SHOP_STOREFRONTS;
  const entries = catalog.storefronts.filter(storefront => Object.hasOwn(sections, storefront.name)).flatMap(storefront =>
    storefront.catalogEntries.filter(entry => entry.prices?.[0]?.currencyType === 'MtxCurrency' &&
      Number.isSafeInteger(entry.prices[0].finalPrice) && entry.prices[0].finalPrice >= 0 &&
      Number.isSafeInteger(entry.prices[0].regularPrice) && entry.prices[0].regularPrice >= entry.prices[0].finalPrice &&
      Array.isArray(entry.itemGrants) && entry.itemGrants.length && entry.itemGrants.every(grant =>
        build.templates.has(grant.templateId) && grant.quantity === 1))
      .map(offer => ({ offer, section: sections[storefront.name] })));
  return { expiresAt: catalog.expiration, entries };
}

function shopOffers(season, profiles) {
  const { expiresAt, entries } = shopEntries(season, profiles);
  const offers = entries.map(({ offer, section }) => ({ offerId: offer.offerId, section,
    price: offer.prices[0].finalPrice, regularPrice: offer.prices[0].regularPrice, currency: 'MtxCurrency',
    owned: offer.itemGrants.every(grant => profiles.owned.has(grant.templateId)),
    items: offer.itemGrants.map(grant => ({ templateId: grant.templateId, quantity: grant.quantity,
      ...itemPresentation(profiles.metadata?.[grant.templateId]) })) }));
  return { expiresAt, offers };
}

const missingItems = (profiles, items) => items.filter(item => !profiles.owned.has(item.templateId));

function grantShopItems(profiles, items) {
  return items.map(({ templateId, quantity }) => {
    profiles.data.athena.items[templateId] = { templateId, quantity,
      attributes: { max_level_bonus: 0, level: 1, item_seen: false, xp: 0, favorite: false,
        variants: structuredClone(profiles.metadata[templateId]?.variants ?? []) } };
    profiles.owned.add(templateId);
    return { itemType: templateId, itemGuid: templateId, itemProfile: 'athena', quantity };
  });
}

/** The VPS uses the lobby's profiles, with purchases persisted alongside its authoritative locker ownership. */
function accountProfiles(Profiles, store, season, manager) {
  return class extends Profiles {
    shop() { return { vbucks: this.wallet().quantity, ...shopOffers(season, this) }; }
    // Match XP can unlock a tier outside a purchase. Save the locker and profile together.
    commit(change) {
      if (!this.managed || store.db.isTransaction) return super.commit(change);
      return store.transaction(() => super.commit(change));
    }
    /** Battle Pass tiers (Tools/Lobby/profiles.js grantPassRewards): the account owns their cosmetics like a purchase. */
    passItemsGranted(templates) { if (this.managed) store.changeShopOwnership(this.accountId, templates, []); }
    // Use the private account ID selected at validation time, even after a rename.
    // Purchase receipts and commission balances stay outside client-facing profiles.
    creatorShare(purchase, reverse = false) {
      const receipt = this.data.creatorReceipts?.[purchase.purchaseId];
      const id = reverse ? receipt?.creator : this.data.creatorId;
      if (!id || id === this.accountId || (!reverse && receipt)) return;
      const amount = reverse ? receipt.amount : Math.floor(purchase.totalMtxPaid / 5);
      if (!Number.isSafeInteger(amount) || amount <= 0) return;
      const [account] = store.accountsByIds([id]);
      if (!account || (!reverse && store.activeBan(id))) return;
      if (!store.db.isTransaction) throw new Error('Transaction de boutique manquante.');
      // get() returns an uncached instance inside the buyer's SQLite transaction.
      const creator = manager.get(account), wallet = creator.wallet();
      const net = (reverse ? -amount : amount) - (creator.data.creatorCarry ?? 0);
      if (!Number.isSafeInteger(net) || !Number.isSafeInteger(wallet?.quantity) || wallet.quantity < 0 ||
          !Number.isSafeInteger(wallet.quantity + net)) throw new Error('Solde créateur invalide.');
      // A spent commission never blocks a refund. Recover the shortfall from future commissions.
      creator.data.creatorCarry = Math.max(0, -(wallet.quantity + net));
      wallet.quantity = Math.max(0, wallet.quantity + net);
      touch(creator.data.common_core, new Date().toISOString());
      creator.save();
      store.statement('UPDATE accounts SET locker_revision = locker_revision + 1 WHERE account_id = ?').run(id);
      if (reverse) delete this.data.creatorReceipts[purchase.purchaseId];
      else if (purchase.refundable !== false) (this.data.creatorReceipts ??= {})[purchase.purchaseId] = { creator: id, amount };
    }
    purchase(body) {
      const history = this.data.common_core.stats.attributes.mtx_purchase_history.purchases;
      const before = history.length;
      const result = this.purchaseOffer(body);
      if (history.length > before) this.creatorShare(history.at(-1));
      return result;
    }
    purchaseOffer(body) {
      const pass = this.purchaseBattlePass(body);
      if (pass) return pass;
      if (typeof body.offerId !== 'string' || body.offerId.length > 256 || body.purchaseQuantity !== 1 ||
          !Number.isSafeInteger(body.expectedTotalPrice) || body.expectedTotalPrice < 0 ||
          (body.currency !== undefined && body.currency !== 'MtxCurrency'))
        throw new ShopError('invalid_shop_purchase', 'Achat invalide : une offre, une quantité de 1 et son prix sont requis.', 400);
      const entry = shopOffers(season, this).offers.find(offer => offer.offerId === body.offerId);
      if (!entry) throw new ShopError('offer_unavailable', 'Cette offre n’est plus disponible. Recharge la boutique.');
      if (entry.price !== body.expectedTotalPrice) throw new ShopError('price_changed', 'Le prix a changé. Recharge la boutique avant de confirmer.');
      if (entry.owned) throw new ShopError('already_owned', 'Tu possèdes déjà cet objet.');
      const wallet = this.wallet();
      if (!wallet || !Number.isSafeInteger(wallet.quantity) || wallet.quantity < 0) throw new Error('Solde de V-Bucks invalide.');
      if (wallet.quantity < entry.price) throw new ShopError('insufficient_vbucks', 'Tu n’as pas assez de V-Bucks pour cet achat.');
      const lootResult = grantShopItems(this, missingItems(this, entry.items));
      wallet.quantity -= entry.price;
      this.data.common_core.stats.attributes.mtx_purchase_history.purchases.push({ purchaseId: crypto.randomUUID(), offerId: entry.offerId,
        purchaseDate: new Date().toISOString(), refundable: entry.price > 0 && entry.offerId.startsWith('AthenaCharacter:'), bHasBeenRefunded: false, freeRefundEligible: false, fulfillments: [], lootResult,
        totalMtxPaid: entry.price, metadata: {}, gameContext: 'Athena' });
      store.changeShopOwnership(this.accountId, lootResult.map(loot => loot.itemType), []);
      return { notifications: [{ type: 'CatalogPurchase', primary: true, lootResult: { items: lootResult } }], multiUpdate: this.athenaUpdate() };
    }
    refund(purchaseId) {
      const purchase = this.data.common_core.stats.attributes.mtx_purchase_history.purchases
        .find(entry => entry.purchaseId === purchaseId && !entry.refundDate);
      const templates = (purchase?.lootResult ?? []).map(loot => loot.itemType);
      if (purchase && (!Number.isSafeInteger(purchase.totalMtxPaid) || purchase.totalMtxPaid < 0 ||
          !Number.isSafeInteger(this.wallet()?.quantity) || this.wallet().quantity < 0 ||
          !Number.isSafeInteger(this.wallet().quantity + purchase.totalMtxPaid)))
        throw new ShopError('invalid_shop_purchase', 'Le solde de V-Bucks ne permet pas ce remboursement.', 400);
      const previous = Object.fromEntries(templates.map(template => [template, this.data.athena.items[template]]));
      const result = super.refund(purchaseId);
      this.creatorShare(purchase, true);
      if (this.managed) for (const template of templates) this.owned.delete(template);
      // A later full-locker grant still owns every cosmetic after a purchase is refunded.
      else for (const template of templates) if (previous[template]) this.data.athena.items[template] = previous[template];
      store.changeShopOwnership(this.accountId, [], templates);
      return result;
    }
    command(id, command, body = {}) {
      if (command === 'SetAffiliateName') {
        if (id !== 'common_core' || typeof body?.affiliateName !== 'string') throw new Error('Code créateur invalide.');
        const code = body.affiliateName.trim();
        const creator = code ? store.accountByDisplayName(code) : null;
        if (code && (!creator || store.activeBan(creator.accountId))) throw new Error('Code créateur introuvable.');
        if (creator?.accountId === this.accountId) throw new Error('Tu ne peux pas utiliser ton propre code.');
        return this.commit(() => {
          this.data.creatorId = creator?.accountId ?? null;
          return this.executeCommand(id, command, { affiliateName: creator?.displayName ?? '' }, false);
        });
      }
      if (!['PurchaseCatalogEntry', 'RefundMtxPurchase'].includes(command)) return super.command(id, command, body);
      const data = structuredClone(this.data), owned = new Set(this.owned);
      const run = () => super.command(id, command, body);
      try { return store.db.isTransaction ? run() : store.transaction(run); }
      catch (error) { this.data = data; this.owned = owned; throw error; }
    }
  };
}

/** Where the server finds the lobby's code and content (profiles.js, season.js, Season13/, CloudStorage/) and the build's data
 *  (cosmetics.json, cosmetic-metadata.json, keys.json): next to it on the VPS, where deploy.sh copies them, or in the repo. */
function gamePaths(env = process.env) {
  const deployed = fs.existsSync(path.join(__dirname, 'lobby', 'profiles.js'));
  return {
    lobby: deployed ? path.join(__dirname, 'lobby') : path.join(__dirname, '../../Tools/Lobby'),
    data: env.SATURNFN_GAME_DATA || (deployed ? __dirname : path.join(__dirname, '../../Saved/Lobby')),
  };
}

/** The build's data the game routes need; a missing file is an error, so a VPS without it fails at start rather than in game. */
function loadGameData({ lobby, data }) {
  const read = name => {
    try { return JSON.parse(fs.readFileSync(path.join(data, name), 'utf8')); }
    catch (error) { throw new Error(`${path.join(data, name)} illisible (${error.code || error.message}) : relance deploy.sh depuis un Mac qui a préparé le build.`); }
  };
  const templates = read('cosmetics.json'), keys = read('keys.json');
  if (!Array.isArray(templates) || !templates.length) throw new Error('cosmetics.json vide.');
  if (!keys || typeof keys.dynamic !== 'object') throw new Error('keys.json sans clés dynamiques.');
  const metadata = read('cosmetic-metadata.json'), portsFile = path.join(data, 'cosmetic-ports.json');
  if (!fs.existsSync(portsFile)) return { lobby, templates, metadata, keys };
  const { readCosmeticPorts, mergeCosmeticPorts } = require(path.join(lobby, 'cosmetic-ports.js'));
  const registered = mergeCosmeticPorts(templates, metadata, readCosmeticPorts(portsFile, { optional: false }));
  return { lobby, templates: registered.templates, metadata: registered.metadata, keys };
}

/** Each account's game profiles (Tools/Lobby/profiles.js), kept in the base. An account's object is rebuilt when what it owns or its
 *  pseudo changes (saturnfn-admin give/take/locker, PATCH /v1/me): the next request already sees it, without restarting anything. */
class GameProfiles {
  constructor({ store, game, limit = 32 }) {
    const lobby = require(path.join(game.lobby, 'profiles.js'));
    const season = require(path.join(game.lobby, 'season.js'));
    Object.assign(this, { store, game, limit, season, Profiles: accountProfiles(lobby.Profiles, store, season, this), baseItems: lobby.BASE_ITEMS });
    this.shopBuild = { templates: new Set(game.templates), metadata: game.metadata };
    this.cache = new Map();
    this.notified = new Map();
  }
  /** The Profiles of an active account ({ accountId, displayName }). */
  get(account) {
    const { accountId, displayName } = account, stamp = this.store.ownershipStamp(accountId);
    if (stamp === null) throw new Error('Compte introuvable.');
    const inTransaction = this.store.db.isTransaction;
    const cached = this.cache.get(accountId);
    if (!inTransaction && cached?.stamp === stamp) {
      this.cache.delete(accountId); this.cache.set(accountId, cached);
      return cached.profiles;
    }
    // The CLI uses another SQLite connection. Read ownership and queued gifts/credits, then save and acknowledge them together.
    const load = () => {
      const stamp = this.store.ownershipStamp(accountId), locker = this.store.locker(accountId);
      const ownership = locker.fullLocker ? null : new Set([...this.baseItems, ...locker.items].map(item => item.toLowerCase()));
      const previous = this.store.gameProfile(accountId) ?? this.firstProfiles(accountId);
      const oldItems = new Set(Object.values(previous?.athena?.items ?? {}).filter(item => item.templateId.startsWith('Athena')).map(item => item.templateId));
      const storage = { load: () => previous, save: data => this.store.saveGameProfile(accountId, data) };
      const profiles = new this.Profiles(null, this.game.templates, { accountId, displayName }, ownership,
        { metadata: this.game.metadata, storage, persist: false });
      const { athena, common_core: core } = profiles.data, time = new Date().toISOString();
      const arena = this.store.arenaStanding(accountId);
      athena.stats.attributes.arena_hype = arena.hype;
      athena.stats.attributes.arena_division = arena.division;
      core.stats.attributes.tournament_tokens = arena.tokens;
      if (previous && (oldItems.size !== profiles.owned.size || [...profiles.owned].some(item => !oldItems.has(item)))) touch(athena, time);
      // The 13.40 client shows its own ban screen (PlayerBannedScreen) from this attribute; an empty one is no ban.
      const ban = banStatus(this.store.activeBan(accountId));
      if (JSON.stringify(core.stats.attributes.ban_status ?? {}) !== JSON.stringify(ban)) { core.stats.attributes.ban_status = ban; if (previous) touch(core, time); }

      let giftsChanged = false;
      const pending = this.store.pendingLockerGifts(accountId);
      // A revoked or replaced full locker must not leave an older unopened gift behind.
      for (const [id, item] of Object.entries(core.items)) {
        if (!item.templateId.startsWith('GiftBox:') || item.attributes.fromAccountId !== GIFT_SENDER.accountId) continue;
        if (locker.fullLocker && !pending.length) continue;
        delete core.items[id];
        giftsChanged = true;
      }
      for (const gift of pending) {
        const excluded = new Set([...this.baseItems, ...gift.excludedItems].map(item => item.toLowerCase()));
        const lootList = [...profiles.owned].filter(template => !excluded.has(template.toLowerCase()))
          .map(template => ({ itemType: template, itemGuid: template, itemProfile: 'athena', quantity: 1 }));
        if (!lootList.length) continue;
        // GB_GiftWrap1 uses the friend's gift header and message widget in the 13.40 assets.
        core.items[gift.giftId] = { templateId: 'GiftBox:gb_giftwrap1', quantity: 1, attributes: {
          fromAccountId: GIFT_SENDER.accountId, giftedOn: gift.createdAt, lootList,
          params: { userMessage: 'SaturnFN t’offre le full locker. Amuse-toi bien !' },
          level: 1, item_seen: false,
        } };
        giftsChanged = true;
      }
      if (giftsChanged) touch(core, time);
      const credits = this.store.pendingVbucksGrants(accountId);
      for (const credit of credits) profiles.addVbucks(credit.amount);
      profiles.persist = true;
      this.store.saveGameProfile(accountId, profiles.data, { deliveredGiftIds: pending.map(gift => gift.giftId),
        deliveredVbucksGrantIds: credits.map(credit => credit.grantId) });
      return { stamp, profiles };
    };
    // A gift transaction uses private profile instances until both accounts' writes commit.
    if (inTransaction) return load().profiles;
    const entry = this.store.transaction(load);
    this.cache.delete(accountId); this.cache.set(accountId, entry);
    while (this.cache.size > this.limit) this.cache.delete(this.cache.keys().next().value);
    return entry.profiles;
  }
  giftOffer(offerId) {
    const { entries } = shopEntries(this.season, this.shopBuild, { gifting: true });
    const entry = entries.find(({ offer }) => offer.offerId === offerId && offer.giftInfo.bIsEnabled);
    if (!entry) throw new ShopError('offer_unavailable', 'Cette offre cadeau n’est plus disponible. Recharge la boutique.');
    return entry.offer;
  }
  giftRecipient(senderId, recipientId, offer) {
    if (!this.store.areFriends(senderId, recipientId))
      throw new ShopError('gift_recipient_is_not_eligible_friend', 'Ce joueur doit avoir accepté ta demande d’ami.', 403);
    const [account] = this.store.accountsByIds([recipientId]);
    if (!account || this.store.activeBan(recipientId))
      throw new ShopError('gift_recipient_not_eligible', 'Ce joueur ne peut pas recevoir ce cadeau.');
    const profiles = this.get(account);
    if (!profiles.data.common_core.stats.attributes.allowed_to_receive_gifts)
      throw new ShopError('receiver_will_not_accept_gifts', 'Ce joueur a désactivé la réception des cadeaux.');
    const items = missingItems(profiles, offer.itemGrants);
    if (!items.length) throw new ShopError('gift_recipient_not_eligible', 'Ce joueur possède déjà cette offre.');
    return { profiles, items };
  }
  giftEligibility(account, recipientId, offerId) {
    const offer = this.giftOffer(offerId);
    const { items } = this.giftRecipient(account.accountId, recipientId, offer);
    return { price: offer.prices[0], items };
  }
  sendGift(account, body) {
    const { offerId, receiverAccountIds: recipients, purchaseQuantity, expectedTotalPrice, currency,
      giftWrapTemplateId, personalMessage = '' } = body ?? {};
    // The 13.40 client sends one copy per recipient and omits purchaseQuantity.
    if (typeof offerId !== 'string' || offerId.length > 256 || !Array.isArray(recipients) || recipients.length < 1 || recipients.length > 5 ||
        recipients.some(id => typeof id !== 'string' || !ACCOUNT_ID.test(id) || id === account.accountId) || new Set(recipients).size !== recipients.length ||
        (purchaseQuantity !== undefined && purchaseQuantity !== 1 && purchaseQuantity !== recipients.length) || currency !== 'MtxCurrency' ||
        !Number.isSafeInteger(expectedTotalPrice) || expectedTotalPrice < 0 || typeof personalMessage !== 'string' || personalMessage.length > 160 ||
        (giftWrapTemplateId != null && typeof giftWrapTemplateId !== 'string'))
      throw new ShopError('invalid_shop_purchase', 'Envoi de cadeau invalide.', 400);
    const selectedWrap = giftWrapTemplateId && `GiftBox:${giftWrapTemplateId.split(':').at(-1).toLowerCase()}`;
    const wrap = GIFT_WRAPS.has(selectedWrap) ? selectedWrap : 'GiftBox:gb_giftwrap1';
    const response = this.store.transaction(() => {
      const offer = this.giftOffer(offerId), total = offer.prices[0].finalPrice * recipients.length;
      if (!Number.isSafeInteger(total) || total !== expectedTotalPrice)
        throw new ShopError('price_changed', 'Le prix du cadeau a changé. Recharge la boutique avant de confirmer.');
      if (this.store.activeBan(account.accountId)) throw new ShopError('gift_sender_not_eligible', 'Ce compte ne peut pas envoyer de cadeaux.', 403);
      const sender = this.get(account), wallet = sender.wallet(), core = sender.data.common_core;
      if (!wallet || !Number.isSafeInteger(wallet.quantity) || wallet.quantity < 0) throw new Error('Solde de V-Bucks invalide.');
      if (wallet.quantity < total) throw new ShopError('insufficient_vbucks', 'Tu n’as pas assez de V-Bucks pour ces cadeaux.');
      const deliveries = recipients.map(id => this.giftRecipient(account.accountId, id, offer));
      const time = new Date().toISOString(), base = core.rvn;
      for (const { profiles, items } of deliveries) {
        const lootList = grantShopItems(profiles, items), recipientCore = profiles.data.common_core;
        recipientCore.items[crypto.randomUUID()] = { templateId: wrap, quantity: 1, attributes: {
          fromAccountId: account.accountId, giftedOn: time, lootList, params: { userMessage: personalMessage }, level: 1, item_seen: false,
        } };
        this.store.changeShopOwnership(profiles.accountId, items.map(item => item.templateId), []);
        touch(profiles.data.athena, time);
        touch(recipientCore, time);
        profiles.save();
      }
      wallet.quantity -= total;
      core.stats.attributes.mtx_purchase_history.purchases.push({ purchaseId: crypto.randomUUID(), offerId,
        purchaseDate: time, freeRefundEligible: false, refundable: false, fulfillments: [], lootResult: [],
        totalMtxPaid: total, metadata: { giftRecipientIds: recipients }, gameContext: '' });
      sender.creatorShare(core.stats.attributes.mtx_purchase_history.purchases.at(-1));
      touch(core, time);
      sender.save();
      return { ...sender.clientCommand('common_core', 'QueryProfile'), profileChangesBaseRevision: base };
    });
    this.forget(account.accountId);
    for (const id of recipients) this.forget(id);
    return response;
  }
  /** Observe changes made by the separate admin process even while the game makes no HTTP requests. */
  refreshOnline(social) {
    const connected = new Set(social.connectedAccountIds());
    for (const id of this.notified.keys()) if (!connected.has(id)) this.notified.delete(id);
    const ids = [...connected], accounts = [];
    for (let offset = 0; offset < ids.length; offset += 100) accounts.push(...this.store.accountsByIds(ids.slice(offset, offset + 100)));
    for (const account of accounts) {
      const stamp = this.store.ownershipStamp(account.accountId);
      const previous = this.notified.get(account.accountId);
      if (previous?.stamp === stamp) continue;
      const profiles = this.get(account);
      const giftIds = new Set(Object.entries(profiles.data.common_core.items)
        .filter(([, item]) => GIFT_WRAPS.has(item.templateId) && item.attributes.fromAccountId).map(([id]) => id));
      const ban = JSON.stringify(profiles.data.common_core.stats.attributes.ban_status ?? {});
      const vbucks = profiles.wallet()?.quantity ?? null;
      // The 13.40 client rereads its common_core on this event, which opens its native gift presentation, or its ban screen,
      // and shows a new V-Bucks balance (admin or Winterfest credit) without a restart.
      if ([...giftIds].some(id => !previous?.giftIds.has(id)) || (previous && (previous.ban !== ban || previous.vbucks !== vbucks)))
        social.notify(account.accountId, { type: 'com.epicgames.gift.received', payload: {}, timestamp: new Date().toISOString() });
      this.notified.set(account.accountId, { stamp: this.cache.get(account.accountId).stamp, giftIds, ban, vbucks });
    }
  }
  /** A first game login: the locker document an earlier launcher sent, if any. */
  firstProfiles(accountId) {
    const { profile } = this.store.profile(accountId);
    if (!profile) return null;
    try { return profilesFromDocument(profile, accountId); } catch { return null; }
  }
  forget(accountId) { this.cache.delete(accountId); }
}

module.exports = { gamePaths, loadGameData, GameProfiles, GIFT_SENDER, ShopError };

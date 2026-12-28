import type { SaturnApi, ShopCatalog, ShopOffer } from '@shared/types';

/* The browser preview's mock has no shop. This one stands in for the VPS so the Boutique page can be designed and
 * tried: a believable rotation, a wallet that goes down when you buy, and the same refusals as the server. */

type Entry = { id: string; section: ShopOffer['section']; price: number; regular?: number; owned?: boolean; items: Array<[templateId: string, fr: string, en: string]> };

const ENTRIES: Entry[] = [
  { id: 'galaxy', section: 'featured', price: 2000, items: [['AthenaCharacter:CID_175_Athena_Commando_M_Celestial', 'Galaxie', 'Galaxy']] },
  { id: 'ikonik', section: 'featured', price: 1500, items: [['AthenaCharacter:CID_313_Athena_Commando_M_KpopFashion', 'IKONIK', 'IKONIK']] },
  { id: 'troopers', section: 'featured', price: 2400, regular: 3000, items: [
    ['AthenaCharacter:CID_029_Athena_Commando_F_Halloween', 'Soldat goule', 'Ghoul Trooper'],
    ['AthenaCharacter:CID_030_Athena_Commando_M_Halloween', 'Soldat squelette', 'Skull Trooper'],
  ] },
  { id: 'black-knight', section: 'featured', price: 2000, owned: true, items: [['AthenaCharacter:CID_035_Athena_Commando_M_Medieval', 'Chevalier noir', 'Black Knight']] },
  { id: 'raiders-revenge', section: 'featured', price: 1200, regular: 1500, items: [['AthenaPickaxe:Pickaxe_Lockjaw', 'Vengeance du pillard', 'Raider’s Revenge']] },
  { id: 'renegade', section: 'daily', price: 1200, items: [['AthenaCharacter:CID_028_Athena_Commando_F', 'Pillarde renégate', 'Renegade Raider']] },
  { id: 'aerial', section: 'daily', price: 1200, items: [['AthenaCharacter:CID_017_Athena_Commando_M', 'Soldat d’assaut aérien', 'Aerial Assault Trooper']] },
  { id: 'mako', section: 'daily', price: 800, items: [['AthenaGlider:Glider_Warthog', 'Mako', 'Mako']] },
  { id: 'floss', section: 'daily', price: 500, items: [['AthenaDance:EID_Floss', 'Floss', 'Floss']] },
  { id: 'take-the-l', section: 'daily', price: 500, items: [['AthenaDance:EID_TakeTheL', 'Loser', 'Take the L']] },
];

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function withPreviewShop(api: SaturnApi): SaturnApi {
  let vbucks = 13500;
  const owned = new Set(ENTRIES.filter(entry => entry.owned).map(entry => entry.id));
  const expiresAt = new Date(Date.now() + (3 * 60 + 12) * 60_000).toISOString();
  const catalog = (): ShopCatalog => ({
    vbucks, expiresAt,
    offers: ENTRIES.map(entry => ({
      offerId: `preview-${entry.id}`, section: entry.section, price: entry.price, regularPrice: entry.regular ?? entry.price,
      currency: 'MtxCurrency', owned: owned.has(entry.id),
      items: entry.items.map(([templateId, fr, en]) => ({ templateId, quantity: 1, name: { fr, en } })),
    })),
  });
  return {
    ...api,
    async accountSummary() { return { ...await api.accountSummary(), vbucks }; },
    async getShop() { await wait(450); return catalog(); },
    async purchaseShopOffer(offerId, expectedPrice) {
      await wait(700);
      const entry = ENTRIES.find(candidate => `preview-${candidate.id}` === offerId);
      if (!entry) throw new Error('Cette offre n’est plus en boutique.');
      if (entry.price !== expectedPrice) throw new Error('Le prix de cette offre a changé.');
      if (owned.has(entry.id)) throw new Error('Tu possèdes déjà cet objet.');
      if (vbucks < entry.price) throw new Error('Tu n’as pas assez de V-Bucks.');
      vbucks -= entry.price;
      owned.add(entry.id);
      return catalog();
    },
  };
}

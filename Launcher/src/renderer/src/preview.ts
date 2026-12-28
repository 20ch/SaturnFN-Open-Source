import type { RankedPlayer, SaturnApi, ShopCatalog, ShopOffer } from '@shared/types';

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

export function withPreviewData(api: SaturnApi): SaturnApi {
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
    async getLeaderboard() {
      const { displayName, equipped } = await api.accountSummary();
      return { solo: previewBoard('solo', displayName, equipped.character), duo: previewBoard('duo', displayName, equipped.character) };
    },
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

// Only loaded by dev:web. Each format has its own Hype and results.
function previewBoard(mode: 'solo' | 'duo', name: string, outfit: string | null): RankedPlayer[] {
  type Stats = [hype: number, matches: number, wins: number, eliminations: number];
  const players: [string, string | null, Stats, Stats][] = [
    ['Nox', '694_Athena_Commando_M_CatBurglar', [18540, 342, 86, 1492], [13620, 214, 54, 942]],
    ['Lunaris', '303_Athena_Commando_F_SnowFairy', [15820, 295, 64, 1208], [20720, 352, 90, 1578]],
    ['Lyra', '028_Athena_Commando_F', [14360, 272, 57, 1086], [9680, 147, 26, 601]],
    ['Vega', '175_Athena_Commando_M_Celestial', [11750, 218, 48, 923], [16320, 284, 72, 1160]],
    ['Kairo', '313_Athena_Commando_M_KpopFashion', [9820, 190, 40, 764], [6400, 140, 23, 493]],
    [name, null, [8460, 164, 35, 687], [4760, 92, 15, 319]],
    ['Solstice', '161_Athena_Commando_M_Drift', [6340, 146, 29, 539], [11080, 175, 39, 680]],
    ['Nyxie', '194_Athena_Commando_F_RavenQuill', [5840, 118, 23, 456], [8250, 125, 26, 522]],
    ['Echo', '035_Athena_Commando_M_Medieval', [4250, 96, 18, 348], [5340, 107, 22, 426]],
    ['Sillage', '029_Athena_Commando_F_Halloween', [3740, 80, 15, 315], [3080, 74, 13, 206]],
    ['Kael', '108_Athena_Commando_M_Fishhead', [2260, 58, 10, 196], [880, 21, 4, 82]],
    ['Mistral', '691_Athena_Commando_F_TNTina', [1320, 34, 5, 98], [1570, 36, 7, 134]],
    ['Juno', '486_Athena_Commando_F_StreetRacerDrift', [840, 26, 3, 62], [2250, 52, 11, 195]],
    ['Azimut', '315_Athena_Commando_M_TeriyakiFish', [420, 13, 1, 28], [980, 25, 5, 94]],
  ];
  return players.map(([displayName, skin, solo, duo]) => {
    const [hype, matches, wins, eliminations] = mode === 'solo' ? solo : duo;
    const division = [0, 250, 500, 1000, 1500, 2500, 4000, 6000, 12000, 16000].filter(min => hype >= min).length;
    return { displayName, self: skin === null, character: skin ? 'AthenaCharacter:CID_' + skin : outfit,
      hype, division, matches, wins, eliminations };
  }).sort((a, b) => b.hype - a.hype).map((player, i) => ({ ...player, rank: i + 1 }));
}

import type { CosmeticName, Language } from '@shared/types';

const id = (template: string) => template.slice(template.indexOf(':') + 1);

/** fortnite-api.com serves icons by lowercase cosmetic id; only that id leaves the machine. */
export function cosmeticIconUrl(template: string | null): string | null {
  if (template?.toLowerCase() === 'athenacharacter:cid_saturnfn_skeleton') return './assets/saturn-skeleton.png';
  return template ? `https://fortnite-api.com/images/cosmetics/br/${id(template).toLowerCase()}/icon.png` : null;
}

export function cosmeticLabel(template: string | null): string {
  return template ? id(template).replace(/_/g, ' ') : 'Aucun';
}

/** The full-body render with a transparent background, for the home hero. */
export function cosmeticRenderUrl(template: string | null): string | null {
  return template ? `https://fortnite-api.com/images/cosmetics/br/${id(template).toLowerCase()}/featured.png` : null;
}

export const COSMETIC_TYPE_LABELS: Record<string, string> = {
  AthenaCharacter: 'Tenues', AthenaBackpack: 'Sacs à dos', AthenaPickaxe: 'Pioches', AthenaGlider: 'Planeurs', AthenaDance: 'Emotes',
  AthenaItemWrap: 'Revêtements', AthenaSkyDiveContrail: 'Traînées', AthenaLoadingScreen: 'Écrans de chargement', AthenaMusicPack: 'Musiques',
};
export const MODE_LABELS: Record<string, string> = { solo: 'Solo', duo: 'Duo', squad: 'Section', arena: 'Arène Solo' };

/** A readable name from the id alone (offline): "CID_434_Athena_Commando_F_StealthHonor" → "Stealth Honor". */
export function cosmeticDisplayName(template: string | null): string {
  if (!template) return 'Aucun';
  const name = id(template)
    .replace(/^CID_\d+_Athena_Commando_[FM](_|$)/i, '')
    .replace(/^(CID|BID|EID|Pickaxe_ID|Glider_ID|Trails_ID|Wrap|LSID|MusicPack)_\d*_?/i, '')
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();
  return name || cosmeticLabel(template);
}

/** A shop item's in-game name in the launcher's language, sent by the VPS; read from its id when the VPS has none. */
export function shopItemName(item: { templateId: string; name?: CosmeticName } | undefined, language: Language): string {
  return item?.name?.[language] ?? cosmeticDisplayName(item?.templateId ?? null);
}

import { expect, test } from 'vitest';
import { cosmeticIconUrl, cosmeticLabel } from '@/lib/cosmetics';

test('cosmetic icons come from fortnite-api.com by lowercase id', () => {
  expect(cosmeticIconUrl('AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor'))
    .toBe('https://fortnite-api.com/images/cosmetics/br/cid_434_athena_commando_f_stealthhonor/icon.png');
  expect(cosmeticIconUrl('AthenaCharacter:CID_SaturnFN_Skeleton')).toBe('./assets/saturn-skeleton.png');
  expect(cosmeticIconUrl(null)).toBeNull();
});

test('cosmetic labels are readable ids', () => {
  expect(cosmeticLabel('AthenaPickaxe:Pickaxe_ID_015_HolidayCandyCane')).toBe('Pickaxe ID 015 HolidayCandyCane');
  expect(cosmeticLabel(null)).toBe('Aucun');
});

test('display names drop the id prefixes and split words', async () => {
  const { cosmeticDisplayName } = await import('@/lib/cosmetics');
  expect(cosmeticDisplayName('AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor')).toBe('Stealth Honor');
  expect(cosmeticDisplayName('AthenaPickaxe:Pickaxe_ID_138_Gnome')).toBe('Gnome');
  expect(cosmeticDisplayName('AthenaGlider:Glider_ID_196_CycloneMale')).toBe('Cyclone Male');
  expect(cosmeticDisplayName('AthenaBackpack:BID_138_Celestial')).toBe('Celestial');
  expect(cosmeticDisplayName('AthenaGlider:DefaultGlider')).toBe('Default Glider');
  expect(cosmeticDisplayName(null)).toBe('Aucun');
});

test('shop items use their in-game name in the launcher language, else one read from the id', async () => {
  const { shopItemName } = await import('@/lib/cosmetics');
  const halloween = { templateId: 'AthenaCharacter:CID_029_Athena_Commando_F_Halloween', name: { en: 'Ghoul Trooper', fr: 'Soldat goule' } };
  expect(shopItemName(halloween, 'fr')).toBe('Soldat goule');
  expect(shopItemName(halloween, 'en')).toBe('Ghoul Trooper');
  expect(shopItemName({ templateId: 'AthenaGlider:Glider_ID_196_CycloneMale' }, 'fr')).toBe('Cyclone Male');
  expect(shopItemName(undefined, 'en')).toBe('Aucun');
});

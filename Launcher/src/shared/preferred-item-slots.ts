/** Categories understood by the 13.40 inventory sorter. `any` leaves a slot unreserved. */
export const PREFERRED_ITEM_CATEGORIES = ['any', 'assault', 'shotgun', 'smg', 'sniper', 'pistol', 'explosive', 'healing', 'utility'] as const;
export type PreferredItemCategory = typeof PREFERRED_ITEM_CATEGORIES[number];
export type PreferredItemSlotLayout = [PreferredItemCategory, PreferredItemCategory, PreferredItemCategory, PreferredItemCategory, PreferredItemCategory];
export type PreferredItemSlots = { enabled: boolean; slots: PreferredItemSlotLayout };

export const DEFAULT_PREFERRED_ITEM_SLOTS: PreferredItemSlots = {
  enabled: false,
  slots: ['assault', 'shotgun', 'smg', 'utility', 'healing'],
};

export function isPreferredItemCategory(value: unknown): value is PreferredItemCategory {
  return typeof value === 'string' && PREFERRED_ITEM_CATEGORIES.some(category => category === value);
}

/** IPC updates must contain the complete five-slot layout; repeated categories are intentional. */
export function isPreferredItemSlots(value: unknown): value is PreferredItemSlots {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  const slots = input.slots;
  return typeof input.enabled === 'boolean' && Array.isArray(slots)
    && slots.length === 5 && Array.from(slots).every(isPreferredItemCategory);
}

/** Malformed/old saved values keep sorting OFF. Always copy the nested array. */
export function normalizePreferredItemSlots(value: unknown): PreferredItemSlots {
  const input = isPreferredItemSlots(value) ? value : DEFAULT_PREFERRED_ITEM_SLOTS;
  return { enabled: input.enabled, slots: [...input.slots] };
}

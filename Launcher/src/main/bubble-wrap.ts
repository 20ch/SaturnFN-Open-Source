import { syncRuntimePack, type RuntimePack } from './runtime-paks';

/** The player-supplied pair, bundled with the launcher rather than linked to an external drive. */
export const BUBBLE_WRAP_FILES = [
  { name: 'z_BubbleBuilds_P.pak', size: 5_623_335, sha256: '25d1c5457b6dc2530af9e40ec9f73c73eec8d6a68e75c7de7384903733e4ff18' },
  { name: 'z_BubbleBuilds_P.sig', size: 263_132, sha256: '1a97ca5a4531eb575e33cfea72cfb31c43430e1ac989afb9926630fd9026104b' },
] as const;

const BUBBLE_WRAP: RuntimePack = {
  files: BUBBLE_WRAP_FILES,
  stagingPrefix: '.saturnfn-bubble-wrap-',
  invalid: name => `Fichier bubble wrap absent ou invalide : ${name}. Réinstalle le launcher.`,
  conflict: file => `Un fichier de constructions inattendu existe déjà : ${file}.`,
  unsafe: dir => `Dossier de constructions non sûr : ${dir}.`,
};

/** Applies the optional override only to SaturnFN's runtime mirror; the imported build stays untouched. */
export function syncBubbleWrapBuilds({ saved, resourceDir, enabled }: { saved: string; resourceDir: string; enabled: boolean }): void {
  syncRuntimePack(BUBBLE_WRAP, { saved, resourceDir, enabled });
}

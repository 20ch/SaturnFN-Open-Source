import type { CosmeticType } from './types';

export const BUILD_VERSION = '13.40-CL-14190742-Mac';
/** LC_UUID of the 13.40 Mac client, the one LocalServiceRedirect.mm checks. */
export const CLIENT_UUID = '7EB9B4BE-95D7-3AC4-B0B4-6715EC0145AD';
export const PAK_COUNT = 44;
export const CLIENT_EXECUTABLE = 'FortniteGame/Binaries/Mac/FortniteClient-Mac-Shipping.app/Contents/MacOS/FortniteClient-Mac-Shipping';
export const EXTRACTED_BUILD_BYTES = 97 * 2 ** 30;
export const SPACE_MARGIN_BYTES = 5 * 2 ** 30;
export const DISPLAY_NAME_PATTERN = /^[A-Za-z0-9_-]{3,16}$/;
export const DEFAULT_DISPLAY_NAME = 'player';
export const DISPLAY_NAME_RULE = 'Ton pseudo doit faire 3 à 16 caractères : lettres, chiffres, _ ou -.';
export const BACKEND_URL = 'http://127.0.0.1:3551';
/** The local account's id (Tools/Lobby/profiles.js); SaturnFN server accounts have their own 32-hex id. */
export const LOCAL_ACCOUNT_ID = '0'.repeat(31) + '1';
export const ACCOUNT_ID_PATTERN = /^[a-f0-9]{32}$/;
export const USERNAME_RULE = 'L’identifiant doit faire 3 à 16 caractères : lettres, chiffres, _ ou -.';
export const PASSWORD_RULE = 'Le mot de passe doit faire 8 à 128 caractères.';
export const COSMETIC_TYPES: CosmeticType[] = ['AthenaCharacter', 'AthenaBackpack', 'AthenaPickaxe', 'AthenaGlider',
  'AthenaDance', 'AthenaItemWrap', 'AthenaSkyDiveContrail', 'AthenaLoadingScreen', 'AthenaMusicPack'];

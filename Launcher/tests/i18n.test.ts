import { expect, test } from 'vitest';
import { ENGLISH, systemLanguage, translate } from '@shared/i18n';

test('automatic language follows French Macs and uses English for other locales', () => {
  for (const locale of ['fr', 'fr-CH', 'FR_fr']) expect(systemLanguage(locale)).toBe('fr');
  for (const locale of ['en-GB', 'de-CH', 'it', 'french', '', null, undefined]) expect(systemLanguage(locale)).toBe('en');
});

test('UI text and interpolation follow the selected language', () => {
  expect(translate('fr', 'Bon retour, {name}', { name: 'Nova' })).toBe('Bon retour, Nova');
  expect(translate('en', 'Bon retour, {name}', { name: 'Nova' })).toBe('Welcome back, Nova');
  expect(translate('en', 'Niveau {level}', { level: 100 })).toBe('Level 100');
  expect(translate('en', 'Sélectionne le dossier {folder} sur ton Mac ou un disque externe.'))
    .toBe('Select the {folder} folder on your Mac or an external drive.');
});

test('server errors and engine progress translate without knowing their values ahead of time', () => {
  expect(translate('en', 'Identifiant ou mot de passe incorrect.')).toBe('Wrong username or password.');
  expect(translate('en', 'Il manque 1 pak sur 44 dans FortniteGame/Content/Paks.'))
    .toBe('1 pak of 44 is missing from FortniteGame/Content/Paks.');
  expect(translate('en', 'Il manque 7 paks sur 44 dans FortniteGame/Content/Paks.'))
    .toBe('7 paks of 44 are missing from FortniteGame/Content/Paks.');
  expect(translate('en', 'Il faut 161 Go libres sur ce disque, il reste 1,5 Go.'))
    .toBe('This disk needs 161 GB free, 1.5 GB left.');
  expect(translate('en', 'Le moteur de parties n’a pas démarré : Ta session SaturnFN a expiré. Reconnecte-toi.'))
    .toBe('The match engine didn’t start: Your SaturnFN session has expired. Sign in again.');
  expect(translate('en', 'Partie squad demandée par le serveur SaturnFN : démarrage du host.')).toBe('The SaturnFN server asked for a squad match: starting the host.');
  expect(translate('en', 'Index AES vérifiés : 44 paquets. Cosmétiques disponibles : 3512. { AthenaCharacter: 824 }'))
    .toBe('AES indexes checked: 44 packages. Cosmetics available: 3512. { AthenaCharacter: 824 }');
});

test('paths, account names and technical messages stay verbatim', () => {
  expect(translate('en', 'Le dossier /Volumes/10 Go/Jouer existe déjà.')).toBe('The folder /Volumes/10 Go/Jouer already exists.');
  expect(translate('en', 'Connecté au serveur SaturnFN https://example.com (Jouer).'))
    .toBe('Connected to the SaturnFN server https://example.com (Jouer).');
  for (const text of ['GET /health 200', 'FORT_LOBBY_EVENT {"state":"ready"}', 'toString', 'constructor', '__proto__', '']) {
    expect(translate('en', text)).toBe(text);
  }
  expect(translate('en', 'Unknown {toString}', {})).toBe('Unknown {toString}');
});

test('nested errors translate while keeping their paths', () => {
  const message = 'Le dossier /Volumes/52 Go existe déjà mais n’est pas un build complet : Il manque 3 paks sur 44 dans FortniteGame/Content/Paks. Supprime-le ou choisis un autre dossier.';
  expect(translate('en', message)).toBe('The folder /Volumes/52 Go already exists but isn’t a complete build: 3 paks of 44 are missing from FortniteGame/Content/Paks. Delete it or choose another folder.');
  expect(translate('fr', message)).toBe(message);
});

test('every English translation is nonempty and retains the French placeholders', () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [french, english] of Object.entries(ENGLISH)) {
    expect(english.trim(), french).not.toBe('');
    expect(placeholders(english), french).toEqual(placeholders(french));
  }
});

test('the server’s refusals of an outdated launcher or outdated files read in English', async () => {
  const { createRequire } = await import('node:module');
  const server = createRequire(import.meta.url)('../../Server/Multiplayer/client-version.js');
  expect(translate('en', server.LAUNCHER_MESSAGE('1.3.0-arena.47')))
    .toBe('A SaturnFN update is required (1.3.0-arena.47). Click “Restart and install” in the launcher, or download it again from saturnfn.invalid.');
  expect(translate('en', server.ENGINE_MESSAGE)).toBe('Your SaturnFN game files are out of date. Restart the launcher to install the update, then try again.');
  expect(translate('fr', server.ENGINE_MESSAGE)).toBe(server.ENGINE_MESSAGE);
});

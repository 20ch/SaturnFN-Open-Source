import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { COSMETIC_TYPES, DISPLAY_NAME_RULE } from '@shared/constants';
import { readAccountSummary, readNews, stopBackend, writeDisplayName } from '../src/main/account';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'saturn-account-')); dirs.push(dir); return dir; };
const CID = 'AthenaCharacter:CID_434_Athena_Commando_F_StealthHonor';

function filledSaved() {
  const saved = temp();
  writeFileSync(join(saved, 'profiles.json'), JSON.stringify({
    athena: { items: {
      [CID]: { templateId: CID }, 'AthenaCharacter:CID_A': { templateId: 'AthenaCharacter:CID_A' },
      'AthenaCharacter:CID_B': { templateId: 'AthenaCharacter:CID_B' }, 'AthenaPickaxe:Pick_A': { templateId: 'AthenaPickaxe:Pick_A' },
      sandbox_loadout: { templateId: 'CosmeticLocker:cosmeticlocker_athena' },
    }, stats: { attributes: { level: 100, xp: 9258, favorite_character: CID, favorite_pickaxe: '', favorite_glider: 'AthenaGlider:DefaultGlider' } } },
    common_core: { items: { wallet: { templateId: 'Currency:MtxPurchased', quantity: 13500 } }, stats: { attributes: {} } },
  }));
  writeFileSync(join(saved, 'cosmetics.json'), JSON.stringify(Array.from({ length: 10 }, (_, i) => `AthenaCharacter:CID_${i}`)));
  writeFileSync(join(saved, 'stats.json'), JSON.stringify({ schema: 1, matches: [100, 200, 300].map((xp, i) => ({
    id: `m${i}`, mode: 'solo', startedAt: '2026-10-16T18:00:00.000Z', endedAt: '2026-10-16T18:10:00.000Z',
    durationSeconds: 600, xpGained: xp, result: 'completed' })) }));
  writeFileSync(join(saved, 'account.json'), JSON.stringify({ displayName: 'Nova' }));
  return saved;
}

test('the summary reads the profile, the catalog and the match stats', () => {
  const summary = readAccountSummary(filledSaved());
  expect(summary).toMatchObject({ displayName: 'Nova', level: 100, xp: 9258, vbucks: 13500, matchesPlayed: 3,
    playtimeSeconds: 1800, recentXp: [100, 200, 300] });
  expect(summary.equipped).toEqual({ character: CID, pickaxe: null, glider: 'AthenaGlider:DefaultGlider', backpack: null });
  expect(summary.cosmetics.find(entry => entry.type === 'AthenaCharacter')).toEqual({ type: 'AthenaCharacter', owned: 3, available: 10 });
  expect(summary.cosmetics.find(entry => entry.type === 'AthenaPickaxe')).toEqual({ type: 'AthenaPickaxe', owned: 1, available: 0 });
  expect(summary.lastMatch?.id).toBe('m2');
});

const defaults = { displayName: 'player', level: null, xp: null, vbucks: null, matchesPlayed: 0, playtimeSeconds: 0, lastMatch: null, recentXp: [] };
test('an empty folder gives the defaults', () => {
  const summary = readAccountSummary(temp());
  expect(summary).toMatchObject(defaults);
  expect(summary.cosmetics.map(entry => entry.type)).toEqual(COSMETIC_TYPES);
  expect(summary.cosmetics.every(entry => entry.owned === 0)).toBe(true);
});

test('truncated files give the defaults without throwing', () => {
  const saved = temp();
  writeFileSync(join(saved, 'profiles.json'), '{"athena":');
  writeFileSync(join(saved, 'stats.json'), '{');
  writeFileSync(join(saved, 'cosmetics.json'), '[');
  expect(readAccountSummary(saved)).toMatchObject(defaults);
});

test('the display name is trimmed, validated and saved', () => {
  const saved = temp();
  expect(writeDisplayName(saved, ' Nova ')).toEqual({ ok: true });
  expect(JSON.parse(readFileSync(join(saved, 'account.json'), 'utf8'))).toEqual({ displayName: 'Nova' });
  for (const name of ['Jean Luc', 'ab', 'éloïse', 'x'.repeat(17)]) expect(writeDisplayName(saved, name)).toEqual({ ok: false, reason: DISPLAY_NAME_RULE });
  expect(DISPLAY_NAME_RULE).toBe('Ton pseudo doit faire 3 à 16 caractères : lettres, chiffres, _ ou -.');
});

test('stopping the backend signals its supervisor', () => {
  const saved = temp(), calls: Array<[number, string]> = [];
  const backendOf = () => `/usr/local/bin/node ${join(join(saved, '../..'), 'Tools/Lobby/backend.js')}`;
  expect(stopBackend(saved, (pid, signal) => { calls.push([pid, signal]); }, backendOf)).toBe(false);
  writeFileSync(join(saved, 'backend-pid.json'), JSON.stringify({ pid: 4242 }));
  expect(stopBackend(saved, (pid, signal) => { calls.push([pid, signal]); }, backendOf)).toBe(true);
  expect(calls).toEqual([[4242, 'SIGTERM']]);
});

test('news come from the lobby content with local images', () => {
  const engine = temp();
  mkdirSync(join(engine, 'Tools/Lobby/Season13/images'), { recursive: true });
  writeFileSync(join(engine, 'Tools/Lobby/Season13/images/welcome.png'), 'png');
  writeFileSync(join(engine, 'Tools/Lobby/season.js'), `exports.contentPages = () => ({ battleroyalenewsv2: { news: { motds: [
    { id: 'n1', title: 'Bienvenue !', body: 'Profite.', image: 'https://fortnite-public-service-prod11.ol.epicgames.com/images/welcome.png', hidden: false },
    { id: 'n2', title: 'Cachée', body: '', image: '', hidden: true },
    { id: 'n3', title: 'Sans image', body: 'Texte', image: 'https://example.com/images/absent.png', hidden: false } ] } } });`);
  expect(readNews(engine)).toEqual([
    { id: 'n1', title: 'Bienvenue !', body: 'Profite.', image: 'saturn-engine://images/welcome.png' },
    { id: 'n3', title: 'Sans image', body: 'Texte', image: null },
  ]);
  const broken = temp();
  mkdirSync(join(broken, 'Tools/Lobby'), { recursive: true });
  writeFileSync(join(broken, 'Tools/Lobby/season.js'), 'throw new Error("boom")');
  expect(readNews(broken)).toEqual([]);
});

test('news are read in the requested language', () => {
  const engine = temp();
  mkdirSync(join(engine, 'Tools/Lobby'), { recursive: true });
  writeFileSync(join(engine, 'Tools/Lobby/season.js'), `exports.contentPages = language => ({ battleroyalenewsv2: { news: { motds: [
    { id: 'season', title: language === 'en' ? 'Splash Down' : 'Le grand plongeon',
      body: language === 'en' ? 'Welcome back.' : 'Bon retour.', image: '', hidden: false } ] } } });`);
  expect(readNews(engine, 'en')).toEqual([{ id: 'season', title: 'Splash Down', body: 'Welcome back.', image: null }]);
  expect(readNews(engine, 'fr')).toEqual([{ id: 'season', title: 'Le grand plongeon', body: 'Bon retour.', image: null }]);
});

test('stopping the backend leaves alone a process that reused its pid', () => {
  const engine = temp(), saved = join(engine, 'Saved/Lobby'), calls: number[] = [];
  mkdirSync(saved, { recursive: true });
  writeFileSync(join(saved, 'backend-pid.json'), JSON.stringify({ pid: 4242 }));
  const kill = (pid: number) => { calls.push(pid); };
  expect(stopBackend(saved, kill, () => '/Applications/Safari.app/Contents/MacOS/Safari')).toBe(false);
  expect(calls).toEqual([]);
  expect(stopBackend(saved, kill, () => `/Applications/SaturnFN.app/Contents/MacOS/SaturnFN ${join(engine, 'Tools/Lobby/backend.js')}`)).toBe(true);
  expect(calls).toEqual([4242]);
});

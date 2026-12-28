import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { ACCOUNT_ID_PATTERN, COSMETIC_TYPES, DEFAULT_DISPLAY_NAME, DISPLAY_NAME_PATTERN, DISPLAY_NAME_RULE, LOCAL_ACCOUNT_ID } from '@shared/constants';
import type { AccountSummary, Language, MatchRecord, NewsItem, Result } from '@shared/types';
import { processCommand } from './processes';

function readJSON(file: string): any {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}
const numberOrNull = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const templateOrNull = (value: unknown) => typeof value === 'string' && value ? value : null;
const prefix = (template: string) => template.split(':')[0];

export function readDisplayName(saved: string): string {
  const name = readJSON(join(saved, 'account.json'))?.displayName;
  return typeof name === 'string' && DISPLAY_NAME_PATTERN.test(name) ? name : DEFAULT_DISPLAY_NAME;
}

/** account.json: the identity the repo's offline lobby uses (Tools/Lobby/profiles.js readIdentity). accountId and server only for a SaturnFN
 *  server account, written by launchers before the lobby moved to the server. */
export type AccountFile = { displayName: string; accountId?: string; server?: string };
export function readAccountFile(saved: string): AccountFile {
  const value = readJSON(join(saved, 'account.json'));
  const accountId = typeof value?.accountId === 'string' && ACCOUNT_ID_PATTERN.test(value.accountId) ? value.accountId : undefined;
  return { displayName: readDisplayName(saved), ...(accountId ? { accountId } : {}), ...(accountId && typeof value.server === 'string' ? { server: value.server } : {}) };
}
export function writeAccountFile(saved: string, account: AccountFile): void {
  mkdirSync(saved, { recursive: true });
  const file = join(saved, 'account.json');
  writeFileSync(file + '.tmp', JSON.stringify(account));
  renameSync(file + '.tmp', file);
}
/** Where the lobby keeps this account's locker and stats: its own folder for a server account. */
export function accountFolder(saved: string): string {
  const { accountId } = readAccountFile(saved);
  return accountId && accountId !== LOCAL_ACCOUNT_ID ? join(saved, 'accounts', accountId) : saved;
}

/** Everything the account page shows for the repo's offline lobby, read from the engine's files; never throws. */
export function readAccountSummary(saved: string): AccountSummary {
  const folder = accountFolder(saved);
  const profiles = readJSON(join(folder, 'profiles.json'));
  const athena = profiles?.athena, attributes = athena?.stats?.attributes ?? {};
  const owned: string[] = Object.values<any>(athena?.items ?? {}).map(item => item?.templateId).filter((id): id is string => typeof id === 'string');
  const catalog: unknown = readJSON(join(saved, 'cosmetics.json'));
  const available = Array.isArray(catalog) ? catalog.filter((id): id is string => typeof id === 'string') : [];
  const wallet = Object.values<any>(profiles?.common_core?.items ?? {})
    .find(item => typeof item?.templateId === 'string' && item.templateId.toLowerCase().startsWith('currency:mtx'));
  const stats = readJSON(join(folder, 'stats.json'));
  const matches: MatchRecord[] = Array.isArray(stats?.matches) ? stats.matches : [];
  return {
    displayName: readDisplayName(saved),
    level: numberOrNull(attributes.level),
    xp: numberOrNull(attributes.xp),
    vbucks: numberOrNull(wallet?.quantity),
    equipped: {
      character: templateOrNull(attributes.favorite_character),
      pickaxe: templateOrNull(attributes.favorite_pickaxe),
      glider: templateOrNull(attributes.favorite_glider),
      backpack: templateOrNull(attributes.favorite_backpack),
    },
    cosmetics: COSMETIC_TYPES.map(type => ({ type, owned: owned.filter(id => prefix(id) === type).length,
      available: available.filter(id => prefix(id) === type).length })),
    matchesPlayed: matches.length,
    playtimeSeconds: matches.reduce((sum, match) => sum + (numberOrNull(match.durationSeconds) ?? 0), 0),
    lastMatch: matches.at(-1) ?? null,
    recentXp: matches.slice(-20).map(match => numberOrNull(match.xpGained) ?? 0),
    // Known to the controller only: it depends on the session and the server's answer.
  };
}

/** The account page of a SaturnFN account while the server does not answer: its name, no figures. */
export function emptySummary(displayName: string): AccountSummary {
  return { displayName, level: null, xp: null, vbucks: null, equipped: { character: null, pickaxe: null, glider: null, backpack: null },
    cosmetics: COSMETIC_TYPES.map(type => ({ type, owned: 0, available: 0 })), matchesPlayed: 0, playtimeSeconds: 0, lastMatch: null, recentXp: [] };
}

export function writeDisplayName(saved: string, name: string): Result {
  const displayName = name.trim();
  if (!DISPLAY_NAME_PATTERN.test(displayName)) return { ok: false, reason: DISPLAY_NAME_RULE };
  writeAccountFile(saved, { displayName });
  return { ok: true };
}

/** Stops this engine's lobby supervisor: the offline lobby after a pseudo change, or the one an earlier engine left running. */
export function stopBackend(saved: string, kill: (pid: number, signal: string) => void = (pid, signal) => process.kill(pid, signal),
  commandOf: (pid: number) => string | null = processCommand): boolean {
  const pid = readJSON(join(saved, 'backend-pid.json'))?.pid;
  if (!Number.isInteger(pid) || pid <= 0) return false;
  // The same check as launch.js's supervisorAlive: the pid may now belong to any other program.
  const backend = join(resolve(saved, '../..'), 'Tools/Lobby/backend.js');
  if (!commandOf(pid)?.endsWith(` ${backend}`)) return false;
  try { kill(pid, 'SIGTERM'); return true; } catch { return false; }
}

export function readNews(engineRoot: string, language: Language = 'fr'): NewsItem[] {
  try {
    const file = join(engineRoot, 'Tools/Lobby/season.js');
    const load = createRequire(file);
    delete load.cache[load.resolve(file)];
    const motds: any[] = load(file).contentPages(language)?.battleroyalenewsv2?.news?.motds ?? [];
    const images = join(engineRoot, 'Tools/Lobby/Season13/images');
    return motds.filter(motd => motd && !motd.hidden).map(motd => {
      const name = typeof motd.image === 'string' && motd.image ? basename(new URL(motd.image).pathname) : '';
      return { id: String(motd.id ?? motd.title), title: String(motd.title ?? ''), body: String(motd.body ?? ''),
        image: name && existsSync(join(images, name)) ? `saturn-engine://images/${name}` : null };
    });
  } catch { return []; }
}

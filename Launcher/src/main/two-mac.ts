import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { Result } from '@shared/types';

// Developer tooling only; not exposed through the player launcher's IPC API.
export type TwoMacRole = 'off' | 'host' | 'guest';
export type TwoMacTest = { role: TwoMacRole; host: string; addresses: string[] };

// Saved/Lobby/multiplayer-test.json: the role Tools/Match/host.js readTestMode gives this Mac at the next Jouer.
const FILE = 'multiplayer-test.json';
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
export const HOST_RULE = 'Écris l’adresse du Mac hôte, par exemple 192.168.1.20 (sans « :7777 »).';

/** The rule the lobby applies: an IPv4 address or a host name (digits and dots alone must be an IPv4), never this Mac itself. */
export function validTestHost(host: string): boolean {
  return (IPV4.test(host) || (HOSTNAME.test(host) && !/^[\d.]+$/.test(host))) && !/^127\./.test(host) && host.toLowerCase() !== 'localhost';
}

/** This Mac's IPv4 addresses another Mac can reach (Wi-Fi, Ethernet, WireGuard), loopback aside. */
export function localAddresses(interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] {
  return Object.values(interfaces).flatMap(list => list ?? []).filter(entry => entry.family === 'IPv4' && !entry.internal).map(entry => entry.address);
}

export function readTwoMacTest(saved: string, addresses: string[] = localAddresses()): TwoMacTest {
  let value: any;
  try { value = JSON.parse(readFileSync(join(saved, FILE), 'utf8')); } catch { /* absent: solo */ }
  const host = typeof value?.host === 'string' ? value.host.trim() : '';
  const role: TwoMacRole = value?.role === 'host' ? 'host' : value?.role === 'guest' && validTestHost(host) ? 'guest' : 'off';
  return { role, host, addresses };
}

export function writeTwoMacTest(saved: string, role: TwoMacRole, host = ''): Result {
  const file = join(saved, FILE), address = host.trim();
  if (role === 'off') { rmSync(file, { force: true }); return { ok: true }; }
  if (role === 'guest' && !validTestHost(address)) return { ok: false, reason: HOST_RULE };
  mkdirSync(saved, { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(role === 'host' ? { role, guests: 1 } : { role, host: address }));
  renameSync(`${file}.tmp`, file);
  return { ok: true };
}

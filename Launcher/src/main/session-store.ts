import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ACCOUNT_ID_PATTERN, DISPLAY_NAME_PATTERN } from '@shared/constants';
import type { OnlineAccount } from '@shared/types';

/** Electron's safeStorage: on macOS its key lives in the user's keychain. */
export type SecretBox = { isEncryptionAvailable(): boolean; encryptString(text: string): Buffer; decryptString(data: Buffer): string };
export type StoredSession = { server: string; token: string; expiresAt?: string; account: OnlineAccount };

const validAccount = (account: any): account is OnlineAccount => typeof account?.accountId === 'string' && ACCOUNT_ID_PATTERN.test(account.accountId) &&
  typeof account.username === 'string' && DISPLAY_NAME_PATTERN.test(account.username) &&
  typeof account.displayName === 'string' && DISPLAY_NAME_PATTERN.test(account.displayName);

/** The launcher's SaturnFN session, encrypted on disk; never written in clear, never logged. */
export class SessionStore {
  constructor(private readonly file: string, private readonly box: SecretBox) {}

  /** The saved session for this server, or null (none, another server, unreadable or tampered). `previous` are the
   *  addresses the same server had before (legacy.saturnfn.invalid before saturnfn.invalid): a session saved there moves to `server`. */
  load(server: string, previous: readonly string[] = []): StoredSession | null {
    let session: StoredSession, moved: boolean;
    try {
      if (!this.box.isEncryptionAvailable()) return null;
      const value = JSON.parse(this.box.decryptString(readFileSync(this.file)));
      moved = value?.server !== server && previous.includes(value?.server);
      if ((value?.server !== server && !moved) || typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token) || !validAccount(value.account)) return null;
      const { accountId, username, displayName } = value.account;
      session = { server, token: value.token, ...(typeof value.expiresAt === 'string' && Number.isFinite(Date.parse(value.expiresAt)) ? { expiresAt: value.expiresAt } : {}), account: { accountId, username, displayName } };
    } catch { return null; }
    // Written under the new address once, so the player stays signed in even after the old one leaves the config.
    if (moved) try { this.save(session); } catch { /* still usable for this run; the next sign-in saves it */ }
    return session;
  }

  save(session: StoredSession): void {
    if (!this.box.isEncryptionAvailable()) throw new Error('Le trousseau macOS est indisponible : SaturnFN ne peut pas garder ta session.');
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(temporary, this.box.encryptString(JSON.stringify(session)), { mode: 0o600, flag: 'wx' });
    try { renameSync(temporary, this.file); } finally { rmSync(temporary, { force: true }); }
  }

  clear(): void { rmSync(this.file, { force: true }); }
}

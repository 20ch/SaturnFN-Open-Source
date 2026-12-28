'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { normalizeProfile, progressedXp, ProfileError } = require('./profile');
const { isTemplate } = require('./cosmetics');

const NAME_PATTERN = /^[A-Za-z0-9_-]{3,16}$/;
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const SCHEMA_VERSION = 20;
// A Discord user id (snowflake): the bot asks codes for members only.
const DISCORD_ID = /^\d{15,21}$/;
// Reports a participant may log per LateGame match: its game sends one per change, every 2 s at most.
const LATEGAME_LOG_PER_REPORTER = 400;
// A game token: the game's own login (exchange code, then refresh) or an older launcher's lobby token; 12 hours, game routes only.
const GAME_TOKEN_TTL_MS = 12 * 3600 * 1000;
// The played matches the account page shows; older ones are dropped.
const MATCH_HISTORY = 200;
// Compiled statements kept by AccountStore.statement.
const STATEMENT_CACHE = 512;
// Host reports kept for `saturnfn-admin rewards`.
const REWARD_DAYS = 90;
// Anti-cheat reports kept for `saturnfn-admin cheats`, and sent Discord events kept in the outbox.
const CHEAT_REPORT_DAYS = 90, MODERATION_DAYS = 30;
const utcDay = time => new Date(time).toISOString().slice(0, 10);

/** `extra` goes into the JSON error next to { error, message } (the current revision of a conflict). */
class AccountError extends Error {
  constructor(code, message, status, extra = {}) { super(message); this.code = code; this.status = status; this.extra = extra; }
}
const ERRORS = {
  invalid_username: ['L’identifiant doit faire 3 à 16 caractères : lettres, chiffres, _ ou -.', 400],
  invalid_password: ['Le mot de passe doit faire 8 à 128 caractères.', 400],
  invalid_display_name: ['Le pseudo doit faire 3 à 16 caractères : lettres, chiffres, _ ou -.', 400],
  invalid_invite: ['Code d’invitation invalide ou déjà utilisé.', 403],
  invalid_discord_id: ['Identifiant Discord invalide.', 400],
  invite_quota: ['Trop de codes d’invitation demandés sur Discord cette heure-ci : réessaie plus tard.', 429],
  username_taken: ['Cet identifiant est déjà pris.', 409],
  no_renames: ['Aucun changement de pseudo disponible. Pack de 3 à 5 € sur https://saturnfn.invalid/shop/', 409],
  display_name_taken: ['Ce pseudo est déjà pris.', 409],
  unknown_account: ['Compte introuvable.', 404],
  revision_conflict: ['Ton casier a changé ailleurs entre-temps : recharge-le puis réessaie.', 409],
  invalid_item: ['Objet invalide : écris-le comme AthenaCharacter:CID_….', 400],
  invalid_vbucks_amount: ['Le montant de V-Bucks doit être un entier positif sûr.', 400],
  cannot_friend_self: ['Tu ne peux pas t’ajouter toi-même en ami.', 400],
  friend_request_already_sent: ['Demande d’ami déjà envoyée.', 409],
  duplicate_friendship: ['Vous êtes déjà amis.', 409],
  friendship_not_found: ['Cette amitié n’existe pas.', 404],
  unknown_match: ['Partie LateGame introuvable : donne son identifiant (au moins 6 caractères).', 404],
  ambiguous_match: ['Plusieurs parties LateGame commencent ainsi : donne plus de caractères de l’identifiant.', 409],
  invalid_adjustment: ['Correction invalide : un format solo ou duo et un nombre de points entier, non nul, d’au plus 100000.', 400],
};
const fail = (code, extra) => { throw new AccountError(code, ...ERRORS[code], extra); };

const nameKey = name => name.toLowerCase();
const now = () => new Date().toISOString();
const tokenHash = token => crypto.createHash('sha256').update(token).digest('hex');
/** [sha1, sha256] in hex of a cloud file's stored bytes, as the game compares them with its local copy. */
const fileHashes = data => ['sha1', 'sha256'].map(algorithm => crypto.createHash(algorithm).update(data).digest('hex'));
const publicAccount = row => ({ accountId: row.account_id, username: row.username, displayName: row.display_name });
const lateGameMatchRow = row => ({ matchId: row.match_id, format: row.format, hostId: row.host_id, planHash: row.plan_hash, seed: row.seed,
  roster: JSON.parse(row.roster), rosterKey: row.roster_key, startedAt: row.started_at, status: row.status, reason: row.reason,
  results: row.results ? JSON.parse(row.results) : null, settledAt: row.settled_at, flags: JSON.parse(row.flags ?? '[]'),
  evidence: row.evidence ? JSON.parse(row.evidence) : null, revertedAt: row.reverted_at ?? null });
const banRecord = row => ({ banId: row.ban_id, accountId: row.account_id, reason: row.reason, source: row.source, matchId: row.match_id,
  reporterId: row.reporter_id, details: JSON.parse(row.details), createdAt: row.created_at, expiresAt: row.expires_at, liftedAt: row.lifted_at });

function validateUsername(username) { if (typeof username !== 'string' || !NAME_PATTERN.test(username)) fail('invalid_username'); }
function validateDisplayName(name) { if (typeof name !== 'string' || !NAME_PATTERN.test(name)) fail('invalid_display_name'); }
function validatePassword(password) {
  // Counted in code points, so an emoji is one character as the player sees it.
  const length = typeof password === 'string' ? [...password].length : 0;
  if (length < 8 || length > 128) fail('invalid_password');
}
function normalizeInvite(invite) {
  return typeof invite === 'string' ? invite.trim().toUpperCase().replace(/[\s_]+/g, '-') : '';
}

// Accounts, sessions and invites in one SQLite file. The service and the admin command
// open it at the same time; every write is one transaction, so neither can erase the other's change.
class AccountStore {
  constructor(file, { clock = Date.now } = {}) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.clock = clock;
    this.invalidArenaMatches = new Map();
    this.statements = new Map();
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    try { fs.chmodSync(file, 0o600); } catch {}
    this.migrate();
  }
  migrate() {
    const version = this.statement('PRAGMA user_version').get().user_version;
    if (version > SCHEMA_VERSION) throw new Error(`Base SaturnFN de version ${version} : mets le service à jour.`);
    if (version === SCHEMA_VERSION) return;
    // Version 16 copies tables that others reference: with foreign keys on, dropping the old copy would delete their rows.
    // SQLite only changes this setting outside a transaction.
    const rebuilds = version < 16;
    if (rebuilds) this.db.exec('PRAGMA foreign_keys = OFF');
    try { this.migrateSteps(version); }
    finally { if (rebuilds) this.db.exec('PRAGMA foreign_keys = ON'); }
  }
  migrateSteps(version) {
    this.transaction(() => {
      if (version < 1) this.db.exec(`
      CREATE TABLE accounts (
        account_id TEXT PRIMARY KEY CHECK (length(account_id) = 32),
        username TEXT NOT NULL,
        username_key TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        display_key TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
        device TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at TEXT
      );
      CREATE INDEX sessions_by_account ON sessions(account_id);
      CREATE TABLE invites (
        code TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        used_by TEXT REFERENCES accounts(account_id) ON DELETE SET NULL,
        used_at TEXT
      );
    `);
      // Version 2: the locker and progression of each account (architecture §5.2), one document per account.
      if (version < 2) this.db.exec(`
      CREATE TABLE profiles (
        account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
        document TEXT NOT NULL CHECK (json_valid(document)),
        revision INTEGER NOT NULL CHECK (revision > 0),
        imported_at TEXT,
        updated_at TEXT NOT NULL
      );
    `);
      // Version 3: what each account owns, decided by the admin (saturnfn-admin locker/give/take): the whole build
      // (full_locker) or the base items plus the granted ones. The lobby grants nothing else.
      if (version < 3) this.db.exec(`
      ALTER TABLE accounts ADD COLUMN full_locker INTEGER NOT NULL DEFAULT 0 CHECK (full_locker IN (0, 1));
      CREATE TABLE granted_items (
        account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
        template TEXT NOT NULL,
        granted_at TEXT NOT NULL,
        PRIMARY KEY (account_id, template)
      );
    `);
      // Version 4: friendships (architecture §6) and token scopes, so the lobby's game token reaches only the social routes.
      if (version < 4) this.db.exec(`
      ALTER TABLE sessions ADD COLUMN scope TEXT NOT NULL DEFAULT 'launcher' CHECK (scope IN ('launcher', 'game'));
      CREATE TABLE friendships (
        requester TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
        addressee TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('pending', 'accepted')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (requester, addressee),
        CHECK (requester <> addressee)
      );
      CREATE INDEX friendships_by_addressee ON friendships(addressee);
    `);
      // Version 5: the lobby runs on the server (17/10/2026). Each account's whole game profile (Tools/Lobby/profiles.js data),
      // the game's own files (cloudstorage/user), small game settings, and the matches the launcher's account page shows.
      if (version < 5) this.db.exec(`
      CREATE TABLE game_profiles (
        account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
        data TEXT NOT NULL CHECK (json_valid(data)),
        updated_at TEXT NOT NULL
      );
      CREATE TABLE cloud_files (
        account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        data BLOB NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (account_id, name)
      );
      CREATE TABLE account_settings (
        account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        value TEXT NOT NULL CHECK (json_valid(value)),
        PRIMARY KEY (account_id, name)
      );
      CREATE TABLE matches (
        match_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
        mode TEXT NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        duration_seconds INTEGER NOT NULL DEFAULT 0,
        xp_gained INTEGER NOT NULL DEFAULT 0,
        result TEXT CHECK (result IN ('completed', 'failed', 'cancelled'))
      );
      CREATE INDEX matches_by_account ON matches(account_id, started_at);
    `);
      // Version 6: full-locker gifts survive server restarts and are acknowledged with the game profile that contains them.
      if (version < 6) this.db.exec(`
      ALTER TABLE accounts ADD COLUMN locker_revision INTEGER NOT NULL DEFAULT 0 CHECK (locker_revision >= 0);
      CREATE TABLE pending_locker_gifts (
        gift_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
        excluded_items TEXT NOT NULL CHECK (json_valid(excluded_items)),
        created_at TEXT NOT NULL
      );
      CREATE INDEX pending_locker_gifts_by_account ON pending_locker_gifts(account_id);
    `);
      // Version 7: admin credits are queued separately, so a running service never loses them through its profile cache.
      if (version < 7) this.db.exec(`
      CREATE TABLE pending_vbucks_grants (
        grant_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
        amount INTEGER NOT NULL CHECK (amount > 0 AND amount <= 9007199254740991),
        created_at TEXT NOT NULL
      );
      CREATE INDEX pending_vbucks_grants_by_account ON pending_vbucks_grants(account_id);
    `);
      // Version 8: the game ignores a listed cloud file without its hash ("Invalid file entry hash="), starts from default settings
      // and uploads them over the saved ones, so each file keeps its SHA-1 and SHA-256.
      if (version < 8) {
        this.db.exec(`ALTER TABLE cloud_files ADD COLUMN sha1 TEXT NOT NULL DEFAULT '';
          ALTER TABLE cloud_files ADD COLUMN sha256 TEXT NOT NULL DEFAULT '';`);
        const update = this.statement('UPDATE cloud_files SET sha1 = ?, sha256 = ? WHERE account_id = ? AND name = ?');
        for (const row of this.statement('SELECT account_id, name, data FROM cloud_files').all())
          update.run(...fileHashes(row.data), row.account_id, row.name);
      }
      if (version < 9) this.db.exec(`
        CREATE TABLE arena_standings (
          account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
          hype INTEGER NOT NULL DEFAULT 0 CHECK (hype BETWEEN 0 AND 2147483647),
          matches INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0,
          eliminations INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
        );
        CREATE TABLE arena_matches (
          match_id TEXT PRIMARY KEY CHECK (length(match_id) = 32),
          roster TEXT NOT NULL CHECK (json_valid(roster)), started_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'aborted', 'settled')),
          result_hash TEXT, results TEXT CHECK (results IS NULL OR json_valid(results)), settled_at TEXT
        );
      `);
      // Version 10: what each player host reported for its own match and what the VPS paid for it (fair-play.js),
      // and the accounts the admin no longer lets host other players.
      if (version < 10) this.db.exec(`
        ALTER TABLE accounts ADD COLUMN hosting_blocked INTEGER NOT NULL DEFAULT 0 CHECK (hosting_blocked IN (0, 1));
        CREATE TABLE match_rewards (
          match_id TEXT NOT NULL CHECK (length(match_id) = 32),
          account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          day TEXT NOT NULL,
          reported_kills INTEGER NOT NULL CHECK (reported_kills >= 0),
          reported_victory INTEGER NOT NULL CHECK (reported_victory IN (0, 1)),
          paid_kills INTEGER NOT NULL CHECK (paid_kills >= 0),
          paid_victory INTEGER NOT NULL CHECK (paid_victory IN (0, 1)),
          vbucks INTEGER NOT NULL CHECK (vbucks >= 0),
          flags TEXT NOT NULL CHECK (json_valid(flags)),
          updated_at TEXT NOT NULL,
          PRIMARY KEY (match_id, account_id)
        );
        CREATE INDEX match_rewards_by_day ON match_rewards(day, account_id);
      `);
      // Version 11: bans (anti-cheat.js, saturnfn-admin ban), what match hosts' anti-cheat reported, and the moderation events
      // waiting for the admin's Discord webhook. Times are milliseconds; a ban without expires_at is permanent.
      if (version < 11) this.db.exec(`
        CREATE TABLE bans (
          ban_id TEXT PRIMARY KEY,
          account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          reason TEXT NOT NULL,
          source TEXT NOT NULL CHECK (source IN ('anticheat', 'admin')),
          match_id TEXT,
          reporter_id TEXT,
          details TEXT NOT NULL CHECK (json_valid(details)),
          created_at INTEGER NOT NULL,
          expires_at INTEGER CHECK (expires_at IS NULL OR expires_at > created_at),
          lifted_at INTEGER,
          lifted_reason TEXT
        );
        CREATE INDEX bans_by_account ON bans(account_id, lifted_at);
        CREATE INDEX bans_by_reporter ON bans(reporter_id, created_at);
        CREATE TABLE cheat_reports (
          report_id INTEGER PRIMARY KEY AUTOINCREMENT,
          match_id TEXT NOT NULL,
          reporter_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          accused_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          check_name TEXT NOT NULL,
          verdict TEXT NOT NULL CHECK (verdict IN ('cheat', 'suspect')),
          action TEXT NOT NULL CHECK (action IN ('ban', 'review', 'ignore')),
          details TEXT NOT NULL CHECK (json_valid(details)),
          created_at INTEGER NOT NULL
        );
        CREATE INDEX cheat_reports_by_time ON cheat_reports(created_at);
        CREATE TABLE moderation_outbox (
          event_id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL CHECK (kind IN ('anticheat', 'ban', 'unban')),
          payload TEXT NOT NULL CHECK (json_valid(payload)),
          created_at INTEGER NOT NULL,
          sent_at INTEGER
        );
      `);
      // Version 12: LateGame Arena. Its own ranking per format, separate from the Arena's, and the reports its results are checked against.
      if (version < 12) this.db.exec(`
        CREATE TABLE IF NOT EXISTS lategame_standings (
          account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          format TEXT NOT NULL CHECK (format IN ('solo', 'trio')),
          hype INTEGER NOT NULL DEFAULT 0 CHECK (hype BETWEEN 0 AND 2147483647),
          matches INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0,
          eliminations INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
          PRIMARY KEY (account_id, format)
        );
        CREATE TABLE IF NOT EXISTS lategame_matches (
          match_id TEXT PRIMARY KEY CHECK (length(match_id) = 32),
          format TEXT NOT NULL CHECK (format IN ('solo', 'trio')),
          host_id TEXT NOT NULL, plan_hash TEXT NOT NULL CHECK (length(plan_hash) = 64), seed TEXT NOT NULL,
          roster TEXT NOT NULL CHECK (json_valid(roster)), roster_key TEXT NOT NULL, started_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'aborted', 'void', 'disputed', 'settled')),
          reason TEXT, results TEXT CHECK (results IS NULL OR json_valid(results)), settled_at TEXT
        );
        CREATE INDEX IF NOT EXISTS lategame_matches_roster ON lategame_matches (roster_key, started_at);
        CREATE TABLE IF NOT EXISTS lategame_reports (
          match_id TEXT NOT NULL REFERENCES lategame_matches(match_id) ON DELETE CASCADE,
          reporter_id TEXT NOT NULL, report TEXT NOT NULL CHECK (json_valid(report)), received_at INTEGER NOT NULL,
          PRIMARY KEY (match_id, reporter_id)
        );
      `);
      // Version 13: LateGame results checked against every report and departure, LateGame moderation events, admin corrections.
      // SQLite cannot change a CHECK constraint in place: the small outbox is copied into a new table.
      if (version < 13) {
        this.db.exec(`
          CREATE TABLE moderation_outbox_v13 (
            event_id INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL CHECK (kind IN ('anticheat', 'ban', 'unban', 'lategame')),
            payload TEXT NOT NULL CHECK (json_valid(payload)),
            created_at INTEGER NOT NULL,
            sent_at INTEGER
          );
          INSERT INTO moderation_outbox_v13 (event_id, kind, payload, created_at, sent_at) SELECT event_id, kind, payload, created_at, sent_at FROM moderation_outbox;
          DROP TABLE moderation_outbox;
          ALTER TABLE moderation_outbox_v13 RENAME TO moderation_outbox;
        `);
        const columns = new Set(this.statement('PRAGMA table_info(lategame_matches)').all().map(column => column.name));
        if (!columns.has('flags')) this.db.exec(`ALTER TABLE lategame_matches ADD COLUMN flags TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(flags))`);
        if (!columns.has('evidence')) this.db.exec('ALTER TABLE lategame_matches ADD COLUMN evidence TEXT CHECK (evidence IS NULL OR json_valid(evidence))');
        if (!columns.has('reverted_at')) this.db.exec('ALTER TABLE lategame_matches ADD COLUMN reverted_at TEXT');
      }
      if (version < 13) this.db.exec(`
        CREATE INDEX IF NOT EXISTS lategame_matches_host ON lategame_matches (host_id, started_at);
        CREATE TABLE IF NOT EXISTS lategame_report_log (
          log_id INTEGER PRIMARY KEY AUTOINCREMENT,
          match_id TEXT NOT NULL REFERENCES lategame_matches(match_id) ON DELETE CASCADE,
          reporter_id TEXT NOT NULL, report TEXT NOT NULL CHECK (json_valid(report)), received_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS lategame_report_log_match ON lategame_report_log (match_id, reporter_id);
        CREATE TABLE IF NOT EXISTS lategame_departures (
          match_id TEXT NOT NULL REFERENCES lategame_matches(match_id) ON DELETE CASCADE,
          account_id TEXT NOT NULL, left_at INTEGER NOT NULL, cause TEXT NOT NULL CHECK (cause IN ('quit', 'error', 'ended', 'banned')),
          PRIMARY KEY (match_id, account_id)
        );
        CREATE TABLE IF NOT EXISTS lategame_adjustments (
          adjustment_id INTEGER PRIMARY KEY AUTOINCREMENT,
          account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          format TEXT NOT NULL CHECK (format IN ('solo', 'trio')), points INTEGER NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL
        );
      `);
      // Version 14: the invite code each Discord member asked the bot for (discord-invites.js). One per member, so a member
      // cannot collect codes for alt accounts; a code the staff revoked stays here, marked, and can no longer create an account.
      if (version < 14) this.db.exec(`
        CREATE TABLE IF NOT EXISTS discord_invites (
          discord_id TEXT PRIMARY KEY,
          code TEXT NOT NULL UNIQUE REFERENCES invites(code) ON DELETE CASCADE,
          discord_name TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          sent_count INTEGER NOT NULL DEFAULT 1,
          revoked_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS discord_invites_created ON discord_invites (created_at);
      `);
      // Version 15: Winterfest presents opened from the Discord bot (winterfest.js), one per Discord member and per account each day.
      if (version < 15) this.db.exec(`
        CREATE TABLE IF NOT EXISTS winterfest_claims (
          discord_id TEXT NOT NULL,
          day TEXT NOT NULL,
          account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          reward TEXT NOT NULL CHECK (json_valid(reward)),
          claimed_at INTEGER NOT NULL,
          PRIMARY KEY (discord_id, day),
          UNIQUE (account_id, day)
        );
      `);
      // Version 16: LateGame Duo replaces LateGame Trio (2026-12-13). Trio's rows stay as they are. SQLite cannot change a CHECK
      // constraint in place: each table is copied whole (its later columns included) into one that also accepts 'duo'.
      if (version < 16) {
        for (const table of ['lategame_standings', 'lategame_matches', 'lategame_adjustments']) {
          const { sql } = this.statement("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
          const indexes = this.statement("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table);
          const widened = sql.replace("CHECK (format IN ('solo', 'trio'))", "CHECK (format IN ('solo', 'duo', 'trio'))")
            .replace(/^CREATE TABLE (IF NOT EXISTS )?"?\w+"?/, `CREATE TABLE ${table}_v16`);
          if (!widened.includes("'duo'") || !widened.startsWith(`CREATE TABLE ${table}_v16`)) throw new Error(`Migration 16 : table ${table} inattendue.`);
          this.db.exec(`${widened};
            INSERT INTO ${table}_v16 SELECT * FROM ${table};
            DROP TABLE ${table};
            ALTER TABLE ${table}_v16 RENAME TO ${table};`);
          for (const index of indexes) this.db.exec(index.sql);
        }
        if (this.statement('PRAGMA foreign_key_check').all().length) throw new Error('Migration 16 : références LateGame rompues.');
      }
      // Version 17: passwords reset from the Discord bot (/reset-password), at most one each 24 hours per member and per account.
      if (version < 17) this.db.exec(`
        CREATE TABLE IF NOT EXISTS discord_password_resets (
          reset_id INTEGER PRIMARY KEY AUTOINCREMENT,
          discord_id TEXT NOT NULL,
          account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          reset_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS discord_password_resets_member ON discord_password_resets (discord_id, reset_at);
        CREATE INDEX IF NOT EXISTS discord_password_resets_account ON discord_password_resets (account_id, reset_at);
      `);
      if (version < 18) this.db.exec(`
        CREATE TABLE IF NOT EXISTS player_reports (
          id TEXT PRIMARY KEY, match_id TEXT NOT NULL,
          reporter_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          accused_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
          payload TEXT NOT NULL CHECK (json_valid(payload)), replay TEXT, created_at INTEGER NOT NULL,
          message_id TEXT UNIQUE, decision TEXT CHECK (decision IN ('ban', 'leave')), moderator TEXT, decided_at INTEGER,
          UNIQUE (match_id, reporter_id, accused_id)
        );
        CREATE INDEX IF NOT EXISTS player_reports_pending ON player_reports (message_id, created_at);
      `);
      if (version < 19) {
        this.db.exec(`CREATE TABLE IF NOT EXISTS rename_balances (
          account_id TEXT PRIMARY KEY REFERENCES accounts(account_id) ON DELETE CASCADE,
          remaining INTEGER NOT NULL CHECK (remaining >= 0)
        )`);
        // Expand the product constraint without losing pending orders or payment deduplication.
        if (this.statement("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stripe_shop_checkouts'").get()) {
          this.db.exec('ALTER TABLE stripe_shop_checkouts RENAME TO stripe_shop_v18; DROP INDEX IF EXISTS stripe_shop_pending');
          this.initStripeCheckouts();
          this.db.exec('INSERT INTO stripe_shop_checkouts SELECT * FROM stripe_shop_v18; DROP TABLE stripe_shop_v18');
        }
      }
      // Version 20: service-wide switches set by the admin (full_locker_for_everyone: every account, new ones included).
      if (version < 20) this.db.exec(`
        CREATE TABLE IF NOT EXISTS service_flags (
          name TEXT PRIMARY KEY,
          value INTEGER NOT NULL CHECK (value IN (0, 1)),
          updated_at TEXT NOT NULL
        );
      `);
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    });
  }
  transaction(run) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = run(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  /** The compiled statement for `sql`, compiled once: every request checks its session, so recompiling each call was wasted work.
   *  SQLite recompiles a cached statement by itself after a schema change. Bounded: SQL built for a list (IN (?, ?...)) varies by length. */
  statement(sql) {
    let statement = this.statements.get(sql);
    if (!statement) {
      if (this.statements.size >= STATEMENT_CACHE) this.statements.clear();
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }
  close() { this.statements.clear(); this.db.close(); }

  createInvite() {
    const groups = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => INVITE_ALPHABET[crypto.randomInt(INVITE_ALPHABET.length)]).join(''));
    const code = groups.join('-');
    this.statement('INSERT INTO invites (code, created_at) VALUES (?, ?)').run(code, now());
    return code;
  }
  listInvites() {
    return this.statement(`SELECT i.code, i.created_at, i.used_at, a.username, d.discord_id, d.discord_name, d.revoked_at FROM invites i
      LEFT JOIN accounts a ON a.account_id = i.used_by LEFT JOIN discord_invites d ON d.code = i.code ORDER BY i.created_at`).all()
      .map(row => ({ code: row.code, createdAt: row.created_at, usedAt: row.used_at, usedBy: row.username ?? null,
        discord: row.discord_id ? { id: row.discord_id, name: row.discord_name, revokedAt: row.revoked_at } : null }));
  }

  /** The code the Discord member already received (null: none yet), what became of it and the state of the account it created. */
  discordInvite(discordId) {
    if (typeof discordId !== 'string' || !DISCORD_ID.test(discordId)) fail('invalid_discord_id');
    const row = this.statement(`SELECT d.*, i.used_at, a.account_id, a.username, a.status FROM discord_invites d
      JOIN invites i ON i.code = d.code LEFT JOIN accounts a ON a.account_id = i.used_by WHERE d.discord_id = ?`).get(discordId);
    if (!row) return null;
    const revokedAt = row.revoked_at ?? null;
    return { discordId: row.discord_id, discordName: row.discord_name, code: row.code, createdAt: row.created_at, sentCount: row.sent_count,
      revokedAt, usedAt: revokedAt === null ? row.used_at ?? null : null,
      account: row.account_id ? { accountId: row.account_id, username: row.username } : null,
      banned: Boolean(row.account_id && this.activeBan(row.account_id)), disabled: row.status === 'disabled' };
  }
  /** The member's invite code: the one already given (created false), else a new one unless the hourly limit for everyone is reached. */
  issueDiscordInvite({ discordId, discordName = '', maxPerHour = 20 }) {
    const name = typeof discordName === 'string' ? discordName.slice(0, 64) : '';
    return this.transaction(() => {
      const given = this.discordInvite(discordId);
      if (given) {
        if (!given.usedAt && !given.revokedAt) this.statement('UPDATE discord_invites SET sent_count = sent_count + 1 WHERE discord_id = ?').run(discordId);
        return { ...this.discordInvite(discordId), created: false };
      }
      const recent = this.statement('SELECT COUNT(*) AS count FROM discord_invites WHERE created_at > ?').get(this.clock() - 3600000).count;
      if (maxPerHour > 0 && recent >= maxPerHour) fail('invite_quota');
      const code = this.createInvite();
      this.statement('INSERT INTO discord_invites (discord_id, code, discord_name, created_at) VALUES (?, ?, ?, ?)').run(discordId, code, name, this.clock());
      return { ...this.discordInvite(discordId), created: true };
    });
  }
  /** The staff's refusal: an unused code stops working and the member cannot ask again. A used code is left to saturnfn-admin ban. */
  revokeDiscordInvite(discordId) {
    return this.transaction(() => {
      const given = this.discordInvite(discordId);
      if (!given || given.usedAt || given.revokedAt) return given;
      const time = this.clock();
      this.statement('UPDATE discord_invites SET revoked_at = ? WHERE discord_id = ?').run(time, discordId);
      // register() only accepts a code with neither used_by nor used_at.
      this.statement('UPDATE invites SET used_at = ? WHERE code = ? AND used_by IS NULL').run(new Date(time).toISOString(), given.code);
      return this.discordInvite(discordId);
    });
  }
  /** Lets the member ask the bot again. An unused or revoked code is deleted; a used one stays with the account it created. */
  resetDiscordInvite(discordId) {
    return this.transaction(() => {
      const given = this.discordInvite(discordId);
      if (!given) return null;
      this.statement('DELETE FROM discord_invites WHERE discord_id = ?').run(discordId);
      if (!given.account) this.statement('DELETE FROM invites WHERE code = ? AND used_by IS NULL').run(given.code);
      return given;
    });
  }
  /** The active SaturnFN account a Discord member created with the bot's invite code, or null. */
  discordAccount(discordId) {
    if (typeof discordId !== 'string' || !DISCORD_ID.test(discordId)) fail('invalid_discord_id');
    const row = this.statement(`SELECT a.account_id, a.display_name, a.status, a.full_locker FROM discord_invites d JOIN invites i ON i.code = d.code
      JOIN accounts a ON a.account_id = i.used_by WHERE d.discord_id = ? AND d.revoked_at IS NULL`).get(discordId);
    return row ? { accountId: row.account_id, displayName: row.display_name, status: row.status, fullLocker: row.full_locker === 1 } : null;
  }
  /** Opens today's Winterfest present (winterfest.js) for a Discord member: the item, or V-Bucks when the account already owns it.
   *  Returns { status: 'claimed' | 'already' | 'not_linked' | 'banned', account?, reward? }. */
  claimWinterfest({ discordId, day, gift, consolationVbucks = 250 }) {
    return this.transaction(() => {
      const account = this.discordAccount(discordId);
      if (!account) return { status: 'not_linked' };
      const ban = this.activeBan(account.accountId);
      if (account.status !== 'active' || ban) return { status: 'banned', account: { displayName: account.displayName }, ban };
      const previous = this.statement('SELECT reward, claimed_at FROM winterfest_claims WHERE day = ? AND (discord_id = ? OR account_id = ?)')
        .get(day, discordId, account.accountId);
      if (previous) return { status: 'already', account: { displayName: account.displayName }, reward: JSON.parse(previous.reward) };
      const time = this.clock(), iso = new Date(time).toISOString();
      let reward;
      if (gift.kind !== 'vbucks') {
        if (!isTemplate(gift.item)) fail('invalid_item');
        const added = !account.fullLocker && this.statement('INSERT INTO granted_items (account_id, template, granted_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
          .run(account.accountId, gift.item, iso).changes > 0;
        reward = added ? { kind: gift.kind, item: gift.item, name: gift.name } : { kind: 'vbucks', amount: consolationVbucks, alreadyOwned: gift.name };
      } else reward = { kind: 'vbucks', amount: gift.amount };
      if (reward.kind === 'vbucks') {
        if (!Number.isSafeInteger(reward.amount) || reward.amount <= 0) fail('invalid_vbucks_amount');
        this.statement('INSERT INTO pending_vbucks_grants (grant_id, account_id, amount, created_at) VALUES (?, ?, ?, ?)')
          .run(crypto.randomUUID(), account.accountId, reward.amount, iso);
      }
      this.statement('UPDATE accounts SET locker_revision = locker_revision + 1, updated_at = ? WHERE account_id = ?').run(iso, account.accountId);
      this.statement('INSERT INTO winterfest_claims (discord_id, day, account_id, reward, claimed_at) VALUES (?, ?, ?, ?, ?)')
        .run(discordId, day, account.accountId, JSON.stringify(reward), time);
      return { status: 'claimed', account: { accountId: account.accountId, displayName: account.displayName }, reward };
    });
  }
  /** Whether a Discord member may reset their linked account's password now (/reset-password in discord-password.js).
   *  `passwordHash` given: resets it and closes every session of the account, unless refused. The 24 hours count from the last
   *  reset of the member or of the account, so neither a second Discord nor a second try shortens them.
   *  Returns { status: 'ready' | 'reset' | 'cooldown' | 'not_linked' | 'blocked', account?, nextAt? }. */
  discordPasswordReset({ discordId, passwordHash = null, cooldownMs = 24 * 3600000 }) {
    return this.transaction(() => {
      const account = this.discordAccount(discordId);
      if (!account) return { status: 'not_linked' };
      const { username } = this.statement('SELECT username FROM accounts WHERE account_id = ?').get(account.accountId);
      const visible = { username, displayName: account.displayName };
      if (account.status !== 'active' || this.activeBan(account.accountId)) return { status: 'blocked', account: visible };
      const last = this.statement('SELECT MAX(reset_at) AS last FROM discord_password_resets WHERE discord_id = ? OR account_id = ?')
        .get(discordId, account.accountId).last;
      const time = this.clock();
      if (last !== null && time < last + cooldownMs) return { status: 'cooldown', account: visible, nextAt: last + cooldownMs };
      if (passwordHash === null) return { status: 'ready', account: visible };
      if (typeof passwordHash !== 'string' || !passwordHash.startsWith('scrypt$')) throw new Error('Empreinte de mot de passe invalide.');
      const iso = new Date(time).toISOString();
      this.statement('UPDATE accounts SET password_hash = ?, updated_at = ? WHERE account_id = ?').run(passwordHash, iso, account.accountId);
      this.statement('UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL').run(iso, account.accountId);
      this.statement('INSERT INTO discord_password_resets (discord_id, account_id, reset_at) VALUES (?, ?, ?)').run(discordId, account.accountId, time);
      return { status: 'reset', account: { ...visible, accountId: account.accountId }, nextAt: time + cooldownMs };
    });
  }
  /** Admin: passwords reset from Discord, latest first. */
  discordPasswordResets(limit = 50) {
    return this.statement(`SELECT r.discord_id, r.reset_at, a.username FROM discord_password_resets r
      LEFT JOIN accounts a ON a.account_id = r.account_id ORDER BY r.reset_at DESC LIMIT ?`).all(limit)
      .map(row => ({ discordId: row.discord_id, username: row.username, resetAt: row.reset_at }));
  }
  /** Admin: the presents opened each day. */
  winterfestClaims() {
    return this.statement(`SELECT w.day, w.discord_id, w.reward, w.claimed_at, a.username FROM winterfest_claims w
      LEFT JOIN accounts a ON a.account_id = w.account_id ORDER BY w.day, w.claimed_at`).all()
      .map(row => ({ day: row.day, discordId: row.discord_id, username: row.username, reward: JSON.parse(row.reward), claimedAt: row.claimed_at }));
  }
  listDiscordInvites() {
    return this.statement('SELECT discord_id FROM discord_invites ORDER BY created_at').all().map(row => this.discordInvite(row.discord_id));
  }

  /** The password is hashed by the caller (scrypt is asynchronous); the invite is consumed in the same transaction. */
  register({ username, invite, passwordHash }) {
    validateUsername(username);
    const code = normalizeInvite(invite);
    return this.transaction(() => {
      // The invite first: without one, nobody can probe which usernames exist.
      const unused = this.statement('SELECT 1 FROM invites WHERE code = ? AND used_by IS NULL AND used_at IS NULL').get(code);
      if (!unused) fail('invalid_invite');
      const key = nameKey(username);
      if (this.statement('SELECT 1 FROM accounts WHERE username_key = ? OR display_key = ?').get(key, key)) fail('username_taken');
      const accountId = crypto.randomBytes(16).toString('hex'), time = now();
      this.statement(`INSERT INTO accounts (account_id, username, username_key, display_name, display_key, password_hash, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(accountId, username, key, username, key, passwordHash, time, time);
      this.statement('UPDATE invites SET used_by = ?, used_at = ? WHERE code = ?').run(accountId, time, code);
      if (this.fullLockerForEveryone()) this.changeFullLocker(accountId, true);
      return { accountId, username, displayName: username };
    });
  }
  /** What a login needs, or null for an unknown username. */
  loginRecord(username) {
    if (typeof username !== 'string' || !NAME_PATTERN.test(username)) return null;
    const row = this.statement('SELECT * FROM accounts WHERE username_key = ?').get(nameKey(username));
    return row ? { ...publicAccount(row), passwordHash: row.password_hash, status: row.status } : null;
  }
  /** A launcher session (30 days) or, with scope 'game', a game token (12 hours). */
  createSession(accountId, device = '', { scope = 'launcher', renewable = false, oauth = '', pairedAccess } = {}) {
    const token = crypto.randomBytes(32).toString('hex'), time = this.clock();
    // Keep legacy clients and dedicated hosts on their original schedule.
    const ttl = scope === 'game' ? (oauth === 'access' ? 6 * 3600000 : GAME_TOKEN_TTL_MS)
      : renewable ? 7 * 86400000 : SESSION_TTL_MS;
    const expiresAt = time + ttl;
    // Reserve OAuth labels internally, never derive them from a user agent.
    if (scope === 'game') device = oauth === 'refresh' ? 'refresh:' + tokenHash(pairedAccess) : oauth === 'access' ? 'Fortnite' : 'Lobby ' + device;
    const insert = () => {
      this.statement('DELETE FROM sessions WHERE expires_at <= ? OR revoked_at IS NOT NULL').run(time);
      this.statement('INSERT INTO sessions (token_hash, account_id, device, created_at, expires_at, scope) VALUES (?, ?, ?, ?, ?, ?)')
        .run(tokenHash(token), accountId, String(device).slice(0, 120), new Date(time).toISOString(), expiresAt, scope);
    };
    if (this.db.isTransaction) insert(); else this.transaction(insert);
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }
  // Consume and replace in one write transaction, including both OAuth credentials.
  rotateSession(token, kind, issue) {
    return this.transaction(() => {
      const account = this.sessionAccount(token, [kind === 'launcher' ? 'launcher' : 'game'], kind === 'refresh');
      if (!account) return null;
      const { device } = this.statement('SELECT device FROM sessions WHERE token_hash = ?').get(tokenHash(token));
      if (kind === 'lobby' && device === 'Fortnite') return null;
      if (kind === 'refresh' && device.startsWith('refresh:'))
        this.statement("DELETE FROM sessions WHERE token_hash = ? AND account_id = ? AND scope = 'game'").run(device.slice(8), account.accountId);
      if (!this.revokeSession(token)) return null;
      return issue(account);
    });
  }
  /** The account of a valid, unexpired, unrevoked session of an active account whose scope is one of `scopes`, or null. */
  sessionAccount(token, scopes = ['launcher'], refreshOnly = false) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
    const row = this.statement(`SELECT a.*, s.scope, s.device FROM sessions s JOIN accounts a ON a.account_id = s.account_id
      WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND a.status = 'active'`).get(tokenHash(token), this.clock());
    return row && scopes.includes(row.scope) && ((row.scope === 'game' && (row.device === 'Fortnite refresh' || row.device.startsWith('refresh:'))) === refreshOnly) ? publicAccount(row) : null;
  }

  /** When a valid session of one of `scopes` ends (ms), or null: the game's oauth/verify and token answers. */
  sessionExpiry(token, scopes = ['game']) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
    const row = this.statement(`SELECT s.expires_at, s.scope, s.device FROM sessions s JOIN accounts a ON a.account_id = s.account_id
      WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND a.status = 'active'`).get(tokenHash(token), this.clock());
    return row && scopes.includes(row.scope) && !(row.scope === 'game' && (row.device === 'Fortnite refresh' || row.device.startsWith('refresh:'))) ? row.expires_at : null;
  }

  /** Active accounts among `ids`, for the names the game shows (friends, party members). */
  accountsByIds(ids) {
    const valid = [...new Set(ids)].filter(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)).slice(0, 100);
    if (!valid.length) return [];
    return this.statement(`SELECT * FROM accounts WHERE status = 'active' AND account_id IN (${valid.map(() => '?').join(',')})`).all(...valid).map(publicAccount);
  }
  /** The public counters' "accounts" (GET /v1/stats). */
  activeAccountCount() { return this.statement(`SELECT count(*) AS n FROM accounts WHERE status = 'active'`).get().n; }
  accountByDisplayName(name) {
    if (typeof name !== 'string' || !NAME_PATTERN.test(name)) return null;
    const row = this.statement(`SELECT * FROM accounts WHERE status = 'active' AND display_key = ?`).get(nameKey(name));
    return row ? publicAccount(row) : null;
  }
  /** Accepted friends and pending requests in both directions, oldest first. */
  friendships(accountId) {
    const rows = this.statement(`SELECT f.* FROM friendships f JOIN accounts a ON a.account_id = CASE WHEN f.requester = ? THEN f.addressee ELSE f.requester END
      WHERE (f.requester = ? OR f.addressee = ?) AND a.status = 'active' ORDER BY f.created_at`).all(accountId, accountId, accountId);
    const other = row => row.requester === accountId ? row.addressee : row.requester;
    return {
      friends: rows.filter(row => row.status === 'accepted').map(row => ({ accountId: other(row), created: row.created_at })),
      incoming: rows.filter(row => row.status === 'pending' && row.addressee === accountId).map(row => ({ accountId: row.requester, created: row.created_at })),
      outgoing: rows.filter(row => row.status === 'pending' && row.requester === accountId).map(row => ({ accountId: row.addressee, created: row.created_at })),
    };
  }
  areFriends(a, b) {
    return Boolean(this.statement(`SELECT 1 FROM friendships WHERE status = 'accepted' AND ((requester = ? AND addressee = ?) OR (requester = ? AND addressee = ?))`).get(a, b, b, a));
  }
  /** A request from `from` to `to`, or the acceptance of `to`'s request: 'requested' or 'accepted'. */
  requestFriend(from, to) {
    if (from === to) fail('cannot_friend_self');
    return this.transaction(() => {
      if (!this.statement(`SELECT 1 FROM accounts WHERE account_id = ? AND status = 'active'`).get(to)) fail('unknown_account');
      const mine = this.statement('SELECT status FROM friendships WHERE requester = ? AND addressee = ?').get(from, to);
      const theirs = this.statement('SELECT status FROM friendships WHERE requester = ? AND addressee = ?').get(to, from);
      if (mine?.status === 'accepted' || theirs?.status === 'accepted') fail('duplicate_friendship');
      if (mine) fail('friend_request_already_sent');
      const time = now();
      if (theirs) {
        this.statement(`UPDATE friendships SET status = 'accepted', updated_at = ? WHERE requester = ? AND addressee = ?`).run(time, to, from);
        return 'accepted';
      }
      this.statement(`INSERT INTO friendships (requester, addressee, status, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?)`).run(from, to, time, time);
      return 'requested';
    });
  }
  /** Removes a friend, declines or cancels a request: what it was ('friend', 'incoming', 'outgoing'). */
  removeFriend(accountId, other) {
    return this.transaction(() => {
      const row = this.statement('SELECT * FROM friendships WHERE (requester = ? AND addressee = ?) OR (requester = ? AND addressee = ?)').get(accountId, other, other, accountId);
      if (!row) fail('friendship_not_found');
      this.statement('DELETE FROM friendships WHERE requester = ? AND addressee = ?').run(row.requester, row.addressee);
      return row.status === 'accepted' ? 'friend' : row.requester === accountId ? 'outgoing' : 'incoming';
    });
  }
  /** Closes every session of a scope for the account (signing out of the launcher ends its lobby's game tokens). */
  revokeScope(accountId, scope) {
    this.statement('UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND scope = ? AND revoked_at IS NULL').run(now(), accountId, scope);
  }
  revokeSession(token) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return false;
    const hash = tokenHash(token);
    return this.statement("UPDATE sessions SET revoked_at = ? WHERE (token_hash = ? OR (scope = 'game' AND device = ?)) AND revoked_at IS NULL")
      .run(now(), hash, 'refresh:' + hash).changes > 0;
  }
  rename(accountId, displayName) {
    return this.transaction(() => this.#rename(accountId, displayName).account);
  }
  discordRename(discordId, displayName) {
    try {
      return this.transaction(() => {
        const linked = this.discordAccount(discordId);
        if (!linked) return { status: 'not_linked' };
        if (linked.status !== 'active' || this.activeBan(linked.accountId)) return { status: 'blocked' };
        const { account, remaining } = this.#rename(linked.accountId, displayName);
        return { status: account.displayName === linked.displayName ? 'unchanged' : 'renamed', displayName: account.displayName, remaining };
      });
    } catch (error) {
      if (error instanceof AccountError && ['invalid_display_name', 'display_name_taken', 'no_renames'].includes(error.code))
        return { status: error.code, ...error.extra };
      throw error;
    }
  }
  // Both the launcher and Discord use this inside the same immediate transaction.
  #rename(accountId, displayName) {
    validateDisplayName(displayName);
    const current = this.statement('SELECT * FROM accounts WHERE account_id = ?').get(accountId);
    if (!current) fail('unknown_account');
    const remaining = this.renameBalance(accountId);
    if (current.display_name === displayName) return { account: publicAccount(current), remaining };
    if (!remaining) fail('no_renames');
    const key = nameKey(displayName);
    const owner = this.statement('SELECT account_id FROM accounts WHERE display_key = ? OR username_key = ?').all(key, key);
    if (owner.some(row => row.account_id !== accountId)) fail('display_name_taken');
    this.statement('UPDATE accounts SET display_name = ?, display_key = ?, updated_at = ? WHERE account_id = ?')
      .run(displayName, key, now(), accountId);
    this.statement(`INSERT INTO rename_balances VALUES (?, 0)
      ON CONFLICT(account_id) DO UPDATE SET remaining = remaining - 1`).run(accountId);
    return { account: publicAccount({ ...current, display_name: displayName }), remaining: remaining - 1 };
  }
  // No row means the single free change has not yet been used.
  renameBalance(accountId) {
    return this.statement('SELECT remaining FROM rename_balances WHERE account_id = ?').get(accountId)?.remaining ?? 1;
  }
  /** The account's locker document and its revision; revision 0 and a null profile until the first write. */
  profile(accountId) {
    const row = this.statement('SELECT document, revision, imported_at, updated_at FROM profiles WHERE account_id = ?').get(accountId);
    return row ? { revision: row.revision, updatedAt: row.updated_at, importedAt: row.imported_at, profile: JSON.parse(row.document) }
      : { revision: 0, updatedAt: null, importedAt: null, profile: null };
  }
  /** Replaces the profile written at `revision` (0: none yet); a write based on another revision is refused. XP follows progressedXp. */
  saveProfile(accountId, { revision, profile }) {
    let document;
    try { document = normalizeProfile(profile); }
    catch (error) { throw error instanceof ProfileError ? new AccountError('invalid_profile', `Profil invalide : ${error.message}`, 400) : error; }
    return this.transaction(() => {
      const account = this.statement('SELECT created_at FROM accounts WHERE account_id = ?').get(accountId);
      if (!account) fail('unknown_account');
      const row = this.statement('SELECT document, revision, imported_at, updated_at FROM profiles WHERE account_id = ?').get(accountId);
      const current = row?.revision ?? 0;
      if (revision !== current) fail('revision_conflict', { revision: current });
      const time = this.clock(), previous = row ? JSON.parse(row.document).progression.xp : 0;
      document.progression.xp = progressedXp(previous, document.progression.xp, time - Date.parse(row?.updated_at ?? account.created_at));
      const updatedAt = new Date(time).toISOString(), importedAt = row?.imported_at ?? null;
      this.statement(`INSERT INTO profiles (account_id, document, revision, imported_at, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (account_id) DO UPDATE SET document = excluded.document, revision = excluded.revision, imported_at = excluded.imported_at, updated_at = excluded.updated_at`)
        .run(accountId, JSON.stringify(document), current + 1, importedAt, updatedAt);
      return { revision: current + 1, updatedAt, importedAt, profile: document };
    });
  }
  /** What the account owns: the whole build, or the base items (the lobby's) plus these granted ones. */
  locker(accountId) {
    const row = this.statement('SELECT full_locker FROM accounts WHERE account_id = ?').get(accountId);
    if (!row) fail('unknown_account');
    const items = this.statement('SELECT template FROM granted_items WHERE account_id = ? ORDER BY template').all(accountId).map(item => item.template);
    return { fullLocker: row.full_locker === 1, items };
  }
  accountIdOf(username) {
    const row = this.statement('SELECT account_id FROM accounts WHERE username_key = ?').get(nameKey(String(username)));
    if (!row) fail('unknown_account');
    return row.account_id;
  }
  /** Changes whenever the account's ownership, pseudo or pending admin credits change: rebuild its game profile then. */
  ownershipStamp(accountId) {
    const row = this.statement(`SELECT a.full_locker, a.locker_revision, a.display_name, count(g.template) AS items, max(g.granted_at) AS latest FROM accounts a
      LEFT JOIN granted_items g ON g.account_id = a.account_id WHERE a.account_id = ? GROUP BY a.account_id`).get(accountId);
    // A ban, its end or its removal changes the game profile too (common_core ban_status).
    return row ? `${row.full_locker}:${row.locker_revision}:${row.display_name}:${row.items}:${row.latest ?? ''}:${this.activeBan(accountId)?.banId ?? ''}` : null;
  }
  /** Full-locker gifts waiting to be written into this account's game profile. */
  pendingLockerGifts(accountId) {
    return this.statement('SELECT gift_id, excluded_items, created_at FROM pending_locker_gifts WHERE account_id = ? ORDER BY created_at, gift_id').all(accountId)
      .map(row => ({ giftId: row.gift_id, excludedItems: JSON.parse(row.excluded_items), createdAt: row.created_at }));
  }
  /** Admin V-Bucks waiting for an atomic credit and acknowledgement by the game service. */
  pendingVbucksGrants(accountId) {
    return this.statement('SELECT grant_id, account_id, amount, created_at FROM pending_vbucks_grants WHERE account_id = ? ORDER BY created_at, grant_id').all(accountId)
      .map(row => ({ grantId: row.grant_id, accountId: row.account_id, amount: row.amount, createdAt: row.created_at }));
  }

  // ---- the game's data, now that the lobby runs here
  /** The account's game profiles (athena, common_core...), or null before its first game login. */
  gameProfile(accountId) {
    const row = this.statement('SELECT data FROM game_profiles WHERE account_id = ?').get(accountId);
    return row ? JSON.parse(row.data) : null;
  }
  /** The outfit each account last equipped in the game (its athena favorite_character), for its friends' launchers.
   *  Read inside SQLite so a full locker's profile is never parsed for one field; none before an account's first game login. */
  equippedCharacters(accountIds) {
    const characters = new Map(), ids = [...new Set(accountIds)].filter(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id));
    for (let start = 0; start < ids.length; start += 100) {
      const chunk = ids.slice(start, start + 100);
      const rows = this.statement(`SELECT account_id, json_extract(data, '$.athena.stats.attributes.favorite_character') AS outfit
        FROM game_profiles WHERE account_id IN (${chunk.map(() => '?').join(',')})`).all(...chunk);
      for (const row of rows) if (isTemplate(row.outfit) && row.outfit.startsWith('AthenaCharacter:')) characters.set(row.account_id, row.outfit);
    }
    return characters;
  }
  /** Called with the wallet/profile write in the same transaction: ownership survives profile rebuilds and refunds. */
  changeShopOwnership(accountId, granted, removed) {
    if (![...granted, ...removed].every(isTemplate)) fail('invalid_item');
    const run = () => {
      const insert = this.statement('INSERT INTO granted_items (account_id, template, granted_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
      const remove = this.statement('DELETE FROM granted_items WHERE account_id = ? AND template = ?');
      let changed = 0;
      for (const template of new Set(granted)) changed += insert.run(accountId, template, now()).changes;
      for (const template of new Set(removed)) changed += remove.run(accountId, template).changes;
      if (changed) this.statement('UPDATE accounts SET locker_revision = locker_revision + 1 WHERE account_id = ?').run(accountId);
    };
    return this.db.isTransaction ? run() : this.transaction(run);
  }
  saveGameProfile(accountId, data, { deliveredGiftIds = [], deliveredVbucksGrantIds = [] } = {}) {
    const save = () => {
      this.statement(`INSERT INTO game_profiles (account_id, data, updated_at) VALUES (?, ?, ?)
        ON CONFLICT (account_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`).run(accountId, JSON.stringify(data), now());
      const remove = this.statement('DELETE FROM pending_locker_gifts WHERE account_id = ? AND gift_id = ?');
      for (const giftId of new Set(deliveredGiftIds)) remove.run(accountId, giftId);
      const removeVbucks = this.statement('DELETE FROM pending_vbucks_grants WHERE account_id = ? AND grant_id = ?');
      for (const grantId of new Set(deliveredVbucksGrantIds)) removeVbucks.run(accountId, grantId);
    };
    // Regular profile writes may already belong to a larger transaction. Delivery needs its own atomic write and acknowledgement.
    return (deliveredGiftIds.length || deliveredVbucksGrantIds.length) && !this.db.isTransaction ? this.transaction(save) : save();
  }
  /** The game's own files for the account (settings, keybinds): names, sizes, hashes and dates, without the content. */
  cloudFiles(accountId) {
    return this.statement('SELECT name, length(data) AS size, sha1, sha256, updated_at FROM cloud_files WHERE account_id = ? ORDER BY name').all(accountId)
      .map(row => ({ name: row.name, size: row.size, sha1: row.sha1, sha256: row.sha256, updatedAt: row.updated_at }));
  }
  cloudFile(accountId, name) {
    const row = this.statement('SELECT data, updated_at FROM cloud_files WHERE account_id = ? AND name = ?').get(accountId, name);
    return row ? { data: Buffer.from(row.data), updatedAt: row.updated_at } : null;
  }
  putCloudFile(accountId, name, data) {
    // Only initialize a new cloud save. Never reset a later player preference.
    if (name === 'ClientSettings.Sav' && !this.statement('SELECT 1 FROM cloud_files WHERE account_id = ? AND name = ?').get(accountId, name)) {
      const defaults = require('./name-defaults').nameDefaults(data);
      if (defaults) data = defaults.data;
    }
    this.statement(`INSERT INTO cloud_files (account_id, name, data, sha1, sha256, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (account_id, name) DO UPDATE SET data = excluded.data, sha1 = excluded.sha1, sha256 = excluded.sha256, updated_at = excluded.updated_at`)
      .run(accountId, name, data, ...fileHashes(data), now());
  }
  deleteCloudFile(accountId, name) {
    return this.statement('DELETE FROM cloud_files WHERE account_id = ? AND name = ?').run(accountId, name).changes > 0;
  }
  /** A small JSON setting of the game (privacy...), or undefined. */
  setting(accountId, name) {
    const row = this.statement('SELECT value FROM account_settings WHERE account_id = ? AND name = ?').get(accountId, name);
    return row ? JSON.parse(row.value) : undefined;
  }
  setSetting(accountId, name, value) {
    this.statement(`INSERT INTO account_settings (account_id, name, value) VALUES (?, ?, ?)
      ON CONFLICT (account_id, name) DO UPDATE SET value = excluded.value`).run(accountId, name, JSON.stringify(value));
  }
  /** A match reached its running state: the launcher's account page lists it. */
  startMatch(accountId, { matchId, mode, xpGained }) {
    this.transaction(() => {
      this.statement('INSERT INTO matches (match_id, account_id, mode, started_at, xp_gained) VALUES (?, ?, ?, ?, ?)')
        .run(matchId, accountId, mode, new Date(this.clock()).toISOString(), xpGained);
      this.statement(`DELETE FROM matches WHERE account_id = ? AND match_id NOT IN
        (SELECT match_id FROM matches WHERE account_id = ? ORDER BY started_at DESC LIMIT ${MATCH_HISTORY})`).run(accountId, accountId);
    });
  }
  /** All the season XP a match earned the player (start bonus, time played, eliminations, win), once it is known. */
  setMatchXp(matchId, accountId, xp) {
    if (!Number.isSafeInteger(xp) || xp < 0) return;
    this.statement('UPDATE matches SET xp_gained = ? WHERE match_id = ? AND account_id = ?').run(xp, matchId, accountId);
  }
  finishMatch(matchId, result) {
    const row = this.statement('SELECT started_at FROM matches WHERE match_id = ? AND ended_at IS NULL').get(matchId);
    if (!row) return;
    const ended = this.clock();
    this.statement('UPDATE matches SET ended_at = ?, duration_seconds = ?, result = ? WHERE match_id = ?')
      .run(new Date(ended).toISOString(), Math.max(0, Math.round((ended - Date.parse(row.started_at)) / 1000)), result, matchId);
  }
  /** The account's matches, oldest first (MatchRecord in Launcher/src/shared/types.ts). */
  matches(accountId) {
    return this.statement(`SELECT * FROM (SELECT * FROM matches WHERE account_id = ? ORDER BY started_at DESC LIMIT ${MATCH_HISTORY}) ORDER BY started_at`).all(accountId)
      .map(row => ({ id: row.match_id, mode: row.mode, startedAt: row.started_at, endedAt: row.ended_at, durationSeconds: row.duration_seconds,
        xpGained: row.xp_gained, result: row.result }));
  }
  /** What this match's host reports were already paid. */
  matchRewardState(accountId, matchId) {
    const row = this.statement('SELECT paid_kills, paid_victory FROM match_rewards WHERE match_id = ? AND account_id = ?').get(matchId, accountId);
    return { paid: { kills: row?.paid_kills ?? 0, victory: row?.paid_victory === 1 } };
  }
  /** One report of a match's host: its claimed counters, the counters paid so far, the V-Bucks this report paid and why it paid less. */
  recordMatchReward(accountId, matchId, { reported, paid, vbucks, flags }) {
    const row = this.statement('SELECT flags FROM match_rewards WHERE match_id = ? AND account_id = ?').get(matchId, accountId), time = this.clock();
    const merged = JSON.stringify([...new Set([...(row ? JSON.parse(row.flags) : []), ...flags])]);
    this.statement(`INSERT INTO match_rewards (match_id, account_id, day, reported_kills, reported_victory, paid_kills, paid_victory, vbucks, flags, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (match_id, account_id) DO UPDATE SET
        reported_kills = max(reported_kills, excluded.reported_kills), reported_victory = max(reported_victory, excluded.reported_victory),
        paid_kills = excluded.paid_kills, paid_victory = excluded.paid_victory, vbucks = vbucks + excluded.vbucks,
        flags = excluded.flags, updated_at = excluded.updated_at`)
      .run(matchId, accountId, utcDay(time), reported.kills, reported.victory ? 1 : 0, paid.kills, paid.victory ? 1 : 0, vbucks, merged,
        new Date(time).toISOString());
    this.statement('DELETE FROM match_rewards WHERE day < ?').run(utcDay(time - REWARD_DAYS * 86400000));
  }
  /** Per account, its host reports of the last `days` UTC days (today included), with how many matches each reduction touched. */
  rewardSummary(days) {
    const accounts = new Map();
    for (const row of this.statement(`SELECT r.*, a.username, a.display_name, a.hosting_blocked FROM match_rewards r
        JOIN accounts a ON a.account_id = r.account_id WHERE r.day >= ? ORDER BY r.updated_at`).all(utcDay(this.clock() - (days - 1) * 86400000))) {
      let entry = accounts.get(row.account_id);
      if (!entry) accounts.set(row.account_id, entry = { accountId: row.account_id, username: row.username, displayName: row.display_name,
        hostingBlocked: row.hosting_blocked === 1, matches: 0, reportedKills: 0, paidKills: 0, wins: 0, vbucks: 0, flags: {} });
      entry.matches++; entry.reportedKills += row.reported_kills; entry.paidKills += row.paid_kills;
      entry.wins += row.paid_victory; entry.vbucks += row.vbucks;
      for (const flag of JSON.parse(row.flags)) entry.flags[flag] = (entry.flags[flag] ?? 0) + 1;
    }
    return [...accounts.values()];
  }
  /** Whether the matchmaking may elect the account to host other players (saturnfn-admin hosting). */
  setHosting(username, allowed) {
    this.statement('UPDATE accounts SET hosting_blocked = ?, updated_at = ? WHERE account_id = ?').run(allowed ? 0 : 1, now(), this.accountIdOf(username));
  }
  /** The same switch by account ID: the LateGame auto-sanction (matchmaking.js sanctionLateGameHost). */
  setHostingById(accountId, allowed) {
    this.statement('UPDATE accounts SET hosting_blocked = ?, updated_at = ? WHERE account_id = ?').run(allowed ? 0 : 1, now(), accountId);
  }
  /** The accounts among `accountIds` the admin removed from hosting. */
  hostingBlocked(accountIds) {
    if (!accountIds.length) return new Set();
    return new Set(this.statement(`SELECT account_id FROM accounts WHERE hosting_blocked = 1 AND account_id IN (${accountIds.map(() => '?').join(', ')})`)
      .all(...accountIds).map(row => row.account_id));
  }

  // A retry from the game's report screen must not create a second case or replace its evidence.
  recordPlayerReport(report, snapshot) {
    const { matchId, reporterId, accusedId } = report;
    const previous = this.statement('SELECT id FROM player_reports WHERE match_id = ? AND reporter_id = ? AND accused_id = ?')
      .get(matchId, reporterId, accusedId);
    if (previous) return previous.id;
    const id = crypto.randomBytes(12).toString('hex');
    this.statement('DELETE FROM player_reports WHERE created_at < ? AND decided_at IS NOT NULL').run(this.clock() - MODERATION_DAYS * 86400000);
    this.statement('INSERT INTO player_reports (id, match_id, reporter_id, accused_id, payload, replay, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, matchId, reporterId, accusedId, JSON.stringify(report), snapshot(), this.clock());
    return id;
  }
  nextPlayerReport() {
    const row = this.statement(`SELECT r.*, a.display_name AS accused, p.display_name AS reporter FROM player_reports r
      JOIN accounts a ON a.account_id = r.accused_id JOIN accounts p ON p.account_id = r.reporter_id
      WHERE r.message_id IS NULL ORDER BY r.created_at LIMIT 1`).get();
    return row ? { ...JSON.parse(row.payload), id: row.id, accused: row.accused, reporter: row.reporter, replay: row.replay } : null;
  }
  deliveredPlayerReport(id, messageId) {
    if (typeof id !== 'string' || typeof messageId !== 'string' || !DISCORD_ID.test(messageId)) return false;
    return !!this.statement('UPDATE player_reports SET message_id = ?, replay = NULL WHERE id = ? AND message_id IS NULL')
      .run(messageId, id).changes;
  }
  decidePlayerReport({ id, messageId, moderator, decision }) {
    if (typeof id !== 'string' || typeof moderator !== 'string' || typeof messageId !== 'string' ||
        !DISCORD_ID.test(moderator) || !DISCORD_ID.test(messageId) || !['ban', 'leave'].includes(decision)) return null;
    return this.transaction(() => {
      const row = this.statement('SELECT * FROM player_reports WHERE id = ? AND message_id = ?').get(id, messageId);
      if (!row) return null;
      if (row.decision) return { decision: row.decision, moderator: row.moderator };
      const report = JSON.parse(row.payload);
      if (decision === 'ban') this.ban(row.accused_id, { days: report.days, reason: 'Signalement en jeu · ' + report.reason,
        source: 'admin', matchId: row.match_id, reporterId: row.reporter_id, details: { moderator, reportId: id } });
      this.statement('UPDATE player_reports SET decision = ?, moderator = ?, decided_at = ? WHERE id = ?')
        .run(decision, moderator, this.clock(), id);
      return { decision, moderator };
    });
  }

  // ---- bans and anti-cheat (anti-cheat.js)
  /** The account matching an ID, a login name or a pseudo, in that order (as saturnfn-admin vbucks). */
  findAccount(value) {
    const key = nameKey(String(value ?? ''));
    const row = this.statement(`SELECT * FROM accounts WHERE account_id = ? OR username_key = ? OR display_key = ?
      ORDER BY CASE WHEN account_id = ? THEN 0 WHEN username_key = ? THEN 1 ELSE 2 END LIMIT 1`).get(key, key, key, key, key);
    if (!row) fail('unknown_account');
    return publicAccount(row);
  }
  /** The ban in force for the account (a permanent one first, else the one ending last), or null. */
  activeBan(accountId) {
    const row = this.statement(`SELECT * FROM bans WHERE account_id = ? AND lifted_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
      ORDER BY expires_at IS NULL DESC, expires_at DESC LIMIT 1`).get(accountId, this.clock());
    return row ? banRecord(row) : null;
  }
  /** The accounts among `accountIds` that a ban keeps out of matches. */
  bannedAmong(accountIds) {
    const ids = [...new Set(accountIds)];
    if (!ids.length) return new Set();
    return new Set(this.statement(`SELECT DISTINCT account_id FROM bans WHERE lifted_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
      AND account_id IN (${ids.map(() => '?').join(', ')})`).all(this.clock(), ...ids).map(row => row.account_id));
  }
  /** Bans the account for `days` (null: for ever). The ban already in force keeps counting if it ends later. */
  ban(accountId, { days, reason, source, matchId = null, reporterId = null, details = {} }) {
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) throw new Error('Durée de ban : 1 à 3650 jours, ou perm.');
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 200) throw new Error('Raison du ban : 1 à 200 caractères.');
    const time = this.clock(), banId = crypto.randomUUID();
    this.statement(`INSERT INTO bans (ban_id, account_id, reason, source, match_id, reporter_id, details, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(banId, accountId, reason.trim(), source, matchId, reporterId, JSON.stringify(details), time,
      days === null ? null : time + days * 86400000);
    this.statement('UPDATE accounts SET updated_at = ? WHERE account_id = ?').run(new Date(time).toISOString(), accountId);
    return banRecord(this.statement('SELECT * FROM bans WHERE ban_id = ?').get(banId));
  }
  /** Lifts every ban in force on the account; how many there were. */
  unban(accountId, reason = 'admin') {
    const result = this.statement(`UPDATE bans SET lifted_at = ?, lifted_reason = ? WHERE account_id = ? AND lifted_at IS NULL
      AND (expires_at IS NULL OR expires_at > ?)`).run(this.clock(), String(reason).slice(0, 200), accountId, this.clock());
    return Number(result.changes);
  }
  /** Bans in force, ending last first, with each account's names; `all` adds the ended and lifted ones. */
  listBans({ all = false } = {}) {
    return this.statement(`SELECT b.*, a.username, a.display_name FROM bans b JOIN accounts a ON a.account_id = b.account_id
      ${all ? '' : 'WHERE b.lifted_at IS NULL AND (b.expires_at IS NULL OR b.expires_at > ?)'} ORDER BY b.created_at DESC, b.rowid DESC LIMIT 200`)
      .all(...(all ? [] : [this.clock()])).map(row => ({ ...banRecord(row), username: row.username, displayName: row.display_name }));
  }
  /** Today's automatic bans this observer contributed to, including each member of a confirming pair. */
  reporterBansToday(reporterId) {
    const start = Date.parse(`${utcDay(this.clock())}T00:00:00.000Z`);
    return this.statement(`SELECT count(*) AS total FROM bans WHERE source = 'anticheat' AND created_at >= ? AND account_id <> ?
      AND (reporter_id = ? OR EXISTS (SELECT 1 FROM json_each(bans.details, '$.reporterIds') WHERE value = ?))`)
      .get(start, reporterId, reporterId, reporterId).total;
  }
  recordCheatReport({ matchId, reporterId, accusedId, check, verdict, action, details }) {
    const time = this.clock();
    this.statement(`INSERT INTO cheat_reports (match_id, reporter_id, accused_id, check_name, verdict, action, details, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(matchId, reporterId, accusedId, check, verdict, action, JSON.stringify(details), time);
    this.statement('DELETE FROM cheat_reports WHERE created_at < ?').run(time - CHEAT_REPORT_DAYS * 86400000);
  }
  /** Retries from one observer count once within an observation window; another observer is a separate confirmation. */
  hasCheatReport(matchId, reporterId, accusedId, check, verdict, since) {
    return Boolean(this.statement(`SELECT 1 FROM cheat_reports WHERE match_id = ? AND reporter_id = ? AND accused_id = ?
      AND check_name = ? AND verdict = ? AND created_at >= ? LIMIT 1`).get(matchId, reporterId, accusedId, check, verdict, since));
  }
  /** Recent distinct observers of the same movement check, using receipt time rather than a client-provided timestamp. */
  cheatReporters(matchId, accusedId, check, since) {
    return this.statement(`SELECT DISTINCT reporter_id FROM cheat_reports WHERE match_id = ? AND accused_id = ? AND check_name = ?
      AND verdict = 'cheat' AND created_at >= ? AND reporter_id <> accused_id`).all(matchId, accusedId, check, since)
      .map(row => row.reporter_id);
  }
  /** Anti-cheat reports of the last `days` days, newest first, with both players' names. */
  cheatReports(days) {
    return this.statement(`SELECT r.*, accused.username AS accused_name, reporter.username AS reporter_name FROM cheat_reports r
      JOIN accounts accused ON accused.account_id = r.accused_id JOIN accounts reporter ON reporter.account_id = r.reporter_id
      WHERE r.created_at >= ? ORDER BY r.created_at DESC LIMIT 500`).all(this.clock() - days * 86400000).map(row => ({
      matchId: row.match_id, reporter: row.reporter_name, accused: row.accused_name, check: row.check_name, verdict: row.verdict,
      action: row.action, details: JSON.parse(row.details), createdAt: row.created_at }));
  }
  /** A moderation event for the Discord webhook, sent by the running service (anti-cheat.js createDiscordNotifier). */
  queueModeration(kind, payload) {
    const time = this.clock();
    this.statement('INSERT INTO moderation_outbox (kind, payload, created_at) VALUES (?, ?, ?)').run(kind, JSON.stringify({ ...payload, time }), time);
    this.statement('DELETE FROM moderation_outbox WHERE created_at < ?').run(time - MODERATION_DAYS * 86400000);
  }
  /** Unsent events of the last day, oldest first: a Discord outage does not flood the channel with old news afterwards. */
  pendingModeration(limit = 10) {
    return this.statement('SELECT * FROM moderation_outbox WHERE sent_at IS NULL AND created_at > ? ORDER BY event_id LIMIT ?')
      .all(this.clock() - 86400000, limit).map(row => ({ id: row.event_id, kind: row.kind, payload: JSON.parse(row.payload) }));
  }
  markModerationSent(eventId) {
    this.statement('UPDATE moderation_outbox SET sent_at = ? WHERE event_id = ?').run(this.clock(), eventId);
  }

  /** Ranked data never comes from a launcher profile or the host's rewards event. */
  arenaStanding(accountId) {
    const rules = require('./arena').rules;
    const row = this.statement('SELECT * FROM arena_standings WHERE account_id = ?').get(accountId);
    return { ...rules.standing(row?.hype ?? 0), matches: row?.matches ?? 0, wins: row?.wins ?? 0,
      eliminations: row?.eliminations ?? 0 };
  }
  startArenaMatch(matchId, accountIds) {
    if (!/^[a-f0-9]{32}$/.test(matchId) || !Array.isArray(accountIds) || accountIds.length < 2 || accountIds.length > 100 ||
        accountIds.some(id => typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) || new Set(accountIds).size !== accountIds.length)
      throw new Error('Participants arène invalides.');
    const ids = [...accountIds].sort();
    return this.transaction(() => {
      const previous = this.statement('SELECT roster FROM arena_matches WHERE match_id = ?').get(matchId);
      if (previous) {
        if (JSON.stringify(JSON.parse(previous.roster).map(player => player.accountId)) !== JSON.stringify(ids))
          throw new Error('Participants arène modifiés.');
        return false;
      }
      if (this.accountsByIds(ids).length !== ids.length) throw new Error('Compte arène introuvable.');
      const roster = ids.map(accountId => ({ accountId, busFare: this.arenaStanding(accountId).busFare }));
      this.statement('INSERT INTO arena_matches (match_id, roster, started_at) VALUES (?, ?, ?)')
        .run(matchId, JSON.stringify(roster), this.clock());
      return true;
    });
  }
  /** A separately authenticated, trusted authority supplies facts. The VPS calculates every point, atomically once. */
  applyArenaResult(report) {
    const { validateResult, rules } = require('./arena');
    const canonical = validateResult(report), encoded = JSON.stringify(canonical);
    if (this.invalidArenaMatches.has(canonical.matchId)) throw new Error('Cette partie arène a été invalidée.');
    const digest = crypto.createHash('sha256').update(encoded).digest('hex');
    return this.transaction(() => {
      const match = this.statement('SELECT * FROM arena_matches WHERE match_id = ?').get(canonical.matchId);
      if (!match) throw new Error('Partie arène non enregistrée.');
      if (match.result_hash) {
        if (match.result_hash !== digest) throw new Error('Un autre résultat existe déjà pour cette partie.');
        return { applied: false, matchId: canonical.matchId };
      }
      if (match.status !== 'pending') throw new Error('Cette partie arène a été invalidée.');
      if (this.clock() - match.started_at > 86400000 || this.clock() < match.started_at)
        throw new Error('Résultat arène expiré.');
      const roster = JSON.parse(match.roster);
      if (JSON.stringify(roster.map(player => player.accountId)) !== JSON.stringify(canonical.results.map(player => player.accountId)))
        throw new Error('Le résultat ne correspond pas aux participants réservés.');
      const update = this.statement(`INSERT INTO arena_standings (account_id, hype, matches, wins, eliminations, updated_at)
        VALUES (?, ?, 1, ?, ?, ?) ON CONFLICT (account_id) DO UPDATE SET hype = excluded.hype,
        matches = matches + 1, wins = wins + excluded.wins, eliminations = eliminations + excluded.eliminations, updated_at = excluded.updated_at`);
      const time = new Date(this.clock()).toISOString();
      for (const [index, result] of canonical.results.entries()) {
        const earned = rules.score({ ...result, participants: roster.length }).earned;
        const hype = Math.max(0, Math.min(rules.MAX_HYPE, this.arenaStanding(result.accountId).hype + earned - roster[index].busFare));
        update.run(result.accountId, hype, result.placement === 1 ? 1 : 0, result.eliminations, time);
      }
      this.statement("UPDATE arena_matches SET result_hash = ?, results = ?, settled_at = ?, status = 'settled' WHERE match_id = ?")
        .run(digest, encoded, time, canonical.matchId);
      return { applied: true, matchId: canonical.matchId };
    });
  }
  abortArenaMatch(matchId) {
    for (const [id, time] of this.invalidArenaMatches) if (time < this.clock() - 86400000) this.invalidArenaMatches.delete(id);
    // Retain the rejection even if a transient storage error prevents the UPDATE.
    this.invalidArenaMatches.set(matchId, this.clock());
    const changed = this.statement("UPDATE arena_matches SET status = 'aborted' WHERE match_id = ? AND status = 'pending'").run(matchId).changes > 0;
    if (!changed && this.statement("SELECT 1 FROM arena_matches WHERE match_id = ? AND status = 'settled'").get(matchId))
      this.invalidArenaMatches.delete(matchId);
    return changed;
  }
  abortPendingArenaMatches() {
    // Called only when the coordinator starts, never by an admin connection.
    return this.statement("UPDATE arena_matches SET status = 'aborted' WHERE status = 'pending'").run().changes;
  }
  arenaHistory(accountId) {
    return this.statement(`SELECT match_id, results, settled_at FROM arena_matches
      WHERE results IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(arena_matches.roster) WHERE json_extract(value, '$.accountId') = ?)
      ORDER BY started_at DESC LIMIT 100`).all(accountId).map(row => ({ matchId: row.match_id, endedAt: row.settled_at,
        ...JSON.parse(row.results).results.find(player => player.accountId === accountId) }));
  }
  arenaLeaderboard() {
    return this.statement(`SELECT s.account_id, s.hype, s.wins, s.matches FROM arena_standings s
      JOIN accounts a ON a.account_id = s.account_id WHERE a.status = 'active'
      ORDER BY s.hype DESC, s.wins DESC, s.account_id LIMIT 100`).all().map((row, index) => ({
        accountId: row.account_id, hype: row.hype, wins: row.wins, matches: row.matches, rank: index + 1 }));
  }

  // ---- LateGame Arena: its own standings, the same scale as the Arena (Tools/Lobby/lategame.js)
  lateGameStanding(accountId, format) {
    const row = this.statement('SELECT * FROM lategame_standings WHERE account_id = ? AND format = ?').get(accountId, format);
    return { ...require('./lategame-rules').standing(format, row?.hype ?? 0), matches: row?.matches ?? 0, wins: row?.wins ?? 0, eliminations: row?.eliminations ?? 0 };
  }
  lateGameHype(accountId) {
    return { solo: this.lateGameStanding(accountId, 'solo').hype, duo: this.lateGameStanding(accountId, 'duo').hype };
  }
  /** `roster`: { accountId, team } of every starter. Records each one's fare now: a later division change does not alter this match's price. */
  startLateGameMatch({ matchId, format, hostId, planHash, seed, roster }) {
    if (!/^[a-f0-9]{32}$/.test(matchId) || !['solo', 'duo'].includes(format) || !/^[a-f0-9]{64}$/.test(planHash) ||
        !Array.isArray(roster) || roster.length < 2 || roster.length > 100 || roster.some(player => !/^[a-f0-9]{32}$/.test(player?.accountId ?? '')))
      throw new Error('Partie LateGame invalide.');
    const key = crypto.createHash('sha256').update([...roster.map(player => player.accountId)].sort().join(',')).digest('hex');
    // `network`: a salted fingerprint of the player's address for this service run (never the address itself).
    const entries = roster.map(({ accountId, team, network }) => ({ accountId, team, ...(typeof network === 'string' ? { network } : {}),
      busFare: this.lateGameStanding(accountId, format).busFare }));
    return this.statement(`INSERT INTO lategame_matches (match_id, format, host_id, plan_hash, seed, roster, roster_key, started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (match_id) DO NOTHING`)
      .run(matchId, format, hostId, planHash, seed, JSON.stringify(entries), key, this.clock()).changes > 0;
  }
  lateGameMatch(matchId) {
    const row = this.statement('SELECT * FROM lategame_matches WHERE match_id = ?').get(matchId);
    return row ? lateGameMatchRow(row) : null;
  }
  /** A participant's latest view of a pending match; a final report is never replaced by an earlier one. Every view is also
   *  logged with the time it arrived: the order of what each game saw is what the results are checked against. */
  recordLateGameReport(matchId, reporterId, report) {
    const match = this.lateGameMatch(matchId);
    // A player of the roster, or the match's host: a Linux match server hosts without being in the roster.
    if (!match || match.status !== 'pending' || (match.hostId !== reporterId && !match.roster.some(player => player.accountId === reporterId))) return false;
    const previous = this.statement('SELECT report FROM lategame_reports WHERE match_id = ? AND reporter_id = ?').get(matchId, reporterId);
    if (previous && JSON.parse(previous.report).final && !report.final) return false;
    const time = this.clock(), body = JSON.stringify(report);
    this.transaction(() => {
      this.statement(`INSERT INTO lategame_reports (match_id, reporter_id, report, received_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (match_id, reporter_id) DO UPDATE SET report = excluded.report, received_at = excluded.received_at`)
        .run(matchId, reporterId, body, time);
      const logged = this.statement('SELECT COUNT(*) AS count FROM lategame_report_log WHERE match_id = ? AND reporter_id = ?').get(matchId, reporterId).count;
      if (logged < LATEGAME_LOG_PER_REPORTER || report.final)
        this.statement('INSERT INTO lategame_report_log (match_id, reporter_id, report, received_at) VALUES (?, ?, ?, ?)').run(matchId, reporterId, body, time);
    });
    return true;
  }
  /** Every view of the match as it arrived, oldest first: { reporterId, report, receivedAt }. */
  lateGameReportLog(matchId) {
    return this.statement('SELECT reporter_id, report, received_at FROM lategame_report_log WHERE match_id = ? ORDER BY log_id').all(matchId)
      .map(row => ({ reporterId: row.reporter_id, report: JSON.parse(row.report), receivedAt: row.received_at }));
  }
  /** A participant who left a pending match before it was decided: the first departure counts. */
  recordLateGameDeparture(matchId, accountId, cause) {
    const match = this.lateGameMatch(matchId);
    if (!match || match.status !== 'pending' || !match.roster.some(player => player.accountId === accountId)) return false;
    return this.statement(`INSERT INTO lategame_departures (match_id, account_id, left_at, cause) VALUES (?, ?, ?, ?)
      ON CONFLICT (match_id, account_id) DO NOTHING`).run(matchId, accountId, this.clock(), cause).changes > 0;
  }
  /** Map(accountId → { leftAt, cause }). */
  lateGameDepartures(matchId) {
    return new Map(this.statement('SELECT account_id, left_at, cause FROM lategame_departures WHERE match_id = ?').all(matchId)
      .map(row => [row.account_id, { leftAt: row.left_at, cause: row.cause }]));
  }
  /** What disputes say about a host since `since`: the distinct guests whose view contradicted its table, and how many of its
   *  own tables could not exist. */
  lateGameDisputesAgainst(hostId, since) {
    const accusers = new Set();
    let impossibleTables = 0;
    for (const row of this.statement(`SELECT reason, evidence FROM lategame_matches WHERE host_id = ? AND status = 'disputed' AND started_at >= ?`).all(hostId, since)) {
      const evidence = row.evidence ? JSON.parse(row.evidence) : {};
      if (row.reason === 'impossible_table' || (row.reason === 'kill_before_landing' && evidence.reporter === hostId)) impossibleTables++;
      else if (['contradiction', 'kill_before_landing'].includes(row.reason))
        for (const reporter of evidence.objectors ?? [evidence.reporter]) if (reporter && reporter !== hostId) accusers.add(reporter);
    }
    return { accusers, impossibleTables };
  }
  lateGameReports(matchId) {
    return new Map(this.statement('SELECT reporter_id, report FROM lategame_reports WHERE match_id = ?').all(matchId)
      .map(row => [row.reporter_id, JSON.parse(row.report)]));
  }
  /** Writes a match's verdict and, when settled, every player's points in one transaction. A match is only ever decided once.
   *  Each result keeps the Hype it actually moved (`delta`, after the fare and the bounds), so an admin can take it back exactly. */
  closeLateGameMatch(matchId, { status, reason = null, results = [], flags = [], evidence = null, reporter = null, objectors }) {
    return this.transaction(() => {
      const match = this.lateGameMatch(matchId);
      if (!match || match.status !== 'pending') return false;
      const time = new Date(this.clock()).toISOString();
      let applied = results;
      if (status === 'settled') {
        const { MAX_HYPE } = require('./lategame-rules');
        const update = this.statement(`INSERT INTO lategame_standings (account_id, format, hype, matches, wins, eliminations, updated_at)
          VALUES (?, ?, ?, 1, ?, ?, ?) ON CONFLICT (account_id, format) DO UPDATE SET hype = excluded.hype, matches = matches + 1,
          wins = wins + excluded.wins, eliminations = eliminations + excluded.eliminations, updated_at = excluded.updated_at`);
        applied = results.map(result => {
          const fare = match.roster.find(player => player.accountId === result.accountId)?.busFare ?? 0;
          const before = this.lateGameStanding(result.accountId, match.format).hype;
          const hype = Math.max(0, Math.min(MAX_HYPE, before + result.earned - fare));
          update.run(result.accountId, match.format, hype, result.placement === 1 ? 1 : 0, result.kills, time);
          return { ...result, fare, delta: hype - before };
        });
      }
      const proof = evidence ?? (reporter || objectors ? { reporter, ...(objectors ? { objectors } : {}) } : null);
      this.statement('UPDATE lategame_matches SET status = ?, reason = ?, results = ?, settled_at = ?, flags = ?, evidence = ? WHERE match_id = ?')
        .run(status, reason, status === 'settled' ? JSON.stringify(applied) : null, time, JSON.stringify(flags ?? []),
          proof ? JSON.stringify(proof) : null, matchId);
      return true;
    });
  }
  /** Admin: takes a settled match's points back from everyone in it, once. Returns the results it reverted. */
  revertLateGameMatch(matchId) {
    return this.transaction(() => {
      const match = this.lateGameMatch(matchId);
      if (!match) fail('unknown_match');
      if (match.status !== 'settled' || match.revertedAt) return null;
      const { MAX_HYPE } = require('./lategame-rules'), time = new Date(this.clock()).toISOString();
      for (const result of match.results) {
        const before = this.lateGameStanding(result.accountId, match.format);
        // Matches settled before `delta` existed: their gain minus the fare they paid.
        const delta = Number.isInteger(result.delta) ? result.delta : result.earned - (result.fare ?? 0);
        this.statement(`UPDATE lategame_standings SET hype = ?, matches = max(0, matches - 1), wins = max(0, wins - ?),
          eliminations = max(0, eliminations - ?), updated_at = ? WHERE account_id = ? AND format = ?`)
          .run(Math.max(0, Math.min(MAX_HYPE, before.hype - delta)), result.placement === 1 ? 1 : 0, result.kills, time, result.accountId, match.format);
      }
      this.statement('UPDATE lategame_matches SET reverted_at = ? WHERE match_id = ?').run(time, matchId);
      return match.results;
    });
  }
  /** Admin: adds (or removes, when negative) Hype by hand, with the reason kept. Returns the new Hype. */
  adjustLateGameHype(accountId, format, points, reason) {
    if (!['solo', 'duo'].includes(format) || !Number.isSafeInteger(points) || points === 0 || Math.abs(points) > 100000) fail('invalid_adjustment');
    return this.transaction(() => {
      const { MAX_HYPE } = require('./lategame-rules'), time = this.clock();
      const hype = Math.max(0, Math.min(MAX_HYPE, this.lateGameStanding(accountId, format).hype + points));
      this.statement(`INSERT INTO lategame_standings (account_id, format, hype, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (account_id, format) DO UPDATE SET hype = excluded.hype, updated_at = excluded.updated_at`)
        .run(accountId, format, hype, new Date(time).toISOString());
      this.statement('INSERT INTO lategame_adjustments (account_id, format, points, reason, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(accountId, format, points, reason, time);
      return hype;
    });
  }
  /** Admin: LateGame matches started in the last `days`, newest first, with the pseudos of their host and players. */
  listLateGameMatches(days) {
    const names = new Map();
    const nameOf = accountId => {
      if (!names.has(accountId)) names.set(accountId, this.statement('SELECT display_name FROM accounts WHERE account_id = ?').get(accountId)?.display_name ?? accountId.slice(0, 8));
      return names.get(accountId);
    };
    return this.statement('SELECT * FROM lategame_matches WHERE started_at >= ? ORDER BY started_at DESC LIMIT 200').all(this.clock() - days * 86400000)
      .map(row => { const match = lateGameMatchRow(row); return { ...match, hostName: nameOf(match.hostId),
        players: match.roster.map(player => ({ ...player, name: nameOf(player.accountId) })) }; });
  }
  /** Admin: a match by its ID or the first characters of it. */
  findLateGameMatch(prefix) {
    const value = String(prefix ?? '').toLowerCase();
    if (!/^[a-f0-9]{6,32}$/.test(value)) fail('unknown_match');
    const rows = this.statement('SELECT * FROM lategame_matches WHERE match_id LIKE ? LIMIT 2').all(`${value}%`);
    if (rows.length !== 1) fail(rows.length ? 'ambiguous_match' : 'unknown_match');
    return lateGameMatchRow(rows[0]);
  }
  abortPendingLateGameMatches() {
    return this.statement("UPDATE lategame_matches SET status = 'aborted', reason = 'service_restart' WHERE status = 'pending'").run().changes;
  }
  lateGameHistory(accountId, format) {
    return this.statement(`SELECT match_id, results, settled_at FROM lategame_matches WHERE format = ? AND status = 'settled' AND reverted_at IS NULL
      AND EXISTS (SELECT 1 FROM json_each(lategame_matches.roster) WHERE json_extract(value, '$.accountId') = ?)
      ORDER BY started_at DESC LIMIT 100`).all(format, accountId).map(row => ({ matchId: row.match_id, endedAt: row.settled_at,
        ...JSON.parse(row.results).find(result => result.accountId === accountId) }));
  }
  lateGameLeaderboard(format) {
    return this.statement(`SELECT s.account_id, s.hype, s.wins, s.matches FROM lategame_standings s
      JOIN accounts a ON a.account_id = s.account_id WHERE a.status = 'active' AND s.format = ?
      ORDER BY s.hype DESC, s.wins DESC, s.account_id LIMIT 100`).all(format).map((row, index) => ({
        accountId: row.account_id, hype: row.hype, wins: row.wins, matches: row.matches, rank: index + 1 }));
  }

  /** The signed-in launcher shows every player's display name. Outfit visibility still follows game privacy. */
  launcherLeaderboard(viewer) {
    const { standing } = require('./lategame-rules');
    const rows = this.statement(`WITH ranked AS (
      SELECT s.*, a.display_name, row_number() OVER (PARTITION BY s.format ORDER BY s.hype DESC, s.wins DESC, s.account_id) AS rank
      FROM lategame_standings s JOIN accounts a ON a.account_id = s.account_id WHERE a.status = 'active'
    )
    -- The signed-in leaderboard shows the equipped portrait by default. Honour saved opt-outs.
    SELECT r.*, CASE WHEN p.account_id IS NULL THEN 0
      ELSE json_extract(p.value, '$.optOutOfPublicLeaderboards') END AS private
    FROM ranked r LEFT JOIN account_settings p ON p.account_id = r.account_id AND p.name = 'privacy'
    WHERE r.rank <= 100 OR r.account_id = ? ORDER BY r.rank`).all(viewer);
    const outfits = this.equippedCharacters(rows
      .filter(row => row.account_id === viewer || row.private === 0)
      .map(row => row.account_id));
    // LateGame Trio (until 2026-12-13) keeps its rows but no longer has a board.
    const boards = { solo: [], duo: [] };
    for (const row of rows) {
      if (!boards[row.format]) continue;
      const { division } = standing(row.format, row.hype);
      boards[row.format].push({ rank: row.rank, self: row.account_id === viewer,
        displayName: row.display_name, character: outfits.get(row.account_id) ?? null,
        division, hype: row.hype, wins: row.wins, matches: row.matches, eliminations: row.eliminations });
    }
    // Launchers before LateGame Duo read `trio` and refuse a reply without it: they show the Duo board under that tab.
    return { ...boards, trio: boards.duo };
  }

  /** Admin: queue a wallet credit without replacing a game profile cached by the running service. */
  grantVbucks(account, amount) {
    if (!Number.isSafeInteger(amount) || amount <= 0) fail('invalid_vbucks_amount');
    return this.transaction(() => {
      const value = String(account), key = nameKey(value);
      // A login name wins over another account's identical display name, matching the other admin commands.
      const row = this.statement(`SELECT account_id FROM accounts WHERE account_id = ? OR username_key = ? OR display_key = ?
        ORDER BY CASE WHEN account_id = ? THEN 0 WHEN username_key = ? THEN 1 ELSE 2 END LIMIT 1`).get(key, key, key, key, key);
      if (!row) fail('unknown_account');
      const core = this.gameProfile(row.account_id)?.common_core;
      const platform = String(core?.stats?.attributes?.current_mtx_platform || 'EpicPC').toLowerCase();
      const wallet = Object.values(core?.items || {}).find(item => typeof item?.templateId === 'string' &&
        item.templateId.toLowerCase().startsWith('currency:mtx') && ['shared', platform].includes(String(item.attributes?.platform).toLowerCase()));
      const balance = wallet?.quantity ?? 3000;
      if (!Number.isSafeInteger(balance) || balance < 0) fail('invalid_vbucks_amount');
      let capacity = Number.MAX_SAFE_INTEGER - balance;
      for (const pending of this.pendingVbucksGrants(row.account_id)) {
        if (pending.amount > capacity) fail('invalid_vbucks_amount');
        capacity -= pending.amount;
      }
      if (amount > capacity) fail('invalid_vbucks_amount');
      const grant = { grantId: crypto.randomUUID(), accountId: row.account_id, amount, createdAt: new Date(this.clock()).toISOString() };
      this.statement('INSERT INTO pending_vbucks_grants (grant_id, account_id, amount, created_at) VALUES (?, ?, ?, ?)')
        .run(grant.grantId, grant.accountId, amount, grant.createdAt);
      this.statement('UPDATE accounts SET locker_revision = locker_revision + 1, updated_at = ? WHERE account_id = ?')
        .run(grant.createdAt, grant.accountId);
      return grant;
    });
  }

  /** Whether every account, new ones included, gets the whole build (saturnfn-admin locker-all). */
  fullLockerForEveryone() {
    return this.statement("SELECT value FROM service_flags WHERE name = 'full_locker_for_everyone'").get()?.value === 1;
  }
  /** Admin: with `enabled`, the full locker for every current account (each gets its gift) and every new one. Turning it off
   *  only stops giving it to new accounts: nobody loses what they were given. Returns how many accounts received it now. */
  setFullLockerForEveryone(enabled) {
    return this.transaction(() => {
      this.statement(`INSERT INTO service_flags (name, value, updated_at) VALUES ('full_locker_for_everyone', ?, ?)
        ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
        .run(enabled ? 1 : 0, new Date(this.clock()).toISOString());
      if (!enabled) return 0;
      let granted = 0;
      for (const { account_id: accountId } of this.statement('SELECT account_id FROM accounts WHERE full_locker = 0 ORDER BY created_at').all())
        if (this.changeFullLocker(accountId, true)) granted++;
      return granted;
    });
  }

  /** Admin: the whole build for this account, or back to the base items plus the granted ones. */
  setFullLocker(username, full) {
    return this.transaction(() => this.changeFullLocker(this.accountIdOf(username), full));
  }
  changeFullLocker(accountId, full) {
    if (!this.db.isTransaction) throw new Error('Locker change requires a transaction');
    const enabled = full ? 1 : 0;
    if (this.statement('SELECT full_locker FROM accounts WHERE account_id = ?').get(accountId).full_locker === enabled) return false;
    const time = new Date(this.clock()).toISOString();
    this.statement('UPDATE accounts SET full_locker = ?, locker_revision = locker_revision + 1, updated_at = ? WHERE account_id = ?').run(enabled, time, accountId);
    if (enabled) {
      const excludedItems = this.statement('SELECT template FROM granted_items WHERE account_id = ? ORDER BY template').all(accountId).map(row => row.template);
      this.statement('INSERT INTO pending_locker_gifts (gift_id, account_id, excluded_items, created_at) VALUES (?, ?, ?, ?)')
        .run(crypto.randomUUID(), accountId, JSON.stringify(excludedItems), time);
    } else this.statement('DELETE FROM pending_locker_gifts WHERE account_id = ?').run(accountId);
    return true;
  }

  // Checkout journal. Production and local tests use independent databases.
  initStripeCheckouts() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS stripe_shop_checkouts (
        session_id TEXT PRIMARY KEY, reference TEXT UNIQUE NOT NULL,
        account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
        product TEXT NOT NULL CHECK (product IN ('full-locker','skeleton','rename-pack')),
        amount INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        event_id TEXT UNIQUE, payment_id TEXT UNIQUE, settled_at INTEGER,
        outcome TEXT CHECK (outcome IN ('granted','already_owned'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS stripe_shop_pending ON stripe_shop_checkouts(account_id) WHERE outcome IS NULL;
    `);
  }
  pendingStripeCheckout(accountId) {
    return this.statement('SELECT * FROM stripe_shop_checkouts WHERE account_id = ? AND outcome IS NULL').get(accountId);
  }
  stripeCheckout(sessionId) {
    return this.statement('SELECT * FROM stripe_shop_checkouts WHERE session_id = ?').get(sessionId);
  }
  discardStripeCheckout(sessionId) {
    this.statement('DELETE FROM stripe_shop_checkouts WHERE session_id = ? AND outcome IS NULL').run(sessionId);
  }
  stripeCheckoutError(accountId, template, product) {
    if (!this.accountsByIds([accountId]).length || this.activeBan(accountId)) return 'account_not_found';
    if (product === 'rename-pack') return null;
    const { fullLocker, items } = this.locker(accountId);
    if (fullLocker || (template && items.some(item => item.toLowerCase() === template.toLowerCase()))) return 'already_owned';
    return null;
  }
  recordStripeCheckout({ id, client_reference_id, amount_total, expires_at }, accountId, product, template) {
    return this.transaction(() => {
      const error = this.stripeCheckoutError(accountId, template, product);
      if (error) return error;
      if (this.pendingStripeCheckout(accountId)) return 'unavailable';
      this.statement(`INSERT INTO stripe_shop_checkouts (session_id, reference, account_id, product, amount, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(id, client_reference_id, accountId, product, amount_total, expires_at);
      return null;
    });
  }
  // A payment and its grant commit together. Never resolve a mutable display name a second time.
  settleStripeCheckout(sessionId, eventId, paymentId, template, bonus = []) {
    return this.transaction(() => {
      const order = this.stripeCheckout(sessionId);
      if (!order) return false;
      if (order.outcome) return order.payment_id === paymentId;
      let error = this.stripeCheckoutError(order.account_id, template, order.product);
      if (error === 'account_not_found') return false;
      if (!error) {
        if (order.product === 'rename-pack') {
          // Purchasing before the first rename preserves the free change.
          this.statement(`INSERT INTO rename_balances VALUES (?, 4)
            ON CONFLICT(account_id) DO UPDATE SET remaining = remaining + 3`).run(order.account_id);
        } else if (template) this.changeShopOwnership(order.account_id, [template, ...bonus], []);
        else this.changeFullLocker(order.account_id, true);
      } else if (bonus.length) {
        // Skeleton may have been acquired while the payment was pending.
        const { fullLocker, items } = this.locker(order.account_id);
        const missing = bonus.filter(id => !items.some(item => item.toLowerCase() === id.toLowerCase()));
        if (!fullLocker && missing.length) {
          this.changeShopOwnership(order.account_id, missing, []);
          error = null;
        }
      }
      this.statement(`UPDATE stripe_shop_checkouts SET event_id = ?, payment_id = ?, settled_at = ?, outcome = ?
        WHERE session_id = ?`).run(eventId, paymentId, this.clock(), error || 'granted', sessionId);
      return true;
    });
  }
  /** Admin: restores only the base cosmetics, including removal of individual grants and queued full-locker gifts. */
  resetLocker(username) {
    return this.transaction(() => {
      const accountId = this.accountIdOf(username);
      const { full_locker: full } = this.statement('SELECT full_locker FROM accounts WHERE account_id = ?').get(accountId);
      const removed = this.statement('DELETE FROM granted_items WHERE account_id = ?').run(accountId).changes;
      const gifts = this.statement('DELETE FROM pending_locker_gifts WHERE account_id = ?').run(accountId).changes;
      if (!full && !removed && !gifts) return false;
      this.statement('UPDATE accounts SET full_locker = 0, locker_revision = locker_revision + 1, updated_at = ? WHERE account_id = ?')
        .run(new Date(this.clock()).toISOString(), accountId);
      return true;
    });
  }
  /** Admin: gives items (Type:Id); returns the ones the account did not have yet. */
  grantItems(username, templates) {
    if (!templates.length || !templates.every(isTemplate)) fail('invalid_item');
    return this.transaction(() => {
      const accountId = this.accountIdOf(username), time = now();
      const insert = this.statement('INSERT INTO granted_items (account_id, template, granted_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
      const granted = [...new Set(templates)].filter(template => insert.run(accountId, template, time).changes > 0);
      if (granted.length) this.statement('UPDATE accounts SET locker_revision = locker_revision + 1 WHERE account_id = ?').run(accountId);
      return granted;
    });
  }
  /** Admin: takes granted items back; returns the ones the account had. Base items cannot be taken. */
  revokeItems(username, templates) {
    if (!templates.length || !templates.every(isTemplate)) fail('invalid_item');
    return this.transaction(() => {
      const accountId = this.accountIdOf(username);
      const remove = this.statement('DELETE FROM granted_items WHERE account_id = ? AND template = ?');
      const revoked = [...new Set(templates)].filter(template => remove.run(accountId, template).changes > 0);
      if (revoked.length) this.statement('UPDATE accounts SET locker_revision = locker_revision + 1 WHERE account_id = ?').run(accountId);
      return revoked;
    });
  }
  /** Admin: a new password hash; every open session of the account is closed. */
  setPassword(username, passwordHash) {
    return this.transaction(() => {
      const row = this.statement('SELECT account_id FROM accounts WHERE username_key = ?').get(nameKey(String(username)));
      if (!row) fail('unknown_account');
      this.statement('UPDATE accounts SET password_hash = ?, updated_at = ? WHERE account_id = ?').run(passwordHash, now(), row.account_id);
      this.statement('UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL').run(now(), row.account_id);
    });
  }
  setStatus(username, status) {
    if (!['active', 'disabled'].includes(status)) throw new Error('Statut inconnu.');
    return this.transaction(() => {
      const row = this.statement('SELECT account_id FROM accounts WHERE username_key = ?').get(nameKey(String(username)));
      if (!row) fail('unknown_account');
      this.statement('UPDATE accounts SET status = ?, updated_at = ? WHERE account_id = ?').run(status, now(), row.account_id);
      if (status === 'disabled') this.statement('UPDATE sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL').run(now(), row.account_id);
    });
  }
  listAccounts() {
    return this.statement('SELECT * FROM accounts ORDER BY created_at').all()
      .map(row => ({ ...publicAccount(row), status: row.status, createdAt: row.created_at, hostingBlocked: row.hosting_blocked === 1 }));
  }
  /** A consistent copy of the whole base, safe while the service runs. */
  backup(target) {
    if (fs.existsSync(target)) throw new Error(`${target} existe déjà.`);
    // Publish only complete, validated snapshots. Never replace an existing backup.
    const work = fs.mkdtempSync(path.join(path.dirname(target), '.snapshot-'));
    try {
      const file = path.join(work, 'accounts.db');
      this.statement('VACUUM INTO ?').run(file);
      fs.chmodSync(file, 0o600);
      const copy = new DatabaseSync(file, { readOnly: true });
      try {
        if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
            copy.prepare('PRAGMA foreign_key_check').get()) throw Error('Sauvegarde incohérente.');
      } finally { copy.close(); }
      fs.linkSync(file, target);
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
  }
}

module.exports = { AccountStore, AccountError, NAME_PATTERN, SESSION_TTL_MS, GAME_TOKEN_TTL_MS, validateUsername, validatePassword, validateDisplayName, normalizeInvite };

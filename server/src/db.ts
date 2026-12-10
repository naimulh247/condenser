import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';

fs.mkdirSync(config.dataDir, { recursive: true });

// Before the rename to Condenser the database was steam-cacher.db: move it (and its WAL files) once.
const dbPath = path.join(config.dataDir, 'condenser.db');
const legacyPath = path.join(config.dataDir, 'steam-cacher.db');
if (!fs.existsSync(dbPath) && fs.existsSync(legacyPath)) {
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(legacyPath + suffix)) fs.renameSync(legacyPath + suffix, dbPath + suffix);
  }
  console.log('Moved steam-cacher.db to condenser.db');
}

export const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS kv (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- Apps the user has ticked for caching.
  CREATE TABLE IF NOT EXISTS apps (
    app_id       INTEGER PRIMARY KEY,
    name         TEXT NOT NULL,
    selected     INTEGER NOT NULL DEFAULT 1,
    size_bytes   INTEGER,          -- sum of selected depot sizes, last plan
    status       TEXT NOT NULL DEFAULT 'pending', -- pending | queued | running | cached | outdated | error
    last_error   TEXT,
    checked_at   INTEGER,
    cached_at    INTEGER
  );

  -- Which manifest of each depot is known to be fully in the cache.
  CREATE TABLE IF NOT EXISTS depots (
    app_id      INTEGER NOT NULL,
    depot_id    INTEGER NOT NULL,
    manifest_id TEXT NOT NULL,
    size_bytes  INTEGER,
    cached_at   INTEGER NOT NULL,
    PRIMARY KEY (app_id, depot_id)
  );

  CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id      INTEGER NOT NULL,
    name        TEXT NOT NULL,
    reason      TEXT NOT NULL,
    status      TEXT NOT NULL,     -- running | done | up_to_date | error | cancelled
    started_at  INTEGER NOT NULL,
    finished_at INTEGER,
    bytes       INTEGER NOT NULL DEFAULT 0,
    chunks      INTEGER NOT NULL DEFAULT 0,
    hits        INTEGER NOT NULL DEFAULT 0,
    misses      INTEGER NOT NULL DEFAULT 0,
    error       TEXT
  );
`);

if (!(db.prepare('PRAGMA table_info(runs)').all() as { name: string }[]).some((c) => c.name === 'repeats')) {
  db.exec('ALTER TABLE runs ADD COLUMN repeats INTEGER NOT NULL DEFAULT 1');
}

export const kv = {
  get(key: string): string | undefined {
    const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  },
  set(key: string, value: string) {
    db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  },
  delete(key: string) {
    db.prepare('DELETE FROM kv WHERE key = ?').run(key);
  },
  getJson<T>(key: string, fallback: T): T {
    const v = this.get(key);
    if (!v) return fallback;
    try {
      return { ...fallback, ...JSON.parse(v) };
    } catch {
      return fallback;
    }
  },
  setJson(key: string, value: unknown) {
    this.set(key, JSON.stringify(value));
  },
};

export interface AppRow {
  app_id: number;
  name: string;
  selected: number;
  size_bytes: number | null;
  status: string;
  last_error: string | null;
  checked_at: number | null;
  cached_at: number | null;
}

export interface Settings {
  /** windows | macos | linux */
  os: string[];
  languages: string[];
  include32bit: boolean;
  concurrency: number;
  /** How long to keep metrics and Activity history. */
  retentionDays: number;
  /** Only run automatic prefills inside this daily window (server time). Manual "Download now" ignores it. */
  scheduleEnabled: boolean;
  scheduleStart: string; // "HH:MM"
  scheduleEnd: string; // "HH:MM"
  /** Prefill speed limit in Mbit/s; 0 = unlimited. */
  bandwidthMbps: number;
  /** Discord (or compatible) webhook for notices; empty = off. */
  discordWebhook: string;
  /** Optional public image URL used as the bot's picture on every message (Discord must be able to fetch it). */
  discordAvatarUrl: string;
  /** Which notice categories to send there. */
  notifyCategories: ('ready' | 'failed' | 'deleted')[];
}

export const defaultSettings: Settings = {
  os: ['windows'],
  languages: ['english'],
  include32bit: false,
  concurrency: 32,
  retentionDays: 90,
  scheduleEnabled: false,
  scheduleStart: '01:00',
  scheduleEnd: '07:00',
  bandwidthMbps: 0,
  discordWebhook: '',
  discordAvatarUrl: '',
  notifyCategories: ['ready', 'failed'],
};

export function getSettings(): Settings {
  return kv.getJson('settings', defaultSettings);
}

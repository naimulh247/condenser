import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, 'steam-cacher.db'));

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
}

export const defaultSettings: Settings = {
  os: ['windows'],
  languages: ['english'],
  include32bit: false,
  concurrency: 32,
};

export function getSettings(): Settings {
  return kv.getJson('settings', defaultSettings);
}

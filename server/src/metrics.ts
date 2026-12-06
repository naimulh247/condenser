/**
 * Long-term metrics, kept for `settings.retentionDays`.
 *
 *  metrics_minute  one row per minute: bytes from internet / to LAN / to prefill,
 *                  LAN hit+miss bytes, disk read/write. Fed by stats.ts (1s sampler).
 *  game_hourly     LAN hit/miss bytes per depot per hour. Fed by netcache.ts from the
 *                  LANCache log (so history import fills it too). Depot → game is
 *                  resolved at query time via depot_map.
 *
 * Old rows (and old Activity runs) are pruned hourly.
 */
import { db, getSettings } from './db.ts';

db.exec(`
  CREATE TABLE IF NOT EXISTS metrics_minute (
    ts         INTEGER PRIMARY KEY,   -- minute start, epoch ms
    internet   INTEGER NOT NULL DEFAULT 0,
    lan        INTEGER NOT NULL DEFAULT 0,
    prefill    INTEGER NOT NULL DEFAULT 0,
    hit_bytes  INTEGER NOT NULL DEFAULT 0,  -- LAN clients only
    miss_bytes INTEGER NOT NULL DEFAULT 0,
    disk_read  INTEGER NOT NULL DEFAULT 0,
    disk_write INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS game_hourly (
    hour       INTEGER NOT NULL,      -- hour start, epoch ms
    depot_id   INTEGER NOT NULL,
    hit_bytes  INTEGER NOT NULL DEFAULT 0,
    miss_bytes INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (hour, depot_id)
  );
`);

// ---------- writing ----------

export interface Sample {
  internet: number;
  lan: number;
  prefill: number;
  hitBytes: number;
  missBytes: number;
  diskRead: number;
  diskWrite: number;
}

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

let cur: (Sample & { ts: number }) | null = null;

const upsertMinute = db.prepare(
  `INSERT INTO metrics_minute (ts, internet, lan, prefill, hit_bytes, miss_bytes, disk_read, disk_write)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(ts) DO UPDATE SET internet = internet + excluded.internet, lan = lan + excluded.lan,
     prefill = prefill + excluded.prefill, hit_bytes = hit_bytes + excluded.hit_bytes,
     miss_bytes = miss_bytes + excluded.miss_bytes, disk_read = disk_read + excluded.disk_read,
     disk_write = disk_write + excluded.disk_write`,
);

/** Add one sampler tick's byte counts (not rates). */
export function recordSample(now: number, s: Sample) {
  const ts = now - (now % MINUTE);
  if (cur && cur.ts !== ts) flushMetrics();
  if (!cur) cur = { ts, internet: 0, lan: 0, prefill: 0, hitBytes: 0, missBytes: 0, diskRead: 0, diskWrite: 0 };
  for (const k of Object.keys(s) as (keyof Sample)[]) cur[k] += Math.round(s[k]);
}

export function flushMetrics() {
  if (!cur) return;
  const c = cur;
  cur = null;
  upsertMinute.run(c.ts, c.internet, c.lan, c.prefill, c.hitBytes, c.missBytes, c.diskRead, c.diskWrite);
}

const upsertGame = db.prepare(
  `INSERT INTO game_hourly (hour, depot_id, hit_bytes, miss_bytes) VALUES (?, ?, ?, ?)
   ON CONFLICT(hour, depot_id) DO UPDATE SET hit_bytes = hit_bytes + excluded.hit_bytes, miss_bytes = miss_bytes + excluded.miss_bytes`,
);

/** Call inside the caller's transaction. */
export function recordGameHour(hour: number, depotId: number, hit: number, miss: number) {
  upsertGame.run(hour, depotId, hit, miss);
}

export const hourOf = (t: number) => t - (t % HOUR);

// ---------- retention ----------

export function prune() {
  const cutoff = Date.now() - getSettings().retentionDays * DAY;
  db.prepare('DELETE FROM metrics_minute WHERE ts < ?').run(cutoff);
  db.prepare('DELETE FROM game_hourly WHERE hour < ?').run(cutoff);
  db.prepare("DELETE FROM runs WHERE started_at < ? AND status != 'running'").run(cutoff);
}

export function startMetrics() {
  prune();
  setInterval(prune, HOUR).unref();
}

// ---------- queries ----------

export const RANGES = {
  '24h': { span: DAY, bucket: HOUR },
  '7d': { span: 7 * DAY, bucket: 6 * HOUR },
  '30d': { span: 30 * DAY, bucket: DAY },
  '90d': { span: 90 * DAY, bucket: DAY },
  '365d': { span: 365 * DAY, bucket: 7 * DAY },
} as const;
export type RangeKey = keyof typeof RANGES;

/** Buckets align to the server's local midnight (set TZ in .env). */
function spec(range: RangeKey) {
  const { span, bucket } = RANGES[range];
  const tz = -new Date().getTimezoneOffset() * MINUTE;
  const now = Date.now();
  const align = (t: number) => Math.floor((t + tz) / bucket) * bucket - tz;
  const last = align(now);
  const count = Math.ceil(span / bucket);
  const first = last - (count - 1) * bucket;
  return { bucket, tz, first, count };
}

export function metricsHistory(range: RangeKey) {
  flushMetrics(); // include the current minute
  const { bucket, tz, first, count } = spec(range);
  const rows = db.prepare(
    `SELECT CAST((ts + ?) / ? AS INTEGER) * ? - ? AS t, SUM(internet) AS internet, SUM(lan) AS lan, SUM(prefill) AS prefill,
            SUM(hit_bytes) AS hitBytes, SUM(miss_bytes) AS missBytes, SUM(disk_read) AS diskRead, SUM(disk_write) AS diskWrite
     FROM metrics_minute WHERE ts >= ? GROUP BY t`,
  ).all(tz, bucket, bucket, tz, first) as unknown as ({ t: number } & Sample)[];
  // Match by bucket index (robust to float/int differences in bound parameters).
  const byIdx = new Map(rows.map((r) => [Math.round((Number(r.t) - first) / bucket), r]));
  const empty: Sample = { internet: 0, lan: 0, prefill: 0, hitBytes: 0, missBytes: 0, diskRead: 0, diskWrite: 0 };

  // LAN hit/miss comes from the log-derived per-game table: it includes history imported
  // from LANCache's log, so the chart isn't empty on day one. (Hour granularity.)
  const lanRows = db.prepare(
    `SELECT CAST((hour + ?) / ? AS INTEGER) * ? - ? AS t, SUM(hit_bytes) AS hitBytes, SUM(miss_bytes) AS missBytes
     FROM game_hourly WHERE hour >= ? GROUP BY t`,
  ).all(tz, bucket, bucket, tz, first - (first % HOUR)) as unknown as { t: number; hitBytes: number; missBytes: number }[];
  const lanByIdx = new Map(lanRows.map((r) => [Math.round((Number(r.t) - first) / bucket), r]));

  const points = Array.from({ length: count }, (_, i) => {
    const t = first + i * bucket;
    const { t: _t, ...r } = byIdx.get(i) ?? { t, ...empty };
    const lan = lanByIdx.get(i);
    const hitBytes = lan?.hitBytes ?? 0;
    const missBytes = lan?.missBytes ?? 0;
    return { t, ...r, hitBytes, missBytes, lan: hitBytes + missBytes };
  });
  const totals = points.reduce(
    (a, p) => {
      for (const k of Object.keys(empty) as (keyof Sample)[]) a[k] += p[k];
      return a;
    },
    { ...empty },
  );
  const oldest = (
    db.prepare('SELECT MIN(t) AS t FROM (SELECT MIN(ts) AS t FROM metrics_minute UNION ALL SELECT MIN(hour) FROM game_hourly)').get() as {
      t: number | null;
    }
  ).t;
  return { range, bucketMs: bucket, points, totals, oldest, retentionDays: getSettings().retentionDays };
}

export function topGames(range: RangeKey, limit = 20) {
  const { bucket, tz, first, count } = spec(range);
  const games = db.prepare(
    `SELECT m.app_id AS appId, MAX(m.app_name) AS name, SUM(g.hit_bytes) AS hitBytes, SUM(g.miss_bytes) AS missBytes,
            MAX(g.hour) AS lastHour, COALESCE(MAX(a.selected), 0) AS autoUpdated
     FROM game_hourly g
     JOIN depot_map m USING (depot_id)
     LEFT JOIN apps a ON a.app_id = m.app_id
     WHERE g.hour >= ? AND m.app_id IS NOT NULL
     GROUP BY m.app_id
     HAVING SUM(g.hit_bytes + g.miss_bytes) > 0
     ORDER BY SUM(g.hit_bytes) DESC, SUM(g.miss_bytes) DESC
     LIMIT ?`,
  ).all(first, limit) as { appId: number; name: string | null; hitBytes: number; missBytes: number; lastHour: number; autoUpdated: number }[];

  // Per-bucket served bytes for sparklines.
  const series = new Map<number, number[]>(games.map((g) => [g.appId, new Array(count).fill(0)]));
  if (games.length) {
    const rows = db.prepare(
      `SELECT m.app_id AS appId, CAST((g.hour + ?) / ? AS INTEGER) * ? - ? AS t, SUM(g.hit_bytes + g.miss_bytes) AS bytes
       FROM game_hourly g JOIN depot_map m USING (depot_id)
       WHERE g.hour >= ? AND m.app_id IN (${games.map(() => '?').join(',')})
       GROUP BY m.app_id, t`,
    ).all(tz, bucket, bucket, tz, first, ...games.map((g) => g.appId)) as { appId: number; t: number; bytes: number }[];
    for (const r of rows) {
      const i = Math.round((r.t - first) / bucket);
      const s = series.get(r.appId);
      if (s && i >= 0 && i < count) s[i] = r.bytes;
    }
  }

  const unmatched = db.prepare(
    `SELECT COALESCE(SUM(g.hit_bytes), 0) AS hitBytes, COALESCE(SUM(g.miss_bytes), 0) AS missBytes
     FROM game_hourly g LEFT JOIN depot_map m USING (depot_id)
     WHERE g.hour >= ? AND m.app_id IS NULL`,
  ).get(first) as { hitBytes: number; missBytes: number };

  return {
    range,
    games: games.map((g) => ({
      ...g,
      name: g.name ?? `App ${g.appId}`,
      autoUpdated: !!g.autoUpdated,
      lastSeen: Math.min(Date.now(), g.lastHour + HOUR),
      series: series.get(g.appId)!,
    })),
    unmatched,
  };
}

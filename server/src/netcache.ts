/**
 * Network cache tracker: which games LAN clients pulled through LANCache,
 * including ones never prefilled from the UI.
 *
 * Source: LANCache's access log ("cachelog" format). Each Steam chunk request
 * names its depot, so we aggregate client traffic per depot, then map depots
 * to apps via PICS:
 *   1. every depot listed by an app you own (one batched lookup, refreshed daily)
 *   2. for anything left, nearby app IDs (depots are usually appid+N) — only
 *      accepted when that app's appinfo actually lists the depot
 *   3. otherwise "unknown" (retried daily)
 *
 * Prefill traffic is excluded: it carries a marker Referer (logged by
 * LANCache), and older lines are recognised by the container's own subnet.
 *
 * The log offset is saved in the same transaction as the counters, so a
 * restart resumes exactly where it stopped — nothing counted twice or lost.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Readable } from 'node:stream';
import { config } from './config.ts';
import { db, kv } from './db.ts';
import { bus } from './events.ts';
import { hourOf, recordGameHour } from './metrics.ts';
import { PREFILL_REFERER } from './prefill.ts';
import { steam } from './steam.ts';

db.exec(`
  -- Bytes LAN clients pulled per depot (prefill excluded).
  CREATE TABLE IF NOT EXISTS depot_traffic (
    depot_id   INTEGER PRIMARY KEY,
    hit_bytes  INTEGER NOT NULL DEFAULT 0,  -- served from cache
    miss_bytes INTEGER NOT NULL DEFAULT 0,  -- fetched from Steam (and stored)
    first_seen INTEGER NOT NULL,
    last_seen  INTEGER NOT NULL,
    clients    TEXT NOT NULL DEFAULT '[]'   -- JSON array of client IPs
  );

  -- depot → app. app_id NULL = looked up, couldn't identify.
  CREATE TABLE IF NOT EXISTS depot_map (
    depot_id     INTEGER PRIMARY KEY,
    app_id       INTEGER,
    app_name     TEXT,
    looked_up_at INTEGER NOT NULL
  );
`);

// ---------- log parsing ----------

// [steam] 192.168.1.20 / - - - [05/Dec/2026:10:00:00 +0000] "GET /depot/123/chunk/abc HTTP/1.1" 200 1048576 "-" "Valve/Steam HTTP Client 1.0" "MISS" "…" "-"
const LINE_RE =
  /^\[(\S+)\] (\S+) \/ \S+ - \S+ \[([^\]]+)\] "(?:GET|HEAD) \/depot\/(\d+)\/chunk\/\S* [^"]*" (\d{3}) (\d+) "([^"]*)" "[^"]*" "([^"]*)"/;
const HIT = new Set(['HIT', 'STALE', 'UPDATING', 'REVALIDATED']);
const MISS = new Set(['MISS', 'EXPIRED', 'BYPASS']);
const MONTHS: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

/** "05/Dec/2026:10:00:00 +0000" → epoch ms */
function parseTime(s: string): number {
  const m = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(s);
  if (!m) return Date.now();
  const utc = Date.UTC(+m[3], MONTHS[m[2]] ?? 0, +m[1], +m[4], +m[5], +m[6]);
  const offset = (+m[8] * 60 + +m[9]) * 60_000 * (m[7] === '+' ? 1 : -1);
  return utc - offset;
}

// The container's own IPv4 subnets: catches prefill lines logged before the
// Referer marker existed (the compose network keeps its subnet across restarts).
const ownNets = Object.values(os.networkInterfaces())
  .flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal && i.cidr)
  .map((i) => {
    const bits = Number(i!.cidr!.split('/')[1]);
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return { net: (ipToInt(i!.address) & mask) >>> 0, mask };
  });

function ipToInt(ip: string): number {
  const p = ip.split('.').map(Number);
  return p.length === 4 && p.every((n) => n >= 0 && n <= 255) ? ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0 : -1;
}

function isPrefill(addr: string, referer: string): boolean {
  if (referer === PREFILL_REFERER) return true;
  const n = ipToInt(addr);
  return n >= 0 && ownNets.some((o) => ((n & o.mask) >>> 0) === o.net);
}

// ---------- in-memory aggregation, flushed to SQLite ----------

interface Agg {
  hit: number;
  miss: number;
  first: number;
  last: number;
  clients: Set<string>;
}

let pending = new Map<number, Agg>();
/** "hour:depot" → per-hour bytes, for the Top games chart. */
let pendingHours = new Map<string, { hour: number; depot: number; hit: number; miss: number }>();

function onLine(line: string) {
  const m = LINE_RE.exec(line);
  if (!m || m[1] !== 'steam') return;
  const [, , addr, time, depot, status, bytes, referer, cache] = m;
  if (status !== '200' && status !== '206') return;
  const hit = HIT.has(cache);
  if (!hit && !MISS.has(cache)) return;
  if (isPrefill(addr, referer)) return;

  const depotId = Number(depot);
  const t = parseTime(time);
  let a = pending.get(depotId);
  if (!a) pending.set(depotId, (a = { hit: 0, miss: 0, first: t, last: t, clients: new Set() }));
  if (hit) a.hit += Number(bytes);
  else a.miss += Number(bytes);
  if (t < a.first) a.first = t;
  if (t > a.last) a.last = t;
  if (a.clients.size < 50) a.clients.add(addr);

  const hour = hourOf(t);
  const key = `${hour}:${depotId}`;
  let h = pendingHours.get(key);
  if (!h) pendingHours.set(key, (h = { hour, depot: depotId, hit: 0, miss: 0 }));
  if (hit) h.hit += Number(bytes);
  else h.miss += Number(bytes);
}

interface LogState {
  ino: number;
  offset: number;
}

/** Write pending counters (and the log position they correspond to) atomically. Returns new depot IDs. */
function flush(state: LogState | null): number[] {
  const batch = pending;
  const hours = pendingHours;
  pending = new Map();
  pendingHours = new Map();
  const fresh: number[] = [];
  if (!batch.size && !state) return fresh;

  const get = db.prepare('SELECT clients FROM depot_traffic WHERE depot_id = ?');
  const insert = db.prepare(
    'INSERT INTO depot_traffic (depot_id, hit_bytes, miss_bytes, first_seen, last_seen, clients) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const update = db.prepare(
    `UPDATE depot_traffic SET hit_bytes = hit_bytes + ?, miss_bytes = miss_bytes + ?,
       first_seen = MIN(first_seen, ?), last_seen = MAX(last_seen, ?), clients = ? WHERE depot_id = ?`,
  );

  db.exec('BEGIN');
  try {
    for (const [depotId, a] of batch) {
      const row = get.get(depotId) as { clients: string } | undefined;
      if (!row) {
        insert.run(depotId, a.hit, a.miss, a.first, a.last, JSON.stringify([...a.clients]));
        fresh.push(depotId);
      } else {
        const clients = new Set<string>(JSON.parse(row.clients));
        for (const c of a.clients) if (clients.size < 50) clients.add(c);
        update.run(a.hit, a.miss, a.first, a.last, JSON.stringify([...clients]), depotId);
      }
    }
    for (const h of hours.values()) recordGameHour(h.hour, h.depot, h.hit, h.miss);
    if (state) kv.setJson('netcache.log', state);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    // Put the batch back so it's retried with the next flush (offset wasn't saved either).
    for (const [k, v] of batch) if (!pending.has(k)) pending.set(k, v);
    for (const [k, v] of hours) if (!pendingHours.has(k)) pendingHours.set(k, v);
    throw err;
  }
  return fresh;
}

// ---------- reading the log ----------

/** Feed complete lines from `stream`; resolves with the bytes consumed up to the last newline. */
async function scan(stream: Readable): Promise<number> {
  let rest = '';
  let consumed = 0;
  for await (const chunk of stream) {
    const text = rest + (chunk as Buffer).toString('utf8');
    const lines = text.split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      consumed += Buffer.byteLength(line) + 1;
      onLine(line);
    }
  }
  return consumed;
}

function rotatedFiles(current: string): string[] {
  const dir = path.dirname(current);
  const base = path.basename(current);
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(`${base}.`))
      .map((f) => path.join(dir, f))
      .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs); // oldest first
  } catch {
    return [];
  }
}

function open(file: string, start = 0): Readable {
  const s = fs.createReadStream(file, { start });
  return file.endsWith('.gz') ? s.pipe(zlib.createGunzip()) : s;
}

export const netcacheStatus = {
  phase: 'idle' as 'idle' | 'backfilling' | 'tailing' | 'no-log',
  lastError: null as string | null,
};

let reading = false;

async function readLog() {
  if (reading) return;
  reading = true;
  const file = config.lancacheLogPath;
  try {
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      netcacheStatus.phase = 'no-log';
      return;
    }
    const state = kv.get('netcache.log') ? kv.getJson<LogState>('netcache.log', { ino: 0, offset: 0 }) : null;

    if (!state) {
      // First run: import history (rotated files, then the live file).
      netcacheStatus.phase = 'backfilling';
      bus.log('info', 'Scanning LANCache history for games your PCs already cached…');
      for (const f of rotatedFiles(file)) await scan(open(f)).catch(() => 0);
      const consumed = await scan(open(file));
      const fresh = flush({ ino: st.ino, offset: consumed });
      bus.log('info', `LANCache history scanned: ${fresh.length} depot(s) found`);
      void resolveDepots();
      return;
    }

    netcacheStatus.phase = 'tailing';
    let { ino, offset } = state;
    if (st.ino !== ino) {
      // Rotated: finish the old file (now renamed, same inode) before starting the new one.
      const old = rotatedFiles(file).find((f) => !f.endsWith('.gz') && fs.statSync(f).ino === ino);
      if (old) await scan(open(old, offset)).catch(() => 0);
      ino = st.ino;
      offset = 0;
    } else if (st.size < offset) {
      offset = 0; // truncated
    }
    if (st.size > offset) offset += await scan(open(file, offset));

    const fresh = flush({ ino, offset });
    if (fresh.length) void resolveDepots();
  } catch (err) {
    netcacheStatus.lastError = (err as Error).message;
    bus.log('warn', `Network cache tracker: ${(err as Error).message}`);
  } finally {
    reading = false;
  }
}

// ---------- depot → app resolution ----------

interface DepotInfo {
  depotfromapp?: string;
}
interface AppInfo {
  common?: { name?: string; type?: string; parent?: string };
  depots?: Record<string, DepotInfo | unknown>;
}

let resolving = false;

function tx(fn: () => void) {
  db.exec('BEGIN');
  try {
    fn();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

async function productInfo(appIds: number[]): Promise<Record<number, AppInfo>> {
  const out: Record<number, AppInfo> = {};
  for (let i = 0; i < appIds.length; i += 100) {
    const res = await steam.client.getProductInfo(appIds.slice(i, i + 100), [], true);
    for (const [id, a] of Object.entries(res.apps)) if (a.appinfo) out[Number(id)] = a.appinfo as AppInfo;
  }
  return out;
}

const depotIds = (info: AppInfo) =>
  Object.entries(info.depots ?? {})
    .filter(([k, d]) => /^\d+$/.test(k) && typeof d === 'object' && d && !(d as DepotInfo).depotfromapp)
    .map(([k]) => Number(k));

async function resolveDepots() {
  if (resolving || !steam.isOnline()) return;
  resolving = true;
  try {
    const dayAgo = Date.now() - 86_400_000;
    const unresolved = () =>
      (
        db.prepare(
          `SELECT t.depot_id FROM depot_traffic t LEFT JOIN depot_map m USING (depot_id)
           WHERE m.depot_id IS NULL OR (m.app_id IS NULL AND m.looked_up_at < ?)`,
        ).all(dayAgo) as { depot_id: number }[]
      ).map((r) => r.depot_id);

    let todo = unresolved();
    if (!todo.length) return;

    const upsert = db.prepare(
      `INSERT INTO depot_map (depot_id, app_id, app_name, looked_up_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(depot_id) DO UPDATE SET app_id = excluded.app_id, app_name = excluded.app_name, looked_up_at = excluded.looked_up_at`,
    );
    const now = Date.now();
    let mapped = 0;

    // 1. Every depot of every owned app (at most once a day).
    if (Number(kv.get('netcache.ownedMapAt') ?? 0) < dayAgo) {
      const owned = await steam.ownedApps();
      const infos = await productInfo(owned.map((o) => o.appid));
      tx(() => {
        for (const [id, info] of Object.entries(infos)) {
          for (const d of depotIds(info)) upsert.run(d, Number(id), info.common?.name ?? null, now);
        }
      });
      kv.set('netcache.ownedMapAt', String(now));
      todo = unresolved();
    }

    // 2. Nearby app IDs, confirmed against their depot lists. DLC → parent game.
    if (todo.length) {
      const candidates = [...new Set(todo.flatMap((d) => [d, d - 1, d - 2, d - 3]))].filter((n) => n > 0);
      const infos = await productInfo(candidates);
      const found = new Map<number, number>();
      for (const d of todo) {
        for (const c of [d - 1, d, d - 2, d - 3]) {
          if (infos[c] && depotIds(infos[c]).includes(d)) {
            found.set(d, c);
            break;
          }
        }
      }
      const parents = [...new Set([...found.values()].map((c) => Number(infos[c].common?.parent ?? 0)).filter(Boolean))];
      const parentInfo = parents.length ? await productInfo(parents) : {};

      tx(() => {
        for (const d of todo) {
          const c = found.get(d);
          if (c === undefined) {
            upsert.run(d, null, null, now);
            continue;
          }
          const parent = Number(infos[c].common?.parent ?? 0);
          const isDlc = infos[c].common?.type?.toLowerCase() === 'dlc';
          const appId = isDlc && parent ? parent : c;
          const name = (isDlc && parent ? parentInfo[parent]?.common?.name : infos[c].common?.name) ?? null;
          upsert.run(d, appId, name, now);
          mapped++;
        }
      });
    }

    if (mapped || todo.length === 0) bus.publish({ type: 'apps', data: {} });
  } catch (err) {
    netcacheStatus.lastError = (err as Error).message;
    bus.log('warn', `Couldn't identify some cached depots: ${(err as Error).message}`);
  } finally {
    resolving = false;
  }
}

// ---------- queries ----------

export interface NetworkApp {
  appId: number;
  name: string | null;
  servedBytes: number;
  storedBytes: number;
  clients: number;
  firstSeen: number;
  lastSeen: number;
}

export function networkApps(): Map<number, NetworkApp> {
  const rows = db.prepare(
    `SELECT m.app_id AS appId, MAX(m.app_name) AS name,
            SUM(t.hit_bytes + t.miss_bytes) AS servedBytes, SUM(t.miss_bytes) AS storedBytes,
            MIN(t.first_seen) AS firstSeen, MAX(t.last_seen) AS lastSeen,
            json_group_array(t.clients) AS clientLists
     FROM depot_traffic t JOIN depot_map m USING (depot_id)
     WHERE m.app_id IS NOT NULL
     GROUP BY m.app_id`,
  ).all() as (Omit<NetworkApp, 'clients'> & { clientLists: string })[];

  return new Map(
    rows.map(({ clientLists, ...r }) => {
      const ips = new Set<string>();
      for (const list of JSON.parse(clientLists) as string[]) for (const ip of JSON.parse(list) as string[]) ips.add(ip);
      return [r.appId, { ...r, clients: ips.size }];
    }),
  );
}

/** Depots clients pulled that we couldn't attribute to a game. */
export function unknownNetworkDepots() {
  return db.prepare(
    `SELECT COUNT(*) AS depots, COALESCE(SUM(t.hit_bytes + t.miss_bytes), 0) AS servedBytes,
            COALESCE(SUM(t.miss_bytes), 0) AS storedBytes
     FROM depot_traffic t LEFT JOIN depot_map m USING (depot_id)
     WHERE m.app_id IS NULL`,
  ).get() as { depots: number; servedBytes: number; storedBytes: number };
}

export function startNetcache() {
  void readLog();
  setInterval(() => void readLog(), 5_000).unref();
  setInterval(() => void resolveDepots(), 60_000).unref();
  steam.client.on('loggedOn', () => setTimeout(() => void resolveDepots(), 10_000));
}

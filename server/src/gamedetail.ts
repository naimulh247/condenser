/** Everything Condenser knows about one game, for the detail panel. */
import { db } from './db.ts';
import { customName } from './clients.ts';
import { steam } from './steam.ts';

const DAY = 86_400_000;

interface DepotRow {
  depotId: number;
  cachedManifest: string | null;
  cachedAt: number | null;
  sizeBytes: number | null;
  servedBytes: number;
  storedBytes: number;
  clients: string[];
  lastSeen: number | null;
  currentManifest?: string | null;
  upToDate?: boolean | null;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

export async function gameDetail(appId: number) {
  const app = db.prepare('SELECT * FROM apps WHERE app_id = ?').get(appId) as Record<string, unknown> | undefined;
  const mapped = db.prepare('SELECT depot_id, app_name FROM depot_map WHERE app_id = ?').all(appId) as { depot_id: number; app_name: string | null }[];
  const cached = db.prepare('SELECT depot_id, manifest_id, size_bytes, cached_at FROM depots WHERE app_id = ?').all(appId) as {
    depot_id: number;
    manifest_id: string;
    size_bytes: number | null;
    cached_at: number;
  }[];

  const ids = new Set([...mapped.map((m) => m.depot_id), ...cached.map((c) => c.depot_id)]);
  const traffic = ids.size
    ? (db.prepare(
        `SELECT depot_id, hit_bytes, miss_bytes, last_seen, clients FROM depot_traffic WHERE depot_id IN (${[...ids].map(() => '?').join(',')})`,
      ).all(...ids) as { depot_id: number; hit_bytes: number; miss_bytes: number; last_seen: number; clients: string }[])
    : [];

  const depots = new Map<number, DepotRow>();
  const row = (id: number) => {
    let d = depots.get(id);
    if (!d) {
      d = { depotId: id, cachedManifest: null, cachedAt: null, sizeBytes: null, servedBytes: 0, storedBytes: 0, clients: [], lastSeen: null };
      depots.set(id, d);
    }
    return d;
  };
  for (const c of cached) Object.assign(row(c.depot_id), { cachedManifest: c.manifest_id, cachedAt: c.cached_at, sizeBytes: c.size_bytes });
  for (const t of traffic) {
    Object.assign(row(t.depot_id), {
      servedBytes: t.hit_bytes + t.miss_bytes,
      storedBytes: t.miss_bytes,
      clients: JSON.parse(t.clients) as string[],
      lastSeen: t.last_seen,
    });
  }

  // Current build from Steam (best effort, short timeout).
  let name = (app?.name as string | undefined) ?? mapped.find((m) => m.app_name)?.app_name ?? `App ${appId}`;
  let steamChecked = false;
  if (steam.isOnline()) {
    const info = await withTimeout(steam.client.getProductInfo([appId], [], true).catch(() => null), 8000);
    const appinfo = info?.apps[appId]?.appinfo as
      | { common?: { name?: string }; depots?: Record<string, { manifests?: { public?: string | { gid: string } } }> }
      | undefined;
    if (appinfo) {
      steamChecked = true;
      name = appinfo.common?.name ?? name;
      for (const [k, d] of Object.entries(appinfo.depots ?? {})) {
        const pub = d?.manifests?.public;
        if (!/^\d+$/.test(k) || !pub || !depots.has(Number(k))) continue; // only parts we have or have seen
        const gid = typeof pub === 'string' ? pub : pub.gid;
        const r = row(Number(k));
        r.currentManifest = gid;
        r.upToDate = r.cachedManifest ? r.cachedManifest === gid : null;
      }
    }
  }

  // Daily bytes served to PCs, last 30 days (local days).
  const tz = -new Date().getTimezoneOffset() * 60_000;
  const today = Math.floor((Date.now() + tz) / DAY) * DAY - tz;
  const first = today - 29 * DAY;
  const trend = new Array(30).fill(0) as number[];
  if (ids.size) {
    const rows = db.prepare(
      `SELECT CAST((hour + ?) / ? AS INTEGER) AS d, SUM(hit_bytes) AS hit, SUM(miss_bytes) AS miss
       FROM game_hourly WHERE hour >= ? AND depot_id IN (${[...ids].map(() => '?').join(',')}) GROUP BY d`,
    ).all(tz, DAY, first, ...ids) as { d: number; hit: number; miss: number }[];
    for (const r of rows) {
      const i = Math.round((Number(r.d) * DAY - tz - first) / DAY);
      if (i >= 0 && i < 30) trend[i] += r.hit + r.miss;
    }
  }

  const clients = new Set<string>(); // PCs that downloaded any part of it
  for (const d of depots.values()) for (const ip of d.clients) clients.add(ip);

  const runs = db.prepare('SELECT * FROM runs WHERE app_id = ? ORDER BY id DESC LIMIT 10').all(appId);

  const list = [...depots.values()].sort((a, b) => (b.servedBytes || b.sizeBytes || 0) - (a.servedBytes || a.sizeBytes || 0));
  return {
    appId,
    name,
    app: app
      ? {
          selected: !!app.selected,
          status: app.status,
          sizeBytes: app.size_bytes,
          lastError: app.last_error,
          checkedAt: app.checked_at,
          cachedAt: app.cached_at,
        }
      : null,
    steamChecked,
    depots: list,
    totals: {
      servedBytes: list.reduce((s, d) => s + d.servedBytes, 0),
      storedBytes: list.reduce((s, d) => s + d.storedBytes, 0),
      outdated: list.filter((d) => d.upToDate === false).length,
    },
    clients: [...clients].map((ip) => ({ ip, name: customName(ip) })),
    trend: { first, days: trend },
    runs,
  };
}

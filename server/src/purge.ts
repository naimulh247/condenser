/**
 * Purge a game from LANCache: delete its chunk files from the nginx cache.
 *
 * LANCache has no purge API, but its cache layout is deterministic:
 *   key  = "steam" + "/depot/<depot>/chunk/<sha>" + "bytes=<start>-<end>"   (1 MiB slices)
 *   file = <cache>/cache/<md5[-2:]>/<md5[-4:-2]>/<md5(key)>
 * Every nginx cache file also stores its key in a "KEY: …" header line, which is
 * checked before deleting — a file is only removed if it really is that chunk.
 *
 * Which chunks belong to the game:
 *   - every chunk of its depots seen in the LANCache log (old builds PCs pulled too)
 *   - the current build's manifests from Steam (if logged in)
 *
 * nginx keeps an in-memory index; a deleted file is simply treated as a miss on the
 * next request. Its size accounting catches up as entries age out (or on restart).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Readable } from 'node:stream';
import { config } from './config.ts';
import { db } from './db.ts';
import { bus } from './events.ts';
import { manifestChunks } from './prefill.ts';
import { measureCache } from './health.ts';
import { fmtBytes, queue } from './queue.ts';
import { steam } from './steam.ts';

const SLICE = 1024 * 1024;
export const cacheFilesDir = path.join(config.cacheMountPath, 'cache');

// "GET /depot/123/chunk/abc… HTTP/1.1" 200 1048576
const CHUNK_RE = /"(?:GET|HEAD) \/depot\/(\d+)\/chunk\/([0-9a-fA-F]+)[ ?][^"]*" \d{3} (\d+)/;

export interface PurgeResult {
  appId: number;
  name: string;
  depots: number;
  chunks: number;
  files: number;
  bytes: number;
  /** Files at the computed path whose KEY didn't match (left alone). */
  mismatched: number;
}

let running: { appId: number; name: string } | null = null;
export const purgeStatus = () => running;

/** Can this container delete LANCache's files? */
export function purgeSupport(): { ok: true } | { ok: false; reason: string } {
  if (!fs.existsSync(cacheFilesDir)) return { ok: false, reason: 'The LANCache cache folder is not mounted.' };
  try {
    fs.accessSync(cacheFilesDir, fs.constants.W_OK | fs.constants.X_OK);
    // nginx creates level dirs 0700: check one we can actually enter.
    const sub = fs.readdirSync(cacheFilesDir)[0];
    if (sub) fs.accessSync(path.join(cacheFilesDir, sub), fs.constants.W_OK | fs.constants.X_OK);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'The cache folder is read-only for Condenser. Rebuild with the current compose file (it runs as APP_UID 33).' };
  }
}

export function cacheFile(depotId: number, sha: string, slice: number) {
  const key = `steam/depot/${depotId}/chunk/${sha.toLowerCase()}bytes=${slice * SLICE}-${(slice + 1) * SLICE - 1}`;
  const md5 = crypto.createHash('md5').update(key).digest('hex');
  return { key, file: path.join(cacheFilesDir, md5.slice(-2), md5.slice(-4, -2), md5) };
}

// ---------- which chunks ----------

function logFiles(): string[] {
  const live = config.lancacheLogPath;
  const dir = path.dirname(live);
  const base = path.basename(live);
  try {
    const rotated = fs.readdirSync(dir).filter((f) => f.startsWith(`${base}.`)).map((f) => path.join(dir, f));
    return [...rotated, ...(fs.existsSync(live) ? [live] : [])];
  } catch {
    return [];
  }
}

async function scanLog(file: string, depots: Set<number>, into: Map<string, number>) {
  let stream: Readable = fs.createReadStream(file);
  if (file.endsWith('.gz')) stream = stream.pipe(zlib.createGunzip());
  let rest = '';
  for await (const chunk of stream) {
    const lines = (rest + (chunk as Buffer).toString('utf8')).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.includes('/chunk/')) continue;
      const m = CHUNK_RE.exec(line);
      if (!m || !depots.has(Number(m[1]))) continue;
      const k = `${m[1]}:${m[2].toLowerCase()}`;
      into.set(k, Math.max(into.get(k) ?? 0, Number(m[3])));
    }
  }
}

interface AppInfo {
  common?: { name?: string };
  depots?: Record<string, { manifests?: { public?: string | { gid: string } } } | unknown>;
}

// ---------- purge ----------

export async function purgeApp(appId: number): Promise<PurgeResult> {
  if (running) throw new Error(`Already deleting ${running.name}`);
  const support = purgeSupport();
  if (!support.ok) throw new Error(support.reason);

  const row = db.prepare('SELECT name FROM apps WHERE app_id = ?').get(appId) as { name: string } | undefined;
  const mapped = db.prepare('SELECT depot_id, app_name FROM depot_map WHERE app_id = ?').all(appId) as { depot_id: number; app_name: string | null }[];
  let name = row?.name ?? mapped.find((m) => m.app_name)?.app_name ?? `App ${appId}`;
  running = { appId, name };
  bus.publish({ type: 'apps', data: { appIds: [appId] } });

  const startedAt = Date.now();
  try {
    queue.cancel(appId); // stop any prefill of it first
    db.prepare('UPDATE apps SET selected = 0 WHERE app_id = ?').run(appId);

    // Depots: known mappings, depots we prefilled, and the app's current depot list.
    const depots = new Set<number>([
      ...mapped.map((m) => m.depot_id),
      ...(db.prepare('SELECT depot_id FROM depots WHERE app_id = ?').all(appId) as { depot_id: number }[]).map((d) => d.depot_id),
    ]);
    const chunks = new Map<string, number>(); // "depot:sha" → size

    if (steam.isOnline()) {
      try {
        const info = (await steam.client.getProductInfo([appId], [], true)).apps[appId]?.appinfo as AppInfo | undefined;
        name = info?.common?.name ?? name;
        for (const [k, d] of Object.entries(info?.depots ?? {})) {
          if (!/^\d+$/.test(k) || !d || typeof d !== 'object') continue;
          depots.add(Number(k));
          const pub = (d as { manifests?: { public?: string | { gid: string } } }).manifests?.public;
          if (!pub) continue;
          const gid = typeof pub === 'string' ? pub : pub.gid;
          try {
            for (const c of await manifestChunks(appId, Number(k), gid)) chunks.set(`${k}:${c.sha.toLowerCase()}`, c.size);
          } catch {
            /* not owned / no access: the log still covers it */
          }
        }
      } catch (err) {
        bus.log('warn', `${name}: couldn't read current build from Steam (${(err as Error).message}); using cache log only`);
      }
    }

    for (const f of logFiles()) await scanLog(f, depots, chunks).catch(() => {});

    // Delete matching files, verifying each file's stored KEY first.
    let files = 0;
    let bytes = 0;
    let mismatched = 0;
    let n = 0;
    const head = Buffer.alloc(4096);
    for (const [k, size] of chunks) {
      const [depot, sha] = k.split(':');
      const slices = Math.max(1, Math.ceil(size / SLICE));
      for (let s = 0; s < slices; s++) {
        const { key, file } = cacheFile(Number(depot), sha, s);
        let fd: number;
        try {
          fd = fs.openSync(file, 'r');
        } catch {
          continue; // not cached (or already evicted)
        }
        let ok = false;
        let fileSize = 0;
        try {
          const read = fs.readSync(fd, head, 0, head.length, 0);
          ok = head.subarray(0, read).includes(`\nKEY: ${key}\n`);
          fileSize = fs.fstatSync(fd).size;
        } finally {
          fs.closeSync(fd);
        }
        if (!ok) {
          mismatched++;
          continue;
        }
        try {
          fs.unlinkSync(file);
          files++;
          bytes += fileSize;
        } catch {
          /* raced with nginx eviction */
        }
      }
      if (++n % 2000 === 0) await new Promise((r) => setImmediate(r)); // stay responsive
    }

    // Forget it everywhere except the stats history.
    db.exec('BEGIN');
    try {
      for (const d of depots) db.prepare('DELETE FROM depot_traffic WHERE depot_id = ?').run(d);
      db.prepare('DELETE FROM depots WHERE app_id = ?').run(appId);
      db.prepare('DELETE FROM apps WHERE app_id = ?').run(appId);
      db.prepare(
        `INSERT INTO runs (app_id, name, reason, status, started_at, finished_at, bytes, chunks)
         VALUES (?, ?, 'purge', 'purged', ?, ?, ?, ?)`,
      ).run(appId, name, startedAt, Date.now(), bytes, files);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const result = { appId, name, depots: depots.size, chunks: chunks.size, files, bytes, mismatched };
    bus.notify('success', 'deleted', `${name} deleted from the cache`, `${fmtBytes(bytes)} freed`, appId);
    bus.log(
      'info',
      `${name}: deleted ${files.toLocaleString()} cache file(s), ${fmtBytes(bytes)} freed` +
        (mismatched ? ` (${mismatched} file(s) skipped: key didn't match)` : ''),
    );
    return result;
  } finally {
    running = null;
    void measureCache();
    bus.publish({ type: 'apps', data: { appIds: [appId] } });
  }
}

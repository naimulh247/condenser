/**
 * The prefill engine: warm LANCache with every chunk of an app's current build.
 *
 * Flow per app:
 *   1. PICS product info → depots + current public manifest IDs
 *   2. Filter depots by OS / arch / language; skip depots we don't own
 *      (a depot decryption key request is the ownership check)
 *   3. Skip depots whose manifest is already recorded as cached
 *   4. Download each manifest (direct from Steam), collect unique chunk SHAs
 *   5. GET every chunk *through LANCache* and discard the body
 *   6. Record depot → manifest as cached
 *
 * LANCache keys Steam entries on "steam" + URI when the User-Agent is
 * "Valve/Steam HTTP Client 1.0", so what we pull here is exactly what real
 * Steam clients will HIT later, regardless of which CDN host they use.
 */
import { createRequire } from 'node:module';
import { Agent, request } from 'undici';
import { config } from './config.ts';
import { db, getSettings, type Settings } from './db.ts';
import { makePacer } from './schedule.ts';
import { steam } from './steam.ts';

const require = createRequire(import.meta.url);
// Not exposed in the typings, but a stable part of steam-user.
const ContentManifest = require('steam-user/components/content_manifest.js') as {
  parse(buf: Buffer): { files?: { chunks?: { sha: string; cb_compressed: number }[] }[] };
};

export const STEAM_UA = 'Valve/Steam HTTP Client 1.0';
/**
 * Sent as the Referer on prefill requests. LANCache logs it, which is how the
 * stats and network-cache tracker tell prefill traffic from real clients.
 * Not part of LANCache's cache key, so entries are still shared with clients.
 */
export const PREFILL_REFERER = 'condenser-prefill';
/** Also recognise the marker used before the rename, so old LANCache log lines stay classified as prefill. */
export const isPrefillReferer = (referer: string) => referer === PREFILL_REFERER || referer === 'steam-cacher-prefill';

export interface DepotPlan {
  depotId: number;
  manifestId: string;
  sizeBytes: number;
  upToDate: boolean;
}

export interface AppPlan {
  appId: number;
  name: string;
  depots: DepotPlan[];
  skipped: { depotId: number; reason: string }[];
}

export interface Progress {
  appId: number;
  name: string;
  phase: 'planning' | 'manifests' | 'downloading' | 'done';
  depotsTotal: number;
  depotsDone: number;
  chunksTotal: number;
  chunksDone: number;
  bytesTotal: number;
  bytesDone: number;
  hits: number;
  misses: number;
  failed: number;
  bytesPerSec: number;
}

/** Minimal shape of the bits of appinfo we read. */
export interface DepotInfo {
  config?: { oslist?: string; osarch?: string; language?: string; lowviolence?: string };
  manifests?: { public?: string | { gid: string; size?: string; download?: string } };
  encryptedmanifests?: unknown;
  maxsize?: string;
  depotfromapp?: string;
  sharedinstall?: string;
  dlcappid?: string;
}

// steam-user methods missing from @types/steam-user.
type RawClient = {
  getRawManifest(appId: number, depotId: number, manifestId: string, branch: string): Promise<{ manifest: Buffer }>;
  getDepotDecryptionKey(appId: number, depotId: number): Promise<{ key: Buffer }>;
};

const agentCache = new Map<number, Agent>();
function agentFor(concurrency: number) {
  let a = agentCache.get(concurrency);
  if (!a) {
    a = new Agent({ connections: concurrency, keepAliveTimeout: 30_000, headersTimeout: 60_000, bodyTimeout: 120_000 });
    agentCache.set(concurrency, a);
  }
  return a;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<T>((_, reject) => {
      t = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms);
    }),
  ]);
}

export function depotWanted(d: DepotInfo, s: Settings): string | null {
  const c = d.config ?? {};
  if (c.oslist && !c.oslist.split(',').some((os) => s.os.includes(os.trim()))) return `os ${c.oslist}`;
  if (c.osarch === '32' && !s.include32bit) return '32-bit';
  if (c.language && !s.languages.includes(c.language)) return `language ${c.language}`;
  if (c.lowviolence === '1') return 'low-violence';
  if (d.depotfromapp || d.sharedinstall === '1') return 'shared/redistributable';
  if (!d.manifests?.public) return d.encryptedmanifests ? 'encrypted/beta only' : 'no public manifest';
  return null;
}

export async function planApp(appId: number): Promise<AppPlan> {
  await steam.waitOnline();
  const client = steam.client as unknown as RawClient & typeof steam.client;
  const info = await withTimeout(steam.client.getProductInfo([appId], [], true), 60_000, 'Product info');
  const app = info.apps[appId];
  if (!app?.appinfo) throw new Error(`No product info for app ${appId} (unknown or no access)`);

  const appinfo = app.appinfo as { common?: { name?: string }; depots?: Record<string, DepotInfo> };
  const name = appinfo.common?.name ?? `App ${appId}`;
  const settings = getSettings();
  const cached = new Map(
    (db.prepare('SELECT depot_id, manifest_id FROM depots WHERE app_id = ?').all(appId) as { depot_id: number; manifest_id: string }[])
      .map((r) => [r.depot_id, r.manifest_id]),
  );

  const depots: DepotPlan[] = [];
  const skipped: AppPlan['skipped'] = [];

  for (const [key, d] of Object.entries(appinfo.depots ?? {})) {
    const depotId = Number(key);
    if (!Number.isInteger(depotId) || typeof d !== 'object') continue; // e.g. "branches", "baselanguages"

    const reason = depotWanted(d, settings);
    if (reason) {
      skipped.push({ depotId, reason });
      continue;
    }

    const pub = d.manifests!.public!;
    const manifestId = typeof pub === 'string' ? pub : pub.gid;
    const sizeBytes = Number((typeof pub === 'object' && (pub.download ?? pub.size)) || d.maxsize || 0);

    if (cached.get(depotId) === manifestId) {
      depots.push({ depotId, manifestId, sizeBytes, upToDate: true });
      continue;
    }

    // Ownership check: Steam only hands out depot keys for depots we own.
    // Prevents caching unowned DLC depots (Steam CDN serves chunks to anyone).
    try {
      await client.getDepotDecryptionKey(appId, depotId);
    } catch (err) {
      skipped.push({ depotId, reason: `not owned (${(err as Error).message})` });
      continue;
    }
    depots.push({ depotId, manifestId, sizeBytes, upToDate: false });
  }

  return { appId, name, depots, skipped };
}

export async function prefillApp(
  plan: AppPlan,
  signal: AbortSignal,
  onProgress: (p: Progress) => void,
): Promise<Progress> {
  const settings = getSettings();
  const todo = plan.depots.filter((d) => !d.upToDate);

  const p: Progress = {
    appId: plan.appId,
    name: plan.name,
    phase: 'manifests',
    depotsTotal: todo.length,
    depotsDone: 0,
    chunksTotal: 0,
    chunksDone: 0,
    bytesTotal: 0,
    bytesDone: 0,
    hits: 0,
    misses: 0,
    failed: 0,
    bytesPerSec: 0,
  };

  // Rolling rate over the last ~5s.
  const samples: [number, number][] = [];
  let lastEmit = 0;
  const emit = (force = false) => {
    const now = Date.now();
    if (!force && now - lastEmit < 250) return;
    lastEmit = now;
    samples.push([now, p.bytesDone]);
    while (samples.length > 1 && now - samples[0][0] > 5000) samples.shift();
    const [t0, b0] = samples[0];
    p.bytesPerSec = now > t0 ? Math.round(((p.bytesDone - b0) * 1000) / (now - t0)) : 0;
    onProgress({ ...p });
  };

  // 1. Fetch all manifests first so the progress bar has a real total.
  const work: { depot: DepotPlan; chunks: { sha: string; size: number }[] }[] = [];
  for (const depot of todo) {
    signal.throwIfAborted();
    const chunks = await manifestChunks(plan.appId, depot.depotId, depot.manifestId);
    work.push({ depot, chunks });
    p.chunksTotal += chunks.length;
    p.bytesTotal += chunks.reduce((s, c) => s + c.size, 0);
    emit(true);
  }

  // 2. Pull every chunk through LANCache.
  p.phase = 'downloading';
  emit(true);
  const dispatcher = agentFor(settings.concurrency);
  const pace = makePacer(settings.bandwidthMbps); // shared by all workers

  for (const { depot, chunks } of work) {
    let failedHere = 0;
    let i = 0;
    const worker = async () => {
      while (i < chunks.length) {
        signal.throwIfAborted();
        const chunk = chunks[i++];
        await pace(chunk.size);
        signal.throwIfAborted();
        const result = await fetchChunk(depot.depotId, chunk.sha, dispatcher, signal);
        if (result) {
          p.bytesDone += result.bytes;
          if (result.cache === 'HIT') p.hits++;
          else if (result.cache) p.misses++;
        } else {
          failedHere++;
          p.failed++;
        }
        p.chunksDone++;
        emit();
      }
    };
    await Promise.all(Array.from({ length: Math.min(settings.concurrency, chunks.length) }, worker));

    if (failedHere === 0) {
      db.prepare(
        `INSERT INTO depots (app_id, depot_id, manifest_id, size_bytes, cached_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(app_id, depot_id) DO UPDATE SET manifest_id = excluded.manifest_id, size_bytes = excluded.size_bytes, cached_at = excluded.cached_at`,
      ).run(plan.appId, depot.depotId, depot.manifestId, depot.sizeBytes, Date.now());
    }
    p.depotsDone++;
    emit(true);
  }

  p.phase = 'done';
  emit(true);
  return p;
}

/** Unique chunks (SHA + compressed size) of one depot manifest. Manifests come straight from Steam. */
export async function manifestChunks(appId: number, depotId: number, manifestId: string) {
  const client = steam.client as unknown as RawClient;
  const { manifest } = await withTimeout(client.getRawManifest(appId, depotId, manifestId, 'public'), 180_000, `Manifest ${depotId}`);
  const parsed = ContentManifest.parse(manifest);
  const unique = new Map<string, number>();
  for (const file of parsed.files ?? []) for (const c of file.chunks ?? []) unique.set(c.sha, c.cb_compressed);
  return [...unique].map(([sha, size]) => ({ sha, size }));
}

async function fetchChunk(
  depotId: number,
  sha: string,
  dispatcher: Agent,
  signal: AbortSignal,
): Promise<{ bytes: number; cache: string | null } | null> {
  const url = `${config.lancacheUrl}/depot/${depotId}/chunk/${sha}`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await request(url, {
        dispatcher,
        signal,
        headers: { host: config.steamCdnHost, 'user-agent': STEAM_UA, referer: PREFILL_REFERER },
      });
      if (res.statusCode !== 200) {
        await res.body.dump();
        throw new Error(`HTTP ${res.statusCode}`);
      }
      let bytes = 0;
      for await (const buf of res.body) bytes += (buf as Buffer).length;
      const cache = res.headers['x-upstream-cache-status'];
      return { bytes, cache: Array.isArray(cache) ? cache[0] : (cache ?? null) };
    } catch (err) {
      if (signal.aborted) throw err;
      if (attempt === 4) return null;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
    }
  }
  return null;
}

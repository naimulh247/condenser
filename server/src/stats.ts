/**
 * Throughput + cache-efficiency stats.
 *
 * Network (from LANCache's access log, so it covers *every* client, not just prefill):
 *   - internet: bytes served on a cache miss ≈ bytes pulled from the CDN
 *   - lan:      bytes served to LAN clients (anything that isn't this prefiller)
 *   - prefill:  bytes served to this container
 *
 * Disk (from /proc/diskstats, which is host-wide even inside a container):
 *   - read / write bytes for the block device backing the cache mount.
 *     If the cache shares a disk with the OS, OS I/O is included.
 *
 * Cache efficiency counters (hit/miss bytes & requests) are kept all-time, per
 * day (30 days) and per client IP, and persisted to SQLite every 30s.
 */
import fs from 'node:fs';
import os from 'node:os';
import { Resolver } from 'node:dns/promises';
import { config } from './config.ts';
import { kv } from './db.ts';
import { bus } from './events.ts';
import { PREFILL_REFERER } from './prefill.ts';
import { flushMetrics, recordSample } from './metrics.ts';
import { customName } from './clients.ts';

export interface StatPoint {
  t: number;
  internet: number;
  lan: number;
  prefill: number;
  diskRead: number;
  diskWrite: number;
}

interface Counters {
  hitBytes: number;
  missBytes: number;
  hitReqs: number;
  missReqs: number;
}

interface ClientCounters extends Counters {
  firstSeen: number;
  lastSeen: number;
}

interface Persisted {
  since: number;
  /** LAN clients only (excludes the prefiller). */
  lan: Counters;
  /** Everything, including prefill. */
  all: Counters;
  /** YYYY-MM-DD → LAN counters. */
  days: Record<string, Counters>;
  clients: Record<string, ClientCounters>;
}

const HISTORY_SECONDS = 600;
const history: StatPoint[] = [];

const zero = (): Counters => ({ hitBytes: 0, missBytes: 0, hitReqs: 0, missReqs: 0 });

const saved = kv.getJson<Persisted>('cacheStats', {
  since: Date.now(),
  lan: zero(),
  all: zero(),
  days: {},
  clients: {},
});

// ---------- disk ----------

interface DiskSource {
  name: string;
  major: number;
  minor: number;
}

function findDisk(): DiskSource | null {
  try {
    const dev = fs.statSync(config.cacheMountPath).dev;
    // Linux dev_t encoding (glibc gnu_dev_major / gnu_dev_minor).
    const major = ((dev >>> 8) & 0xfff) | (Math.floor(dev / 2 ** 32) & ~0xfff);
    const minor = (dev & 0xff) | ((dev >>> 12) & ~0xff);
    for (const line of fs.readFileSync('/proc/diskstats', 'utf8').split('\n')) {
      const f = line.trim().split(/\s+/);
      if (Number(f[0]) === major && Number(f[1]) === minor) return { name: f[2], major, minor };
    }
  } catch {
    /* not Linux, or path missing */
  }
  return null;
}

function readDiskBytes(d: DiskSource): { read: number; write: number } | null {
  try {
    for (const line of fs.readFileSync('/proc/diskstats', 'utf8').split('\n')) {
      const f = line.trim().split(/\s+/);
      if (Number(f[0]) === d.major && Number(f[1]) === d.minor) {
        return { read: Number(f[5]) * 512, write: Number(f[9]) * 512 };
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

// ---------- LANCache access log ----------

// [steam] 172.18.0.3 / - - - [05/Dec/2026:10:00:00 +0000] "GET /depot/… HTTP/1.1" 200 1048576 "-" "Valve/Steam HTTP Client 1.0" "MISS" "lancache.steamcontent.com" "-"
const LINE_RE = /^\[[^\]]*\] (\S+) \/ \S+ - \S+ \[[^\]]*\] "[^"]*" \d{3} (\d+) "([^"]*)" "[^"]*" "([^"]*)"/;

// nginx $upstream_cache_status values → served from cache or fetched upstream.
const HIT = new Set(['HIT', 'STALE', 'UPDATING', 'REVALIDATED']);
const MISS = new Set(['MISS', 'EXPIRED', 'BYPASS']);

export const ownIps = new Set(
  Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i!.address),
);

type LineHandler = (addr: string, bytes: number, cacheStatus: string, referer: string) => void;

class LogTail {
  private offset = -1;
  private ino = -1;
  private rest = '';
  private path: string;
  status: 'ok' | 'missing' | 'unreadable' = 'missing';

  constructor(path: string) {
    this.path = path;
  }

  /** Feed every new complete log line since the last call to `onLine`. */
  read(onLine: LineHandler) {
    let st: fs.Stats;
    try {
      st = fs.statSync(this.path);
    } catch {
      this.status = 'missing';
      return;
    }
    // First sight: start at the end, don't replay history.
    if (this.offset < 0 || st.ino !== this.ino) {
      const rotated = this.offset >= 0;
      this.ino = st.ino;
      this.offset = rotated ? 0 : st.size;
      this.rest = '';
    }
    if (st.size < this.offset) {
      this.offset = 0; // truncated
      this.rest = '';
    }
    // Don't fall hopelessly behind after a stall.
    if (st.size - this.offset > 32 * 1024 * 1024) this.offset = st.size;
    if (st.size === this.offset) {
      this.status = 'ok';
      return;
    }

    let fd: number;
    try {
      fd = fs.openSync(this.path, 'r');
    } catch {
      this.status = 'unreadable';
      return;
    }
    try {
      const buf = Buffer.alloc(st.size - this.offset);
      const n = fs.readSync(fd, buf, 0, buf.length, this.offset);
      this.offset += n;
      const lines = (this.rest + buf.subarray(0, n).toString('utf8')).split('\n');
      this.rest = lines.pop() ?? '';
      for (const line of lines) {
        const m = LINE_RE.exec(line);
        if (m) onLine(m[1], Number(m[2]), m[4], m[3]);
      }
      this.status = 'ok';
    } finally {
      fs.closeSync(fd);
    }
  }
}

function add(c: Counters, bytes: number, hit: boolean) {
  if (hit) {
    c.hitBytes += bytes;
    c.hitReqs++;
  } else {
    c.missBytes += bytes;
    c.missReqs++;
  }
}

const today = () => new Date().toISOString().slice(0, 10);

// ---------- sampler ----------

const disk = findDisk();
const log = new LogTail(config.lancacheLogPath);
let lastDisk = disk ? readDiskBytes(disk) : null;
let lastTick = Date.now();
let dirty = false;

function tick() {
  const now = Date.now();
  const dt = Math.max(0.001, (now - lastTick) / 1000);
  lastTick = now;

  const net = { internet: 0, lan: 0, prefill: 0 };
  const lanTick = zero();
  const day = (saved.days[today()] ??= zero());

  log.read((addr, bytes, status, referer) => {
    const hit = HIT.has(status);
    if (!hit && !MISS.has(status)) return; // e.g. heartbeat, non-cacheable
    dirty = true;
    if (!hit) net.internet += bytes;
    add(saved.all, bytes, hit);
    if (referer === PREFILL_REFERER || ownIps.has(addr)) {
      net.prefill += bytes;
      return;
    }
    net.lan += bytes;
    add(saved.lan, bytes, hit);
    add(day, bytes, hit);
    add(lanTick, bytes, hit);
    const c = (saved.clients[addr] ??= { ...zero(), firstSeen: now, lastSeen: now });
    c.lastSeen = now;
    add(c, bytes, hit);
  });

  let diskRead = 0;
  let diskWrite = 0;
  if (disk) {
    const cur = readDiskBytes(disk);
    if (cur && lastDisk) {
      diskRead = Math.max(0, cur.read - lastDisk.read) / dt;
      diskWrite = Math.max(0, cur.write - lastDisk.write) / dt;
    }
    lastDisk = cur;
  }

  // Long-term history (bytes, not rates).
  recordSample(now, {
    ...net,
    hitBytes: lanTick.hitBytes,
    missBytes: lanTick.missBytes,
    diskRead: diskRead * dt,
    diskWrite: diskWrite * dt,
  });

  const point: StatPoint = {
    t: now,
    internet: Math.round(net.internet / dt),
    lan: Math.round(net.lan / dt),
    prefill: Math.round(net.prefill / dt),
    diskRead: Math.round(diskRead),
    diskWrite: Math.round(diskWrite),
  };
  history.push(point);
  if (history.length > HISTORY_SECONDS) history.shift();
  bus.publish({ type: 'stats', data: point });
}

function persist() {
  flushMetrics();
  if (!dirty) return;
  dirty = false;
  // Keep 30 days and the 200 most recently seen clients.
  const days = Object.keys(saved.days).sort();
  for (const d of days.slice(0, Math.max(0, days.length - 30))) delete saved.days[d];
  const clients = Object.entries(saved.clients).sort((a, b) => b[1].lastSeen - a[1].lastSeen);
  for (const [ip] of clients.slice(200)) delete saved.clients[ip];
  kv.setJson('cacheStats', saved);
}

export function startStats() {
  setInterval(tick, 1000).unref();
  setInterval(persist, 30_000).unref();
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, persist);
}

export function statsSnapshot() {
  return {
    points: history,
    disk: disk ? { device: disk.name } : null,
    log: log.status,
  };
}

export function resetCacheStats() {
  Object.assign(saved, { since: Date.now(), lan: zero(), all: zero(), days: {}, clients: {} });
  dirty = true;
  persist();
}

// ---------- reverse DNS for client names (via AdGuard, cached) ----------

const names = new Map<string, { name: string | null; at: number }>();

async function clientName(ip: string): Promise<string | null> {
  const hit = names.get(ip);
  if (hit && Date.now() - hit.at < 60 * 60_000) return hit.name;
  let name: string | null = null;
  if (config.dnsCheckServer) {
    try {
      const r = new Resolver({ timeout: 1500, tries: 1 });
      r.setServers([config.dnsCheckServer]);
      name = (await r.reverse(ip))[0] ?? null;
    } catch {
      /* no PTR record */
    }
  }
  names.set(ip, { name, at: Date.now() });
  return name;
}

function sumDays(n: number): Counters {
  const out = zero();
  const cutoff = new Date(Date.now() - (n - 1) * 86_400_000).toISOString().slice(0, 10);
  for (const [d, c] of Object.entries(saved.days)) {
    if (d < cutoff) continue;
    out.hitBytes += c.hitBytes;
    out.missBytes += c.missBytes;
    out.hitReqs += c.hitReqs;
    out.missReqs += c.missReqs;
  }
  return out;
}

export async function cacheStats() {
  const clients = await Promise.all(
    Object.entries(saved.clients)
      .sort((a, b) => b[1].hitBytes + b[1].missBytes - (a[1].hitBytes + a[1].missBytes))
      .slice(0, 50)
      .map(async ([ip, c]) => ({ ip, name: customName(ip) ?? (await clientName(ip)), customName: customName(ip), ...c })),
  );
  return {
    since: saved.since,
    today: saved.days[today()] ?? zero(),
    week: sumDays(7),
    lan: saved.lan,
    all: saved.all,
    days: Object.entries(saved.days)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, c]) => ({ date, ...c })),
    clients,
  };
}

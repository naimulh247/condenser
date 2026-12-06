export type LoginFlow =
  | { kind: 'idle' }
  | { kind: 'qr'; qr: string; scanned: boolean; expiresAt: number }
  | { kind: 'credentials_pending' }
  | { kind: 'guard'; actions: string[]; detail?: string; codeWrong?: boolean }
  | { kind: 'error'; message: string };

export interface SteamStatus {
  state: 'logged_out' | 'connecting' | 'online' | 'error';
  accountName: string | null;
  steamId: string | null;
  lastError: string | null;
  login: LoginFlow;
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

export interface QueueSnapshot {
  current: { appId: number; name: string; reason: string; progress: Progress | null } | null;
  /** waiting = held until the download window opens. */
  pending: { appId: number; name: string; reason: string; queuedAt: number; waiting?: boolean }[];
  /** When everything left is waiting for the download window: when it opens. */
  waitingUntil?: number | null;
}

export type AppStatus = 'pending' | 'queued' | 'running' | 'cached' | 'outdated' | 'error' | null;

/** What LAN clients pulled through LANCache for this game (prefill excluded). */
export interface NetworkUsage {
  /** Bytes delivered to PCs (hits + misses). */
  servedBytes: number;
  /** Bytes fetched from Steam on client misses ≈ what clients put in the cache. */
  storedBytes: number;
  /** Distinct PCs. */
  clients: number;
  firstSeen: number;
  lastSeen: number;
}

export interface LibraryApp {
  appId: number;
  name: string;
  icon: string | null;
  /** False for games a PC cached that aren't in this Steam account. */
  owned: boolean;
  network: NetworkUsage | null;
  playtimeMinutes: number;
  lastPlayed: number | null;
  selected: boolean;
  status: AppStatus;
  sizeBytes: number | null;
  lastError: string | null;
  checkedAt: number | null;
  cachedAt: number | null;
}

export interface LibraryResponse {
  apps: LibraryApp[];
  ownedError: string | null;
  /** Client traffic for depots we couldn't attribute to a game. */
  networkUnknown: { depots: number; servedBytes: number; storedBytes: number };
  networkTracker: { phase: 'idle' | 'backfilling' | 'tailing' | 'no-log'; lastError: string | null };
  /** Whether Condenser can delete LANCache files, and which game is being deleted now. */
  purge: { ok: boolean; reason?: string; runningAppId: number | null };
}

export interface Status {
  steam: SteamStatus;
  queue: QueueSnapshot;
  watcher: {
    picsPollSeconds: number;
    fullCheckMinutes: number;
    lastPicsPoll: number | null;
    lastFullCheck: number | null;
    changeNumber: number | null;
  };
  /** Auto-updated games: how many, how many fully cached, total size. */
  totals: { selected: number; cached: number; selectedBytes: number };
  dns:
    | { configured: false }
    | { configured: true; server: string; host: string; addresses?: string[]; expected?: string | null; ok: boolean | null; error?: string };
  lancache: { ok: boolean; status?: number; error?: string };
  disk: {
    total: number;
    free: number;
    used: number;
    /** LANCache's own files vs its CACHE_DISK_SIZE limit (null until first measured). */
    cache: { bytes: number; files: number; at: number; limit: number | null } | null;
    measuring: boolean;
  } | null;
  cacheIp: string | null;
  /** First-run checklist; dns is null when it can't be checked (no ADGUARD_IP). */
  setup: { lancache: boolean; dns: boolean | null; firstGame: boolean; clientSeen: boolean; clientServed: boolean };
}

export interface Run {
  id: number;
  app_id: number;
  name: string;
  reason: string;
  status: 'running' | 'done' | 'up_to_date' | 'error' | 'cancelled' | 'purged';
  started_at: number;
  finished_at: number | null;
  bytes: number;
  chunks: number;
  hits: number;
  misses: number;
  error: string | null;
  /** Identical consecutive errors are folded into one row. */
  repeats: number;
}

export type RunFilter = 'all' | 'downloads' | 'problems';

export interface GameDetail {
  appId: number;
  name: string;
  app: { selected: boolean; status: AppStatus; sizeBytes: number | null; lastError: string | null; checkedAt: number | null; cachedAt: number | null } | null;
  /** Whether current versions were compared against Steam (needs a login). */
  steamChecked: boolean;
  depots: {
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
  }[];
  totals: { servedBytes: number; storedBytes: number; outdated: number };
  clients: { ip: string; name: string | null }[];
  /** Bytes served to PCs per day, oldest first, starting at `first`. */
  trend: { first: number; days: number[] };
  runs: Run[];
}

export interface RunDay {
  /** YYYY-MM-DD, server local time */
  day: string;
  runs: number;
  bytes: number;
  downloads: number;
  problems: number;
}

export interface RunsPage {
  runs: Run[];
  days: RunDay[];
  hasMore: boolean;
}

export type MetricsRange = '24h' | '7d' | '30d' | '90d' | '365d';

export interface MetricsBucket {
  t: number;
  internet: number;
  lan: number;
  prefill: number;
  /** LAN bytes served from cache / fetched from Steam. */
  hitBytes: number;
  missBytes: number;
  diskRead: number;
  diskWrite: number;
}

export interface MetricsHistory {
  range: MetricsRange;
  bucketMs: number;
  points: MetricsBucket[];
  totals: Omit<MetricsBucket, 't'>;
  /** Oldest stored minute, or null if none yet. */
  oldest: number | null;
  retentionDays: number;
}

export interface TopGame {
  appId: number;
  name: string;
  hitBytes: number;
  missBytes: number;
  lastSeen: number;
  autoUpdated: boolean;
  /** Bytes served per bucket, same buckets as MetricsHistory. */
  series: number[];
}

export interface TopGames {
  range: MetricsRange;
  games: TopGame[];
  unmatched: { hitBytes: number; missBytes: number };
}

export interface Settings {
  os: ('windows' | 'macos' | 'linux')[];
  languages: string[];
  include32bit: boolean;
  concurrency: number;
  retentionDays: 7 | 30 | 90 | 180 | 365;
  scheduleEnabled: boolean;
  /** "HH:MM", server time */
  scheduleStart: string;
  scheduleEnd: string;
  /** Mbit/s, 0 = unlimited */
  bandwidthMbps: number;
  /** Discord (or compatible) webhook URL; empty = off. */
  discordWebhook: string;
  /** Optional public https image used as the bot's picture on every message. */
  discordAvatarUrl: string;
  notifyCategories: ('ready' | 'failed' | 'deleted')[];
  /** Server's current "HH:MM" (read-only, for the schedule UI). */
  serverClock?: string;
}

export interface LogLine {
  ts: number;
  level: 'info' | 'warn' | 'error';
  msg: string;
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? data.message ?? `HTTP ${res.status}`);
  return data as T;
}

export const api = {
  status: () => call<Status>('GET', '/api/status'),
  logs: () => call<LogLine[]>('GET', '/api/logs'),
  stats: () => call<StatsSnapshot>('GET', '/api/stats'),
  cacheStats: () => call<CacheStats>('GET', '/api/cache-stats'),
  resetCacheStats: () => call('POST', '/api/cache-stats/reset', {}),
  network: () => call<NetworkInfo>('GET', '/api/network'),
  runs: (opts: { before?: number; filter?: RunFilter; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (opts.before) q.set('before', String(opts.before));
    if (opts.filter) q.set('filter', opts.filter);
    if (opts.limit) q.set('limit', String(opts.limit));
    return call<RunsPage>('GET', `/api/runs?${q}`);
  },
  testWebhook: (url?: string, avatarUrl?: string) => call<{ ok: boolean }>('POST', '/api/notify/test', { url, avatarUrl }),
  estimate: (appIds: number[]) => call<{ sizes: Record<number, number | null> }>('POST', '/api/estimate', { appIds }),
  renameClient: (ip: string, name: string) => call('PUT', `/api/clients/${ip}/name`, { name }),
  game: (appId: number) => call<GameDetail>('GET', `/api/games/${appId}`),
  metrics: (range: MetricsRange) => call<MetricsHistory>('GET', `/api/metrics?range=${range}`),
  topGames: (range: MetricsRange) => call<TopGames>('GET', `/api/metrics/games?range=${range}`),
  library: (refresh = false) =>
    call<LibraryResponse>('GET', `/api/library${refresh ? '?refresh=1' : ''}`),
  select: (appIds: number[], selected: boolean) => call('POST', '/api/library/select', { appIds, selected }),
  prefill: (appIds?: number[]) => call<{ queued: number }>('POST', '/api/prefill', { appIds }),
  checkNow: () => call('POST', '/api/check-now', {}),
  cancel: (appId: number) => call('POST', `/api/prefill/${appId}/cancel`, {}),
  reset: (appId: number) => call('POST', `/api/prefill/${appId}/reset`, {}),
  /** Delete the game's files from LANCache (runs in the background). */
  purge: (appId: number) => call<{ started: boolean }>('POST', `/api/purge/${appId}`, {}),
  qr: () => call<LoginFlow>('POST', '/api/auth/qr', {}),
  credentials: (accountName: string, password: string) =>
    call<LoginFlow>('POST', '/api/auth/credentials', { accountName, password }),
  guard: (code: string) => call('POST', '/api/auth/guard', { code }),
  cancelLogin: () => call('POST', '/api/auth/cancel', {}),
  logout: () => call('POST', '/api/auth/logout', {}),
  settings: () => call<Settings>('GET', '/api/settings'),
  saveSettings: (s: Partial<Settings>) => call<Settings>('PUT', '/api/settings', s),
};

export const fmtTime = (ts: number) => new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

export function fmtBytes(n: number | null | undefined) {
  if (n == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i >= 3 ? 1 : 0)} ${u[i]}`;
}

/** Network speed the way speedtest.net shows it: decimal megabits per second. */
export function fmtMbps(bytesPerSec: number | null | undefined) {
  if (bytesPerSec == null) return '—';
  const mbps = (bytesPerSec * 8) / 1e6;
  return `${mbps < 10 ? mbps.toFixed(1) : Math.round(mbps).toLocaleString()} Mbps`;
}

/** Disk speed in decimal MB/s (what disk benchmarks and Steam use). */
export function fmtMBps(bytesPerSec: number | null | undefined) {
  if (bytesPerSec == null) return '—';
  const mb = bytesPerSec / 1e6;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb).toLocaleString()} MB/s`;
}

export interface StatPoint {
  t: number;
  internet: number;
  lan: number;
  prefill: number;
  diskRead: number;
  diskWrite: number;
}

export interface StatsSnapshot {
  points: StatPoint[];
  disk: { device: string } | null;
  log: 'ok' | 'missing' | 'unreadable';
}

export interface Counters {
  hitBytes: number;
  missBytes: number;
  hitReqs: number;
  missReqs: number;
}

export interface CacheStats {
  since: number;
  today: Counters;
  week: Counters;
  lan: Counters;
  all: Counters;
  days: (Counters & { date: string })[];
  /** name = your custom name, else AdGuard reverse DNS; customName = only yours. */
  clients: (Counters & { ip: string; name: string | null; customName: string | null; firstSeen: number; lastSeen: number })[];
}

export interface NetworkInfo {
  cacheIp: string | null;
  steamHost: string;
  lancacheUrl: string;
  prefillIps: string[];
  dns: Status['dns'];
  upstream: { host: string; addresses: string[]; error?: string };
  lancache: { ok: boolean; status?: number; error?: string };
}

/** Byte hit rate as 0–100, or null with no traffic. */
export function hitRate(c: Counters) {
  const total = c.hitBytes + c.missBytes;
  return total ? (c.hitBytes / total) * 100 : null;
}

export function fmtAgo(ts: number | null | undefined) {
  if (!ts) return 'never';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

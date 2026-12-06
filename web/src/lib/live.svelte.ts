/**
 * Live app state, fed by the server's SSE stream.
 * Components read `live.*` directly; runes keep everything reactive.
 */
import {
  api,
  type LogLine,
  type Progress,
  type QueueSnapshot,
  type StatPoint,
  type StatsSnapshot,
  type Status,
  type SteamStatus,
} from './api';
import { toasts } from './toast.svelte';

export interface Notice {
  id: string;
  category?: 'ready' | 'failed' | 'deleted' | 'test';
  ts: number;
  kind: 'success' | 'info' | 'warn' | 'error';
  title: string;
  body?: string;
  appId?: number;
}

class Live {
  connected = $state(false);
  steam = $state<SteamStatus | null>(null);
  queue = $state<QueueSnapshot>({ current: null, pending: [] });
  progress = $state<Progress | null>(null);
  status = $state<Status | null>(null);
  logs = $state<LogLine[]>([]);
  /** Last 10 minutes of 1s throughput samples. */
  stats = $state.raw<StatPoint[]>([]);
  statsMeta = $state<Omit<StatsSnapshot, 'points'> | null>(null);
  /** Bumped whenever app rows change server-side; library/runs refetch on it. */
  appsVersion = $state(0);

  /** Extra listeners for server notices (e.g. browser notifications). */
  readonly noticeListeners = new Set<(n: Notice) => void>();

  private es: EventSource | null = null;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private statusSoon: ReturnType<typeof setTimeout> | undefined;

  start() {
    this.connect();
    void this.refreshStatus();
    void api.logs().then((l) => (this.logs = l)).catch(() => {});
    void api
      .stats()
      .then(({ points, ...meta }) => {
        this.statsMeta = meta;
        // Merge: SSE may already have delivered a few newer points.
        const newest = points.at(-1)?.t ?? 0;
        this.stats = [...points, ...this.stats.filter((p) => p.t > newest)].slice(-600);
      })
      .catch(() => {});
    this.statusTimer = setInterval(() => void this.refreshStatus(), 15_000);
  }

  async refreshStatus() {
    try {
      this.status = await api.status();
    } catch {
      /* SSE "connected" flag covers server-down */
    }
  }

  private connect() {
    this.es?.close();
    const es = new EventSource('/api/events');
    this.es = es;
    es.onopen = () => (this.connected = true);
    es.onerror = () => (this.connected = false); // EventSource retries on its own

    es.addEventListener('auth', (e) => {
      this.steam = JSON.parse(e.data);
      void this.refreshStatus();
    });
    es.addEventListener('login', (e) => {
      if (this.steam) this.steam = { ...this.steam, login: JSON.parse(e.data) };
    });
    es.addEventListener('queue', (e) => {
      const q: QueueSnapshot = JSON.parse(e.data);
      this.queue = q;
      if (!q.current) this.progress = null;
      else if (q.current.progress) this.progress = q.current.progress;
    });
    es.addEventListener('progress', (e) => (this.progress = JSON.parse(e.data)));
    es.addEventListener('apps', () => {
      this.appsVersion++;
      // Tiles (totals, cache size) depend on app changes too; debounce bursts.
      clearTimeout(this.statusSoon);
      this.statusSoon = setTimeout(() => void this.refreshStatus(), 600);
    });
    es.addEventListener('stats', (e) => {
      const p: StatPoint = JSON.parse(e.data);
      const next = this.stats.length >= 600 ? this.stats.slice(1) : this.stats.slice();
      next.push(p);
      this.stats = next;
    });
    es.addEventListener('notify', (e) => {
      const n: Notice = JSON.parse(e.data);
      toasts.push({ id: n.id, kind: n.kind, title: n.title, body: n.body });
      for (const fn of this.noticeListeners) fn(n);
    });
    es.addEventListener('log', (e) => {
      this.logs = [...this.logs.slice(-199), JSON.parse(e.data)];
    });
  }

  stop() {
    this.es?.close();
    if (this.statusTimer) clearInterval(this.statusTimer);
  }
}

export const live = new Live();

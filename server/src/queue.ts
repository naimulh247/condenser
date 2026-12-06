import { db, type AppRow } from './db.ts';
import { bus } from './events.ts';
import { planApp, prefillApp, type Progress } from './prefill.ts';
import { inWindow, MIN, msUntil, nextWindowStart } from './schedule.ts';
import { steam } from './steam.ts';

export type Reason = 'manual' | 'update' | 'scheduled' | 'selected';

interface QueueItem {
  appId: number;
  reason: Reason;
  queuedAt: number;
}

class PrefillQueue {
  private items: QueueItem[] = [];
  private current: { appId: number; name: string; reason: Reason; abort: AbortController; progress: Progress | null; pausing?: boolean } | null = null;
  private running = false;
  /** When automatic jobs are held for the download window: when it next opens. */
  private waitingUntil: number | null = null;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // Close of the download window: pause a running automatic job (it resumes later, mostly as cache hits).
    setInterval(() => {
      const c = this.current;
      if (c && c.reason !== 'manual' && !c.pausing && !inWindow()) {
        c.pausing = true;
        c.abort.abort(new Error('Outside download window'));
      }
    }, 30_000).unref();
  }

  /** Manual runs ignore the download window. */
  private allowed(item: QueueItem) {
    return item.reason === 'manual' || inWindow();
  }

  snapshot() {
    return {
      current: this.current && {
        appId: this.current.appId,
        name: this.current.name,
        reason: this.current.reason,
        progress: this.current.progress,
      },
      pending: this.items.map((i) => ({ ...i, name: appName(i.appId), waiting: !this.allowed(i) })),
      waitingUntil: this.waitingUntil,
    };
  }

  enqueue(appIds: number[], reason: Reason) {
    let added = 0;
    for (const appId of appIds) {
      if (this.current?.appId === appId) continue;
      const existing = this.items.find((i) => i.appId === appId);
      if (existing) {
        // "Download now" on something waiting for the window: promote it.
        if (reason === 'manual' && existing.reason !== 'manual') {
          existing.reason = 'manual';
          added++;
        }
        continue;
      }
      this.items.push({ appId, reason, queuedAt: Date.now() });
      setStatus(appId, 'queued');
      added++;
    }
    if (added) {
      this.publish();
      bus.publish({ type: 'apps', data: { appIds } });
      void this.drain();
    }
    return added;
  }

  /** Remove from queue, or abort if it's the running job. */
  cancel(appId: number) {
    const before = this.items.length;
    this.items = this.items.filter((i) => i.appId !== appId);
    if (this.items.length !== before) restoreStatus(appId);
    if (this.current?.appId === appId) this.current.abort.abort(new Error('Cancelled'));
    this.publish();
    bus.publish({ type: 'apps', data: { appIds: [appId] } });
  }

  private publish() {
    bus.publish({ type: 'queue', data: this.snapshot() });
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.items.length) {
        const idx = this.items.findIndex((i) => this.allowed(i));
        if (idx < 0) {
          // Everything left waits for the download window; re-check at least every minute (settings may change).
          const opens = nextWindowStart();
          this.waitingUntil = opens.getTime();
          if (this.wakeTimer) clearTimeout(this.wakeTimer);
          this.wakeTimer = setTimeout(() => void this.drain(), Math.min(msUntil(opens) + 1000, MIN));
          this.wakeTimer.unref?.();
          return;
        }
        this.waitingUntil = null;
        try {
          await steam.waitOnline(5 * 60_000);
        } catch {
          bus.log('warn', 'Prefill queue paused: Steam is not logged in');
          return; // drain() is called again on next enqueue / login
        }
        const [item] = this.items.splice(this.items.findIndex((i) => this.allowed(i)), 1);
        await this.runOne(item);
      }
      this.waitingUntil = null;
    } finally {
      this.running = false;
      this.current = null;
      this.publish();
    }
  }

  private async runOne(item: QueueItem) {
    const { appId, reason } = item;
    const abort = new AbortController();
    this.current = { appId, name: appName(appId), reason, abort, progress: null };
    setStatus(appId, 'running');
    this.publish();
    bus.publish({ type: 'apps', data: { appIds: [appId] } });

    const startedAt = Date.now();
    const runId = Number(
      db.prepare('INSERT INTO runs (app_id, name, reason, status, started_at) VALUES (?, ?, ?, ?, ?)')
        .run(appId, this.current.name, reason, 'running', startedAt).lastInsertRowid,
    );
    /** Returns how many times in a row this same error has now happened (1 = new). */
    const finishRun = (status: string, p: Partial<Progress> = {}, error?: string): number => {
      // Background checks that found nothing new aren't history — the status bar shows the last check.
      if (status === 'up_to_date' && (reason === 'scheduled' || reason === 'update')) {
        db.prepare('DELETE FROM runs WHERE id = ?').run(runId);
        return 0;
      }
      // Same error as this app's previous run: fold it into this row (×N) instead of adding another.
      let repeats = 1;
      if (status === 'error') {
        const prev = db.prepare('SELECT id, status, error, repeats FROM runs WHERE app_id = ? AND id < ? ORDER BY id DESC LIMIT 1')
          .get(appId, runId) as { id: number; status: string; error: string | null; repeats: number } | undefined;
        if (prev?.status === 'error' && prev.error === (error ?? null)) {
          repeats = prev.repeats + 1;
          db.prepare('DELETE FROM runs WHERE id = ?').run(prev.id);
        }
      }
      db.prepare('UPDATE runs SET status = ?, finished_at = ?, bytes = ?, chunks = ?, hits = ?, misses = ?, error = ?, repeats = ? WHERE id = ?')
        .run(status, Date.now(), p.bytesDone ?? 0, p.chunksDone ?? 0, p.hits ?? 0, p.misses ?? 0, error ?? null, repeats, runId);
      return repeats;
    };

    try {
      const plan = await planApp(appId);
      this.current.name = plan.name;
      const size = plan.depots.reduce((s, d) => s + d.sizeBytes, 0);
      db.prepare('UPDATE apps SET name = ?, size_bytes = ?, checked_at = ? WHERE app_id = ?').run(plan.name, size, Date.now(), appId);
      db.prepare('UPDATE runs SET name = ? WHERE id = ?').run(plan.name, runId);

      if (plan.depots.length === 0) {
        throw new Error(`No depots to cache (skipped: ${plan.skipped.map((s) => `${s.depotId} ${s.reason}`).join(', ') || 'none'})`);
      }
      if (plan.depots.every((d) => d.upToDate)) {
        setStatus(appId, 'cached');
        finishRun('up_to_date');
        if (reason !== 'scheduled') bus.log('info', `${plan.name}: already up to date`);
        return;
      }

      const changed = plan.depots.filter((d) => !d.upToDate).length;
      bus.log('info', `${plan.name}: prefilling ${changed} depot(s) (${reason})`);
      const result = await prefillApp(plan, abort.signal, (p) => {
        if (this.current) this.current.progress = p;
        bus.publish({ type: 'progress', data: p });
      });

      if (result.failed > 0) {
        const msg = `${result.failed} chunk(s) failed — will retry on next check`;
        setStatus(appId, 'error', msg);
        if (finishRun('error', result, msg) === 1) bus.notify('warn', 'failed', `${plan.name} didn't finish caching`, msg, appId);
        bus.log('warn', `${plan.name}: ${msg}`);
      } else {
        db.prepare('UPDATE apps SET cached_at = ? WHERE app_id = ?').run(Date.now(), appId);
        setStatus(appId, 'cached');
        finishRun('done', result);
        bus.log('info', `${plan.name}: cached ${fmtBytes(result.bytesDone)} (${result.hits} hit / ${result.misses} miss)`);
        bus.notify(
          'success',
          'ready',
          reason === 'update' || reason === 'scheduled' ? `${plan.name} update is ready on your LAN` : `${plan.name} is cached`,
          `${fmtBytes(result.bytesDone)} downloaded`,
          appId,
        );
      }
    } catch (err) {
      const msg = (err as Error).message;
      if (abort.signal.aborted && this.current.pausing) {
        // Window closed: requeue at the front, no history row (it isn't finished or cancelled).
        db.prepare('DELETE FROM runs WHERE id = ?').run(runId);
        this.items.unshift(item);
        setStatus(appId, 'queued');
        bus.log('info', `${this.current.name}: paused until the download window opens (${nextWindowStart().toTimeString().slice(0, 5)})`);
      } else if (abort.signal.aborted) {
        restoreStatus(appId);
        finishRun('cancelled', this.current.progress ?? {});
        bus.log('info', `${this.current.name}: cancelled`);
      } else {
        setStatus(appId, 'error', msg);
        if (finishRun('error', this.current.progress ?? {}, msg) === 1) bus.notify('error', 'failed', `${this.current.name} failed to cache`, msg, appId);
        bus.log('error', `${this.current.name}: ${msg}`);
      }
    } finally {
      bus.publish({ type: 'apps', data: { appIds: [appId] } });
    }
  }

  /** Kick the queue after login, or after the schedule settings change. */
  resume() {
    void this.drain();
    this.publish();
  }
}

function appName(appId: number) {
  const row = db.prepare('SELECT name FROM apps WHERE app_id = ?').get(appId) as { name: string } | undefined;
  return row?.name ?? `App ${appId}`;
}

function setStatus(appId: number, status: string, error: string | null = null) {
  db.prepare('UPDATE apps SET status = ?, last_error = ? WHERE app_id = ?').run(status, error, appId);
}

/** After a cancel: cached if we have depots recorded, else pending. */
function restoreStatus(appId: number) {
  const has = db.prepare('SELECT 1 FROM depots WHERE app_id = ? LIMIT 1').get(appId);
  setStatus(appId, has ? 'outdated' : 'pending');
}

export function fmtBytes(n: number) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function selectedApps(): AppRow[] {
  return db.prepare('SELECT * FROM apps WHERE selected = 1 ORDER BY name').all() as unknown as AppRow[];
}

export const queue = new PrefillQueue();

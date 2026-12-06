import { EventEmitter } from 'node:events';

/**
 * Server → browser events, delivered over SSE.
 *  - auth:      Steam login state changed
 *  - login:     an in-progress login flow changed (QR scanned, guard needed, …)
 *  - apps:      app rows changed (selection/status) — client refetches
 *  - progress:  live progress of the running prefill job
 *  - queue:     queue contents changed
 *  - log:       human-readable activity line
 */
export type ServerEvent =
  | { type: 'auth'; data: unknown }
  | { type: 'login'; data: unknown }
  | { type: 'apps'; data: { appIds?: number[] } }
  | { type: 'progress'; data: unknown }
  | { type: 'queue'; data: unknown }
  | { type: 'stats'; data: unknown }
  | { type: 'notify'; data: Notice }
  | { type: 'log'; data: { ts: number; level: 'info' | 'warn' | 'error'; msg: string } };

/** Something worth telling the user about: shown as a toast, and optionally a browser/Discord notification. */
export interface Notice {
  id: string;
  ts: number;
  kind: 'success' | 'info' | 'warn' | 'error';
  title: string;
  body?: string;
  appId?: number;
  /** What it's about, for choosing which notices go to Discord. */
  category: NoticeCategory;
}

export type NoticeCategory = 'ready' | 'failed' | 'deleted' | 'test';

class Bus extends EventEmitter {
  private recentLogs: Extract<ServerEvent, { type: 'log' }>['data'][] = [];

  publish(event: ServerEvent) {
    if (event.type === 'log') {
      this.recentLogs.push(event.data);
      if (this.recentLogs.length > 200) this.recentLogs.shift();
    }
    this.emit('event', event);
  }

  log(level: 'info' | 'warn' | 'error', msg: string) {
    const line = `[${level}] ${msg}`;
    if (level === 'error') console.error(line);
    else console.log(line);
    this.publish({ type: 'log', data: { ts: Date.now(), level, msg } });
  }

  notify(kind: Notice['kind'], category: NoticeCategory, title: string, body?: string, appId?: number) {
    const notice: Notice = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ts: Date.now(), kind, category, title, body, appId };
    this.publish({ type: 'notify', data: notice });
    this.emit('notice', notice);
  }

  logs() {
    return [...this.recentLogs];
  }
}

export const bus = new Bus();
bus.setMaxListeners(100);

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
  | { type: 'log'; data: { ts: number; level: 'info' | 'warn' | 'error'; msg: string } };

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

  logs() {
    return [...this.recentLogs];
  }
}

export const bus = new Bus();
bus.setMaxListeners(100);

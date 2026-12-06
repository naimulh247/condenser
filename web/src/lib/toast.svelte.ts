/** Small toast store: results of your own actions, plus notices pushed by the server. */
export interface Toast {
  id: string;
  kind: 'success' | 'info' | 'warn' | 'error';
  title: string;
  body?: string;
  /** ms before auto-dismiss; 0 = stays until closed. */
  timeout: number;
}

class Toasts {
  items = $state<Toast[]>([]);
  private timers = new Map<string, ReturnType<typeof setTimeout>>();

  push(t: Omit<Toast, 'id' | 'timeout'> & { id?: string; timeout?: number }) {
    const id = t.id ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (this.items.some((x) => x.id === id)) return id;
    // Errors stay longer; at most 4 on screen.
    const toast: Toast = { timeout: t.kind === 'error' ? 10_000 : 5_000, ...t, id };
    this.items = [...this.items.slice(-3), toast];
    this.schedule(toast);
    return id;
  }

  dismiss(id: string) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.items = this.items.filter((t) => t.id !== id);
  }

  /** Pause auto-dismiss while hovered/focused, so toasts can be read. */
  hold(id: string) {
    clearTimeout(this.timers.get(id));
  }
  release(id: string) {
    const t = this.items.find((x) => x.id === id);
    if (t) this.schedule({ ...t, timeout: Math.min(t.timeout, 3000) });
  }

  private schedule(t: Toast) {
    if (!t.timeout) return;
    clearTimeout(this.timers.get(t.id));
    this.timers.set(t.id, setTimeout(() => this.dismiss(t.id), t.timeout));
  }
}

export const toasts = new Toasts();

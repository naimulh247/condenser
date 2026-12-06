/**
 * Download window ("quiet hours") and prefill speed limit.
 * Times are "HH:MM" in the server's local timezone (TZ in .env). A window may
 * cross midnight, e.g. 22:00–06:00. start === end means the whole day.
 */
import { getSettings, type Settings } from './db.ts';

const MIN = 60_000;

function minutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return 0;
  return (Number(m[1]) % 24) * 60 + (Number(m[2]) % 60);
}

const minuteOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();

/** Is `now` inside the download window? Always true when the schedule is off. */
export function inWindow(now = new Date(), s: Pick<Settings, 'scheduleEnabled' | 'scheduleStart' | 'scheduleEnd'> = getSettings()): boolean {
  if (!s.scheduleEnabled) return true;
  const start = minutes(s.scheduleStart);
  const end = minutes(s.scheduleEnd);
  if (start === end) return true;
  const m = minuteOfDay(now);
  return start < end ? m >= start && m < end : m >= start || m < end;
}

/** Next time the window opens (now if already open). */
export function nextWindowStart(now = new Date(), s: Pick<Settings, 'scheduleEnabled' | 'scheduleStart' | 'scheduleEnd'> = getSettings()): Date {
  if (inWindow(now, s)) return now;
  const start = minutes(s.scheduleStart);
  const at = new Date(now);
  at.setHours(Math.floor(start / 60), start % 60, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return at;
}

/** Server-local "HH:MM", for showing the clock the schedule uses. */
export function clock(now = new Date()) {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

/**
 * Shared pacer for a prefill run: reserves a time slot per chunk so all workers
 * together stay under `mbps`. 0 = unlimited.
 */
export function makePacer(mbps: number) {
  if (!mbps || mbps <= 0) return async (_bytes: number) => {};
  const bytesPerMs = (mbps * 1e6) / 8 / 1000;
  let next = Date.now();
  return async (bytes: number) => {
    const now = Date.now();
    const start = Math.max(now, next);
    next = start + bytes / bytesPerMs;
    if (start > now) await new Promise((r) => setTimeout(r, start - now));
  };
}

export const msUntil = (d: Date) => Math.max(0, d.getTime() - Date.now());
export { MIN };

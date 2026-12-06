/**
 * Update detection.
 *
 *  - Every PICS_POLL_SECONDS: ask Steam which apps changed since our last
 *    changenumber. Cheap, and effectively event-driven (~1 min latency).
 *    A PICS change doesn't always mean a new build (store text, tags…) —
 *    the queue's plan step compares manifest IDs, so false positives cost
 *    one product-info request.
 *  - Every FULL_CHECK_MINUTES: re-check every selected app regardless.
 *    Catches anything PICS missed (e.g. Steam asking us to do a full
 *    update after a long disconnect).
 */
import { config } from './config.ts';
import { kv } from './db.ts';
import { bus } from './events.ts';
import { queue, selectedApps } from './queue.ts';
import { steam } from './steam.ts';

let polling = false;

async function pollPics() {
  if (polling || !steam.isOnline()) return;
  polling = true;
  try {
    const last = Number(kv.get('picsChangeNumber') ?? 0);
    const res = await steam.client.getProductChanges(last);
    kv.set('picsChangeNumber', String(res.currentChangeNumber));
    kv.set('lastPicsPoll', String(Date.now()));
    if (!last) return; // first run just establishes a baseline

    // Typings say number[], the wire format is {appid, change_number, …}.
    const changed = new Set(
      (res.appChanges as unknown as (number | { appid: number })[]).map((c) => (typeof c === 'number' ? c : c.appid)),
    );
    const hits = selectedApps().filter((a) => changed.has(a.app_id));
    if (hits.length) {
      bus.log('info', `Steam reports changes for: ${hits.map((a) => a.name).join(', ')}`);
      queue.enqueue(hits.map((a) => a.app_id), 'update');
    }
  } catch (err) {
    bus.log('warn', `PICS poll failed: ${(err as Error).message}`);
  } finally {
    polling = false;
  }
}

export function fullCheck() {
  if (!steam.isOnline()) return;
  kv.set('lastFullCheck', String(Date.now()));
  const apps = selectedApps();
  if (apps.length) queue.enqueue(apps.map((a) => a.app_id), 'scheduled');
}

export function startWatcher() {
  setInterval(pollPics, config.picsPollSeconds * 1000).unref();
  setInterval(fullCheck, config.fullCheckMinutes * 60_000).unref();

  // On (re)login: establish PICS baseline and do a full check straight away.
  steam.client.on('loggedOn', () => {
    queue.resume();
    setTimeout(() => {
      void pollPics();
      fullCheck();
    }, 5_000);
  });
}

export function watcherStatus() {
  const n = (k: string) => (kv.get(k) ? Number(kv.get(k)) : null);
  return {
    picsPollSeconds: config.picsPollSeconds,
    fullCheckMinutes: config.fullCheckMinutes,
    lastPicsPoll: n('lastPicsPoll'),
    lastFullCheck: n('lastFullCheck'),
    changeNumber: n('picsChangeNumber'),
  };
}

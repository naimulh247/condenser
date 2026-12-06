/**
 * Download-size estimates for the library, before a game is added.
 * Uses PICS app info and the same OS/language filters as prefill, but skips the
 * per-depot ownership check (too slow for a whole library), so DLC you don't own
 * can make an estimate a little high.
 */
import { getSettings } from './db.ts';
import { depotWanted, type DepotInfo } from './prefill.ts';
import { steam } from './steam.ts';

const TTL = 60 * 60_000;
const cache = new Map<string, { at: number; bytes: number | null }>();

function settingsKey() {
  const s = getSettings();
  return `${s.os.join(',')}|${s.languages.join(',')}|${s.include32bit}`;
}

export function sizeFromAppinfo(appinfo: { depots?: Record<string, DepotInfo | unknown> } | undefined): number | null {
  if (!appinfo?.depots) return null;
  const s = getSettings();
  let total = 0;
  let any = false;
  for (const [k, d] of Object.entries(appinfo.depots)) {
    if (!/^\d+$/.test(k) || !d || typeof d !== 'object') continue;
    const depot = d as DepotInfo;
    if (depotWanted(depot, s) || depot.dlcappid) continue; // DLC: ownership unknown here
    const pub = depot.manifests!.public!;
    const size = Number((typeof pub === 'object' && (pub.download ?? pub.size)) || depot.maxsize || 0);
    total += size;
    any = true;
  }
  return any ? total : null;
}

/** Sizes for up to 200 apps; null where unknown. */
export async function estimateSizes(appIds: number[]): Promise<Record<number, number | null>> {
  const key = settingsKey();
  const out: Record<number, number | null> = {};
  const todo: number[] = [];
  for (const id of appIds) {
    const hit = cache.get(`${key}:${id}`);
    if (hit && Date.now() - hit.at < TTL) out[id] = hit.bytes;
    else todo.push(id);
  }
  if (todo.length && steam.isOnline()) {
    for (let i = 0; i < todo.length; i += 100) {
      const batch = todo.slice(i, i + 100);
      const res = await steam.client.getProductInfo(batch, [], true);
      for (const id of batch) {
        const bytes = sizeFromAppinfo(res.apps[id]?.appinfo as { depots?: Record<string, DepotInfo> } | undefined);
        cache.set(`${key}:${id}`, { at: Date.now(), bytes });
        out[id] = bytes;
      }
    }
  }
  for (const id of appIds) if (!(id in out)) out[id] = null;
  return out;
}

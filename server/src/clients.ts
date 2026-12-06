/** Friendly names for LAN PCs, set in the UI (AdGuard's reverse DNS often has none). */
import { kv } from './db.ts';

const KEY = 'clientNames';
export const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

export function clientNames(): Record<string, string> {
  return kv.getJson<Record<string, string>>(KEY, {});
}

export function setClientName(ip: string, name: string) {
  const names = clientNames();
  const clean = name.trim().slice(0, 40);
  if (clean) names[ip] = clean;
  else delete names[ip];
  kv.setJson(KEY, names);
}

export const customName = (ip: string): string | null => clientNames()[ip] ?? null;

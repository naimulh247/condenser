import path from 'node:path';

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) throw new Error(`${name} must be an integer, got "${raw}"`);
  return n;
}

/** nginx-style size ("350g", "500m", "1t") → bytes. */
export function parseSize(raw: string | undefined): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kmgt]?)b?\s*$/i.exec(raw ?? '');
  if (!m) return null;
  const mult = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 }[m[2].toLowerCase() as '' | 'k' | 'm' | 'g' | 't'];
  return Math.round(Number(m[1]) * mult);
}

const dataDir = process.env.DATA_DIR ?? path.resolve('data');

export const config = {
  port: int('PORT', 8080),
  dataDir,
  /** Where the built Svelte app lives. */
  webDir: process.env.WEB_DIR ?? path.resolve('../web/dist'),
  /** Used to encrypt the Steam refresh token at rest. Required. */
  secretKey: process.env.SECRET_KEY ?? '',
  /** Optional HTTP basic auth for the UI/API. Both must be set to enable. */
  webUser: process.env.WEB_USER ?? '',
  webPassword: process.env.WEB_PASSWORD ?? '',

  /** How the prefiller reaches LANCache (compose service name). */
  lancacheUrl: (process.env.LANCACHE_URL ?? 'http://lancache').replace(/\/$/, ''),
  /** Host header for chunk requests; LANCache proxies this upstream. */
  steamCdnHost: process.env.STEAM_CDN_HOST ?? 'lancache.steamcontent.com',
  /** Mounted cache volume, only used to report disk usage. */
  cacheMountPath: process.env.CACHE_MOUNT_PATH ?? '/cache',
  /** LANCache's size limit (same CACHE_DISK_SIZE as the lancache service). */
  cacheLimitBytes: parseSize(process.env.CACHE_DISK_SIZE),
  /** LANCache access log (mounted read-only), feeds the network graph. */
  lancacheLogPath: process.env.LANCACHE_LOG ?? '/lancache-logs/access.log',

  /** The LAN IP clients should resolve lancache.steamcontent.com to. */
  cacheIp: process.env.CACHE_IP ?? '',
  /** AdGuard (or any) DNS server used for the "is DNS set up?" check. */
  dnsCheckServer: process.env.DNS_CHECK_SERVER ?? '',

  /** PICS change poll — cheap, near-real-time update detection. */
  picsPollSeconds: int('PICS_POLL_SECONDS', 60),
  /** Fallback full re-check of every selected app. */
  fullCheckMinutes: int('FULL_CHECK_MINUTES', 15),
};

if (!config.secretKey || config.secretKey.length < 16) {
  throw new Error('SECRET_KEY must be set (16+ chars). Generate one with: openssl rand -hex 32');
}

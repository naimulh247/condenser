import fs from 'node:fs/promises';
import { Resolver } from 'node:dns/promises';
import { request } from 'undici';
import { config } from './config.ts';
import { STEAM_UA } from './prefill.ts';

/** Is lancache.steamcontent.com resolving to the cache via AdGuard? */
export async function checkDns() {
  if (!config.dnsCheckServer) return { configured: false as const };
  const resolver = new Resolver({ timeout: 3000, tries: 1 });
  resolver.setServers([config.dnsCheckServer]);
  try {
    const addrs = await resolver.resolve4(config.steamCdnHost);
    return {
      configured: true as const,
      server: config.dnsCheckServer,
      host: config.steamCdnHost,
      addresses: addrs,
      expected: config.cacheIp || null,
      ok: config.cacheIp ? addrs.includes(config.cacheIp) : null,
    };
  } catch (err) {
    return { configured: true as const, server: config.dnsCheckServer, host: config.steamCdnHost, error: (err as Error).message, ok: false };
  }
}

/** Where LANCache's upstream lookups send cache misses (public DNS answer for the Steam host). */
export async function checkUpstream() {
  const resolver = new Resolver({ timeout: 3000, tries: 1 });
  resolver.setServers(['1.1.1.1', '8.8.8.8']);
  try {
    return { host: config.steamCdnHost, addresses: await resolver.resolve4(config.steamCdnHost) };
  } catch (err) {
    return { host: config.steamCdnHost, addresses: [], error: (err as Error).message };
  }
}

/** Is LANCache reachable from this container? */
export async function checkLancache() {
  try {
    const res = await request(`${config.lancacheUrl}/lancache-heartbeat`, {
      headers: { host: config.steamCdnHost, 'user-agent': STEAM_UA },
      headersTimeout: 3000,
    });
    await res.body.dump();
    return { ok: res.statusCode < 500, status: res.statusCode, processedBy: res.headers['x-lancache-processed-by'] ?? null };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function diskUsage() {
  try {
    const s = await fs.statfs(config.cacheMountPath);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return { path: config.cacheMountPath, total, free, used: total - free };
  } catch {
    return null;
  }
}

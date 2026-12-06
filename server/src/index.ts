import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { config } from './config.ts';
import { db, defaultSettings, getSettings, kv, type AppRow, type Settings } from './db.ts';
import { bus, type ServerEvent } from './events.ts';
import { checkDns, checkLancache, diskUsage, startCacheMeasure } from './health.ts';
import { metricsHistory, prune, RANGES, startMetrics, topGames, type RangeKey } from './metrics.ts';
import { netcacheStatus, networkApps, startNetcache, unknownNetworkDepots } from './netcache.ts';
import { purgeApp, purgeStatus, purgeSupport } from './purge.ts';
import { gameDetail } from './gamedetail.ts';
import { estimateSizes } from './estimate.ts';
import { sendWebhook, startNotifier } from './notifier.ts';
import { IPV4, setClientName } from './clients.ts';
import { queue } from './queue.ts';
import { clock } from './schedule.ts';
import { cacheStats, ownIps, resetCacheStats, startStats, statsSnapshot } from './stats.ts';
import { checkUpstream } from './health.ts';
import { steam } from './steam.ts';
import { fullCheck, startWatcher, watcherStatus } from './watcher.ts';

const app = Fastify({ logger: { level: 'warn' } });

// ---------- optional basic auth ----------
if (config.webUser && config.webPassword) {
  const expected = Buffer.from(`Basic ${Buffer.from(`${config.webUser}:${config.webPassword}`).toString('base64')}`);
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/healthz') return;
    const got = Buffer.from(req.headers.authorization ?? '');
    if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) {
      reply.header('www-authenticate', 'Basic realm="Condenser"').code(401).send('Unauthorized');
    }
  });
}

app.get('/healthz', async () => ({ ok: true }));

// ---------- status ----------
app.get('/api/status', async () => {
  const [dns, lancache, disk] = await Promise.all([checkDns(), checkLancache(), diskUsage()]);
  // Same numbers as the Games tab header: all auto-updated games and their total size.
  const totals = db.prepare(
    `SELECT COUNT(*) AS selected,
            COALESCE(SUM(CASE WHEN status = 'cached' THEN 1 ELSE 0 END), 0) AS cached,
            COALESCE(SUM(size_bytes), 0) AS selectedBytes
     FROM apps WHERE selected = 1`,
  ).get();
  const traffic = db.prepare(
    `SELECT EXISTS(SELECT 1 FROM depot_traffic WHERE hit_bytes > 0) AS served,
            EXISTS(SELECT 1 FROM depot_traffic) AS seen`,
  ).get() as { served: number; seen: number };
  const t = totals as { cached: number };
  return {
    steam: steam.status(),
    queue: queue.snapshot(),
    /** First-run checklist. dns is null when it can't be checked (no ADGUARD_IP). */
    setup: {
      lancache: lancache.ok,
      dns: dns.configured ? dns.ok === true : null,
      firstGame: t.cached > 0,
      clientSeen: traffic.seen === 1,
      clientServed: traffic.served === 1,
    },
    watcher: watcherStatus(),
    totals,
    dns,
    lancache,
    disk,
    cacheIp: config.cacheIp || null,
  };
});

app.get('/api/stats', async () => statsSnapshot());

app.get('/api/cache-stats', async () => cacheStats());

/** Name a PC (empty name clears it). */
app.put<{ Params: { ip: string }; Body: { name: string } }>('/api/clients/:ip/name', {
  schema: { body: { type: 'object', required: ['name'], properties: { name: { type: 'string', maxLength: 40 } } } },
}, async (req, reply) => {
  if (!IPV4.test(req.params.ip)) return reply.code(400).send({ error: 'Not an IPv4 address' });
  setClientName(req.params.ip, req.body.name);
  return { ok: true };
});

app.post('/api/cache-stats/reset', async () => {
  resetCacheStats();
  return { ok: true };
});

app.get('/api/network', async () => {
  const [dns, upstream, lancache] = await Promise.all([checkDns(), checkUpstream(), checkLancache()]);
  return {
    cacheIp: config.cacheIp || null,
    steamHost: config.steamCdnHost,
    lancacheUrl: config.lancacheUrl,
    prefillIps: [...ownIps],
    dns,
    upstream,
    lancache,
  };
});

app.get('/api/logs', async () => bus.logs());

const RUN_FILTERS = {
  all: "status != 'running'",
  downloads: "status = 'done'",
  problems: "status IN ('error', 'cancelled')",
} as const;

/** Activity history, newest first, paged by id. Includes per-day totals for the days on this page. */
app.get<{ Querystring: { before?: number; limit?: number; filter?: keyof typeof RUN_FILTERS } }>('/api/runs', {
  schema: {
    querystring: {
      type: 'object',
      properties: {
        before: { type: 'integer', minimum: 1 },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
        filter: { enum: Object.keys(RUN_FILTERS), default: 'all' },
      },
    },
  },
}, async (req) => {
  const { before, limit = 30, filter = 'all' } = req.query;
  const where = RUN_FILTERS[filter];
  const rows = db.prepare(
    `SELECT * FROM runs WHERE ${where} ${before ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT ?`,
  ).all(...(before ? [before, limit + 1] : [limit + 1])) as { id: number; started_at: number }[];
  const runs = rows.slice(0, limit);

  // Totals for each local day shown (whole day, not just this page).
  const dayKey = "date(started_at / 1000, 'unixepoch', 'localtime')";
  const dayList = [...new Set(runs.map((r) => new Date(r.started_at).toLocaleDateString('sv')))];
  const days = dayList.length
    ? db.prepare(
        `SELECT ${dayKey} AS day, COUNT(*) AS runs, SUM(bytes) AS bytes,
                SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS downloads,
                SUM(CASE WHEN status IN ('error', 'cancelled') THEN 1 ELSE 0 END) AS problems
         FROM runs WHERE ${where} AND ${dayKey} IN (${dayList.map(() => '?').join(',')}) GROUP BY day`,
      ).all(...dayList)
    : [];
  return { runs, days, hasMore: rows.length > limit };
});

// ---------- long-term metrics ----------
const rangeSchema = {
  schema: { querystring: { type: 'object', properties: { range: { enum: Object.keys(RANGES), default: '7d' } } } },
};
app.get<{ Querystring: { range: RangeKey } }>('/api/metrics', rangeSchema, async (req) => metricsHistory(req.query.range));
app.get<{ Querystring: { range: RangeKey } }>('/api/metrics/games', rangeSchema, async (req) => topGames(req.query.range));

// ---------- SSE ----------
app.get('/api/events', (req, reply) => {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const send = (e: ServerEvent) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`);
  send({ type: 'auth', data: steam.status() });
  send({ type: 'queue', data: queue.snapshot() });
  bus.on('event', send);
  const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
  req.raw.on('close', () => {
    clearInterval(ping);
    bus.off('event', send);
  });
});

// ---------- auth ----------
app.post('/api/auth/qr', async () => {
  await steam.startQrLogin();
  return steam.login;
});

app.post<{ Body: { accountName: string; password: string } }>('/api/auth/credentials', {
  schema: {
    body: {
      type: 'object',
      required: ['accountName', 'password'],
      properties: { accountName: { type: 'string', minLength: 1 }, password: { type: 'string', minLength: 1 } },
    },
  },
}, async (req, reply) => {
  try {
    await steam.startCredentialLogin(req.body.accountName, req.body.password);
    return steam.login;
  } catch (err) {
    return reply.code(400).send({ error: (err as Error).message });
  }
});

app.post<{ Body: { code: string } }>('/api/auth/guard', {
  schema: { body: { type: 'object', required: ['code'], properties: { code: { type: 'string', minLength: 1 } } } },
}, async (req, reply) => {
  try {
    await steam.submitGuardCode(req.body.code);
    return { ok: true };
  } catch (err) {
    return reply.code(400).send({ error: (err as Error).message });
  }
});

app.post('/api/auth/cancel', async () => {
  steam.cancelLogin();
  return { ok: true };
});

app.post('/api/auth/logout', async () => {
  steam.logout();
  return { ok: true };
});

// ---------- library ----------
app.get<{ Querystring: { refresh?: string } }>('/api/library', async (req, reply) => {
  const rows = new Map(
    (db.prepare('SELECT * FROM apps').all() as unknown as AppRow[]).map((r) => [r.app_id, r]),
  );
  let owned: Awaited<ReturnType<typeof steam.ownedApps>> = [];
  let ownedError: string | null = null;
  try {
    owned = await steam.ownedApps(req.query.refresh === '1');
  } catch (err) {
    ownedError = (err as Error).message;
    if (!rows.size) return reply.code(503).send({ error: ownedError });
  }

  const network = networkApps();
  const net = (id: number) => {
    const n = network.get(id);
    return n
      ? { servedBytes: n.servedBytes, storedBytes: n.storedBytes, clients: n.clients, firstSeen: n.firstSeen, lastSeen: n.lastSeen }
      : null;
  };

  const seen = new Set<number>();
  const apps = owned.map((o) => {
    seen.add(o.appid);
    const r = rows.get(o.appid);
    return {
      appId: o.appid,
      name: o.name,
      icon: o.img_icon_url ?? null,
      owned: true,
      playtimeMinutes: o.playtime_forever ?? 0,
      lastPlayed: o.rtime_last_played ? o.rtime_last_played * 1000 : null,
      selected: !!r?.selected,
      status: r?.status ?? null,
      sizeBytes: r?.size_bytes ?? null,
      lastError: r?.last_error ?? null,
      checkedAt: r?.checked_at ?? null,
      cachedAt: r?.cached_at ?? null,
      network: net(o.appid),
    };
  });
  // Selected apps that aren't in the owned list (e.g. tools/servers added by ID).
  for (const r of rows.values()) {
    if (seen.has(r.app_id) || !r.selected) continue;
    seen.add(r.app_id);
    apps.push({
      appId: r.app_id, name: r.name, icon: null, owned: true, playtimeMinutes: 0, lastPlayed: null,
      selected: true, status: r.status, sizeBytes: r.size_bytes, lastError: r.last_error,
      checkedAt: r.checked_at, cachedAt: r.cached_at, network: net(r.app_id),
    });
  }
  // Games a PC on the network cached that aren't in this account's library
  // (another account / family member). Shown, but can't be prefilled.
  // Skipped while the owned list is unavailable, so owned games aren't mislabelled.
  if (!ownedError) {
    for (const n of network.values()) {
      if (seen.has(n.appId)) continue;
      apps.push({
        appId: n.appId, name: n.name ?? `App ${n.appId}`, icon: null, owned: false, playtimeMinutes: 0,
        lastPlayed: null, selected: false, status: null, sizeBytes: null, lastError: null,
        checkedAt: null, cachedAt: null, network: net(n.appId),
      });
    }
  }
  return {
    apps,
    ownedError,
    networkUnknown: unknownNetworkDepots(),
    networkTracker: { phase: netcacheStatus.phase, lastError: netcacheStatus.lastError },
    purge: { ...purgeSupport(), runningAppId: purgeStatus()?.appId ?? null },
  };
});

app.post<{ Body: { appIds: number[]; selected: boolean; names?: Record<string, string> } }>('/api/library/select', {
  schema: {
    body: {
      type: 'object',
      required: ['appIds', 'selected'],
      properties: {
        appIds: { type: 'array', items: { type: 'integer' }, minItems: 1 },
        selected: { type: 'boolean' },
        names: { type: 'object', additionalProperties: { type: 'string' } },
      },
    },
  },
}, async (req) => {
  const { appIds, selected, names = {} } = req.body;
  const owned = new Map((await steam.ownedApps().catch(() => [])).map((o) => [o.appid, o.name]));
  const upsert = db.prepare(
    `INSERT INTO apps (app_id, name, selected) VALUES (?, ?, ?)
     ON CONFLICT(app_id) DO UPDATE SET selected = excluded.selected`,
  );
  for (const id of appIds) upsert.run(id, owned.get(id) ?? names[id] ?? `App ${id}`, selected ? 1 : 0);
  if (selected) queue.enqueue(appIds, 'selected');
  else appIds.forEach((id) => queue.cancel(id));
  bus.publish({ type: 'apps', data: { appIds } });
  return { ok: true };
});

// ---------- prefill control ----------
app.post<{ Body: { appIds?: number[] } }>('/api/prefill', async (req) => {
  const ids = req.body?.appIds?.length
    ? req.body.appIds
    : (db.prepare('SELECT app_id FROM apps WHERE selected = 1').all() as { app_id: number }[]).map((r) => r.app_id);
  return { queued: queue.enqueue(ids, 'manual') };
});

/** Delete a game's files from LANCache (runs in the background; result goes to the log/Activity). */
app.post<{ Params: { appId: string } }>('/api/purge/:appId', async (req, reply) => {
  const id = Number(req.params.appId);
  if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'Bad app id' });
  const support = purgeSupport();
  if (!support.ok) return reply.code(409).send({ error: support.reason });
  if (purgeStatus()) return reply.code(409).send({ error: `Already deleting ${purgeStatus()!.name}` });
  purgeApp(id).catch((err) => bus.log('error', `Delete from cache failed: ${(err as Error).message}`));
  return reply.code(202).send({ started: true });
});

app.get<{ Params: { appId: string } }>('/api/games/:appId', async (req, reply) => {
  const id = Number(req.params.appId);
  if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: 'Bad app id' });
  return gameDetail(id);
});

/** Send a test message to the given (or saved) webhook; reports the error if it fails. */
app.post<{ Body: { url?: string; avatarUrl?: string } }>('/api/notify/test', async (req, reply) => {
  const url = req.body?.url || getSettings().discordWebhook;
  const avatarUrl = req.body?.avatarUrl ?? getSettings().discordAvatarUrl;
  if (avatarUrl && !/^https:\/\/\S+$/.test(avatarUrl)) return reply.code(400).send({ error: 'Avatar URL must be an https:// link' });
  if (!url) return reply.code(400).send({ error: 'No webhook URL set' });
  try {
    await sendWebhook(url, { kind: 'success', title: 'Condenser is connected', body: "You'll get messages here when games are ready or something fails.", ts: Date.now() }, avatarUrl);
    return { ok: true };
  } catch (err) {
    return reply.code(502).send({ error: (err as Error).message });
  }
});

/** Estimated download sizes for library games (null = unknown / Steam offline). */
app.post<{ Body: { appIds: number[] } }>('/api/estimate', {
  schema: { body: { type: 'object', required: ['appIds'], properties: { appIds: { type: 'array', items: { type: 'integer' }, maxItems: 200 } } } },
}, async (req) => ({ sizes: await estimateSizes(req.body.appIds) }));

app.post('/api/check-now', async () => {
  fullCheck();
  return { ok: true };
});

app.post<{ Params: { appId: string } }>('/api/prefill/:appId/cancel', async (req) => {
  queue.cancel(Number(req.params.appId));
  return { ok: true };
});

/** Forget cached manifests so the next run re-requests everything (cache HITs, fast). */
app.post<{ Params: { appId: string } }>('/api/prefill/:appId/reset', async (req) => {
  const id = Number(req.params.appId);
  db.prepare('DELETE FROM depots WHERE app_id = ?').run(id);
  db.prepare("UPDATE apps SET status = 'pending', cached_at = NULL WHERE app_id = ?").run(id);
  bus.publish({ type: 'apps', data: { appIds: [id] } });
  return { ok: true };
});

// ---------- settings ----------
app.get('/api/settings', async () => ({ ...getSettings(), serverClock: clock() }));

app.put<{ Body: Partial<Settings> }>('/api/settings', {
  schema: {
    body: {
      type: 'object',
      properties: {
        os: { type: 'array', items: { enum: ['windows', 'macos', 'linux'] }, minItems: 1 },
        languages: { type: 'array', items: { type: 'string' }, minItems: 1 },
        include32bit: { type: 'boolean' },
        concurrency: { type: 'integer', minimum: 1, maximum: 128 },
        retentionDays: { enum: [7, 30, 90, 180, 365] },
        scheduleEnabled: { type: 'boolean' },
        scheduleStart: { type: 'string', pattern: '^([01]?\\d|2[0-3]):[0-5]\\d$' },
        scheduleEnd: { type: 'string', pattern: '^([01]?\\d|2[0-3]):[0-5]\\d$' },
        bandwidthMbps: { type: 'integer', minimum: 0, maximum: 100000 },
        discordWebhook: { type: 'string', maxLength: 500, pattern: '^(https?://\\S+)?$' },
        discordAvatarUrl: { type: 'string', maxLength: 500, pattern: '^(https://\\S+)?$' },
        notifyCategories: { type: 'array', items: { enum: ['ready', 'failed', 'deleted'] }, uniqueItems: true },
      },
      additionalProperties: false,
    },
  },
}, async (req) => {
  const next = { ...defaultSettings, ...getSettings(), ...req.body };
  kv.setJson('settings', next);
  if (req.body.retentionDays !== undefined) prune();
  if (req.body.scheduleEnabled !== undefined || req.body.scheduleStart || req.body.scheduleEnd) queue.resume();
  return next;
});

// ---------- static web app ----------
if (fs.existsSync(config.webDir)) {
  // index.html must always be revalidated (it names the current hashed bundle); hashed assets never change.
  const cacheHeaders = (reply: { header(k: string, v: string): unknown }, file: string) =>
    reply.header('cache-control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
  await app.register(fastifyStatic, { root: config.webDir, wildcard: false, cacheControl: false, setHeaders: cacheHeaders });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || req.url.startsWith('/assets/')) return reply.code(404).send({ error: 'Not found' });
    reply.header('cache-control', 'no-cache');
    return reply.sendFile('index.html');
  });
}

// Anything left 'running'/'queued' from a previous crash is stale.
db.exec("UPDATE apps SET status = 'outdated' WHERE status IN ('running', 'queued')");
db.exec("UPDATE runs SET status = 'cancelled', finished_at = started_at WHERE status = 'running'");
// Older versions logged every 15-min background check as "Up to date"; that's noise, not history.
db.exec("DELETE FROM runs WHERE status = 'up_to_date' AND reason IN ('scheduled', 'update')");

startWatcher();
startStats();
startNetcache();
startNotifier();
startMetrics();
startCacheMeasure();
steam.resume();

await app.listen({ host: '0.0.0.0', port: config.port });
console.log(`Condenser listening on :${config.port}`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    steam.client.logOff();
    db.close();
    process.exit(0);
  });
}

import fs from 'node:fs';
import crypto from 'node:crypto';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { config } from './config.ts';
import { db, defaultSettings, getSettings, kv, type AppRow, type Settings } from './db.ts';
import { bus, type ServerEvent } from './events.ts';
import { checkDns, checkLancache, diskUsage } from './health.ts';
import { queue } from './queue.ts';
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
      reply.header('www-authenticate', 'Basic realm="steam-cacher"').code(401).send('Unauthorized');
    }
  });
}

app.get('/healthz', async () => ({ ok: true }));

// ---------- status ----------
app.get('/api/status', async () => {
  const [dns, lancache, disk] = await Promise.all([checkDns(), checkLancache(), diskUsage()]);
  const totals = db.prepare(
    `SELECT COUNT(*) AS selected,
            SUM(CASE WHEN status = 'cached' THEN 1 ELSE 0 END) AS cached,
            COALESCE(SUM(CASE WHEN status = 'cached' THEN size_bytes ELSE 0 END), 0) AS cachedBytes
     FROM apps WHERE selected = 1`,
  ).get();
  return {
    steam: steam.status(),
    queue: queue.snapshot(),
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

app.get('/api/runs', async () =>
  db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 100').all(),
);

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

  const seen = new Set<number>();
  const apps = owned.map((o) => {
    seen.add(o.appid);
    const r = rows.get(o.appid);
    return {
      appId: o.appid,
      name: o.name,
      icon: o.img_icon_url ?? null,
      playtimeMinutes: o.playtime_forever ?? 0,
      lastPlayed: o.rtime_last_played ? o.rtime_last_played * 1000 : null,
      selected: !!r?.selected,
      status: r?.status ?? null,
      sizeBytes: r?.size_bytes ?? null,
      lastError: r?.last_error ?? null,
      checkedAt: r?.checked_at ?? null,
      cachedAt: r?.cached_at ?? null,
    };
  });
  // Selected apps that aren't in the owned list (e.g. tools/servers added by ID).
  for (const r of rows.values()) {
    if (seen.has(r.app_id) || !r.selected) continue;
    apps.push({
      appId: r.app_id, name: r.name, icon: null, playtimeMinutes: 0, lastPlayed: null,
      selected: true, status: r.status, sizeBytes: r.size_bytes, lastError: r.last_error,
      checkedAt: r.checked_at, cachedAt: r.cached_at,
    });
  }
  return { apps, ownedError };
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
app.get('/api/settings', async () => getSettings());

app.put<{ Body: Partial<Settings> }>('/api/settings', {
  schema: {
    body: {
      type: 'object',
      properties: {
        os: { type: 'array', items: { enum: ['windows', 'macos', 'linux'] }, minItems: 1 },
        languages: { type: 'array', items: { type: 'string' }, minItems: 1 },
        include32bit: { type: 'boolean' },
        concurrency: { type: 'integer', minimum: 1, maximum: 128 },
      },
      additionalProperties: false,
    },
  },
}, async (req) => {
  const next = { ...defaultSettings, ...getSettings(), ...req.body };
  kv.setJson('settings', next);
  return next;
});

// ---------- static web app ----------
if (fs.existsSync(config.webDir)) {
  await app.register(fastifyStatic, { root: config.webDir, wildcard: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/') || req.url.startsWith('/assets/')) return reply.code(404).send({ error: 'Not found' });
    return reply.sendFile('index.html');
  });
}

// Anything left 'running'/'queued' from a previous crash is stale.
db.exec("UPDATE apps SET status = 'outdated' WHERE status IN ('running', 'queued')");
db.exec("UPDATE runs SET status = 'cancelled', finished_at = started_at WHERE status = 'running'");

startWatcher();
startStats();
steam.resume();

await app.listen({ host: '0.0.0.0', port: config.port });
console.log(`steam-cacher listening on :${config.port}`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    steam.client.logOff();
    db.close();
    process.exit(0);
  });
}

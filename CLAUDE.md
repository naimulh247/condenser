# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Condenser: a web UI and prefill engine for a Steam [LANCache](https://lancache.net) (an nginx caching proxy). It's a pnpm workspace with two packages, `server/` (Node 24, Fastify, `steam-user`/`steam-session`, SQLite via `node:sqlite`) and `web/` (Svelte 5 runes, Vite, Tailwind v4). In production, `docker-compose.yml` runs `lancachenet/monolithic` next to one Condenser container that serves the built web app and the API on :8080.

## Commands

```sh
pnpm install
SECRET_KEY=dev-secret-0123456789 CACHE_MOUNT_PATH=/ pnpm dev:server   # API on :8080 (node --watch, runs .ts directly)
pnpm dev:web                                                          # UI on :5173, proxies /api to :8080
pnpm check    # tsc --noEmit (server) + svelte-check (web); this is what CI runs
pnpm build    # tsc to server/dist, vite build to web/dist
docker compose up -d --build                                          # full stack, needs a filled-in .env
```

There is no test suite and no linter. CI (`.github/workflows/ci.yml`) runs `pnpm check`, `pnpm build` and a Docker build. Use pnpm, not npm.

The server requires `SECRET_KEY` (16+ chars) or it throws at startup. Without a LANCache/Steam login it still boots; health checks just report failures. Dev data goes to `server/data/` (`DATA_DIR`).

## Server architecture (`server/src`)

- **Runs TypeScript directly in dev** (`--experimental-strip-types`), so the tsconfig enforces `erasableSyntaxOnly` and `verbatimModuleSyntax`: no enums, namespaces or parameter properties; use `import type`; import local files with the `.ts` extension (`rewriteRelativeImportExtensions` turns them into `.js` on build).
- **`index.ts`** holds every HTTP route (`/api/*`, `/healthz`), the optional basic-auth hook, the SSE endpoint `/api/events`, and calls each module's `start*()` at the bottom. Modules are singletons created at import time (`steam`, `queue`, `bus`, `db`).
- **`events.ts`**: the `bus` EventEmitter. Modules call `bus.publish`, `bus.log` or `bus.notify`. Every event goes to browsers over SSE. Notices also go to `notifier.ts` (Discord webhook). For an `apps` event the client just refetches.
- **`db.ts`**: one SQLite file (`condenser.db`). The schema is `CREATE TABLE IF NOT EXISTS` plus ad-hoc guarded `ALTER TABLE` migrations in the same file. Settings live in the `kv` table (`getSettings`/`defaultSettings`).
- **Prefill pipeline**: `watcher.ts` (PICS change poll + periodic full check) → `queue.ts` (a single-worker queue; it enforces the download window from `schedule.ts`; jobs not marked `manual` pause when the window closes) → `prefill.ts` (plan depots/manifests, then GET every chunk from `LANCACHE_URL` with Steam's user-agent so the cache key matches real clients, and discard the body). `steam.ts` wraps login, PICS, manifests and depot keys. Getting a depot key is how ownership is checked.
- **LANCache log consumers**: `netcache.ts` tails LANCache's `access.log` (and imports rotated history on first start) to find games that LAN clients cached themselves, and feeds `game_hourly`. `stats.ts` is a 1 s throughput sampler (internet / LAN / prefill). `metrics.ts` turns that into per-minute rows kept for `retentionDays`. Prefill requests carry `Referer: condenser-prefill` so they're told apart from client traffic.
- **`purge.ts`** deletes a game's nginx cache files. It computes `md5("steam" + "/depot/<id>/chunk/<sha>" + "bytes=<range>")` paths and only deletes a file whose `KEY:` header matches. The container runs as `APP_UID` (default 33, www-data) so it can delete LANCache's files (see `docker-entrypoint.sh`).
- **`config.ts`**: all env vars. Sizes like `CACHE_DISK_SIZE` are nginx-style and binary (`g` = GiB). nginx only accepts `k`/`m`/`g`.

## Web architecture (`web/src`)

- `lib/api.ts` is the typed fetch client and the place for response types shared with the server. Keep it in sync with the route handlers in `server/src/index.ts`; nothing generates it.
- `lib/live.svelte.ts` is a global rune store fed by the SSE stream (`live.steam`, `live.queue`, `live.progress`, `live.stats`, `live.appsVersion`, …). Components read it directly. `appsVersion` is bumped to trigger refetches.
- `App.svelte` switches tabs (Games, Stats, Activity, Settings). Components live in `components/`.

## Conventions

- User-facing copy (README, UI strings, logs) is plain and direct, and uses "Condenser" (the old name was `steam-cache`/`steam-cacher`; `db.ts` and `crypto.ts` keep migration code for it).
- `lancache-dns/` is an ignored local checkout of the upstream `lancachenet/lancache-dns` repo for reference, not part of this project.

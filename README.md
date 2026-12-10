<h1>
  <img src="web/public/favicon.svg" width="40" alt="" align="top">
  Condenser
</h1>

[![CI](https://github.com/naimulh247/condenser/actions/workflows/ci.yml/badge.svg)](https://github.com/naimulh247/condenser/actions/workflows/ci.yml)
[![License: GPL v3](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)

**Manage your Steam LAN cache remotely, and cache games ahead of time.** Download a game once; every PC on your LAN installs and updates it at LAN speed.

[LANCache](https://lancache.net) only stores a game after someone on your network downloads it, and it has no interface of its own. Condenser adds a web app you can open from any browser on your network (or over a VPN), on your phone or another PC, to run the cache without touching the server:

- **Prefill (cache ahead of time):** sign in with your Steam account, pick games, and Condenser downloads them into the cache *before* anyone installs them. The first install is fast too, not just the second.
- **Stay ahead of updates:** new builds are pulled into the cache automatically as they're released, so patch day is a LAN-speed download for everyone.
- **Manage it remotely:** see what's cached, what PCs are downloading, and how much bandwidth you've saved; add, update or delete games; get notified on Discord.

Clients need no setup beyond using your DNS server.

![Games tab: cached games with live progress, games PCs cached on their own, and your library](docs/screenshots/games.png)

## Features

- **Prefill from your library.** Sign in with a Steam Mobile QR code (or password + Steam Guard), pick games, and Condenser pulls them into the cache. Sizes are shown before you add anything, with a warning if a game won't fit.
- **Auto-updates.** New builds are detected within about a minute (Steam's PICS change feed) and downloaded in the background, optionally only inside a nightly window and under a speed limit.
- **See what your network cached.** Games PCs downloaded through the cache on their own show up too, with one click to keep them updated.
- **Delete games from the cache.** LANCache has no purge feature; Condenser finds a game's files and removes them, checking each file's cache key first.
- **Stats.** Live throughput, hit rate, data saved, top games and per-PC usage, kept for 7 days to a year.
- **Notifications.** Toasts in the UI, Discord webhook messages (with a goofy bot avatar), and desktop notifications over HTTPS.
- **A setup checklist** that tells you exactly what's missing until everything works.

<table>
  <tr>
    <td><img src="docs/screenshots/stats.png" alt="Stats tab: live network and disk charts, hit rate, downloads by day, top games and clients"></td>
    <td><img src="docs/screenshots/game-detail.png" alt="Game detail panel: build status, 30-day trend, parts and which PCs downloaded it"></td>
  </tr>
</table>

## How it works

```
 PCs on your LAN ──DNS──▶ your DNS server ── lancache.steamcontent.com → CACHE_IP
        │
        └──HTTP (game chunks)──▶ lancache :80 ──miss──▶ Steam CDN
                                     ▲
 Condenser :8080 ────────────────────┘  prefill: requests every chunk through the cache, discards it
```

Steam clients look up `lancache.steamcontent.com`. When it resolves to a LAN address, they send their downloads there. The first request for each chunk goes to Steam and is stored; every later request is served from disk.

## Requirements

- A **Linux host** with Docker and Docker Compose v2, and a **static LAN IP** for the cache. Port 80 on that IP must be free.
- **Disk space** for the cache. Bigger is better; LANCache evicts the least recently used games when it's full.
- A **DNS server your PCs use** that can add a custom record: AdGuard Home, Pi-hole, or most routers.

## Quick start

```sh
git clone https://github.com/naimulh247/condenser.git && cd condenser
cp .env.example .env
openssl rand -hex 32          # paste into SECRET_KEY in .env
nano .env                     # set CACHE_IP, CACHE_ROOT, CACHE_DISK_SIZE, WEB_PASSWORD
sudo mkdir -p /srv/lancache/{cache,logs}   # your CACHE_ROOT
docker compose up -d --build
```

Open `http://<server>:8080`, sign in to Steam and follow the setup checklist.

### Point Steam at the cache (DNS)

Add **one** DNS record: `lancache.steamcontent.com` → your `CACHE_IP`. That's the complete list for Steam ([uklans/cache-domains](https://github.com/uklans/cache-domains/blob/master/steam.txt)).

- **AdGuard Home:** Filters → DNS rewrites → Add DNS rewrite.
- **Pi-hole:** Local DNS Records (Settings → Local DNS Records on v6).
- **Others:** any "local DNS record" or "host override" feature works.

Restart Steam on each PC afterwards. Set `ADGUARD_IP` (any DNS server works) so Condenser can confirm the record is in place.

## Configuration

Everything is set in `.env`:

| Variable | Default | What it does |
|---|---|---|
| `CACHE_IP` | *required* | LAN IP of the host. LANCache listens on port 80 here. |
| `CACHE_ROOT` | *required* | Host folder for the cache (`cache/`) and LANCache's logs (`logs/`). |
| `CACHE_DISK_SIZE` | `350g` | Cache size limit. Leave 10–15% of the disk free for overhead. |
| `SECRET_KEY` | *required* | Encrypts the stored Steam session. Changing it means signing in again. |
| `WEB_USER` / `WEB_PASSWORD` | off | Basic auth for the web UI. **Set these.** The UI holds a Steam session. |
| `WEB_PORT` / `WEB_BIND` | `8080` / `0.0.0.0` | Where the web UI listens. |
| `ADGUARD_IP` | off | DNS server to query for the setup check. |
| `TZ` | `UTC` | Time zone for the download window, charts and day grouping. |
| `UPSTREAM_DNS` | `1.1.1.1 1.0.0.1` | Resolver LANCache uses for cache misses. Must **not** be your own DNS server (it would loop). |
| `PICS_POLL_SECONDS` / `FULL_CHECK_MINUTES` | `60` / `15` | How often to check Steam for new builds. |
| `APP_UID` / `APP_GID` | `33` | User Condenser runs as. Must own LANCache's files (www-data = 33) so it can delete them. |
| `CONDENSER_DATA_VOLUME` | `condenser_data` | Docker volume for Condenser's database. |

Download window, speed limit, OS/language filters, history retention and notifications are set in the web UI under **Settings**.

## Upgrading from the old `steam-cache` name

Earlier versions used the compose project `steam-cache` and service `steam-cacher`. To upgrade without losing your Steam login, selections or history:

```sh
docker compose -p steam-cache down       # stop the old project (frees port 80)
echo 'CONDENSER_DATA_VOLUME=steam-cache_steam-cacher-data' >> .env
docker compose up -d --build
```

On first start Condenser renames its database file and re-encrypts the stored Steam token under its new name automatically. The cache itself lives in `CACHE_ROOT` and isn't touched.

## Security

- The web UI can download and delete games and holds a Steam session token. Keep it on your LAN and set `WEB_PASSWORD`. For remote access, put it behind a VPN or an HTTPS reverse proxy.
- The Steam token is stored with AES-256-GCM, keyed by `SECRET_KEY`. Your Steam password is never stored.
- Condenser only downloads parts of games your account owns. Steam only hands out depot keys for those, and that's the check.

## Under the hood

<details>
<summary>Prefill, updates, network detection, purge and storage</summary>

- **Prefill.** For each game, Condenser reads its depots and current manifest IDs via PICS and filters them by OS, language and 32/64-bit. It downloads each manifest from Steam, then requests every chunk from `http://lancache/depot/<id>/chunk/<sha>` with `User-Agent: Valve/Steam HTTP Client 1.0`. LANCache stores Steam content under a key built from that user-agent plus the URL path, so prefilled chunks are the same cache entries real clients ask for. The response bodies are discarded.
- **Updates.** Every 60 s, Condenser asks Steam for its PICS change list and re-queues selected games that changed. Every 15 minutes it re-checks all of them. It only downloads parts whose manifest changed; chunks already cached come back as fast hits.
- **Download window.** Automatic jobs (updates, scheduled checks, newly added games) wait for the window. Manual "Download now" ignores it. A job still running when the window closes pauses and resumes later, mostly as cache hits. The speed limit paces all download workers together.
- **Network-cached games.** Condenser reads LANCache's access log, including its history and rotated files on first start. Every chunk request names its depot, and depots are matched to games via your library's depot lists. Prefill requests carry `Referer: condenser-prefill` so they aren't counted as PC downloads.
- **Purge.** LANCache stores each chunk as an nginx cache file named `md5("steam" + "/depot/<id>/chunk/<sha>" + "bytes=<range>")`. Condenser computes those paths from the log history plus the current manifests, and only deletes a file whose stored `KEY:` header matches. Disk space is freed immediately; LANCache's own size counter catches up as entries age out, or on restart.
- **Storage.** SQLite in the `condenser_data` volume: selections, cached manifests, run history, per-minute traffic, per-game hourly hits, settings and the encrypted Steam token.

</details>

## Limitations

- Only public branches are cached; betas aren't.
- Shared redistributables (DirectX, VC++ runtimes) are skipped. They're small, and PCs fetch them from Steam.
- Condenser doesn't notice when LANCache evicts a game to make room, so it may still be listed as cached.
- Purge can only find chunks that appear in the LANCache log or the current build.
- Desktop notifications need HTTPS (or `localhost`); Discord works anywhere.

## Development

```sh
pnpm install
SECRET_KEY=dev-secret-0123456789 CACHE_MOUNT_PATH=/ pnpm dev:server   # API on :8080
pnpm dev:web                                                          # UI on :5173, proxies /api
pnpm check                                                            # type-check server and web
```

The server is Node 24 + Fastify + [`steam-user`](https://github.com/DoctorMcKay/node-steam-user) / [`steam-session`](https://github.com/DoctorMcKay/node-steam-session), with SQLite from `node:sqlite`. The web UI is Svelte 5 + Vite + Tailwind CSS.

## Credits

- [LANCache](https://lancache.net) does the caching; [uklans/cache-domains](https://github.com/uklans/cache-domains) maintains the DNS list.
- [DoctorMcKay](https://github.com/DoctorMcKay)'s `steam-user` and `steam-session` handle Steam login and manifests.
- The prefill approach is inspired by [SteamPrefill](https://github.com/tpill90/steam-lancache-prefill).

## License

Condenser is free software under the [GNU General Public License v3.0 or later](LICENSE). You can use, modify and share it; if you distribute a modified version, you must share its source under the same license.

Condenser is not affiliated with or endorsed by Valve. Steam is a trademark of Valve Corporation. Game artwork shown in the UI and screenshots belongs to its respective owners.

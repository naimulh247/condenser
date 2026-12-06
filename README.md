# Condenser

<img src="web/public/favicon.svg" width="72" alt="Condenser logo: vapor condensing into a droplet over a disk">

A LANCache instance plus a small web app that logs into Steam, lets you pick games
from your library, **prefills** them into the cache, and keeps them updated
automatically. Any PC on the network that uses your AdGuard DNS then installs and
updates those games at LAN speed, with no per-device setup.

```
LAN clients ──DNS──▶ AdGuard ── lancache.steamcontent.com → CACHE_IP
     └──HTTP──▶ lancache (:80) ──miss──▶ Steam CDN
                    ▲
Condenser (:8080) ───┘  pulls every chunk through the cache, discards the data
```

The compose service, Docker volume and database still use the internal name
`steam-cacher`, so existing installs keep their data and Steam login after the rename.

## Deploy

```sh
cp .env.example .env          # set CACHE_IP, CACHE_ROOT, SECRET_KEY, WEB_PASSWORD
mkdir -p /srv/lancache/{cache,logs}
docker compose up -d --build
```

Open `http://<host>:8080` and sign in with the Steam Mobile app QR code (or
password + Steam Guard). Tick the games you want cached.

### AdGuard Home

**Filters → DNS rewrites → Add DNS rewrite**

| Domain | Answer |
|---|---|
| `lancache.steamcontent.com` | your `CACHE_IP` |

That's the whole upstream list for Steam ([uklans/cache-domains `steam.txt`](https://github.com/uklans/cache-domains/blob/master/steam.txt)).
When a Steam client sees that name resolve to a LAN address, it sends its content
downloads to the cache. Restart Steam on clients after adding the rewrite.

## How it works

- **Prefill.** For each selected game: read the depots and current manifest IDs via
  PICS, then filter by OS, language and 32/64-bit (Settings tab). Depots you don't own
  are skipped (a depot key request is the ownership check). The app downloads each
  manifest and requests every chunk from `http://lancache/depot/<id>/chunk/<sha>`
  with `Host: lancache.steamcontent.com` and `User-Agent: Valve/Steam HTTP Client 1.0`.
  LANCache stores Steam content under a key built from that user-agent plus the URL
  path, so prefilled chunks are the same cache entries real clients ask for.
- **Updates.** Every 60s the app asks Steam for its PICS change list and re-queues any
  selected game that changed. Every 15 min it re-checks all selected games as a safety
  net. It only downloads depots whose manifest ID changed, and chunks that are already
  cached come back as fast HITs.
- **Stats.** Once a second the app reads LANCache's access log (mounted read-only) to split traffic
  into internet downloads (cache misses) and LAN clients, and reads `/proc/diskstats` for the
  cache disk. It also keeps hit-rate totals per day and per client IP, with names from AdGuard
  reverse DNS. All of this is on the Stats tab. Network speeds are shown in Mbps, like speedtest.net.
- **History.** Per-minute network/disk totals and per-game cache hits per hour are stored in
  SQLite for a configurable period (Settings → Stats & history, 7 days to 1 year; a few MB
  a month). The Stats tab shows them for 24h / 7d / 30d / 90d / 1y with a Top games list.
  Activity only lists downloads, errors and manual checks. Background checks that find nothing
  are left out, and repeats of the same error are merged into one row with a count.
- **Games cached by your network.** Games a PC downloaded through the cache, without
  being added in the UI, show up under "Cached by your network" on the Games tab. On
  first start the app reads LANCache's whole log history (including rotated files),
  then follows new lines. Each chunk request names its depot. Depots are matched to
  games using your library's depot lists, then by checking nearby app IDs; anything
  left over shows as unmatched. **Keep updated** adds a game to auto-update, and its
  first run is mostly cache hits. Prefill requests send
  `Referer: steam-cacher-prefill`, which LANCache logs, so they aren't counted as PC
  downloads.
- **Deleting a game from the cache.** On the Games tab, **Remove → Delete from cache**
  (or **Delete** on a network-cached game) removes the game's files from LANCache.
  LANCache has no purge API, so Condenser computes each chunk's nginx cache file path
  (MD5 of `steam` + `/depot/<id>/chunk/<sha>` + the 1 MiB slice range). It only deletes
  a file after checking that the file's stored `KEY:` header matches. Chunks come from
  the LANCache log history, which includes older builds, plus the current build's
  manifests from Steam. The container runs as uid 33 (LANCache's `www-data`) with the
  cache mounted writable so it can delete these files. Set `APP_UID`/`APP_GID` if your
  LANCache uses a different owner. Disk space is freed immediately. LANCache's own size
  accounting catches up as old entries age out, or straight away if you restart the
  `lancache` container.
- **State.** SQLite in the `steam-cacher-data` volume holds selections, which
  manifest is cached for each depot, run history, and the Steam refresh token
  (AES-256-GCM, keyed by `SECRET_KEY`).

## Development

```sh
pnpm install
SECRET_KEY=dev-secret-0123456789 CACHE_MOUNT_PATH=/ pnpm dev:server   # :8080
pnpm dev:web                                                          # :5173, proxies /api
pnpm check
```

## Limitations

- Only the public branch is cached. Betas and password-protected branches are not.
- Shared redistributable depots (DirectX, VC++ runtimes) are skipped. Clients still
  fetch those from Steam, but they're small.
- The cache evicts the least-recently-used content once it reaches `CACHE_DISK_SIZE`.
  The app doesn't notice evictions; call
  `POST /api/prefill/:id/reset` to make an app re-pull everything on its next run.
  The same applies to "Cached by your network": a game stays listed after eviction.
- Deleting from the cache only finds chunks that appear in the LANCache log or in the
  current build. Chunks from builds downloaded before the log began can't be found;
  LANCache evicts them on its own over time.
- Network-cached sizes count what PCs pulled from Steam, so a partial install (only some
  depots or languages) shows as partly cached. The log doesn't record which game
  version a chunk belongs to.

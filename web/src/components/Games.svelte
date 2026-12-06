<script lang="ts">
  import { api, fmtAgo, fmtBytes, fmtMbps, fmtTime, type LibraryApp, type LibraryResponse } from '../lib/api';
  import { live } from '../lib/live.svelte';
  import StatusBadge from './StatusBadge.svelte';
  import { fly } from 'svelte/transition';
  import { toasts } from '../lib/toast.svelte';
  import { detail } from '../lib/detail.svelte';

  type Sort = 'recent' | 'playtime' | 'name';

  let apps = $state<LibraryApp[]>([]);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let query = $state('');
  let sort = $state<Sort>('recent');
  let limit = $state(60);
  let pending = $state(new Set<number>());
  /** Cached game whose Remove choices are open. */
  let removing = $state<number | null>(null);
  /** Network game awaiting a second click to delete. */
  let confirmDelete = $state<number | null>(null);
  let purge = $state<LibraryResponse['purge'] | null>(null);
  let brokenArt = $state(new Set<number>());
  let unknown = $state<LibraryResponse['networkUnknown'] | null>(null);
  let tracker = $state<LibraryResponse['networkTracker'] | null>(null);

  async function load(refresh = false) {
    try {
      const res = await api.library(refresh);
      apps = res.apps;
      error = res.ownedError;
      unknown = res.networkUnknown;
      tracker = res.networkTracker;
      purge = res.purge;
    } catch (e) {
      error = (e as Error).message;
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void live.appsVersion;
    void load();
  });

  // Problems first, then running/queued, then by name.
  const order: Record<string, number> = { error: 0, outdated: 1, running: 2, queued: 3, pending: 4, cached: 5 };
  const cached = $derived(
    apps
      .filter((a) => a.selected)
      .sort((a, b) => (order[a.status ?? 'pending'] ?? 9) - (order[b.status ?? 'pending'] ?? 9) || a.name.localeCompare(b.name)),
  );
  const cachedSize = $derived(cached.reduce((s, a) => s + (a.sizeBytes ?? 0), 0));

  // Games PCs pulled through the cache that aren't on the auto-update list.
  const onNetwork = $derived(
    apps.filter((a) => !a.selected && a.network).sort((a, b) => b.network!.lastSeen - a.network!.lastSeen),
  );
  const onNetworkSize = $derived(onNetwork.reduce((s, a) => s + a.network!.storedBytes, 0));

  // ---- sizes + space check for library cards ----
  let sizes = $state<Record<number, number | null>>({});
  let confirmAdd = $state<number | null>(null);
  $effect(() => {
    const ids = library.slice(0, limit).map((a) => a.appId).filter((id) => !(id in sizes));
    if (!ids.length) return;
    const t = setTimeout(() => {
      api.estimate(ids.slice(0, 200)).then((r) => (sizes = { ...sizes, ...r.sizes })).catch(() => {});
    }, 250);
    return () => clearTimeout(t);
  });

  /** Why adding this game is a problem for space, if it is. */
  function spaceIssue(id: number): { level: 'soft' | 'hard'; text: string } | null {
    const size = sizes[id];
    const d = live.status?.disk;
    if (!size || !d) return null;
    if (size > d.free) return { level: 'hard', text: `Needs ~${fmtBytes(size)} but only ${fmtBytes(d.free)} is free on the disk.` };
    const c = d.cache;
    if (c?.limit && size > c.limit - c.bytes)
      return { level: 'soft', text: `~${fmtBytes(size)} won't fit in the cache's free space (${fmtBytes(Math.max(0, c.limit - c.bytes))}). LANCache will remove the least recently used games to make room.` };
    return null;
  }

  function addFromLibrary(app: LibraryApp) {
    const issue = spaceIssue(app.appId);
    if (issue && confirmAdd !== app.appId) {
      confirmAdd = app.appId;
      setTimeout(() => {
        if (confirmAdd === app.appId) confirmAdd = null;
      }, 6000);
      return;
    }
    confirmAdd = null;
    if (issue) toasts.push({ kind: 'warn', title: `Adding ${app.name} anyway`, body: issue.text });
    void setSelected(app, true);
  }

  // ---- bulk add (select mode) ----
  let selecting = $state(false);
  let picked = $state(new Set<number>());
  let bulkBusy = $state(false);
  const pickedApps = $derived(apps.filter((a) => picked.has(a.appId) && a.owned && !a.selected && !a.network));
  const pickedSize = $derived(pickedApps.reduce((s, a) => s + (sizes[a.appId] ?? 0), 0));
  const pickedUnknown = $derived(pickedApps.filter((a) => !sizes[a.appId]).length);
  const bulkIssue = $derived.by(() => {
    const d = live.status?.disk;
    if (!pickedSize || !d) return null;
    if (pickedSize > d.free) return { level: 'hard', text: `Only ${fmtBytes(d.free)} free on the disk` };
    const c = d.cache;
    if (c?.limit && pickedSize > c.limit - c.bytes) return { level: 'soft', text: 'More than the cache has free; older games will be evicted' };
    return null;
  });

  function togglePick(id: number) {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    picked = next;
  }
  function pickTopPlayed(n = 10) {
    // Same pool as the library list below (network-cached games have their own section).
    const top = apps
      .filter((a) => a.owned && !a.selected && !a.network && a.playtimeMinutes > 0)
      .sort((a, b) => b.playtimeMinutes - a.playtimeMinutes)
      .slice(0, n);
    picked = new Set(top.map((a) => a.appId));
    // Make sure they're visible and sized.
    query = '';
    sort = 'playtime';
    limit = Math.max(limit, n);
  }
  function pickShown() {
    picked = new Set(library.slice(0, limit).map((a) => a.appId));
  }
  function startSelecting() {
    selecting = true;
    confirmAdd = null;
  }
  function stopSelecting() {
    selecting = false;
    picked = new Set();
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && selecting && !detail.appId) stopSelecting();
  }
  async function cachePicked() {
    const list = pickedApps;
    if (!list.length) return;
    bulkBusy = true;
    try {
      await api.select(list.map((a) => a.appId), true);
      for (const a of list) a.selected = true;
      toasts.push({
        kind: 'success',
        title: `Added ${list.length} game${list.length === 1 ? '' : 's'}`,
        body: `${pickedSize ? `~${fmtBytes(pickedSize)} to download. ` : ''}They'll download one after another.`,
      });
      stopSelecting();
    } catch (e) {
      toasts.push({ kind: 'error', title: "Couldn't add those games", body: (e as Error).message });
    } finally {
      bulkBusy = false;
    }
  }

  const library = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return apps
      .filter((a) => a.owned && !a.selected && !a.network && (!q || a.name.toLowerCase().includes(q) || String(a.appId) === q))
      .sort((a, b) =>
        sort === 'name'
          ? a.name.localeCompare(b.name)
          : sort === 'playtime'
            ? b.playtimeMinutes - a.playtimeMinutes
            : (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0),
      );
  });

  async function setSelected(app: LibraryApp, selected: boolean) {
    pending = new Set(pending).add(app.appId);
    try {
      await api.select([app.appId], selected);
      app.selected = selected;
      if (!selected) removing = null;
      toasts.push(
        selected
          ? { kind: 'success', title: `Added ${app.name}`, body: 'Downloading it into the cache now. It will be kept up to date.' }
          : { kind: 'info', title: `Stopped updating ${app.name}`, body: 'Its files stay in the cache until LANCache needs the space.' },
      );
    } catch (e) {
      toasts.push({ kind: 'error', title: `Couldn't update ${app.name}`, body: (e as Error).message });
    } finally {
      pending.delete(app.appId);
      pending = new Set(pending);
    }
  }

  // ---- delete from cache (purge) ----
  const deleting = (id: number) => purge?.runningAppId === id;
  const canPurge = $derived(!!purge?.ok && !purge.runningAppId);
  const purgeTitle = $derived(
    !purge?.ok
      ? (purge?.reason ?? 'Deleting from the cache is unavailable')
      : purge.runningAppId
        ? 'Another game is being deleted'
        : 'Delete this game\'s files from the cache. PCs will download it from Steam again next time.',
  );
  /** Best estimate of what a purge frees. */
  const purgeSize = (a: LibraryApp) => Math.max(a.sizeBytes ?? 0, a.network?.storedBytes ?? 0);

  async function purgeGame(app: LibraryApp) {
    removing = null;
    confirmDelete = null;
    pending = new Set(pending).add(app.appId);
    try {
      await api.purge(app.appId);
      if (purge) purge.runningAppId = app.appId;
      toasts.push({ kind: 'info', title: `Deleting ${app.name} from the cache…`, body: "You'll get a notice when it's done." });
    } catch (e) {
      toasts.push({ kind: 'error', title: `Couldn't delete ${app.name}`, body: (e as Error).message });
    } finally {
      pending.delete(app.appId);
      pending = new Set(pending);
    }
  }

  function askDelete(app: LibraryApp) {
    if (confirmDelete === app.appId) return void purgeGame(app);
    confirmDelete = app.appId;
    setTimeout(() => {
      if (confirmDelete === app.appId) confirmDelete = null;
    }, 4000);
  }

  const art = (id: number) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/capsule_184x69.jpg`;
  const progressFor = (id: number) => (live.progress?.appId === id ? live.progress : null);
  const hours = (m: number) => (m < 60 ? `${m}m` : `${Math.round(m / 60).toLocaleString()}h`);
  const waitingFor = (id: number) => !!live.queue.pending.find((q) => q.appId === id)?.waiting;
  const pcs = (n: number) => `${n} PC${n === 1 ? '' : 's'}`;
</script>

<svelte:window onkeydown={onKey} />

{#snippet meta(app: LibraryApp)}
  <span class="block truncate text-xs text-zinc-500">
    {#if sizes[app.appId]}<span class="font-medium text-zinc-700 dark:text-zinc-300">{fmtBytes(sizes[app.appId])}</span>{' · '}{/if}{app.playtimeMinutes ? `${hours(app.playtimeMinutes)} played` : 'Never played'}{app.lastPlayed ? ` · ${fmtAgo(app.lastPlayed)}` : ''}
  </span>
{/snippet}

{#snippet capsule(app: LibraryApp, cls: string)}
  {#if !brokenArt.has(app.appId)}
    <img
      src={art(app.appId)}
      alt=""
      loading="lazy"
      class="{cls} shrink-0 rounded-md bg-zinc-200 object-cover dark:bg-zinc-800"
      onerror={() => (brokenArt = new Set(brokenArt).add(app.appId))}
    />
  {:else}
    <div class="{cls} grid shrink-0 place-items-center rounded-md bg-zinc-200 dark:bg-zinc-800">
      {#if app.icon}<img src={app.icon} alt="" class="size-6 rounded" />{/if}
    </div>
  {/if}
{/snippet}

{#if error}
  <p class="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-200">{error}</p>
{/if}

<!-- ───────── Cached games ───────── -->
<section>
  <div class="flex flex-wrap items-end justify-between gap-3">
    <div>
      <h2 class="text-base font-semibold">Cached games</h2>
      <p class="text-sm text-zinc-500">
        {cached.length} game{cached.length === 1 ? '' : 's'} · {fmtBytes(cachedSize)} · kept up to date automatically
      </p>
    </div>
    {#if cached.length}
      <button class="btn-ghost" onclick={() => api.checkNow()}>Check for updates</button>
    {/if}
  </div>

  <div class="card mt-3 divide-y divide-zinc-100 overflow-hidden dark:divide-zinc-800">
    {#if loading}
      <p class="p-6 text-center text-sm text-zinc-500">Loading your library…</p>
    {:else if !cached.length}
      <div class="p-8 text-center">
        <p class="font-medium">No games cached yet</p>
        <p class="mt-1 text-sm text-zinc-500">Add games from your library below. They download into the cache once, then every PC on your network installs them at LAN speed.</p>
      </div>
    {/if}

    {#each cached as app (app.appId)}
      {@const p = progressFor(app.appId)}
      {@const busy = app.status === 'running' || app.status === 'queued'}
      <div class="flex items-center gap-4 px-4 py-3">
        {@render capsule(app, 'h-[45px] w-[120px] max-sm:hidden')}

        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <button class="truncate text-left font-medium hover:text-sky-700 hover:underline dark:hover:text-sky-400 focus-visible:underline" onclick={() => detail.open(app.appId)} title="Details">{app.name}</button>
            <StatusBadge status={app.status} />
          </div>

          {#if p && app.status === 'running'}
            <div class="mt-1.5 flex items-center gap-3">
              <div class="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                <div
                  class="h-full rounded-full bg-sky-600 transition-[width] duration-300"
                  style="width: {p.bytesTotal ? (p.bytesDone / p.bytesTotal) * 100 : 0}%"
                ></div>
              </div>
              <span class="shrink-0 text-xs tabular-nums text-zinc-500">
                {#if p.phase === 'downloading'}{fmtBytes(p.bytesDone)} / {fmtBytes(p.bytesTotal)} · {fmtMbps(p.bytesPerSec)}{:else}Preparing…{/if}
              </span>
            </div>
          {:else}
            <p class="mt-0.5 truncate text-xs text-zinc-500">
              {#if app.lastError}<span class="text-red-600 dark:text-red-400">{app.lastError}</span>
              {:else if app.status === 'queued' && waitingFor(app.appId)}Waits for the download window (opens {fmtTime(live.queue.waitingUntil ?? Date.now())})
              {:else if app.status === 'queued'}Waiting in queue…
              {:else if app.cachedAt}{fmtBytes(app.sizeBytes)} · updated {fmtAgo(app.cachedAt)} · checked {fmtAgo(app.checkedAt)}{#if app.network}{` · served ${fmtBytes(app.network.servedBytes)} to ${pcs(app.network.clients)}`}{/if}
              {:else}Waiting for first download{/if}
            </p>
          {/if}
        </div>

        <div class="flex shrink-0 flex-wrap items-center justify-end gap-1">
          {#if deleting(app.appId)}
            <span class="animate-pulse text-xs text-zinc-500">Deleting from cache…</span>
          {:else if removing === app.appId}
            <div class="flex flex-wrap items-center justify-end gap-1" role="group" aria-label="Remove {app.name}">
              <button
                class="btn-ghost px-2 py-1 text-xs"
                disabled={pending.has(app.appId)}
                onclick={() => setSelected(app, false)}
                title="Stop auto-updates. Files stay in the cache and keep serving PCs until they age out."
              >
                Stop updating
              </button>
              <button
                class="btn bg-red-600 px-2 py-1 text-xs text-white hover:bg-red-500"
                disabled={!canPurge || pending.has(app.appId)}
                title={purgeTitle}
                onclick={() => purgeGame(app)}
              >
                Delete from cache{purgeSize(app) ? ` · ${fmtBytes(purgeSize(app))}` : ''}
              </button>
              <button class="btn-ghost px-1.5 py-1 text-xs" aria-label="Keep {app.name}" onclick={() => (removing = null)}>Keep</button>
            </div>
          {:else}
            {#if busy}
              {#if waitingFor(app.appId)}
                <button class="btn-ghost px-2 py-1 text-xs" onclick={() => api.prefill([app.appId])} title="Ignore the download window for this game">Download now</button>
              {/if}
              <button class="btn-ghost px-2 py-1 text-xs" onclick={() => api.cancel(app.appId)}>Cancel</button>
            {:else}
              <button class="btn-ghost px-2 py-1 text-xs" onclick={() => api.prefill([app.appId])} title="Check for a new build and download it now">
                {app.status === 'error' ? 'Retry' : 'Update'}
              </button>
            {/if}
            <button
              class="btn px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800"
              disabled={pending.has(app.appId)}
              onclick={() => (removing = app.appId)}
              aria-expanded={false}
            >
              Remove
            </button>
          {/if}
        </div>
      </div>
    {/each}
  </div>
</section>

<!-- ───────── Cached by PCs on the network ───────── -->
{#if onNetwork.length || unknown?.depots || tracker?.phase === 'backfilling'}
  <section class="mt-8">
    <div>
      <h2 class="text-base font-semibold">Cached by your network</h2>
      <p class="text-sm text-zinc-500">
        {#if tracker?.phase === 'backfilling' && !onNetwork.length}
          Scanning the cache history…
        {:else}
          {onNetwork.length} game{onNetwork.length === 1 ? '' : 's'} · ~{fmtBytes(onNetworkSize)} · downloaded by PCs, not auto-updated
        {/if}
      </p>
    </div>

    {#if onNetwork.length}
      <div class="card mt-3 divide-y divide-zinc-100 overflow-hidden dark:divide-zinc-800">
        {#each onNetwork as app (app.appId)}
          {@const n = app.network!}
          <div class="flex items-center gap-4 px-4 py-3">
            {@render capsule(app, 'h-[45px] w-[120px] max-sm:hidden')}
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <button class="truncate text-left font-medium hover:text-sky-700 hover:underline dark:hover:text-sky-400 focus-visible:underline" onclick={() => detail.open(app.appId)} title="Details">{app.name}</button>
                <span class="inline-flex shrink-0 items-center rounded-full bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700 dark:bg-violet-950 dark:text-violet-300">
                  On network
                </span>
                {#if !app.owned}
                  <span class="shrink-0 text-xs text-zinc-500" title="Cached by a PC using a different Steam account">Not in your library</span>
                {/if}
              </div>
              <p class="mt-0.5 truncate text-xs text-zinc-500" title="Size is what PCs pulled from Steam; parts they never downloaded aren't cached">
                ~{fmtBytes(n.storedBytes)} in cache · served {fmtBytes(n.servedBytes)} to {pcs(n.clients)} · last {fmtAgo(n.lastSeen)}
              </p>
            </div>
            <div class="flex shrink-0 flex-wrap items-center justify-end gap-1">
              {#if deleting(app.appId)}
                <span class="animate-pulse text-xs text-zinc-500">Deleting from cache…</span>
              {:else}
                {#if app.owned}
                  <button
                    class="btn shrink-0 border border-sky-600/30 px-2.5 py-1 text-xs text-sky-700 hover:bg-sky-600 hover:text-white dark:text-sky-400"
                    disabled={pending.has(app.appId)}
                    onclick={() => setSelected(app, true)}
                    title="Add to auto-update. The first run fills any missing parts — mostly cache hits, so it's quick."
                  >
                    {pending.has(app.appId) ? 'Adding…' : 'Keep updated'}
                  </button>
                {/if}
                <button
                  class="btn px-2 py-1 text-xs {confirmDelete === app.appId
                    ? 'bg-red-600 text-white hover:bg-red-500'
                    : 'text-zinc-500 hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800'}"
                  disabled={!canPurge || pending.has(app.appId)}
                  title={purgeTitle}
                  onclick={() => askDelete(app)}
                >
                  {confirmDelete === app.appId ? `Delete ~${fmtBytes(n.storedBytes)}?` : 'Delete'}
                </button>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}

    {#if unknown?.depots}
      <p class="mt-2 text-xs text-zinc-500">
        Plus ~{fmtBytes(unknown.storedBytes)} from {unknown.depots} depot{unknown.depots === 1 ? '' : 's'} that couldn't be matched to a game.
      </p>
    {/if}
  </section>
{/if}

<!-- ───────── Library ───────── -->
<!-- Extra bottom space while the action pill floats over the list. -->
<section class="mt-8 {selecting && pickedApps.length ? 'pb-24' : ''}">
  <div class="flex flex-wrap items-end justify-between gap-3">
    <div>
      <h2 class="text-base font-semibold">Add from your library</h2>
      {#if selecting}
        <div class="mt-1 flex flex-wrap items-center gap-1 text-sm" role="toolbar" aria-label="Quick select">
          <span class="mr-1 text-zinc-500">Select:</span>
          <button class="rounded-md px-2 py-0.5 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100" onclick={() => pickTopPlayed(10)}>Top 10 played</button>
          <button class="rounded-md px-2 py-0.5 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100" onclick={pickShown}>All shown</button>
          <button class="rounded-md px-2 py-0.5 text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100" disabled={!picked.size} onclick={() => (picked = new Set())}>None</button>
        </div>
      {:else}
        <p class="text-sm text-zinc-500">{library.length.toLocaleString()} games not cached yet</p>
      {/if}
    </div>
    <div class="flex w-full items-center gap-2 sm:w-auto">
      <input class="input sm:w-64" placeholder="Search your library…" bind:value={query} />
      <select class="input w-auto" bind:value={sort} aria-label="Sort library">
        <option value="recent">Recently played</option>
        <option value="playtime">Most played</option>
        <option value="name">A–Z</option>
      </select>
      <button class="btn-ghost shrink-0" onclick={() => load(true)} title="Re-fetch owned games from Steam" aria-label="Refresh library">
        <svg viewBox="0 0 20 20" class="size-4" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"><path d="M16 10a6 6 0 1 1-1.8-4.3M16 4v3.5h-3.5" /></svg>
      </button>
      {#if library.length}
        <button
          class="btn shrink-0 {selecting ? 'bg-zinc-900 text-white hover:bg-zinc-700 dark:bg-white dark:text-zinc-900 dark:hover:bg-zinc-200' : 'btn-ghost'}"
          aria-pressed={selecting}
          onclick={() => (selecting ? stopSelecting() : startSelecting())}
        >
          {#if selecting}Done{:else}
            <svg viewBox="0 0 20 20" class="size-4" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7" /><path d="m7 10 2 2 4-4.5" /></svg>
            Select
          {/if}
        </button>
      {/if}
    </div>
  </div>

  {#if !loading && !library.length}
    <p class="card mt-3 p-6 text-center text-sm text-zinc-500">{query ? 'No games match your search.' : 'Every game in your library is cached.'}</p>
  {/if}

  <div class="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
    {#each library.slice(0, limit) as app (app.appId)}
      {@const issue = confirmAdd === app.appId ? spaceIssue(app.appId) : null}
      {#if selecting}
        {@const on = picked.has(app.appId)}
        <!-- Select mode: the whole card toggles; a check badge sits on the art. -->
        <button
          class="card flex w-full items-center gap-3 p-2.5 pr-3 text-left transition-colors {on
            ? 'border-sky-500/70 bg-sky-50 dark:border-sky-500/50 dark:bg-sky-950/40'
            : 'hover:border-zinc-300 dark:hover:border-zinc-700'}"
          aria-pressed={on}
          onclick={() => togglePick(app.appId)}
        >
          <span class="relative shrink-0">
            {@render capsule(app, 'h-[38px] w-[100px]')}
            <span
              class="absolute top-1 left-1 grid size-5 place-items-center rounded-full border-2 border-white shadow-md shadow-black/30 transition-colors {on
                ? 'bg-sky-600 text-white'
                : 'bg-black/20 text-transparent'}"
              aria-hidden="true"
            >
              <svg viewBox="0 0 16 16" class="size-3" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m3.5 8.5 3 3 6-7" /></svg>
            </span>
          </span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium">{app.name}</span>
            {@render meta(app)}
          </span>
        </button>
      {:else}
      <div class="card flex items-center gap-3 p-2.5 pr-3">
        {@render capsule(app, 'h-[38px] w-[100px]')}
        <div class="min-w-0 flex-1">
          <button class="block max-w-full truncate text-left text-sm font-medium hover:text-sky-700 hover:underline dark:hover:text-sky-400" title={app.name} onclick={() => detail.open(app.appId)}>{app.name}</button>
          {@render meta(app)}
        </div>
        <button
          class="btn shrink-0 px-2.5 py-1 text-xs {issue
            ? issue.level === 'hard'
              ? 'bg-red-600 text-white hover:bg-red-500'
              : 'bg-amber-500 text-white hover:bg-amber-400'
            : 'border border-sky-600/30 text-sky-700 hover:bg-sky-600 hover:text-white dark:text-sky-400'}"
          disabled={pending.has(app.appId)}
          onclick={() => addFromLibrary(app)}
          aria-label={issue ? `Add ${app.name} anyway: ${issue.text}` : `Cache ${app.name}`}
          title={issue?.text ?? (sizes[app.appId] ? `About ${fmtBytes(sizes[app.appId])} for your OS and languages` : '')}
        >
          {pending.has(app.appId) ? 'Adding…' : issue ? 'Add anyway?' : '+ Cache'}
        </button>
      </div>
      {/if}
    {/each}
  </div>

  {#if library.length > limit}
    <div class="mt-4 text-center">
      <button class="btn-ghost" onclick={() => (limit += 60)}>Show more ({(library.length - limit).toLocaleString()} more)</button>
    </div>
  {/if}

  {#if selecting && pickedApps.length}
    <!-- Floating action pill (same family as the toasts) -->
    <div
      class="fixed inset-x-4 bottom-4 z-30 mx-auto flex max-w-xl items-center gap-3 rounded-2xl border border-zinc-200 bg-white/95 py-2 pr-2 pl-4 shadow-xl shadow-zinc-900/10 backdrop-blur sm:bottom-6 dark:border-zinc-700 dark:bg-zinc-900/95 dark:shadow-black/40"
      role="region"
      aria-label="Selected games"
      transition:fly={{ y: 16, duration: 180 }}
    >
      <div class="min-w-0 flex-1 text-sm">
        <p class="truncate">
          <span class="font-medium">{pickedApps.length} game{pickedApps.length === 1 ? '' : 's'}</span>
          {#if pickedSize}<span class="text-zinc-500"> · ~{fmtBytes(pickedSize)}{pickedUnknown ? ` + ${pickedUnknown} unsized` : ''}</span>{/if}
        </p>
        {#if bulkIssue}
          <p class="truncate text-xs {bulkIssue.level === 'hard' ? 'text-red-600 dark:text-red-400' : 'text-amber-700 dark:text-amber-400'}">{bulkIssue.text}</p>
        {/if}
      </div>
      <button class="btn-ghost shrink-0" onclick={stopSelecting}>Cancel</button>
      <button class="btn-primary shrink-0" disabled={bulkBusy} onclick={cachePicked}>
        {bulkBusy ? 'Adding…' : `Cache ${pickedApps.length}`}
      </button>
    </div>
  {/if}
</section>

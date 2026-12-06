<script lang="ts">
  import { fade, fly } from 'svelte/transition';
  import { api, fmtAgo, fmtBytes, type GameDetail } from '../lib/api';
  import { detail } from '../lib/detail.svelte';
  import { live } from '../lib/live.svelte';
  import { toasts } from '../lib/toast.svelte';
  import StatusBadge from './StatusBadge.svelte';

  let data = $state<GameDetail | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);
  let confirmDelete = $state(false);
  let panel = $state<HTMLElement>();

  async function load(id: number) {
    error = null;
    try {
      const d = await api.game(id);
      if (detail.appId === id) data = d;
    } catch (e) {
      if (detail.appId === id) error = (e as Error).message;
    }
  }

  // (Re)load on open, and whenever the server says games changed.
  $effect(() => {
    const id = detail.appId;
    void live.appsVersion;
    if (id === null) {
      data = null;
      confirmDelete = false;
      return;
    }
    if (data?.appId !== id) data = null;
    void load(id);
  });

  // Focus the panel on open; Escape closes.
  $effect(() => {
    if (detail.appId !== null) queueMicrotask(() => panel?.focus());
  });
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && detail.appId !== null) detail.close();
  }

  async function act(fn: () => Promise<unknown>, ok: string) {
    busy = true;
    try {
      await fn();
      toasts.push({ kind: 'success', title: ok });
    } catch (e) {
      toasts.push({ kind: 'error', title: 'That didn\'t work', body: (e as Error).message });
    } finally {
      busy = false;
    }
  }

  const art = (id: number) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/header.jpg`;
  const maxDay = $derived(Math.max(1, ...(data?.trend.days ?? [0])));
  const purgeSize = $derived(Math.max(data?.app?.sizeBytes ?? 0, data?.totals.storedBytes ?? 0));
  const runLabel: Record<string, string> = {
    done: 'Downloaded',
    up_to_date: 'Up to date',
    error: 'Failed',
    cancelled: 'Cancelled',
    purged: 'Deleted',
    running: 'Running',
  };
</script>

<svelte:window onkeydown={onKey} />

{#if detail.appId !== null}
  <div class="fixed inset-0 z-40 bg-zinc-950/40 backdrop-blur-[1px]" transition:fade={{ duration: 150 }} onclick={() => detail.close()} aria-hidden="true"></div>
  <div
    bind:this={panel}
    class="fixed inset-y-0 right-0 z-40 flex w-full flex-col overflow-y-auto border-l border-zinc-200 bg-white shadow-2xl outline-none sm:w-[30rem] dark:border-zinc-800 dark:bg-zinc-900"
    role="dialog"
    aria-modal="true"
    aria-label={data?.name ?? 'Game details'}
    tabindex="-1"
    transition:fly={{ x: 40, duration: 180 }}
  >
    <div class="relative">
      <img src={art(detail.appId)} alt="" class="aspect-[460/215] w-full bg-zinc-200 object-cover dark:bg-zinc-800" onerror={(e) => ((e.currentTarget as HTMLImageElement).style.visibility = 'hidden')} />
      <button
        class="absolute top-3 right-3 grid size-8 place-items-center rounded-full bg-zinc-950/60 text-white hover:bg-zinc-950/80"
        aria-label="Close"
        onclick={() => detail.close()}
      >
        <svg viewBox="0 0 16 16" class="size-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg>
      </button>
    </div>

    <div class="flex-1 space-y-6 p-5">
      {#if error}
        <p class="text-sm text-red-600">{error}</p>
      {:else if !data}
        <p class="text-sm text-zinc-500">Loading…</p>
      {:else}
        {@const a = data.app}
        <div>
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="text-lg font-semibold">{data.name}</h2>
            {#if a?.selected}<StatusBadge status={a.status} />{:else if data.totals.servedBytes}<span class="rounded-full bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700 dark:bg-violet-950 dark:text-violet-300">On network</span>{/if}
          </div>
          {#if a?.lastError}<p class="mt-1 text-sm text-red-600 dark:text-red-400">{a.lastError}</p>{/if}
        </div>

        <!-- Actions -->
        <div class="flex flex-wrap gap-2">
          {#if a?.selected}
            <button class="btn-primary" disabled={busy} onclick={() => act(() => api.prefill([data!.appId]), `Checking ${data!.name} for updates`)}>Update now</button>
            <button class="btn border border-zinc-300 dark:border-zinc-700" disabled={busy} onclick={() => act(() => api.select([data!.appId], false), `Stopped updating ${data!.name}`)}>Stop updating</button>
          {:else}
            <button class="btn-primary" disabled={busy} onclick={() => act(() => api.select([data!.appId], true), `Added ${data!.name}`)}>Keep updated</button>
          {/if}
          {#if confirmDelete}
            <button class="btn bg-red-600 text-white hover:bg-red-500" disabled={busy} onclick={() => act(() => api.purge(data!.appId), `Deleting ${data!.name} from the cache…`).then(() => (confirmDelete = false))}>
              Delete {purgeSize ? fmtBytes(purgeSize) : ''} from cache?
            </button>
            <button class="btn-ghost" onclick={() => (confirmDelete = false)}>Keep</button>
          {:else}
            <button class="btn text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40" disabled={busy} onclick={() => (confirmDelete = true)}>Delete from cache</button>
          {/if}
        </div>

        <!-- Facts -->
        <dl class="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          <div><dt class="text-xs text-zinc-500">Size</dt><dd class="tabular-nums">{fmtBytes(a?.sizeBytes ?? (data.totals.storedBytes || null))}</dd></div>
          <div>
            <dt class="text-xs text-zinc-500">Cached build</dt>
            <dd>
              {#if !data.steamChecked}<span class="text-zinc-500">Not checked (Steam offline)</span>
              {:else if data.totals.outdated}<span class="text-amber-600 dark:text-amber-400">{data.totals.outdated} part{data.totals.outdated === 1 ? '' : 's'} outdated</span>
              {:else}<span class="text-emerald-600 dark:text-emerald-400">Up to date</span>{/if}
            </dd>
          </div>
          <div><dt class="text-xs text-zinc-500">Last updated</dt><dd>{fmtAgo(a?.cachedAt)}</dd></div>
          <div><dt class="text-xs text-zinc-500">Last checked</dt><dd>{fmtAgo(a?.checkedAt)}</dd></div>
          <div><dt class="text-xs text-zinc-500">Served to PCs</dt><dd class="tabular-nums">{fmtBytes(data.totals.servedBytes)}</dd></div>
          <div><dt class="text-xs text-zinc-500">PCs</dt><dd class="tabular-nums">{data.clients.length}</dd></div>
        </dl>

        <!-- 30-day trend -->
        <section>
          <h3 class="text-xs font-medium uppercase tracking-wide text-zinc-500">Served to PCs · 30 days</h3>
          <div class="mt-2 flex h-16 items-end gap-[2px]" role="img" aria-label="Daily data served to PCs over the last 30 days">
            {#each data.trend.days as v, i (i)}
              <div
                class="flex-1 rounded-t-sm {v ? '' : 'bg-zinc-100 dark:bg-zinc-800'}"
                style="height: {v ? Math.max(6, (v / maxDay) * 100) : 4}%; {v ? 'background: var(--series-2)' : ''}"
                title="{new Date(data.trend.first + i * 86_400_000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}: {fmtBytes(v)}"
              ></div>
            {/each}
          </div>
        </section>

        <!-- Parts -->
        {#if data.depots.length}
          <section>
            <h3 class="text-xs font-medium uppercase tracking-wide text-zinc-500">Parts ({data.depots.length})</h3>
            <ul class="mt-2 divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
              {#each data.depots as d (d.depotId)}
                <li class="flex items-center justify-between gap-3 py-1.5">
                  <span class="font-mono text-xs text-zinc-500">{d.depotId}</span>
                  <span class="flex-1 truncate text-xs text-zinc-500">
                    {[d.sizeBytes ? fmtBytes(d.sizeBytes) : '', d.servedBytes ? `served ${fmtBytes(d.servedBytes)}` : ''].filter(Boolean).join(' · ')}
                  </span>
                  {#if d.upToDate === true}<span class="text-xs text-emerald-600 dark:text-emerald-400">current</span>
                  {:else if d.upToDate === false}<span class="text-xs text-amber-600 dark:text-amber-400">outdated</span>
                  {:else if d.cachedManifest}<span class="text-xs text-zinc-500">cached</span>
                  {:else}<span class="text-xs text-zinc-500">seen on network</span>{/if}
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        <!-- PCs -->
        {#if data.clients.length}
          <section>
            <h3 class="text-xs font-medium uppercase tracking-wide text-zinc-500">Downloaded by</h3>
            <div class="mt-2 flex flex-wrap gap-1.5">
              {#each data.clients as c (c.ip)}
                <span class="rounded-md bg-zinc-100 px-2 py-0.5 text-xs dark:bg-zinc-800" title={c.ip}>
                  {#if c.name}{c.name}{:else}<span class="font-mono">{c.ip}</span>{/if}
                </span>
              {/each}
            </div>
          </section>
        {/if}

        <!-- History -->
        {#if data.runs.length}
          <section>
            <h3 class="text-xs font-medium uppercase tracking-wide text-zinc-500">Recent activity</h3>
            <ul class="mt-2 space-y-1.5 text-sm">
              {#each data.runs as r (r.id)}
                <li class="flex items-baseline justify-between gap-3">
                  <span>{runLabel[r.status] ?? r.status}{r.repeats > 1 ? ` ×${r.repeats}` : ''}<span class="ml-1.5 text-xs text-zinc-500">· {fmtAgo(r.started_at)}</span></span>
                  <span class="text-xs tabular-nums text-zinc-500">{r.bytes ? fmtBytes(r.bytes) : ''}</span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}
      {/if}
    </div>
  </div>
{/if}

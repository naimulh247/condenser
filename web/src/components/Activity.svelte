<script lang="ts">
  import { api, fmtBytes, fmtMbps, fmtTime } from '../lib/api';
  import { live } from '../lib/live.svelte';
  import RunHistory from './RunHistory.svelte';

  const cur = $derived(live.queue.current);
  const p = $derived(live.progress);
  const pct = $derived(p && p.bytesTotal ? Math.min(100, (p.bytesDone / p.bytesTotal) * 100) : 0);
  const hitRate = $derived(p && p.hits + p.misses ? Math.round((p.hits / (p.hits + p.misses)) * 100) : null);
  const eta = $derived.by(() => {
    if (!p || !p.bytesPerSec || p.phase !== 'downloading') return null;
    const s = (p.bytesTotal - p.bytesDone) / p.bytesPerSec;
    return s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`;
  });

  let logEl = $state<HTMLDivElement>();
  $effect(() => {
    void live.logs.length;
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
  });
</script>

<div class="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
  <div class="min-w-0 space-y-5">
    <section class="card p-5">
      <div class="flex items-center justify-between gap-3">
        <h2 class="text-sm font-semibold">Now caching</h2>
        <div class="flex gap-2">
          <button class="btn-ghost text-xs" onclick={() => api.checkNow()}>Check all for updates</button>
          {#if cur}
            <button class="btn-ghost text-xs text-red-600" onclick={() => api.cancel(cur.appId)}>Cancel</button>
          {/if}
        </div>
      </div>

      {#if cur}
        <p class="mt-3 font-medium">{cur.name}</p>
        <p class="text-xs text-zinc-500">
          {#if !p}Reading app info…
          {:else if p.phase === 'manifests'}Fetching manifests ({p.depotsTotal} depot{p.depotsTotal === 1 ? '' : 's'})…
          {:else}Depot {Math.min(p.depotsDone + 1, p.depotsTotal)} of {p.depotsTotal} · {cur.reason}{/if}
        </p>

        <div class="mt-4 h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
          <div class="h-full rounded-full bg-sky-600 transition-[width] duration-300" style="width: {pct}%"></div>
        </div>

        {#if p}
          <dl class="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div><dt class="text-xs text-zinc-500">Downloaded</dt><dd class="tabular-nums">{fmtBytes(p.bytesDone)} / {fmtBytes(p.bytesTotal)}</dd></div>
            <div><dt class="text-xs text-zinc-500">Speed</dt><dd class="tabular-nums">{fmtMbps(p.bytesPerSec)}{eta ? ` · ${eta} left` : ''}</dd></div>
            <div><dt class="text-xs text-zinc-500">Chunks</dt><dd class="tabular-nums">{p.chunksDone.toLocaleString()} / {p.chunksTotal.toLocaleString()}</dd></div>
            <div>
              <dt class="text-xs text-zinc-500">Already cached</dt>
              <dd class="tabular-nums">{hitRate === null ? '—' : `${hitRate}%`}{p.failed ? ` · ${p.failed} failed` : ''}</dd>
            </div>
          </dl>
        {/if}
      {:else}
        {#if live.queue.waitingUntil}
          <div class="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-zinc-50 px-3 py-2.5 text-sm dark:bg-zinc-950/60">
            <p class="text-zinc-600 dark:text-zinc-400">
              Waiting for the download window, which opens at <span class="font-medium text-zinc-900 dark:text-zinc-100">{fmtTime(live.queue.waitingUntil)}</span>.
            </p>
            <button class="btn-ghost text-xs" onclick={() => api.prefill(live.queue.pending.map((q) => q.appId))}>Download all now</button>
          </div>
        {:else}
          <p class="mt-3 text-sm text-zinc-500">Idle. New Steam builds of your selected games are picked up automatically.</p>
        {/if}
      {/if}

      {#if live.queue.pending.length}
        <h3 class="mt-5 text-xs font-medium uppercase tracking-wide text-zinc-500">Up next</h3>
        <ul class="mt-2 divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
          {#each live.queue.pending as q (q.appId)}
            <li class="flex items-center justify-between py-1.5">
              <span class="truncate">{q.name}<span class="ml-1.5 text-xs text-zinc-500">· {q.waiting ? 'waits for download window' : q.reason}</span></span>
              <span class="flex shrink-0 gap-1">
                {#if q.waiting}<button class="btn-ghost px-2 py-0.5 text-xs" onclick={() => api.prefill([q.appId])}>Download now</button>{/if}
                <button class="btn-ghost px-2 py-0.5 text-xs" onclick={() => api.cancel(q.appId)}>Remove</button>
              </span>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <RunHistory />
  </div>

  <section class="card flex max-h-[40rem] min-w-0 flex-col self-start">
    <h2 class="px-5 pt-5 text-sm font-semibold">Log</h2>
    <div bind:this={logEl} class="mt-3 flex-1 overflow-y-auto px-5 pb-5 font-mono text-xs leading-relaxed break-words">
      {#each live.logs as l, i (i)}
        <p class={l.level === 'error' ? 'text-red-600 dark:text-red-400' : l.level === 'warn' ? 'text-amber-600 dark:text-amber-400' : 'text-zinc-600 dark:text-zinc-400'}>
          <span class="text-zinc-500 dark:text-zinc-400">{new Date(l.ts).toLocaleTimeString()}</span>
          {l.msg}
        </p>
      {:else}
        <p class="text-zinc-500">Nothing yet.</p>
      {/each}
    </div>
  </section>
</div>

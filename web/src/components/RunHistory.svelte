<script lang="ts">
  import { api, fmtAgo, fmtBytes, type Run, type RunDay, type RunFilter } from '../lib/api';
  import { live } from '../lib/live.svelte';

  const FILTERS: { id: RunFilter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'downloads', label: 'Downloads' },
    { id: 'problems', label: 'Problems' },
  ];

  let filter = $state<RunFilter>('all');
  let runs = $state<Run[]>([]);
  let days = $state(new Map<string, RunDay>());
  let hasMore = $state(false);
  let loading = $state(true);
  let loadingMore = $state(false);
  let expanded = $state<number | null>(null);

  /** Reload page 1 (filter change, or the server says something finished). */
  async function reload() {
    const f = filter;
    try {
      const page = await api.runs({ filter: f });
      if (f !== filter) return;
      runs = page.runs;
      days = new Map(page.days.map((d) => [d.day, d]));
      hasMore = page.hasMore;
    } finally {
      loading = false;
    }
  }

  async function more() {
    if (!runs.length) return;
    loadingMore = true;
    try {
      const page = await api.runs({ filter, before: runs.at(-1)!.id });
      runs = [...runs, ...page.runs];
      for (const d of page.days) days.set(d.day, d);
      days = new Map(days);
      hasMore = page.hasMore;
    } finally {
      loadingMore = false;
    }
  }

  $effect(() => {
    void live.appsVersion;
    void filter;
    void reload();
  });

  // ---- grouping ----
  const dayKey = (t: number) => new Date(t).toLocaleDateString('sv'); // YYYY-MM-DD, local
  // One group per local day, newest day first (merges rather than assuming rows are in time order).
  const groups = $derived.by(() => {
    const byDay = new Map<string, Run[]>();
    for (const r of runs) {
      const key = dayKey(r.started_at);
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key)!.push(r);
    }
    return [...byDay]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([key, list]) => ({ key, runs: list.sort((x, y) => y.started_at - x.started_at) }));
  });

  function dayTitle(key: string) {
    const today = dayKey(Date.now());
    const yesterday = dayKey(Date.now() - 86_400_000);
    if (key === today) return 'Today';
    if (key === yesterday) return 'Yesterday';
    return new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  }

  function daySummary(d: RunDay | undefined) {
    if (!d) return '';
    const parts: string[] = [];
    if (d.downloads) parts.push(`${d.downloads} download${d.downloads === 1 ? '' : 's'} · ${fmtBytes(d.bytes)}`);
    if (d.problems) parts.push(`${d.problems} problem${d.problems === 1 ? '' : 's'}`);
    return parts.join(' · ') || `${d.runs} check${d.runs === 1 ? '' : 's'}`;
  }

  // ---- row presentation ----
  const reasonLabel: Record<string, string> = {
    manual: 'manual',
    update: 'new build',
    scheduled: 'scheduled',
    selected: 'added',
    purge: 'removed',
  };
  const result: Record<Run['status'], { label: string; cls: string }> = {
    running: { label: 'Running', cls: 'bg-sky-700 text-white' },
    done: { label: 'Downloaded', cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300' },
    up_to_date: { label: 'Up to date', cls: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300' },
    error: { label: 'Failed', cls: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300' },
    cancelled: { label: 'Cancelled', cls: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300' },
    purged: { label: 'Deleted from cache', cls: 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300' },
  };
  const time = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  function duration(r: Run) {
    if (!r.finished_at) return '';
    const s = Math.round((r.finished_at - r.started_at) / 1000);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.round(s / 60)}m`;
    return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
  }
  const hitPct = (r: Run) => (r.hits + r.misses ? Math.round((r.hits / (r.hits + r.misses)) * 100) : null);

  const watcher = $derived(live.status?.watcher);
</script>

<section class="card overflow-hidden">
  <div class="flex flex-wrap items-center justify-between gap-3 px-5 pt-5">
    <div>
      <h2 class="text-sm font-semibold">History</h2>
      {#if watcher}
        <p class="text-xs text-zinc-500">
          Checks for new builds every {watcher.fullCheckMinutes} min (last {fmtAgo(watcher.lastFullCheck)}). Checks that find nothing new aren't listed.
        </p>
      {/if}
    </div>
    <div class="flex gap-1 rounded-lg bg-zinc-100 p-1 text-xs dark:bg-zinc-800" role="group" aria-label="Filter history">
      {#each FILTERS as f (f.id)}
        <button
          class="rounded-md px-2 py-0.5 font-medium {filter === f.id
            ? 'bg-white shadow-sm dark:bg-zinc-950'
            : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'}"
          aria-pressed={filter === f.id}
          onclick={() => (filter = f.id)}>{f.label}</button
        >
      {/each}
    </div>
  </div>

  {#if loading}
    <p class="p-5 text-sm text-zinc-500">Loading…</p>
  {:else if !runs.length}
    <p class="p-5 text-sm text-zinc-500">
      {filter === 'problems' ? 'No problems.' : filter === 'downloads' ? 'No downloads yet.' : 'Nothing yet. Downloads, errors and manual checks show up here.'}
    </p>
  {:else}
    <div class="mt-3">
      {#each groups as g (g.key)}
        <div class="flex items-baseline justify-between gap-3 border-y border-zinc-100 bg-zinc-50 px-5 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-950/60">
          <span class="font-semibold text-zinc-700 dark:text-zinc-300">{dayTitle(g.key)}</span>
          <span class="truncate text-zinc-500">{daySummary(days.get(g.key))}</span>
        </div>
        <ul class="divide-y divide-zinc-100 dark:divide-zinc-800">
          {#each g.runs as r (r.id)}
            {@const res = result[r.status]}
            {@const pct = hitPct(r)}
            <li>
              <button
                class="grid w-full grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-x-3 px-5 py-2 text-left text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800/50"
                aria-expanded={expanded === r.id}
                onclick={() => (expanded = expanded === r.id ? null : r.id)}
              >
                <span class="whitespace-nowrap text-xs tabular-nums text-zinc-500">{time(r.started_at)}</span>
                <span class="min-w-0">
                  <span class="block truncate">
                    {r.name}<span class="ml-1.5 text-xs text-zinc-500">· {reasonLabel[r.reason] ?? r.reason}</span>
                  </span>
                  {#if r.status === 'error' && r.error && expanded !== r.id}
                    <span class="block truncate text-xs text-red-600 dark:text-red-400">{r.error}</span>
                  {/if}
                </span>
                <span class="flex items-center gap-3">
                  {#if r.bytes}<span class="tabular-nums text-zinc-500 max-sm:hidden">{fmtBytes(r.bytes)}</span>{/if}
                  <span class="rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap {res.cls}">
                    {res.label}{#if r.repeats > 1}&nbsp;×{r.repeats}{/if}
                  </span>
                </span>
              </button>

              {#if expanded === r.id}
                <dl class="grid grid-cols-2 gap-x-6 gap-y-1 bg-zinc-50 px-5 py-3 text-xs sm:pl-[7.25rem] sm:grid-cols-4 dark:bg-zinc-950/50">
                  <div><dt class="text-zinc-500">Pulled</dt><dd class="tabular-nums">{r.bytes ? fmtBytes(r.bytes) : '—'}</dd></div>
                  <div><dt class="text-zinc-500">Took</dt><dd class="tabular-nums">{duration(r) || '—'}</dd></div>
                  <div><dt class="text-zinc-500">Chunks</dt><dd class="tabular-nums">{r.chunks ? r.chunks.toLocaleString() : '—'}</dd></div>
                  <div><dt class="text-zinc-500">Already cached</dt><dd class="tabular-nums">{pct === null ? '—' : `${pct}%`}</dd></div>
                  {#if r.error}
                    <div class="col-span-full mt-1">
                      <dt class="text-zinc-500">{r.repeats > 1 ? `Error (happened ${r.repeats} times in a row)` : 'Error'}</dt>
                      <dd class="break-words text-red-600 dark:text-red-400">{r.error}</dd>
                    </div>
                  {/if}
                </dl>
              {/if}
            </li>
          {/each}
        </ul>
      {/each}
    </div>

    {#if hasMore}
      <div class="border-t border-zinc-100 p-3 text-center dark:border-zinc-800">
        <button class="btn-ghost text-xs" disabled={loadingMore} onclick={more}>{loadingMore ? 'Loading…' : 'Show older'}</button>
      </div>
    {/if}
  {/if}
</section>

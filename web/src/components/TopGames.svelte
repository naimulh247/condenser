<script lang="ts">
  import { fmtAgo, fmtBytes, type TopGames } from '../lib/api';
  import { detail } from '../lib/detail.svelte';

  /** Which games PCs downloaded through the cache in the selected range, most cache hits first. */
  let { data, rangeLabel }: { data: TopGames | null; rangeLabel: string } = $props();

  let brokenArt = $state(new Set<number>());
  let showAll = $state(false);

  const games = $derived(data?.games ?? []);
  const shown = $derived(showAll ? games : games.slice(0, 8));
  const maxTotal = $derived(Math.max(1, ...games.map((g) => g.hitBytes + g.missBytes)));

  const art = (id: number) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/capsule_184x69.jpg`;
  const pct = (g: { hitBytes: number; missBytes: number }) => {
    const t = g.hitBytes + g.missBytes;
    return t ? Math.round((g.hitBytes / t) * 100) : 0;
  };

  /** Tiny area sparkline of bytes per bucket. */
  function spark(series: number[], w = 72, h = 22) {
    const m = Math.max(1, ...series);
    const step = series.length > 1 ? w / (series.length - 1) : w;
    const pts = series.map((v, i) => `${(i * step).toFixed(1)},${(h - 1 - (v / m) * (h - 2)).toFixed(1)}`);
    return { line: `M${pts.join('L')}`, area: `M0,${h}L${pts.join('L')}L${w},${h}Z` };
  }
</script>

<section class="card overflow-hidden">
  <div class="flex items-baseline justify-between gap-3 px-5 pt-5">
    <h2 class="text-sm font-semibold">Top games <span class="font-normal text-zinc-500">· {rangeLabel}</span></h2>
    <span class="text-xs text-zinc-500">by data served from cache</span>
  </div>

  {#if !data}
    <p class="p-5 text-sm text-zinc-500">Loading…</p>
  {:else if !games.length}
    <p class="p-5 text-sm text-zinc-500">No PC downloaded a Steam game through the cache in this period.</p>
  {:else}
    <ul class="mt-3 divide-y divide-zinc-100 dark:divide-zinc-800">
      {#each shown as g, i (g.appId)}
        {@const total = g.hitBytes + g.missBytes}
        {@const s = spark(g.series)}
        <li class="flex items-center gap-3 px-5 py-2.5">
          <span class="w-4 shrink-0 text-right text-xs tabular-nums text-zinc-500 dark:text-zinc-400">{i + 1}</span>
          {#if !brokenArt.has(g.appId)}
            <img
              src={art(g.appId)}
              alt=""
              loading="lazy"
              class="h-[30px] w-[80px] shrink-0 rounded bg-zinc-200 object-cover max-sm:hidden dark:bg-zinc-800"
              onerror={() => (brokenArt = new Set(brokenArt).add(g.appId))}
            />
          {:else}
            <div class="h-[30px] w-[80px] shrink-0 rounded bg-zinc-200 max-sm:hidden dark:bg-zinc-800"></div>
          {/if}

          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <button class="truncate text-left text-sm font-medium hover:text-sky-700 hover:underline dark:hover:text-sky-400" title={g.name} onclick={() => detail.open(g.appId)}>{g.name}</button>
              {#if g.autoUpdated}
                <span class="shrink-0 rounded-full bg-sky-50 px-1.5 text-[10px] font-medium text-sky-700 dark:bg-sky-950 dark:text-sky-300" title="On the auto-update list">auto</span>
              {/if}
            </div>
            <!-- Bar length = share of the top game's total; split = from cache vs from internet -->
            <div class="mt-1 flex h-1.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800" style="width: {Math.max(4, (total / maxTotal) * 100)}%">
              <div style="width: {pct(g)}%; background: var(--series-2)"></div>
              <div class="flex-1" style="background: var(--series-1)"></div>
            </div>
            <p class="mt-1 truncate text-xs text-zinc-500">
              {fmtBytes(g.hitBytes)} from cache · {fmtBytes(g.missBytes)} from internet · {pct(g)}% hit ·
              {Date.now() - g.lastSeen < 3_600_000 ? 'active this hour' : `last ${fmtAgo(g.lastSeen)}`}
            </p>
          </div>

          <svg width="72" height="22" class="shrink-0 max-sm:hidden" aria-hidden="true">
            <path d={s.area} fill="var(--series-2)" fill-opacity="0.15" />
            <path d={s.line} fill="none" stroke="var(--series-2)" stroke-width="1.5" stroke-linejoin="round" />
          </svg>
        </li>
      {/each}
    </ul>

    <div class="flex items-center justify-between gap-3 px-5 py-3 text-xs text-zinc-500">
      <span>
        {#if data.unmatched.hitBytes + data.unmatched.missBytes > 0}
          + {fmtBytes(data.unmatched.hitBytes + data.unmatched.missBytes)} from unidentified depots
        {/if}
      </span>
      {#if games.length > 8}
        <button class="btn-ghost px-2 py-1 text-xs" onclick={() => (showAll = !showAll)}>
          {showAll ? 'Show fewer' : `Show all ${games.length}`}
        </button>
      {/if}
    </div>
  {/if}
</section>

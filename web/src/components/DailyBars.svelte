<script lang="ts">
  import { fmtBytes, type Counters } from '../lib/api';

  /** Stacked daily bars: served from cache vs pulled from internet (LAN clients). */
  let { days }: { days: (Counters & { date: string })[] } = $props();

  const N = 14;
  const H = 150;
  const PAD = { top: 10, bottom: 20 };
  let width = $state(600);
  let hover = $state<number | null>(null);

  // Always show the last N calendar days, filling gaps with zero.
  const series = $derived.by(() => {
    const byDate = new Map(days.map((d) => [d.date, d]));
    return Array.from({ length: N }, (_, i) => {
      const date = new Date(Date.now() - (N - 1 - i) * 86_400_000).toISOString().slice(0, 10);
      const d = byDate.get(date);
      return { date, hit: d?.hitBytes ?? 0, miss: d?.missBytes ?? 0 };
    });
  });

  const GB = 1e9;
  const max = $derived.by(() => {
    const m = Math.max(1, ...series.map((d) => (d.hit + d.miss) / GB));
    const exp = 10 ** Math.floor(Math.log10(m));
    for (const k of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (k * exp >= m) return k * exp;
    return 10 * exp;
  });

  const plotH = H - PAD.top - PAD.bottom;
  const slot = $derived(width / N);
  const barW = $derived(Math.min(24, slot * 0.6));
  const y = (gb: number) => PAD.top + plotH - (gb / max) * plotH;

  /** Rect with only the top corners rounded (data-end), square at the baseline. */
  function topRounded(x: number, yTop: number, w: number, h: number, r = 4) {
    if (h <= 0) return '';
    r = Math.min(r, h, w / 2);
    return `M${x},${yTop + h}V${yTop + r}Q${x},${yTop} ${x + r},${yTop}H${x + w - r}Q${x + w},${yTop} ${x + w},${yTop + r}V${yTop + h}Z`;
  }

  const label = (date: string) => new Date(date + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const fmtGb = (v: number) => (v < 10 ? v.toFixed(1) : Math.round(v).toString());
</script>

<div class="min-w-0">
  <div class="flex flex-wrap items-baseline justify-between gap-2">
    <h3 class="text-sm font-semibold">Downloads by LAN clients <span class="text-xs font-normal text-zinc-500">· last {N} days</span></h3>
    <div class="flex gap-4 text-xs text-zinc-500">
      <span class="flex items-center gap-1.5"><span class="size-2.5 rounded-sm" style="background: var(--series-2)"></span>From cache</span>
      <span class="flex items-center gap-1.5"><span class="size-2.5 rounded-sm" style="background: var(--series-1)"></span>From internet</span>
    </div>
  </div>

  <div class="relative mt-3" bind:clientWidth={width}>
    <svg {width} height={H} role="img" aria-label="Daily LAN downloads, from cache vs internet" class="block w-full">
      {#each [0, 0.5, 1] as f (f)}
        <line x1="0" x2={width} y1={y(max * f)} y2={y(max * f)} stroke="var(--chart-grid)" stroke-width="1" />
        {#if f > 0}<text x="2" y={y(max * f) - 3} class="fill-zinc-500 text-[10px] tabular-nums">{fmtGb(max * f)} GB</text>{/if}
      {/each}

      {#each series as d, i (d.date)}
        {@const cx = slot * i + slot / 2}
        {@const bx = cx - barW / 2}
        {@const hitGb = d.hit / GB}
        {@const missGb = d.miss / GB}
        {@const yHit = y(hitGb)}
        {@const yTop = y(hitGb + missGb)}
        <!-- Hit target is the whole column slot, not just the painted bar -->
        <rect
          x={slot * i}
          y={PAD.top}
          width={slot}
          height={plotH}
          fill="transparent"
          role="presentation"
          onpointerenter={() => (hover = i)}
          onpointerleave={() => (hover = null)}
        />
        <g class="pointer-events-none" opacity={hover === null || hover === i ? 1 : 0.55}>
          {#if missGb > 0}
            <!-- cache segment at the base, square; internet on top with the rounded data-end; 2px gap between -->
            {#if hitGb > 0}<rect x={bx} y={yHit} width={barW} height={Math.max(0, y(0) - yHit)} fill="var(--series-2)" />{/if}
            <path d={topRounded(bx, yTop, barW, Math.max(0, yHit - yTop - (hitGb > 0 ? 2 : 0)))} fill="var(--series-1)" />
          {:else if hitGb > 0}
            <path d={topRounded(bx, yHit, barW, y(0) - yHit)} fill="var(--series-2)" />
          {/if}
        </g>
        {#if i % 2 === (N - 1) % 2}
          <text x={cx} y={H - 5} text-anchor="middle" class="fill-zinc-500 text-[10px]">{label(d.date)}</text>
        {/if}
      {/each}
    </svg>

    {#if hover !== null}
      {@const d = series[hover]}
      {@const cx = slot * hover + slot / 2}
      <div
        class="pointer-events-none absolute top-0 z-10 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
        style={cx > width / 2 ? `right: ${width - cx + 16}px` : `left: ${cx + 16}px`}
      >
        <p class="mb-1 text-zinc-500">{label(d.date)}</p>
        <p class="flex items-center gap-2"><span class="h-0.5 w-3 rounded-full" style="background: var(--series-2)"></span><span class="font-semibold tabular-nums">{fmtBytes(d.hit)}</span><span class="text-zinc-500">from cache</span></p>
        <p class="flex items-center gap-2"><span class="h-0.5 w-3 rounded-full" style="background: var(--series-1)"></span><span class="font-semibold tabular-nums">{fmtBytes(d.miss)}</span><span class="text-zinc-500">from internet</span></p>
      </div>
    {/if}
  </div>
</div>

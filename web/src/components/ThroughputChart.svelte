<script lang="ts" module>
  export interface Series {
    key: string;
    label: string;
    /** CSS color, normally a var(--series-n) token. */
    color: string;
  }
</script>

<script lang="ts">
  import type { StatPoint } from '../lib/api';

  let {
    title,
    note = '',
    points,
    series,
    unit,
    toUnit,
    floor = 1,
    windowSec = 600,
  }: {
    title: string;
    note?: string;
    points: StatPoint[];
    series: Series[];
    /** Display unit, e.g. "Mbps" or "MB/s". */
    unit: string;
    /** Convert raw bytes/sec to display units. */
    toUnit: (bytesPerSec: number) => number;
    /** Minimum y-axis max, in display units, so an idle chart isn't all noise. */
    floor?: number;
    windowSec?: number;
  } = $props();

  const H = 140;
  const PAD = { top: 10, right: 4, bottom: 18, left: 0 };

  let width = $state(600);
  let hoverIdx = $state<number | null>(null);

  const val = (p: StatPoint, key: string) => toUnit((p as unknown as Record<string, number>)[key] ?? 0);

  const fmt = (v: number) => (v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString());

  const tEnd = $derived(points.at(-1)?.t ?? Date.now());
  const tStart = $derived(tEnd - windowSec * 1000);
  const visible = $derived(points.filter((p) => p.t >= tStart));

  function niceCeil(v: number) {
    const exp = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * exp >= v) return m * exp;
    return 10 * exp;
  }

  const yMax = $derived(
    niceCeil(Math.max(floor, ...visible.flatMap((p) => series.map((s) => val(p, s.key)))) * 1.05),
  );

  const plotW = $derived(Math.max(1, width - PAD.left - PAD.right));
  const plotH = H - PAD.top - PAD.bottom;
  const x = (t: number) => PAD.left + ((t - tStart) / (windowSec * 1000)) * plotW;
  const y = (v: number) => PAD.top + plotH - (Math.min(v, yMax) / yMax) * plotH;

  function linePath(key: string) {
    return visible.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(val(p, key)).toFixed(1)}`).join('');
  }
  function areaPath(key: string) {
    if (visible.length < 2) return '';
    const base = y(0).toFixed(1);
    return `${linePath(key)}L${x(visible.at(-1)!.t).toFixed(1)},${base}L${x(visible[0].t).toFixed(1)},${base}Z`;
  }

  const readouts = $derived(
    series.map((s) => ({
      ...s,
      current: visible.length ? val(visible.at(-1)!, s.key) : 0,
      peak: visible.reduce((m, p) => Math.max(m, val(p, s.key)), 0),
    })),
  );

  const hovered = $derived(hoverIdx !== null ? visible[hoverIdx] : null);

  function onMove(e: PointerEvent) {
    if (visible.length < 2) return;
    const rect = (e.currentTarget as SVGElement).getBoundingClientRect();
    const t = tStart + ((e.clientX - rect.left - PAD.left) / plotW) * windowSec * 1000;
    let best = 0;
    for (let i = 1; i < visible.length; i++) {
      if (Math.abs(visible[i].t - t) < Math.abs(visible[best].t - t)) best = i;
    }
    hoverIdx = best;
  }

  function onKey(e: KeyboardEvent) {
    if (!visible.length) return;
    if (e.key === 'ArrowLeft') hoverIdx = Math.max(0, (hoverIdx ?? visible.length) - 1);
    else if (e.key === 'ArrowRight') hoverIdx = Math.min(visible.length - 1, (hoverIdx ?? visible.length - 2) + 1);
    else if (e.key === 'Escape') hoverIdx = null;
    else return;
    e.preventDefault();
  }

  const ago = (t: number) => {
    const s = Math.round((tEnd - t) / 1000);
    return s <= 1 ? 'now' : s < 60 ? `${s}s ago` : `${Math.floor(s / 60)}m ${s % 60}s ago`;
  };

  const summary = $derived(
    `${title}: ` + readouts.map((r) => `${r.label} ${fmt(r.current)} ${unit}, peak ${fmt(r.peak)} ${unit}`).join('; '),
  );
</script>

<div class="min-w-0">
  <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
    <h3 class="text-sm font-semibold">
      {title}
      {#if note}<span class="ml-1 text-xs font-normal text-zinc-500">{note}</span>{/if}
    </h3>
  </div>

  <!-- Legend + live readouts (Steam-style current / peak). -->
  <div class="mt-2 flex flex-wrap gap-x-6 gap-y-1">
    {#each readouts as r (r.key)}
      <div class="flex items-center gap-2 text-xs">
        <span class="h-0.5 w-3 rounded-full" style="background: {r.color}"></span>
        <span class="text-zinc-500">{r.label}</span>
        <span class="text-sm font-semibold tabular-nums">{fmt(r.current)} {unit}</span>
        <span class="tabular-nums text-zinc-500">peak {fmt(r.peak)}</span>
      </div>
    {/each}
  </div>

  <div class="relative mt-3" bind:clientWidth={width}>
    <!-- Focusable so arrow keys can move the crosshair (same readout as hover). -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <svg
      {width}
      height={H}
      role="img"
      aria-label={summary}
      tabindex="0"
      class="block w-full touch-none outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
      onpointermove={onMove}
      onpointerleave={() => (hoverIdx = null)}
      onkeydown={onKey}
      onblur={() => (hoverIdx = null)}
    >
      <!-- Recessive hairline grid with in-plot labels -->
      {#each [0, 0.5, 1] as f (f)}
        {@const gy = y(yMax * f)}
        <line x1={PAD.left} x2={PAD.left + plotW} y1={gy} y2={gy} stroke="var(--chart-grid)" stroke-width="1" />
        {#if f > 0}
          <text x={PAD.left + 2} y={gy - 3} class="fill-zinc-500 text-[10px] tabular-nums">{fmt(yMax * f)} {unit}</text>
        {/if}
      {/each}
      <text x={PAD.left} y={H - 4} class="fill-zinc-500 text-[10px]">{windowSec / 60} min ago</text>
      <text x={PAD.left + plotW} y={H - 4} text-anchor="end" class="fill-zinc-500 text-[10px]">now</text>

      {#if visible.length >= 2}
        <!-- Primary series gets a soft area like Steam's download graph -->
        <path d={areaPath(series[0].key)} fill={series[0].color} fill-opacity="0.14" />
        {#each [...series].reverse() as s (s.key)}
          <path d={linePath(s.key)} fill="none" stroke={s.color} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
        {/each}

        {#if hovered}
          {@const hx = x(hovered.t)}
          <line x1={hx} x2={hx} y1={PAD.top} y2={PAD.top + plotH} stroke="var(--chart-crosshair)" stroke-width="1" />
          {#each series as s (s.key)}
            <circle
              cx={hx}
              cy={y(val(hovered, s.key))}
              r="4"
              fill={s.color}
              class="stroke-white dark:stroke-zinc-900"
              stroke-width="2"
            />
          {/each}
        {/if}
      {:else}
        <text x={PAD.left + plotW / 2} y={PAD.top + plotH / 2} text-anchor="middle" class="fill-zinc-500 text-xs">Collecting samples…</text>
      {/if}
    </svg>

    {#if hovered}
      {@const hx = x(hovered.t)}
      <div
        class="pointer-events-none absolute top-0 z-10 min-w-36 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs shadow-lg dark:border-zinc-700 dark:bg-zinc-900"
        style={hx > width / 2 ? `right: ${width - hx + 10}px` : `left: ${hx + 10}px`}
      >
        <p class="mb-1 text-zinc-500">{ago(hovered.t)}</p>
        {#each series as s (s.key)}
          <p class="flex items-center gap-2">
            <span class="h-0.5 w-3 rounded-full" style="background: {s.color}"></span>
            <span class="font-semibold tabular-nums">{fmt(val(hovered, s.key))} {unit}</span>
            <span class="text-zinc-500">{s.label}</span>
          </p>
        {/each}
      </div>
    {/if}
  </div>
</div>

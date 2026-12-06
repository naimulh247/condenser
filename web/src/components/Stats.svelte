<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import {
    api,
    fmtAgo,
    fmtBytes,
    hitRate,
    type CacheStats,
    type Counters,
    type MetricsHistory,
    type MetricsRange,
    type NetworkInfo,
    type TopGames as TopGamesData,
  } from '../lib/api';
  import Throughput from './Throughput.svelte';
  import HistoryBars from './HistoryBars.svelte';
  import TopGames from './TopGames.svelte';
  import { toasts } from '../lib/toast.svelte';

  let stats = $state<CacheStats | null>(null);
  let net = $state<NetworkInfo | null>(null);
  let confirmReset = $state(false);

  // ---- rename PCs inline ----
  let editing = $state<string | null>(null);
  let draft = $state('');
  async function saveName(ip: string) {
    const name = draft.trim();
    editing = null;
    try {
      await api.renameClient(ip, name);
      await load();
    } catch (e) {
      toasts.push({ kind: 'error', title: "Couldn't rename that PC", body: (e as Error).message });
    }
  }
  function focusSelect(node: HTMLInputElement) {
    node.focus();
    node.select();
  }

  // ---- history range ----
  const RANGES: { id: MetricsRange; label: string; long: string; days: number }[] = [
    { id: '24h', label: '24h', long: 'last 24 hours', days: 1 },
    { id: '7d', label: '7d', long: 'last 7 days', days: 7 },
    { id: '30d', label: '30d', long: 'last 30 days', days: 30 },
    { id: '90d', label: '90d', long: 'last 90 days', days: 90 },
    { id: '365d', label: '1y', long: 'last year', days: 365 },
  ];
  function savedRange(): MetricsRange {
    try {
      const v = localStorage.getItem('stats.range');
      if (RANGES.some((r) => r.id === v)) return v as MetricsRange;
    } catch {
      /* storage unavailable */
    }
    return '7d';
  }
  let range = $state<MetricsRange>(savedRange());
  let history = $state<MetricsHistory | null>(null);
  let games = $state<TopGamesData | null>(null);
  const rangeInfo = $derived(RANGES.find((r) => r.id === range)!);
  const retention = $derived(history?.retentionDays ?? 365);

  async function load() {
    [stats, net] = await Promise.all([api.cacheStats(), api.network()]).catch(() => [stats, net]);
  }
  async function loadHistory() {
    const r = range;
    try {
      const [h, g] = await Promise.all([api.metrics(r), api.topGames(r)]);
      if (r !== range) return; // a newer range was picked while this was loading
      history = h;
      games = g;
    } catch {
      /* keep showing the last data */
    }
  }
  function pick(r: MetricsRange) {
    range = r;
    try {
      localStorage.setItem('stats.range', r);
    } catch {
      /* ignore */
    }
    void loadHistory();
  }

  let timer: ReturnType<typeof setInterval>;
  let historyTimer: ReturnType<typeof setInterval>;
  onMount(() => {
    void load();
    void loadHistory();
    timer = setInterval(load, 10_000);
    historyTimer = setInterval(loadHistory, 60_000);
  });
  onDestroy(() => {
    clearInterval(timer);
    clearInterval(historyTimer);
  });

  async function reset() {
    if (!confirmReset) {
      confirmReset = true;
      setTimeout(() => (confirmReset = false), 4000);
      return;
    }
    confirmReset = false;
    await api.resetCacheStats();
    await load();
  }

  const pct = (v: number | null) => (v === null ? '—' : `${v >= 99.95 ? 100 : v.toFixed(1)}%`);
  const total = (c: Counters) => c.hitBytes + c.missBytes;

  // Range tiles. "Internet" includes prefill; the PC split comes from the log.
  const tiles = $derived.by(() => {
    if (!history) return [];
    const t = history.totals;
    const lan = { hitBytes: t.hitBytes, missBytes: t.missBytes, hitReqs: 0, missReqs: 0 };
    return [
      { label: 'Hit rate', value: pct(hitRate(lan)), sub: `of ${fmtBytes(t.hitBytes + t.missBytes)} downloaded by PCs` },
      { label: 'Served from cache', value: fmtBytes(t.hitBytes), sub: 'internet traffic saved' },
      { label: 'From internet · PCs', value: fmtBytes(t.missBytes), sub: 'first downloads, now cached' },
      { label: 'From internet · prefill', value: fmtBytes(t.prefill), sub: `${fmtBytes(t.internet)} internet in total` },
    ];
  });
  // Data doesn't reach back to the start of the range yet.
  const partial = $derived(
    history?.oldest && history.points.length && history.oldest > history.points[0].t
      ? `Collecting since ${new Date(history.oldest).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`
      : null,
  );

  type Check = { label: string; value: string; ok: boolean | null; hint?: string };
  const checks = $derived.by<Check[]>(() => {
    if (!net) return [];
    const dns = net.dns;
    return [
      {
        label: 'Cache address',
        value: net.cacheIp ?? 'not set',
        ok: net.cacheIp ? true : null,
        hint: 'Answer for the AdGuard rewrite (CACHE_IP)',
      },
      {
        label: 'LANCache',
        value: net.lancache.ok ? 'reachable' : (net.lancache.error ?? `HTTP ${net.lancache.status}`),
        ok: net.lancache.ok,
      },
      !dns.configured
        ? { label: 'AdGuard rewrite', value: 'check off (set ADGUARD_IP)', ok: null }
        : {
            label: 'AdGuard rewrite',
            value: dns.error
              ? `lookup failed: ${dns.error}`
              : `${dns.host} → ${dns.addresses?.join(', ') || 'no answer'}`,
            ok: dns.ok,
            hint: `asked ${dns.server}`,
          },
      {
        label: 'Upstream (cache misses)',
        value: net.upstream.error ? `lookup failed: ${net.upstream.error}` : net.upstream.addresses.join(', '),
        ok: !net.upstream.error,
        hint: `public DNS answer for ${net.upstream.host}`,
      },
      { label: 'Prefiller address', value: net.prefillIps.join(', ') || '—', ok: null, hint: 'excluded from client stats' },
    ];
  });
</script>

<div class="space-y-5">
  <Throughput />

  <!-- ───────── History ───────── -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div>
      <h2 class="text-base font-semibold">History</h2>
      <p class="text-sm text-zinc-500">
        {rangeInfo.long}{#if partial} · {partial}{/if} · kept {retention} days (change in Settings)
      </p>
    </div>
    <div class="flex gap-1 rounded-lg bg-zinc-100 p-1 text-sm dark:bg-zinc-900" role="group" aria-label="Time range">
      {#each RANGES as r (r.id)}
        <button
          class="rounded-md px-2.5 py-1 font-medium tabular-nums disabled:cursor-not-allowed disabled:opacity-40 {range === r.id
            ? 'bg-white shadow-sm dark:bg-zinc-800'
            : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'}"
          aria-pressed={range === r.id}
          disabled={r.days > retention}
          title={r.days > retention ? `History is kept for ${retention} days` : ''}
          onclick={() => pick(r.id)}>{r.label}</button
        >
      {/each}
    </div>
  </div>

  <section class="grid grid-cols-2 gap-3 lg:grid-cols-4">
    {#each tiles as t (t.label)}
      <div class="card p-4">
        <p class="text-xs font-medium uppercase tracking-wide text-zinc-500">{t.label}</p>
        <p class="mt-1 text-2xl font-semibold tabular-nums">{t.value}</p>
        <p class="mt-0.5 text-xs text-zinc-500">{t.sub}</p>
      </div>
    {:else}
      <div class="card col-span-full p-4 text-sm text-zinc-500">Loading cache stats…</div>
    {/each}
  </section>

  {#if history}
    <section class="card p-5">
      <HistoryBars points={history.points} bucketMs={history.bucketMs} />
    </section>
  {/if}

  <TopGames data={games} rangeLabel={rangeInfo.long} />

  <div class="grid gap-5 lg:grid-cols-[1fr_24rem]">
    <section class="card overflow-hidden">
      <div class="flex items-center justify-between px-5 pt-5">
        <h2 class="text-sm font-semibold">Clients</h2>
        <button class="btn-ghost px-2 py-1 text-xs {confirmReset ? 'text-red-600' : ''}" onclick={reset}>
          {confirmReset ? 'Click again to reset stats' : 'Reset stats'}
        </button>
      </div>
      {#if !stats?.clients.length}
        <p class="p-5 text-sm text-zinc-500">
          No LAN devices have downloaded through the cache yet. Once a PC using AdGuard installs or updates a Steam game, it shows up here.
        </p>
      {:else}
        <div class="mt-3 overflow-x-auto">
          <table class="w-full text-sm">
            <thead class="text-left text-xs text-zinc-500">
              <tr>
                <th class="px-5 py-2 font-medium">Device</th>
                <th class="px-2 py-2 text-right font-medium">Downloaded</th>
                <th class="px-2 py-2 text-right font-medium">From cache</th>
                <th class="px-5 py-2 text-right font-medium">Last seen</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-zinc-100 dark:divide-zinc-800">
              {#each stats.clients as c (c.ip)}
                {@const rate = hitRate(c)}
                <tr>
                  <td class="px-5 py-2">
                    {#if editing === c.ip}
                      <form class="flex items-center gap-1" onsubmit={(e) => { e.preventDefault(); void saveName(c.ip); }}>
                        <input
                          class="input w-44 py-1"
                          bind:value={draft}
                          maxlength="40"
                          placeholder={c.ip}
                          aria-label="Name for {c.ip}"
                          use:focusSelect
                          onkeydown={(e) => e.key === 'Escape' && (editing = null)}
                        />
                        <button class="btn-ghost px-2 py-1 text-xs">Save</button>
                      </form>
                    {:else}
                      <div class="group flex items-center gap-1.5">
                        <p class="font-medium">{c.name ?? c.ip}</p>
                        <button
                          class="rounded p-0.5 text-zinc-400 opacity-60 hover:bg-zinc-100 hover:text-zinc-700 group-hover:opacity-100 focus-visible:opacity-100 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                          aria-label="Rename {c.name ?? c.ip}"
                          title="Rename"
                          onclick={() => { editing = c.ip; draft = c.customName ?? c.name ?? ''; }}
                        >
                          <svg viewBox="0 0 16 16" class="size-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M10.5 2.5l3 3L6 13H3v-3z" /></svg>
                        </button>
                      </div>
                      {#if c.name}<p class="text-xs text-zinc-500">{c.ip}</p>{/if}
                    {/if}
                  </td>
                  <td class="px-2 py-2 text-right tabular-nums">{fmtBytes(total(c))}</td>
                  <td class="px-2 py-2 text-right">
                    <div class="flex items-center justify-end gap-2">
                      <div class="h-1.5 w-16 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800" aria-hidden="true">
                        <div class="h-full rounded-full" style="width: {rate ?? 0}%; background: var(--series-2)"></div>
                      </div>
                      <span class="w-12 tabular-nums">{pct(rate)}</span>
                    </div>
                  </td>
                  <td class="px-5 py-2 text-right text-zinc-500">{fmtAgo(c.lastSeen)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>

    <section class="card p-5">
      <h2 class="text-sm font-semibold">Network</h2>
      {#if !net}
        <p class="mt-3 text-sm text-zinc-500">Checking…</p>
      {:else}
        <dl class="mt-3 space-y-3 text-sm">
          {#each checks as c (c.label)}
            <div>
              <dt class="flex items-center gap-1.5 text-xs text-zinc-500">
                {#if c.ok === true}
                  <svg class="size-3.5 text-emerald-600" viewBox="0 0 16 16" fill="currentColor" aria-label="OK"><path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm3.2 5.3-3.7 4a.75.75 0 0 1-1.1 0L4.8 8.6a.75.75 0 1 1 1.1-1l1.1 1.1 3.1-3.4a.75.75 0 0 1 1.1 1Z" /></svg>
                {:else if c.ok === false}
                  <svg class="size-3.5 text-red-600" viewBox="0 0 16 16" fill="currentColor" aria-label="Problem"><path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-.75 3.5h1.5v4.5h-1.5V4.5Zm0 6h1.5V12h-1.5v-1.5Z" /></svg>
                {:else}
                  <span class="size-3.5 rounded-full border border-zinc-300 dark:border-zinc-600" aria-hidden="true"></span>
                {/if}
                {c.label}
              </dt>
              <dd class="mt-0.5 break-all font-mono text-xs">{c.value}</dd>
              {#if c.hint}<dd class="text-xs text-zinc-500">{c.hint}</dd>{/if}
            </div>
          {/each}
        </dl>
      {/if}
    </section>
  </div>
</div>

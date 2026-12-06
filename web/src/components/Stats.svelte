<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api, fmtAgo, fmtBytes, hitRate, type CacheStats, type Counters, type NetworkInfo } from '../lib/api';
  import Throughput from './Throughput.svelte';
  import DailyBars from './DailyBars.svelte';

  let stats = $state<CacheStats | null>(null);
  let net = $state<NetworkInfo | null>(null);
  let confirmReset = $state(false);

  async function load() {
    [stats, net] = await Promise.all([api.cacheStats(), api.network()]).catch(() => [stats, net]);
  }

  let timer: ReturnType<typeof setInterval>;
  onMount(() => {
    void load();
    timer = setInterval(load, 10_000);
  });
  onDestroy(() => clearInterval(timer));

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

  const tiles = $derived(
    stats
      ? [
          { label: 'Hit rate today', value: pct(hitRate(stats.today)), sub: `${fmtBytes(total(stats.today))} downloaded by LAN` },
          { label: 'Hit rate · 7 days', value: pct(hitRate(stats.week)), sub: `${fmtBytes(total(stats.week))} downloaded by LAN` },
          { label: 'Served from cache', value: fmtBytes(stats.lan.hitBytes), sub: `internet traffic saved since ${new Date(stats.since).toLocaleDateString()}` },
          { label: 'Pulled from internet', value: fmtBytes(stats.all.missBytes), sub: 'including prefill' },
        ]
      : [],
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

  {#if stats}
    <section class="card p-5">
      <DailyBars days={stats.days} />
    </section>
  {/if}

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
                    <p class="font-medium">{c.name ?? c.ip}</p>
                    {#if c.name}<p class="text-xs text-zinc-500">{c.ip}</p>{/if}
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

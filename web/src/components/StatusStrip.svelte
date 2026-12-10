<script lang="ts">
  import { fmtAgo, fmtBytes } from '../lib/api';
  import { live } from '../lib/live.svelte';

  const s = $derived(live.status);
  const dns = $derived(s?.dns);
  const cache = $derived(s?.disk?.cache ?? null);
  const cachePct = $derived(cache?.limit ? Math.min(100, (cache.bytes / cache.limit) * 100) : null);
  // The disk itself running out matters more than the cache reaching its own limit (that's normal: LRU eviction).
  const diskLow = $derived(!!s?.disk && s.disk.free / s.disk.total < 0.05);
</script>

<div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
  <div class="card p-4">
    <p class="text-xs font-medium uppercase tracking-wide text-zinc-500">Auto-updated</p>
    <p class="mt-1 text-xl font-semibold tabular-nums">
      {s?.totals.cached ?? 0}<span class="text-sm font-normal text-zinc-500">{' / '}{s?.totals.selected ?? 0} games ready</span>
    </p>
    <p class="text-xs text-zinc-500">{fmtBytes(s?.totals.selectedBytes ?? 0)} in total</p>
  </div>

  <div class="card p-4">
    <p class="text-xs font-medium uppercase tracking-wide text-zinc-500">Cache</p>
    {#if !s?.disk}
      <p class="mt-1 text-sm text-zinc-500">Not mounted</p>
    {:else if !cache}
      <p class="mt-1 text-sm text-zinc-500">Measuring…</p>
    {:else}
      <p class="mt-1 text-xl font-semibold tabular-nums">
        {fmtBytes(cache.bytes)}{#if cache.limit}<span class="text-sm font-normal text-zinc-500">{' / '}{fmtBytes(cache.limit)}</span>{/if}
      </p>
      {#if cachePct !== null}
        <div
          class="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
          title={cachePct >= 95 ? 'At the limit: LANCache removes the least recently used games to make room' : ''}
        >
          <div class="h-full rounded-full {cachePct >= 95 ? 'bg-amber-500' : 'bg-sky-600'}" style="width: {cachePct}%"></div>
        </div>
      {/if}
      <p class="mt-1 text-xs {diskLow ? 'font-medium text-red-600 dark:text-red-400' : 'text-zinc-500'}">
        {fmtBytes(s.disk.free)} free on disk{diskLow ? ' (low)' : ''}
      </p>
    {/if}
  </div>

  <div class="card p-4">
    <p class="text-xs font-medium uppercase tracking-wide text-zinc-500">LANCache / DNS</p>
    <p class="mt-1.5 flex items-center gap-1.5 text-sm">
      <span class="size-2 rounded-full {s?.lancache.ok ? 'bg-emerald-500' : 'bg-red-500'}"></span>
      Cache {s?.lancache.ok ? 'reachable' : 'unreachable'}
    </p>
    <p class="mt-1 flex items-center gap-1.5 text-sm" title={dns?.configured ? (dns.addresses?.join(', ') ?? dns.error) : ''}>
      {#if !dns?.configured}
        <span class="size-2 rounded-full bg-zinc-400"></span> DNS check off
      {:else if dns.ok}
        <span class="size-2 rounded-full bg-emerald-500"></span> AdGuard → cache
      {:else}
        <span class="size-2 rounded-full bg-amber-500"></span>
        {dns.error ? 'DNS lookup failed' : `Resolves to ${dns.addresses?.[0] ?? '?'}`}
      {/if}
    </p>
  </div>

  <div class="card p-4">
    <p class="text-xs font-medium uppercase tracking-wide text-zinc-500">Update checks</p>
    <p class="mt-1.5 text-sm">Steam changes: <span class="text-zinc-500">{fmtAgo(s?.watcher.lastPicsPoll)}</span></p>
    <p class="mt-1 text-sm">Full check: <span class="text-zinc-500">{fmtAgo(s?.watcher.lastFullCheck)}</span></p>
  </div>
</div>

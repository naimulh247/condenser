<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { api } from './lib/api';
  import { live } from './lib/live.svelte';
  import Login from './components/Login.svelte';
  import Logo from './components/Logo.svelte';
  import Toaster from './components/Toaster.svelte';
  import GameDetail from './components/GameDetail.svelte';
  import { setFaviconBadge } from './lib/favicon';
  import { showBrowserNotice } from './lib/browserNotify';
  import Games from './components/Games.svelte';
  import Stats from './components/Stats.svelte';
  import Activity from './components/Activity.svelte';
  import Settings from './components/Settings.svelte';
  import StatusStrip from './components/StatusStrip.svelte';
  import SetupChecklist from './components/SetupChecklist.svelte';

  type Tab = 'games' | 'activity' | 'stats' | 'settings';
  const tabs: { id: Tab; label: string }[] = [
    { id: 'games', label: 'Games' },
    { id: 'activity', label: 'Activity' },
    { id: 'stats', label: 'Stats' },
    { id: 'settings', label: 'Settings' },
  ];

  const fromHash = location.hash.slice(1) as Tab;
  let tab = $state<Tab>(tabs.some((t) => t.id === fromHash) ? fromHash : 'games');
  $effect(() => {
    if (location.hash !== `#${tab}`) history.replaceState(null, '', `#${tab}`);
  });
  // Links like #stats and the back/forward buttons switch tabs too.
  onMount(() => {
    const onHash = () => {
      const h = location.hash.slice(1) as Tab;
      if (tabs.some((t) => t.id === h)) tab = h;
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  });

  const steamState = $derived(live.steam?.state);
  const busy = $derived(live.queue.current ? 1 + live.queue.pending.length : live.queue.pending.length);

  // ---- logo / tab activity ----
  const filling = $derived(!!live.queue.current);
  // PCs pulling from the cache: average LAN throughput over the last 3 s above ~2 Mbps.
  const serving = $derived.by(() => {
    const recent = live.stats.slice(-3);
    return recent.length > 0 && recent.reduce((s, p) => s + p.lan, 0) / recent.length > 250_000;
  });
  const offline = $derived(!live.connected || (steamState !== undefined && steamState !== 'online'));
  const activityLabel = $derived(
    [
      filling && live.queue.current ? `Downloading ${live.queue.current.name}` : null,
      serving ? 'Serving PCs from the cache' : null,
      offline ? (live.connected ? 'Steam not connected' : 'Server unreachable') : null,
    ]
      .filter(Boolean)
      .join(' · ') || 'Idle',
  );

  $effect(() => {
    void setFaviconBadge(steamState === 'error' || (live.steam && !live.connected) ? 'problem' : filling || serving ? 'busy' : null);
  });
  $effect(() => {
    const p = live.progress;
    const cur = live.queue.current;
    document.title =
      cur && p && p.bytesTotal ? `${Math.floor((p.bytesDone / p.bytesTotal) * 100)}% · ${cur.name} · Condenser` : cur ? `${cur.name} · Condenser` : 'Condenser';
  });

  onMount(() => {
    live.noticeListeners.add(showBrowserNotice);
    live.start();
    return () => live.noticeListeners.delete(showBrowserNotice);
  });
  onDestroy(() => live.stop());
</script>

<div class="mx-auto flex min-h-screen max-w-6xl flex-col px-4 pb-10 sm:px-6">
  <header class="flex items-center justify-between gap-4 py-5">
    <div class="flex items-center gap-2.5">
      <span title={activityLabel}>
        <Logo class="size-9 shrink-0 rounded-[9px] shadow-sm shadow-sky-900/20" {filling} {serving} offline={offline && steamState !== 'logged_out'} />
      </span>
      <div>
        <h1 class="text-base font-semibold leading-tight">Condenser</h1>
        <p class="text-xs text-zinc-500 max-sm:hidden">Game cache for your LAN</p>
      </div>
    </div>

    {#if steamState === 'online' || steamState === 'connecting' || steamState === 'error'}
      <div class="flex items-center gap-2 text-sm">
        <span class="flex items-center gap-1.5 rounded-full bg-zinc-100 px-2.5 py-1 dark:bg-zinc-900">
          <span
            class="size-2 rounded-full {steamState === 'online' ? 'bg-emerald-500' : steamState === 'error' ? 'bg-red-500' : 'animate-pulse bg-amber-500'}"
          ></span>
          {live.steam?.accountName ?? 'Steam'}
        </span>
        <button class="btn-ghost whitespace-nowrap" onclick={() => api.logout()}>Log out</button>
      </div>
    {/if}
  </header>

  {#if !live.connected && !live.steam}
    <div class="card mt-10 p-8 text-center text-sm text-zinc-500">Connecting to server…</div>
  {:else if steamState === 'logged_out'}
    <Login />
  {:else}
    <StatusStrip />
    <SetupChecklist />

    <nav class="mt-5 flex gap-1 border-b border-zinc-200 dark:border-zinc-800">
      {#each tabs as t (t.id)}
        <button
          class="-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors {tab === t.id
            ? 'border-sky-600 text-zinc-900 dark:text-white'
            : 'border-transparent text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'}"
          onclick={() => (location.hash = t.id)}
        >
          {t.label}
          {#if t.id === 'activity' && busy}
            <span class="ml-1 rounded-full bg-sky-700 px-1.5 text-xs text-white">{busy}</span>
          {/if}
        </button>
      {/each}
    </nav>

    <main class="mt-5">
      {#if tab === 'games'}
        <Games />
      {:else if tab === 'activity'}
        <Activity />
      {:else if tab === 'stats'}
        <Stats />
      {:else}
        <Settings />
      {/if}
    </main>
  {/if}
</div>

<Toaster />
<GameDetail />

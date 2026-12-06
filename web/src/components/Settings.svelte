<script lang="ts">
  import { onMount } from 'svelte';
  import { api, type Settings } from '../lib/api';
  import { live } from '../lib/live.svelte';

  let s = $state<Settings | null>(null);
  let languages = $state('');
  let saved = $state(false);
  let error = $state<string | null>(null);

  onMount(async () => {
    s = await api.settings();
    languages = s.languages.join(', ');
  });

  function toggleOs(os: Settings['os'][number]) {
    if (!s) return;
    s.os = s.os.includes(os) ? s.os.filter((o) => o !== os) : [...s.os, os];
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!s) return;
    error = null;
    try {
      s = await api.saveSettings({
        os: s.os,
        include32bit: s.include32bit,
        concurrency: s.concurrency,
        languages: languages.split(',').map((l) => l.trim().toLowerCase()).filter(Boolean),
      });
      saved = true;
      setTimeout(() => (saved = false), 2000);
    } catch (err) {
      error = (err as Error).message;
    }
  }

  const cacheIp = $derived(live.status?.cacheIp ?? '<CACHE_IP>');

  // ---- retention (saves on change) ----
  const RETENTION: { days: Settings['retentionDays']; label: string }[] = [
    { days: 7, label: '7 days' },
    { days: 30, label: '30 days' },
    { days: 90, label: '90 days' },
    { days: 180, label: '6 months' },
    { days: 365, label: '1 year' },
  ];
  let retentionMsg = $state<string | null>(null);

  // ---- download schedule & speed ----
  let scheduleMsg = $state<{ ok: boolean; text: string } | null>(null);
  async function saveSchedule(e: SubmitEvent) {
    e.preventDefault();
    if (!s) return;
    try {
      const next = await api.saveSettings({
        scheduleEnabled: s.scheduleEnabled,
        scheduleStart: s.scheduleStart,
        scheduleEnd: s.scheduleEnd,
        bandwidthMbps: Math.max(0, Math.round(Number(s.bandwidthMbps) || 0)),
      });
      s = { ...s, ...next };
      scheduleMsg = { ok: true, text: 'Saved' };
    } catch (err) {
      scheduleMsg = { ok: false, text: (err as Error).message };
    }
    setTimeout(() => (scheduleMsg = null), 2500);
  }

  async function setRetention(e: Event) {
    if (!s) return;
    const select = e.currentTarget as HTMLSelectElement;
    const days = Number(select.value) as Settings['retentionDays'];
    const prev = s.retentionDays;
    if (days < prev && !confirm(`Delete stats and Activity history older than ${days} days? This can't be undone.`)) {
      select.value = String(prev);
      return;
    }
    try {
      s = await api.saveSettings({ retentionDays: days });
      retentionMsg = 'Saved';
    } catch (err) {
      select.value = String(prev);
      retentionMsg = (err as Error).message;
    }
    setTimeout(() => (retentionMsg = null), 2000);
  }
</script>

<div class="grid gap-5 lg:grid-cols-2">
  <form class="card space-y-5 p-5" onsubmit={save}>
    <div>
      <h2 class="text-sm font-semibold">What to cache</h2>
      <p class="mt-1 text-xs text-zinc-500">
        Only matching depots are prefilled. Match what your PCs actually install, or clients will miss the cache.
      </p>
    </div>

    {#if s}
      <fieldset>
        <legend class="mb-2 text-sm text-zinc-600 dark:text-zinc-400">Operating systems</legend>
        <div class="flex gap-4 text-sm">
          {#each [['windows', 'Windows'], ['linux', 'Linux / Steam Deck'], ['macos', 'macOS']] as [id, label] (id)}
            <label class="flex items-center gap-2">
              <input type="checkbox" class="accent-sky-600" checked={s.os.includes(id as never)} onchange={() => toggleOs(id as never)} />
              {label}
            </label>
          {/each}
        </div>
        <p class="mt-1.5 text-xs text-zinc-500">Steam Deck mostly installs Windows depots (Proton); tick Linux only for native-Linux games.</p>
      </fieldset>

      <label class="block text-sm">
        <span class="mb-1 block text-zinc-600 dark:text-zinc-400">Languages</span>
        <input class="input" bind:value={languages} placeholder="english, german" />
        <span class="mt-1 block text-xs text-zinc-500">Steam language names, comma-separated. Depots with no language are always included.</span>
      </label>

      <label class="flex items-center gap-2 text-sm">
        <input type="checkbox" class="accent-sky-600" bind:checked={s.include32bit} /> Include 32-bit-only depots
      </label>

      <label class="block text-sm">
        <span class="mb-1 block text-zinc-600 dark:text-zinc-400">Parallel chunk downloads</span>
        <input class="input w-28" type="number" min="1" max="128" bind:value={s.concurrency} />
      </label>

      <div class="flex items-center gap-3">
        <button class="btn-primary" disabled={!s.os.length}>Save</button>
        {#if saved}<span class="text-sm text-emerald-600">Saved</span>{/if}
        {#if error}<span class="text-sm text-red-600">{error}</span>{/if}
      </div>
    {/if}
  </form>

  <div class="space-y-5">
  <form class="card space-y-4 p-5 text-sm" onsubmit={saveSchedule}>
    <div>
      <h2 class="font-semibold">Download schedule &amp; speed</h2>
      <p class="mt-1 text-xs text-zinc-500">
        Keep prefills from competing with your internet during the day. "Download now" on a game always ignores the schedule.
      </p>
    </div>
    {#if s}
      <fieldset class="space-y-2">
        <legend class="sr-only">When to download</legend>
        <label class="flex items-center gap-2">
          <input type="radio" name="schedule" class="accent-sky-600" checked={!s.scheduleEnabled} onchange={() => (s!.scheduleEnabled = false)} />
          Any time
        </label>
        <label class="flex flex-wrap items-center gap-2">
          <input type="radio" name="schedule" class="accent-sky-600" checked={s.scheduleEnabled} onchange={() => (s!.scheduleEnabled = true)} />
          Only between
          <input type="time" class="input w-auto py-1" bind:value={s.scheduleStart} disabled={!s.scheduleEnabled} aria-label="Window starts" required />
          and
          <input type="time" class="input w-auto py-1" bind:value={s.scheduleEnd} disabled={!s.scheduleEnabled} aria-label="Window ends" required />
        </label>
        {#if s.serverClock}
          <p class="pl-6 text-xs text-zinc-500">Server time is {s.serverClock} (set TZ in .env). A job still running when the window closes pauses and resumes next time.</p>
        {/if}
      </fieldset>

      <label class="flex flex-wrap items-center gap-2">
        <span class="text-zinc-600 dark:text-zinc-400">Speed limit</span>
        <input type="number" class="input w-28 py-1" min="0" step="10" bind:value={s.bandwidthMbps} aria-describedby="bw-hint" />
        <span class="text-zinc-500">Mbit/s</span>
      </label>
      <p id="bw-hint" class="-mt-2 text-xs text-zinc-500">0 = no limit. Only affects prefills; PCs downloading from the cache aren't limited.</p>

      <div class="flex items-center gap-3">
        <button class="btn-primary">Save</button>
        {#if scheduleMsg}<span class="text-xs {scheduleMsg.ok ? 'text-emerald-600' : 'text-red-600'}">{scheduleMsg.text}</span>{/if}
      </div>
    {/if}
  </form>

  <section class="card space-y-3 p-5 text-sm">
    <div>
      <h2 class="font-semibold">Stats &amp; history</h2>
      <p class="mt-1 text-xs text-zinc-500">
        How long to keep traffic graphs, per-game cache hits and Activity history. Uses a few MB of storage per month.
      </p>
    </div>
    {#if s}
      <label class="flex items-center gap-3">
        <span class="text-zinc-600 dark:text-zinc-400">Keep for</span>
        <select class="input w-auto" value={String(s.retentionDays)} onchange={setRetention}>
          {#each RETENTION as r (r.days)}<option value={String(r.days)}>{r.label}</option>{/each}
        </select>
        {#if retentionMsg}<span class="text-xs {retentionMsg === 'Saved' ? 'text-emerald-600' : 'text-red-600'}">{retentionMsg}</span>{/if}
      </label>
    {/if}
  </section>

  <section class="card space-y-4 p-5 text-sm">
    <h2 class="font-semibold">AdGuard Home setup</h2>
    <p class="text-zinc-600 dark:text-zinc-400">
      One DNS rewrite makes every Steam client on your network use the cache — no per-device setup.
      In AdGuard: <span class="font-medium">Filters → DNS rewrites → Add DNS rewrite</span>
    </p>
    <dl class="grid grid-cols-[6rem_1fr] gap-y-1.5 rounded-lg bg-zinc-100 p-3 font-mono text-xs dark:bg-zinc-950">
      <dt class="text-zinc-500">Domain</dt><dd>lancache.steamcontent.com</dd>
      <dt class="text-zinc-500">Answer</dt><dd>{cacheIp}</dd>
    </dl>
    <p class="text-zinc-600 dark:text-zinc-400">
      Steam clients look up that name; when it points to a LAN IP they send all downloads to the cache. Restart Steam on clients after
      adding it. Source: <a class="text-sky-600 hover:underline" href="https://github.com/uklans/cache-domains/blob/master/steam.txt" target="_blank" rel="noreferrer">uklans/cache-domains</a>.
    </p>
    <p class="text-xs text-zinc-500">
      The LANCache container itself must not use AdGuard as its upstream DNS (it would loop back to itself) — the compose file pins it to public resolvers.
    </p>
  </section>
  </div>
</div>

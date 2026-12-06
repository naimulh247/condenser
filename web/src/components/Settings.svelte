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

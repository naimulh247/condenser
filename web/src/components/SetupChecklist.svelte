<script lang="ts">
  import { live } from '../lib/live.svelte';

  /** Shown until every step passes. Steps that can't be auto-checked can be ticked by hand. */
  const KEY = 'setup.dnsConfirmed';
  let dnsConfirmed = $state(read(KEY));
  let hidden = $state(read('setup.hidden'));

  function read(k: string) {
    try {
      return localStorage.getItem(k) === '1';
    } catch {
      return false;
    }
  }
  function write(k: string) {
    try {
      localStorage.setItem(k, '1');
    } catch {
      /* storage unavailable: state just won't persist */
    }
  }

  const s = $derived(live.status);
  const cacheIp = $derived(s?.cacheIp ?? 'your cache IP');

  type Step = { id: string; title: string; done: boolean; hint: string; manual?: boolean };
  const steps = $derived.by<Step[]>(() => {
    if (!s) return [];
    const dns = s.dns;
    return [
      {
        id: 'lancache',
        title: 'LANCache is running',
        done: s.setup.lancache,
        hint: "Condenser can't reach the cache container. On the server, run 'docker compose ps' and check 'docker compose logs lancache'.",
      },
      {
        id: 'dns',
        title: 'AdGuard sends Steam to the cache',
        done: s.setup.dns ?? dnsConfirmed,
        manual: s.setup.dns === null,
        hint:
          s.setup.dns === null
            ? `In AdGuard: Filters → DNS rewrites → add lancache.steamcontent.com → ${cacheIp}. Set ADGUARD_IP in .env so Condenser can check it, or tick this once it's done.`
            : dns.configured && !dns.ok
              ? `AdGuard answers ${dns.addresses?.join(', ') || dns.error || 'nothing'}, but it should be ${cacheIp}. Check the rewrite lancache.steamcontent.com → ${cacheIp}.`
              : '',
      },
      {
        id: 'game',
        title: 'Cache your first game',
        done: s.setup.firstGame,
        hint: 'Pick a game under "Add from your library" and press + Cache. It downloads into the cache once.',
      },
      {
        id: 'client',
        title: 'A PC downloads from the cache',
        done: s.setup.clientServed,
        hint: s.setup.clientSeen
          ? 'PCs are using the cache, but nothing has come from it yet. Install or update a game that is already cached.'
          : 'On a PC that uses AdGuard, restart Steam and install or update a cached game. Its first download from the cache will show up here.',
      },
    ];
  });

  const doneCount = $derived(steps.filter((x) => x.done).length);
  const show = $derived(!hidden && steps.length > 0 && doneCount < steps.length);
  const next = $derived(steps.find((x) => !x.done)?.id);
</script>

{#if show}
  <section class="card mt-5 p-5" aria-labelledby="setup-title">
    <div class="flex items-start justify-between gap-3">
      <div>
        <h2 id="setup-title" class="text-sm font-semibold">Finish setting up</h2>
        <p class="text-xs text-zinc-500">{doneCount} of {steps.length} done</p>
      </div>
      <button
        class="btn-ghost px-2 py-1 text-xs"
        onclick={() => {
          hidden = true;
          write('setup.hidden');
        }}>Hide</button
      >
    </div>

    <div class="mt-3 h-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800" aria-hidden="true">
      <div class="h-full rounded-full bg-emerald-500 transition-[width]" style="width: {(doneCount / steps.length) * 100}%"></div>
    </div>

    <ol class="mt-4 space-y-3">
      {#each steps as step, i (step.id)}
        <li class="flex gap-3">
          <span
            class="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold {step.done
              ? 'bg-emerald-500 text-white'
              : step.id === next
                ? 'bg-sky-600 text-white'
                : 'bg-zinc-200 text-zinc-500 dark:bg-zinc-800'}"
            aria-hidden="true"
          >
            {#if step.done}
              <svg viewBox="0 0 16 16" class="size-3" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m3.5 8.5 3 3 6-7" /></svg>
            {:else}{i + 1}{/if}
          </span>
          <div class="min-w-0 flex-1">
            <p class="text-sm {step.done ? 'text-zinc-500 line-through decoration-zinc-400/60' : 'font-medium'}">
              {step.title}<span class="sr-only">{step.done ? ' (done)' : ' (to do)'}</span>
            </p>
            {#if !step.done && step.id === next && step.hint}
              <p class="mt-1 text-xs text-zinc-500">{step.hint}</p>
            {/if}
            {#if step.manual && !step.done}
              <button
                class="mt-2 btn border border-zinc-300 px-2 py-1 text-xs dark:border-zinc-700"
                onclick={() => {
                  dnsConfirmed = true;
                  write(KEY);
                }}>I've added the rewrite</button
              >
            {/if}
          </div>
        </li>
      {/each}
    </ol>
  </section>
{/if}

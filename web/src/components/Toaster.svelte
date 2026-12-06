<script lang="ts">
  import { fly } from 'svelte/transition';
  import { toasts, type Toast } from '../lib/toast.svelte';

  const accent: Record<Toast['kind'], string> = {
    success: 'bg-emerald-500',
    info: 'bg-sky-500',
    warn: 'bg-amber-500',
    error: 'bg-red-500',
  };
</script>

<!-- Polite live region: screen readers announce new toasts without interrupting. -->
<div
  class="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-center gap-2 sm:inset-x-auto sm:right-6 sm:bottom-6 sm:items-end"
  role="status"
  aria-live="polite"
>
  {#each toasts.items as t (t.id)}
    <div
      class="pointer-events-auto flex w-full max-w-sm items-start gap-3 overflow-hidden rounded-xl border border-zinc-200 bg-white py-3 pr-2 pl-3 text-sm shadow-lg shadow-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-900 dark:shadow-black/40"
      transition:fly={{ y: 12, duration: 180 }}
      onmouseenter={() => toasts.hold(t.id)}
      onmouseleave={() => toasts.release(t.id)}
      onfocusin={() => toasts.hold(t.id)}
      onfocusout={() => toasts.release(t.id)}
      role={t.kind === 'error' ? 'alert' : undefined}
    >
      <span class="mt-1.5 size-2 shrink-0 rounded-full {accent[t.kind]}" aria-hidden="true"></span>
      <div class="min-w-0 flex-1">
        <p class="font-medium">{t.title}</p>
        {#if t.body}<p class="mt-0.5 break-words text-xs text-zinc-500">{t.body}</p>{/if}
      </div>
      <button
        class="grid size-6 shrink-0 place-items-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
        aria-label="Dismiss"
        onclick={() => toasts.dismiss(t.id)}
      >
        <svg viewBox="0 0 16 16" class="size-3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8" /></svg>
      </button>
    </div>
  {/each}
</div>

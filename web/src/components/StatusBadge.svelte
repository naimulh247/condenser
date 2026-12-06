<script lang="ts">
  import type { AppStatus } from '../lib/api';

  let { status, title = '' }: { status: AppStatus; title?: string } = $props();

  const styles: Record<string, [string, string]> = {
    pending: ['Not cached', 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'],
    queued: ['Queued', 'bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300'],
    running: ['Caching…', 'bg-sky-600 text-white'],
    cached: ['Cached', 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'],
    outdated: ['Outdated', 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300'],
    error: ['Error', 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300'],
  };
  const [label, cls] = $derived(styles[status ?? 'pending'] ?? styles.pending);
</script>

<span class="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium {cls}" {title}>{label}</span>

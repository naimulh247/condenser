<script lang="ts">
  /** Condenser mark: vapor condensing into a droplet over a local disk. Same artwork as public/favicon.svg. */
  let { class: cls = 'size-8', title = '' }: { class?: string; title?: string } = $props();
  const id = $props.id(); // unique gradient id per instance
</script>

<svg viewBox="0 0 64 64" class={cls} role={title ? 'img' : undefined} aria-label={title || undefined} aria-hidden={title ? undefined : true}>
  <defs>
    <linearGradient id="{id}-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#38bdf8" />
      <stop offset="1" stop-color="#0369a1" />
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="15" fill="url(#{id}-bg)" />
  <path d="M19 13q3.25-3.5 6.5 0t6.5 0 6.5 0 6.5 0" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="3" stroke-linecap="round" />
  <path d="M22 20.5q2.5-2.7 5 0t5 0 5 0 5 0" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="3" stroke-linecap="round" />
  <path d="M32 26c-3.6 4.6-6 7.8-6 10.8a6 6 0 0 0 12 0c0-3-2.4-6.2-6-10.8z" fill="#fff" />
  <path d="M14 47.5c0-3 8-5.5 18-5.5s18 2.5 18 5.5v4c0 3-8 5.5-18 5.5s-18-2.5-18-5.5z" fill="#fff" fill-opacity=".95" />
  <ellipse cx="32" cy="47.5" rx="18" ry="5.5" fill="#0369a1" fill-opacity=".35" />
</svg>

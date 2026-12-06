<script lang="ts">
  /**
   * Condenser mark: vapor condensing into a droplet over a local disk.
   * Same artwork as public/favicon.svg, plus activity animations:
   *   filling  – prefill running: vapor drifts, droplets fall into the disk with a ripple
   *   serving  – PCs downloading from the cache: rings pulse out from the disk
   *   offline  – Steam not connected: greyed out
   * All motion is disabled under prefers-reduced-motion.
   */
  let {
    class: cls = 'size-8',
    title = '',
    filling = false,
    serving = false,
    offline = false,
  }: { class?: string; title?: string; filling?: boolean; serving?: boolean; offline?: boolean } = $props();

  const id = $props.id(); // unique gradient/mask ids per instance

  // Waves extend a full period past each side and are faded out by a mask,
  // so translating by exactly one period loops seamlessly.
  const wave1 = 'M6 13q3.25-3.5 6.5 0' + ' t6.5 0'.repeat(7); // period 13, x 6–58
  const wave2 = 'M12 20.5q2.5-2.7 5 0' + ' t5 0'.repeat(7); // period 10, x 12–52
</script>

<svg
  viewBox="0 0 64 64"
  class="{cls} logo"
  class:filling
  class:serving
  class:offline
  role={title ? 'img' : undefined}
  aria-label={title || undefined}
  aria-hidden={title ? undefined : true}
>
  {#if title}<title>{title}</title>{/if}
  <defs>
    <linearGradient id="{id}-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#38bdf8" />
      <stop offset="1" stop-color="#0369a1" />
    </linearGradient>
    <linearGradient id="{id}-fade" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0.25" stop-color="#000" />
      <stop offset="0.36" stop-color="#fff" />
      <stop offset="0.64" stop-color="#fff" />
      <stop offset="0.75" stop-color="#000" />
    </linearGradient>
    <mask id="{id}-waves" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64">
      <rect width="64" height="64" fill="url(#{id}-fade)" />
    </mask>
  </defs>

  <rect width="64" height="64" rx="15" fill="url(#{id}-bg)" />

  <!-- vapor -->
  <g mask="url(#{id}-waves)" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round">
    <path class="wave1" d={wave1} stroke-opacity=".5" />
    <path class="wave2" d={wave2} stroke-opacity=".75" />
  </g>

  <!-- rings flowing out to PCs (behind the disk) -->
  <ellipse class="ring ring-a" cx="32" cy="49.5" rx="18" ry="6.5" fill="none" stroke="#fff" stroke-width="2" />
  <ellipse class="ring ring-b" cx="32" cy="49.5" rx="18" ry="6.5" fill="none" stroke="#fff" stroke-width="2" />

  <!-- droplet (drawn before the disk so it sinks into it) -->
  <path class="drop" d="M32 26c-3.6 4.6-6 7.8-6 10.8a6 6 0 0 0 12 0c0-3-2.4-6.2-6-10.8z" fill="#fff" />

  <!-- disk -->
  <path d="M14 47.5c0-3 8-5.5 18-5.5s18 2.5 18 5.5v4c0 3-8 5.5-18 5.5s-18-2.5-18-5.5z" fill="#fff" fill-opacity=".95" />
  <ellipse cx="32" cy="47.5" rx="18" ry="5.5" fill="#0369a1" fill-opacity=".35" />

  <!-- impact ripple on the disk surface -->
  <ellipse class="splash" cx="32" cy="47.5" rx="18" ry="5.5" fill="none" stroke="#fff" stroke-width="1.6" />
</svg>

<style>
  .logo {
    transition: filter 0.4s, opacity 0.4s;
  }
  .offline {
    filter: grayscale(1);
    opacity: 0.6;
  }

  /* SVG transforms relative to each shape's own box. */
  .drop,
  .ring,
  .splash {
    transform-box: fill-box;
  }
  .ring,
  .splash {
    transform-origin: center;
    opacity: 0;
  }

  /* ---------- filling: drifting vapor, falling drops, ripple ---------- */
  .filling .wave1 {
    animation: flow1 2.6s linear infinite;
  }
  .filling .wave2 {
    animation: flow2 1.9s linear infinite;
  }
  @keyframes flow1 {
    to {
      transform: translateX(-13px);
    }
  }
  @keyframes flow2 {
    to {
      transform: translateX(10px);
    }
  }

  .filling .drop {
    transform-origin: 50% 100%;
    animation: drip 1.6s cubic-bezier(0.55, 0, 0.8, 0.4) infinite;
  }
  @keyframes drip {
    0% {
      transform: translateY(-10px) scale(0.55);
      opacity: 0;
    }
    18% {
      transform: translateY(-7px) scale(0.8);
      opacity: 1;
    }
    68% {
      transform: translateY(3px) scale(1);
      opacity: 1;
    }
    78%,
    100% {
      transform: translateY(6px) scale(1.2, 0.5);
      opacity: 0;
    }
  }

  .filling .splash {
    animation: splash 1.6s ease-out infinite;
  }
  @keyframes splash {
    0%,
    70% {
      transform: scale(0.2);
      opacity: 0;
    }
    74% {
      transform: scale(0.28);
      opacity: 0.9;
    }
    100% {
      transform: scale(0.95);
      opacity: 0;
    }
  }

  /* ---------- serving: rings pulse outward from the disk ---------- */
  .serving .ring {
    animation: ring 1.8s ease-out infinite;
  }
  .serving .ring-b {
    animation-delay: 0.9s;
  }
  @keyframes ring {
    0% {
      transform: scale(1);
      opacity: 0.7;
    }
    100% {
      transform: scale(1.32);
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .logo * {
      animation: none !important;
    }
  }
</style>

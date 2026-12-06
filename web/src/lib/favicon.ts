/**
 * Browsers don't animate favicons, so activity is shown as a status dot on the
 * tab icon instead: green while busy, red when Steam has a problem.
 */
const BADGE = { busy: '#22c55e', problem: '#ef4444' } as const;
export type FaviconBadge = keyof typeof BADGE | null;

let base: Promise<string | null> | null = null;
let current: FaviconBadge | undefined;

export async function setFaviconBadge(badge: FaviconBadge) {
  if (badge === current) return;
  current = badge;
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) return;
  if (!badge) {
    link.href = '/favicon.svg';
    return;
  }
  base ??= fetch('/favicon.svg')
    .then((r) => (r.ok ? r.text() : null))
    .catch(() => null);
  const svg = await base;
  if (!svg || current !== badge) return; // changed while loading
  const dot = `<circle cx="52" cy="12" r="10" fill="${BADGE[badge]}" stroke="#fff" stroke-width="3.5"/>`;
  link.href = `data:image/svg+xml,${encodeURIComponent(svg.replace('</svg>', `${dot}</svg>`))}`;
}

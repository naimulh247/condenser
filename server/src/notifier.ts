/** Sends notices to a Discord webhook (the format Discord expects; compatible services work too). */
import { getSettings } from './db.ts';
import { bus, type Notice } from './events.ts';

const COLORS: Record<Notice['kind'], number> = { success: 0x22c55e, info: 0x0ea5e9, warn: 0xf59e0b, error: 0xef4444 };

export async function sendWebhook(url: string, n: Pick<Notice, 'kind' | 'title' | 'body' | 'ts'>, avatarUrl = getSettings().discordAvatarUrl) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      username: 'Condenser',
      // Per-message picture override; empty = the webhook's own picture.
      ...(avatarUrl ? { avatar_url: avatarUrl } : {}),
      embeds: [{ title: n.title, description: n.body ?? '', color: COLORS[n.kind], timestamp: new Date(n.ts).toISOString() }],
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Webhook answered HTTP ${res.status}`);
}

let lastFailure = 0;

export function startNotifier() {
  bus.on('notice', (n: Notice) => {
    const s = getSettings();
    if (!s.discordWebhook || n.category === 'test' || !s.notifyCategories.includes(n.category)) return;
    sendWebhook(s.discordWebhook, n).catch((err) => {
      // Don't flood the log if the webhook is down.
      if (Date.now() - lastFailure > 10 * 60_000) bus.log('warn', `Discord notification failed: ${(err as Error).message}`);
      lastFailure = Date.now();
    });
  });
}

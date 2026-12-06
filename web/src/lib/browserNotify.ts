/**
 * Desktop notifications for server notices, only while the tab is in the background
 * (in the foreground the toast is enough). Browsers only offer this on HTTPS or localhost.
 */
import type { Notice } from './live.svelte';

const KEY = 'notify.browser';

export const browserNotifySupported = () => typeof Notification !== 'undefined' && window.isSecureContext;

export function browserNotifyEnabled() {
  try {
    return localStorage.getItem(KEY) === '1' && browserNotifySupported() && Notification.permission === 'granted';
  } catch {
    return false;
  }
}

/** Asks for permission if needed. Returns the resulting state. */
export async function setBrowserNotify(on: boolean): Promise<'on' | 'off' | 'denied' | 'unsupported'> {
  if (!browserNotifySupported()) return 'unsupported';
  if (on && Notification.permission !== 'granted') {
    if ((await Notification.requestPermission()) !== 'granted') return 'denied';
  }
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* ignore */
  }
  return on ? 'on' : 'off';
}

export function showBrowserNotice(n: Notice) {
  if (!document.hidden || !browserNotifyEnabled()) return;
  try {
    new Notification(n.title, { body: n.body, icon: '/favicon.svg', tag: n.id });
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}

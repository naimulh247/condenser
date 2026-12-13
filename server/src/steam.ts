import path from 'node:path';
import SteamUser from 'steam-user';
import { EAuthSessionGuardType, EAuthTokenPlatformType, LoginSession } from 'steam-session';
import QRCode from 'qrcode';
import { config } from './config.ts';
import { kv } from './db.ts';
import { decrypt, encrypt } from './crypto.ts';
import { bus } from './events.ts';

export type SteamState = 'logged_out' | 'connecting' | 'online' | 'error';

export type LoginFlow =
  | { kind: 'idle' }
  | { kind: 'qr'; qr: string; scanned: boolean; expiresAt: number }
  | { kind: 'credentials_pending' }
  | { kind: 'guard'; actions: string[]; detail?: string; codeWrong?: boolean }
  | { kind: 'error'; message: string };

// EResults that mean "this refresh token is dead, log in again".
const FATAL_ERESULTS = new Set([5, 15, 26, 27, 63, 84]);

export interface OwnedApp {
  appid: number;
  name: string;
  playtime_forever?: number;
  img_icon_url?: string;
  rtime_last_played?: number;
}

class SteamService {
  readonly client: SteamUser;
  state: SteamState = 'logged_out';
  lastError: string | null = null;
  login: LoginFlow = { kind: 'idle' };
  private session: LoginSession | null = null;
  private ownedCache: { at: number; apps: OwnedApp[] } | null = null;
  private onlineWaiters: (() => void)[] = [];

  constructor() {
    this.client = new SteamUser({
      dataDirectory: path.join(config.dataDir, 'steam'),
      renewRefreshTokens: true,
      autoRelogin: true,
    });

    this.client.on('loggedOn', () => {
      this.setState('online');
      bus.log('info', `Logged in to Steam as ${this.accountName() ?? this.client.steamID?.getSteamID64()}`);
      this.onlineWaiters.splice(0).forEach((fn) => fn());
    });

    this.client.on('refreshToken', (token: string) => {
      kv.set('refreshToken', encrypt(token));
      bus.log('info', 'Steam refresh token renewed');
    });

    this.client.on('error', (err: Error & { eresult?: number }) => {
      this.lastError = err.message;
      if (err.eresult !== undefined && FATAL_ERESULTS.has(err.eresult)) {
        kv.delete('refreshToken');
        this.setState('logged_out');
        bus.log('error', `Steam session rejected (${err.message}) — please log in again`);
        return;
      }
      this.setState('error');
      bus.log('error', `Steam error: ${err.message} — retrying in 60s`);
      setTimeout(() => this.resume(), 60_000).unref();
    });

    this.client.on('disconnected', (_eresult: number, msg?: string) => {
      // autoRelogin handles reconnects; just reflect it in the UI.
      if (this.state === 'online') {
        this.setState('connecting');
        bus.log('warn', `Disconnected from Steam (${msg ?? 'unknown'}), reconnecting…`);
      }
    });
  }

  /** Called on boot: log in with the stored token if there is one. */
  resume() {
    const blob = kv.get('refreshToken');
    if (!blob) return this.setState('logged_out');
    let token: string;
    try {
      const { value, legacy } = decrypt(blob);
      token = value;
      if (legacy) kv.set('refreshToken', encrypt(token)); // migrate from the pre-rename key
    } catch {
      bus.log('error', 'Stored Steam token could not be decrypted (SECRET_KEY changed?). Please log in again.');
      kv.delete('refreshToken');
      return this.setState('logged_out');
    }
    this.setState('connecting');
    // The name other Steam clients and the mobile app show for this session.
    this.client.logOn({ refreshToken: token, machineName: 'Condenser' });
  }

  isOnline() {
    return this.state === 'online';
  }

  /** Resolves once logged in; rejects after timeout. */
  waitOnline(timeoutMs = 60_000): Promise<void> {
    if (this.isOnline()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Steam is not logged in')), timeoutMs);
      this.onlineWaiters.push(() => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  accountName(): string | undefined {
    return kv.get('accountName') ?? undefined;
  }

  status() {
    return {
      state: this.state,
      accountName: this.accountName() ?? null,
      steamId: this.client.steamID?.getSteamID64() ?? null,
      lastError: this.lastError,
      login: this.login,
    };
  }

  // ---------- login flows ----------

  async startQrLogin() {
    const session = this.newSession(120_000);
    const res = await session.startWithQR();
    const qr = await QRCode.toDataURL(res.qrChallengeUrl!, { margin: 1, width: 320 });
    this.setLogin({ kind: 'qr', qr, scanned: false, expiresAt: Date.now() + 120_000 });
  }

  async startCredentialLogin(accountName: string, password: string) {
    const session = this.newSession(300_000);
    this.setLogin({ kind: 'credentials_pending' });
    try {
      const res = await session.startWithCredentials({ accountName, password });
      if (res.actionRequired) {
        const actions = (res.validActions ?? []).map((a) => EAuthSessionGuardType[a.type]);
        const detail = res.validActions?.find((a) => a.detail)?.detail;
        this.setLogin({ kind: 'guard', actions, detail });
      }
      // else: no guard — 'authenticated' fires shortly.
    } catch (err) {
      this.failLogin(err);
      throw err;
    }
  }

  async submitGuardCode(code: string) {
    if (!this.session) throw new Error('No login in progress');
    try {
      await this.session.submitSteamGuardCode(code.trim());
    } catch (err) {
      if (this.login.kind === 'guard') this.setLogin({ ...this.login, codeWrong: true });
      throw err;
    }
  }

  cancelLogin() {
    this.session?.cancelLoginAttempt();
    this.session?.removeAllListeners();
    this.session = null;
    this.setLogin({ kind: 'idle' });
  }

  logout() {
    this.cancelLogin();
    kv.delete('refreshToken');
    kv.delete('accountName');
    this.ownedCache = null;
    if (this.client.steamID) this.client.logOff();
    this.setState('logged_out');
    bus.log('info', 'Logged out of Steam');
  }

  private newSession(timeoutMs: number): LoginSession {
    this.cancelLogin();
    const session = new LoginSession(EAuthTokenPlatformType.SteamClient);
    session.loginTimeout = timeoutMs;
    this.session = session;

    session.on('remoteInteraction', () => {
      if (this.login.kind === 'qr') this.setLogin({ ...this.login, scanned: true });
    });
    session.on('authenticated', () => {
      if (this.session !== session) return;
      kv.set('accountName', session.accountName);
      kv.set('refreshToken', encrypt(session.refreshToken));
      this.session = null;
      this.setLogin({ kind: 'idle' });
      if (this.client.steamID) this.client.logOff();
      this.ownedCache = null;
      this.resume();
    });
    session.on('timeout', () => {
      if (this.session !== session) return;
      this.session = null;
      this.setLogin({ kind: 'error', message: 'Login timed out — try again.' });
    });
    session.on('error', (err) => {
      if (this.session !== session) return;
      this.failLogin(err);
    });
    return session;
  }

  private failLogin(err: unknown) {
    this.session = null;
    const message = err instanceof Error ? err.message : String(err);
    this.setLogin({ kind: 'error', message });
    bus.log('warn', `Steam login failed: ${message}`);
  }

  private setLogin(login: LoginFlow) {
    this.login = login;
    bus.publish({ type: 'login', data: login });
  }

  private setState(state: SteamState) {
    this.state = state;
    if (state === 'online') this.lastError = null;
    bus.publish({ type: 'auth', data: this.status() });
  }

  // ---------- library ----------

  async ownedApps(force = false): Promise<OwnedApp[]> {
    if (!force && this.ownedCache && Date.now() - this.ownedCache.at < 10 * 60_000) return this.ownedCache.apps;
    // Only worth waiting while a login is actually in progress; otherwise fail fast so the
    // library still shows the games Condenser already knows about.
    if (this.state !== 'online') {
      if (this.state !== 'connecting') throw new Error(this.state === 'error' ? `Steam error: ${this.lastError}` : 'Steam is not logged in');
      await this.waitOnline(8_000);
    }
    // skipUnvettedApps exists in steam-user 5.x but not in @types/steam-user yet.
    const opts = { includePlayedFreeGames: true, includeFreeSub: true, skipUnvettedApps: false };
    const res = await this.client.getUserOwnedApps(this.client.steamID!, opts as { includePlayedFreeGames: boolean });
    const apps: OwnedApp[] = (res.apps as OwnedApp[]).map((a) => ({
      appid: a.appid,
      name: a.name,
      playtime_forever: a.playtime_forever,
      img_icon_url: a.img_icon_url,
      rtime_last_played: a.rtime_last_played,
    }));
    // GetOwnedGames leaves out free-to-play games with no recorded playtime, even though they're
    // in the Steam library. The account's licenses are the full picture (and what prefill's
    // depot-key check goes by), so add whatever they cover that GetOwnedGames didn't return.
    try {
      const seen = new Set(apps.map((a) => a.appid));
      for (const a of await this.licensedApps()) if (!seen.has(a.appid)) apps.push(a);
    } catch (err) {
      bus.log('warn', `Couldn't read the account's licenses, so free games you haven't played may be missing: ${(err as Error).message}`);
    }
    this.ownedCache = { at: Date.now(), apps };
    return apps;
  }

  /** Games and software from the account's own, unexpired licenses (via PICS). */
  private async licensedApps(): Promise<OwnedApp[]> {
    const self = this.client.steamID!.accountid;
    const licenses = (this.client.licenses ?? []) as { package_id: number; flags: number; owner_id: number }[];
    const packageIds = [
      ...new Set(
        licenses
          // Expired licenses, family-shared ones and sub 0 (Steam's catch-all free package) don't count.
          .filter((l) => !(l.flags & SteamUser.ELicenseFlags.Expired) && l.owner_id === self && l.package_id !== 0)
          .map((l) => l.package_id),
      ),
    ];

    const appIds = new Set<number>();
    for (let i = 0; i < packageIds.length; i += 500) {
      const res = await this.client.getProductInfo([], packageIds.slice(i, i + 500), true);
      for (const pkg of Object.values(res.packages)) {
        const info = pkg.packageinfo as { billingtype?: number; appids?: number[] } | undefined;
        // Free weekends are temporary access, not ownership.
        if (!info || info.billingtype === SteamUser.EBillingType.GuestPass) continue;
        for (const id of info.appids ?? []) appIds.add(id);
      }
    }

    const out: OwnedApp[] = [];
    const ids = [...appIds];
    for (let i = 0; i < ids.length; i += 200) {
      const res = await this.client.getProductInfo(ids.slice(i, i + 200), [], true);
      for (const [id, app] of Object.entries(res.apps)) {
        const common = (app.appinfo as { common?: { type?: string; name?: string; icon?: string } } | undefined)?.common;
        // What the Steam library lists as games and software; skips DLC, tools, demos, soundtracks…
        if (!common?.name || !['game', 'application'].includes(common.type?.toLowerCase() ?? '')) continue;
        const appid = Number(id);
        out.push({
          appid,
          name: common.name,
          img_icon_url: common.icon
            ? `https://steamcdn-a.akamaihd.net/steamcommunity/public/images/apps/${appid}/${common.icon}.jpg`
            : undefined,
        });
      }
    }
    return out;
  }
}

export const steam = new SteamService();

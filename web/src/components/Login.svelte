<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '../lib/api';
  import Logo from './Logo.svelte';
  import { live } from '../lib/live.svelte';

  let mode = $state<'qr' | 'password'>('qr');
  let accountName = $state('');
  let password = $state('');
  let code = $state('');
  let error = $state<string | null>(null);
  let pending = $state(false);

  const flow = $derived(live.steam?.login ?? { kind: 'idle' as const });

  async function run(fn: () => Promise<unknown>) {
    error = null;
    pending = true;
    try {
      await fn();
    } catch (e) {
      error = (e as Error).message;
    } finally {
      pending = false;
    }
  }

  function startQr() {
    return run(() => api.qr());
  }

  // Start a QR session on first show (unless a login is already in progress).
  onMount(() => {
    if (flow.kind === 'idle') void startQr();
  });

  const guardLabel: Record<string, string> = {
    DeviceCode: 'Enter the code from your Steam Mobile app',
    EmailCode: 'Enter the code Steam emailed you',
    DeviceConfirmation: 'Or approve the sign-in in the Steam Mobile app',
    EmailConfirmation: 'Or confirm the sign-in from the email Steam sent you',
  };
  const needsCode = $derived(
    flow.kind === 'guard' && flow.actions.some((a) => a === 'DeviceCode' || a === 'EmailCode'),
  );

  async function switchMode(m: 'qr' | 'password') {
    if (m === mode) return;
    error = null;
    mode = m;
    if (m === 'qr') await startQr(); // starting a new session cancels the old one server-side
    else await api.cancelLogin();
  }
</script>

<div class="mx-auto mt-8 w-full max-w-md">
  <div class="mb-6 flex flex-col items-center text-center">
    <Logo class="size-16 rounded-2xl shadow-lg shadow-sky-900/25" />
    <p class="mt-3 text-sm text-zinc-500">Download games once, install them at LAN speed on every PC.</p>
  </div>
  <div class="card p-6">
    <h2 class="text-lg font-semibold">Sign in to Steam</h2>
    <p class="mt-1 text-sm text-zinc-500">
      Used to read your library and download manifests. The session token is stored encrypted on this server.
    </p>

    <div class="mt-5 grid grid-cols-2 gap-1 rounded-lg bg-zinc-100 p-1 text-sm dark:bg-zinc-800">
      {#each [['qr', 'QR code'], ['password', 'Password']] as [id, label] (id)}
        <button
          class="rounded-md py-1.5 font-medium transition-colors {mode === id
            ? 'bg-white shadow-sm dark:bg-zinc-950'
            : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'}"
          onclick={() => switchMode(id as 'qr' | 'password')}>{label}</button
        >
      {/each}
    </div>

    {#if flow.kind === 'guard'}
      <div class="mt-6 space-y-3">
        {#each flow.actions as a (a)}
          <p class="text-sm text-zinc-600 dark:text-zinc-300">{guardLabel[a] ?? a}</p>
        {/each}
        {#if flow.detail}<p class="text-xs text-zinc-500">Sent to {flow.detail}</p>{/if}
        {#if needsCode}
          <form
            class="flex gap-2"
            onsubmit={(e) => {
              e.preventDefault();
              void run(() => api.guard(code));
            }}
          >
            <input
              class="input font-mono tracking-widest uppercase"
              bind:value={code}
              placeholder="XXXXX"
              maxlength="10"
              autocomplete="one-time-code"
            />
            <button class="btn-primary" disabled={pending || !code}>Verify</button>
          </form>
        {:else}
          <p class="flex items-center gap-2 text-sm text-zinc-500">
            <span class="size-2 animate-pulse rounded-full bg-amber-500"></span> Waiting for approval…
          </p>
        {/if}
        {#if flow.codeWrong}<p class="text-sm text-red-600">That code was wrong — try again.</p>{/if}
      </div>
    {:else if mode === 'qr'}
      <div class="mt-6 flex flex-col items-center gap-3">
        {#if flow.kind === 'qr'}
          <div class="relative rounded-xl bg-white p-3">
            <img src={flow.qr} alt="Steam login QR code" class="size-56 {flow.scanned ? 'opacity-20' : ''}" />
            {#if flow.scanned}
              <div class="absolute inset-0 grid place-items-center text-center text-sm font-medium text-zinc-900">
                Scanned — approve<br />in the Steam app
              </div>
            {/if}
          </div>
          <p class="text-center text-sm text-zinc-500">
            Open the Steam Mobile app → <span class="font-medium">Steam Guard</span> → scan this code.
          </p>
        {:else if flow.kind === 'error'}
          <p class="text-sm text-red-600">{flow.message}</p>
          <button class="btn-primary" onclick={startQr} disabled={pending}>New QR code</button>
        {:else}
          <div class="grid size-56 place-items-center text-sm text-zinc-500">Generating…</div>
        {/if}
      </div>
    {:else}
      <form
        class="mt-6 space-y-3"
        onsubmit={(e) => {
          e.preventDefault();
          void run(() => api.credentials(accountName, password));
        }}
      >
        <label class="block text-sm">
          <span class="mb-1 block text-zinc-600 dark:text-zinc-400">Account name</span>
          <input class="input" bind:value={accountName} autocomplete="username" required />
        </label>
        <label class="block text-sm">
          <span class="mb-1 block text-zinc-600 dark:text-zinc-400">Password</span>
          <input class="input" type="password" bind:value={password} autocomplete="current-password" required />
        </label>
        <button class="btn-primary w-full py-2" disabled={pending || flow.kind === 'credentials_pending'}>
          {pending || flow.kind === 'credentials_pending' ? 'Signing in…' : 'Sign in'}
        </button>
        {#if flow.kind === 'error'}<p class="text-sm text-red-600">{flow.message}</p>{/if}
      </form>
    {/if}

    {#if error}<p class="mt-4 text-sm text-red-600">{error}</p>{/if}
  </div>
</div>

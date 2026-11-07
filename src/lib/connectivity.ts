import { useSyncExternalStore } from 'react';
import config from 'scribblr-config';

// Whether Scribblr can reach the server right now. navigator.onLine alone isn't trustworthy
// (it says "online" on a network without internet), so we also probe Supabase's health endpoint.

let online = typeof navigator === 'undefined' ? true : navigator.onLine;
const listeners = new Set<() => void>();
let probeTimer = 0;

function set(v: boolean) {
  if (v === online) return;
  online = v;
  listeners.forEach((f) => f());
  clearInterval(probeTimer);
  if (!v) probeTimer = window.setInterval(probe, 8000); // keep checking until we're back
}

export async function probe(): Promise<boolean> {
  if (!navigator.onLine) { set(false); return false; }
  try {
    const r = await fetch(`${config.supabaseUrl}/auth/v1/health`, {
      headers: { apikey: config.supabaseAnonKey }, signal: AbortSignal.timeout(4000), cache: 'no-store',
    });
    set(r.status < 500);
  } catch {
    set(false);
  }
  return online;
}

export const isOnline = () => online;

/** True for errors that mean "couldn't reach the server" rather than "the server said no". */
export function isNetworkError(e: unknown): boolean {
  const m = `${(e as { message?: string })?.message ?? e} ${(e as { name?: string })?.name ?? ''}`;
  return /failed to fetch|networkerror|network request failed|load failed|timeout|timed out|aborted|ERR_INTERNET/i.test(m);
}

/** Call when a request failed: a network error flips us to offline (and starts re-checking). */
export function noteFailure(e: unknown) { if (isNetworkError(e)) set(false); }

export function subscribe(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; }
export function useOnline(): boolean { return useSyncExternalStore(subscribe, isOnline, () => true); }

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { probe(); });
  window.addEventListener('offline', () => set(false));
  probe();
}

/**
 * Overall deadline for a server call. Needed because, with an expired sign-in token, supabase-js
 * first tries to renew it before *every* request, and offline that wait can last a long time.
 */
export function withDeadline<T>(p: PromiseLike<T>, ms = 8000): Promise<T> {
  return Promise.race([
    Promise.resolve(p),
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Request timed out (offline?)')), ms)),
  ]);
}

/** Fail fast when we already know the server can't be reached. */
export function assertOnline() {
  if (!online) throw new Error('Failed to fetch: offline');
}

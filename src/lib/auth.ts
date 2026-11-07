import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase, type Profile } from './supabase';
import { isOnline, noteFailure, probe } from './connectivity';

export type AuthState =
  | { status: 'loading' }
  | { status: 'signed-out' }
  | { status: 'signed-in'; session: Session; profile: Profile };

const TIMEOUT = Symbol('timeout');
const withTimeout = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<typeof TIMEOUT>((r) => setTimeout(() => r(TIMEOUT), ms))]);

const profileKey = (id: string) => `scribblr-profile-${id}`;
function cachedProfile(id: string): Profile | null {
  try { return JSON.parse(localStorage.getItem(profileKey(id)) || 'null'); } catch { return null; }
}

/** The session supabase-js saved on this device (used when the server can't be reached). */
function storedSession(): Session | null {
  try {
    const s = JSON.parse(localStorage.getItem('scribblr-auth') || 'null');
    const session = s?.user ? s : s?.currentSession;
    return session?.user ? (session as Session) : null;
  } catch {
    return null;
  }
}

async function loadProfile(session: Session): Promise<Profile> {
  const fallback: Profile = cachedProfile(session.user.id) ?? {
    id: session.user.id,
    email: session.user.email ?? null,
    display_name: session.user.user_metadata?.display_name || session.user.email?.split('@')[0] || 'Me',
    color: '#4262FF',
    is_admin: false,
  };
  if (!isOnline()) return fallback; // known offline: don't wait
  const res = await withTimeout(Promise.all([
    supabase.from('profiles').select('*').eq('id', session.user.id).maybeSingle(),
    // Live check (same one the database uses for limits), so the badge can't drift from reality.
    supabase.rpc('is_admin'),
  ]), 5000);
  if (res === TIMEOUT || res[0].error || res[1].error) {
    if (res !== TIMEOUT) noteFailure(res[0].error ?? res[1].error);
    return fallback; // offline: last known profile
  }
  const profile: Profile = { ...(res[0].data ?? fallback), is_admin: res[1].data === true };
  try { localStorage.setItem(profileKey(profile.id), JSON.stringify(profile)); } catch { /* ignore */ }
  return profile;
}

export function useAuth(): AuthState {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    const apply = async (session: Session | null) => {
      if (!session) return alive && setState({ status: 'signed-out' });
      const profile = await loadProfile(session);
      if (alive) setState({ status: 'signed-in', session, profile });
    };
    (async () => {
      // Offline: go straight to the session saved on this device (the reachability check fails fast).
      if (!(await probe())) return apply(storedSession());
      // getSession may try to refresh an expired token; on a flaky connection that can hang, so don't wait forever.
      const res = await withTimeout(supabase.auth.getSession(), 4000);
      if (res !== TIMEOUT && res.data.session) return apply(res.data.session);
      if (res !== TIMEOUT && !res.error && isOnline()) return apply(null); // genuinely signed out
      apply(storedSession()); // offline / server unreachable: trust the session saved on this device
    })();
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') apply(session);
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, []);
  return state;
}

/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { AdminConsole } from './components/AdminConsole';
import { AuthCallbackView } from './components/AuthCallbackView';
import { LiveViewingSite } from './components/LiveViewingSite';
import { RenterPortal } from './components/RenterPortal';
import { apiRequest } from './lib/api';
import type { AuthSession } from './types';
import { ensureSupabaseBrowserClient, signOutSupabase } from './lib/supabase';

type AppSite = 'live' | 'renter' | 'admin' | 'auth-callback';

function resolveSiteFromLocation(): AppSite {
  if (typeof window === 'undefined') return 'live';
  const path = window.location.pathname.toLowerCase();
  if (path === '/auth/callback' || path.startsWith('/auth/callback/')) {
    return 'auth-callback';
  }
  if (
    path === '/admin' ||
    path.startsWith('/admin/') ||
    path === '/arcisrentalservices/admin' ||
    path.startsWith('/arcisrentalservices/admin/')
  ) {
    return 'admin';
  }
  if (
    path.startsWith('/portal') ||
    path.startsWith('/renter') ||
    path.startsWith('/login') ||
    path.startsWith('/register') ||
    path.startsWith('/forgot-password') ||
    path.startsWith('/reset-password')
  ) {
    return 'renter';
  }
  return 'live';
}

function readResetTokenFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const token = params.get('resetToken')?.trim();
  return token || null;
}

export default function App() {
  const [site, setSite] = useState<AppSite>(resolveSiteFromLocation);
  const [renterSession, setRenterSession] = useState<AuthSession | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(
    () => resolveSiteFromLocation() !== 'auth-callback' && resolveSiteFromLocation() !== 'admin'
  );
  const [resetToken, setResetToken] = useState<string | null>(readResetTokenFromLocation);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.sessionStorage.removeItem('arcis_renter_token');
    const initialSite = resolveSiteFromLocation();
    if (initialSite === 'auth-callback' || initialSite === 'admin') {
      setAuthChecking(false);
      return;
    }

    let cancelled = false;
    let unsubscribeAuthListener: (() => void) | null = null;

    async function restoreSession() {
      let restored = false;
      try {
        const res = await apiRequest<AuthSession>('/api/auth/me?scope=tenant');
        if (!cancelled && res.user?.role === 'user') {
          setRenterSession(res);
          restored = true;
        }
      } catch {
        // Cookie missing or expired; check Supabase persistent browser session below
      }

      const sb = await ensureSupabaseBrowserClient();
      if (!cancelled && sb) {
        if (!restored) {
          try {
            const { data } = await sb.auth.getSession();
            if (!cancelled && data.session?.access_token) {
              const exchanged = await apiRequest<AuthSession>('/api/auth/tenant/supabase-exchange', {
                method: 'POST',
                body: { accessToken: data.session.access_token },
              });
              if (!cancelled && exchanged.user?.role === 'user') {
                setRenterSession(exchanged);
                restored = true;
              }
            }
          } catch {
            // Clear stale/expired or disallowed Supabase session cleanly
            await sb.auth.signOut().catch(() => {});
          }
        }

        const { data: subData } = sb.auth.onAuthStateChange((event) => {
          if (cancelled) return;
          if (event === 'SIGNED_OUT') {
            setRenterSession(null);
          }
        });
        unsubscribeAuthListener = () => subData.subscription.unsubscribe();
      }

      if (!cancelled) {
        setAuthChecking(false);
      }
    }

    void restoreSession();

    return () => {
      cancelled = true;
      unsubscribeAuthListener?.();
    };
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setSite(resolveSiteFromLocation());
      setResetToken(readResetTokenFromLocation());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((to: string) => {
    if (typeof window === 'undefined') return;
    const [pathWithQuery, hash] = to.split('#');
    window.history.pushState({}, '', to);
    setSite(resolveSiteFromLocation());
    setResetToken(readResetTokenFromLocation());
    if (hash) {
      setTimeout(() => {
        document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    } else if (pathWithQuery !== undefined) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  const handleCallbackAuthenticated = useCallback((session: AuthSession, redirectTo: string) => {
    setRenterSession(session);
    setAuthChecking(false);
    if (typeof window !== 'undefined') {
      const target = redirectTo.startsWith('/') ? redirectTo : '/portal';
      window.history.replaceState({}, '', target);
      setSite(resolveSiteFromLocation());
      setResetToken(readResetTokenFromLocation());
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  const clearResetToken = useCallback(() => {
    setResetToken(null);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('resetToken');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);

  const handleSignOutRenter = useCallback(async () => {
    const token = renterSession?.token;
    setRenterSession(null);
    await signOutSupabase();
    try {
      await apiRequest('/api/auth/logout', {
        method: 'POST',
        token,
        body: { scope: 'tenant' },
      });
    } catch {
      // ignore network errors on logout
    }
  }, [renterSession]);

  if (site === 'auth-callback') {
    return (
      <AuthCallbackView
        onAuthenticated={handleCallbackAuthenticated}
        onNavigate={navigate}
      />
    );
  }

  if (site === 'admin') {
    return <AdminConsole onNavigate={navigate} />;
  }

  if (site === 'renter') {
    if (authChecking && !renterSession) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#FBF8F3] px-4 text-[#3B2A22]">
          <div className="flex items-center gap-3 rounded-[16px] border border-[#EBE1D4] bg-white px-6 py-4 text-[14px] font-medium text-[#3B2A22]">
            <Loader2 className="h-4 w-4 animate-spin text-[#8A6249]" />
            Checking your session...
          </div>
        </div>
      );
    }

    return (
      <RenterPortal
        session={renterSession}
        initialResetToken={resetToken}
        onClearResetToken={clearResetToken}
        onSessionChange={setRenterSession}
        onNavigate={navigate}
        onSignOut={handleSignOutRenter}
      />
    );
  }

  return (
    <LiveViewingSite
      renterSession={renterSession}
      initialResetToken={resetToken}
      onClearResetToken={clearResetToken}
      onRenterSessionChange={setRenterSession}
      onNavigate={navigate}
      onSignOutRenter={handleSignOutRenter}
    />
  );
}

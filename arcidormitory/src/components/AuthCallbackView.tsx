import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, Loader2 } from 'lucide-react';
import type { AuthSession } from '../types';
import { apiRequest } from '../lib/api';
import {
  clearPendingGoogleOAuthContext,
  ensureSupabaseBrowserClient,
  formatSupabaseAuthError,
  readPendingGoogleOAuthContext,
} from '../lib/supabase';
import { BrandMark } from './BrandMark';

interface AuthCallbackViewProps {
  onAuthenticated: (session: AuthSession, redirectTo: string) => void;
  onNavigate: (to: string) => void;
}

export function AuthCallbackView({ onAuthenticated, onNavigate }: AuthCallbackViewProps) {
  const handledRef = useRef(false);
  const mountedRef = useRef(true);
  const [statusMessage, setStatusMessage] = useState('Completing your Google sign-in...');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (handledRef.current) return;
    handledRef.current = true;

    async function runCallback() {
      const url = new URL(window.location.href);
      const searchParams = url.searchParams;
      const hashRaw = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
      const hashParams = new URLSearchParams(hashRaw);

      const oauthError =
        searchParams.get('error_description') ||
        searchParams.get('error') ||
        searchParams.get('error_code') ||
        hashParams.get('error_description') ||
        hashParams.get('error');

      if (oauthError) {
        clearPendingGoogleOAuthContext();
        window.history.replaceState({}, '', '/auth/callback');
        if (mountedRef.current) {
          setErrorMessage(formatSupabaseAuthError(oauthError));
        }
        return;
      }

      const supabase = await ensureSupabaseBrowserClient();
      if (!supabase) {
        clearPendingGoogleOAuthContext();
        window.history.replaceState({}, '', '/auth/callback');
        if (mountedRef.current) {
          setErrorMessage(
            'Supabase authentication is not configured yet. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY, or log in with email.'
          );
        }
        return;
      }

      const pending = readPendingGoogleOAuthContext();
      const code = searchParams.get('code')?.trim();
      const hashAccessToken = hashParams.get('access_token')?.trim();
      const hashRefreshToken = hashParams.get('refresh_token')?.trim();

      let accessToken: string | null = null;

      try {
        if (code) {
          if (mountedRef.current) setStatusMessage('Exchanging Google authorization code...');
          const { data, error } = await supabase.auth.exchangeCodeForSession(code);
          window.history.replaceState({}, '', '/auth/callback');
          if (error || !data.session?.access_token) {
            throw new Error(
              formatSupabaseAuthError(
                error || 'Failed to complete Google sign-in. Please try again.'
              )
            );
          }
          accessToken = data.session.access_token;
        } else if (hashAccessToken) {
          window.history.replaceState({}, '', '/auth/callback');
          if (hashRefreshToken) {
            const { data, error } = await supabase.auth.setSession({
              access_token: hashAccessToken,
              refresh_token: hashRefreshToken,
            });
            if (error || !data.session?.access_token) {
              throw new Error(formatSupabaseAuthError(error || 'Could not establish session.'));
            }
            accessToken = data.session.access_token;
          } else {
            accessToken = hashAccessToken;
          }
        } else {
          const { data: existingData, error: sessionError } = await supabase.auth.getSession();
          if (sessionError) {
            throw new Error(formatSupabaseAuthError(sessionError));
          }
          if (existingData.session?.access_token) {
            accessToken = existingData.session.access_token;
          } else {
            throw new Error(
              'Missing authorization code from Google sign-in. Please try signing in again.'
            );
          }
        }

        if (mountedRef.current) setStatusMessage('Loading your resident profile...');
        const session = await apiRequest<AuthSession>('/api/auth/tenant/supabase-exchange', {
          method: 'POST',
          body: {
            accessToken,
            mode: pending?.mode,
            acceptedAgreement: pending?.acceptedAgreement,
            registrationType: pending?.registrationType,
            preRegCode: pending?.preRegCode,
          },
        });

        clearPendingGoogleOAuthContext();
        const target =
          pending?.returnTo && pending.returnTo.startsWith('/') ? pending.returnTo : '/portal';
        if (mountedRef.current) {
          onAuthenticated(session, target);
        }
      } catch (err) {
        clearPendingGoogleOAuthContext();
        window.history.replaceState({}, '', '/auth/callback');
        try {
          await supabase.auth.signOut();
        } catch {
          // ignore cleanup failure
        }
        if (mountedRef.current) {
          setErrorMessage(formatSupabaseAuthError(err));
        }
      }
    }

    void runCallback();
  }, [onAuthenticated]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#FBF8F3] px-4 py-10 text-[#3B2A22]">
      <div className="mb-6">
        <BrandMark variant="horizontal" />
      </div>

      <div className="w-full max-w-[440px] rounded-[16px] border border-[#EBE1D4] bg-white p-7 text-center">
        {errorMessage ? (
          <div className="space-y-4">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[#F3D6CC] text-[#3B2A22]">
              <AlertCircle className="h-5 w-5" />
            </div>
            <h1 className="font-display text-[22px] font-semibold text-[#3B2A22]">
              Google sign-in could not finish
            </h1>
            <p className="rounded-[10px] border border-[#E6BFB1] bg-[#F3D6CC]/60 px-4 py-3 text-[14px] leading-relaxed text-[#3B2A22]">
              {errorMessage}
            </p>
            <div className="flex flex-col gap-2.5 pt-2 sm:flex-row">
              <button
                type="button"
                onClick={() => onNavigate('/login')}
                className="flex min-h-[42px] flex-1 items-center justify-center rounded-[10px] bg-[#3B2A22] px-4 py-2 text-[14px] font-semibold text-white hover:bg-[#2D201A]"
              >
                Back to log in
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/')}
                className="flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-[10px] border border-[#EBE1D4] bg-white px-4 py-2 text-[14px] font-medium text-[#3B2A22] hover:bg-[#F3EADF]"
              >
                <ArrowLeft className="h-4 w-4" />
                Back to site
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 py-2">
            <Loader2 className="mx-auto h-7 w-7 animate-spin text-[#8A6249]" />
            <h1 className="font-display text-[22px] font-semibold text-[#3B2A22]">
              Signing you in
            </h1>
            <p className="text-[14px] text-[#8A6249]">{statusMessage}</p>
          </div>
        )}
      </div>
    </div>
  );
}

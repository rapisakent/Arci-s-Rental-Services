import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const env = ((import.meta as { env?: Record<string, string | undefined> }).env ?? {});

const buildTimeSupabaseUrl = (
  env.NEXT_PUBLIC_SUPABASE_URL ||
  env.VITE_SUPABASE_URL ||
  ''
).trim();

const buildTimeSupabaseAnonKey = (
  env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  env.VITE_SUPABASE_ANON_KEY ||
  ''
).trim();

let runtimeSupabaseUrl = buildTimeSupabaseUrl;
let runtimeSupabaseAnonKey = buildTimeSupabaseAnonKey;
let cachedClient: SupabaseClient | null = null;
let runtimeInitPromise: Promise<SupabaseClient | null> | null = null;

export interface PendingGoogleOAuthContext {
  mode: 'login' | 'register';
  acceptedAgreement?: boolean;
  registrationType?: 'new' | 'pre_registered';
  preRegCode?: string;
  returnTo: string;
  createdAt: number;
}

const PENDING_OAUTH_STORAGE_KEY = 'arcis_supabase_oauth_pending';
const PENDING_OAUTH_TTL_MS = 15 * 60 * 1000;

function createSingletonClient(url: string, anonKey: string): SupabaseClient {
  if (!cachedClient) {
    cachedClient = createClient(url, anonKey, {
      auth: {
        flowType: 'pkce',
        detectSessionInUrl: false,
        persistSession: true,
        autoRefreshToken: true,
      },
    });
  }
  return cachedClient;
}

export function isSupabaseOAuthConfigured(): boolean {
  return Boolean(runtimeSupabaseUrl && runtimeSupabaseAnonKey);
}

export function getSupabaseBrowserClient(): SupabaseClient | null {
  if (!runtimeSupabaseUrl || !runtimeSupabaseAnonKey) return null;
  return createSingletonClient(runtimeSupabaseUrl, runtimeSupabaseAnonKey);
}

export async function ensureSupabaseBrowserClient(): Promise<SupabaseClient | null> {
  const existing = getSupabaseBrowserClient();
  if (existing) return existing;
  if (typeof window === 'undefined') return null;

  if (!runtimeInitPromise) {
    runtimeInitPromise = (async () => {
      try {
        const res = await fetch('/api/auth/providers', { credentials: 'include' });
        if (!res.ok) return null;
        const data = (await res.json().catch(() => ({}))) as {
          supabaseUrl?: string | null;
          supabaseAnonKey?: string | null;
        };
        const url = typeof data.supabaseUrl === 'string' ? data.supabaseUrl.trim() : '';
        const anonKey =
          typeof data.supabaseAnonKey === 'string' ? data.supabaseAnonKey.trim() : '';
        if (url && anonKey) {
          runtimeSupabaseUrl = url;
          runtimeSupabaseAnonKey = anonKey;
          return createSingletonClient(url, anonKey);
        }
      } catch {
        // Ignore network errors here; caller handles null client cleanly
      }
      return null;
    })();
  }

  return runtimeInitPromise;
}

export function savePendingGoogleOAuthContext(
  context: Omit<PendingGoogleOAuthContext, 'createdAt'>
): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: PendingGoogleOAuthContext = {
      ...context,
      createdAt: Date.now(),
    };
    window.sessionStorage.setItem(PENDING_OAUTH_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function readPendingGoogleOAuthContext(): PendingGoogleOAuthContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_OAUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingGoogleOAuthContext>;
    if (
      typeof parsed.createdAt !== 'number' ||
      Date.now() - parsed.createdAt > PENDING_OAUTH_TTL_MS
    ) {
      window.sessionStorage.removeItem(PENDING_OAUTH_STORAGE_KEY);
      return null;
    }
    return {
      mode: parsed.mode === 'register' ? 'register' : 'login',
      acceptedAgreement: parsed.acceptedAgreement === true,
      registrationType:
        parsed.registrationType === 'pre_registered' ? 'pre_registered' : 'new',
      preRegCode: typeof parsed.preRegCode === 'string' ? parsed.preRegCode : undefined,
      returnTo:
        typeof parsed.returnTo === 'string' && parsed.returnTo.startsWith('/')
          ? parsed.returnTo
          : '/portal',
      createdAt: parsed.createdAt,
    };
  } catch {
    return null;
  }
}

export function clearPendingGoogleOAuthContext(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_OAUTH_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function formatSupabaseAuthError(
  rawError: unknown,
  fallback = 'Could not complete Google sign-in. Please try again.'
): string {
  const rawMessage =
    typeof rawError === 'string'
      ? rawError
      : rawError instanceof Error
      ? rawError.message
      : '';
  const msg = rawMessage.trim();
  const lower = msg.toLowerCase();

  if (!msg) return fallback;

  if (
    lower.includes('access_denied') ||
    lower.includes('user denied') ||
    lower.includes('cancelled') ||
    lower.includes('canceled')
  ) {
    return 'Google sign-in was cancelled. You can try again or log in with email.';
  }
  if (
    lower.includes('provider is not enabled') ||
    lower.includes('unsupported provider')
  ) {
    return 'Google sign-in is not enabled in Supabase Authentication yet. Enable Google under Authentication -> Providers in Supabase, or log in with email.';
  }
  if (
    lower.includes('invalid_client') ||
    lower.includes('oauth') && lower.includes('credentials')
  ) {
    return 'Google OAuth credentials in Supabase appear invalid. Check the Client ID and Client Secret in your Supabase Google provider settings.';
  }
  if (
    lower.includes('code verifier') ||
    lower.includes('both auth code and code verifier') ||
    lower.includes('invalid grant') ||
    lower.includes('flow state')
  ) {
    return 'Your Google sign-in session expired or was already used. Please click Continue with Google again.';
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('timed out')
  ) {
    return 'Could not connect to the authentication server. Check your internet connection and try again.';
  }
  if (lower.includes('popup')) {
    return 'Browser blocked opening Google sign-in. Please allow redirects/popups and try again.';
  }
  return msg;
}

export async function startSupabaseGoogleOAuth(
  context: Omit<PendingGoogleOAuthContext, 'createdAt'>
): Promise<void> {
  const supabase = await ensureSupabaseBrowserClient();
  if (!supabase) {
    throw new Error(
      'Google sign-in via Supabase is not configured yet. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY, or log in with email.'
    );
  }

  savePendingGoogleOAuthContext(context);

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: `${window.location.origin}/auth/callback`,
      queryParams: {
        access_type: 'offline',
        prompt: 'consent',
      },
    },
  });

  if (error) {
    clearPendingGoogleOAuthContext();
    throw new Error(formatSupabaseAuthError(error));
  }

  if (!data?.url) {
    clearPendingGoogleOAuthContext();
    throw new Error('Could not start Google sign-in redirect. Please try again.');
  }
}

export async function signOutSupabase(): Promise<void> {
  clearPendingGoogleOAuthContext();
  const supabase = getSupabaseBrowserClient();
  if (!supabase) return;
  try {
    await supabase.auth.signOut();
  } catch {
    // Ignore client-side Supabase sign-out errors
  }
}

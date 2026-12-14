import crypto from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_SESSIONS = 2000;

interface PendingStateEntry {
  nonceHash: string;
  expiresAt: number;
}

interface OAuthHandoffEntry {
  profileId: string;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __arcisOAuthPendingStates?: Map<string, PendingStateEntry>;
  __arcisOAuthHandoffs?: Map<string, OAuthHandoffEntry>;
};

const pendingStates = (globalStore.__arcisOAuthPendingStates ??= new Map());
const handoffs = (globalStore.__arcisOAuthHandoffs ??= new Map());

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'oauth_session';

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  if (originHeader === getExpectedOrigin()) return true;
  // Allow exact localhost origin during local standalone dev when APP_URL isn't set
  if (!process.env['APP_URL'] && /^https?:\/\/(localhost|127\.0\.0\.1):3000$/.test(originHeader)) {
    return true;
  }
  return false;
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createOAuthState(): { state: string; nonce: string } {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldestKey = pendingStates.keys().next().value;
    if (!oldestKey) break;
    pendingStates.delete(oldestKey);
  }
  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): boolean {
  if (!incomingState || !cookieNonce) return false;
  const entry = pendingStates.get(incomingState);
  if (!entry) return false;
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return false;

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  return (
    expectedBuf.length === actualBuf.length &&
    crypto.timingSafeEqual(expectedBuf, actualBuf)
  );
}

export function saveOAuthHandoff(sessionId: string, profileId: string): void {
  const now = Date.now();
  for (const [key, entry] of handoffs.entries()) {
    if (entry.expiresAt <= now) handoffs.delete(key);
  }
  while (handoffs.size >= MAX_SESSIONS) {
    const oldestKey = handoffs.keys().next().value;
    if (!oldestKey) break;
    handoffs.delete(oldestKey);
  }
  handoffs.set(sessionId, { profileId, expiresAt: now + SESSION_TTL_MS });
}

export function consumeOAuthHandoff(sessionId: string | undefined): string | null {
  if (!sessionId) return null;
  const entry = handoffs.get(sessionId);
  if (!entry) return null;
  handoffs.delete(sessionId);
  if (entry.expiresAt <= Date.now()) return null;
  return entry.profileId;
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Google authentication failed.' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Google sign-in successful. Returning to Arci\'s Dormitory...'
    : 'Google sign-in could not be completed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Google Sign-In</title></head>
  <body style="font-family:system-ui,-apple-system,sans-serif;padding:32px;color:#0f172a;text-align:center;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}

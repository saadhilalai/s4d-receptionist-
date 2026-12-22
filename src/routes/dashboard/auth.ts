/**
 * Dashboard login. One password per person:
 * - DASHBOARD_PASSWORD (S4D staff) sees every client.
 * - DASHBOARD_PASSWORD_<CLIENT_ID> (optional, for the business owner) sees only that client.
 * The session is a signed cookie; nothing is stored server-side.
 */
import { hmacSha256Hex, timingSafeEqual } from '../../lib/crypto';
import { MIN_PASSWORD_LENGTH, type Settings } from '../../settings';

export const COOKIE = 'nmaj_session';
const SESSION_DAYS = 7;

export type Scope = { kind: 'admin' } | { kind: 'client'; clientId: string };

// Session payloads are plain ASCII JSON (client ids are lowercase letters, digits and dashes).
function b64url(s: string): string {
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): string {
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  return atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
}

/** Only on this computer (npm run local). The word below is public, so a deployed app must never accept it. */
function isLocalAddress(publicBaseUrl: string): boolean {
  return /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(publicBaseUrl);
}

export function sessionSecret(s: Settings): string | null {
  if (s.dashboard.sessionSecret.length >= 32) return s.dashboard.sessionSecret;
  return s.testMode && isLocalAddress(s.publicBaseUrl) ? 'test-mode-session-secret-not-for-production' : null;
}

/**
 * Which scope (if any) a password unlocks. A password that fits more than one login unlocks
 * nothing: guessing which client it belongs to could show one business another one's calls.
 */
export function scopeForPassword(s: Settings, password: string): Scope | null {
  if (!password || (!s.testMode && password.length < MIN_PASSWORD_LENGTH)) return null;
  const found: Scope[] = [];
  // Check every password (no early exit) so timing doesn't reveal which one matched.
  if (s.dashboard.password && timingSafeEqual(password, s.dashboard.password)) found.push({ kind: 'admin' });
  for (const [clientId, pw] of Object.entries(s.dashboard.clientPasswords)) {
    if (timingSafeEqual(password, pw)) found.push({ kind: 'client', clientId });
  }
  return found.length === 1 ? found[0]! : null;
}

export async function createSessionCookie(s: Settings, scope: Scope, now: Date): Promise<string> {
  const secret = sessionSecret(s);
  if (!secret) throw new Error('DASHBOARD_SESSION_SECRET is not set');
  const payload = b64url(JSON.stringify({ s: scope.kind === 'admin' ? 'admin' : `client:${scope.clientId}`, e: now.getTime() + SESSION_DAYS * 86_400_000 }));
  const sig = await hmacSha256Hex(secret, payload);
  const secure = s.publicBaseUrl.startsWith('https://') ? '; Secure' : '';
  return `${COOKIE}=${payload}.${sig}; Path=/dashboard; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86_400}${secure}`;
}

export function clearSessionCookie(): string {
  return `${COOKIE}=; Path=/dashboard; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export async function readSession(s: Settings, req: Request, now: Date): Promise<Scope | null> {
  const secret = sessionSecret(s);
  if (!secret) return null;
  const cookie = req.headers.get('cookie') ?? '';
  const raw = cookie
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  if (!raw) return null;
  const [payload, sig] = raw.split('.');
  if (!payload || !sig) return null;
  if (!timingSafeEqual(await hmacSha256Hex(secret, payload), sig)) return null;
  try {
    const data = JSON.parse(fromB64url(payload)) as { s?: string; e?: number };
    if (!data.e || data.e < now.getTime()) return null;
    if (data.s === 'admin') return { kind: 'admin' };
    if (data.s?.startsWith('client:')) {
      const clientId = data.s.slice('client:'.length);
      // A client session stops working as soon as that client's password is removed.
      return s.dashboard.clientPasswords[clientId] ? { kind: 'client', clientId } : null;
    }
  } catch {
    return null;
  }
  return null;
}

/** Blocks cross-site form posts (belt and braces on top of SameSite cookies). */
export function sameOrigin(req: Request, publicBaseUrl: string): boolean {
  const origin = req.headers.get('origin');
  if (!origin || origin === 'null') return origin !== 'null'; // most browsers omit Origin on same-origin posts
  return origin === new URL(req.url).origin || origin === new URL(publicBaseUrl).origin;
}

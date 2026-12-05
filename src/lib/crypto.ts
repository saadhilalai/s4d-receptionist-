/** Small Web Crypto helpers that work the same on Cloudflare Workers and Node 22. */

const enc = new TextEncoder();

function toBase64(bytes: ArrayBuffer): string {
  let s = '';
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i++) s += String.fromCharCode(view[i]!);
  return btoa(s);
}

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmac(algo: 'SHA-1' | 'SHA-256', key: string, message: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: algo }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(message));
}

export async function hmacSha1Base64(key: string, message: string): Promise<string> {
  return toBase64(await hmac('SHA-1', key, message));
}

export async function hmacSha256Hex(key: string, message: string): Promise<string> {
  return toHex(await hmac('SHA-256', key, message));
}

export async function sha256Hex(message: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(message)));
}

/** Compares two strings without leaking where they differ through timing. */
export function timingSafeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

// No 0/O/1/I so codes are easy to read and text back.
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Short code like "K7Q2" that the owner can text back ("BOOKED K7Q2"). */
export function randomRef(length = 4): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map((b) => REF_ALPHABET[b % REF_ALPHABET.length]).join('');
}

export function newId(): string {
  return crypto.randomUUID();
}

/**
 * Phone number helpers. Everything is stored in E.164 format (+17135550100).
 * We only ever TEXT US/Canada (+1) numbers: use toE164 for that. Callers from other countries are
 * kept as they are (+528112345678) so the owner can call them back: use toCallerNumber for that.
 */

/** Caller IDs that Twilio/carriers send when the number is hidden. */
const HIDDEN_CALLER_IDS = new Set([
  '',
  'anonymous',
  'restricted',
  'unknown',
  'private',
  'unavailable',
  '+266696687', // "ANONYMOUS" spelled on a keypad
  '+7378742833', // "RESTRICTED"
  '+86282452253', // "UNAVAILABLE"
  '+8656696', // "UNKNOWN"
]);

/** Returns +1XXXXXXXXXX, or null if the input is not a valid US/Canada number. */
export function toE164(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (HIDDEN_CALLER_IDS.has(trimmed.toLowerCase())) return null;
  const digits = trimmed.replace(/\D/g, '');
  let national: string;
  if (digits.length === 10) national = digits;
  else if (digits.length === 11 && digits.startsWith('1')) national = digits.slice(1);
  else return null;
  // North American numbering plan: area code and exchange cannot start with 0 or 1.
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(national)) return null;
  return `+1${national}`;
}

/** Any real phone number, from any country, or null when it is hidden or not a number we can call. */
export function toCallerNumber(input: string | null | undefined): string | null {
  const us = toE164(input);
  if (us || !input) return us;
  const trimmed = input.trim();
  if (HIDDEN_CALLER_IDS.has(trimmed.toLowerCase()) || !trimmed.startsWith('+')) return null;
  const digits = trimmed.replace(/\D/g, '');
  // "+1..." that toE164 refused is a broken US number, not a foreign one.
  return /^[2-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

export function isHiddenCallerId(input: string | null | undefined): boolean {
  return toE164(input) === null;
}

/** (713) 555-0100, or +528112345678 for a number outside the US and Canada. */
export function formatPhone(e164: string | null | undefined): string {
  const n = toE164(e164);
  if (!n) return toCallerNumber(e164) ?? 'Unknown number';
  const d = n.slice(2);
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

/** For logs: +1713***0100. Never log full caller numbers. */
export function maskPhone(input: string | null | undefined): string {
  const n = toCallerNumber(input);
  if (!n) return '[hidden]';
  return `${n.slice(0, 5)}***${n.slice(-4)}`;
}

export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = toE164(a);
  return x !== null && x === toE164(b);
}

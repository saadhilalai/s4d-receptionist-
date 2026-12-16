/**
 * Private links for the add-ons. Nothing is stored: each link carries a code that only we can
 * make (from ADDONS_SECRET), so a stranger can't guess another client's lead form address,
 * lead email address or "job done" form.
 */
import { hmacSha256Hex, timingSafeEqual } from './crypto';

export type LinkPurpose = 'lead-webhook' | 'lead-inbox' | 'lead-reply' | 'lead-email-stop' | 'job-done-form';

export async function linkCode(secret: string, purpose: LinkPurpose, subject: string, length = 24): Promise<string> {
  if (!secret) throw new Error('ADDONS_SECRET is not set');
  return (await hmacSha256Hex(secret, `nmaj-link:${purpose}:${subject}`)).slice(0, length);
}

export async function isValidLinkCode(secret: string, purpose: LinkPurpose, subject: string, given: string, length = 24): Promise<boolean> {
  if (!secret || !given) return false;
  return timingSafeEqual(await linkCode(secret, purpose, subject, length), given.toLowerCase());
}

const TOKEN_ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Random code for a review short link: /r/<token>. */
export function randomToken(length = 8): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map((b) => TOKEN_ALPHABET[b % TOKEN_ALPHABET.length]).join('');
}

/** Where a client's website form posts new leads. */
export async function leadWebhookUrl(baseUrl: string, secret: string, clientId: string): Promise<string> {
  return `${baseUrl}/leads/${clientId}/${await linkCode(secret, 'lead-webhook', clientId)}`;
}

/** The owner's "job done" form (opens on their phone, no login). */
export async function jobDoneFormUrl(baseUrl: string, secret: string, clientId: string): Promise<string> {
  return `${baseUrl}/done/${clientId}/${await linkCode(secret, 'job-done-form', clientId)}`;
}

/** The address the owner forwards lead emails to. Null when the lead email domain isn't set up. */
export async function leadInboxAddress(domain: string, secret: string, clientId: string): Promise<string | null> {
  if (!domain) return null;
  return `${clientId}.${await linkCode(secret, 'lead-inbox', clientId, 12)}@${domain}`;
}

/** Reply-To for emails to a lead, so we see their reply and stop the follow-ups. */
export async function leadReplyAddress(domain: string, secret: string, clientId: string, leadRef: string): Promise<string | null> {
  if (!domain) return null;
  const ref = leadRef.toLowerCase();
  return `reply.${clientId}.${ref}.${await linkCode(secret, 'lead-reply', `${clientId}:${ref}`, 12)}@${domain}`;
}

/** The "stop these emails" link at the bottom of every email to a lead. */
export async function leadEmailStopUrl(baseUrl: string, secret: string, leadId: string): Promise<string> {
  return `${baseUrl}/l/stop/${leadId}.${await linkCode(secret, 'lead-email-stop', leadId)}`;
}

/**
 * Twilio signs every webhook so nobody else can fake a call or text to us.
 * Signature = Base64(HMAC-SHA1(auth token, full URL + each POST param name and value, sorted by name)).
 * https://www.twilio.com/docs/usage/security#validating-requests
 */
import { hmacSha1Base64, timingSafeEqual } from './crypto';

export function twilioSignature(authToken: string, url: string, params: Record<string, string>): Promise<string> {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url);
  return hmacSha1Base64(authToken, data);
}

export async function isValidTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>,
  signature: string | null,
): Promise<boolean> {
  if (!authToken || !signature) return false;
  return timingSafeEqual(await twilioSignature(authToken, url, params), signature);
}

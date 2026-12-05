/**
 * Every text we send goes through `compliantSms`, which guarantees:
 * - the business name is in the text, and
 * - it ends with "Reply STOP to opt out."
 * There is no other way to send a text in this codebase (see services/messenger.ts).
 */
import type { ClientConfig } from '../config/types';
import { formatPhone } from '../lib/phone';
import { SAFETY_INSTRUCTIONS } from './urgency';

export const STOP_FOOTER = 'Reply STOP to opt out.';

/** Swap characters that would force expensive "Unicode" texts (curly quotes, long dashes, emoji). */
export function toPlainText(s: string): string {
  return s
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/ /g, ' ')
    .replace(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

export function compliantSms(body: string, businessName: string): string {
  let text = toPlainText(body);
  if (!text.toLowerCase().includes(businessName.toLowerCase())) text = `${businessName}: ${text}`;
  if (!/reply stop to opt out/i.test(text)) text = `${text}${text.includes('\n') ? '\n' : ' '}${STOP_FOOTER}`;
  return text;
}

// GSM-7 basic character set (what a normal text uses). Anything else forces UCS-2 (70 chars/segment).
const GSM7 =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXT = '^{}\\[~]|€';

/** How many billable text segments a message uses. */
export function smsSegments(text: string): number {
  let gsm = true;
  let units = 0;
  for (const ch of text) {
    if (GSM7.includes(ch)) units += 1;
    else if (GSM7_EXT.includes(ch)) units += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) return units <= 160 ? 1 : Math.ceil(units / 153);
  const len = [...text].length;
  return len <= 70 ? 1 : Math.ceil(len / 67);
}

/** The missed-call text-back for a client. */
export function textBackMessage(client: ClientConfig): string {
  return compliantSms(client.textBack.message.replace(/\{business\}/g, client.businessName), client.businessName);
}

export function safetyText(client: ClientConfig): string {
  return compliantSms(`${client.businessName} here. ${SAFETY_INSTRUCTIONS}`, client.businessName);
}

export function helpText(client: ClientConfig): string {
  return compliantSms(
    `${client.businessName}: for help, call ${formatPhone(client.phone.businessNumber)}. Msg & data rates may apply.`,
    client.businessName,
  );
}

export function optOutConfirmText(client: ClientConfig): string {
  // Confirmation is the one text that must NOT ask them to reply STOP again.
  return toPlainText(
    `${client.businessName}: You're unsubscribed and won't get more texts from us. Reply START to undo.`,
  );
}

export function optInConfirmText(client: ClientConfig): string {
  return compliantSms(`${client.businessName}: You're subscribed again. How can we help?`, client.businessName);
}

// ---------------------------------------------------------------------------
// Keywords people text back
// ---------------------------------------------------------------------------

export type Keyword = 'stop' | 'start' | 'help' | null;

const STOP_WORDS = new Set(['stop', 'stopall', 'stop all', 'unsubscribe', 'cancel', 'end', 'quit', 'revoke', 'optout', 'opt out', 'parar', 'alto']);
const START_WORDS = new Set(['start', 'unstop', 'yes', 'subscribe']);
const HELP_WORDS = new Set(['help', 'info', 'ayuda']);

/** Free-form ways people ask to stop. FCC rules say any reasonable request must be honored. */
const STOP_PHRASES =
  /\b(stop (texting|messaging|sending)|don'?t (text|message) me|do not (text|message) me|no more (texts|messages)|remove me|take me off|unsubscribe me|opt me out|leave me alone|wrong number,? stop)\b/i;

export function classifyKeyword(body: string): Keyword {
  const cleaned = body.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (STOP_WORDS.has(cleaned)) return 'stop';
  if (START_WORDS.has(cleaned)) return 'start';
  if (HELP_WORDS.has(cleaned)) return 'help';
  if (STOP_PHRASES.test(body)) return 'stop';
  return null;
}

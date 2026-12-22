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

/**
 * Free-form ways people ask to stop, in English and Spanish. FCC rules say any reasonable request
 * must be honored. Checked against tidied text: lower case, no accents, no punctuation, "don't" -> "dont".
 * Careful: "can you stop by tomorrow" and "the leak won't stop" are customers, not opt-outs.
 */
const STOP_PHRASES: RegExp[] = [
  // "please stop", "stop it now", "stop stop", "just quit thanks"
  /^((please|pls|plz|just|ok|okay|hey|no|yo) )*(stop|quit|unsubscribe|end)( (it|this|that|now|already|please|pls|plz|stop|all|everything|thanks|thank you))*$/,
  // "stop texting me", "quit calling and texting me", "stop with the messages"
  /\b(stop|quit) (texting|messaging|sending|contacting|bothering|spamming|harassing|txting|calling|(with )?(the|these|your|all) (texts?|messages?|msgs?|txts?|spam))\b/,
  // "don't text me", "do not contact me again", "never message this number"
  /\b(dont|do not|never) (ever )?(text|message|txt|msg|contact|bother) (me|us|this number|this phone|my (phone|cell|number)|any ?more|again)\b/,
  /\b(dont|do not|never) (ever )?send (me |us )?(any ?more|(any |more |these |any more )?(texts?|messages?|msgs?|txts?|spam))\b/,
  // "remove my number", "take me off your list", "lose my number", "delete me"
  /\b(remove|delete|erase|lose|forget) (me|my (number|phone|cell|info|contact|name))\b/,
  /\btake (me|my (number|phone|cell|name|info)|this number) (off|out)\b/,
  /\bno more (texts?|messages?|msgs?|txts?|calls?|spam)\b/,
  /^no more( please| thanks| thank you)?$/,
  /\b(unsubscribe|opt me out|opt out|opting out|leave me alone)\b/,
  // Spanish: "no me manden mensajes", "ya no me escriban", "dejen de escribirme", "borren mi numero"
  /\bno me (manden?|mandes|envien?|envies|escriban?|escribas|texteen?|textees|contacten?|contactes|molesten?|molestes)\b/,
  /\b(dejen?|deja|paren?) de (mandar|enviar|escribir|textear|molestar|contactar)/,
  /\b(borren?|borra|quiten?|quita|eliminen?|elimina) mi (numero|telefono|celular)\b/,
  /\bno (quiero|deseo) (mas |recibir )+(mensajes|textos)\b/,
];

/** "STOP!!! wrong number": the word on its own, then punctuation. Not "stop by at 5". */
const STOP_THEN_PUNCTUATION = /^\W*stop\s*[.!,;:\n-]/i;
/** A short message that ends in "stop". The words before it that mean something else won't stop. */
const NOT_A_STOP_BEFORE = new Set(
  'to it wont not cant doesnt didnt never dont isnt wouldnt couldnt bus the a this next first last truck water leak leaking'.split(' '),
);

function endsInStop(cleaned: string): boolean {
  const words = cleaned.split(' ');
  return words.length >= 2 && words.length <= 4 && words.at(-1) === 'stop' && !NOT_A_STOP_BEFORE.has(words.at(-2)!);
}

/** They want no more texts, but they also want a call ("dont text me, call me, my kitchen is flooding"). */
export function asksForACall(body: string): boolean {
  const t = body.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/['‘’]/g, '');
  return /\b(call|phone|ring) (me|my|us)\b|\bllam(ame|enme|eme)\b/.test(t.replace(/\b(dont|do not|never|stop|quit) (ever )?(\w+ (or|and|nor) )?(call|phone|ring)(ing)? (me|my|us)\b/g, ''));
}

export function classifyKeyword(body: string): Keyword {
  const cleaned = body
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '') // numero with an accent -> numero
    .replace(/['‘’‛`´]/g, '') // don't, typed with any kind of apostrophe -> dont
    .replace(/[^a-z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (STOP_WORDS.has(cleaned)) return 'stop';
  if (START_WORDS.has(cleaned)) return 'start';
  if (HELP_WORDS.has(cleaned)) return 'help';
  if (STOP_PHRASES.some((p) => p.test(cleaned)) || STOP_THEN_PUNCTUATION.test(body) || endsInStop(cleaned)) return 'stop';
  return null;
}

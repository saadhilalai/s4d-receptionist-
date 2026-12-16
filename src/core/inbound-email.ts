/**
 * Reading emails that arrive at the lead address:
 * 1. parseRawEmail: turns a raw email into its subject, sender and plain text.
 * 2. parseLeadEmail: pulls the lead's name, phone, email and message out of that text. It handles
 *    website-form notifications ("Name: ... Phone: ...") and ordinary emails the owner forwarded.
 * No outside libraries: this runs on Cloudflare Workers.
 */
import { toE164 } from '../lib/phone';

export interface ParsedEmail {
  subject: string;
  /** The From header, e.g. `Mike Johnson <mike@example.com>`. */
  from: string;
  replyTo: string;
  text: string;
}

const MAX_RAW = 512 * 1024;

function decodeBytes(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/** atob() gives a string with one character per byte; turn it back into bytes. */
function latin1Bytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

function decodeQuotedPrintable(s: string, charset: string, headerStyle = false): string {
  const src = headerStyle ? s.replace(/_/g, ' ') : s.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  let plain = '';
  let out = '';
  const flushBytes = () => {
    if (bytes.length) {
      out += decodeBytes(new Uint8Array(bytes), charset);
      bytes.length = 0;
    }
  };
  for (let i = 0; i < src.length; i++) {
    const hex = src[i] === '=' ? src.slice(i + 1, i + 3) : '';
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      out += plain;
      plain = '';
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      flushBytes();
      plain += src[i];
    }
  }
  flushBytes();
  return out + plain;
}

function decodeBase64(s: string, charset: string): string {
  try {
    return decodeBytes(latin1Bytes(atob(s.replace(/[^A-Za-z0-9+/=]/g, ''))), charset);
  } catch {
    return '';
  }
}

/** Decodes header words like =?UTF-8?B?...?= and =?utf-8?Q?...?= */
function decodeHeader(value: string): string {
  return value
    .replace(/(=\?[^?]+\?[bBqQ]\?[^?]*\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_m, charset: string, enc: string, data: string) =>
      enc.toLowerCase() === 'b' ? decodeBase64(data, charset) : decodeQuotedPrintable(data, charset, true),
    )
    .trim();
}

function splitHeadersAndBody(raw: string): { headers: Map<string, string>; body: string } {
  const m = /\r?\n\r?\n/.exec(raw);
  const head = m ? raw.slice(0, m.index) : raw;
  const body = m ? raw.slice(m.index + m[0].length) : '';
  const headers = new Map<string, string>();
  // Long headers continue on the next line, starting with a space or tab.
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const name = line.slice(0, i).trim().toLowerCase();
    if (!headers.has(name)) headers.set(name, line.slice(i + 1).trim());
  }
  return { headers, body };
}

function param(headerValue: string, name: string): string {
  const m = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(headerValue);
  return (m?.[1] ?? m?.[2] ?? '').trim();
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, '\n')
    .replace(/<\/(td|th)>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface Part {
  type: string;
  text: string;
}

function readPart(raw: string, depth: number, out: Part[]): void {
  const { headers, body } = splitHeadersAndBody(raw);
  const contentType = headers.get('content-type') ?? 'text/plain';
  const type = contentType.split(';')[0]!.trim().toLowerCase();
  if (type.startsWith('multipart/')) {
    const boundary = param(contentType, 'boundary');
    if (!boundary || depth > 5) return;
    const pieces = body.split(new RegExp(`\\r?\\n?--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?[ \\t]*\\r?\\n?`));
    for (const piece of pieces.slice(1)) if (piece.trim()) readPart(piece, depth + 1, out);
    return;
  }
  if (type !== 'text/plain' && type !== 'text/html') return; // attachments are ignored
  if (/attachment/i.test(headers.get('content-disposition') ?? '')) return;
  const charset = param(contentType, 'charset') || 'utf-8';
  const encoding = (headers.get('content-transfer-encoding') ?? '').toLowerCase();
  const text =
    encoding === 'base64' ? decodeBase64(body, charset) : encoding === 'quoted-printable' ? decodeQuotedPrintable(body, charset) : body;
  out.push({ type, text });
}

export function parseRawEmail(rawInput: string): ParsedEmail {
  const raw = rawInput.slice(0, MAX_RAW);
  const { headers } = splitHeadersAndBody(raw);
  const parts: Part[] = [];
  readPart(raw, 0, parts);
  const plain = parts.find((p) => p.type === 'text/plain' && p.text.trim());
  const html = parts.find((p) => p.type === 'text/html' && p.text.trim());
  const text = (plain ? plain.text : html ? htmlToText(html.text) : '').replace(/\r\n/g, '\n').trim();
  return {
    subject: decodeHeader(headers.get('subject') ?? ''),
    from: decodeHeader(headers.get('from') ?? ''),
    replyTo: decodeHeader(headers.get('reply-to') ?? ''),
    text,
  };
}

// ---------------------------------------------------------------------------
// Finding the lead's details
// ---------------------------------------------------------------------------

export interface LeadFields {
  name: string | null;
  phone: string | null;
  email: string | null;
  message: string | null;
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g;
/** Senders that are a website or a robot, not the lead. */
const ROBOT_SENDER = /(no-?reply|do-?not-?reply|wordpress|notification|mailer|forms?@|website@|webmaster|admin@|info@|support@|hello@|leads?@)/i;

const LABELS: Record<keyof LeadFields, RegExp> = {
  name: /^(?:full |your |customer |contact |lead )?name|^customer|^contact(?: person)?$/i,
  phone: /^(?:your |contact |customer |mobile |cell |best )?(?:phone|telephone|tel|mobile|cell)(?: number| no\.?| #)?$|^contact number$/i,
  email: /^(?:your |contact |customer )?e-?mail(?: address)?$/i,
  message:
    /^(?:your )?(?:message|comments?|details|description|question|inquiry|enquiry|notes?|request)$|^how can we help.*|^what (?:can we|do you need).*|^service(?: needed| requested| type)?$|^project(?: details)?$/i,
};
const FIRST_NAME = /^first(?: name)?$/i;
const LAST_NAME = /^last(?: name)?$/i;
/** Lines from the "Forwarded message" block and mail headers: never part of the lead's message. */
const HEADER_LINE = /^(from|to|cc|date|sent|subject|reply-to)\s*:/i;

function cleanValue(v: string): string {
  return v.replace(/^[\s*_>:-]+|[\s*_]+$/g, '').trim();
}

function addressOf(header: string): string | null {
  return EMAIL_RE.exec(header)?.[0]?.toLowerCase() ?? null;
}

function displayNameOf(header: string): string | null {
  const name = header.replace(/<[^>]*>/g, '').replace(/["']/g, '').replace(EMAIL_RE, '').trim();
  return name && !/@/.test(name) ? name : null;
}

function validPhone(s: string, ignore: Set<string>): string | null {
  const n = toE164(s);
  return n && !ignore.has(n) ? n : null;
}

/**
 * `ignorePhones` / `ignoreEmails`: the business's own numbers and addresses, which show up in
 * forwarded emails (signatures, "To:" lines) and must never be mistaken for the lead's.
 */
export function parseLeadEmail(
  mail: Pick<ParsedEmail, 'subject' | 'from' | 'replyTo' | 'text'>,
  opts: { ignorePhones?: string[]; ignoreEmails?: string[] } = {},
): LeadFields {
  const ignorePhones = new Set((opts.ignorePhones ?? []).map((p) => toE164(p) ?? p));
  const ignoreEmails = new Set((opts.ignoreEmails ?? []).map((e) => e.toLowerCase()));
  // An address the lead typed (or that is in their message) is trusted as is. A sender address from
  // the email's headers is only used if it doesn't look like a website robot (no-reply@, forms@...).
  const usableEmail = (e: string | null | undefined, fromHeader = false): string | null => {
    const a = e?.toLowerCase() ?? null;
    return a && !ignoreEmails.has(a) && !(fromHeader && ROBOT_SENDER.test(a)) ? a : null;
  };

  let text = mail.text.replace(/\r\n/g, '\n');
  // If the owner forwarded it, the lead's email is everything after the "Forwarded message" line.
  let forwardedFrom = '';
  const fwd = /^[ \t>]*(?:-{2,}\s*(?:Forwarded message|Original Message)\s*-{2,}|Begin forwarded message:)[ \t]*$/im.exec(text);
  if (fwd) {
    text = text.slice(fwd.index + fwd[0].length);
    forwardedFrom = /^[ \t>*]*From:\*?\s*(.+)$/im.exec(text)?.[1]?.trim() ?? '';
  }
  const lines = text.split('\n').map((l) => l.replace(/^[ \t]*>+[ \t]?/, ''));

  const found: Partial<Record<keyof LeadFields, string>> = {};
  let first = '';
  let last = '';
  const messageLines: string[] = [];
  const freeLines: string[] = [];
  let inMessage = false;

  const fieldOf = (label: string): keyof LeadFields | 'first' | 'last' | null => {
    const l = cleanValue(label);
    if (FIRST_NAME.test(l)) return 'first';
    if (LAST_NAME.test(l)) return 'last';
    for (const key of ['email', 'phone', 'name', 'message'] as const) if (LABELS[key].test(l)) return key;
    return null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (HEADER_LINE.test(line.trim())) {
      inMessage = false;
      continue;
    }
    const m = /^\s*\*?([A-Za-z][A-Za-z #./?'-]{1,40}?)\*?\s*[:\-–]\s*(.*)$/.exec(line);
    const bare = /^\s*\*?([A-Za-z][A-Za-z #./?'-]{1,40}?)\*?\s*:?\s*$/.exec(line);
    const field = m ? fieldOf(m[1]!) : null;
    // "Name:" on one line and the value on the next (common when a web page is turned into text).
    const bareField = !field && bare ? fieldOf(bare[1]!) : null;
    let value = field ? cleanValue(m![2]!) : '';
    const key = field ?? bareField;
    if (key && !value) {
      let j = i + 1;
      while (j < lines.length && !lines[j]!.trim()) j++;
      const next = lines[j]?.trim() ?? '';
      if (next && !/^[A-Za-z][A-Za-z #./?'-]{1,40}:\s*\S*$/.test(next) && key !== 'message') {
        value = cleanValue(next);
        i = j;
      }
    }
    if (key) {
      inMessage = key === 'message';
      if (key === 'first') first = value;
      else if (key === 'last') last = value;
      else if (key === 'message') {
        if (value) messageLines.push(value);
      } else if (value && !found[key]) found[key] = value;
      continue;
    }
    if (inMessage) messageLines.push(line.trim());
    else freeLines.push(line.trim());
  }

  const body = lines.join('\n');
  const name = cleanValue(found.name ?? `${first} ${last}`.trim()) || null;

  let phone = found.phone ? validPhone(found.phone, ignorePhones) : null;
  if (!phone) {
    for (const m of body.matchAll(PHONE_RE)) {
      phone = validPhone(m[0], ignorePhones);
      if (phone) break;
    }
  }

  let email = usableEmail(found.email ? addressOf(found.email) : null);
  if (!email) email = usableEmail(addressOf(forwardedFrom), true) ?? usableEmail(addressOf(mail.replyTo), true);
  if (!email) {
    for (const m of body.matchAll(new RegExp(EMAIL_RE.source, 'gi'))) {
      email = usableEmail(m[0]);
      if (email) break;
    }
  }
  // Not forwarded at all: the lead emailed the address directly.
  if (!email && !fwd) email = usableEmail(addressOf(mail.from), true);

  const senderName = fwd ? displayNameOf(forwardedFrom) : displayNameOf(mail.from);
  const senderIsPerson = senderName && !ROBOT_SENDER.test(fwd ? forwardedFrom : mail.from) && !ignoreEmails.has(addressOf(fwd ? forwardedFrom : mail.from) ?? '');

  let message = messageLines.join('\n').trim();
  if (!message) message = freeLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  message = message.slice(0, 1000).trim();

  return {
    name: (name ?? (senderIsPerson ? senderName : null))?.slice(0, 80) || null,
    phone,
    email,
    message: message || mail.subject.replace(/^(?:\s*(?:fwd?|re)\s*:\s*)+/i, '').trim() || null,
  };
}

/** Removes the quoted earlier email from a reply ("On Tue ... wrote:" and lines starting with ">"). */
export function replyTextOnly(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (/^On .{5,200}wrote:\s*$/i.test(line.trim()) || /^-{2,}\s*Original Message\s*-{2,}/i.test(line.trim()) || /^From:\s.+/i.test(line.trim())) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  return out.join('\n').trim().slice(0, 2000);
}

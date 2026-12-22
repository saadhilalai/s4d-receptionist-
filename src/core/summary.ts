/**
 * What the business owner receives: short texts and a fuller email.
 * Texts stay short (about 2-3 segments) and never use emoji, to keep costs down.
 */
import type { ClientConfig } from '../config/types';
import { formatPhone } from '../lib/phone';
import { formatLocal, formatLocalTime } from '../lib/time';
import { escapeXml as escapeHtml } from '../lib/xml';
import type { CallRecord, MissedReason } from '../store/types';
import { compliantSms } from './messages';

export interface Email {
  subject: string;
  text: string;
  html: string;
}

export function callLink(baseUrl: string, call: CallRecord): string {
  return `${baseUrl.replace(/\/$/, '')}/dashboard/calls/${call.id}`;
}

function clip(s: string | null | undefined, max: number): string | null {
  if (!s) return null;
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 3).trimEnd()}...` : t;
}

function who(call: CallRecord): string {
  const name = call.callerName?.trim() || 'Caller (no name given)';
  const num = call.callbackNumber ?? call.callerNumber;
  return `${name}, ${num ? formatPhone(num) : 'no number'}`;
}

export const MISSED_REASON_TEXT: Record<MissedReason, string> = {
  no_answer: 'Nobody picked up.',
  hung_up_early: 'They hung up before leaving details.',
  ai_unavailable: 'The assistant was unavailable, so the call was not answered.',
  no_ai_result: 'The call ended but no transcript came back.',
  call_limit: 'Too many calls came in at once, so the assistant did not answer this one.',
  client_paused: 'Service is paused for this business.',
};

export type TextBackResult =
  | 'sent'
  | 'opted_out'
  | 'hidden_number'
  | 'foreign_number'
  | 'limit_reached'
  | 'recently_texted'
  | 'disabled'
  | 'not_registered'
  | 'failed';

const TEXTBACK_NOTE: Record<TextBackResult, string> = {
  sent: 'We texted them back.',
  opted_out: 'Not texted: they opted out of texts.',
  hidden_number: 'Not texted: caller ID was blocked.',
  foreign_number: 'Not texted: the number is outside the US and Canada.',
  limit_reached: 'Not texted: too many missed calls came in at once. If you know this caller, please call them.',
  recently_texted: 'Not texted again: we already texted them recently.',
  disabled: 'Text-back is off for this business.',
  not_registered: 'Not texted: texting is not switched on for this business yet. Please call them.',
  failed: 'Text-back FAILED to send. Please call them.',
};

export function ownerAnsweredSms(client: ClientConfig, call: CallRecord, baseUrl: string): string {
  const lines = [
    `${client.businessName}: New call [${call.ref}]${call.urgency !== 'none' ? ' - URGENT' : ''}`,
    who(call),
  ];
  const need = clip(call.need, 110);
  if (need) lines.push(`Need: ${need}`);
  const addr = clip(call.serviceAddress, 80);
  if (addr) lines.push(`Address: ${addr}`);
  if (call.preferredTime) lines.push(`Wants a visit: ${clip(call.preferredTime, 50)} (not confirmed - please confirm with them)`);
  if (call.reviewFlags.length) lines.push('Please review: the assistant may have said something it should not.');
  lines.push(`Details: ${callLink(baseUrl, call)}`);
  lines.push(`Text BOOKED ${call.ref} or CALLED ${call.ref} to update.`);
  return compliantSms(lines.join('\n'), client.businessName);
}

export function ownerMissedSms(
  client: ClientConfig,
  call: CallRecord,
  baseUrl: string,
  textBack: TextBackResult,
): string {
  const from = call.callerNumber ? formatPhone(call.callerNumber) : 'a blocked number';
  const lines = [
    `${client.businessName}: Missed call [${call.ref}] from ${from} at ${formatLocalTime(call.startedAt, client.timeZone)}.`,
    call.missedReason ? MISSED_REASON_TEXT[call.missedReason] : '',
    TEXTBACK_NOTE[textBack],
    `Details: ${callLink(baseUrl, call)}`,
    call.callerNumber ? `Text CALLED ${call.ref} once you've called them.` : '',
  ].filter(Boolean);
  return compliantSms(lines.join('\n'), client.businessName);
}

export function ownerUrgentSms(
  client: ClientConfig,
  call: CallRecord,
  baseUrl: string,
  reason: string,
  safety: boolean,
): string {
  const num = call.callbackNumber ?? call.callerNumber;
  const lines = [
    `URGENT - ${client.businessName} [${call.ref}]`,
    clip(reason, 120) ?? 'Urgent call',
  ];
  if (safety) lines.push('Possible safety hazard. Caller was told to get safe and call 911 / the gas company first.');
  lines.push(who(call));
  const addr = clip(call.serviceAddress, 80);
  if (addr) lines.push(`Address: ${addr}`);
  lines.push(num ? `Call them back now: ${formatPhone(num)}` : 'No callback number yet - see details.');
  lines.push(`Details: ${callLink(baseUrl, call)}`);
  return compliantSms(lines.join('\n'), client.businessName);
}

/** `lead`: set when the text came from a website/email lead (their code and name are shown instead). */
export function ownerForwardSms(
  client: ClientConfig,
  call: CallRecord | null,
  from: string,
  body: string,
  lead?: { ref: string; name: string | null } | null,
  noTexts = false,
): string {
  const ref = lead ? ` [${lead.ref}]` : call ? ` [${call.ref}]` : '';
  const who = lead?.name ?? call?.callerName;
  const name = who ? ` (${who})` : '';
  const tail = lead && !noTexts
    ? `Follow-ups stopped. Please call or text them back. Text BOOKED ${lead.ref} when booked.`
    : noTexts
      ? 'They asked for no more texts, so please CALL them.'
      : 'Please call or text them back.';
  return compliantSms(`${client.businessName}: Text from ${formatPhone(from)}${name}${ref}:\n"${clip(body, 300)}"\n${tail}`, client.businessName);
}

export function ownerCommandReply(client: ClientConfig, text: string): string {
  return compliantSms(`${client.businessName}: ${text}`, client.businessName);
}

// ---------------------------------------------------------------------------
// When a text to the owner doesn't really reach their phone (texting registration still
// pending, the owner replied STOP, Twilio failed, or texts are only being recorded while
// emails are live), the same message is emailed at once instead.
// ---------------------------------------------------------------------------

const OWNER_TEXT_NOT_SENT: Record<string, string> = {
  not_registered: 'Sent by email because texting is not switched on for this business yet.',
  opted_out: 'Sent by email because this cell phone opted out of texts. Text START to your assistant number to get texts again.',
  texts_not_live: 'Sent by email because texts are not switched on yet (they are only being recorded).',
};

function textAsEmail(subject: string, sms: string, notSentReason: string): Email {
  const body = sms.replace(/\s*Reply STOP to opt out\.\s*$/i, '').trim();
  const note = OWNER_TEXT_NOT_SENT[notSentReason] ?? 'Sent by email because the text could not be sent.';
  const linkify = (s: string) => s.replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px">
${body
  .split('\n')
  .map((l) => `<p style="margin:0 0 6px">${linkify(escapeHtml(l))}</p>`)
  .join('\n')}
<p style="color:#7b8794;font-size:12px">${escapeHtml(note)}</p>
</body></html>`;
  return { subject, text: `${body}\n\n${note}`, html };
}

/** The URGENT alert as an email, for when the URGENT text can't be sent. */
export function ownerUrgentEmail(
  client: ClientConfig,
  call: CallRecord,
  baseUrl: string,
  reason: string,
  safety: boolean,
  notSentReason: string,
): Email {
  return textAsEmail(
    `URGENT: ${clip(reason, 60) ?? 'Urgent call'} [${call.ref}] - ${client.businessName}`,
    ownerUrgentSms(client, call, baseUrl, reason, safety),
    notSentReason,
  );
}

/** Sent straight away when our own database is down: the call could not be saved, so this is the only record of it. */
export function ownerSystemDownEmail(client: ClientConfig, from: string, when: Date): Email {
  const text = [
    `${client.businessName} - missed call`,
    '',
    `When: ${formatLocal(when.toISOString(), client.timeZone)}`,
    `Caller: ${formatPhone(from)}`,
    '',
    'Your assistant had a technical problem and could not answer this call. The caller was asked to try again in a few minutes.',
    'They were NOT texted back, and this call is not in your dashboard. Please call them.',
  ].join('\n');
  return { subject: `Missed call from ${formatPhone(from)} - ${client.businessName}`, text, html: plainHtml(text) };
}

export type LimitKind = 'calls' | 'texts' | 'alerts';

const LIMIT_TEXT: Record<LimitKind, string> = {
  calls: 'So many calls came in that the assistant stopped answering some of them. Those callers hear a short message instead.',
  texts: 'So many calls were missed that we stopped texting callers back for now.',
  alerts: 'So many calls were missed that we stopped sending you a separate alert for each one.',
};

/** Sent once a day at most when a spending limit is reached. */
export function limitEmail(client: ClientConfig, kind: LimitKind, baseUrl: string): Email {
  const text = [
    `${client.businessName}: unusually many calls today.`,
    '',
    LIMIT_TEXT[kind],
    'This limit protects against spam callers running up the bill. It clears by itself.',
    `Every call is still listed here: ${baseUrl.replace(/\/$/, '')}/dashboard`,
    'If these are real customers, ask S4D to raise the limit.',
  ].join('\n');
  return { subject: `Unusually many calls today - ${client.businessName}`, text, html: plainHtml(text) };
}

export function limitSms(client: ClientConfig, kind: LimitKind, baseUrl: string): string {
  return compliantSms(
    `${client.businessName}: Unusually many calls today. ${LIMIT_TEXT[kind]} See them all: ${baseUrl.replace(/\/$/, '')}/dashboard`,
    client.businessName,
  );
}

function plainHtml(text: string): string {
  const lines = text.split('\n').map((l) => (l ? `<p style="margin:0 0 6px">${escapeHtml(l)}</p>` : '<br>'));
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px">${lines.join('\n')}</body></html>`;
}

/** A caller's text message as an email, for when it can't be forwarded to the owner's cell. */
export function ownerForwardEmail(
  client: ClientConfig,
  call: CallRecord | null,
  from: string,
  sms: string,
  urgent: boolean,
  notSentReason: string,
  lead?: { ref: string } | null,
): Email {
  const ref = lead ? ` [${lead.ref}]` : call ? ` [${call.ref}]` : '';
  return textAsEmail(`${urgent ? 'URGENT: ' : ''}Text from ${formatPhone(from)}${ref} - ${client.businessName}`, sms, notSentReason);
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

function rows(call: CallRecord, client: ClientConfig): Array<[string, string]> {
  const out: Array<[string, string]> = [
    ['When', formatLocal(call.startedAt, client.timeZone)],
    ['Caller', call.callerName ?? 'Not given'],
    ['Callback number', formatPhone(call.callbackNumber ?? call.callerNumber)],
  ];
  if (call.serviceAddress) out.push(['Address', call.serviceAddress]);
  if (call.need) out.push(['What they need', call.need]);
  if (call.preferredTime) out.push(['Preferred time', `${call.preferredTime} (NOT confirmed - please confirm with the customer)`]);
  if (call.urgency !== 'none') out.push(['Urgent', call.urgentReason ?? 'Yes']);
  if (call.outcome === 'missed' && call.missedReason) out.push(['Missed because', MISSED_REASON_TEXT[call.missedReason]]);
  out.push(['Reference', call.ref]);
  return out;
}

export function ownerEmail(
  client: ClientConfig,
  call: CallRecord,
  baseUrl: string,
  textBack?: TextBackResult,
): Email {
  const link = callLink(baseUrl, call);
  const urgentTag = call.urgency !== 'none' ? 'URGENT: ' : '';
  const person = call.callerName ?? (call.callerNumber ? formatPhone(call.callerNumber) : 'blocked number');
  const subject =
    call.outcome === 'missed'
      ? `${urgentTag}Missed call from ${person} [${call.ref}] - ${client.businessName}`
      : `${urgentTag}New call: ${person}${call.need ? ` - ${clip(call.need, 50)}` : ''} [${call.ref}] - ${client.businessName}`;

  const r = rows(call, client);
  const extra: string[] = [];
  if (textBack) extra.push(TEXTBACK_NOTE[textBack]);
  if (call.reviewFlags.length) extra.push(...call.reviewFlags);
  if (call.summary) extra.push(`Summary: ${call.summary}`);

  const text = [
    `${client.businessName} - ${call.outcome === 'missed' ? 'missed call' : 'call answered by your assistant'}`,
    '',
    ...r.map(([k, v]) => `${k}: ${v}`),
    '',
    ...extra,
    '',
    `Full details and transcript: ${link}`,
    'Mark it "called back" or "booked" there, or text BOOKED/CALLED and the reference to your assistant number.',
  ].join('\n');

  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px">
<h2 style="margin:0 0 4px">${call.urgency !== 'none' ? '<span style="color:#b42318">URGENT</span> ' : ''}${escapeHtml(call.outcome === 'missed' ? 'Missed call' : 'New call')}</h2>
<p style="margin:0 0 16px;color:#52606d">${escapeHtml(client.businessName)}</p>
<table style="border-collapse:collapse;width:100%">${r
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 8px;border-bottom:1px solid #e4e7eb;color:#52606d;white-space:nowrap">${escapeHtml(k)}</td><td style="padding:6px 8px;border-bottom:1px solid #e4e7eb">${escapeHtml(v)}</td></tr>`,
    )
    .join('')}</table>
${extra.map((e) => `<p>${escapeHtml(e)}</p>`).join('')}
<p><a href="${escapeHtml(link)}" style="display:inline-block;background:#1d4ed8;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Open transcript and details</a></p>
<p style="color:#7b8794;font-size:12px">Sent by Never Miss a Job (S4D).</p>
</body></html>`;

  return { subject, text, html };
}

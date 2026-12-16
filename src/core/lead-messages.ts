/**
 * Lead Follow-Up wording: the first text and email to a new lead, the follow-ups (a different
 * one each time), and the alerts to the owner. Short, friendly, no emoji (keeps texts cheap).
 */
import type { ClientConfig } from '../config/types';
import { formatPhone } from '../lib/phone';
import { formatLocalTime } from '../lib/time';
import { escapeXml as escapeHtml } from '../lib/xml';
import type { LeadRecord } from '../store/types';
import { compliantSms } from './messages';
import { firstName } from './review-messages';
import type { Email } from './summary';

function clip(s: string | null | undefined, max: number): string | null {
  if (!s) return null;
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 3).trimEnd()}...` : t;
}

/** What the lead wrote about, in a few words we can drop into a sentence ("your AC"). First match wins. */
const TOPICS: Array<[RegExp, string]> = [
  [/\b(a\/?c|air[\s-]?condition\w*|not cooling|no cool air|cooling)\b/i, 'your AC'],
  [/\b(furnace|heater|heating|heat pump|no heat)\b/i, 'your heating'],
  [/\bthermostat\b/i, 'your thermostat'],
  [/\b(duct|ducts|ductwork|vents?)\b/i, 'your ductwork'],
  [/\b(water heater|hot water)\b/i, 'your water heater'],
  [/\b(drain|clog\w*|sewer)\b/i, 'your drain'],
  [/\b(leak\w*|pipe|pipes|faucet|toilet|plumbing)\b/i, 'your plumbing'],
  [/\b(roof\w*|shingles?|gutter\w*)\b/i, 'your roof'],
  [/\b(breaker|panel|outlet\w*|wiring|electrical|lights?)\b/i, 'your electrical work'],
  [/\b(quote|estimate|pricing|price)\b/i, 'your quote'],
];

/** "your AC", or "your request" when we can't tell. Never guesses anything specific. */
export function leadTopic(message: string | null | undefined): string {
  const text = message ?? '';
  for (const [re, topic] of TOPICS) if (re.test(text)) return topic;
  return 'your request';
}

export function leadFirstText(client: ClientConfig, lead: Pick<LeadRecord, 'name' | 'message'>): string {
  const about = lead.message?.trim() ? ` about ${leadTopic(lead.message)}` : '';
  return compliantSms(
    `Hi ${firstName(lead.name)}, this is ${client.businessName}, thanks for reaching out${about}. When's a good time to call?`,
    client.businessName,
  );
}

type Wording = (hi: string, business: string, topic: string, phone: string) => string;

/** Follow-ups before the last one. Each is different, so nobody gets the same text twice. */
const MIDDLE: Wording[] = [
  (hi, b, topic) => `Hi ${hi}, ${b} here again. We'd still be glad to help with ${topic}. Is there a good time for a quick call?`,
  (hi, b, topic) => `Hi ${hi}, just checking in from ${b} about ${topic}. Want us to call you, or set up a visit? Reply here anytime.`,
  (hi, b, topic) => `Hi ${hi}, it's ${b}. If ${topic} is still on your list, we have openings this week. What day works for you?`,
  (hi, b, topic) => `Hi ${hi}, ${b} following up on ${topic}. Any questions we can answer? Just reply to this text.`,
];
/** The last follow-up says it's the last one. */
const LAST: Wording = (hi, b, topic, phone) =>
  `Hi ${hi}, last note from ${b} about ${topic}. If you still need a hand, reply here or call ${phone}. If not, no need to reply.`;

/** index 0 = the first follow-up. The final one in the schedule is always the "last note". */
export function leadFollowUpBody(client: ClientConfig, lead: Pick<LeadRecord, 'name' | 'message'>, index: number, total: number): string {
  const wording = index >= total - 1 ? LAST : MIDDLE[index % MIDDLE.length]!;
  return wording(firstName(lead.name), client.businessName, leadTopic(lead.message), formatPhone(client.phone.businessNumber));
}

export function leadFollowUpText(client: ClientConfig, lead: Pick<LeadRecord, 'name' | 'message'>, index: number, total: number): string {
  return compliantSms(leadFollowUpBody(client, lead, index, total), client.businessName);
}

function leadEmailHtml(paragraphs: string[], stopUrl: string, client: ClientConfig): string {
  return `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px">
${paragraphs.map((p) => `<p style="margin:0 0 12px">${escapeHtml(p)}</p>`).join('\n')}
<p style="color:#7b8794;font-size:12px">You're getting this because you contacted ${escapeHtml(client.businessName)}. <a href="${escapeHtml(stopUrl)}">Stop these emails</a>.</p>
</body></html>`;
}

function leadEmail(client: ClientConfig, subject: string, paragraphs: string[], stopUrl: string): Email {
  const footer = `You're getting this because you contacted ${client.businessName}. To stop these emails: ${stopUrl}`;
  return { subject, text: [...paragraphs, footer].join('\n\n'), html: leadEmailHtml(paragraphs, stopUrl, client) };
}

export function leadFirstEmail(client: ClientConfig, lead: Pick<LeadRecord, 'name' | 'message'>, stopUrl: string): Email {
  const about = lead.message?.trim() ? ` about ${leadTopic(lead.message)}` : '';
  return leadEmail(
    client,
    `Thanks for contacting ${client.businessName}`,
    [
      `Hi ${firstName(lead.name)},`,
      `This is ${client.businessName}. Thanks for reaching out${about}. We got your message and we'd like to help.`,
      `When's a good time to call you? Just reply to this email, or call us at ${formatPhone(client.phone.businessNumber)}.`,
      `Thank you,\n${client.businessName}`,
    ],
    stopUrl,
  );
}

const FOLLOW_UP_SUBJECTS = ['Still happy to help', 'Checking in', 'Openings this week', 'Any questions?'];

export function leadFollowUpEmail(
  client: ClientConfig,
  lead: Pick<LeadRecord, 'name' | 'message'>,
  index: number,
  total: number,
  stopUrl: string,
): Email {
  const last = index >= total - 1;
  const subject = `${last ? 'One last note' : FOLLOW_UP_SUBJECTS[index % FOLLOW_UP_SUBJECTS.length]!} from ${client.businessName}`;
  // Same friendly wording as the texts; "reply to this text" becomes "reply to this email".
  const body = leadFollowUpBody(client, lead, index, total)
    .replace(/reply to this text/i, 'reply to this email')
    .replace(/Reply here/g, 'Reply to this email')
    .replace(/reply here/g, 'reply to this email');
  return leadEmail(client, subject, [body, `Thank you,\n${client.businessName}`], stopUrl);
}

// ---------------------------------------------------------------------------
// Alerts to the owner
// ---------------------------------------------------------------------------

export function leadLink(baseUrl: string, lead: Pick<LeadRecord, 'id'>): string {
  return `${baseUrl.replace(/\/$/, '')}/dashboard/leads/${lead.id}`;
}

/** What happened with the first text to the lead, for the owner's alert. */
export type LeadTextNote = 'sent' | 'waiting_for_morning' | 'no_phone' | 'opted_out' | 'not_registered' | 'failed' | 'held';

const TEXT_NOTE: Record<LeadTextNote, string> = {
  sent: 'We texted them.',
  waiting_for_morning: 'Outside texting hours: our text goes out in the morning.',
  no_phone: 'No phone number given, so no text.',
  opted_out: 'Not texted: they opted out of texts.',
  not_registered: 'NOT texted: texting is not switched on for this business yet. Please call them.',
  failed: 'Our text FAILED to send. Please call them.',
  held: 'Nothing was sent automatically. Please check this lead yourself.',
};

export function leadContactNote(text: LeadTextNote, emailed: boolean): string {
  return `${TEXT_NOTE[text]}${emailed ? ' We emailed them.' : ''}`;
}

function leadWho(lead: LeadRecord): string {
  const parts = [lead.name?.trim() || 'No name given'];
  if (lead.phone) parts.push(formatPhone(lead.phone));
  if (lead.email) parts.push(lead.email);
  return parts.join(', ');
}

export function ownerLeadSms(client: ClientConfig, lead: LeadRecord, baseUrl: string, note: string): string {
  const lines = [`${client.businessName}: New lead [${lead.ref}] from your ${lead.source === 'email' ? 'email' : 'website'}`, leadWho(lead)];
  const msg = clip(lead.message, 140);
  if (msg) lines.push(`"${msg}"`);
  lines.push(note);
  lines.push(`Details: ${leadLink(baseUrl, lead)}`);
  lines.push(`Text BOOKED ${lead.ref} when booked, or DONE ${lead.ref} to stop follow-ups.`);
  return compliantSms(lines.join('\n'), client.businessName);
}

function ownerEmailShell(client: ClientConfig, title: string, rows: Array<[string, string]>, extra: string[], link: string, linkLabel: string): { text: string; html: string } {
  const text = [`${client.businessName} - ${title}`, '', ...rows.map(([k, v]) => `${k}: ${v}`), '', ...extra, '', `${linkLabel}: ${link}`].join('\n');
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px">
<h2 style="margin:0 0 4px">${escapeHtml(title)}</h2>
<p style="margin:0 0 16px;color:#52606d">${escapeHtml(client.businessName)}</p>
<table style="border-collapse:collapse;width:100%">${rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 8px;border-bottom:1px solid #e4e7eb;color:#52606d;white-space:nowrap">${escapeHtml(k)}</td><td style="padding:6px 8px;border-bottom:1px solid #e4e7eb">${escapeHtml(v)}</td></tr>`,
    )
    .join('')}</table>
${extra.map((e) => `<p>${escapeHtml(e)}</p>`).join('')}
<p><a href="${escapeHtml(link)}" style="display:inline-block;background:#1d4ed8;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">${escapeHtml(linkLabel)}</a></p>
<p style="color:#7b8794;font-size:12px">Sent by Never Miss a Job (S4D).</p>
</body></html>`;
  return { text, html };
}

function leadRows(client: ClientConfig, lead: LeadRecord): Array<[string, string]> {
  const rows: Array<[string, string]> = [
    ['Name', lead.name ?? 'Not given'],
    ['Phone', lead.phone ? formatPhone(lead.phone) : 'Not given'],
    ['Email', lead.email ?? 'Not given'],
  ];
  if (lead.message) rows.push(['Message', clip(lead.message, 1000) ?? '']);
  rows.push(['Came in', `${formatLocalTime(lead.createdAt, client.timeZone)}, from your ${lead.source === 'email' ? 'forwarded email' : 'website form'}`]);
  rows.push(['Reference', lead.ref]);
  return rows;
}

export function ownerLeadEmail(client: ClientConfig, lead: LeadRecord, baseUrl: string, note: string): Email {
  const { text, html } = ownerEmailShell(
    client,
    'New lead',
    leadRows(client, lead),
    [
      note,
      `We'll keep following up until they reply, book or opt out. Text BOOKED ${lead.ref} to your assistant number when it's booked, or DONE ${lead.ref} to stop the follow-ups.`,
    ],
    leadLink(baseUrl, lead),
    'Open this lead',
  );
  return { subject: `New lead: ${lead.name ?? lead.phone ?? lead.email ?? 'no details'} [${lead.ref}] - ${client.businessName}`, text, html };
}

/** The same person filled in the form again: tell the owner, don't start a second set of follow-ups. */
export function ownerLeadAgainEmail(client: ClientConfig, lead: LeadRecord, baseUrl: string, newMessage: string | null): Email {
  const { text, html } = ownerEmailShell(
    client,
    'A lead wrote again',
    [...leadRows(client, lead).filter(([k]) => k !== 'Message'), ['New message', clip(newMessage, 1000) ?? '(empty)']],
    ['They are already in your lead list, so no new follow-ups were started.'],
    leadLink(baseUrl, lead),
    'Open this lead',
  );
  return { subject: `Lead wrote again: ${lead.name ?? lead.ref} [${lead.ref}] - ${client.businessName}`, text, html };
}

/** A follow-up is due, but we can't text for this client yet and the lead gave no email. */
export function ownerFollowUpDueEmail(client: ClientConfig, lead: LeadRecord, baseUrl: string, reason: string): Email {
  const why =
    reason === 'not_registered' ? 'texting is not switched on for this business yet' : 'our text could not be sent';
  const { text, html } = ownerEmailShell(
    client,
    'Time to follow up with a lead',
    leadRows(client, lead),
    [`A follow-up was due, but ${why}, and we have no email address for them. Please call them.`],
    leadLink(baseUrl, lead),
    'Open this lead',
  );
  return { subject: `Follow up with ${lead.name ?? lead.ref} [${lead.ref}] - ${client.businessName}`, text, html };
}

/** The lead answered one of our emails. */
export function ownerLeadEmailReply(client: ClientConfig, lead: LeadRecord, baseUrl: string, reply: string): Email {
  const { text, html } = ownerEmailShell(
    client,
    'A lead replied by email',
    [...leadRows(client, lead).filter(([k]) => k !== 'Message'), ['Their reply', clip(reply, 2000) ?? '(empty)']],
    ['Follow-ups have stopped. Please get back to them.'],
    leadLink(baseUrl, lead),
    'Open this lead',
  );
  return { subject: `Reply from ${lead.name ?? lead.ref} [${lead.ref}] - ${client.businessName}`, text, html };
}

export function ownerLeadEmailReplySms(client: ClientConfig, lead: LeadRecord, reply: string): string {
  return compliantSms(
    `${client.businessName}: ${lead.name ?? 'A lead'} [${lead.ref}] replied by email:\n"${clip(reply, 200)}"\nFollow-ups stopped. Please get back to them.`,
    client.businessName,
  );
}

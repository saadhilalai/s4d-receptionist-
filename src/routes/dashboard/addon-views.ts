/** Dashboard pages for the add-ons: Leads and Reviews. Server-rendered, no JavaScript. */
import type { ClientConfig } from '../../config/types';
import { reviewNotSentReason } from '../../core/review-messages';
import { formatPhone } from '../../lib/phone';
import { formatLocal } from '../../lib/time';
import { escapeXml as esc } from '../../lib/xml';
import type { LeadRecord, LeadStatus, MessageRecord, ReviewRequest } from '../../store/types';
import { deliveryLabel, headerBar, type Nav, page } from './views';

const TZ = 'America/Chicago';

/** What just happened, shown once after a button press. Fixed sentences only (nothing from the address bar is shown). */
export const NOTES: Record<string, string> = {
  sent: 'Review request sent.',
  waiting_for_morning: "It's outside texting hours, so the review request goes out in the morning.",
  not_sent: 'The review request could NOT be texted. See the reason in the list (we emailed you the wording).',
  recently_asked: "This customer was already asked for a review in the last 30 days, so we didn't ask again.",
  invalid_number: "That doesn't look like a valid US mobile number, so nothing was sent.",
  not_enabled: 'Review requests are not switched on for this business.',
  need_ok: 'Please tick the box to confirm the customer knows we will text them.',
  booked: 'Marked booked. Follow-ups stopped.',
  done: 'Marked done. Follow-ups stopped.',
};

function noteBox(code: string | null | undefined): string {
  const text = code ? NOTES[code] : undefined;
  if (!text) return '';
  const good = code === 'sent' || code === 'booked' || code === 'done' || code === 'waiting_for_morning';
  return `<div class="flag"${good ? ' style="background:var(--green-bg);color:var(--green)"' : ''}>${esc(text)}</div>`;
}

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

export interface ReviewStats {
  sent: number;
  tapped: number;
  reminded: number;
}

export function reviewStats(requests: ReviewRequest[]): ReviewStats {
  return {
    sent: requests.filter((r) => r.sentAt).length,
    tapped: requests.filter((r) => r.firstTappedAt).length,
    reminded: requests.filter((r) => r.reminderSentAt).length,
  };
}

function requestCell(r: ReviewRequest, tz: string): string {
  if (r.status === 'sent' && r.sentAt) return `<span class="b b-yes">Sent</span> ${esc(formatLocal(r.sentAt, tz))}`;
  if (r.status === 'not_sent') return `<span class="b b-urgent">Not sent</span> ${esc(reviewNotSentReason(r.notSentReason))}`;
  return `<span class="b b-no">Waiting</span>${r.nextActionAt ? ` goes out ${esc(formatLocal(r.nextActionAt, tz))}` : ''}`;
}

function tappedCell(r: ReviewRequest, tz: string): string {
  if (r.firstTappedAt) return `<span class="b b-yes">Tapped</span> ${esc(formatLocal(r.firstTappedAt, tz))}`;
  return r.status === 'sent' ? '<span class="b b-no">Not yet</span>' : '<span class="b b-no">-</span>';
}

function reminderCell(r: ReviewRequest, tz: string): string {
  if (r.reminderSentAt) return `<span class="b b-contacted">Reminder sent</span> ${esc(formatLocal(r.reminderSentAt, tz))}`;
  if (r.reminderAttemptedAt) return '<span class="b b-no">Not sent</span> they opted out';
  if (r.status !== 'sent') return '<span class="b b-no">-</span>';
  if (r.firstTappedAt) return '<span class="b b-no">Not needed</span>';
  if (r.nextActionAt) return `<span class="b b-no">Due</span> ${esc(formatLocal(r.nextActionAt, tz))}`;
  return '<span class="b b-no">None</span>';
}

export function reviewsPage(opts: {
  testMode: boolean;
  scopeLabel: string;
  nav: Nav;
  requests: ReviewRequest[];
  clients: Map<string, ClientConfig>;
  showClient: boolean;
  /** Clients with Review Requests on (for the "job done" form), with each one's private form link. */
  enabled: Array<{ client: ClientConfig; formUrl: string }>;
  note?: string | null;
}): string {
  const { requests, clients } = opts;
  const s = reviewStats(requests);
  const rate = s.sent ? `${Math.round((s.tapped / s.sent) * 100)}%` : '-';

  const rows = requests.length
    ? requests
        .map((r) => {
          const client = clients.get(r.clientId);
          const tz = client?.timeZone ?? TZ;
          return `<div class="row r3">
<div class="info"><div class="caller">${esc(r.customerName ?? formatPhone(r.customerPhone))}</div><div class="when">${esc(formatPhone(r.customerPhone))}${
            opts.showClient && client ? ` - ${esc(client.businessName)}` : ''
          }</div></div>
<div class="cell"><small>Request</small>${requestCell(r, tz)}</div>
<div class="cell"><small>Link</small>${tappedCell(r, tz)}</div>
<div class="cell"><small>Reminder</small>${reminderCell(r, tz)}</div></div>`;
        })
        .join('')
    : '<div class="empty">No review requests yet. Mark a job done to send the first one.</div>';

  const form = opts.enabled.length
    ? `<div class="card"><h2>Job done? Ask for a review</h2>
<form method="post" action="/dashboard/reviews/new">
${
  opts.enabled.length > 1
    ? `<label for="c">Business</label><select id="c" name="client">${opts.enabled.map((e) => `<option value="${esc(e.client.id)}">${esc(e.client.businessName)}</option>`).join('')}</select>`
    : `<input type="hidden" name="client" value="${esc(opts.enabled[0]!.client.id)}">`
}
<label for="n">Customer's first name</label><input id="n" name="name" type="text" maxlength="80" autocomplete="off">
<label for="p">Customer's mobile number</label><input id="p" name="phone" type="tel" required autocomplete="off" placeholder="(713) 555-0123">
<label class="check"><input type="checkbox" name="ok" value="yes" required> The customer knows we'll text them.</label>
<button class="btn primary" type="submit">Send review request</button></form>
<p class="note">Every customer gets the same request and the same link. Mark every finished job, not only the happy ones: Google does not allow asking only happy customers.</p>
${opts.enabled
  .map(
    (e) =>
      `<p class="note" style="margin-bottom:0">Job-done form for ${esc(e.client.businessName)} (save it to your phone's home screen; no login needed):</p><span class="copy">${esc(e.formUrl)}</span>`,
  )
  .join('')}
<p class="note">You can also text DONE and a call's 4-letter code to your assistant number, or press "Job done" on any call.</p></div>`
    : '';

  const body = `${noteBox(opts.note)}<div class="stats"><div class="stat"><b>${s.sent}</b><span>Requests sent</span></div>
<div class="stat"><b>${s.tapped}</b><span>Tapped the link</span></div><div class="stat"><b>${rate}</b><span>Tap rate</span></div>
<div class="stat"><b>${s.reminded}</b><span>Reminders sent</span></div></div>
<p class="note">"Tapped" means they opened the link to your Google review page. We can't see whether they went on to post a review: only Google knows that. Check your Google Business Profile for new reviews.</p>
${form}<div class="list">${rows}</div>`;
  return page('Reviews - Never Miss a Job', body, { testMode: opts.testMode, header: headerBar(opts.scopeLabel, opts.nav) });
}

// ---------------------------------------------------------------------------
// Leads
// ---------------------------------------------------------------------------

export const LEAD_STATUS_LABEL: Record<LeadStatus, string> = {
  new: 'New',
  contacted: 'Contacted',
  replied: 'Replied',
  booked: 'Booked',
  stopped: 'Stopped',
};

function leadBadge(l: LeadRecord): string {
  const extra = l.status === 'stopped' ? (l.stopReason === 'opted_out' ? ' (opted out)' : ' (marked done)') : '';
  return `<span class="b b-${l.status}">${LEAD_STATUS_LABEL[l.status]}${extra}</span>`;
}

function leadName(l: LeadRecord): string {
  return l.name ?? (l.phone ? formatPhone(l.phone) : (l.email ?? 'No details'));
}

function nextStep(l: LeadRecord, tz: string): string {
  if (l.holdNote) return l.holdNote;
  if (l.status === 'replied') return 'They replied. Follow-ups stopped. Get back to them.';
  if (l.status === 'booked') return 'Booked. Follow-ups stopped.';
  if (l.status === 'stopped') return 'Follow-ups stopped.';
  if (l.nextActionAt) return `Next ${l.touches === 0 ? 'message' : 'follow-up'}: ${formatLocal(l.nextActionAt, tz)}`;
  if (!l.phone && !l.email) return 'No phone or email given: nothing can be sent.';
  return 'All follow-ups sent. No reply yet.';
}

export function leadsPage(opts: {
  testMode: boolean;
  scopeLabel: string;
  nav: Nav;
  leads: LeadRecord[];
  clients: Map<string, ClientConfig>;
  showClient: boolean;
  status: LeadStatus | 'any';
  counts: Record<LeadStatus, number>;
  /** How to send leads in, per client with Lead Follow-Up on. */
  setup: Array<{ client: ClientConfig; webhookUrl: string; inbox: string | null }>;
}): string {
  const chips = (['any', 'new', 'contacted', 'replied', 'booked', 'stopped'] as const)
    .map(
      (v) =>
        `<a class="chip${opts.status === v ? ' on' : ''}" href="/dashboard/leads${v === 'any' ? '' : `?status=${v}`}">${v === 'any' ? 'All' : `${LEAD_STATUS_LABEL[v]} (${opts.counts[v]})`}</a>`,
    )
    .join('');
  const rows = opts.leads.length
    ? opts.leads
        .map((l) => {
          const client = opts.clients.get(l.clientId);
          const tz = client?.timeZone ?? TZ;
          return `<a class="row${l.status === 'replied' ? ' urgent' : ''}" href="/dashboard/leads/${esc(l.id)}">
<div class="when">${esc(formatLocal(l.createdAt, tz))}${opts.showClient && client ? `<br>${esc(client.businessName)}` : ''}</div>
<div class="info"><div class="caller">${esc(leadName(l))} <span class="when">[${esc(l.ref)}]</span></div><div class="need">${esc(l.message ?? '')}</div></div>
<div class="badges">${leadBadge(l)}</div></a>`;
        })
        .join('')
    : '<div class="empty">No leads here yet.</div>';

  const c = opts.counts;
  const setup = opts.setup.length
    ? `<div class="card"><h2>How leads get in</h2>${opts.setup
        .map(
          (s) => `<p style="margin:0"><b>${esc(s.client.businessName)}</b></p>
<p class="note" style="margin:6px 0 0">Website form: set the form to send (POST) to this address.</p><span class="copy">${esc(s.webhookUrl)}</span>
${
  s.inbox
    ? `<p class="note" style="margin:0">Or forward lead emails to:</p><span class="copy">${esc(s.inbox)}</span>`
    : '<p class="note">Email forwarding is not set up yet (see SETUP.md, "Lead emails").</p>'
}`,
        )
        .join('')}</div>`
    : '';

  const body = `<div class="stats"><div class="stat"><b>${c.new + c.contacted}</b><span>Being followed up</span></div>
<div class="stat"><b>${c.replied}</b><span>Replied: get back to them</span></div><div class="stat"><b>${c.booked}</b><span>Booked</span></div>
<div class="stat"><b>${c.stopped}</b><span>Stopped</span></div></div>
<div class="filters">${chips}</div><div class="list">${rows}</div><div style="height:12px"></div>${setup}`;
  return page('Leads - Never Miss a Job', body, { testMode: opts.testMode, header: headerBar(opts.scopeLabel, opts.nav) });
}

function messageLabel(m: MessageRecord): string {
  if (m.direction === 'in') {
    if (m.purpose === 'lead_inquiry') return m.channel === 'email' ? 'Their email (forwarded lead)' : 'Website form';
    return m.channel === 'email' ? 'Their email reply' : 'Their text';
  }
  if (m.channel === 'email') return m.delivery === 'sent' ? 'Our email - Sent' : m.delivery === 'failed' ? 'Our email - NOT delivered' : 'Our email - Not sent: emails are only being recorded';
  return `Our text - ${deliveryLabel(m.delivery)}`;
}

export function leadDetailPage(opts: {
  testMode: boolean;
  scopeLabel: string;
  nav: Nav;
  lead: LeadRecord;
  client: ClientConfig;
  messages: MessageRecord[];
  canRequestReview: boolean;
  note?: string | null;
}): string {
  const { lead: l, client, messages } = opts;
  const tz = client.timeZone;
  const rows: Array<[string, string]> = [
    ['Came in', `${formatLocal(l.createdAt, tz)}, from the ${l.source === 'email' ? 'forwarded email' : 'website form'}`],
    ['Business', client.businessName],
    ['Phone', l.phone ? formatPhone(l.phone) : 'Not given (no texts are sent)'],
    ['Email', l.email ?? 'Not given'],
  ];
  if (l.message) rows.push(['Message', l.message]);
  rows.push(['What happens next', nextStep(l, tz)]);
  rows.push(['Follow-up schedule', client.leadFollowUp.followUpDays.length ? client.leadFollowUp.followUpDays.map((d) => `Day ${d}`).join(', ') : 'None']);
  rows.push(['Reference', l.ref]);

  const open = l.status === 'new' || l.status === 'contacted' || l.status === 'replied';
  const post = (action: string, label: string, primary = false) =>
    `<form method="post" action="/dashboard/leads/${esc(l.id)}/${action}" style="display:inline"><button class="btn${primary ? ' primary' : ''}" type="submit">${label}</button></form>`;
  const actions = [
    l.phone ? `<a class="btn primary" href="tel:${esc(l.phone)}">Call ${esc(formatPhone(l.phone))}</a>` : '',
    l.email ? `<a class="btn" href="mailto:${esc(l.email)}">Email</a>` : '',
    l.status !== 'booked' && l.stopReason !== 'opted_out' ? post('booked', 'Booked') : '',
    open ? post('done', 'Done: stop follow-ups') : '',
    opts.canRequestReview && l.phone && l.stopReason !== 'opted_out' ? post('job-done', 'Job done: send review request') : '',
  ].join('');

  const chat = messages.length
    ? `<div class="chat">${messages
        .map(
          (m) =>
            `<div class="msg ${m.direction}"><small>${esc(messageLabel(m))} - ${esc(formatLocal(m.createdAt, tz))}</small>${esc(m.body)}</div>`,
        )
        .join('')}</div>`
    : '<p class="empty" style="padding:8px">Nothing yet.</p>';

  const body = `<p><a href="/dashboard/leads">&larr; All leads</a></p>${noteBox(opts.note)}
<div class="card"><h1>${esc(leadName(l))}</h1><div class="badges" style="justify-content:flex-start">${leadBadge(l)}</div>
<div class="actions">${actions}</div></div>
<div class="card"><h2>Details</h2><dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>
<div class="card"><h2>Conversation</h2>${chat}</div>`;
  return page(`${leadName(l)} - Never Miss a Job`, body, { testMode: opts.testMode, header: headerBar(opts.scopeLabel, opts.nav) });
}

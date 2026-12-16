/** Server-rendered HTML for the dashboard. No JavaScript needed; works on any phone. */
import type { ClientConfig } from '../../config/types';
import { MISSED_REASON_TEXT } from '../../core/summary';
import { formatPhone } from '../../lib/phone';
import { formatLocal } from '../../lib/time';
import { escapeXml as esc } from '../../lib/xml';
import type { CallRecord, CallStatus, MessageRecord } from '../../store/types';

const CSS = `
:root{--ink:#1b2430;--muted:#5b6675;--line:#e3e7ec;--bg:#f5f7f9;--card:#fff;--brand:#1d4ed8;--brand-ink:#fff;
--red:#b42318;--red-bg:#fde8e6;--amber:#8a4b00;--amber-bg:#fff4dd;--green:#116a3c;--green-bg:#e3f6ea;--blue-bg:#e7efff}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:var(--ink);background:var(--bg)}
a{color:var(--brand)}header{background:var(--card);border-bottom:1px solid var(--line);padding:12px 16px;display:flex;gap:12px;align-items:center;justify-content:space-between;position:sticky;top:0;z-index:1}
header .brand{font-weight:700}header .who{color:var(--muted);font-size:13px}main{max-width:980px;margin:0 auto;padding:16px}
.test{background:var(--amber-bg);color:var(--amber);text-align:center;padding:6px;font-size:13px;font-weight:600}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:12px}.stat{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
.stat b{display:block;font-size:22px}.stat span{color:var(--muted);font-size:12px}
.filters{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 12px}.chip{padding:6px 12px;border-radius:999px;border:1px solid var(--line);background:var(--card);text-decoration:none;color:var(--ink);font-size:13px}
.chip.on{background:var(--ink);color:#fff;border-color:var(--ink)}
.list{display:flex;flex-direction:column;gap:8px}.row{display:grid;grid-template-columns:150px minmax(0,1fr) auto;gap:12px;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px;text-decoration:none;color:inherit}
.row:hover{border-color:#b8c2cf}.info{min-width:0}.row.urgent{border-left:4px solid var(--red)}.when{color:var(--muted);font-size:13px}.caller{font-weight:600}.need{color:var(--muted);font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.badges{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}.b{font-size:12px;font-weight:600;padding:2px 8px;border-radius:999px;white-space:nowrap}
.b-missed{background:var(--amber-bg);color:var(--amber)}.b-ai{background:var(--blue-bg);color:var(--brand)}.b-owner{background:#eef0f3;color:var(--muted)}
.b-urgent{background:var(--red-bg);color:var(--red)}.b-new{background:#eef0f3;color:var(--ink)}.b-called_back{background:var(--blue-bg);color:var(--brand)}.b-booked{background:var(--green-bg);color:var(--green)}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin-bottom:12px}h1{font-size:22px;margin:0 0 4px}h2{font-size:15px;margin:0 0 10px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
dl{display:grid;grid-template-columns:160px 1fr;gap:8px 12px;margin:0}dt{color:var(--muted)}dd{margin:0}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.btn{display:inline-block;padding:9px 14px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink);font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.btn.primary{background:var(--brand);border-color:var(--brand);color:var(--brand-ink)}.btn.on{background:var(--ink);color:#fff;border-color:var(--ink)}
.flag{background:var(--amber-bg);color:var(--amber);border-radius:8px;padding:10px 12px;margin-bottom:8px}.alert{background:var(--red-bg);color:var(--red);border-radius:8px;padding:10px 12px;margin-bottom:12px;font-weight:600}
.chat{display:flex;flex-direction:column;gap:6px}.msg{max-width:80%;padding:8px 12px;border-radius:12px;white-space:pre-wrap}.msg small{display:block;font-size:11px;opacity:.7;margin-bottom:2px}
.msg.assistant,.msg.out{background:#eef0f3;align-self:flex-start}.msg.caller,.msg.in{background:var(--blue-bg);align-self:flex-end}
.empty{color:var(--muted);text-align:center;padding:32px}.login{max-width:360px;margin:12vh auto;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:24px}
input[type=password],input[type=text],input[type=tel],select{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:8px;font:inherit;margin:8px 0 12px;background:#fff}.err{color:var(--red);font-size:14px}
label.check{display:flex;gap:8px;align-items:flex-start;margin:4px 0 14px;font-size:14px}label.check input{margin-top:3px}
nav.tabs{display:flex;gap:4px;background:var(--card);border-bottom:1px solid var(--line);padding:0 12px;overflow-x:auto}nav.tabs a{padding:10px 12px;text-decoration:none;color:var(--muted);font-weight:600;border-bottom:3px solid transparent;white-space:nowrap}
nav.tabs a.on{color:var(--ink);border-bottom-color:var(--brand)}.b-contacted{background:var(--blue-bg);color:var(--brand)}.b-replied{background:var(--amber-bg);color:var(--amber)}.b-stopped{background:#eef0f3;color:var(--muted)}
.b-yes{background:var(--green-bg);color:var(--green)}.b-no{background:#eef0f3;color:var(--muted)}.note{color:var(--muted);font-size:13px}.copy{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px;word-break:break-all;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:6px 8px;display:block;margin:4px 0 10px}
.row.r3{grid-template-columns:minmax(0,1.2fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)}.cell small{display:block;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.04em}
@media (max-width:640px){.stats{grid-template-columns:repeat(2,1fr)}.row,.row.r3{grid-template-columns:minmax(0,1fr);gap:4px}.badges{justify-content:flex-start}dl{grid-template-columns:1fr}dt{font-size:12px;margin-top:6px}}
`;

export function page(title: string, body: string, opts: { testMode: boolean; header?: string }): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${CSS}</style></head><body>
${opts.testMode ? '<div class="test">TEST MODE: no real texts, emails or AI calls are being sent.</div>' : ''}
${opts.header ?? ''}<main>${body}</main></body></html>`;
}

/** Which add-on tabs to show, and which page we're on. Leave out for a calls-only dashboard. */
export interface Nav {
  active: 'calls' | 'leads' | 'reviews';
  leads: boolean;
  reviews: boolean;
}

export function headerBar(scopeLabel: string, nav?: Nav): string {
  const tab = (key: Nav['active'], href: string, label: string) => `<a class="${nav?.active === key ? 'on' : ''}" href="${href}">${label}</a>`;
  const tabs =
    nav && (nav.leads || nav.reviews)
      ? `<nav class="tabs">${tab('calls', '/dashboard', 'Calls')}${nav.leads ? tab('leads', '/dashboard/leads', 'Leads') : ''}${
          nav.reviews ? tab('reviews', '/dashboard/reviews', 'Reviews') : ''
        }</nav>`
      : '';
  return `<header><div><div class="brand">Never Miss a Job</div><div class="who">${esc(scopeLabel)}</div></div>
<form method="post" action="/dashboard/logout"><button class="btn" type="submit">Log out</button></form></header>${tabs}`;
}

export function loginPage(opts: { testMode: boolean; error?: string; next: string; disabled?: string }): string {
  const body = opts.disabled
    ? `<div class="login"><h1>Dashboard is off</h1><p>${esc(opts.disabled)}</p></div>`
    : `<form class="login" method="post" action="/dashboard/login">
<h1>Never Miss a Job</h1><p style="color:var(--muted);margin-top:0">Calls, missed calls and messages.</p>
${opts.error ? `<p class="err">${esc(opts.error)}</p>` : ''}
<label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
<input type="hidden" name="next" value="${esc(opts.next)}"><button class="btn primary" style="width:100%" type="submit">Log in</button></form>`;
  return page('Log in - Never Miss a Job', body, { testMode: opts.testMode });
}

function outcomeBadge(c: CallRecord): string {
  if (c.outcome === 'missed') return '<span class="b b-missed">Missed</span>';
  if (c.outcome === 'ai_answered') return '<span class="b b-ai">Answered by assistant</span>';
  if (c.outcome === 'owner_answered') return '<span class="b b-owner">You answered</span>';
  return '<span class="b b-owner">In progress</span>';
}

function urgentBadge(c: CallRecord): string {
  if (c.urgency === 'safety') return '<span class="b b-urgent">SAFETY</span>';
  if (c.urgency === 'urgent') return '<span class="b b-urgent">URGENT</span>';
  return '';
}

const STATUS_LABEL: Record<CallStatus, string> = { new: 'New', called_back: 'Called back', booked: 'Booked' };

function statusBadge(c: CallRecord): string {
  return `<span class="b b-${c.status}">${STATUS_LABEL[c.status]}</span>`;
}

export interface ListFilters {
  view: 'all' | 'answered' | 'missed' | 'urgent' | 'open';
  client: string;
}

export function listPage(opts: {
  testMode: boolean;
  scopeLabel: string;
  calls: CallRecord[];
  clients: Map<string, ClientConfig>;
  showClient: boolean;
  filters: ListFilters;
  stats: { today: number; missedToday: number; urgentOpen: number; open: number };
  nav?: Nav;
}): string {
  const { calls, clients, filters } = opts;
  const q = (view: string) => `/dashboard?view=${view}${filters.client ? `&client=${encodeURIComponent(filters.client)}` : ''}`;
  const chips = (
    [
      ['all', 'All'],
      ['open', 'Needs a call back'],
      ['answered', 'Answered'],
      ['missed', 'Missed'],
      ['urgent', 'Urgent'],
    ] as const
  )
    .map(([v, label]) => `<a class="chip${filters.view === v ? ' on' : ''}" href="${q(v)}">${label}</a>`)
    .join('');
  const clientChips = opts.showClient
    ? `<div class="filters"><a class="chip${!filters.client ? ' on' : ''}" href="/dashboard?view=${filters.view}">All clients</a>${[...clients.values()]
        .map(
          (c) =>
            `<a class="chip${filters.client === c.id ? ' on' : ''}" href="/dashboard?view=${filters.view}&client=${encodeURIComponent(c.id)}">${esc(c.businessName)}</a>`,
        )
        .join('')}</div>`
    : '';

  const rows = calls.length
    ? calls
        .map((c) => {
          const client = clients.get(c.clientId);
          const tz = client?.timeZone ?? 'America/Chicago';
          const who = c.callerName ?? formatPhone(c.callbackNumber ?? c.callerNumber);
          const need = c.need ?? (c.outcome === 'missed' && c.missedReason ? MISSED_REASON_TEXT[c.missedReason] : '');
          return `<a class="row${c.urgency !== 'none' ? ' urgent' : ''}" href="/dashboard/calls/${esc(c.id)}">
<div class="when">${esc(formatLocal(c.startedAt, tz))}${opts.showClient && client ? `<br>${esc(client.businessName)}` : ''}</div>
<div class="info"><div class="caller">${esc(who)} <span class="when">[${esc(c.ref)}]</span></div><div class="need">${esc(need ?? '')}</div></div>
<div class="badges">${urgentBadge(c)}${outcomeBadge(c)}${statusBadge(c)}</div></a>`;
        })
        .join('')
    : '<div class="empty">No calls here yet.</div>';

  const s = opts.stats;
  const body = `<div class="stats"><div class="stat"><b>${s.today}</b><span>Calls today</span></div>
<div class="stat"><b>${s.missedToday}</b><span>Missed today</span></div><div class="stat"><b>${s.open}</b><span>Need a call back</span></div>
<div class="stat"><b>${s.urgentOpen}</b><span>Urgent, not called back</span></div></div>
${clientChips}<div class="filters">${chips}</div><div class="list">${rows}</div>`;
  return page('Calls - Never Miss a Job', body, { testMode: opts.testMode, header: headerBar(opts.scopeLabel, opts.nav) });
}

/** A text's delivery status in plain English ("logged" and held texts never reached a phone). */
export function deliveryLabel(delivery: string): string {
  if (delivery === 'logged') return 'Not sent: texts are only being recorded';
  if (delivery.startsWith('not sent')) return `Not sent: ${delivery.replace(/^not sent:\s*/, '')}`;
  if (delivery === 'failed' || delivery === 'undelivered') return `NOT delivered (${delivery})`;
  return `Sent (${delivery})`;
}

export function detailPage(opts: {
  testMode: boolean;
  scopeLabel: string;
  call: CallRecord;
  client: ClientConfig;
  messages: MessageRecord[];
  saved?: boolean;
  nav?: Nav;
  /** Add-on: show the "Job done" button (the client has Review Requests on). */
  canRequestReview?: boolean;
  /** One line about what just happened with a review request. */
  reviewNote?: string;
}): string {
  const { call: c, client, messages } = opts;
  const tz = client.timeZone;
  const number = c.callbackNumber ?? c.callerNumber;
  const rows: Array<[string, string]> = [
    ['When', formatLocal(c.startedAt, tz)],
    ['Business', client.businessName],
    ['Caller ID', formatPhone(c.callerNumber)],
  ];
  if (c.callbackNumber && c.callbackNumber !== c.callerNumber) rows.push(['Callback number', formatPhone(c.callbackNumber)]);
  if (c.serviceAddress) rows.push(['Address', c.serviceAddress]);
  if (c.need) rows.push(['What they need', c.need]);
  if (c.preferredTime) rows.push(['Preferred time', `${c.preferredTime} (not confirmed yet)`]);
  if (c.outcome === 'missed' && c.missedReason) rows.push(['Missed because', MISSED_REASON_TEXT[c.missedReason]]);
  if (c.durationSec !== null) rows.push(['Length', `${Math.floor(c.durationSec / 60)} min ${c.durationSec % 60} sec`]);
  rows.push(['Reference', c.ref]);

  const statusButtons = (['new', 'called_back', 'booked'] as const)
    .map(
      (s) => `<form method="post" action="/dashboard/calls/${esc(c.id)}/status" style="display:inline">
<input type="hidden" name="status" value="${s}"><button class="btn${c.status === s ? ' on' : ''}" type="submit">${STATUS_LABEL[s]}</button></form>`,
    )
    .join('');

  const transcript = c.transcript.length
    ? `<div class="chat">${c.transcript
        .map((t) => `<div class="msg ${t.role}"><small>${t.role === 'assistant' ? 'Assistant' : 'Caller'}</small>${esc(t.text)}</div>`)
        .join('')}</div>`
    : '<p class="empty" style="padding:8px">No transcript for this call.</p>';

  const texts = messages.length
    ? `<div class="card"><h2>Texts with this caller</h2><div class="chat">${messages
        .map(
          (m) =>
            `<div class="msg ${m.direction}"><small>${m.direction === 'out' ? esc(deliveryLabel(m.delivery)) : 'Received'} - ${esc(formatLocal(m.createdAt, tz))}</small>${esc(m.body)}</div>`,
        )
        .join('')}</div></div>`
    : '';

  const body = `<p><a href="/dashboard">&larr; All calls</a></p>
${opts.saved ? '<div class="flag" style="background:var(--green-bg);color:var(--green)">Saved.</div>' : ''}
${opts.reviewNote ? `<div class="flag" style="background:var(--blue-bg);color:var(--brand)">${esc(opts.reviewNote)}</div>` : ''}
${c.urgency === 'safety' ? `<div class="alert">SAFETY HAZARD: ${esc(c.urgentReason ?? '')}. The caller was told to get safe and call 911 / the gas company first.</div>` : ''}
${c.urgency === 'urgent' ? `<div class="alert">URGENT: ${esc(c.urgentReason ?? '')}</div>` : ''}
<div class="card"><h1>${esc(c.callerName ?? formatPhone(number))}</h1><div class="badges" style="justify-content:flex-start">${outcomeBadge(c)}${statusBadge(c)}</div>
<div class="actions">${number ? `<a class="btn primary" href="tel:${esc(number)}">Call ${esc(formatPhone(number))}</a>` : ''}${statusButtons}</div>
${
  opts.canRequestReview && number
    ? `<form method="post" action="/dashboard/calls/${esc(c.id)}/job-done" class="actions"><button class="btn" type="submit">Job done: send review request</button></form>
<p class="note" style="margin:6px 0 0">Sends this customer one text asking for a Google review. Mark every finished job, not only the happy ones.</p>`
    : ''
}</div>
${c.reviewFlags.map((f) => `<div class="flag">${esc(f)}</div>`).join('')}
<div class="card"><h2>Details</h2><dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>
${c.summary ? `<div class="card"><h2>Summary</h2><p style="margin:0">${esc(c.summary)}</p></div>` : ''}
<div class="card"><h2>Transcript</h2>${transcript}${c.recordingUrl ? `<p><a href="${esc(c.recordingUrl)}" rel="noreferrer" target="_blank">Listen to the recording</a> (kept by the AI provider)</p>` : ''}</div>
${texts}`;
  return page(`${c.callerName ?? 'Call'} - Never Miss a Job`, body, { testMode: opts.testMode, header: headerBar(opts.scopeLabel, opts.nav) });
}

/**
 * Public addresses for the two add-ons (no dashboard login; each is protected by its own code):
 *
 *   GET  /r/<token>                 Review short link: counts the tap, then sends the customer to
 *                                   the business's Google review page. One destination for everyone.
 *   POST /leads/<client-id>/<code>  Lead webhook: a website form posts a new lead here.
 *   GET/POST /done/<client-id>/<code>   The owner's "job done" form (sends a review request).
 *   GET/POST /l/stop/<lead-id>.<code>   "Stop these emails" link in emails to leads.
 */
import type { ClientRegistry } from '../config/registry';
import { isValidLinkCode } from '../lib/links';
import type { Logger } from '../lib/log';
import { escapeXml as esc } from '../lib/xml';
import type { LeadInput, LeadService } from '../services/leads';
import { jobDoneMessage, type ReviewService } from '../services/reviews';
import type { Settings } from '../settings';
import { page } from './dashboard/views';

export interface AddonRouteDeps {
  settings: Settings;
  clients: ClientRegistry;
  log: Logger;
  reviews: ReviewService;
  leads: LeadService;
  defer: (p: Promise<unknown>) => void;
}

const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const MAX_FORM_BYTES = 64 * 1024;

function html(body: string, status = 200): Response {
  return new Response(body, { status, headers: PAGE_HEADERS });
}

function simplePage(title: string, inner: string, testMode: boolean, status = 200): Response {
  return html(page(title, `<div class="login">${inner}</div>`, { testMode }), status);
}

/** Link-preview robots (messaging apps, carriers, scanners) open links too. They aren't the customer. */
const ROBOT_AGENT =
  /bot|crawl|spider|preview|scan|monitor|fetch|curl|wget|python|java\/|okhttp|go-http|facebookexternalhit|whatsapp|telegram|slack|discord|skype|twitter|linkedin|pinterest|google-safety|bitly|headless|lighthouse/i;

export function isRobotAgent(userAgent: string | null): boolean {
  return !userAgent || ROBOT_AGENT.test(userAgent);
}

// ---------------------------------------------------------------------------
// Reading whatever a website form sends
// ---------------------------------------------------------------------------

const FIELD_NAMES: Record<'name' | 'first' | 'last' | 'phone' | 'email' | 'message' | 'service', string[]> = {
  name: ['name', 'fullname', 'yourname', 'customername', 'contactname', 'leadname'],
  first: ['firstname', 'fname', 'first'],
  last: ['lastname', 'lname', 'last', 'surname'],
  phone: ['phone', 'phonenumber', 'tel', 'telephone', 'mobile', 'mobilephone', 'cell', 'cellphone', 'yourphone', 'contactnumber', 'yourtel'],
  email: ['email', 'emailaddress', 'youremail', 'mail', 'contactemail'],
  message: ['message', 'yourmessage', 'comments', 'comment', 'details', 'description', 'question', 'inquiry', 'enquiry', 'notes', 'msg', 'howcanwehelp', 'howcanwehelpyou', 'body', 'text'],
  service: ['service', 'serviceneeded', 'servicerequested', 'servicetype', 'subject', 'yoursubject', 'project'],
};
const HONEYPOTS = ['gotcha', 'honey', 'honeypot', 'hp', 'website2', 'leaveblank'];

function normalKey(k: string): string {
  // Elementor sends "fields[name][value]"; Contact Form 7 sends "your-name".
  const inner = /^fields\[([^\]]+)\]\[value\]$/i.exec(k)?.[1] ?? k;
  return inner.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Turns any form's fields into a lead. Returns null for spam caught by a hidden "honeypot" field. */
export function leadFromFields(fields: Record<string, unknown>): Omit<LeadInput, 'source'> | null {
  const flat = new Map<string, string>();
  const add = (obj: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(obj)) {
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
        if (['data', 'fields', 'form', 'formdata', 'payload', 'submission'].includes(normalKey(k))) add(v as Record<string, unknown>);
        continue;
      }
      if (typeof v !== 'string' && typeof v !== 'number') continue;
      const key = normalKey(k);
      if (!flat.has(key)) flat.set(key, String(v).trim());
    }
  };
  add(fields);
  if (HONEYPOTS.some((h) => flat.get(h))) return null;
  const pick = (names: string[]) => {
    for (const n of names) {
      const v = flat.get(n);
      if (v) return v;
    }
    return null;
  };
  const name = pick(FIELD_NAMES.name) ?? ([pick(FIELD_NAMES.first), pick(FIELD_NAMES.last)].filter(Boolean).join(' ') || null);
  const service = pick(FIELD_NAMES.service);
  const message = pick(FIELD_NAMES.message);
  return {
    name,
    phone: pick(FIELD_NAMES.phone),
    email: pick(FIELD_NAMES.email),
    message: service && message ? `${service}: ${message}` : (message ?? service),
  };
}

async function readFields(req: Request): Promise<Record<string, unknown> | null> {
  const type = (req.headers.get('content-type') ?? '').toLowerCase();
  if (Number(req.headers.get('content-length') ?? 0) > MAX_FORM_BYTES) return null;
  try {
    if (type.includes('multipart/form-data')) {
      const out: Record<string, unknown> = {};
      (await req.formData()).forEach((v, k) => {
        if (typeof v === 'string') out[k] = v;
      });
      return out;
    }
    const raw = await req.text();
    if (raw.length > MAX_FORM_BYTES) return null;
    if (type.includes('application/json') || /^\s*\{/.test(raw)) {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    }
    return Object.fromEntries(new URLSearchParams(raw));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------

function jobDonePage(opts: { testMode: boolean; business: string; action: string; note?: string; error?: boolean }): Response {
  const note = opts.note
    ? `<p class="flag" style="${opts.error ? '' : 'background:var(--green-bg);color:var(--green)'}">${esc(opts.note)}</p>`
    : '';
  return simplePage(
    `Job done - ${opts.business}`,
    `<h1>Job done?</h1><p style="color:var(--muted);margin-top:0">${esc(opts.business)}: send the customer a review request.</p>${note}
<form method="post" action="${esc(opts.action)}">
<label for="n">Customer's first name</label><input id="n" name="name" type="text" maxlength="80" autocomplete="off">
<label for="p">Customer's mobile number</label><input id="p" name="phone" type="tel" inputmode="tel" required autocomplete="off" placeholder="(713) 555-0123">
<label class="check"><input type="checkbox" name="ok" value="yes" required> The customer knows we'll text them.</label>
<button class="btn primary" style="width:100%" type="submit">Send review request</button></form>
<p style="color:var(--muted);font-size:13px">Mark every finished job, not just the happy ones: Google requires that everyone is asked the same way.</p>`,
    opts.testMode,
  );
}

export async function handleAddonRoute(req: Request, path: string, d: AddonRouteDeps): Promise<Response | null> {
  const { settings, clients, reviews, leads } = d;

  // ---- Review short link ----
  const tap = /^\/r\/([A-Za-z0-9]{6,16})$/.exec(path);
  if (tap) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    const count = req.method === 'GET' && !isRobotAgent(req.headers.get('user-agent'));
    const destination = await reviews.tap(tap[1]!, count);
    if (!destination) return simplePage('Link not found', '<h1>This link is no longer active</h1><p>Please contact the business directly.</p>', settings.testMode, 404);
    return new Response(null, { status: 302, headers: { Location: destination, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  }

  // ---- Lead webhook ----
  const hook = /^\/leads\/([a-z0-9-]+)\/([0-9a-f]{24})$/.exec(path);
  if (hook) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: CORS });
    const client = clients.get(hook[1]!);
    if (!client || !client.leadFollowUp.enabled || !(await isValidLinkCode(settings.addonsSecret, 'lead-webhook', hook[1]!, hook[2]!))) {
      return new Response('Not found', { status: 404, headers: CORS });
    }
    const wantsJson = /json/i.test(`${req.headers.get('accept') ?? ''} ${req.headers.get('content-type') ?? ''}`);
    const fields = await readFields(req);
    if (!fields) return new Response(JSON.stringify({ ok: false, error: 'Could not read the form' }), { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } });
    const input = leadFromFields(fields);
    // Spam caught by the hidden field gets the same "thanks", and nothing happens.
    if (input && (input.name || input.phone || input.email || input.message)) {
      d.defer(
        leads.newLead(client, { source: 'webhook', ...input }).catch((e) => d.log.error('lead_webhook_failed', { client_id: client.id, error: String(e) })),
      );
    } else if (input) {
      return new Response(JSON.stringify({ ok: false, error: 'No name, phone, email or message found in the form' }), {
        status: 400,
        headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }
    if (wantsJson) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { ...CORS, 'Content-Type': 'application/json' } });
    if (client.leadFollowUp.thankYouUrl) return new Response(null, { status: 303, headers: { ...CORS, Location: client.leadFollowUp.thankYouUrl } });
    return simplePage('Thank you', `<h1>Thank you!</h1><p>${esc(client.businessName)} got your message and will be in touch shortly.</p>`, settings.testMode);
  }

  // ---- Owner's job-done form ----
  const done = /^\/done\/([a-z0-9-]+)\/([0-9a-f]{24})$/.exec(path);
  if (done) {
    const client = clients.get(done[1]!);
    if (!client || !client.reviews.enabled || !(await isValidLinkCode(settings.addonsSecret, 'job-done-form', done[1]!, done[2]!))) {
      return simplePage('Not found', '<h1>Not found</h1>', settings.testMode, 404);
    }
    const base = { testMode: settings.testMode, business: client.businessName, action: path };
    if (req.method === 'GET') return jobDonePage(base);
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const form = new URLSearchParams((await req.text()).slice(0, MAX_FORM_BYTES));
    if (form.get('ok') !== 'yes') return jobDonePage({ ...base, note: 'Please tick the box to confirm the customer knows we will text them.', error: true });
    const name = form.get('name')?.trim() || null;
    const result = await reviews.jobDone(client, { name, phone: form.get('phone'), source: 'form' });
    return jobDonePage({ ...base, note: jobDoneMessage(client, name, result), error: !result.ok || result.outcome === 'not_sent' });
  }

  // ---- "Stop these emails" ----
  const stop = /^\/l\/stop\/([0-9a-f-]{36})\.([0-9a-f]{24})$/.exec(path);
  if (stop) {
    if (req.method === 'GET') {
      // A button, not an automatic stop: email scanners open links, and they shouldn't unsubscribe people.
      return simplePage(
        'Stop emails',
        `<h1>Stop these emails?</h1><form method="post" action="${esc(path)}"><button class="btn primary" style="width:100%" type="submit">Yes, stop emailing me</button></form>`,
        settings.testMode,
      );
    }
    if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
    const res = await leads.stopByEmailLink(stop[1]!, stop[2]!);
    if (res === 'bad_link') return simplePage('Not found', '<h1>Not found</h1>', settings.testMode, 404);
    return simplePage('Done', "<h1>Done</h1><p>You won't get any more of these emails.</p>", settings.testMode);
  }

  return null;
}

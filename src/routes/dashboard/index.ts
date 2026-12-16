import type { AppDeps } from '../../app';
import type { ClientConfig } from '../../config/types';
import { jobDoneFormUrl, leadInboxAddress, leadWebhookUrl } from '../../lib/links';
import type { LeadService } from '../../services/leads';
import type { JobDoneResult, ReviewService } from '../../services/reviews';
import { CALL_STATUSES, type CallFilter, type CallStatus, LEAD_STATUSES, type LeadStatus } from '../../store/types';
import { leadDetailPage, leadsPage, NOTES, reviewsPage } from './addon-views';
import {
  clearSessionCookie,
  createSessionCookie,
  readSession,
  sameOrigin,
  type Scope,
  scopeForPassword,
  sessionSecret,
} from './auth';
import { detailPage, type ListFilters, listPage, loginPage, type Nav } from './views';

type DashDeps = AppDeps;

const SECURITY_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  // Not "no-referrer": with it, browsers send "Origin: null" on form posts and our same-site check
  // (rightly) rejects them, so nobody could log in. "same-origin" still never leaks links to other sites.
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function html(body: string, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { ...SECURITY_HEADERS, ...extra } });
}

function redirect(location: string, extra: Record<string, string> = {}): Response {
  return new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store', ...extra } });
}

function safeNext(next: string | null): string {
  return next && /^\/dashboard(\/|$|\?)/.test(next) ? next : '/dashboard';
}

function visibleClients(d: DashDeps, scope: Scope): ClientConfig[] {
  const all = d.clients.all();
  return scope.kind === 'admin' ? all : all.filter((c) => c.id === scope.clientId);
}

function sameLocalDay(a: Date, b: Date, tz: string): boolean {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  return f.format(a) === f.format(b);
}

/** A review-request result as a short code for the address bar (the page shows a fixed sentence for it). */
function reviewNoteCode(r: JobDoneResult): string {
  return r.ok ? r.outcome : r.reason;
}

export async function handleDashboard(
  req: Request,
  path: string,
  d: DashDeps,
  svc: { reviews: ReviewService; leads: LeadService },
): Promise<Response> {
  const { settings, clock, store } = d;
  const now = clock.now();
  const url = new URL(req.url);

  if (!sessionSecret(settings) || (!settings.dashboard.password && !Object.keys(settings.dashboard.clientPasswords).length)) {
    return html(
      loginPage({ testMode: settings.testMode, next: '/dashboard', disabled: 'Set DASHBOARD_PASSWORD and DASHBOARD_SESSION_SECRET to turn it on.' }),
      503,
    );
  }

  if (path === '/dashboard/login') {
    if (req.method === 'GET') return html(loginPage({ testMode: settings.testMode, next: safeNext(url.searchParams.get('next')) }));
    if (req.method !== 'POST' || !sameOrigin(req, settings.publicBaseUrl)) return html('Forbidden', 403);
    const form = new URLSearchParams(await req.text());
    const scope = scopeForPassword(settings, form.get('password') ?? '');
    const next = safeNext(form.get('next'));
    if (!scope) {
      await new Promise((r) => setTimeout(r, 400)); // slow down password guessing
      return html(loginPage({ testMode: settings.testMode, next, error: 'Wrong password.' }), 401);
    }
    return redirect(next, { 'Set-Cookie': await createSessionCookie(settings, scope, now) });
  }

  const scope = await readSession(settings, req, now);
  if (!scope) {
    if (req.method !== 'GET') return html('Please log in again.', 401);
    return redirect(`/dashboard/login?next=${encodeURIComponent(url.pathname + url.search)}`);
  }

  if (path === '/dashboard/logout') {
    if (req.method !== 'POST') return html('Method not allowed', 405);
    return redirect('/dashboard/login', { 'Set-Cookie': clearSessionCookie() });
  }

  const clients = visibleClients(d, scope);
  const clientMap = new Map(clients.map((c) => [c.id, c]));
  const scopeLabel = scope.kind === 'admin' ? 'S4D staff - all clients' : (clientMap.get(scope.clientId)?.businessName ?? '');

  // Add-on tabs only show for clients that have the add-on.
  const reviewClients = clients.filter((c) => c.reviews.enabled);
  const leadClients = clients.filter((c) => c.leadFollowUp.enabled);
  const navFor = (active: Nav['active']): Nav => ({ active, leads: leadClients.length > 0, reviews: reviewClients.length > 0 });
  const showClient = scope.kind === 'admin' && clients.length > 1;
  const post = () => req.method === 'POST' && sameOrigin(req, settings.publicBaseUrl);

  // ---- Reviews ----
  if (path === '/dashboard/reviews') {
    if (req.method !== 'GET') return html('Method not allowed', 405);
    const requests = await store.listReviewRequests({ clientIds: clients.map((c) => c.id), limit: 300 });
    const enabled = await Promise.all(
      reviewClients.map(async (client) => ({ client, formUrl: await jobDoneFormUrl(settings.publicBaseUrl, settings.addonsSecret, client.id) })),
    );
    return html(
      reviewsPage({ testMode: settings.testMode, scopeLabel, nav: navFor('reviews'), requests, clients: clientMap, showClient, enabled, note: url.searchParams.get('note') }),
    );
  }
  if (path === '/dashboard/reviews/new') {
    if (!post()) return html('Forbidden', 403);
    const form = new URLSearchParams(await req.text());
    const client = reviewClients.find((c) => c.id === form.get('client'));
    if (!client) return html('Not found', 404);
    if (form.get('ok') !== 'yes') return redirect('/dashboard/reviews?note=need_ok');
    const result = await svc.reviews.jobDone(client, { name: form.get('name'), phone: form.get('phone'), source: 'dashboard' });
    return redirect(`/dashboard/reviews?note=${reviewNoteCode(result)}`);
  }

  // ---- Leads ----
  if (path === '/dashboard/leads') {
    if (req.method !== 'GET') return html('Method not allowed', 405);
    const clientIds = clients.map((c) => c.id);
    const all = await store.listLeads({ clientIds, limit: 500 });
    const statusParam = url.searchParams.get('status') as LeadStatus | null;
    const status = statusParam && LEAD_STATUSES.includes(statusParam) ? statusParam : 'any';
    const counts = Object.fromEntries(LEAD_STATUSES.map((st) => [st, all.filter((l) => l.status === st).length])) as Record<LeadStatus, number>;
    const setup = await Promise.all(
      leadClients.map(async (client) => ({
        client,
        webhookUrl: await leadWebhookUrl(settings.publicBaseUrl, settings.addonsSecret, client.id),
        inbox: await leadInboxAddress(settings.leadsEmailDomain, settings.addonsSecret, client.id),
      })),
    );
    return html(
      leadsPage({
        testMode: settings.testMode,
        scopeLabel,
        nav: navFor('leads'),
        leads: status === 'any' ? all : all.filter((l) => l.status === status),
        clients: clientMap,
        showClient,
        status,
        counts,
        setup,
      }),
    );
  }
  const lm = /^\/dashboard\/leads\/([0-9a-f-]{36})(?:\/(booked|done|job-done))?$/.exec(path);
  if (lm) {
    const lead = await store.getLead(lm[1]!);
    const client = lead ? clientMap.get(lead.clientId) : undefined;
    if (!lead || !client) return html('Not found', 404); // also hides other clients' leads
    const back = `/dashboard/leads/${lead.id}`;
    if (lm[2]) {
      if (!post()) return html('Forbidden', 403);
      if (lm[2] === 'booked') {
        await svc.leads.markBooked(lead);
        return redirect(`${back}?note=booked`);
      }
      if (lm[2] === 'done') {
        await svc.leads.markDone(lead);
        return redirect(`${back}?note=done`);
      }
      // Job finished: no more follow-ups, and the customer gets the usual review request.
      const result = await svc.reviews.jobDone(client, { name: lead.name, phone: lead.phone, source: 'lead', leadId: lead.id });
      if (result.ok) await svc.leads.markBooked(lead);
      return redirect(`${back}?note=${reviewNoteCode(result)}`);
    }
    if (req.method !== 'GET') return html('Method not allowed', 405);
    return html(
      leadDetailPage({
        testMode: settings.testMode,
        scopeLabel,
        nav: navFor('leads'),
        lead,
        client,
        messages: await store.listMessagesForLead(lead.id),
        canRequestReview: client.reviews.enabled,
        note: url.searchParams.get('note'),
      }),
    );
  }

  if (path === '/dashboard') {
    if (req.method !== 'GET') return html('Method not allowed', 405);
    const viewParam = url.searchParams.get('view');
    const filters: ListFilters = {
      view: (['all', 'answered', 'missed', 'urgent', 'open'] as const).find((v) => v === viewParam) ?? 'all',
      client: clientMap.has(url.searchParams.get('client') ?? '') ? (url.searchParams.get('client') as string) : '',
    };
    const clientIds = filters.client ? [filters.client] : clients.map((c) => c.id);
    const base: CallFilter = { clientIds, limit: 200 };
    const filter: CallFilter =
      filters.view === 'answered'
        ? { ...base, outcome: 'ai_answered' }
        : filters.view === 'missed'
          ? { ...base, outcome: 'missed' }
          : filters.view === 'urgent'
            ? { ...base, urgentOnly: true }
            : filters.view === 'open'
              ? { ...base, status: 'new' }
              : base;
    let calls = await store.listCalls(filter);
    if (filters.view === 'open') calls = calls.filter((c) => c.outcome !== 'owner_answered' && c.outcome !== null);

    const recent = await store.listCalls({ clientIds, limit: 500 });
    const tz = clients[0]?.timeZone ?? 'America/Chicago';
    const today = recent.filter((c) => sameLocalDay(new Date(c.startedAt), now, tz));
    const open = recent.filter((c) => c.status === 'new' && (c.outcome === 'ai_answered' || c.outcome === 'missed'));
    return html(
      listPage({
        testMode: settings.testMode,
        scopeLabel,
        calls,
        clients: clientMap,
        showClient,
        nav: navFor('calls'),
        filters,
        stats: {
          today: today.length,
          missedToday: today.filter((c) => c.outcome === 'missed').length,
          open: open.length,
          urgentOpen: open.filter((c) => c.urgency !== 'none').length,
        },
      }),
    );
  }

  const m = /^\/dashboard\/calls\/([0-9a-f-]{36})(\/status|\/job-done)?$/.exec(path);
  if (m) {
    const call = await store.getCall(m[1]!);
    const client = call ? clientMap.get(call.clientId) : undefined;
    if (!call || !client) return html('Not found', 404); // also hides other clients' calls

    if (m[2] === '/job-done') {
      if (!post()) return html('Forbidden', 403);
      const result = await svc.reviews.jobDone(client, {
        name: call.callerName,
        phone: call.callbackNumber ?? call.callerNumber,
        source: 'call',
        callId: call.id,
      });
      if (result.ok) await store.updateCall(call.id, { status: 'booked' });
      return redirect(`/dashboard/calls/${call.id}?note=${reviewNoteCode(result)}`);
    }
    if (m[2]) {
      if (req.method !== 'POST' || !sameOrigin(req, settings.publicBaseUrl)) return html('Forbidden', 403);
      const status = new URLSearchParams(await req.text()).get('status') as CallStatus | null;
      if (!status || !CALL_STATUSES.includes(status)) return html('Bad status', 400);
      await store.updateCall(call.id, { status });
      return redirect(`/dashboard/calls/${call.id}?saved=1`);
    }
    if (req.method !== 'GET') return html('Method not allowed', 405);
    const messages = await store.listMessagesForCall(call.id);
    return html(
      detailPage({
        testMode: settings.testMode,
        scopeLabel,
        call,
        client,
        messages,
        saved: url.searchParams.get('saved') === '1',
        nav: navFor('calls'),
        canRequestReview: client.reviews.enabled,
        reviewNote: NOTES[url.searchParams.get('note') ?? ''],
      }),
    );
  }

  return html('Not found', 404);
}

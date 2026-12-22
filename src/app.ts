/**
 * The web app: every address Twilio, the AI company and the owner's browser talk to.
 *
 *   POST /twilio/voice          Twilio: a call came in            (set as the number's Voice webhook)
 *   POST /twilio/status         Twilio: call status changed       (set as the number's Status callback)
 *   POST /twilio/sms            Twilio: a text came in            (set as the number's Messaging webhook)
 *   POST /twilio/dial-result    Twilio: owner's phone finished ringing (ring-owner-first only)
 *   POST /twilio/ai-result      Twilio: the line to the AI ended, or never connected
 *   POST /twilio/screen         Twilio: what the owner hears (press 1)
 *   POST /twilio/screen-result  Twilio: what the owner pressed
 *   POST /twilio/sms-status     Twilio: delivery receipts for our texts
 *   POST /voice/:provider/events?token=...   AI company: call ended / analyzed
 *   POST /voice/:provider/tool?token=...     AI company: mid-call "flag_urgent"
 *   GET  /r/:token              Add-on: review short link (counts the tap, redirects to Google)
 *   POST /leads/:client/:code   Add-on: new lead from a website form
 *   GET  /done/:client/:code    Add-on: the owner's "job done" form
 *   GET  /l/stop/:lead.:code    Add-on: "stop these emails" link for leads
 *   (email)                     Add-on: forwarded lead emails arrive through Cloudflare Email Routing
 *   GET  /dashboard...          The owner/agency dashboard (password protected)
 *   GET  /health                Quick status check
 */
import type { CalendarSync } from './adapters/calendar';
import type { EmailSender } from './adapters/email';
import type { SmsGateway } from './adapters/sms/types';
import type { VoiceAdapters } from './adapters/voice';
import type { ClientRegistry } from './config/registry';
import type { VoiceProviderName } from './config/types';
import { timingSafeEqual } from './lib/crypto';
import type { Logger } from './lib/log';
import type { Clock } from './lib/time';
import { isValidTwilioSignature } from './lib/twilio-signature';
import { twiml } from './lib/xml';
import { handleAddonRoute } from './routes/addons';
import { handleDashboard } from './routes/dashboard';
import { CallService } from './services/calls';
import { LeadService } from './services/leads';
import { Messenger } from './services/messenger';
import { ReviewService } from './services/reviews';
import { liveReadinessProblems, type Settings } from './settings';
import type { Store } from './store/types';

export interface AppDeps {
  settings: Settings;
  clients: ClientRegistry;
  store: Store;
  sms: SmsGateway;
  email: EmailSender;
  voice: VoiceAdapters;
  calendar: CalendarSync;
  clock: Clock;
  log: Logger;
}

export interface App {
  fetch(req: Request, defer?: (p: Promise<unknown>) => void): Promise<Response>;
  scheduled(defer?: (p: Promise<unknown>) => void): Promise<void>;
  /** An email arrived at the lead address (Cloudflare Email Routing). False = not one of our addresses. */
  inboundEmail(msg: { to: string; raw: string }): Promise<boolean>;
  services(defer?: (p: Promise<unknown>) => void): { calls: CallService; messenger: Messenger; reviews: ReviewService; leads: LeadService };
}

const PROVIDERS: VoiceProviderName[] = ['retell', 'vapi', 'elevenlabs', 'fake'];

export function xml(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/xml; charset=utf-8' } });
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

function text(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

export function createApp(deps: AppDeps): App {
  const { settings, log } = deps;

  function services(defer: (p: Promise<unknown>) => void = () => {}) {
    const messenger = new Messenger({
      store: deps.store,
      sms: deps.sms,
      email: deps.email,
      clock: deps.clock,
      log,
      statusCallbackUrl: `${settings.publicBaseUrl}/twilio/sms-status`,
    });
    const shared = { settings, clients: deps.clients, store: deps.store, messenger, clock: deps.clock, log };
    const reviews = new ReviewService(shared);
    const leads = new LeadService(shared);
    const calls = new CallService({ ...deps, messenger, reviews, leads, defer });
    return { calls, messenger, reviews, leads };
  }

  /** Reads a Twilio webhook and checks its signature. Returns null if it's not really from Twilio. */
  async function readTwilio(req: Request): Promise<Record<string, string> | null> {
    const body = await req.text();
    const params = Object.fromEntries(new URLSearchParams(body));
    const u = new URL(req.url);
    // Twilio signs the public URL it called; behind proxies req.url may differ, so rebuild it.
    const signedUrl = `${settings.publicBaseUrl}${u.pathname}${u.search}`;
    const ok = await isValidTwilioSignature(settings.twilio.authToken, signedUrl, params, req.headers.get('x-twilio-signature'));
    if (!ok) {
      log.warn('twilio_signature_invalid', { path: u.pathname });
      return null;
    }
    return params;
  }

  async function handleTwilio(req: Request, path: string, defer: (p: Promise<unknown>) => void): Promise<Response> {
    if (req.method !== 'POST') return text('Method not allowed', 405);
    const p = await readTwilio(req);
    if (!p) return text('Forbidden', 403);
    const { calls } = services(defer);
    const q = new URL(req.url).searchParams;
    switch (path) {
      case '/twilio/voice':
        return xml(await calls.incomingCall({ callSid: p.CallSid ?? '', from: p.From ?? '', to: p.To ?? '' }));
      case '/twilio/dial-result':
        return xml(
          await calls.dialResult({ callSid: p.CallSid ?? '', dialStatus: p.DialCallStatus ?? '', callStatus: p.CallStatus ?? '' }),
        );
      case '/twilio/ai-result':
        return xml(
          await calls.aiResult({ callSid: p.CallSid ?? '', dialStatus: p.DialCallStatus ?? '', callStatus: p.CallStatus ?? '' }),
        );
      case '/twilio/screen':
        return xml(await calls.screenTwiml(q.get('call') ?? ''));
      case '/twilio/screen-result':
        return xml(await calls.screenResult(q.get('call') ?? '', p.Digits ?? ''));
      case '/twilio/status':
        await calls.callStatus({ callSid: p.CallSid ?? '', callStatus: p.CallStatus ?? '', duration: p.CallDuration ?? null });
        return xml(twiml.empty());
      case '/twilio/sms':
        await calls.inboundSms({ from: p.From ?? '', to: p.To ?? '', body: p.Body ?? '', messageSid: p.MessageSid ?? '' });
        return xml(twiml.empty());
      case '/twilio/sms-status':
        await calls.smsStatus({ messageSid: p.MessageSid ?? '', status: p.MessageStatus ?? '' });
        return xml(twiml.empty());
      default:
        return text('Not found', 404);
    }
  }

  function providersInUse(): Set<VoiceProviderName> {
    return new Set([settings.voiceProvider, ...deps.clients.all().map((c) => c.ai.provider ?? settings.voiceProvider)]);
  }

  async function handleVoice(req: Request, provider: string, route: string, defer: (p: Promise<unknown>) => void): Promise<Response> {
    if (req.method !== 'POST') return text('Method not allowed', 405);
    if (!PROVIDERS.includes(provider as VoiceProviderName) || (route !== 'events' && route !== 'tool')) return text('Not found', 404);
    const name = provider as VoiceProviderName;
    if (name === 'fake' && !settings.testMode) return text('Not found', 404);
    // Only the voice companies that really answer our calls may send reports. Some don't sign theirs.
    if (!settings.testMode && !providersInUse().has(name)) {
      log.warn('voice_webhook_provider_not_in_use', { provider: name });
      return text('Forbidden', 403);
    }

    const token = new URL(req.url).searchParams.get('token') ?? '';
    if (!settings.voiceWebhookToken || !timingSafeEqual(token, settings.voiceWebhookToken)) {
      log.warn('voice_webhook_bad_token', { provider: name });
      return text('Forbidden', 403);
    }
    const raw = await req.text();
    const adapter = deps.voice[name];
    if (adapter.signatureRequired(route) && !(await adapter.verifySignature(req.headers, raw, deps.clock.now()))) {
      log.warn('voice_webhook_bad_signature', { provider: name, route });
      return text('Forbidden', 403);
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return text('Bad JSON', 400);
    }

    const { calls } = services(defer);
    if (route === 'tool') {
      const tc = adapter.parseToolCall(body);
      if (!tc) return text('Bad tool call', 400);
      const result = await calls.toolCall(name, tc);
      return json(adapter.toolResponse(tc, result));
    }
    const setup = adapter.parseSetupRequest?.(body);
    if (setup) return json(await calls.setupRequest(name, setup));
    // Vapi sends tool calls to the same address as other events.
    const tc = name === 'vapi' ? adapter.parseToolCall(body) : null;
    if (tc) return json(adapter.toolResponse(tc, await calls.toolCall(name, tc)));
    // Answer the provider quickly; process the call summary in the background.
    const ev = adapter.parseEvent(body);
    calls.voiceEventInBackground(name, ev);
    return json({ ok: true });
  }

  return {
    services,

    async fetch(req: Request, defer: (p: Promise<unknown>) => void = () => {}): Promise<Response> {
      const u = new URL(req.url);
      const path = u.pathname.replace(/\/+$/, '') || '/';
      try {
        if (path.startsWith('/twilio/')) return await handleTwilio(req, path, defer);
        const voice = /^\/voice\/([a-z]+)\/(events|tool)$/.exec(path);
        if (voice) return await handleVoice(req, voice[1]!, voice[2]!, defer);
        if (path === '/dashboard' || path.startsWith('/dashboard/')) {
          return await handleDashboard(req, path, deps, services(defer));
        }
        if (/^\/(r|leads|done|l)\//.test(path)) {
          const { reviews, leads } = services(defer);
          const res = await handleAddonRoute(req, path, { settings, clients: deps.clients, log, reviews, leads, defer });
          if (res) return res;
        }
        if (path === '/health') {
          const addonsInUse = deps.clients.all().some((c) => c.reviews.enabled || c.leadFollowUp.enabled);
          const problems = liveReadinessProblems(settings, { addonsInUse });
          return json({
            ok: problems.length === 0 && deps.clients.problems.length === 0,
            testMode: settings.testMode,
            voiceProvider: settings.voiceProvider,
            smsMode: settings.smsMode,
            emailMode: settings.emailMode,
            clients: deps.clients.all().length,
            clientsWithConfigProblems: deps.clients.problems.length,
            // With live texting on, these clients' texts are held until their texting registration is added.
            // A count, not names: anyone can open this page. `npm run client:check` says which ones.
            clientsWaitingForTextingRegistration:
              settings.smsMode === 'live' ? deps.clients.all().filter((c) => !c.phone.messagingServiceSid).length : 0,
            clientsWithReviewRequests: deps.clients.all().filter((c) => c.reviews.enabled).length,
            clientsWithLeadFollowUp: deps.clients.all().filter((c) => c.leadFollowUp.enabled).length,
            leadEmailForwarding: settings.leadsEmailDomain ? 'on' : 'off',
            setupProblems: problems,
          });
        }
        if (path === '/') return text('Never Miss a Job is running. Staff: go to /dashboard');
        return text('Not found', 404);
      } catch (e) {
        log.error('request_failed', { path, error: String(e) });
        // If a call webhook fails, the caller should still hear something polite, and get texted back.
        if (path === '/twilio/voice' || path === '/twilio/dial-result' || path === '/twilio/ai-result') {
          return xml(
            twiml.response(
              twiml.say("Sorry, we can't take your call right now. Please try again in a few minutes."),
              twiml.hangup(),
            ),
          );
        }
        return text('Something went wrong', 500);
      }
    },

    async scheduled(defer: (p: Promise<unknown>) => void = () => {}): Promise<void> {
      await services(defer).calls.everyFiveMinutes();
    },

    async inboundEmail(msg: { to: string; raw: string }): Promise<boolean> {
      try {
        return await services().leads.inboundEmail(msg);
      } catch (e) {
        log.error('inbound_email_failed', { error: String(e) });
        return true; // our fault, not the sender's: don't bounce it
      }
    },
  };
}

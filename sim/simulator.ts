/**
 * SIMULATOR: fakes Twilio, the AI receptionist, texting and email, and runs them against the REAL
 * app (the same code that runs on Cloudflare). Fake Twilio requests are properly signed, so the
 * security checks are exercised too. Nothing ever leaves this computer.
 */
import { createCalendar } from '../src/adapters/calendar';
import { LogEmail } from '../src/adapters/email';
import { LogSms } from '../src/adapters/sms/log';
import { createVoiceAdapters } from '../src/adapters/voice';
import { FakeVoiceAdapter } from '../src/adapters/voice/fake';
import { type App, type AppDeps, createApp } from '../src/app';
import { ALL_CLIENTS } from '../src/clients';
import { ClientRegistry } from '../src/config/registry';
import type { ClientConfig } from '../src/config/types';
import { type Logger, silentLogger } from '../src/lib/log';
import { jobDoneFormUrl, leadInboxAddress, leadReplyAddress, leadWebhookUrl } from '../src/lib/links';
import { toE164 } from '../src/lib/phone';
import type { Clock } from '../src/lib/time';
import { twilioSignature } from '../src/lib/twilio-signature';
import { type Env, loadSettings, type Settings } from '../src/settings';
import { D1Store } from '../src/store/d1';
import type { CallRecord, LeadRecord, ReviewRequest } from '../src/store/types';
import { ScriptedReceptionist } from './scripted-receptionist';
import { createSqliteD1 } from './sqlite-d1';

export class ManualClock implements Clock {
  constructor(private t: Date) {}
  now(): Date {
    return new Date(this.t);
  }
  set(d: Date): void {
    this.t = new Date(d);
  }
  advance(ms: number): void {
    this.t = new Date(this.t.getTime() + ms);
  }
}

export interface SimOptions {
  clients?: ClientConfig[];
  now?: Date;
  env?: Env;
  dbPath?: string;
  log?: Logger;
  /** Replace the fake voice adapters' fetch (used to test real adapters with a mocked network). */
  fetch?: typeof fetch;
  /** Pretend texting is live, to test the live-only rules. Texts are still only logged. */
  smsLive?: boolean;
  /** Pretend email is live. Emails are still only logged. */
  emailLive?: boolean;
}

export interface CallScenario {
  from: string | null;
  clientId?: string;
  /** What the caller says to the assistant, in order. Empty = hangs up during the greeting. */
  callerLines?: string[];
  /** Ring-owner-first only: does the owner press 1 and take it? */
  ownerAnswers?: boolean;
  /** Ring-owner-first only: owner's voicemail picks up (answers, but never presses 1). */
  ownerVoicemail?: boolean;
  /** Caller gives up while the owner's phone is still ringing. */
  hangUpDuringRing?: boolean;
  /** Make the AI company fail to take the call. */
  aiDown?: boolean;
  /** Skip sending the AI's end-of-call report (to test the safety sweep). */
  aiNeverReports?: boolean;
  durationSec?: number;
}

export interface CallRun {
  call: CallRecord;
  firstTwiml: string;
  transcript: Array<{ role: string; text: string }>;
  urgentToolUsed: boolean;
}

let sidCounter = 0;
function fakeSid(prefix: string): string {
  sidCounter++;
  return `${prefix}${sidCounter.toString(16).padStart(8, '0')}${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}0000000000000000`.slice(0, 34);
}

export class Simulator {
  readonly clock: ManualClock;
  readonly sms: LogSms;
  readonly email: LogEmail;
  readonly fakeVoice = new FakeVoiceAdapter();
  readonly store: D1Store;
  readonly settings: Settings;
  readonly clients: ClientRegistry;
  readonly deps: AppDeps;
  readonly app: App;
  private pending: Promise<unknown>[] = [];

  constructor(opts: SimOptions = {}) {
    const clientList = opts.clients ?? ALL_CLIENTS;
    this.clock = new ManualClock(opts.now ?? new Date('2026-07-14T14:00:00Z'));
    const log = opts.log ?? silentLogger;
    this.sms = new LogSms(log, () => this.clock.now());
    this.sms.live = opts.smsLive ?? false;
    this.email = new LogEmail(log, () => this.clock.now());
    this.email.live = opts.emailLive ?? false;
    this.store = new D1Store(createSqliteD1(opts.dbPath), () => this.clock.now());
    this.settings = loadSettings(
      {
        TEST_MODE: 'true',
        PUBLIC_BASE_URL: 'https://nmaj.example.test',
        DASHBOARD_PASSWORD: 'demo-password-123',
        // The simulator pretends to be a deployed app, so it needs its own login secret like a real one does.
        DASHBOARD_SESSION_SECRET: 'simulator-only-session-secret-0123456789',
        LEADS_EMAIL_DOMAIN: 'leads.nmaj.example.test',
        ...opts.env,
      },
      clientList.map((c) => c.id),
    );
    this.clients = new ClientRegistry(clientList, log);
    // The simulator NEVER sends anything real: texting and email are always the logging versions.
    this.deps = {
      settings: this.settings,
      clients: this.clients,
      store: this.store,
      sms: this.sms,
      email: this.email,
      voice: createVoiceAdapters(this.settings, opts.fetch, this.fakeVoice),
      calendar: createCalendar(false),
      clock: this.clock,
      log,
    };
    this.app = createApp(this.deps);
  }

  client(id?: string): ClientConfig {
    const c = id ? this.clients.get(id) : this.clients.all()[0];
    if (!c) throw new Error(`No client ${id ?? ''}`);
    return c;
  }

  /** Waits for all background work (texts/emails sent after a webhook answered). */
  async settle(): Promise<void> {
    while (this.pending.length) {
      const batch = this.pending.splice(0);
      await Promise.all(batch);
    }
  }

  private defer = (p: Promise<unknown>) => {
    this.pending.push(p);
  };

  async request(req: Request): Promise<Response> {
    const res = await this.app.fetch(req, this.defer);
    await this.settle();
    return res;
  }

  /** Sends a correctly signed Twilio webhook. */
  async twilio(path: string, params: Record<string, string>, opts: { badSignature?: boolean } = {}): Promise<Response> {
    const url = `${this.settings.publicBaseUrl}${path}`;
    const sig = opts.badSignature ? 'bad' : await twilioSignature(this.settings.twilio.authToken, url, params);
    return this.request(
      new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sig },
        body: new URLSearchParams(params).toString(),
      }),
    );
  }

  async voice(provider: string, route: 'events' | 'tool', body: unknown, opts: { token?: string; headers?: Record<string, string>; raw?: string } = {}): Promise<Response> {
    const token = opts.token ?? this.settings.voiceWebhookToken;
    return this.request(
      new Request(`${this.settings.publicBaseUrl}/voice/${provider}/${route}?token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...opts.headers },
        body: opts.raw ?? JSON.stringify(body),
      }),
    );
  }

  /** Runs one complete phone call. */
  async call(s: CallScenario): Promise<CallRun> {
    const client = this.client(s.clientId);
    const callSid = fakeSid('CA');
    const from = s.from ?? 'anonymous';
    const base = { CallSid: callSid, From: from, To: client.phone.twilioNumber, Direction: 'inbound', AccountSid: 'ACsimulator' };
    const duration = String(s.durationSec ?? 95);
    let urgentToolUsed = false;
    let transcript: Array<{ role: string; text: string }> = [];

    if (s.aiDown) this.fakeVoice.failNextConnect = true;
    let twiml = await (await this.twilio('/twilio/voice', { ...base, CallStatus: 'ringing' })).text();
    const firstTwiml = twiml;
    let record = await this.store.getCallByTwilioSid(callSid);
    if (!record) throw new Error('call was not recorded');

    // Ring the owner first?
    if (twiml.includes('/twilio/screen')) {
      if (s.hangUpDuringRing) {
        await this.twilio('/twilio/status', { ...base, CallStatus: 'completed', CallDuration: '12' });
        return this.finish(callSid, firstTwiml, transcript, urgentToolUsed);
      }
      const ownerLeg = { CallSid: fakeSid('CA'), ParentCallSid: callSid, From: from, To: client.owner.cellPhone };
      if (s.ownerAnswers || s.ownerVoicemail) {
        await this.twilio(`/twilio/screen?call=${record.id}`, { ...ownerLeg, CallStatus: 'in-progress' });
        await this.twilio(`/twilio/screen-result?call=${record.id}`, { ...ownerLeg, Digits: s.ownerAnswers ? '1' : '' });
      }
      twiml = await (
        await this.twilio('/twilio/dial-result', {
          ...base,
          CallStatus: 'in-progress',
          DialCallStatus: s.ownerAnswers ? 'completed' : s.ownerVoicemail ? 'completed' : 'no-answer',
        })
      ).text();
      if (s.ownerAnswers) {
        await this.twilio('/twilio/status', { ...base, CallStatus: 'completed', CallDuration: duration });
        return this.finish(callSid, firstTwiml, transcript, urgentToolUsed);
      }
    }

    record = (await this.store.getCallByTwilioSid(callSid))!;
    if (record.stage === 'ai_connected') {
      // The fake AI receptionist takes the call.
      const bot = new ScriptedReceptionist(client, this.clock.now(), toE164(s.from));
      bot.greet();
      for (const line of s.callerLines ?? []) {
        const turn = bot.respond(line);
        if (turn.tool) {
          urgentToolUsed = true;
          await this.voice('fake', 'tool', {
            name: turn.tool.name,
            args: turn.tool.args,
            s4d_call_id: record.id,
            provider_call_id: record.providerCallId,
          });
        }
        if (turn.done) break;
      }
      transcript = bot.transcript;
      this.clock.advance((s.durationSec ?? 95) * 1000);
      await this.twilio('/twilio/status', { ...base, CallStatus: 'completed', CallDuration: duration });
      if (!s.aiNeverReports) {
        await this.voice('fake', 'events', {
          event: 'analyzed',
          s4d_call_id: record.id,
          provider_call_id: record.providerCallId,
          caller_number: s.from,
          result: {
            transcript: bot.transcript,
            summary: bot.summary(),
            duration_sec: s.durationSec ?? 95,
            recording_url: null,
            ...bot.extracted(),
          },
        });
      }
    } else {
      // The call was answered with a short message and hung up (AI off, AI down, paused client).
      await this.twilio('/twilio/status', { ...base, CallStatus: 'completed', CallDuration: '15' });
    }
    return this.finish(callSid, firstTwiml, transcript, urgentToolUsed);
  }

  private async finish(callSid: string, firstTwiml: string, transcript: CallRun['transcript'], urgentToolUsed: boolean): Promise<CallRun> {
    await this.settle();
    const call = (await this.store.getCallByTwilioSid(callSid))!;
    return { call, firstTwiml, transcript, urgentToolUsed };
  }

  /** Someone texts the client's Twilio number. */
  async text(from: string, body: string, clientId?: string): Promise<Response> {
    const client = this.client(clientId);
    return this.twilio('/twilio/sms', {
      MessageSid: fakeSid('SM'),
      From: from,
      To: client.phone.twilioNumber,
      Body: body,
      AccountSid: 'ACsimulator',
    });
  }

  async runCron(): Promise<void> {
    await this.app.scheduled(this.defer);
    await this.settle();
  }

  // ---- Add-on: Lead Follow-Up ----

  /** A website form sends a new lead to the client's lead address (the webhook). */
  async lead(fields: Record<string, string>, clientId?: string, opts: { json?: boolean; code?: string } = {}): Promise<Response> {
    const client = this.client(clientId);
    let url = await leadWebhookUrl(this.settings.publicBaseUrl, this.settings.addonsSecret, client.id);
    if (opts.code) url = url.replace(/[^/]+$/, opts.code);
    return this.request(
      new Request(url, {
        method: 'POST',
        headers: { 'Content-Type': opts.json ? 'application/json' : 'application/x-www-form-urlencoded' },
        body: opts.json ? JSON.stringify(fields) : new URLSearchParams(fields).toString(),
      }),
    );
  }

  /** The address the owner forwards lead emails to. */
  async leadInbox(clientId?: string): Promise<string> {
    const a = await leadInboxAddress(this.settings.leadsEmailDomain, this.settings.addonsSecret, this.client(clientId).id);
    if (!a) throw new Error('LEADS_EMAIL_DOMAIN is not set');
    return a;
  }

  /** An email arrives at one of our lead addresses (as Cloudflare Email Routing would deliver it). */
  async inboundEmail(to: string, mail: { from: string; subject: string; text: string } | string): Promise<boolean> {
    const raw =
      typeof mail === 'string'
        ? mail
        : [`From: ${mail.from}`, `To: ${to}`, `Subject: ${mail.subject}`, 'Content-Type: text/plain; charset=utf-8', '', mail.text].join('\r\n');
    const ok = await this.app.inboundEmail({ to, raw });
    await this.settle();
    return ok;
  }

  /** The lead answers one of our emails. */
  async leadEmailReply(lead: LeadRecord, text: string): Promise<boolean> {
    const to = await leadReplyAddress(this.settings.leadsEmailDomain, this.settings.addonsSecret, lead.clientId, lead.ref);
    if (!to) throw new Error('LEADS_EMAIL_DOMAIN is not set');
    return this.inboundEmail(to, { from: `${lead.name ?? 'Lead'} <${lead.email ?? 'lead@example.com'}>`, subject: 'Re: Thanks for contacting us', text });
  }

  leads(clientId?: string): Promise<LeadRecord[]> {
    return this.store.listLeads({ clientIds: [this.client(clientId).id], limit: 500 });
  }

  // ---- Add-on: Review Requests ----

  /** The owner fills in the "job done" form on their phone. */
  async jobDoneForm(customer: { name?: string; phone: string; confirmed?: boolean }, clientId?: string): Promise<Response> {
    const client = this.client(clientId);
    const url = await jobDoneFormUrl(this.settings.publicBaseUrl, this.settings.addonsSecret, client.id);
    const body = new URLSearchParams({ name: customer.name ?? '', phone: customer.phone });
    if (customer.confirmed !== false) body.set('ok', 'yes');
    return this.request(new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() }));
  }

  reviews(clientId?: string): Promise<ReviewRequest[]> {
    return this.store.listReviewRequests({ clientIds: [this.client(clientId).id], limit: 500 });
  }

  /** The short link inside a review text. */
  static reviewLinkIn(text: string): string {
    const m = /https?:\/\/\S+\/r\/[A-Za-z0-9]+/.exec(text);
    if (!m) throw new Error(`No review link in: ${text}`);
    return m[0];
  }

  /** The customer taps the link in their review text (on a normal phone browser unless told otherwise). */
  async tapLink(url: string, opts: { userAgent?: string | null; method?: 'GET' | 'HEAD' } = {}): Promise<Response> {
    const headers: Record<string, string> = {};
    const ua = opts.userAgent === undefined ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' : opts.userAgent;
    if (ua) headers['User-Agent'] = ua;
    return this.request(new Request(url, { method: opts.method ?? 'GET', headers, redirect: 'manual' }));
  }

  // ---- Time travel ----

  /**
   * Moves the clock forward to `target`, running the 5-minute job at every moment something is
   * due on the way (follow-ups, reminders, texts held overnight), like the real cron would.
   */
  async advanceTo(target: Date): Promise<void> {
    const iso = target.toISOString();
    let lastSeen = '';
    for (let i = 0; i < 2000; i++) {
      const waiting = [
        ...(await this.store.listDueLeads(iso)).map((l) => `${l.nextActionAt ?? ''} ${l.id} ${l.touches}`),
        ...(await this.store.listDueReviewRequests(iso)).map((r) => `${r.nextActionAt ?? ''} ${r.id} ${r.status}`),
      ].sort();
      const due = waiting[0]?.split(' ')[0];
      // Stop when nothing is due, or when running the job changed nothing (it would loop forever).
      const seen = waiting.join('|');
      if (!due || seen === lastSeen) break;
      lastSeen = seen;
      if (new Date(due).getTime() > this.clock.now().getTime()) this.clock.set(new Date(due));
      await this.runCron();
    }
    if (target.getTime() > this.clock.now().getTime()) this.clock.set(target);
    await this.runCron();
  }

  async advanceDays(days: number): Promise<void> {
    await this.advanceTo(new Date(this.clock.now().getTime() + days * 86_400_000));
  }

  // ---- what people received ----
  textsTo(number: string) {
    const n = toE164(number);
    return this.sms.outbox.filter((m) => m.to === n);
  }

  ownerTexts(clientId?: string) {
    return this.textsTo(this.client(clientId).owner.cellPhone);
  }

  ownerEmails(clientId?: string) {
    const to = this.client(clientId).owner.email;
    return this.email.outbox.filter((e) => e.to === to);
  }

  emailsTo(address: string) {
    return this.email.outbox.filter((e) => e.to === address.toLowerCase());
  }
}

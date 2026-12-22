/**
 * Everything that happens to a call, start to finish.
 *
 *   Caller dials the business  ->  (carrier forwards)  ->  our Twilio number
 *     -> optional: ring the owner's cell first (owner must press 1, so voicemail can't "answer")
 *     -> AI receptionist answers  ->  AI sends us the transcript + details  ->  owner summary
 *   If nobody/nothing talks to the caller (hang-up, AI down, AI off)  ->  "missed call"
 *     -> text-back to the caller + missed-call alert to the owner
 *   Emergencies at any point  ->  immediate URGENT text to the owner
 *
 * Every notification is "claimed" in the database first, so duplicate or retried webhooks can
 * never send the same text twice.
 */
import type { CalendarSync } from '../adapters/calendar';
import type { VoiceAdapters } from '../adapters/voice';
import type { CallResult, CallRef, SetupRequest, ToolCall, VoiceAdapter, VoiceEvent } from '../adapters/voice/types';
import type { ClientRegistry } from '../config/registry';
import type { ClientConfig, VoiceProviderName } from '../config/types';
import { auditTranscript, callerWordCount } from '../core/audit';
import {
  asksForACall,
  classifyKeyword,
  helpText,
  optInConfirmText,
  optOutConfirmText,
  safetyText,
  textBackMessage,
} from '../core/messages';
import { promptVariables } from '../core/prompt';
import {
  type LimitKind,
  limitEmail,
  limitSms,
  ownerAnsweredSms,
  ownerCommandReply,
  ownerEmail,
  ownerForwardEmail,
  ownerForwardSms,
  ownerMissedSms,
  ownerSystemDownEmail,
  ownerUrgentEmail,
  ownerUrgentSms,
  type TextBackResult,
} from '../core/summary';
import { detectUrgency, mergeUrgency, type UrgencyResult } from '../core/urgency';
import { newId } from '../lib/crypto';
import type { Logger } from '../lib/log';
import { formatPhone, toCallerNumber, toE164 } from '../lib/phone';
import { type Clock, localParts } from '../lib/time';
import { twiml } from '../lib/xml';
import type { Settings } from '../settings';
import type { CallRecord, CallStatus, LeadRecord, MissedReason, Store } from '../store/types';
import type { LeadService } from './leads';
import { jobDoneMessage, type ReviewService } from './reviews';
import type { Messenger, SendOutcome } from './messenger';

/** Fewer caller words than this = the caller hung up without really talking. */
export const MIN_CALLER_WORDS = 4;
/** Don't send a second missed-call text to the same person within this many hours. */
export const TEXTBACK_COOLDOWN_HOURS = 12;
/** A call with no outcome after this long is resolved by the sweep (lost webhook, AI never reported). */
export const UNRESOLVED_AFTER_MINUTES = 20;
/** Keep trying to tell the owner about a call for this long when something failed halfway. */
export const ALERT_RETRY_HOURS = 24;
const HOUR_MS = 3_600_000;

const FINAL_TWILIO_STATUSES = new Set(['completed', 'busy', 'no-answer', 'failed', 'canceled']);
const NO_URGENCY: UrgencyResult = { level: 'none', reasons: [] };

export interface CallServiceDeps {
  settings: Settings;
  clients: ClientRegistry;
  store: Store;
  messenger: Messenger;
  /** Add-ons. */
  reviews: ReviewService;
  leads: LeadService;
  voice: VoiceAdapters;
  calendar: CalendarSync;
  clock: Clock;
  log: Logger;
  /** Run work after the HTTP response is sent (Cloudflare waitUntil). */
  defer: (work: Promise<unknown>) => void;
}

export class CallService {
  constructor(private d: CallServiceDeps) {}

  private now(): string {
    return this.d.clock.now().toISOString();
  }

  private url(path: string): string {
    return `${this.d.settings.publicBaseUrl}${path}`;
  }

  /** Runs in the background, but never lets an error go unlogged. */
  private background(label: string, work: () => Promise<unknown>): void {
    this.d.defer(
      work().catch((e) => {
        this.d.log.error('background_task_failed', { task: label, error: String(e) });
      }),
    );
  }

  providerFor(client: ClientConfig): VoiceAdapter {
    const name: VoiceProviderName = this.d.settings.testMode ? 'fake' : (client.ai.provider ?? this.d.settings.voiceProvider);
    return this.d.voice[name];
  }

  // =====================================================================
  // Twilio voice webhooks
  // =====================================================================

  async incomingCall(p: { callSid: string; from: string; to: string }): Promise<string> {
    const { clients, store, log } = this.d;
    const client = clients.byTwilioNumber(p.to);
    if (!client) {
      log.warn('call_to_unknown_number', { to: p.to });
      return twiml.response(twiml.say('Sorry, this number is not set up yet. Goodbye.'), twiml.hangup());
    }
    try {
      return await this.answerCall(client, p);
    } catch (e) {
      // Our database is down, so there is no record to alert from later: email the owner right now.
      log.error('incoming_call_failed', { client_id: client.id, error: String(e) });
      const email = ownerSystemDownEmail(client, p.from, this.d.clock.now());
      this.background('system_down_alert', () => this.d.messenger.emailOwner(client, email));
      return twiml.response(
        twiml.say(`Thanks for calling ${client.spokenName}. Sorry, we can't take your call right now. Please try again in a few minutes.`),
        twiml.hangup(),
      );
    }
  }

  private async answerCall(client: ClientConfig, p: { callSid: string; from: string; to: string }): Promise<string> {
    const { store, log } = this.d;

    // Twilio can retry a webhook; reuse the call if we've seen it.
    let call = await store.getCallByTwilioSid(p.callSid);
    if (!call) {
      call = await store.createCall({
        ...blankCall(),
        id: newId(),
        clientId: client.id,
        twilioCallSid: p.callSid,
        callerNumber: toCallerNumber(p.from),
        stage: 'received',
        startedAt: this.now(),
      });
    }
    log.info('call_received', { client_id: client.id, call_id: call.id, from: p.from });

    if (!client.active) {
      this.background('paused', () => this.handleMissed(call.id, 'client_paused'));
      return twiml.response(
        twiml.say(`Thanks for calling ${client.spokenName}. We can't take your call right now. Please try again later.`),
        twiml.hangup(),
      );
    }

    if (client.phone.ringOwnerFirst.enabled) {
      await store.updateCall(call.id, { stage: 'ringing_owner' });
      return twiml.response(
        twiml.dialNumber(
          client.owner.cellPhone,
          {
            timeout: client.phone.ringOwnerFirst.ringSeconds,
            action: this.url('/twilio/dial-result'),
            // Show the owner who is calling. Twilio allows passing through the caller's number.
            callerId: call.callerNumber ?? client.phone.twilioNumber,
            answerOnBridge: true,
          },
          // The owner must press 1 to take the call, so their voicemail can't swallow it.
          { url: this.url(`/twilio/screen?call=${call.id}`) },
        ),
      );
    }

    return this.connectAi(call, client);
  }

  /** Whether a missed-call text will really reach this caller, so we only promise one when it will. */
  private async willTextBack(client: ClientConfig, call: CallRecord): Promise<boolean> {
    const { messenger, store, clock } = this.d;
    if (!client.textBack.enabled || !toE164(call.callerNumber) || !call.callerNumber || !messenger.canText(client)) return false;
    if (await this.textBackLimitReached(client)) return false;
    if (await messenger.isOptedOut(client.id, call.callerNumber)) return false;
    const last = await store.lastTextbackTo(client.id, call.callerNumber);
    return !(last && clock.now().getTime() - new Date(last.createdAt).getTime() < TEXTBACK_COOLDOWN_HOURS * 3_600_000);
  }

  // ---- Spending limits (settings.limits) ----

  private since(ms: number): string {
    return new Date(this.d.clock.now().getTime() - ms).toISOString();
  }

  /** Too many AI calls lately, from this caller or for this client? Each one costs money by the minute. */
  private async callLimitReached(client: ClientConfig, call: CallRecord): Promise<'caller' | 'client' | null> {
    const { store, settings } = this.d;
    const { limits } = settings;
    const count = (ms: number, more: { callerNumber?: string | null } = {}) =>
      store.countCalls({ clientId: client.id, sinceIso: this.since(ms), kind: 'answered_by_ai', ...more });
    if ((await count(HOUR_MS)) >= limits.callsPerHour || (await count(24 * HOUR_MS)) >= limits.callsPerDay) return 'client';
    return (await count(HOUR_MS, { callerNumber: call.callerNumber })) >= limits.callsPerCallerPerHour ? 'caller' : null;
  }

  private async textBackLimitReached(client: ClientConfig): Promise<boolean> {
    const { store, settings } = this.d;
    return (
      (await store.countTextbacks(client.id, this.since(HOUR_MS))) >= settings.limits.textBacksPerHour ||
      (await store.countTextbacks(client.id, this.since(24 * HOUR_MS))) >= settings.limits.textBacksPerDay
    );
  }

  /** Tells the owner (and S4D) that a limit was reached: once per client, per kind, per day. */
  private async alertLimit(client: ClientConfig, kind: LimitKind): Promise<void> {
    const { store, messenger, settings, log } = this.d;
    if (!(await store.claimOnce(`limit:${kind}:${client.id}:${this.now().slice(0, 10)}`, this.now()))) return;
    log.error('spending_limit_reached', { client_id: client.id, kind });
    const email = limitEmail(client, kind, settings.publicBaseUrl);
    await messenger.textOwner(client, limitSms(client, kind, settings.publicBaseUrl));
    await messenger.emailOwner(client, email);
    await messenger.emailStaff(settings.staffAlertEmail, email);
  }

  /** Nobody can take the call: say so kindly, and promise a text only when one is really coming. */
  private sorry(client: ClientConfig, willText: boolean, more = ''): string {
    return twiml.response(
      twiml.say(
        `Thanks for calling ${client.spokenName}. Sorry, we can't take your call right now. ${
          willText ? "We'll text you in just a moment so we can help." : 'Please call back shortly.'
        }${more}`,
      ),
      twiml.hangup(),
    );
  }

  private async connectAi(call: CallRecord, client: ClientConfig): Promise<string> {
    const { store, log } = this.d;

    if (!client.ai.enabled) {
      const willText = await this.willTextBack(client, call);
      this.background('missed_no_ai', () => this.handleMissed(call.id, 'no_answer'));
      return twiml.response(
        twiml.say(
          `Thanks for calling ${client.spokenName}. Sorry, we can't come to the phone right now. ${
            willText ? "We'll send you a text in just a moment so we can help." : 'Please try again a little later.'
          }`,
        ),
        twiml.hangup(),
      );
    }

    // Twilio may ask twice about the same call; a call the AI already has is never cut off by a limit.
    const limit = call.aiConnectedAt ? null : await this.callLimitReached(client, call);
    if (limit) {
      log.warn('call_limit_reached', { client_id: client.id, call_id: call.id, limit });
      const willText = await this.willTextBack(client, call).catch(() => false);
      this.background('missed_call_limit', async () => {
        await this.handleMissed(call.id, 'call_limit');
        if (limit === 'client') await this.alertLimit(client, 'calls');
      });
      return this.sorry(client, willText, ' If this is an emergency, please hang up and call 911.');
    }

    const adapter = this.providerFor(client);
    try {
      const now = this.d.clock.now();
      const res = await adapter.connect({
        client,
        call,
        from: call.callerNumber,
        to: client.phone.twilioNumber,
        variables: { ...promptVariables(client, now, call.callerNumber), s4d_call_id: call.id, s4d_client_id: client.id },
        resultUrl: this.url('/twilio/ai-result'),
        maxCallSeconds: this.d.settings.limits.maxCallMinutes * 60,
      });
      await store.updateCall(call.id, {
        stage: 'ai_connected',
        provider: adapter.name,
        providerCallId: res.providerCallId ?? undefined,
        aiConnectedAt: now.toISOString(),
      });
      log.info('ai_connected', { client_id: client.id, call_id: call.id, provider: adapter.name });
      return res.twiml;
    } catch (e) {
      // The AI company is down or misconfigured: fall back to a missed call + text-back.
      log.error('ai_connect_failed', { client_id: client.id, call_id: call.id, provider: adapter.name, error: String(e) });
      // Decide what to say BEFORE the text-back goes out, or it would count as "recently texted".
      const willText = await this.willTextBack(client, call).catch(() => false);
      this.background('missed_ai_down', () => this.handleMissed(call.id, 'ai_unavailable'));
      return this.sorry(client, willText);
    }
  }

  /** The phone line to the AI ended. If it never really connected, the caller is still on the line in silence. */
  async aiResult(p: { callSid: string; dialStatus: string; callStatus: string }): Promise<string> {
    const { store, clients, log } = this.d;
    const call = await store.getCallByTwilioSid(p.callSid);
    const client = call ? clients.get(call.clientId) : undefined;
    // "completed" = they talked, and the AI company sends its report separately.
    if (!call || !client || p.dialStatus === 'completed' || p.dialStatus === 'answered') return twiml.response(twiml.hangup());
    // The caller hung up while it was still connecting.
    if (p.callStatus === 'completed' || p.dialStatus === 'canceled') {
      this.background('missed_before_ai', () => this.handleMissed(call.id, 'hung_up_early'));
      return twiml.response(twiml.hangup());
    }
    log.error('ai_line_failed', { client_id: client.id, call_id: call.id, provider: call.provider, dial_status: p.dialStatus });
    const willText = await this.willTextBack(client, call).catch(() => false);
    this.background('missed_ai_line', () => this.handleMissed(call.id, 'ai_unavailable'));
    return this.sorry(client, willText);
  }

  /** Twilio finished ringing the owner. */
  async dialResult(p: { callSid: string; dialStatus: string; callStatus: string }): Promise<string> {
    const call = await this.d.store.getCallByTwilioSid(p.callSid);
    if (!call) return twiml.response(twiml.hangup());
    if (call.stage === 'owner_answered') {
      await this.d.store.claimOutcome(call.id, 'owner_answered', this.now());
      return twiml.response(twiml.hangup());
    }
    // Caller hung up while it was ringing: the status callback will handle the missed call.
    if (p.callStatus === 'completed' || p.dialStatus === 'canceled') return twiml.empty();
    const client = this.d.clients.get(call.clientId);
    if (!client) return twiml.response(twiml.hangup());
    return this.connectAi(call, client);
  }

  /** What the OWNER hears when we ring their cell: press 1 to take the call. */
  async screenTwiml(callId: string): Promise<string> {
    const call = await this.d.store.getCall(callId);
    const client = call ? this.d.clients.get(call.clientId) : undefined;
    if (!call || !client) return twiml.response(twiml.hangup());
    const from = call.callerNumber ? `from ${formatPhone(call.callerNumber).replace(/\D/g, ' ')}` : '';
    return twiml.response(
      twiml.gather(
        { numDigits: 1, timeout: 6, action: this.url(`/twilio/screen-result?call=${callId}`) },
        twiml.say(`Call for ${client.spokenName} ${from}. Press 1 to take it.`),
      ),
      twiml.say('Sending it to your assistant.'),
      twiml.hangup(),
    );
  }

  async screenResult(callId: string, digits: string): Promise<string> {
    if (digits !== '1') return twiml.response(twiml.hangup());
    await this.d.store.updateCall(callId, { stage: 'owner_answered' });
    return twiml.empty(); // empty response = connect the owner to the caller
  }

  /** Twilio's status callback for the whole call. */
  async callStatus(p: { callSid: string; callStatus: string; duration: string | null }): Promise<void> {
    if (!FINAL_TWILIO_STATUSES.has(p.callStatus)) return;
    const { store } = this.d;
    const call = await store.getCallByTwilioSid(p.callSid);
    if (!call) return;
    const duration = Number(p.duration);
    await store.updateCall(call.id, {
      endedAt: call.endedAt ?? this.now(),
      durationSec: Number.isFinite(duration) && p.duration !== null ? duration : undefined,
    });
    if (call.outcome) return;
    if (call.stage === 'owner_answered') {
      await store.claimOutcome(call.id, 'owner_answered', this.now());
      return;
    }
    // Handed to the AI: wait for the AI's report (the sweep catches it if it never comes).
    if (call.stage === 'ai_connected' || call.aiConnectedAt) return;
    // Nobody ever talked to this caller.
    await this.handleMissed(call.id, 'hung_up_early');
  }

  // =====================================================================
  // AI provider webhooks
  // =====================================================================

  private async locateCall(provider: VoiceProviderName, ref: CallRef): Promise<CallRecord | null> {
    const { store, clients } = this.d;
    if (ref.s4dCallId) {
      const c = await store.getCall(ref.s4dCallId);
      if (c) return c;
    }
    if (ref.providerCallId) {
      const c = await store.getCallByProviderId(ref.providerCallId);
      if (c) return c;
    }
    // Last resort: the most recent AI call from this caller in the last 2 hours. If they called more than
    // one of our clients we can't know whose call this is, and guessing would show one business another
    // one's customer. Match nothing: the 5-minute job still reports the call, without the details.
    const number = toCallerNumber(ref.callerNumber);
    if (!number) return null;
    const recent: CallRecord[] = [];
    for (const client of clients.all()) {
      const c = await store.findRecentCallFrom(client.id, number, this.since(2 * HOUR_MS));
      if (c) recent.push(c);
    }
    if (recent.length > 1) this.d.log.error('voice_event_ambiguous', { provider, clients: recent.length });
    return recent.length === 1 && recent[0]!.provider === provider ? recent[0]! : null;
  }

  /** Lets the webhook answer the AI company immediately while we text/email in the background. */
  voiceEventInBackground(provider: VoiceProviderName, ev: VoiceEvent): void {
    if (ev.type === 'ignored') return;
    this.background('voice_event', () => this.voiceEvent(provider, ev));
  }

  async voiceEvent(provider: VoiceProviderName, ev: VoiceEvent): Promise<void> {
    if (ev.type === 'ignored') return;
    const { store, log } = this.d;
    const call = await this.locateCall(provider, ev);
    if (!call) {
      log.warn('voice_event_unmatched', { provider, provider_call_id: ev.providerCallId });
      return;
    }
    const r = ev.result;
    await store.updateCall(call.id, {
      transcript: r.transcript.length ? r.transcript : undefined,
      recordingUrl: r.recordingUrl ?? undefined,
      summary: r.summary ?? undefined,
      providerCallId: call.providerCallId ?? ev.providerCallId ?? undefined,
      durationSec: call.durationSec ?? r.durationSec ?? undefined,
    });

    const words = callerWordCount(r.transcript);
    const adapter = this.d.voice[provider];
    if (ev.type === 'ended' && adapter.separateAnalysisEvent) {
      // The full analysis (name, address...) arrives a few seconds later. Only act now on hang-ups,
      // so the text-back goes out right away.
      if (words < MIN_CALLER_WORDS) await this.handleMissed(call.id, 'hung_up_early', r);
      return;
    }
    if (words < MIN_CALLER_WORDS && !r.need && !r.callerName) await this.handleMissed(call.id, 'hung_up_early', r);
    else await this.handleAnswered(call.id, r);
  }

  /** Mid-call tool: the AI asks us to alert the owner RIGHT NOW. */
  async toolCall(provider: VoiceProviderName, tc: ToolCall): Promise<string> {
    if (tc.name !== 'flag_urgent') return 'That action is not available. Take a message instead.';
    const { store, log } = this.d;
    const call = await this.locateCall(provider, tc);
    if (!call) {
      log.error('urgent_tool_unmatched_call', { provider });
      return "Noted. Tell the caller you've marked it urgent and the team will call back as soon as possible.";
    }
    const client = this.d.clients.get(call.clientId);
    if (!client) return 'Noted.';

    const reason = (typeof tc.args.reason === 'string' && tc.args.reason.trim().slice(0, 200)) || 'Urgent call';
    const month = localParts(this.d.clock.now(), client.timeZone).month;
    const safety = tc.args.safety_hazard === true || tc.args.safety_hazard === 'true' || detectUrgency(reason, { month }).level === 'safety';
    const level = safety ? 'safety' : 'urgent';
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const updated: CallRecord = {
      ...call,
      urgency: call.urgency === 'safety' ? 'safety' : level,
      urgentReason: reason,
      callerName: call.callerName ?? str(tc.args.caller_name),
      callbackNumber: call.callbackNumber ?? toCallerNumber(str(tc.args.callback_number)),
      serviceAddress: call.serviceAddress ?? str(tc.args.address),
    };
    await store.updateCall(call.id, {
      urgency: updated.urgency,
      urgentReason: updated.urgentReason,
      callerName: updated.callerName ?? undefined,
      callbackNumber: updated.callbackNumber ?? undefined,
      serviceAddress: updated.serviceAddress ?? undefined,
    });
    await this.sendUrgentAlert(client, updated, reason, safety);
    return safety
      ? 'Done: the owner has been alerted. Remind the caller to get to safety and call 911 or the gas company first.'
      : "Done: the owner has been alerted that this is urgent. Don't promise a time; say the team will call back as soon as possible.";
  }

  /** Vapi asks which assistant should answer, at the start of each call. */
  async setupRequest(provider: VoiceProviderName, req: SetupRequest): Promise<unknown> {
    const adapter = this.d.voice[provider];
    const call = await this.locateCall(provider, req);
    const client = call ? this.d.clients.get(call.clientId) : undefined;
    if (!call || !client || !adapter.setupResponse) return { error: 'Unknown call' };
    return adapter.setupResponse({
      client,
      call,
      from: call.callerNumber,
      to: client.phone.twilioNumber,
      variables: {
        ...promptVariables(client, this.d.clock.now(), call.callerNumber),
        s4d_call_id: call.id,
        s4d_client_id: client.id,
      },
      resultUrl: this.url('/twilio/ai-result'),
      maxCallSeconds: this.d.settings.limits.maxCallMinutes * 60,
    });
  }

  // =====================================================================
  // Outcomes
  // =====================================================================

  /**
   * Combines three opinions: what was flagged during the call, what the AI reported afterwards,
   * and our own keyword check. The most serious level wins; the reason shown to the owner is the
   * most specific one (the live flag, then the AI's, then the keywords).
   */
  private urgencyFor(client: ClientConfig, call: CallRecord, r?: CallResult): { level: UrgencyResult['level']; reason: string | null } {
    const transcript = r?.transcript.length ? r.transcript : call.transcript;
    const callerText = transcript.filter((t) => t.role === 'caller').map((t) => t.text);
    const month = localParts(this.d.clock.now(), client.timeZone).month;
    const keywords = detectUrgency(callerText, { month, ...client.urgent });
    const aiFlag: UrgencyResult = r?.isUrgent ? { level: 'urgent', reasons: [r.urgentReason ?? 'The assistant marked this urgent'] } : NO_URGENCY;
    const earlier: UrgencyResult =
      call.urgency !== 'none' ? { level: call.urgency, reasons: call.urgentReason ? [call.urgentReason] : [] } : NO_URGENCY;
    const merged = mergeUrgency(mergeUrgency(earlier, aiFlag), keywords);
    if (merged.level === 'none') return { level: 'none', reason: null };
    const reason = earlier.reasons[0] ?? aiFlag.reasons[0] ?? (keywords.reasons.join(', ') || 'Urgent call');
    return { level: merged.level, reason };
  }

  async handleAnswered(callId: string, r: CallResult): Promise<void> {
    const { store, log, calendar } = this.d;
    const now = this.now();
    if (!(await store.claimOutcome(callId, 'ai_answered', now))) return;
    const before = await store.getCall(callId);
    const client = before ? this.d.clients.get(before.clientId) : undefined;
    if (!before || !client) return;

    const transcript = r.transcript.length ? r.transcript : before.transcript;
    const urgency = this.urgencyFor(client, before, r);
    const call: CallRecord = {
      ...before,
      stage: 'ended',
      endedAt: before.endedAt ?? now,
      callerName: r.callerName ?? before.callerName,
      callbackNumber: toCallerNumber(r.callbackNumber) ?? before.callbackNumber ?? before.callerNumber,
      serviceAddress: r.serviceAddress ?? before.serviceAddress,
      need: r.need ?? before.need ?? firstSentence(r.summary ?? before.summary),
      preferredTime: r.preferredTime ?? before.preferredTime,
      summary: r.summary ?? before.summary,
      transcript,
      recordingUrl: r.recordingUrl ?? before.recordingUrl,
      durationSec: before.durationSec ?? r.durationSec,
      urgency: urgency.level,
      urgentReason: urgency.reason,
      reviewFlags: auditTranscript(transcript),
    };
    await store.updateCall(callId, {
      stage: call.stage,
      endedAt: call.endedAt,
      callerName: call.callerName,
      callbackNumber: call.callbackNumber,
      serviceAddress: call.serviceAddress,
      need: call.need,
      preferredTime: call.preferredTime,
      summary: call.summary,
      transcript: call.transcript,
      recordingUrl: call.recordingUrl,
      durationSec: call.durationSec,
      urgency: call.urgency,
      urgentReason: call.urgentReason,
      reviewFlags: call.reviewFlags,
    });
    log.info('call_answered', { client_id: client.id, call_id: callId, urgency: call.urgency, flags: call.reviewFlags.length });

    if (urgency.level !== 'none') {
      await this.sendUrgentAlert(client, call, urgency.reason ?? 'Urgent call', urgency.level === 'safety');
    }
    await this.tellOwnerAnswered(client, call);
    if (calendar.enabled && client.booking.googleCalendar.enabled && call.preferredTime) {
      await calendar.addTentativeRequest(client, call).catch((e) => log.error('calendar_failed', { error: String(e) }));
    }
  }

  async handleMissed(callId: string, reason: MissedReason, r?: CallResult): Promise<void> {
    const { store, messenger, log } = this.d;
    const now = this.now();
    if (!(await store.claimOutcome(callId, 'missed', now))) return;
    const before = await store.getCall(callId);
    const client = before ? this.d.clients.get(before.clientId) : undefined;
    if (!before || !client) return;

    const urgency = this.urgencyFor(client, before, r);
    const call: CallRecord = {
      ...before,
      stage: 'ended',
      endedAt: before.endedAt ?? now,
      missedReason: reason,
      transcript: r?.transcript.length ? r.transcript : before.transcript,
      urgency: urgency.level,
      urgentReason: urgency.reason,
    };
    await store.updateCall(callId, {
      stage: 'ended',
      endedAt: call.endedAt,
      missedReason: reason,
      transcript: call.transcript,
      urgency: call.urgency,
      urgentReason: call.urgentReason,
    });
    log.info('call_missed', { client_id: client.id, call_id: callId, reason });
    if (reason === 'client_paused') return;

    // 1) Text the caller back.
    let textBack: TextBackResult;
    if (!client.textBack.enabled) textBack = 'disabled';
    else if (!call.callerNumber) textBack = 'hidden_number';
    else if (!toE164(call.callerNumber)) textBack = 'foreign_number';
    else if (await messenger.isOptedOut(client.id, call.callerNumber)) textBack = 'opted_out';
    else {
      const last = await store.lastTextbackTo(client.id, call.callerNumber);
      const cooldownMs = TEXTBACK_COOLDOWN_HOURS * HOUR_MS;
      if (last && this.d.clock.now().getTime() - new Date(last.createdAt).getTime() < cooldownMs) textBack = 'recently_texted';
      else if (await this.textBackLimitReached(client)) {
        textBack = 'limit_reached';
        await this.alertLimit(client, 'texts');
      }
      else if (!(await store.claim(callId, 'textbackSentAt', now))) textBack = 'sent';
      else {
        const out = await messenger.textCaller(client, call.callerNumber, textBackMessage(client), 'textback', { call });
        textBack = out.ok ? 'sent' : out.reason === 'opted_out' || out.reason === 'not_registered' ? out.reason : 'failed';
      }
    }

    // 2) Urgent alert if they mentioned an emergency before hanging up.
    if (urgency.level !== 'none') {
      await this.sendUrgentAlert(client, call, urgency.reason ?? 'Urgent call', urgency.level === 'safety');
    }

    // 3) Tell the owner.
    await this.tellOwnerMissed(client, call, textBack);
  }

  private async tellOwnerMissed(client: ClientConfig, call: CallRecord, textBack: TextBackResult): Promise<void> {
    const { store, messenger, settings } = this.d;
    // In a flood of hang-ups, stop alerting one by one. Emergencies always get through (sendUrgentAlert).
    const alerted = await store.countCalls({ clientId: client.id, sinceIso: this.since(HOUR_MS), kind: 'missed_and_alerted' });
    if (!(await store.claim(call.id, 'ownerNotifiedAt', this.now()))) return;
    if (alerted >= settings.limits.missedAlertsPerHour) return this.alertLimit(client, 'alerts');
    await messenger.textOwner(client, ownerMissedSms(client, call, settings.publicBaseUrl, textBack));
    await messenger.emailOwner(client, ownerEmail(client, call, settings.publicBaseUrl, textBack));
  }

  private async tellOwnerAnswered(client: ClientConfig, call: CallRecord): Promise<void> {
    const { store, messenger, settings } = this.d;
    if (!(await store.claim(call.id, 'ownerNotifiedAt', this.now()))) return;
    await messenger.textOwner(client, ownerAnsweredSms(client, call, settings.publicBaseUrl));
    await messenger.emailOwner(client, ownerEmail(client, call, settings.publicBaseUrl));
  }

  /**
   * Why an owner text didn't really reach their phone, or null if it did. Includes "log" mode
   * (texts only recorded) while emails are live, e.g. when trying the real AI before texting is on.
   */
  private ownerTextNotDelivered(sent: SendOutcome): string | null {
    if (!sent.ok) return sent.reason;
    const { messenger } = this.d;
    return !messenger.textsAreLive && messenger.emailsAreLive ? 'texts_not_live' : null;
  }

  private async sendUrgentAlert(client: ClientConfig, call: CallRecord, reason: string, safety: boolean): Promise<void> {
    if (!(await this.d.store.claim(call.id, 'urgentNotifiedAt', this.now()))) return;
    this.d.log.info('urgent_alert', { client_id: client.id, call_id: call.id, safety });
    const { messenger, settings } = this.d;
    const sent = await messenger.textOwner(client, ownerUrgentSms(client, call, settings.publicBaseUrl, reason, safety), { urgent: true });
    // If the URGENT text didn't reach the owner's phone, email the alert right away instead of
    // leaving them to find out from the end-of-call summary.
    const notDelivered = this.ownerTextNotDelivered(sent);
    if (notDelivered) {
      await messenger.emailOwner(client, ownerUrgentEmail(client, call, settings.publicBaseUrl, reason, safety, notDelivered));
    }
  }

  // =====================================================================
  // Texts coming in
  // =====================================================================

  async inboundSms(p: { from: string; to: string; body: string; messageSid: string }): Promise<void> {
    const { clients, store, messenger, clock, log, leads, reviews } = this.d;
    const client = clients.byTwilioNumber(p.to);
    const from = toCallerNumber(p.from);
    if (!client || !from) return;
    const body = p.body.trim().slice(0, 1600);

    if (messenger.isOwner(client, from)) return this.ownerCommand(client, body);

    const since = new Date(clock.now().getTime() - 30 * 86_400_000).toISOString();
    const recentCall = await store.findRecentCallFrom(client.id, from, since);
    // Add-ons: is this a lead we're following up with, or a customer we asked for a review?
    const lead = await leads.leadForPhone(client, from);
    const review = await store.lastReviewRequestTo(client.id, from, since);
    await store.addMessage({
      id: newId(),
      clientId: client.id,
      callId: recentCall?.id ?? null,
      direction: 'in',
      purpose: 'inbound',
      otherNumber: from,
      body,
      providerSid: p.messageSid || null,
      delivery: 'received',
      createdAt: clock.now().toISOString(),
      leadId: lead?.id ?? null,
      reviewId: review?.id ?? null,
    });

    const keyword = classifyKeyword(body);
    if (keyword === 'stop') {
      await messenger.optOut(client.id, from);
      // STOP also ends lead follow-ups and any review request or reminder still to come.
      await leads.optedOut(client, from);
      await reviews.stopFor(client.id, from);
      log.info('opt_out', { client_id: client.id, from });
      await messenger.textCaller(client, from, optOutConfirmText(client), 'keyword_reply', {
        call: recentCall,
        inboundJustReceived: true,
        isOptOutConfirmation: true,
      });
      // "Dont text me, just call me, my kitchen is flooding": no more texts, but the owner must still hear it.
      const danger = detectUrgency(body, { month: localParts(clock.now(), client.timeZone).month, ...client.urgent });
      if (danger.level !== 'none' || asksForACall(body)) await this.forwardToOwner(client, recentCall, from, body, null, danger, true);
      return;
    }
    if (keyword === 'help') {
      await messenger.textCaller(client, from, helpText(client), 'keyword_reply', { call: recentCall, inboundJustReceived: true });
      return;
    }
    if (keyword === 'start' && (await messenger.isOptedOut(client.id, from))) {
      await messenger.optIn(client.id, from);
      await messenger.textCaller(client, from, optInConfirmText(client), 'keyword_reply', { call: recentCall, inboundJustReceived: true });
      return;
    }

    // A real reply: pass it to the owner. We don't auto-reply to normal messages.
    // If it's from a lead, their follow-ups stop the moment they reply.
    const openLead = lead && (lead.status === 'new' || lead.status === 'contacted' || lead.status === 'replied') ? lead : null;
    if (lead) await leads.replied(lead);
    const month = localParts(clock.now(), client.timeZone).month;
    const urgency = detectUrgency(body, { month, ...client.urgent });
    if (urgency.level === 'safety') {
      await messenger.textCaller(client, from, safetyText(client), 'safety', { call: recentCall, inboundJustReceived: true });
    }
    await this.forwardToOwner(client, recentCall, from, body, openLead, urgency);
  }

  /** Passes a caller's text on to the owner, as URGENT when it sounds like an emergency. */
  private async forwardToOwner(
    client: ClientConfig,
    recentCall: CallRecord | null,
    from: string,
    body: string,
    openLead: LeadRecord | null,
    urgency: UrgencyResult,
    noTexts = false,
  ): Promise<void> {
    const { store, messenger } = this.d;
    const urgent = urgency.level !== 'none';
    const forward = ownerForwardSms(client, recentCall, from, body, openLead, noTexts);
    const sms = urgent ? `URGENT - ${forward}` : forward;
    const sent = await messenger.textOwner(client, sms, { urgent });
    // Didn't reach the owner's cell (e.g. texting registration still pending): email it now instead.
    const notDelivered = this.ownerTextNotDelivered(sent);
    if (notDelivered) await messenger.emailOwner(client, ownerForwardEmail(client, recentCall, from, sms, urgent, notDelivered, openLead));
    if (recentCall && urgency.level !== 'none') {
      const merged = mergeUrgency(
        recentCall.urgency !== 'none' ? { level: recentCall.urgency, reasons: recentCall.urgentReason ? [recentCall.urgentReason] : [] } : NO_URGENCY,
        urgency,
      );
      // The forward above already went out as URGENT, so mark the call's urgent alert as sent.
      await store.claim(recentCall.id, 'urgentNotifiedAt', this.now());
      await store.updateCall(recentCall.id, { urgency: merged.level, urgentReason: merged.reasons.join('; ') });
    }
  }

  /**
   * The owner can text the assistant number:
   *   BOOKED K7Q2 / CALLED K7Q2     update a call
   *   DONE K7Q2                     the job is finished: send that customer a review request
   *   BOOKED L7Q2K / DONE L7Q2K     a lead is booked / dealt with (both stop the follow-ups)
   * Call codes are 4 characters; lead codes are 5 and start with L.
   */
  private async ownerCommand(client: ClientConfig, body: string): Promise<void> {
    const { store, messenger, leads, reviews } = this.d;
    const reply = (t: string) => messenger.textOwner(client, ownerCommandReply(client, t));

    const keyword = classifyKeyword(body);
    if (keyword === 'stop') {
      await messenger.optOut(client.id, client.owner.cellPhone);
      return; // Twilio sends the standard opt-out confirmation; alerts continue by email only.
    }
    if (keyword === 'start') {
      await messenger.optIn(client.id, client.owner.cellPhone);
      await reply('Alerts are back on.');
      return;
    }

    const m = /^\s*(booked|book|called back|called|callback|new|reopen|done|finished|completed|complete)\s*#?\[?([a-z0-9]{4,5})\]?\s*\.?\s*$/i.exec(body);
    if (!m) {
      await reply(
        `To update a call, text BOOKED or CALLED and the 4-letter code. Example: BOOKED K7Q2${
          client.reviews.enabled ? '. When a job is finished, text DONE and the code to send a review request.' : ''
        }`,
      );
      return;
    }
    const word = m[1]!.toLowerCase();
    const code = m[2]!.toUpperCase();
    const done = /^(done|finished|complete)/.test(word);

    if (code.length === 5) {
      const lead = code.startsWith('L') ? await store.getLeadByRef(client.id, code) : null;
      if (!lead) {
        await reply(`Couldn't find a lead with code ${code}.`);
        return;
      }
      const who = lead.name ?? (lead.phone ? formatPhone(lead.phone) : (lead.email ?? 'this lead'));
      if (word.startsWith('book')) {
        await leads.markBooked(lead);
        await reply(`Got it. [${lead.ref}] ${who} is marked booked. Follow-ups stopped.`);
      } else if (done) {
        await leads.markDone(lead);
        await reply(`Got it. [${lead.ref}] ${who} is marked done. Follow-ups stopped.`);
      } else {
        await reply(`For a lead, text BOOKED ${lead.ref} when it's booked, or DONE ${lead.ref} to stop the follow-ups.`);
      }
      return;
    }

    const call = await store.getCallByRef(client.id, code);
    if (!call) {
      await reply(`Couldn't find a call with code ${code}.`);
      return;
    }
    if (done) {
      // Job finished: the customer gets the same review request as every other customer.
      const result = await reviews.jobDone(client, {
        name: call.callerName,
        phone: call.callbackNumber ?? call.callerNumber,
        source: 'call',
        callId: call.id,
      });
      if (result.ok) await store.updateCall(call.id, { status: 'booked' });
      await reply(`[${call.ref}] ${jobDoneMessage(client, call.callerName, result)}`);
      return;
    }
    const status: CallStatus = word.startsWith('book') ? 'booked' : word === 'new' || word === 'reopen' ? 'new' : 'called_back';
    await store.updateCall(call.id, { status });
    const label = status === 'booked' ? 'booked' : status === 'called_back' ? 'called back' : 'new';
    await reply(`Got it. [${call.ref}] ${call.callerName ?? formatPhone(call.callerNumber)} is marked ${label}.`);
  }

  async smsStatus(p: { messageSid: string; status: string }): Promise<void> {
    if (p.messageSid) await this.d.store.updateMessageDelivery(p.messageSid, p.status);
  }

  // =====================================================================
  // Every 5 minutes (Cloudflare cron)
  // =====================================================================

  /** Everything the 5-minute job does: tidy up calls, then send add-on messages that have come due. */
  async everyFiveMinutes(): Promise<void> {
    const { messenger, clients, reviews, leads, log } = this.d;
    const jobs: Array<[string, () => Promise<unknown>]> = [
      ['sweep', () => this.sweep()],
      ['lost_alerts', () => this.retryLostAlerts()],
      ['owner_emails', () => messenger.retryOwnerEmails((id) => clients.get(id))],
      ['reviews', () => reviews.processDue()],
      ['leads', () => leads.processDue()],
    ];
    // One job failing (or one bad record in it) must never stop the others.
    for (const [job, work] of jobs) {
      try {
        await work();
      } catch (e) {
        log.error('scheduled_job_failed', { job, error: String(e) });
      }
    }
  }

  /** Calls whose owner alert never went out because something failed halfway: send it now, late but not lost. */
  private async retryLostAlerts(): Promise<void> {
    const { store, clients, log } = this.d;
    for (const call of await store.listUnalertedCalls(this.since(ALERT_RETRY_HOURS * HOUR_MS), this.since(5 * 60_000))) {
      const client = clients.get(call.clientId);
      if (!client) continue;
      try {
        log.warn('alert_was_lost_retrying', { client_id: client.id, call_id: call.id });
        if (call.urgency !== 'none') await this.sendUrgentAlert(client, call, call.urgentReason ?? 'Urgent call', call.urgency === 'safety');
        if (call.outcome === 'missed') await this.tellOwnerMissed(client, call, await this.textBackOnRecord(client, call));
        else if (call.outcome === 'ai_answered') await this.tellOwnerAnswered(client, call);
      } catch (e) {
        log.error('alert_retry_failed', { call_id: call.id, error: String(e) });
      }
    }
  }

  /** What happened to a call's text-back, worked out afterwards from the saved messages. */
  private async textBackOnRecord(client: ClientConfig, call: CallRecord): Promise<TextBackResult> {
    if (!client.textBack.enabled) return 'disabled';
    if (!call.callerNumber) return 'hidden_number';
    if (!toE164(call.callerNumber)) return 'foreign_number';
    const texts = (await this.d.store.listMessagesForCall(call.id)).filter((m) => m.direction === 'out' && m.purpose === 'textback');
    return texts.some((m) => !/^(failed|undelivered|not sent)/.test(m.delivery)) ? 'sent' : 'failed';
  }

  async sweep(): Promise<{ resolved: number; deleted: number }> {
    const { store, clock, settings, log } = this.d;
    const cutoff = new Date(clock.now().getTime() - UNRESOLVED_AFTER_MINUTES * 60_000).toISOString();
    const stuck = await store.listUnresolvedCalls(cutoff);
    let resolved = 0;
    for (const call of stuck) {
      try {
        await this.resolveStuckCall(call);
        resolved++;
      } catch (e) {
        log.error('sweep_call_failed', { call_id: call.id, error: String(e) });
      }
    }
    const retentionCutoff = new Date(clock.now().getTime() - settings.retentionDays * 86_400_000).toISOString();
    const deleted = await store.deleteOlderThan(retentionCutoff);
    if (stuck.length || deleted) log.info('sweep', { resolved, deleted });
    return { resolved, deleted };
  }

  private async resolveStuckCall(call: CallRecord): Promise<void> {
    if (call.stage === 'owner_answered') await this.d.store.claimOutcome(call.id, 'owner_answered', this.now());
    else if (call.aiConnectedAt) {
      // The AI took the call but never sent its final report. Use whatever we have.
      if (callerWordCount(call.transcript) >= MIN_CALLER_WORDS) await this.handleAnswered(call.id, resultFromRecord(call));
      else await this.handleMissed(call.id, 'no_ai_result');
    } else await this.handleMissed(call.id, 'hung_up_early');
  }
}

function firstSentence(s: string | null | undefined): string | null {
  if (!s) return null;
  const m = /^(.{10,160}?[.!?])(\s|$)/.exec(s.trim());
  return (m ? m[1]! : s.trim().slice(0, 160)) || null;
}

function resultFromRecord(c: CallRecord): CallResult {
  return {
    transcript: c.transcript,
    summary: c.summary,
    callerName: c.callerName,
    callbackNumber: c.callbackNumber,
    serviceAddress: c.serviceAddress,
    need: c.need,
    preferredTime: c.preferredTime,
    isUrgent: null,
    urgentReason: null,
    recordingUrl: c.recordingUrl,
    durationSec: c.durationSec,
  };
}

export function blankCall(): Omit<CallRecord, 'id' | 'clientId' | 'ref' | 'createdAt' | 'updatedAt' | 'startedAt' | 'stage'> {
  return {
    twilioCallSid: null,
    provider: null,
    providerCallId: null,
    outcome: null,
    missedReason: null,
    status: 'new',
    callerNumber: null,
    callerName: null,
    callbackNumber: null,
    serviceAddress: null,
    need: null,
    preferredTime: null,
    summary: null,
    transcript: [],
    recordingUrl: null,
    durationSec: null,
    urgency: 'none',
    urgentReason: null,
    reviewFlags: [],
    endedAt: null,
    aiConnectedAt: null,
    ownerNotifiedAt: null,
    urgentNotifiedAt: null,
    textbackSentAt: null,
  };
}

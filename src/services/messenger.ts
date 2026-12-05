/**
 * The ONLY way this system sends a text or an email. It enforces the texting rules:
 *
 * 1. We only text people who called (or texted) this business in the last 30 days, and the owner.
 * 2. Every text includes the business name and "Reply STOP to opt out" (see compliantSms).
 * 3. Nobody who replied STOP gets another text (except the one-time STOP confirmation).
 * 4. Message bodies to callers are kept for the dashboard; owner alerts are not stored.
 * 5. With live texting on, a client's texts only go out once their own texting registration
 *    (A2P 10DLC Messaging Service) is in their config file. Unregistered texts get blocked or fined.
 */
import type { EmailSender } from '../adapters/email';
import type { SmsGateway } from '../adapters/sms/types';
import { SmsSendError } from '../adapters/sms/types';
import type { ClientConfig } from '../config/types';
import { compliantSms } from '../core/messages';
import type { Email } from '../core/summary';
import { newId, sha256Hex } from '../lib/crypto';
import type { Logger } from '../lib/log';
import { samePhone, toE164 } from '../lib/phone';
import type { Clock } from '../lib/time';
import type { CallRecord, MessageRecord, Store } from '../store/types';

export const CALLER_CONTACT_WINDOW_DAYS = 30;

export type CallerTextPurpose = 'textback' | 'reply' | 'safety' | 'keyword_reply';

export type SendOutcome =
  | { ok: true; sid: string | null }
  | { ok: false; reason: 'invalid_number' | 'not_a_caller' | 'opted_out' | 'not_registered' | 'send_failed'; detail?: string };

export class Messenger {
  constructor(
    private deps: {
      store: Store;
      sms: SmsGateway;
      email: EmailSender;
      clock: Clock;
      log: Logger;
      statusCallbackUrl?: string;
    },
  ) {}

  /** One-way hash so the opt-out list doesn't hold phone numbers. */
  static optOutHash(clientId: string, number: string): Promise<string> {
    return sha256Hex(`nmaj-optout:${clientId}:${number}`);
  }

  async isOptedOut(clientId: string, number: string): Promise<boolean> {
    const n = toE164(number);
    if (!n) return false;
    return this.deps.store.isOptedOut(clientId, await Messenger.optOutHash(clientId, n));
  }

  async optOut(clientId: string, number: string): Promise<void> {
    const n = toE164(number);
    if (n) await this.deps.store.addOptOut(clientId, await Messenger.optOutHash(clientId, n), this.deps.clock.now().toISOString());
  }

  async optIn(clientId: string, number: string): Promise<void> {
    const n = toE164(number);
    if (n) await this.deps.store.removeOptOut(clientId, await Messenger.optOutHash(clientId, n));
  }

  /**
   * Text someone who contacted the business.
   * `inboundJustReceived` = they just texted us (lets us answer HELP/STOP from anyone, as carriers require).
   */
  async textCaller(
    client: ClientConfig,
    to: string,
    body: string,
    purpose: CallerTextPurpose,
    opts: { call?: CallRecord | null; inboundJustReceived?: boolean; isOptOutConfirmation?: boolean } = {},
  ): Promise<SendOutcome> {
    const { store, clock, log } = this.deps;
    const number = toE164(to);
    if (!number) return { ok: false, reason: 'invalid_number' };

    // Rule 1: only people who called (or just texted) this business.
    if (!opts.inboundJustReceived) {
      const since = new Date(clock.now().getTime() - CALLER_CONTACT_WINDOW_DAYS * 86_400_000).toISOString();
      const recent = await store.findRecentCallFrom(client.id, number, since);
      if (!recent) {
        log.warn('sms_blocked_not_a_caller', { client_id: client.id, to: number });
        return { ok: false, reason: 'not_a_caller' };
      }
    }

    // Rule 3: never text someone who opted out (the STOP confirmation itself is the one exception).
    if (!opts.isOptOutConfirmation && (await this.isOptedOut(client.id, number))) {
      log.info('sms_skipped_opted_out', { client_id: client.id, to: number });
      return { ok: false, reason: 'opted_out' };
    }

    // Rule 2: business name + STOP footer (the STOP confirmation must not ask them to reply STOP again).
    const text = opts.isOptOutConfirmation ? body : compliantSms(body, client.businessName);
    return this.send(client, number, text, async (sid, delivery) => {
      const m: MessageRecord = {
        id: newId(),
        clientId: client.id,
        callId: opts.call?.id ?? null,
        direction: 'out',
        purpose,
        otherNumber: number,
        body: text,
        providerSid: sid,
        delivery,
        createdAt: clock.now().toISOString(),
      };
      await store.addMessage(m);
    });
  }

  /** Text the business owner (and, for urgent alerts, the extra on-call numbers). */
  async textOwner(client: ClientConfig, body: string, opts: { urgent?: boolean } = {}): Promise<SendOutcome> {
    const recipients = [client.owner.cellPhone, ...(opts.urgent ? client.owner.alsoTextForUrgent : [])];
    const text = compliantSms(body, client.businessName);
    let first: SendOutcome | null = null;
    for (const r of recipients) {
      const n = toE164(r);
      let outcome: SendOutcome;
      if (!n) outcome = { ok: false, reason: 'invalid_number' };
      else if (await this.isOptedOut(client.id, n)) {
        this.deps.log.warn('owner_opted_out_of_texts', { client_id: client.id });
        outcome = { ok: false, reason: 'opted_out' };
      } else outcome = await this.send(client, n, text);
      first ??= outcome;
    }
    return first ?? { ok: false, reason: 'invalid_number' };
  }

  async emailOwner(client: ClientConfig, email: Email): Promise<boolean> {
    try {
      await this.deps.email.send({ to: client.owner.email, ...email });
      return true;
    } catch (e) {
      this.deps.log.error('owner_email_failed', { client_id: client.id, error: String(e) });
      return false;
    }
  }

  /** True when texts really go out. In "log" mode (test mode, or SMS_MODE=log) they're only recorded. */
  get textsAreLive(): boolean {
    return this.deps.sms.live;
  }

  get emailsAreLive(): boolean {
    return this.deps.email.live;
  }

  /** False while live texting is on but this client's texting registration isn't set up (texts are held). */
  canText(client: ClientConfig): boolean {
    return !(this.deps.sms.live && !client.phone.messagingServiceSid);
  }

  isOwner(client: ClientConfig, number: string): boolean {
    return samePhone(number, client.owner.cellPhone);
  }

  private async send(
    client: ClientConfig,
    to: string,
    body: string,
    record?: (sid: string | null, delivery: string) => Promise<void>,
  ): Promise<SendOutcome> {
    // Rule 5: no live texts for a client whose texting registration isn't set up yet.
    if (!this.canText(client)) {
      this.deps.log.warn('sms_held_not_registered', { client_id: client.id });
      await record?.(null, 'not sent: texting registration pending');
      return { ok: false, reason: 'not_registered' };
    }
    try {
      const res = await this.deps.sms.send({
        from: client.phone.twilioNumber,
        to,
        body,
        statusCallbackUrl: this.deps.sms.live ? this.deps.statusCallbackUrl : undefined,
        messagingServiceSid: client.phone.messagingServiceSid,
      });
      await record?.(res.sid, res.status);
      return { ok: true, sid: res.sid };
    } catch (e) {
      const code = e instanceof SmsSendError ? e.code : null;
      // 21610 = the person replied STOP to this number at the carrier/Twilio level. Respect it here too.
      if (code === 21610) await this.optOut(client.id, to);
      this.deps.log.error('sms_send_failed', { client_id: client.id, to, code, error: String(e) });
      await record?.(null, 'failed');
      return { ok: false, reason: code === 21610 ? 'opted_out' : 'send_failed', detail: String(e) };
    }
  }
}

/**
 * The ONLY way this system sends a text or an email. It enforces the texting rules:
 *
 * 1. We only text people who called (or texted) this business in the last 30 days, and the owner.
 * 2. Every text includes the business name and "Reply STOP to opt out" (see compliantSms).
 * 3. Nobody who replied STOP gets another text (except the one-time STOP confirmation).
 * 4. Message bodies to callers are kept for the dashboard; owner alerts are not stored.
 * 5. With live texting on, a client's texts only go out once their own texting registration
 *    (A2P 10DLC Messaging Service) is in their config file. Unregistered texts get blocked or fined.
 * 6. Add-on texts (review requests, lead follow-ups) only go to a customer or lead we have on record,
 *    to the phone number on that record, and only during the client's texting hours (8 AM to 8 PM
 *    local time by default). See textContact.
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
import { type Clock, withinTextHours } from '../lib/time';
import type { CallRecord, LeadRecord, NewMessage, ReviewRequest, Store } from '../store/types';

export const CALLER_CONTACT_WINDOW_DAYS = 30;
/** Keep trying to deliver a failed owner email for this long. */
export const OWNER_EMAIL_RETRY_HOURS = 24;

export type CallerTextPurpose = 'textback' | 'reply' | 'safety' | 'keyword_reply';

/** Add-on texts: review requests and lead follow-ups. */
export type ContactTextPurpose = 'review_request' | 'review_reminder' | 'lead_first' | 'lead_followup';

/** Who an add-on text is for. The record must already be in the database. */
export type Contact = { lead: LeadRecord } | { review: ReviewRequest };

export type SendFailure =
  | 'invalid_number'
  | 'not_a_caller'
  | 'not_a_contact'
  | 'opted_out'
  | 'quiet_hours'
  | 'not_registered'
  | 'send_failed';

export type SendOutcome = { ok: true; sid: string | null } | { ok: false; reason: SendFailure; detail?: string };

export interface LeadEmail extends Email {
  /** Where the lead's reply goes. */
  replyTo?: string;
}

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
      const m: NewMessage = {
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

  /**
   * Text a customer (review request) or a lead (follow-up). On top of the usual rules:
   * - the person must be on record: a lead who gave us this phone number, or the customer of a
   *   finished job. We re-read the record from the database, so a made-up one can't be passed in;
   * - never outside the client's texting hours (the caller reschedules for the next morning);
   * - never to a lead whose follow-ups were stopped.
   */
  async textContact(client: ClientConfig, contact: Contact, body: string, purpose: ContactTextPurpose): Promise<SendOutcome> {
    const { store, clock, log } = this.deps;
    let number: string | null;
    let leadId: string | null = null;
    let reviewId: string | null = null;
    let callId: string | null = null;
    if ('lead' in contact) {
      const lead = await store.getLead(contact.lead.id);
      if (!lead || lead.clientId !== client.id || !lead.phone || lead.status === 'stopped') {
        log.warn('sms_blocked_not_a_contact', { client_id: client.id, purpose });
        return { ok: false, reason: 'not_a_contact' };
      }
      number = toE164(lead.phone);
      leadId = lead.id;
    } else {
      const review = await store.getReviewRequest(contact.review.id);
      if (!review || review.clientId !== client.id) {
        log.warn('sms_blocked_not_a_contact', { client_id: client.id, purpose });
        return { ok: false, reason: 'not_a_contact' };
      }
      number = toE164(review.customerPhone);
      reviewId = review.id;
      leadId = review.leadId;
      callId = review.callId;
    }
    if (!number) return { ok: false, reason: 'invalid_number' };

    if (!withinTextHours(clock.now(), client.timeZone, client.customerTextHours)) {
      log.info('sms_waiting_for_texting_hours', { client_id: client.id, purpose });
      return { ok: false, reason: 'quiet_hours' };
    }
    if (await this.isOptedOut(client.id, number)) {
      log.info('sms_skipped_opted_out', { client_id: client.id, to: number });
      return { ok: false, reason: 'opted_out' };
    }

    const text = compliantSms(body, client.businessName);
    const to = number;
    return this.send(client, to, text, async (sid, delivery) => {
      await store.addMessage({
        id: newId(),
        clientId: client.id,
        callId,
        direction: 'out',
        purpose,
        otherNumber: to,
        body: text,
        providerSid: sid,
        delivery,
        createdAt: clock.now().toISOString(),
        channel: 'sms',
        leadId,
        reviewId,
      });
    });
  }

  /** One-way hash so the email opt-out list doesn't hold email addresses. */
  static emailOptOutHash(clientId: string, email: string): Promise<string> {
    return sha256Hex(`nmaj-optout-email:${clientId}:${email.trim().toLowerCase()}`);
  }

  async isEmailOptedOut(clientId: string, email: string): Promise<boolean> {
    return this.deps.store.isOptedOut(clientId, await Messenger.emailOptOutHash(clientId, email));
  }

  async optOutEmail(clientId: string, email: string): Promise<void> {
    await this.deps.store.addOptOut(clientId, await Messenger.emailOptOutHash(clientId, email), this.deps.clock.now().toISOString());
  }

  /**
   * Email a lead, from the business. Only to the address the lead gave us, never after they
   * unsubscribed, and never once their follow-ups were stopped. Kept in the lead's conversation.
   */
  async emailLead(client: ClientConfig, leadRef: LeadRecord, email: LeadEmail, purpose: 'lead_first' | 'lead_followup'): Promise<boolean> {
    const { store, clock, log } = this.deps;
    const lead = await store.getLead(leadRef.id);
    if (!lead || lead.clientId !== client.id || !lead.email || lead.status === 'stopped') return false;
    if (await this.isEmailOptedOut(client.id, lead.email)) return false;
    let delivery: string;
    let ok = true;
    try {
      await this.deps.email.send({
        to: lead.email,
        subject: email.subject,
        text: email.text,
        html: email.html,
        replyTo: email.replyTo ?? client.owner.email,
        fromName: client.businessName,
      });
      delivery = this.deps.email.live ? 'sent' : 'logged';
    } catch (e) {
      log.error('lead_email_failed', { client_id: client.id, error: String(e) });
      delivery = 'failed';
      ok = false;
    }
    await store.addMessage({
      id: newId(),
      clientId: client.id,
      callId: null,
      direction: 'out',
      purpose,
      otherNumber: lead.email,
      body: `${email.subject}\n\n${email.text}`,
      providerSid: null,
      delivery,
      createdAt: clock.now().toISOString(),
      channel: 'email',
      leadId: lead.id,
    });
    return ok;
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

  /**
   * Email the business owner. If the email company is down, the email waits in the database and the
   * 5-minute job tries again (see retryOwnerEmails), so an alert is late instead of lost.
   */
  async emailOwner(client: ClientConfig, email: Email): Promise<boolean> {
    const { store, clock, log } = this.deps;
    try {
      await this.deps.email.send({ to: client.owner.email, ...email });
      return true;
    } catch (e) {
      log.error('owner_email_failed', { client_id: client.id, error: String(e) });
    }
    try {
      await store.queueOwnerEmail({
        id: newId(),
        clientId: client.id,
        subject: email.subject,
        text: email.text,
        html: email.html,
        createdAt: clock.now().toISOString(),
      });
    } catch (e) {
      log.error('owner_email_lost', { client_id: client.id, error: String(e) });
    }
    return false;
  }

  /** Tries the waiting owner emails again. Stops at the first failure: the email company is still down. */
  async retryOwnerEmails(clientFor: (id: string) => ClientConfig | undefined): Promise<number> {
    const { store, clock, log } = this.deps;
    const oldest = clock.now().getTime() - OWNER_EMAIL_RETRY_HOURS * 3_600_000;
    let sent = 0;
    for (const e of await store.listQueuedOwnerEmails(20)) {
      const client = clientFor(e.clientId);
      if (!client || new Date(e.createdAt).getTime() < oldest) {
        log.error('owner_email_given_up', { client_id: e.clientId, subject: e.subject });
        await store.deleteQueuedOwnerEmail(e.id);
        continue;
      }
      try {
        await this.deps.email.send({ to: client.owner.email, subject: e.subject, text: e.text, html: e.html });
      } catch (err) {
        log.error('owner_email_retry_failed', { client_id: e.clientId, error: String(err) });
        break;
      }
      await store.deleteQueuedOwnerEmail(e.id);
      sent++;
    }
    return sent;
  }

  /** Email S4D itself (e.g. a client hit a spending limit). Does nothing when no address is set. */
  async emailStaff(to: string, email: Email): Promise<void> {
    if (!to) return;
    await this.deps.email.send({ to, ...email }).catch((e) => this.deps.log.error('staff_email_failed', { error: String(e) }));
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

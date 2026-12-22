/**
 * ADD-ON: Lead Follow-Up.
 *
 *   A lead comes in (website form -> webhook, or an email the owner forwards)
 *     -> within about a minute: a text and an email to the lead, from the business
 *     -> an alert to the owner with the lead's details
 *     -> follow-ups on the client's schedule (default Day 1, 3 and 7), a different message each time
 *   Follow-ups stop the moment the lead replies, books, opts out or the owner marks them done.
 *
 * Texts only go to leads who gave their phone number, only in texting hours, and only once the
 * client's texting registration is in place: all enforced by the Messenger, not here.
 */
import type { ClientRegistry } from '../config/registry';
import type { ClientConfig } from '../config/types';
import { parseLeadEmail, parseRawEmail, replyTextOnly } from '../core/inbound-email';
import {
  leadContactNote,
  leadFirstEmail,
  leadFirstText,
  leadFollowUpEmail,
  leadFollowUpText,
  type LeadTextNote,
  ownerFollowUpDueEmail,
  ownerLeadAgainEmail,
  ownerLeadEmail,
  ownerLeadEmailReply,
  ownerLeadEmailReplySms,
  ownerLeadSms,
} from '../core/lead-messages';
import { newId } from '../lib/crypto';
import { isValidLinkCode, leadEmailStopUrl, leadReplyAddress } from '../lib/links';
import type { Logger } from '../lib/log';
import { toE164 } from '../lib/phone';
import { addDays, type Clock, nextTextTime, withinTextHours } from '../lib/time';
import type { Settings } from '../settings';
import type { LeadRecord, LeadSource, Store } from '../store/types';
import type { Messenger, SendFailure } from './messenger';

/** The same person writing again within this many days is added to their existing lead. */
export const SAME_LEAD_WINDOW_DAYS = 7;
/** More new leads than this in one hour looks like a spam attack on the form: nothing is auto-sent. */
export const MAX_LEADS_PER_HOUR = 20;
/** The same guard for a slow, all-day attack: a robot can type strangers' numbers into a form for hours. */
export const MAX_LEADS_PER_DAY = 40;
/** The same person sending the form over and over: the owner is emailed about this many of them a day. */
export const MAX_REPEAT_EMAILS_PER_DAY = 5;
/** A text from this phone counts as a reply to a lead for this long after the lead came in. */
export const LEAD_REPLY_WINDOW_DAYS = 60;

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

export interface LeadInput {
  source: LeadSource;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  message?: string | null;
}

export type NewLeadResult =
  | { ok: false; reason: 'not_enabled' | 'empty' }
  | { ok: true; lead: LeadRecord; duplicate: boolean };

export interface LeadServiceDeps {
  settings: Settings;
  clients: ClientRegistry;
  store: Store;
  messenger: Messenger;
  clock: Clock;
  log: Logger;
}

function tidy(s: string | null | undefined, max: number): string | null {
  const t = (s ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
  return t ? t.slice(0, max) : null;
}

export class LeadService {
  constructor(private d: LeadServiceDeps) {}

  private nowIso(): string {
    return this.d.clock.now().toISOString();
  }

  /** When follow-up number `n` (1 = first) is due: that many days after the lead came in, in texting hours. */
  private followUpTime(client: ClientConfig, lead: LeadRecord, n: number): string | null {
    const days = client.leadFollowUp.followUpDays[n - 1];
    if (days === undefined) return null;
    const due = addDays(new Date(lead.createdAt), days);
    const now = this.d.clock.now();
    return nextTextTime(due.getTime() > now.getTime() ? due : now, client.timeZone, client.customerTextHours).toISOString();
  }

  // =====================================================================
  // A lead arrives
  // =====================================================================

  async newLead(client: ClientConfig, input: LeadInput): Promise<NewLeadResult> {
    const { store, messenger, settings, clock, log } = this.d;
    if (!client.active || !client.leadFollowUp.enabled) return { ok: false, reason: 'not_enabled' };

    const name = tidy(input.name, 80);
    // Texts only ever go to a number the lead gave us themselves.
    const phone = toE164(input.phone);
    const emailRaw = tidy(input.email, 200)?.toLowerCase() ?? null;
    const email = emailRaw && EMAIL_RE.test(emailRaw) ? emailRaw : null;
    const message = tidy(input.message, 1000);
    if (!name && !phone && !email && !message) return { ok: false, reason: 'empty' };

    const now = clock.now();
    const inquiry = async (lead: LeadRecord) =>
      store.addMessage({
        id: newId(),
        clientId: client.id,
        callId: null,
        direction: 'in',
        purpose: 'lead_inquiry',
        otherNumber: phone ?? email ?? 'unknown',
        body: message ?? '(no message)',
        providerSid: null,
        delivery: 'received',
        createdAt: this.nowIso(),
        channel: input.source === 'email' ? 'email' : 'form',
        leadId: lead.id,
      });

    // The same person again: keep one lead and one set of follow-ups.
    const existing = await store.findRecentLead(client.id, { phone, email }, addDays(now, -SAME_LEAD_WINDOW_DAYS).toISOString());
    if (existing) {
      await inquiry(existing);
      if (await this.claimOneOf(`lead-again:${existing.id}:${this.nowIso().slice(0, 10)}`, MAX_REPEAT_EMAILS_PER_DAY)) {
        await messenger.emailOwner(client, ownerLeadAgainEmail(client, existing, settings.publicBaseUrl, message));
      }
      log.info('lead_wrote_again', { client_id: client.id, lead_id: existing.id });
      return { ok: true, lead: existing, duplicate: true };
    }

    const flood =
      (await store.countLeadsSince(client.id, new Date(now.getTime() - 3_600_000).toISOString())) >= MAX_LEADS_PER_HOUR ||
      (await store.countLeadsSince(client.id, addDays(now, -1).toISOString())) >= MAX_LEADS_PER_DAY;
    const hasFollowUps = client.leadFollowUp.followUpDays.length > 0;
    let lead = await store.createLead({
      id: newId(),
      clientId: client.id,
      source: input.source,
      name,
      phone,
      email,
      message,
      status: 'new',
      stopReason: null,
      // With no phone there is no first text: start at the first follow-up (by email).
      touches: phone ? 0 : 1,
      nextActionAt: flood ? null : phone ? now.toISOString() : null,
      holdNote: flood ? 'Too many leads arrived at once, so nothing was sent automatically. Please check this one yourself.' : null,
      firstContactAt: null,
      lastContactAt: null,
      repliedAt: null,
    });
    await inquiry(lead);
    log.info('lead_received', { client_id: client.id, lead_id: lead.id, source: input.source, has_phone: !!phone, has_email: !!email });

    if (flood) {
      // One email an hour is enough to raise the alarm. All held leads are on the dashboard.
      if (await store.claimOnce(`lead-flood:${client.id}:${this.nowIso().slice(0, 13)}`, this.nowIso()))
        await messenger.emailOwner(client, ownerLeadEmail(client, lead, settings.publicBaseUrl, leadContactNote('held', false)));
      return { ok: true, lead, duplicate: false };
    }

    // 1) Email the lead right away (email isn't held back by texting hours or texting registration).
    let emailed = false;
    if (email) {
      emailed = await messenger.emailLead(client, lead, await this.withReplyTo(client, lead, leadFirstEmail(client, lead, await this.stopUrl(lead))), 'lead_first');
      if (emailed) await store.updateLead(lead.id, { status: 'contacted', firstContactAt: this.nowIso(), lastContactAt: this.nowIso() });
    }
    if (!phone && email && hasFollowUps) {
      await store.updateLead(lead.id, { nextActionAt: this.followUpTime(client, lead, 1) });
    }

    // 2) Text the lead (now, or first thing in the morning if it's outside texting hours).
    let note: LeadTextNote = 'no_phone';
    if (phone) {
      const res = await this.process(lead.id);
      note =
        res === 'sent'
          ? 'sent'
          : res === 'waiting'
            ? 'waiting_for_morning'
            : res === 'opted_out' || res === 'not_registered'
              ? res
              : 'failed';
    }

    // 3) Tell the owner, including whether we really reached the lead.
    lead = (await store.getLead(lead.id)) ?? lead;
    const noteText = leadContactNote(note, emailed);
    await messenger.textOwner(client, ownerLeadSms(client, lead, settings.publicBaseUrl, noteText));
    await messenger.emailOwner(client, ownerLeadEmail(client, lead, settings.publicBaseUrl, noteText));
    return { ok: true, lead, duplicate: false };
  }

  /** True for the first `max` calls with this key. */
  private async claimOneOf(key: string, max: number): Promise<boolean> {
    for (let i = 1; i <= max; i++) if (await this.d.store.claimOnce(`${key}:${i}`, this.nowIso())) return true;
    return false;
  }

  private stopUrl(lead: LeadRecord): Promise<string> {
    return leadEmailStopUrl(this.d.settings.publicBaseUrl, this.d.settings.addonsSecret, lead.id);
  }

  /** Replies to our emails come back to us (when the lead email domain is set up), so follow-ups can stop. */
  private async withReplyTo<T extends object>(client: ClientConfig, lead: LeadRecord, email: T): Promise<T & { replyTo?: string }> {
    const { settings } = this.d;
    const replyTo = await leadReplyAddress(settings.leadsEmailDomain, settings.addonsSecret, client.id, lead.ref);
    return { ...email, replyTo: replyTo ?? undefined };
  }

  // =====================================================================
  // The next automatic message
  // =====================================================================

  /**
   * Sends the next automatic message for one lead, if it is due.
   * Returns what happened: 'sent', 'waiting' (outside texting hours), 'nothing', or why a text failed.
   */
  async process(id: string): Promise<'sent' | 'waiting' | 'nothing' | SendFailure> {
    const { store, clients, clock, messenger, settings, log } = this.d;
    const lead = await store.getLead(id);
    if (!lead || !lead.nextActionAt || (lead.status !== 'new' && lead.status !== 'contacted')) return 'nothing';
    const now = clock.now();
    if (new Date(lead.nextActionAt).getTime() > now.getTime()) return 'nothing';

    const client = clients.get(lead.clientId);
    const days = client?.leadFollowUp.followUpDays ?? [];
    const step = lead.touches; // 0 = the first text, 1..n = follow-ups
    if (!client || !client.active || !client.leadFollowUp.enabled || step > days.length) {
      await store.updateLead(id, { nextActionAt: null });
      return 'nothing';
    }
    // Quiet hours: wait for the morning.
    if (!withinTextHours(now, client.timeZone, client.customerTextHours)) {
      await store.updateLead(id, { nextActionAt: nextTextTime(now, client.timeZone, client.customerTextHours).toISOString() });
      return 'waiting';
    }
    // Only one sender can take this step, and only while the lead is still being followed up.
    if (!(await store.claimLeadTouch(id, step, now.toISOString()))) return 'nothing';

    let textResult: 'sent' | SendFailure | null = null;
    if (lead.phone) {
      const body = step === 0 ? leadFirstText(client, lead) : leadFollowUpText(client, lead, step - 1, days.length);
      const out = await messenger.textContact(client, { lead }, body, step === 0 ? 'lead_first' : 'lead_followup');
      textResult = out.ok ? 'sent' : out.reason;
    }
    // Follow-ups go by email when there is no phone number, or the text couldn't go out.
    let emailed = false;
    if (step > 0 && textResult !== 'sent' && lead.email) {
      emailed = await messenger.emailLead(
        client,
        lead,
        await this.withReplyTo(client, lead, leadFollowUpEmail(client, lead, step - 1, days.length, await this.stopUrl(lead))),
        'lead_followup',
      );
    }
    const reached = textResult === 'sent' || emailed;
    if (reached) {
      await store.updateLead(id, {
        status: 'contacted',
        firstContactAt: lead.firstContactAt ?? now.toISOString(),
        lastContactAt: now.toISOString(),
      });
    } else if (step > 0 && (textResult === 'not_registered' || textResult === 'send_failed')) {
      // Texting isn't switched on yet and we have no email for them: the owner gets an email alert instead.
      await messenger.emailOwner(client, ownerFollowUpDueEmail(client, lead, settings.publicBaseUrl, textResult));
    }
    log.info('lead_touch', { client_id: client.id, lead_id: id, step, text: textResult ?? 'none', emailed });

    // Schedule the next follow-up, unless they can't be reached at all any more.
    const canReach = (lead.phone && textResult !== 'opted_out' && textResult !== 'invalid_number') || !!lead.email;
    const fresh = await store.getLead(id);
    if (fresh && (fresh.status === 'new' || fresh.status === 'contacted')) {
      await store.updateLead(id, { nextActionAt: canReach ? this.followUpTime(client, lead, step + 1) : null });
    }
    return textResult ?? (emailed ? 'sent' : 'nothing');
  }

  /** Called every 5 minutes: sends the follow-ups (and held-overnight first texts) that have come due. */
  async processDue(): Promise<number> {
    const due = await this.d.store.listDueLeads(this.nowIso());
    for (const l of due) {
      await this.process(l.id).catch((e) => this.d.log.error('lead_process_failed', { lead_id: l.id, error: String(e) }));
    }
    return due.length;
  }

  // =====================================================================
  // Things that stop the follow-ups
  // =====================================================================

  /** The lead this phone number belongs to, if any (for texts coming in). */
  leadForPhone(client: ClientConfig, phone: string): Promise<LeadRecord | null> {
    const since = addDays(this.d.clock.now(), -LEAD_REPLY_WINDOW_DAYS).toISOString();
    return this.d.store.findRecentLead(client.id, { phone }, since);
  }

  /** The lead texted us back (anything other than STOP/HELP): follow-ups stop right away. */
  async replied(lead: LeadRecord): Promise<void> {
    if (lead.status !== 'new' && lead.status !== 'contacted') return;
    await this.d.store.updateLead(lead.id, { status: 'replied', repliedAt: this.nowIso(), nextActionAt: null });
    this.d.log.info('lead_replied', { client_id: lead.clientId, lead_id: lead.id });
  }

  /** The lead texted STOP. */
  async optedOut(client: ClientConfig, phone: string): Promise<void> {
    const n = await this.d.store.stopLeadsFor(client.id, phone, this.nowIso());
    if (n) this.d.log.info('lead_opted_out', { client_id: client.id, leads: n });
  }

  async markBooked(lead: LeadRecord): Promise<void> {
    await this.d.store.updateLead(lead.id, { status: 'booked', stopReason: null, nextActionAt: null });
  }

  /** The owner says they've dealt with this lead: no more follow-ups. */
  async markDone(lead: LeadRecord): Promise<void> {
    if (lead.status === 'booked') {
      await this.d.store.updateLead(lead.id, { nextActionAt: null });
      return;
    }
    await this.d.store.updateLead(lead.id, { status: 'stopped', stopReason: 'owner_done', nextActionAt: null });
  }

  /** The "Stop these emails" link in an email to a lead. */
  async stopByEmailLink(leadId: string, code: string): Promise<'stopped' | 'bad_link'> {
    const { store, settings, messenger } = this.d;
    if (!(await isValidLinkCode(settings.addonsSecret, 'lead-email-stop', leadId, code))) return 'bad_link';
    const lead = await store.getLead(leadId);
    if (!lead) return 'stopped'; // already deleted: nothing more will be sent anyway
    if (lead.email) await messenger.optOutEmail(lead.clientId, lead.email);
    if (lead.status === 'new' || lead.status === 'contacted' || lead.status === 'replied') {
      await store.updateLead(lead.id, { status: 'stopped', stopReason: 'opted_out', nextActionAt: null });
    }
    return 'stopped';
  }

  // =====================================================================
  // Email coming in (forwarded leads, and replies to our emails)
  // =====================================================================

  /**
   * An email arrived at the lead address. `to` decides what it is:
   *   <client-id>.<code>@domain                 a lead the owner forwarded
   *   reply.<client-id>.<lead-code>.<code>@domain   a lead answering one of our emails
   * Returns false if the address isn't one of ours (the email is refused).
   */
  async inboundEmail(p: { to: string; raw: string }): Promise<boolean> {
    const { settings, clients, store, messenger, log } = this.d;
    const [local, domain] = p.to.trim().toLowerCase().split('@');
    if (!local || !domain || !settings.leadsEmailDomain || domain !== settings.leadsEmailDomain) return false;

    const reply = /^reply\.([a-z0-9-]+)\.([a-z0-9]{5})\.([0-9a-f]{12})$/.exec(local);
    if (reply) {
      const client = clients.get(reply[1]!);
      if (!client || !(await isValidLinkCode(settings.addonsSecret, 'lead-reply', `${client.id}:${reply[2]}`, reply[3]!, 12))) return false;
      const lead = await store.getLeadByRef(client.id, reply[2]!);
      if (!lead) return true; // old lead, already deleted
      const text = replyTextOnly(parseRawEmail(p.raw).text) || '(empty reply)';
      await store.addMessage({
        id: newId(),
        clientId: client.id,
        callId: null,
        direction: 'in',
        purpose: 'inbound',
        otherNumber: lead.email ?? 'unknown',
        body: text,
        providerSid: null,
        delivery: 'received',
        createdAt: this.nowIso(),
        channel: 'email',
        leadId: lead.id,
      });
      await this.replied(lead);
      await messenger.textOwner(client, ownerLeadEmailReplySms(client, lead, text));
      await messenger.emailOwner(client, ownerLeadEmailReply(client, lead, settings.publicBaseUrl, text));
      return true;
    }

    const inbox = /^([a-z0-9-]+)\.([0-9a-f]{12})$/.exec(local);
    if (!inbox) return false;
    const client = clients.get(inbox[1]!);
    if (!client || !(await isValidLinkCode(settings.addonsSecret, 'lead-inbox', client.id, inbox[2]!, 12))) return false;
    if (!client.leadFollowUp.enabled) return false;
    const mail = parseRawEmail(p.raw);
    const fields = parseLeadEmail(mail, {
      ignorePhones: [client.phone.twilioNumber, client.phone.businessNumber, client.owner.cellPhone, ...client.owner.alsoTextForUrgent],
      ignoreEmails: [client.owner.email],
    });
    const res = await this.newLead(client, { source: 'email', ...fields });
    if (!res.ok) log.warn('lead_email_not_used', { client_id: client.id, reason: res.reason });
    return true;
  }
}

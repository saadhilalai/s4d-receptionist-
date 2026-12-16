/**
 * ADD-ON: Review Requests.
 *
 *   Owner marks a job done (dashboard button, "DONE <code>" text, or the job-done form)
 *     -> the customer gets ONE short text with the business's Google review link
 *     -> if they haven't tapped it after N days (default 3): ONE reminder. Never a second.
 *
 * Every customer gets the same request (see core/review-messages.ts for why). Texts respect
 * STOP, the client's texting hours and the texting-registration gate, because they all go
 * through the Messenger.
 */
import type { ClientRegistry } from '../config/registry';
import type { ClientConfig } from '../config/types';
import { reviewLink, reviewNotSentEmail, reviewReminderText, reviewRequestText } from '../core/review-messages';
import { newId } from '../lib/crypto';
import { randomToken } from '../lib/links';
import type { Logger } from '../lib/log';
import { toE164 } from '../lib/phone';
import { addDays, type Clock, nextTextTime, withinTextHours } from '../lib/time';
import type { Settings } from '../settings';
import type { ReviewRequest, ReviewSource, Store } from '../store/types';
import type { Messenger } from './messenger';

/** Don't ask the same customer for a review twice within this many days. */
export const REVIEW_COOLDOWN_DAYS = 30;

export interface JobDoneInput {
  name: string | null;
  phone: string | null | undefined;
  source: ReviewSource;
  callId?: string | null;
  leadId?: string | null;
}

export type JobDoneResult =
  | { ok: false; reason: 'not_enabled' | 'invalid_number' | 'recently_asked' }
  | { ok: true; request: ReviewRequest; outcome: 'sent' | 'waiting_for_morning' | 'not_sent' };

/** One plain sentence for the owner about what happened. */
export function jobDoneMessage(client: ClientConfig, name: string | null, result: JobDoneResult): string {
  const who = name?.trim() || 'the customer';
  if (!result.ok) {
    if (result.reason === 'not_enabled') return 'Review requests are not switched on for this business.';
    if (result.reason === 'invalid_number') return "That doesn't look like a valid US mobile number, so no review request was sent.";
    return `${who} was already asked for a review in the last ${REVIEW_COOLDOWN_DAYS} days, so we didn't ask again.`;
  }
  if (result.outcome === 'sent') return `Review request sent to ${who}.`;
  if (result.outcome === 'waiting_for_morning')
    return `It's outside texting hours, so the review request to ${who} goes out in the morning.`;
  const why =
    result.request.notSentReason === 'opted_out'
      ? 'they opted out of texts'
      : result.request.notSentReason === 'not_registered'
        ? 'texting is not switched on for this business yet (we emailed you the wording)'
        : 'the text could not be sent (we emailed you the wording)';
  return `Review request to ${who} was NOT sent: ${why}.`;
}

export interface ReviewServiceDeps {
  settings: Settings;
  clients: ClientRegistry;
  store: Store;
  messenger: Messenger;
  clock: Clock;
  log: Logger;
}

export class ReviewService {
  constructor(private d: ReviewServiceDeps) {}

  private link(r: ReviewRequest): string {
    return reviewLink(this.d.settings.publicBaseUrl, r.token);
  }

  /** The owner says a job is finished. Queues the review request and sends it now if it's daytime. */
  async jobDone(client: ClientConfig, input: JobDoneInput): Promise<JobDoneResult> {
    const { store, clock, log } = this.d;
    if (!client.reviews.enabled || !client.reviews.googleReviewUrl) return { ok: false, reason: 'not_enabled' };
    const phone = toE164(input.phone);
    if (!phone) return { ok: false, reason: 'invalid_number' };

    const now = clock.now();
    const recent = await store.lastReviewRequestTo(client.id, phone, addDays(now, -REVIEW_COOLDOWN_DAYS).toISOString());
    if (recent && recent.status !== 'not_sent') return { ok: false, reason: 'recently_asked' };

    const request = await store.createReviewRequest({
      id: newId(),
      clientId: client.id,
      token: randomToken(),
      customerName: input.name?.replace(/\s+/g, ' ').trim().slice(0, 80) || null,
      customerPhone: phone,
      source: input.source,
      callId: input.callId ?? null,
      leadId: input.leadId ?? null,
      status: 'pending',
      notSentReason: null,
      nextActionAt: now.toISOString(),
      sentAt: null,
      reminderAttemptedAt: null,
      reminderSentAt: null,
      firstTappedAt: null,
      lastTappedAt: null,
      tapCount: 0,
    });
    log.info('review_job_done', { client_id: client.id, review_id: request.id, source: input.source });
    await this.process(request.id);
    const after = (await store.getReviewRequest(request.id)) ?? request;
    return { ok: true, request: after, outcome: after.status === 'sent' ? 'sent' : after.status === 'not_sent' ? 'not_sent' : 'waiting_for_morning' };
  }

  /** Does whatever is due for one request: the request itself, or its one reminder. */
  async process(id: string): Promise<void> {
    const { store, clock, clients, messenger, log } = this.d;
    const r = await store.getReviewRequest(id);
    if (!r || !r.nextActionAt) return;
    const now = clock.now();
    if (new Date(r.nextActionAt).getTime() > now.getTime()) return;

    const client = clients.get(r.clientId);
    if (!client || !client.active || !client.reviews.enabled) {
      await store.updateReviewRequest(id, { nextActionAt: null });
      return;
    }
    // Quiet hours: wait for the morning.
    if (!withinTextHours(now, client.timeZone, client.customerTextHours)) {
      await store.updateReviewRequest(id, { nextActionAt: nextTextTime(now, client.timeZone, client.customerTextHours).toISOString() });
      return;
    }

    if (r.status === 'pending') {
      if (!(await store.claimReviewSend(id, now.toISOString()))) return;
      const out = await messenger.textContact(client, { review: r }, reviewRequestText(client, r.customerName, this.link(r)), 'review_request');
      if (out.ok) {
        const reminderAt = nextTextTime(addDays(now, client.reviews.reminderAfterDays), client.timeZone, client.customerTextHours);
        await store.updateReviewRequest(id, { status: 'sent', sentAt: now.toISOString(), nextActionAt: reminderAt.toISOString() });
        return;
      }
      if (out.reason === 'quiet_hours') {
        await store.updateReviewRequest(id, {
          status: 'pending',
          nextActionAt: nextTextTime(now, client.timeZone, client.customerTextHours).toISOString(),
        });
        return;
      }
      await store.updateReviewRequest(id, { status: 'not_sent', notSentReason: out.reason, nextActionAt: null });
      log.warn('review_request_not_sent', { client_id: client.id, review_id: id, reason: out.reason });
      // Texting not switched on yet (or it failed): the owner hears about it by email instead.
      await messenger.emailOwner(client, reviewNotSentEmail(client, r, this.link(r), out.reason));
      return;
    }

    if (r.status === 'sent') {
      // The database only lets this succeed once per request, and never after a tap.
      if (!(await store.claimReviewReminder(id, now.toISOString()))) {
        await store.updateReviewRequest(id, { nextActionAt: null });
        return;
      }
      const out = await messenger.textContact(client, { review: r }, reviewReminderText(client, r.customerName, this.link(r)), 'review_reminder');
      if (out.ok) await store.updateReviewRequest(id, { reminderSentAt: now.toISOString() });
      else log.info('review_reminder_not_sent', { client_id: client.id, review_id: id, reason: out.reason });
    }
  }

  /** Called every 5 minutes: sends whatever has come due (morning after quiet hours, day-3 reminders). */
  async processDue(): Promise<number> {
    const due = await this.d.store.listDueReviewRequests(this.d.clock.now().toISOString());
    for (const r of due) {
      await this.process(r.id).catch((e) => this.d.log.error('review_process_failed', { review_id: r.id, error: String(e) }));
    }
    return due.length;
  }

  /**
   * Someone opened the short link. Returns where to send them: ALWAYS the business's Google
   * review page, the same for everyone. `count` is false for link-preview robots.
   */
  async tap(token: string, count: boolean): Promise<string | null> {
    const { store, clients, clock } = this.d;
    const r = await store.getReviewRequestByToken(token);
    if (!r) return null;
    const destination = clients.get(r.clientId)?.reviews.googleReviewUrl;
    if (!destination) return null;
    if (count) await store.recordReviewTap(token, clock.now().toISOString());
    return destination;
  }

  /** The customer replied STOP: nothing more is sent to them. */
  async stopFor(clientId: string, phone: string): Promise<void> {
    await this.d.store.cancelReviewRequestsFor(clientId, phone, this.d.clock.now().toISOString());
  }
}

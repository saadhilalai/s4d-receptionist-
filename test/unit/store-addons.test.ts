/** The database rules behind the add-ons: one reminder only, follow-ups stop when the status changes. */
import { beforeEach, describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../../sim/sqlite-d1';
import { D1Store } from '../../src/store/d1';
import type { LeadRecord, ReviewRequest } from '../../src/store/types';

const NOW = '2026-07-14T15:00:00.000Z';
const LATER = '2026-07-17T15:00:00.000Z';

function review(over: Partial<ReviewRequest> = {}): Omit<ReviewRequest, 'createdAt' | 'updatedAt'> {
  return {
    id: crypto.randomUUID(), clientId: 'demo-heating-air', token: `t${crypto.randomUUID().slice(0, 7)}`, customerName: 'Maria', customerPhone: '+18325550111',
    source: 'form', callId: null, leadId: null, status: 'pending', notSentReason: null, nextActionAt: NOW, sentAt: null,
    reminderAttemptedAt: null, reminderSentAt: null, firstTappedAt: null, lastTappedAt: null, tapCount: 0, ...over,
  };
}
function lead(over: Partial<LeadRecord> = {}): Omit<LeadRecord, 'ref' | 'createdAt' | 'updatedAt'> {
  return {
    id: crypto.randomUUID(), clientId: 'demo-heating-air', source: 'webhook', name: 'Mike', phone: '+18325550141', email: 'mike@example.com', message: 'AC',
    status: 'new', stopReason: null, touches: 0, nextActionAt: NOW, holdNote: null, firstContactAt: null, lastContactAt: null, repliedAt: null, ...over,
  };
}

describe('D1Store: add-on tables', () => {
  let db: ReturnType<typeof createSqliteD1>;
  let store: D1Store;
  beforeEach(() => {
    db = createSqliteD1();
    store = new D1Store(db, () => new Date(NOW));
  });

  it('setting up the database twice is safe (each migration runs once)', async () => {
    const again = new D1Store(createSqliteD1(), () => new Date(NOW));
    expect(await again.listLeads({ clientIds: ['demo-heating-air'] })).toEqual([]);
    expect(await again.listReviewRequests({ clientIds: ['demo-heating-air'] })).toEqual([]);
  });

  describe('review requests', () => {
    it('a request can be claimed for sending exactly once', async () => {
      const r = await store.createReviewRequest(review());
      const claims = await Promise.all([store.claimReviewSend(r.id, NOW), store.claimReviewSend(r.id, NOW), store.claimReviewSend(r.id, NOW)]);
      expect(claims.filter(Boolean)).toHaveLength(1);
    });

    it('the reminder can be claimed exactly once, ever', async () => {
      const r = await store.createReviewRequest(review({ status: 'sent', sentAt: NOW, nextActionAt: LATER }));
      const claims = await Promise.all([store.claimReviewReminder(r.id, LATER), store.claimReviewReminder(r.id, LATER)]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      // Even if something wrongly schedules it again, the claim still fails.
      await store.updateReviewRequest(r.id, { nextActionAt: LATER });
      expect(await store.claimReviewReminder(r.id, LATER)).toBe(false);
      expect((await store.getReviewRequest(r.id))!.reminderAttemptedAt).toBe(LATER);
    });

    it('no reminder before the request was sent, or after a tap', async () => {
      const pending = await store.createReviewRequest(review());
      expect(await store.claimReviewReminder(pending.id, LATER)).toBe(false);
      const tapped = await store.createReviewRequest(review({ status: 'sent', sentAt: NOW, nextActionAt: LATER }));
      const after = await store.recordReviewTap(tapped.token, NOW);
      expect(after).toMatchObject({ tapCount: 1, firstTappedAt: NOW, nextActionAt: null });
      expect(await store.claimReviewReminder(tapped.id, LATER)).toBe(false);
      expect(await store.recordReviewTap('no-such-token', NOW)).toBeNull();
    });

    it('lists what is due, and STOP cancels whatever is waiting for that number', async () => {
      const a = await store.createReviewRequest(review());
      const b = await store.createReviewRequest(review({ customerPhone: '+12815550122', status: 'sent', sentAt: NOW, nextActionAt: LATER }));
      await store.createReviewRequest(review({ clientId: 'other', customerPhone: '+12815550122', status: 'sent', nextActionAt: LATER }));
      expect((await store.listDueReviewRequests(NOW)).map((r) => r.id)).toEqual([a.id]);
      expect(await store.listDueReviewRequests(LATER)).toHaveLength(3);

      await store.cancelReviewRequestsFor('demo-heating-air', '+12815550122', NOW);
      await store.cancelReviewRequestsFor('demo-heating-air', '+18325550111', NOW);
      expect((await store.getReviewRequest(b.id))!.nextActionAt).toBeNull();
      expect(await store.getReviewRequest(a.id)).toMatchObject({ status: 'not_sent', notSentReason: 'opted_out', nextActionAt: null });
      // The other business's request to the same person is untouched.
      expect(await store.listDueReviewRequests(LATER)).toHaveLength(1);
    });

    it('finds the last request to a phone number (for the 30-day gap)', async () => {
      await store.createReviewRequest(review());
      expect(await store.lastReviewRequestTo('demo-heating-air', '+18325550111', '2026-07-01T00:00:00.000Z')).not.toBeNull();
      expect(await store.lastReviewRequestTo('demo-heating-air', '+18325550111', '2026-08-01T00:00:00.000Z')).toBeNull();
      expect(await store.lastReviewRequestTo('other', '+18325550111', '2026-07-01T00:00:00.000Z')).toBeNull();
    });
  });

  describe('leads', () => {
    it('gives each lead a 5-character code starting with L, and finds it in any letter case', async () => {
      const l = await store.createLead(lead());
      expect(l.ref).toMatch(/^L[A-Z2-9]{4}$/);
      expect((await store.getLeadByRef('demo-heating-air', l.ref.toLowerCase()))?.id).toBe(l.id);
      expect(await store.getLeadByRef('other', l.ref)).toBeNull();
    });

    it('each step can be claimed once, in order', async () => {
      const l = await store.createLead(lead());
      const claims = await Promise.all([store.claimLeadTouch(l.id, 0, NOW), store.claimLeadTouch(l.id, 0, NOW)]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(await store.getLead(l.id)).toMatchObject({ touches: 1, nextActionAt: null });
      // Not scheduled -> nothing to claim. Wrong step -> nothing to claim.
      expect(await store.claimLeadTouch(l.id, 1, NOW)).toBe(false);
      await store.updateLead(l.id, { nextActionAt: LATER });
      expect(await store.claimLeadTouch(l.id, 0, LATER)).toBe(false);
      expect(await store.claimLeadTouch(l.id, 1, LATER)).toBe(true);
    });

    it.each(['replied', 'booked', 'stopped'] as const)('a lead that is "%s" can never be claimed for another message', async (status) => {
      const l = await store.createLead(lead({ status, touches: 1, nextActionAt: NOW }));
      expect(await store.claimLeadTouch(l.id, 1, NOW)).toBe(false);
      expect(await store.listDueLeads(LATER)).toEqual([]);
    });

    it('STOP stops every open lead for that number at that business only', async () => {
      const a = await store.createLead(lead());
      const b = await store.createLead(lead({ status: 'booked', nextActionAt: null }));
      const c = await store.createLead(lead({ clientId: 'other' }));
      expect(await store.stopLeadsFor('demo-heating-air', '+18325550141', NOW)).toBe(1);
      expect(await store.getLead(a.id)).toMatchObject({ status: 'stopped', stopReason: 'opted_out', nextActionAt: null });
      expect((await store.getLead(b.id))!.status).toBe('booked');
      expect((await store.getLead(c.id))!.status).toBe('new');
    });

    it('finds a recent lead by phone or email, filters by status, and counts recent leads', async () => {
      const l = await store.createLead(lead());
      await store.createLead(lead({ phone: '+17135550188', email: null, status: 'replied' }));
      const since = '2026-07-10T00:00:00.000Z';
      expect((await store.findRecentLead('demo-heating-air', { phone: '+18325550141' }, since))?.id).toBe(l.id);
      expect((await store.findRecentLead('demo-heating-air', { email: 'MIKE@example.com' }, since))?.id).toBe(l.id);
      expect(await store.findRecentLead('demo-heating-air', { phone: '+18325550141' }, '2026-08-01T00:00:00.000Z')).toBeNull();
      expect(await store.findRecentLead('demo-heating-air', {}, since)).toBeNull();
      expect(await store.listLeads({ clientIds: ['demo-heating-air'], status: 'replied' })).toHaveLength(1);
      expect(await store.listLeads({ clientIds: ['demo-heating-air'] })).toHaveLength(2);
      expect(await store.countLeadsSince('demo-heating-air', since)).toBe(2);
    });

    it('keeps the conversation with a lead, text and email together, in order', async () => {
      const l = await store.createLead(lead());
      const base = { clientId: l.clientId, callId: null, otherNumber: l.phone!, providerSid: null, leadId: l.id };
      await store.addMessage({ ...base, id: crypto.randomUUID(), direction: 'in', purpose: 'lead_inquiry', body: 'AC', delivery: 'received', createdAt: NOW, channel: 'form' });
      await store.addMessage({ ...base, id: crypto.randomUUID(), direction: 'out', purpose: 'lead_first', body: 'Hi Mike', delivery: 'sent', createdAt: NOW, channel: 'sms' });
      await store.addMessage({ ...base, id: crypto.randomUUID(), direction: 'out', purpose: 'lead_first', body: 'Thanks', delivery: 'sent', createdAt: NOW, channel: 'email' });
      const msgs = await store.listMessagesForLead(l.id);
      expect(msgs.map((m) => m.channel)).toEqual(['form', 'sms', 'email']);
      expect(msgs.every((m) => m.leadId === l.id)).toBe(true);
    });
  });

  it('old leads and review requests are deleted with the rest of the old data', async () => {
    const old = new D1Store(db, () => new Date('2025-01-01T00:00:00Z'));
    await old.createLead(lead());
    await old.createReviewRequest(review());
    await store.createLead(lead({ phone: '+17135550188' }));
    await store.deleteOlderThan('2026-01-01T00:00:00.000Z');
    expect(await store.listLeads({ clientIds: ['demo-heating-air'] })).toHaveLength(1);
    expect(await store.listReviewRequests({ clientIds: ['demo-heating-air'] })).toHaveLength(0);
  });
});

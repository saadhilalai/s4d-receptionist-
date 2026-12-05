import { beforeEach, describe, expect, it } from 'vitest';
import { createSqliteD1 } from '../../sim/sqlite-d1';
import { D1Store } from '../../src/store/d1';
import type { CallRecord } from '../../src/store/types';

function baseCall(over: Partial<CallRecord> = {}): Omit<CallRecord, 'ref' | 'createdAt' | 'updatedAt'> {
  return {
    id: crypto.randomUUID(),
    clientId: 'demo-heating-air',
    twilioCallSid: `CA${crypto.randomUUID().replace(/-/g, '')}`,
    provider: null,
    providerCallId: null,
    stage: 'received',
    outcome: null,
    missedReason: null,
    status: 'new',
    callerNumber: '+18325550111',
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
    startedAt: '2026-12-01T21:00:00.000Z',
    endedAt: null,
    aiConnectedAt: null,
    ownerNotifiedAt: null,
    urgentNotifiedAt: null,
    textbackSentAt: null,
    ...over,
  };
}

describe('D1Store (on SQLite)', () => {
  let store: D1Store;
  beforeEach(() => {
    store = new D1Store(createSqliteD1(), () => new Date('2026-12-01T21:05:00Z'));
  });

  it('creates and reads calls, including JSON fields', async () => {
    const c = await store.createCall(baseCall({ transcript: [{ role: 'caller', text: 'hi' }], reviewFlags: ['x'] }));
    expect(c.ref).toMatch(/^[A-Z2-9]{4}$/);
    const back = await store.getCall(c.id);
    expect(back?.transcript).toEqual([{ role: 'caller', text: 'hi' }]);
    expect(back?.reviewFlags).toEqual(['x']);
    expect((await store.getCallByTwilioSid(c.twilioCallSid!))?.id).toBe(c.id);
    expect((await store.getCallByRef('demo-heating-air', c.ref.toLowerCase()))?.id).toBe(c.id);
  });

  it('updates calls', async () => {
    const c = await store.createCall(baseCall());
    await store.updateCall(c.id, { callerName: 'Maria', status: 'booked', urgency: 'urgent' });
    const back = await store.getCall(c.id);
    expect(back?.callerName).toBe('Maria');
    expect(back?.status).toBe('booked');
    expect(back?.urgency).toBe('urgent');
    expect(back?.updatedAt).toBe('2026-12-01T21:05:00.000Z');
  });

  it('claims are first-come-first-served (stops duplicate texts)', async () => {
    const c = await store.createCall(baseCall());
    expect(await store.claimOutcome(c.id, 'missed', 'now')).toBe(true);
    expect(await store.claimOutcome(c.id, 'ai_answered', 'now')).toBe(false);
    expect(await store.claim(c.id, 'ownerNotifiedAt', 'now')).toBe(true);
    expect(await store.claim(c.id, 'ownerNotifiedAt', 'now')).toBe(false);
    expect((await store.getCall(c.id))?.outcome).toBe('missed');
  });

  it('filters the call list', async () => {
    await store.createCall(baseCall({ outcome: 'missed' }));
    await store.createCall(baseCall({ outcome: 'ai_answered', urgency: 'urgent' }));
    await store.createCall(baseCall({ clientId: 'other', outcome: 'ai_answered' }));
    expect(await store.listCalls({})).toHaveLength(3);
    expect(await store.listCalls({ clientIds: ['demo-heating-air'] })).toHaveLength(2);
    expect(await store.listCalls({ outcome: 'missed' })).toHaveLength(1);
    expect(await store.listCalls({ urgentOnly: true })).toHaveLength(1);
    expect(await store.listCalls({ clientIds: [] })).toHaveLength(0);
  });

  it('finds recent calls from a number', async () => {
    await store.createCall(baseCall({ startedAt: '2026-11-01T00:00:00.000Z' }));
    expect(await store.findRecentCallFrom('demo-heating-air', '+18325550111', '2026-11-15T00:00:00.000Z')).toBeNull();
    await store.createCall(baseCall());
    expect(await store.findRecentCallFrom('demo-heating-air', '+18325550111', '2026-11-15T00:00:00.000Z')).not.toBeNull();
  });

  it('stores opt-outs', async () => {
    expect(await store.isOptedOut('c', 'h')).toBe(false);
    await store.addOptOut('c', 'h', 'now');
    await store.addOptOut('c', 'h', 'now'); // twice is fine
    expect(await store.isOptedOut('c', 'h')).toBe(true);
    expect(await store.isOptedOut('other', 'h')).toBe(false);
    await store.removeOptOut('c', 'h');
    expect(await store.isOptedOut('c', 'h')).toBe(false);
  });

  it('stores messages and finds the last text-back', async () => {
    const c = await store.createCall(baseCall());
    const m = {
      id: 'm1', clientId: 'demo-heating-air', callId: c.id, direction: 'out' as const, purpose: 'textback' as const,
      otherNumber: '+18325550111', body: 'hi', providerSid: 'SM1', delivery: 'queued', createdAt: '2026-12-01T21:01:00.000Z',
    };
    await store.addMessage(m);
    await store.updateMessageDelivery('SM1', 'delivered');
    expect((await store.listMessagesForCall(c.id))[0]?.delivery).toBe('delivered');
    expect((await store.lastTextbackTo('demo-heating-air', '+18325550111'))?.id).toBe('m1');
  });

  it('finds calls the AI never reported back on', async () => {
    const stale = await store.createCall(baseCall({ stage: 'ai_connected', aiConnectedAt: '2026-12-01T20:00:00.000Z' }));
    await store.createCall(baseCall({ stage: 'ai_connected', aiConnectedAt: '2026-12-01T21:04:00.000Z' }));
    await store.createCall(baseCall({ stage: 'ai_connected', aiConnectedAt: '2026-12-01T20:00:00.000Z', outcome: 'ai_answered' }));
    const found = await store.listStaleAiCalls('2026-12-01T20:50:00.000Z');
    expect(found.map((c) => c.id)).toEqual([stale.id]);
  });

  it('deletes old data', async () => {
    const old = await store.createCall(baseCall({ startedAt: '2026-08-01T00:00:00.000Z' }));
    await store.addMessage({
      id: 'm-old', clientId: 'demo-heating-air', callId: old.id, direction: 'out', purpose: 'textback',
      otherNumber: '+18325550111', body: 'x', providerSid: null, delivery: 'logged', createdAt: '2026-12-01T00:00:00.000Z',
    });
    await store.createCall(baseCall());
    expect(await store.deleteOlderThan('2026-09-01T00:00:00.000Z')).toBe(1);
    expect(await store.listCalls({})).toHaveLength(1);
    expect(await store.listMessagesForCall(old.id)).toHaveLength(0);
  });
});

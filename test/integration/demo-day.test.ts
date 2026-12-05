/** The fake demo day (npm run demo:day) keeps telling the story it promises. */
import { describe, expect, it } from 'vitest';
import { runDemoDay } from '../../sim/demo-day';

describe('fake demo day', () => {
  it('has 5 answered calls, 1 urgent call and 2 missed calls, and the owner hears about every one', async () => {
    const { sim, calls, events } = await runDemoDay();
    const client = sim.client('demo-heating-air');

    const urgent = calls.filter((c) => c.urgency !== 'none');
    const answered = calls.filter((c) => c.outcome === 'ai_answered' && c.urgency === 'none');
    const missed = calls.filter((c) => c.outcome === 'missed');
    expect(calls).toHaveLength(8);
    expect(answered).toHaveLength(5);
    expect(urgent).toHaveLength(1);
    expect(missed).toHaveLength(2);

    // Every call produced an owner text and an email.
    for (const e of events.filter((ev) => ev.kind === 'call')) {
      expect(e.ownerTexts.length).toBeGreaterThan(0);
      expect(e.ownerEmails.length).toBe(1);
    }
    expect(sim.ownerEmails()).toHaveLength(8);
    // The urgent call alerted the owner with an URGENT text.
    expect(sim.ownerTexts().some((m) => m.body.startsWith('URGENT'))).toBe(true);

    // Texts to callers: always the business name; STOP footer on all but the STOP confirmation.
    const callerTexts = sim.sms.outbox.filter((m) => m.to !== client.owner.cellPhone);
    expect(callerTexts.length).toBeGreaterThan(0);
    for (const m of callerTexts) expect(m.body).toContain(client.businessName);
    const withoutFooter = callerTexts.filter((m) => !m.body.includes('Reply STOP to opt out'));
    expect(withoutFooter).toHaveLength(1);
    expect(withoutFooter[0]!.body).toMatch(/unsubscribed/);

    // Only people who called were ever texted (plus the owner).
    const callers = new Set(calls.map((c) => c.callerNumber));
    for (const m of callerTexts) expect(callers.has(m.to)).toBe(true);

    // The owner's BOOKED / CALLED texts updated the dashboard.
    expect(calls.some((c) => c.status === 'booked')).toBe(true);
    expect(calls.some((c) => c.status === 'called_back')).toBe(true);
  });
});

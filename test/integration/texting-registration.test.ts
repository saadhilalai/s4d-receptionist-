/**
 * With live texting on, a client's texts only go out once their own texting registration
 * (A2P 10DLC Messaging Service) is in their config file. Nothing here is really sent.
 */
import { describe, expect, it } from 'vitest';
import { Simulator } from '../../sim/simulator';
import demo from '../../src/clients/demo-heating-air';
import type { ClientConfig } from '../../src/config/types';

const CALLER = '+18325550111';
const MG = `MG${'0123456789abcdef'.repeat(2)}`;
const registered: ClientConfig = { ...demo, phone: { ...demo.phone, messagingServiceSid: MG } };
const URGENT_LINES = [
  'Water is pouring through my ceiling from the AC in the attic!',
  'Linda Nguyen',
  'Yes.',
  '5530 Placeholder Drive, Houston 77096',
  'As soon as possible please',
];

describe('texting registration gate (live texting)', () => {
  it('holds every text for a client without a registration, and tells the owner by email to call', async () => {
    const sim = new Simulator({ clients: [demo], smsLive: true });
    const run = await sim.call({ from: CALLER, callerLines: [] });
    expect(sim.sms.outbox).toHaveLength(0); // not the caller, not the owner
    const email = sim.ownerEmails()[0]!;
    expect(email.text).toContain('texting is not switched on for this business yet. Please call them.');
    const thread = await sim.store.listMessagesForCall(run.call.id);
    expect(thread[0]?.delivery).toBe('not sent: texting registration pending');
  });

  it("sends through the client's own Messaging Service once it is set", async () => {
    const sim = new Simulator({ clients: [registered], smsLive: true });
    await sim.call({ from: CALLER, callerLines: [] });
    const toCaller = sim.textsTo(CALLER);
    expect(toCaller).toHaveLength(1);
    expect(toCaller[0]!.messagingServiceSid).toBe(MG);
    expect(sim.ownerTexts()[0]!.messagingServiceSid).toBe(MG);
  });

  it('emails the URGENT alert at once when the URGENT text is held', async () => {
    const sim = new Simulator({ clients: [demo], smsLive: true });
    const run = await sim.call({ from: CALLER, callerLines: URGENT_LINES });
    expect(run.urgentToolUsed).toBe(true);
    expect(sim.sms.outbox).toHaveLength(0);
    const emails = sim.ownerEmails();
    expect(emails).toHaveLength(2); // the URGENT alert during the call, then the usual summary
    expect(emails[0]!.subject).toMatch(new RegExp(`^URGENT: .*\\[${run.call.ref}\\]`));
    expect(emails[0]!.text).toContain('Call them back now');
    expect(emails[0]!.text).toContain('Sent by email because texting is not switched on for this business yet.');
    expect(emails[0]!.text).not.toContain('Reply STOP');
    expect(emails[0]!.html).toContain('<a href="https://nmaj.example.test/dashboard/calls/');
    expect(emails[1]!.subject).toMatch(/^URGENT: New call/);
  });

  it("emails a caller's text reply when it can't be forwarded to the owner's cell", async () => {
    const sim = new Simulator({ clients: [demo], smsLive: true });
    const run = await sim.call({ from: CALLER, callerLines: [] });
    await sim.text(CALLER, 'Hi, can someone look at my AC this week?');
    expect(sim.sms.outbox).toHaveLength(0);
    const forward = sim.ownerEmails().find((e) => e.subject.startsWith('Text from'));
    expect(forward?.subject).toContain(`[${run.call.ref}]`);
    expect(forward?.text).toContain('can someone look at my AC this week?');
  });

  it('while texts are only recorded but emails are live, the URGENT alert is emailed too', async () => {
    // Like SETUP.md step 6: the real AI and real emails, texts still in "log" mode.
    const sim = new Simulator({ clients: [demo], emailLive: true });
    const run = await sim.call({ from: CALLER, callerLines: URGENT_LINES });
    const emails = sim.ownerEmails();
    expect(emails).toHaveLength(2);
    expect(emails[0]!.subject).toMatch(new RegExp(`^URGENT: .*\\[${run.call.ref}\\]`));
    expect(emails[0]!.text).toContain('texts are not switched on yet');
  });

  it('in test mode (nothing live) no extra emails are added', async () => {
    const sim = new Simulator({ clients: [demo] });
    await sim.call({ from: CALLER, callerLines: URGENT_LINES });
    expect(sim.ownerEmails()).toHaveLength(1);
    expect(sim.ownerTexts().some((t) => t.body.startsWith('URGENT'))).toBe(true);
  });

  it('once registered, the URGENT alert is a text and no extra email is sent', async () => {
    const sim = new Simulator({ clients: [registered], smsLive: true });
    await sim.call({ from: CALLER, callerLines: URGENT_LINES });
    expect(sim.ownerTexts().some((t) => t.body.startsWith('URGENT'))).toBe(true);
    expect(sim.ownerEmails()).toHaveLength(1); // just the summary
  });

  it("doesn't promise callers a text that can't be sent (AI down, texting not registered)", async () => {
    const held = new Simulator({ clients: [demo], smsLive: true });
    const a = await held.call({ from: CALLER, aiDown: true });
    expect(a.firstTwiml).not.toContain('text you');
    expect(a.firstTwiml).toContain('Please call back shortly.');

    const ok = new Simulator({ clients: [registered], smsLive: true });
    const b = await ok.call({ from: CALLER, aiDown: true });
    expect(b.firstTwiml).toContain('We&apos;ll text you in just a moment');
    expect(ok.textsTo(CALLER)).toHaveLength(1);
  });

  it("doesn't promise a text to a caller who opted out", async () => {
    const sim = new Simulator({ clients: [registered], smsLive: true });
    await sim.app.services().messenger.optOut(registered.id, CALLER);
    const run = await sim.call({ from: CALLER, aiDown: true });
    expect(run.firstTwiml).toContain('Please call back shortly.');
    expect(sim.textsTo(CALLER)).toHaveLength(0);
  });

  it('the health check counts clients still waiting for registration, without naming them (the page is public)', async () => {
    const other: ClientConfig = { ...registered, id: 'other-hvac', phone: { ...registered.phone, twilioNumber: '+17135550170' } };
    // TEST_MODE off + SMS_MODE live (the simulator still only logs texts).
    const sim = new Simulator({ clients: [demo, other], env: { TEST_MODE: 'false', SMS_MODE: 'live' } });
    const health = (await (await sim.request(new Request('https://nmaj.example.test/health'))).json()) as Record<string, unknown>;
    expect(health.smsMode).toBe('live');
    expect(health.clientsWaitingForTextingRegistration).toBe(1);
    expect(JSON.stringify(health)).not.toContain('demo-heating-air');
  });
});

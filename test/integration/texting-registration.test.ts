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

  it('the health check lists clients still waiting for registration', async () => {
    const other: ClientConfig = { ...registered, id: 'other-hvac', phone: { ...registered.phone, twilioNumber: '+17135550170' } };
    // TEST_MODE off + SMS_MODE live (the simulator still only logs texts).
    const sim = new Simulator({ clients: [demo, other], env: { TEST_MODE: 'false', SMS_MODE: 'live' } });
    const health = (await (await sim.request(new Request('https://nmaj.example.test/health'))).json()) as Record<string, unknown>;
    expect(health.smsMode).toBe('live');
    expect(health.clientsWaitingForTextingRegistration).toEqual(['demo-heating-air']);
  });
});

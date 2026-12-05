/**
 * End-to-end tests of every flow, through the real HTTP endpoints with signed fake Twilio requests.
 */
import { describe, expect, it } from 'vitest';
import { Simulator } from '../../sim/simulator';
import demo from '../../src/clients/demo-heating-air';
import { defineClient } from '../../src/config/define-client';
import type { ClientInput } from '../../src/config/types';
import { textBackMessage } from '../../src/core/messages';

const CALLER = '+18325550111';
const OTHER = '+12815550122';
const JULY_9AM = new Date('2026-07-14T14:00:00Z');

const NORMAL_CALL = [
  'My AC is making a grinding noise but still cooling.',
  'Maria Gonzalez',
  'Yes, that number is fine.',
  '2417 Sample Street, Houston 77008',
  'Thursday morning',
];

function variant(over: Partial<ClientInput>) {
  return defineClient({
    id: 'variant-air',
    businessName: 'Variant Air (example business)',
    trades: ['hvac'],
    phone: { twilioNumber: '+17135550150', businessNumber: '+17135550151' },
    owner: { name: 'Vic', cellPhone: '+17135550159', email: 'vic@example.com' },
    hours: {
      mon: ['08:00', '17:00'], tue: ['08:00', '17:00'], wed: ['08:00', '17:00'], thu: ['08:00', '17:00'],
      fri: ['08:00', '17:00'], sat: null, sun: null,
    },
    serviceArea: { description: 'Houston.', cities: ['Houston'] },
    services: { offered: ['AC repair'] },
    ...over,
  });
}

function expectCompliant(sim: Simulator) {
  for (const m of sim.sms.outbox) {
    const client = sim.clients.all().find((c) => c.phone.twilioNumber === m.from)!;
    expect(m.body, m.body).toContain(client.businessName);
    if (!/You're unsubscribed/.test(m.body)) expect(m.body, m.body).toContain('Reply STOP to opt out');
  }
}

describe('AI receptionist: answered call', () => {
  it('answers, collects details and sends the owner a text and an email', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({ from: CALLER, callerLines: NORMAL_CALL });

    expect(run.call.outcome).toBe('ai_answered');
    expect(run.call.callerName).toBe('Maria Gonzalez');
    expect(run.call.callbackNumber).toBe(CALLER);
    expect(run.call.serviceAddress).toBe('2417 Sample Street, Houston 77008');
    expect(run.call.preferredTime).toBe('Thursday morning');
    expect(run.call.status).toBe('new');
    expect(run.call.urgency).toBe('none');
    expect(run.call.transcript[0]?.text).toMatch(/may be recorded/);

    const owner = sim.ownerTexts();
    expect(owner).toHaveLength(1);
    expect(owner[0]!.body).toContain('Maria Gonzalez');
    expect(owner[0]!.body).toContain('(832) 555-0111');
    expect(owner[0]!.body).toContain('Thursday morning (not confirmed');
    expect(owner[0]!.body).toContain(`/dashboard/calls/${run.call.id}`);
    expect(owner[0]!.from).toBe(demo.phone.twilioNumber);

    const emails = sim.ownerEmails();
    expect(emails).toHaveLength(1);
    expect(emails[0]!.subject).toContain('Maria Gonzalez');
    expect(emails[0]!.html).toContain('Open transcript');

    // The caller is never texted after a good call.
    expect(sim.textsTo(CALLER)).toHaveLength(0);
    expectCompliant(sim);
  });

  it('the assistant never quotes a price, and a price slip gets flagged for review', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({ from: CALLER, callerLines: ['How much is a new AC?', ...NORMAL_CALL] });
    expect(run.transcript.find((t) => /not able to give prices/.test(t.text))).toBeTruthy();
    expect(run.call.reviewFlags).toEqual([]);

    // Simulate a real AI slipping up: the audit catches it.
    const sim2 = new Simulator({ now: JULY_9AM });
    const r2 = await sim2.call({ from: CALLER, callerLines: [], aiNeverReports: true });
    await sim2.voice('fake', 'events', {
      event: 'analyzed',
      s4d_call_id: r2.call.id,
      result: {
        transcript: [
          { role: 'assistant', text: 'Thanks for calling! This call may be recorded.' },
          { role: 'caller', text: 'How much for a tune up on my unit please' },
          { role: 'assistant', text: 'A tune-up is usually around $89.' },
        ],
        need: 'Tune-up',
      },
    });
    const after = await sim2.store.getCall(r2.call.id);
    expect(after?.reviewFlags.join()).toMatch(/price/);
    expect(sim2.ownerTexts().at(-1)!.body).toMatch(/Please review/);
  });

  it('duplicate AI reports only notify the owner once', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({ from: CALLER, callerLines: NORMAL_CALL });
    await sim.voice('fake', 'events', { event: 'analyzed', s4d_call_id: run.call.id, result: { transcript: run.transcript, need: 'x' } });
    expect(sim.ownerTexts()).toHaveLength(1);
    expect(sim.ownerEmails()).toHaveLength(1);
  });

  it('a retried Twilio webhook does not create a second call', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const params = { CallSid: 'CA00000000000000000000000000000001', From: CALLER, To: demo.phone.twilioNumber };
    await sim.twilio('/twilio/voice', params);
    await sim.twilio('/twilio/voice', params);
    expect(await sim.store.listCalls({})).toHaveLength(1);
  });
});

describe('Missed-call text-back', () => {
  it('texts the caller within the same webhook cycle and tells the owner', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({ from: CALLER, callerLines: [] });
    expect(run.call.outcome).toBe('missed');
    expect(run.call.missedReason).toBe('hung_up_early');

    const toCaller = sim.textsTo(CALLER);
    expect(toCaller).toHaveLength(1);
    expect(toCaller[0]!.body).toBe(
      "Hi, this is Demo Heating & Air (example business). Sorry we missed your call. How can we help? Reply here or we'll call you back shortly. Reply STOP to opt out.",
    );
    expect(toCaller[0]!.from).toBe(demo.phone.twilioNumber);

    const owner = sim.ownerTexts();
    expect(owner).toHaveLength(1);
    expect(owner[0]!.body).toMatch(/Missed call .* from \(832\) 555-0111/);
    expect(owner[0]!.body).toContain('We texted them back.');
    expect(sim.ownerEmails()[0]!.subject).toMatch(/^Missed call/);

    const msgs = await sim.store.listMessagesForCall(run.call.id);
    expect(msgs.map((m) => m.purpose)).toEqual(['textback']);
    expectCompliant(sim);
  });

  it('caller hangs up while the owner phone is ringing (ring-owner-first)', async () => {
    const sim = new Simulator({ now: JULY_9AM, clients: [variant({ phone: { twilioNumber: '+17135550150', businessNumber: '+17135550151', ringOwnerFirst: { enabled: true } } })] });
    const run = await sim.call({ from: CALLER, hangUpDuringRing: true });
    expect(run.firstTwiml).toContain('<Number url="https://nmaj.example.test/twilio/screen?call=');
    expect(run.call.outcome).toBe('missed');
    expect(sim.textsTo(CALLER)).toHaveLength(1);
  });

  it('does not text a blocked caller ID, but still tells the owner', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({ from: null, callerLines: [] });
    expect(run.call.outcome).toBe('missed');
    expect(sim.sms.outbox.filter((m) => m.to !== demo.owner.cellPhone)).toHaveLength(0);
    expect(sim.ownerTexts()[0]!.body).toContain('caller ID was blocked');
  });

  it('only texts the same person once in 12 hours', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    await sim.call({ from: CALLER, callerLines: [] });
    sim.clock.advance(60 * 60_000);
    await sim.call({ from: CALLER, callerLines: [] });
    expect(sim.textsTo(CALLER)).toHaveLength(1);
    expect(sim.ownerTexts()[1]!.body).toContain('already texted them recently');
    sim.clock.advance(12 * 60 * 60_000);
    await sim.call({ from: CALLER, callerLines: [] });
    expect(sim.textsTo(CALLER)).toHaveLength(2);
  });

  it('falls back to text-back when the AI company is down', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({ from: CALLER, aiDown: true });
    expect(run.firstTwiml).toContain("We&apos;ll text you in just a moment");
    expect(run.call.outcome).toBe('missed');
    expect(run.call.missedReason).toBe('ai_unavailable');
    expect(sim.textsTo(CALLER)).toHaveLength(1);
  });

  it('text-back only plan (AI off)', async () => {
    const sim = new Simulator({ now: JULY_9AM, clients: [variant({ ai: { enabled: false } })] });
    const run = await sim.call({ from: CALLER });
    expect(run.firstTwiml).toContain('send you a text');
    expect(run.call.missedReason).toBe('no_answer');
    expect(sim.textsTo(CALLER)[0]!.body).toContain('Variant Air (example business)');
  });

  it('a paused client sends nothing at all', async () => {
    const sim = new Simulator({ now: JULY_9AM, clients: [variant({ active: false })] });
    const run = await sim.call({ from: CALLER });
    expect(run.call.missedReason).toBe('client_paused');
    expect(sim.sms.outbox).toHaveLength(0);
    expect(sim.email.outbox).toHaveLength(0);
  });

  it('the cron sweep catches calls whose AI report never arrived', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({ from: CALLER, callerLines: [], aiNeverReports: true });
    expect(run.call.outcome).toBeNull();
    await sim.runCron();
    expect((await sim.store.getCall(run.call.id))?.outcome).toBeNull(); // too early
    sim.clock.advance(21 * 60_000);
    await sim.runCron();
    const after = await sim.store.getCall(run.call.id);
    expect(after?.outcome).toBe('missed');
    expect(after?.missedReason).toBe('no_ai_result');
    expect(sim.textsTo(CALLER)).toHaveLength(1);
  });
});

describe('Ring the owner first', () => {
  const ringFirst = () =>
    variant({ phone: { twilioNumber: '+17135550150', businessNumber: '+17135550151', ringOwnerFirst: { enabled: true, ringSeconds: 18 } } });

  it('owner presses 1 and takes the call: no texts, no AI', async () => {
    const sim = new Simulator({ now: JULY_9AM, clients: [ringFirst()] });
    const run = await sim.call({ from: CALLER, ownerAnswers: true });
    expect(run.firstTwiml).toContain('timeout="18"');
    expect(run.firstTwiml).toContain(`callerId="${CALLER}"`);
    expect(run.call.outcome).toBe('owner_answered');
    expect(sim.sms.outbox).toHaveLength(0);
  });

  it("owner's voicemail picks up (no key pressed): the assistant takes the call", async () => {
    const sim = new Simulator({ now: JULY_9AM, clients: [ringFirst()] });
    const run = await sim.call({ from: CALLER, ownerVoicemail: true, callerLines: NORMAL_CALL });
    expect(run.call.outcome).toBe('ai_answered');
    expect(sim.ownerTexts()).toHaveLength(1);
  });

  it('owner does not answer: the assistant takes the call', async () => {
    const sim = new Simulator({ now: JULY_9AM, clients: [ringFirst()] });
    const run = await sim.call({ from: CALLER, callerLines: NORMAL_CALL });
    expect(run.call.outcome).toBe('ai_answered');
  });
});

describe('Urgent jobs', () => {
  it('sends an URGENT text during the call, before the call ends, and only once', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({
      from: CALLER,
      callerLines: ["My AC stopped working and it's 95 degrees inside.", 'Linda Nguyen', 'Yes.', '5530 Placeholder Drive, Houston 77096', 'Today'],
    });
    expect(run.urgentToolUsed).toBe(true);
    const owner = sim.ownerTexts();
    expect(owner).toHaveLength(2);
    expect(owner[0]!.body).toMatch(/^URGENT - Demo Heating & Air/);
    expect(owner[0]!.body).toContain('Call them back now: (832) 555-0111');
    expect(owner[1]!.body).toContain('New call');
    expect(owner[1]!.body).toContain('URGENT');
    expect(run.call.urgency).toBe('urgent');
    expect(sim.ownerEmails()[0]!.subject).toMatch(/^URGENT:/);
  });

  it('gas smell: caller is told to get out and call 911, owner gets a SAFETY alert', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({ from: CALLER, callerLines: ['I smell gas near my furnace.', 'Linda Nguyen', 'Yes'] });
    const reply = run.transcript[2]!.text;
    expect(reply).toMatch(/get everyone out of the building/);
    expect(reply).toMatch(/call 911/);
    expect(reply).toMatch(/gas company/);
    expect(run.call.urgency).toBe('safety');
    const urgent = sim.ownerTexts()[0]!.body;
    expect(urgent).toMatch(/^URGENT/);
    expect(urgent).toContain('get safe and call 911');
  });

  it('keyword backstop: urgent even if the AI forgot to flag it', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const r = await sim.call({ from: CALLER, callerLines: [], aiNeverReports: true });
    await sim.voice('fake', 'events', {
      event: 'analyzed',
      s4d_call_id: r.call.id,
      result: {
        transcript: [
          { role: 'assistant', text: 'Thanks for calling. This call may be recorded.' },
          { role: 'caller', text: 'A pipe burst in the attic and there is water everywhere' },
        ],
        caller_name: 'Pat Doe',
        need: 'Burst pipe',
        is_urgent: false,
      },
    });
    const owner = sim.ownerTexts();
    expect(owner[0]!.body).toMatch(/^URGENT/);
    expect(owner[0]!.body).toContain('Flooding');
    expect((await sim.store.getCall(r.call.id))?.urgency).toBe('urgent');
  });

  it('no AC in January is not urgent (unless someone vulnerable)', async () => {
    const sim = new Simulator({ now: new Date('2027-01-12T15:00:00Z') });
    const run = await sim.call({ from: CALLER, callerLines: ['My AC is not working.', 'Sam Lee', 'yes', '1 Example Rd, Houston 77002', 'Monday'] });
    expect(run.call.urgency).toBe('none');
    expect(sim.ownerTexts()).toHaveLength(1);
  });

  it('URGENT also goes to extra on-call numbers', async () => {
    const sim = new Simulator({ now: JULY_9AM, clients: [variant({ owner: { name: 'Vic', cellPhone: '+17135550159', email: 'vic@example.com', alsoTextForUrgent: ['+17135550158'] } })] });
    await sim.call({ from: CALLER, callerLines: ['Water is pouring through the ceiling, a pipe burst!', 'Pat', 'yes', 'here', 'now'] });
    expect(sim.textsTo('+17135550158')).toHaveLength(1);
    expect(sim.textsTo('+17135550158')[0]!.body).toMatch(/^URGENT/);
  });
});

describe('Texting rules: STOP, HELP, only callers', () => {
  it('STOP works: confirmation sent once, then no more texts, owner is told', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    await sim.call({ from: CALLER, callerLines: [] });
    await sim.text(CALLER, 'Stop');
    const confirm = sim.textsTo(CALLER).at(-1)!;
    expect(confirm.body).toContain("You're unsubscribed");
    expect(confirm.body).toContain('Demo Heating & Air');

    sim.clock.advance(24 * 3_600_000);
    const before = sim.textsTo(CALLER).length;
    await sim.call({ from: CALLER, callerLines: [] });
    expect(sim.textsTo(CALLER)).toHaveLength(before);
    expect(sim.ownerTexts().at(-1)!.body).toContain('they opted out');

    // START undoes it
    await sim.text(CALLER, 'START');
    expect(sim.textsTo(CALLER).at(-1)!.body).toContain('subscribed again');
    sim.clock.advance(24 * 3_600_000);
    await sim.call({ from: CALLER, callerLines: [] });
    expect(sim.textsTo(CALLER).at(-1)!.body).toBe(textBackMessage(demo));
  });

  it('plain-English opt-outs work too', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    await sim.call({ from: CALLER, callerLines: [] });
    await sim.text(CALLER, 'please stop texting me');
    sim.clock.advance(24 * 3_600_000);
    const n = sim.textsTo(CALLER).length;
    await sim.call({ from: CALLER, callerLines: [] });
    expect(sim.textsTo(CALLER)).toHaveLength(n);
  });

  it('HELP gets a reply with the business name and number', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    await sim.text(CALLER, 'HELP');
    const reply = sim.textsTo(CALLER)[0]!;
    expect(reply.body).toContain('Demo Heating & Air');
    expect(reply.body).toContain('(713) 555-0101');
    expect(reply.body).toContain('Reply STOP to opt out');
  });

  it('a reply from a caller is forwarded to the owner, with no auto-reply', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({ from: CALLER, callerLines: [] });
    await sim.text(CALLER, 'Can someone come Thursday?');
    expect(sim.textsTo(CALLER)).toHaveLength(1); // only the original text-back
    const fwd = sim.ownerTexts().at(-1)!.body;
    expect(fwd).toContain('Text from (832) 555-0111');
    expect(fwd).toContain(`[${run.call.ref}]`);
    expect(fwd).toContain('Can someone come Thursday?');
    const thread = await sim.store.listMessagesForCall(run.call.id);
    expect(thread.map((m) => `${m.direction}:${m.purpose}`)).toEqual(['out:textback', 'in:inbound']);
  });

  it('a safety emergency by text gets safety instructions and an URGENT forward', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({ from: CALLER, callerLines: [] });
    await sim.text(CALLER, 'there are sparks coming out of the outdoor unit');
    expect(sim.textsTo(CALLER).at(-1)!.body).toMatch(/call 911/);
    expect(sim.ownerTexts().at(-1)!.body).toMatch(/^URGENT/);
    expect((await sim.store.getCall(run.call.id))?.urgency).toBe('safety');
  });

  it('never texts someone who did not call: strangers are forwarded to the owner but not answered', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    await sim.text(OTHER, 'Hello, is this the AC company?');
    expect(sim.textsTo(OTHER)).toHaveLength(0);
    expect(sim.ownerTexts()).toHaveLength(1);

    const { messenger } = sim.app.services();
    const out = await messenger.textCaller(demo, OTHER, 'Hi there', 'reply');
    expect(out).toEqual({ ok: false, reason: 'not_a_caller' });
    expect(sim.textsTo(OTHER)).toHaveLength(0);
  });

  it('a failed text-back is reported to the owner', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    sim.sms.failFor.add(CALLER);
    await sim.call({ from: CALLER, callerLines: [] });
    expect(sim.ownerTexts()[0]!.body).toContain('FAILED');
  });
});

describe('Owner text commands', () => {
  it('BOOKED and CALLED update the dashboard status', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const run = await sim.call({ from: CALLER, callerLines: NORMAL_CALL });
    await sim.text(demo.owner.cellPhone, `booked ${run.call.ref.toLowerCase()}`);
    expect((await sim.store.getCall(run.call.id))?.status).toBe('booked');
    expect(sim.ownerTexts().at(-1)!.body).toContain('is marked booked');
    await sim.text(demo.owner.cellPhone, `CALLED ${run.call.ref}`);
    expect((await sim.store.getCall(run.call.id))?.status).toBe('called_back');
  });

  it('unknown codes and other messages get a helpful reply', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    await sim.text(demo.owner.cellPhone, 'BOOKED ZZZZ');
    expect(sim.ownerTexts().at(-1)!.body).toContain("Couldn't find a call with code ZZZZ");
    await sim.text(demo.owner.cellPhone, 'hello?');
    expect(sim.ownerTexts().at(-1)!.body).toContain('Example: BOOKED');
  });
});

describe('Security and housekeeping', () => {
  it('rejects fake Twilio requests', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const res = await sim.twilio('/twilio/voice', { CallSid: 'CAx', From: CALLER, To: demo.phone.twilioNumber }, { badSignature: true });
    expect(res.status).toBe(403);
    expect(await sim.store.listCalls({})).toHaveLength(0);
  });

  it('rejects AI webhooks without the secret token', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const res = await sim.voice('fake', 'events', { event: 'analyzed' }, { token: 'wrong' });
    expect(res.status).toBe(403);
  });

  it('calls to an unknown number get a polite message', async () => {
    const sim = new Simulator({ now: JULY_9AM });
    const res = await sim.twilio('/twilio/voice', { CallSid: 'CAy', From: CALLER, To: '+17135550000' });
    expect(await res.text()).toContain('not set up yet');
  });

  it('deletes old call data after the retention period', async () => {
    const sim = new Simulator({ now: JULY_9AM, env: { DATA_RETENTION_DAYS: '30' } });
    await sim.call({ from: CALLER, callerLines: NORMAL_CALL });
    sim.clock.advance(31 * 86_400_000);
    await sim.runCron();
    expect(await sim.store.listCalls({})).toHaveLength(0);
  });

  it('health check reports test mode', async () => {
    // Only the demo client, so this test doesn't change when real clients are added.
    const sim = new Simulator({ now: JULY_9AM, clients: [demo] });
    const res = await sim.request(new Request('https://nmaj.example.test/health'));
    const body = (await res.json()) as { testMode: boolean; clients: number };
    expect(body.testMode).toBe(true);
    expect(body.clients).toBe(1);
  });
});

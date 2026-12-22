/**
 * What happens when things go wrong: the AI company is down, spam callers, forged requests, two
 * clients with the same caller, and alerts that fail halfway. Nothing here reaches a real phone,
 * inbox or company: the network is always mocked.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Simulator } from '../../sim/simulator';
import demo from '../../src/clients/demo-heating-air';
import { defineClient } from '../../src/config/define-client';
import type { ClientInput } from '../../src/config/types';
import { hmacSha256Hex } from '../../src/lib/crypto';
import { leadWebhookUrl } from '../../src/lib/links';
import { DEFAULT_LIMITS, liveReadinessProblems, loadSettings } from '../../src/settings';

const CALLER = '+18325550111';
const NOW = new Date('2026-07-14T14:00:00Z');
const TOKEN = 'webhook-token-for-tests-only';
const DETAILS = ['My AC is making a noise', 'Maria Gonzalez', 'yes', '2417 Sample Street', 'Thursday'];
const MINUTE = 60_000;

function otherClient(over: Partial<ClientInput> = {}) {
  return defineClient({
    id: 'other-plumbing',
    businessName: 'Other Plumbing (example business)',
    trades: ['plumbing'],
    phone: { twilioNumber: '+17135550150', businessNumber: '+17135550151' },
    owner: { name: 'Vic', cellPhone: '+17135550159', email: 'vic@example.com' },
    hours: { mon: ['08:00', '17:00'], tue: ['08:00', '17:00'], wed: ['08:00', '17:00'], thu: ['08:00', '17:00'], fri: ['08:00', '17:00'], sat: null, sun: null },
    serviceArea: { description: 'Houston.', cities: ['Houston'] },
    services: { offered: ['Leaks'] },
    ...over,
  });
}

/** Settings of a live app with Retell. The simulator still only logs texts and emails. */
function liveEnv(over: Record<string, string> = {}) {
  return {
    TEST_MODE: 'false',
    VOICE_PROVIDER: 'retell',
    TWILIO_ACCOUNT_SID: 'ACtest',
    TWILIO_AUTH_TOKEN: 'twilio-token-for-tests',
    VOICE_WEBHOOK_TOKEN: TOKEN,
    RETELL_API_KEY: 'key_test_not_real',
    RETELL_AGENT_ID: 'agent_test',
    DASHBOARD_SESSION_SECRET: 'x'.repeat(40),
    ...over,
  };
}

function retellAnswers() {
  const seen = { calls: 0 };
  const fetch = (async () => Response.json({ call_id: `call_${++seen.calls}` })) as unknown as typeof globalThis.fetch;
  return { seen, fetch };
}

function rings(sim: Simulator, callSid: string, from = CALLER) {
  return sim.twilio('/twilio/voice', { CallSid: callSid, From: from, To: demo.phone.twilioNumber }).then((r) => r.text());
}

async function waitAndRunJob(sim: Simulator, minutes: number) {
  sim.clock.advance(minutes * MINUTE);
  await sim.runCron();
}

const strangersTexted = (sim: Simulator) => sim.sms.outbox.filter((m) => m.to !== demo.owner.cellPhone).length;

describe('the AI voice company goes down', () => {
  it('answers the caller well before Twilio gives up (15 seconds) when Retell never replies', async () => {
    const never = ((_url: string, init?: RequestInit) =>
      new Promise((_ok, fail) => init?.signal?.addEventListener('abort', () => fail(new Error('timed out'))))) as unknown as typeof fetch;
    const sim = new Simulator({ now: NOW, env: liveEnv(), fetch: never });
    const started = Date.now();
    const xml = await rings(sim, 'CA1');
    expect(Date.now() - started).toBeLessThan(8000);
    expect(xml).toContain('Sorry, we can');
    expect((await sim.store.getCallByTwilioSid('CA1'))!.missedReason).toBe('ai_unavailable');
  }, 20_000);

  for (const dialStatus of ['failed', 'busy', 'no-answer']) {
    it(`speaks to the caller, texts them and alerts the owner at once when the line to the AI is "${dialStatus}"`, async () => {
      const sim = new Simulator({ now: NOW, env: liveEnv(), fetch: retellAnswers().fetch });
      expect(await rings(sim, 'CA1')).toContain('action="https://nmaj.example.test/twilio/ai-result"');
      const xml = await (await sim.twilio('/twilio/ai-result', { CallSid: 'CA1', CallStatus: 'in-progress', DialCallStatus: dialStatus })).text();
      expect(xml).toContain('We&apos;ll text you in just a moment');
      expect(sim.textsTo(CALLER)).toHaveLength(1);
      expect(sim.ownerTexts()).toHaveLength(1);
      expect((await sim.store.getCallByTwilioSid('CA1'))!.missedReason).toBe('ai_unavailable');
    });
  }

  it('does nothing extra after a normal AI call', async () => {
    const sim = new Simulator({ now: NOW, env: liveEnv(), fetch: retellAnswers().fetch });
    await rings(sim, 'CA1');
    const xml = await (await sim.twilio('/twilio/ai-result', { CallSid: 'CA1', CallStatus: 'in-progress', DialCallStatus: 'completed' })).text();
    expect(xml).not.toContain('<Say');
    expect((await sim.store.getCallByTwilioSid('CA1'))!.outcome).toBeNull(); // still waiting for the AI's report
  });

  it('treats a caller who gave up while connecting as a hang-up, right away', async () => {
    const sim = new Simulator({ now: NOW, env: liveEnv(), fetch: retellAnswers().fetch });
    await rings(sim, 'CA1');
    await sim.twilio('/twilio/ai-result', { CallSid: 'CA1', CallStatus: 'completed', DialCallStatus: 'canceled' });
    expect((await sim.store.getCallByTwilioSid('CA1'))!.missedReason).toBe('hung_up_early');
    expect(sim.textsTo(CALLER)).toHaveLength(1);
  });

  it('refuses a forged "line failed" message', async () => {
    const sim = new Simulator({ now: NOW, env: liveEnv(), fetch: retellAnswers().fetch });
    await rings(sim, 'CA1');
    const res = await sim.twilio('/twilio/ai-result', { CallSid: 'CA1', DialCallStatus: 'failed' }, { badSignature: true });
    expect(res.status).toBe(403);
    expect(sim.sms.outbox).toHaveLength(0);
  });
});

describe('spending limits', () => {
  it('one phone number cannot start more than 6 AI calls an hour', async () => {
    const ai = retellAnswers();
    const sim = new Simulator({ now: NOW, env: liveEnv(), fetch: ai.fetch });
    for (let i = 0; i < 30; i++) await rings(sim, `CA${i}`);
    expect(ai.seen.calls).toBe(DEFAULT_LIMITS.callsPerCallerPerHour);
    // Someone else still gets the assistant, and so does the same caller an hour later.
    expect(await rings(sim, 'CB1', '+12815550122')).toContain('<Sip>');
    sim.clock.advance(61 * MINUTE);
    expect(await rings(sim, 'CB2')).toContain('<Sip>');
  });

  it('hidden numbers share one limit', async () => {
    const ai = retellAnswers();
    const sim = new Simulator({ now: NOW, env: liveEnv(), fetch: ai.fetch });
    for (let i = 0; i < 30; i++) await rings(sim, `CA${i}`, 'anonymous');
    expect(ai.seen.calls).toBe(DEFAULT_LIMITS.callsPerCallerPerHour);
  });

  it('a spam wave from many numbers is capped per hour and per day; the caller hears about 911', async () => {
    const ai = retellAnswers();
    const sim = new Simulator({ now: NOW, env: liveEnv({ STAFF_ALERT_EMAIL: 'staff@example.com' }), fetch: ai.fetch });
    let last = '';
    for (let hour = 0; hour < 5; hour++) {
      for (let i = 0; i < 60; i++) last = await rings(sim, `CA${hour}-${i}`, `+1832555${2000 + hour * 100 + i}`);
      if (hour === 0) expect(ai.seen.calls).toBe(DEFAULT_LIMITS.callsPerHour);
      sim.clock.advance(61 * MINUTE);
    }
    expect(ai.seen.calls).toBe(DEFAULT_LIMITS.callsPerDay);
    expect(last).toContain('please hang up and call 911');
    // The owner and S4D are told once, not once per call.
    expect(sim.ownerEmails().filter((e) => e.subject.startsWith('Unusually many calls') && e.text.includes('stopped answering'))).toHaveLength(1);
    expect(sim.emailsTo('staff@example.com').length).toBeGreaterThan(0);
  });

  it('one client hitting the limit does not affect another client', async () => {
    const sim = new Simulator({ now: NOW, clients: [demo, otherClient()], env: liveEnv({ MAX_CALLS_PER_HOUR: '2' }), fetch: retellAnswers().fetch });
    for (let i = 0; i < 5; i++) await rings(sim, `CA${i}`, `+1832555${2000 + i}`);
    const xml = await (await sim.twilio('/twilio/voice', { CallSid: 'CZ', From: CALLER, To: '+17135550150' })).text();
    expect(xml).toContain('<Sip>');
  });

  it('hang-ups from made-up numbers text a limited number of strangers and do not bury the owner', async () => {
    const sim = new Simulator({ now: NOW });
    for (let i = 0; i < 38; i++) {
      await rings(sim, `CC${i}`, `+1832555${1000 + i}`);
      const call = (await sim.store.getCallByTwilioSid(`CC${i}`))!;
      await sim.voice('fake', 'events', { event: 'analyzed', s4d_call_id: call.id, result: { transcript: [] } });
    }
    expect(strangersTexted(sim)).toBe(DEFAULT_LIMITS.textBacksPerHour);
    expect(sim.ownerTexts().filter((m) => m.body.includes('Missed call'))).toHaveLength(DEFAULT_LIMITS.missedAlertsPerHour);
    expect(sim.ownerTexts().filter((m) => m.body.includes('Unusually many calls'))).toHaveLength(2); // texts, alerts: once each
  });

  it('an emergency still alerts the owner when the missed-call alerts are used up', async () => {
    const sim = new Simulator({ now: NOW, env: { MAX_MISSED_ALERTS_PER_HOUR: '1' } });
    for (let i = 0; i < 3; i++) await sim.call({ from: `+1832555${1000 + i}` });
    await sim.call({ from: CALLER, callerLines: ['I smell gas'] });
    expect(sim.ownerTexts().some((m) => m.body.startsWith('URGENT'))).toBe(true);
  });

  it('a slow all-day flood of the lead form is held after 40 leads', async () => {
    const sim = new Simulator({ now: NOW });
    const url = await leadWebhookUrl(sim.settings.publicBaseUrl, sim.settings.addonsSecret, demo.id);
    for (let hour = 0; hour < 10; hour++) {
      for (let i = 0; i < 15; i++) {
        const body = JSON.stringify({ name: 'x', phone: `+1281${200 + hour}${1000 + i}` });
        await sim.request(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body }));
      }
      sim.clock.advance(61 * MINUTE);
    }
    expect(strangersTexted(sim)).toBe(40);
    expect(sim.ownerEmails().length).toBeLessThan(60); // 40 real alerts, then one an hour
  });

  it('the same form sent 50 times emails the owner a handful of times', async () => {
    const sim = new Simulator({ now: NOW });
    for (let i = 0; i < 50; i++) await sim.lead({ name: 'Mike', phone: CALLER, message: `again ${i}` });
    expect(sim.ownerEmails()).toHaveLength(1 + 5);
  });

  it('a typo in a limit falls back to the safe number instead of switching it off', () => {
    const s = loadSettings({ MAX_CALLS_PER_DAY: 'lots', MAX_CALLS_PER_HOUR: '0', MAX_CALL_MINUTES: '5' });
    expect(s.limits).toMatchObject({ callsPerDay: 100, callsPerHour: 40, maxCallMinutes: 5 });
  });
});

describe('one client never sees another client\'s calls', () => {
  it('a report without our call number is not matched when the caller phoned two clients', async () => {
    const sim = new Simulator({ now: NOW, clients: [demo, otherClient()] });
    await rings(sim, 'C1');
    sim.clock.advance(2 * MINUTE);
    await sim.twilio('/twilio/voice', { CallSid: 'C2', From: CALLER, To: '+17135550150' });
    await sim.voice('fake', 'events', {
      event: 'analyzed',
      caller_number: CALLER,
      result: { transcript: [{ role: 'caller', text: 'This is Maria, my alarm code is 4411 and my AC is out' }], caller_name: 'Maria' },
    });
    expect([...sim.email.outbox.map((e) => e.text), ...sim.sms.outbox.map((m) => m.body)].join()).not.toMatch(/4411|Maria/);
    // Both owners still hear that someone called.
    await waitAndRunJob(sim, 25);
    expect(sim.ownerEmails('demo-heating-air')).toHaveLength(1);
    expect(sim.ownerEmails('other-plumbing')).toHaveLength(1);
  });

  it('it is still matched when the caller phoned only one client', async () => {
    const sim = new Simulator({ now: NOW, clients: [demo, otherClient()] });
    await rings(sim, 'C1');
    await sim.voice('fake', 'events', {
      event: 'analyzed',
      caller_number: CALLER,
      result: { transcript: [{ role: 'caller', text: 'This is Maria and my AC is making a noise' }], caller_name: 'Maria' },
    });
    expect(sim.ownerEmails('demo-heating-air')[0]!.text).toContain('Maria');
  });

  async function login(sim: Simulator, password: string) {
    return sim.request(
      new Request('https://nmaj.example.test/dashboard/login', {
        method: 'POST',
        body: new URLSearchParams({ password }).toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      }),
    );
  }

  it('a dashboard password shared by two clients opens neither, and the health check says so', async () => {
    const env = { DASHBOARD_PASSWORD_DEMO_HEATING_AIR: 'summer-2026-hvac', DASHBOARD_PASSWORD_OTHER_PLUMBING: 'summer-2026-hvac' };
    const sim = new Simulator({ now: NOW, clients: [demo, otherClient()], env });
    expect((await login(sim, 'summer-2026-hvac')).status).toBe(401);
    expect((await login(sim, 'demo-password-123')).status).toBe(303);
    const live = loadSettings(liveEnv({ ...env, DASHBOARD_PASSWORD: 'a-long-staff-password' }), ['demo-heating-air', 'other-plumbing']);
    expect(liveReadinessProblems(live).join()).toContain('Two dashboard passwords are the same');
  });

  it('a short client password does not work on a live app', async () => {
    const env = liveEnv({ DASHBOARD_PASSWORD: 'a-long-staff-password', DASHBOARD_PASSWORD_DEMO_HEATING_AIR: 'hvac' });
    const sim = new Simulator({ now: NOW, env });
    expect((await login(sim, 'hvac')).status).toBe(401);
    expect(liveReadinessProblems(sim.settings).join()).toContain('shorter than 12');
  });
});

describe('copied example settings and forged requests', () => {
  const example = Object.fromEntries(
    readFileSync('.env.example', 'utf8')
      .split('\n')
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );

  it('no password or key from .env.example ever counts as set', () => {
    const s = loadSettings({ ...example, TEST_MODE: 'false', PUBLIC_BASE_URL: 'https://x.example' }, ['demo-heating-air']);
    expect(s.dashboard).toEqual({ password: '', sessionSecret: '', clientPasswords: {} });
    expect([s.voiceWebhookToken, s.twilio.authToken, s.retell.apiKey, s.retell.agentId, s.resend.apiKey]).toEqual(['', '', '', '', '']);
    const problems = liveReadinessProblems(s, { addonsInUse: true }).join('\n');
    for (const name of ['DASHBOARD_PASSWORD', 'DASHBOARD_SESSION_SECRET', 'VOICE_WEBHOOK_TOKEN', 'TWILIO_AUTH_TOKEN', 'RETELL_API_KEY']) expect(problems).toContain(name);
  });

  it('a login cookie signed with the word from our public code is refused on a deployed test app', async () => {
    const payload = btoa(JSON.stringify({ s: 'admin', e: NOW.getTime() + 1e9 })).replace(/=+$/, '');
    const cookie = `nmaj_session=${payload}.${await hmacSha256Hex('test-mode-session-secret-not-for-production', payload)}`;
    const open = (sim: Simulator, base: string) => sim.request(new Request(`${base}/dashboard`, { headers: { cookie } }));
    const deployed = new Simulator({ now: NOW, env: { DASHBOARD_SESSION_SECRET: '' } });
    expect((await open(deployed, 'https://nmaj.example.test')).status).toBe(503); // dashboard stays off until a secret is set
    const local = new Simulator({ now: NOW, env: { DASHBOARD_SESSION_SECRET: '', PUBLIC_BASE_URL: 'http://localhost:8787' } });
    expect((await open(local, 'http://localhost:8787')).status).toBe(200);
  });

  it('a report from a voice company we do not use is refused, even with the right token', async () => {
    const sim = new Simulator({ now: NOW, env: liveEnv(), fetch: retellAnswers().fetch });
    await rings(sim, 'CA1');
    const call = (await sim.store.getCallByTwilioSid('CA1'))!;
    for (const provider of ['vapi', 'elevenlabs']) {
      const forged = { message: { type: 'end-of-call-report', call: { id: 'z', metadata: { s4d_call_id: call.id } }, artifact: { messages: [{ role: 'user', message: 'fake words from an attacker' }] } } };
      expect((await sim.voice(provider, 'events', forged, { token: TOKEN })).status).toBe(403);
    }
    expect(sim.ownerEmails()).toHaveLength(0);
  });
});

describe('the owner always hears about a call', () => {
  it('texts and email both down: the alert arrives once they are back', async () => {
    const sim = new Simulator({ now: NOW, emailLive: true });
    sim.sms.failFor.add(demo.owner.cellPhone);
    const send = sim.email.send.bind(sim.email);
    sim.email.send = async () => {
      throw new Error('Resend 500');
    };
    await sim.call({ from: CALLER, callerLines: DETAILS });
    await waitAndRunJob(sim, 5);
    expect(sim.ownerEmails()).toHaveLength(0);
    sim.email.send = send;
    await waitAndRunJob(sim, 5);
    expect(sim.ownerEmails()).toHaveLength(1);
    expect(sim.ownerEmails()[0]!.text).toContain('Maria Gonzalez');
    await waitAndRunJob(sim, 5);
    expect(sim.ownerEmails()).toHaveLength(1); // sent once, not every five minutes
  });

  it('gives up on a waiting email after a day instead of sending stale news', async () => {
    const sim = new Simulator({ now: NOW });
    await sim.store.queueOwnerEmail({ id: 'q1', clientId: demo.id, subject: 'Old', text: 'Old', html: 'Old', createdAt: NOW.toISOString() });
    await waitAndRunJob(sim, 25 * 60);
    expect(sim.ownerEmails()).toHaveLength(0);
    expect(await sim.store.listQueuedOwnerEmails(10)).toHaveLength(0);
  });

  it('something breaks after the call is saved but before the alert: the 5-minute job sends it', async () => {
    const sim = new Simulator({ now: NOW });
    const update = sim.store.updateCall.bind(sim.store);
    sim.store.updateCall = async (id, patch) => {
      if (patch.reviewFlags) throw new Error('D1 hiccup');
      return update(id, patch);
    };
    await sim.call({ from: CALLER, callerLines: DETAILS });
    expect(sim.ownerTexts()).toHaveLength(0);
    sim.store.updateCall = update;
    await waitAndRunJob(sim, 10);
    expect(sim.ownerTexts()).toHaveLength(1);
    await waitAndRunJob(sim, 10);
    expect(sim.ownerTexts()).toHaveLength(1);
  });

  it('database down when the call comes in: the owner is emailed the number straight away', async () => {
    const sim = new Simulator({ now: NOW, emailLive: true });
    sim.store.getCallByTwilioSid = async () => {
      throw new Error('D1 down');
    };
    expect(await rings(sim, 'CA1')).toContain('Please try again in a few minutes');
    expect(sim.ownerEmails()).toHaveLength(1);
    expect(sim.ownerEmails()[0]!.text).toContain('(832) 555-0111');
  });

  it('one damaged record does not stop the 5-minute job', async () => {
    const sim = new Simulator({ now: NOW });
    await rings(sim, 'CA1');
    await rings(sim, 'CA2', '+12815550122');
    const bad = (await sim.store.getCallByTwilioSid('CA1'))!;
    const claim = sim.store.claimOutcome.bind(sim.store);
    sim.store.claimOutcome = async (id, ...rest) => {
      if (id === bad.id) throw new Error('bad row');
      return claim(id, ...rest);
    };
    await waitAndRunJob(sim, 30);
    expect((await sim.store.getCallByTwilioSid('CA2'))!.outcome).toBe('missed');
  });

  it('one broken job does not stop the others', async () => {
    const sim = new Simulator({ now: NOW });
    await sim.store.queueOwnerEmail({ id: 'q1', clientId: demo.id, subject: 'Waiting', text: 'x', html: 'x', createdAt: NOW.toISOString() });
    sim.store.listUnresolvedCalls = async () => {
      throw new Error('D1 hiccup');
    };
    await waitAndRunJob(sim, 5);
    expect(sim.ownerEmails()).toHaveLength(1);
  });
});

describe('callers from other countries', () => {
  const MEXICO = '+528112345678';

  it('the owner gets the full number, and we never text it', async () => {
    const sim = new Simulator({ now: NOW });
    await sim.call({ from: MEXICO, callerLines: ['My AC is making a noise', 'Maria Gonzalez', 'yes', '2417 Sample Street', 'Thursday'] });
    expect(sim.ownerTexts()[0]!.body).toContain(MEXICO);
    await sim.call({ from: MEXICO }); // hangs up
    expect(sim.ownerTexts()[1]!.body).toContain('Not texted: the number is outside the US and Canada.');
    expect(sim.textsTo(CALLER)).toHaveLength(0);
    expect(strangersTexted(sim)).toBe(0);
  });

  it('is not promised a text that will never come', async () => {
    const sim = new Simulator({ now: NOW });
    const run = await sim.call({ from: MEXICO, aiDown: true });
    expect(run.firstTwiml).toContain('Please call back shortly.');
  });

  it('a text from abroad reaches the owner', async () => {
    const sim = new Simulator({ now: NOW });
    await sim.text(MEXICO, 'Is anyone available tomorrow?');
    expect(sim.ownerTexts()[0]!.body).toContain(MEXICO);
  });
});

describe('STOP, with something else in the same message', () => {
  it('"dont text me, call me, my kitchen is flooding" stops the texts AND alerts the owner', async () => {
    const sim = new Simulator({ now: NOW });
    await sim.call({ from: CALLER });
    const before = sim.ownerTexts().length;
    await sim.text(CALLER, 'Don’t text me, just call me, my kitchen is flooding');
    const alert = sim.ownerTexts().slice(before);
    expect(alert).toHaveLength(1);
    expect(alert[0]!.body).toMatch(/^URGENT/);
    expect(alert[0]!.body).toContain('please CALL them');
    expect(await sim.app.services().messenger.isOptedOut(demo.id, CALLER)).toBe(true);
  });

  it('a plain "please stop" does not send the owner after someone who wants to be left alone', async () => {
    const sim = new Simulator({ now: NOW });
    await sim.call({ from: CALLER });
    const before = sim.ownerTexts().length;
    await sim.text(CALLER, 'please stop');
    expect(sim.ownerTexts()).toHaveLength(before);
    expect(sim.textsTo(CALLER).at(-1)!.body).toContain("You're unsubscribed");
  });
});

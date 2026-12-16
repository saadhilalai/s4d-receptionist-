/**
 * ADD-ON: Review Requests, end to end through the real app with a fake clock.
 * Nothing is sent: texts and emails land in the simulator's outboxes.
 */
import { describe, expect, it } from 'vitest';
import { Simulator } from '../../sim/simulator';
import demo from '../../src/clients/demo-heating-air';
import type { ClientConfig } from '../../src/config/types';
import { smsSegments } from '../../src/core/messages';

const BASE = 'https://nmaj.example.test';
const CUSTOMER = '+18325550111';
const OTHER = '+12815550122';
const GOOGLE = demo.reviews.googleReviewUrl;
/** Houston is UTC-5 in July. */
const houston = (day: number, hhmm: string) => new Date(`2026-07-${String(day).padStart(2, '0')}T${hhmm}:00-05:00`);
const MG = `MG${'0123456789abcdef'.repeat(2)}`;
const registered: ClientConfig = { ...demo, phone: { ...demo.phone, messagingServiceSid: MG } };
const NORMAL_CALL = ['My AC is making a grinding noise.', 'Maria Gonzalez', 'Yes, that number is fine.', '2417 Sample Street, Houston 77008', 'Thursday morning'];

async function simWithJob(opts: ConstructorParameters<typeof Simulator>[0] = {}, at = houston(14, '10:00')) {
  const sim = new Simulator({ now: at, ...opts });
  const done = await sim.jobDoneForm({ name: 'Maria Gonzalez', phone: CUSTOMER });
  return { sim, done };
}

const reviewTexts = (sim: Simulator, to = CUSTOMER) => sim.textsTo(to).filter((m) => m.body.includes('/r/'));

describe('review requests: marking a job done', () => {
  it('the job-done form sends the customer one short text with the business name, the short link and STOP', async () => {
    const { sim, done } = await simWithJob();
    expect(done.status).toBe(200);
    expect(await done.text()).toContain('Review request sent to Maria Gonzalez.');

    const texts = sim.textsTo(CUSTOMER);
    expect(texts).toHaveLength(1);
    const body = texts[0]!.body;
    expect(body).toMatch(/^Hi Maria, thanks for choosing Demo Heating & Air \(example business\)!/);
    expect(body).toContain('Google review');
    expect(body).toMatch(new RegExp(`${BASE}/r/[A-Za-z0-9]{8}`));
    expect(body.endsWith('Reply STOP to opt out.')).toBe(true);
    expect(smsSegments(body)).toBeLessThanOrEqual(2);

    const [r] = await sim.reviews();
    expect(r).toMatchObject({ status: 'sent', source: 'form', customerPhone: CUSTOMER, tapCount: 0, reminderSentAt: null });
  });

  it('the form needs its private code, the confirmation tick and a real number', async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    expect((await sim.request(new Request(`${BASE}/done/demo-heating-air/${'0'.repeat(24)}`))).status).toBe(404);
    const unticked = await sim.jobDoneForm({ name: 'Maria', phone: CUSTOMER, confirmed: false });
    expect(await unticked.text()).toContain('Please tick the box');
    const bad = await sim.jobDoneForm({ name: 'Maria', phone: '12345' });
    expect(await bad.text()).toContain('look like a valid US mobile number, so no review request was sent');
    expect(sim.sms.outbox).toHaveLength(0);
    expect(await sim.reviews()).toHaveLength(0);
  });

  it('the owner can text DONE and the call code, like BOOKED and CALLED', async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    const run = await sim.call({ from: CUSTOMER, callerLines: NORMAL_CALL });
    await sim.text(demo.owner.cellPhone, `done ${run.call.ref.toLowerCase()}`);

    expect(reviewTexts(sim)).toHaveLength(1);
    expect(reviewTexts(sim)[0]!.body).toMatch(/^Hi Maria, /);
    expect(sim.ownerTexts().at(-1)!.body).toContain(`[${run.call.ref}] Review request sent to Maria Gonzalez.`);
    expect((await sim.store.getCall(run.call.id))!.status).toBe('booked');
    expect((await sim.reviews())[0]).toMatchObject({ source: 'call', callId: run.call.id });
  });

  it('DONE with an unknown code, or with the add-on off, sends nothing', async () => {
    const off: ClientConfig = { ...demo, reviews: { ...demo.reviews, enabled: false } };
    const sim = new Simulator({ now: houston(14, '10:00'), clients: [off] });
    const run = await sim.call({ from: CUSTOMER, callerLines: NORMAL_CALL });
    await sim.text(off.owner.cellPhone, `DONE ${run.call.ref}`);
    expect(sim.ownerTexts().at(-1)!.body).toContain('Review requests are not switched on');
    await sim.text(off.owner.cellPhone, 'DONE ZZZZ');
    expect(sim.ownerTexts().at(-1)!.body).toContain("Couldn't find a call with code ZZZZ");
    expect(reviewTexts(sim)).toHaveLength(0);
    // The form link doesn't exist for a client without the add-on.
    expect((await sim.jobDoneForm({ name: 'Maria', phone: CUSTOMER })).status).toBe(404);
  });

  it("doesn't ask the same customer twice within 30 days", async () => {
    const { sim } = await simWithJob();
    const again = await sim.jobDoneForm({ name: 'Maria Gonzalez', phone: CUSTOMER });
    expect(await again.text()).toContain('already asked for a review in the last 30 days');
    expect(reviewTexts(sim)).toHaveLength(1);
    await sim.advanceDays(31);
    await sim.jobDoneForm({ name: 'Maria Gonzalez', phone: CUSTOMER });
    expect((await sim.reviews()).length).toBe(2);
  });
});

describe('review requests: the short link', () => {
  it('a tap is recorded and goes to the Google review page set in the client file', async () => {
    const { sim } = await simWithJob();
    const link = Simulator.reviewLinkIn(reviewTexts(sim)[0]!.body);
    sim.clock.set(houston(14, '10:20'));
    const res = await sim.tapLink(link);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(GOOGLE);
    const [r] = await sim.reviews();
    expect(r!.firstTappedAt).toBe(houston(14, '10:20').toISOString());
    expect(r!.tapCount).toBe(1);

    await sim.tapLink(link);
    const [again] = await sim.reviews();
    expect(again!.tapCount).toBe(2);
    expect(again!.firstTappedAt).toBe(houston(14, '10:20').toISOString()); // first tap time is kept
  });

  it('link-preview robots and HEAD requests are redirected but not counted as a tap', async () => {
    const { sim } = await simWithJob();
    const link = Simulator.reviewLinkIn(reviewTexts(sim)[0]!.body);
    for (const userAgent of ['facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'WhatsApp/2.23', null]) {
      const res = await sim.tapLink(link, { userAgent });
      expect(res.headers.get('location')).toBe(GOOGLE);
    }
    expect((await sim.tapLink(link, { method: 'HEAD' })).status).toBe(302);
    expect((await sim.reviews())[0]).toMatchObject({ tapCount: 0, firstTappedAt: null });
  });

  it('an unknown link shows a polite page, not an error', async () => {
    const sim = new Simulator();
    const res = await sim.tapLink(`${BASE}/r/NoSuchLink1`);
    expect(res.status).toBe(404);
    expect(await res.text()).toContain('no longer active');
  });
});

describe('review requests: one reminder, never more', () => {
  it('sends ONE reminder after 3 days (the default) if the link was not tapped', async () => {
    const { sim } = await simWithJob();
    await sim.advanceTo(houston(17, '09:59'));
    expect(reviewTexts(sim)).toHaveLength(1); // not yet: 3 days are not up

    await sim.advanceTo(houston(17, '10:00'));
    const texts = reviewTexts(sim);
    expect(texts).toHaveLength(2);
    expect(texts[1]!.body).toMatch(/^Hi Maria, a quick reminder from Demo Heating & Air/);
    expect(texts[1]!.body.endsWith('Reply STOP to opt out.')).toBe(true);
    // Same link as the request.
    expect(Simulator.reviewLinkIn(texts[1]!.body)).toBe(Simulator.reviewLinkIn(texts[0]!.body));
    expect((await sim.reviews())[0]!.reminderSentAt).toBe(houston(17, '10:00').toISOString());
  });

  it('never sends a second reminder, however long we wait', async () => {
    const { sim } = await simWithJob();
    await sim.advanceDays(3);
    expect(reviewTexts(sim)).toHaveLength(2);
    for (let i = 0; i < 20; i++) await sim.advanceDays(3); // two more months of 5-minute jobs
    expect(reviewTexts(sim)).toHaveLength(2);
    const [r] = await sim.reviews();
    expect(r!.nextActionAt).toBeNull();
    // The database itself refuses a second reminder.
    expect(await sim.store.claimReviewReminder(r!.id, sim.clock.now().toISOString())).toBe(false);
  });

  it('sends no reminder at all once the link was tapped', async () => {
    const { sim } = await simWithJob();
    await sim.tapLink(Simulator.reviewLinkIn(reviewTexts(sim)[0]!.body));
    await sim.advanceDays(10);
    expect(reviewTexts(sim)).toHaveLength(1);
    expect((await sim.reviews())[0]).toMatchObject({ reminderSentAt: null, reminderAttemptedAt: null });
  });

  it('the wait before the reminder comes from the client file', async () => {
    const fiveDays: ClientConfig = { ...demo, reviews: { ...demo.reviews, reminderAfterDays: 5 } };
    const { sim } = await simWithJob({ clients: [fiveDays] });
    await sim.advanceTo(houston(19, '09:59'));
    expect(reviewTexts(sim)).toHaveLength(1);
    await sim.advanceTo(houston(19, '10:00'));
    expect(reviewTexts(sim)).toHaveLength(2);
  });

  it('a tap after the reminder is still recorded', async () => {
    const { sim } = await simWithJob();
    await sim.advanceDays(3);
    await sim.tapLink(Simulator.reviewLinkIn(reviewTexts(sim)[1]!.body));
    expect((await sim.reviews())[0]).toMatchObject({ tapCount: 1 });
    expect((await sim.reviews())[0]!.reminderSentAt).not.toBeNull();
  });
});

describe('review requests: STOP', () => {
  it('a customer who replies STOP gets the confirmation and no reminder', async () => {
    const { sim } = await simWithJob();
    await sim.text(CUSTOMER, 'STOP');
    expect(sim.textsTo(CUSTOMER).at(-1)!.body).toMatch(/unsubscribed/);
    await sim.advanceDays(10);
    expect(reviewTexts(sim)).toHaveLength(1);
    expect((await sim.reviews())[0]).toMatchObject({ reminderSentAt: null, nextActionAt: null });
  });

  it('a customer who already opted out is never texted; the owner is told', async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    await sim.app.services().messenger.optOut(demo.id, CUSTOMER);
    const res = await sim.jobDoneForm({ name: 'Maria Gonzalez', phone: CUSTOMER });
    expect(await res.text()).toContain('was NOT sent: they opted out of texts');
    expect(sim.textsTo(CUSTOMER)).toHaveLength(0);
    expect((await sim.reviews())[0]).toMatchObject({ status: 'not_sent', notSentReason: 'opted_out' });
    await sim.advanceDays(10);
    expect(sim.textsTo(CUSTOMER)).toHaveLength(0);
  });

  it('STOP while the request is waiting for the morning cancels it', async () => {
    const { sim } = await simWithJob({}, houston(14, '21:00'));
    await sim.app.services().messenger.optOut(demo.id, CUSTOMER);
    await sim.advanceDays(5);
    expect(sim.textsTo(CUSTOMER)).toHaveLength(0);
  });
});

describe('review requests: quiet hours (no texts before 8 AM or after 8 PM local time)', () => {
  it('a job marked done at 9 PM is texted at 8 AM the next morning', async () => {
    const { sim, done } = await simWithJob({}, houston(14, '21:00'));
    expect(await done.text()).toContain('goes out in the morning');
    expect(sim.sms.outbox).toHaveLength(0);
    expect((await sim.reviews())[0]).toMatchObject({ status: 'pending', nextActionAt: houston(15, '08:00').toISOString() });

    await sim.advanceTo(houston(15, '07:59'));
    expect(sim.sms.outbox).toHaveLength(0);
    await sim.advanceTo(houston(15, '08:00'));
    expect(reviewTexts(sim)).toHaveLength(1);
    expect(reviewTexts(sim)[0]!.at).toBe(houston(15, '08:00').toISOString());
  });

  it.each([
    ['07:59', false],
    ['08:00', true],
    ['19:59', true],
    ['20:00', false],
    ['23:30', false],
    ['03:00', false],
  ])('at %s local time: text now = %s', async (hhmm, sendsNow) => {
    const { sim } = await simWithJob({}, houston(14, hhmm));
    expect(reviewTexts(sim).length).toBe(sendsNow ? 1 : 0);
  });

  it('every review text ever sent, request or reminder, is inside 8 AM to 8 PM', async () => {
    const sim = new Simulator({ now: houston(14, '06:00') });
    // Jobs marked done around the clock, each for a different made-up customer.
    for (let hour = 0; hour < 24; hour++) {
      sim.clock.set(new Date(houston(14, '06:00').getTime() + hour * 3_600_000 + 17 * 60_000));
      await sim.jobDoneForm({ name: 'Pat', phone: `+1713555${String(1000 + hour)}` });
    }
    await sim.advanceDays(6);
    const all = sim.sms.outbox.filter((m) => m.body.includes('/r/'));
    expect(all).toHaveLength(48); // 24 requests + 24 reminders
    for (const m of all) {
      const local = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(new Date(m.at));
      expect(Number(local), `${m.at} -> ${local}h`).toBeGreaterThanOrEqual(8);
      expect(Number(local)).toBeLessThan(20);
    }
  });

  it('a reminder that falls due at night waits for the morning', async () => {
    const { sim } = await simWithJob({}, houston(14, '19:58'));
    expect(reviewTexts(sim)).toHaveLength(1);
    // Push the reminder into the night by hand, as if the 5-minute job ran late.
    const [r] = await sim.reviews();
    await sim.store.updateReviewRequest(r!.id, { nextActionAt: houston(17, '20:30').toISOString() });
    await sim.advanceTo(houston(17, '23:00'));
    expect(reviewTexts(sim)).toHaveLength(1);
    await sim.advanceTo(houston(18, '08:00'));
    expect(reviewTexts(sim)).toHaveLength(2);
  });
});

describe('review requests: texting-registration safety gate', () => {
  it('until the registration is approved nothing is texted, and the owner gets an email instead', async () => {
    const { sim, done } = await simWithJob({ clients: [demo], smsLive: true });
    expect(await done.text()).toContain('texting is not switched on for this business yet');
    expect(sim.sms.outbox).toHaveLength(0);
    expect((await sim.reviews())[0]).toMatchObject({ status: 'not_sent', notSentReason: 'not_registered' });

    const email = sim.ownerEmails().at(-1)!;
    expect(email.subject).toContain('Review request not texted: Maria Gonzalez');
    expect(email.text).toContain('texting is not switched on for this business yet');
    expect(email.text).toMatch(/Hi Maria, thanks for choosing .*\/r\//); // wording they can send themselves
    expect(email.text).not.toContain('Reply STOP');

    // Nothing sneaks out later either.
    await sim.advanceDays(10);
    expect(sim.sms.outbox).toHaveLength(0);
  });

  it("once approved, the request goes through the client's own Messaging Service", async () => {
    const { sim } = await simWithJob({ clients: [registered], smsLive: true });
    expect(reviewTexts(sim)).toHaveLength(1);
    expect(reviewTexts(sim)[0]!.messagingServiceSid).toBe(MG);
    expect(sim.ownerEmails()).toHaveLength(0);
  });
});

describe('review requests: dashboard', () => {
  async function login(sim: Simulator, password = 'demo-password-123'): Promise<string> {
    const res = await sim.request(
      new Request(`${BASE}/dashboard/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: BASE },
        body: new URLSearchParams({ password, next: '/dashboard' }).toString(),
      }),
    );
    return res.headers.get('set-cookie')!.split(';')[0]!;
  }
  const get = (sim: Simulator, path: string, cookie: string) => sim.request(new Request(`${BASE}${path}`, { headers: { Cookie: cookie } }));
  const post = (sim: Simulator, path: string, cookie: string, body: Record<string, string> = {}) =>
    sim.request(
      new Request(`${BASE}${path}`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(body).toString(),
      }),
    );

  it('shows who was sent a request, who tapped and who got the reminder, and never claims a review', async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    await sim.jobDoneForm({ name: 'Angela Brooks', phone: CUSTOMER }); // taps
    await sim.jobDoneForm({ name: 'Robert Kim', phone: OTHER }); // gets the reminder
    await sim.tapLink(Simulator.reviewLinkIn(reviewTexts(sim, CUSTOMER)[0]!.body));
    await sim.advanceDays(3);

    const cookie = await login(sim);
    const html = await (await get(sim, '/dashboard/reviews', cookie)).text();
    expect(html).toContain('Angela Brooks');
    expect(html).toContain('Robert Kim');
    expect(html).toMatch(/<b>2<\/b><span>Requests sent<\/span>/);
    expect(html).toMatch(/<b>1<\/b><span>Tapped the link<\/span>/);
    expect(html).toMatch(/<b>1<\/b><span>Reminders sent<\/span>/);
    expect(html).toContain('Not needed'); // Angela tapped: no reminder
    expect(html).toContain('Reminder sent');
    expect(html).toContain("We can't see whether they went on to post a review");
    expect(html).not.toMatch(/left a review|reviewed us|reviews received/i);
    // The tab shows on the calls page too.
    expect(await (await get(sim, '/dashboard', cookie)).text()).toContain('href="/dashboard/reviews"');
  });

  it('"Job done" on a call and the form on the Reviews page both send the request', async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    const run = await sim.call({ from: CUSTOMER, callerLines: NORMAL_CALL });
    const cookie = await login(sim);
    expect(await (await get(sim, `/dashboard/calls/${run.call.id}`, cookie)).text()).toContain('Job done: send review request');

    const res = await post(sim, `/dashboard/calls/${run.call.id}/job-done`, cookie);
    expect(res.headers.get('location')).toBe(`/dashboard/calls/${run.call.id}?note=sent`);
    expect(reviewTexts(sim)).toHaveLength(1);
    expect(await (await get(sim, `/dashboard/calls/${run.call.id}?note=sent`, cookie)).text()).toContain('Review request sent.');

    const noTick = await post(sim, '/dashboard/reviews/new', cookie, { client: demo.id, name: 'Robert', phone: OTHER });
    expect(noTick.headers.get('location')).toBe('/dashboard/reviews?note=need_ok');
    const ok = await post(sim, '/dashboard/reviews/new', cookie, { client: demo.id, name: 'Robert', phone: OTHER, ok: 'yes' });
    expect(ok.headers.get('location')).toBe('/dashboard/reviews?note=sent');
    expect(reviewTexts(sim, OTHER)).toHaveLength(1);
  });

  it('needs a login, and the buttons reject cross-site posts', async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    expect((await sim.request(new Request(`${BASE}/dashboard/reviews`))).status).toBe(303);
    const cookie = await login(sim);
    const res = await sim.request(
      new Request(`${BASE}/dashboard/reviews/new`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client: demo.id, name: 'X', phone: OTHER, ok: 'yes' }).toString(),
      }),
    );
    expect(res.status).toBe(403);
    expect(sim.sms.outbox).toHaveLength(0);
  });

  it("an owner's login only shows their own business's review requests", async () => {
    const other: ClientConfig = {
      ...demo,
      id: 'other-air',
      businessName: 'Other Air (example business)',
      phone: { ...demo.phone, twilioNumber: '+17135550160' },
      owner: { ...demo.owner, cellPhone: '+17135550169', email: 'olu@example.com' },
    };
    const sim = new Simulator({
      now: houston(14, '10:00'),
      clients: [demo, other],
      env: { DASHBOARD_PASSWORD_OTHER_AIR: 'other-owner-pass' },
    });
    await sim.jobDoneForm({ name: 'Angela Brooks', phone: CUSTOMER }, demo.id);
    await sim.jobDoneForm({ name: 'Wendy Ortiz', phone: OTHER }, 'other-air');
    const html = await (await get(sim, '/dashboard/reviews', await login(sim, 'other-owner-pass'))).text();
    expect(html).toContain('Wendy Ortiz');
    expect(html).not.toContain('Angela Brooks');
  });
});

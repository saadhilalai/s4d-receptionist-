/**
 * ADD-ON: Lead Follow-Up, end to end through the real app with a fake clock.
 * Nothing is sent: texts and emails land in the simulator's outboxes.
 */
import { describe, expect, it } from 'vitest';
import { Simulator } from '../../sim/simulator';
import demo from '../../src/clients/demo-heating-air';
import type { ClientConfig } from '../../src/config/types';
import { smsSegments } from '../../src/core/messages';

const BASE = 'https://nmaj.example.test';
const MIKE = '+18325550141';
const MIKE_EMAIL = 'mike.johnson@example.com';
const BUSINESS = 'Demo Heating & Air (example business)';
const houston = (day: number, hhmm: string) => new Date(`2026-07-${String(day).padStart(2, '0')}T${hhmm}:00-05:00`);
const MG = `MG${'0123456789abcdef'.repeat(2)}`;
const registered: ClientConfig = { ...demo, phone: { ...demo.phone, messagingServiceSid: MG } };
const FORM = { name: 'Mike Johnson', phone: '(832) 555-0141', email: MIKE_EMAIL, message: 'My AC is blowing warm air. Can someone take a look?' };

async function simWithLead(opts: ConstructorParameters<typeof Simulator>[0] = {}, at = houston(14, '10:00'), fields: Record<string, string> = FORM) {
  const sim = new Simulator({ now: at, ...opts });
  const res = await sim.lead(fields);
  await sim.settle();
  const [lead] = await sim.leads();
  return { sim, res, lead: lead! };
}
const leadTexts = (sim: Simulator, to = MIKE) => sim.textsTo(to);
const localHour = (iso: string) =>
  Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(new Date(iso)));

describe('lead follow-up: a new lead from the website form (webhook)', () => {
  it('texts and emails the lead straight away and alerts the owner with the details', async () => {
    const { sim, res, lead } = await simWithLead();
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Thank you!');

    // The text, exactly as promised.
    const texts = leadTexts(sim);
    expect(texts).toHaveLength(1);
    expect(texts[0]!.body).toBe(`Hi Mike, this is ${BUSINESS}, thanks for reaching out about your AC. When's a good time to call? Reply STOP to opt out.`);
    expect(texts[0]!.at).toBe(houston(14, '10:00').toISOString()); // the same minute
    expect(smsSegments(texts[0]!.body)).toBeLessThanOrEqual(2);

    // The email, from the business.
    const emails = sim.emailsTo(MIKE_EMAIL);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.subject).toBe(`Thanks for contacting ${BUSINESS}`);
    expect(emails[0]!.fromName).toBe(BUSINESS);
    expect(emails[0]!.text).toContain('Hi Mike,');
    expect(emails[0]!.text).toContain('Thanks for reaching out about your AC');
    expect(emails[0]!.text).toContain('To stop these emails: ');
    expect(emails[0]!.replyTo).toMatch(/^reply\.demo-heating-air\.l[a-z0-9]{4}\.[0-9a-f]{12}@leads\.nmaj\.example\.test$/);

    // The owner: a text and an email with the lead's details.
    const ownerText = sim.ownerTexts().at(-1)!.body;
    expect(ownerText).toContain(`New lead [${lead.ref}] from your website`);
    expect(ownerText).toContain('Mike Johnson, (832) 555-0141, mike.johnson@example.com');
    expect(ownerText).toContain('My AC is blowing warm air');
    expect(ownerText).toContain('We texted them. We emailed them.');
    const ownerEmail = sim.ownerEmails().at(-1)!;
    expect(ownerEmail.subject).toContain(`New lead: Mike Johnson [${lead.ref}]`);
    expect(ownerEmail.text).toContain('Phone: (832) 555-0141');
    expect(ownerEmail.text).toContain(`/dashboard/leads/${lead.id}`);

    expect(lead).toMatchObject({ status: 'contacted', source: 'webhook', phone: MIKE, email: MIKE_EMAIL, touches: 1 });
    expect(lead.ref).toMatch(/^L[A-Z0-9]{4}$/);
  });

  it('accepts JSON, and the field names common form tools use', async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    const res = await sim.lead({ 'your-name': 'Mike Johnson', 'your-tel': '832-555-0141', 'your-email': MIKE_EMAIL, 'your-message': 'Furnace quote please' }, undefined, { json: true });
    await sim.settle();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(leadTexts(sim)[0]!.body).toContain('thanks for reaching out about your heating');
  });

  it('refuses a wrong link, a switched-off add-on and an empty form; a spam-trap hit is silently dropped', async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    expect((await sim.lead(FORM, undefined, { code: '0'.repeat(24) })).status).toBe(404);
    expect((await sim.lead({ unrelated: 'x' })).status).toBe(400);
    expect((await sim.lead({ ...FORM, _gotcha: 'I am a robot' })).status).toBe(200);
    await sim.settle();

    const off: ClientConfig = { ...demo, leadFollowUp: { ...demo.leadFollowUp, enabled: false } };
    const simOff = new Simulator({ now: houston(14, '10:00'), clients: [off] });
    expect((await simOff.lead(FORM)).status).toBe(404);

    for (const s of [sim, simOff]) {
      expect(s.sms.outbox).toHaveLength(0);
      expect(s.email.outbox).toHaveLength(0);
      expect(await s.leads()).toHaveLength(0);
    }
  });

  it('a lead with no phone number is never texted: email only', async () => {
    const { sim, lead } = await simWithLead({}, houston(14, '10:00'), { name: 'Mike Johnson', email: MIKE_EMAIL, message: 'AC quote' });
    expect(lead.phone).toBeNull();
    expect(sim.emailsTo(MIKE_EMAIL)).toHaveLength(1);
    expect(sim.ownerTexts().at(-1)!.body).toContain('No phone number given, so no text. We emailed them.');
    await sim.advanceDays(10);
    // Only the owner was ever texted; the follow-ups went by email, each with a stop link.
    expect(sim.sms.outbox.every((m) => m.to === demo.owner.cellPhone)).toBe(true);
    const emails = sim.emailsTo(MIKE_EMAIL);
    expect(emails).toHaveLength(4);
    expect(new Set(emails.map((e) => e.text)).size).toBe(4);
    for (const e of emails) expect(e.text).toContain('To stop these emails: ');
  });

  it('a made-up or invalid phone number is not texted', async () => {
    const { sim, lead } = await simWithLead({}, houston(14, '10:00'), { name: 'Mike', phone: '12345', message: 'AC' });
    expect(lead.phone).toBeNull();
    expect(sim.sms.outbox.every((m) => m.to === demo.owner.cellPhone)).toBe(true);
  });

  it('the same person writing again joins their existing lead: no second set of follow-ups', async () => {
    const { sim } = await simWithLead();
    await sim.lead({ ...FORM, message: 'Also the thermostat is blank.' });
    await sim.settle();
    expect(await sim.leads()).toHaveLength(1);
    expect(leadTexts(sim)).toHaveLength(1);
    expect(sim.emailsTo(MIKE_EMAIL)).toHaveLength(1);
    expect(sim.ownerEmails().at(-1)!.subject).toContain('Lead wrote again: Mike Johnson');
    expect(sim.ownerEmails().at(-1)!.text).toContain('Also the thermostat is blank.');
  });

  it('a flood of leads (a spam attack on the form) stops the automatic messages', async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    for (let i = 0; i < 25; i++) {
      await sim.lead({ name: `Person ${i}`, phone: `+1713555${String(2000 + i)}`, message: 'AC' });
      await sim.settle();
    }
    const texted = new Set(sim.sms.outbox.filter((m) => m.to !== demo.owner.cellPhone).map((m) => m.to));
    expect(texted.size).toBe(20);
    const held = (await sim.leads()).filter((l) => l.holdNote);
    expect(held).toHaveLength(5);
    expect(sim.ownerEmails().at(-1)!.text).toContain('Nothing was sent automatically');
    await sim.advanceDays(10);
    for (const l of held) expect(sim.textsTo(l.phone!)).toHaveLength(0);
  });
});

describe('lead follow-up: the schedule', () => {
  it('follows up on Day 1, Day 3 and Day 7 (the default), with a different message each time, then stops', async () => {
    const { sim } = await simWithLead();
    await sim.advanceTo(houston(15, '09:59'));
    expect(leadTexts(sim)).toHaveLength(1);
    await sim.advanceTo(houston(15, '10:00'));
    expect(leadTexts(sim)).toHaveLength(2);
    await sim.advanceTo(houston(17, '09:59'));
    expect(leadTexts(sim)).toHaveLength(2);
    await sim.advanceTo(houston(17, '10:00'));
    expect(leadTexts(sim)).toHaveLength(3);
    await sim.advanceTo(houston(21, '09:59'));
    expect(leadTexts(sim)).toHaveLength(3);
    await sim.advanceTo(houston(21, '10:00'));
    expect(leadTexts(sim)).toHaveLength(4);

    const texts = leadTexts(sim);
    expect(texts.map((t) => t.at)).toEqual([14, 15, 17, 21].map((d) => houston(d, '10:00').toISOString()));
    expect(new Set(texts.map((t) => t.body)).size).toBe(4); // all different
    for (const t of texts) {
      expect(t.body).toContain(BUSINESS);
      expect(t.body.endsWith('Reply STOP to opt out.')).toBe(true);
      expect(t.body).toMatch(/^Hi Mike, /);
      expect(smsSegments(t.body)).toBeLessThanOrEqual(2);
    }
    expect(texts[3]!.body).toContain('last note');
    // They got the first email only: follow-ups go by text when there's a phone number.
    expect(sim.emailsTo(MIKE_EMAIL)).toHaveLength(1);

    // Nothing more, ever.
    await sim.advanceDays(60);
    expect(leadTexts(sim)).toHaveLength(4);
    const [lead] = await sim.leads();
    expect(lead).toMatchObject({ status: 'contacted', nextActionAt: null, touches: 4 });
  });

  it('the schedule comes from the client file', async () => {
    const custom: ClientConfig = { ...demo, leadFollowUp: { ...demo.leadFollowUp, followUpDays: [2, 5] } };
    const { sim } = await simWithLead({ clients: [custom] });
    await sim.advanceDays(30);
    expect(leadTexts(sim).map((t) => t.at)).toEqual([14, 16, 19].map((d) => houston(d, '10:00').toISOString()));
    expect(leadTexts(sim)[2]!.body).toContain('last note');

    const none: ClientConfig = { ...demo, leadFollowUp: { ...demo.leadFollowUp, followUpDays: [] } };
    const only = await simWithLead({ clients: [none] });
    await only.sim.advanceDays(30);
    expect(leadTexts(only.sim)).toHaveLength(1);
  });

  it('running the 5-minute job many times never sends a message twice', async () => {
    const { sim } = await simWithLead();
    sim.clock.set(houston(15, '10:00'));
    await Promise.all([sim.runCron(), sim.runCron(), sim.runCron()]);
    await sim.runCron();
    expect(leadTexts(sim)).toHaveLength(2);
  });
});

describe('lead follow-up: what stops the follow-ups', () => {
  it('a reply stops them at once, and the owner gets the reply', async () => {
    const { sim, lead } = await simWithLead();
    sim.clock.set(houston(14, '10:04'));
    await sim.text(MIKE, 'Tomorrow after 3 works');
    const after = (await sim.leads())[0]!;
    expect(after).toMatchObject({ status: 'replied', nextActionAt: null, repliedAt: houston(14, '10:04').toISOString() });
    const fwd = sim.ownerTexts().at(-1)!.body;
    expect(fwd).toContain('Tomorrow after 3 works');
    expect(fwd).toContain(lead.ref);
    expect(fwd).toContain('Follow-ups stopped');

    await sim.advanceDays(30);
    expect(leadTexts(sim)).toHaveLength(1); // only the very first text
    expect(sim.emailsTo(MIKE_EMAIL)).toHaveLength(1);
  });

  it('a reply between follow-ups stops the rest', async () => {
    const { sim } = await simWithLead();
    await sim.advanceTo(houston(15, '10:00'));
    await sim.text(MIKE, 'yes please call me');
    await sim.advanceDays(30);
    expect(leadTexts(sim)).toHaveLength(2);
  });

  it('a reply to our email stops them too', async () => {
    const { sim, lead } = await simWithLead();
    expect(await sim.leadEmailReply(lead, 'Call me after 5pm please.\n\nOn Tue, Jul 14, 2026 Demo Heating wrote:\n> Hi Mike,')).toBe(true);
    const after = (await sim.leads())[0]!;
    expect(after.status).toBe('replied');
    expect(sim.ownerTexts().at(-1)!.body).toContain('replied by email');
    expect(sim.ownerTexts().at(-1)!.body).toContain('Call me after 5pm please.');
    expect(sim.ownerTexts().at(-1)!.body).not.toContain('Hi Mike,'); // quoted original stripped
    expect(sim.ownerEmails().at(-1)!.subject).toContain('Reply from Mike Johnson');
    await sim.advanceDays(30);
    expect(leadTexts(sim)).toHaveLength(1);
  });

  it('the owner texting BOOKED and the lead code stops them', async () => {
    const { sim, lead } = await simWithLead();
    await sim.advanceTo(houston(17, '10:00')); // Day 3 follow-up has gone
    expect(leadTexts(sim)).toHaveLength(3);
    await sim.text(demo.owner.cellPhone, `booked ${lead.ref.toLowerCase()}`);
    expect(sim.ownerTexts().at(-1)!.body).toContain(`[${lead.ref}]`);
    expect(sim.ownerTexts().at(-1)!.body).toMatch(/booked/i);
    expect((await sim.leads())[0]).toMatchObject({ status: 'booked', nextActionAt: null });
    await sim.advanceDays(30);
    expect(leadTexts(sim)).toHaveLength(3); // no Day 7
  });

  it('the owner texting DONE and the lead code stops them', async () => {
    const { sim, lead } = await simWithLead();
    await sim.text(demo.owner.cellPhone, `DONE ${lead.ref}`);
    expect((await sim.leads())[0]).toMatchObject({ status: 'stopped', stopReason: 'owner_done', nextActionAt: null });
    await sim.advanceDays(30);
    expect(leadTexts(sim)).toHaveLength(1);
    // DONE on a lead never sends a review request by itself.
    expect(await sim.reviews()).toHaveLength(0);
  });

  it('STOP stops them, confirms once, and nothing is ever texted to that number again', async () => {
    const { sim } = await simWithLead();
    await sim.text(MIKE, 'Stop');
    expect((await sim.leads())[0]).toMatchObject({ status: 'stopped', stopReason: 'opted_out', nextActionAt: null });
    expect(leadTexts(sim)).toHaveLength(2);
    expect(leadTexts(sim)[1]!.body).toMatch(/unsubscribed/);
    await sim.advanceDays(30);
    expect(leadTexts(sim)).toHaveLength(2);

    // Even a brand-new form from the same person is not texted.
    await sim.advanceDays(10);
    await sim.lead(FORM);
    await sim.settle();
    expect(leadTexts(sim)).toHaveLength(2);
    expect(sim.ownerTexts().at(-1)!.body).toContain('Not texted: they opted out of texts.');
    await sim.advanceDays(30);
    expect(leadTexts(sim)).toHaveLength(2);
  });

  it('the "stop these emails" link stops the emails (after a confirm tap, so email scanners cannot trigger it)', async () => {
    const { sim } = await simWithLead({}, houston(14, '10:00'), { name: 'Mike Johnson', email: MIKE_EMAIL, message: 'AC quote' });
    const url = /To stop these emails: (\S+)/.exec(sim.emailsTo(MIKE_EMAIL)[0]!.text)![1]!;
    const page = await sim.request(new Request(url));
    expect(await page.text()).toContain('Yes, stop emailing me');
    expect((await sim.leads())[0]!.status).toBe('contacted'); // opening the link alone changes nothing
    const done = await sim.request(new Request(url, { method: 'POST' }));
    expect(await done.text()).toContain("You won't get any more of these emails.");
    expect((await sim.leads())[0]).toMatchObject({ status: 'stopped', stopReason: 'opted_out' });
    await sim.advanceDays(30);
    expect(sim.emailsTo(MIKE_EMAIL)).toHaveLength(1);
    // A tampered link does nothing.
    expect((await sim.request(new Request(url.replace(/.$/, (c) => (c === '0' ? '1' : '0')), { method: 'POST' }))).status).toBe(404);
  });
});

describe('lead follow-up: quiet hours (no texts before 8 AM or after 8 PM local time)', () => {
  it('a lead at 10 PM gets the email now and the text at 8 AM', async () => {
    const { sim, lead } = await simWithLead({}, houston(14, '22:00'));
    expect(leadTexts(sim)).toHaveLength(0);
    expect(sim.emailsTo(MIKE_EMAIL)).toHaveLength(1);
    expect(sim.ownerTexts().at(-1)!.body).toContain('Outside texting hours: our text goes out in the morning. We emailed them.');
    expect(lead.nextActionAt).toBe(houston(15, '08:00').toISOString());

    await sim.advanceTo(houston(15, '07:59'));
    expect(leadTexts(sim)).toHaveLength(0);
    await sim.advanceTo(houston(15, '08:00'));
    expect(leadTexts(sim)).toHaveLength(1);
    expect(leadTexts(sim)[0]!.body).toContain("When's a good time to call?");
  });

  it('every text to a lead, first or follow-up, is sent between 8 AM and 8 PM, whenever the lead came in', async () => {
    const sim = new Simulator({ now: houston(14, '00:10') });
    for (let hour = 0; hour < 24; hour++) {
      sim.clock.set(new Date(houston(14, '00:10').getTime() + hour * 3_600_000));
      await sim.lead({ name: 'Pat', phone: `+1713555${String(3000 + hour)}`, message: 'AC' });
      await sim.settle();
      // Space them out so the flood guard (20 an hour) isn't what we're testing.
    }
    await sim.advanceDays(9);
    const toLeads = sim.sms.outbox.filter((m) => m.to !== demo.owner.cellPhone);
    expect(toLeads).toHaveLength(24 * 4);
    for (const m of toLeads) {
      expect(localHour(m.at), m.at).toBeGreaterThanOrEqual(8);
      expect(localHour(m.at), m.at).toBeLessThan(20);
    }
  });

  it('the Messenger itself refuses a text to a lead at night, whoever asks', async () => {
    const { sim, lead } = await simWithLead();
    sim.clock.set(houston(14, '20:00'));
    const res = await sim.app.services().messenger.textContact(demo, { lead }, 'Hello', 'lead_followup');
    expect(res).toEqual({ ok: false, reason: 'quiet_hours' });
    expect(leadTexts(sim)).toHaveLength(1);
  });
});

describe('lead follow-up: texting-registration safety gate', () => {
  it('until the registration is approved, nothing is texted; the lead is emailed and the owner gets email alerts', async () => {
    const { sim } = await simWithLead({ clients: [demo], smsLive: true });
    expect(sim.sms.outbox).toHaveLength(0); // not the lead, not the owner
    expect(sim.emailsTo(MIKE_EMAIL)).toHaveLength(1);
    expect(sim.ownerEmails().at(-1)!.text).toContain('NOT texted: texting is not switched on for this business yet. Please call them. We emailed them.');

    await sim.advanceDays(10);
    expect(sim.sms.outbox).toHaveLength(0);
    // Follow-ups went by email instead.
    expect(sim.emailsTo(MIKE_EMAIL)).toHaveLength(4);
  });

  it('with no email address for the lead, each follow-up becomes an email alert to the owner', async () => {
    const { sim } = await simWithLead({ clients: [demo], smsLive: true }, houston(14, '10:00'), { name: 'Mike Johnson', phone: MIKE, message: 'AC' });
    await sim.advanceDays(10);
    expect(sim.sms.outbox).toHaveLength(0);
    const alerts = sim.ownerEmails().filter((e) => e.subject.startsWith('Follow up with Mike Johnson'));
    expect(alerts).toHaveLength(3);
    expect(alerts[0]!.text).toContain('texting is not switched on for this business yet');
    expect(alerts[0]!.text).toContain('Please call them.');
  });

  it("once approved, texts go through the client's own Messaging Service", async () => {
    const { sim } = await simWithLead({ clients: [registered], smsLive: true });
    expect(leadTexts(sim)).toHaveLength(1);
    expect(leadTexts(sim)[0]!.messagingServiceSid).toBe(MG);
  });
});

describe('lead follow-up: texts only go to people who contacted the business first', () => {
  it('the Messenger refuses a number that is not the lead on record', async () => {
    const { sim, lead } = await simWithLead();
    const m = sim.app.services().messenger;
    // A forged lead that is not in the database is refused.
    expect(await m.textContact(demo, { lead: { ...lead, id: '00000000-0000-4000-8000-000000000000' } }, 'Hi', 'lead_followup')).toEqual({ ok: false, reason: 'not_a_contact' });
    // A swapped phone number is ignored: the text can only go to the number the lead gave us.
    await m.textContact(demo, { lead: { ...lead, phone: '+17135559999' } }, 'Hi', 'lead_followup');
    expect(leadTexts(sim)).toHaveLength(2);
    // Another business can't text this lead either.
    const other: ClientConfig = { ...demo, id: 'other-air' };
    expect(await m.textContact(other, { lead }, 'Hi', 'lead_followup')).toEqual({ ok: false, reason: 'not_a_contact' });
    expect(sim.textsTo('+17135559999')).toHaveLength(0);
  });
});

describe('lead follow-up: email forwarding', () => {
  const forwarded = [
    'Hey, new lead below.',
    '',
    '---------- Forwarded message ---------',
    'From: Website <no-reply@formtool.example>',
    'Subject: New contact form submission',
    '',
    'Name: Sarah Patel',
    'Phone: (281) 555-0177',
    'Email: sarah.patel@example.com',
    'Message: Our furnace is making a banging noise when it starts.',
  ].join('\n');

  it('a lead email the owner forwards becomes a lead: parsed, texted, emailed, owner alerted', async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    const inbox = await sim.leadInbox();
    expect(inbox).toMatch(/^demo-heating-air\.[0-9a-f]{12}@leads\.nmaj\.example\.test$/);
    expect(await sim.inboundEmail(inbox, { from: `Dana Owner <${demo.owner.email}>`, subject: 'Fwd: New contact form submission', text: forwarded })).toBe(true);

    const [lead] = await sim.leads();
    expect(lead).toMatchObject({ source: 'email', name: 'Sarah Patel', phone: '+12815550177', email: 'sarah.patel@example.com', status: 'contacted' });
    expect(lead!.message).toContain('furnace is making a banging noise');
    expect(sim.textsTo('+12815550177')[0]!.body).toBe(`Hi Sarah, this is ${BUSINESS}, thanks for reaching out about your heating. When's a good time to call? Reply STOP to opt out.`);
    expect(sim.emailsTo('sarah.patel@example.com')).toHaveLength(1);
    expect(sim.ownerTexts().at(-1)!.body).toContain('from your email');
  });

  it("the owner's own address and number are never mistaken for the lead's", async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    await sim.inboundEmail(await sim.leadInbox(), { from: `Dana <${demo.owner.email}>`, subject: 'Fwd: lead', text: 'Can you call John about his AC? No number sorry.' });
    const [lead] = await sim.leads();
    expect(lead!.email).toBeNull();
    expect(lead!.phone).toBeNull();
    expect(sim.sms.outbox.every((m) => m.to === demo.owner.cellPhone)).toBe(true);
    expect(sim.emailsTo(demo.owner.email).every((e) => !e.subject.startsWith('Thanks for contacting'))).toBe(true);
  });

  it('mail to a wrong or guessed address is refused', async () => {
    const sim = new Simulator({ now: houston(14, '10:00') });
    const mail = { from: 'x@example.com', subject: 's', text: forwarded };
    expect(await sim.inboundEmail('demo-heating-air.000000000000@leads.nmaj.example.test', mail)).toBe(false);
    expect(await sim.inboundEmail('demo-heating-air@leads.nmaj.example.test', mail)).toBe(false);
    expect(await sim.inboundEmail((await sim.leadInbox()).replace('@leads.nmaj.example.test', '@other.example.test'), mail)).toBe(false);
    expect(await sim.leads()).toHaveLength(0);
  });

  it('with no lead email domain set up, forwarding is simply off', async () => {
    const sim = new Simulator({ now: houston(14, '10:00'), env: { LEADS_EMAIL_DOMAIN: '' } });
    expect(await sim.inboundEmail('demo-heating-air.000000000000@leads.nmaj.example.test', { from: 'x@example.com', subject: 's', text: forwarded })).toBe(false);
    await sim.lead(FORM);
    await sim.settle();
    // Replies then go to the owner's own inbox.
    expect(sim.emailsTo(MIKE_EMAIL)[0]!.replyTo).toBe(demo.owner.email);
  });
});

describe('lead follow-up: dashboard', () => {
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
  const post = (sim: Simulator, path: string, cookie: string) =>
    sim.request(new Request(`${BASE}${path}`, { method: 'POST', headers: { Cookie: cookie, Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded' }, body: '' }));

  it('lists leads with their status and shows the whole conversation', async () => {
    const { sim, lead } = await simWithLead();
    await sim.lead({ name: 'Tom Reyes', phone: '+17135550188', message: 'Water heater quote' });
    await sim.settle();
    await sim.text(MIKE, 'Tomorrow after 3 works');
    const cookie = await login(sim);

    const list = await (await get(sim, '/dashboard/leads', cookie)).text();
    expect(list).toContain('Mike Johnson');
    expect(list).toContain('Tom Reyes');
    expect(list).toContain('b-replied');
    expect(list).toContain('b-contacted');
    for (const label of ['New', 'Contacted', 'Replied', 'Booked', 'Stopped']) expect(list).toContain(`>${label}`);
    // The setup details the owner needs are on the page.
    expect(list).toMatch(/\/leads\/demo-heating-air\/[0-9a-f]{24}/);
    expect(list).toContain(await sim.leadInbox());

    const filtered = await (await get(sim, '/dashboard/leads?status=replied', cookie)).text();
    expect(filtered).toContain('Mike Johnson');
    expect(filtered).not.toContain('Tom Reyes');

    const detail = await (await get(sim, `/dashboard/leads/${lead.id}`, cookie)).text();
    expect(detail).toContain('My AC is blowing warm air'); // what they wrote
    expect(detail).toContain('thanks for reaching out about your AC'); // our text
    expect(detail).toContain('Thanks for contacting'); // our email
    expect(detail).toContain('Tomorrow after 3 works'); // their reply
  });

  it('the Booked and Done buttons stop the follow-ups', async () => {
    const { sim, lead } = await simWithLead();
    const cookie = await login(sim);
    expect((await post(sim, `/dashboard/leads/${lead.id}/booked`, cookie)).status).toBe(303);
    expect((await sim.leads())[0]).toMatchObject({ status: 'booked', nextActionAt: null });

    await sim.lead({ name: 'Tom Reyes', phone: '+17135550188', message: 'Water heater quote' });
    await sim.settle();
    const tom = (await sim.leads()).find((l) => l.name === 'Tom Reyes')!;
    await post(sim, `/dashboard/leads/${tom.id}/done`, cookie);
    await sim.advanceDays(30);
    expect(leadTexts(sim)).toHaveLength(1);
    expect(sim.textsTo('+17135550188')).toHaveLength(1);
  });

  it("needs a login, and an owner can't open another business's lead", async () => {
    const other: ClientConfig = {
      ...demo,
      id: 'other-air',
      businessName: 'Other Air (example business)',
      phone: { ...demo.phone, twilioNumber: '+17135550160' },
      owner: { ...demo.owner, cellPhone: '+17135550169', email: 'olu@example.com' },
    };
    const sim = new Simulator({ now: houston(14, '10:00'), clients: [demo, other], env: { DASHBOARD_PASSWORD_OTHER_AIR: 'other-owner-pass' } });
    await sim.lead(FORM, demo.id);
    await sim.settle();
    const [lead] = await sim.leads(demo.id);
    expect((await sim.request(new Request(`${BASE}/dashboard/leads`))).status).toBe(303);
    const cookie = await login(sim, 'other-owner-pass');
    expect(await (await get(sim, '/dashboard/leads', cookie)).text()).not.toContain('Mike Johnson');
    expect((await get(sim, `/dashboard/leads/${lead!.id}`, cookie)).status).toBe(404);
    expect((await post(sim, `/dashboard/leads/${lead!.id}/done`, cookie)).status).toBe(404);
    expect((await sim.leads(demo.id))[0]!.status).toBe('contacted');
  });
});

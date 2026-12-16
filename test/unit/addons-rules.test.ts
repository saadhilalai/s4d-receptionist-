/** Small building blocks of the two add-ons: texting hours, client settings, wording, links. */
import { describe, expect, it } from 'vitest';
import demo from '../../src/clients/demo-heating-air';
import { defineClient, validateClient } from '../../src/config/define-client';
import type { ClientInput } from '../../src/config/types';
import { leadFirstEmail, leadFirstText, leadFollowUpEmail, leadFollowUpText, leadTopic, ownerLeadSms } from '../../src/core/lead-messages';
import { smsSegments } from '../../src/core/messages';
import { firstName, reviewNotSentEmail, reviewReminderText, reviewRequestText } from '../../src/core/review-messages';
import { isValidLinkCode, jobDoneFormUrl, leadInboxAddress, leadReplyAddress, leadWebhookUrl, linkCode, randomToken } from '../../src/lib/links';
import { nextTextTime, withinTextHours } from '../../src/lib/time';
import { isRobotAgent, leadFromFields } from '../../src/routes/addons';
import { liveReadinessProblems, loadSettings } from '../../src/settings';

const TZ = 'America/Chicago';
const HOURS = { start: '08:00', end: '20:00' };
const local = (date: string, hhmm: string, offset = '-05:00') => new Date(`${date}T${hhmm}:00${offset}`);

function input(over: Partial<ClientInput> = {}): ClientInput {
  return {
    id: 'acme-roofing',
    businessName: 'Acme Roofing',
    trades: ['roofing'],
    phone: { twilioNumber: '+17135550130', businessNumber: '+17135550131' },
    owner: { name: 'Lee', cellPhone: '+17135550132', email: 'lee@example.com' },
    hours: { mon: ['08:00', '17:00'], tue: ['08:00', '17:00'], wed: null, thu: null, fri: null, sat: null, sun: null },
    serviceArea: { description: 'Houston.', cities: ['Houston'] },
    services: { offered: ['roof repair'] },
    ...over,
  };
}

describe('texting hours (quiet hours)', () => {
  it.each([
    ['07:59', false],
    ['08:00', true],
    ['12:00', true],
    ['19:59', true],
    ['20:00', false],
    ['23:59', false],
    ['00:00', false],
  ])('%s local time: allowed = %s', (hhmm, ok) => {
    expect(withinTextHours(local('2026-07-14', hhmm), TZ, HOURS)).toBe(ok);
  });

  it('uses the business time zone, not the server clock', () => {
    const noonUtc = new Date('2026-07-14T12:00:00Z'); // 7 AM in Houston, 8 AM in New York
    expect(withinTextHours(noonUtc, 'America/Chicago', HOURS)).toBe(false);
    expect(withinTextHours(noonUtc, 'America/New_York', HOURS)).toBe(true);
  });

  it('the next allowed time is now during the day, otherwise 8 AM', () => {
    expect(nextTextTime(local('2026-07-14', '13:30'), TZ, HOURS)).toEqual(local('2026-07-14', '13:30'));
    expect(nextTextTime(local('2026-07-14', '06:15'), TZ, HOURS)).toEqual(local('2026-07-14', '08:00'));
    expect(nextTextTime(local('2026-07-14', '20:00'), TZ, HOURS)).toEqual(local('2026-07-15', '08:00'));
    expect(nextTextTime(local('2026-07-14', '23:45'), TZ, HOURS)).toEqual(local('2026-07-15', '08:00'));
  });

  it('still lands on 8 AM when the clocks change', () => {
    // Spring forward: Sunday 8 March 2026. Saturday 9 PM (CST) -> Sunday 8 AM (CDT).
    expect(nextTextTime(local('2026-03-07', '21:00', '-06:00'), TZ, HOURS)).toEqual(local('2026-03-08', '08:00', '-05:00'));
    // Fall back: Sunday 1 November 2026. Saturday 9 PM (CDT) -> Sunday 8 AM (CST).
    expect(nextTextTime(local('2026-10-31', '21:00', '-05:00'), TZ, HOURS)).toEqual(local('2026-11-01', '08:00', '-06:00'));
  });
});

describe('client file: add-on settings', () => {
  it('both add-ons are off unless switched on, with the standard defaults', () => {
    const c = defineClient(input());
    expect(c.reviews).toEqual({ enabled: false, googleReviewUrl: '', reminderAfterDays: 3 });
    expect(c.leadFollowUp).toEqual({ enabled: false, followUpDays: [1, 3, 7], thankYouUrl: undefined });
    expect(c.customerTextHours).toEqual({ start: '08:00', end: '20:00' });
    expect(validateClient(c)).toEqual([]);
  });

  it('the demo business has both switched on and passes every check', () => {
    expect(demo.reviews.enabled).toBe(true);
    expect(demo.leadFollowUp.enabled).toBe(true);
    expect(validateClient(demo)).toEqual([]);
  });

  const problems = (over: Partial<ClientInput>) => validateClient(defineClient(input(over))).join('\n');

  it('Review Requests needs a proper Google review link', () => {
    expect(problems({ reviews: { enabled: true } })).toContain('reviews.googleReviewUrl (the Google review link) is missing');
    expect(problems({ reviews: { enabled: true, googleReviewUrl: 'g.page/r/abc/review' } })).toContain('must be a full link starting with https://');
    expect(problems({ reviews: { enabled: true, googleReviewUrl: 'http://g.page/r/abc/review' } })).toContain('https://');
    expect(problems({ reviews: { enabled: true, googleReviewUrl: 'https://g.page/r/abc/review' } })).toBe('');
  });

  it('the reminder wait must be 1 to 14 whole days', () => {
    for (const bad of [0, -1, 15, 2.5]) {
      expect(problems({ reviews: { enabled: true, googleReviewUrl: 'https://g.page/r/abc/review', reminderAfterDays: bad } })).toContain('reviews.reminderAfterDays');
    }
  });

  it('the follow-up schedule must be sensible', () => {
    expect(problems({ leadFollowUp: { enabled: true, followUpDays: [3, 1] } })).toContain('must go up');
    expect(problems({ leadFollowUp: { enabled: true, followUpDays: [1, 1] } })).toContain('must go up');
    expect(problems({ leadFollowUp: { enabled: true, followUpDays: [0, 2] } })).toContain('whole numbers from 1 to 60');
    expect(problems({ leadFollowUp: { enabled: true, followUpDays: [1, 2, 3, 4, 5, 6] } })).toContain('at most 5 follow-ups');
    expect(problems({ leadFollowUp: { enabled: true, followUpDays: [] } })).toBe('');
    expect(problems({ leadFollowUp: { enabled: true, thankYouUrl: 'thanks.html' } })).toContain('leadFollowUp.thankYouUrl');
  });

  it('texting hours can be made shorter but never stretch into the night', () => {
    expect(problems({ customerTextHours: { start: '09:00', end: '18:00' } })).toBe('');
    expect(problems({ customerTextHours: { start: '07:00', end: '20:00' } })).toContain('between 08:00 and 21:00');
    expect(problems({ customerTextHours: { start: '08:00', end: '22:00' } })).toContain('between 08:00 and 21:00');
    expect(problems({ customerTextHours: { start: '18:00', end: '09:00' } })).toContain('start must be before end');
  });
});

describe('settings for the add-ons', () => {
  it('test mode has a built-in placeholder secret; live mode needs a real one once an add-on is in use', () => {
    expect(loadSettings({}).addonsSecret.length).toBeGreaterThan(10);
    const live = {
      TEST_MODE: 'false',
      PUBLIC_BASE_URL: 'https://nmaj.example.workers.dev',
      VOICE_PROVIDER: 'retell',
      TWILIO_ACCOUNT_SID: 'ACxxxxxxxx',
      TWILIO_AUTH_TOKEN: 'placeholder-token',
      VOICE_WEBHOOK_TOKEN: 'a-long-random-placeholder-token',
      RETELL_API_KEY: 'placeholder',
      RETELL_AGENT_ID: 'placeholder',
      RESEND_API_KEY: 'placeholder',
      DASHBOARD_PASSWORD: 'a-long-dashboard-password',
      DASHBOARD_SESSION_SECRET: 'x'.repeat(40),
    };
    expect(liveReadinessProblems(loadSettings(live), { addonsInUse: false })).toEqual([]);
    expect(liveReadinessProblems(loadSettings(live), { addonsInUse: true }).join()).toContain('ADDONS_SECRET must be at least 32 characters');
    expect(liveReadinessProblems(loadSettings({ ...live, ADDONS_SECRET: 'y'.repeat(40) }), { addonsInUse: true })).toEqual([]);
  });

  it('lead email forwarding is off until a domain is set', () => {
    expect(loadSettings({}).leadsEmailDomain).toBe('');
    expect(loadSettings({ LEADS_EMAIL_DOMAIN: ' Leads.Example.com ' }).leadsEmailDomain).toBe('leads.example.com');
  });
});

describe('review request wording', () => {
  const link = 'https://nmaj.example.test/r/abcd2345';
  it('is short and friendly, names the business, carries the link and the opt-out line', () => {
    const t = reviewRequestText(demo, 'Maria Gonzalez', link);
    expect(t).toBe(
      `Hi Maria, thanks for choosing ${demo.businessName}! Would you leave us a quick Google review? It takes about a minute: ${link} Reply STOP to opt out.`,
    );
    const r = reviewReminderText(demo, 'Maria Gonzalez', link);
    expect(r).toContain('a quick reminder');
    expect(r).toContain(link);
    expect(r.endsWith('Reply STOP to opt out.')).toBe(true);
    expect(r).not.toBe(t);
    for (const text of [t, r]) {
      expect(smsSegments(text)).toBeLessThanOrEqual(2);
      expect(text).toMatch(/^[\x20-\x7e]+$/); // plain characters only: no emoji (keeps texts cheap)
    }
  });

  it('falls back to "Hi there" when there is no usable name', () => {
    expect(firstName(null)).toBe('there');
    expect(firstName('  ')).toBe('there');
    expect(firstName('555-1234')).toBe('there');
    expect(firstName("o'neil smith")).toBe("o'neil");
    expect(reviewRequestText(demo, null, link)).toMatch(/^Hi there, /);
  });

  it('the "not texted" email gives the owner the wording, except for someone who opted out', () => {
    const who = { customerName: 'Maria Gonzalez', customerPhone: '+18325550111' };
    const gate = reviewNotSentEmail(demo, who, link, 'not_registered');
    expect(gate.text).toContain('texting is not switched on for this business yet');
    expect(gate.text).toContain(link);
    const out = reviewNotSentEmail(demo, who, link, 'opted_out');
    expect(out.text).toContain('Please do not text them about this.');
    expect(out.text).not.toContain(link);
  });
});

describe('lead follow-up wording', () => {
  const mike = { name: 'Mike Johnson', message: 'My AC stopped cooling last night' };

  it('the first text is the one in the brief', () => {
    const plain: typeof demo = { ...demo, businessName: 'Demo Heating & Air' };
    expect(leadFirstText(plain, mike)).toBe(
      "Hi Mike, this is Demo Heating & Air, thanks for reaching out about your AC. When's a good time to call? Reply STOP to opt out.",
    );
  });

  it('only mentions a topic it is sure about', () => {
    expect(leadTopic('my a/c is out')).toBe('your AC');
    expect(leadTopic('Air conditioner leaking')).toBe('your AC');
    expect(leadTopic('furnace wont light')).toBe('your heating');
    expect(leadTopic('need an estimate')).toBe('your quote');
    expect(leadTopic('hello?')).toBe('your request');
    expect(leadTopic(null)).toBe('your request');
    expect(leadFirstText(demo, { name: 'Mike', message: null })).toContain('thanks for reaching out. When');
    expect(leadFirstText(demo, { name: null, message: 'hi' })).toMatch(/^Hi there, /);
  });

  it('every follow-up is different, short, names the business and has the opt-out line, for any schedule length', () => {
    for (let total = 1; total <= 5; total++) {
      const texts = [leadFirstText(demo, mike), ...Array.from({ length: total }, (_, i) => leadFollowUpText(demo, mike, i, total))];
      expect(new Set(texts).size).toBe(texts.length);
      for (const t of texts) {
        expect(t).toContain(demo.businessName);
        expect(t.endsWith('Reply STOP to opt out.')).toBe(true);
        expect(smsSegments(t)).toBeLessThanOrEqual(2);
        expect(t).toMatch(/^[\x20-\x7e]+$/);
      }
      expect(texts.at(-1)).toContain('last note');
      expect(texts.slice(0, -1).join(' ')).not.toContain('last note');
    }
  });

  it('emails to a lead always carry a way to stop them, and say "email" not "text"', () => {
    const stop = 'https://nmaj.example.test/l/stop/abc';
    const first = leadFirstEmail(demo, mike, stop);
    expect(first.text).toContain(stop);
    expect(first.html).toContain(stop);
    for (let i = 0; i < 3; i++) {
      const e = leadFollowUpEmail(demo, mike, i, 3, stop);
      expect(e.text).toContain(stop);
      expect(e.text).not.toMatch(/reply to this text|reply here/i);
      expect(e.subject).toContain(demo.businessName);
    }
    expect(new Set([0, 1, 2].map((i) => leadFollowUpEmail(demo, mike, i, 3, stop).subject)).size).toBe(3);
  });

  it("escapes anything the lead typed before it goes into an email's HTML", () => {
    const e = leadFirstEmail(demo, { name: '<script>alert(1)</script>', message: 'x' }, 'https://x.example/stop');
    expect(e.html).not.toContain('<script>');
  });

  it("the owner's alert has the lead's details and the commands", () => {
    const lead = {
      id: 'id-1', ref: 'LAB12', clientId: demo.id, source: 'webhook', name: 'Mike Johnson', phone: '+18325550141', email: 'mike@example.com',
      message: 'AC out', status: 'contacted', stopReason: null, touches: 1, nextActionAt: null, holdNote: null, firstContactAt: null,
      lastContactAt: null, repliedAt: null, createdAt: '2026-07-14T15:00:00.000Z', updatedAt: '2026-07-14T15:00:00.000Z',
    } as Parameters<typeof ownerLeadSms>[1];
    const t = ownerLeadSms(demo, lead, 'https://nmaj.example.test', 'We texted them.');
    expect(t).toContain('New lead [LAB12]');
    expect(t).toContain('Mike Johnson, (832) 555-0141, mike@example.com');
    expect(t).toContain('"AC out"');
    expect(t).toContain('Text BOOKED LAB12 when booked, or DONE LAB12 to stop follow-ups.');
  });
});

describe('website form fields', () => {
  it('understands the field names common form tools send', () => {
    expect(leadFromFields({ name: 'Mike', phone: '832-555-0141', email: 'm@example.com', message: 'AC' })).toEqual({ name: 'Mike', phone: '832-555-0141', email: 'm@example.com', message: 'AC' });
    expect(leadFromFields({ 'First Name': 'Mike', 'Last Name': 'Johnson', 'Phone Number': '8325550141', Comments: 'hi' })).toMatchObject({ name: 'Mike Johnson', phone: '8325550141', message: 'hi' });
    expect(leadFromFields({ 'your-name': 'Mike', 'your-email': 'm@example.com', 'your-message': 'hi' })).toMatchObject({ name: 'Mike', email: 'm@example.com', message: 'hi' });
    expect(leadFromFields({ 'fields[name][value]': 'Mike', 'fields[email][value]': 'm@example.com' })).toMatchObject({ name: 'Mike', email: 'm@example.com' });
    expect(leadFromFields({ data: { name: 'Mike', tel: '8325550141' } })).toMatchObject({ name: 'Mike', phone: '8325550141' });
    expect(leadFromFields({ name: 'Mike', service: 'AC repair', message: 'Blowing warm' })).toMatchObject({ message: 'AC repair: Blowing warm' });
  });

  it('drops spam caught by a hidden field, and ignores fields it does not know', () => {
    expect(leadFromFields({ name: 'Bot', _gotcha: 'x' })).toBeNull();
    expect(leadFromFields({ name: 'Mike', _honeypot: '' })).toMatchObject({ name: 'Mike' });
    expect(leadFromFields({ utm_source: 'google', page: '/contact' })).toEqual({ name: null, phone: null, email: null, message: null });
  });

  it('recognises link-preview robots', () => {
    expect(isRobotAgent('facebookexternalhit/1.1')).toBe(true);
    expect(isRobotAgent('Mozilla/5.0 (compatible; bingbot/2.0)')).toBe(true);
    expect(isRobotAgent(null)).toBe(true);
    expect(isRobotAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1')).toBe(false);
    expect(isRobotAgent('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36')).toBe(false);
  });
});

describe('private links', () => {
  const secret = 'unit-test-secret-unit-test-secret-1234';
  it('are different per client and per purpose, and cannot be guessed without the secret', async () => {
    const a = await linkCode(secret, 'lead-webhook', 'client-a');
    expect(a).toMatch(/^[0-9a-f]{24}$/);
    expect(await linkCode(secret, 'lead-webhook', 'client-a')).toBe(a);
    expect(await linkCode(secret, 'lead-webhook', 'client-b')).not.toBe(a);
    expect(await linkCode(secret, 'job-done-form', 'client-a')).not.toBe(a);
    expect(await linkCode('another-secret', 'lead-webhook', 'client-a')).not.toBe(a);
    expect(await isValidLinkCode(secret, 'lead-webhook', 'client-a', a)).toBe(true);
    expect(await isValidLinkCode(secret, 'lead-webhook', 'client-b', a)).toBe(false);
    expect(await isValidLinkCode(secret, 'lead-webhook', 'client-a', '')).toBe(false);
    expect(await isValidLinkCode('', 'lead-webhook', 'client-a', a)).toBe(false);
  });

  it('build the addresses the owner is given', async () => {
    expect(await leadWebhookUrl('https://x.example', secret, 'acme')).toMatch(/^https:\/\/x\.example\/leads\/acme\/[0-9a-f]{24}$/);
    expect(await jobDoneFormUrl('https://x.example', secret, 'acme')).toMatch(/^https:\/\/x\.example\/done\/acme\/[0-9a-f]{24}$/);
    expect(await leadInboxAddress('leads.example.com', secret, 'acme')).toMatch(/^acme\.[0-9a-f]{12}@leads\.example\.com$/);
    expect(await leadReplyAddress('leads.example.com', secret, 'acme', 'LAB12')).toMatch(/^reply\.acme\.lab12\.[0-9a-f]{12}@leads\.example\.com$/);
    expect(await leadInboxAddress('', secret, 'acme')).toBeNull();
  });

  it('review link codes are random and unambiguous', () => {
    const tokens = new Set(Array.from({ length: 500 }, () => randomToken()));
    expect(tokens.size).toBe(500);
    for (const t of tokens) expect(t).toMatch(/^[a-km-np-zA-HJ-NP-Z2-9]{8}$/);
  });
});

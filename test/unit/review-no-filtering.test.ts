/**
 * GOOGLE'S RULE: every customer gets the same review request. No asking how they felt first,
 * no sending only happy customers to Google, no steering unhappy ones somewhere else.
 *
 * These tests fail the build if anyone ever adds a way to treat customers differently:
 *   1. The wording can only depend on the business, the customer's name and the link.
 *   2. Happy, unhappy, angry and emergency customers get word-for-word the same texts, at the
 *      same times, and their links all go to the same Google page.
 *   3. The review code doesn't even look at calls, transcripts, replies or anything about mood,
 *      and the database has nowhere to store such a thing.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Simulator } from '../../sim/simulator';
import demo from '../../src/clients/demo-heating-air';
import { defineClient } from '../../src/config/define-client';
import { reviewReminderText, reviewRequestText } from '../../src/core/review-messages';

const houston = (day: number, hhmm: string) => new Date(`2026-07-${String(day).padStart(2, '0')}T${hhmm}:00-05:00`);
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
/** Code only: comments and plain-English notes are allowed to talk about the rule. */
const codeOnly = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

/** Anything that would be needed to treat customers differently by how they feel. */
const MOOD_WORDS =
  /sentiment|satisf|happy|unhappy|angry|upset|rating|stars?\b|score|nps|feedback|complain|negative|positive|thumbs|how did we do|how was|experience|internal|survey|filter|gate|gating|urgen|emergenc|transcript|summary|reviewFlags/i;

describe('review requests: no filtering by how the customer feels', () => {
  it('the wording functions take only the business, the name and the link', () => {
    expect(reviewRequestText.length).toBe(3);
    expect(reviewReminderText.length).toBe(3);
    const link = 'https://nmaj.example.test/r/abcd2345';
    for (const fn of [reviewRequestText, reviewReminderText]) {
      const a = fn(demo, 'Maria Gonzalez', link);
      const b = fn(demo, 'Robert Kim', link);
      expect(a.replace('Maria', 'X')).toBe(b.replace('Robert', 'X')); // identical apart from the first name
      expect(a).toContain(link);
      expect(a).not.toMatch(/how (did|was)|rate|stars|feedback|happy|satisf|if you (were|are)|let us know (if|how)/i);
    }
  });

  it('customers with very different experiences get the same texts and the same destination', async () => {
    const sim = new Simulator({ now: houston(14, '09:00') });
    const customers = [
      { phone: '+18325550111', lines: ['Thank you so much, your tech was wonderful last time! I need a tune-up.', 'Angela Brooks', 'Yes', '12 Sample St, Houston 77008', 'Friday'] },
      { phone: '+12815550122', lines: ['This is the third time I am calling. I am furious. Your repair failed again and I want a refund.', 'Robert Kim', 'Yes', '40 Example Ave, Houston 77009', 'Today'] },
      { phone: '+17135550133', lines: ['I smell gas near my furnace and I am scared.', 'Linda Nguyen', 'Yes', '7 Test Rd, Houston 77007', 'Now'] },
    ];
    const refs: string[] = [];
    for (const c of customers) refs.push((await sim.call({ from: c.phone, callerLines: c.lines })).call.ref);
    // Proof the three calls really were different: one was treated as an emergency.
    const urgencies = (await Promise.all(refs.map((r) => sim.store.getCallByRef(demo.id, r)))).map((c) => c!.urgency);
    expect(new Set(urgencies).size).toBeGreaterThan(1);

    sim.clock.set(houston(14, '15:00'));
    for (const ref of refs) await sim.text(demo.owner.cellPhone, `DONE ${ref}`);
    // One writes back delighted, one writes back furious, one says nothing.
    await sim.text(customers[0]!.phone, 'Best service ever, five stars!');
    await sim.text(customers[1]!.phone, 'Terrible. Worst company I have dealt with. I am very unhappy.');
    await sim.advanceDays(5);

    const normalised = customers.map((c) =>
      sim
        .textsTo(c.phone)
        .filter((m) => m.body.includes('/r/'))
        .map((m) => ({ at: m.at, body: m.body.replace(/\/r\/[A-Za-z0-9]+/, '/r/TOKEN').replace(/^Hi \p{L}+,/u, 'Hi NAME,') })),
    );
    expect(normalised[0]).toHaveLength(2); // the request and the one reminder
    expect(normalised[1]).toEqual(normalised[0]);
    expect(normalised[2]).toEqual(normalised[0]);

    // Every link goes to the one Google review page from the client file.
    for (const c of customers) {
      for (const m of sim.textsTo(c.phone).filter((t) => t.body.includes('/r/'))) {
        const res = await sim.tapLink(Simulator.reviewLinkIn(m.body));
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe(demo.reviews.googleReviewUrl);
      }
    }
    // And the records are the same shape for all three.
    const rows = await sim.reviews();
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => `${r.status}|${r.notSentReason}|${!!r.reminderSentAt}`)).size).toBe(1);
  });

  it('the review code never looks at calls, transcripts, replies or mood', () => {
    for (const file of ['src/core/review-messages.ts', 'src/services/reviews.ts']) {
      // (Import lines are skipped: the Email type lives in a file called "summary".)
      const code = codeOnly(read(file)).replace(/^import .*$/gm, '');
      expect(code, file).not.toMatch(MOOD_WORDS);
      // It cannot read a call or a conversation at all.
      expect(code, file).not.toMatch(/getCall|listCalls|listMessages|CallRecord|MessageRecord|\.need\b|\.body\b/);
    }
    // The only wording: one request and one reminder.
    const exported = [...read('src/core/review-messages.ts').matchAll(/export function (review\w*Text)\(/g)].map((m) => m[1]);
    expect(exported).toEqual(['reviewRequestText', 'reviewReminderText']);
  });

  it('there is exactly one destination: the Google link in the client file', () => {
    const service = codeOnly(read('src/services/reviews.ts'));
    const tap = service.slice(service.indexOf('async tap('), service.indexOf('async stopFor('));
    expect(tap.match(/return destination;/g)).toHaveLength(1);
    expect(tap).toContain('reviews.googleReviewUrl');
    expect([...service.matchAll(/https?:\/\//g)]).toHaveLength(0); // no other web address is built in

    const route = codeOnly(read('src/routes/addons.ts'));
    const block = route.slice(route.indexOf('const tap ='), route.indexOf('const hook ='));
    expect(block.match(/Location:/g)).toHaveLength(1);
    expect(block).toContain('Location: destination');

    // The client file has one review link and nothing like a "private feedback" page.
    expect(Object.keys(defineClient({ ...demo }).reviews).sort()).toEqual(['enabled', 'googleReviewUrl', 'reminderAfterDays']);
  });

  it('the database has nowhere to keep a rating or a mood', () => {
    const sql = read('migrations/0002_reviews_and_leads.sql');
    const table = /CREATE TABLE IF NOT EXISTS review_requests \(([\s\S]*?)\n\);/.exec(sql)![1]!;
    const columns = table
      .split('\n')
      .map((l) => l.trim().split(/\s+/)[0]!)
      .filter((c) => /^[a-z_]+$/.test(c));
    expect(columns.sort()).toEqual(
      [
        'id', 'client_id', 'token', 'customer_name', 'customer_phone', 'source', 'call_id', 'lead_id', 'status', 'not_sent_reason',
        'next_action_at', 'sent_at', 'reminder_attempted_at', 'reminder_sent_at', 'first_tapped_at', 'last_tapped_at', 'tap_count',
        'created_at', 'updated_at',
      ].sort(),
    );
  });

  it('the dashboard and forms never ask how the job went', () => {
    for (const file of ['src/routes/dashboard/addon-views.ts', 'src/routes/addons.ts']) {
      const code = codeOnly(read(file));
      expect(code, file).not.toMatch(/sentiment|rating|stars?\b|how did (it|we)|was the customer|thumbs|satisf/i);
    }
  });
});

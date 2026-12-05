import { describe, expect, it } from 'vitest';
import { ALL_CLIENTS } from '../../src/clients';
import demo from '../../src/clients/demo-heating-air';
import { defineClient, validateClient } from '../../src/config/define-client';
import { ClientRegistry } from '../../src/config/registry';
import type { ClientInput } from '../../src/config/types';
import {
  BASE_RULES,
  callContext,
  clientInstructions,
  firstMessage,
  fullPrompt,
  isOpenAt,
  nextOpening,
  renderTemplate,
} from '../../src/core/prompt';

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

describe('client configs', () => {
  it('every bundled client is valid', () => {
    for (const c of ALL_CLIENTS) expect(validateClient(c), c.id).toEqual([]);
  });

  it('the demo client is clearly fictional', () => {
    expect(demo.businessName).toBe('Demo Heating & Air (example business)');
    expect(demo.owner.email.endsWith('@example.com')).toBe(true);
    for (const n of [demo.phone.twilioNumber, demo.phone.businessNumber, demo.owner.cellPhone]) {
      expect(n).toMatch(/^\+1\d{3}55501\d{2}$/); // 555-01XX is reserved for fiction
    }
  });

  it('fills in defaults', () => {
    const c = defineClient(input());
    expect(c.active).toBe(true);
    expect(c.timeZone).toBe('America/Chicago');
    expect(c.textBack.enabled).toBe(true);
    expect(c.ai.enabled).toBe(true);
    expect(c.phoneRules.join(' ')).toMatch(/don't quote prices/i);
    expect(c.spokenName).toBe('Acme Roofing');
  });

  it('normalizes phone numbers', () => {
    const c = defineClient(input({ phone: { twilioNumber: '(713) 555-0130', businessNumber: '713.555.0131' } }));
    expect(c.phone.twilioNumber).toBe('+17135550130');
    expect(c.phone.businessNumber).toBe('+17135550131');
  });

  it('reports plain-English problems', () => {
    const c = defineClient(
      input({
        id: 'Bad Id',
        owner: { name: '', cellPhone: '123', email: 'nope' },
        hours: { mon: ['17:00', '08:00'], tue: null, wed: null, thu: null, fri: null, sat: null, sun: null },
        booking: { googleCalendar: { enabled: true } },
      }),
    );
    const problems = validateClient(c).join('\n');
    expect(problems).toMatch(/id "Bad Id"/);
    expect(problems).toMatch(/owner.cellPhone/);
    expect(problems).toMatch(/owner.email/);
    expect(problems).toMatch(/hours.mon: opening time must be before closing/);
    expect(problems).toMatch(/googleCalendar/);
  });

  it("checks the client's own texting registration id", () => {
    const good = defineClient(input({ phone: { twilioNumber: '+17135550160', businessNumber: '+17135550161', messagingServiceSid: 'MG' + 'f'.repeat(32) } }));
    expect(validateClient(good)).toEqual([]);
    const bad = defineClient(input({ phone: { twilioNumber: '+17135550160', businessNumber: '+17135550161', messagingServiceSid: 'MG123' } }));
    expect(validateClient(bad).join()).toMatch(/messagingServiceSid/);
  });

  it('refuses "ring owner first" when the business number is the owner\'s own cell (call loop)', () => {
    const loop = defineClient(
      input({
        phone: { twilioNumber: '+17135550160', businessNumber: '+17135550132', ringOwnerFirst: { enabled: true } },
      }),
    );
    expect(validateClient(loop).join()).toMatch(/would loop/);
    // The same number with ring-owner-first off is fine (forward when busy / no answer).
    const ok = defineClient(input({ phone: { twilioNumber: '+17135550160', businessNumber: '+17135550132' } }));
    expect(validateClient(ok)).toEqual([]);
  });

  it('registry skips broken clients but keeps good ones', () => {
    const good = defineClient(input());
    const bad = defineClient(input({ id: 'bad-one', owner: { name: 'x', cellPhone: 'nope', email: 'x@example.com' } }));
    const reg = new ClientRegistry([good, bad]);
    expect(reg.all().map((c) => c.id)).toEqual(['acme-roofing']);
    expect(reg.problems[0]?.clientId).toBe('bad-one');
    expect(reg.byTwilioNumber('7135550130')?.id).toBe('acme-roofing');
  });

  it('registry rejects two clients on one Twilio number', () => {
    const a = defineClient(input());
    const b = defineClient(input({ id: 'acme-two' }));
    const reg = new ClientRegistry([a, b]);
    expect(reg.all()).toHaveLength(1);
    expect(reg.problems[0]?.problems.join()).toMatch(/already used/);
  });
});

describe('prompt', () => {
  // Tuesday Dec 1 2026, 3:00 PM Houston (21:00 UTC)
  const tuesdayAfternoon = new Date('2026-12-01T21:00:00Z');
  const sundayMorning = new Date('2026-12-06T15:00:00Z');

  it('greeting always includes a recording notice', () => {
    expect(firstMessage(demo)).toMatch(/may be recorded/);
    const c = defineClient(input({ greeting: 'Hi, thanks for calling Acme Roofing!' }));
    expect(firstMessage(c)).toBe('Hi, thanks for calling Acme Roofing! This call may be recorded.');
  });

  it('base rules forbid prices, promises and made-up facts, and put safety first', () => {
    expect(BASE_RULES).toMatch(/Never give prices/);
    expect(BASE_RULES).toMatch(/Never promise availability/);
    expect(BASE_RULES).toMatch(/Never say an appointment is booked/);
    expect(BASE_RULES).toMatch(/Never make anything up/);
    expect(BASE_RULES).toMatch(/SAFETY FIRST/);
    expect(BASE_RULES).toMatch(/flag_urgent/);
  });

  it('client info includes hours, area, services, house rules and FAQs', () => {
    const text = clientInstructions(demo);
    expect(text).toContain('Monday: 7:30 AM to 6 PM');
    expect(text).toContain('Sunday: closed');
    expect(text).toContain('Katy');
    expect(text).toContain('AC repair');
    expect(text).toContain('plumbing'); // listed as NOT offered
    expect(text).toMatch(/don't quote prices on the phone/i);
    expect(text).toContain('Estimates for a new AC or heating system are free');
    expect(text).toMatch(/switch to Spanish/);
  });

  it('knows when the office is open', () => {
    expect(isOpenAt(demo, tuesdayAfternoon)).toBe(true);
    expect(isOpenAt(demo, sundayMorning)).toBe(false);
    expect(callContext(demo, sundayMorning)).toMatch(/CLOSED/);
    expect(nextOpening(demo, sundayMorning)).toBe('tomorrow at 7:30 AM');
  });

  it('full prompt has no leftover variables', () => {
    const p = fullPrompt(demo, tuesdayAfternoon, '+18325550111');
    expect(p).not.toMatch(/\{\{/);
    expect(p).toContain('+18325550111');
    expect(p).toContain('call 911');
  });

  it('renderTemplate fills variables', () => {
    expect(renderTemplate('Hi {{ name }} {{missing}}!', { name: 'Sam' })).toBe('Hi Sam !');
  });
});

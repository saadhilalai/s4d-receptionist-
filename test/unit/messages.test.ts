import { describe, expect, it } from 'vitest';
import demo from '../../src/clients/demo-heating-air';
import {
  asksForACall,
  classifyKeyword,
  compliantSms,
  helpText,
  optOutConfirmText,
  safetyText,
  smsSegments,
  textBackMessage,
  toPlainText,
} from '../../src/core/messages';
import { defineClient } from '../../src/config/define-client';

describe('compliantSms', () => {
  it('adds the business name and STOP footer when missing', () => {
    expect(compliantSms('We got your message.', 'Acme Air')).toBe('Acme Air: We got your message. Reply STOP to opt out.');
  });

  it('does not double up', () => {
    const t = 'Acme Air here. Thanks! Reply STOP to opt out.';
    expect(compliantSms(t, 'Acme Air')).toBe(t);
  });

  it('removes emoji and curly quotes so texts stay cheap', () => {
    expect(toPlainText('We’re on it \u{1F44D} — thanks')).toBe("We're on it - thanks");
  });
});

describe('text-back message', () => {
  it('matches the agreed wording for the demo client', () => {
    expect(textBackMessage(demo)).toBe(
      "Hi, this is Demo Heating & Air (example business). Sorry we missed your call. How can we help? Reply here or we'll call you back shortly. Reply STOP to opt out.",
    );
  });

  it('always includes business name and STOP even with a custom message', () => {
    const c = defineClient({ ...baseInput(), textBack: { message: 'Sorry we missed you!' } });
    const t = textBackMessage(c);
    expect(t).toContain('Acme Plumbing');
    expect(t).toContain('Reply STOP to opt out.');
  });

  it('every caller-facing template is compliant', () => {
    for (const t of [textBackMessage(demo), safetyText(demo), helpText(demo)]) {
      expect(t).toContain(demo.businessName);
      expect(t).toMatch(/Reply STOP to opt out\.$/);
    }
    expect(optOutConfirmText(demo)).toContain(demo.businessName);
  });
});

describe('classifyKeyword', () => {
  it.each(['STOP', 'stop', 'Stop.', 'UNSUBSCRIBE', 'cancel', 'End', 'QUIT', 'stop all', 'opt out', 'REVOKE'])(
    '"%s" means stop',
    (w) => expect(classifyKeyword(w)).toBe('stop'),
  );

  it.each(['please stop texting me', "Don't text me again", 'remove me from your list'])('"%s" means stop', (w) =>
    expect(classifyKeyword(w)).toBe('stop'),
  );

  it.each([
    'please stop', 'Stop please', 'stop it', 'STOP STOP', 'STOP!!! wrong number', 'F off stop', 'no more', 'unsubscribe please',
    'Don’t text me', "don't text me", 'Dont contact me', 'do not contact me again', 'please dont send me any more messages',
    'stop calling and texting me', 'Quit texting me', 'stop with the messages',
    'Remove my number', 'Take my number off your list', 'Lose my number',
    'no me manden mensajes', 'ya no me manden mensajes', 'dejen de escribirme', 'Borren mi número',
  ])('"%s" is a plain request to stop', (w) => expect(classifyKeyword(w)).toBe('stop'));

  it.each([
    'Can you stop by tomorrow?', 'Please have him stop by the house', 'Stop by any time after 3', 'The leak wont stop', 'It will not stop leaking',
    'the toilet won’t stop running', 'how do I get it to stop', 'Remove my old water heater', 'take the old unit away', 'no more hot water',
    'no more cold air since last night', 'dont call the office call my cell', 'don’t send the same guy as last time', 'I quit using the old system',
    'no me funciona el aire', 'My address is 12 Stop Court',
  ])('"%s" is a customer, not a request to stop', (w) => expect(classifyKeyword(w)).toBeNull());

  it('notices when they want a call instead of texts', () => {
    expect(asksForACall("Don't text me, call me")).toBe(true);
    expect(asksForACall('no me manden mensajes, llámame')).toBe(true);
    expect(asksForACall("don't text or call me")).toBe(false);
    expect(asksForACall("don't call me again")).toBe(false);
    expect(asksForACall('please stop')).toBe(false);
  });

  it('normal replies are not keywords', () => {
    expect(classifyKeyword('Can you stop by tomorrow at 3?')).toBeNull();
    expect(classifyKeyword('My AC is out')).toBeNull();
  });

  it('START and HELP', () => {
    expect(classifyKeyword('START')).toBe('start');
    expect(classifyKeyword('unstop')).toBe('start');
    expect(classifyKeyword('HELP')).toBe('help');
  });
});

describe('smsSegments', () => {
  it('counts plain texts at 160 characters', () => {
    expect(smsSegments('a'.repeat(160))).toBe(1);
    expect(smsSegments('a'.repeat(161))).toBe(2);
  });

  it('counts unicode texts at 70 characters', () => {
    expect(smsSegments('\u{1F600}'.repeat(10))).toBe(1);
    expect(smsSegments('中'.repeat(71))).toBe(2);
  });

  it('the text-back fits in one or two segments', () => {
    expect(smsSegments(textBackMessage(demo))).toBeLessThanOrEqual(2);
  });
});

function baseInput() {
  return {
    id: 'acme-plumbing',
    businessName: 'Acme Plumbing',
    trades: ['plumbing' as const],
    phone: { twilioNumber: '+17135550120', businessNumber: '+17135550121' },
    owner: { name: 'Pat', cellPhone: '+17135550122', email: 'pat@example.com' },
    hours: { mon: ['08:00', '17:00'] as [string, string], tue: null, wed: null, thu: null, fri: null, sat: null, sun: null },
    serviceArea: { description: 'Houston.', cities: ['Houston'] },
    services: { offered: ['drain cleaning'] },
  };
}

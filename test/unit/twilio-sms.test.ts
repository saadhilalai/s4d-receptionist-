import { describe, expect, it } from 'vitest';
import { TwilioSms } from '../../src/adapters/sms/twilio';
import { SmsSendError } from '../../src/adapters/sms/types';

function fakeTwilio(response: { status: number; body: unknown }) {
  const sent: Array<{ url: string; form: URLSearchParams; auth: string | null }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), form: new URLSearchParams(String(init?.body)), auth: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify(response.body), { status: response.status });
  }) as typeof fetch;
  return { sent, sms: new TwilioSms({ accountSid: 'ACtest', authToken: 'not-a-real-token', fetch: fetchImpl }) };
}

describe('Twilio texting (network faked)', () => {
  it("sends from the client's own number", async () => {
    const { sent, sms } = fakeTwilio({ status: 201, body: { sid: 'SM123', status: 'queued' } });
    const res = await sms.send({ from: '+17135550100', to: '+18325550111', body: 'Hi', statusCallbackUrl: 'https://x.example/twilio/sms-status' });
    expect(res).toEqual({ sid: 'SM123', status: 'queued' });
    expect(sent[0]!.url).toBe('https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages.json');
    expect(sent[0]!.auth).toBe(`Basic ${btoa('ACtest:not-a-real-token')}`);
    expect(sent[0]!.form.get('From')).toBe('+17135550100');
    expect(sent[0]!.form.get('To')).toBe('+18325550111');
    expect(sent[0]!.form.get('StatusCallback')).toBe('https://x.example/twilio/sms-status');
    expect(sent[0]!.form.has('MessagingServiceSid')).toBe(false);
  });

  it("uses the client's own Messaging Service when it has one", async () => {
    const { sent, sms } = fakeTwilio({ status: 201, body: { sid: 'SM124', status: 'queued' } });
    await sms.send({ from: '+17135550100', to: '+18325550111', body: 'Hi', messagingServiceSid: 'MG' + 'a'.repeat(32) });
    expect(sent[0]!.form.get('MessagingServiceSid')).toBe('MG' + 'a'.repeat(32));
    expect(sent[0]!.form.get('From')).toBe('+17135550100');
  });

  it('reports Twilio error codes, e.g. 21610 = the person texted STOP', async () => {
    const { sms } = fakeTwilio({ status: 400, body: { code: 21610, message: 'Attempt to send to unsubscribed recipient' } });
    const err = await sms.send({ from: '+17135550100', to: '+18325550111', body: 'Hi' }).catch((e) => e);
    expect(err).toBeInstanceOf(SmsSendError);
    expect((err as SmsSendError).code).toBe(21610);
  });
});

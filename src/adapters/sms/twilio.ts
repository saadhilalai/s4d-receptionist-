import { type OutgoingSms, type SmsGateway, SmsSendError, type SmsSendResult } from './types';

export interface TwilioSmsOptions {
  accountSid: string;
  authToken: string;
  fetch?: typeof fetch;
}

/** Sends real texts through Twilio's REST API. */
export class TwilioSms implements SmsGateway {
  readonly live = true;
  private fetchImpl: typeof fetch;

  constructor(private opts: TwilioSmsOptions) {
    if (!opts.accountSid || !opts.authToken) throw new Error('Twilio account SID and auth token are required to send texts');
    this.fetchImpl = opts.fetch ?? fetch.bind(globalThis);
  }

  async send(msg: OutgoingSms): Promise<SmsSendResult> {
    const form = new URLSearchParams({ To: msg.to, Body: msg.body });
    // Each client is its own registered business (A2P 10DLC), so texts go through that client's
    // own Messaging Service when it is set. "From" pins the client's number either way, so
    // replies come back to the right business.
    if (msg.messagingServiceSid) form.set('MessagingServiceSid', msg.messagingServiceSid);
    form.set('From', msg.from);
    if (msg.statusCallbackUrl) form.set('StatusCallback', msg.statusCallbackUrl);

    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.opts.accountSid)}/Messages.json`;
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${this.opts.accountSid}:${this.opts.authToken}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
    const data = (await res.json().catch(() => ({}))) as { sid?: string; status?: string; code?: number; message?: string };
    if (!res.ok) throw new SmsSendError(`Twilio error ${data.code ?? res.status}: ${data.message ?? 'unknown'}`, data.code ?? null);
    return { sid: data.sid ?? null, status: data.status ?? 'queued' };
  }
}

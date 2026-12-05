import type { Logger } from '../../lib/log';
import type { OutgoingSms, SmsGateway, SmsSendResult } from './types';

const MAX_KEPT = 500;

export interface LoggedSms extends OutgoingSms {
  sid: string;
  at: string;
}

/**
 * Test mode texting: nothing leaves the building. Every text is kept in `outbox`
 * (the simulator prints it) and a masked line goes to the log.
 */
export class LogSms implements SmsGateway {
  /** Tests can set this to true to check the rules that apply when texting is live. Nothing is ever sent. */
  live = false;
  readonly outbox: LoggedSms[] = [];
  private n = 0;
  /** Simulate Twilio failing for these numbers (for tests). */
  failFor = new Set<string>();

  constructor(
    private log?: Logger,
    private now: () => Date = () => new Date(),
  ) {}

  async send(msg: OutgoingSms): Promise<SmsSendResult> {
    if (this.failFor.has(msg.to)) throw new Error('Simulated Twilio failure');
    const sid = `LOG-SM${String(++this.n).padStart(6, '0')}`;
    this.outbox.push({ ...msg, sid, at: this.now().toISOString() });
    if (this.outbox.length > MAX_KEPT) this.outbox.shift(); // a long-running test Worker must not grow forever
    this.log?.info('sms_logged_not_sent', { to: msg.to, from: msg.from, body: msg.body, sid });
    return { sid, status: 'logged' };
  }
}

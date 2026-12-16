import type { Logger } from '../../lib/log';

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Where replies should go (emails to leads: the business, not our alerts address). */
  replyTo?: string;
  /** Show this name as the sender (emails to leads come "from" the business). The address stays ours. */
  fromName?: string;
}

/** "Acme Air" + "Never Miss a Job <alerts@x.com>" -> "Acme Air <alerts@x.com>" */
export function fromHeader(configuredFrom: string, fromName?: string): string {
  if (!fromName) return configuredFrom;
  const address = /<([^>]+)>/.exec(configuredFrom)?.[1] ?? configuredFrom.trim();
  const name = fromName.replace(/[<>"\r\n]/g, '').trim();
  return name ? `${name} <${address}>` : configuredFrom;
}

export interface EmailSender {
  readonly live: boolean;
  send(email: OutgoingEmail): Promise<{ id: string | null }>;
}

/** Real email through Resend (free for up to 3,000 emails a month). */
export class ResendEmail implements EmailSender {
  readonly live = true;
  private fetchImpl: typeof fetch;

  constructor(
    private opts: { apiKey: string; from: string; fetch?: typeof fetch },
  ) {
    if (!opts.apiKey) throw new Error('RESEND_API_KEY is required to send email');
    this.fetchImpl = opts.fetch ?? fetch.bind(globalThis);
  }

  async send(email: OutgoingEmail): Promise<{ id: string | null }> {
    const res = await this.fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.opts.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: fromHeader(this.opts.from, email.fromName),
        to: [email.to],
        subject: email.subject,
        text: email.text,
        html: email.html,
        ...(email.replyTo ? { reply_to: email.replyTo } : {}),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) throw new Error(`Resend error ${res.status}: ${data.message ?? 'unknown'}`);
    return { id: data.id ?? null };
  }
}

export interface LoggedEmail extends OutgoingEmail {
  at: string;
}

/** Test mode email: kept in `outbox`, never sent. */
export class LogEmail implements EmailSender {
  /** Tests can set this to true to check what happens when email is live. Nothing is ever sent. */
  live = false;
  readonly outbox: LoggedEmail[] = [];

  constructor(
    private log?: Logger,
    private now: () => Date = () => new Date(),
  ) {}

  async send(email: OutgoingEmail): Promise<{ id: string | null }> {
    this.outbox.push({ ...email, at: this.now().toISOString() });
    if (this.outbox.length > 500) this.outbox.shift();
    this.log?.info('email_logged_not_sent', { to: email.to, subject: email.subject });
    return { id: null };
  }
}

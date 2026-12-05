import { toE164 } from '../lib/phone';
import type { Logger } from '../lib/log';
import { validateClient } from './define-client';
import type { ClientConfig } from './types';

/** Looks up clients by id or by the Twilio number a call/text came in on. */
export class ClientRegistry {
  private byId = new Map<string, ClientConfig>();
  private byNumber = new Map<string, ClientConfig>();
  readonly problems: Array<{ clientId: string; problems: string[] }> = [];

  constructor(clients: ClientConfig[], log?: Logger) {
    for (const c of clients) {
      const problems = validateClient(c);
      if (this.byId.has(c.id)) problems.push(`duplicate client id "${c.id}"`);
      const num = toE164(c.phone.twilioNumber);
      if (num && this.byNumber.has(num)) problems.push(`Twilio number already used by "${this.byNumber.get(num)!.id}"`);
      if (problems.length) {
        // Skip broken configs instead of taking every other client down with them.
        this.problems.push({ clientId: c.id, problems });
        log?.error('client_config_invalid', { client_id: c.id, count: problems.length });
        continue;
      }
      this.byId.set(c.id, c);
      if (num) this.byNumber.set(num, c);
    }
  }

  all(): ClientConfig[] {
    return [...this.byId.values()];
  }

  get(id: string): ClientConfig | undefined {
    return this.byId.get(id);
  }

  byTwilioNumber(number: string | null | undefined): ClientConfig | undefined {
    const n = toE164(number);
    return n ? this.byNumber.get(n) : undefined;
  }
}

/** Wires the real (or test-mode) building blocks together from the environment. */
import type { AppDeps } from './app';
import { createCalendar } from './adapters/calendar';
import { LogEmail, ResendEmail } from './adapters/email';
import { LogSms } from './adapters/sms/log';
import { TwilioSms } from './adapters/sms/twilio';
import { createVoiceAdapters } from './adapters/voice';
import { ALL_CLIENTS } from './clients';
import { ClientRegistry } from './config/registry';
import { consoleLogger } from './lib/log';
import { systemClock } from './lib/time';
import { type Env, loadSettings } from './settings';
import { type D1Database, D1Store } from './store/d1';

export function buildDeps(env: Env & { DB?: D1Database }): AppDeps {
  const log = consoleLogger();
  const clients = new ClientRegistry(ALL_CLIENTS, log);
  const settings = loadSettings(env, ALL_CLIENTS.map((c) => c.id));
  if (!env.DB) throw new Error('The D1 database binding "DB" is missing. See wrangler.toml.');
  return {
    settings,
    clients,
    store: new D1Store(env.DB),
    sms:
      settings.smsMode === 'live'
        ? new TwilioSms({
            accountSid: settings.twilio.accountSid,
            authToken: settings.twilio.authToken,
            messagingServiceSid: settings.twilio.messagingServiceSid,
          })
        : new LogSms(log),
    email: settings.emailMode === 'live' ? new ResendEmail({ apiKey: settings.resend.apiKey, from: settings.resend.from }) : new LogEmail(log),
    voice: createVoiceAdapters(settings),
    calendar: createCalendar(settings.googleCalendarEnabled),
    clock: systemClock,
    log,
  };
}

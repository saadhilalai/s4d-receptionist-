/**
 * Reads settings from the environment (Cloudflare vars/secrets, or .env locally).
 * TEST_MODE=true is the master safety switch: texts and emails are only logged, and calls
 * go to the fake receptionist, no matter what else is set.
 */
import type { VoiceProviderName } from './config/types';

export type Env = Record<string, unknown>;

export interface Settings {
  testMode: boolean;
  publicBaseUrl: string;
  voiceProvider: VoiceProviderName;
  smsMode: 'log' | 'live';
  emailMode: 'log' | 'live';
  retentionDays: number;
  twilio: { accountSid: string; authToken: string };
  voiceWebhookToken: string;
  retell: { apiKey: string; agentId: string };
  vapi: { apiKey: string; sipUri: string; assistantId: string; webhookSecret: string };
  elevenlabs: { apiKey: string; agentId: string; webhookSecret: string };
  resend: { apiKey: string; from: string };
  dashboard: {
    password: string;
    sessionSecret: string;
    /** clientId -> password, from DASHBOARD_PASSWORD_<CLIENT_ID> */
    clientPasswords: Record<string, string>;
  };
  googleCalendarEnabled: boolean;
  /**
   * Add-ons (Review Requests, Lead Follow-Up): one secret that the private links are made from
   * (each client's lead form address, lead email address and "job done" form). ADDONS_SECRET.
   */
  addonsSecret: string;
  /** Add-on: the email domain that receives forwarded lead emails, e.g. "leads.your-domain.com". Empty = off. */
  leadsEmailDomain: string;
  /** Spending limits. Twilio and the AI company bill per call, so a spam wave needs a ceiling in our code. */
  limits: Limits;
  /** Where S4D hears that a client hit a spending limit. STAFF_ALERT_EMAIL. Empty = only the owner is told. */
  staffAlertEmail: string;
}

export interface Limits {
  /** Longest one call with the AI may last, in minutes. */
  maxCallMinutes: number;
  /** AI-answered calls from one phone number (or from hidden numbers together) per hour. */
  callsPerCallerPerHour: number;
  /** AI-answered calls for one client, per hour and per day. */
  callsPerHour: number;
  callsPerDay: number;
  /** Missed-call texts for one client, per hour and per day. */
  textBacksPerHour: number;
  textBacksPerDay: number;
  /** Missed-call alerts to one owner per hour. Urgent alerts and answered calls are never held back. */
  missedAlertsPerHour: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxCallMinutes: 10,
  callsPerCallerPerHour: 6,
  callsPerHour: 40,
  callsPerDay: 100,
  textBacksPerHour: 20,
  textBacksPerDay: 50,
  missedAlertsPerHour: 20,
};

/** Dashboard passwords shorter than this are refused once the app is live. */
export const MIN_PASSWORD_LENGTH = 12;

/** Used only when TEST_MODE is on and no ADDONS_SECRET is set (simulator, tests). */
export const TEST_ADDONS_SECRET = 'test-mode-addons-secret-not-for-production';

/** Used only when TEST_MODE is on and no Twilio token is set (simulator, tests). */
export const TEST_TWILIO_AUTH_TOKEN = 'test_auth_token_not_secret';

function str(env: Env, key: string, fallback = ''): string {
  const v = env[key];
  return typeof v === 'string' ? v.trim() : fallback;
}

/** The example values in .env.example ("replace_with_...", "ACxxxxxxxx") are public, so they never count as set. */
export function isExampleValue(v: string): boolean {
  return /replace[_ -]?with|change[_ -]?me|_x{8,}$|^AC?x{8,}$/i.test(v);
}

/** A password or key. An example value copied from .env.example is treated as missing. */
function secret(env: Env, key: string): string {
  const v = str(env, key);
  return isExampleValue(v) ? '' : v;
}

/** A whole number of 1 or more, or the default. A typo can never switch a limit off. */
function limit(env: Env, key: string, fallback: number): number {
  const n = Number(str(env, key));
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

function bool(env: Env, key: string, fallback: boolean): boolean {
  const v = str(env, key).toLowerCase();
  if (!v) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v);
}

export function clientPasswordEnvName(clientId: string): string {
  return `DASHBOARD_PASSWORD_${clientId.toUpperCase().replace(/-/g, '_')}`;
}

export function loadSettings(env: Env, clientIds: string[] = []): Settings {
  const testMode = bool(env, 'TEST_MODE', true); // safe default: test mode unless explicitly turned off
  const provider = (str(env, 'VOICE_PROVIDER', 'retell') || 'retell') as VoiceProviderName;
  if (!['retell', 'vapi', 'elevenlabs', 'fake'].includes(provider)) {
    throw new Error(`VOICE_PROVIDER must be retell, vapi, elevenlabs or fake (got "${provider}")`);
  }
  const mode = (key: string): 'log' | 'live' => (!testMode && str(env, key).toLowerCase() === 'live' ? 'live' : 'log');

  const clientPasswords: Record<string, string> = {};
  for (const id of clientIds) {
    const pw = secret(env, clientPasswordEnvName(id));
    if (pw) clientPasswords[id] = pw;
  }

  const retention = Number(str(env, 'DATA_RETENTION_DAYS', '90'));
  const authToken = secret(env, 'TWILIO_AUTH_TOKEN') || (testMode ? TEST_TWILIO_AUTH_TOKEN : '');

  return {
    testMode,
    publicBaseUrl: str(env, 'PUBLIC_BASE_URL', 'http://localhost:8787').replace(/\/+$/, ''),
    voiceProvider: testMode ? 'fake' : provider,
    smsMode: mode('SMS_MODE'),
    emailMode: mode('EMAIL_MODE'),
    retentionDays: Number.isFinite(retention) && retention >= 1 ? Math.floor(retention) : 90,
    twilio: {
      accountSid: str(env, 'TWILIO_ACCOUNT_SID'),
      authToken,
    },
    voiceWebhookToken: secret(env, 'VOICE_WEBHOOK_TOKEN') || (testMode ? 'test-webhook-token' : ''),
    retell: { apiKey: secret(env, 'RETELL_API_KEY'), agentId: secret(env, 'RETELL_AGENT_ID') },
    vapi: {
      apiKey: secret(env, 'VAPI_API_KEY'),
      sipUri: str(env, 'VAPI_SIP_URI'),
      assistantId: secret(env, 'VAPI_ASSISTANT_ID'),
      webhookSecret: secret(env, 'VAPI_WEBHOOK_SECRET'),
    },
    elevenlabs: {
      apiKey: secret(env, 'ELEVENLABS_API_KEY'),
      agentId: secret(env, 'ELEVENLABS_AGENT_ID'),
      webhookSecret: secret(env, 'ELEVENLABS_WEBHOOK_SECRET'),
    },
    resend: { apiKey: secret(env, 'RESEND_API_KEY'), from: str(env, 'EMAIL_FROM', 'Never Miss a Job <alerts@example.com>') },
    dashboard: {
      password: secret(env, 'DASHBOARD_PASSWORD'),
      sessionSecret: secret(env, 'DASHBOARD_SESSION_SECRET'),
      clientPasswords,
    },
    googleCalendarEnabled: bool(env, 'GOOGLE_CALENDAR_ENABLED', false),
    addonsSecret: secret(env, 'ADDONS_SECRET') || (testMode ? TEST_ADDONS_SECRET : ''),
    leadsEmailDomain: str(env, 'LEADS_EMAIL_DOMAIN').toLowerCase().replace(/^@/, ''),
    limits: {
      maxCallMinutes: limit(env, 'MAX_CALL_MINUTES', DEFAULT_LIMITS.maxCallMinutes),
      callsPerCallerPerHour: limit(env, 'MAX_CALLS_PER_CALLER_HOUR', DEFAULT_LIMITS.callsPerCallerPerHour),
      callsPerHour: limit(env, 'MAX_CALLS_PER_HOUR', DEFAULT_LIMITS.callsPerHour),
      callsPerDay: limit(env, 'MAX_CALLS_PER_DAY', DEFAULT_LIMITS.callsPerDay),
      textBacksPerHour: limit(env, 'MAX_TEXTBACKS_PER_HOUR', DEFAULT_LIMITS.textBacksPerHour),
      textBacksPerDay: limit(env, 'MAX_TEXTBACKS_PER_DAY', DEFAULT_LIMITS.textBacksPerDay),
      missedAlertsPerHour: limit(env, 'MAX_MISSED_ALERTS_PER_HOUR', DEFAULT_LIMITS.missedAlertsPerHour),
    },
    staffAlertEmail: str(env, 'STAFF_ALERT_EMAIL'),
  };
}

/** Problems that would stop a live deployment from working. Shown by the health check. */
export function liveReadinessProblems(s: Settings, opts: { addonsInUse?: boolean } = {}): string[] {
  const p: string[] = [];
  if (s.testMode) return p;
  if (opts.addonsInUse && s.addonsSecret.length < 32)
    p.push('ADDONS_SECRET must be at least 32 characters (a client has Review Requests or Lead Follow-Up switched on)');
  if (!/^https:\/\//.test(s.publicBaseUrl)) p.push('PUBLIC_BASE_URL must start with https://');
  if (!s.twilio.accountSid || !s.twilio.authToken) p.push('TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are required');
  if (s.voiceWebhookToken.length < 16) p.push('VOICE_WEBHOOK_TOKEN must be at least 16 characters');
  if (s.voiceProvider === 'retell' && (!s.retell.apiKey || !s.retell.agentId)) p.push('RETELL_API_KEY and RETELL_AGENT_ID are required');
  if (s.voiceProvider === 'vapi' && (!s.vapi.sipUri || !s.vapi.assistantId)) p.push('VAPI_SIP_URI and VAPI_ASSISTANT_ID are required');
  if (s.voiceProvider === 'vapi' && !s.vapi.webhookSecret) p.push('VAPI_WEBHOOK_SECRET is required, or call reports are not signed');
  if (s.voiceProvider === 'elevenlabs' && !s.elevenlabs.webhookSecret) p.push('ELEVENLABS_WEBHOOK_SECRET is required, or call reports are not signed');
  if (s.voiceProvider === 'elevenlabs' && (!s.elevenlabs.apiKey || !s.elevenlabs.agentId))
    p.push('ELEVENLABS_API_KEY and ELEVENLABS_AGENT_ID are required');
  if (s.emailMode === 'live' && !s.resend.apiKey) p.push('RESEND_API_KEY is required when EMAIL_MODE=live');
  if (!s.dashboard.password || s.dashboard.password.length < MIN_PASSWORD_LENGTH)
    p.push('DASHBOARD_PASSWORD must be at least 12 characters (the example value does not count)');
  const clientPws = Object.values(s.dashboard.clientPasswords);
  if (clientPws.some((pw) => pw.length < MIN_PASSWORD_LENGTH)) p.push('A client dashboard password is shorter than 12 characters, so that login is off');
  if (new Set([s.dashboard.password, ...clientPws]).size < clientPws.length + 1)
    p.push('Two dashboard passwords are the same, so neither login works. Give every client their own');
  if (s.dashboard.sessionSecret.length < 32) p.push('DASHBOARD_SESSION_SECRET must be at least 32 characters');
  if (s.googleCalendarEnabled) p.push('GOOGLE_CALENDAR_ENABLED is on, but calendar sync is not built yet');
  return p;
}

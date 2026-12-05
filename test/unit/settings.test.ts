import { describe, expect, it } from 'vitest';
import { clientPasswordEnvName, liveReadinessProblems, loadSettings } from '../../src/settings';

const LIVE = {
  TEST_MODE: 'false',
  PUBLIC_BASE_URL: 'https://nmaj.example.workers.dev/',
  VOICE_PROVIDER: 'retell',
  SMS_MODE: 'live',
  EMAIL_MODE: 'live',
  TWILIO_ACCOUNT_SID: 'ACxxxxxxxx',
  TWILIO_AUTH_TOKEN: 'placeholder-token',
  VOICE_WEBHOOK_TOKEN: 'a-long-random-placeholder-token',
  RETELL_API_KEY: 'placeholder',
  RETELL_AGENT_ID: 'placeholder',
  RESEND_API_KEY: 'placeholder',
  DASHBOARD_PASSWORD: 'a-long-dashboard-password',
  DASHBOARD_SESSION_SECRET: 'x'.repeat(40),
};

describe('settings', () => {
  it('is in TEST MODE unless told otherwise', () => {
    const s = loadSettings({});
    expect(s.testMode).toBe(true);
    expect(s.voiceProvider).toBe('fake');
    expect(s.smsMode).toBe('log');
    expect(s.emailMode).toBe('log');
  });

  it('TEST MODE wins over everything else: no real texts, emails or AI', () => {
    const s = loadSettings({ ...LIVE, TEST_MODE: 'true' });
    expect(s.voiceProvider).toBe('fake');
    expect(s.smsMode).toBe('log');
    expect(s.emailMode).toBe('log');
  });

  it('goes live only when TEST_MODE is false and the mode says live', () => {
    const s = loadSettings(LIVE);
    expect(s.testMode).toBe(false);
    expect(s.voiceProvider).toBe('retell');
    expect(s.smsMode).toBe('live');
    expect(s.emailMode).toBe('live');
    expect(s.publicBaseUrl).toBe('https://nmaj.example.workers.dev'); // trailing slash removed
    expect(loadSettings({ ...LIVE, SMS_MODE: 'log' }).smsMode).toBe('log');
  });

  it('has no secret fallbacks outside TEST MODE', () => {
    const s = loadSettings({ TEST_MODE: 'false' });
    expect(s.twilio.authToken).toBe('');
    expect(s.voiceWebhookToken).toBe('');
  });

  it('rejects an unknown voice provider', () => {
    expect(() => loadSettings({ VOICE_PROVIDER: 'skynet' })).toThrow(/VOICE_PROVIDER/);
  });

  it('reads per-client dashboard passwords', () => {
    expect(clientPasswordEnvName('demo-heating-air')).toBe('DASHBOARD_PASSWORD_DEMO_HEATING_AIR');
    const s = loadSettings({ DASHBOARD_PASSWORD_DEMO_HEATING_AIR: 'owner-pass' }, ['demo-heating-air', 'other']);
    expect(s.dashboard.clientPasswords).toEqual({ 'demo-heating-air': 'owner-pass' });
  });

  it('retention days falls back to 90 for bad values', () => {
    expect(loadSettings({ DATA_RETENTION_DAYS: '30' }).retentionDays).toBe(30);
    expect(loadSettings({ DATA_RETENTION_DAYS: 'soon' }).retentionDays).toBe(90);
    expect(loadSettings({ DATA_RETENTION_DAYS: '0' }).retentionDays).toBe(90);
  });

  it('lists what is missing before going live', () => {
    expect(liveReadinessProblems(loadSettings(LIVE))).toEqual([]);
    const problems = liveReadinessProblems(loadSettings({ TEST_MODE: 'false', PUBLIC_BASE_URL: 'http://insecure.example' }));
    expect(problems.join('\n')).toMatch(/https/);
    expect(problems.join('\n')).toMatch(/TWILIO_ACCOUNT_SID/);
    expect(problems.join('\n')).toMatch(/RETELL_API_KEY/);
    expect(problems.join('\n')).toMatch(/DASHBOARD_PASSWORD/);
    expect(problems.join('\n')).toMatch(/DASHBOARD_SESSION_SECRET/);
    expect(liveReadinessProblems(loadSettings({ ...LIVE, GOOGLE_CALENDAR_ENABLED: 'true' })).join()).toMatch(/not built yet/);
  });
});

/**
 * Logging that never prints full phone numbers, names or message bodies.
 * Cloudflare keeps Worker logs, so we treat logs as public.
 */
import { maskPhone } from './phone';

export interface Logger {
  info(event: string, data?: Record<string, unknown>): void;
  warn(event: string, data?: Record<string, unknown>): void;
  error(event: string, data?: Record<string, unknown>): void;
}

const PHONE_KEYS = /(^|_)(from|to|phone|number|caller|callback)($|_)/i;
const SECRET_KEYS = /(body|text|message|transcript|name|address|email|token|password|secret|key)/i;

export function scrub(data: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === 'string' && PHONE_KEYS.test(k)) out[k] = maskPhone(v);
    else if (typeof v === 'string' && SECRET_KEYS.test(k)) out[k] = `[${v.length} chars]`;
    else out[k] = v;
  }
  return out;
}

export function consoleLogger(prefix = 'nmaj'): Logger {
  const line = (level: string, event: string, data?: Record<string, unknown>) =>
    JSON.stringify({ level, app: prefix, event, ...scrub(data) });
  return {
    info: (e, d) => console.log(line('info', e, d)),
    warn: (e, d) => console.warn(line('warn', e, d)),
    error: (e, d) => console.error(line('error', e, d)),
  };
}

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

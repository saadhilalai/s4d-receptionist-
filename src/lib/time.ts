/** Time helpers. All times are stored as UTC ISO strings and shown in the client's time zone. */

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type Day = (typeof DAYS)[number];

export interface LocalParts {
  day: Day;
  month: number; // 1-12
  minutes: number; // minutes since local midnight
}

export function localParts(date: Date, timeZone: string): LocalParts {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const day = String(parts.weekday).toLowerCase().slice(0, 3) as Day;
  return {
    day,
    month: Number(parts.month),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** "Tue, Dec 1, 3:05 PM" in the client's time zone. */
export function formatLocal(iso: string | Date, timeZone: string): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}

/** "3:05 PM" */
export function formatLocalTime(iso: string | Date, timeZone: string): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(d);
}

/** "07:30" -> 450 */
export function hhmmToMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) throw new Error(`Bad time "${hhmm}", expected HH:MM like 07:30`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) throw new Error(`Bad time "${hhmm}"`);
  return h * 60 + min;
}

/** "07:30" -> "7:30 AM" */
export function prettyTime(hhmm: string): string {
  const total = hhmmToMinutes(hhmm);
  if (total === 0 || total === 1440) return 'midnight';
  if (total === 720) return 'noon';
  const h = Math.floor(total / 60);
  const m = total % 60;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

/** Local-time window in which texts to customers and leads may be sent, e.g. 08:00 to 20:00. */
export interface TextHours {
  start: string;
  end: string;
}

/** True if `date` falls inside the allowed texting hours in that time zone (start included, end not). */
export function withinTextHours(date: Date, timeZone: string, hours: TextHours): boolean {
  const m = localParts(date, timeZone).minutes;
  return m >= hhmmToMinutes(hours.start) && m < hhmmToMinutes(hours.end);
}

/**
 * The first moment at or after `date` when texting is allowed: `date` itself during the day,
 * otherwise the next morning's start time. Works across daylight-saving changes.
 */
export function nextTextTime(date: Date, timeZone: string, hours: TextHours): Date {
  const start = hhmmToMinutes(hours.start);
  const end = hhmmToMinutes(hours.end);
  let d = new Date(date);
  let jumped = false;
  // Normally one pass. On the two daylight-saving days the first jump can land an hour off, so check again.
  for (let i = 0; i < 4; i++) {
    const m = localParts(d, timeZone).minutes;
    if (m >= start && m < end) {
      // Landed an hour late (clocks went forward overnight): step back to the start time.
      if (jumped && m > start) {
        const earlier = new Date(d.getTime() - (m - start) * 60_000);
        if (earlier.getTime() >= date.getTime() && localParts(earlier, timeZone).minutes === start) return earlier;
      }
      return d;
    }
    const wait = m < start ? start - m : 1440 - m + start;
    d = new Date(Math.floor(d.getTime() / 60_000) * 60_000 + wait * 60_000);
    jumped = true;
  }
  return d;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

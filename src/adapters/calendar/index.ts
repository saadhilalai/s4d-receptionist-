/**
 * Calendar sync is planned for later. v1 texts the owner the preferred time and the owner confirms.
 * This interface is where Google Calendar will plug in, behind the GOOGLE_CALENDAR_ENABLED flag and
 * each client's booking.googleCalendar.enabled setting (both off by default).
 */
import type { ClientConfig } from '../../config/types';
import type { CallRecord } from '../../store/types';

export interface CalendarSync {
  readonly enabled: boolean;
  /** Put a tentative "appointment request" on the client's calendar. */
  addTentativeRequest(client: ClientConfig, call: CallRecord): Promise<void>;
}

export class NoCalendar implements CalendarSync {
  readonly enabled = false;
  async addTentativeRequest(): Promise<void> {
    // Intentionally does nothing in v1.
  }
}

/**
 * Placeholder for v2. Planned approach: a Google service account with access to each client's
 * calendar, creating a tentative event titled "REQUEST: <need> - <name>" at the preferred window.
 */
export class GoogleCalendarSync implements CalendarSync {
  readonly enabled = true;
  async addTentativeRequest(): Promise<void> {
    throw new Error('Google Calendar sync is not built yet. Set GOOGLE_CALENDAR_ENABLED=false.');
  }
}

export function createCalendar(flag: boolean): CalendarSync {
  return flag ? new GoogleCalendarSync() : new NoCalendar();
}

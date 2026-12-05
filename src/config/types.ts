import type { Day } from '../lib/time';

export type VoiceProviderName = 'retell' | 'vapi' | 'elevenlabs' | 'fake';

/** Opening and closing time for one day, 24-hour clock: ['07:00', '18:00']. null = closed. */
export type DayHours = [open: string, close: string] | null;

export interface Faq {
  question: string;
  answer: string;
}

/**
 * Everything we know about one client business.
 * This is what you fill in (in src/clients/<client-id>.ts) when you sign a new client.
 * Fields marked optional have sensible defaults.
 */
export interface ClientInput {
  /** Short id, lowercase with dashes. Never change it after go-live. Example: "acme-plumbing". */
  id: string;
  /** Set to false to pause the service for this client (calls get a polite message, no AI, no texts). */
  active?: boolean;
  /** The business name exactly as customers know it. Used in every text and email. */
  businessName: string;
  /** How the assistant should SAY the name, if different. Example: "Acme Heating and Air". */
  spokenName?: string;
  /** What kind of business. Used for the assistant's wording and default urgent words. */
  trades: Array<'hvac' | 'plumbing' | 'roofing' | 'electrical' | 'general'>;
  /** Defaults to Houston time. */
  timeZone?: string;

  phone: {
    /** The Twilio number we bought for this client (calls get forwarded here). +1XXXXXXXXXX */
    twilioNumber: string;
    /** The client's normal business number that customers already know. */
    businessNumber: string;
    /**
     * Optional: ring the owner's cell first, and only use the assistant if they don't pick up.
     * Leave off if the client set up "forward when busy / no answer" with their phone company
     * (then every call that reaches us is already a missed call).
     */
    ringOwnerFirst?: { enabled: boolean; ringSeconds?: number };
    /**
     * Optional: this client's Twilio Messaging Service (starts with MG). Add it once the client's
     * texting registration (A2P 10DLC) is approved. Each client is its own registered business,
     * so each gets its own Messaging Service. See SETUP.md.
     */
    messagingServiceSid?: string;
  };

  owner: {
    name: string;
    /** Where call summaries and URGENT alerts are texted. */
    cellPhone: string;
    /** Where call summaries are emailed. */
    email: string;
    /** Extra numbers that also get URGENT alerts (on-call tech, office manager). */
    alsoTextForUrgent?: string[];
  };

  /** Normal office hours. The assistant answers 24/7 either way; this is what it tells callers. */
  hours: Record<Day, DayHours>;
  afterHours?: {
    /** Does the business take emergency calls after hours? */
    emergencyService: boolean;
    /** Anything the assistant should say after hours, e.g. "Emergency visits have an after-hours fee." */
    note?: string;
  };

  serviceArea: {
    /** One sentence, e.g. "Houston and nearby suburbs inside Beltway 8 plus Katy and Cypress." */
    description: string;
    cities: string[];
    zipCodes?: string[];
  };

  services: {
    offered: string[];
    notOffered?: string[];
  };

  /**
   * House rules for the phone, in plain English. The assistant follows these exactly.
   * Example: "We don't quote prices on the phone. A technician gives a written quote on site."
   */
  phoneRules?: string[];

  /** Common questions and the business's real answers. The assistant only uses these facts. */
  faqs?: Faq[];

  /** First thing the assistant says. A recording notice is added automatically if missing. */
  greeting?: string;

  /** Languages the assistant may speak. Spanish is very useful in Houston. */
  languages?: Array<'en' | 'es'>;

  booking?: {
    /** Time windows the assistant offers, e.g. "morning (8 AM to noon)". */
    windows?: string[];
    /** Extra booking rules, e.g. "We can't promise same-day visits." */
    notes?: string[];
    /** Later: put requests on a Google Calendar. Off in v1. */
    googleCalendar?: { enabled: boolean; calendarId?: string };
  };

  urgent?: {
    /** Extra words or phrases that should trigger an URGENT text for this client. */
    extraKeywords?: string[];
    /** Months (1-12) when "no AC" is urgent. Houston default: April to October. */
    noAcUrgentMonths?: number[];
    /** Months (1-12) when "no heat" is urgent. Houston default: November to March. */
    noHeatUrgentMonths?: number[];
  };

  textBack?: {
    enabled?: boolean;
    /**
     * Custom missed-call text. Use {business} for the business name.
     * The business name and "Reply STOP to opt out" are always added if missing.
     */
    message?: string;
  };

  ai?: {
    /** false = text-back only (no AI receptionist). */
    enabled?: boolean;
    /** Override the default AI voice company for this client. */
    provider?: VoiceProviderName;
    /** Use a dedicated agent at the AI company instead of the shared one (e.g. a different voice). */
    agentId?: string;
  };

  /** Free-form internal notes (never shown to callers). */
  notes?: string;
}

/** A client config with all defaults filled in. */
export interface ClientConfig extends Omit<ClientInput, 'active' | 'timeZone' | 'afterHours' | 'phoneRules' | 'faqs' | 'greeting' | 'languages' | 'booking' | 'urgent' | 'textBack' | 'ai' | 'spokenName' | 'services' | 'phone' | 'owner'> {
  active: boolean;
  spokenName: string;
  timeZone: string;
  phone: {
    twilioNumber: string;
    businessNumber: string;
    ringOwnerFirst: { enabled: boolean; ringSeconds: number };
    messagingServiceSid?: string;
  };
  owner: {
    name: string;
    cellPhone: string;
    email: string;
    alsoTextForUrgent: string[];
  };
  afterHours: { emergencyService: boolean; note?: string };
  services: { offered: string[]; notOffered: string[] };
  phoneRules: string[];
  faqs: Faq[];
  greeting: string;
  languages: Array<'en' | 'es'>;
  booking: {
    windows: string[];
    notes: string[];
    googleCalendar: { enabled: boolean; calendarId?: string };
  };
  urgent: {
    extraKeywords: string[];
    noAcUrgentMonths: number[];
    noHeatUrgentMonths: number[];
  };
  textBack: { enabled: boolean; message: string };
  ai: { enabled: boolean; provider?: VoiceProviderName; agentId?: string };
}

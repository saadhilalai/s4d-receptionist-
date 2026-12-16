import { toE164 } from '../lib/phone';
import { DAYS, hhmmToMinutes, isValidTimeZone } from '../lib/time';
import type { ClientConfig, ClientInput } from './types';

export const DEFAULT_TIME_ZONE = 'America/Chicago';

export const DEFAULT_TEXT_BACK =
  "Hi, this is {business}. Sorry we missed your call. How can we help? Reply here or we'll call you back shortly. Reply STOP to opt out.";

/** Review requests and lead follow-up texts only go out between these local times. */
export const DEFAULT_CUSTOMER_TEXT_HOURS = { start: '08:00', end: '20:00' };
export const DEFAULT_REVIEW_REMINDER_DAYS = 3;
export const DEFAULT_FOLLOW_UP_DAYS = [1, 3, 7];
/** We have this many different follow-up messages, so a lead never gets the same one twice. */
export const MAX_FOLLOW_UPS = 5;

export const RECORDING_NOTICE = 'This call may be recorded.';

export const DEFAULT_PHONE_RULES = [
  "We don't quote prices or estimates on the phone. The team will go over pricing directly.",
  "We don't promise arrival times or same-day service on the phone. The team confirms every appointment.",
];

/**
 * Fills in defaults for a client. Validation is separate (validateClient) so one typo
 * never takes down the service for every other client.
 */
export function defineClient(input: ClientInput): ClientConfig {
  const spokenName = input.spokenName ?? input.businessName.replace(/&/g, 'and');
  const greeting =
    input.greeting ??
    `Thanks for calling ${spokenName}! This is the virtual assistant. How can I help you today?`;
  return {
    ...input,
    active: input.active ?? true,
    spokenName,
    timeZone: input.timeZone ?? DEFAULT_TIME_ZONE,
    phone: {
      twilioNumber: toE164(input.phone.twilioNumber) ?? input.phone.twilioNumber,
      businessNumber: toE164(input.phone.businessNumber) ?? input.phone.businessNumber,
      ringOwnerFirst: {
        enabled: input.phone.ringOwnerFirst?.enabled ?? false,
        ringSeconds: input.phone.ringOwnerFirst?.ringSeconds ?? 20,
      },
      messagingServiceSid: input.phone.messagingServiceSid?.trim() || undefined,
    },
    owner: {
      ...input.owner,
      cellPhone: toE164(input.owner.cellPhone) ?? input.owner.cellPhone,
      alsoTextForUrgent: (input.owner.alsoTextForUrgent ?? []).map((n) => toE164(n) ?? n),
    },
    afterHours: input.afterHours ?? { emergencyService: false },
    services: { offered: input.services.offered, notOffered: input.services.notOffered ?? [] },
    phoneRules: input.phoneRules?.length ? input.phoneRules : DEFAULT_PHONE_RULES,
    faqs: input.faqs ?? [],
    greeting,
    languages: input.languages?.length ? input.languages : ['en'],
    booking: {
      windows: input.booking?.windows ?? ['morning (8 AM to noon)', 'afternoon (noon to 5 PM)'],
      notes: input.booking?.notes ?? [],
      googleCalendar: input.booking?.googleCalendar ?? { enabled: false },
    },
    urgent: {
      extraKeywords: input.urgent?.extraKeywords ?? [],
      noAcUrgentMonths: input.urgent?.noAcUrgentMonths ?? [4, 5, 6, 7, 8, 9, 10],
      noHeatUrgentMonths: input.urgent?.noHeatUrgentMonths ?? [11, 12, 1, 2, 3],
    },
    textBack: {
      enabled: input.textBack?.enabled ?? true,
      message: input.textBack?.message ?? DEFAULT_TEXT_BACK,
    },
    ai: {
      enabled: input.ai?.enabled ?? true,
      provider: input.ai?.provider,
      agentId: input.ai?.agentId,
    },
    customerTextHours: {
      start: input.customerTextHours?.start ?? DEFAULT_CUSTOMER_TEXT_HOURS.start,
      end: input.customerTextHours?.end ?? DEFAULT_CUSTOMER_TEXT_HOURS.end,
    },
    reviews: {
      enabled: input.reviews?.enabled ?? false,
      googleReviewUrl: input.reviews?.googleReviewUrl?.trim() ?? '',
      reminderAfterDays: input.reviews?.reminderAfterDays ?? DEFAULT_REVIEW_REMINDER_DAYS,
    },
    leadFollowUp: {
      enabled: input.leadFollowUp?.enabled ?? false,
      followUpDays: input.leadFollowUp?.followUpDays ?? DEFAULT_FOLLOW_UP_DAYS,
      thankYouUrl: input.leadFollowUp?.thankYouUrl?.trim() || undefined,
    },
  };
}

function isHttpsUrl(s: string): boolean {
  try {
    return new URL(s).protocol === 'https:';
  } catch {
    return false;
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Returns a list of plain-English problems. Empty list = good to go. */
export function validateClient(c: ClientConfig): string[] {
  const problems: string[] = [];
  const p = (msg: string) => problems.push(msg);

  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(c.id)) p(`id "${c.id}" must be lowercase letters, numbers and dashes`);
  if (!c.businessName.trim()) p('businessName is empty');
  if (c.businessName.length > 60) p('businessName is over 60 characters; texts would get long');
  if (!c.trades.length) p('trades must list at least one trade');
  if (!isValidTimeZone(c.timeZone)) p(`timeZone "${c.timeZone}" is not a real time zone`);

  if (!toE164(c.phone.twilioNumber)) p(`phone.twilioNumber "${c.phone.twilioNumber}" is not a valid US number`);
  if (!toE164(c.phone.businessNumber)) p(`phone.businessNumber "${c.phone.businessNumber}" is not a valid US number`);
  if (c.phone.twilioNumber === c.phone.businessNumber)
    p('phone.twilioNumber and phone.businessNumber must be different');
  const rs = c.phone.ringOwnerFirst.ringSeconds;
  if (rs < 5 || rs > 60) p('phone.ringOwnerFirst.ringSeconds must be between 5 and 60');
  if (c.phone.messagingServiceSid !== undefined && !/^MG[0-9a-fA-F]{32}$/.test(c.phone.messagingServiceSid))
    p('phone.messagingServiceSid must look like MG followed by 32 letters/numbers (copy it from Twilio)');

  if (!c.owner.name.trim()) p('owner.name is empty');
  if (!toE164(c.owner.cellPhone)) p(`owner.cellPhone "${c.owner.cellPhone}" is not a valid US number`);
  if (c.owner.cellPhone === c.phone.twilioNumber) p('owner.cellPhone cannot be the Twilio number');
  // With "ring owner first", ALL calls are forwarded to us and we ring the owner's cell. If the
  // business number IS that cell, our call to it would be forwarded straight back: a loop.
  if (c.phone.ringOwnerFirst.enabled && c.owner.cellPhone === c.phone.businessNumber)
    p(
      'phone.ringOwnerFirst cannot be on when the business number is the owner\'s cell (the call would loop). ' +
        'Turn it off and use "forward when busy / no answer" instead (see NEW-CLIENT.md).',
    );
  if (!EMAIL_RE.test(c.owner.email)) p(`owner.email "${c.owner.email}" does not look like an email`);
  for (const n of c.owner.alsoTextForUrgent) if (!toE164(n)) p(`owner.alsoTextForUrgent has a bad number "${n}"`);

  for (const day of DAYS) {
    const h = c.hours[day];
    if (h === undefined) {
      p(`hours.${day} is missing (use null for closed)`);
      continue;
    }
    if (h === null) continue;
    try {
      if (hhmmToMinutes(h[0]) >= hhmmToMinutes(h[1])) p(`hours.${day}: opening time must be before closing time`);
    } catch (e) {
      p(`hours.${day}: ${(e as Error).message}`);
    }
  }

  if (!c.serviceArea.description.trim()) p('serviceArea.description is empty');
  if (!c.serviceArea.cities.length) p('serviceArea.cities must list at least one city');
  for (const z of c.serviceArea.zipCodes ?? []) if (!/^\d{5}$/.test(z)) p(`serviceArea.zipCodes has a bad ZIP "${z}"`);
  if (!c.services.offered.length) p('services.offered must list at least one service');

  if (!c.greeting.trim()) p('greeting is empty');
  if (c.greeting.length > 300) p('greeting is too long; keep it under 300 characters');

  for (const f of c.faqs) if (!f.question.trim() || !f.answer.trim()) p('every FAQ needs a question and an answer');

  for (const m of [...c.urgent.noAcUrgentMonths, ...c.urgent.noHeatUrgentMonths])
    if (!Number.isInteger(m) || m < 1 || m > 12) p(`urgent months must be 1-12 (got ${m})`);

  if (c.textBack.enabled && !c.textBack.message.trim()) p('textBack.message is empty');
  if (c.textBack.message.length > 320) p('textBack.message is too long (over 2 text segments)');

  if (c.booking.googleCalendar.enabled)
    p('booking.googleCalendar.enabled is true, but calendar sync is not built yet (planned for v2). Set it to false.');

  try {
    const start = hhmmToMinutes(c.customerTextHours.start);
    const end = hhmmToMinutes(c.customerTextHours.end);
    if (start >= end) p('customerTextHours: start must be before end');
    if (start < 8 * 60 || end > 21 * 60) p('customerTextHours must stay between 08:00 and 21:00 (texting people at night is not allowed)');
  } catch (e) {
    p(`customerTextHours: ${(e as Error).message}`);
  }

  if (c.reviews.enabled) {
    if (!c.reviews.googleReviewUrl) p('reviews.enabled is true, but reviews.googleReviewUrl (the Google review link) is missing');
    else if (!isHttpsUrl(c.reviews.googleReviewUrl)) p('reviews.googleReviewUrl must be a full link starting with https://');
  }
  const rd = c.reviews.reminderAfterDays;
  if (!Number.isInteger(rd) || rd < 1 || rd > 14) p('reviews.reminderAfterDays must be a whole number from 1 to 14');

  const days = c.leadFollowUp.followUpDays;
  if (days.length > MAX_FOLLOW_UPS) p(`leadFollowUp.followUpDays can have at most ${MAX_FOLLOW_UPS} follow-ups`);
  if (days.some((d) => !Number.isInteger(d) || d < 1 || d > 60)) p('leadFollowUp.followUpDays must be whole numbers from 1 to 60');
  if (days.some((d, i) => i > 0 && d <= days[i - 1]!)) p('leadFollowUp.followUpDays must go up, like [1, 3, 7]');
  if (c.leadFollowUp.thankYouUrl !== undefined && !isHttpsUrl(c.leadFollowUp.thankYouUrl))
    p('leadFollowUp.thankYouUrl must be a full link starting with https://');

  if (!c.ai.enabled && !c.textBack.enabled) p('ai.enabled and textBack.enabled are both off; the client would get nothing');

  return problems;
}

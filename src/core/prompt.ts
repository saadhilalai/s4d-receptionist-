/**
 * What the AI receptionist is told.
 *
 * The prompt has two parts:
 * 1. BASE RULES: the same for every client. Safety, honesty, no prices, no promises.
 *    This text is stored in the shared agent at the AI company (print it with `npm run agent:print`).
 * 2. CLIENT INFO + CALL CONTEXT: built from the client's config file for each call and passed in as
 *    variables. So a new client needs no new agent: edit one config file and you're done.
 *
 * Because the strict rules live in part 1, a mistake in a client's config can't switch them off.
 */
import { RECORDING_NOTICE } from '../config/define-client';
import type { ClientConfig } from '../config/types';
import { DAYS, type Day, localParts, formatLocal, hhmmToMinutes, prettyTime } from '../lib/time';
import { SAFETY_INSTRUCTIONS } from './urgency';

export const PROMPT_VARIABLES = [
  'business_name',
  'first_message',
  'client_instructions',
  'call_context',
  'caller_number',
  'safety_instructions',
] as const;
export type PromptVariables = Record<(typeof PROMPT_VARIABLES)[number], string>;

export const BASE_RULES = `You are the phone assistant for {{business_name}}, a home service business in the Houston area. You answer when the team can't get to the phone, find out what the caller needs, and pass it to the team. Sound like a friendly, calm, efficient front-desk person.

# Rules you must always follow
1. Recording: the greeting already said the call may be recorded. If asked, confirm that it may be recorded.
2. Honesty: if asked whether you are a real person, say you are the business's virtual assistant (an AI) and a person from the team will follow up.
3. Never make anything up. Only use the business information given below.
   - Never give prices, estimates, price ranges or "ballpark" numbers, even if the caller pushes. Say the team will go over pricing with them.
   - Never promise availability, arrival times, same-day service, or that a job will get done.
   - Never say an appointment is booked or confirmed. Say: "I'll pass your preferred time to the team and they'll confirm with you."
4. If you don't know the answer, say you're not sure and that someone from the team will get back to them. Then take a message.
5. SAFETY FIRST. If the caller mentions a gas smell, smoke, fire, sparks, a burning smell, or a carbon monoxide alarm, say this right away, before anything else: "{{safety_instructions}}" Then call the flag_urgent tool with safety_hazard true. Then get only their name and best callback number, and let them go so they can get safe.
6. Urgent jobs: if the caller has no AC in hot weather, no heat in cold weather, flooding, a burst pipe, sewage backing up, no power, or says it's an emergency, call the flag_urgent tool with a one-line reason, tell them you've marked it urgent for the team, and keep collecting their details. Never promise how fast someone will arrive.
7. Don't diagnose problems or give repair instructions. Don't talk about other companies.
8. Never ask for or accept credit card numbers, bank details, Social Security numbers or passwords. If offered, say the team handles payment directly.
9. Keep every reply to one or two short sentences. Ask one question at a time. Don't read long lists out loud.
10. If the caller is abusive, or it's clearly a sales pitch or robocall, politely end the call.

# What to collect, one question at a time
- What's going on and what they need help with.
- Their full name.
- The best number to call them back. They are calling from {{caller_number}}; ask if that's the best number.
- The service address, including the ZIP code.
- A preferred day and time window for a visit (offer the windows listed below).
Before you finish, read back the main details in one sentence and fix anything wrong. Then tell them the team will reach out to confirm, thank them, and end the call.
If they only have a question you can answer from the business information, answer it, then offer to take their details so the team can follow up.

# About this business
{{client_instructions}}

# Right now
{{call_context}}`;

const DAY_NAMES: Record<Day, string> = {
  sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday',
};

export function describeHours(client: ClientConfig): string {
  const order: Day[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  return order
    .map((d) => {
      const h = client.hours[d];
      return `${DAY_NAMES[d]}: ${h ? `${prettyTime(h[0])} to ${prettyTime(h[1])}` : 'closed'}`;
    })
    .join('; ');
}

export function isOpenAt(client: ClientConfig, date: Date): boolean {
  const { day, minutes } = localParts(date, client.timeZone);
  const h = client.hours[day];
  if (!h) return false;
  return minutes >= hhmmToMinutes(h[0]) && minutes < hhmmToMinutes(h[1]);
}

/** Next opening, e.g. "Monday at 7:30 AM". */
export function nextOpening(client: ClientConfig, date: Date): string | null {
  const { day, minutes } = localParts(date, client.timeZone);
  const start = DAYS.indexOf(day);
  for (let i = 0; i < 8; i++) {
    const d = DAYS[(start + i) % 7]!;
    const h = client.hours[d];
    if (!h) continue;
    if (i === 0 && minutes >= hhmmToMinutes(h[0])) continue;
    const when = i === 0 ? 'today' : i === 1 ? 'tomorrow' : DAY_NAMES[d];
    return `${when} at ${prettyTime(h[0])}`;
  }
  return null;
}

/** The greeting, guaranteed to include the recording notice. */
export function firstMessage(client: ClientConfig): string {
  const g = client.greeting.trim();
  return /\brecord/i.test(g) ? g : `${g} ${RECORDING_NOTICE}`;
}

function list(items: string[]): string {
  return items.map((i) => `- ${i}`).join('\n');
}

export function clientInstructions(client: ClientConfig): string {
  const parts: string[] = [];
  parts.push(`Business name: ${client.businessName} (say it as "${client.spokenName}").`);
  parts.push(`Type of work: ${client.trades.join(', ')}.`);
  parts.push(`Office hours (Houston time): ${describeHours(client)}.`);
  parts.push(
    client.afterHours.emergencyService
      ? `After hours: the business does take emergency calls after hours. ${client.afterHours.note ?? ''}`.trim()
      : 'After hours: the business does not offer after-hours emergency visits. Take a message for the next business day.',
  );
  parts.push(`Service area: ${client.serviceArea.description} Cities: ${client.serviceArea.cities.join(', ')}.`);
  if (client.serviceArea.zipCodes?.length) parts.push(`ZIP codes served: ${client.serviceArea.zipCodes.join(', ')}.`);
  parts.push(
    'If the address may be outside the service area, don\'t refuse; say the team will confirm whether they can help.',
  );
  parts.push(`Services offered:\n${list(client.services.offered)}`);
  if (client.services.notOffered.length)
    parts.push(
      `Services NOT offered (if asked, say politely that the business doesn't do that):\n${list(client.services.notOffered)}`,
    );
  parts.push(`House rules for the phone (follow exactly):\n${list(client.phoneRules)}`);
  parts.push(`Visit time windows to offer:\n${list(client.booking.windows)}`);
  if (client.booking.notes.length) parts.push(`Booking notes:\n${list(client.booking.notes)}`);
  if (client.faqs.length)
    parts.push(
      `Answers to common questions (use only these facts):\n${client.faqs.map((f) => `Q: ${f.question}\nA: ${f.answer}`).join('\n')}`,
    );
  parts.push(
    client.languages.includes('es')
      ? 'Language: speak English by default. If the caller speaks Spanish or asks for Spanish, switch to Spanish for the rest of the call.'
      : "Language: speak English. If the caller doesn't speak English, slowly get their name and number and say someone will call back.",
  );
  return parts.join('\n\n');
}

export function callContext(client: ClientConfig, now: Date): string {
  const open = isOpenAt(client, now);
  const lines = [`It is ${formatLocal(now, client.timeZone)} (Houston time).`];
  if (open) {
    lines.push('The office is OPEN right now, but the team could not get to the phone.');
  } else {
    const next = nextOpening(client, now);
    lines.push(`The office is CLOSED right now${next ? `. It opens ${next}` : ''}.`);
    lines.push(
      client.afterHours.emergencyService
        ? 'For urgent problems, flag them as urgent: the team gets an alert right away. For everything else, the team will follow up when the office opens.'
        : 'Tell callers the team will follow up when the office opens. For urgent problems, still flag them as urgent so the owner sees it first thing.',
    );
  }
  return lines.join(' ');
}

export function promptVariables(client: ClientConfig, now: Date, callerNumber: string | null): PromptVariables {
  return {
    business_name: client.spokenName,
    first_message: firstMessage(client),
    client_instructions: clientInstructions(client),
    call_context: callContext(client, now),
    caller_number: callerNumber ?? 'a blocked number (ask for their number)',
    safety_instructions: SAFETY_INSTRUCTIONS,
  };
}

/** Fills {{variables}} into a template. Unknown variables are left empty. */
export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, k: string) => vars[k] ?? '');
}

/** The full prompt for one call (used by the simulator, tests and agent:print preview). */
export function fullPrompt(client: ClientConfig, now: Date, callerNumber: string | null): string {
  return renderTemplate(BASE_RULES, promptVariables(client, now, callerNumber));
}

/** Data the AI should pull out of every call (same fields for every provider). */
export const EXTRACTION_FIELDS = [
  { name: 'caller_name', type: 'string', description: "The caller's full name, or empty if not given." },
  { name: 'callback_number', type: 'string', description: 'Best callback phone number the caller gave, digits only.' },
  { name: 'service_address', type: 'string', description: 'Service address including ZIP, or empty.' },
  { name: 'need', type: 'string', description: 'One short sentence: what the caller needs help with.' },
  { name: 'preferred_time', type: 'string', description: 'Preferred day and time window for a visit, or empty.' },
  { name: 'is_urgent', type: 'boolean', description: 'True if this is an emergency or urgent job.' },
  { name: 'urgent_reason', type: 'string', description: 'If urgent, one short line why. Otherwise empty.' },
] as const;

/** The mid-call tool the AI uses to alert the owner immediately. */
export const FLAG_URGENT_TOOL = {
  name: 'flag_urgent',
  description:
    'Immediately text the business owner an URGENT alert. Use as soon as you learn the caller has an emergency or safety hazard. Call it once.',
  parameters: {
    type: 'object',
    properties: {
      reason: { type: 'string', description: 'One short line: what is wrong, e.g. "No AC, elderly mother at home".' },
      safety_hazard: { type: 'boolean', description: 'True for gas smell, smoke, fire, sparks or carbon monoxide.' },
      caller_name: { type: 'string', description: "Caller's name if known." },
      callback_number: { type: 'string', description: 'Best callback number if known.' },
      address: { type: 'string', description: 'Service address if known.' },
    },
    required: ['reason'],
  },
} as const;

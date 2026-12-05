/**
 * A full fake day for the demo client: 5 answered calls, 2 missed calls and 1 urgent call,
 * plus the text messages that follow. All names and numbers are made up (555-01XX numbers).
 */
import type { LoggedEmail } from '../src/adapters/email';
import type { LoggedSms } from '../src/adapters/sms/log';
import type { CallRecord } from '../src/store/types';
import { type CallScenario, Simulator } from './simulator';

export interface DemoEvent {
  at: string; // ISO time
  kind: 'call' | 'text' | 'owner_text';
  title: string;
  call?: CallRecord;
  transcript?: Array<{ role: string; text: string }>;
  ownerTexts: LoggedSms[];
  ownerEmails: LoggedEmail[];
  callerTexts: LoggedSms[];
}

export interface DemoDayResult {
  sim: Simulator;
  events: DemoEvent[];
  calls: CallRecord[];
}

/** Houston is UTC-5 in July. */
const at = (hhmm: string) => new Date(`2026-07-14T${hhmm}:00-05:00`);

/** When the demo day starts (7 AM Houston time). */
export const DEMO_DAY_START = at('07:00');

type Step =
  | { time: string; title: string; call: CallScenario; refName?: string }
  | { time: string; title: string; text: { from: string; body: string } }
  | { time: string; title: string; ownerText: (refs: Record<string, string>) => string };

const STEPS: Step[] = [
  {
    time: '07:42',
    title: 'Call: AC making a grinding noise',
    refName: 'maria',
    call: {
      from: '+18325550111',
      callerLines: [
        "Hi, my AC is making a loud grinding noise but it's still cooling. Do you work on all brands?",
        'Maria Gonzalez',
        'Yes, that number is fine.',
        '2417 Sample Street, Houston 77008',
        'Thursday morning works',
      ],
    },
  },
  {
    time: '09:15',
    title: 'Call: asks for a price on a new system',
    call: {
      from: '+12815550122',
      callerLines: [
        'How much does a new AC system cost? Do you charge for estimates?',
        "I'd like a quote for replacing our whole system, it's about 20 years old.",
        'James Carter',
        'Yeah, this number is good.',
        '908 Example Lane, Cypress 77429',
        'Friday afternoon',
      ],
    },
  },
  {
    time: '10:30',
    title: 'Call: hangs up during the greeting (MISSED)',
    refName: 'missed1',
    call: { from: '+13465550133', callerLines: [] },
  },
  {
    time: '10:34',
    title: 'Text back from the missed caller',
    text: {
      from: '+13465550133',
      body: 'Hi yes, our AC is leaking water inside by the closet. Can someone come look at it this week?',
    },
  },
  {
    time: '11:05',
    title: 'Call: AC out, 92 degrees inside, elderly mother (URGENT)',
    call: {
      from: '+17135550144',
      callerLines: [
        "My AC went out completely and it's 92 degrees inside. My elderly mother lives with me.",
        'Linda Nguyen',
        'Yes.',
        '5530 Placeholder Drive, Houston 77096',
        'As soon as possible today please.',
      ],
    },
  },
  {
    time: '13:20',
    title: 'Call: new thermostat, out in Katy',
    call: {
      from: '+18325550155',
      callerLines: [
        'I need a new smart thermostat installed. Do you come out to Katy?',
        'Robert Kim',
        'No, please call my cell, 832-555-0156.',
        '77 Demo Court, Katy 77494',
        'Next Monday afternoon',
      ],
    },
  },
  {
    time: '14:45',
    title: 'Call: hangs up during the greeting (MISSED)',
    call: { from: '+12815550166', callerLines: [] },
  },
  {
    time: '14:47',
    title: 'Missed caller texts STOP',
    text: { from: '+12815550166', body: 'STOP' },
  },
  {
    time: '16:10',
    title: 'Call: maintenance tune-up, asks if it is a real person',
    call: {
      from: '+17135550177',
      callerLines: [
        "I'd like to schedule a maintenance tune-up. Are you a real person?",
        'Patricia Brown',
        'Sure, that works.',
        '1600 Fictional Avenue, Bellaire 77401',
        'Saturday morning',
      ],
    },
  },
  {
    time: '18:40',
    title: 'Call after hours: asks for a service the business does not offer',
    call: {
      from: '+13465550188',
      callerLines: [
        "Do you do electrical panel work? I also need my ductwork checked, the upstairs rooms don't cool well.",
        'Daniel Ortiz',
        'Yes.',
        '42 Example Bend, Spring 77373',
        'Wednesday morning',
      ],
    },
  },
  {
    time: '18:55',
    title: 'Owner texts BOOKED for the first call',
    ownerText: (refs) => `BOOKED ${refs.maria}`,
  },
  {
    time: '19:02',
    title: 'Owner texts CALLED for the missed caller who texted back',
    ownerText: (refs) => `called ${refs.missed1}`,
  },
];

export async function runDemoDay(sim = new Simulator({ now: DEMO_DAY_START })): Promise<DemoDayResult> {
  const client = sim.client('demo-heating-air');
  const events: DemoEvent[] = [];
  const refs: Record<string, string> = {};

  for (const step of STEPS) {
    sim.clock.set(at(step.time));
    const startedAt = sim.clock.now().toISOString();
    const smsBefore = sim.sms.outbox.length;
    const emailBefore = sim.email.outbox.length;
    let call: CallRecord | undefined;
    let transcript: DemoEvent['transcript'];
    let kind: DemoEvent['kind'];

    if ('call' in step) {
      kind = 'call';
      const run = await sim.call({ ...step.call, clientId: client.id });
      call = run.call;
      transcript = run.transcript;
      if (step.refName) refs[step.refName] = run.call.ref;
    } else if ('text' in step) {
      kind = 'text';
      await sim.text(step.text.from, step.text.body, client.id);
    } else {
      kind = 'owner_text';
      await sim.text(client.owner.cellPhone, step.ownerText(refs), client.id);
    }

    const newSms = sim.sms.outbox.slice(smsBefore);
    events.push({
      at: startedAt,
      kind,
      title: step.title,
      call,
      transcript,
      ownerTexts: newSms.filter((m) => m.to === client.owner.cellPhone),
      callerTexts: newSms.filter((m) => m.to !== client.owner.cellPhone),
      ownerEmails: sim.email.outbox.slice(emailBefore),
    });
  }

  const calls = await sim.store.listCalls({ clientIds: [client.id], limit: 100 });
  return { sim, events, calls };
}

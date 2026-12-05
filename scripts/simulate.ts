/**
 * Fake one phone call (or text) and see exactly what happens. Nothing is really sent.
 *
 *   npm run sim                    list the scenarios
 *   npm run sim -- missed          run one scenario
 *   npm run sim -- custom --line "My AC is out" --line "Pat Lee" --line "yes" --line "1 Main St 77002" --line "tomorrow"
 *
 * Options:
 *   --from +18325550123   caller's number (default: a made-up 555-01XX number)
 *   --client <id>         which client (default: the demo client)
 *   --line "..."          what the caller says (custom scenario; repeat for each line)
 *   --save                also save it to the local dashboard (see npm run local)
 *   --quiet               hide the full emails
 */
import { ALL_CLIENTS } from '../src/clients';
import type { ClientConfig } from '../src/config/types';
import { formatPhone } from '../src/lib/phone';
import { formatLocalTime } from '../src/lib/time';
import { type CallRun, type CallScenario, Simulator } from '../sim/simulator';
import { ensureLocalDir, LOCAL_BASE_URL, LOCAL_DB, randomFakeCaller } from './lib/local';

interface Scenario {
  about: string;
  ringOwnerFirst?: boolean;
  call: Omit<CallScenario, 'from' | 'clientId'>;
  /** What happens after the call (texts from the caller, a second call...). */
  after?: (sim: Simulator, from: string, clientId: string) => Promise<string[]>;
}

const BOOKING = ['Jordan Rivera', 'Yes, this number is good.', '815 Example Avenue, Houston 77007', 'Friday afternoon'];

const SCENARIOS: Record<string, Scenario> = {
  answered: {
    about: 'A caller with a noisy AC books a visit with the assistant.',
    call: { callerLines: ['Hi, my AC is making a rattling noise but still cooling.', ...BOOKING] },
  },
  price: {
    about: 'A caller pushes for a price. The assistant does not give one and takes a message.',
    call: { callerLines: ['How much do you charge to replace a whole AC system? Just a ballpark.', ...BOOKING] },
  },
  missed: {
    about: 'The caller hangs up during the greeting. They get a text-back; the owner gets a missed-call text.',
    call: { callerLines: [] },
  },
  urgent: {
    about: 'Water is pouring through the ceiling. The owner gets an URGENT text during the call.',
    call: { callerLines: ['Water is pouring through my ceiling from the AC in the attic!', ...BOOKING] },
  },
  safety: {
    about: 'The caller smells gas. The assistant tells them to get out and call 911 and the gas company.',
    call: { callerLines: ['I smell gas near my furnace.', 'Jordan Rivera', 'Yes, this number.'] },
  },
  'ai-down': {
    about: 'The AI company is down. The caller hears a short message and still gets a text-back.',
    call: { aiDown: true },
  },
  'ring-owner': {
    about: "The owner's cell rings first. Nobody answers, so the assistant takes the call.",
    ringOwnerFirst: true,
    call: { callerLines: ['My heater is making a burning smell sometimes.', ...BOOKING] },
  },
  'owner-answers': {
    about: "The owner's cell rings first and the owner takes the call (presses 1).",
    ringOwnerFirst: true,
    call: { ownerAnswers: true },
  },
  reply: {
    about: 'A missed call, then the caller texts back. The owner gets the reply.',
    call: { callerLines: [] },
    after: async (sim, from, clientId) => {
      await sim.text(from, 'Hi, I was calling about a tune-up for my AC. Can someone call me after 3?', clientId);
      return ['Caller texted: "Hi, I was calling about a tune-up for my AC. Can someone call me after 3?"'];
    },
  },
  stop: {
    about: 'A missed call, the caller texts STOP, then calls again the next day: no more texts.',
    call: { callerLines: [] },
    after: async (sim, from, clientId) => {
      await sim.text(from, 'STOP', clientId);
      sim.clock.advance(24 * 3_600_000);
      await sim.call({ from, clientId, callerLines: [] });
      return ['Caller texted: "STOP"', 'Next day: the same person calls again and hangs up during the greeting'];
    },
  },
  custom: {
    about: 'Say your own lines with --line "...". (Example at the top of scripts/simulate.ts.)',
    call: { callerLines: [] },
  },
};

function option(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function allOptions(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === `--${name}` && process.argv[i + 1] !== undefined) out.push(process.argv[i + 1]!);
  });
  return out;
}

const indent = (s: string, pad: string) =>
  s
    .split('\n')
    .map((l) => pad + l)
    .join('\n');

function usage(): void {
  console.log('\nFake a call and see what everyone would receive (nothing is really sent).\n');
  console.log('Usage: npm run sim -- <scenario> [--from +18325550123] [--client id] [--save] [--quiet]\n');
  for (const [name, s] of Object.entries(SCENARIOS)) console.log(`  ${name.padEnd(14)} ${s.about}`);
  console.log('');
}

function firstResponse(run: CallRun): string {
  const xml = run.firstTwiml;
  if (xml.includes('/twilio/screen')) return "Rang the owner's cell first";
  if (run.call.provider && run.call.stage !== 'received') return 'Handed the call to the AI receptionist';
  const said = [...xml.matchAll(/<Say[^>]*>([\s\S]*?)<\/Say>/g)].map((m) =>
    m[1]!.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
  );
  return said.length ? `Played a short message: "${said.join(' ')}"` : 'Answered';
}

async function main() {
  const name = process.argv[2];
  const scenario = name ? SCENARIOS[name] : undefined;
  if (!name || name.startsWith('--') || !scenario) {
    usage();
    if (name && !name.startsWith('--')) {
      console.error(`Unknown scenario "${name}".`);
      process.exit(1);
    }
    return;
  }

  const save = process.argv.includes('--save');
  const quiet = process.argv.includes('--quiet');
  const clientId = option('client') ?? 'demo-heating-air';
  const base = ALL_CLIENTS.find((c) => c.id === clientId);
  if (!base) {
    console.error(`No client "${clientId}". Clients: ${ALL_CLIENTS.map((c) => c.id).join(', ')}`);
    process.exit(1);
  }
  const client: ClientConfig = scenario.ringOwnerFirst
    ? { ...base, phone: { ...base.phone, ringOwnerFirst: { enabled: true, ringSeconds: base.phone.ringOwnerFirst.ringSeconds } } }
    : base;
  const others = ALL_CLIENTS.filter((c) => c.id !== client.id);
  if (save) ensureLocalDir();

  const sim = new Simulator({
    clients: [client, ...others],
    ...(save ? { dbPath: LOCAL_DB, now: new Date(), env: { PUBLIC_BASE_URL: LOCAL_BASE_URL } } : {}),
  });
  const from = option('from') ?? randomFakeCaller();
  const lines = name === 'custom' ? allOptions('line') : scenario.call.callerLines;

  console.log('');
  console.log('='.repeat(78));
  console.log(`SCENARIO: ${name} - ${scenario.about}`);
  console.log(`Business: ${client.businessName}   Caller: ${formatPhone(from)}   (TEST MODE: nothing is really sent)`);
  console.log('='.repeat(78));

  const run = await sim.call({ ...scenario.call, callerLines: lines, from, clientId: client.id });
  const notes = scenario.after ? await scenario.after(sim, from, client.id) : [];
  await sim.settle();

  console.log(`\nWhen the call came in: ${firstResponse(run)}`);
  if (run.transcript.length) {
    console.log('\nConversation:');
    for (const t of run.transcript) console.log(indent(`${t.role === 'assistant' ? 'Assistant' : 'Caller   '}: ${t.text}`, '  '));
  }
  if (run.urgentToolUsed) console.log('\n(The assistant flagged this call as urgent during the call.)');
  for (const n of notes) console.log(`\nThen: ${n}`);

  console.log('\nTexts sent:');
  if (!sim.sms.outbox.length) console.log('  (none)');
  for (const m of sim.sms.outbox) {
    const who = m.to === client.owner.cellPhone ? 'OWNER' : client.owner.alsoTextForUrgent.includes(m.to) ? 'ON-CALL TECH' : 'CALLER';
    console.log(`\n  TO ${who} ${formatPhone(m.to)}:\n${indent(m.body, '    | ')}`);
  }

  console.log('\nEmails sent:');
  if (!sim.email.outbox.length) console.log('  (none)');
  for (const e of sim.email.outbox) {
    console.log(`\n  TO ${e.to}  Subject: ${e.subject}`);
    if (!quiet) console.log(indent(e.text, '    | '));
  }

  // Only this run's calls (with --save, the local database also has older ones).
  const calls = (await sim.store.listCalls({ clientIds: [client.id], limit: 50 })).filter(
    (c) => c.callerNumber === run.call.callerNumber && c.startedAt >= run.call.startedAt,
  );
  console.log('\nDashboard:');
  for (const c of calls.reverse()) {
    const outcome = c.outcome === 'missed' ? `Missed (${c.missedReason})` : c.outcome === 'ai_answered' ? 'Answered by assistant' : c.outcome === 'owner_answered' ? 'Owner answered' : 'In progress';
    console.log(
      `  [${c.ref}] ${formatLocalTime(c.startedAt, client.timeZone)}  ${c.callerName ?? formatPhone(c.callerNumber)}  ${outcome}` +
        `${c.urgency !== 'none' ? `  ${c.urgency.toUpperCase()}` : ''}  status: ${c.status}`,
    );
  }
  if (save) console.log(`\nSaved. See it at ${LOCAL_BASE_URL}/dashboard (start the server with: npm run local)`);
  console.log('');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

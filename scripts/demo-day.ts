/**
 * npm run demo:day
 * Runs a full fake day for "Demo Heating & Air (example business)" and prints everything the owner
 * would receive. Add --quiet to hide the call transcripts, --emails to print every email in full.
 * Nothing is sent anywhere: this uses the simulator.
 */
import { runDemoDay } from '../sim/demo-day';
import { formatPhone } from '../src/lib/phone';
import { formatLocalTime } from '../src/lib/time';

const quiet = process.argv.includes('--quiet');
const allEmails = process.argv.includes('--emails');
const TZ = 'America/Chicago';

const line = (c = '-') => console.log(c.repeat(78));
const indent = (s: string, pad = '    ') => s.split('\n').map((l) => pad + l).join('\n');

async function main() {
  const { sim, events, calls } = await runDemoDay();
  const client = sim.client('demo-heating-air');

  line('=');
  console.log(`FAKE DAY for ${client.businessName}`);
  console.log(`Tuesday, July 14 (Houston time). Owner: ${client.owner.name}, cell ${formatPhone(client.owner.cellPhone)}`);
  console.log('TEST MODE: nothing below was really sent. This is what WOULD be sent.');
  line('=');

  for (const e of events) {
    console.log(`\n${formatLocalTime(e.at, TZ).padStart(8)}  ${e.title}`);
    line();
    if (e.call) {
      const c = e.call;
      const outcome =
        c.outcome === 'missed' ? `MISSED (${c.missedReason})` : c.outcome === 'ai_answered' ? 'Answered by the assistant' : String(c.outcome);
      console.log(`    Caller ${formatPhone(c.callerNumber)}  ->  ${outcome}${c.urgency !== 'none' ? `  [${c.urgency.toUpperCase()}]` : ''}`);
      if (!quiet && e.transcript?.length) {
        console.log('    Conversation:');
        for (const t of e.transcript) console.log(indent(`${t.role === 'assistant' ? 'Assistant' : 'Caller   '}: ${t.text}`, '      '));
      }
    }
    for (const m of e.callerTexts) console.log(`\n    TEXT TO CALLER ${formatPhone(m.to)}:\n${indent(m.body, '      | ')}`);
    for (const m of e.ownerTexts) console.log(`\n    TEXT TO OWNER:\n${indent(m.body, '      | ')}`);
    for (const em of e.ownerEmails) console.log(`\n    EMAIL TO OWNER (${em.to}):\n      Subject: ${em.subject}`);
  }

  const urgent = calls.filter((c) => c.urgency !== 'none');
  const answered = calls.filter((c) => c.outcome === 'ai_answered' && c.urgency === 'none');
  const missed = calls.filter((c) => c.outcome === 'missed');
  const ownerTexts = sim.ownerTexts();
  const callerTexts = sim.sms.outbox.filter((m) => m.to !== client.owner.cellPhone);
  const withStop = callerTexts.filter((m) => m.body.includes('Reply STOP to opt out')).length;

  console.log('');
  line('=');
  console.log('END OF DAY');
  line('=');
  console.log(
    `Calls:            ${calls.length}  (${answered.length} answered, ${urgent.length} urgent - answered and owner alerted at once, ${missed.length} missed)`,
  );
  console.log(`Texts to owner:   ${ownerTexts.length}`);
  console.log(`Emails to owner:  ${sim.ownerEmails().length}`);
  console.log(
    `Texts to callers: ${callerTexts.length}  (all include the business name; ${withStop} include "Reply STOP to opt out"; the other is the STOP confirmation, which by carrier rules must not)`,
  );
  console.log('\nDashboard view:');
  for (const c of [...calls].reverse()) {
    const who = (c.callerName ?? formatPhone(c.callerNumber)).padEnd(18);
    const kind = (c.outcome === 'missed' ? 'Missed' : 'Answered').padEnd(9);
    const urgentTag = c.urgency !== 'none' ? 'URGENT ' : '       ';
    console.log(`  ${formatLocalTime(c.startedAt, TZ).padStart(8)}  [${c.ref}]  ${who} ${kind} ${urgentTag} status: ${c.status}`);
  }

  const sample = allEmails ? sim.ownerEmails() : sim.ownerEmails().filter((e) => e.subject.startsWith('URGENT')).slice(0, 1);
  for (const em of sample) {
    console.log('');
    line();
    console.log(`EMAIL: ${em.subject}`);
    line();
    console.log(em.text);
  }
  console.log('\nTo click through this day in the dashboard: npm run demo:dashboard');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

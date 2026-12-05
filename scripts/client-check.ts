/**
 * Checks every client config file and explains any problem in plain English.
 *
 *   npm run client:check               check all clients
 *   npm run client:check -- <id>       check one client and preview what callers and the owner will see
 *
 * Exits with an error if a client has a problem, so a broken client never gets deployed by accident.
 */
import { ALL_CLIENTS } from '../src/clients';
import { validateClient } from '../src/config/define-client';
import type { ClientConfig } from '../src/config/types';
import { smsSegments, textBackMessage } from '../src/core/messages';
import { clientInstructions, describeHours, firstMessage } from '../src/core/prompt';
import { formatPhone } from '../src/lib/phone';
import { clientPasswordEnvName } from '../src/settings';

/** Leftovers from the template, or made-up details that must be real for a paying client. */
export function clientWarnings(c: ClientConfig): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const text = JSON.stringify(c);
  if (/FILL IN|__CLIENT_ID__|__BUSINESS_NAME__/.test(text)) errors.push('Still has "FILL IN" placeholders from the template.');
  const isDemo = c.id.startsWith('demo-');
  const numbers = [c.phone.twilioNumber, c.phone.businessNumber, c.owner.cellPhone, ...c.owner.alsoTextForUrgent];
  if (!isDemo && numbers.some((n) => /^\+1\d{3}555\d{4}$/.test(n))) {
    warnings.push('Uses a made-up 555 phone number. Replace it with the real number before going live.');
  }
  if (!isDemo && /@example\.(com|org|net)$/i.test(c.owner.email)) {
    warnings.push('The owner email is a made-up example.com address.');
  }
  if (!isDemo && !c.phone.messagingServiceSid) {
    warnings.push(
      'No texting registration yet (phone.messagingServiceSid). Until it is added, this client\'s texts are held back; the owner still gets emails.',
    );
  }
  if (!c.faqs.length) warnings.push('No FAQs yet. Adding the 3-5 questions callers ask most makes the assistant more helpful.');
  if (!c.active) warnings.push('This client is paused (active: false): callers hear a short message. No assistant, no texts, no alerts.');
  return { errors, warnings };
}

function forwardingCodes(c: ClientConfig): string[] {
  const n = c.phone.twilioNumber.replace(/^\+/, ''); // 1 + 10 digits
  const ten = n.slice(1);
  return [
    `AT&T or T-Mobile cell:  dial **61*${n}**20#  (no answer, after 20 seconds)`,
    `                        dial **67*${n}#       (busy)`,
    `                        dial **62*${n}#       (phone off / no signal)`,
    `Verizon cell:           dial *71${ten}  (busy or no answer)`,
    'Office line or VoIP:    set "forward when busy / no answer" in the phone company\'s website or app',
  ];
}

function preview(c: ClientConfig): void {
  const line = () => console.log('-'.repeat(78));
  const tb = textBackMessage(c);
  console.log('');
  line();
  console.log(`PREVIEW: ${c.businessName}`);
  line();
  console.log(`Callers dial:           ${formatPhone(c.phone.businessNumber)} (their usual number, forwarded to the assistant)`);
  console.log(`Assistant's number:     ${formatPhone(c.phone.twilioNumber)} (Twilio)`);
  console.log(`Owner gets texts at:    ${formatPhone(c.owner.cellPhone)}   emails at: ${c.owner.email}`);
  console.log(`Ring owner first:       ${c.phone.ringOwnerFirst.enabled ? `yes, ${c.phone.ringOwnerFirst.ringSeconds} seconds` : 'no'}`);
  console.log(`AI receptionist:        ${c.ai.enabled ? 'on' : 'off (text-back only)'}   Missed-call text-back: ${c.textBack.enabled ? 'on' : 'off'}`);
  console.log(`Owner dashboard login:  set the secret ${clientPasswordEnvName(c.id)} (optional)`);
  console.log(`\nHours: ${describeHours(c)}`);
  console.log(`\nThe assistant says first:\n  "${firstMessage(c)}"`);
  console.log(`\nMissed-call text (${smsSegments(tb)} text segment${smsSegments(tb) === 1 ? '' : 's'}):\n  "${tb}"`);
  console.log('\nWhat the assistant is told about this business:');
  console.log(
    clientInstructions(c)
      .split('\n')
      .map((l) => `  ${l}`)
      .join('\n'),
  );
  console.log('\nCall forwarding codes to send the owner (confirm with their phone company; codes vary):');
  for (const l of forwardingCodes(c)) console.log(`  ${l}`);
  console.log('');
}

function main() {
  const onlyId = process.argv.slice(2).find((a) => !a.startsWith('--'));
  const clients = onlyId ? ALL_CLIENTS.filter((c) => c.id === onlyId) : ALL_CLIENTS;
  if (onlyId && !clients.length) {
    console.error(`\nNo client "${onlyId}". Clients: ${ALL_CLIENTS.map((c) => c.id).join(', ')}\n`);
    process.exit(1);
  }

  // Duplicate ids or Twilio numbers across clients.
  const shared: Record<string, string[]> = {};
  const seenIds = new Map<string, number>();
  const seenNumbers = new Map<string, string>();
  for (const c of ALL_CLIENTS) {
    seenIds.set(c.id, (seenIds.get(c.id) ?? 0) + 1);
    const other = seenNumbers.get(c.phone.twilioNumber);
    if (other) (shared[c.id] ??= []).push(`Uses the same Twilio number as "${other}".`);
    else seenNumbers.set(c.phone.twilioNumber, c.id);
  }

  let failed = 0;
  console.log('');
  for (const c of clients) {
    const problems = [...validateClient(c), ...(shared[c.id] ?? [])];
    if ((seenIds.get(c.id) ?? 0) > 1) problems.push(`The id "${c.id}" is used by more than one client.`);
    const { errors, warnings } = clientWarnings(c);
    problems.push(...errors);
    if (problems.length) failed++;
    console.log(`${problems.length ? 'PROBLEM' : 'OK     '}  ${c.id}  (${c.businessName})`);
    for (const p of problems) console.log(`         - ${p}`);
    for (const w of warnings) console.log(`         ! ${w}`);
  }
  console.log(`\n${clients.length} client(s) checked, ${failed} with problems.`);
  if (onlyId && clients[0]) preview(clients[0]);
  else console.log('Tip: npm run client:check -- <id>  shows a preview of one client.\n');
  if (failed) process.exit(1);
}

main();

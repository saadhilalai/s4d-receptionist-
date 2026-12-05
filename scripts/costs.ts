/**
 * npm run costs                 -> cost and profit per client at 100, 300 and 600 call minutes
 * npm run costs -- 450 1000     -> the same, for any minutes you like
 * Estimates only. If prices change, edit scripts/lib/costs-model.ts and run this again.
 */
import {
  AI_PROVIDER_ESTIMATES,
  breakEvenMinutes,
  CAREFUL,
  LIKELY,
  monthlyCost,
  ONE_TIME,
  OUR_PRICING,
  setupProfit,
} from './lib/costs-model';

const args = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => Number.isFinite(n) && n >= 0);
const minutesList = args.length ? args : [100, 300, 600];
const money = (n: number) => `$${n.toFixed(2)}`;

console.log(
  `\nNever Miss a Job: estimated cost per client per month (we charge $${OUR_PRICING.monthlyPrice}/month + $${OUR_PRICING.setupFee} setup)`,
);
console.log('ESTIMATES ONLY. Check current prices before quoting.\n');

const rows: Array<[string, (m: number) => string]> = [
  ['Twilio phone number', (m) => money(monthlyCost(m).phoneNumber)],
  ['Twilio call minutes', (m) => money(monthlyCost(m).callMinutes)],
  ['AI receptionist (Retell)', (m) => money(monthlyCost(m).ai)],
  ['Texts', (m) => money(monthlyCost(m).texts)],
  ['Texting registration', (m) => money(monthlyCost(m).textingRegistration)],
  ['Hosting + email share', (m) => money(monthlyCost(m).hostingAndEmail)],
  ['TOTAL COST (careful)', (m) => money(monthlyCost(m).total)],
  [`Card fees on $${OUR_PRICING.monthlyPrice}`, (m) => money(monthlyCost(m).cardFees)],
  ['PROFIT (careful)', (m) => money(monthlyCost(m).profit)],
  ['Profit margin', (m) => `${monthlyCost(m).marginPercent}%`],
  ['Likely cost', (m) => money(monthlyCost(m, LIKELY).total)],
  ['Likely profit', (m) => money(monthlyCost(m, LIKELY).profit)],
];

const labelWidth = 26;
const colWidth = 11;
console.log('Call minutes per month'.padEnd(labelWidth) + minutesList.map((m) => String(m).padStart(colWidth)).join(''));
console.log('-'.repeat(labelWidth + colWidth * minutesList.length));
for (const [label, fn] of rows) {
  console.log(label.padEnd(labelWidth) + minutesList.map((m) => fn(m).padStart(colWidth)).join(''));
}

console.log(
  `\nSetup fee: $${OUR_PRICING.setupFee} minus $${ONE_TIME.a2pBrandRegistration.toFixed(2)} brand registration, ` +
    `$${ONE_TIME.a2pCampaignVetting.toFixed(2)} campaign review and card fees = about ${money(setupProfit())} kept (before your time).`,
);
console.log(
  `Break-even: a client would need about ${breakEvenMinutes(CAREFUL).toLocaleString('en-US')} call minutes a month (careful prices) before you lose money.`,
);
console.log('\nAI receptionist cost per minute, by company (estimates):');
for (const p of AI_PROVIDER_ESTIMATES) {
  console.log(`  ${p.provider.padEnd(22)} typical ${p.typical.padEnd(24)} plan with $${p.planWith.toFixed(2)}   monthly plan: ${p.monthlyPlan}`);
}
console.log(
  '\nAssumptions: every minute is answered by the AI; about 1.5 text segments per call minute; texting campaign $10/month (can be $1.50).',
);
console.log('Ringing the owner first adds about $0.014 per minute of ringing. Edit scripts/lib/costs-model.ts to change any number.\n');

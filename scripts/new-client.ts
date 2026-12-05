/**
 * Adds a new client in one step:
 *
 *   npm run client:new -- "Acme Plumbing"
 *   npm run client:new -- "Acme Plumbing" --id acme-plumbing
 *
 * It copies src/clients/_template.ts to src/clients/<id>.ts and adds it to src/clients/index.ts.
 * Then you fill in the new file and run:  npm run client:check -- <id>
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientPasswordEnvName } from '../src/settings';
import { addToIndex, businessNameProblems, isValidClientId, renderClientFile, slugify } from './lib/client-files';

const CLIENTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'clients');

function fail(msg: string): never {
  console.error(`\n${msg}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const idFlag = args.indexOf('--id');
const explicitId = idFlag >= 0 ? args[idFlag + 1] : undefined;
const businessName = args.filter((a, i) => !a.startsWith('--') && (idFlag < 0 || i !== idFlag + 1)).join(' ').trim();

if (!businessName) fail('Usage: npm run client:new -- "Business Name"   (optional: --id business-name)');
const nameProblems = businessNameProblems(businessName);
if (nameProblems.length) fail(nameProblems.join('\n'));

const id = explicitId ?? slugify(businessName);
if (!isValidClientId(id)) fail(`"${id}" can't be used as an id. Use lowercase letters, numbers and dashes, e.g. --id acme-plumbing`);

const file = join(CLIENTS_DIR, `${id}.ts`);
if (existsSync(file)) fail(`src/clients/${id}.ts already exists. Pick another name or --id.`);

const template = readFileSync(join(CLIENTS_DIR, '_template.ts'), 'utf8');
const indexPath = join(CLIENTS_DIR, 'index.ts');
let newIndex: string;
try {
  newIndex = addToIndex(readFileSync(indexPath, 'utf8'), id);
} catch (e) {
  fail((e as Error).message);
}
writeFileSync(file, renderClientFile(template, id, businessName));
writeFileSync(indexPath, newIndex);

console.log(`
Created src/clients/${id}.ts for "${businessName}" and added it to the client list.

Next steps:
  1. Open src/clients/${id}.ts and fill in every line marked FILL IN
     (hours, service area, services, phone rules, owner's cell and email, Twilio number).
  2. Check it:            npm run client:check -- ${id}
  3. Try it with no phone: npm run sim -- answered --client ${id}
  4. Optional owner login: npx wrangler secret put ${clientPasswordEnvName(id)}
  5. Go live:             npm run cf:deploy, then follow NEW-CLIENT.md (Twilio number + call forwarding).
`);

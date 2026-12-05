/**
 * Prints the settings for the ONE shared AI receptionist you create at the AI company.
 * It only prints. It does not contact anyone or create anything.
 *
 *   npm run agent:print                          Retell (the default)
 *   npm run agent:print -- elevenlabs            or: vapi
 *   npm run agent:print -- --client <id>         also show the full prompt one client's callers get
 *
 * Every client shares this one agent. Each call passes that client's details in as variables
 * ({{client_instructions}}, {{call_context}}, ...), so a new client never needs a new agent.
 */
import { createVoiceAdapters } from '../src/adapters/voice';
import { ALL_CLIENTS } from '../src/clients';
import type { VoiceProviderName } from '../src/config/types';
import { BASE_RULES, fullPrompt, PROMPT_VARIABLES } from '../src/core/prompt';
import { loadSettings } from '../src/settings';

const args = process.argv.slice(2);
const provider = (args.find((a) => ['retell', 'vapi', 'elevenlabs'].includes(a)) ?? 'retell') as Exclude<VoiceProviderName, 'fake'>;
const clientFlag = args.indexOf('--client');
const clientId = clientFlag >= 0 ? args[clientFlag + 1] : undefined;

const base = (process.env.PUBLIC_BASE_URL || 'https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev').replace(/\/+$/, '');
const token = 'YOUR_VOICE_WEBHOOK_TOKEN';
const urls = {
  eventsUrl: `${base}/voice/${provider}/events?token=${token}`,
  toolUrl: `${base}/voice/${provider}/tool?token=${token}`,
};

const adapters = createVoiceAdapters(loadSettings({ TEST_MODE: 'true' }));
const line = (c = '-') => console.log(c.repeat(78));

line('=');
console.log(`Shared AI receptionist settings for: ${provider.toUpperCase()}`);
console.log('This only prints. Nothing is created. Replace YOUR_VOICE_WEBHOOK_TOKEN with your real token.');
line('=');
console.log('\nWebhook addresses (the AI company calls these):');
console.log(`  Call ended / summary:   ${urls.eventsUrl}`);
console.log(`  Urgent alert tool:      ${urls.toolUrl}`);
console.log('\nVariables every call fills in:');
console.log(`  ${PROMPT_VARIABLES.map((v) => `{{${v}}}`).join('  ')}`);
console.log('\nAgent settings (JSON):');
console.log(JSON.stringify(adapters[provider].agentSpec(urls), null, 2));
console.log('\nThe base prompt (same for every client; already included above):');
line();
console.log(BASE_RULES);
line();

if (clientId) {
  const client = ALL_CLIENTS.find((c) => c.id === clientId);
  if (!client) {
    console.error(`\nNo client "${clientId}". Clients: ${ALL_CLIENTS.map((c) => c.id).join(', ')}`);
    process.exit(1);
  }
  console.log(`\nFULL PROMPT for a call to ${client.businessName} right now, caller (832) 555-0100:`);
  line();
  console.log(fullPrompt(client, new Date(), '(832) 555-0100'));
  line();
}
console.log('\nStep-by-step setup: SETUP.md, section "Create the AI receptionist".\n');

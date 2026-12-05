# Which AI voice company, and why

**Short answer: Retell AI is the default.** ElevenLabs Agents and Vapi are both built in as backups, and switching is one setting. Prices were checked in December 2026 and will change, so check the pricing pages linked at the bottom before you quote anyone.

## What we compared

All three cost about the same per minute. The real differences are monthly plans, how many calls can run at the same time, and how much work each new client is.

| | **Retell AI (default)** | ElevenLabs Agents | Vapi |
|---|---|---|---|
| **Voice quality** | Very good. It can also use ElevenLabs voices, for a little more per minute. | The best. ElevenLabs makes the voices other companies rent. | Very good. You choose the voice company, often ElevenLabs. |
| **Works with our own Twilio numbers** | Yes. Twilio hands the call to Retell, and Retell charges nothing extra for this. | Yes. Our app registers each call with ElevenLabs, which sends back the connection details. | Yes, the same way as Retell. |
| **AI cost per minute** | About $0.08 to $0.13: $0.055 voice engine + $0.015 to $0.04 voice + $0.013 to $0.032 AI brain | About $0.08 to $0.10: $0.08 + a cheap AI brain (under $0.01) | About $0.08 to $0.13: $0.05 Vapi fee + about $0.01 listening + $0.008 to $0.045 AI brain + $0.015 to $0.024 voice |
| **Monthly plan** | None. Pay as you go, with $10 of free credit to start. | Yes. In practice Creator at $22/month (275 minutes included, and you can buy more), up to Pro at $99/month (1,238 minutes). The included minutes are really prepaid minutes at the same $0.08. | None, with $5 of free credit. Optional support packages start at $29/month. |
| **Calls at the same time** (shared by ALL our clients) | 20 included. Each extra line is $8/month. | 10 on Creator, 20 on Pro. Calls over the limit cost double ($0.16/minute). | 4 included. Each extra line is $10/month, or 10 lines with the $29/month package. |
| **Setting up a new client** | Nothing to do at Retell. One shared assistant gets each client's details at the start of every call. | Same: one shared assistant. | Same idea, but Vapi asks our app which assistant to use at the start of every call, which is one more moving part. |
| **Built for** | Phone receptionists and call centers | Voice assistants of every kind: phone, websites, apps | Developers who want to control every piece |

## Why Retell, in plain English

1. **It's built for exactly this job.** Retell is made for AI phone calls for businesses. It pulls out the caller's name, number, address, need, preferred time and "is this urgent?" for us after every call, with no extra work.
2. **No monthly plan.** We pay only for the minutes used. That's ideal with 1 client, and still fine with 30.
3. **20 calls at the same time, included.** All our clients share one account, so this is what matters on a busy morning when several clients get calls at once. ElevenLabs and Vapi start lower, and charge for more.
4. **We keep our own phone numbers.** The numbers live in our Twilio account, not Retell's. If we ever switch AI companies, no client has to change anything.
5. **A new client takes no setup at Retell.** Each client's details go into the call automatically, from that client's file.
6. **Secure.** Retell signs every call result it sends us, so nobody can fake one.

## What's not perfect about Retell

- **The very best voices are ElevenLabs'.** Retell can use ElevenLabs voices. Our default settings use one, for $0.04 a minute instead of $0.015. If a prospect cares a lot about the voice, test both.
- **Very long instructions cost more.** Retell bills extra minutes when the assistant's instructions plus the conversation get very long (over about 3,000 words). Ours are well under that. Keep each client's FAQ answers short.
- **Very short calls are billed as 10 seconds.** Hang-ups during the greeting cost about 2 cents each. That's fine.

## Why not the others (for now)

- **ElevenLabs Agents:** it has the best voice, but you need a monthly plan, and the number of calls at the same time depends on the plan. Pick it if voice quality becomes the main selling point.
- **Vapi:** it's the most flexible, but it has more settings and more moving parts, and only 4 calls at the same time without paying extra. It's a good choice for a developer who wants full control. For us it's just more to look after.

## How to switch

The rest of the system doesn't care which company answers. Twilio numbers, text-backs, owner texts and emails, urgent alerts and the dashboard all work the same way.

**Switch every client:**

1. Create the shared assistant at the new company. To print its settings, run `npm run agent:print -- elevenlabs` or `npm run agent:print -- vapi`.
2. Add that company's keys as secrets. Their names are in [.env.example](.env.example), under "Only if VOICE_PROVIDER=...". Example:

   ```bash
   npx wrangler secret put ELEVENLABS_API_KEY
   ```

3. In `wrangler.toml`, change `VOICE_PROVIDER = "retell"` to `"elevenlabs"` or `"vapi"`.
4. Run `npm run check`, then `npm run cf:deploy`. Make a test call.

**Switch one client only** (for example, to try ElevenLabs's voice with one customer): in that client's file, set

```ts
ai: { enabled: true, provider: 'elevenlabs' },
```

That company's keys must still be added as secrets (step 2 above).

**Give one client its own voice:** create a second assistant at the AI company with a different voice. Then put its id in the client's file: `ai: { enabled: true, agentId: 'agent_...' }`.

The automatic checks (`npm test`) include tests for all three companies' messages, so a switch doesn't break anything silently.

## Sources (checked December 2026)

- Retell AI pricing: <https://www.retellai.com/pricing>
- Retell with our own Twilio numbers: <https://docs.retellai.com/deploy/custom-telephony>
- Retell signed webhooks: <https://docs.retellai.com/features/secure-webhook>
- ElevenLabs Agents pricing: <https://elevenlabs.io/pricing/agents>
- Vapi pricing: <https://vapi.ai/pricing>

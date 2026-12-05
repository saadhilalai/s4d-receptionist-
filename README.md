# Never Miss a Job (S4D)

An AI receptionist and missed-call text-back service for Houston home service businesses: HVAC, plumbers, roofers and electricians.

**Status: finished and tested in test mode. Not live yet.** Everything runs on your computer with fake calls, fake texts and fake emails. Nothing reaches a real person until you follow [SETUP.md](SETUP.md) and switch test mode off on purpose.

## What it does

1. **Answers calls 24/7.** A natural-sounding AI assistant answers as the business's assistant and says near the start that the call may be recorded. It answers common questions using only the business's own information. It takes the caller's name, number, address and what they need, plus a preferred day and time for a visit.
2. **Texts back missed callers.** If a call isn't answered, the caller gets a text within seconds: *"Hi, this is [Business]. Sorry we missed your call. How can we help? Reply here or we'll call you back shortly. Reply STOP to opt out."*
3. **Sends the owner a summary.** After every call or missed call, the owner gets a short text and an email: who called, their number, what they need, the visit time they asked for, and a link to the transcript.
4. **Flags emergencies.** No AC in summer, no heat in winter, flooding, a gas smell, sparks: the owner gets an "URGENT" text right away. For a gas smell, fire or sparks, the assistant first tells the caller to get safe and call 911 or the gas company.
5. **Simple dashboard.** A password-protected web page that lists every call and missed call, with transcripts, summaries and a status for each: new, called back or booked.

Booking in this version: the assistant collects a preferred day and time, and the owner confirms it with the customer. Google Calendar sync is planned for later, behind a setting that is off.

## Try it in 5 minutes (no accounts needed)

You need Node.js version 22 or newer (free, from [nodejs.org](https://nodejs.org)). Then, in this folder, run:

```bash
npm install
```

```bash
npm test
```

```bash
npm run demo:day
```

```bash
npm run demo:dashboard
```

- `npm test` runs every automatic check. They should all pass.
- `npm run demo:day` plays a full fake day for the demo business: 5 answered calls, 2 missed calls and 1 urgent call. It prints every text and email the owner would get.
- `npm run demo:dashboard` opens that same day in the dashboard at <http://localhost:8787/dashboard>. Password: `demo-password-123`.
- `npm run sim -- missed` fakes a single call. Other calls to try include `answered`, `price`, `urgent`, `safety`, `reply` and `stop`. See them all with `npm run sim -- --help`.

## Commands

| Command | What it does |
|---|---|
| `npm test` | Runs every automatic check |
| `npm run check` | Runs the checks, plus a check of every client file. Run it before every deploy. |
| `npm run demo:day` | Plays a fake day for the demo business and prints what the owner gets |
| `npm run demo:dashboard` | Shows the same fake day in the dashboard on your computer |
| `npm run sim -- <call>` | Fakes one call: `missed`, `urgent`, `safety`, `stop` and more |
| `npm run local` | Runs the app on your computer with an empty database. Add calls with `npm run sim -- missed --save`. |
| `npm run client:new -- "Business Name"` | Starts a file for a new client |
| `npm run client:check` | Checks client files for mistakes. Add `-- <client-id>` for a preview of one client. |
| `npm run agent:print` | Prints the settings for the shared AI receptionist at Retell |
| `npm run costs` | Shows the cost and profit per client. You can pass your own minutes: `npm run costs -- 450 1000` |
| `npm run cf:deploy` | Puts the app on Cloudflare |
| `npm run cf:migrate` | Creates or updates the database tables on Cloudflare |

## Guides

| Read this | When |
|---|---|
| [SETUP.md](SETUP.md) | Which accounts to create, what they cost, and how to go live, step by step |
| [NEW-CLIENT.md](NEW-CLIENT.md) | Adding a new business in under 30 minutes, including call forwarding |
| [COSTS.md](COSTS.md) | What each client costs per month, and your profit at $297/month + $495 setup |
| [DEMO.md](DEMO.md) | Setting up a demo number prospects can call |
| [VOICE-AI-CHOICE.md](VOICE-AI-CHOICE.md) | Why Retell AI is the voice, and how to switch |

## How it works

```
Customer dials the business's normal number
        |
        |  not answered or busy? the phone company forwards the call
        v
Twilio number for this business ---> our app on Cloudflare
                                          |
                                          v
                              AI receptionist (Retell)
                                          |
                    call ends: transcript and details come back
                                          |
                                          v
              owner gets a text + email; the dashboard is updated
              caller gets a text-back if the call was missed
```

Each client is one file in `src/clients/`, holding their hours, services, phone rules, owner contact details and so on. All clients share one AI assistant, which gets each client's details at the start of every call. That is why a new client takes minutes, not days.

## Rules built in

- The assistant never makes up prices, availability or promises. If it isn't sure, it takes a message for the owner.
- It says near the start of every call that the call may be recorded.
- Texts only go to people who called or texted the business in the last 30 days, and to the owner. Every text includes the business name and "Reply STOP to opt out." STOP really works, and START undoes it.
- It keeps as little personal data as possible. Call records are deleted after 90 days (you can change this). Phone numbers that opted out are stored scrambled, not as numbers.
- No secrets in the code. [.env.example](.env.example) holds placeholder names only.

## Before texting goes live (important)

- **Texting registration (A2P 10DLC).** US phone carriers require every business that sends texts from a normal 10-digit number to register first, through Twilio. Until a client is registered, the app holds that client's texts. Calls, emails and the dashboard still work, and urgent alerts go out by email instead. See [SETUP.md, step 7](SETUP.md#step-7-texting-registration-a2p-10dlc).
- **Quick lawyer check.** Before any real texts go out, we will do a quick check with a lawyer on Texas texting rules. Texas changed them in September 2025. See [SETUP.md, step 8](SETUP.md#step-8-quick-lawyer-check-on-texas-texting-rules).

## Folder map

```
src/clients/     one file per client business (the only place you edit for a new client)
src/config/      what a client file can contain, and the checks for mistakes
src/core/        the rules: emergency words, the assistant's instructions, text and email wording
src/services/    what happens on each call and each text
src/adapters/    plugs for outside companies: Twilio, Retell / Vapi / ElevenLabs, Resend
src/routes/      the dashboard
src/store/       the database
migrations/      the database tables
sim/             the simulator: fake Twilio, fake AI, fake texts
scripts/         the npm run commands
test/            the automatic checks
```

Client files hold owners' phone numbers and emails, so keep this repository private.

# Setup: accounts, costs and going live

This guide takes you from "it works on my computer" to "real customers are calling it". It is written so you can follow it without being a programmer: copy each command exactly, one at a time. Plan about half a day for steps 0 to 6, spread over a couple of sessions. Adding each business afterwards is in [NEW-CLIENT.md](NEW-CLIENT.md).

> **Two things must happen before any real texts go out:**
> 1. **Texting registration (A2P 10DLC) with Twilio, for every client.** US carriers block texts from businesses that aren't registered. See [step 7](#step-7-texting-registration-a2p-10dlc).
> 2. **A quick lawyer check on Texas texting rules.** Texas changed its rules in September 2025. See [step 8](#step-8-quick-lawyer-check-on-texas-texting-rules).
>
> You can do steps 0 to 6 without sending a single real text. The app stays in **test mode** until you switch it off on purpose. In test mode texts and emails are only recorded, never sent, and calls go to a fake receptionist.

## How the pieces fit together

- **Twilio** gives each client a phone number. The client's real number forwards to it when they don't pick up. Twilio also sends the texts.
- **Cloudflare** runs our app (the part that decides what happens on each call), stores the call records and shows the dashboard.
- **Retell AI** is the voice that answers the phone.
- **Resend** sends the owner emails.

## Accounts you need (and what they cost)

| Account | What it's for | Cost | Needed at |
|---|---|---|---|
| **Cloudflare** (you already have one) | Runs the app, the database and the dashboard | Free to start. Switch to the **Workers Paid plan, $5/month**, before real clients: the free plan allows very little computing time per request. | Step 2 |
| **Twilio** | Phone numbers, call forwarding, texts | Pay as you go. **$20 to upgrade** from the free trial (it becomes credit). Each local number **$1.15/month**. Calls about **$0.0085/minute**. Texts about **$0.0083** each plus carrier fees. Texting registration per client: **$4.50 + $15 one time, then $1.50 to $10/month**. | Step 3 |
| **Retell AI** | The AI voice that answers | Pay as you go, about **$0.08 to $0.13/minute**. **$10 free credit** to start. No monthly fee. | Step 5 |
| **Resend** | Owner emails | **Free** up to 3,000 emails a month (100 a day). Then $20/month. | Step 4 |
| **A domain name** (you likely have one on Cloudflare) | The "from" address of owner emails, like alerts@yourdomain.com | About $10 to $15 a year if you need one | Step 4 |
| **A lawyer** (one short review) | Texas texting rules | Ask for a quote | Step 8 |

You do **not** need ElevenLabs or Vapi accounts. They are backups only; see [VOICE-AI-CHOICE.md](VOICE-AI-CHOICE.md). For cost per client and profit, see [COSTS.md](COSTS.md).

---

## Step 0: Try it on your computer (free, 15 minutes)

1. Install **Node.js** version 22 or newer from <https://nodejs.org> (the "LTS" download).
2. Get this code onto your computer. On GitHub, click **Code**, then **Download ZIP**, and unzip it. (If you use git, clone it.)
3. Open a terminal in that folder. On a Mac: open the Terminal app, type `cd `, drag the folder onto the window, press Enter. On Windows: open the folder, click the address bar, type `powershell`, press Enter.
4. Run these one at a time:

```bash
npm install
```

```bash
npm test
```

```bash
npm run demo:day
```

Every test should pass. The demo day prints the texts and emails an owner would get during a fake day.

---

## Step 1: Make your passwords and secret codes

You need one password you can type, and two long random codes. Keep all three in your password manager.

- **DASHBOARD_PASSWORD:** your dashboard login. A long passphrase, at least 12 characters. Four random words works well.
- **DASHBOARD_SESSION_SECRET:** a random code that keeps logins safe.
- **VOICE_WEBHOOK_TOKEN:** a random code that proves call results really come from Retell.

To make each random code, run this command once for each and copy what it prints:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Never put these, or any other key, in the code, in `wrangler.toml`, in a chat or in an email. They only go into Cloudflare (as shown below) and your password manager.

---

## Step 2: Put the app on Cloudflare (still in test mode)

1. Connect your terminal to your Cloudflare account. A browser window opens; click **Allow**.

   ```bash
   npx wrangler login
   ```

2. Create the database:

   ```bash
   npx wrangler d1 create never-miss-a-job
   ```

   It prints a `database_id` (a long code with dashes). Open `wrangler.toml` in a text editor and replace `00000000-0000-0000-0000-000000000000` with it. Save. If Wrangler asks whether to add the database to your settings for you, answer **No**: the file already has the right block.

3. Create the tables in the database (answer **yes** if asked):

   ```bash
   npm run cf:migrate
   ```

4. Upload the app:

   ```bash
   npm run cf:deploy
   ```

   If asked to choose a `workers.dev` subdomain, pick any name, like `s4d`. At the end it prints your app's address, something like `https://never-miss-a-job.s4d.workers.dev`. Copy it.

5. In `wrangler.toml`, set `PUBLIC_BASE_URL` to that address, with no slash at the end. Then upload again:

   ```bash
   npm run cf:deploy
   ```

6. Add your three secrets from step 1. Each command asks you to paste the value:

   ```bash
   npx wrangler secret put DASHBOARD_PASSWORD
   ```

   ```bash
   npx wrangler secret put DASHBOARD_SESSION_SECRET
   ```

   ```bash
   npx wrangler secret put VOICE_WEBHOOK_TOKEN
   ```

7. **Check it.** In your browser, open your address with `/health` at the end, for example `https://never-miss-a-job.s4d.workers.dev/health`. You should see `"ok": true` and `"testMode": true`. Then open `/dashboard` and log in with your DASHBOARD_PASSWORD.

8. Before real clients: in the Cloudflare dashboard, go to **Workers & Pages**, then **Plans**, and switch to **Workers Paid** ($5/month).

---

## Step 3: Get a Twilio phone number

1. Sign up at <https://www.twilio.com>. Click **Upgrade** and add a card ($20 minimum, which becomes credit). A trial account can't be used with real customers.
2. Buy a number: **Phone Numbers**, then **Buy a number**. Search for a Houston area code (713, 281, 832 or 346), with **Voice** and **SMS** ticked. It costs $1.15 a month. Your first number can be your demo line; see [DEMO.md](DEMO.md).
3. Click the number you bought, then the **Configure** tab. Fill in these three settings, using your app's address, and save:

   | Setting | Choose | Address |
   |---|---|---|
   | Voice: **A call comes in** | Webhook, HTTP POST | `https://YOUR-ADDRESS/twilio/voice` |
   | Voice: **Call status changes** | HTTP POST | `https://YOUR-ADDRESS/twilio/status` |
   | Messaging: **A message comes in** | Webhook, HTTP POST | `https://YOUR-ADDRESS/twilio/sms` |

   The address must be exactly the same as `PUBLIC_BASE_URL`, starting with `https://`. The app checks that every request really comes from Twilio, and that check fails if the address is different.

4. Add your Twilio keys as secrets. You'll find the **Account SID** and **Auth Token** on the Twilio Console home page.

   ```bash
   npx wrangler secret put TWILIO_ACCOUNT_SID
   ```

   ```bash
   npx wrangler secret put TWILIO_AUTH_TOKEN
   ```

5. Connect the number to a business. For your first number, make it the demo line: follow [DEMO.md, part 2](DEMO.md#2-create-the-demo-line-file), which puts this number, your cell and your email in `src/clients/s4d-demo-line.ts`. (Don't edit `demo-heating-air.ts`: it must keep its made-up numbers.) Then:

   ```bash
   npm run check
   ```

   ```bash
   npm run cf:deploy
   ```

6. **Test call.** To watch what happens live, run this first (stop it later with Ctrl+C):

   ```bash
   npx wrangler tail
   ```

   Call the number from your cell. In test mode you hear the greeting, then "This is the test mode receptionist..." and the call ends. Nothing is texted. The call appears in the dashboard right away. About 20 to 25 minutes later it's marked as missed, because test mode has no AI to send a summary.

---

## Step 4: Owner emails (Resend)

1. Sign up at <https://resend.com> (free).
2. Go to **Domains**, then **Add domain**, and enter a domain you own. A sub-domain like `mail.yourdomain.com` keeps it separate from your normal email. Resend shows a few DNS records. If your domain is on Cloudflare, Resend can add them for you; otherwise copy them into your domain's DNS settings. Wait until the domain shows **Verified**.
3. Go to **API Keys**, then **Create API key**, with sending access only. Add it as a secret:

   ```bash
   npx wrangler secret put RESEND_API_KEY
   ```

4. In `wrangler.toml`, set the sender to an address on that domain, for example:
   `EMAIL_FROM = "Never Miss a Job <alerts@mail.yourdomain.com>"`

Emails are still only recorded, not sent, until step 6.

---

## Step 5: Create the AI receptionist (Retell)

You create **one** shared assistant at Retell. It serves every client: our app gives it each client's details (name, hours, services, rules, FAQs) at the start of every call. You never create a separate assistant per client.

1. Sign up at <https://www.retellai.com>. You get $10 of free credit.
2. Print the settings for the assistant:

   ```bash
   npm run agent:print
   ```

   In everything it prints, replace `https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev` with your app's address. Replace `YOUR_VOICE_WEBHOOK_TOKEN` with the code from step 1.

3. In Retell, create a new agent and choose **Single Prompt**. Then set:
   - **Name:** Never Miss a Job - shared receptionist
   - **AI model:** GPT 4.1 mini (or a similarly priced model Retell recommends)
   - **Prompt:** paste the base prompt (the text between the two dashed lines in what you printed)
   - **Welcome message:** the AI speaks first, with exactly this text: `{{first_message}}`
   - **Voice:** pick one you like. The default settings use "Adrian", an ElevenLabs voice. Retell's own voices cost less (see [COSTS.md](COSTS.md)).
   - **Language:** Multilingual, so it can speak Spanish
   - **Functions:** add **End Call**. Add a **Custom Function** named `flag_urgent`:
     - URL: your `.../voice/retell/tool?token=...` address
     - Method: POST
     - Description and parameters: copy them from what you printed (the `flag_urgent` part)
     - Make sure **"Payload: args only"** is **off**
   - **Post-call analysis:** add the 7 fields from what you printed, with their descriptions:
     - Text fields: `caller_name`, `callback_number`, `service_address`, `need`, `preferred_time`, `urgent_reason`
     - Boolean (yes/no) field: `is_urgent`
   - **Webhook URL** (in the agent's webhook settings): your `.../voice/retell/events?token=...` address
   - **Call settings:** end the call after 20 seconds of silence; maximum call length 10 minutes

4. Add Retell's keys as secrets.
   - On Retell's **API Keys** page, one key is marked **webhook**. Retell signs the call results it sends us with that key, so use that one.
   - The agent id starts with `agent_`.

   ```bash
   npx wrangler secret put RETELL_API_KEY
   ```

   ```bash
   npx wrangler secret put RETELL_AGENT_ID
   ```

5. **Set how long Retell keeps calls.** Unless you change it, Retell keeps its own copy of every call forever, even after our app deletes it. In the agent's security or data storage settings, set it to 90 days or less, and turn recordings off if no client wants them. After changing it, make one test call and check that the dashboard still shows the transcript and details. If it doesn't, change the setting back.

(A developer can create the same assistant through Retell's API instead: the printed settings include everything needed.)

---

## Step 6: Turn on the real AI (texts still off)

Test with the demo line from step 3. Its owner email is yours, so the emails come to you. In this step texts are still only recorded, so the owner gets URGENT alerts and customer replies by email, the moment they happen.

1. In `wrangler.toml`, change these four lines:

   ```toml
   TEST_MODE = "false"
   VOICE_PROVIDER = "retell"
   SMS_MODE = "log"
   EMAIL_MODE = "live"
   ```

2. Check and upload:

   ```bash
   npm run check
   ```

   ```bash
   npm run cf:deploy
   ```

3. Open `/health`. It should show `"ok": true` and `"setupProblems": []`. If not, it lists what's missing, in plain English.
4. Call your number. The AI answers and talks with you. About a minute after you hang up, you get the owner email and the dashboard shows the transcript. Texts are only recorded, not sent: you can see them in `npx wrangler tail` (look for `sms_logged_not_sent`). Texts to callers also show on the call's page in the dashboard, marked "Not sent: texts are only being recorded".
5. Try the important cases: ask for a price (it won't give one), mention a gas smell (it tells you to get out and call 911), and hang up during the greeting (that's a missed call).

---

## Step 7: Texting registration (A2P 10DLC)

**What it is:** US carriers make every business that texts from a normal 10-digit phone number register first. The system is called "A2P 10DLC". Unregistered texts are blocked. Each client is its own business, so **each client needs its own registration**, done through our Twilio account. Approval usually takes a few days, sometimes 2 to 3 weeks.

**Until a client is approved,** the app holds all of that client's texts, so nothing goes out unregistered. Calls, emails and the dashboard work normally. URGENT alerts and customer replies are emailed to the owner instead of texted. The owner's emails say "Not texted: texting is not switched on for this business yet. Please call them." `npm run client:check` and the `/health` page list clients that are still waiting.

### Once: register S4D

1. In the Twilio Console, open **Trust Hub** and create your **Primary Business Profile**: S4D's legal name, EIN, address, website and a contact person.
2. When Twilio asks, say that S4D sends messages on behalf of its clients. (Twilio calls this an "ISV" or reseller.)

### For each client

You need from the owner: the business's legal name, EIN (tax ID), address, website, and a contact person's name, email and phone.

1. **Trust Hub:** create a **Secondary Customer Profile** for the client business.
2. **Register their brand.** Choose **Low Volume Standard** if they have an EIN ($4.50 one time). Choose **Sole Proprietor** if they don't ($4.50 one time, then $2/month).
3. **Create a Messaging Service** for them: **Messaging**, then **Services**, then **Create**. Name it after the client and add their Twilio number as the sender. Under **Integration**, for incoming messages choose **"Defer to sender's webhook"**, so replies keep coming to our app.
4. **Register a campaign** on that Messaging Service. Choose **Low Volume Mixed** ($15 review, then $1.50/month; up to 2,000 texts a day). Or choose **Customer Care** ($15, then $10/month). Use the draft answers below.
5. **When the campaign is approved:** open the Messaging Service and copy its id, which starts with `MG`. Paste it into the client's file, then check and upload:

   ```ts
   messagingServiceSid: 'MGxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
   ```

   ```bash
   npm run check
   ```

   ```bash
   npm run cf:deploy
   ```

### Draft answers for the campaign form

Change the names and numbers for each client. Every answer must be true: carriers reject campaigns that don't match what is actually sent.

- **Campaign description:** "Customer care texts for [Business], a home service company in Houston. When someone calls [Business] and the call is missed, we send that caller one text asking how we can help. We reply to customers who text us. The business owner receives alerts about new calls on their own phone."
- **How people opt in (message flow):** "Texts only go to people who first contact [Business] by calling or texting its phone number, [number]. A caller whose call is missed gets one reply text. No one is added to a marketing list and no marketing texts are sent. The business owner agreed to receive call alerts when signing up for the service. Anyone can reply STOP to stop texts or HELP for help."
- **Sample messages:**
  1. "Hi, this is [Business]. Sorry we missed your call. How can we help? Reply here or we'll call you back shortly. Reply STOP to opt out."
  2. "[Business]: New call [3KYH] Maria Gonzalez, (832) 555-0111. Need: AC is making a loud grinding noise. Wants a visit: Thursday morning (not confirmed - please confirm with them). Details: [link]. Reply STOP to opt out."
  3. "[Business]: for help, call [business number]. Msg & data rates may apply. Reply STOP to opt out."
- **Opt-out reply:** "[Business]: You're unsubscribed and won't get more texts from us. Reply START to undo."
- **Keywords:** opt-out STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT; opt-in START; help HELP, INFO.
- **Links in messages:** yes (owner alerts link to the dashboard). **Phone numbers in messages:** yes. **Age-gated content / loans:** no.
- **Privacy policy:** the client's website needs one that says mobile numbers are not shared or sold for marketing. Ask the lawyer (step 8) to check the wording.

**STOP really works, twice over.** Our app records the opt-out and never texts that number again for that client. Twilio also blocks texts to anyone who replied STOP, and sends its own confirmation. In the Messaging Service you can edit Twilio's automatic STOP and HELP replies (**Opt-Out Management**) to include the business name.

---

## Step 8: Quick lawyer check on Texas texting rules

Do this **before** switching texting on. This is not legal advice, just a list of questions to bring.

- **Texas SB 140 (in force since September 1, 2025)** changed the Texas telephone solicitation law (Business & Commerce Code, chapter 302) to cover text messages. It also made it easier for people to sue over violations of the Texas telemarketing laws. **Ask:** our texts only answer people who called or texted the business first, and they don't try to sell anything. Are they outside "telephone solicitation"? Does S4D, or each client, need to register with the Texas Secretary of State?
- **Hours:** a missed call at 11 p.m. gets a text at 11 p.m. **Ask:** do calling-hour limits apply to these replies? If yes, we can add quiet hours.
- **Federal rules (TCPA):** **Ask:** is our consent wording enough for a one-time reply to a missed call, and for owner alerts?
- **Call recording:** the assistant says near the start that the call may be recorded. Texas only needs one party's consent. **Ask:** is anything more needed for callers from other states?
- **AI:** the greeting says it's the business's virtual assistant, and it says it's an AI if asked. **Ask:** is that enough?
- **Privacy:** we keep call records for 90 days, then delete them. **Ask:** what should our clients' privacy policy say, and what should our contract with clients say?

Texas sources: [SB 140, as passed](https://capitol.texas.gov/tlodocs/89R/billtext/html/SB00140F.htm) and [Business & Commerce Code chapter 302](https://statutes.capitol.texas.gov/Docs/BC/htm/BC.302.htm).

---

## Step 9: Go live with texting

Tick every box first:

- [ ] The lawyer is happy (step 8).
- [ ] The client's campaign is approved and its `MG...` id is in their file. `npm run client:check` no longer says their texts are held.
- [ ] The owner's real cell and email are in their file. The owner has saved the assistant number in their contacts, for example as "Acme Assistant".
- [ ] Call forwarding is set up and tested ([NEW-CLIENT.md](NEW-CLIENT.md)).

Then, in `wrangler.toml`, set `SMS_MODE = "live"`, and run:

```bash
npm run check
```

```bash
npm run cf:deploy
```

Open `/health`. It should show `"smsMode": "live"`, and `clientsWaitingForTextingRegistration` should be 0, or one lower than before. (It is a count, not names, because anyone can open this page. `npm run client:check` says which clients are waiting.) Then test from your cell:

1. Call and hang up during the greeting: you get the text-back.
2. Reply "Is anyone available tomorrow?": the owner gets your message.
3. Reply STOP: you get one confirmation. Call again and hang up: no more texts. Text START to undo it.

---

## Day to day

- **Watch calls as they happen:**

  ```bash
  npx wrangler tail
  ```

- **Change something** (a client file, a setting): edit it, then run `npm run check` and `npm run cf:deploy`. It's live within a minute.
- **When a new file appears in `migrations/`** (after an update), run `npm run cf:migrate` once.
- **Spending limits.** Twilio and Retell have no "stop at this amount" setting, so the app has its own, for each client: 10 minutes a call, 6 AI calls an hour from one phone number, 40 AI calls an hour and 100 a day, 20 missed-call texts an hour and 50 a day. Past a limit, callers hear a short message, the call is listed on the dashboard, and the owner is told once a day. Change the numbers in `wrangler.toml`. To hear about it too, run `npx wrangler secret put STAFF_ALERT_EMAIL` and paste your email. Also turn off auto-recharge in Twilio, or set a usage trigger there, as a second safety net.
- **Old call records** (names, numbers, addresses, transcripts) are deleted automatically after `DATA_RETENTION_DAYS` (90 days). Set it in `wrangler.toml`.
- **Each month:** compare your Twilio, Retell and Resend bills with [COSTS.md](COSTS.md).

## Keeping it safe

- Secrets live only in Cloudflare (`npx wrangler secret put ...`) and your password manager. Never in code, `wrangler.toml`, chat or email.
- **To change a secret,** run `npx wrangler secret put NAME` again with the new value. Changing `DASHBOARD_SESSION_SECRET` logs everyone out.
- **If a password or key leaks:** change it at the company first (Twilio, Retell or Resend), then put the new one into Cloudflare.
- **Each client can have their own dashboard password** that only shows their calls. See [NEW-CLIENT.md](NEW-CLIENT.md).
- **Keep the GitHub repository private.** Client files hold owners' phone numbers and emails.
- Optional, for extra safety: use your own domain for the app and add a Cloudflare Access rule for the `/dashboard` path only. Twilio and Retell must still be able to reach `/twilio/...` and `/voice/...`, so don't protect those.

## If something goes wrong

| What you see | Likely cause | Fix |
|---|---|---|
| Callers hear "Sorry, we can't take your call right now" | The app couldn't reach Retell | Check `/health` and Retell's status page. The caller still gets a text-back (once texting is live) and the owner is told. |
| Nothing shows in the dashboard after a call; Twilio's log shows error 11200 or 403 | Twilio's addresses don't match `PUBLIC_BASE_URL`, or the Twilio Auth Token secret is wrong | Make both addresses exactly the same (https, no slash at the end). Re-enter `TWILIO_AUTH_TOKEN`. `npx wrangler tail` shows `twilio_signature_invalid`. |
| The AI answered, but no summary arrives and the call ends up as "missed" | Retell can't send results to the app | Check the webhook address and token in Retell (`voice_webhook_bad_token` in `npx wrangler tail`), and that `RETELL_API_KEY` is the key marked webhook (`voice_webhook_bad_signature`) |
| The owner says texts don't arrive, but emails do | Texting not registered yet, or the owner texted STOP | `npm run client:check`. If the owner texted STOP to the assistant number, they text START to turn alerts back on. |
| `/health` shows `setupProblems` | A secret or setting is missing | It says which one, in plain English |

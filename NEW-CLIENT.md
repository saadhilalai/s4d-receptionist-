# Adding a new client (about 30 minutes)

Every client is **one file**: `src/clients/<client-id>.ts`. You never touch any other code. This guide assumes the system is already set up ([SETUP.md](SETUP.md) steps 0 to 6).

| Part | Time |
|---|---|
| 1. Questions for the owner | 10 minutes |
| 2. Buy their Twilio number | 3 minutes |
| 3. Fill in their file | 10 minutes |
| 4. Check it and try it with fake calls | 3 minutes |
| 5. Go live | 2 minutes |
| 6. Forward their calls (with the owner) | 5 minutes |
| 7. Test together | 5 minutes |
| 8. Start their texting registration | 5 minutes to send (approval takes days) |

## 1. Questions for the owner

Send these before your call, or ask them on the phone. Write down their exact words for anything the assistant will repeat to callers.

1. **Business name** as customers know it. How should it sound when said out loud?
2. **Their main business number**, the one on their trucks and website. Is it a cell phone, an office line, or an internet phone system (RingCentral, Google Voice, Spectrum, Comcast...)? Which phone company?
3. **The owner's cell** (for call summaries and URGENT texts) and **email** (for summaries). Should anyone else get URGENT texts too, like an on-call technician?
4. **Office hours** for each day of the week. Do they take **emergency calls at night and on weekends**? Is there an after-hours fee they want callers told about?
5. **Service area:** cities and ZIP codes.
6. **Services** they offer, and common requests they **don't** do.
7. **Phone rules.** For example "We don't quote prices on the phone" (keep this one unless they insist) or "We don't promise same-day visits".
8. The **3 to 5 questions callers ask most**, and the exact answers. For example: "Do you charge for estimates?"
9. **Visit time windows** they offer, for example mornings 8 to 12 and afternoons 12 to 5.
10. **Spanish** as well as English? (Recommended in Houston.)
11. **Should their cell ring first** before the assistant answers? (See part 6.)
12. **For texting registration:** the legal business name, EIN (tax ID), business address, website, and a contact person's name, email and phone.

## 2. Buy their Twilio number

1. In Twilio, go to **Phone Numbers**, then **Buy a number**. Pick their area code (713, 281, 832 or 346), with **Voice** and **SMS**.
2. Click the number, then **Configure**. Set the same three addresses as in [SETUP.md, step 3](SETUP.md#step-3-get-a-twilio-phone-number):
   - **A call comes in:** `https://YOUR-ADDRESS/twilio/voice` (HTTP POST)
   - **Call status changes:** `https://YOUR-ADDRESS/twilio/status` (HTTP POST)
   - **A message comes in:** `https://YOUR-ADDRESS/twilio/sms` (HTTP POST)

## 3. Fill in their file

Create the file. Use their business name:

```bash
npm run client:new -- "Acme Plumbing"
```

This creates `src/clients/acme-plumbing.ts` and adds it to the client list. Open it in a text editor and fill in every line marked **FILL IN** with the owner's answers. Tips:

- **Phone numbers:** a plus sign, 1, then 10 digits: `'+17135551234'`.
- **Hours:** 24-hour clock, like `['07:30', '18:00']`. Use `null` for closed days.
- **Only facts the owner confirmed.** The assistant repeats them to callers, word for word.
- **Keep the "no prices on the phone" rule** unless the owner insists. The assistant never invents prices either way.
- **FAQ answers:** short and plain, one or two sentences each.
- **Leave out `messagingServiceSid`** for now. You add it in part 8, once their texting registration is approved.

## 4. Check it and try it with fake calls

```bash
npm run client:check -- acme-plumbing
```

- Lines marked **PROBLEM** must be fixed.
- Lines starting with **!** are warnings. "No texting registration yet" is normal at this point.
- It also prints a **preview**: the assistant's greeting, the missed-call text, everything the assistant is told about the business, and the **call forwarding codes** for the owner's phone.

Then try fake calls. Nothing is sent: these only print what would happen.

```bash
npm run sim -- answered --client acme-plumbing
```

```bash
npm run sim -- price --client acme-plumbing
```

```bash
npm run sim -- urgent --client acme-plumbing
```

Finally, run every check:

```bash
npm run check
```

## 5. Go live

Optional: give the owner their own dashboard login, which only shows their calls. The name is `DASHBOARD_PASSWORD_` plus their id in capitals, with dashes turned into underscores. `client:check` prints the exact name. Use at least 12 characters and a different password for every client: a short or shared one does not work.

```bash
npx wrangler secret put DASHBOARD_PASSWORD_ACME_PLUMBING
```

Upload:

```bash
npm run cf:deploy
```

Save the new file in GitHub, so it isn't lost. Whoever looks after the code can do this.

```bash
git add src/clients
```

```bash
git commit -m "Add Acme Plumbing"
```

```bash
git push
```

## 6. Forward their calls (with the owner on the phone)

Customers keep calling the number they already know. When the owner doesn't pick up, the call goes to the assistant. There are two ways to set this up.

### Option A (recommended): forward only when they don't answer

Their phone rings as usual. If they don't answer, or they're already on a call, the phone company sends the call to the assistant's number. `npm run client:check -- <id>` prints these codes with the right number already filled in. `NUMBER` below means the assistant's Twilio number: 1 plus 10 digits for AT&T and T-Mobile, 10 digits for Verizon.

| Their phone | Turn on | Turn off |
|---|---|---|
| **AT&T or T-Mobile cell** | No answer: dial `**61*NUMBER**20#` (the 20 is how many seconds it rings first). Busy: dial `**67*NUMBER#`. Phone off or no signal: dial `**62*NUMBER#`. | Dial `##61#`, `##67#` and `##62#` (or `##004#` to turn off all forwarding) |
| **Verizon cell** | Dial `*71` then the 10-digit number (busy or no answer) | Dial `*73` |
| **Office line or internet phone** (RingCentral, Google Voice, Spectrum, Comcast...) | In the phone company's website or app, set "forward when busy or no answer" to the assistant's number | The same place |

Codes can vary by phone plan. If one doesn't work, the owner can call their phone company (611 from a cell) and ask for **"conditional call forwarding, when busy or not answered,"** to the assistant's number.

### Option B: ring the owner first

Use this only if their phone system can only "forward all calls", and **only if the business number isn't the owner's own cell**. It's common for an office line.

1. Forward **all** calls from the business number to the assistant's number.
2. In their file, set `ringOwnerFirst: { enabled: true, ringSeconds: 20 }`. Run `npm run check` and `npm run cf:deploy`.

Every call then rings the owner's cell first. The owner hears "Call for [business]... Press 1 to take it." If they press 1, they're connected. If they don't answer, or their voicemail picks up, the assistant takes the call. Pressing 1 makes sure voicemail can never "answer" by mistake. This costs a little more: about $0.014 a minute while their cell rings ([COSTS.md](COSTS.md)).

`client:check` refuses Option B when the business number is the owner's cell, because the call would loop back to itself.

## 7. Test together

With the owner on the phone:

1. From your cell, call **their business number**. They don't answer. After about 20 to 30 seconds of ringing, the assistant picks up. Ask one of their FAQ questions, then give a test name and address and hang up.
2. Within about a minute, the owner gets the summary email. Once texting is live, they get a text too. Show them the call in the dashboard.
3. Call again and hang up during the greeting. That's a missed call: the owner is told. Once texting is live, you get the text-back.
4. Show the owner how to mark calls. In the dashboard, or by texting the assistant's number "BOOKED" or "CALLED" plus the 4-letter code shown in each alert, for example `BOOKED K7Q2`.
5. Ask them to **save the assistant's number in their contacts**, for example as "Acme Assistant". Their alerts come from it.

## 8. Start their texting registration

Follow [SETUP.md, step 7](SETUP.md#step-7-texting-registration-a2p-10dlc), using the details from question 12. Approval usually takes a few days, sometimes 2 to 3 weeks.

**Until it's approved:**

- Calls, the assistant, the dashboard and emails all work.
- The owner gets everything by **email**. That includes URGENT alerts, which are emailed the moment they happen, and replies from customers.
- No texts go out at all, to callers or to the owner.
- Tell the owner to turn on phone notifications for these emails.

When it's approved, paste the `MG...` id into their file, then run `npm run check` and `npm run cf:deploy`. Texts start right away.

## Later changes

- **Change anything** (hours, FAQs, rules): edit their file, then run `npm run client:check -- <id>` and `npm run cf:deploy`. It's live within a minute.
- **Pause a client** (for example, an unpaid bill): set `active: false`. Callers hear "We can't take your call right now. Please try again later." There's no assistant, no texts and no alerts. The calls still show in the dashboard.
- **Text-back only, no AI:** set `ai: { enabled: false }`.

## Removing a client

1. Set `active: false` and deploy.
2. Ask the owner to turn off call forwarding (the "turn off" codes above).
3. In Twilio, deactivate their texting campaign (this stops the monthly fee) and release their number.
4. Delete their file, and their line in `src/clients/index.ts`. Then run `npm run check` and `npm run cf:deploy`.

Their old call records are deleted automatically after 90 days.

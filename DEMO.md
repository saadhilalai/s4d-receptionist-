# A demo number prospects can call

Give prospects a real phone number. When they call it, they hear the AI receptionist answer for **Demo Heating & Air (example business)**, a made-up Houston HVAC company. While they talk, you get the owner's alerts, so you can show them exactly what a business owner receives.

## What it costs

- **Twilio number:** $1.15 a month.
- **Each demo call:** about $0.14 a minute, so about **$0.45 for a 3-minute call**. 50 demo calls a month is about $22.
- Retell's **$10 free credit** covers your first 70 or so demo minutes.
- Each call is cut off at 10 minutes, so no single call can cost more than about $1.40.

## What you need first

Finish [SETUP.md](SETUP.md) steps 0 to 6: the app on Cloudflare, Twilio, emails, the Retell assistant, and test mode switched off. That takes about half a day, mostly reading. You don't need any real client for the demo line.

## Set up the demo line (about 20 minutes)

### 1. Buy the demo number

In Twilio, buy a Houston number (713, 281, 832 or 346) with Voice and SMS. Set its three addresses exactly as in [SETUP.md, step 3](SETUP.md#step-3-get-a-twilio-phone-number): `/twilio/voice`, `/twilio/status` and `/twilio/sms`.

### 2. Create the demo line file

The demo business lives in `src/clients/demo-heating-air.ts`. Leave that file alone: it uses made-up phone numbers on purpose, and the automatic checks rely on that. Instead, create a small second file that borrows everything from it (hours, services, FAQs, greeting) and adds the real numbers.

First, create the file and add it to the client list:

```bash
npm run client:new -- "Demo Line" --id s4d-demo-line
```

Open `src/clients/s4d-demo-line.ts`, **delete everything in it**, and paste this in:

```ts
/**
 * LIVE DEMO LINE: the made-up "Demo Heating & Air" business on a real Twilio number, so
 * prospects can call it and hear the assistant. The owner emails (and texts) come to you.
 * Everything else (hours, services, FAQs, greeting) comes from demo-heating-air.ts.
 */
import { defineClient } from '../config/define-client';
import demo from './demo-heating-air';

export default defineClient({
  ...demo,
  id: 's4d-demo-line',
  phone: {
    ...demo.phone,
    twilioNumber: '+1XXXXXXXXXX', // FILL IN: the Twilio number you bought for the demo
    businessNumber: '+1XXXXXXXXXX', // FILL IN: S4D's own phone number (the HELP reply points here)
  },
  owner: {
    ...demo.owner,
    name: 'FILL IN: your name',
    cellPhone: '+1XXXXXXXXXX', // FILL IN: your cell
    email: 'FILL IN', // FILL IN: your email
  },
  notes: 'Live demo line for prospects. Made-up business, real phone number.',
});
```

Fill in the four numbers and your name and email. Phone numbers are written as a plus sign, 1, then 10 digits, like `'+17135551234'`. You can delete the `// FILL IN` notes once you're done.

### 3. Check and upload

```bash
npm run client:check -- s4d-demo-line
```

There should be no **PROBLEM** lines. The warning "No texting registration yet" is expected (see "Texts on the demo line" below). Then:

```bash
npm run check
```

```bash
npm run cf:deploy
```

### 4. Call it yourself

Call the demo number from your cell. The assistant answers as Demo Heating and Air. About a minute after you hang up, the owner email arrives in your inbox, and the call shows in the dashboard with its transcript.

## Texts on the demo line

US carriers only allow business texts from a **registered, real** business ([SETUP.md, step 7](SETUP.md#step-7-texting-registration-a2p-10dlc)). Demo Heating & Air is made up, so the demo line can't send real texts under that name. The app handles this for you:

- The demo line's texts are **held**, never sent, even after texting is live for real clients.
- **URGENT alerts come to you by email the moment they happen**, during the call.
- The summary email arrives after every call.
- To show a prospect the missed-call text, open that call in the dashboard. The text the caller would have received is listed there. Or run `npm run demo:day` on your laptop: it prints every text from a fake day.

If you want prospects to receive real texts from the demo line, S4D itself would need to register for texting, with a demo campaign and a demo business name that includes S4D. Ask the lawyer about that during [SETUP.md, step 8](SETUP.md#step-8-quick-lawyer-check-on-texas-texting-rules).

## Giving the number to prospects

Tell them: *"Call this number and pretend you're a customer of an air-conditioning company. Try to stump it."* Things worth trying:

1. **Ask what they do and when they're open.** It answers from the business's details only.
2. **Ask "How much is a new AC?"** It won't give a price. It offers to have the team call back instead.
3. **Say "My AC is out, it's 95 degrees inside and I have a newborn."** It marks the call URGENT. Show them your inbox: the URGENT alert arrives while they're still on the phone.
4. **Say "I smell gas."** It immediately tells them to get out, call 911 and the gas company, and get safe.
5. **Speak Spanish.** It answers in Spanish.
6. **Ask for an appointment.** It takes a preferred day and time and says the team will confirm. It never promises a time.
7. **Hang up during the greeting.** That's a missed call: you get the missed-call email, and the dashboard shows the text-back they would have received.

Then show them the email and the dashboard on your phone: the caller's name, number, address, what they need, and the full transcript.

## Keeping costs in check

- Give the number only to prospects; don't publish it on a website.
- In Twilio and Retell, keep automatic top-ups small, so a prank caller can't run up a big bill.
- Check the dashboard now and then for odd calls.

## Turning it off

- **For a while:** set `active: false` in `src/clients/s4d-demo-line.ts`, then run `npm run check` and `npm run cf:deploy`. Callers hear "We can't take your call right now."
- **For good:** release the number in Twilio (the $1.15 a month stops), delete `src/clients/s4d-demo-line.ts` and its line in `src/clients/index.ts`, then run `npm run check` and `npm run cf:deploy`.

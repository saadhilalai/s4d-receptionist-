# Costs and profit per client

We charge **$297 a month + $495 setup**. This page shows what one client costs us each month, and what's left over.

All numbers are estimates in US dollars, checked in December 2026. Prices change, so check the sources at the bottom before you quote anyone. To recalculate with your own minutes, run:

```bash
npm run costs -- 450 1000
```

## The short answer

- **A typical client costs us about $40 to $60 a month**, at 300 call minutes. **We keep about $228 to $246 of their $297.**
- **Even a very busy client** (600 minutes) costs about $82 to $108, and we keep about $180 to $206.
- **From each $495 setup fee we keep about $461**, after the one-time texting registration fees and card fees.
- **In year one, a typical client brings in about $3,200 after costs** ($228 × 12 months + $461 setup, using the careful numbers).

## Cost per client per month

"Call minutes" are minutes the AI receptionist spends on the phone. A typical call lasts 2 to 3 minutes, so:
- 100 minutes is about 40 calls a month (a quiet business)
- 300 minutes is about 120 calls a month (typical)
- 600 minutes is about 240 calls a month (very busy)

**Careful estimate.** This rounds prices up, and it's what we plan with:

| Call minutes per month | 100 | 300 | 600 |
|---|---:|---:|---:|
| Twilio phone number | $1.15 | $1.15 | $1.15 |
| Twilio call minutes | $1.25 | $3.75 | $7.50 |
| AI receptionist (Retell) | $13.00 | $39.00 | $78.00 |
| Texts | $1.88 | $5.63 | $11.25 |
| Texting registration (monthly) | $10.00 | $10.00 | $10.00 |
| Hosting + email (this client's share) | $0.50 | $0.50 | $0.50 |
| **Total cost** | **$27.78** | **$60.03** | **$108.40** |
| Card fees on the $297 payment | $8.91 | $8.91 | $8.91 |
| **Profit per month** | **$260.31** | **$228.06** | **$179.69** |
| Profit margin | 87.6% | 76.8% | 60.5% |

**Likely.** This uses Retell's normal rate (about $0.10 a minute) and the low-volume texting campaign ($1.50 a month instead of $10):

| Call minutes per month | 100 | 300 | 600 |
|---|---:|---:|---:|
| Total cost | $16.28 | $42.53 | $81.90 |
| **Profit per month** | **$271.81** | **$245.56** | **$206.19** |
| Profit margin | 91.5% | 82.7% | 69.4% |

### What each line is

- **Twilio phone number:** the local number we buy for each client. Their real number forwards to it.
- **Twilio call minutes:** $0.0085 a minute to receive the call, plus $0.004 a minute to hand it to the AI.
- **AI receptionist:** Retell, about $0.08 to $0.13 a minute depending on the voice and AI brain. We plan with $0.13. See [VOICE-AI-CHOICE.md](VOICE-AI-CHOICE.md).
- **Texts:** about $0.0083 per text "segment" (160 characters) plus carrier fees, so we plan with $0.0125. We assume 1.5 segments per call minute: an answered call sends the owner a 3-segment summary, a missed call sends about 4 segments, and urgent alerts and replies add a few more. Incoming texts are charged too.
- **Texting registration:** the carriers' monthly fee for each client's texting campaign: $1.50 (low volume, which fits nearly every small business) or $10 (standard). See [SETUP.md, step 7](SETUP.md#step-7-texting-registration-a2p-10dlc).
- **Hosting + email:** Cloudflare's $5 a month and email, shared across all clients. This is about $0.50 per client until you have about 20 clients. After that, email goes from free to $20 a month, so it's closer to $1 per client.
- **Card fees:** typical card processing (for example Stripe's 2.9% + 30¢) on each $297 payment.

## Setup fee: one time per new client

| | |
|---|---:|
| Setup fee we charge | $495.00 |
| Texting registration: the business's brand (one time) | −$4.50 |
| Texting registration: campaign review (one time) | −$15.00 |
| Card fees on $495 | −$14.66 |
| **We keep** | **$460.84** |

That's before your time: about 30 minutes to set them up (see [NEW-CLIENT.md](NEW-CLIENT.md)), plus about 15 minutes for the texting registration forms.

A client with no tax ID (EIN) registers as a "sole proprietor" instead: the same $4.50 one time, then $2 a month.

## When would a client stop being profitable?

At about **1,714 call minutes a month** (careful prices). That's roughly 690 calls a month, far more than a small home-service business gets. If one ever comes close, charge them more for their extra minutes.

## Our own fixed costs (not per client)

| What | Cost |
|---|---|
| Cloudflare Workers Paid plan | $5/month (already counted in each client's "hosting" share) |
| Resend (owner emails) | Free up to 3,000 emails a month and 100 a day (about 20 clients), then $20/month |
| Demo phone line ([DEMO.md](DEMO.md)) | $1.15/month + about $0.14 per minute when prospects call (about $0.45 per 3-minute demo) |
| Twilio and Retell accounts | No monthly fee; you pay for what you use |
| Domain name for the email sender | You likely have one already (about $10 to $15 a year if not) |

## How to spend less

- **Use the low-volume texting campaign** ($1.50 a month instead of $10). It allows up to 2,000 texts a day, which is plenty for one business.
- **Use one of Retell's own voices** instead of an ElevenLabs voice: $0.015 a minute instead of $0.04. That saves about $7.50 a month at 300 minutes. Listen to both first.
- **Keep calls short.** The assistant is already told to ask one short question at a time. Long client FAQ answers make calls longer.

## Not included above

- Your time, sales costs, and taxes on your income.
- Taxes and fees that Twilio adds to some charges (these vary).
- **Ring the owner first** (optional, see [NEW-CLIENT.md](NEW-CLIENT.md)): Twilio charges about $0.014 a minute while it rings the owner's cell, and for the whole call if the owner takes it. Calls the owner takes have no AI cost.

## Changing the numbers

All prices live in `scripts/lib/costs-model.ts`. Change a price there and run `npm run costs` to see the new table. An automatic check makes sure the table on this page matches the code. If you change a price, update this page and the numbers in `test/unit/costs-and-tools.test.ts` too.

## Sources (checked December 2026)

- Twilio voice prices (number, incoming calls, handing calls to the AI): <https://www.twilio.com/en-us/voice/pricing/us>
- Twilio text prices and carrier fees: <https://www.twilio.com/en-us/sms/pricing/us>
- Texting registration fees: <https://help.twilio.com/articles/1260803965530>
- Retell AI pricing: <https://www.retellai.com/pricing>
- ElevenLabs Agents pricing: <https://elevenlabs.io/pricing/agents>
- Vapi pricing: <https://vapi.ai/pricing>
- Cloudflare Workers pricing: <https://developers.cloudflare.com/workers/platform/pricing/>
- Resend pricing: <https://resend.com/pricing>

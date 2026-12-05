/**
 * Cost model for one client per month. Used by `npm run costs` and COSTS.md.
 * All prices are ESTIMATES in US dollars, checked in late 2026. Prices change: check the
 * providers' pricing pages before quoting anyone. Change the numbers here, then rerun.
 */

export interface PriceSheet {
  label: string;
  /** Twilio local phone number, per month. */
  twilioNumberMonthly: number;
  /** Twilio: receiving a call on a local number, per minute. */
  twilioInboundPerMin: number;
  /** Twilio: connecting the call to the AI company over SIP, per minute. */
  twilioSipPerMin: number;
  /** AI receptionist (voice + speech recognition + AI brain), per minute. */
  aiPerMin: number;
  /** One text "segment" (up to 160 plain characters), including carrier fees. */
  smsPerSegment: number;
  /** About how many text segments each call minute produces (owner summary, text-back, replies). */
  segmentsPerCallMinute: number;
  /** A2P 10DLC texting registration (campaign) fee, per month, per client. */
  a2pCampaignMonthly: number;
  /** This client's share of hosting (Cloudflare) and email (Resend), per month. */
  hostingAndEmailMonthly: number;
}

/** Careful estimate: rounded up, so real bills should come in lower. This is what we plan with. */
export const CAREFUL: PriceSheet = {
  label: 'Careful estimate',
  twilioNumberMonthly: 1.15,
  twilioInboundPerMin: 0.0085,
  twilioSipPerMin: 0.004,
  // Retell: $0.055 voice engine + $0.015-$0.04 voice + $0.013-$0.032 AI model = about $0.08-$0.13.
  aiPerMin: 0.13,
  smsPerSegment: 0.0125, // Twilio about $0.0083 + carrier fees
  // An answered call (about 2.5 minutes) texts the owner a 3-segment summary; a missed call sends
  // 2 texts (about 4 segments); urgent alerts and replies add more (incoming texts cost the same).
  segmentsPerCallMinute: 1.5,
  a2pCampaignMonthly: 10, // $10 standard campaign; can be $1.50 for "low volume mixed"
  hostingAndEmailMonthly: 0.5,
};

/** Likely: what a typical month probably costs with Retell's normal rates and a low-volume campaign. */
export const LIKELY: PriceSheet = {
  ...CAREFUL,
  label: 'Likely',
  aiPerMin: 0.1,
  a2pCampaignMonthly: 1.5,
};

export interface Pricing {
  monthlyPrice: number;
  setupFee: number;
  /** Card processing on each payment, e.g. Stripe 2.9% + $0.30. */
  cardPercent: number;
  cardFixed: number;
}

export const OUR_PRICING: Pricing = { monthlyPrice: 297, setupFee: 495, cardPercent: 0.029, cardFixed: 0.3 };

/** One-time costs to set up a client (texting registration). Covered by the setup fee. */
export const ONE_TIME = {
  a2pBrandRegistration: 4.5,
  a2pCampaignVetting: 15,
};

export interface CostBreakdown {
  minutes: number;
  phoneNumber: number;
  /** Twilio inbound + connecting to the AI. */
  callMinutes: number;
  ai: number;
  texts: number;
  textingRegistration: number;
  hostingAndEmail: number;
  total: number;
  cardFees: number;
  /** Monthly price minus total cost minus card fees. */
  profit: number;
  marginPercent: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function cardFees(amount: number, pricing: Pricing = OUR_PRICING): number {
  return round2(amount * pricing.cardPercent + pricing.cardFixed);
}

export function monthlyCost(minutes: number, p: PriceSheet = CAREFUL, pricing: Pricing = OUR_PRICING): CostBreakdown {
  if (!Number.isFinite(minutes) || minutes < 0) throw new Error('minutes must be 0 or more');
  // Round each line first, so the lines in the table add up exactly to the total shown.
  const parts = {
    phoneNumber: round2(p.twilioNumberMonthly),
    callMinutes: round2(minutes * (p.twilioInboundPerMin + p.twilioSipPerMin)),
    ai: round2(minutes * p.aiPerMin),
    texts: round2(minutes * p.segmentsPerCallMinute * p.smsPerSegment),
    textingRegistration: round2(p.a2pCampaignMonthly),
    hostingAndEmail: round2(p.hostingAndEmailMonthly),
  };
  const total = round2(Object.values(parts).reduce((a, b) => a + b, 0));
  const card = cardFees(pricing.monthlyPrice, pricing);
  const profit = round2(pricing.monthlyPrice - total - card);
  return {
    minutes,
    ...parts,
    total,
    cardFees: card,
    profit,
    marginPercent: Math.round((profit / pricing.monthlyPrice) * 1000) / 10,
  };
}

/** Minutes per month at which this client would stop being profitable. */
export function breakEvenMinutes(p: PriceSheet = CAREFUL, pricing: Pricing = OUR_PRICING): number {
  const fixed = p.twilioNumberMonthly + p.a2pCampaignMonthly + p.hostingAndEmailMonthly + cardFees(pricing.monthlyPrice, pricing);
  const perMin = p.twilioInboundPerMin + p.twilioSipPerMin + p.aiPerMin + p.segmentsPerCallMinute * p.smsPerSegment;
  return Math.floor((pricing.monthlyPrice - fixed) / perMin);
}

/** What is left of the setup fee after one-time registration fees and card fees. */
export function setupProfit(pricing: Pricing = OUR_PRICING): number {
  const oneTime = ONE_TIME.a2pBrandRegistration + ONE_TIME.a2pCampaignVetting;
  return round2(pricing.setupFee - oneTime - cardFees(pricing.setupFee, pricing));
}

/**
 * Rough AI cost per minute for each provider we support (estimates checked December 2026;
 * see VOICE-AI-CHOICE.md). All three land at about the same price per minute; the real
 * differences are monthly plans and how many calls can run at the same time.
 */
export const AI_PROVIDER_ESTIMATES = [
  // $0.055 voice engine + $0.015-$0.04 voice + $0.013-$0.032 AI model. $10 free credit.
  { provider: 'Retell AI (default)', typical: '$0.08-$0.13', planWith: 0.13, monthlyPlan: 'none (pay as you go); 20 calls at once' },
  // $0.08 per minute + a cheap AI model. Plans are prepaid minutes at the same $0.08.
  { provider: 'ElevenLabs Agents', typical: '$0.08-$0.10', planWith: 0.12, monthlyPlan: '$22-$99/mo plan; 10-20 calls at once' },
  // $0.05 Vapi fee + about $0.01 listening + $0.008-$0.045 AI model + $0.015-$0.024 voice.
  { provider: 'Vapi', typical: '$0.08-$0.13', planWith: 0.13, monthlyPlan: 'none; 4 calls at once, +$10/mo per extra' },
];

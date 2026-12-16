/**
 * NEW CLIENT TEMPLATE
 *
 * Easiest way:  npm run client:new -- "Business Name"
 * That copies this file to src/clients/<id>.ts and registers it for you.
 * Then fill in every line marked FILL IN and run:  npm run client:check
 *
 * Tips:
 * - Phone numbers: write them like +17135551234 (plus, 1, then 10 digits).
 * - Times: 24-hour clock, like '07:30' and '18:00'. Use null for closed days.
 * - Only put facts the owner confirmed. The assistant will repeat them to callers.
 */
import { defineClient } from '../config/define-client';

export default defineClient({
  id: '__CLIENT_ID__',
  businessName: '__BUSINESS_NAME__', // FILL IN if different
  // spokenName: 'Acme Heating and Air', // optional: how the assistant should say the name
  trades: ['hvac'], // FILL IN: any of 'hvac', 'plumbing', 'roofing', 'electrical', 'general'
  timeZone: 'America/Chicago',

  phone: {
    twilioNumber: '+17135550000', // FILL IN: the Twilio number you bought for them
    businessNumber: '+17135550000', // FILL IN: their normal business number
    // Ring the owner's cell for 20 seconds before the assistant picks up?
    // Leave false if they use "forward when busy / no answer" with their phone company.
    ringOwnerFirst: { enabled: false, ringSeconds: 20 },
    // After their texting registration (A2P 10DLC) is approved, paste their Messaging Service id:
    // messagingServiceSid: 'MGxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  },

  owner: {
    name: 'FILL IN',
    cellPhone: '+17135550000', // FILL IN: gets call summaries and URGENT texts
    email: 'owner@example.com', // FILL IN: gets call summary emails
    alsoTextForUrgent: [], // optional: on-call tech numbers
  },

  hours: {
    // FILL IN: their real office hours
    mon: ['08:00', '17:00'],
    tue: ['08:00', '17:00'],
    wed: ['08:00', '17:00'],
    thu: ['08:00', '17:00'],
    fri: ['08:00', '17:00'],
    sat: null,
    sun: null,
  },

  afterHours: {
    emergencyService: false, // FILL IN: do they take emergency calls at night/weekends?
    // note: 'Emergency visits after hours have an extra charge.',
  },

  serviceArea: {
    description: 'FILL IN: one sentence, e.g. Houston inside Beltway 8, plus Katy and Cypress.',
    cities: ['Houston'], // FILL IN
    zipCodes: [], // optional
  },

  services: {
    offered: ['FILL IN'], // e.g. 'AC repair', 'water heater replacement'
    notOffered: [], // things people ask for that they DON'T do
  },

  // House rules for the phone. Keep the price rule unless the owner says otherwise.
  phoneRules: [
    "We don't quote prices on the phone. A technician gives a written price on site before any work starts.",
    "We don't promise arrival times on the phone. The office confirms every appointment.",
  ],

  faqs: [
    // { question: 'Do you charge for estimates?', answer: 'Estimates for new systems are free.' },
  ],

  // Optional. If you leave it out, a friendly default is used. A recording notice is added if missing.
  // greeting: "Thanks for calling Acme Plumbing! I'm the virtual assistant. This call may be recorded. How can I help?",

  languages: ['en', 'es'], // remove 'es' if they don't want Spanish

  booking: {
    windows: ['morning (8 AM to noon)', 'afternoon (noon to 5 PM)'],
    notes: [],
    googleCalendar: { enabled: false }, // not built yet; leave false
  },

  urgent: {
    extraKeywords: [], // extra emergency words for this business
  },

  textBack: { enabled: true }, // missed-call text-back

  ai: { enabled: true }, // false = text-back only, no AI receptionist

  // ADD-ON: Review Requests (+$99/month). Remove the // from these lines if they bought it.
  // reviews: {
  //   enabled: true,
  //   googleReviewUrl: 'https://g.page/r/XXXXXXXX/review', // FILL IN: their Google "write a review" link
  //   reminderAfterDays: 3, // one reminder if they haven't tapped the link; never a second
  // },

  // ADD-ON: Lead Follow-Up. Remove the // from these lines if they bought it.
  // leadFollowUp: {
  //   enabled: true,
  //   followUpDays: [1, 3, 7], // days after the lead comes in
  //   // thankYouUrl: 'https://their-website.com/thank-you', // optional page shown after their form is sent
  // },

  // Review requests and lead follow-up texts only go out between these local times (default 8 AM to 8 PM).
  // customerTextHours: { start: '08:00', end: '20:00' },

  notes: '',
});

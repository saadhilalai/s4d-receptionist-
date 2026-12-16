/**
 * DEMO CLIENT. This business is made up. Phone numbers use the 555-01XX range,
 * which is reserved for fiction, and the email uses example.com.
 * Use it for the simulator, the demo day and the prospect demo line.
 */
import { defineClient } from '../config/define-client';

export default defineClient({
  id: 'demo-heating-air',
  businessName: 'Demo Heating & Air (example business)',
  spokenName: 'Demo Heating and Air',
  trades: ['hvac'],
  timeZone: 'America/Chicago',

  phone: {
    // The Twilio number for this client. For the live demo line, put the real Twilio number here.
    twilioNumber: '+17135550100',
    // The business's normal number that customers already know.
    businessNumber: '+17135550101',
    ringOwnerFirst: { enabled: false, ringSeconds: 20 },
  },

  owner: {
    name: 'Sam (demo owner)',
    cellPhone: '+17135550199',
    email: 'owner@example.com',
    alsoTextForUrgent: [],
  },

  hours: {
    mon: ['07:30', '18:00'],
    tue: ['07:30', '18:00'],
    wed: ['07:30', '18:00'],
    thu: ['07:30', '18:00'],
    fri: ['07:30', '18:00'],
    sat: ['08:00', '14:00'],
    sun: null,
  },

  afterHours: {
    emergencyService: true,
    note: 'After-hours emergency visits are available. The team will explain any after-hours charges when they call back.',
  },

  serviceArea: {
    description: 'Houston and nearby suburbs, including Katy, Cypress, Spring, Pearland and Sugar Land.',
    cities: ['Houston', 'Katy', 'Cypress', 'Spring', 'Pearland', 'Sugar Land', 'Bellaire', 'Humble'],
    zipCodes: [],
  },

  services: {
    offered: [
      'AC repair',
      'AC replacement and new installs',
      'heating and furnace repair',
      'heat pumps',
      'maintenance tune-ups',
      'thermostats',
      'duct cleaning and duct repair',
    ],
    notOffered: ['plumbing', 'electrical panel work', 'commercial rooftop units over 25 tons', 'refrigerator repair'],
  },

  phoneRules: [
    "We don't quote prices on the phone. A technician gives a written price on site before any work starts.",
    "We don't promise arrival times on the phone. The office confirms every appointment by phone or text.",
    'If someone asks about financing, say the office can explain the options when they call back.',
  ],

  faqs: [
    {
      question: 'Do you charge for estimates on a new system?',
      answer: 'Estimates for a new AC or heating system are free. The team will set up a time to come out.',
    },
    {
      question: 'Are you licensed and insured?',
      answer: 'Yes, the company is licensed in Texas and fully insured.',
    },
    {
      question: 'What brands do you work on?',
      answer: 'All major brands of central AC, furnaces and heat pumps.',
    },
    {
      question: 'Do you offer maintenance plans?',
      answer: 'Yes, there is a yearly maintenance plan with two tune-ups. The office can explain the details.',
    },
  ],

  greeting:
    "Thanks for calling Demo Heating and Air! I'm the virtual assistant. This call may be recorded. How can I help you today?",

  languages: ['en', 'es'],

  booking: {
    windows: ['morning (8 AM to noon)', 'afternoon (noon to 5 PM)'],
    notes: ['Saturday visits are mornings only.'],
    googleCalendar: { enabled: false },
  },

  urgent: {
    extraKeywords: ['water leaking from the ceiling', 'carbon monoxide alarm'],
    noAcUrgentMonths: [4, 5, 6, 7, 8, 9, 10],
    noHeatUrgentMonths: [11, 12, 1, 2, 3],
  },

  textBack: { enabled: true },

  ai: { enabled: true },

  // Add-on: Review Requests. The link is made up (a real client's comes from their Google Business Profile).
  reviews: {
    enabled: true,
    googleReviewUrl: 'https://g.page/r/EXAMPLE-demo-heating-air/review',
    reminderAfterDays: 3,
  },

  // Add-on: Lead Follow-Up. Follow-ups go out 1, 3 and 7 days after the lead comes in.
  leadFollowUp: {
    enabled: true,
    followUpDays: [1, 3, 7],
  },

  notes: 'Fictional demo business. Safe to show prospects.',
});

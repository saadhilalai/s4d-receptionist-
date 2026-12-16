/**
 * Review request wording.
 *
 * GOOGLE'S RULE: every customer must get the same request. You may not ask how they felt first,
 * send only happy customers to Google, or steer unhappy ones somewhere else ("review gating").
 * So these functions take ONLY the business, the customer's name and the link. They are never
 * given a call, a transcript, a message or anything else that could say how the customer feels,
 * and there is exactly one destination: the business's Google review page.
 * test/unit/review-no-filtering.test.ts fails the build if that ever changes.
 */
import type { ClientConfig } from '../config/types';
import { formatPhone } from '../lib/phone';
import { escapeXml as escapeHtml } from '../lib/xml';
import { compliantSms } from './messages';
import type { Email } from './summary';

/** "Maria Gonzalez" -> "Maria". Falls back to "there" ("Hi there"). */
export function firstName(name: string | null | undefined): string {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? '';
  return /^[\p{L}][\p{L}'-]{0,29}$/u.test(first) ? first : 'there';
}

/** The business's own short link. Tapping it goes through our app (to count the tap), then to Google. */
export function reviewLink(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/$/, '')}/r/${token}`;
}

export function reviewRequestText(client: ClientConfig, customerName: string | null, link: string): string {
  return compliantSms(
    `Hi ${firstName(customerName)}, thanks for choosing ${client.businessName}! Would you leave us a quick Google review? It takes about a minute: ${link}`,
    client.businessName,
  );
}

export function reviewReminderText(client: ClientConfig, customerName: string | null, link: string): string {
  return compliantSms(
    `Hi ${firstName(customerName)}, a quick reminder from ${client.businessName}: if you have a minute, we'd appreciate a Google review: ${link} Thank you!`,
    client.businessName,
  );
}

const NOT_SENT_WHY: Record<string, string> = {
  not_registered: 'texting is not switched on for this business yet',
  opted_out: 'this customer opted out of texts',
  send_failed: 'the text could not be sent',
  invalid_number: 'the phone number is not a valid US number',
};

export function reviewNotSentReason(reason: string | null): string {
  return NOT_SENT_WHY[reason ?? ''] ?? 'the text could not be sent';
}

/** Tells the owner a review request could NOT be texted, with the wording so they can send it themselves. */
export function reviewNotSentEmail(
  client: ClientConfig,
  r: { customerName: string | null; customerPhone: string },
  link: string,
  reason: string,
): Email {
  const who = `${r.customerName ?? 'Customer'}, ${formatPhone(r.customerPhone)}`;
  const why = reviewNotSentReason(reason);
  const wording = reviewRequestText(client, r.customerName, link).replace(/\s*Reply STOP to opt out\.\s*$/i, '');
  const lines = [
    `${client.businessName}: review request NOT texted`,
    '',
    `Customer: ${who}`,
    `Why: ${why}.`,
    '',
    reason === 'opted_out'
      ? 'Nothing was sent, and nothing will be. Please do not text them about this.'
      : 'If you like, you can send it from your own phone. Suggested wording:',
    ...(reason === 'opted_out' ? [] : ['', wording]),
  ];
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1f2933;max-width:560px">
${lines.map((l) => `<p style="margin:0 0 6px">${escapeHtml(l)}</p>`).join('\n')}
<p style="color:#7b8794;font-size:12px">Sent by Never Miss a Job (S4D).</p></body></html>`;
  return { subject: `Review request not texted: ${r.customerName ?? formatPhone(r.customerPhone)} - ${client.businessName}`, text: lines.join('\n'), html };
}

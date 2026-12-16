/** Email forwarding: turning a forwarded lead email into a name, phone, email and message. */
import { describe, expect, it } from 'vitest';
import { htmlToText, parseLeadEmail, parseRawEmail, replyTextOnly } from '../../src/core/inbound-email';

const OWNER = { ignorePhones: ['+17135550100', '(713) 555-0199'], ignoreEmails: ['dana@example.com'] };
const mail = (text: string, over: Partial<{ subject: string; from: string; replyTo: string }> = {}) => ({
  subject: 'Fwd: New lead',
  from: 'Dana Owner <dana@example.com>',
  replyTo: '',
  text,
  ...over,
});

describe('reading a forwarded lead email', () => {
  it('reads labelled fields from a typical website-form notification', () => {
    const lead = parseLeadEmail(
      mail(
        [
          '---------- Forwarded message ---------',
          'From: WordPress <wordpress@demoheatingair.example>',
          'Date: Tue, Jul 14, 2026 at 9:58 AM',
          'Subject: New contact form submission',
          'To: <dana@example.com>',
          '',
          'Name: Sarah Patel',
          'Phone: (281) 555-0177',
          'Email: sarah.patel@example.com',
          'Message: Our furnace is making a banging noise.',
          'It started yesterday.',
          '',
          '--',
          'Dana Owner | Demo Heating & Air | (713) 555-0199',
        ].join('\n'),
      ),
      OWNER,
    );
    expect(lead.name).toBe('Sarah Patel');
    expect(lead.phone).toBe('+12815550177');
    expect(lead.email).toBe('sarah.patel@example.com');
    expect(lead.message).toContain('Our furnace is making a banging noise.');
    expect(lead.message).toContain('It started yesterday.');
  });

  it('handles "First name / Last name", labels on their own line, and bold labels', () => {
    const lead = parseLeadEmail(
      mail(['*First Name:* Mike', '*Last Name:* Johnson', 'Mobile Number', '832.555.0141', 'Your Email: MIKE@Example.com', 'How can we help?: AC not cooling'].join('\n')),
      OWNER,
    );
    expect(lead).toEqual({ name: 'Mike Johnson', phone: '+18325550141', email: 'mike@example.com', message: 'AC not cooling' });
  });

  it("a person's email forwarded by the owner: uses the original sender, not the owner", () => {
    const lead = parseLeadEmail(
      mail(
        [
          'FYI',
          '',
          '---------- Forwarded message ---------',
          'From: Tom Reyes <tom.reyes@example.com>',
          'Subject: Water heater',
          '',
          'Hi, my water heater is leaking. Can you come out this week? My cell is 713-555-0188.',
          'Thanks, Tom',
        ].join('\n'),
      ),
      OWNER,
    );
    expect(lead.name).toBe('Tom Reyes');
    expect(lead.email).toBe('tom.reyes@example.com');
    expect(lead.phone).toBe('+17135550188');
    expect(lead.message).toContain('my water heater is leaking');
    expect(lead.message).not.toContain('FYI');
  });

  it("never takes the business's own number or address for the lead's", () => {
    const lead = parseLeadEmail(mail('Customer called about AC. Call us at (713) 555-0199 or email dana@example.com.'), OWNER);
    expect(lead.phone).toBeNull();
    expect(lead.email).toBeNull();
    expect(lead.name).toBeNull();
  });

  it('never treats a website robot address as the lead', () => {
    const lead = parseLeadEmail(mail('Name: Pat Lee\nPhone: 832-555-0142', { from: 'Forms <no-reply@formtool.example>', replyTo: 'noreply@formtool.example' }), OWNER);
    expect(lead.email).toBeNull();
    expect(lead.name).toBe('Pat Lee');
    expect(lead.phone).toBe('+18325550142');
  });

  it('an email sent straight to the address (not forwarded) uses the sender', () => {
    const lead = parseLeadEmail(mail('Do you service Katy? Need a new AC unit quote.', { subject: 'Quote', from: '"Wendy Ortiz" <wendy@example.com>' }), OWNER);
    expect(lead).toMatchObject({ name: 'Wendy Ortiz', email: 'wendy@example.com', phone: null });
    expect(lead.message).toContain('Need a new AC unit quote.');
  });

  it('ignores numbers that are not valid US phone numbers, and falls back to the subject', () => {
    const lead = parseLeadEmail(mail('', { subject: 'Fwd: Re: Fwd: Roof leak at 123 Main', from: 'x <dana@example.com>' }), OWNER);
    expect(lead.message).toBe('Roof leak at 123 Main');
    expect(parseLeadEmail(mail('Order 1234567890123 ref 555-12'), OWNER).phone).toBeNull();
  });

  it('long messages are cut to a sensible length', () => {
    expect(parseLeadEmail(mail(`Message: ${'word '.repeat(600)}`), OWNER).message!.length).toBeLessThanOrEqual(1000);
  });
});

describe('reading raw email', () => {
  it('reads a plain email with encoded headers', () => {
    const raw = ['From: =?UTF-8?B?Sm9zw6kgR2FyY8OtYQ==?= <jose@example.com>', 'Subject: =?UTF-8?Q?Presupuesto_AC?=', 'Reply-To: jose@example.com', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '', 'Name: Jos=C3=A9 Garc=C3=ADa', 'Phone: 832-555=', '-0143'].join('\r\n');
    const m = parseRawEmail(raw);
    expect(m.from).toContain('José García');
    expect(m.subject).toBe('Presupuesto AC');
    expect(m.text).toContain('Name: José García');
    expect(m.text).toContain('Phone: 832-555-0143');
  });

  it('prefers the plain-text part of a multi-part email, and falls back to the HTML part', () => {
    const multi = (parts: string[]) =>
      ['From: a@example.com', 'Subject: s', 'Content-Type: multipart/alternative; boundary="BOUND"', '', ...parts.map((p) => `--BOUND\r\n${p}`), '--BOUND--', ''].join('\r\n');
    const plain = 'Content-Type: text/plain; charset=utf-8\r\n\r\nName: Plain Person\r\n';
    const html = 'Content-Type: text/html; charset=utf-8\r\n\r\n<html><body><p><b>Name:</b> Html Person</p><p>Phone: 832-555-0144</p></body></html>\r\n';
    expect(parseRawEmail(multi([plain, html])).text).toContain('Name: Plain Person');
    const onlyHtml = parseRawEmail(multi([html])).text;
    expect(onlyHtml).toContain('Name: Html Person');
    expect(parseLeadEmail({ subject: 's', from: 'a@example.com', replyTo: '', text: onlyHtml }).phone).toBe('+18325550144');
  });

  it('reads base64 bodies', () => {
    const body = Buffer.from('Name: Base Sixtyfour\nPhone: 832-555-0145', 'utf8').toString('base64');
    const raw = ['From: a@example.com', 'Subject: s', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', body].join('\r\n');
    expect(parseRawEmail(raw).text).toContain('Name: Base Sixtyfour');
  });

  it('turns HTML into readable text without scripts or styles', () => {
    const t = htmlToText('<style>p{color:red}</style><script>alert(1)</script><table><tr><td>Name</td><td>Mike &amp; Co</td></tr></table><p>Line one<br>Line two</p>');
    expect(t).not.toMatch(/alert|color:red|</);
    expect(t).toContain('Mike & Co');
    expect(t).toMatch(/Line one\s*\n\s*Line two/);
  });

  it('copes with junk without crashing', () => {
    expect(parseRawEmail('').text).toBe('');
    expect(parseRawEmail('not an email at all').text).toBeDefined();
    expect(parseLeadEmail({ subject: '', from: '', replyTo: '', text: '' })).toEqual({ name: null, phone: null, email: null, message: null });
  });
});

describe("a lead's email reply", () => {
  it('keeps what they wrote and drops the quoted original', () => {
    expect(replyTextOnly('Yes, tomorrow at 2 works.\n\nOn Tue, Jul 14, 2026 at 10:01 AM Demo Heating & Air <x@y.example> wrote:\n> Hi Mike,\n> This is Demo')).toBe('Yes, tomorrow at 2 works.');
    expect(replyTextOnly('Sounds good\n-----Original Message-----\nFrom: Demo')).toBe('Sounds good');
    expect(replyTextOnly('> quoted only')).toBe('');
  });
});

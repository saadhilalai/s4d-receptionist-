/** Minimal, safe TwiML builder. Every piece of text is escaped. */

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

type Attrs = Record<string, string | number | boolean | undefined>;

function attrs(a: Attrs = {}): string {
  return Object.entries(a)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => ` ${k}="${escapeXml(String(v))}"`)
    .join('');
}

export const twiml = {
  response(...children: string[]): string {
    return `<?xml version="1.0" encoding="UTF-8"?><Response>${children.join('')}</Response>`;
  },
  say(text: string, a: Attrs = { voice: 'Polly.Joanna' }): string {
    return `<Say${attrs(a)}>${escapeXml(text)}</Say>`;
  },
  pause(seconds = 1): string {
    return `<Pause length="${seconds}"/>`;
  },
  hangup(): string {
    return '<Hangup/>';
  },
  dialNumber(number: string, a: Attrs = {}, numberAttrs: Attrs = {}): string {
    return `<Dial${attrs(a)}><Number${attrs(numberAttrs)}>${escapeXml(number)}</Number></Dial>`;
  },
  gather(a: Attrs, ...children: string[]): string {
    return `<Gather${attrs(a)}>${children.join('')}</Gather>`;
  },
  dialSip(uri: string, a: Attrs = {}): string {
    return `<Dial${attrs(a)}><Sip>${escapeXml(uri)}</Sip></Dial>`;
  },
  message(text: string): string {
    return `<Message>${escapeXml(text)}</Message>`;
  },
  empty(): string {
    return twiml.response();
  },
};

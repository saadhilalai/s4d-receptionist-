import { describe, expect, it } from 'vitest';
import { isValidTwilioSignature, twilioSignature } from '../../src/lib/twilio-signature';

// Published examples: Twilio's webhook security docs and the twilio-python test suite.
const URL = 'https://mycompany.com/myapp.php?foo=1&bar=2';
const TOKEN = '12345';
const DOCS_PARAMS = {
  CallSid: 'CA1234567890ABCDE',
  Caller: '+12349013030',
  Digits: '1234',
  From: '+12349013030',
  To: '+18005551212',
};
const LIBRARY_PARAMS = {
  CallSid: 'CA1234567890ABCDE',
  Caller: '+14158675309',
  Digits: '1234',
  From: '+14158675309',
  To: '+18005551212',
};

describe('Twilio webhook signature', () => {
  it("matches Twilio's documented example", async () => {
    expect(await twilioSignature(TOKEN, URL, DOCS_PARAMS)).toBe('0/KCTR6DLpKmkAf8muzZqo1nDgQ=');
  });

  it("matches the official helper library's test value", async () => {
    expect(await twilioSignature(TOKEN, URL, LIBRARY_PARAMS)).toBe('RSOYDt4T1cUTdK1PDd93/VVr8B8=');
  });

  it('does not depend on the order the fields arrive in', async () => {
    const shuffled = { To: '+18005551212', Digits: '1234', From: '+12349013030', CallSid: 'CA1234567890ABCDE', Caller: '+12349013030' };
    expect(await twilioSignature(TOKEN, URL, shuffled)).toBe('0/KCTR6DLpKmkAf8muzZqo1nDgQ=');
  });

  it('accepts a real signature and rejects fakes', async () => {
    expect(await isValidTwilioSignature(TOKEN, URL, DOCS_PARAMS, '0/KCTR6DLpKmkAf8muzZqo1nDgQ=')).toBe(true);
    expect(await isValidTwilioSignature(TOKEN, URL, DOCS_PARAMS, null)).toBe(false);
    expect(await isValidTwilioSignature(TOKEN, URL, DOCS_PARAMS, 'nope')).toBe(false);
    expect(await isValidTwilioSignature('wrong-token', URL, DOCS_PARAMS, '0/KCTR6DLpKmkAf8muzZqo1nDgQ=')).toBe(false);
    expect(await isValidTwilioSignature('', URL, DOCS_PARAMS, '0/KCTR6DLpKmkAf8muzZqo1nDgQ=')).toBe(false);
  });

  it('a changed field or address breaks the signature', async () => {
    const tampered = { ...DOCS_PARAMS, From: '+19995550100' };
    expect(await isValidTwilioSignature(TOKEN, URL, tampered, '0/KCTR6DLpKmkAf8muzZqo1nDgQ=')).toBe(false);
    expect(await isValidTwilioSignature(TOKEN, 'https://evil.example/myapp.php?foo=1&bar=2', DOCS_PARAMS, '0/KCTR6DLpKmkAf8muzZqo1nDgQ=')).toBe(false);
  });
});

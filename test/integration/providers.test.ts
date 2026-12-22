/**
 * The real AI provider adapters, with the network mocked. Proves that switching VOICE_PROVIDER
 * works end to end, and that webhook signatures are enforced.
 */
import { describe, expect, it } from 'vitest';
import { Simulator } from '../../sim/simulator';
import demo from '../../src/clients/demo-heating-air';
import { ElevenLabsAdapter } from '../../src/adapters/voice/elevenlabs';
import { RetellAdapter } from '../../src/adapters/voice/retell';
import { VapiAdapter } from '../../src/adapters/voice/vapi';
import { hmacSha256Hex } from '../../src/lib/crypto';

const CALLER = '+18325550111';
const NOW = new Date('2026-07-14T14:00:00Z');
const RETELL_KEY = 'key_test_not_real';
const TOKEN = 'webhook-token-for-tests-only';

function liveEnv(provider: string) {
  return {
    TEST_MODE: 'false',
    VOICE_PROVIDER: provider,
    TWILIO_ACCOUNT_SID: 'ACtest',
    TWILIO_AUTH_TOKEN: 'twilio-token-for-tests',
    VOICE_WEBHOOK_TOKEN: TOKEN,
    RETELL_API_KEY: RETELL_KEY,
    RETELL_AGENT_ID: 'agent_test',
    ELEVENLABS_API_KEY: 'xi_test',
    ELEVENLABS_AGENT_ID: 'agent_el_test',
    ELEVENLABS_WEBHOOK_SECRET: 'el_secret_test',
    VAPI_SIP_URI: 'sip:s4d-test@sip.vapi.ai',
    VAPI_ASSISTANT_ID: 'asst_test',
    VAPI_WEBHOOK_SECRET: 'vapi_secret_test',
  };
}

/** Records outgoing API calls and answers like the provider would. */
function mockFetch(responder: (url: string, body: unknown) => Response) {
  const calls: Array<{ url: string; body: unknown; headers: Headers }> = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, body, headers: new Headers(init?.headers) });
    return responder(url, body);
  }) as typeof fetch;
  return { fn, calls };
}

async function retellSignature(body: string, now: Date) {
  const ts = String(now.getTime());
  return `v=${ts},d=${await hmacSha256Hex(RETELL_KEY, body + ts)}`;
}

describe('Retell (default provider)', () => {
  it('registers the call with client info and hands Twilio the SIP address', async () => {
    const net = mockFetch(() => Response.json({ call_id: 'call_abc123' }));
    const sim = new Simulator({ now: NOW, env: liveEnv('retell'), fetch: net.fn });
    const res = await sim.twilio('/twilio/voice', { CallSid: 'CA1', From: CALLER, To: demo.phone.twilioNumber });
    const xml = await res.text();
    expect(xml).toContain('<Sip>sip:call_abc123@sip.retellai.com</Sip></Dial>');
    // What Twilio does when the line to the AI fails, and the longest a call may cost us money.
    expect(xml).toContain('<Dial action="https://nmaj.example.test/twilio/ai-result" timeout="15" timeLimit="600">');

    expect(net.calls[0]!.url).toBe('https://api.retellai.com/v2/register-phone-call');
    expect(net.calls[0]!.headers.get('authorization')).toBe(`Bearer ${RETELL_KEY}`);
    const body = net.calls[0]!.body as Record<string, any>;
    expect(body.agent_id).toBe('agent_test');
    expect(body.from_number).toBe(CALLER);
    expect(body.retell_llm_dynamic_variables.business_name).toBe('Demo Heating and Air');
    expect(body.retell_llm_dynamic_variables.first_message).toMatch(/may be recorded/);
    expect(body.retell_llm_dynamic_variables.client_instructions).toContain('Katy');
    expect(body.metadata.s4d_client_id).toBe('demo-heating-air');

    const call = await sim.store.getCallByTwilioSid('CA1');
    expect(call?.provider).toBe('retell');
    expect(call?.providerCallId).toBe('call_abc123');
  });

  it('processes signed call_ended + call_analyzed webhooks into an owner summary', async () => {
    const net = mockFetch(() => Response.json({ call_id: 'call_xyz' }));
    const sim = new Simulator({ now: NOW, env: liveEnv('retell'), fetch: net.fn });
    await sim.twilio('/twilio/voice', { CallSid: 'CA2', From: CALLER, To: demo.phone.twilioNumber });
    const ours = (await sim.store.getCallByTwilioSid('CA2'))!;
    const callObj = {
      call_id: 'call_xyz',
      from_number: CALLER,
      to_number: demo.phone.twilioNumber,
      metadata: { s4d_call_id: ours.id },
      transcript_object: [
        { role: 'agent', content: 'Thanks for calling Demo Heating and Air. This call may be recorded.' },
        { role: 'user', content: 'My heat pump is making a weird clicking noise.' },
      ],
      recording_url: 'https://example.com/rec.wav',
      start_timestamp: NOW.getTime(),
      end_timestamp: NOW.getTime() + 120_000,
    };
    const ended = JSON.stringify({ event: 'call_ended', call: callObj });
    let res = await sim.voice('retell', 'events', null, { token: TOKEN, raw: ended, headers: { 'x-retell-signature': await retellSignature(ended, NOW) } });
    expect(res.status).toBe(200);
    expect(sim.ownerTexts()).toHaveLength(0); // waits for the analysis

    const analyzed = JSON.stringify({
      event: 'call_analyzed',
      call: {
        ...callObj,
        call_analysis: {
          call_summary: 'Caller reports a clicking heat pump and wants a visit Friday.',
          custom_analysis_data: {
            caller_name: 'Chris Park',
            callback_number: '(832) 555-0111',
            service_address: '12 Example Way, Houston 77002',
            need: 'Heat pump clicking noise',
            preferred_time: 'Friday morning',
            is_urgent: false,
          },
        },
      },
    });
    res = await sim.voice('retell', 'events', null, { token: TOKEN, raw: analyzed, headers: { 'x-retell-signature': await retellSignature(analyzed, NOW) } });
    expect(res.status).toBe(200);

    const after = (await sim.store.getCall(ours.id))!;
    expect(after.outcome).toBe('ai_answered');
    expect(after.callerName).toBe('Chris Park');
    expect(after.durationSec).toBe(120);
    expect(after.recordingUrl).toBe('https://example.com/rec.wav');
    expect(sim.ownerTexts()[0]!.body).toContain('Heat pump clicking noise');
  });

  it('a Retell hang-up (call_ended with no caller words) triggers the text-back right away', async () => {
    const net = mockFetch(() => Response.json({ call_id: 'call_hang' }));
    const sim = new Simulator({ now: NOW, env: liveEnv('retell'), fetch: net.fn });
    await sim.twilio('/twilio/voice', { CallSid: 'CA3', From: CALLER, To: demo.phone.twilioNumber });
    const ended = JSON.stringify({
      event: 'call_ended',
      call: { call_id: 'call_hang', from_number: CALLER, transcript_object: [{ role: 'agent', content: 'Thanks for calling!' }] },
    });
    await sim.voice('retell', 'events', null, { token: TOKEN, raw: ended, headers: { 'x-retell-signature': await retellSignature(ended, NOW) } });
    expect(sim.textsTo(CALLER)).toHaveLength(1);
  });

  it('rejects unsigned or badly signed Retell webhooks', async () => {
    const sim = new Simulator({ now: NOW, env: liveEnv('retell') });
    const body = JSON.stringify({ event: 'call_analyzed', call: {} });
    expect((await sim.voice('retell', 'events', null, { token: TOKEN, raw: body })).status).toBe(403);
    const bad = `v=${NOW.getTime()},d=${'0'.repeat(64)}`;
    expect((await sim.voice('retell', 'events', null, { token: TOKEN, raw: body, headers: { 'x-retell-signature': bad } })).status).toBe(403);
    const old = await retellSignature(body, new Date(NOW.getTime() - 10 * 60_000));
    expect((await sim.voice('retell', 'events', null, { token: TOKEN, raw: body, headers: { 'x-retell-signature': old } })).status).toBe(403);
  });

  it('handles the flag_urgent custom function mid-call', async () => {
    const net = mockFetch(() => Response.json({ call_id: 'call_urg' }));
    const sim = new Simulator({ now: NOW, env: liveEnv('retell'), fetch: net.fn });
    await sim.twilio('/twilio/voice', { CallSid: 'CA4', From: CALLER, To: demo.phone.twilioNumber });
    const body = JSON.stringify({
      name: 'flag_urgent',
      args: { reason: 'No AC, 94 degrees inside, newborn at home', safety_hazard: false },
      call: { call_id: 'call_urg', from_number: CALLER },
    });
    const res = await sim.voice('retell', 'tool', null, { token: TOKEN, raw: body, headers: { 'x-retell-signature': await retellSignature(body, NOW) } });
    expect(((await res.json()) as { result: string }).result).toMatch(/owner has been alerted/);
    expect(sim.ownerTexts()[0]!.body).toMatch(/^URGENT/);
    expect(sim.ownerTexts()[0]!.body).toContain('newborn');
  });

  it('when Retell is down the caller still gets a text-back', async () => {
    const net = mockFetch(() => new Response('oops', { status: 500 }));
    const sim = new Simulator({ now: NOW, env: liveEnv('retell'), fetch: net.fn });
    const xml = await (await sim.twilio('/twilio/voice', { CallSid: 'CA5', From: CALLER, To: demo.phone.twilioNumber })).text();
    expect(xml).toContain('<Hangup/>');
    expect(sim.textsTo(CALLER)).toHaveLength(1);
  });

  it('the fake provider is refused outside test mode', async () => {
    const sim = new Simulator({ now: NOW, env: liveEnv('retell') });
    expect((await sim.voice('fake', 'events', { event: 'analyzed' }, { token: TOKEN })).status).toBe(404);
  });

  it('prints an agent spec with the base rules and extraction fields', () => {
    const spec = new RetellAdapter({ apiKey: 'k', agentId: 'a' }).agentSpec({ eventsUrl: 'E', toolUrl: 'T' }) as any;
    expect(spec.retell_llm.general_prompt).toContain('SAFETY FIRST');
    expect(spec.agent.webhook_url).toBe('E');
    expect(spec.agent.post_call_analysis_data.map((f: any) => f.name)).toContain('preferred_time');
  });
});

describe('ElevenLabs', () => {
  it('registers the call and returns ElevenLabs TwiML', async () => {
    const net = mockFetch(() => new Response('<?xml version="1.0"?><Response><Connect><Stream url="wss://x"/></Connect></Response>'));
    const sim = new Simulator({ now: NOW, env: liveEnv('elevenlabs'), fetch: net.fn });
    const xml = await (await sim.twilio('/twilio/voice', { CallSid: 'CA6', From: CALLER, To: demo.phone.twilioNumber })).text();
    expect(xml).toContain('<Stream url="wss://x"/>');
    expect(net.calls[0]!.url).toBe('https://api.elevenlabs.io/v1/convai/twilio/register-call');
    expect((net.calls[0]!.body as any).conversation_initiation_client_data.dynamic_variables.s4d_client_id).toBe('demo-heating-air');
  });

  it('verifies and parses the post-call webhook', async () => {
    const net = mockFetch(() => new Response('<Response/>'));
    const sim = new Simulator({ now: NOW, env: liveEnv('elevenlabs'), fetch: net.fn });
    await sim.twilio('/twilio/voice', { CallSid: 'CA7', From: CALLER, To: demo.phone.twilioNumber });
    const ours = (await sim.store.getCallByTwilioSid('CA7'))!;
    const body = JSON.stringify({
      type: 'post_call_transcription',
      data: {
        conversation_id: 'conv_1',
        transcript: [
          { role: 'agent', message: 'Thanks for calling. This call may be recorded.' },
          { role: 'user', message: 'I need my ducts cleaned before my mom visits.' },
        ],
        metadata: { call_duration_secs: 75, phone_call: { external_number: CALLER } },
        analysis: {
          transcript_summary: 'Duct cleaning request.',
          data_collection_results: { caller_name: { value: 'Ana Ruiz' }, need: { value: 'Duct cleaning' }, is_urgent: { value: false } },
        },
        conversation_initiation_client_data: { dynamic_variables: { s4d_call_id: ours.id } },
      },
    });
    const t = Math.floor(NOW.getTime() / 1000);
    const sig = `t=${t},v0=${await hmacSha256Hex('el_secret_test', `${t}.${body}`)}`;
    expect((await sim.voice('elevenlabs', 'events', null, { token: TOKEN, raw: body })).status).toBe(403);
    expect((await sim.voice('elevenlabs', 'events', null, { token: TOKEN, raw: body, headers: { 'ElevenLabs-Signature': sig } })).status).toBe(200);
    const after = (await sim.store.getCall(ours.id))!;
    expect(after.callerName).toBe('Ana Ruiz');
    expect(after.outcome).toBe('ai_answered');
  });

  it('parses its tool call shape', () => {
    const a = new ElevenLabsAdapter({ apiKey: 'k', agentId: 'a', webhookSecret: '' });
    const tc = a.parseToolCall({ reason: 'Flooding', s4d_call_id: 'abc', safety_hazard: false });
    expect(tc).toMatchObject({ name: 'flag_urgent', s4dCallId: 'abc', args: { reason: 'Flooding' } });
  });
});

describe('Vapi', () => {
  it('dials Vapi over SIP with our call id, and answers assistant-request with client variables', async () => {
    const sim = new Simulator({ now: NOW, env: liveEnv('vapi') });
    const xml = await (await sim.twilio('/twilio/voice', { CallSid: 'CA8', From: CALLER, To: demo.phone.twilioNumber })).text();
    const ours = (await sim.store.getCallByTwilioSid('CA8'))!;
    expect(xml).toContain(`sip:s4d-test@sip.vapi.ai?X-S4D-Call-Id=${ours.id}`);

    const req = { message: { type: 'assistant-request', call: { id: 'vapi_1', phoneCallProviderDetails: { sip: { headers: { 'x-s4d-call-id': ours.id } } } } } };
    const res = await sim.voice('vapi', 'events', req, { token: TOKEN, headers: { 'x-vapi-secret': 'vapi_secret_test' } });
    const out = (await res.json()) as any;
    expect(out.assistantId).toBe('asst_test');
    expect(out.assistantOverrides.variableValues.business_name).toBe('Demo Heating and Air');
  });

  it('parses end-of-call reports and tool calls', () => {
    const a = new VapiAdapter({ sipUri: 'sip:x@sip.vapi.ai', assistantId: 'a', webhookSecret: 's' });
    const ev = a.parseEvent({
      message: {
        type: 'end-of-call-report',
        call: { id: 'v1', metadata: { s4d_call_id: 'ours' } },
        customer: { number: CALLER },
        artifact: { messages: [{ role: 'bot', message: 'Hi' }, { role: 'user', message: 'My AC is out' }] },
        analysis: { summary: 'AC out', structuredData: { caller_name: 'Lee', is_urgent: true } },
        durationSeconds: 61.4,
      },
    });
    expect(ev).toMatchObject({ type: 'analyzed', s4dCallId: 'ours', callerNumber: CALLER });
    if (ev.type !== 'ignored') {
      expect(ev.result.callerName).toBe('Lee');
      expect(ev.result.isUrgent).toBe(true);
      expect(ev.result.durationSec).toBe(61);
      expect(ev.result.transcript).toEqual([
        { role: 'assistant', text: 'Hi' },
        { role: 'caller', text: 'My AC is out' },
      ]);
    }
    const tc = a.parseToolCall({
      message: { type: 'tool-calls', toolCallList: [{ id: 't1', function: { name: 'flag_urgent', arguments: '{"reason":"No heat"}' } }] },
    })!;
    expect(tc.args.reason).toBe('No heat');
    expect(a.toolResponse(tc, 'ok')).toEqual({ results: [{ toolCallId: 't1', result: 'ok' }] });
  });
});

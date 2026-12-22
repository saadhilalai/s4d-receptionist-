/**
 * Vapi (backup option; most flexible, most moving parts).
 * Twilio connects the call to Vapi over SIP and passes our call id as a SIP header (X-S4D-Call-Id).
 * Vapi then asks our webhook which assistant to use ("assistant-request"), and we answer with the
 * shared assistant plus this client's variables. After the call Vapi posts an "end-of-call-report".
 * Docs: https://docs.vapi.ai (SIP inbound, server URL events)
 *
 * NOTE: Confirm on the first live test that Vapi passes the X-S4D-Call-Id header through.
 * If it doesn't, calls are still matched by the caller's number (see CallService.locateCall).
 */
import { BASE_RULES, EXTRACTION_FIELDS, FLAG_URGENT_TOOL } from '../../core/prompt';
import { timingSafeEqual } from '../../lib/crypto';
import { twiml } from '../../lib/xml';
import type { TranscriptTurn } from '../../store/types';
import {
  AI_RING_SECONDS,
  applyExtraction,
  asRecord,
  asString,
  type CallRef,
  type ConnectContext,
  type ConnectResult,
  emptyResult,
  findDeep,
  type SetupRequest,
  type ToolCall,
  type VoiceAdapter,
  type VoiceEvent,
} from './types';

export class VapiAdapter implements VoiceAdapter {
  readonly name = 'vapi' as const;
  readonly separateAnalysisEvent = false;

  constructor(private opts: { sipUri: string; assistantId: string; webhookSecret: string }) {}

  async connect(ctx: ConnectContext): Promise<ConnectResult> {
    if (!this.opts.sipUri) throw new Error('VAPI_SIP_URI is not set');
    const sep = this.opts.sipUri.includes('?') ? '&' : '?';
    const uri = `${this.opts.sipUri}${sep}X-S4D-Call-Id=${encodeURIComponent(ctx.call.id)}&X-S4D-Client-Id=${encodeURIComponent(ctx.client.id)}`;
    return { twiml: twiml.response(
        twiml.dialSip(uri, { action: ctx.resultUrl, timeout: AI_RING_SECONDS, timeLimit: ctx.maxCallSeconds }),
      ), providerCallId: null };
  }

  signatureRequired(): boolean {
    return Boolean(this.opts.webhookSecret);
  }

  /** Vapi sends the server URL secret in the "x-vapi-secret" header. */
  async verifySignature(headers: Headers): Promise<boolean> {
    if (!this.opts.webhookSecret) return false;
    return timingSafeEqual(headers.get('x-vapi-secret') ?? '', this.opts.webhookSecret);
  }

  private ref(message: Record<string, unknown>): CallRef {
    const call = asRecord(message.call);
    const customer = asRecord(message.customer ?? call.customer);
    return {
      providerCallId: asString(call.id),
      s4dCallId: asString(findDeep(message, 'x-s4d-call-id')),
      callerNumber: asString(customer.number),
    };
  }

  parseSetupRequest(body: unknown): SetupRequest | null {
    const m = asRecord(asRecord(body).message);
    return m.type === 'assistant-request' ? { kind: 'assistant_request', ...this.ref(m) } : null;
  }

  setupResponse(ctx: ConnectContext): unknown {
    return {
      assistantId: ctx.client.ai.agentId ?? this.opts.assistantId,
      assistantOverrides: { variableValues: ctx.variables, metadata: { s4d_call_id: ctx.call.id } },
    };
  }

  parseEvent(body: unknown): VoiceEvent {
    const m = asRecord(asRecord(body).message);
    if (m.type !== 'end-of-call-report') return { type: 'ignored' };
    const artifact = asRecord(m.artifact);
    const messages = Array.isArray(artifact.messages) ? artifact.messages : Array.isArray(m.messages) ? m.messages : [];
    const turns: TranscriptTurn[] = messages
      .map((x) => asRecord(x))
      .filter((x) => x.role === 'user' || x.role === 'bot' || x.role === 'assistant')
      .map((x) => ({ role: x.role === 'user' ? ('caller' as const) : ('assistant' as const), text: asString(x.message) ?? '' }))
      .filter((t) => t.text);
    const analysis = asRecord(m.analysis);
    const duration = Number(m.durationSeconds);
    const ref = this.ref(m);
    const meta = asRecord(asRecord(m.call).metadata);
    return {
      type: 'analyzed',
      ...ref,
      s4dCallId: ref.s4dCallId ?? asString(meta.s4d_call_id),
      result: applyExtraction(
        {
          ...emptyResult(),
          transcript: turns,
          summary: asString(analysis.summary),
          recordingUrl: asString(m.recordingUrl) ?? asString(artifact.recordingUrl),
          durationSec: Number.isFinite(duration) ? Math.round(duration) : null,
        },
        asRecord(analysis.structuredData),
      ),
    };
  }

  parseToolCall(body: unknown): ToolCall | null {
    const m = asRecord(asRecord(body).message);
    if (m.type !== 'tool-calls' || !Array.isArray(m.toolCallList) || !m.toolCallList.length) return null;
    const tc = asRecord(m.toolCallList[0]);
    const fn = asRecord(tc.function);
    let args: Record<string, unknown> = {};
    if (typeof fn.arguments === 'string') {
      try {
        args = asRecord(JSON.parse(fn.arguments));
      } catch {
        args = {};
      }
    } else args = asRecord(fn.arguments);
    return { name: asString(fn.name) ?? '', args, toolCallId: asString(tc.id), ...this.ref(m) };
  }

  toolResponse(call: ToolCall, result: string): unknown {
    return { results: [{ toolCallId: call.toolCallId, result }] };
  }

  agentSpec(urls: { eventsUrl: string; toolUrl: string }): unknown {
    return {
      note: 'Create with POST https://api.vapi.ai/assistant, then create a SIP phone number (provider "vapi") with no assistant and set its server URL to eventsUrl so we answer assistant-request. Check against docs.vapi.ai before running.',
      name: 'Never Miss a Job - shared receptionist',
      firstMessage: '{{first_message}}',
      model: {
        provider: 'openai',
        model: 'gpt-4.1-mini',
        messages: [{ role: 'system', content: BASE_RULES }],
        tools: [
          {
            type: 'function',
            function: FLAG_URGENT_TOOL,
            server: { url: urls.toolUrl },
          },
        ],
      },
      voice: { provider: '11labs', voiceId: 'choose-a-voice' },
      transcriber: { provider: 'deepgram', model: 'nova-3', language: 'multi' },
      server: { url: urls.eventsUrl },
      serverMessages: ['end-of-call-report', 'tool-calls'],
      analysisPlan: {
        structuredDataPlan: {
          enabled: true,
          schema: {
            type: 'object',
            properties: Object.fromEntries(EXTRACTION_FIELDS.map((f) => [f.name, { type: f.type, description: f.description }])),
          },
        },
      },
      maxDurationSeconds: 600,
    };
  }
}

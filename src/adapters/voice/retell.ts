/**
 * Retell AI (our default). How a call flows:
 * 1. Twilio asks us what to do with the call.
 * 2. We "register" the call with Retell, passing this client's info as variables.
 * 3. We tell Twilio to connect the call to Retell over SIP: sip:<call_id>@sip.retellai.com
 * 4. When the call ends Retell posts "call_ended" and then "call_analyzed" to our webhook.
 * Docs: https://docs.retellai.com/deploy/custom-telephony
 */
import { EXTRACTION_FIELDS, FLAG_URGENT_TOOL } from '../../core/prompt';
import { BASE_RULES } from '../../core/prompt';
import { hmacSha256Hex, timingSafeEqual } from '../../lib/crypto';
import { twiml } from '../../lib/xml';
import type { TranscriptTurn } from '../../store/types';
import {
  AI_RING_SECONDS,
  applyExtraction,
  asRecord,
  asString,
  type CallRef,
  type CallResult,
  CONNECT_TIMEOUT_MS,
  type ConnectContext,
  type ConnectResult,
  emptyResult,
  parseSignatureHeader,
  type ToolCall,
  type VoiceAdapter,
  type VoiceEvent,
} from './types';

const API = 'https://api.retellai.com';
export const RETELL_SIP_HOST = 'sip.retellai.com';

export class RetellAdapter implements VoiceAdapter {
  readonly name = 'retell' as const;
  readonly separateAnalysisEvent = true;
  private fetchImpl: typeof fetch;

  constructor(private opts: { apiKey: string; agentId: string; fetch?: typeof fetch }) {
    this.fetchImpl = opts.fetch ?? fetch.bind(globalThis);
  }

  async connect(ctx: ConnectContext): Promise<ConnectResult> {
    if (!this.opts.apiKey) throw new Error('RETELL_API_KEY is not set');
    const agentId = ctx.client.ai.agentId ?? this.opts.agentId;
    if (!agentId) throw new Error('RETELL_AGENT_ID is not set');
    const res = await this.fetchImpl(`${API}/v2/register-phone-call`, {
      method: 'POST',
      signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      headers: { Authorization: `Bearer ${this.opts.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agent_id: agentId,
        from_number: ctx.from ?? undefined,
        to_number: ctx.to,
        direction: 'inbound',
        metadata: { s4d_call_id: ctx.call.id, s4d_client_id: ctx.client.id },
        retell_llm_dynamic_variables: ctx.variables,
      }),
    });
    const data = asRecord(await res.json().catch(() => ({})));
    const callId = asString(data.call_id);
    if (!res.ok || !callId) throw new Error(`Retell register-phone-call failed (${res.status})`);
    return {
      providerCallId: callId,
      twiml: twiml.response(
        twiml.dialSip(`sip:${callId}@${RETELL_SIP_HOST}`, {
          action: ctx.resultUrl,
          timeout: AI_RING_SECONDS,
          timeLimit: ctx.maxCallSeconds,
        }),
      ),
    };
  }

  /** Retell signs both its webhooks and its custom function calls with the API key. */
  signatureRequired(): boolean {
    return true;
  }

  /** Header "x-retell-signature: v=<ms timestamp>,d=<hex hmac-sha256(body + timestamp, api key)>". */
  async verifySignature(headers: Headers, rawBody: string, now: Date): Promise<boolean> {
    const parts = parseSignatureHeader(headers.get('x-retell-signature'));
    const ts = parts.v;
    const digest = parts.d;
    if (!ts || !digest || !this.opts.apiKey) return false;
    if (Math.abs(now.getTime() - Number(ts)) > 5 * 60_000) return false;
    const expected = await hmacSha256Hex(this.opts.apiKey, rawBody + ts);
    return timingSafeEqual(expected, digest);
  }

  private ref(call: Record<string, unknown>): CallRef {
    const meta = asRecord(call.metadata);
    const vars = asRecord(call.retell_llm_dynamic_variables);
    return {
      providerCallId: asString(call.call_id),
      s4dCallId: asString(meta.s4d_call_id) ?? asString(vars.s4d_call_id),
      callerNumber: asString(call.from_number),
    };
  }

  private result(call: Record<string, unknown>): CallResult {
    const turns: TranscriptTurn[] = Array.isArray(call.transcript_object)
      ? call.transcript_object
          .map((t) => asRecord(t))
          .map((t) => ({ role: t.role === 'agent' ? ('assistant' as const) : ('caller' as const), text: asString(t.content) ?? '' }))
          .filter((t) => t.text)
      : [];
    const start = Number(call.start_timestamp);
    const end = Number(call.end_timestamp);
    const durationMs = Number(call.duration_ms) || (start && end ? end - start : 0);
    const analysis = asRecord(call.call_analysis);
    return applyExtraction(
      {
        ...emptyResult(),
        transcript: turns,
        summary: asString(analysis.call_summary),
        recordingUrl: asString(call.recording_url),
        durationSec: durationMs ? Math.round(durationMs / 1000) : null,
      },
      asRecord(analysis.custom_analysis_data),
    );
  }

  parseEvent(body: unknown): VoiceEvent {
    const b = asRecord(body);
    const call = asRecord(b.call);
    if (b.event === 'call_ended') return { type: 'ended', ...this.ref(call), result: this.result(call) };
    if (b.event === 'call_analyzed') return { type: 'analyzed', ...this.ref(call), result: this.result(call) };
    return { type: 'ignored' };
  }

  /** Retell "custom function" requests: { name, args, call }. */
  parseToolCall(body: unknown): ToolCall | null {
    const b = asRecord(body);
    const name = asString(b.name);
    if (!name) return null;
    return { name, args: asRecord(b.args), toolCallId: null, ...this.ref(asRecord(b.call)) };
  }

  toolResponse(_call: ToolCall, result: string): unknown {
    return { result };
  }

  agentSpec(urls: { eventsUrl: string; toolUrl: string }): unknown {
    return {
      note: 'Create the LLM first (POST /create-retell-llm), then the agent (POST /create-agent) with its llm_id. Check field names against https://docs.retellai.com before running.',
      retell_llm: {
        model: 'gpt-4.1-mini',
        general_prompt: BASE_RULES,
        begin_message: '{{first_message}}',
        general_tools: [
          { type: 'end_call', name: 'end_call', description: 'End the call when the conversation is finished.' },
          {
            type: 'custom',
            name: FLAG_URGENT_TOOL.name,
            description: FLAG_URGENT_TOOL.description,
            url: urls.toolUrl,
            speak_during_execution: false,
            speak_after_execution: true,
            parameters: FLAG_URGENT_TOOL.parameters,
          },
        ],
      },
      agent: {
        agent_name: 'Never Miss a Job - shared receptionist',
        response_engine: { type: 'retell-llm', llm_id: '<llm_id from step 1>' },
        voice_id: '11labs-Adrian',
        language: 'multi',
        webhook_url: urls.eventsUrl,
        end_call_after_silence_ms: 20000,
        max_call_duration_ms: 600000,
        post_call_analysis_data: EXTRACTION_FIELDS.map((f) => ({
          type: f.type === 'boolean' ? 'boolean' : 'string',
          name: f.name,
          description: f.description,
        })),
      },
    };
  }
}

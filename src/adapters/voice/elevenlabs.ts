/**
 * ElevenLabs Agents (backup option; best-sounding voices).
 * We register each Twilio call with ElevenLabs, which returns the TwiML to connect it.
 * After the call ElevenLabs posts a "post_call_transcription" webhook.
 * Docs: https://elevenlabs.io/docs/agents-platform (Twilio "register call" + post-call webhooks)
 */
import { BASE_RULES, EXTRACTION_FIELDS, FLAG_URGENT_TOOL } from '../../core/prompt';
import { hmacSha256Hex, timingSafeEqual } from '../../lib/crypto';
import type { TranscriptTurn } from '../../store/types';
import {
  applyExtraction,
  asRecord,
  asString,
  CONNECT_TIMEOUT_MS,
  type ConnectContext,
  type ConnectResult,
  emptyResult,
  parseSignatureHeader,
  type ToolCall,
  type VoiceAdapter,
  type VoiceEvent,
} from './types';

const API = 'https://api.elevenlabs.io';

export class ElevenLabsAdapter implements VoiceAdapter {
  readonly name = 'elevenlabs' as const;
  readonly separateAnalysisEvent = false;
  private fetchImpl: typeof fetch;

  constructor(private opts: { apiKey: string; agentId: string; webhookSecret: string; fetch?: typeof fetch }) {
    this.fetchImpl = opts.fetch ?? fetch.bind(globalThis);
  }

  async connect(ctx: ConnectContext): Promise<ConnectResult> {
    if (!this.opts.apiKey) throw new Error('ELEVENLABS_API_KEY is not set');
    const agentId = ctx.client.ai.agentId ?? this.opts.agentId;
    if (!agentId) throw new Error('ELEVENLABS_AGENT_ID is not set');
    const res = await this.fetchImpl(`${API}/v1/convai/twilio/register-call`, {
      method: 'POST',
      signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      headers: { 'xi-api-key': this.opts.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        agent_id: agentId,
        from_number: ctx.from ?? 'anonymous',
        to_number: ctx.to,
        direction: 'inbound',
        conversation_initiation_client_data: { dynamic_variables: ctx.variables },
      }),
    });
    const text = await res.text();
    if (!res.ok || !text.includes('<Response')) throw new Error(`ElevenLabs register-call failed (${res.status})`);
    return { twiml: text, providerCallId: null };
  }

  /** Post-call webhooks are signed when a webhook secret is set. Tool calls rely on the URL token. */
  signatureRequired(route: 'events' | 'tool'): boolean {
    return route === 'events' && Boolean(this.opts.webhookSecret);
  }

  /** Header "ElevenLabs-Signature: t=<unix seconds>,v0=<hex hmac-sha256('<t>.<body>', secret)>". */
  async verifySignature(headers: Headers, rawBody: string, now: Date): Promise<boolean> {
    if (!this.opts.webhookSecret) return false;
    const parts = parseSignatureHeader(headers.get('elevenlabs-signature'));
    if (!parts.t || !parts.v0) return false;
    if (Math.abs(now.getTime() / 1000 - Number(parts.t)) > 30 * 60) return false;
    const expected = await hmacSha256Hex(this.opts.webhookSecret, `${parts.t}.${rawBody}`);
    return timingSafeEqual(expected, parts.v0);
  }

  parseEvent(body: unknown): VoiceEvent {
    const b = asRecord(body);
    if (b.type !== 'post_call_transcription') return { type: 'ignored' };
    const d = asRecord(b.data);
    const meta = asRecord(d.metadata);
    const phone = asRecord(meta.phone_call);
    const vars = asRecord(asRecord(d.conversation_initiation_client_data).dynamic_variables);
    const analysis = asRecord(d.analysis);
    const turns: TranscriptTurn[] = Array.isArray(d.transcript)
      ? d.transcript
          .map((t) => asRecord(t))
          .map((t) => ({ role: t.role === 'agent' ? ('assistant' as const) : ('caller' as const), text: asString(t.message) ?? '' }))
          .filter((t) => t.text)
      : [];
    const collected: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(asRecord(analysis.data_collection_results))) collected[k] = asRecord(v).value;
    const duration = Number(meta.call_duration_secs);
    return {
      type: 'analyzed',
      providerCallId: asString(d.conversation_id),
      s4dCallId: asString(vars.s4d_call_id),
      callerNumber: asString(phone.external_number) ?? asString(vars.caller_number),
      result: applyExtraction(
        {
          ...emptyResult(),
          transcript: turns,
          summary: asString(analysis.transcript_summary),
          durationSec: Number.isFinite(duration) ? duration : null,
        },
        collected,
      ),
    };
  }

  /** Server tool webhook. The tool body includes s4d_call_id via a dynamic variable. */
  parseToolCall(body: unknown): ToolCall | null {
    const b = asRecord(body);
    const { s4d_call_id, tool_name, ...args } = b;
    return {
      name: asString(tool_name) ?? FLAG_URGENT_TOOL.name,
      args,
      toolCallId: null,
      providerCallId: null,
      s4dCallId: asString(s4d_call_id),
      callerNumber: asString(args.caller_number),
    };
  }

  toolResponse(_call: ToolCall, result: string): unknown {
    return { result };
  }

  agentSpec(urls: { eventsUrl: string; toolUrl: string }): unknown {
    return {
      note: 'Create with POST /v1/convai/agents/create. Set the post-call webhook to eventsUrl in the workspace settings. Check field names against the ElevenLabs docs before running.',
      name: 'Never Miss a Job - shared receptionist',
      conversation_config: {
        agent: {
          first_message: '{{first_message}}',
          language: 'en',
          prompt: {
            prompt: BASE_RULES,
            llm: 'gpt-4.1-mini',
            tools: [
              {
                type: 'webhook',
                name: FLAG_URGENT_TOOL.name,
                description: FLAG_URGENT_TOOL.description,
                api_schema: {
                  url: urls.toolUrl,
                  method: 'POST',
                  request_body_schema: {
                    type: 'object',
                    properties: {
                      ...FLAG_URGENT_TOOL.parameters.properties,
                      s4d_call_id: { type: 'string', dynamic_variable: 's4d_call_id' },
                    },
                    required: ['reason'],
                  },
                },
              },
            ],
          },
        },
      },
      platform_settings: {
        data_collection: Object.fromEntries(
          EXTRACTION_FIELDS.map((f) => [f.name, { type: f.type, description: f.description }]),
        ),
      },
      post_call_webhook_url: urls.eventsUrl,
    };
  }
}

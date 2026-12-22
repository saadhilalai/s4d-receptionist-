/**
 * The "plug" every AI voice company fits into. To switch companies you change VOICE_PROVIDER;
 * the rest of the system only ever sees these shapes.
 */
import type { ClientConfig, VoiceProviderName } from '../../config/types';
import type { PromptVariables } from '../../core/prompt';
import type { CallRecord, TranscriptTurn } from '../../store/types';

export interface ConnectContext {
  client: ClientConfig;
  call: CallRecord;
  from: string | null;
  to: string;
  variables: PromptVariables & { s4d_call_id: string; s4d_client_id: string };
  /** Twilio asks this address what to do when the line to the AI ends or fails, so a failed handover isn't dead air. */
  resultUrl: string;
  /** Hard stop for one call, so a stuck or prank call can't run up the bill. */
  maxCallSeconds: number;
}

/** Twilio gives up on us after 15 seconds of silence, so we give up on the AI company well before that. */
export const CONNECT_TIMEOUT_MS = 5000;
/** How long to ring the AI over SIP. It answers at once when it is up. */
export const AI_RING_SECONDS = 15;

export interface ConnectResult {
  /** TwiML that hands the live Twilio call to the AI. */
  twiml: string;
  providerCallId: string | null;
}

/** What we get back about a call, normalized across providers. */
export interface CallResult {
  transcript: TranscriptTurn[];
  summary: string | null;
  callerName: string | null;
  callbackNumber: string | null;
  serviceAddress: string | null;
  need: string | null;
  preferredTime: string | null;
  isUrgent: boolean | null;
  urgentReason: string | null;
  recordingUrl: string | null;
  durationSec: number | null;
}

export interface CallRef {
  providerCallId: string | null;
  /** Our own call id, if the provider echoed it back to us. */
  s4dCallId: string | null;
  callerNumber: string | null;
}

export type VoiceEvent =
  /** Call is over; transcript known; analysis may still be coming. */
  | ({ type: 'ended'; result: CallResult } & CallRef)
  /** Call is over and fully analyzed (name, address, need...). */
  | ({ type: 'analyzed'; result: CallResult } & CallRef)
  | { type: 'ignored' };

export interface ToolCall extends CallRef {
  name: string;
  args: Record<string, unknown>;
  toolCallId: string | null;
}

/**
 * Some providers (Vapi) ask us which assistant to use at the start of every call.
 * Returning a response here answers that request.
 */
export interface SetupRequest extends CallRef {
  kind: 'assistant_request';
}

export interface VoiceAdapter {
  readonly name: VoiceProviderName;
  /** True if 'analyzed' arrives separately after 'ended' (Retell). */
  readonly separateAnalysisEvent: boolean;
  connect(ctx: ConnectContext): Promise<ConnectResult>;
  /** Whether this provider signs requests on this route (so we must check the signature). */
  signatureRequired(route: 'events' | 'tool'): boolean;
  /** Checks the provider's own signature (the URL token is checked separately). */
  verifySignature(headers: Headers, rawBody: string, now: Date): Promise<boolean>;
  parseEvent(body: unknown): VoiceEvent;
  parseToolCall(body: unknown): ToolCall | null;
  toolResponse(call: ToolCall, result: string): unknown;
  parseSetupRequest?(body: unknown): SetupRequest | null;
  setupResponse?(ctx: ConnectContext): unknown;
  /** The agent definition to create at the provider (printed by `npm run agent:print`). */
  agentSpec(urls: { eventsUrl: string; toolUrl: string }): unknown;
}

// ---- small helpers shared by adapters ----

export function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

export function asString(v: unknown): string | null {
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'number') return String(v);
  return null;
}

export function asBool(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    if (/^(true|yes)$/i.test(v.trim())) return true;
    if (/^(false|no)$/i.test(v.trim())) return false;
  }
  return null;
}

export function emptyResult(): CallResult {
  return {
    transcript: [],
    summary: null,
    callerName: null,
    callbackNumber: null,
    serviceAddress: null,
    need: null,
    preferredTime: null,
    isUrgent: null,
    urgentReason: null,
    recordingUrl: null,
    durationSec: null,
  };
}

/** Maps extraction fields (same names for every provider, see EXTRACTION_FIELDS) into a CallResult. */
export function applyExtraction(result: CallResult, data: Record<string, unknown>): CallResult {
  return {
    ...result,
    callerName: asString(data.caller_name) ?? result.callerName,
    callbackNumber: asString(data.callback_number) ?? result.callbackNumber,
    serviceAddress: asString(data.service_address) ?? result.serviceAddress,
    need: asString(data.need) ?? result.need,
    preferredTime: asString(data.preferred_time) ?? result.preferredTime,
    isUrgent: asBool(data.is_urgent) ?? result.isUrgent,
    urgentReason: asString(data.urgent_reason) ?? result.urgentReason,
  };
}

/** Finds a key anywhere in a nested object (case-insensitive). Used for SIP headers whose location varies. */
export function findDeep(obj: unknown, key: string, depth = 0): unknown {
  if (depth > 8 || !obj || typeof obj !== 'object') return undefined;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (k.toLowerCase() === key.toLowerCase()) return v;
    const found = findDeep(v, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function parseSignatureHeader(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(',')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

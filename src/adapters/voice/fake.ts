/**
 * Fake AI receptionist for TEST MODE. No account, no network.
 * - In the simulator, the conversation is played by sim/scripted-receptionist.ts, which then posts
 *   a fake "call analyzed" event to our webhook in this adapter's simple format.
 * - On a deployed Worker in TEST_MODE, a real caller hears a short test message.
 */
import { twiml } from '../../lib/xml';
import type { TranscriptTurn } from '../../store/types';
import {
  applyExtraction,
  asBool,
  asRecord,
  asString,
  type ConnectContext,
  type ConnectResult,
  emptyResult,
  type ToolCall,
  type VoiceAdapter,
  type VoiceEvent,
} from './types';

export class FakeVoiceAdapter implements VoiceAdapter {
  readonly name = 'fake' as const;
  readonly separateAnalysisEvent = false;
  /** Set to make connect() fail, to test what happens when the AI company is down. */
  failNextConnect = false;

  async connect(ctx: ConnectContext): Promise<ConnectResult> {
    if (this.failNextConnect) {
      this.failNextConnect = false;
      throw new Error('Simulated AI provider outage');
    }
    const providerCallId = `fake-${ctx.call.id}`;
    return {
      providerCallId,
      twiml: twiml.response(
        twiml.say(`${ctx.variables.first_message} This is the test mode receptionist. No real assistant is connected yet. Goodbye.`),
        twiml.hangup(),
      ),
    };
  }

  signatureRequired(): boolean {
    return false;
  }

  async verifySignature(): Promise<boolean> {
    return true;
  }

  parseEvent(body: unknown): VoiceEvent {
    const b = asRecord(body);
    const type = b.event === 'ended' ? 'ended' : b.event === 'analyzed' ? 'analyzed' : null;
    if (!type) return { type: 'ignored' };
    const r = asRecord(b.result);
    const transcript: TranscriptTurn[] = Array.isArray(r.transcript)
      ? r.transcript
          .map((t) => asRecord(t))
          .map((t) => ({ role: t.role === 'assistant' ? ('assistant' as const) : ('caller' as const), text: asString(t.text) ?? '' }))
          .filter((t) => t.text)
      : [];
    const result = applyExtraction(
      {
        ...emptyResult(),
        transcript,
        summary: asString(r.summary),
        recordingUrl: asString(r.recording_url),
        durationSec: typeof r.duration_sec === 'number' ? r.duration_sec : null,
      },
      r,
    );
    return {
      type,
      providerCallId: asString(b.provider_call_id),
      s4dCallId: asString(b.s4d_call_id),
      callerNumber: asString(b.caller_number),
      result: { ...result, isUrgent: asBool(r.is_urgent) },
    };
  }

  parseToolCall(body: unknown): ToolCall | null {
    const b = asRecord(body);
    const name = asString(b.name);
    if (!name) return null;
    return {
      name,
      args: asRecord(b.args),
      toolCallId: null,
      providerCallId: asString(b.provider_call_id),
      s4dCallId: asString(b.s4d_call_id),
      callerNumber: asString(b.caller_number),
    };
  }

  toolResponse(_call: ToolCall, result: string): unknown {
    return { result };
  }

  agentSpec(): unknown {
    return { note: 'The fake provider needs no agent. Used by TEST_MODE and the simulator.' };
  }
}

import type { VoiceProviderName } from '../../config/types';
import type { Settings } from '../../settings';
import { ElevenLabsAdapter } from './elevenlabs';
import { FakeVoiceAdapter } from './fake';
import { RetellAdapter } from './retell';
import type { VoiceAdapter } from './types';
import { VapiAdapter } from './vapi';

export type VoiceAdapters = Record<VoiceProviderName, VoiceAdapter>;

/** Builds one adapter per provider. Which one answers a call is decided per client (or the default). */
export function createVoiceAdapters(s: Settings, fetchImpl?: typeof fetch, fake = new FakeVoiceAdapter()): VoiceAdapters {
  return {
    retell: new RetellAdapter({ apiKey: s.retell.apiKey, agentId: s.retell.agentId, fetch: fetchImpl }),
    vapi: new VapiAdapter({ sipUri: s.vapi.sipUri, assistantId: s.vapi.assistantId, webhookSecret: s.vapi.webhookSecret }),
    elevenlabs: new ElevenLabsAdapter({
      apiKey: s.elevenlabs.apiKey,
      agentId: s.elevenlabs.agentId,
      webhookSecret: s.elevenlabs.webhookSecret,
      fetch: fetchImpl,
    }),
    fake,
  };
}

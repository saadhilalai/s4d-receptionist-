import type { UrgencyLevel } from '../core/urgency';

export type CallStage = 'received' | 'ringing_owner' | 'owner_answered' | 'ai_connected' | 'ended';
export type CallOutcome = 'ai_answered' | 'owner_answered' | 'missed';
export type CallStatus = 'new' | 'called_back' | 'booked';
export type MissedReason =
  | 'no_answer' // nobody (owner) picked up and the AI is off for this client
  | 'hung_up_early' // caller hung up before giving any details
  | 'ai_unavailable' // the AI company could not take the call
  | 'no_ai_result' // the AI never sent us a result for the call
  | 'client_paused';

export const CALL_STATUSES: CallStatus[] = ['new', 'called_back', 'booked'];

export interface TranscriptTurn {
  role: 'assistant' | 'caller';
  text: string;
}

export interface CallRecord {
  id: string;
  clientId: string;
  ref: string;
  twilioCallSid: string | null;
  provider: string | null;
  providerCallId: string | null;
  stage: CallStage;
  outcome: CallOutcome | null;
  missedReason: MissedReason | null;
  status: CallStatus;
  callerNumber: string | null;
  callerName: string | null;
  callbackNumber: string | null;
  serviceAddress: string | null;
  need: string | null;
  preferredTime: string | null;
  summary: string | null;
  transcript: TranscriptTurn[];
  recordingUrl: string | null;
  durationSec: number | null;
  urgency: UrgencyLevel;
  urgentReason: string | null;
  reviewFlags: string[];
  startedAt: string;
  endedAt: string | null;
  aiConnectedAt: string | null;
  ownerNotifiedAt: string | null;
  urgentNotifiedAt: string | null;
  textbackSentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type CallPatch = Partial<Omit<CallRecord, 'id' | 'clientId' | 'ref' | 'createdAt'>>;

export interface MessageRecord {
  id: string;
  clientId: string;
  callId: string | null;
  direction: 'in' | 'out';
  purpose: 'textback' | 'reply' | 'safety' | 'keyword_reply' | 'inbound';
  otherNumber: string;
  body: string;
  providerSid: string | null;
  delivery: string;
  createdAt: string;
}

export interface CallFilter {
  clientIds?: string[];
  outcome?: CallOutcome | 'any';
  status?: CallStatus | 'any';
  urgentOnly?: boolean;
  limit?: number;
}

/** Timestamp columns that can be "claimed" exactly once (protects against duplicate webhooks). */
export type ClaimField = 'ownerNotifiedAt' | 'urgentNotifiedAt' | 'textbackSentAt';

export interface Store {
  createCall(c: Omit<CallRecord, 'ref' | 'createdAt' | 'updatedAt'> & { ref?: string }): Promise<CallRecord>;
  getCall(id: string): Promise<CallRecord | null>;
  getCallByTwilioSid(sid: string): Promise<CallRecord | null>;
  getCallByProviderId(providerCallId: string): Promise<CallRecord | null>;
  getCallByRef(clientId: string, ref: string): Promise<CallRecord | null>;
  /** Most recent call from this number to this client since `sinceIso`. */
  findRecentCallFrom(clientId: string, number: string, sinceIso: string): Promise<CallRecord | null>;
  listCalls(filter: CallFilter): Promise<CallRecord[]>;
  updateCall(id: string, patch: CallPatch): Promise<void>;
  /** Sets outcome only if it is still empty. Returns true if this call won. */
  claimOutcome(id: string, outcome: CallOutcome, nowIso: string): Promise<boolean>;
  /** Sets a timestamp only if it is still empty. Returns true if this call won. */
  claim(id: string, field: ClaimField, nowIso: string): Promise<boolean>;
  /** Calls started before the cutoff that still have no outcome (lost webhooks, AI never reported back). */
  listUnresolvedCalls(startedBeforeIso: string): Promise<CallRecord[]>;

  addMessage(m: MessageRecord): Promise<void>;
  listMessagesForCall(callId: string): Promise<MessageRecord[]>;
  lastTextbackTo(clientId: string, number: string): Promise<MessageRecord | null>;
  updateMessageDelivery(providerSid: string, delivery: string): Promise<void>;

  addOptOut(clientId: string, numberHash: string, nowIso: string): Promise<void>;
  removeOptOut(clientId: string, numberHash: string): Promise<void>;
  isOptedOut(clientId: string, numberHash: string): Promise<boolean>;

  /** Deletes calls and texts older than the cutoff. Returns how many calls were deleted. */
  deleteOlderThan(cutoffIso: string): Promise<number>;
}

import type { UrgencyLevel } from '../core/urgency';

export type CallStage = 'received' | 'ringing_owner' | 'owner_answered' | 'ai_connected' | 'ended';
export type CallOutcome = 'ai_answered' | 'owner_answered' | 'missed';
export type CallStatus = 'new' | 'called_back' | 'booked';
export type MissedReason =
  | 'no_answer' // nobody (owner) picked up and the AI is off for this client
  | 'hung_up_early' // caller hung up before giving any details
  | 'ai_unavailable' // the AI company could not take the call
  | 'no_ai_result' // the AI never sent us a result for the call
  | 'call_limit' // too many calls at once: a spending limit was reached, so the AI did not answer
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

export type MessagePurpose =
  | 'textback'
  | 'reply'
  | 'safety'
  | 'keyword_reply'
  | 'inbound'
  | 'review_request'
  | 'review_reminder'
  | 'lead_inquiry' // what the lead wrote on the form / in the email
  | 'lead_first'
  | 'lead_followup';

export interface MessageRecord {
  id: string;
  clientId: string;
  callId: string | null;
  direction: 'in' | 'out';
  purpose: MessagePurpose;
  /** The other person's phone number (or their email address when channel is "email"). */
  otherNumber: string;
  body: string;
  providerSid: string | null;
  delivery: string;
  createdAt: string;
  /** sms (default), email, or form (the lead's own words from the website form). */
  channel: 'sms' | 'email' | 'form';
  leadId: string | null;
  reviewId: string | null;
}

/** What you pass to addMessage: the add-on fields are optional (plain caller texts don't need them). */
export type NewMessage = Omit<MessageRecord, 'channel' | 'leadId' | 'reviewId'> &
  Partial<Pick<MessageRecord, 'channel' | 'leadId' | 'reviewId'>>;

// ---------------------------------------------------------------------------
// Add-on: Review Requests
// ---------------------------------------------------------------------------

export type ReviewSource = 'call' | 'lead' | 'form' | 'dashboard';
/** pending = waiting to be sent; sending = being sent right now; not_sent = could not be texted. */
export type ReviewStatus = 'pending' | 'sending' | 'sent' | 'not_sent';

/**
 * One review request for one finished job. On purpose there is no field for a rating, a mood or
 * any other opinion: every customer gets the same text and the same link.
 */
export interface ReviewRequest {
  id: string;
  clientId: string;
  token: string;
  customerName: string | null;
  customerPhone: string;
  source: ReviewSource;
  callId: string | null;
  leadId: string | null;
  status: ReviewStatus;
  notSentReason: string | null;
  nextActionAt: string | null;
  sentAt: string | null;
  reminderAttemptedAt: string | null;
  reminderSentAt: string | null;
  firstTappedAt: string | null;
  lastTappedAt: string | null;
  tapCount: number;
  createdAt: string;
  updatedAt: string;
}

export type ReviewPatch = Partial<Pick<ReviewRequest, 'status' | 'notSentReason' | 'nextActionAt' | 'sentAt' | 'reminderSentAt'>>;

// ---------------------------------------------------------------------------
// Add-on: Lead Follow-Up
// ---------------------------------------------------------------------------

export type LeadStatus = 'new' | 'contacted' | 'replied' | 'booked' | 'stopped';
export const LEAD_STATUSES: LeadStatus[] = ['new', 'contacted', 'replied', 'booked', 'stopped'];
export type LeadSource = 'webhook' | 'email';

export interface LeadRecord {
  id: string;
  clientId: string;
  ref: string;
  source: LeadSource;
  name: string | null;
  phone: string | null;
  email: string | null;
  message: string | null;
  status: LeadStatus;
  stopReason: 'opted_out' | 'owner_done' | null;
  /** Automatic messages done so far. 0 = the first text is still to go. */
  touches: number;
  /** When the next automatic message is due. null = nothing scheduled. */
  nextActionAt: string | null;
  holdNote: string | null;
  firstContactAt: string | null;
  lastContactAt: string | null;
  repliedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type LeadPatch = Partial<Omit<LeadRecord, 'id' | 'clientId' | 'ref' | 'source' | 'createdAt' | 'updatedAt' | 'touches'>>;

/** An email to a business owner that failed to send and is waiting for another try. */
export interface QueuedOwnerEmail {
  id: string;
  clientId: string;
  subject: string;
  text: string;
  html: string;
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
  /** Finished or urgent calls the owner was never told about (something failed halfway), quiet since `beforeIso`. */
  listUnalertedCalls(sinceIso: string, beforeIso: string): Promise<CallRecord[]>;
  /** How many of one client's calls since `sinceIso` fit. `callerNumber: null` counts hidden numbers. */
  countCalls(f: { clientId: string; sinceIso: string; kind: 'answered_by_ai' | 'missed_and_alerted'; callerNumber?: string | null }): Promise<number>;
  countTextbacks(clientId: string, sinceIso: string): Promise<number>;

  /** True the first time only. */
  claimOnce(key: string, nowIso: string): Promise<boolean>;

  queueOwnerEmail(e: QueuedOwnerEmail): Promise<void>;
  /** Oldest first. */
  listQueuedOwnerEmails(limit: number): Promise<QueuedOwnerEmail[]>;
  deleteQueuedOwnerEmail(id: string): Promise<void>;

  addMessage(m: NewMessage): Promise<void>;
  listMessagesForCall(callId: string): Promise<MessageRecord[]>;
  lastTextbackTo(clientId: string, number: string): Promise<MessageRecord | null>;
  updateMessageDelivery(providerSid: string, delivery: string): Promise<void>;

  addOptOut(clientId: string, numberHash: string, nowIso: string): Promise<void>;
  removeOptOut(clientId: string, numberHash: string): Promise<void>;
  isOptedOut(clientId: string, numberHash: string): Promise<boolean>;

  // --- Review requests ---
  createReviewRequest(r: Omit<ReviewRequest, 'createdAt' | 'updatedAt'>): Promise<ReviewRequest>;
  getReviewRequest(id: string): Promise<ReviewRequest | null>;
  getReviewRequestByToken(token: string): Promise<ReviewRequest | null>;
  listReviewRequests(f: { clientIds: string[]; limit?: number }): Promise<ReviewRequest[]>;
  /** The most recent request to this phone since `sinceIso` (so nobody is asked twice in a row). */
  lastReviewRequestTo(clientId: string, phone: string, sinceIso: string): Promise<ReviewRequest | null>;
  /** Requests whose next step (the request itself, or the one reminder) is due. */
  listDueReviewRequests(nowIso: string): Promise<ReviewRequest[]>;
  updateReviewRequest(id: string, patch: ReviewPatch): Promise<void>;
  /** pending -> sending, exactly once. Returns true if this call won. */
  claimReviewSend(id: string, nowIso: string): Promise<boolean>;
  /** Marks the ONE reminder as attempted. False if one was already attempted, or the link was tapped. */
  claimReviewReminder(id: string, nowIso: string): Promise<boolean>;
  /** Counts a tap on the short link (and cancels the reminder). Returns the request, or null. */
  recordReviewTap(token: string, nowIso: string): Promise<ReviewRequest | null>;
  /** After STOP: nothing further is sent to this phone. */
  cancelReviewRequestsFor(clientId: string, phone: string, nowIso: string): Promise<void>;
  listMessagesForReview(reviewId: string): Promise<MessageRecord[]>;

  // --- Leads ---
  createLead(l: Omit<LeadRecord, 'ref' | 'createdAt' | 'updatedAt'> & { ref?: string }): Promise<LeadRecord>;
  getLead(id: string): Promise<LeadRecord | null>;
  getLeadByRef(clientId: string, ref: string): Promise<LeadRecord | null>;
  listLeads(f: { clientIds: string[]; status?: LeadStatus | 'any'; limit?: number }): Promise<LeadRecord[]>;
  /** The newest lead with this phone or email since `sinceIso`. */
  findRecentLead(clientId: string, who: { phone?: string | null; email?: string | null }, sinceIso: string): Promise<LeadRecord | null>;
  countLeadsSince(clientId: string, sinceIso: string): Promise<number>;
  /** Leads still being followed up whose next automatic message is due. */
  listDueLeads(nowIso: string): Promise<LeadRecord[]>;
  updateLead(id: string, patch: LeadPatch): Promise<void>;
  /**
   * Takes the next automatic message for a lead, exactly once: only succeeds if the lead is still
   * being followed up and nobody else has taken this step. Returns true if this call won.
   */
  claimLeadTouch(id: string, expectedTouches: number, nowIso: string): Promise<boolean>;
  /** After STOP: every lead with this phone that is still open is stopped for good. Returns how many. */
  stopLeadsFor(clientId: string, phone: string, nowIso: string): Promise<number>;
  listMessagesForLead(leadId: string): Promise<MessageRecord[]>;

  /** Deletes calls, texts, leads and review requests older than the cutoff. Returns how many calls were deleted. */
  deleteOlderThan(cutoffIso: string): Promise<number>;
}

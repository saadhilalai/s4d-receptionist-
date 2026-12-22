/**
 * Store backed by Cloudflare D1 (SQLite). In tests and the simulator the same code runs against
 * Node's built-in SQLite through a tiny adapter (sim/sqlite-d1.ts), so the SQL is always exercised.
 */
import { randomRef } from '../lib/crypto';
import type {
  CallFilter,
  CallOutcome,
  CallPatch,
  CallRecord,
  ClaimField,
  LeadPatch,
  LeadRecord,
  LeadStatus,
  MessageRecord,
  NewMessage,
  QueuedOwnerEmail,
  ReviewPatch,
  ReviewRequest,
  Store,
} from './types';

// --- The subset of the D1 API we use (matches @cloudflare/workers-types) ---
export interface D1Result<T = unknown> {
  results?: T[];
  success: boolean;
  meta: { changes?: number; [k: string]: unknown };
}
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}
export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  exec(query: string): Promise<unknown>;
}

type Row = Record<string, unknown>;

const CALL_COLUMNS: Record<keyof CallRecord, string> = {
  id: 'id',
  clientId: 'client_id',
  ref: 'ref',
  twilioCallSid: 'twilio_call_sid',
  provider: 'provider',
  providerCallId: 'provider_call_id',
  stage: 'stage',
  outcome: 'outcome',
  missedReason: 'missed_reason',
  status: 'status',
  callerNumber: 'caller_number',
  callerName: 'caller_name',
  callbackNumber: 'callback_number',
  serviceAddress: 'service_address',
  need: 'need',
  preferredTime: 'preferred_time',
  summary: 'summary',
  transcript: 'transcript_json',
  recordingUrl: 'recording_url',
  durationSec: 'duration_sec',
  urgency: 'urgency',
  urgentReason: 'urgent_reason',
  reviewFlags: 'review_flags',
  startedAt: 'started_at',
  endedAt: 'ended_at',
  aiConnectedAt: 'ai_connected_at',
  ownerNotifiedAt: 'owner_notified_at',
  urgentNotifiedAt: 'urgent_notified_at',
  textbackSentAt: 'textback_sent_at',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

const CLAIM_COLUMNS: Record<ClaimField, string> = {
  ownerNotifiedAt: 'owner_notified_at',
  urgentNotifiedAt: 'urgent_notified_at',
  textbackSentAt: 'textback_sent_at',
};

function toDb(key: keyof CallRecord, value: unknown): unknown {
  if (key === 'transcript' || key === 'reviewFlags') return JSON.stringify(value ?? []);
  return value === undefined ? null : value;
}

function parseJsonArray<T>(v: unknown): T[] {
  if (typeof v !== 'string' || !v) return [];
  try {
    const parsed: unknown = JSON.parse(v);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function rowToCall(r: Row): CallRecord {
  const s = (k: string) => (r[k] === null || r[k] === undefined ? null : String(r[k]));
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    ref: String(r.ref),
    twilioCallSid: s('twilio_call_sid'),
    provider: s('provider'),
    providerCallId: s('provider_call_id'),
    stage: String(r.stage) as CallRecord['stage'],
    outcome: s('outcome') as CallRecord['outcome'],
    missedReason: s('missed_reason') as CallRecord['missedReason'],
    status: String(r.status) as CallRecord['status'],
    callerNumber: s('caller_number'),
    callerName: s('caller_name'),
    callbackNumber: s('callback_number'),
    serviceAddress: s('service_address'),
    need: s('need'),
    preferredTime: s('preferred_time'),
    summary: s('summary'),
    transcript: parseJsonArray(r.transcript_json),
    recordingUrl: s('recording_url'),
    durationSec: r.duration_sec === null || r.duration_sec === undefined ? null : Number(r.duration_sec),
    urgency: (s('urgency') ?? 'none') as CallRecord['urgency'],
    urgentReason: s('urgent_reason'),
    reviewFlags: parseJsonArray(r.review_flags),
    startedAt: String(r.started_at),
    endedAt: s('ended_at'),
    aiConnectedAt: s('ai_connected_at'),
    ownerNotifiedAt: s('owner_notified_at'),
    urgentNotifiedAt: s('urgent_notified_at'),
    textbackSentAt: s('textback_sent_at'),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function rowToMessage(r: Row): MessageRecord {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    callId: r.call_id === null ? null : String(r.call_id),
    direction: String(r.direction) as MessageRecord['direction'],
    purpose: String(r.purpose) as MessageRecord['purpose'],
    otherNumber: String(r.other_number),
    body: String(r.body),
    providerSid: r.provider_sid === null ? null : String(r.provider_sid),
    delivery: String(r.delivery),
    createdAt: String(r.created_at),
    channel: (r.channel === 'email' || r.channel === 'form' ? r.channel : 'sms') as MessageRecord['channel'],
    leadId: r.lead_id === null || r.lead_id === undefined ? null : String(r.lead_id),
    reviewId: r.review_id === null || r.review_id === undefined ? null : String(r.review_id),
  };
}

const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

const REVIEW_COLUMNS: Record<keyof ReviewRequest, string> = {
  id: 'id',
  clientId: 'client_id',
  token: 'token',
  customerName: 'customer_name',
  customerPhone: 'customer_phone',
  source: 'source',
  callId: 'call_id',
  leadId: 'lead_id',
  status: 'status',
  notSentReason: 'not_sent_reason',
  nextActionAt: 'next_action_at',
  sentAt: 'sent_at',
  reminderAttemptedAt: 'reminder_attempted_at',
  reminderSentAt: 'reminder_sent_at',
  firstTappedAt: 'first_tapped_at',
  lastTappedAt: 'last_tapped_at',
  tapCount: 'tap_count',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

function rowToReview(r: Row): ReviewRequest {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    token: String(r.token),
    customerName: strOrNull(r.customer_name),
    customerPhone: String(r.customer_phone),
    source: String(r.source) as ReviewRequest['source'],
    callId: strOrNull(r.call_id),
    leadId: strOrNull(r.lead_id),
    status: String(r.status) as ReviewRequest['status'],
    notSentReason: strOrNull(r.not_sent_reason),
    nextActionAt: strOrNull(r.next_action_at),
    sentAt: strOrNull(r.sent_at),
    reminderAttemptedAt: strOrNull(r.reminder_attempted_at),
    reminderSentAt: strOrNull(r.reminder_sent_at),
    firstTappedAt: strOrNull(r.first_tapped_at),
    lastTappedAt: strOrNull(r.last_tapped_at),
    tapCount: Number(r.tap_count ?? 0),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

const LEAD_COLUMNS: Record<keyof LeadRecord, string> = {
  id: 'id',
  clientId: 'client_id',
  ref: 'ref',
  source: 'source',
  name: 'name',
  phone: 'phone',
  email: 'email',
  message: 'message',
  status: 'status',
  stopReason: 'stop_reason',
  touches: 'touches',
  nextActionAt: 'next_action_at',
  holdNote: 'hold_note',
  firstContactAt: 'first_contact_at',
  lastContactAt: 'last_contact_at',
  repliedAt: 'replied_at',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

function rowToLead(r: Row): LeadRecord {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    ref: String(r.ref),
    source: String(r.source) as LeadRecord['source'],
    name: strOrNull(r.name),
    phone: strOrNull(r.phone),
    email: strOrNull(r.email),
    message: strOrNull(r.message),
    status: String(r.status) as LeadStatus,
    stopReason: strOrNull(r.stop_reason) as LeadRecord['stopReason'],
    touches: Number(r.touches ?? 0),
    nextActionAt: strOrNull(r.next_action_at),
    holdNote: strOrNull(r.hold_note),
    firstContactAt: strOrNull(r.first_contact_at),
    lastContactAt: strOrNull(r.last_contact_at),
    repliedAt: strOrNull(r.replied_at),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export class D1Store implements Store {
  constructor(
    private db: D1Database,
    private now: () => Date = () => new Date(),
  ) {}

  async createCall(c: Omit<CallRecord, 'ref' | 'createdAt' | 'updatedAt'> & { ref?: string }): Promise<CallRecord> {
    const ts = this.now().toISOString();
    for (let attempt = 0; attempt < 5; attempt++) {
      const record: CallRecord = { ...c, ref: c.ref ?? randomRef(), createdAt: ts, updatedAt: ts };
      const keys = Object.keys(CALL_COLUMNS) as Array<keyof CallRecord>;
      const sql = `INSERT INTO calls (${keys.map((k) => CALL_COLUMNS[k]).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
      try {
        await this.db
          .prepare(sql)
          .bind(...keys.map((k) => toDb(k, record[k])))
          .run();
        return record;
      } catch (e) {
        // Retry only on a short-code collision; anything else is a real error.
        if (!c.ref && /UNIQUE/i.test(String(e)) && /ref/i.test(String(e))) continue;
        throw e;
      }
    }
    throw new Error('Could not create a unique call reference');
  }

  private async one(sql: string, ...args: unknown[]): Promise<CallRecord | null> {
    const r = await this.db
      .prepare(sql)
      .bind(...args)
      .first<Row>();
    return r ? rowToCall(r) : null;
  }

  getCall(id: string) {
    return this.one('SELECT * FROM calls WHERE id = ?', id);
  }

  getCallByTwilioSid(sid: string) {
    return this.one('SELECT * FROM calls WHERE twilio_call_sid = ?', sid);
  }

  getCallByProviderId(providerCallId: string) {
    return this.one('SELECT * FROM calls WHERE provider_call_id = ? ORDER BY started_at DESC LIMIT 1', providerCallId);
  }

  getCallByRef(clientId: string, ref: string) {
    return this.one('SELECT * FROM calls WHERE client_id = ? AND ref = ?', clientId, ref.toUpperCase());
  }

  findRecentCallFrom(clientId: string, number: string, sinceIso: string) {
    return this.one(
      'SELECT * FROM calls WHERE client_id = ? AND caller_number = ? AND started_at >= ? ORDER BY started_at DESC LIMIT 1',
      clientId,
      number,
      sinceIso,
    );
  }

  async listCalls(f: CallFilter): Promise<CallRecord[]> {
    const where: string[] = [];
    const args: unknown[] = [];
    if (f.clientIds) {
      if (!f.clientIds.length) return [];
      where.push(`client_id IN (${f.clientIds.map(() => '?').join(', ')})`);
      args.push(...f.clientIds);
    }
    if (f.outcome && f.outcome !== 'any') {
      where.push('outcome = ?');
      args.push(f.outcome);
    }
    if (f.status && f.status !== 'any') {
      where.push('status = ?');
      args.push(f.status);
    }
    if (f.urgentOnly) where.push("urgency != 'none'");
    const sql = `SELECT * FROM calls ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY started_at DESC LIMIT ?`;
    args.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
    const res = await this.db
      .prepare(sql)
      .bind(...args)
      .all<Row>();
    return (res.results ?? []).map(rowToCall);
  }

  async updateCall(id: string, patch: CallPatch): Promise<void> {
    const keys = (Object.keys(patch) as Array<keyof CallPatch>).filter((k) => patch[k] !== undefined);
    if (!keys.length) return;
    const sets = keys.map((k) => `${CALL_COLUMNS[k]} = ?`);
    sets.push('updated_at = ?');
    await this.db
      .prepare(`UPDATE calls SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...keys.map((k) => toDb(k, patch[k])), this.now().toISOString(), id)
      .run();
  }

  async claimOutcome(id: string, outcome: CallOutcome, nowIso: string): Promise<boolean> {
    const res = await this.db
      .prepare('UPDATE calls SET outcome = ?, updated_at = ? WHERE id = ? AND outcome IS NULL')
      .bind(outcome, nowIso, id)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async claim(id: string, field: ClaimField, nowIso: string): Promise<boolean> {
    const col = CLAIM_COLUMNS[field];
    const res = await this.db
      .prepare(`UPDATE calls SET ${col} = ?, updated_at = ? WHERE id = ? AND ${col} IS NULL`)
      .bind(nowIso, nowIso, id)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async listUnresolvedCalls(startedBeforeIso: string): Promise<CallRecord[]> {
    const res = await this.db
      .prepare('SELECT * FROM calls WHERE outcome IS NULL AND started_at < ? ORDER BY started_at ASC LIMIT 100')
      .bind(startedBeforeIso)
      .all<Row>();
    return (res.results ?? []).map(rowToCall);
  }

  async listUnalertedCalls(sinceIso: string, beforeIso: string): Promise<CallRecord[]> {
    const rows = await this.rows(
      `SELECT * FROM calls WHERE started_at >= ? AND updated_at < ?
         AND COALESCE(missed_reason, '') != 'client_paused' AND COALESCE(outcome, '') != 'owner_answered'
         AND ((outcome IS NOT NULL AND owner_notified_at IS NULL) OR (urgency != 'none' AND urgent_notified_at IS NULL))
       ORDER BY started_at ASC LIMIT 100`,
      sinceIso,
      beforeIso,
    );
    return rows.map(rowToCall);
  }

  async countCalls(f: Parameters<Store['countCalls']>[0]): Promise<number> {
    const kind = f.kind === 'answered_by_ai' ? 'ai_connected_at IS NOT NULL' : "outcome = 'missed' AND owner_notified_at IS NOT NULL";
    const args: unknown[] = [f.clientId, f.sinceIso];
    let who = '';
    if (f.callerNumber === null) who = ' AND caller_number IS NULL';
    else if (f.callerNumber !== undefined) {
      who = ' AND caller_number = ?';
      args.push(f.callerNumber);
    }
    const rows = await this.rows(`SELECT COUNT(*) AS n FROM calls WHERE client_id = ? AND started_at >= ? AND ${kind}${who}`, ...args);
    return Number(rows[0]?.n ?? 0);
  }

  async countTextbacks(clientId: string, sinceIso: string): Promise<number> {
    const rows = await this.rows(
      "SELECT COUNT(*) AS n FROM messages WHERE client_id = ? AND purpose = 'textback' AND direction = 'out' AND created_at >= ?",
      clientId,
      sinceIso,
    );
    return Number(rows[0]?.n ?? 0);
  }

  async claimOnce(key: string, nowIso: string): Promise<boolean> {
    const res = await this.db.prepare('INSERT OR IGNORE INTO once_keys (key, created_at) VALUES (?, ?)').bind(key, nowIso).run();
    return (res.meta.changes ?? 0) > 0;
  }

  async queueOwnerEmail(e: QueuedOwnerEmail): Promise<void> {
    await this.db
      .prepare('INSERT INTO owner_email_queue (id, client_id, subject, body_text, body_html, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(e.id, e.clientId, e.subject, e.text, e.html, e.createdAt)
      .run();
  }

  async listQueuedOwnerEmails(limit: number): Promise<QueuedOwnerEmail[]> {
    const rows = await this.rows('SELECT * FROM owner_email_queue ORDER BY created_at ASC LIMIT ?', limit);
    return rows.map((r) => ({
      id: String(r.id),
      clientId: String(r.client_id),
      subject: String(r.subject),
      text: String(r.body_text),
      html: String(r.body_html),
      createdAt: String(r.created_at),
    }));
  }

  async deleteQueuedOwnerEmail(id: string): Promise<void> {
    await this.db.prepare('DELETE FROM owner_email_queue WHERE id = ?').bind(id).run();
  }

  async addMessage(m: NewMessage): Promise<void> {
    await this.db
      .prepare(
        'INSERT INTO messages (id, client_id, call_id, direction, purpose, other_number, body, provider_sid, delivery, created_at, channel, lead_id, review_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(
        m.id,
        m.clientId,
        m.callId,
        m.direction,
        m.purpose,
        m.otherNumber,
        m.body,
        m.providerSid,
        m.delivery,
        m.createdAt,
        m.channel ?? 'sms',
        m.leadId ?? null,
        m.reviewId ?? null,
      )
      .run();
  }

  async listMessagesForCall(callId: string): Promise<MessageRecord[]> {
    const res = await this.db
      .prepare('SELECT * FROM messages WHERE call_id = ? ORDER BY created_at ASC, rowid ASC')
      .bind(callId)
      .all<Row>();
    return (res.results ?? []).map(rowToMessage);
  }

  async lastTextbackTo(clientId: string, number: string): Promise<MessageRecord | null> {
    const r = await this.db
      .prepare(
        "SELECT * FROM messages WHERE client_id = ? AND other_number = ? AND purpose = 'textback' AND direction = 'out' ORDER BY created_at DESC LIMIT 1",
      )
      .bind(clientId, number)
      .first<Row>();
    return r ? rowToMessage(r) : null;
  }

  async updateMessageDelivery(providerSid: string, delivery: string): Promise<void> {
    await this.db.prepare('UPDATE messages SET delivery = ? WHERE provider_sid = ?').bind(delivery, providerSid).run();
  }

  async addOptOut(clientId: string, numberHash: string, nowIso: string): Promise<void> {
    await this.db
      .prepare('INSERT OR IGNORE INTO opt_outs (client_id, number_hash, created_at) VALUES (?, ?, ?)')
      .bind(clientId, numberHash, nowIso)
      .run();
  }

  async removeOptOut(clientId: string, numberHash: string): Promise<void> {
    await this.db.prepare('DELETE FROM opt_outs WHERE client_id = ? AND number_hash = ?').bind(clientId, numberHash).run();
  }

  async isOptedOut(clientId: string, numberHash: string): Promise<boolean> {
    const r = await this.db
      .prepare('SELECT 1 AS x FROM opt_outs WHERE client_id = ? AND number_hash = ?')
      .bind(clientId, numberHash)
      .first<Row>();
    return r !== null;
  }

  // =====================================================================
  // Review requests
  // =====================================================================

  private async insert<T extends object>(table: string, columns: Record<keyof T, string>, record: T): Promise<void> {
    const keys = Object.keys(columns) as Array<keyof T>;
    await this.db
      .prepare(`INSERT INTO ${table} (${keys.map((k) => columns[k]).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
      .bind(...keys.map((k) => (record[k] === undefined ? null : record[k])))
      .run();
  }

  private async patch<T extends object>(table: string, columns: Record<keyof T, string>, id: string, patch: Partial<T>): Promise<void> {
    const keys = (Object.keys(patch) as Array<keyof T>).filter((k) => patch[k] !== undefined && columns[k]);
    if (!keys.length) return;
    const sets = [...keys.map((k) => `${columns[k]} = ?`), 'updated_at = ?'];
    await this.db
      .prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...keys.map((k) => patch[k]), this.now().toISOString(), id)
      .run();
  }

  private async rows(sql: string, ...args: unknown[]): Promise<Row[]> {
    const res = await this.db
      .prepare(sql)
      .bind(...args)
      .all<Row>();
    return res.results ?? [];
  }

  async createReviewRequest(r: Omit<ReviewRequest, 'createdAt' | 'updatedAt'>): Promise<ReviewRequest> {
    const ts = this.now().toISOString();
    const record: ReviewRequest = { ...r, createdAt: ts, updatedAt: ts };
    await this.insert('review_requests', REVIEW_COLUMNS, record);
    return record;
  }

  async getReviewRequest(id: string): Promise<ReviewRequest | null> {
    const r = (await this.rows('SELECT * FROM review_requests WHERE id = ?', id))[0];
    return r ? rowToReview(r) : null;
  }

  async getReviewRequestByToken(token: string): Promise<ReviewRequest | null> {
    const r = (await this.rows('SELECT * FROM review_requests WHERE token = ?', token))[0];
    return r ? rowToReview(r) : null;
  }

  async listReviewRequests(f: { clientIds: string[]; limit?: number }): Promise<ReviewRequest[]> {
    if (!f.clientIds.length) return [];
    const rows = await this.rows(
      `SELECT * FROM review_requests WHERE client_id IN (${f.clientIds.map(() => '?').join(', ')}) ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      ...f.clientIds,
      Math.min(Math.max(f.limit ?? 100, 1), 500),
    );
    return rows.map(rowToReview);
  }

  async lastReviewRequestTo(clientId: string, phone: string, sinceIso: string): Promise<ReviewRequest | null> {
    const r = (
      await this.rows(
        'SELECT * FROM review_requests WHERE client_id = ? AND customer_phone = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1',
        clientId,
        phone,
        sinceIso,
      )
    )[0];
    return r ? rowToReview(r) : null;
  }

  async listDueReviewRequests(nowIso: string): Promise<ReviewRequest[]> {
    const rows = await this.rows(
      "SELECT * FROM review_requests WHERE next_action_at IS NOT NULL AND next_action_at <= ? AND status IN ('pending', 'sent') ORDER BY next_action_at ASC LIMIT 200",
      nowIso,
    );
    return rows.map(rowToReview);
  }

  updateReviewRequest(id: string, patch: ReviewPatch): Promise<void> {
    return this.patch<ReviewRequest>('review_requests', REVIEW_COLUMNS, id, patch);
  }

  async claimReviewSend(id: string, nowIso: string): Promise<boolean> {
    const res = await this.db
      .prepare("UPDATE review_requests SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'pending'")
      .bind(nowIso, id)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async claimReviewReminder(id: string, nowIso: string): Promise<boolean> {
    // The WHERE clause is the "never more than one reminder" rule: once reminder_attempted_at is set,
    // this can never succeed again for that request.
    const res = await this.db
      .prepare(
        "UPDATE review_requests SET reminder_attempted_at = ?, next_action_at = NULL, updated_at = ? WHERE id = ? AND status = 'sent' AND reminder_attempted_at IS NULL AND first_tapped_at IS NULL",
      )
      .bind(nowIso, nowIso, id)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async recordReviewTap(token: string, nowIso: string): Promise<ReviewRequest | null> {
    const res = await this.db
      .prepare(
        'UPDATE review_requests SET tap_count = tap_count + 1, last_tapped_at = ?, first_tapped_at = COALESCE(first_tapped_at, ?), next_action_at = NULL, updated_at = ? WHERE token = ?',
      )
      .bind(nowIso, nowIso, nowIso, token)
      .run();
    return (res.meta.changes ?? 0) > 0 ? this.getReviewRequestByToken(token) : null;
  }

  async cancelReviewRequestsFor(clientId: string, phone: string, nowIso: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE review_requests SET status = 'not_sent', not_sent_reason = 'opted_out', next_action_at = NULL, updated_at = ? WHERE client_id = ? AND customer_phone = ? AND status = 'pending'",
      )
      .bind(nowIso, clientId, phone)
      .run();
    await this.db
      .prepare('UPDATE review_requests SET next_action_at = NULL, updated_at = ? WHERE client_id = ? AND customer_phone = ? AND next_action_at IS NOT NULL')
      .bind(nowIso, clientId, phone)
      .run();
  }

  async listMessagesForReview(reviewId: string): Promise<MessageRecord[]> {
    return (await this.rows('SELECT * FROM messages WHERE review_id = ? ORDER BY created_at ASC, rowid ASC', reviewId)).map(rowToMessage);
  }

  // =====================================================================
  // Leads
  // =====================================================================

  async createLead(l: Omit<LeadRecord, 'ref' | 'createdAt' | 'updatedAt'> & { ref?: string }): Promise<LeadRecord> {
    const ts = this.now().toISOString();
    for (let attempt = 0; attempt < 5; attempt++) {
      // Lead codes start with L and are 5 characters, so they can never be mixed up with a call code (4).
      const record: LeadRecord = { ...l, ref: l.ref ?? `L${randomRef()}`, createdAt: ts, updatedAt: ts };
      try {
        await this.insert('leads', LEAD_COLUMNS, record);
        return record;
      } catch (e) {
        if (!l.ref && /UNIQUE/i.test(String(e)) && /ref/i.test(String(e))) continue;
        throw e;
      }
    }
    throw new Error('Could not create a unique lead reference');
  }

  async getLead(id: string): Promise<LeadRecord | null> {
    const r = (await this.rows('SELECT * FROM leads WHERE id = ?', id))[0];
    return r ? rowToLead(r) : null;
  }

  async getLeadByRef(clientId: string, ref: string): Promise<LeadRecord | null> {
    const r = (await this.rows('SELECT * FROM leads WHERE client_id = ? AND ref = ?', clientId, ref.toUpperCase()))[0];
    return r ? rowToLead(r) : null;
  }

  async listLeads(f: { clientIds: string[]; status?: LeadStatus | 'any'; limit?: number }): Promise<LeadRecord[]> {
    if (!f.clientIds.length) return [];
    const where = [`client_id IN (${f.clientIds.map(() => '?').join(', ')})`];
    const args: unknown[] = [...f.clientIds];
    if (f.status && f.status !== 'any') {
      where.push('status = ?');
      args.push(f.status);
    }
    args.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
    return (await this.rows(`SELECT * FROM leads WHERE ${where.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT ?`, ...args)).map(rowToLead);
  }

  async findRecentLead(clientId: string, who: { phone?: string | null; email?: string | null }, sinceIso: string): Promise<LeadRecord | null> {
    const match: string[] = [];
    const args: unknown[] = [clientId, sinceIso];
    if (who.phone) {
      match.push('phone = ?');
      args.push(who.phone);
    }
    if (who.email) {
      match.push('email = ?');
      args.push(who.email.toLowerCase());
    }
    if (!match.length) return null;
    const r = (
      await this.rows(
        `SELECT * FROM leads WHERE client_id = ? AND created_at >= ? AND (${match.join(' OR ')}) ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        ...args,
      )
    )[0];
    return r ? rowToLead(r) : null;
  }

  async countLeadsSince(clientId: string, sinceIso: string): Promise<number> {
    const r = (await this.rows('SELECT COUNT(*) AS n FROM leads WHERE client_id = ? AND created_at >= ?', clientId, sinceIso))[0];
    return Number(r?.n ?? 0);
  }

  async listDueLeads(nowIso: string): Promise<LeadRecord[]> {
    const rows = await this.rows(
      "SELECT * FROM leads WHERE next_action_at IS NOT NULL AND next_action_at <= ? AND status IN ('new', 'contacted') ORDER BY next_action_at ASC LIMIT 200",
      nowIso,
    );
    return rows.map(rowToLead);
  }

  updateLead(id: string, patch: LeadPatch): Promise<void> {
    return this.patch<LeadRecord>('leads', LEAD_COLUMNS, id, patch);
  }

  async claimLeadTouch(id: string, expectedTouches: number, nowIso: string): Promise<boolean> {
    // Follow-ups stop the moment the lead replies, books, opts out or is marked done: any of those
    // changes the status, and then this can no longer succeed.
    const res = await this.db
      .prepare(
        "UPDATE leads SET touches = touches + 1, next_action_at = NULL, updated_at = ? WHERE id = ? AND touches = ? AND next_action_at IS NOT NULL AND status IN ('new', 'contacted')",
      )
      .bind(nowIso, id, expectedTouches)
      .run();
    return (res.meta.changes ?? 0) > 0;
  }

  async stopLeadsFor(clientId: string, phone: string, nowIso: string): Promise<number> {
    const res = await this.db
      .prepare(
        "UPDATE leads SET status = 'stopped', stop_reason = 'opted_out', next_action_at = NULL, updated_at = ? WHERE client_id = ? AND phone = ? AND status IN ('new', 'contacted', 'replied')",
      )
      .bind(nowIso, clientId, phone)
      .run();
    return res.meta.changes ?? 0;
  }

  async listMessagesForLead(leadId: string): Promise<MessageRecord[]> {
    return (await this.rows('SELECT * FROM messages WHERE lead_id = ? ORDER BY created_at ASC, rowid ASC', leadId)).map(rowToMessage);
  }

  async deleteOlderThan(cutoffIso: string): Promise<number> {
    await this.db
      .prepare('DELETE FROM messages WHERE created_at < ? OR call_id IN (SELECT id FROM calls WHERE started_at < ?)')
      .bind(cutoffIso, cutoffIso)
      .run();
    await this.db.prepare('DELETE FROM review_requests WHERE created_at < ?').bind(cutoffIso).run();
    await this.db.prepare('DELETE FROM leads WHERE created_at < ?').bind(cutoffIso).run();
    await this.db.prepare('DELETE FROM owner_email_queue WHERE created_at < ?').bind(cutoffIso).run();
    await this.db.prepare('DELETE FROM once_keys WHERE created_at < ?').bind(cutoffIso).run();
    const res = await this.db.prepare('DELETE FROM calls WHERE started_at < ?').bind(cutoffIso).run();
    return res.meta.changes ?? 0;
  }
}

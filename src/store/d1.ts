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
  MessageRecord,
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

  async listStaleAiCalls(olderThanIso: string): Promise<CallRecord[]> {
    const res = await this.db
      .prepare(
        "SELECT * FROM calls WHERE stage IN ('ai_connected', 'ended') AND ai_connected_at IS NOT NULL AND outcome IS NULL AND ai_connected_at < ? LIMIT 100",
      )
      .bind(olderThanIso)
      .all<Row>();
    return (res.results ?? []).map(rowToCall);
  }

  async addMessage(m: MessageRecord): Promise<void> {
    await this.db
      .prepare(
        'INSERT INTO messages (id, client_id, call_id, direction, purpose, other_number, body, provider_sid, delivery, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(m.id, m.clientId, m.callId, m.direction, m.purpose, m.otherNumber, m.body, m.providerSid, m.delivery, m.createdAt)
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

  async deleteOlderThan(cutoffIso: string): Promise<number> {
    await this.db
      .prepare('DELETE FROM messages WHERE created_at < ? OR call_id IN (SELECT id FROM calls WHERE started_at < ?)')
      .bind(cutoffIso, cutoffIso)
      .run();
    const res = await this.db.prepare('DELETE FROM calls WHERE started_at < ?').bind(cutoffIso).run();
    return res.meta.changes ?? 0;
  }
}

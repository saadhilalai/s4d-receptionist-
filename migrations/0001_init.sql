-- Never Miss a Job: initial schema.
-- We keep only what is needed to call the customer back and run the business.
-- Old rows are deleted automatically after DATA_RETENTION_DAYS (the 5-minute sweep in src/services/calls.ts).

CREATE TABLE IF NOT EXISTS calls (
  id                 TEXT PRIMARY KEY,
  client_id          TEXT NOT NULL,
  ref                TEXT NOT NULL,              -- short code the owner can text back, e.g. "K7Q2"
  twilio_call_sid    TEXT UNIQUE,
  provider           TEXT,                       -- retell | vapi | elevenlabs | fake
  provider_call_id   TEXT,
  stage              TEXT NOT NULL,              -- received | ringing_owner | owner_answered | ai_connected | ended
  outcome            TEXT,                       -- NULL while in progress | ai_answered | owner_answered | missed
  missed_reason      TEXT,
  status             TEXT NOT NULL DEFAULT 'new',-- new | called_back | booked
  caller_number      TEXT,                       -- E.164, NULL when caller ID is blocked
  caller_name        TEXT,
  callback_number    TEXT,
  service_address    TEXT,
  need               TEXT,
  preferred_time     TEXT,
  summary            TEXT,
  transcript_json    TEXT,                       -- JSON array of {role, text}
  recording_url      TEXT,                       -- link at the AI provider; we never store audio
  duration_sec       INTEGER,
  urgency            TEXT NOT NULL DEFAULT 'none', -- none | urgent | safety
  urgent_reason      TEXT,
  review_flags       TEXT,                       -- JSON array, e.g. assistant may have mentioned a price
  started_at         TEXT NOT NULL,
  ended_at           TEXT,
  ai_connected_at    TEXT,
  owner_notified_at  TEXT,
  urgent_notified_at TEXT,
  textback_sent_at   TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_calls_client_started ON calls (client_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_calls_caller ON calls (client_id, caller_number, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_calls_provider ON calls (provider_call_id);
CREATE INDEX IF NOT EXISTS idx_calls_started ON calls (started_at);
CREATE INDEX IF NOT EXISTS idx_calls_open ON calls (outcome, started_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_calls_ref ON calls (client_id, ref);

-- Texts to and from callers (owner alerts are not stored here).
CREATE TABLE IF NOT EXISTS messages (
  id            TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL,
  call_id       TEXT,
  direction     TEXT NOT NULL,                   -- in | out
  purpose       TEXT NOT NULL,                   -- textback | reply | safety | keyword_reply | inbound
  other_number  TEXT NOT NULL,                   -- the caller's number
  body          TEXT NOT NULL,
  provider_sid  TEXT,
  delivery      TEXT NOT NULL,                   -- logged | queued | sent | delivered | failed | received
  created_at    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_call ON messages (call_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_number ON messages (client_id, other_number, created_at);

-- People who replied STOP. Stored as a one-way hash, not the phone number.
CREATE TABLE IF NOT EXISTS opt_outs (
  client_id   TEXT NOT NULL,
  number_hash TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (client_id, number_hash)
);

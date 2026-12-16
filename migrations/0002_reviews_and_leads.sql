-- Add-ons: Review Requests and Lead Follow-Up.
-- Apply with: npm run cf:migrate

-- One row per finished job the owner marked "done". Every customer gets the same request:
-- there is deliberately NO column for how the customer felt, a rating, or anything like it.
CREATE TABLE IF NOT EXISTS review_requests (
  id                    TEXT PRIMARY KEY,
  client_id             TEXT NOT NULL,
  token                 TEXT NOT NULL UNIQUE,       -- the short link: /r/<token>
  customer_name         TEXT,
  customer_phone        TEXT NOT NULL,              -- E.164
  source                TEXT NOT NULL,              -- call | lead | form | dashboard
  call_id               TEXT,
  lead_id               TEXT,
  status                TEXT NOT NULL,              -- pending | sending | sent | not_sent
  not_sent_reason       TEXT,                       -- opted_out | not_registered | send_failed
  next_action_at        TEXT,                       -- when the request or the one reminder is due; NULL = nothing left to do
  sent_at               TEXT,
  reminder_attempted_at TEXT,                       -- set exactly once: there is never a second reminder
  reminder_sent_at      TEXT,
  first_tapped_at       TEXT,
  last_tapped_at        TEXT,
  tap_count             INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reviews_client ON review_requests (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reviews_due ON review_requests (next_action_at);
CREATE INDEX IF NOT EXISTS idx_reviews_phone ON review_requests (client_id, customer_phone, created_at DESC);

-- People who contacted the business through a website form or a forwarded email.
CREATE TABLE IF NOT EXISTS leads (
  id               TEXT PRIMARY KEY,
  client_id        TEXT NOT NULL,
  ref              TEXT NOT NULL,                   -- short code the owner can text back, e.g. "L7Q2K"
  source           TEXT NOT NULL,                   -- webhook | email
  name             TEXT,
  phone            TEXT,                            -- E.164, only if the lead gave it
  email            TEXT,
  message          TEXT,
  status           TEXT NOT NULL,                   -- new | contacted | replied | booked | stopped
  stop_reason      TEXT,                            -- opted_out | owner_done
  touches          INTEGER NOT NULL DEFAULT 0,      -- automatic messages done so far (0 = first text still to go)
  next_action_at   TEXT,                            -- when the next automatic message is due; NULL = none
  hold_note        TEXT,                            -- why nothing automatic was sent (e.g. too many leads at once)
  first_contact_at TEXT,
  last_contact_at  TEXT,
  replied_at       TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_ref ON leads (client_id, ref);
CREATE INDEX IF NOT EXISTS idx_leads_client ON leads (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_due ON leads (next_action_at);
CREATE INDEX IF NOT EXISTS idx_leads_phone ON leads (client_id, phone, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_email ON leads (client_id, email, created_at DESC);

-- Texts and emails with leads and review customers are kept in the same messages table as caller texts.
ALTER TABLE messages ADD COLUMN channel TEXT NOT NULL DEFAULT 'sms';   -- sms | email | form
ALTER TABLE messages ADD COLUMN lead_id TEXT;
ALTER TABLE messages ADD COLUMN review_id TEXT;
CREATE INDEX IF NOT EXISTS idx_messages_lead ON messages (lead_id, created_at);

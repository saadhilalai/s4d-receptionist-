-- Owner emails that could not be sent (the email company was down). The 5-minute job tries again for a day.
CREATE TABLE IF NOT EXISTS owner_email_queue (
  id          TEXT PRIMARY KEY,
  client_id   TEXT NOT NULL,
  subject     TEXT NOT NULL,
  body_text   TEXT NOT NULL,
  body_html   TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_owner_email_queue_created ON owner_email_queue (created_at);

-- Things that may happen only once, e.g. "told the owner today that the call limit was reached".
CREATE TABLE IF NOT EXISTS once_keys (
  key         TEXT PRIMARY KEY,
  created_at  TEXT NOT NULL
);

-- For counting recent texts against the hourly and daily limits.
CREATE INDEX IF NOT EXISTS idx_messages_purpose ON messages (client_id, purpose, created_at);

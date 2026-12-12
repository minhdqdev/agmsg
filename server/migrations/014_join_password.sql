-- A team's optional join password (accounts profile). Only a salted scrypt hash
-- is kept. The failure counter bounds online guessing per team.
CREATE TABLE IF NOT EXISTS team_join_passwords (
  team_id UUID PRIMARY KEY REFERENCES teams (team_id) ON DELETE CASCADE,
  salt BYTEA NOT NULL CHECK (octet_length(salt) = 16),
  hash BYTEA NOT NULL CHECK (octet_length(hash) = 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ,
  failed_count INTEGER NOT NULL DEFAULT 0,
  window_start TIMESTAMPTZ
);

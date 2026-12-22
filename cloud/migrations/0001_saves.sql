-- One row per cloud game. file_key names the newest copy's file in R2.
-- owner is a versioned SHA-256 of the sign-in email, never the email itself.
CREATE TABLE saves (
  owner         TEXT    NOT NULL,
  slot_id       TEXT    NOT NULL,
  revision      INTEGER NOT NULL,
  file_key      TEXT    NOT NULL UNIQUE,
  bytes         INTEGER NOT NULL,
  name          TEXT,
  country       TEXT,
  game_date     TEXT,
  round         INTEGER,
  scenario_name TEXT,
  device        TEXT,
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL,
  PRIMARY KEY (owner, slot_id)
);

-- One row per kept copy, the newest one included. Every copy has its own file.
CREATE TABLE save_copies (
  owner     TEXT    NOT NULL,
  slot_id   TEXT    NOT NULL,
  revision  INTEGER NOT NULL,
  file_key  TEXT    NOT NULL UNIQUE,
  bytes     INTEGER NOT NULL,
  name          TEXT,
  country       TEXT,
  game_date     TEXT,
  round         INTEGER,
  scenario_name TEXT,
  device        TEXT,
  saved_at  TEXT    NOT NULL,
  PRIMARY KEY (owner, slot_id, revision)
);

-- Uploads per person per UTC day, for the daily limit.
CREATE TABLE upload_days (
  owner   TEXT    NOT NULL,
  day     TEXT    NOT NULL,
  uploads INTEGER NOT NULL,
  PRIMARY KEY (owner, day)
);

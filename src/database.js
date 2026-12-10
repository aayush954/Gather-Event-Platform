const { DatabaseSync } = require("node:sqlite");
const { DB_PATH } = require("./config");

const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS organizations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL COLLATE NOCASE,
    email_verified_at TEXT,
    phone TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    logo TEXT DEFAULT '',
    description TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auth_tokens (
    token_hash TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('verify_email','reset_password')),
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS admins (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY,
    admin_id TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    description TEXT DEFAULT '',
    category TEXT DEFAULT '',
    event_date TEXT NOT NULL,
    time_zone TEXT NOT NULL DEFAULT 'UTC',
    start_time TEXT DEFAULT '',
    end_time TEXT DEFAULT '',
    venue TEXT DEFAULT '',
    mode TEXT DEFAULT 'offline',
    organizer TEXT DEFAULT '',
    contact_email TEXT DEFAULT '',
    banner TEXT DEFAULT '',
    logo TEXT DEFAULT '',
    published INTEGER NOT NULL DEFAULT 0,
    registrations_open INTEGER NOT NULL DEFAULT 1,
    registration_start TEXT DEFAULT '',
    registration_end TEXT DEFAULT '',
    capacity INTEGER NOT NULL DEFAULT 0,
    cancelled INTEGER NOT NULL DEFAULT 0,
    video_url TEXT DEFAULT '',
    images_json TEXT NOT NULL DEFAULT '[]',
    page_json TEXT NOT NULL DEFAULT '{}',
    form_json TEXT NOT NULL DEFAULT '[]',
    tickets_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS registrations (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    ticket_name TEXT NOT NULL,
    participant_email TEXT NOT NULL,
    participant_name TEXT NOT NULL,
    participant_phone TEXT DEFAULT '',
    fields_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS uploads (
    id TEXT PRIMARY KEY,
    event_id TEXT REFERENCES events(id) ON DELETE CASCADE,
    organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
    visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
    storage_name TEXT UNIQUE NOT NULL,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS registrations_event_idx
    ON registrations(event_id, created_at);
  CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
`);

// Existing installs may predate these optional event fields.
const eventColumns = new Set(
  db
    .prepare("PRAGMA table_info(events)")
    .all()
    .map((row) => row.name),
);
const organizationColumns = new Set(
  db
    .prepare("PRAGMA table_info(organizations)")
    .all()
    .map((row) => row.name),
);
if (!organizationColumns.has("email_verified_at")) {
  db.exec("ALTER TABLE organizations ADD COLUMN email_verified_at TEXT");
  // Existing accounts predate verification; keep their access working.
  db.exec("UPDATE organizations SET email_verified_at=datetime('now')");
}
if (!eventColumns.has("time_zone"))
  db.exec(
    "ALTER TABLE events ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'UTC'",
  );
if (!eventColumns.has("cancelled"))
  db.exec("ALTER TABLE events ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0");
if (!eventColumns.has("video_url"))
  db.exec("ALTER TABLE events ADD COLUMN video_url TEXT DEFAULT ''");
if (!eventColumns.has("images_json"))
  db.exec(
    "ALTER TABLE events ADD COLUMN images_json TEXT NOT NULL DEFAULT '[]'",
  );

module.exports = db;

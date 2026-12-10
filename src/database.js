const { DatabaseSync } = require("node:sqlite");
const { DB_PATH } = require("./config");

const schema = `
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

  CREATE TABLE IF NOT EXISTS rate_limits (
    bucket_key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    reset_at BIGINT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS registrations_event_idx
    ON registrations(event_id, created_at);
  CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS rate_limits_reset_idx ON rate_limits(reset_at);
`;

const isPostgres = Boolean(process.env.DATABASE_URL);
let sqlite;
let pool;
let initialized = false;
let lastRateLimitCleanupAt = 0;

function postgresPoolConfig(connectionString) {
  const url = new URL(connectionString);
  const sslMode = (url.searchParams.get("sslmode") || "").toLowerCase();
  const isLocalHost = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  const config = {
    max: process.env.VERCEL ? 3 : 10,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
  };
  if (!isLocalHost && sslMode !== "disable") {
    if (["require", "prefer", "allow"].includes(sslMode)) {
      url.searchParams.delete("sslmode");
    }
    config.ssl = ["verify-ca", "verify-full"].includes(sslMode)
      ? { rejectUnauthorized: true }
      : { rejectUnauthorized: false };
  }
  config.connectionString = url.toString();
  return config;
}

const normalizeSql = (sql) => {
  let index = 0;
  return sql
    .replace(
      /datetime\('now'\)/gi,
      "to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS')",
    )
    .replace(/date\(([^)]+)\)/gi, "CAST($1 AS DATE)")
    .replace(/COLLATE\s+NOCASE/gi, "")
    .replace(/\?/g, () => `$${++index}`);
};

function sqliteDatabase(connection = sqlite) {
  const adapter = {
    one(sql, params = []) {
      return connection.prepare(sql).get(...params) || null;
    },
    all(sql, params = []) {
      return connection.prepare(sql).all(...params);
    },
    run(sql, params = []) {
      const result = connection.prepare(sql).run(...params);
      return { changes: Number(result.changes) };
    },
    exec(sql) {
      connection.exec(sql);
    },
    async lockEvent(slug) {
      return this.one("SELECT id FROM events WHERE slug=?", [slug]);
    },
  };
  adapter.prepare = (sql) => ({
    get: (...params) => adapter.one(sql, params),
    all: (...params) => adapter.all(sql, params),
    run: (...params) => adapter.run(sql, params),
  });
  return adapter;
}

function postgresDatabase(connection = pool) {
  const adapter = {
    async one(sql, params = []) {
      const result = await connection.query(normalizeSql(sql), params);
      return result.rows[0] || null;
    },
    async all(sql, params = []) {
      const result = await connection.query(normalizeSql(sql), params);
      return result.rows;
    },
    async run(sql, params = []) {
      const result = await connection.query(normalizeSql(sql), params);
      return { changes: Number(result.rowCount || 0) };
    },
    async exec(sql) {
      await connection.query(normalizeSql(sql));
    },
    async lockEvent(slug) {
      return this.one("SELECT id FROM events WHERE slug=? FOR UPDATE", [slug]);
    },
  };
  adapter.prepare = (sql) => ({
    get: (...params) => adapter.one(sql, params),
    all: (...params) => adapter.all(sql, params),
    run: (...params) => adapter.run(sql, params),
  });
  return adapter;
}

const db = {
  isPostgres,
  async initialize() {
    if (initialized) return;
    if (process.env.VERCEL && !isPostgres)
      throw new Error(
        "DATABASE_URL must point to a persistent PostgreSQL database on Vercel.",
      );
    if (isPostgres) {
      if (process.env.VERCEL && !process.env.SUPABASE_URL)
        throw new Error(
          "SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for Vercel storage.",
        );
      const { Pool, types } = require("pg");
      types.setTypeParser(20, Number);
      pool = new Pool(postgresPoolConfig(process.env.DATABASE_URL));
      const pg = postgresDatabase();
      const pgSchema = schema
        .replace(/PRAGMA[^;]*;/g, "")
        .replace(/COLLATE\s+NOCASE/gi, "")
        .replace(
          /TEXT NOT NULL DEFAULT \(datetime\('now'\)\)/gi,
          "TEXT NOT NULL DEFAULT (to_char(CURRENT_TIMESTAMP, 'YYYY-MM-DD HH24:MI:SS'))",
        );
      await pg.exec(pgSchema);
      await pg.exec(`
        ALTER TABLE organizations ADD COLUMN IF NOT EXISTS email_verified_at TEXT;
        ALTER TABLE events ADD COLUMN IF NOT EXISTS time_zone TEXT NOT NULL DEFAULT 'UTC';
        ALTER TABLE events ADD COLUMN IF NOT EXISTS cancelled INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE events ADD COLUMN IF NOT EXISTS video_url TEXT DEFAULT '';
        ALTER TABLE events ADD COLUMN IF NOT EXISTS images_json TEXT NOT NULL DEFAULT '[]';
      `);
      await pg.exec(`
        ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
        ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
        ALTER TABLE auth_tokens ENABLE ROW LEVEL SECURITY;
        ALTER TABLE admins ENABLE ROW LEVEL SECURITY;
        ALTER TABLE admin_sessions ENABLE ROW LEVEL SECURITY;
        ALTER TABLE events ENABLE ROW LEVEL SECURITY;
        ALTER TABLE registrations ENABLE ROW LEVEL SECURITY;
        ALTER TABLE uploads ENABLE ROW LEVEL SECURITY;
        ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;

        DO $$
        BEGIN
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
            EXECUTE 'REVOKE ALL ON TABLE public.organizations, public.sessions, public.auth_tokens, public.admins, public.admin_sessions, public.events, public.registrations, public.uploads, public.rate_limits FROM anon';
          END IF;
          IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
            EXECUTE 'REVOKE ALL ON TABLE public.organizations, public.sessions, public.auth_tokens, public.admins, public.admin_sessions, public.events, public.registrations, public.uploads, public.rate_limits FROM authenticated';
          END IF;
        END;
        $$;
      `);
    } else {
      const fs = require("node:fs");
      const path = require("node:path");
      fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
      sqlite = new DatabaseSync(DB_PATH);
      sqlite.exec(
        "PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;",
      );
      sqlite.exec(schema);
      const columns = (table) =>
        new Set(
          sqlite
            .prepare(`PRAGMA table_info(${table})`)
            .all()
            .map((row) => row.name),
        );
      const eventColumns = columns("events");
      const organizationColumns = columns("organizations");
      if (!organizationColumns.has("email_verified_at")) {
        sqlite.exec(
          "ALTER TABLE organizations ADD COLUMN email_verified_at TEXT",
        );
        sqlite.exec(
          "UPDATE organizations SET email_verified_at=datetime('now')",
        );
      }
      if (!eventColumns.has("time_zone"))
        sqlite.exec(
          "ALTER TABLE events ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'UTC'",
        );
      if (!eventColumns.has("cancelled"))
        sqlite.exec(
          "ALTER TABLE events ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0",
        );
      if (!eventColumns.has("video_url"))
        sqlite.exec("ALTER TABLE events ADD COLUMN video_url TEXT DEFAULT ''");
      if (!eventColumns.has("images_json"))
        sqlite.exec(
          "ALTER TABLE events ADD COLUMN images_json TEXT NOT NULL DEFAULT '[]'",
        );
    }
    initialized = true;
  },
  one(...args) {
    return isPostgres
      ? postgresDatabase().one(...args)
      : sqliteDatabase().one(...args);
  },
  all(...args) {
    return isPostgres
      ? postgresDatabase().all(...args)
      : sqliteDatabase().all(...args);
  },
  run(...args) {
    return isPostgres
      ? postgresDatabase().run(...args)
      : sqliteDatabase().run(...args);
  },
  exec(...args) {
    return isPostgres
      ? postgresDatabase().exec(...args)
      : sqliteDatabase().exec(...args);
  },
  prepare(sql) {
    return {
      get: (...params) => this.one(sql, params),
      all: (...params) => this.all(sql, params),
      run: (...params) => this.run(sql, params),
    };
  },
  async consumeRateLimit(bucketKey, now, windowMs) {
    const nextReset = now + windowMs;
    let row;
    if (isPostgres) {
      const result = await pool.query(
        `INSERT INTO rate_limits(bucket_key,count,reset_at)
         VALUES($1,1,$2)
         ON CONFLICT(bucket_key) DO UPDATE SET
           count=CASE WHEN rate_limits.reset_at <= $3 THEN 1 ELSE rate_limits.count + 1 END,
           reset_at=CASE WHEN rate_limits.reset_at <= $3 THEN EXCLUDED.reset_at ELSE rate_limits.reset_at END
         RETURNING count,reset_at`,
        [bucketKey, nextReset, now],
      );
      row = result.rows[0];
    } else {
      row = sqlite
        .prepare(
          `INSERT INTO rate_limits(bucket_key,count,reset_at)
           VALUES(?,1,?)
           ON CONFLICT(bucket_key) DO UPDATE SET
             count=CASE WHEN rate_limits.reset_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
             reset_at=CASE WHEN rate_limits.reset_at <= ? THEN excluded.reset_at ELSE rate_limits.reset_at END
           RETURNING count,reset_at`,
        )
        .get(bucketKey, nextReset, now, now);
    }

    if (now - lastRateLimitCleanupAt >= 5 * 60 * 1000) {
      lastRateLimitCleanupAt = now;
      if (isPostgres)
        await pool.query("DELETE FROM rate_limits WHERE reset_at <= $1", [now]);
      else
        sqlite.prepare("DELETE FROM rate_limits WHERE reset_at <= ?").run(now);
    }
    return row;
  },
  async transaction(callback) {
    if (isPostgres) {
      const client = await pool.connect();
      const tx = postgresDatabase(client);
      try {
        await client.query("BEGIN");
        const result = await callback(tx);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      const result = await callback(sqliteDatabase());
      sqlite.exec("COMMIT");
      return result;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  },
  async close() {
    if (pool) await pool.end();
    if (sqlite) sqlite.close();
  },
  postgresPoolConfig,
};

module.exports = db;

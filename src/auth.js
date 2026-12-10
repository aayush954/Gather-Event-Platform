const crypto = require("node:crypto");
const { SESSION_DAYS } = require("./config");
const { clean, safeEmail, hashPassword, sha256 } = require("./security");

const headerToken = (request) => {
  const match = (request.headers.cookie || "").match(
    /(?:^|;\s*)sid=([a-f0-9]+)/,
  );
  return match?.[1] || "";
};

const cookie = (token, maxAge) =>
  `sid=${token || ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge};${process.env.NODE_ENV === "production" ? " Secure;" : ""}`;

const getSession = async (db, request) => {
  const token = headerToken(request);
  if (!token) return null;
  return (
    (await db
      .prepare(
        `
      SELECT o.* FROM sessions s
      JOIN organizations o ON o.id=s.organization_id
      WHERE s.token_hash=? AND s.expires_at > datetime('now') AND o.active=1
    `,
      )
      .get(sha256(token))) || null
  );
};

const getAdmin = async (db, request) => {
  const token = headerToken(request);
  if (!token) return null;
  return (
    (await db
      .prepare(
        `
      SELECT a.* FROM admin_sessions s
      JOIN admins a ON a.id=s.admin_id
      WHERE s.token_hash=? AND s.expires_at > datetime('now') AND a.active=1
    `,
      )
      .get(sha256(token))) || null
  );
};

const authRequired = async (db, request, response) => {
  const user = await getSession(db, request);
  if (!user) jsonUnauthorized(response, "Please sign in to continue.");
  return user;
};

const adminRequired = async (db, request, response) => {
  const admin = await getAdmin(db, request);
  if (!admin) jsonUnauthorized(response, "Administrator sign-in is required.");
  return admin;
};

function jsonUnauthorized(response, message) {
  response.writeHead(401, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify({ error: message }));
}

const createSession = async (db, organizationId) => {
  const token = crypto.randomBytes(32).toString("hex");
  const expiry = new Date(Date.now() + SESSION_DAYS * 86400000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);
  await db
    .prepare(
      "INSERT INTO sessions(token_hash,organization_id,expires_at) VALUES(?,?,?)",
    )
    .run(sha256(token), organizationId, expiry);
  return token;
};

const createAdminSession = async (db, adminId) => {
  const token = crypto.randomBytes(32).toString("hex");
  const expiry = new Date(Date.now() + SESSION_DAYS * 86400000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);
  await db
    .prepare(
      "INSERT INTO admin_sessions(token_hash,admin_id,expires_at) VALUES(?,?,?)",
    )
    .run(sha256(token), adminId, expiry);
  return token;
};

const revokeSessions = async (db, request) => {
  const token = headerToken(request);
  if (!token) return;
  const tokenHash = sha256(token);
  await db.prepare("DELETE FROM sessions WHERE token_hash=?").run(tokenHash);
  await db
    .prepare("DELETE FROM admin_sessions WHERE token_hash=?")
    .run(tokenHash);
};

const bootstrapAdmin = async (db, id) => {
  const email = clean(process.env.ADMIN_EMAIL, 254).toLowerCase();
  const password = process.env.ADMIN_PASSWORD || "";
  if (!email || !password || !safeEmail(email) || password.length < 14)
    return false;
  if (await db.prepare("SELECT id FROM admins WHERE email=?").get(email))
    return false;

  const pass = hashPassword(password);
  await db
    .prepare("INSERT INTO admins(id,email,password_hash) VALUES(?,?,?)")
    .run(id(), email, `${pass.salt}:${pass.hash}`);
  return true;
};

module.exports = {
  headerToken,
  cookie,
  getSession,
  getAdmin,
  authRequired,
  adminRequired,
  createSession,
  createAdminSession,
  revokeSessions,
  bootstrapAdmin,
};

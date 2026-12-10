const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const QRCode = require("qrcode");
const { ROOT, PORT, SESSION_DAYS } = require("./src/config");
const db = require("./src/database");
const { send, json, parseBody } = require("./src/http");
const {
  clean,
  safeEmail,
  hashPassword,
  verifyPassword,
  makeSlug,
  asJson,
  sha256,
} = require("./src/security");
const {
  parseDataUrl,
  saveUpload,
  safeMediaUrl,
  initializeStorage,
  readUpload,
} = require("./src/uploads");
const {
  sendConfirmationEmail,
  sendVerificationEmail,
  sendPasswordResetEmail,
  verificationEnabled,
} = require("./src/email");
const { consumeRateLimit } = require("./src/rate-limit");
const { validTimeZone, dateInTimeZone } = require("./src/time");
const {
  cookie,
  getSession,
  authRequired,
  adminRequired,
  createSession,
  createAdminSession,
  revokeSessions,
  bootstrapAdmin,
} = require("./src/auth");
const { restoreVercelRoute } = require("./src/vercel-routing");

const id = () => crypto.randomUUID();
const createActionToken = async (orgId, purpose, hours) => {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + hours * 3600000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);
  await db
    .prepare(
      "INSERT INTO auth_tokens(token_hash,organization_id,purpose,expires_at) VALUES(?,?,?,?)",
    )
    .run(sha256(token), orgId, purpose, expiresAt);
  return token;
};
const rateLimit = async (req, res, key, limit, windowMs = 15 * 60 * 1000) => {
  const retryAfter = await consumeRateLimit(db, req, key, { limit, windowMs });
  if (!retryAfter) return false;
  json(
    res,
    429,
    { error: "Too many attempts. Please wait and try again." },
    "application/json; charset=utf-8",
    { "Retry-After": String(retryAfter) },
  );
  return true;
};
const eventSelect = `SELECT e.*, (SELECT COUNT(*) FROM registrations r WHERE r.event_id=e.id) AS registration_count FROM events e`;
const publicEvent = async (row) => {
  if (!row) return null;
  const registrations = Number(row.registration_count || 0);
  const tickets = await Promise.all(
    asJson(row.tickets_json, []).map(async (t) => ({
      ...t,
      capacity: Number(t.capacity || 0),
      remaining: Number(t.capacity || 0)
        ? Math.max(
            0,
            Number(t.capacity) -
              Number(
                (
                  await db
                    .prepare(
                      "SELECT COUNT(*) n FROM registrations WHERE event_id=? AND ticket_name=?",
                    )
                    .get(row.id, t.name)
                ).n,
              ),
          )
        : null,
    })),
  );
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    category: row.category,
    eventDate: row.event_date,
    timeZone: row.time_zone || "UTC",
    startTime: row.start_time,
    endTime: row.end_time,
    venue: row.venue,
    mode: row.mode,
    organizer: row.organizer,
    contactEmail: row.contact_email,
    banner: row.banner,
    logo: row.logo,
    videoUrl: row.video_url || "",
    images: asJson(row.images_json, []),
    cancelled: !!row.cancelled,
    published: !!row.published,
    registrationsOpen: !!row.registrations_open,
    registrationStart: row.registration_start,
    registrationEnd: row.registration_end,
    capacity: Number(row.capacity),
    registrationCount: registrations,
    remaining: row.capacity
      ? Math.max(0, Number(row.capacity) - registrations)
      : null,
    page: asJson(row.page_json, {}),
    form: asJson(row.form_json, []),
    tickets,
  };
};
let readyPromise = null;
function ensureReady() {
  if (!readyPromise) {
    readyPromise = db
      .initialize()
      .then(() => initializeStorage())
      .then(() => bootstrapAdmin(db, id))
      .catch((error) => {
        readyPromise = null;
        throw error;
      });
  }
  return readyPromise;
}

const sessionUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  logo: u.logo || "",
  description: u.description || "",
});

async function handleApi(req, res, url) {
  const route = url.pathname;
  if (
    req.method === "POST" &&
    route === "/api/auth/signup" &&
    (await rateLimit(req, res, "signup", 5))
  )
    return;
  if (
    req.method === "POST" &&
    route === "/api/auth/login" &&
    (await rateLimit(req, res, "login", 8))
  )
    return;
  if (
    req.method === "POST" &&
    route === "/api/auth/admin-login" &&
    (await rateLimit(req, res, "admin-login", 8))
  )
    return;
  if (
    req.method === "POST" &&
    route === "/api/auth/password-reset-request" &&
    (await rateLimit(req, res, "password-reset", 5))
  )
    return;
  if (
    req.method === "POST" &&
    route === "/api/auth/password-reset" &&
    (await rateLimit(req, res, "password-reset-submit", 8))
  )
    return;
  if (
    req.method === "POST" &&
    ["/api/auth/verify-email", "/api/auth/resend-verification"].includes(
      route,
    ) &&
    (await rateLimit(req, res, "verify-email", 5))
  )
    return;
  if (
    req.method === "POST" &&
    route === "/api/uploads" &&
    (await rateLimit(req, res, "uploads", 30, 60 * 60 * 1000))
  )
    return;
  if (
    req.method === "POST" &&
    route.startsWith("/api/public/") &&
    route.endsWith("/register") &&
    (await rateLimit(req, res, "public-register", 10))
  )
    return;
  if (
    req.method === "POST" &&
    route.startsWith("/api/public/") &&
    route.endsWith("/upload") &&
    (await rateLimit(req, res, "public-upload", 20, 60 * 60 * 1000))
  )
    return;
  if (req.method === "GET" && route === "/api/session") {
    const u = await getSession(db, req);
    return json(res, 200, {
      user: u ? sessionUser(u) : null,
    });
  }
  if (req.method === "POST" && route === "/api/auth/signup") {
    const b = await parseBody(req, 3_000_000);
    const name = clean(b.name, 120),
      email = clean(b.email, 254).toLowerCase(),
      phone = clean(b.phone, 40),
      password = String(b.password || ""),
      description = clean(b.description, 1000);
    if (
      !name ||
      !safeEmail(email) ||
      !phone ||
      password.length < 10 ||
      password.length > 128
    )
      return json(res, 400, {
        error:
          "Enter an organization name, valid email, phone, and a password of at least 10 characters.",
      });
    let logo = "";
    try {
      if (b.logoData) parseDataUrl(b.logoData, { imageOnly: true });
      else logo = await safeMediaUrl(db, b.logo);
    } catch (error) {
      return json(res, error.status || 400, { error: error.message });
    }
    const orgId = id(),
      pass = hashPassword(password);
    try {
      const needsVerification = verificationEnabled();
      await db
        .prepare(
          "INSERT INTO organizations(id,name,email,email_verified_at,phone,password_hash,logo,description) VALUES(?,?,?,?,?,?,?,?)",
        )
        .run(
          orgId,
          name,
          email,
          needsVerification
            ? null
            : new Date().toISOString().replace("T", " ").slice(0, 19),
          phone,
          `${pass.salt}:${pass.hash}`,
          logo,
          description,
        );
    } catch (e) {
      if (e.code === "23505" || String(e.message).includes("UNIQUE"))
        return json(res, 409, {
          error: "An account with that email already exists.",
        });
      throw e;
    }
    if (b.logoData) {
      try {
        const uploadedLogo = await saveUpload(db, {
          data: b.logoData,
          name: b.logoName || "organization-logo",
          visibility: "public",
          organizationId: orgId,
          imageOnly: true,
        });
        logo = uploadedLogo.url;
        await db
          .prepare("UPDATE organizations SET logo=? WHERE id=?")
          .run(logo, orgId);
      } catch (error) {
        await db.prepare("DELETE FROM organizations WHERE id=?").run(orgId);
        return json(res, error.status || 400, { error: error.message });
      }
    }
    if (verificationEnabled()) {
      const verifyToken = await createActionToken(orgId, "verify_email", 24);
      const emailStatus = await sendVerificationEmail(email, verifyToken);
      return json(res, 201, {
        requiresVerification: true,
        emailStatus,
        message:
          emailStatus === "sent"
            ? "Account created. Check your email for a verification link before signing in."
            : "Account created, but the verification email could not be sent. Try resending the verification email after checking mail settings.",
      });
    }
    const sessionToken = await createSession(db, orgId);
    return json(
      res,
      201,
      { user: sessionUser({ id: orgId, name, email, logo, description }) },
      "application/json; charset=utf-8",
      { "Set-Cookie": cookie(sessionToken, SESSION_DAYS * 86400) },
    );
  }
  if (req.method === "POST" && route === "/api/auth/verify-email") {
    const b = await parseBody(req);
    const token = clean(b.token, 128);
    const tokenRow = await db
      .prepare(
        "SELECT * FROM auth_tokens WHERE token_hash=? AND purpose='verify_email' AND consumed_at IS NULL AND expires_at>datetime('now')",
      )
      .get(sha256(token));
    if (!tokenRow)
      return json(res, 400, {
        error:
          "This verification link is invalid or expired. Request a new one.",
      });
    try {
      await db.transaction(async (tx) => {
        const updated = await tx
          .prepare(
            "UPDATE auth_tokens SET consumed_at=datetime('now') WHERE token_hash=? AND consumed_at IS NULL",
          )
          .run(sha256(token));
        if (!updated.changes)
          throw Object.assign(
            new Error("This verification link was already used."),
            { status: 400 },
          );
        await tx
          .prepare(
            "UPDATE organizations SET email_verified_at=datetime('now') WHERE id=?",
          )
          .run(tokenRow.organization_id);
      });
      return json(res, 200, {
        ok: true,
        message: "Email verified. You can now sign in.",
      });
    } catch (error) {
      throw error;
    }
  }
  if (req.method === "POST" && route === "/api/auth/resend-verification") {
    if (!verificationEnabled())
      return json(res, 503, {
        error:
          "Email delivery is not configured. Contact the platform administrator.",
      });
    const b = await parseBody(req);
    const email = clean(b.email, 254).toLowerCase();
    const row = safeEmail(email)
      ? await db
          .prepare(
            "SELECT id,email,email_verified_at FROM organizations WHERE email=? AND active=1",
          )
          .get(email)
      : null;
    if (row && !row.email_verified_at && verificationEnabled()) {
      await db
        .prepare(
          "DELETE FROM auth_tokens WHERE organization_id=? AND purpose='verify_email' AND consumed_at IS NULL",
        )
        .run(row.id);
      const token = await createActionToken(row.id, "verify_email", 24);
      await sendVerificationEmail(row.email, token);
    }
    return json(res, 200, {
      ok: true,
      message: "If the account needs verification, a new email has been sent.",
    });
  }
  if (req.method === "POST" && route === "/api/auth/password-reset-request") {
    if (!verificationEnabled())
      return json(res, 503, {
        error:
          "Email delivery is not configured. Contact the platform administrator.",
      });
    const b = await parseBody(req);
    const email = clean(b.email, 254).toLowerCase();
    const row = safeEmail(email)
      ? await db
          .prepare(
            "SELECT id,email FROM organizations WHERE email=? AND active=1",
          )
          .get(email)
      : null;
    if (row && verificationEnabled()) {
      await db
        .prepare(
          "DELETE FROM auth_tokens WHERE organization_id=? AND purpose='reset_password' AND consumed_at IS NULL",
        )
        .run(row.id);
      const token = await createActionToken(row.id, "reset_password", 1);
      await sendPasswordResetEmail(row.email, token);
    }
    return json(res, 200, {
      ok: true,
      message:
        "If an active account matches that email, password reset instructions have been sent.",
    });
  }
  if (req.method === "POST" && route === "/api/auth/password-reset") {
    const b = await parseBody(req);
    const token = clean(b.token, 128),
      password = String(b.password || "");
    if (password.length < 10 || password.length > 128)
      return json(res, 400, {
        error: "Choose a password between 10 and 128 characters.",
      });
    const tokenHash = sha256(token);
    const tokenRow = await db
      .prepare(
        "SELECT * FROM auth_tokens WHERE token_hash=? AND purpose='reset_password' AND consumed_at IS NULL AND expires_at>datetime('now')",
      )
      .get(tokenHash);
    if (!tokenRow)
      return json(res, 400, {
        error:
          "This reset link is invalid or expired. Request another reset email.",
      });
    const pass = hashPassword(password);
    try {
      await db.transaction(async (tx) => {
        const updated = await tx
          .prepare(
            "UPDATE auth_tokens SET consumed_at=datetime('now') WHERE token_hash=? AND consumed_at IS NULL",
          )
          .run(tokenHash);
        if (!updated.changes)
          throw Object.assign(new Error("This reset link was already used."), {
            status: 400,
          });
        await tx
          .prepare("UPDATE organizations SET password_hash=? WHERE id=?")
          .run(`${pass.salt}:${pass.hash}`, tokenRow.organization_id);
        await tx
          .prepare("DELETE FROM sessions WHERE organization_id=?")
          .run(tokenRow.organization_id);
      });
      return json(res, 200, {
        ok: true,
        message: "Password updated. Sign in with your new password.",
      });
    } catch (error) {
      throw error;
    }
  }
  if (req.method === "POST" && route === "/api/auth/login") {
    const b = await parseBody(req),
      email = clean(b.email, 254).toLowerCase(),
      row = await db
        .prepare("SELECT * FROM organizations WHERE email=?")
        .get(email);
    if (
      !row ||
      !row.active ||
      !verifyPassword(String(b.password || ""), row.password_hash)
    )
      return json(res, 401, { error: "Email or password is incorrect." });
    if (!row.email_verified_at)
      return json(res, 403, {
        error:
          "Please verify your email before signing in. Use the resend verification option if needed.",
      });
    const token = await createSession(db, row.id);
    return json(
      res,
      200,
      { user: sessionUser(row) },
      "application/json; charset=utf-8",
      { "Set-Cookie": cookie(token, SESSION_DAYS * 86400) },
    );
  }
  if (req.method === "POST" && route === "/api/auth/admin-login") {
    const b = await parseBody(req),
      email = clean(b.email, 254).toLowerCase(),
      admin = await db
        .prepare("SELECT * FROM admins WHERE email=? AND active=1")
        .get(email);
    if (
      !admin ||
      !verifyPassword(String(b.password || ""), admin.password_hash)
    )
      return json(res, 401, {
        error: "Administrator email or password is incorrect.",
      });
    const token = await createAdminSession(db, admin.id);
    return json(
      res,
      200,
      { admin: { email: admin.email } },
      "application/json; charset=utf-8",
      { "Set-Cookie": cookie(token, SESSION_DAYS * 86400) },
    );
  }
  if (req.method === "POST" && route === "/api/auth/logout") {
    await revokeSessions(db, req);
    return json(res, 200, { ok: true }, "application/json; charset=utf-8", {
      "Set-Cookie": cookie("", 0),
    });
  }
  if (route.startsWith("/api/admin/")) {
    const admin = await adminRequired(db, req, res);
    if (!admin) return;
    if (req.method === "GET" && route === "/api/admin/overview") {
      const organizations = await db
        .prepare(
          `SELECT o.id,o.name,o.email,o.active,o.created_at,COUNT(DISTINCT e.id) event_count,COUNT(DISTINCT r.id) registration_count FROM organizations o LEFT JOIN events e ON e.organization_id=o.id LEFT JOIN registrations r ON r.event_id=e.id GROUP BY o.id ORDER BY o.created_at DESC`,
        )
        .all();
      const events = await db
        .prepare(
          `SELECT e.id,e.name,e.slug,e.published,e.registrations_open,e.cancelled,e.event_date,o.name organization_name,(SELECT COUNT(*) FROM registrations r WHERE r.event_id=e.id) registration_count FROM events e JOIN organizations o ON o.id=e.organization_id ORDER BY e.created_at DESC`,
        )
        .all();
      return json(res, 200, {
        totals: {
          organizations: organizations.length,
          events: events.length,
          registrations: events.reduce((n, e) => n + e.registration_count, 0),
        },
        organizations,
        events,
      });
    }
    const organizationAction = route.match(
      /^\/api\/admin\/organizations\/([\w-]+)\/toggle$/,
    );
    if (organizationAction && req.method === "POST") {
      const result = await db
        .prepare(
          "UPDATE organizations SET active=CASE active WHEN 1 THEN 0 ELSE 1 END WHERE id=?",
        )
        .run(organizationAction[1]);
      return result.changes
        ? json(res, 200, { ok: true })
        : json(res, 404, { error: "Organization not found." });
    }
    const takedown = route.match(/^\/api\/admin\/events\/([\w-]+)\/takedown$/);
    if (takedown && req.method === "POST") {
      const result = await db
        .prepare(
          "UPDATE events SET published=0,registrations_open=0,updated_at=datetime('now') WHERE id=?",
        )
        .run(takedown[1]);
      return result.changes
        ? json(res, 200, { ok: true })
        : json(res, 404, { error: "Event not found." });
    }
    return json(res, 404, { error: "Admin route not found." });
  }
  const publicUpload = route.match(/^\/api\/public\/([^/]+)\/upload$/);
  if (req.method === "POST" && publicUpload) {
    const slug = decodeURIComponent(publicUpload[1]),
      event = await db
        .prepare(
          "SELECT id,published,registrations_open,cancelled,event_date,time_zone,registration_start,registration_end,capacity FROM events WHERE slug=?",
        )
        .get(slug);
    const today = dateInTimeZone(event?.time_zone || "UTC");
    const registrationCount = event
      ? await db
          .prepare("SELECT COUNT(*) n FROM registrations WHERE event_id=?")
          .get(event.id)
      : null;
    const registered = Number(registrationCount?.n || 0);
    const capacity = Number(event?.capacity || 0);
    if (
      !event ||
      !event.published ||
      event.cancelled ||
      !event.registrations_open ||
      event.event_date < today ||
      (event.registration_start && event.registration_start > today) ||
      (event.registration_end && event.registration_end < today) ||
      (capacity && registered >= capacity)
    )
      return json(res, 409, { error: "Registration is closed or full." });
    const b = await parseBody(req, 3_000_000);
    const upload = await saveUpload(db, {
      data: b.data,
      name: b.name,
      visibility: "private",
      eventId: event.id,
    });
    return json(res, 201, { fileId: upload.fileId, name: upload.name });
  }
  if (req.method === "GET" && route.startsWith("/api/public/")) {
    const slug = decodeURIComponent(route.slice("/api/public/".length));
    const e = await db.prepare(`${eventSelect} WHERE e.slug=?`).get(slug);
    if (!e || !e.published || e.cancelled)
      return json(res, 404, { error: "This event could not be found." });
    return json(res, 200, await publicEvent(e));
  }
  if (
    req.method === "POST" &&
    route.startsWith("/api/public/") &&
    route.endsWith("/register")
  ) {
    const slug = decodeURIComponent(route.slice("/api/public/".length, -9));
    const b = await parseBody(req);
    try {
      const registrationResult = await db.transaction(async (tx) => {
        await tx.lockEvent(slug);
        const e = await tx.prepare(`${eventSelect} WHERE e.slug=?`).get(slug);
        if (!e || !e.published || e.cancelled)
          throw Object.assign(
            new Error("This event is not available for registration."),
            { status: 404 },
          );
        const now = dateInTimeZone(e.time_zone || "UTC");
        if (
          !e.registrations_open ||
          e.event_date < now ||
          (e.registration_start && now < e.registration_start) ||
          (e.registration_end && now > e.registration_end)
        )
          throw Object.assign(
            new Error("Registration is closed for this event."),
            { status: 409 },
          );
        const fields = asJson(e.form_json, []),
          values = b.values && typeof b.values === "object" ? b.values : {};
        if (
          Object.keys(values).some(
            (key) => !fields.some((field) => field.id === key),
          )
        )
          throw Object.assign(
            new Error("The form submission contains unknown fields."),
            { status: 400 },
          );
        for (const f of fields) {
          const v = values[f.id];
          if (
            v !== undefined &&
            v !== null &&
            !(Array.isArray(v) && f.type === "checkbox") &&
            typeof v !== "string" &&
            typeof v !== "number"
          )
            throw Object.assign(new Error(`${f.label} has an invalid value.`), {
              status: 400,
            });
          if (Array.isArray(v) && f.type !== "checkbox")
            throw Object.assign(new Error(`${f.label} has an invalid value.`), {
              status: 400,
            });
          if (f.required && !(Array.isArray(v) ? v.length : clean(v, 2000)))
            throw Object.assign(new Error(`${f.label} is required.`), {
              status: 400,
            });
          const scalar = Array.isArray(v) ? "" : String(v ?? "");
          if (
            v &&
            (f.type === "email" || /email/i.test(f.label)) &&
            !safeEmail(scalar)
          )
            throw Object.assign(new Error("Enter a valid email address."), {
              status: 400,
            });
          if (
            v &&
            (f.type === "phone" || /phone/i.test(f.label)) &&
            !/^[+()\d .-]{7,25}$/.test(scalar)
          )
            throw Object.assign(new Error("Enter a valid phone number."), {
              status: 400,
            });
          if (
            f.type === "number" &&
            v !== undefined &&
            v !== "" &&
            (!Number.isFinite(Number(v)) ||
              (f.min !== null && Number(v) < f.min) ||
              (f.max !== null && Number(v) > f.max))
          )
            throw Object.assign(
              new Error(`${f.label} is outside the allowed number range.`),
              { status: 400 },
            );
          if (
            ["text", "textarea"].includes(f.type) &&
            v &&
            ((f.minLength !== null && scalar.length < f.minLength) ||
              (f.maxLength !== null && scalar.length > f.maxLength))
          )
            throw Object.assign(
              new Error(`${f.label} does not meet the length rules.`),
              { status: 400 },
            );
          if (
            f.type === "date" &&
            v &&
            (!/^\d{4}-\d{2}-\d{2}$/.test(scalar) ||
              Number.isNaN(Date.parse(`${scalar}T00:00:00Z`)) ||
              new Date(`${scalar}T00:00:00Z`).toISOString().slice(0, 10) !==
                scalar)
          )
            throw Object.assign(new Error(`${f.label} must be a valid date.`), {
              status: 400,
            });
          if (f.type === "file" && v) {
            const upload = await tx
              .prepare(
                "SELECT id FROM uploads WHERE id=? AND event_id=? AND visibility='private'",
              )
              .get(clean(v, 64), e.id);
            if (!upload)
              throw Object.assign(
                new Error(`Upload for ${f.label} is invalid.`),
                { status: 400 },
              );
          }
          if (["select", "radio", "checkbox"].includes(f.type) && v) {
            const choices = Array.isArray(v) ? v : [v];
            if (choices.some((choice) => !f.options.includes(choice)))
              throw Object.assign(
                new Error(`Choose a valid option for ${f.label}.`),
                { status: 400 },
              );
          }
        }
        const ticket = asJson(e.tickets_json, []).find(
          (t) => t.name === clean(b.ticket, 100),
        );
        if (!ticket)
          throw Object.assign(
            new Error("Choose an available ticket category."),
            {
              status: 400,
            },
          );
        const total = Number(
          (
            await tx
              .prepare("SELECT COUNT(*) n FROM registrations WHERE event_id=?")
              .get(e.id)
          ).n,
        );
        const ticketCount = Number(
          (
            await tx
              .prepare(
                "SELECT COUNT(*) n FROM registrations WHERE event_id=? AND ticket_name=?",
              )
              .get(e.id, ticket.name)
          ).n,
        );
        if (
          (e.capacity && total >= e.capacity) ||
          (ticket.capacity && ticketCount >= ticket.capacity)
        )
          throw Object.assign(
            new Error("This event or ticket category is full."),
            { status: 409 },
          );
        const emailField =
          fields.find((f) => f.type === "email") ||
          fields.find((f) => /email/i.test(f.label));
        const nameField = fields.find((f) => /name/i.test(f.label));
        const phoneField = fields.find(
          (f) => f.type === "phone" || /phone/i.test(f.label),
        );
        const email = clean(
            emailField ? values[emailField.id] : "",
            254,
          ).toLowerCase(),
          name = clean(nameField ? values[nameField.id] : "Participant", 160),
          phone = clean(phoneField ? values[phoneField.id] : "", 40);
        if (!email || !safeEmail(email))
          throw Object.assign(
            new Error("A valid participant email is required."),
            { status: 400 },
          );
        if (!name)
          throw Object.assign(new Error("A participant name is required."), {
            status: 400,
          });
        const safeValues = Object.fromEntries(
          fields.map((f) => {
            const v = values[f.id];
            const cleanValue = Array.isArray(v)
              ? v.slice(0, 20).map((x) => clean(x, 2000))
              : typeof v === "string" || typeof v === "number"
                ? clean(v, 2000)
                : "";
            return [f.id, cleanValue];
          }),
        );
        const regId = crypto.randomBytes(10).toString("hex").toUpperCase();
        await tx
          .prepare(
            "INSERT INTO registrations(id,event_id,ticket_name,participant_email,participant_name,participant_phone,fields_json) VALUES(?,?,?,?,?,?,?)",
          )
          .run(
            regId,
            e.id,
            ticket.name,
            email,
            name,
            phone,
            JSON.stringify(safeValues),
          );
        return { regId, email, name, e };
      });
      const { regId, email, name, e } = registrationResult;
      let emailStatus = email ? "not_configured" : "skipped";
      if (email) {
        try {
          emailStatus = await sendConfirmationEmail(e, { name, email }, regId);
        } catch {
          emailStatus = "failed";
        }
      }
      return json(res, 201, {
        registrationId: regId,
        eventName: e.name,
        participantName: name,
        email,
        emailStatus,
        confirmationEmail:
          emailStatus === "sent"
            ? "A confirmation email was sent."
            : emailStatus === "failed"
              ? "Your registration is saved, but the confirmation email could not be sent."
              : emailStatus === "skipped"
                ? "Your registration is saved. No email address was provided."
                : "Your registration is saved. Email delivery is not configured.",
      });
    } catch (err) {
      return json(res, err.status || 400, {
        error: err.message || "Registration could not be completed.",
      });
    }
  }
  const user = await authRequired(db, req, res);
  if (!user) return;
  if (req.method === "POST" && route === "/api/uploads") {
    const b = await parseBody(req, 3_000_000);
    const eventId = clean(b.eventId, 64) || null;
    if (
      eventId &&
      !(await db
        .prepare("SELECT id FROM events WHERE id=? AND organization_id=?")
        .get(eventId, user.id))
    )
      return json(res, 404, { error: "Event not found." });
    const upload = await saveUpload(db, {
      data: b.data,
      name: b.name,
      visibility: "public",
      eventId,
      organizationId: user.id,
      imageOnly: true,
    });
    return json(res, 201, {
      fileId: upload.fileId,
      url: upload.url,
    });
  }
  if (req.method === "GET" && route === "/api/dashboard") {
    const events = await db
      .prepare(
        `${eventSelect} WHERE e.organization_id=? ORDER BY e.event_date ASC`,
      )
      .all(user.id);
    const total = events.reduce((s, e) => s + e.registration_count, 0);
    const upcoming = (e) =>
      e.event_date >= dateInTimeZone(e.time_zone || "UTC");
    const recent = await db
      .prepare(
        `SELECT r.id,r.participant_name,r.participant_email,r.participant_phone,r.ticket_name,r.created_at,e.name AS event_name,e.slug FROM registrations r JOIN events e ON e.id=r.event_id WHERE e.organization_id=? ORDER BY r.created_at DESC LIMIT 8`,
      )
      .all(user.id);
    return json(res, 200, {
      user: sessionUser(user),
      stats: {
        events: events.length,
        active: events.filter((e) => e.published && !e.cancelled && upcoming(e))
          .length,
        registrations: total,
      },
      upcoming: await Promise.all(events.filter(upcoming).map(publicEvent)),
      past: await Promise.all(
        events.filter((e) => !upcoming(e)).map(publicEvent),
      ),
      recent,
      events: await Promise.all(events.map(publicEvent)),
    });
  }
  if (req.method === "POST" && route === "/api/events") {
    const b = await parseBody(req);
    return saveEvent(res, user, b, null);
  }
  const eventMatch = route.match(/^\/api\/events\/([\w-]+)$/);
  if (eventMatch && req.method === "GET") {
    const e = await db
      .prepare(`${eventSelect} WHERE e.id=? AND e.organization_id=?`)
      .get(eventMatch[1], user.id);
    return e
      ? json(res, 200, await publicEvent(e))
      : json(res, 404, { error: "Event not found." });
  }
  if (eventMatch && req.method === "PUT") {
    const b = await parseBody(req);
    const e = await db
      .prepare("SELECT id FROM events WHERE id=? AND organization_id=?")
      .get(eventMatch[1], user.id);
    if (!e) return json(res, 404, { error: "Event not found." });
    return saveEvent(res, user, b, eventMatch[1]);
  }
  if (eventMatch && req.method === "DELETE") {
    const result = await db
      .prepare("DELETE FROM events WHERE id=? AND organization_id=?")
      .run(eventMatch[1], user.id);
    return result.changes
      ? json(res, 200, { ok: true })
      : json(res, 404, { error: "Event not found." });
  }
  const eventAction = route.match(
    /^\/api\/events\/([\w-]+)\/(publish|unpublish|close|open|cancel)$/,
  );
  if (eventAction && req.method === "POST") {
    const e = await db
      .prepare(
        "SELECT id,cancelled FROM events WHERE id=? AND organization_id=?",
      )
      .get(eventAction[1], user.id);
    if (!e) return json(res, 404, { error: "Event not found." });
    const action = eventAction[2];
    if (action === "publish" && !e.cancelled)
      await db
        .prepare(
          "UPDATE events SET published=1,updated_at=datetime('now') WHERE id=?",
        )
        .run(e.id);
    if (action === "unpublish")
      await db
        .prepare(
          "UPDATE events SET published=0,updated_at=datetime('now') WHERE id=?",
        )
        .run(e.id);
    if (action === "close")
      await db
        .prepare(
          "UPDATE events SET registrations_open=0,updated_at=datetime('now') WHERE id=?",
        )
        .run(e.id);
    if (action === "open" && !e.cancelled)
      await db
        .prepare(
          "UPDATE events SET registrations_open=1,updated_at=datetime('now') WHERE id=?",
        )
        .run(e.id);
    if (action === "cancel")
      await db
        .prepare(
          "UPDATE events SET cancelled=1,published=0,registrations_open=0,updated_at=datetime('now') WHERE id=?",
        )
        .run(e.id);
    return json(res, 200, { ok: true });
  }
  const regs = route.match(/^\/api\/events\/([\w-]+)\/registrations$/);
  if (regs && req.method === "GET") {
    const owned = await db
      .prepare("SELECT id FROM events WHERE id=? AND organization_id=?")
      .get(regs[1], user.id);
    if (!owned) return json(res, 404, { error: "Event not found." });
    const q = url.searchParams;
    let rows = await db
      .prepare(
        `SELECT * FROM registrations WHERE event_id=? AND (?='' OR lower(participant_name||' '||participant_email||' '||participant_phone) LIKE lower(?)) AND (?='' OR ticket_name=?) AND (?='' OR substr(created_at,1,10)>=?) AND (?='' OR substr(created_at,1,10)<=?) ORDER BY created_at DESC`,
      )
      .all(
        regs[1],
        q.get("q") || "",
        `%${q.get("q") || ""}%`,
        q.get("ticket") || "",
        q.get("ticket") || "",
        q.get("from") || "",
        q.get("from") || "",
        q.get("to") || "",
        q.get("to") || "",
      );
    return json(
      res,
      200,
      rows.map((r) => ({ ...r, fields: asJson(r.fields_json, {}) })),
    );
  }
  const download = route.match(
    /^\/api\/events\/([\w-]+)\/uploads\/([\da-f-]{36})$/i,
  );
  if (download && req.method === "GET") {
    const file = await db
      .prepare(
        "SELECT u.* FROM uploads u JOIN events e ON e.id=u.event_id WHERE u.id=? AND u.event_id=? AND e.organization_id=? AND u.visibility='private'",
      )
      .get(download[2], download[1], user.id);
    if (!file) return json(res, 404, { error: "Upload not found." });
    let uploadBuffer;
    try {
      uploadBuffer = await readUpload(file.storage_name, "private");
    } catch (error) {
      if (error.status === 404)
        return json(res, 404, { error: "Upload not found." });
      throw error;
    }
    return send(res, 200, uploadBuffer, file.mime_type, {
      "Content-Disposition": `attachment; filename="${file.original_name.replace(/["\\\\]/g, "_")}"`,
      "X-Content-Type-Options": "nosniff",
    });
  }
  const csv = route.match(/^\/api\/events\/([\w-]+)\/export$/);
  if (csv && req.method === "GET") {
    const e = await db
      .prepare(
        "SELECT id,slug,form_json FROM events WHERE id=? AND organization_id=?",
      )
      .get(csv[1], user.id);
    if (!e) return json(res, 404, { error: "Event not found." });
    const q = url.searchParams;
    const rows = await db
      .prepare(
        `SELECT * FROM registrations WHERE event_id=? AND (?='' OR lower(participant_name||' '||participant_email||' '||participant_phone) LIKE lower(?)) AND (?='' OR ticket_name=?) AND (?='' OR substr(created_at,1,10)>=?) AND (?='' OR substr(created_at,1,10)<=?) ORDER BY created_at DESC`,
      )
      .all(
        e.id,
        q.get("q") || "",
        `%${q.get("q") || ""}%`,
        q.get("ticket") || "",
        q.get("ticket") || "",
        q.get("from") || "",
        q.get("from") || "",
        q.get("to") || "",
        q.get("to") || "",
      );
    const formFields = asJson(e.form_json, []);
    const extraKeys = [
      ...new Set(
        rows.flatMap((r) =>
          Object.keys(asJson(r.fields_json, {})).filter(
            (key) => !formFields.some((field) => field.id === key),
          ),
        ),
      ),
    ];
    const headers = [
      "Registration ID",
      "Name",
      "Email",
      "Phone",
      "Ticket",
      "Registered at",
      ...formFields.map((field) => field.label),
      ...extraKeys,
    ];
    const formatAnswer = (value) =>
      Array.isArray(value) ? value.join(", ") : String(value ?? "");
    const quote = (x) => {
      let value = String(x ?? "");
      if (/^[=+\-@]/.test(value) || /^[\t\r\n]/.test(value))
        value = `'${value}`;
      return `"${value.replace(/"/g, '""')}"`;
    };
    const body = [
      headers,
      ...rows.map((r) => {
        const answers = asJson(r.fields_json, {});
        return [
          r.id,
          r.participant_name,
          r.participant_email,
          r.participant_phone,
          r.ticket_name,
          r.created_at,
          ...formFields.map((field) => formatAnswer(answers[field.id])),
          ...extraKeys.map((key) => formatAnswer(answers[key])),
        ];
      }),
    ]
      .map((row) => row.map(quote).join(","))
      .join("\r\n");
    return send(res, 200, body, "text/csv; charset=utf-8", {
      "Content-Disposition": `attachment; filename="${e.slug}-participants.csv"`,
    });
  }
  return json(res, 404, { error: "Route not found." });
}

async function saveEvent(res, user, b, eventId) {
  const name = clean(b.name, 140);
  const eventDate = clean(b.eventDate, 10);
  const timeZone = clean(b.timeZone, 64) || "UTC";
  if (!validTimeZone(timeZone))
    return json(res, 400, {
      error: "Choose a valid IANA time zone, such as Asia/Kolkata.",
    });
  const isDate = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return (
      !Number.isNaN(parsed.valueOf()) &&
      parsed.toISOString().slice(0, 10) === value
    );
  };
  if (!name || !isDate(eventDate)) {
    return json(res, 400, {
      error: "Enter an event name and a valid event date.",
    });
  }
  const contactEmail = clean(b.contactEmail, 254);
  if (contactEmail && !safeEmail(contactEmail))
    return json(res, 400, { error: "Enter a valid organizer contact email." });
  const startTime = clean(b.startTime, 5),
    endTime = clean(b.endTime, 5);
  if (
    (startTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) ||
    (endTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime))
  )
    return json(res, 400, {
      error: "Enter event times in 24-hour HH:MM format.",
    });
  if (startTime && endTime && endTime <= startTime)
    return json(res, 400, { error: "End time must be later than start time." });
  const registrationStart = clean(b.registrationStart, 10),
    registrationEnd = clean(b.registrationEnd, 10);
  if (
    (registrationStart && !isDate(registrationStart)) ||
    (registrationEnd && !isDate(registrationEnd))
  )
    return json(res, 400, { error: "Enter valid registration dates." });
  if (
    registrationStart &&
    registrationEnd &&
    registrationEnd < registrationStart
  )
    return json(res, 400, {
      error: "Registration end date must be on or after its start date.",
    });
  const capacityNumber =
    b.capacity === "" || b.capacity == null ? 0 : Number(b.capacity);
  if (!Number.isSafeInteger(capacityNumber) || capacityNumber < 0)
    return json(res, 400, {
      error: "Event capacity must be a non-negative number.",
    });
  const capacity = capacityNumber;
  const tickets = Array.isArray(b.tickets)
    ? b.tickets
        .slice(0, 12)
        .map((t) => ({
          name: clean(t.name, 80),
          capacity:
            t.capacity === "" || t.capacity == null ? 0 : Number(t.capacity),
        }))
        .filter((t) => t.name)
    : [{ name: "General", capacity: 0 }];
  if (
    tickets.some(
      (ticket) => !Number.isSafeInteger(ticket.capacity) || ticket.capacity < 0,
    )
  )
    return json(res, 400, {
      error: "Ticket capacities must be non-negative whole numbers.",
    });
  if (
    !tickets.length ||
    new Set(tickets.map((t) => t.name.toLowerCase())).size !== tickets.length
  )
    return json(res, 400, {
      error: "Add at least one ticket category and use unique category names.",
    });
  const form = Array.isArray(b.form)
    ? b.form
        .slice(0, 30)
        .map((f, i) => ({
          id: clean(f.id, 40) || `field-${i}`,
          label: clean(f.label, 100),
          type: [
            "text",
            "textarea",
            "email",
            "phone",
            "number",
            "select",
            "radio",
            "checkbox",
            "date",
            "file",
          ].includes(f.type)
            ? f.type
            : "text",
          required: !!f.required,
          options: Array.isArray(f.options)
            ? [
                ...new Set(f.options.map((x) => clean(x, 100)).filter(Boolean)),
              ].slice(0, 20)
            : [],
          minLength:
            f.minLength !== "" &&
            f.minLength != null &&
            Number.isFinite(Number(f.minLength))
              ? Math.max(0, Number(f.minLength))
              : null,
          maxLength:
            f.maxLength !== "" &&
            f.maxLength != null &&
            Number.isFinite(Number(f.maxLength))
              ? Math.max(0, Number(f.maxLength))
              : null,
          min:
            f.min !== "" && f.min != null && Number.isFinite(Number(f.min))
              ? Number(f.min)
              : null,
          max:
            f.max !== "" && f.max != null && Number.isFinite(Number(f.max))
              ? Number(f.max)
              : null,
        }))
        .filter((f) => f.label)
    : [];
  if (new Set(form.map((f) => f.id)).size !== form.length)
    return json(res, 400, { error: "Form field identifiers must be unique." });
  if (
    !form.some((f) => f.type === "email" || /email/i.test(f.label)) ||
    !form.some((f) => /name/i.test(f.label))
  )
    return json(res, 400, {
      error:
        "The registration form must include an email field and a participant name field.",
    });
  if (
    form.some(
      (f) =>
        ["select", "radio", "checkbox"].includes(f.type) && !f.options.length,
    )
  )
    return json(res, 400, {
      error: "Dropdown, radio, and checkbox fields need at least one option.",
    });
  if (
    form.some(
      (f) =>
        (f.minLength !== null &&
          f.maxLength !== null &&
          f.minLength > f.maxLength) ||
        (f.min !== null && f.max !== null && f.min > f.max),
    )
  )
    return json(res, 400, {
      error: "Form field minimums cannot exceed their maximums.",
    });
  const page =
    b.page && typeof b.page === "object"
      ? {
          ...b.page,
          template: ["classic", "editorial", "festival"].includes(
            b.page.template,
          )
            ? b.page.template
            : "classic",
          color: /^#[0-9a-f]{6}$/i.test(b.page.color || "")
            ? b.page.color
            : "#3759d7",
          font: ["Manrope", "DM Sans", "Georgia"].includes(b.page.font)
            ? b.page.font
            : "Manrope",
          sections: Array.isArray(b.page.sections)
            ? b.page.sections
                .slice(0, 20)
                .map((s) => ({
                  title: clean(s.title, 100),
                  content: clean(s.content, 5000),
                  enabled: s.enabled !== false,
                }))
                .filter((s) => s.title)
            : [],
          heading: clean(b.page.heading, 160),
          description: clean(b.page.description, 5000),
          highlights: clean(b.page.highlights, 5000),
        }
      : {};
  let banner = "",
    logo = "",
    images = [];
  try {
    banner = await safeMediaUrl(db, b.banner, user.id);
    logo = await safeMediaUrl(db, b.logo, user.id);
    images = Array.isArray(b.images)
      ? [
          ...new Set(
            (
              await Promise.all(
                b.images.map((src) => safeMediaUrl(db, src, user.id)),
              )
            ).filter(Boolean),
          ),
        ].slice(0, 12)
      : [];
  } catch (error) {
    return json(res, error.status || 400, { error: error.message });
  }
  let videoUrl = clean(b.videoUrl, 500);
  if (videoUrl) {
    try {
      const parsed = new URL(videoUrl);
      if (!["http:", "https:"].includes(parsed.protocol)) throw new Error();
    } catch {
      return json(res, 400, {
        error: "Enter a valid HTTP or HTTPS promotional video URL.",
      });
    }
  }
  let slug = makeSlug(b.slug || name);
  const collision = await db
    .prepare("SELECT id FROM events WHERE slug=? AND id<>?")
    .get(slug, eventId || "");
  if (collision) slug += `-${crypto.randomBytes(2).toString("hex")}`;
  const data = [
    user.id,
    name,
    slug,
    clean(b.description),
    clean(b.category, 80),
    eventDate,
    timeZone,
    startTime,
    endTime,
    clean(b.venue),
    b.mode === "online" ? "online" : "offline",
    clean(b.organizer, 120),
    contactEmail,
    banner,
    logo,
    registrationStart,
    registrationEnd,
    capacity,
    videoUrl,
    JSON.stringify(images),
    JSON.stringify(page),
    JSON.stringify(form),
    JSON.stringify(tickets),
  ];
  if (eventId) {
    await db
      .prepare(
        `UPDATE events SET name=?,slug=?,description=?,category=?,event_date=?,time_zone=?,start_time=?,end_time=?,venue=?,mode=?,organizer=?,contact_email=?,banner=?,logo=?,registration_start=?,registration_end=?,capacity=?,video_url=?,images_json=?,page_json=?,form_json=?,tickets_json=?,updated_at=datetime('now') WHERE organization_id=? AND id=?`,
      )
      .run(...data.slice(1), user.id, eventId);
    return json(res, 200, { id: eventId, slug });
  }
  const newId = id();
  await db
    .prepare(
      `INSERT INTO events(id,organization_id,name,slug,description,category,event_date,time_zone,start_time,end_time,venue,mode,organizer,contact_email,banner,logo,registration_start,registration_end,capacity,video_url,images_json,page_json,form_json,tickets_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(newId, ...data);
  return json(res, 201, { id: newId, slug });
}

const server = http.createServer(async (req, res) => {
  try {
    req.url = restoreVercelRoute(req.url);
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    if (
      url.pathname.startsWith("/event/") ||
      ["/admin", "/verify", "/reset"].includes(url.pathname)
    ) {
      const file = path.join(ROOT, "public", "index.html");
      return send(
        res,
        200,
        fs.readFileSync(file, "utf8"),
        "text/html; charset=utf-8",
      );
    }
    const ticketMatch = url.pathname.match(/^\/ticket\/([A-F0-9]{20})$/i);
    if (ticketMatch && req.method === "GET") {
      const registration = await db
        .prepare(
          "SELECT r.id,r.participant_name,r.ticket_name,e.name event_name,e.event_date,e.start_time,e.time_zone,e.venue,e.mode,e.slug FROM registrations r JOIN events e ON e.id=r.event_id WHERE r.id=?",
        )
        .get(ticketMatch[1].toUpperCase());
      if (!registration)
        return send(
          res,
          404,
          "<!doctype html><title>Ticket not found</title><h1>Ticket not found</h1>",
          "text/html; charset=utf-8",
        );
      const qr = await QRCode.toDataURL(registration.id, {
        errorCorrectionLevel: "M",
        margin: 1,
        width: 240,
      });
      const escHtml = (value) =>
        String(value ?? "").replace(
          /[&<>"']/g,
          (c) =>
            ({
              "&": "&amp;",
              "<": "&lt;",
              ">": "&gt;",
              '"': "&quot;",
              "'": "&#39;",
            })[c],
        );
      const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ticket — ${escHtml(registration.event_name)}</title><style>body{font:16px system-ui;background:#f3f5f9;color:#18243a;margin:0;padding:30px}.ticket{max-width:650px;margin:6vh auto;background:white;border:1px solid #dfe5ed;border-radius:20px;padding:32px;display:grid;grid-template-columns:1fr 210px;gap:24px;align-items:center}.eyebrow{color:#3759d7;font-weight:700;font-size:12px;letter-spacing:1px}.id{font:700 20px ui-monospace,monospace}.qr{width:200px;height:200px}.muted{color:#5c6b81;line-height:1.6}button{border:0;border-radius:9px;padding:11px 16px;background:#3759d7;color:white;font-weight:700;cursor:pointer}@media(max-width:540px){.ticket{grid-template-columns:1fr;text-align:center}.qr{margin:auto}}@media(prefers-color-scheme:dark){body{background:#111a29;color:#f1f5fb}.ticket{background:#1b2638;border-color:#334156}.muted{color:#b2bed0}}</style><main class="ticket"><section><div class="eyebrow">GATHER EVENT PASS</div><h1>${escHtml(registration.event_name)}</h1><p class="muted">${escHtml(registration.participant_name)}<br>${escHtml(registration.ticket_name)}<br>${escHtml(registration.event_date)} · ${escHtml(registration.start_time || "Time TBA")} (${escHtml(registration.time_zone || "UTC")})<br>${escHtml(registration.mode === "online" ? "Online event" : registration.venue)}</p><p class="eyebrow">REGISTRATION ID</p><p class="id">${escHtml(registration.id)}</p><button onclick="window.print()">Print or save ticket</button></section><img class="qr" src="${qr}" alt="QR code containing registration ID"></main></html>`;
      return send(
        res,
        200,
        html,
        "text/html; charset=utf-8",
        url.searchParams.get("download") === "1"
          ? {
              "Content-Disposition": `attachment; filename="${registration.slug}-${registration.id}.html"`,
            }
          : {},
      );
    }
    const publicFile = url.pathname.match(
      /^\/uploads\/([A-F0-9-]{36}\.(?:png|jpg|webp|gif))$/i,
    );
    if (publicFile && req.method === "GET") {
      const file = await db
        .prepare(
          "SELECT storage_name,mime_type FROM uploads WHERE storage_name=? AND visibility='public'",
        )
        .get(publicFile[1]);
      if (!file) return json(res, 404, { error: "Image not found." });
      let image;
      try {
        image = await readUpload(file.storage_name, "public");
      } catch (error) {
        if (error.status === 404)
          return json(res, 404, { error: "Image not found." });
        throw error;
      }
      return send(res, 200, image, file.mime_type, {
        "Cache-Control": "public, max-age=86400",
      });
    }
    const relative =
      url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
    const file = path.resolve(ROOT, "public", relative);
    if (!file.startsWith(path.resolve(ROOT, "public") + path.sep))
      return json(res, 403, { error: "Forbidden" });
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      const ext = path.extname(file);
      const type =
        {
          ".html": "text/html; charset=utf-8",
          ".js": "text/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8",
          ".svg": "image/svg+xml",
        }[ext] || "application/octet-stream";
      return send(res, 200, fs.readFileSync(file), type, {
        "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
      });
    }
    return json(res, 404, { error: "Not found" });
  } catch (e) {
    console.error(e);
    if (!res.headersSent)
      json(res, e.status || 500, {
        error: e.status ? e.message : "Something went wrong. Please try again.",
      });
  }
});
server.handler = async (req, res) => {
  try {
    await ensureReady();
    await new Promise((resolve) => {
      res.once("finish", resolve);
      res.once("close", resolve);
      server.emit("request", req, res);
    });
  } catch (error) {
    console.error(error);
    if (!res.headersSent)
      json(res, 500, { error: "The service could not initialize." });
  }
};

if (require.main === module) {
  ensureReady()
    .then(() =>
      server.listen(PORT, () =>
        console.log(`Gather is running at http://localhost:${PORT}`),
      ),
    )
    .catch((error) => {
      console.error("Gather startup failed:", error);
      process.exitCode = 1;
    });
}

module.exports = server;

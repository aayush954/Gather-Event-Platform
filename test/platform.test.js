const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { after, test } = require("node:test");
const { restoreVercelRoute } = require("../src/vercel-routing");
const { postgresPoolConfig } = require("../src/database");
const vercelConfig = require("../vercel.json");

const root = path.resolve(__dirname, "..");
const servers = [];
let tempDirectory;

test("Vercel forwarding restores original routes and keeps query parameters", () => {
  assert.equal(
    restoreVercelRoute(
      "/api/index?__vercel_path=%2Fapi%2Fpublic%2Fmy-event&token=one%20two",
    ),
    "/api/public/my-event?token=one+two",
  );
  assert.equal(restoreVercelRoute("/api/index?__vercel_path=%2F"), "/");
  assert.equal(
    restoreVercelRoute("/api/index?token=one"),
    "/api/index?token=one",
  );
});

test("Vercel uses static hosting with the API function as its backend", () => {
  assert.equal(vercelConfig.framework, null);
  assert.equal(vercelConfig.outputDirectory, "public");
  assert.ok(vercelConfig.functions["api/index.js"]);
  assert.equal(
    vercelConfig.rewrites.find((rule) => rule.source === "/").destination,
    "/index.html",
  );
  assert.equal(
    vercelConfig.rewrites.find((rule) => rule.source === "/api/:path*")
      .destination,
    "/api/index?__vercel_path=/api/:path*",
  );
});

test("PostgreSQL pool config enables TLS for Supabase without strict chain failure", () => {
  const withoutSslMode = postgresPoolConfig(
    "postgresql://postgres.ref:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres",
  );
  assert.deepEqual(withoutSslMode.ssl, { rejectUnauthorized: false });

  const withRequire = postgresPoolConfig(
    "postgresql://postgres.ref:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require",
  );
  assert.deepEqual(withRequire.ssl, { rejectUnauthorized: false });
  assert.equal(withRequire.connectionString.includes("sslmode="), false);

  const withVerifyFull = postgresPoolConfig(
    "postgresql://postgres.ref:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=verify-full",
  );
  assert.deepEqual(withVerifyFull.ssl, { rejectUnauthorized: true });

  const local = postgresPoolConfig(
    "postgresql://postgres:secret@localhost:5432/events",
  );
  assert.equal(local.ssl, undefined);
});

async function unusedPort() {
  const listener = net.createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve, reject) =>
    listener.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function startServer() {
  if (!tempDirectory) {
    fs.mkdirSync(path.join(root, "work"), { recursive: true });
    tempDirectory = fs.mkdtempSync(path.join(root, "work", "integration-"));
  }
  const port = await unusedPort();
  const base = `http://127.0.0.1:${port}`;
  let output = "";
  const server = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DB_PATH: path.join(tempDirectory, "events.sqlite"),
      UPLOAD_DIR: path.join(tempDirectory, "uploads"),
      ADMIN_EMAIL: "admin@example.test",
      ADMIN_PASSWORD: "test-admin-password-at-least-14",
      RESEND_API_KEY: "",
      EMAIL_FROM: "",
      EMAIL_DELIVERY: "console",
      NODE_ENV: "development",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  servers.push(server);
  server.stdout.on("data", (chunk) => {
    output += chunk.toString();
  });
  server.stderr.on("data", (chunk) => {
    output += chunk.toString();
  });

  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (output.includes(`:${port}`)) return { base, getOutput: () => output };
    if (server.exitCode !== null)
      throw new Error(`Server exited early:\n${output}`);
    await delay(100);
  }
  throw new Error(`Server did not become ready:\n${output}`);
}

function createClient(base) {
  let cookie = "";
  return {
    async request(route, { method = "GET", body, expectedStatus } = {}) {
      const response = await fetch(`${base}${route}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const setCookie = response.headers.get("set-cookie");
      if (setCookie) cookie = setCookie.split(";")[0];
      const contentType = response.headers.get("content-type") || "";
      const data = contentType.includes("json")
        ? await response.json()
        : await response.text();
      if (expectedStatus)
        assert.equal(response.status, expectedStatus, JSON.stringify(data));
      return { response, data };
    },
  };
}

after(async () => {
  for (const server of servers) {
    if (server.exitCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
  }
  if (tempDirectory && fs.existsSync(tempDirectory)) {
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});

test("organization, public registration, uploads, ticket, admin, and isolation flows", async () => {
  const { base, getOutput } = await startServer();
  const owner = createClient(base);
  const other = createClient(base);

  const shell = await fetch(base);
  assert.equal(shell.status, 200);
  assert.match(shell.headers.get("content-type"), /text\/html/);
  assert.match(await shell.text(), /id="app"/);
  const guestSession = await owner.request("/api/session", {
    expectedStatus: 200,
  });
  assert.equal(guestSession.data.user, null);

  const imageData =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lV8AAAAASUVORK5CYII=";
  const ownerSignup = await owner.request("/api/auth/signup", {
    method: "POST",
    expectedStatus: 201,
    body: {
      name: "Northstar Events",
      email: "owner@example.test",
      phone: "+1 555 010 2040",
      password: "a sufficiently long password",
      logo: "",
      logoData: imageData,
      logoName: "org-logo.png",
      description: "Smoke tested organization",
    },
  });
  assert.equal(ownerSignup.data.requiresVerification, true);
  await owner.request("/api/auth/login", {
    method: "POST",
    expectedStatus: 403,
    body: {
      email: "owner@example.test",
      password: "a sufficiently long password",
    },
  });
  const ownerVerifyToken = getOutput().match(
    /\/verify\?token=([a-f0-9]+)/,
  )?.[1];
  assert.ok(
    ownerVerifyToken,
    "development email preview includes verification link",
  );
  await owner.request("/api/auth/verify-email", {
    method: "POST",
    body: { token: ownerVerifyToken },
    expectedStatus: 200,
  });
  const loginRes = await owner.request("/api/auth/login", {
    method: "POST",
    body: {
      email: "owner@example.test",
      password: "a sufficiently long password",
    },
    expectedStatus: 200,
  });
  assert.match(loginRes.data.user.logo, /^\/uploads\/[\da-f-]{36}\.png$/i);
  const ownerSession = await owner.request("/api/session", {
    expectedStatus: 200,
  });
  assert.equal(ownerSession.data.user.logo, loginRes.data.user.logo);
  const orgLogoFile = await fetch(`${base}${loginRes.data.user.logo}`);
  assert.equal(orgLogoFile.status, 200);
  await other.request("/api/auth/signup", {
    method: "POST",
    expectedStatus: 201,
    body: {
      name: "Other Events",
      email: "other@example.test",
      phone: "+1 555 010 2041",
      password: "another sufficiently long password",
    },
  });
  const otherVerifyToken = [
    ...getOutput().matchAll(/\/verify\?token=([a-f0-9]+)/g),
  ].at(-1)?.[1];
  assert.ok(otherVerifyToken);
  await other.request("/api/auth/verify-email", {
    method: "POST",
    body: { token: otherVerifyToken },
    expectedStatus: 200,
  });
  await other.request("/api/auth/login", {
    method: "POST",
    body: {
      email: "other@example.test",
      password: "another sufficiently long password",
    },
    expectedStatus: 200,
  });

  const image = await owner.request("/api/uploads", {
    method: "POST",
    expectedStatus: 201,
    body: { name: "pixel.png", data: imageData },
  });

  await owner.request("/api/events", {
    method: "POST",
    expectedStatus: 400,
    body: {
      name: "Invalid Time Zone",
      eventDate: "2099-01-01",
      timeZone: "Mars/Olympus",
    },
  });

  const created = await owner.request("/api/events", {
    method: "POST",
    expectedStatus: 201,
    body: {
      name: "Capacity Test Event",
      description: "An integration test event",
      category: "Community",
      eventDate: "2099-06-20",
      timeZone: "Asia/Kolkata",
      startTime: "10:00",
      endTime: "12:00",
      venue: "Test Hall",
      mode: "offline",
      organizer: "Northstar Events",
      contactEmail: "owner@example.test",
      banner: image.data.url,
      images: [image.data.url],
      videoUrl: "https://example.test/preview",
      capacity: 2,
      page: {
        template: "editorial",
        heading: "A test worth attending",
        description: "Welcome to the test.",
        highlights: "One\nTwo",
        color: "#3759d7",
        font: "Manrope",
        sections: [
          { title: "About the Event", content: "Details", enabled: true },
        ],
      },
      form: [
        { id: "name", label: "Full name", type: "text", required: true },
        { id: "email", label: "Email", type: "email", required: true },
        {
          id: "diet",
          label: "Dietary preference",
          type: "select",
          required: false,
          options: ["None", "Vegan"],
        },
        {
          id: "document",
          label: "Supporting document",
          type: "file",
          required: true,
        },
      ],
      tickets: [{ name: "General", capacity: 2 }],
    },
  });
  const eventId = created.data.id;
  const slug = created.data.slug;
  await owner.request(`/api/events/${eventId}/publish`, {
    method: "POST",
    body: {},
    expectedStatus: 200,
  });

  const publicPage = await owner.request(`/api/public/${slug}`, {
    expectedStatus: 200,
  });
  assert.equal(publicPage.data.tickets[0].remaining, 2);
  assert.equal(publicPage.data.page.template, "editorial");
  assert.equal(publicPage.data.timeZone, "Asia/Kolkata");

  const participantFile = await owner.request(`/api/public/${slug}/upload`, {
    method: "POST",
    expectedStatus: 201,
    body: { name: "supporting.png", data: imageData },
  });

  const invalid = await owner.request(`/api/public/${slug}/register`, {
    method: "POST",
    expectedStatus: 400,
    body: {
      ticket: "General",
      values: {
        name: "Ada",
        email: "ada@example.test",
        diet: "Invalid",
        document: participantFile.data.fileId,
      },
    },
  });
  assert.match(invalid.data.error, /valid option/i);

  const attempts = await Promise.all(
    [
      '=HYPERLINK("https://example.test","Ada North")',
      "Bea South",
      "Cam West",
    ].map((name) =>
      owner.request(`/api/public/${slug}/register`, {
        method: "POST",
        body: {
          ticket: "General",
          values: {
            name,
            email: `${name.split(" ")[0].toLowerCase()}@example.test`,
            diet: "None",
            document: participantFile.data.fileId,
          },
        },
      }),
    ),
  );
  assert.equal(
    attempts.filter((item) => item.response.status === 201).length,
    2,
  );
  assert.equal(
    attempts.filter((item) => item.response.status === 409).length,
    1,
  );
  const accepted = attempts.find((item) => item.response.status === 201).data;
  assert.equal(accepted.emailStatus, "sent");

  const ticket = await fetch(
    `${base}/ticket/${accepted.registrationId}?download=1`,
  );
  assert.equal(ticket.status, 200);
  assert.match(ticket.headers.get("content-disposition"), /attachment/);
  assert.match(await ticket.text(), /data:image\/png;base64/);

  const participants = await owner.request(
    `/api/events/${eventId}/registrations`,
    { expectedStatus: 200 },
  );
  assert.equal(participants.data.length, 2);
  assert.equal(
    participants.data[0].fields.document,
    participantFile.data.fileId,
  );
  const privateFile = await owner.request(
    `/api/events/${eventId}/uploads/${participantFile.data.fileId}`,
    { expectedStatus: 200 },
  );
  assert.equal(privateFile.response.headers.get("content-type"), "image/png");
  const filteredCsv = await owner.request(
    `/api/events/${eventId}/export?q=Ada`,
    { expectedStatus: 200 },
  );
  assert.match(filteredCsv.data, /ada@example\.test/);
  assert.doesNotMatch(filteredCsv.data, /bea@example\.test/);
  assert.match(filteredCsv.data, /^"Registration ID"/);
  assert.match(filteredCsv.data, /"Dietary preference"/);
  assert.match(filteredCsv.data, /"'=HYPERLINK/);

  const draftEvent = await owner.request("/api/events", {
    method: "POST",
    expectedStatus: 201,
    body: {
      name: "Unpublished Draft Event",
      description: "Draft only",
      eventDate: "2099-07-01",
      form: [
        { id: "name", label: "Full name", type: "text", required: true },
        { id: "email", label: "Email", type: "email", required: true },
      ],
      tickets: [{ name: "General", capacity: 10 }],
    },
  });
  await owner.request(`/api/public/${draftEvent.data.slug}/register`, {
    method: "POST",
    expectedStatus: 404,
    body: {
      ticket: "General",
      values: { name: "Test", email: "test@example.test" },
    },
  });

  const expiredEvent = await owner.request("/api/events", {
    method: "POST",
    expectedStatus: 201,
    body: {
      name: "Past Event",
      description: "Already happened",
      eventDate: "2000-01-01",
      form: [
        { id: "name", label: "Full name", type: "text", required: true },
        { id: "email", label: "Email", type: "email", required: true },
      ],
      tickets: [{ name: "General", capacity: 10 }],
    },
  });
  await owner.request(`/api/events/${expiredEvent.data.id}/publish`, {
    method: "POST",
    body: {},
    expectedStatus: 200,
  });
  await owner.request(`/api/public/${expiredEvent.data.slug}/register`, {
    method: "POST",
    expectedStatus: 409,
    body: {
      ticket: "General",
      values: { name: "Test", email: "test@example.test" },
    },
  });

  const closedEvent = await owner.request("/api/events", {
    method: "POST",
    expectedStatus: 201,
    body: {
      name: "Closed Window Event",
      description: "Future registration window",
      eventDate: "2099-08-01",
      registrationStart: "2098-01-01",
      registrationEnd: "2098-12-31",
      form: [
        { id: "name", label: "Full name", type: "text", required: true },
        { id: "email", label: "Email", type: "email", required: true },
      ],
      tickets: [{ name: "General", capacity: 10 }],
    },
  });
  await owner.request(`/api/events/${closedEvent.data.id}/publish`, {
    method: "POST",
    body: {},
    expectedStatus: 200,
  });
  await owner.request(`/api/public/${closedEvent.data.slug}/register`, {
    method: "POST",
    expectedStatus: 409,
    body: {
      ticket: "General",
      values: { name: "Test", email: "test@example.test" },
    },
  });

  const ownerDashboard = await owner.request("/api/dashboard", {
    expectedStatus: 200,
  });
  assert.equal(ownerDashboard.data.user.logo, loginRes.data.user.logo);
  assert.equal(ownerDashboard.data.upcoming.length, 3);
  assert.equal(ownerDashboard.data.past.length, 1);

  assert.equal(
    (await other.request(`/api/events/${eventId}`)).response.status,
    404,
  );
  assert.equal(
    (await other.request(`/api/events/${eventId}/registrations`)).response
      .status,
    404,
  );
  assert.equal(
    (await other.request(`/api/events/${eventId}/export`)).response.status,
    404,
  );

  const admin = createClient(base);
  await admin.request("/api/auth/admin-login", {
    method: "POST",
    expectedStatus: 200,
    body: {
      email: "admin@example.test",
      password: "test-admin-password-at-least-14",
    },
  });
  const overview = await admin.request("/api/admin/overview", {
    expectedStatus: 200,
  });
  assert.equal(overview.data.totals.registrations, 2);
  await admin.request(`/api/admin/events/${eventId}/takedown`, {
    method: "POST",
    body: {},
    expectedStatus: 200,
  });
  assert.equal(
    (await owner.request(`/api/public/${slug}`)).response.status,
    404,
  );
  await owner.request(`/api/public/${slug}/upload`, {
    method: "POST",
    expectedStatus: 409,
    body: { name: "too-late.png", data: imageData },
  });

  const recovery = createClient(base);
  const recoverySignup = await recovery.request("/api/auth/signup", {
    method: "POST",
    expectedStatus: 201,
    body: {
      name: "Recovery Test",
      email: "recovery@example.test",
      phone: "5550102050",
      password: "old sufficiently long password",
    },
  });
  assert.equal(recoverySignup.data.requiresVerification, true);
  const recoveryVerifyToken = [
    ...getOutput().matchAll(/\/verify\?token=([a-f0-9]+)/g),
  ].at(-1)?.[1];
  assert.ok(recoveryVerifyToken);
  await recovery.request("/api/auth/verify-email", {
    method: "POST",
    body: { token: recoveryVerifyToken },
    expectedStatus: 200,
  });
  await recovery.request("/api/auth/password-reset-request", {
    method: "POST",
    body: { email: "recovery@example.test" },
    expectedStatus: 200,
  });
  const resetTokens = [...getOutput().matchAll(/\/reset\?token=([a-f0-9]+)/g)];
  const resetToken = resetTokens.at(-1)?.[1];
  assert.ok(
    resetToken,
    "development email preview includes password reset link",
  );
  await recovery.request("/api/auth/password-reset", {
    method: "POST",
    body: { token: resetToken, password: "new sufficiently long password" },
    expectedStatus: 200,
  });
  const replayedReset = await recovery.request("/api/auth/password-reset", {
    method: "POST",
    body: { token: resetToken, password: "another sufficiently long password" },
  });
  assert.equal(replayedReset.response.status, 400, "reset token is single use");
  const recoveryLogin = createClient(base);
  await recoveryLogin.request("/api/auth/login", {
    method: "POST",
    expectedStatus: 401,
    body: {
      email: "recovery@example.test",
      password: "old sufficiently long password",
    },
  });
  await recoveryLogin.request("/api/auth/login", {
    method: "POST",
    expectedStatus: 200,
    body: {
      email: "recovery@example.test",
      password: "new sufficiently long password",
    },
  });
  await recoveryLogin.request("/api/auth/signup", {
    method: "POST",
    expectedStatus: 400,
    body: {},
  });
  await recoveryLogin.request("/api/auth/signup", {
    method: "POST",
    expectedStatus: 400,
    body: {},
  });
  const limited = await recoveryLogin.request("/api/auth/signup", {
    method: "POST",
    expectedStatus: 429,
    body: {},
  });
  assert.ok(limited.response.headers.get("retry-after"));
});

test("rate limits persist across separate server processes", async () => {
  const firstServer = createClient((await startServer()).base);
  const sendResetRequest = (client, expectedStatus) =>
    client.request("/api/auth/password-reset-request", {
      method: "POST",
      body: { email: "unknown@example.test" },
      expectedStatus,
    });

  for (let attempt = 0; attempt < 3; attempt += 1)
    await sendResetRequest(firstServer, 200);

  const secondServer = createClient((await startServer()).base);
  await sendResetRequest(secondServer, 200);

  const limited = await sendResetRequest(secondServer, 429);
  assert.ok(limited.response.headers.get("retry-after"));
});

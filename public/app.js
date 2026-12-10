const app = document.querySelector("#app");
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const api = async (url, opts = {}) => {
  const r = await fetch(url, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
  });
  const ct = r.headers.get("content-type") || "";
  if (!r.ok) {
    const d = ct.includes("json")
      ? await r.json()
      : { error: "Request failed" };
    throw Error(d.error || "Request failed");
  }
  return ct.includes("json") ? r.json() : r;
};
const post = (url, data) =>
    api(url, { method: "POST", body: JSON.stringify(data) }),
  put = (url, data) => api(url, { method: "PUT", body: JSON.stringify(data) });
const readFileData = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () =>
      reject(new Error("Could not read the selected file."));
    reader.readAsDataURL(file);
  });
async function uploadEventImage(file) {
  if (file.size > 2 * 1024 * 1024) {
    throw new Error("Images must be 2 MB or smaller.");
  }
  const data = await readFileData(file);
  return post("/api/uploads", { name: file.name, data });
}
app.addEventListener("change", async (event) => {
  const input = event.target;
  if (!input.matches("[data-upload-target]") || !draft) return;
  const target = input.dataset.uploadTarget,
    files = [...(input.files || [])];
  if (!files.length) return;
  const feedback = document.querySelector("#editor-message");
  if (feedback) feedback.innerHTML = notice("Uploading selected image…", true);
  try {
    if (target === "images") {
      for (const file of files.slice(
        0,
        Math.max(0, 12 - (draft.images || []).length),
      )) {
        const uploaded = await uploadEventImage(file);
        draft.images.push(uploaded.url);
      }
      readStep();
      renderEditor();
    } else {
      const uploaded = await uploadEventImage(files[0]);
      draft[target] = uploaded.url;
      const urlField = document.getElementById(target);
      if (urlField) urlField.value = uploaded.url;
    }
    const updatedFeedback = document.querySelector("#editor-message");
    if (updatedFeedback)
      updatedFeedback.innerHTML = notice(
        "Image uploaded and ready to save.",
        true,
      );
  } catch (error) {
    if (feedback) feedback.innerHTML = notice(error.message);
  }
});
app.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove-image]");
  if (!button || !draft) return;
  readStep();
  draft.images = (draft.images || []).filter(
    (src) => src !== button.dataset.removeImage,
  );
  renderEditor();
});
const brand = `<a class="brand" href="/"><span class="brand-mark">G</span>gather</a>`;
const shell = (actions = "") =>
  `<header class="topbar">${brand}<div class="nav-actions">${actions}</div></header>`;
const fmtDate = (s, timeZone = undefined) =>
  s
    ? (() => {
        const [year, month, day] = s.split("-").map(Number);
        return new Date(Date.UTC(year, month - 1, day, 12)).toLocaleDateString(
          undefined,
          {
            month: "short",
            day: "numeric",
            year: "numeric",
            timeZone: "UTC",
          },
        );
      })()
    : "Date to be announced";
const todayAtZone = (timeZone = "UTC") =>
  (() => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const value = Object.fromEntries(
      parts.map(({ type, value }) => [type, value]),
    );
    return `${value.year}-${value.month}-${value.day}`;
  })();
const notice = (text, ok = false) =>
  `<div class="alert ${ok ? "success" : ""}">${esc(text)}</div>`;
function field(
  label,
  name,
  type = "text",
  placeholder = "",
  required = false,
  value = "",
) {
  return `<div class="field"><label for="${esc(name)}">${esc(label)}${required ? " *" : ""}</label><input id="${esc(name)}" name="${esc(name)}" type="${type}" placeholder="${esc(placeholder)}" ${required ? "required" : ""} value="${esc(value)}"></div>`;
}

async function start() {
  const colorMode = window.matchMedia("(prefers-color-scheme: dark)");
  const updateThemeColor = () =>
    (document.querySelector('meta[name="theme-color"]').content =
      colorMode.matches ? "#111a29" : "#f5f7fa");
  updateThemeColor();
  colorMode.addEventListener("change", updateThemeColor);
  if (location.pathname === "/verify")
    return verifyEmailPage(
      new URLSearchParams(location.search).get("token") || "",
    );
  if (location.pathname === "/reset")
    return resetPasswordPage(
      new URLSearchParams(location.search).get("token") || "",
    );
  if (location.pathname === "/admin") return adminPage();
  const route = location.pathname.match(/^\/event\/([^/]+)/);
  if (route) return publicPage(decodeURIComponent(route[1]));
  try {
    const s = await api("/api/session");
    if (s.user) return dashboard();
    authPage("login");
  } catch {
    authPage("login");
  }
}
function authPage(mode, message = "") {
  const signup = mode === "signup";
  const recovery = mode === "recovery";
  if (recovery) {
    app.innerHTML = `${shell()}<main class="auth-shell"><section class="card auth-card"><div class="eyebrow">ACCOUNT RECOVERY</div><h1>Reset your password</h1><p class="subtle">We’ll email a short-lived reset link if an active account matches.</p><div id="alert">${message ? notice(message) : ""}</div><form id="recovery-form">${field("Account email", "email", "email", "you@organization.org", true)}<button class="btn" style="width:100%">Send reset link</button></form><p class="subtle"><button id="back-login" class="btn ghost small">Back to sign in</button></p></section></main>`;
    document.querySelector("#back-login").onclick = () => authPage("login");
    document.querySelector("#recovery-form").onsubmit = async (event) => {
      event.preventDefault();
      try {
        const data = Object.fromEntries(
          new FormData(event.currentTarget).entries(),
        );
        const result = await post("/api/auth/password-reset-request", data);
        authPage("recovery", result.message);
      } catch (error) {
        document.querySelector("#alert").innerHTML = notice(error.message);
      }
    };
    return;
  }
  app.innerHTML = `${shell()}<main class="auth-shell"><section class="card auth-card"><div class="eyebrow">ORGANIZER PORTAL</div><h1>${signup ? "Create your organization account" : "Welcome back"}</h1><p class="subtle">${signup ? "Set up your workspace and start bringing people together." : "Sign in to manage your events and registrations."}</p><div id="alert">${message ? notice(message) : ""}</div><form id="auth-form">${signup ? `${field("Organization name", "name", "text", "e.g. Northstar Collective", true)}${field("Contact email", "email", "email", "you@organization.org", true)}${field("Phone", "phone", "tel", "+1 555 010 2040", true)}${field("Logo image URL", "logo", "url", "https://…")}<div class="field"><label for="logo-file">Or upload organization logo</label><input id="logo-file" name="logoFile" type="file" accept="image/png,image/jpeg,image/webp,image/gif"><span class="hint">Optional image, 2 MB or less.</span></div>` : `${field("Email", "email", "email", "you@organization.org", true)}`}<div class="field"><label for="password">Password${signup ? " (10+ characters)" : ""} *</label><input id="password" name="password" type="password" minlength="${signup ? 10 : 1}" required autocomplete="${signup ? "new-password" : "current-password"}"></div>${signup ? `<div class="field"><label for="description">Organization description</label><textarea id="description" name="description" placeholder="A short introduction"></textarea></div>` : ""}<button class="btn" style="width:100%" type="submit">${signup ? "Create account" : "Sign in"}</button></form>${!signup ? `<div class="row" style="margin-top:12px"><button id="forgot-password" class="btn ghost small">Forgot password?</button><button id="resend-verification" class="btn ghost small">Resend verification</button></div>` : ""}<p class="subtle" style="text-align:center;margin:19px 0 0">${signup ? "Already have an account?" : "New to Gather?"} <button id="switch-auth" class="btn ghost small">${signup ? "Sign in" : "Create account"}</button></p><p class="subtle" style="text-align:center;margin:10px 0 0"><a href="/admin">Platform administrator sign-in</a></p></section></main>`;
  document.querySelector("#switch-auth").onclick = () =>
    authPage(signup ? "login" : "signup");
  if (!signup) {
    document.querySelector("#forgot-password").onclick = () =>
      authPage("recovery");
    document.querySelector("#resend-verification").onclick = async () => {
      const email = document.querySelector("#email").value;
      try {
        const result = await post("/api/auth/resend-verification", { email });
        document.querySelector("#alert").innerHTML = notice(
          result.message,
          true,
        );
      } catch (error) {
        document.querySelector("#alert").innerHTML = notice(error.message);
      }
    };
  }
  document.querySelector("#auth-form").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      data = Object.fromEntries(f.entries());
    delete data.logoFile;
    try {
      if (signup) {
        const logoFile = document.querySelector("#logo-file")?.files?.[0];
        if (logoFile) {
          if (logoFile.size > 2 * 1024 * 1024)
            throw Error("Organization logo must be 2 MB or smaller.");
          data.logoData = await readFileData(logoFile);
          data.logoName = logoFile.name;
        }
      }
      const result = await post(
        `/api/auth/${signup ? "signup" : "login"}`,
        data,
      );
      if (result.requiresVerification) authPage("login", result.message);
      else dashboard();
    } catch (err) {
      document.querySelector("#alert").innerHTML = notice(err.message);
    }
  };
}
async function verifyEmailPage(token) {
  app.innerHTML = `${shell()}<main class="auth-shell"><section class="card auth-card"><div class="eyebrow">EMAIL VERIFICATION</div><h1>Verify your email</h1><p class="subtle">Confirm this address to activate your organizer account.</p><div id="alert">${token ? "" : notice("Verification token is missing.")}</div><button id="confirm-email" class="btn" ${token ? "" : "disabled"}>Verify email address</button><p class="subtle"><a href="/">Return to sign in</a></p></section></main>`;
  document.querySelector("#confirm-email").onclick = async () => {
    try {
      const result = await post("/api/auth/verify-email", { token });
      document.querySelector("#alert").innerHTML = notice(result.message, true);
      document.querySelector("#confirm-email").disabled = true;
    } catch (error) {
      document.querySelector("#alert").innerHTML = notice(error.message);
    }
  };
}
function resetPasswordPage(token) {
  app.innerHTML = `${shell()}<main class="auth-shell"><section class="card auth-card"><div class="eyebrow">ACCOUNT RECOVERY</div><h1>Choose a new password</h1><p class="subtle">Use at least 10 characters. This link can only be used once.</p><div id="alert"></div><form id="reset-form"><div class="field"><label for="new-password">New password</label><input id="new-password" name="password" type="password" minlength="10" maxlength="128" autocomplete="new-password" required></div><button class="btn" style="width:100%">Update password</button></form></section></main>`;
  document.querySelector("#reset-form").onsubmit = async (event) => {
    event.preventDefault();
    try {
      const password = document.querySelector("#new-password").value;
      const result = await post("/api/auth/password-reset", {
        token,
        password,
      });
      authPage("login", result.message);
    } catch (error) {
      document.querySelector("#alert").innerHTML = notice(error.message);
    }
  };
}
async function dashboard() {
  app.innerHTML = `${shell('<span class="subtle">Loading your workspace…</span>')}<main class="container"><div class="boot"><span class="spinner"></span></div></main>`;
  try {
    const data = await api("/api/dashboard");
    const eventList = (title, events) => {
      const content = events.length
        ? events
            .map(
              (event) =>
                `<div class="event-row"><div><div class="event-name">${esc(event.name)}</div><div class="event-meta">${fmtDate(event.eventDate)} · ${event.registrationCount} registrations</div></div><div class="nav-actions"><span class="badge ${event.cancelled ? "closed" : event.published ? "live" : "closed"}">${event.cancelled ? "Cancelled" : event.published ? "Published" : "Draft"}</span><button class="btn ghost small" data-edit="${event.id}">Manage</button></div></div>`,
            )
            .join("")
        : `<div class="empty"><strong>No ${title.toLowerCase()} yet</strong>${title === "Upcoming events" ? "Create an event and start planning registrations." : "Past events will stay available for your records."}</div>`;
      return `<section class="card panel"><h2>${title}</h2>${content}</section>`;
    };
    app.innerHTML = `${shell(`${data.user.logo ? `<img class="org-avatar" src="${esc(data.user.logo)}" alt="${esc(data.user.name)} logo">` : ""}<span class="subtle">${esc(data.user.name)}</span><button id="logout" class="btn ghost small">Sign out</button>`)}<main class="container"><div class="row mobile-stack"><div><div class="eyebrow">YOUR WORKSPACE</div><h1 class="title">Good to see you, ${esc(data.user.name.split(" ")[0])}</h1><p class="subtle">${esc(data.user.description || "A clear view of what’s happening across your events.")}</p></div><button class="btn" id="create-event">＋ Create an event</button></div><div class="grid stats"><div class="card stat"><div><div class="stat-label">Total events</div><div class="stat-note">All events in your workspace</div></div><div class="stat-value">${data.stats.events}</div></div><div class="card stat"><div><div class="stat-label">Active events</div><div class="stat-note">Published and upcoming</div></div><div class="stat-value">${data.stats.active}</div></div><div class="card stat"><div><div class="stat-label">Registrations</div><div class="stat-note">Across all your events</div></div><div class="stat-value">${data.stats.registrations}</div></div></div><div class="grid split">${eventList("Upcoming events", data.upcoming)}${eventList("Past events", data.past)}</div><section class="card panel" style="margin-top:18px"><h2>Recent registrations</h2>${data.recent.length ? data.recent.map((registration) => `<div class="event-row"><div><div class="event-name">${esc(registration.participant_name)}</div><div class="event-meta">${esc(registration.event_name)} · ${esc(registration.ticket_name)}</div></div><span class="badge">${fmtDate(registration.created_at?.slice(0, 10))}</span></div>`).join("") : `<div class="empty"><strong>No registrations yet</strong>New participants will appear here.</div>`}</section></main>`;
    document.querySelector("#create-event").onclick = () => editor();
    document
      .querySelectorAll("[data-edit]")
      .forEach(
        (button) => (button.onclick = () => eventManager(button.dataset.edit)),
      );
    document.querySelector("#logout").onclick = async () => {
      await post("/api/auth/logout", {});
      authPage("login");
    };
  } catch (error) {
    app.innerHTML = `${shell()}<main class="container">${notice(error.message)}</main>`;
  }
}

const sectionNames = [
  "About the Event",
  "Event Schedule",
  "Speakers or Guests",
  "Sponsors",
  "Venue Details",
  "FAQs",
  "Contact Information",
];
const commonFields = [
  ["college", "College or university", "text"],
  ["course", "Course or branch", "text"],
  ["study-year", "Year of study", "number"],
  ["company", "Company", "text"],
  ["designation", "Designation", "text"],
  ["age", "Age", "number"],
  ["gender", "Gender", "select"],
  ["address", "Address", "textarea"],
];
const makeCommonField = (id) => {
  const [, label, type] = commonFields.find((item) => item[0] === id) || [];
  return {
    id,
    label,
    type,
    required: false,
    options:
      type === "select"
        ? ["Woman", "Man", "Non-binary", "Prefer not to say"]
        : [],
  };
};
const defaultForm = [
  {
    id: "full-name",
    label: "Full name",
    type: "text",
    required: true,
    options: [],
  },
  { id: "email", label: "Email", type: "email", required: true, options: [] },
  { id: "phone", label: "Phone", type: "phone", required: false, options: [] },
];
const blank = () => ({
  name: "",
  description: "",
  category: "",
  eventDate: "",
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  startTime: "",
  endTime: "",
  venue: "",
  mode: "offline",
  organizer: "",
  contactEmail: "",
  banner: "",
  logo: "",
  images: [],
  videoUrl: "",
  registrationStart: "",
  registrationEnd: "",
  capacity: 0,
  page: {
    template: "classic",
    heading: "",
    description: "",
    highlights: "",
    color: "#3759d7",
    font: "Manrope",
    sections: sectionNames.map((title) => ({ title, content: "" })),
  },
  form: structuredClone(defaultForm),
  tickets: [{ name: "General", capacity: 100 }],
});
let draft = null,
  editingId = null,
  step = 0;
async function editor(id = null) {
  editingId = id;
  step = 0;
  try {
    draft = id ? await api(`/api/events/${id}`) : blank();
    if (!draft.page.sections?.length)
      draft.page = {
        ...blank().page,
        ...draft.page,
        sections: sectionNames.map((title) => ({ title, content: "" })),
      };
    if (!draft.form?.length) draft.form = structuredClone(defaultForm);
    renderEditor();
  } catch (e) {
    dashboard();
  }
}
function renderEditor() {
  const steps = [
    "Event details",
    "Landing page",
    "Registration form",
    "Tickets & capacity",
    "Preview",
  ];
  app.innerHTML = `${shell(`<button class="btn ghost small" id="back-dashboard">← Dashboard</button>`)}<main class="container"><div class="eyebrow">${editingId ? "EDIT EVENT" : "EVENT SETUP"}</div><h1 class="title">${editingId ? "Shape your event" : "Create an event"}</h1><p class="subtle">Add the essentials, build your page, then open registration when it’s ready.</p><nav class="wizard">${steps.map((s, i) => `<button class="step ${i === step ? "active" : ""}" data-step="${i}">${i + 1}. ${s}</button>`).join("")}</nav><section class="card editor-card"><div id="editor-content"></div><div id="editor-message" aria-live="polite"></div><div class="form-actions"><button id="prev-step" class="btn ghost" ${step === 0 ? "disabled" : ""}>← Back</button><div class="action-group">${step === 4 ? `<button id="save-draft" class="btn secondary">Save draft</button><button id="save-publish" class="btn">${draft.published ? "Save changes" : "Publish event"}</button>` : `<button id="next-step" class="btn">Continue →</button>`}</div></div></section></main>`;
  document.querySelector("#back-dashboard").onclick = dashboard;
  document.querySelectorAll("[data-step]").forEach(
    (x) =>
      (x.onclick = () => {
        const targetStep = Number(x.dataset.step);
        if (targetStep <= step || readStep()) {
          if (targetStep <= step) readStep({ silent: true });
          step = targetStep;
          renderEditor();
        }
      }),
  );
  document.querySelector("#prev-step").onclick = () => {
    readStep({ silent: true });
    step = Math.max(0, step - 1);
    renderEditor();
  };
  if (step < 4)
    document.querySelector("#next-step").onclick = () => {
      if (readStep()) {
        step++;
        renderEditor();
      }
    };
  else {
    document.querySelector("#save-draft").onclick = () => save(false);
    document.querySelector("#save-publish").onclick = () => save(true);
  }
  renderStepContent();
}
function renderStepContent() {
  const c = document.querySelector("#editor-content");
  if (step === 0) {
    c.innerHTML = `<h2 class="editor-title">Event details</h2><p class="subtle">These details introduce visitors to your event.</p><div class="form-grid">${field("Event name", "name", "text", "e.g. Design Futures Summit", true, draft.name)}${field("Category", "category", "text", "Technology, arts, community…", false, draft.category)}${field("Event date", "eventDate", "date", "", true, draft.eventDate)}${field("Start time", "startTime", "time", "", false, draft.startTime)}${field("End time", "endTime", "time", "", false, draft.endTime)}${field("Event time zone (IANA)", "timeZone", "text", "Asia/Kolkata", true, draft.timeZone || "UTC")}<div class="field"><label for="mode">Event format</label><select id="mode"><option value="offline" ${draft.mode === "offline" ? "selected" : ""}>In person</option><option value="online" ${draft.mode === "online" ? "selected" : ""}>Online</option></select></div>${field(draft.mode === "online" ? "Meeting link" : "Venue or location", "venue", "text", "Add location or link", false, draft.venue)}${field("Organizer name", "organizer", "text", "Your team or organization", false, draft.organizer)}${field("Contact email", "contactEmail", "email", "events@example.org", false, draft.contactEmail)}${field("Event logo image URL", "logo", "url", "https://…", false, draft.logo)}<div class="field"><label for="logo-file">Upload event logo</label><input id="logo-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-upload-target="logo"></div>${field("Promotional video URL", "videoUrl", "url", "https://…", false, draft.videoUrl)}<div class="field span2"><label for="description">Event description *</label><textarea id="description" required placeholder="What will participants experience?">${esc(draft.description)}</textarea></div></div>`;
    document.querySelector("#mode").onchange = () => {
      readStep({ silent: true });
      renderEditor();
    };
  }
  if (step === 1) {
    c.innerHTML = `<h2 class="editor-title">Build your landing page</h2><p class="subtle">Edit the template, choose sections, and preview exactly what visitors will see.</p><div class="form-grid">${field("Page heading", "page-heading", "text", "Make it memorable", false, draft.page.heading || draft.name)}${field("Accent color", "page-color", "color", "", false, draft.page.color || "#3759d7")}<div class="field"><label for="page-font">Heading font</label><select id="page-font"><option value="Manrope" ${(draft.page.font || "Manrope") === "Manrope" ? "selected" : ""}>Manrope</option><option value="DM Sans" ${draft.page.font === "DM Sans" ? "selected" : ""}>DM Sans</option><option value="Georgia" ${draft.page.font === "Georgia" ? "selected" : ""}>Georgia</option></select></div><div class="field span2"><label for="page-description">Page introduction</label><textarea id="page-description" placeholder="A short invitation">${esc(draft.page.description || draft.description)}</textarea></div><div class="field span2"><label for="page-highlights">Highlights (one per line)</label><textarea id="page-highlights">${esc(draft.page.highlights || "")}</textarea></div>${field("Banner image URL", "banner", "url", "https://…", false, draft.banner)}<div class="field"><label for="banner-file">Upload banner</label><input id="banner-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-upload-target="banner"></div><div class="field span2"><label for="images-files">Additional event images</label><input id="images-files" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple data-upload-target="images"><div class="hint">Up to 12 images. Each image must be 2 MB or less.</div></div>${(draft.images || []).map((src) => `<div class="field"><img src="${esc(src)}" alt="Event image preview" style="width:100%;height:110px;object-fit:cover;border-radius:8px"><button type="button" class="btn danger small" data-remove-image="${esc(src)}">Remove</button></div>`).join("")}</div><hr class="divider"><div class="field"><label for="page-template">Choose a page style</label><select id="page-template"><option value="classic" ${(draft.page.template || "classic") === "classic" ? "selected" : ""}>Classic</option><option value="editorial" ${draft.page.template === "editorial" ? "selected" : ""}>Editorial</option><option value="festival" ${draft.page.template === "festival" ? "selected" : ""}>Festival</option></select></div><hr class="divider"><h3>Page sections</h3><p class="subtle">Turn sections on or off and arrange them with the arrow controls.</p><div id="sections">${draft.page.sections.map((s, i) => `<div class="list-item" data-section="${i}" draggable="true"><input type="checkbox" ${s.enabled === false ? "" : "checked"} aria-label="Show ${esc(s.title)}"><div class="grow"><input data-section-title="${i}" value="${esc(s.title)}" aria-label="Section title"><textarea data-section-content placeholder="Add content for ${esc(s.title)}" style="width:100%;margin-top:7px;min-height:52px">${esc(s.content || "")}</textarea></div><div class="section-controls"><button class="icon-btn" data-up="${i}" aria-label="Move up">↑</button><button class="icon-btn" data-down="${i}" aria-label="Move down">↓</button><button class="btn danger small" data-remove-section="${i}">Remove</button></div></div>`).join("")}</div><button id="add-section" class="btn secondary small">＋ Add section</button>`;
    document
      .querySelectorAll("[data-up]")
      .forEach(
        (b) => (b.onclick = () => moveSection(Number(b.dataset.up), -1)),
      );
    document
      .querySelectorAll("[data-down]")
      .forEach(
        (b) => (b.onclick = () => moveSection(Number(b.dataset.down), 1)),
      );
    document.querySelector("#add-section").onclick = () => {
      readStep();
      draft.page.sections.push({
        title: "New section",
        content: "",
        enabled: true,
      });
      renderEditor();
    };
    document.querySelectorAll("[data-remove-section]").forEach(
      (b) =>
        (b.onclick = () => {
          readStep();
          draft.page.sections.splice(Number(b.dataset.removeSection), 1);
          renderEditor();
        }),
    );
    document.querySelectorAll("[data-section]").forEach((row) => {
      row.addEventListener("dragstart", (event) => {
        event.dataTransfer.setData("text/plain", row.dataset.section);
        row.classList.add("dragging");
      });
      row.addEventListener("dragend", () => row.classList.remove("dragging"));
      row.addEventListener("dragover", (event) => event.preventDefault());
      row.addEventListener("drop", (event) => {
        event.preventDefault();
        const from = Number(event.dataTransfer.getData("text/plain")),
          to = Number(row.dataset.section);
        if (from === to) return;
        readStep();
        const [item] = draft.page.sections.splice(from, 1);
        draft.page.sections.splice(to, 0, item);
        renderEditor();
      });
    });
  }
  if (step === 2) {
    c.innerHTML = `<h2 class="editor-title">Registration form</h2><p class="subtle">Add common questions or define your own fields. Required rules are checked in the browser and on the server.</p><div class="field"><label for="common-field">Add a common field</label><div class="action-group"><select id="common-field"><option value="">Choose a field…</option>${commonFields.map(([id, label, type]) => `<option value="${id}">${label}</option>`).join("")}</select><button id="add-common-field" class="btn secondary small">Add field</button></div></div><div id="fields">${draft.form.map((f, i) => fieldEditor(f, i)).join("")}</div><button id="add-field" class="btn secondary small">＋ Add custom field</button>`;
    document.querySelector("#add-common-field").onclick = () => {
      const id = document.querySelector("#common-field").value;
      if (!id) return;
      readStep();
      const field = makeCommonField(id);
      const duplicates = draft.form.filter((item) => item.id === id).length;
      if (duplicates) field.id = `${id}-${duplicates + 1}`;
      draft.form.push(field);
      renderEditor();
    };
    document.querySelector("#add-field").onclick = () => {
      readStep();
      draft.form.push({
        id: `custom-${crypto.randomUUID().slice(0, 8)}`,
        label: "New question",
        type: "text",
        required: false,
        options: [],
      });
      renderEditor();
    };
    document.querySelectorAll("[data-field-type]").forEach(
      (select) =>
        (select.onchange = () => {
          readStep({ silent: true });
          renderEditor();
        }),
    );
    document.querySelectorAll("[data-remove-field]").forEach(
      (b) =>
        (b.onclick = () => {
          readStep();
          draft.form.splice(Number(b.dataset.removeField), 1);
          renderEditor();
        }),
    );
  }
  if (step === 3) {
    c.innerHTML = `<h2 class="editor-title">Tickets & capacity</h2><p class="subtle">All registrations are free. Add categories and set the number of seats available.</p><div class="form-grid">${field("Overall event capacity (0 = unlimited)", "capacity", "number", "100", false, draft.capacity || 0)}${field("Registration opens", "registrationStart", "date", "", false, draft.registrationStart)}${field("Registration closes", "registrationEnd", "date", "", false, draft.registrationEnd)}</div><hr class="divider"><div class="row"><h3>Ticket categories</h3><button id="add-ticket" class="btn secondary small">＋ Add category</button></div><div id="tickets">${draft.tickets.map((t, i) => `<div class="list-item"><input data-ticket-name="${i}" value="${esc(t.name)}" aria-label="Ticket name"><span class="subtle">Capacity</span><input data-ticket-capacity="${i}" type="number" min="0" value="${Number(t.capacity) || 0}" aria-label="Ticket capacity"><button class="btn danger small" data-remove-ticket="${i}">Remove</button></div>`).join("")}</div>`;
    document.querySelector("#add-ticket").onclick = () => {
      readStep();
      draft.tickets.push({ name: "New category", capacity: 30 });
      renderEditor();
    };
    document.querySelectorAll("[data-remove-ticket]").forEach(
      (b) =>
        (b.onclick = () => {
          readStep();
          draft.tickets.splice(Number(b.dataset.removeTicket), 1);
          renderEditor();
        }),
    );
  }
  if (step === 4) {
    readStep({ silent: true });
    const color = esc(draft.page.color || "#3759d7");
    const previewSlug = draft.slug || slugify(draft.name) || "your-event";
    const previewBackground = draft.banner
      ? `linear-gradient(#1c264c88,#1c264c88),url('${esc(draft.banner)}') center/cover`
      : draft.page.template === "festival"
        ? "radial-gradient(circle at 15% 20%,#ffffff35,transparent 32%),linear-gradient(135deg,#24104b,#7134a7 58%,#cf4d79)"
        : draft.page.template === "editorial"
          ? "linear-gradient(100deg,#263d7c,#7082c4)"
          : color;
    c.innerHTML = `<div class="row"><div><h2 class="editor-title">Preview your event page</h2><p class="subtle">Your public link will be <code>/event/${esc(previewSlug)}</code></p></div><span class="badge">${draft.published ? "Currently published" : "Draft preview"}</span></div><div class="preview template-${esc(draft.page.template || "classic")}" style="--brand:${color};--event-font:'${esc(draft.page.font || "Manrope")}';--hero-ink:${draft.banner ? "#fff" : contrastInk(color)};--brand-action:${color};--brand-action-text:${contrastInk(color)};--brand-action-hover:${color}"><div class="preview-hero" style="background:${previewBackground};color:var(--hero-ink)">${draft.logo ? `<img class="event-logo" src="${esc(draft.logo)}" alt="Event logo">` : ""}<h1>${esc(draft.page.heading || draft.name || "Your event title")}</h1><p>${esc(draft.page.description || draft.description || "Your event description will appear here.")}</p><span class="badge">${fmtDate(draft.eventDate)} · ${esc(draft.startTime || "Time to be announced")} (${esc(draft.timeZone || "UTC")}) · ${esc(draft.mode === "online" ? "Online" : draft.venue || "Venue TBA")}</span></div><div class="preview-body">${draft.page.highlights ? `<section class="preview-section"><h3>Event highlights</h3><p class="subtle" style="white-space:pre-line">${esc(draft.page.highlights)}</p></section>` : ""}${(
      draft.page.sections || []
    )
      .filter((s) => s.enabled !== false)
      .map(
        (s) =>
          `<section class="preview-section"><h3>${esc(s.title)}</h3><p class="subtle">${esc(s.content || sectionPlaceholder(s.title, draft))}</p></section>`,
      )
      .join(
        "",
      )}${draft.videoUrl || (draft.images || []).length ? `<section class="preview-section"><h3>Media</h3>${draft.videoUrl ? `<p class="subtle">Promotional video: ${esc(draft.videoUrl)}</p>` : ""}${(draft.images || []).length ? `<div class="event-gallery">${draft.images.map((src, index) => `<img src="${esc(src)}" alt="Preview gallery image ${index + 1}">`).join("")}</div>` : ""}</section>` : ""}<section class="preview-section"><h3>Register for this event</h3><p>${draft.tickets.map((t) => `${esc(t.name)} (${Number(t.capacity) || "unlimited"} seats)`).join(" · ")}</p><p class="subtle">${draft.form.length} registration fields configured</p></section></div></div>`;
  }
}
function fieldEditor(f, i) {
  const showLength = ["text", "textarea"].includes(f.type);
  const showBounds = f.type === "number";
  const showOptions = ["select", "radio", "checkbox"].includes(f.type);
  return `<div class="list-item field-editor"><div class="grow form-grid" style="width:100%;gap:8px"><input data-field-label="${i}" value="${esc(f.label)}" aria-label="Field label"><select data-field-type="${i}" aria-label="Field type">${[
    ["text", "Short text"],
    ["textarea", "Long text"],
    ["email", "Email"],
    ["phone", "Phone"],
    ["number", "Number"],
    ["select", "Dropdown"],
    ["radio", "Radio"],
    ["checkbox", "Checkbox"],
    ["date", "Date"],
    ["file", "File upload"],
  ]
    .map(
      ([v, l]) =>
        `<option value="${v}" ${f.type === v ? "selected" : ""}>${l}</option>`,
    )
    .join(
      "",
    )}</select><label style="font-size:12px"><input type="checkbox" data-field-required="${i}" ${f.required ? "checked" : ""}> Required</label>${showLength ? `<input data-field-minlength="${i}" type="number" min="0" value="${f.minLength ?? ""}" placeholder="Min length" aria-label="Minimum length"><input data-field-maxlength="${i}" type="number" min="0" value="${f.maxLength ?? ""}" placeholder="Max length" aria-label="Maximum length">` : ""}${showBounds ? `<input data-field-min="${i}" type="number" value="${f.min ?? ""}" placeholder="Min value" aria-label="Minimum value"><input data-field-max="${i}" type="number" value="${f.max ?? ""}" placeholder="Max value" aria-label="Maximum value">` : ""}${showOptions ? `<input class="span2" data-field-options="${i}" value="${esc((f.options || []).join(", "))}" placeholder="Options separated by commas (e.g. Option 1, Option 2)">` : ""}</div><button class="btn danger small" data-remove-field="${i}">Remove</button></div>`;
}
function moveSection(i, d) {
  readStep();
  const j = i + d;
  if (j < 0 || j >= draft.page.sections.length) return;
  [draft.page.sections[i], draft.page.sections[j]] = [
    draft.page.sections[j],
    draft.page.sections[i],
  ];
  renderEditor();
}
function showEditorError(message) {
  const feedback = document.querySelector("#editor-message");
  if (feedback) feedback.innerHTML = notice(message);
}
function readStep({ silent = false } = {}) {
  if (step === 0) {
    [
      "name",
      "category",
      "eventDate",
      "timeZone",
      "startTime",
      "endTime",
      "venue",
      "organizer",
      "contactEmail",
      "logo",
      "videoUrl",
    ].forEach((k) => {
      const el = document.getElementById(k);
      if (el) draft[k] = el.value;
    });
    draft.mode = document.querySelector("#mode")?.value || draft.mode;
    draft.description = document.querySelector("#description")?.value || "";
    if (!draft.name.trim() || !draft.eventDate) {
      if (!silent)
        showEditorError("Enter an event name and event date to continue.");
      return false;
    }
    if (!draft.description.trim()) {
      if (!silent)
        showEditorError("Add an event description before continuing.");
      return false;
    }
    if (draft.startTime && draft.endTime && draft.endTime <= draft.startTime) {
      if (!silent) showEditorError("End time must be later than start time.");
      return false;
    }
  }
  if (step === 1) {
    draft.page.heading = document.querySelector("#page-heading")?.value || "";
    draft.page.description =
      document.querySelector("#page-description")?.value || "";
    draft.page.highlights =
      document.querySelector("#page-highlights")?.value || "";
    draft.page.color =
      document.querySelector("#page-color")?.value || "#3759d7";
    draft.page.font = document.querySelector("#page-font")?.value || "Manrope";
    draft.page.template =
      document.querySelector("#page-template")?.value || "classic";
    draft.banner = document.querySelector("#banner")?.value || "";
    draft.page.sections = [...document.querySelectorAll("[data-section]")].map(
      (row) => ({
        title: row.querySelector("[data-section-title]").value,
        enabled: row.querySelector("input[type=checkbox]").checked,
        content: row.querySelector("[data-section-content]").value,
      }),
    );
  }
  if (step === 2) {
    draft.form = draft.form.map((f, i) => ({
      ...f,
      label:
        document.querySelector(`[data-field-label="${i}"]`)?.value || f.label,
      type: document.querySelector(`[data-field-type="${i}"]`)?.value || f.type,
      required:
        document.querySelector(`[data-field-required="${i}"]`)?.checked ||
        false,
      options: (
        document.querySelector(`[data-field-options="${i}"]`)?.value || ""
      )
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
      minLength:
        document.querySelector(`[data-field-minlength="${i}"]`)?.value || null,
      maxLength:
        document.querySelector(`[data-field-maxlength="${i}"]`)?.value || null,
      min: document.querySelector(`[data-field-min="${i}"]`)?.value || null,
      max: document.querySelector(`[data-field-max="${i}"]`)?.value || null,
    }));
  }
  if (step === 3) {
    draft.capacity = Number(document.querySelector("#capacity")?.value || 0);
    draft.registrationStart =
      document.querySelector("#registrationStart")?.value || "";
    draft.registrationEnd =
      document.querySelector("#registrationEnd")?.value || "";
    draft.tickets = draft.tickets.map((t, i) => ({
      name:
        document.querySelector(`[data-ticket-name="${i}"]`)?.value || t.name,
      capacity: Number(
        document.querySelector(`[data-ticket-capacity="${i}"]`)?.value || 0,
      ),
    }));
  }
  return true;
}
function sectionPlaceholder(title, d) {
  if (title === "Venue Details")
    return d.venue || "Location details coming soon.";
  if (title === "Contact Information")
    return d.contactEmail || "Contact the event organizer for details.";
  return "Details will be shared by the organizer.";
}
function contrastInk(hex) {
  const match = String(hex || "").match(/^#([0-9a-f]{6})$/i);
  if (!match) return "#162237";
  const value = match[1];
  const channels = [0, 2, 4]
    .map((i) => parseInt(value.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const luminance =
      0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2],
    darkContrast = (luminance + 0.05) / 0.065,
    lightContrast = 1.05 / (luminance + 0.05);
  return darkContrast >= lightContrast ? "#162237" : "#ffffff";
}
function slugify(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}
async function save(publish) {
  readStep({ silent: true });
  if (!draft.name.trim() || !draft.eventDate)
    return showEditorError("Add an event name and date before saving.");
  if (!draft.tickets.length)
    return showEditorError("Add at least one ticket category.");
  try {
    const result = editingId
      ? await put(`/api/events/${editingId}`, draft)
      : await post("/api/events", draft);
    editingId = result.id || editingId;
    if (publish)
      await api(`/api/events/${editingId}/publish`, { method: "POST" });
    dashboard();
  } catch (e) {
    showEditorError(e.message);
  }
}

async function eventManager(id) {
  try {
    const e = await api(`/api/events/${id}`),
      allRows = await api(`/api/events/${id}/registrations`);
    const now = new Date(),
      daily = Array.from({ length: 7 }, (_, index) => {
        const date = new Date(now);
        date.setDate(now.getDate() - (6 - index));
        const key = date.toISOString().slice(0, 10);
        return {
          key,
          label: date.toLocaleDateString(undefined, { weekday: "short" }),
          count: allRows.filter((row) => row.created_at.slice(0, 10) === key)
            .length,
        };
      }),
      maxDaily = Math.max(1, ...daily.map((day) => day.count));
    app.innerHTML = `${shell(`<button class="btn ghost small" id="back-dashboard">← Dashboard</button>`)}<main class="container"><div class="row mobile-stack"><div><div class="eyebrow">EVENT MANAGEMENT</div><h1 class="title">${esc(e.name)}</h1><p class="subtle">${fmtDate(e.eventDate)} · ${e.published && !e.cancelled ? `<a href="/event/${esc(e.slug)}" target="_blank" rel="noopener">Open public page ↗</a>` : `<span>Public URL: <code>/event/${esc(e.slug)}</code> (${e.cancelled ? "cancelled" : "publish to make live"})</span>`}</p>${e.cancelled ? '<span class="badge closed">Cancelled</span>' : ""}</div><div class="action-group"><button class="btn secondary" id="edit-event" ${e.cancelled ? "disabled" : ""}>Edit event</button><button class="btn ${e.published ? "danger" : "secondary"}" id="publish-toggle" ${e.cancelled ? "disabled" : ""}>${e.published ? "Unpublish" : "Publish"}</button><button class="btn ${e.registrationsOpen ? "danger" : "secondary"}" id="close-toggle" ${e.cancelled ? "disabled" : ""}>${e.registrationsOpen ? "Close registrations" : "Reopen registrations"}</button><button class="btn danger small" id="cancel-event" ${e.cancelled ? "disabled" : ""}>Cancel event</button></div></div><div id="manager-message" aria-live="polite"></div><div class="grid stats"><div class="card stat"><div class="stat-label">Total registrations</div><div class="stat-value">${allRows.length}</div></div><div class="card stat"><div class="stat-label">Event seats remaining</div><div class="stat-value">${e.remaining === null ? "∞" : e.remaining}</div></div><div class="card stat"><div class="stat-label">Publication</div><div class="stat-value stat-status">${e.cancelled ? "Cancelled" : e.published ? "Published" : "Draft"}</div></div></div><div class="grid split"><section class="card panel"><h2>Registrations over time</h2><div class="chart" role="img" aria-label="Daily registrations for the past seven days">${daily.map((day) => `<div class="chart-column"><span class="chart-count">${day.count}</span><div class="chart-bar" style="height:${Math.max(day.count ? 8 : 2, (day.count / maxDaily) * 100)}%"></div><span class="chart-label">${day.label}</span></div>`).join("")}</div></section><section class="card panel"><h2>Tickets</h2>${e.tickets.map((ticket) => `<div class="event-row"><span class="event-name">${esc(ticket.name)}</span><span>${allRows.filter((row) => row.ticket_name === ticket.name).length} registered · ${ticket.remaining === null ? "unlimited" : `${ticket.remaining} remaining`}</span></div>`).join("")}</section></div><section class="card panel" style="margin-top:18px"><div class="row"><div><h2>Participants</h2><p class="subtle">Search, filter, review saved answers, and export the filtered list.</p></div><a id="export-csv" class="btn secondary small" href="/api/events/${id}/export">Export filtered CSV</a></div><div class="filters"><input id="filter-q" placeholder="Search name, email, phone"><select id="filter-ticket"><option value="">All ticket categories</option>${e.tickets.map((ticket) => `<option value="${esc(ticket.name)}">${esc(ticket.name)}</option>`).join("")}</select><input id="filter-from" type="date" aria-label="Registered from"><input id="filter-to" type="date" aria-label="Registered to"><button class="btn small" id="apply-filter">Apply filters</button></div><div id="participants"></div></section><div style="text-align:right;margin-top:18px"><button class="btn danger small" id="delete-event">Delete event and participant data</button></div></main>`;
    const showManagerError = (err) => {
      const box = document.querySelector("#manager-message");
      if (box) box.innerHTML = notice(err.message);
    };
    document.querySelector("#back-dashboard").onclick = dashboard;
    document.querySelector("#edit-event").onclick = () => editor(id);
    document.querySelector("#publish-toggle").onclick = async () => {
      try {
        await api(
          `/api/events/${id}/${e.published ? "unpublish" : "publish"}`,
          {
            method: "POST",
          },
        );
        eventManager(id);
      } catch (err) {
        showManagerError(err);
      }
    };
    document.querySelector("#close-toggle").onclick = async () => {
      try {
        await api(
          `/api/events/${id}/${e.registrationsOpen ? "close" : "open"}`,
          {
            method: "POST",
          },
        );
        eventManager(id);
      } catch (err) {
        showManagerError(err);
      }
    };
    document.querySelector("#cancel-event").onclick = async () => {
      if (
        confirm(
          "Cancel this event and close registrations? Existing participant records will be retained.",
        )
      ) {
        try {
          await post(`/api/events/${id}/cancel`, {});
          eventManager(id);
        } catch (err) {
          showManagerError(err);
        }
      }
    };
    document.querySelector("#delete-event").onclick = async () => {
      if (
        confirm(
          "Permanently delete this event and all participant records? This cannot be undone.",
        )
      ) {
        try {
          await api(`/api/events/${id}`, { method: "DELETE" });
          dashboard();
        } catch (err) {
          showManagerError(err);
        }
      }
    };
    const fieldLabels = new Map(
      (e.form || []).map((item) => [item.id, item.label]),
    );
    const loadRows = async () => {
      const params = new URLSearchParams({
        q: document.querySelector("#filter-q").value,
        ticket: document.querySelector("#filter-ticket").value,
        from: document.querySelector("#filter-from").value,
        to: document.querySelector("#filter-to").value,
      });
      const filtered = await api(`/api/events/${id}/registrations?${params}`);
      document.querySelector("#export-csv").href =
        `/api/events/${id}/export?${params}`;
      document.querySelector("#participants").innerHTML = filtered.length
        ? `<div class="table-wrap"><table class="table"><thead><tr><th>Participant</th><th>Email</th><th>Phone</th><th>Ticket</th><th>Registered</th><th>Answers / uploads</th></tr></thead><tbody>${filtered
            .map(
              (row) =>
                `<tr><td>${esc(row.participant_name)}</td><td>${esc(row.participant_email || "—")}</td><td>${esc(row.participant_phone || "—")}</td><td>${esc(row.ticket_name)}</td><td>${fmtDate(row.created_at?.slice(0, 10))}</td><td><details><summary>View answers</summary><dl class="answer-list">${Object.entries(
                  row.fields || {},
                )
                  .map(
                    ([key, value]) =>
                      `<dt>${esc(fieldLabels.get(key) || key)}</dt><dd>${typeof value === "string" && /^[\da-f-]{36}$/i.test(value) ? `<a href="/api/events/${id}/uploads/${encodeURIComponent(value)}">Download uploaded file</a>` : esc(Array.isArray(value) ? value.join(", ") : value)}</dd>`,
                  )
                  .join("")}</dl></details></td></tr>`,
            )
            .join("")}</tbody></table></div>`
        : `<div class="empty"><strong>No participants match</strong>Registrations will appear here as visitors sign up.</div>`;
    };
    document.querySelector("#apply-filter").onclick = loadRows;
    await loadRows();
  } catch (error) {
    app.innerHTML = `${shell()}<main class="container">${notice(error.message)}</main>`;
  }
}

async function publicPage(slug) {
  app.innerHTML = `<div class="boot"><span class="spinner"></span><p>Opening event…</p></div>`;
  try {
    const e = await api(`/api/public/${encodeURIComponent(slug)}`);
    document.title = `${e.name} — Gather`;
    if (!e.published || e.cancelled)
      throw Error("This event is not available.");
    const page = e.page || {},
      sections = page.sections || [],
      today = todayAtZone(e.timeZone || "UTC"),
      availableTickets = (e.tickets || []).filter(
        (ticket) => ticket.remaining === null || ticket.remaining > 0,
      ),
      closeReason = !e.registrationsOpen
        ? "Registration is closed by the organizer."
        : e.eventDate < today
          ? "This event has already taken place."
          : e.registrationStart && e.registrationStart > today
            ? `Registration opens on ${fmtDate(e.registrationStart)}.`
            : e.registrationEnd && e.registrationEnd < today
              ? `Registration closed on ${fmtDate(e.registrationEnd)}.`
              : e.remaining === 0 || !availableTickets.length
                ? "All seats for this event are filled."
                : "",
      close = Boolean(closeReason),
      accent = /^#[0-9a-f]{6}$/i.test(page.color || "")
        ? page.color
        : "#3759d7",
      font = ["Manrope", "DM Sans", "Georgia"].includes(page.font)
        ? page.font
        : "Manrope",
      heroImage = e.banner
        ? `linear-gradient(#111b35aa,#111b35aa),url('${esc(e.banner)}')`
        : page.template === "festival"
          ? "radial-gradient(circle at 15% 20%,#ffffff35,transparent 32%),linear-gradient(135deg,#24104b,#7134a7 58%,#cf4d79)"
          : page.template === "editorial"
            ? "linear-gradient(100deg,#263d7c,#7082c4)"
            : "none";
    app.innerHTML = `<div class="public-wrap template-${esc(page.template || "classic")}" style="--hero-ink:${e.banner ? "#fff" : contrastInk(accent)};--event-font:'${font}';--brand:${accent};--brand-action:${accent};--brand-action-text:${contrastInk(accent)};--brand-action-hover:${accent}"><header class="topbar">${brand}<span class="subtle">${esc(e.category)}</span></header><section class="public-hero" style="background-color:${accent};background-image:${heroImage}">${e.logo ? `<img class="event-logo" src="${esc(e.logo)}" alt="${esc(e.name)} logo">` : ""}<div class="eyebrow">${esc(e.category || "EVENT")}</div><h1>${esc(page.heading || e.name)}</h1><p>${esc(page.description || e.description)}</p><span class="badge">${fmtDate(e.eventDate, e.timeZone)}${e.startTime ? ` · ${esc(e.startTime)}` : ""} (${esc(e.timeZone || "UTC")}) · ${esc(e.mode === "online" ? "Online" : e.venue)}</span></section>${page.highlights ? `<div class="public-content highlights"><div class="card panel"><div class="eyebrow">EVENT HIGHLIGHTS</div><p style="white-space:pre-line;margin-bottom:0">${esc(page.highlights)}</p></div></div>` : ""}<div class="public-content"><div>${sections
      .filter((section) => section.enabled !== false)
      .map(
        (section) =>
          `<section class="public-section"><h2>${esc(section.title)}</h2><p class="subtle">${esc(section.content || sectionPlaceholder(section.title, e))}</p></section>`,
      )
      .join(
        "",
      )}<section class="public-section"><h2>Event details</h2><p class="subtle">Hosted by ${esc(e.organizer || "Event organizer")}. ${esc(e.mode === "online" ? "Online event" : `At ${e.venue || "venue to be announced"}`)}.${e.contactEmail ? ` Contact: ${esc(e.contactEmail)}.` : ""}</p>${e.videoUrl ? `<p><a href="${esc(e.videoUrl)}" target="_blank" rel="noopener noreferrer">Watch the event preview ↗</a></p>` : ""}${(e.images || []).length ? `<div class="event-gallery">${e.images.map((src, index) => `<img src="${esc(src)}" alt="Additional event image ${index + 1}" loading="lazy">`).join("")}</div>` : ""}</section></div><aside class="card register-card"><div class="eyebrow">FREE REGISTRATION</div><h2 class="register-title">Save your spot</h2>${e.remaining !== null ? `<p class="subtle">${e.remaining} seat${e.remaining === 1 ? "" : "s"} remaining</p>` : ""}${e.tickets.map((ticket) => `<div class="ticket-option"><span>${esc(ticket.name)}</span><strong>${ticket.remaining === null ? "Open" : ticket.remaining === 0 ? "Full" : `${ticket.remaining} left`}</strong></div>`).join("")}<div id="public-alert">${close ? notice(closeReason) : ""}</div><form id="register-form">${availableTickets.length > 1 ? `<div class="field"><label for="ticket">Ticket category *</label><select name="ticket" id="ticket" required>${availableTickets.map((ticket) => `<option value="${esc(ticket.name)}">${esc(ticket.name)}</option>`).join("")}</select></div>` : `<input type="hidden" name="ticket" value="${esc(availableTickets[0]?.name || "General")}">`}${e.form.map(renderPublicField).join("")}${close ? "" : `<button class="btn register-button" type="submit">Complete registration</button>`}</form></aside></div><footer class="footer">Organized with Gather · Free event registration</footer></div>`;
    if (close)
      document
        .querySelectorAll(
          "#register-form input,#register-form select,#register-form button",
        )
        .forEach((input) => (input.disabled = true));
    document.querySelector("#register-form").onsubmit = async (event) => {
      event.preventDefault();
      const form = event.currentTarget,
        button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      button.textContent = "Saving registration…";
      const values = {};
      try {
        for (const [index, fieldDefinition] of e.form.entries()) {
          const input = form.querySelector(`[name="f${index}"]`);
          if (fieldDefinition.type === "file") {
            const file = input?.files?.[0];
            if (file) {
              if (file.size > 2 * 1024 * 1024)
                throw Error(
                  `${fieldDefinition.label} must be 2 MB or smaller.`,
                );
              const uploaded = await post(
                `/api/public/${encodeURIComponent(slug)}/upload`,
                { name: file.name, data: await readFileData(file) },
              );
              values[fieldDefinition.id] = uploaded.fileId;
            } else values[fieldDefinition.id] = "";
          } else {
            const inputs = [...form.querySelectorAll(`[name="f${index}"]`)];
            if (fieldDefinition.type === "checkbox") {
              const checked = inputs
                .filter((element) => element.checked)
                .map((element) => element.value);
              if (fieldDefinition.required && !checked.length) {
                throw Error(
                  `Please select at least one option for ${fieldDefinition.label}.`,
                );
              }
              values[fieldDefinition.id] = checked;
            } else {
              values[fieldDefinition.id] = inputs[0]?.value || "";
            }
          }
        }
        const result = await post(
          `/api/public/${encodeURIComponent(slug)}/register`,
          { ticket: form.querySelector('[name="ticket"]').value, values },
        );
        confirmation(result, slug);
      } catch (error) {
        document.querySelector("#public-alert").innerHTML = notice(
          error.message,
        );
        button.disabled = false;
        button.textContent = "Complete registration";
      }
    };
  } catch (error) {
    app.innerHTML = `${shell()}<main class="container"><div class="card panel">${notice(error.message)}<a class="btn secondary" href="/">Go to Gather</a></div></main>`;
  }
}
function renderPublicField(fieldDefinition, index) {
  const id = `f${index}`,
    label = `${esc(fieldDefinition.label)}${fieldDefinition.required ? " *" : ""}`,
    required = fieldDefinition.required ? "required" : "";
  if (fieldDefinition.type === "textarea")
    return `<div class="field"><label for="${id}">${label}</label><textarea id="${id}" name="${id}" ${required}${fieldDefinition.minLength !== null && fieldDefinition.minLength !== undefined ? ` minlength="${fieldDefinition.minLength}"` : ""}${fieldDefinition.maxLength !== null && fieldDefinition.maxLength !== undefined ? ` maxlength="${fieldDefinition.maxLength}"` : ""}></textarea></div>`;
  if (fieldDefinition.type === "file")
    return `<div class="field"><label for="${id}">${label}</label><input type="file" id="${id}" name="${id}" accept="image/png,image/jpeg,image/webp,image/gif,application/pdf" ${required}><span class="hint">Accepted: images or PDF. Maximum size: 2 MB.</span></div>`;
  if (["select", "radio", "checkbox"].includes(fieldDefinition.type)) {
    const options = fieldDefinition.options?.length
      ? fieldDefinition.options
      : ["Option 1", "Option 2"];
    if (fieldDefinition.type === "select")
      return `<div class="field"><label for="${id}">${label}</label><select id="${id}" name="${id}" ${required}><option value="">Choose…</option>${options.map((option) => `<option value="${esc(option)}">${esc(option)}</option>`).join("")}</select></div>`;
    return `<fieldset class="field choice-field"><legend>${label}</legend>${options.map((option) => `<label><input type="${fieldDefinition.type}" name="${id}" value="${esc(option)}" ${fieldDefinition.required && fieldDefinition.type === "radio" ? "required" : ""}> ${esc(option)}</label>`).join("")}</fieldset>`;
  }
  const type =
    {
      text: "text",
      email: "email",
      phone: "tel",
      number: "number",
      date: "date",
    }[fieldDefinition.type] || "text";
  const bounds = [];
  if (fieldDefinition.type === "phone")
    bounds.push('pattern="[\\+\\(\\)0-9 .\\-]{7,25}"');
  if (fieldDefinition.type === "number") {
    if (fieldDefinition.min !== null && fieldDefinition.min !== undefined)
      bounds.push(`min="${fieldDefinition.min}"`);
    if (fieldDefinition.max !== null && fieldDefinition.max !== undefined)
      bounds.push(`max="${fieldDefinition.max}"`);
  } else {
    if (
      fieldDefinition.minLength !== null &&
      fieldDefinition.minLength !== undefined
    )
      bounds.push(`minlength="${fieldDefinition.minLength}"`);
    if (
      fieldDefinition.maxLength !== null &&
      fieldDefinition.maxLength !== undefined
    )
      bounds.push(`maxlength="${fieldDefinition.maxLength}"`);
  }
  return `<div class="field"><label for="${id}">${label}</label><input id="${id}" name="${id}" type="${type}" ${required} ${bounds.join(" ")}></div>`;
}
function confirmation(result, slug) {
  const emailNote =
    result.emailStatus === "sent"
      ? "A confirmation email was sent."
      : result.emailStatus === "failed"
        ? "Your registration is saved, but the confirmation email could not be sent."
        : result.emailStatus === "skipped"
          ? "Your registration is saved. No email address was provided."
          : "Your registration is saved. Email delivery is not configured.";
  app.innerHTML = `<div class="public-wrap">${shell()}<main class="container"><section class="card confirmed"><div class="confirm-icon">✓</div><div class="eyebrow">YOU’RE REGISTERED</div><h1 class="title">See you there, ${esc(result.participantName)}!</h1><p class="subtle">Your registration for <strong>${esc(result.eventName)}</strong> is confirmed.</p><div class="card panel registration-id"><div class="stat-label">REGISTRATION ID</div><div class="stat-value">${esc(result.registrationId)}</div></div><p class="subtle">${esc(emailNote)}</p><a class="btn" href="/ticket/${encodeURIComponent(result.registrationId)}" target="_blank" rel="noopener">View QR ticket</a><a class="btn secondary" href="/ticket/${encodeURIComponent(result.registrationId)}?download=1">Download QR ticket</a>${slug ? `<a class="btn ghost" href="/event/${encodeURIComponent(slug)}">Back to event</a>` : `<a class="btn ghost" href="/">Back to Gather</a>`}</section></main></div>`;
}
async function adminPage(message = "") {
  try {
    const data = await api("/api/admin/overview");
    app.innerHTML = `${shell(`<span class="subtle">${esc("Platform administrator")}</span><button id="admin-logout" class="btn ghost small">Sign out</button>`)}<main class="container"><div class="eyebrow">PLATFORM ADMIN</div><h1 class="title">Platform overview</h1><p class="subtle">Review organizations and published event activity.</p><div class="grid stats"><div class="card stat"><div class="stat-label">Organizations</div><div class="stat-value">${data.totals.organizations}</div></div><div class="card stat"><div class="stat-label">Events</div><div class="stat-value">${data.totals.events}</div></div><div class="card stat"><div class="stat-label">Registrations</div><div class="stat-value">${data.totals.registrations}</div></div></div><section class="card panel"><h2>Organizations</h2><div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Email</th><th>Events</th><th>Registrations</th><th>State</th><th>Action</th></tr></thead><tbody>${data.organizations.map((org) => `<tr><td>${esc(org.name)}</td><td>${esc(org.email)}</td><td>${org.event_count}</td><td>${org.registration_count}</td><td>${org.active ? "Active" : "Inactive"}</td><td><button class="btn ${org.active ? "danger" : "secondary"} small" data-admin-org="${org.id}">${org.active ? "Deactivate" : "Activate"}</button></td></tr>`).join("") || '<tr><td colspan="6">No organizations.</td></tr>'}</tbody></table></div></section><section class="card panel" style="margin-top:18px"><h2>Events</h2><div class="table-wrap"><table class="table"><thead><tr><th>Event</th><th>Organization</th><th>Date</th><th>Registrations</th><th>State</th><th>Action</th></tr></thead><tbody>${data.events.map((event) => `<tr><td>${esc(event.name)}</td><td>${esc(event.organization_name)}</td><td>${fmtDate(event.event_date)}</td><td>${event.registration_count}</td><td>${event.cancelled ? "Cancelled" : event.published ? "Published" : "Draft"}</td><td>${event.published ? `<button class="btn danger small" data-admin-event="${event.id}">Take down</button>` : "—"}</td></tr>`).join("") || '<tr><td colspan="6">No events.</td></tr>'}</tbody></table></div></section></main>`;
    document.querySelector("#admin-logout").onclick = async () => {
      await post("/api/auth/logout", {});
      adminLogin();
    };
    document.querySelectorAll("[data-admin-org]").forEach(
      (button) =>
        (button.onclick = async () => {
          await post(
            `/api/admin/organizations/${button.dataset.adminOrg}/toggle`,
            {},
          );
          adminPage();
        }),
    );
    document.querySelectorAll("[data-admin-event]").forEach(
      (button) =>
        (button.onclick = async () => {
          if (confirm("Take this event down and close registrations?")) {
            await post(
              `/api/admin/events/${button.dataset.adminEvent}/takedown`,
              {},
            );
            adminPage();
          }
        }),
    );
  } catch {
    adminLogin(message);
  }
}
function adminLogin(message = "") {
  app.innerHTML = `${shell(`<a class="btn ghost small" href="/">Organizer sign-in</a>`)}<main class="auth-shell"><section class="card auth-card"><div class="eyebrow">PLATFORM ADMIN</div><h1>Administrator sign-in</h1><p class="subtle">Use the credentials configured by the platform owner.</p><div id="admin-alert">${message ? notice(message) : ""}</div><form id="admin-form">${field("Admin email", "admin-email", "email", "admin@example.com", true)}<div class="field"><label for="admin-password">Password</label><input id="admin-password" name="password" type="password" autocomplete="current-password" required></div><button class="btn" style="width:100%">Sign in to admin</button></form></section></main>`;
  document.querySelector("#admin-form").onsubmit = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await post("/api/auth/admin-login", {
        email: form.get("admin-email"),
        password: form.get("password"),
      });
      adminPage();
    } catch (error) {
      document.querySelector("#admin-alert").innerHTML = notice(error.message);
    }
  };
}

start();

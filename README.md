# Gather — Event Management and Registration Platform

Gather lets organizations create and publish event pages, collect registrations, and manage participants. This repository implements the Event Platform Hiring Assignment and adds moderation, QR tickets, uploads, multiple page templates, analytics, and optional email delivery.

## Feature status

| Requirement                         | Status      | Implementation                                                                                                                                                 |
| ----------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Organization registration and login | Complete    | Passwords hashed with PBKDF2; optional logo URL or file upload at signup; server-side expiring sessions; organization ownership checked on protected routes.   |
| Organization dashboard              | Complete    | Event totals, active events, registrations, upcoming and past events, recent signups.                                                                          |
| Create and edit events              | Complete    | Event details, dates/times, venue or online mode, contact details, capacity, registration window, categories.                                                  |
| Landing page builder and preview    | Complete    | Editable content and sections, preview, section reorder by drag or buttons, accent and font choices, three templates.                                          |
| Dynamic registration form           | Complete    | Common/custom fields, required rules, choices and bounds validated in browser and server.                                                                      |
| Tickets and capacity                | Complete    | Multiple ticket categories and total capacity; transaction-serialized registration prevents concurrent overbooking.                                            |
| Publish and public registration     | Complete    | Public event page; published/open/date/cancellation/capacity checks; success confirmation.                                                                     |
| Participant management              | Complete    | Search and filters, answers, per-ticket counts, registration chart, filtered CSV export.                                                                       |
| Platform admin                      | Implemented | Admin login, organization activation controls, and event takedown; requires `ADMIN_EMAIL` and `ADMIN_PASSWORD`.                                                |
| QR tickets                          | Complete    | Downloadable ticket page with a QR code pointing to the registration ticket.                                                                                   |
| Media uploads                       | Complete    | Validated image uploads for event pages and private participant file uploads; owner-only private downloads.                                                    |
| Extra media                         | Complete    | Event banner, logo, image gallery, and promotional video URL.                                                                                                  |
| Email and account recovery          | Implemented | Resend confirmations, 24-hour single-use email verification, and one-hour single-use password reset; requires Resend configuration for delivery.               |
| Abuse protection                    | Complete    | Atomic database-backed per-IP limits protect sign-in, account recovery, uploads, and registration across server instances; returns HTTP 429 and `Retry-After`. |
| Event time zones                    | Complete    | Validated IANA zone controls event-local date windows and public event date display.                                                                           |
| Accessibility and appearance        | Implemented | Responsive layouts, light/dark system appearance, contrast-aware accent text, keyboard focus, semantic labels, reduced-motion support.                         |

No original assignment requirement is intentionally removed. Where a third-party service is optional, the app remains usable without it and reports its status.

## Tech stack and database choice

- **Backend (`Node.js` built-in `http`, `crypto`, `node:sqlite`, `pg`)**: Keeps the server dependency-light and easy to reason about during code walkthroughs while supporting both local execution (`server.js`) and Vercel serverless deployment (`api/index.js`).
- **Frontend (Vanilla HTML/CSS/JS)**: Zero build step, fast load times, and direct DOM control for the multi-step event wizard, live landing-page preview, drag-and-drop section ordering, and dynamic registration form validation.
- **Database (SQLite locally, PostgreSQL on Supabase in production)**: Event management has clear relational ownership (`organizations` -> `events` -> `registrations` and `uploads`), requiring foreign-key integrity and transaction-level locking (`BEGIN IMMEDIATE` in SQLite, `SELECT ... FOR UPDATE` in PostgreSQL) to prevent concurrent overbooking. Supabase enables RLS on every application table and revokes direct `anon`/`authenticated` table access; all event access goes through server-side authorization. JSON columns (`page_json`, `form_json`, `tickets_json`, `fields_json`) keep custom landing-page sections, dynamic registration fields, and submitted answers flexible without schema churn.
- **Storage & Email (Supabase Storage + Resend)**: Local disk works out of the box for development, while Supabase Storage buckets (`event-public` / `event-private`) and Resend provide durable serverless media storage and transactional emails in production.

## Project structure

- `server.js` — HTTP routes and request orchestration.
- `src/config.js` — runtime paths and configuration.
- `src/database.js` — SQLite/PostgreSQL adapters, schema, indexes, and migrations.
- `src/auth.js` — organization/admin sessions and authorization helpers.
- `src/security.js` — input normalization, passwords, slugs, and token hashing.
- `src/http.js` — response helpers and bounded JSON parsing.
- `src/uploads.js` — upload validation, storage, and safe media resolution.
- `src/email.js` — Resend confirmation, verification, and recovery email delivery.
- `src/time.js` — IANA time-zone validation and event-local date calculations.
- `src/rate-limit.js` — per-IP throttling for sensitive and public write routes.
- `public/` — browser application and styles.
- `api/index.js` and `vercel.json` — Vercel serverless entry point and route rewrite.
- `test/platform.test.js` — isolated end-to-end API flow test using temporary database and uploads.

## Requirements

- Node.js 24.x (the project uses `node:sqlite`; this major matches the locally verified runtime and is pinned for Vercel builds).
- npm, included with Node.js.

## Run locally

PowerShell:

```powershell
Copy-Item .env.example .env
npm install
npm start
```

Other shells can use `cp .env.example .env` instead of `Copy-Item`. Open [http://localhost:3000](http://localhost:3000), or use the port set in `.env`. To run on the alternate local port 3001 in PowerShell, set both link-related values before starting:

```powershell
$env:PORT = "3001"
$env:PUBLIC_BASE_URL = "http://localhost:3001"
npm start
```

`npm run dev` starts with automatic restart during development. The database and upload directories are created on first run. Create an organization account through the app; there are no seeded organization accounts or invented demo credentials.

## Configuration

| Variable                    | Default                 | Purpose                                                                                                   |
| --------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------- |
| `PORT`                      | `3000`                  | Local HTTP port.                                                                                          |
| `PUBLIC_BASE_URL`           | `http://localhost:3000` | Origin used when creating verification and password-reset links; set the real HTTPS origin in production. |
| `DB_PATH`                   | `./data/events.sqlite`  | Local SQLite database path. Relative paths resolve from the project directory.                            |
| `DATABASE_URL`              | unset                   | Optional PostgreSQL connection string; required on Vercel.                                                |
| `SUPABASE_URL`              | unset                   | Supabase project URL used for durable object storage.                                                     |
| `SUPABASE_SERVICE_ROLE_KEY` | unset                   | Server-only Supabase Storage key. Never expose it to browser code or commit it.                           |
| `SUPABASE_PUBLIC_BUCKET`    | `event-public`          | Bucket used for event images; created on startup when absent.                                             |
| `SUPABASE_PRIVATE_BUCKET`   | `event-private`         | Private bucket used for participant uploads; created on startup when absent.                              |
| `UPLOAD_DIR`                | `./uploads`             | Local media and participant-file storage when Supabase Storage is not configured.                         |
| `NODE_ENV`                  | `development`           | Set to `production` behind HTTPS to enable Secure session cookies.                                        |
| `ADMIN_EMAIL`               | unset                   | Optional platform administrator account email.                                                            |
| `ADMIN_PASSWORD`            | unset                   | Optional platform administrator password; use at least 14 characters and keep it secret in local `.env`.  |
| `RESEND_API_KEY`            | unset                   | Optional Resend API key for confirmation email.                                                           |
| `EMAIL_FROM`                | unset                   | Verified Resend sender address, required with the API key.                                                |
| `EMAIL_DELIVERY`            | unset                   | Set to `console` only during local development to print test links; never enable in production.           |

The example file contains no credentials. Admin bootstrap happens only when both admin settings are supplied. With Resend configured, new organization accounts require email verification before sign-in; links expire after 24 hours and are single-use. Password-reset links expire after one hour, are single-use, and revoke existing sessions. Recovery uses a generic response so callers cannot check whether an email is registered. Without email settings, signup remains available and new accounts are marked verified; recovery and verification resend report that email is unavailable. Registration confirmation status is reported truthfully.

## Deploy to Vercel with Supabase

The Vercel serverless runtime cannot safely use the local SQLite file or local upload directory as durable shared storage. This project uses PostgreSQL and Supabase Storage when deployed:

1. Create a Supabase project on its free plan. In Project Settings, copy the PostgreSQL connection string (prefer the transaction pooler URL and include SSL parameters) and project URL. Keep the service-role key private.
2. Import this existing GitHub repository into Vercel. `vercel.json` selects Vercel's `Other` preset so `public/` is served statically and `api/index.js` handles backend requests. The package pins Node.js 24.x, which is the verified runtime.
3. Configure `DATABASE_URL`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` in Vercel's environment settings. The app creates its tables and public/private storage buckets during startup. The database role must be allowed to create/alter tables, and Storage permissions must allow bucket creation.
4. Configure `PUBLIC_BASE_URL` to the final HTTPS Vercel domain and set `NODE_ENV=production`.
5. To enable account verification, password recovery, and registration confirmations, set `RESEND_API_KEY` and a verified `EMAIL_FROM` in Vercel. Set these values only in provider dashboards, not in chat or source control.
6. Redeploy after setting environment variables. Test signup using a real address, follow the verification email, then complete a public event registration and confirm the email.

Vercel serves the app shell from `public/index.html`; API, ticket, and upload rewrites forward the original request path to the serverless handler. The `framework: null` override is intentional: the Node backend auto-detection had selected the browser-only `public/app.js` file as the app entrypoint.

The PostgreSQL schema, including the shared rate-limit table, is initialized by the application on first invocation. `DATABASE_URL` must point to a database the application is authorized to migrate. Private participant files are served only after the organization ownership check. Provider setup is not considered verified until a deployed request has successfully initialized PostgreSQL and Supabase Storage and completed a public registration.

## Routes and user journeys

- `/` — organization sign-up/sign-in, then dashboard.
- `/event/<slug>` — published event page and registration form.
- `/ticket/<registration-id>` — QR ticket view; `?download=1` downloads it as an HTML ticket page.
- `/admin` — optional platform administration.
- `/api/auth/*` — organization and administrator authentication.
- `/api/dashboard`, `/api/events/*`, `/api/uploads` — organization-scoped event, participant, export, and upload operations.
- `/api/public/<slug>/*` — public event details, participant upload, and registration.
- `/api/admin/*` — administrator-only overview and moderation.

All owner data access is scoped by the authenticated organization. Public signup is the only unauthenticated registration write and checks event publication, registration state and dates, cancellation, ticket choice, field rules, and remaining capacity on the server. Participant uploads are private and downloaded only after event ownership is verified.

## Data model

```mermaid
erDiagram
  ORGANIZATIONS ||--o{ EVENTS : owns
  ORGANIZATIONS ||--o{ SESSIONS : authenticates
  ORGANIZATIONS ||--o{ AUTH_TOKENS : verifies
  ORGANIZATIONS ||--o{ UPLOADS : owns
  ADMINS ||--o{ ADMIN_SESSIONS : authenticates
  EVENTS ||--o{ REGISTRATIONS : receives
  EVENTS ||--o{ UPLOADS : stores
  ORGANIZATIONS { text id PK; text email UK; text email_verified_at; text password_hash; integer active }
  SESSIONS { text token_hash PK; text organization_id FK; text expires_at }
  AUTH_TOKENS { text token_hash PK; text organization_id FK; text purpose; text expires_at; text consumed_at }
  ADMINS { text id PK; text email UK; text password_hash; integer active }
  ADMIN_SESSIONS { text token_hash PK; text admin_id FK; text expires_at }
  EVENTS { text id PK; text organization_id FK; text slug UK; text event_date; text time_zone; integer capacity; integer cancelled; text images_json; text page_json; text form_json; text tickets_json }
  REGISTRATIONS { text id PK; text event_id FK; text ticket_name; text participant_email; text fields_json; text created_at }
  UPLOADS { text id PK; text event_id FK; text organization_id FK; text visibility; text storage_name UK; text mime_type }
```

SQLite and PostgreSQL foreign keys cascade event deletion to registration and upload metadata. Local uploads are stored under `UPLOAD_DIR`; deployed uploads use Supabase Storage. JSON columns hold configurable page sections, form definitions, ticket categories, gallery references, and submitted answers.

## Checks

- `npm run check` — JavaScript syntax and formatting checks.
- `npm test` — starts an isolated local server and verifies verification/reset email flows, single-use tokens, organization logo uploads, time zones, organization isolation, uploads, publication/window/expiry checks, form validation, concurrent capacity enforcement, QR tickets, per-field CSV exports/private files, and admin moderation.
- `npm run format` — formats project source and documentation.

## Test credentials

The application does not seed organization accounts or invent production credentials. The isolated integration suite creates these temporary accounts and never writes to the normal database:

| Purpose                | Email                | Password                             |
| ---------------------- | -------------------- | ------------------------------------ |
| Organization owner     | `owner@example.test` | `a sufficiently long password`       |
| Second organization    | `other@example.test` | `another sufficiently long password` |
| Platform administrator | `admin@example.test` | `test-admin-password-at-least-14`    |

These credentials exist only while `npm test` is running under temporary environment variables and database paths. They are test fixtures, not accounts for a live deployment.

## Completed, skipped, and known issues

### Completed

- Organization signup, login, logout, verification, password recovery, and PBKDF2 password hashing.
- Organization-scoped events, registrations, exports, private uploads, and public registration.
- Event wizard, landing-page templates and sections, media, dynamic forms, ticket categories, and publication.
- Participant search/filter/export, seven-day registration chart, QR tickets, and platform administration.
- Server-side capacity transaction, public eligibility checks, CSV formula-character neutralization, and private file ownership.

### Skipped

- The current production deployments for commit `94cbc17` return `FUNCTION_INVOCATION_FAILED` on the homepage and session route. The Vercel framework override is corrected in this source tree, but the fix remains unverified until the updated commit is deployed.
- A demo video was not recorded in this workspace.
- Real confirmation-email delivery is optional and remains unverified until Resend credentials are supplied.

### Known issues and limits

- Real email delivery remains disabled until `RESEND_API_KEY` and a verified `EMAIL_FROM` sender are configured. The current Vercel projects do not list these variables.
- Platform admin sign-in remains unavailable until `ADMIN_EMAIL` and `ADMIN_PASSWORD` are configured in the chosen Vercel project.
- Vercel currently has two production projects for the same repository. `gather-event-platform` lists no environment variables; `gather-event-platform-5mh6` has database and storage variable records, but their secret values and connectivity have not been verified. Both currently return a function error.
- Supabase connectivity, bucket creation, and PostgreSQL/RLS migrations still need verification after redeployment; secrets must stay in provider settings.
- Vercel SSO protection currently applies to the default `.vercel.app` aliases, which can block an external hiring reviewer unless an accessible custom domain or reviewer access is arranged.
- SQLite is for local development and tests. Vercel requires `DATABASE_URL` and Supabase Storage configuration; real PostgreSQL and provider operation remain unverified until configured.
- Admin password reset is not implemented; rotate the configured bootstrap secret out of band.
- Responsive layouts are implemented through CSS breakpoints, but no browser viewport or automated accessibility test is included.
- QR tickets identify a registration by ID; the public ticket route is not a cryptographically authenticated check-in system.

## Assumptions

- A capacity of `0` means unlimited for an event or ticket category.
- Event registration windows and public date display use the event's configured IANA time zone.
- SQLite JSON columns are used for configurable page sections, form definitions, ticket categories, gallery images, and submitted answers.
- No payment is required because all registrations are free.
- Resend is optional. Without it, the app reports email delivery honestly as not configured or uses console previews only in development tests.
- Local public/private upload files are stored under `UPLOAD_DIR`; Vercel uses Supabase Storage and requires the server-only service-role key.

## External configuration required

To deploy, create a Supabase project and set `DATABASE_URL`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` privately in Vercel. To verify real email delivery, set `RESEND_API_KEY` and a verified `EMAIL_FROM` sender, then set `PUBLIC_BASE_URL` to the HTTPS origin. To provide a real platform administrator, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the deployment environment. No credentials should be committed to source control.

## Operational notes and limits

- Rate-limit counters are stored in the configured database using a hash of the route group and client address, so multiple instances share the same limit without storing raw addresses. Expired rows are periodically removed. Behind a reverse proxy, trust only the platform-provided client IP header.
- Capacity `0` means unlimited. Ticket capacity `0` also means unlimited for that category.
- Image and participant uploads are capped at 2 MB and checked against allowed image/PDF types. Configure appropriate database and storage backups.
- SQLite is for local development and tests (`BEGIN IMMEDIATE`). In production on Vercel, the app uses PostgreSQL (`DATABASE_URL`) and Supabase Storage (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`).
- Admin account creation is configurable at startup. Admin-specific password reset is not implemented; platform owners rotate the configured admin secret out of band.
- Do not expose the local development server directly to the public internet. Use HTTPS and production secrets when deploying.

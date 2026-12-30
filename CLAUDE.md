# BOSS Fitness Gym ERP: backend (boss-erp-backend)

This repo is the Express 5 + MongoDB API (TypeScript, Node 24). The web app is a separate repo:
the sibling folder `../boss-erp-frontend`. Project documents (requirements, design, QA plan,
`decisions.md`, `open-questions.md`) live in the plain folder `../docs`, which is not in either repo.

Rules:

- This repo owns `src/contract/` (zod schemas, roles, shift codes, audit actions) and every
  business rule. The frontend only holds a generated copy; never edit the frontend's
  `src/contract` by hand. Change it here, then run `npm run sync-contract` in the frontend.
- `src/contract/` depends only on zod and imports nothing from outside the folder.
  Settings and notification constants live in `src/domain/`.
- Roster cover, 48-hour and weekly-off logic lives only in the rules engine (here, never in the web app).
- Never return phone numbers from member, buddy, feed or event endpoints. Phone is required for every user; only the user themself and owner/admin (for users they manage) ever receive it (see ../docs/decisions.md, "Phone numbers").
- Sign-in is email + password (argon2id). No public sign-up: staff create users and hand over the
  one-time temporary password. Seeded users share `SEED_PASSWORD` (see `.env.example`).
- Every task has acceptance criteria in `../docs`; write tests for them.
- Delegate design and planning to architect, coding to implementer, bugs to debugger
  (`.claude/agents/`).

## Commands

- `npm install` (Node 24, see .nvmrc)
- Local dev DB: Homebrew `mongodb-community@8.0` service, replica set rs0 on :27017
  (`brew services start|stop mongodb/brew/mongodb-community@8.0`). Do not also run `npm run dev:db`:
  it uses the same port. Tests use an in-memory MongoDB and never touch it.
- `npm run dev:db` in-process MongoDB 8.0 replica set on :27017 (data in .dev-db), for machines without the local install
- Community media: `MEDIA_STORE` (only `local`), `MEDIA_DIR` (default `.media`, git-ignored), `MEDIA_PUBLIC_URL` (default `/media/u`). Files are not in MongoDB backups; back up `MEDIA_DIR`. `npm run job:media-sweep` runs the 15-minute cleanup once; it skips media under an open report (`evidenceHold`) and media kept until `retainUntil` (180 days after moderation), and reports a `held` counter. Never point a test or e2e run at the dev `.media`.
- `npm run seed` resets the dev database and inserts the QA data (logins like owner@boss.local, password from `SEED_PASSWORD`)
- `npm run dev` API on :4000 (reads `.env`)
- `npm run lint`, `format:check`, `typecheck`, `test`, `build` are the CI gates
- Redis (Homebrew service or Docker) runs background jobs. With `REDIS_URL` set, `npm run dev` runs the
  workers inline (`RUN_WORKERS=inline`); otherwise `npm run worker` is a separate process.
  `npm run job:missed-sweep` runs the missed-attendance sweep once. `REDIS_URL=redis://127.0.0.1:6379 npm test`
  also runs the BullMQ integration test (skipped without Redis).
- Member check-in is separate from trainer attendance: members scan a rotating code
  (`BOSS2`, 30 s steps, accepted for at most 60 s, its own HMAC key derived from `SCAN_QR_SECRET`)
  shown on the front-desk kiosk, which fetches it from `GET /check-ins/display-qr` (owner and
  admin). No new environment variables. The trainer wall QR (`BOSS1`, `/attendance/*`) is unchanged.
- Streaks and ranks come from `check_ins`; `check_in_stats` is a cache rebuilt on every write.
  `npm run job:checkin-stats` rebuilds it for every member (after a seed edit or a rule change).
- Diet (members' food diary, `docs/diet-plan.md`): photo meal estimates call Google Gemini over plain `fetch`
  (`src/services/diet/ai/`). Env: `GEMINI_API_KEY` (supplied by the owner in `.env`, server-only, at least 20 chars;
  never logged, returned or sent in a URL: it goes in the `x-goog-api-key` header and is redacted in logs),
  `GEMINI_MODEL` (default `gemini-3.5-flash-lite`), `DIET_AI_STUB=true` (fixed fake estimates for e2e and scratch
  stacks only; rejected in production and rejected together with a key). Derived mode: key = `gemini`, stub = `stub`,
  neither = `off`. Kill switch: unset the key and restart. The app starts, `POST /diet/analyze` answers 503
  `diet_ai_unavailable`, and manual meal logging keeps working. Use a billing-enabled Google project and restrict the
  key to the Generative Language API.
- Tests and e2e never call Gemini: Vitest injects a fake `NutritionAi` (`src/test/diet-helpers.ts`) and
  `src/test/no-external-ai.ts` makes any fetch to the Google AI hosts fail. Never put a real key in a test or in
  `.env.example`. Scratch/e2e stack (the empty `GEMINI_API_KEY=` overrides `.env`, because `--env-file` never
  overrides variables already set):
  `GEMINI_API_KEY= DIET_AI_STUB=true PORT=4010 MONGODB_URI=mongodb://127.0.0.1:27027/boss_e2e?directConnection=true MEDIA_DIR=.media-e2e npm run dev`
  (use your own scratch mongod and `MEDIA_DIR`, never the dev ones).
- Diet retention: meal photos 30 days (the 15-minute media sweep, `expiredMeals`; the meal stays and shows no photo),
  meal entries 13 months (TTL on `createdAt`), unsaved AI drafts 24 hours (TTL on `draftExpiresAt`), per-day usage
  counters 90 days. A member's delete removes the photo files at once. Photo estimates are 18+ only and need the
  one-time `diet-ai-v1` consent; 10 estimates per member per IST day. After pulling this feature, re-seed dev, e2e and
  staging (`npm run seed`) to get the demo diary.
- Inquiries (front-desk leads, `docs/inquiry-plan.md`): owner and admin only (`/admin/inquiries/*`; only the owner may
  `DELETE`). An inquiry's phone, email, DOB and notes are returned only by those endpoints, never by member, buddy, feed,
  event, dashboard or notification endpoints, and never written to audit rows or logs (audit rows hold ids, field names
  and reasons only). Enrolling creates a member through the shared user-creation service
  (`src/services/users/create-user.ts`) in one transaction with closing the inquiry; the temporary password exists only
  in the enrol response. Lost inquiries are deleted by a TTL index 180 days after they are marked lost (no job), and
  enrolled inquiries lose their contact fields. There are no reminders: the nav shows `GET /admin/inquiries/due-count`.
  After pulling this feature, re-seed dev, e2e and staging (`npm run seed`) to get the six demo inquiries.
- Finance (modes, plans, batches, offers, memberships, payments, trainer load; `docs/finance-analytics-plan.md`,
  phase A): all money is integer paise (`MONEY_MAX_PAISE` 1e9, never floats), dates are IST `YYYY-MM-DD`. Catalog
  writes, membership voids, payment voids and the business settings (trainer client limit) are owner only; admin sells
  memberships, records payments and reads the catalog. Memberships keep a snapshot of plan, offer and batch, so editing
  the catalog never changes a sold membership; `paidPaise` is a cache recomputed from live payments inside the
  transaction, and a membership's state (upcoming, active, expired, void) and renewal (due, overdue, lapsed) are derived,
  never stored. A `migrated` membership (owner only) records one that began before the app, with `priorPaidPaise`.
  Receipt numbers are `BOSS/<FY>/<6 digits>` from the `counters` collection, taken inside the payment transaction (the FY
  is that of the day it is recorded). Writes are idempotent on `(user, clientId)` (a replay answers 200). Trainer
  clients (`GET /trainer/clients`, trainer only) are members whose live active membership names the trainer; no
  endpoint outside the member detail (`GET /admin/members/:id`, owner and admin) returns a phone number, and no finance
  data is returned by buddy, feed, event, dashboard or notification endpoints. Audit rows hold ids and amounts only,
  never names, notes or references. Never run `npm run seed` against a shared DB without meaning to: after pulling this,
  re-seed dev, e2e and staging to get the catalog, seven memberships and thirteen payments.
- Renewals and reminders (phase B, task 2): Due (ends within 7 days), Overdue (ended up to 30 days ago) and Lapsed
  are derived from each member's latest live, unrenewed membership (`GET /admin/renewals?view=`, `/count` = due +
  overdue, owner and admin; the list is the only place a phone number is returned besides member detail). A
  `business` queue runs `renewal-sweep` hourly from 09:00 to 20:00 IST (`0 9-20 * * *`, tz Asia/Kolkata); the sweep
  itself also does nothing outside 09:00 to 20:59 IST. Stages are `d7`, `d3`, `d0` (end date) and `overdue` (the day
  after); each is claimed once in `renewal_reminders` (unique membership + stage) before the in-app `renewal_reminder`
  notification and push are made, a late sweep sends only the latest due stage (earlier ones are recorded as
  skipped), and renewed, voided and suspended members get nothing. A crash after a claim loses that one reminder (the
  row stays `claimed`, never shown as sent). The in-app reminder also goes out on WhatsApp when it is configured (see the
  WhatsApp bullet); the row's `message` is then `queued`, `sent` or `failed`, otherwise `not_configured`. There is no
  SMS provider. Staff reach members by
  hand: the web app builds a `wa.me`/`sms:` link from the row's phone and logs the tap with
  `POST /admin/renewals/:membershipId/contacts` (channel `whatsapp`, `sms` or `call`; audited as `renewal.contact`
  with ids and channel only, never the phone or text). `npm run job:renewal-sweep` runs one sweep (`-- --any-hour`
  to ignore the hours, for QA); like every job script it uses `.env`, so never point it at a shared DB by accident.
  Without `REDIS_URL` no pushes are queued, but the lists still work. After pulling this, re-seed dev, e2e and
  staging (`npm run seed`) to get Meera's three sent reminders; Aarav has none, so his first sweep sends `d7`.
- WhatsApp (`docs/whatsapp-plan.md`): Meta Cloud API over plain `fetch`, off unless the `WHATSAPP_*` variables are
  set. Sends shift changes, request decisions and membership-end reminders only, from the templates in
  `src/domain/notifications/whatsapp.ts`; after changing one, get it approved again (`npm run whatsapp:templates`,
  `-- --check` only reads). One `whatsapp` job per message, at most once: an unclear result is `failed`, never resent.
  State is on `Notification.whatsapp` and never returned by an API. `WHATSAPP_SEND_TO` limits who can be messaged.
  Delivery webhook: `/api/hooks/whatsapp`. Tests never reach Meta. Deploy the worker before setting the credentials.
- Expenses and the monthly finance report (phase C, task 16): owner only (`/admin/expenses`, `GET /admin/analytics/finance?from=YYYY-MM&to=YYYY-MM`,
  at most 24 months, not past the current IST month); admin, trainer and member get 403. Expenses are voided, never deleted; `channel` and
  `campaign` are for marketing only (a marketing row with no channel is stored as `other`). Income = live payments by `receivedOn`
  month (migrated `priorPaidPaise` is never income); expenses by `date`; billed = live `sale` memberships by `soldOn`. Dues outstanding
  is the amount still owed at the END of each month (today for the current one), from today's data, so a later void or a backdated
  payment changes past months; the full rule is on `duesAsOf` in `src/domain/analytics/finance-report.ts`. Audit rows for expenses hold the
  category and amount only, never the note, campaign or reason. After pulling this, re-seed dev, e2e and staging to get the 19 expenses.
- Sales, offers and Meta leads (phase D, tasks 7 and 15): there is no Meta API access, so leads arrive by staff uploading the
  Meta Lead Ads CSV export (`POST /admin/inquiries/import`, owner and admin; `?dryRun=1` first, then the real upload). At most 500
  rows and 1 MiB, 10 real imports per hour per user. The file is untrusted (never stored, never logged, nothing executed; a leading
  `= + - @` is neutralised in anything echoed); a lead is skipped when its Meta lead id or an open inquiry's mobile already exists,
  so uploading the same file twice creates nothing the second time. Spend comes from owner-entered marketing expenses with channel
  `meta_ads`, matched to leads by campaign name (case and spacing ignored); nothing is synced. `lead_month_stats` holds anonymous
  lead counters that survive the 180-day purge of lost inquiries. Run `npm run job:lead-stats` once after deploying this (it fills
  the counters from the inquiries still stored and never lowers one; `-- --replace` rebuilds from scratch and forgets purged
  leads). Reports: `GET /admin/analytics/sales` and `/leads?from=YYYY-MM&to=YYYY-MM`, owner only (the 3 to 12 month conversion
  rule is on `conversionByMonth` in `src/domain/analytics/sales.ts`). After pulling this, re-seed dev, e2e and staging to get the
  four Meta leads.
- Lead suppression: an owner delete puts the inquiry's mobile and Meta lead id, and marking a Meta lead lost puts its lead
  id, on `lead_suppressions` (HMAC-SHA256 digests only, key derived from `SCAN_QR_SECRET` in `src/lib/lead-suppression.ts`;
  rotating that secret makes old digests stop matching). The import skips them as `duplicates.suppressed`; staff may still
  add the person by hand. No TTL yet.
- Known baseline: 5 tests in `src/inquiries.test.ts` fail when the real date is later than the fixed test clock
  (2026-12-16); they are unrelated to finance.

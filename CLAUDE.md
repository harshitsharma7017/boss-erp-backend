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
- Never return phone numbers from buddy or feed endpoints.
- Every task has acceptance criteria in `../docs`; write tests for them.
- Delegate design and planning to architect, coding to implementer, bugs to debugger
  (`.claude/agents/`).

## Commands

- `npm install` (Node 24, see .nvmrc)
- `npm run dev:db` in-process MongoDB 8.0 replica set on :27017 (data in .dev-db)
- `npm run seed` resets the dev database and inserts the QA data
- `npm run dev` API on :4000 (reads `.env`)
- `npm run lint`, `format:check`, `typecheck`, `test`, `build` are the CI gates

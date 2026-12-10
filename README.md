# boss-erp-backend

Backend for the BOSS Fitness Gym ERP: Express 5, MongoDB (replica set) and TypeScript. It serves a
role-based React PWA (owner, admin, trainer, member) that lives in the sibling repo
[`boss-erp-frontend`](../boss-erp-frontend). Requirements and design documents are in the plain
folder `../docs` (not under version control).

Status: Sprint 0. Auth (phone OTP), RBAC, CSRF, audit log, seed data and CORS/cookie config are in place.

## Prerequisites

- Node 24 (`nvm use` reads `.nvmrc`)
- Docker (MongoDB 8.0 and Redis 7 via Compose) or nothing extra: `npm run dev:db` runs MongoDB in-process

## Setup

```sh
npm install
cp .env.example .env
```

Database, pick one:

```sh
docker compose up -d      # mongo:8.0.17 as replica set rs0, plus redis:7
npm run dev:db            # no Docker: persistent single-node replica set on :27017, data in .dev-db
```

Or a locally installed MongoDB (the default on the team's macOS machines), via Homebrew:

```sh
brew tap mongodb/brew && brew trust mongodb/brew    # Homebrew needs current Xcode / CLT and an accepted Xcode license
brew install mongodb/brew/mongodb-community@8.0
printf 'replication:\n  replSetName: rs0\n' >> /opt/homebrew/etc/mongod.conf
brew services start mongodb/brew/mongodb-community@8.0   # starts now and at login
mongosh --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})'   # once
```

The `.env.example` URI (`mongodb://127.0.0.1:27017/boss?directConnection=true`) works for all three.
Tests always use an in-memory MongoDB, so they never touch the local database.

MongoDB must run as a replica set because request approval uses transactions.

```sh
npm run seed              # drops the database and inserts the QA test data
npm run dev               # API on http://localhost:4000
```

## Scripts

| Script              | What it does                                          |
| ------------------- | ----------------------------------------------------- |
| `npm run dev`       | API with `tsx watch` (loads `.env`)                   |
| `npm run dev:db`    | In-process MongoDB replica set for local dev          |
| `npm run seed`      | Reset the dev database and insert test data           |
| `npm run build`     | Bundle with tsup into `dist/`; `npm start` runs it    |
| `npm run lint`      | ESLint (flat config)                                  |
| `npm run format`    | Prettier write (`format:check` to verify)             |
| `npm run typecheck` | `tsc --noEmit`                                        |
| `npm test`          | Vitest (in-memory replica set, MongoDB 8.0.17 binary) |

## Environment variables

See `.env.example`. Validated with zod in `src/config/env.ts`.

| Variable         | Purpose                                                                     |
| ---------------- | --------------------------------------------------------------------------- |
| `NODE_ENV`       | `development`, `test` or `production`                                       |
| `PORT`           | API port, default 4000                                                      |
| `MONGODB_URI`    | Mongo connection string (replica set)                                       |
| `JWT_SECRET`     | At least 32 characters                                                      |
| `OTP_DEV_CODE`   | Fixed 6-digit OTP for dev and e2e. Refused in production                    |
| `MEDIA_BASE_URL` | Where seeded feed images are served from                                    |
| `WEB_ORIGINS`    | Comma-separated CORS allowlist of web origins (credentials allowed)         |
| `COOKIE_DOMAIN`  | Optional parent domain for the session and CSRF cookies, e.g. `.example.in` |
| `COOKIE_SECURE`  | `true` or `false`; default true in production, false otherwise              |

## Working with the frontend

- This repo owns `src/contract/` and all business rules. The frontend keeps a generated copy
  (`npm run sync-contract` there copies `../boss-erp-backend/src/contract`, or `$CONTRACT_SRC`).
  Its CI diffs the two folders.
- Web and API must share a registrable domain (for example `app.example.in` and `api.example.in`
  with `COOKIE_DOMAIN=.example.in`), or sit behind one reverse proxy that serves `/api`. Cross-site
  hosting is unsupported: cookies are `SameSite=Lax` and the CSRF cookie must be readable by JS.
- Run both locally: here `npm run dev:db`, `npm run seed`, `npm run dev` (port 4000); in the
  frontend `npm run dev` (port 5173, proxies `/api` and `/media` to 4000).

## Test accounts

`npm run seed` creates these users. Sign in with the phone and the dev OTP `123456` (`OTP_DEV_CODE`).

| Role    | Name  | Phone         |
| ------- | ----- | ------------- |
| owner   | Boss  | +919000000001 |
| admin   | Priya | +919000000002 |
| trainer | Rahul | +919000000011 |
| member  | Aarav | +919000000021 |

More trainers and members are in `src/seed/fixtures/users.ts`. All numbers are fake.

## Layout

```
src/contract   zod schemas, roles, shift codes, audit actions (source of truth, depends only on zod)
src/domain     settings and notification constants
src/routes     Express routers      src/middleware  auth, CSRF, errors
src/seed       QA fixtures          scripts/        dev-mongo, seed
```

## CI

`.github/workflows/ci.yml`: `checks` (lint, format, typecheck, test, build) and `compose`
(`docker compose up -d --wait` health check). The frontend repo checks out this repo in its CI, so
it needs two secrets there: `API_REPO` (`owner/boss-erp-backend`) and `API_REPO_TOKEN` (a
fine-grained PAT with Contents: Read-only on this repo only).

## Privacy rule

Buddy and feed endpoints never return phone numbers or last names. `User.phone` is `select: false`,
responses use `publicUserSchema` (id, first name, role), and tests deep-scan response bodies with
`assertNoPhone()`.

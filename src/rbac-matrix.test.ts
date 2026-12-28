import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { addDays, todayIst } from './domain/roster-rules';
import { assertNoPersonalData, assertNoPhone, hasPhoneLike } from './test/assert-no-phone';
import { csrfToken, createUser, loginAs, type TestRole } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { AuditLog } from './models/audit-log';
import { Expense } from './models/expense';
import { Inquiry } from './models/inquiry';
import { LeadMonthStat } from './models/lead-month-stat';
import { LeadSuppression } from './models/lead-suppression';
import { Membership } from './models/membership';
import { BuddyProfile } from './models/buddy-profile';
import { User } from './models/user';
import { runRenewalSweep } from './jobs/handlers/renewal-sweep';
import { disabledMessageChannel } from './services/messaging/channel';
import { Notifier } from './services/notifier';
import { RecordingJobQueue } from './test/recording-queue';
import { clearBuddy, memberAgent, seedProfile, syncBuddyIndexes } from './test/buddy-helpers';
import { TODAY, analyzeAs, dietApp, postMeal } from './test/diet-helpers';
import { createTrainer, seedRosterBasics, send } from './test/roster-helpers';
import {
  FIN_NOW,
  FIN_TODAY,
  clearFinance,
  insertMembership,
  insertPayment,
  seedCatalog,
  syncFinanceIndexes,
} from './test/finance-helpers';
import { seedCheckIns, syncCheckInIndexes } from './test/checkin-helpers';
import { clearTeam, syncTeamIndexes } from './test/team-helpers';
import {
  createComment,
  createPost,
  createStory,
  eligibleMember,
  feedApp,
  makeJpeg,
  reportContent,
  seedChannels,
  uploadImage,
} from './test/feed-helpers';

type Agent = ReturnType<typeof request.agent>;
const ROLES: TestRole[] = ['owner', 'admin', 'trainer', 'member'];
const ID = '64b000000000000000000000'; // a valid id that matches nothing
const ANY = ROLES;

interface Endpoint {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  allowed: TestRole[];
  body?: object;
  /** Staff-only inquiry routes: the only responses allowed to carry a phone (skipped by the phone sweep). */
  phoneOk?: boolean;
}

// S-01: every Sprint 2 endpoint against every role, anonymous and missing CSRF.
const ENDPOINTS: Endpoint[] = [
  { method: 'get', path: '/api/shift-types/catalog', allowed: ANY },
  { method: 'post', path: '/api/shift-types', allowed: ['owner'], body: {} },
  { method: 'delete', path: '/api/shift-types/X_ABCD1234', allowed: ['owner'] },
  { method: 'get', path: '/api/requests/partners', allowed: ['trainer'] },
  { method: 'post', path: '/api/requests', allowed: ['trainer'], body: {} },
  { method: 'get', path: '/api/requests/mine', allowed: ['trainer'] },
  { method: 'post', path: `/api/requests/${ID}/cancel`, allowed: ['trainer'] },
  { method: 'get', path: '/api/requests', allowed: ['owner'] },
  { method: 'get', path: `/api/requests/${ID}/preview`, allowed: ['owner'] },
  { method: 'post', path: `/api/requests/${ID}/approve`, allowed: ['owner'], body: {} },
  { method: 'post', path: `/api/requests/${ID}/decline`, allowed: ['owner'], body: {} },
  { method: 'post', path: '/api/attendance/scan', allowed: ['trainer'], body: {} },
  { method: 'get', path: '/api/attendance/me', allowed: ['trainer'] },
  { method: 'get', path: '/api/attendance', allowed: ['owner', 'admin'] },
  { method: 'get', path: '/api/attendance/qr', allowed: ['owner'] },
  { method: 'get', path: '/api/notifications', allowed: ANY },
  { method: 'get', path: '/api/notifications/unread-count', allowed: ANY },
  { method: 'post', path: '/api/notifications/read-all', allowed: ANY },
  { method: 'post', path: `/api/notifications/${ID}/read`, allowed: ANY },
  { method: 'get', path: '/api/push/vapid-public-key', allowed: ANY },
  { method: 'post', path: '/api/push/subscribe', allowed: ANY, body: {} },
  { method: 'delete', path: '/api/push/subscribe', allowed: ANY, body: {} },
  { method: 'put', path: '/api/push/devices', allowed: ANY, body: {} },
  { method: 'delete', path: '/api/push/devices', allowed: ANY, body: {} },
  { method: 'get', path: '/api/auth/media-token', allowed: ANY },
  // Sprint 3: Gym Buddy (members only) and staff member details.
  { method: 'get', path: '/api/buddy/me', allowed: ['member'] },
  { method: 'put', path: '/api/buddy/profile', allowed: ['member'], body: {} },
  { method: 'delete', path: '/api/buddy/profile', allowed: ['member'] },
  { method: 'get', path: '/api/buddy/top-match', allowed: ['member'] },
  { method: 'post', path: '/api/buddy/skip', allowed: ['member'], body: {} },
  { method: 'get', path: '/api/buddy/invites', allowed: ['member'] },
  { method: 'post', path: '/api/buddy/invites', allowed: ['member'], body: {} },
  { method: 'post', path: `/api/buddy/invites/${ID}/accept`, allowed: ['member'] },
  { method: 'post', path: `/api/buddy/invites/${ID}/decline`, allowed: ['member'] },
  { method: 'post', path: `/api/buddy/invites/${ID}/cancel`, allowed: ['member'] },
  { method: 'get', path: '/api/buddy/matches', allowed: ['member'] },
  { method: 'post', path: `/api/buddy/matches/${ID}/seen`, allowed: ['member'] },
  { method: 'get', path: `/api/buddy/matches/${ID}/booking-suggestion`, allowed: ['member'] },
  { method: 'post', path: `/api/buddy/matches/${ID}/book`, allowed: ['member'], body: {} },
  { method: 'get', path: '/api/buddy/bookings', allowed: ['member'] },
  { method: 'post', path: `/api/buddy/bookings/${ID}/cancel`, allowed: ['member'] },
  { method: 'get', path: '/api/blocks', allowed: ['member'] },
  { method: 'post', path: '/api/blocks', allowed: ['member'], body: {} },
  { method: 'delete', path: `/api/blocks/${ID}`, allowed: ['member'] },
  { method: 'post', path: '/api/reports', allowed: ['member'], body: {} },
  { method: 'get', path: '/api/admin/reports', allowed: ['owner', 'admin'] },
  { method: 'get', path: '/api/admin/reports/open-count', allowed: ['owner', 'admin'] },
  {
    method: 'post',
    path: `/api/admin/reports/${ID}/dismiss`,
    allowed: ['owner', 'admin'],
    body: {},
  },
  {
    method: 'post',
    path: `/api/admin/reports/${ID}/action`,
    allowed: ['owner', 'admin'],
    body: {},
  },
  { method: 'post', path: `/api/admin/buddy/${ID}/restrict`, allowed: ['owner', 'admin'] },
  { method: 'post', path: `/api/admin/buddy/${ID}/unrestrict`, allowed: ['owner', 'admin'] },
  {
    method: 'patch',
    path: `/api/users/${ID}/member-details`,
    allowed: ['owner', 'admin'],
    body: {},
  },
  {
    method: 'post',
    path: `/api/users/${ID}/women-only-verification`,
    allowed: ['owner', 'admin'],
  },
  {
    method: 'delete',
    path: `/api/users/${ID}/women-only-verification`,
    allowed: ['owner', 'admin'],
  },
  // Sprint 5: Community feed (members only; owner, admin and trainer get 403 in this sprint).
  { method: 'post', path: '/api/media/upload', allowed: ['member'] },
  { method: 'get', path: '/api/feed/me', allowed: ['member'] },
  { method: 'get', path: '/api/feed', allowed: ['member'] },
  { method: 'get', path: `/api/posts/${ID}`, allowed: ['member'] },
  { method: 'post', path: '/api/posts', allowed: ['member'], body: {} },
  { method: 'delete', path: `/api/posts/${ID}`, allowed: ['member'] },
  { method: 'post', path: `/api/posts/${ID}/like`, allowed: ['member'] },
  { method: 'delete', path: `/api/posts/${ID}/like`, allowed: ['member'] },
  { method: 'post', path: `/api/posts/${ID}/save`, allowed: ['member'] },
  { method: 'delete', path: `/api/posts/${ID}/save`, allowed: ['member'] },
  { method: 'get', path: '/api/saved', allowed: ['member'] },
  { method: 'get', path: '/api/stories', allowed: ['member'] },
  { method: 'post', path: '/api/stories', allowed: ['member'], body: {} },
  { method: 'delete', path: `/api/stories/${ID}`, allowed: ['member'] },
  // Sprint 6: comments, story seen, content reports (members only).
  { method: 'get', path: `/api/posts/${ID}/comments`, allowed: ['member'] },
  { method: 'get', path: `/api/posts/${ID}/comments/${ID}/replies`, allowed: ['member'] },
  { method: 'post', path: `/api/posts/${ID}/comments`, allowed: ['member'], body: {} },
  { method: 'delete', path: `/api/posts/${ID}/comments/${ID}`, allowed: ['member'] },
  { method: 'post', path: '/api/stories/seen', allowed: ['member'], body: {} },
  {
    method: 'post',
    path: '/api/reports',
    allowed: ['member'],
    body: { targetType: 'post', targetId: ID, reason: 'spam', context: 'feed' },
  },
  {
    method: 'post',
    path: '/api/reports',
    allowed: ['member'],
    body: { targetType: 'story', targetId: ID, reason: 'spam', context: 'feed' },
  },
  {
    method: 'post',
    path: '/api/reports',
    allowed: ['member'],
    body: { targetType: 'comment', targetId: ID, reason: 'spam', context: 'feed' },
  },
  // Sprint 6: staff community routes (owner and admin only; trainers get 403).
  { method: 'get', path: '/api/admin/reports?type=content', allowed: ['owner', 'admin'] },
  { method: 'get', path: '/api/admin/community/posts', allowed: ['owner', 'admin'] },
  { method: 'get', path: '/api/admin/community/stories', allowed: ['owner', 'admin'] },
  { method: 'get', path: `/api/admin/posts/${ID}`, allowed: ['owner', 'admin'] },
  { method: 'get', path: `/api/admin/posts/${ID}/comments`, allowed: ['owner', 'admin'] },
  { method: 'post', path: `/api/admin/posts/${ID}/hide`, allowed: ['owner', 'admin'], body: {} },
  { method: 'post', path: `/api/admin/posts/${ID}/unhide`, allowed: ['owner', 'admin'], body: {} },
  { method: 'delete', path: `/api/admin/posts/${ID}`, allowed: ['owner', 'admin'] },
  { method: 'post', path: `/api/admin/comments/${ID}/hide`, allowed: ['owner', 'admin'], body: {} },
  {
    method: 'post',
    path: `/api/admin/comments/${ID}/unhide`,
    allowed: ['owner', 'admin'],
    body: {},
  },
  { method: 'delete', path: `/api/admin/comments/${ID}`, allowed: ['owner', 'admin'] },
  { method: 'post', path: `/api/admin/stories/${ID}/hide`, allowed: ['owner', 'admin'], body: {} },
  { method: 'delete', path: `/api/admin/stories/${ID}`, allowed: ['owner', 'admin'] },
  { method: 'post', path: `/api/admin/feed/${ID}/restrict`, allowed: ['owner', 'admin'] },
  { method: 'post', path: `/api/admin/feed/${ID}/unrestrict`, allowed: ['owner', 'admin'] },
  { method: 'post', path: '/api/admin/media/upload', allowed: ['owner', 'admin'] },
  { method: 'post', path: '/api/admin/posts', allowed: ['owner', 'admin'], body: {} },
  { method: 'post', path: '/api/admin/stories/challenge', allowed: ['owner', 'admin'], body: {} },
  // Member dashboard: check-ins, events, rank preference (no trainer access anywhere).
  { method: 'post', path: '/api/check-ins', allowed: ['member'], body: {} },
  { method: 'get', path: '/api/check-ins/me', allowed: ['member'] },
  { method: 'get', path: '/api/check-ins/display-qr', allowed: ['owner', 'admin'] },
  { method: 'get', path: '/api/check-ins', allowed: ['owner', 'admin'] },
  { method: 'post', path: `/api/check-ins/${ID}/void`, allowed: ['owner', 'admin'], body: {} },
  { method: 'get', path: '/api/events', allowed: ['member'] },
  { method: 'get', path: `/api/events/${ID}`, allowed: ['member'] },
  { method: 'get', path: '/api/members/me/dashboard', allowed: ['member'] },
  { method: 'get', path: '/api/members/me/preferences', allowed: ['member'] },
  { method: 'patch', path: '/api/members/me/preferences', allowed: ['member'], body: {} },
  // Diet: members only, own data (no trainer, admin or owner access).
  { method: 'get', path: '/api/diet/day', allowed: ['member'] },
  { method: 'post', path: '/api/diet/meals', allowed: ['member'], body: {} },
  { method: 'put', path: `/api/diet/meals/${ID}`, allowed: ['member'], body: {} },
  { method: 'delete', path: `/api/diet/meals/${ID}`, allowed: ['member'] },
  { method: 'post', path: '/api/diet/analyze', allowed: ['member'], body: {} },
  { method: 'get', path: '/api/diet/goals', allowed: ['member'] },
  { method: 'put', path: '/api/diet/goals', allowed: ['member'], body: {} },
  { method: 'post', path: '/api/diet/consent', allowed: ['member'], body: {} },
  { method: 'delete', path: '/api/diet/consent', allowed: ['member'] },
  { method: 'get', path: '/api/admin/events', allowed: ['owner', 'admin'] },
  { method: 'get', path: `/api/admin/events/${ID}`, allowed: ['owner', 'admin'] },
  { method: 'post', path: '/api/admin/events', allowed: ['owner', 'admin'], body: {} },
  { method: 'patch', path: `/api/admin/events/${ID}`, allowed: ['owner', 'admin'], body: {} },
  { method: 'post', path: `/api/admin/events/${ID}/cancel`, allowed: ['owner', 'admin'], body: {} },
  // Inquiries: owner and admin only (DELETE is owner only). Phone and email stay in these responses.
  { method: 'get', path: '/api/admin/inquiries', allowed: ['owner', 'admin'], phoneOk: true },
  { method: 'get', path: '/api/admin/inquiries/due-count', allowed: ['owner', 'admin'] },
  { method: 'get', path: `/api/admin/inquiries/${ID}`, allowed: ['owner', 'admin'], phoneOk: true },
  { method: 'post', path: '/api/admin/inquiries', allowed: ['owner', 'admin'], body: {} },
  { method: 'patch', path: `/api/admin/inquiries/${ID}`, allowed: ['owner', 'admin'], body: {} },
  {
    method: 'post',
    path: `/api/admin/inquiries/${ID}/follow-ups`,
    allowed: ['owner', 'admin'],
    body: {},
  },
  {
    method: 'post',
    path: `/api/admin/inquiries/${ID}/lose`,
    allowed: ['owner', 'admin'],
    body: {},
  },
  {
    method: 'post',
    path: `/api/admin/inquiries/${ID}/enroll`,
    allowed: ['owner', 'admin'],
    body: {},
  },
  {
    method: 'post',
    path: `/api/admin/inquiries/${ID}/link`,
    allowed: ['owner', 'admin'],
    body: {},
  },
  { method: 'delete', path: `/api/admin/inquiries/${ID}`, allowed: ['owner'] },
  // Finance phase A: catalog and writes are owner only; selling and collecting are owner and admin.
  { method: 'get', path: '/api/admin/catalog', allowed: ['owner', 'admin'] },
  { method: 'post', path: '/api/admin/modes', allowed: ['owner'], body: {} },
  { method: 'patch', path: `/api/admin/modes/${ID}`, allowed: ['owner'], body: {} },
  { method: 'post', path: '/api/admin/plans', allowed: ['owner'], body: {} },
  { method: 'patch', path: `/api/admin/plans/${ID}`, allowed: ['owner'], body: {} },
  { method: 'post', path: '/api/admin/batches', allowed: ['owner'], body: {} },
  { method: 'patch', path: `/api/admin/batches/${ID}`, allowed: ['owner'], body: {} },
  { method: 'post', path: '/api/admin/offers', allowed: ['owner'], body: {} },
  { method: 'patch', path: `/api/admin/offers/${ID}`, allowed: ['owner'], body: {} },
  { method: 'get', path: '/api/admin/members', allowed: ['owner', 'admin'] },
  { method: 'post', path: '/api/admin/members', allowed: ['owner', 'admin'], body: {} },
  // Member detail carries the member's phone (staff who manage members only).
  { method: 'get', path: `/api/admin/members/${ID}`, allowed: ['owner', 'admin'], phoneOk: true },
  { method: 'post', path: '/api/admin/memberships', allowed: ['owner', 'admin'], body: {} },
  { method: 'patch', path: `/api/admin/memberships/${ID}`, allowed: ['owner', 'admin'], body: {} },
  { method: 'post', path: `/api/admin/memberships/${ID}/void`, allowed: ['owner'], body: {} },
  {
    method: 'post',
    path: `/api/admin/memberships/${ID}/payments`,
    allowed: ['owner', 'admin'],
    body: {},
  },
  { method: 'post', path: `/api/admin/payments/${ID}/void`, allowed: ['owner'], body: {} },
  { method: 'get', path: '/api/admin/payments', allowed: ['owner', 'admin'] },
  { method: 'get', path: `/api/admin/payments/${ID}/receipt`, allowed: ['owner', 'admin'] },
  { method: 'get', path: '/api/admin/trainers/load', allowed: ['owner', 'admin'] },
  { method: 'get', path: `/api/admin/trainers/${ID}/clients`, allowed: ['owner', 'admin'] },
  // Renewals: the list carries the member's phone (staff who manage members only).
  { method: 'get', path: '/api/admin/renewals', allowed: ['owner', 'admin'], phoneOk: true },
  { method: 'get', path: '/api/admin/renewals/count', allowed: ['owner', 'admin'] },
  {
    method: 'post',
    path: `/api/admin/renewals/${ID}/contacts`,
    allowed: ['owner', 'admin'],
    body: {},
  },
  { method: 'get', path: '/api/admin/business-settings', allowed: ['owner'] },
  { method: 'patch', path: '/api/admin/business-settings', allowed: ['owner'], body: {} },
  // Expenses and the finance report: the owner only (admin sees no profit or spending).
  { method: 'get', path: '/api/admin/expenses?month=2026-12', allowed: ['owner'] },
  { method: 'post', path: '/api/admin/expenses', allowed: ['owner'], body: {} },
  { method: 'post', path: `/api/admin/expenses/${ID}/void`, allowed: ['owner'], body: {} },
  {
    method: 'get',
    path: '/api/admin/analytics/finance?from=2026-01&to=2026-12',
    allowed: ['owner'],
  },
  // Sales, offers, conversion and Meta leads: the owner only. The import is a CSV upload for owner and admin
  // (the matrix sends no file, which is a 400 for the roles that may call it, never a 403).
  { method: 'get', path: '/api/admin/analytics/sales?from=2026-01&to=2026-12', allowed: ['owner'] },
  { method: 'get', path: '/api/admin/analytics/leads?from=2026-01&to=2026-12', allowed: ['owner'] },
  { method: 'post', path: '/api/admin/inquiries/import', allowed: ['owner', 'admin'], body: {} },
  { method: 'get', path: '/api/trainer/clients', allowed: ['trainer'] },
  { method: 'get', path: '/api/members/me/membership', allowed: ['member'] },
  { method: 'get', path: '/api/members/me/payments', allowed: ['member'] },
  { method: 'get', path: `/api/members/me/payments/${ID}/receipt`, allowed: ['member'] },
  // KPI tiles and targets: the owner only. Staff targets: the owner. Tasks: owner and admin. My work: admin and trainer.
  { method: 'get', path: '/api/admin/analytics/kpis', allowed: ['owner'] },
  { method: 'get', path: '/api/admin/kpi-targets', allowed: ['owner'] },
  { method: 'put', path: '/api/admin/kpi-targets', allowed: ['owner'], body: {} },
  { method: 'get', path: '/api/admin/staff-targets', allowed: ['owner'] },
  { method: 'put', path: '/api/admin/staff-targets', allowed: ['owner'], body: {} },
  { method: 'delete', path: `/api/admin/staff-targets/${ID}`, allowed: ['owner'] },
  { method: 'get', path: '/api/admin/tasks', allowed: ['owner', 'admin'] },
  { method: 'post', path: '/api/admin/tasks', allowed: ['owner', 'admin'], body: {} },
  { method: 'patch', path: `/api/admin/tasks/${ID}`, allowed: ['owner', 'admin'], body: {} },
  { method: 'delete', path: `/api/admin/tasks/${ID}`, allowed: ['owner', 'admin'] },
  { method: 'get', path: '/api/staff/me/work', allowed: ['admin', 'trainer'] },
  { method: 'get', path: '/api/staff/me/tasks/open-count', allowed: ['admin', 'trainer'] },
  {
    method: 'post',
    path: `/api/staff/me/tasks/${ID}/status`,
    allowed: ['admin', 'trainer'],
    body: {},
  },
  {
    method: 'patch',
    path: `/api/staff/me/targets/${ID}/progress`,
    allowed: ['admin', 'trainer'],
    body: {},
  },
  { method: 'get', path: '/api/admin/club-settings', allowed: ['owner'] },
  { method: 'patch', path: '/api/admin/club-settings', allowed: ['owner'], body: {} },
  { method: 'get', path: '/api/members/me/water', allowed: ['member'] },
  { method: 'put', path: '/api/members/me/water/days/2026-12-18', allowed: ['member'], body: {} },
  { method: 'put', path: '/api/members/me/water/goal', allowed: ['member'], body: {} },
  { method: 'get', path: '/api/members/me/plan', allowed: ['member'] },
  { method: 'put', path: '/api/members/me/plan', allowed: ['member'], body: {} },
  { method: 'delete', path: '/api/members/me/plan', allowed: ['member'] },
  { method: 'get', path: '/api/members/me/levels', allowed: ['member'] },
  { method: 'get', path: '/api/attendance/display-qr', allowed: ['owner', 'admin'] },
  { method: 'get', path: '/api/members/me/pass', allowed: ['member'] },
  { method: 'post', path: '/api/check-ins/pass-scan', allowed: ['owner', 'admin'], body: {} },
  { method: 'get', path: '/api/admin/absences', allowed: ['owner', 'admin'] },
  {
    method: 'put',
    path: `/api/admin/absences/${ID}/contacted`,
    allowed: ['owner', 'admin'],
    body: {},
  },
  { method: 'get', path: '/api/admin/ai-calls', allowed: ['owner', 'admin'] },
  { method: 'get', path: '/api/admin/ai-calls/status', allowed: ['owner', 'admin'] },
  { method: 'get', path: '/api/admin/ai-calls/settings', allowed: ['owner', 'admin'] },
  { method: 'patch', path: '/api/admin/ai-calls/settings', allowed: ['owner'], body: {} },
  { method: 'get', path: `/api/admin/ai-calls/${ID}/transcript`, allowed: ['owner', 'admin'] },
  // Member progress (task 6): the member's own; owner and admin enter measurements at the desk.
  { method: 'get', path: '/api/members/me/progress', allowed: ['member'] },
  { method: 'post', path: '/api/members/me/measurements', allowed: ['member'], body: {} },
  { method: 'delete', path: `/api/members/me/measurements/${ID}`, allowed: ['member'] },
  { method: 'get', path: '/api/members/me/badges', allowed: ['member'] },
  { method: 'post', path: '/api/members/me/progress/consent', allowed: ['member'], body: {} },
  { method: 'delete', path: '/api/members/me/progress/consent', allowed: ['member'] },
  { method: 'get', path: '/api/members/me/progress/insights?lang=en', allowed: ['member'] },
  { method: 'post', path: '/api/members/me/progress/insights', allowed: ['member'], body: {} },
  { method: 'get', path: `/api/admin/members/${ID}/measurements`, allowed: ['owner', 'admin'] },
  {
    method: 'post',
    path: `/api/admin/members/${ID}/measurements`,
    allowed: ['owner', 'admin'],
    body: {},
  },
];

let app: Express;
const agents = {} as Record<TestRole, Agent>;

beforeAll(async () => {
  await connectTestDb();
  for (const role of ROLES) await createUser(role);
  await seedRosterBasics();
  await syncBuddyIndexes();
  // The matrix member is an adult so buddy routes reach their own checks (409 not_opted_in).
  await User.updateOne({ role: 'member' }, { dateOfBirth: new Date('1995-05-05T00:00:00Z') });
  app = createApp({ env: testEnv() });
  for (const role of ROLES) agents[role] = await loginAs(app, role);
});
afterAll(closeTestDb);

const call = (agent: Agent, e: Endpoint) =>
  e.method === 'get' ? agent.get(e.path) : send(agent, e.method, e.path, e.body);

describe('S-01 RBAC matrix', () => {
  for (const e of ENDPOINTS) {
    describe(`${e.method.toUpperCase()} ${e.path.replace(ID, ':id')}`, () => {
      for (const role of ROLES) {
        const allowed = e.allowed.includes(role);
        it(`${role} is ${allowed ? 'allowed' : 'forbidden (403)'}`, async () => {
          const res = await call(agents[role], e);
          if (allowed) expect([401, 403]).not.toContain(res.status);
          else expect(res.status).toBe(403);
        });
      }

      it('anonymous gets 401', async () => {
        const anon = request.agent(app);
        const token = await csrfToken(anon);
        const req = anon[e.method](e.path).set('X-CSRF-Token', token);
        const res = e.body ? await req.send(e.body) : await req;
        expect(res.status).toBe(401);
      });

      if (e.method !== 'get') {
        it('a write without the CSRF token gets 403 csrf', async () => {
          const owner = agents[e.allowed[0]!];
          const res = await owner[e.method](e.path).send(e.body ?? {});
          expect([res.status, res.body.error.code]).toEqual([403, 'csrf']);
        });
      }
    });
  }
});

describe('no phone numbers in any Sprint 2 read response', () => {
  it('scans every GET endpoint for phone keys and phone-like values', async () => {
    const trainer = await createTrainer('Sana');
    const day = addDays(todayIst(), 2);
    await send(agents.owner, 'put', '/api/roster/entries', {
      trainerId: trainer.id,
      date: day,
      shiftCode: 'MORNING',
    });
    await send(agents.trainer, 'post', '/api/requests', {
      type: 'swap',
      date: day,
      swapWithId: trainer.id,
      reason: 'wedding',
    });
    for (const e of ENDPOINTS.filter((x) => x.method === 'get' && !x.phoneOk)) {
      for (const role of e.allowed) {
        const res = await agents[role].get(e.path);
        assertNoPhone(res.body, `${role} ${e.path}`);
      }
    }
    const [pending] = (await agents.owner.get('/api/requests')).body.requests;
    assertNoPhone((await agents.owner.get(`/api/requests/${pending.id}/preview`)).body);
  });
});

describe('B-08 no phone or personal data in any Sprint 3 buddy response', () => {
  it('sweeps every buddy GET and write response with populated data', async () => {
    await clearBuddy();
    await seedProfile('Aarav', { bio: 'Push pull legs' });
    await seedProfile('Kabir', { bio: 'Powerlifting basics' });
    await seedProfile('Rohan');
    const aarav = await memberAgent(app, 'Aarav');
    const kabir = await memberAgent(app, 'Kabir');
    const kabirId = (await User.findOne({ firstName: 'Kabir' }))!.id;
    const rohanId = (await User.findOne({ firstName: 'Rohan' }))!.id;
    const bodies: [string, unknown, string[]?][] = [];
    const rec = (label: string, res: { body: unknown }, allow?: string[]) =>
      bodies.push([label, res.body, allow]);

    rec('GET /buddy/me', await aarav.get('/api/buddy/me'), ['gender']);
    rec(
      'PUT /buddy/profile',
      await send(aarav, 'put', '/api/buddy/profile', {
        goal: 'muscle_gain',
        usualSlot: '18:30',
        workoutType: 'weights',
        level: 'intermediate',
        bio: 'Push pull legs',
        consent: true,
      }),
    );
    rec('GET /buddy/top-match', await aarav.get('/api/buddy/top-match'));
    const sent = await send(aarav, 'post', '/api/buddy/invites', { memberId: kabirId });
    rec('POST /buddy/invites', sent);
    await send(aarav, 'post', '/api/buddy/invites', { memberId: rohanId });
    rec('GET /buddy/invites (invitee)', await kabir.get('/api/buddy/invites'));
    rec('GET /buddy/invites (inviter)', await aarav.get('/api/buddy/invites'));
    rec('GET /api/notifications (invitee)', await kabir.get('/api/notifications'));
    const accepted = await send(kabir, 'post', `/api/buddy/invites/${sent.body.invite.id}/accept`);
    rec('POST /buddy/invites/:id/accept', accepted);
    rec('GET /buddy/matches', await aarav.get('/api/buddy/matches'));
    rec('GET /buddy/matches (partner)', await kabir.get('/api/buddy/matches'));
    rec('GET /api/notifications (inviter)', await aarav.get('/api/notifications'));
    // Sprint 4: bookings, blocks, reports and the admin queue.
    const matchId = (accepted.body as { match: { id: string } }).match.id;
    rec(
      'GET booking-suggestion',
      await aarav.get(`/api/buddy/matches/${matchId}/booking-suggestion`),
    );
    const booked = await send(aarav, 'post', `/api/buddy/matches/${matchId}/book`, {});
    rec('POST /buddy/matches/:id/book', booked);
    rec('GET /buddy/bookings', await kabir.get('/api/buddy/bookings'));
    rec('GET /buddy/matches (nextBooking)', await kabir.get('/api/buddy/matches'));
    rec('GET /api/notifications (booking)', await kabir.get('/api/notifications'));
    const cancelled = await send(
      kabir,
      'post',
      `/api/buddy/bookings/${(booked.body as { booking: { id: string } }).booking.id}/cancel`,
    );
    rec('POST /buddy/bookings/:id/cancel', cancelled);
    rec('GET /buddy/bookings?scope=past', await aarav.get('/api/buddy/bookings?scope=past'));
    const rohan = await memberAgent(app, 'Rohan');
    rec(
      'POST /reports',
      await send(rohan, 'post', '/api/reports', {
        targetType: 'member',
        targetId: kabirId,
        reason: 'spam',
        context: 'top_match',
      }),
    );
    rec('POST /blocks', await send(aarav, 'post', '/api/blocks', { userId: kabirId }));
    rec('GET /blocks', await aarav.get('/api/blocks'));
    // clearBuddy removed the staff users; sign in fresh ones.
    await createUser('admin');
    await createUser('owner');
    const admin = await loginAs(app, 'admin');
    const owner = await loginAs(app, 'owner');
    const adminReports = await admin.get('/api/admin/reports');
    rec('GET /admin/reports', adminReports);
    rec('GET /admin/reports/open-count', await owner.get('/api/admin/reports/open-count'));
    expect((adminReports.body as { reports: unknown[] }).reports.length).toBeGreaterThan(0);
    for (const [label, body, allow] of bodies) {
      assertNoPersonalData(body, { path: label, allowKeys: allow });
    }
    expect(bodies.some(([l]) => l === 'POST /buddy/invites/:id/accept')).toBe(true);
    expect((accepted.body as { match?: unknown }).match).toBeTruthy();
    await BuddyProfile.deleteMany({});
  });
});

describe('no phone or personal data in any Sprint 5 feed or media response', () => {
  it('sweeps every feed GET and write response with populated data', async () => {
    await clearBuddy();
    await seedChannels();
    const fa = await feedApp();
    try {
      const { agent: aarav } = await eligibleMember(fa.app, 'Aarav');
      const { agent: kabir } = await eligibleMember(fa.app, 'Kabir');
      await createUser('owner');
      const ownerAgent = await loginAs(fa.app, 'owner');
      const extraKeys = [
        'exif',
        'gps',
        'latitude',
        'longitude',
        'originalName',
        'filename',
        'key',
        'path',
      ];
      const bodies: [string, unknown][] = [];
      const rec = (label: string, res: { body: unknown }) => bodies.push([label, res.body]);

      const photo = await makeJpeg({ w: 1200, h: 1500, exifGps: true });
      const up = await uploadImage(aarav, photo, 'post', { filename: 'IMG_home_28.61N.jpg' });
      rec('POST /media/upload', up);
      const post = await createPost(kabir, { caption: 'Leg day #gym' });
      rec('POST /posts (kabir)', post);
      const mine = await createPost(aarav, { mediaId: up.body.media.id, caption: 'Mine #fitness' });
      rec('POST /posts', mine);
      const id = post.body.post.id as string;
      rec('POST /posts/:id/like', await send(aarav, 'post', `/api/posts/${id}/like`));
      rec('POST /posts/:id/save', await send(aarav, 'post', `/api/posts/${id}/save`));
      rec('GET /feed', await aarav.get('/api/feed'));
      rec('GET /feed/me', await aarav.get('/api/feed/me'));
      rec('GET /posts/:id', await aarav.get(`/api/posts/${id}`));
      rec('GET /saved', await aarav.get('/api/saved'));
      const story = await createStory(kabir, { caption: 'Hi' });
      rec('POST /stories', story);
      rec('GET /stories', await aarav.get('/api/stories'));
      rec('DELETE /posts/:id/like', await send(aarav, 'delete', `/api/posts/${id}/like`));
      rec('DELETE /posts/:id/save', await send(aarav, 'delete', `/api/posts/${id}/save`));
      rec('403 for owner', await ownerAgent.get('/api/feed'));
      expect(bodies.filter(([l]) => l.startsWith('GET')).length).toBe(5);
      expect((post.body as { post: unknown }).post).toBeTruthy();
      for (const [label, body] of bodies) assertNoPersonalData(body, { path: label, extraKeys });
      // The stored file itself carries no GPS or camera tags.
      expect(JSON.stringify(bodies)).not.toContain('IMG_home');
    } finally {
      await fa.cleanup();
    }
  });
});

describe('no phone or personal data in any Sprint 6 community response', () => {
  it('sweeps comments, seen, content reports, moderation and staff authoring with populated data', async () => {
    await clearBuddy();
    await seedChannels();
    const fa = await feedApp();
    try {
      const { agent: aarav } = await eligibleMember(fa.app, 'Aarav');
      const { agent: kabir, user: kabirUser } = await eligibleMember(fa.app, 'Kabir');
      await createUser('owner');
      await createUser('admin');
      const owner = await loginAs(fa.app, 'owner');
      const admin = await loginAs(fa.app, 'admin');
      const extraKeys = ['key', 'path', 'filename', 'exif', 'gps'];
      const NO_BLOCK = { alsoBlock: false }; // a reporter's block would hide the later fixtures
      const bodies: [string, unknown][] = [];
      const rec = (label: string, res: { body: unknown }) => bodies.push([label, res.body]);

      const photo = await makeJpeg({ w: 1200, h: 1500, exifGps: true });
      const up = await uploadImage(aarav, photo, 'post', { filename: 'IMG_home_28.61N.jpg' });
      const mine = await createPost(aarav, { mediaId: up.body.media.id, caption: 'Mine #fitness' });
      const other = await createPost(kabir, { caption: 'Leg day #gym' });
      const postId = mine.body.post.id as string;
      const otherId = other.body.post.id as string;

      const root = await createComment(kabir, postId, { body: 'Great work' });
      rec('POST /posts/:id/comments', root);
      const rootId = root.body.comment.id as string;
      const reply = await createComment(aarav, postId, { body: 'Thanks', parentId: rootId });
      rec('POST /posts/:id/comments (reply)', reply);
      rec('GET /posts/:id/comments', await aarav.get(`/api/posts/${postId}/comments`));
      rec(
        'GET /posts/:id/comments/:commentId/replies',
        await kabir.get(`/api/posts/${postId}/comments/${rootId}/replies`),
      );
      rec('GET /notifications (post author)', await aarav.get('/api/notifications'));
      rec('GET /notifications (comment author)', await kabir.get('/api/notifications'));

      const story = await createStory(kabir, { caption: 'Hi' });
      rec('POST /stories', story);
      const seen = await send(aarav, 'post', '/api/stories/seen', {
        storyIds: [story.body.story.id],
      });
      rec('POST /stories/seen', seen);
      const stories = await aarav.get('/api/stories');
      rec('GET /stories (seen)', stories);

      rec('POST /reports (post)', await reportContent(kabir, 'post', postId, NO_BLOCK));
      rec(
        'POST /reports (story)',
        await reportContent(aarav, 'story', story.body.story.id, NO_BLOCK),
      );
      rec('POST /reports (comment)', await reportContent(aarav, 'comment', rootId, NO_BLOCK));

      const reports = await admin.get('/api/admin/reports?type=content');
      rec('GET /admin/reports?type=content', reports);
      rec('GET /admin/reports', await admin.get('/api/admin/reports'));
      rec('GET /admin/community/posts', await admin.get('/api/admin/community/posts'));
      rec('GET /admin/posts/:id', await admin.get(`/api/admin/posts/${postId}`));
      rec('GET /admin/posts/:id/comments', await admin.get(`/api/admin/posts/${postId}/comments`));
      rec('GET /admin/community/stories', await owner.get('/api/admin/community/stories'));

      const staffUp = await uploadImage(admin, await makeJpeg({ exifGps: true }), 'post', {
        url: '/api/admin/media/upload',
        filename: 'IMG_gym_28.61N.jpg',
      });
      rec('POST /admin/media/upload', staffUp);
      rec(
        'POST /admin/posts',
        await send(admin, 'post', '/api/admin/posts', {
          clientId: randomUUID(),
          mediaId: staffUp.body.media.id,
          caption: 'Gym closed Sunday',
          channel: 'general',
        }),
      );
      const challengeUp = await uploadImage(owner, await makeJpeg(), 'story', {
        url: '/api/admin/media/upload',
      });
      rec(
        'POST /admin/stories/challenge',
        await send(owner, 'post', '/api/admin/stories/challenge', {
          clientId: randomUUID(),
          mediaId: challengeUp.body.media.id,
          caption: '30 day plank',
        }),
      );

      rec(
        'POST /admin/posts/:id/hide',
        await send(admin, 'post', `/api/admin/posts/${otherId}/hide`, {}),
      );
      rec(
        'DELETE /admin/comments/:id',
        await send(admin, 'delete', `/api/admin/comments/${rootId}`, {}),
      );
      await send(owner, 'post', `/api/admin/feed/${kabirUser.id}/restrict`);
      rec('GET /notifications (moderated author)', await kabir.get('/api/notifications'));
      rec(
        'GET /admin/community/posts (all statuses)',
        await owner.get('/api/admin/community/posts'),
      );

      // Every response was a real, populated one.
      for (const label of [
        'POST /posts/:id/comments',
        'POST /posts/:id/comments (reply)',
        'POST /reports (post)',
        'POST /admin/posts',
        'POST /admin/stories/challenge',
        'POST /admin/posts/:id/hide',
        'DELETE /admin/comments/:id',
      ]) {
        const status = bodies.find(([l]) => l === label)?.[1] as { error?: unknown } | undefined;
        expect(status, label).toBeTruthy();
        expect(status!.error, `${label} failed`).toBeUndefined();
      }
      const text = (l: string) => JSON.stringify(bodies.find(([x]) => x === l)![1]);
      expect(text('GET /notifications (post author)')).toContain('comment_on_post');
      expect(text('GET /notifications (moderated author)')).toContain('content_moderated');
      expect((reports.body as { reports: unknown[] }).reports.length).toBe(3);
      expect(seen.status).toBe(204);
      for (const [label, body] of bodies) assertNoPersonalData(body, { path: label, extraKeys });
      expect(JSON.stringify(bodies)).not.toContain('IMG_');
    } finally {
      await fa.cleanup();
    }
  });
});

describe('PR-01 no phone or personal data in any member dashboard response', () => {
  it('sweeps check-in, event, rank and dashboard responses with populated data', async () => {
    await clearBuddy();
    await syncCheckInIndexes();
    const fa = await feedApp();
    try {
      const { agent: aarav, user } = await eligibleMember(fa.app, 'Aarav');
      await eligibleMember(fa.app, 'Kabir');
      await createUser('owner');
      await createUser('admin');
      const owner = await loginAs(fa.app, 'owner');
      const admin = await loginAs(fa.app, 'admin');
      const extraKeys = ['exif', 'gps', 'originalName', 'filename', 'key', 'path', 'clientId'];
      const bodies: [string, unknown][] = [];
      const rec = (label: string, res: { status: number; body: unknown }) => {
        expect(res.status, label).toBeLessThan(300);
        bodies.push([label, res.body]);
      };

      await seedCheckIns(user.id, [addDays(todayIst(), -2), addDays(todayIst(), -1)]);
      const qr = await admin.get('/api/check-ins/display-qr');
      rec('GET /check-ins/display-qr', qr);
      rec('POST /check-ins', await send(aarav, 'post', '/api/check-ins', { qr: qr.body.payload }));
      rec('GET /check-ins/me', await aarav.get('/api/check-ins/me'));
      const list = await owner.get('/api/check-ins');
      rec('GET /check-ins', list);
      const checkInId = (list.body as { items: { id: string }[] }).items[0]!.id;
      rec(
        'POST /check-ins/:id/void',
        await send(owner, 'post', `/api/check-ins/${checkInId}/void`, { reason: 'Test' }),
      );

      const up = await uploadImage(
        admin,
        await makeJpeg({ w: 1600, h: 900, exifGps: true }),
        'event',
        {
          url: '/api/admin/media/upload',
          filename: 'IMG_home_28.61N.jpg',
        },
      );
      rec('POST /admin/media/upload (event)', up);
      const created = await send(admin, 'post', '/api/admin/events', {
        clientId: randomUUID(),
        title: 'HYROX Bootcamp',
        date: addDays(todayIst(), 1),
        startTime: '06:00',
        endTime: '07:00',
        location: 'Boss Gandhipark',
        mediaId: up.body.media.id,
      });
      rec('POST /admin/events', created);
      const eventId = (created.body as { event: { id: string } }).event.id;
      rec(
        'PATCH /admin/events/:id',
        await send(admin, 'patch', `/api/admin/events/${eventId}`, { description: 'Bring water' }),
      );
      rec('GET /admin/events', await owner.get('/api/admin/events'));
      rec('GET /admin/events/:id', await owner.get(`/api/admin/events/${eventId}`));
      rec('GET /events', await aarav.get('/api/events'));
      rec('GET /events/:id', await aarav.get(`/api/events/${eventId}`));
      rec('GET /members/me/dashboard', await aarav.get('/api/members/me/dashboard'));
      rec('GET /members/me/preferences', await aarav.get('/api/members/me/preferences'));
      rec(
        'PATCH /members/me/preferences',
        await send(aarav, 'patch', '/api/members/me/preferences', { rankingOptOut: true }),
      );
      rec(
        'POST /admin/events/:id/cancel',
        await send(owner, 'post', `/api/admin/events/${eventId}/cancel`, { reason: 'Rain' }),
      );

      const dash = bodies.find(([l]) => l === 'GET /members/me/dashboard')![1] as {
        events: unknown[];
        rank: { status: string };
      };
      expect([dash.events.length, dash.rank.status]).toEqual([1, 'ranked']);
      for (const [label, body] of bodies) assertNoPersonalData(body, { path: label, extraKeys });
      expect(JSON.stringify(bodies)).not.toContain('IMG_');
    } finally {
      await fa.cleanup();
    }
  });
});

describe('Diet-24 no phone or personal data in any diet response', () => {
  it('sweeps every diet response with populated data, photos included', async () => {
    const da = await dietApp();
    try {
      const { agent, user } = await eligibleMember(da.app, 'Dietmember');
      const extraKeys = [
        'exif',
        'gps',
        'originalName',
        'filename',
        'key',
        'path',
        'clientId',
        'aiModel',
        'memberId',
      ];
      const bodies: [string, unknown][] = [];
      const rec = (label: string, res: { status: number; body: unknown }) => {
        expect(res.status, label).toBeLessThan(300);
        bodies.push([label, res.body]);
      };
      rec(
        'POST /diet/consent',
        await send(agent, 'post', '/api/diet/consent', { version: 'diet-ai-v1' }),
      );
      const draft = await analyzeAs(agent, await makeJpeg({ w: 900, h: 700, exifGps: true }));
      rec('POST /diet/analyze', draft);
      rec(
        'PUT /diet/meals/:id',
        await send(agent, 'put', `/api/diet/meals/${draft.body.meal.id}`, {
          date: TODAY,
          slot: 'lunch',
          items: draft.body.meal.items,
        }),
      );
      rec('POST /diet/meals', await postMeal(agent));
      rec('GET /diet/day', await agent.get('/api/diet/day'));
      rec('GET /diet/goals', await agent.get('/api/diet/goals'));
      rec(
        'PUT /diet/goals',
        await send(agent, 'put', '/api/diet/goals', {
          kcal: 2400,
          proteinG: 150,
          carbsG: 250,
          fatG: 70,
        }),
      );
      rec('GET /members/me/dashboard', await agent.get('/api/members/me/dashboard'));
      rec('DELETE /diet/consent', await send(agent, 'delete', '/api/diet/consent'));
      const day = bodies.find(([l]) => l === 'GET /diet/day')![1] as {
        meals: { photo: unknown }[];
      };
      expect(day.meals.some((m) => m.photo)).toBe(true);
      for (const [label, body] of bodies) assertNoPersonalData(body, { path: label, extraKeys });
      const text = JSON.stringify(bodies);
      expect(text).not.toContain(user.email);
      expect(text).not.toContain('fake-model');
      expect(text).not.toContain('TestCam');
    } finally {
      await da.cleanup();
    }
  });
});

describe('INQ-16 inquiry data never leaks', () => {
  it('keeps inquiry names, phones, emails and notes inside /admin/inquiries and out of audit rows', async () => {
    await clearBuddy();
    await seedChannels();
    const fa = await feedApp();
    try {
      const { agent: memberAgentX } = await eligibleMember(fa.app, 'Aarav');
      const memberAgentY = (await eligibleMember(fa.app, 'Kabir')).agent;
      await createUser('owner');
      await createUser('admin');
      await createUser('trainer');
      const owner = await loginAs(fa.app, 'owner');
      const admin = await loginAs(fa.app, 'admin');
      const trainer = await loginAs(fa.app, 'trainer');
      const day = addDays(todayIst(), 3);
      const base = '/api/admin/inquiries';

      const markers = {
        names: [
          'Quillfeather Aster',
          'Quillfeather Bram',
          'Quillfeather Cato',
          'Quillfeather Dune',
        ],
        phones: ['+919000700001', '+919000700002', '+919000700003'],
        emails: ['aster.lead@leads.example', 'bram.lead@leads.example'],
        notes: ['mm-secret-note', 'mm-followup-note', 'mm-lost-note', 'mm-edit-note'],
      };
      const lead = (over: object) => ({
        clientId: randomUUID(),
        source: 'walk_in',
        followUpOn: day,
        ...over,
      });
      const a = await send(
        admin,
        'post',
        base,
        lead({
          name: markers.names[0],
          phone: markers.phones[0],
          email: markers.emails[0],
          dateOfBirth: '1991-02-03',
          notes: markers.notes[0],
        }),
      );
      const b = await send(
        owner,
        'post',
        base,
        lead({ name: markers.names[1], phone: markers.phones[1], email: markers.emails[1] }),
      );
      const c = await send(
        admin,
        'post',
        base,
        lead({ name: markers.names[2], phone: markers.phones[2] }),
      );
      const d = await send(
        admin,
        'post',
        base,
        lead({ name: markers.names[3], phone: '+919000700009' }),
      );
      for (const r of [a, b, c, d]) expect(r.status).toBe(201);
      const id = (r: { body: { inquiry: { id: string } } }) => r.body.inquiry.id;
      await send(admin, 'patch', `${base}/${id(a)}`, { notes: markers.notes[3] });
      await send(admin, 'post', `${base}/${id(a)}/follow-ups`, {
        note: markers.notes[1],
        nextFollowUpOn: addDays(day, 1),
      });
      await send(owner, 'post', `${base}/${id(b)}/lose`, {
        reason: 'price',
        note: markers.notes[2],
      });
      const enrolled = await send(admin, 'post', `${base}/${id(c)}/enroll`, {
        email: 'member.cato@gym.example',
        firstName: 'Cato',
        phone: '+919000700004',
        gender: 'male',
        dateOfBirth: '1990-01-01',
      });
      expect(enrolled.status).toBe(201);

      // Sanity: staff do see the data on the inquiry endpoints, so the sweep below is not vacuous.
      const list = JSON.stringify((await admin.get(`${base}?view=open`)).body);
      expect(list).toContain(markers.phones[0]);
      expect(list).toContain(markers.emails[0]);

      const agentsByRole: Record<TestRole, Agent> = {
        owner,
        admin,
        trainer,
        member: memberAgentX,
      };
      const leaks = [...markers.names, ...markers.phones, ...markers.emails, ...markers.notes].map(
        (m) => [m, m.replace('+91', '')] as const,
      );
      const scan = (label: string, text: string) => {
        for (const forms of leaks) {
          for (const m of forms) expect(text, `${label} leaks ${m}`).not.toContain(m);
        }
      };
      // Every GET outside /admin/inquiries, as every role that may call it.
      for (const e of ENDPOINTS.filter(
        (x) => x.method === 'get' && !x.path.includes('/inquiries'),
      )) {
        for (const role of e.allowed) {
          scan(`${role} GET ${e.path}`, (await agentsByRole[role].get(e.path)).text);
        }
      }
      // The second member, the staff Users screen and the dashboard.
      for (const path of [
        '/api/feed',
        '/api/notifications',
        '/api/buddy/top-match',
        '/api/events',
      ]) {
        scan(`member2 GET ${path}`, (await memberAgentY.get(path)).text);
      }
      scan('owner GET /api/users', (await owner.get('/api/users')).text);
      // due-count is a bare number; trainers and members cannot reach any inquiry route.
      for (const agent of [trainer, memberAgentX]) {
        expect((await agent.get(base)).status).toBe(403);
        expect((await agent.get(`${base}/${id(a)}`)).status).toBe(403);
      }

      // Audit rows hold ids, field names and reasons only.
      const rows = await AuditLog.find({ action: /^inquiry\./ }).lean();
      expect(rows.map((r) => r.action).sort()).toEqual([
        'inquiry.create',
        'inquiry.create',
        'inquiry.create',
        'inquiry.create',
        'inquiry.enroll',
        'inquiry.lose',
        'inquiry.update',
      ]);
      const text = JSON.stringify(rows);
      scan('audit rows', text);
      expect(text).not.toContain('1991-02-03');
      expect(text).not.toMatch(/@/);
      expect(hasPhoneLike(text)).toBe(false);
      expect(text).not.toContain(enrolled.body.temporaryPassword);
    } finally {
      await fa.cleanup();
    }
  });
});

describe('FIN-X no finance or personal data leaks (phase A)', () => {
  it('keeps plans, prices, payments and balances out of every other endpoint, and audit rows clean', async () => {
    await clearBuddy();
    await seedChannels();
    await syncFinanceIndexes();
    await clearFinance();
    const fa = await feedApp({ clock: () => FIN_NOW });
    try {
      const { agent: aarav, user: aaravUser } = await eligibleMember(fa.app, 'Aarav');
      const { agent: kabir } = await eligibleMember(fa.app, 'Kabir');
      await createUser('owner');
      await createUser('admin');
      await createUser('trainer');
      const owner = await loginAs(fa.app, 'owner');
      const admin = await loginAs(fa.app, 'admin');
      const cat = await seedCatalog();
      const trainer = await loginAs(fa.app, 'trainer', 'rahul@boss.test');
      const id = (x: { _id: unknown }) => String(x._id);

      const markers = {
        names: ['Quillplan Gold', 'Quillmode Zeta', 'Quilloffer Spring', 'Quillbatch Dawn'],
        amounts: ['1234500', '98765', '123450'],
        text: ['UTRQ77889900', 'finnote-secret'],
      };
      // Rename the seeded catalog with the markers, and price the plan at a distinctive amount.
      await send(owner, 'patch', `/api/admin/modes/${id(cat.gym)}`, { name: markers.names[1] });
      await send(owner, 'patch', `/api/admin/plans/${id(cat.plans.gym3)}`, {
        name: markers.names[0],
        feePaise: 1234500,
      });
      await send(owner, 'patch', `/api/admin/offers/${id(cat.offers.newYear)}`, {
        name: markers.names[2],
      });
      await send(owner, 'patch', `/api/admin/batches/${id(cat.batches.morning)}`, {
        name: markers.names[3],
      });
      const sold = await send(admin, 'post', '/api/admin/memberships', {
        clientId: randomUUID(),
        memberId: aaravUser.id,
        planId: id(cat.plans.gym3),
        batchId: id(cat.batches.morning),
        offerId: id(cat.offers.newYear),
        startDate: FIN_TODAY,
        note: markers.text[1],
      });
      expect(sold.status).toBe(201);
      const mid = sold.body.membership.id as string;
      const paid = await send(admin, 'post', `/api/admin/memberships/${mid}/payments`, {
        clientId: randomUUID(),
        amountPaise: 98765,
        method: 'upi',
        reference: markers.text[0],
        receivedOn: FIN_TODAY,
      });
      expect(paid.status).toBe(201);
      await send(admin, 'patch', `/api/admin/memberships/${mid}`, { trainerId: id(cat.neha) });
      // A second, live payment so the member's own views are populated too.
      const live = await send(admin, 'post', `/api/admin/memberships/${mid}/payments`, {
        clientId: randomUUID(),
        amountPaise: 123450,
        method: 'cash',
        receivedOn: FIN_TODAY,
      });
      expect(live.status).toBe(201);
      await send(owner, 'post', `/api/admin/payments/${paid.body.payment.id}/void`, {
        reason: 'mm',
      });

      // The sanity check: staff do see the data, so the sweeps below are not vacuous.
      const staffView = JSON.stringify([
        (await owner.get('/api/admin/members?view=all')).body,
        (await owner.get('/api/admin/catalog')).body,
        (await owner.get(`/api/admin/payments?from=${FIN_TODAY}&to=${FIN_TODAY}`)).body,
      ]);
      for (const m of [...markers.names, '1234500', '98765', '123450']) {
        expect(staffView).toContain(m);
      }

      const leaks = [...markers.names, ...markers.amounts, ...markers.text, 'BOSS/2026-27/'];
      const scan = (label: string, text: string) => {
        for (const m of leaks) expect(text, `${label} leaks ${m}`).not.toContain(m);
      };
      const agentsByRole: Record<TestRole, Agent> = { owner, admin, trainer, member: kabir };
      // Every GET outside the finance endpoints, as every role that may call it.
      const financePath =
        /\/admin\/(catalog|members|memberships|payments|trainers|business-settings|renewals|expenses|analytics)|\/trainer\/|\/members\/me\/(membership|payments)/;
      for (const e of ENDPOINTS.filter((x) => x.method === 'get' && !financePath.test(x.path))) {
        for (const role of e.allowed) {
          scan(`${role} GET ${e.path}`, (await agentsByRole[role].get(e.path)).text);
        }
      }
      // Other members, and the member who owns the plan: dashboard, feed, notifications, buddy, events.
      for (const path of [
        '/api/feed',
        '/api/notifications',
        '/api/buddy/top-match',
        '/api/events',
        '/api/members/me/dashboard',
        '/api/members/me/preferences',
      ]) {
        scan(`member2 GET ${path}`, (await kabir.get(path)).text);
        scan(`owner-of-plan GET ${path}`, (await aarav.get(path)).text);
      }
      scan('owner GET /api/users', (await owner.get('/api/users')).text);

      // Populated finance responses carry no phone and no personal data.
      const own = await loginAs(fa.app, 'member', aaravUser.email);
      const populated: [string, { status: number; body: unknown }][] = [
        ['GET /admin/catalog', await admin.get('/api/admin/catalog')],
        ['GET /admin/members', await admin.get('/api/admin/members')],
        [
          'GET /admin/payments',
          await owner.get(`/api/admin/payments?from=${FIN_TODAY}&to=${FIN_TODAY}`),
        ],
        [
          'GET /admin/payments/:id/receipt',
          await admin.get(`/api/admin/payments/${live.body.payment.id}/receipt`),
        ],
        ['GET /admin/trainers/load', await admin.get('/api/admin/trainers/load')],
        [
          'GET /admin/trainers/:id/clients',
          await admin.get(`/api/admin/trainers/${id(cat.neha)}/clients`),
        ],
        ['GET /trainer/clients', await trainer.get('/api/trainer/clients')],
        ['GET /members/me/membership', await own.get('/api/members/me/membership')],
        ['GET /members/me/payments', await own.get('/api/members/me/payments')],
        [
          'GET /members/me/payments/:id/receipt',
          await own.get(`/api/members/me/payments/${live.body.payment.id}/receipt`),
        ],
        ['POST /admin/memberships', sold],
        ['POST /admin/memberships/:id/payments', live],
      ];
      for (const [label, res] of populated) {
        expect(res.status, label).toBeLessThan(300);
        assertNoPersonalData(res.body, { path: label });
      }
      // Trainers see no money at all.
      const rahulAgent = await loginAs(fa.app, 'trainer', 'neha@boss.test');
      const clients = await rahulAgent.get('/api/trainer/clients');
      expect(clients.body.current).toHaveLength(1);
      // Keys only: an ObjectId's random hex can spell "fee".
      const clientKeys = JSON.stringify(clients.body)
        .match(/"[^"]+"(?=:)/g)!
        .join(' ');
      expect(clientKeys).not.toMatch(/paise|price|fee|discount|balance|offer/i);
      // The phone appears only on member detail (staff), and only for members they manage.
      const detail = await owner.get(`/api/admin/members/${aaravUser.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.member.phone).toBe(aaravUser.phone);
      const mine = JSON.stringify((await own.get('/api/members/me/membership')).body);
      expect(mine).not.toContain(String(aaravUser.phone).replace('+91', ''));

      // Audit rows hold ids, amounts, methods and field names only.
      const rows = await AuditLog.find({
        action: /^(mode|plan|batch|offer|membership|payment|business_settings)\./,
      }).lean();
      expect(rows.map((r) => r.action)).toEqual(
        expect.arrayContaining([
          'mode.update',
          'plan.update',
          'batch.update',
          'offer.update',
          'membership.create',
          'membership.update',
          'payment.record',
          'payment.void',
        ]),
      );
      const text = JSON.stringify(rows);
      // Amounts are allowed in audit rows (the recorded and the price); everything else is not.
      scan(
        'audit rows',
        text
          .replace(/"amountPaise":(98765|123450)/g, '')
          .replace(/"pricePaise":\d+/g, '')
          .replace(/"feePaise":\d+/g, ''),
      );
      expect(text).not.toContain(markers.text[0]);
      expect(text).not.toMatch(/@/);
      expect(hasPhoneLike(text)).toBe(false);
      expect(text).not.toContain('"mm"');
    } finally {
      await fa.cleanup();
    }
  });
});

describe('FIN-X renewals: no finance or personal data leaks (phase B)', () => {
  it('keeps the phone on the staff list only and the plan and money out of every other response', async () => {
    await clearBuddy();
    await seedChannels();
    await syncFinanceIndexes();
    await clearFinance();
    const fa = await feedApp({ clock: () => FIN_NOW });
    try {
      const { agent: aarav, user: aaravUser } = await eligibleMember(fa.app, 'Aarav');
      const { agent: kabir } = await eligibleMember(fa.app, 'Kabir');
      await createUser('owner');
      await createUser('admin');
      await createUser('trainer');
      const owner = await loginAs(fa.app, 'owner');
      const admin = await loginAs(fa.app, 'admin');
      const trainer = await loginAs(fa.app, 'trainer');
      const PLAN = 'Quillplan Renewal Gold';
      const aaravPhone = (await User.findById(aaravUser.id).select('+phone'))!.phone!;

      // Aarav's membership ends in 3 days, at a distinctive price; the sweep sends the d3 reminder.
      const membership = await insertMembership(aaravUser.id, addDays(FIN_TODAY, 3), {
        plan: {
          planId: aaravUser._id,
          name: PLAN,
          modeId: aaravUser._id,
          modeName: 'Gym',
          durationMonths: 3,
          feePaise: 1234500,
        },
        pricePaise: 1234500,
        paidPaise: 98765,
      });
      const queue = new RecordingJobQueue();
      const swept = await runRenewalSweep(FIN_NOW, {
        notifier: new Notifier(queue),
        channel: disabledMessageChannel,
      });
      expect(swept.sent).toBe(1);
      const contact = await send(admin, 'post', `/api/admin/renewals/${membership.id}/contacts`, {
        channel: 'whatsapp',
      });
      expect(contact.status).toBe(201);

      // Sanity: staff do see the phone, the plan and the money, so the sweeps below are not vacuous.
      for (const agent of [owner, admin]) {
        const list = await agent.get('/api/admin/renewals?view=due');
        expect(list.body.rows[0].member.phone).toBe(aaravPhone);
        const dump = JSON.stringify(list.body);
        expect(dump).toContain(PLAN);
        expect(dump).toContain('1234500');
        expect(list.body.rows[0].lastReminder.stage).toBe('d3');
        expect(list.body.rows[0].lastContact.channel).toBe('whatsapp');
      }

      // The phone is only ever on the renewals list: not on the count, the contact reply, or anywhere
      // else. The list passes the personal-data sweep once its one phone field is removed.
      const list = (await owner.get('/api/admin/renewals?view=due')).body;
      for (const row of list.rows) delete row.member.phone;
      assertNoPersonalData(list, { path: 'GET /admin/renewals (phone removed)' });
      assertNoPersonalData((await owner.get('/api/admin/renewals/count')).body, {
        path: 'GET /admin/renewals/count',
      });
      assertNoPersonalData(contact.body, { path: 'POST /admin/renewals/:id/contacts' });
      expect(JSON.stringify(contact.body)).not.toContain(PLAN);

      // The member's own reminder: plan name and end date, no amounts, no contact data.
      const mine = await aarav.get('/api/notifications');
      expect(mine.status).toBe(200);
      const reminder = mine.body.items.find((n: { type: string }) => n.type === 'renewal_reminder');
      expect(reminder.payload).toEqual({
        membershipId: membership.id,
        stage: 'd3',
        endDate: addDays(FIN_TODAY, 3),
        planName: PLAN,
      });
      assertNoPersonalData(mine.body, { path: 'GET /notifications (own reminder)' });
      expect(mine.text).not.toMatch(/1234500|98765|paise|balance/i);

      // Everyone else: no reminder, plan name, money or phone in any other response.
      const leaks = [PLAN, '1234500', '98765', membership.id, 'renewal_reminder', aaravPhone];
      const scan = (label: string, text: string) => {
        for (const m of leaks) expect(text, `${label} leaks ${m}`).not.toContain(m);
      };
      const financePath =
        /\/admin\/(catalog|members|memberships|payments|trainers|business-settings|renewals|expenses|analytics)|\/trainer\/|\/members\/me\/(membership|payments)/;
      const agentsByRole: Record<TestRole, Agent> = { owner, admin, trainer, member: kabir };
      for (const e of ENDPOINTS.filter((x) => x.method === 'get' && !financePath.test(x.path))) {
        for (const role of e.allowed) {
          scan(`${role} GET ${e.path}`, (await agentsByRole[role].get(e.path)).text);
        }
      }
      for (const path of [
        '/api/feed',
        '/api/notifications',
        '/api/buddy/top-match',
        '/api/events',
        '/api/members/me/dashboard',
      ]) {
        scan(`other member GET ${path}`, (await kabir.get(path)).text);
      }
      for (const path of ['/api/feed', '/api/buddy/top-match', '/api/members/me/dashboard']) {
        scan(`reminded member GET ${path}`, (await aarav.get(path)).text);
      }
      // Trainers and members never reach the renewals endpoints.
      for (const agent of [trainer, kabir, aarav]) {
        for (const path of ['/api/admin/renewals', '/api/admin/renewals/count']) {
          expect((await agent.get(path)).status).toBe(403);
        }
      }

      // The audit row holds the membership id and the channel only.
      const rows = await AuditLog.find({ action: 'renewal.contact' }).lean();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.after).toEqual({ membershipId: membership.id, channel: 'whatsapp' });
      const text = JSON.stringify(rows);
      expect(text).not.toContain(aaravPhone);
      expect(text).not.toContain('Aarav');
      expect(text).not.toContain(PLAN);
      expect(text).not.toMatch(/@/);
    } finally {
      await fa.cleanup();
    }
  });
});

describe('FIN-X expenses and the finance report: owner only, no leaks (phase C)', () => {
  it('keeps notes, campaigns, amounts and void reasons out of every other response and the audit log', async () => {
    await clearBuddy();
    await seedChannels();
    await syncFinanceIndexes();
    await clearFinance();
    await AuditLog.deleteMany({});
    const fa = await feedApp({ clock: () => FIN_NOW });
    try {
      const { agent: aarav, user: aaravUser } = await eligibleMember(fa.app, 'Aarav');
      const { agent: kabir } = await eligibleMember(fa.app, 'Kabir');
      await createUser('owner');
      await createUser('admin');
      await createUser('trainer');
      const owner = await loginAs(fa.app, 'owner');
      const admin = await loginAs(fa.app, 'admin');
      const trainer = await loginAs(fa.app, 'trainer');

      const NOTE = 'expnote-secret-77';
      const CAMPAIGN = 'Quillcampaign Meta';
      const VOID_REASON = 'voidreason-xyz';
      const kept = await send(owner, 'post', '/api/admin/expenses', {
        clientId: randomUUID(),
        date: FIN_TODAY,
        category: 'marketing',
        channel: 'meta_ads',
        campaign: CAMPAIGN,
        note: NOTE,
        amountPaise: 8765432,
      });
      expect(kept.status).toBe(201);
      const voided = await send(owner, 'post', '/api/admin/expenses', {
        clientId: randomUUID(),
        date: FIN_TODAY,
        category: 'utilities',
        note: NOTE,
        amountPaise: 3456789,
      });
      await send(owner, 'post', `/api/admin/expenses/${voided.body.expense.id}/void`, {
        reason: VOID_REASON,
      });
      // Income of a distinctive size, so the report carries a number the sweeps can look for.
      const membership = await insertMembership(aaravUser.id, addDays(FIN_TODAY, 60), {
        pricePaise: 5000000,
        soldOn: FIN_TODAY,
      });
      await insertPayment(membership.id, aaravUser.id, { amountPaise: 4321000 });

      // Sanity: the owner sees all of it, so the sweeps below are not vacuous.
      const month = FIN_TODAY.slice(0, 7);
      const list = await owner.get(`/api/admin/expenses?month=${month}`);
      const report = await owner.get(`/api/admin/analytics/finance?from=${month}&to=${month}`);
      expect(report.status).toBe(200);
      expect(report.body.months[0]).toMatchObject({ incomePaise: 4321000, expensesPaise: 8765432 });
      const ownerView = JSON.stringify([list.body, report.body]);
      for (const m of [NOTE, CAMPAIGN, VOID_REASON, '8765432', '3456789', '4321000']) {
        expect(ownerView).toContain(m);
      }
      // No phone, email or other personal data in either response.
      assertNoPersonalData(list.body, { path: 'GET /admin/expenses' });
      assertNoPersonalData(report.body, { path: 'GET /admin/analytics/finance' });
      assertNoPersonalData(kept.body, { path: 'POST /admin/expenses' });

      // Admin, trainer and members are refused, and the refusal says nothing.
      const leaks = [NOTE, CAMPAIGN, VOID_REASON, '8765432', '3456789', '4321000'];
      const scan = (label: string, text: string) => {
        for (const m of leaks) expect(text, `${label} leaks ${m}`).not.toContain(m);
      };
      for (const agent of [admin, trainer, kabir, aarav]) {
        for (const path of [
          `/api/admin/expenses?month=${month}`,
          `/api/admin/analytics/finance?from=${month}&to=${month}`,
        ]) {
          const res = await agent.get(path);
          expect(res.status, path).toBe(403);
          scan(`refused GET ${path}`, res.text);
        }
        const post = await send(agent, 'post', '/api/admin/expenses', {
          clientId: randomUUID(),
          date: FIN_TODAY,
          category: 'rent',
          amountPaise: 100,
        });
        expect(post.status).toBe(403);
      }
      expect(await Expense.countDocuments()).toBe(2);

      // Every other GET, as every role that may call it, and the member-facing screens.
      const financePath =
        /\/admin\/(catalog|members|memberships|payments|trainers|business-settings|renewals|expenses|analytics)|\/trainer\/|\/members\/me\/(membership|payments)/;
      const agentsByRole: Record<TestRole, Agent> = { owner, admin, trainer, member: kabir };
      for (const e of ENDPOINTS.filter((x) => x.method === 'get' && !financePath.test(x.path))) {
        for (const role of e.allowed) {
          scan(`${role} GET ${e.path}`, (await agentsByRole[role].get(e.path)).text);
        }
      }
      for (const path of [
        '/api/feed',
        '/api/notifications',
        '/api/buddy/top-match',
        '/api/events',
        '/api/members/me/dashboard',
      ]) {
        scan(`member GET ${path}`, (await kabir.get(path)).text);
        scan(`payer GET ${path}`, (await aarav.get(path)).text);
      }
      // The other staff finance screens carry no expense data either (they do show payments, so only
      // the expense markers are looked for here).
      const expenseOnly = (label: string, text: string) => {
        for (const m of [NOTE, CAMPAIGN, VOID_REASON, '8765432', '3456789']) {
          expect(text, `${label} leaks ${m}`).not.toContain(m);
        }
      };
      for (const path of [
        '/api/admin/members?view=all',
        '/api/admin/catalog',
        `/api/admin/payments?from=${FIN_TODAY}&to=${FIN_TODAY}`,
        '/api/admin/renewals?view=due',
        '/api/admin/trainers/load',
      ]) {
        expenseOnly(`admin GET ${path}`, (await admin.get(path)).text);
        expenseOnly(`owner GET ${path}`, (await owner.get(path)).text);
      }

      // Audit rows hold ids, the category and the amount: never the note, campaign or reason.
      const rows = await AuditLog.find({
        action: { $in: ['expense.create', 'expense.void'] },
      }).lean();
      expect(rows.map((r) => r.action).sort()).toEqual([
        'expense.create',
        'expense.create',
        'expense.void',
      ]);
      for (const r of rows) {
        expect(Object.keys(r.after as object).sort()).toEqual(['amountPaise', 'category']);
      }
      scan('audit rows', JSON.stringify(rows).replace(/"amountPaise":\d+/g, ''));
      expect(JSON.stringify(rows)).not.toMatch(/@|phone/i);
    } finally {
      await fa.cleanup();
      await Expense.deleteMany({});
    }
  });
});

describe('FIN-X sales, offers and Meta leads: owner only, no leaks (phase D)', () => {
  it('keeps lead names, phones, campaigns, offers and amounts out of every other response and the audit log', async () => {
    await clearBuddy();
    await seedChannels();
    await syncFinanceIndexes();
    await Inquiry.syncIndexes();
    await LeadMonthStat.syncIndexes();
    await clearFinance();
    await Promise.all([Inquiry.deleteMany({}), LeadMonthStat.deleteMany({})]);
    await AuditLog.deleteMany({});
    const fa = await feedApp({ clock: () => FIN_NOW, importsPerHour: 1000 });
    try {
      const { agent: aarav, user: aaravUser } = await eligibleMember(fa.app, 'Aarav');
      const { agent: kabir } = await eligibleMember(fa.app, 'Kabir');
      await createUser('owner');
      await createUser('admin');
      await createUser('trainer');
      const owner = await loginAs(fa.app, 'owner');
      const admin = await loginAs(fa.app, 'admin');
      const trainer = await loginAs(fa.app, 'trainer');

      const NAME_A = 'Quillmeta Anika';
      const NAME_B = 'Quillmeta Bhaskar';
      const PHONE_A = '9000800001';
      const PHONE_B = '9000800002';
      const EMAIL = 'anika.meta@leads.example';
      const LEAD_ID = 'quillid-9001';
      const CAMPAIGN = 'Quillcampaign Reach';
      const OFFER = 'Quilloffer Spring';
      const csv = [
        'id,created_time,full_name,phone_number,email,campaign_name',
        `l:${LEAD_ID},2026-12-10T10:00:00+05:30,${NAME_A},p:+91${PHONE_A},${EMAIL},${CAMPAIGN}`,
        `l:quillid-9002,2026-12-11T10:00:00+05:30,${NAME_B},p:+91${PHONE_B},,${CAMPAIGN}`,
      ].join('\r\n');
      const upload = async (agent: Agent, qs: string) =>
        agent
          .post(`/api/admin/inquiries/import${qs}`)
          .set('X-CSRF-Token', await csrfToken(agent))
          .attach('file', Buffer.from(csv), 'leads.csv');

      // The roles that may not import are refused, and the refusal says nothing about the file.
      for (const agent of [trainer, kabir, aarav]) {
        const res = await upload(agent, '');
        expect(res.status).toBe(403);
        for (const m of [NAME_A, NAME_B, PHONE_A, EMAIL, LEAD_ID, CAMPAIGN]) {
          expect(res.text).not.toContain(m);
        }
      }
      expect(await Inquiry.countDocuments()).toBe(0);
      const dryRun = await upload(admin, '?dryRun=1');
      expect(dryRun.status).toBe(200);
      const committed = await upload(admin, '');
      expect(committed.status).toBe(200);
      expect(committed.body).toMatchObject({ dryRun: false, total: 2, created: 2 });
      assertNoPersonalData(committed.body, { path: 'POST /admin/inquiries/import' });
      assertNoPersonalData(dryRun.body, { path: 'POST /admin/inquiries/import?dryRun=1' });
      expect(JSON.stringify(committed.body)).not.toContain(NAME_A);

      const SPEND = 7654321;
      const PRICE = 5432100;
      const spend = await send(owner, 'post', '/api/admin/expenses', {
        clientId: randomUUID(),
        date: FIN_TODAY,
        category: 'marketing',
        channel: 'meta_ads',
        campaign: CAMPAIGN,
        amountPaise: SPEND,
      });
      expect(spend.status).toBe(201);
      const membership = await insertMembership(aaravUser.id, addDays(FIN_TODAY, 60), {
        pricePaise: PRICE,
        discountPaise: 1234567,
        soldOn: FIN_TODAY,
        offer: { offerId: aaravUser.id, name: OFFER, kind: 'flat', value: 1234567 },
      });
      await insertPayment(membership.id, aaravUser.id, { amountPaise: 2468013 });

      const month = FIN_TODAY.slice(0, 7);
      const sales = await owner.get(`/api/admin/analytics/sales?from=${month}&to=${month}`);
      const leads = await owner.get(`/api/admin/analytics/leads?from=${month}&to=${month}`);
      expect(sales.status).toBe(200);
      expect(leads.status).toBe(200);
      expect(leads.body.months[0]).toMatchObject({ metaLeads: 2, metaSpendPaise: SPEND });
      const ownerView = JSON.stringify([sales.body, leads.body]);
      for (const m of [CAMPAIGN, OFFER, String(SPEND), String(PRICE), '1234567']) {
        expect(ownerView, `owner view lacks ${m}`).toContain(m);
      }
      // The reports are anonymous: no lead name, phone, email or id.
      for (const m of [NAME_A, NAME_B, PHONE_A, PHONE_B, EMAIL, LEAD_ID]) {
        expect(ownerView).not.toContain(m);
      }
      assertNoPersonalData(sales.body, { path: 'GET /admin/analytics/sales' });
      assertNoPersonalData(leads.body, { path: 'GET /admin/analytics/leads' });

      // Admin, trainer and members are refused, and the refusal says nothing.
      const leaks = [NAME_A, NAME_B, PHONE_A, PHONE_B, EMAIL, LEAD_ID, CAMPAIGN, OFFER];
      const amounts = [String(SPEND), String(PRICE), '1234567', '2468013'];
      const scan = (label: string, text: string, markers = [...leaks, ...amounts]) => {
        for (const m of markers) expect(text, `${label} leaks ${m}`).not.toContain(m);
      };
      for (const agent of [admin, trainer, kabir, aarav]) {
        for (const path of [
          `/api/admin/analytics/sales?from=${month}&to=${month}`,
          `/api/admin/analytics/leads?from=${month}&to=${month}`,
        ]) {
          const res = await agent.get(path);
          expect(res.status, path).toBe(403);
          scan(`refused GET ${path}`, res.text);
        }
      }

      // Every GET outside the finance and inquiry screens, as every role that may call it.
      const staffOnly =
        /\/admin\/(catalog|members|memberships|payments|trainers|business-settings|renewals|expenses|analytics)|\/trainer\/|\/members\/me\/(membership|payments)|\/inquiries/;
      const agentsByRole: Record<TestRole, Agent> = { owner, admin, trainer, member: kabir };
      for (const e of ENDPOINTS.filter((x) => x.method === 'get' && !staffOnly.test(x.path))) {
        for (const role of e.allowed) {
          scan(`${role} GET ${e.path}`, (await agentsByRole[role].get(e.path)).text);
        }
      }
      for (const path of [
        '/api/feed',
        '/api/notifications',
        '/api/buddy/top-match',
        '/api/events',
        '/api/members/me/dashboard',
        '/api/members/me/membership',
      ]) {
        scan(`member GET ${path}`, (await kabir.get(path)).text, leaks);
        scan(`payer GET ${path}`, (await aarav.get(path)).text, [
          NAME_A,
          NAME_B,
          PHONE_A,
          EMAIL,
          CAMPAIGN,
        ]);
      }
      // The other staff screens may show the member's own sale, but never a lead.
      for (const path of [
        '/api/admin/members?view=all',
        '/api/admin/catalog',
        '/api/admin/renewals?view=due',
      ]) {
        for (const agent of [admin, owner]) {
          scan(`GET ${path}`, (await agent.get(path)).text, [
            NAME_A,
            NAME_B,
            PHONE_B,
            EMAIL,
            LEAD_ID,
          ]);
        }
      }
      // The lead list is where leads live: admin sees them, the trainer and a member do not.
      expect((await admin.get('/api/admin/inquiries?view=open')).text).toContain(NAME_A);
      for (const agent of [trainer, kabir]) {
        const res = await agent.get('/api/admin/inquiries?view=open');
        expect(res.status).toBe(403);
        scan('refused inquiries', res.text, leaks);
      }

      // The import wrote one audit row, holding a count and nothing else.
      const rows = await AuditLog.find({ action: 'inquiry.import' }).lean();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.after).toEqual({ count: 2 });
      expect(JSON.stringify(rows)).not.toMatch(/@|phone/i);
      scan('audit rows', JSON.stringify(rows), leaks);

      // Erasure: the owner deletes lead A and loses lead B. The suppression list holds digests only,
      // and a re-upload brings neither back, says nothing about who, and audits nothing new.
      const idA = String((await Inquiry.findOne({ name: NAME_A }).lean())!._id);
      const idB = String((await Inquiry.findOne({ name: NAME_B }).lean())!._id);
      expect((await send(owner, 'delete', `/api/admin/inquiries/${idA}`)).status).toBe(204);
      expect(
        (await send(admin, 'post', `/api/admin/inquiries/${idB}/lose`, { reason: 'price' })).status,
      ).toBe(200);
      await Inquiry.deleteOne({ _id: idB }); // what the TTL does 180 days later
      const suppressed = await LeadSuppression.find({}).lean();
      expect(suppressed).toHaveLength(3);
      scan('lead_suppressions', JSON.stringify(suppressed), [...leaks, 'quillid-9002']);
      const reupload = await upload(admin, '');
      expect(reupload.status).toBe(200);
      expect(reupload.body).toMatchObject({ created: 0, duplicates: { suppressed: 2 } });
      expect(reupload.body.invalid).toEqual([]);
      assertNoPersonalData(reupload.body, { path: 'POST /admin/inquiries/import (suppressed)' });
      scan('suppressed re-upload', reupload.text, leaks);
      expect(await Inquiry.countDocuments({ name: { $in: [NAME_A, NAME_B] } })).toBe(0);
      const allAudit = JSON.stringify(await AuditLog.find({}).lean());
      scan('audit rows after erasure', allAudit, leaks);
      for (const d of suppressed) expect(allAudit).not.toContain(d._id);
      expect(await AuditLog.countDocuments({ action: 'inquiry.import' })).toBe(1);
    } finally {
      await fa.cleanup();
      await Promise.all([
        Inquiry.deleteMany({}),
        LeadMonthStat.deleteMany({}),
        LeadSuppression.deleteMany({}),
        Membership.deleteMany({}),
        Expense.deleteMany({}),
      ]);
    }
  });
});

describe('ANA-X KPI targets, staff targets and tasks: no leaks (phase E)', () => {
  it('keeps targets, task text and custom labels out of every other response and the audit log', async () => {
    await clearBuddy();
    await seedChannels();
    await syncFinanceIndexes();
    await syncTeamIndexes();
    await clearFinance();
    await clearTeam();
    await AuditLog.deleteMany({});
    const fa = await feedApp({ clock: () => FIN_NOW });
    try {
      const { agent: kabir } = await eligibleMember(fa.app, 'Kabir');
      const staffUsers = {
        owner: await createUser('owner'),
        admin: await createUser('admin'),
        trainer: await createUser('trainer'),
      };
      const owner = await loginAs(fa.app, 'owner');
      const admin = await loginAs(fa.app, 'admin');
      const trainer = await loginAs(fa.app, 'trainer');

      const KPI_TARGET = 87654321; // paise
      const LABEL = 'Quillgoal custom label';
      const TITLE = 'Quilltask title';
      const NOTE = 'Quilltask note text';
      const kpi = await send(owner, 'put', '/api/admin/kpi-targets', {
        month: FIN_TODAY.slice(0, 7),
        targets: { revenue: KPI_TARGET },
      });
      expect(kpi.status).toBe(200);
      const target = await send(owner, 'put', '/api/admin/staff-targets', {
        staffId: String(staffUsers.trainer._id),
        month: FIN_TODAY.slice(0, 7),
        metric: 'custom',
        label: LABEL,
        target: 777,
      });
      expect(target.status).toBe(200);
      const task = await send(owner, 'post', '/api/admin/tasks', {
        clientId: randomUUID(),
        title: TITLE,
        note: NOTE,
        assigneeId: String(staffUsers.trainer._id),
      });
      expect(task.status).toBe(201);
      await send(owner, 'patch', `/api/admin/tasks/${task.body.task.id}`, { status: 'done' });

      // Sanity: the people who may see these do, so the sweeps below are not vacuous.
      const ownerView = JSON.stringify([
        (await owner.get('/api/admin/kpi-targets')).body,
        (await owner.get('/api/admin/staff-targets')).body,
        (await owner.get('/api/admin/tasks')).body,
        (await owner.get('/api/admin/analytics/kpis')).body,
      ]);
      for (const m of [String(KPI_TARGET), LABEL, TITLE, NOTE]) expect(ownerView).toContain(m);
      const trainerWork = await trainer.get('/api/staff/me/work');
      expect(JSON.stringify(trainerWork.body)).toContain(TITLE);

      // No phone, email or other personal data in any of them.
      for (const [label, res] of [
        ['kpis', await owner.get('/api/admin/analytics/kpis')],
        ['kpi-targets', await owner.get('/api/admin/kpi-targets')],
        ['staff-targets', await owner.get('/api/admin/staff-targets')],
        ['tasks', await admin.get('/api/admin/tasks')],
        ['work', trainerWork],
        ['open-count', await trainer.get('/api/staff/me/tasks/open-count')],
        ['create task', task],
      ] as const) {
        assertNoPersonalData(res.body, { path: `GET ${label}` });
      }

      // Everyone who may not is refused, and the refusal says nothing.
      const leaks = [String(KPI_TARGET), LABEL, TITLE, NOTE];
      const scan = (label: string, text: string) => {
        for (const m of leaks) expect(text, `${label} leaks ${m}`).not.toContain(m);
      };
      for (const agent of [admin, trainer, kabir]) {
        for (const path of [
          '/api/admin/analytics/kpis',
          '/api/admin/kpi-targets',
          '/api/admin/staff-targets',
        ]) {
          const res = await agent.get(path);
          expect(res.status, path).toBe(403);
          scan(`refused GET ${path}`, res.text);
        }
      }
      for (const agent of [trainer, kabir]) {
        const res = await agent.get('/api/admin/tasks');
        expect(res.status).toBe(403);
        scan('refused GET /admin/tasks', res.text);
      }
      for (const agent of [owner, kabir]) {
        const res = await agent.get('/api/staff/me/work');
        expect(res.status).toBe(403);
        scan('refused GET /staff/me/work', res.text);
      }
      // The admin's own work view holds none of the trainer's target or task.
      scan('admin GET /staff/me/work', (await admin.get('/api/staff/me/work')).text);

      // Every other GET, as every role that may call it, and the member-facing screens.
      const teamPath = /\/admin\/(analytics\/kpis|kpi-targets|staff-targets|tasks)|\/staff\//;
      const agentsByRole: Record<TestRole, Agent> = { owner, admin, trainer, member: kabir };
      for (const e of ENDPOINTS.filter((x) => x.method === 'get' && !teamPath.test(x.path))) {
        for (const role of e.allowed) {
          scan(`${role} GET ${e.path}`, (await agentsByRole[role].get(e.path)).text);
        }
      }
      for (const path of [
        '/api/feed',
        '/api/notifications',
        '/api/buddy/top-match',
        '/api/events',
        '/api/members/me/dashboard',
      ]) {
        scan(`member GET ${path}`, (await kabir.get(path)).text);
      }
      // Trainers' client lists carry no task or target either.
      scan('trainer GET /trainer/clients', (await trainer.get('/api/trainer/clients')).text);

      // Audit rows hold ids, the month, the metric, KPI names and field names: never a value or text.
      const rows = await AuditLog.find({
        action: { $in: ['kpi_target.update', 'staff_target.set', 'task.create', 'task.update'] },
      }).lean();
      expect(rows.map((r) => r.action).sort()).toEqual([
        'kpi_target.update',
        'staff_target.set',
        'task.create',
        'task.update',
      ]);
      const text = JSON.stringify(rows);
      scan('audit rows', text);
      expect(text).not.toMatch(/@|phone/i);
      expect(hasPhoneLike(text)).toBe(false);
    } finally {
      await fa.cleanup();
      await clearTeam();
    }
  });
});

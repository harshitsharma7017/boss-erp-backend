import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { addDays, todayIst } from './domain/roster-rules';
import { assertNoPhone } from './test/assert-no-phone';
import { csrfToken, createUser, loginAs, type TestRole } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { createTrainer, seedRosterBasics, send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const ROLES: TestRole[] = ['owner', 'admin', 'trainer', 'member'];
const ID = '64b000000000000000000000'; // a valid id that matches nothing
const ANY = ROLES;

interface Endpoint {
  method: 'get' | 'post' | 'delete';
  path: string;
  allowed: TestRole[];
  body?: object;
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
];

let app: Express;
const agents = {} as Record<TestRole, Agent>;

beforeAll(async () => {
  await connectTestDb();
  for (const role of ROLES) await createUser(role);
  await seedRosterBasics();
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
    for (const e of ENDPOINTS.filter((x) => x.method === 'get')) {
      for (const role of e.allowed) {
        const res = await agents[role].get(e.path);
        assertNoPhone(res.body, `${role} ${e.path}`);
      }
    }
    const [pending] = (await agents.owner.get('/api/requests')).body.requests;
    assertNoPhone((await agents.owner.get(`/api/requests/${pending.id}/preview`)).body);
  });
});

import type request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { makeDeskQr, makeMemberPass, makeStaffQr } from './lib/qr';
import { CheckIn } from './models/check-in';
import { createUser, loginAs } from './test/auth-helpers';
import { syncCheckInIndexes } from './test/checkin-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const env = testEnv();
const now = new Date('2026-12-18T04:30:00Z');
const app = createApp({ env, clock: () => now });
let member: Agent;
let trainer: Agent;
const s = env.SCAN_QR_SECRET;
const loc = env.SCAN_LOCATION_ID;
const REF = 'Ab3_-xYz09QwErTy';

beforeAll(async () => {
  await connectTestDb();
  await syncCheckInIndexes();
  await createUser('trainer');
  await createUser('member');
  trainer = await loginAs(app, 'trainer');
  member = await loginAs(app, 'member');
});
afterAll(closeTestDb);

describe('each code is for one scanner only (RB-42)', () => {
  it('a rotating trainer code or a member pass at the member check-in gives use_desk_qr', async () => {
    for (const qr of [makeStaffQr(s, loc, now).payload, makeMemberPass(s, loc, REF, now).payload]) {
      const res = await send(member, 'post', '/api/check-ins', { qr });
      expect([res.status, res.body.error.code]).toEqual([400, 'use_desk_qr']);
    }
    expect(await CheckIn.countDocuments({})).toBe(0);
  });

  it('the desk code or a member pass at the trainer scan gives invalid_qr', async () => {
    for (const qr of [makeDeskQr(s, loc, now).payload, makeMemberPass(s, loc, REF, now).payload]) {
      const res = await send(trainer, 'post', '/api/attendance/scan', { qr });
      expect([res.status, res.body.error.code]).toEqual([400, 'invalid_qr']);
    }
  });

  it('the desk code still checks a member in', async () => {
    const res = await send(member, 'post', '/api/check-ins', {
      qr: makeDeskQr(s, loc, now).payload,
    });
    expect(res.status).toBe(201);
  });
});

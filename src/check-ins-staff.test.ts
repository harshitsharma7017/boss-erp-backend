import type { Express } from 'express';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { makeDeskQr } from './lib/qr';
import { AuditLog } from './models/audit-log';
import { CheckIn } from './models/check-in';
import { CheckInStats } from './models/check-in-stats';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { createMember, memberAgent } from './test/buddy-helpers';
import { seedCheckIns, syncCheckInIndexes } from './test/checkin-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const env = testEnv();
const now = new Date('2026-12-14T04:00:00Z'); // 09:30 IST
let app: Express;
let admin: Agent;
let aaravId: string;
let kabirId: string;

beforeAll(async () => {
  await connectTestDb();
  await syncCheckInIndexes();
  await createUser('owner');
  await createUser('admin');
  await createUser('trainer');
  aaravId = (await createMember('Aarav')).id;
  kabirId = (await createMember('Kabir')).id;
  app = createApp({ env, clock: () => now });
  admin = await loginAs(app, 'admin');
});
afterAll(closeTestDb);
beforeEach(async () => {
  await CheckIn.deleteMany({});
  await CheckInStats.deleteMany({});
});

describe('GET /api/check-ins (staff list)', () => {
  it('lists the day newest first with public fields only; trainers and members get 403', async () => {
    await seedCheckIns(aaravId, ['2026-12-13', '2026-12-14']);
    await CheckIn.create({
      memberId: kabirId,
      date: '2026-12-14',
      at: new Date('2026-12-14T03:45:00Z'),
    });
    const res = await admin.get('/api/check-ins');
    expect(res.status).toBe(200);
    expect(res.body.date).toBe('2026-12-14');
    expect(res.body.total).toBe(2);
    expect(
      res.body.items.map((i: { member: { firstName: string } }) => i.member.firstName),
    ).toEqual(['Kabir', 'Aarav']);
    expect(res.body.items[0].member).toEqual({ id: kabirId, firstName: 'Kabir', role: 'member' });
    assertNoPersonalData(res.body);
    expect((await admin.get('/api/check-ins?date=2026-12-13')).body.total).toBe(1);
    expect((await admin.get('/api/check-ins?date=bad')).status).toBe(400);
    const trainer = await loginAs(app, 'trainer');
    expect((await trainer.get('/api/check-ins')).status).toBe(403);
    expect((await (await memberAgent(app, 'Aarav')).get('/api/check-ins')).status).toBe(403);
  });
});

describe('POST /api/check-ins/:id/void (C-05)', () => {
  it('voids with a reason, recomputes the streak, audits, and lets the member scan again', async () => {
    await seedCheckIns(aaravId, ['2026-12-12', '2026-12-13', '2026-12-14']);
    const today = (await CheckIn.findOne({ memberId: aaravId, date: '2026-12-14' }))!;
    expect(
      (await send(admin, 'post', `/api/check-ins/${today.id}/void`, { reason: ' ' })).status,
    ).toBe(400);
    const res = await send(admin, 'post', `/api/check-ins/${today.id}/void`, {
      reason: 'Scanned for a friend',
    });
    expect(res.status).toBe(200);
    expect(res.body.checkIn).toMatchObject({ voided: true, voidedBy: { firstName: 'admin' } });
    assertNoPersonalData(res.body);
    expect(await CheckInStats.findOne({ memberId: aaravId }).lean()).toMatchObject({
      total: 2,
      runDays: 2,
      runLastDate: '2026-12-13',
    });
    const row = await AuditLog.findOne({ action: 'check_in.void' }).lean();
    expect(row).toMatchObject({ entity: 'check_in', after: { reason: 'Scanned for a friend' } });
    const again = await send(admin, 'post', `/api/check-ins/${today.id}/void`, { reason: 'x' });
    expect([again.status, again.body.error.code]).toEqual([409, 'already_voided']);
    const list = await admin.get('/api/check-ins');
    expect([list.body.total, list.body.items[0].voided]).toEqual([0, true]);

    const aarav = await memberAgent(app, 'Aarav');
    const qr = makeDeskQr(env.SCAN_QR_SECRET, env.SCAN_LOCATION_ID, now).payload;
    const scan = await send(aarav, 'post', '/api/check-ins', { qr });
    expect([scan.status, scan.body.streak.current]).toEqual([201, 3]);
  });

  it('404 for an unknown id', async () => {
    const res = await send(admin, 'post', '/api/check-ins/64b000000000000000000000/void', {
      reason: 'x',
    });
    expect([res.status, res.body.error.code]).toEqual([404, 'check_in_not_found']);
    expect((await send(admin, 'post', '/api/check-ins/nope/void', { reason: 'x' })).status).toBe(
      404,
    );
  });
});

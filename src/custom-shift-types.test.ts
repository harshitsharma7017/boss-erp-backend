import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import type { RosterWeek } from './contract';
import { istInstant } from './domain/attendance';
import { addDays, todayIst, weekStartOf } from './domain/roster-rules';
import { makeQrPayload } from './lib/qr';
import { Attendance } from './models/attendance';
import { AuditLog } from './models/audit-log';
import { Request } from './models/request';
import { RosterEntry } from './models/roster-entry';
import { ShiftType } from './models/shift-type';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { createTrainer, seedRosterBasics, send, trainerEmail } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const env = testEnv();
const TODAY = todayIst();
const DAY = addDays(TODAY, 3);
let now = istInstant(TODAY, '10:00');
let app: Express;
let owner: Agent;
let admin: Agent;
let trainer: Agent;
let trainerId: string;
let sanaId: string;

beforeAll(async () => {
  await connectTestDb();
  await AuditLog.createCollection();
  await createUser('owner');
  await createUser('admin');
  await createUser('member');
  trainerId = (await createUser('trainer')).id;
  sanaId = (await createTrainer('Sana')).id;
  app = createApp({ env, clock: () => now });
  owner = await loginAs(app, 'owner');
  admin = await loginAs(app, 'admin');
  trainer = await loginAs(app, 'trainer');
});
afterAll(closeTestDb);
beforeEach(async () => {
  now = istInstant(TODAY, '10:00');
  await seedRosterBasics();
  await Promise.all([Request.deleteMany({}), Attendance.deleteMany({})]);
});

const create = (body: object = { name: 'Late', segments: [{ start: '12:00', end: '18:00' }] }) =>
  send(owner, 'post', '/api/shift-types', body);
const assign = (id: string, date: string, shiftCode: string) =>
  send(owner, 'put', '/api/roster/entries', { trainerId: id, date, shiftCode });
const week = async (): Promise<RosterWeek> =>
  (await owner.get(`/api/roster?week=${weekStartOf(DAY)}`)).body;

describe('POST /api/shift-types', () => {
  it('creates a custom type with a generated code, audited', async () => {
    const res = await create({
      name: ' Late ',
      segments: [{ start: '12:00', end: '18:00' }],
      color: 'teal',
    });
    expect(res.status).toBe(201);
    expect(res.body.shiftType).toMatchObject({
      name: 'Late',
      builtIn: false,
      active: true,
      color: 'teal',
      segments: [{ start: '12:00', end: '18:00' }],
    });
    expect(res.body.shiftType.code).toMatch(/^X_[A-Z0-9]{8}$/);
    expect(await AuditLog.countDocuments({ action: 'shift_type.create' })).toBe(1);
    const list = await owner.get('/api/shift-types');
    expect(list.body.shiftTypes.map((t: { name: string }) => t.name)).toEqual([
      'Morning',
      'Evening',
      'Split',
      'Off',
      'Late',
    ]);
  });

  it('accepts two non-overlapping segments and rejects bad input', async () => {
    const two = [
      { start: '06:00', end: '09:00' },
      { start: '17:00', end: '20:00' },
    ];
    expect((await create({ name: 'Broken', segments: two })).status).toBe(201);
    const bad: object[] = [
      { name: '', segments: two },
      { name: 'x'.repeat(31), segments: two },
      { name: 'None', segments: [] },
      { name: 'Three', segments: [...two, { start: '21:00', end: '22:00' }] },
      {
        name: 'Overlap',
        segments: [
          { start: '06:00', end: '10:00' },
          { start: '09:30', end: '12:00' },
        ],
      },
      { name: 'Backwards', segments: [{ start: '10:00', end: '09:00' }] },
      { name: 'Odd', segments: [{ start: '10:10', end: '12:00' }] },
      { name: 'Colour', segments: two, color: 'neon' },
    ];
    for (const body of bad) expect((await create(body)).status, JSON.stringify(body)).toBe(400);
  });

  it('409 on a name clash, case-insensitive, built-ins included', async () => {
    expect((await create()).status).toBe(201);
    expect(
      (await create({ name: 'late', segments: [{ start: '12:00', end: '14:00' }] })).status,
    ).toBe(409);
    expect(
      (await create({ name: 'MORNING', segments: [{ start: '12:00', end: '14:00' }] })).status,
    ).toBe(409);
  });
});

describe('DELETE /api/shift-types/:code (archive)', () => {
  it('built-ins cannot be deleted; unknown codes are 404', async () => {
    for (const code of ['MORNING', 'EVENING', 'SPLIT', 'OFF']) {
      const res = await send(owner, 'delete', `/api/shift-types/${code}`);
      expect([res.status, res.body.error.code]).toEqual([400, 'shift_type_builtin']);
    }
    expect((await send(owner, 'delete', '/api/shift-types/X_NOPE0000')).status).toBe(404);
    expect((await send(owner, 'delete', '/api/shift-types/whatever')).status).toBe(404);
    expect(await ShiftType.countDocuments({ active: true })).toBe(4);
  });

  it('archives: gone from the list and the picker, old entries keep name, times and hours', async () => {
    const { code } = (await create()).body.shiftType;
    expect((await assign(trainerId, DAY, code)).status).toBe(200);
    const before = await week();
    const mins = before.trainers.find((t) => t.trainerId === trainerId)!.minutes;
    expect(mins).toBe(360);

    const del = await send(owner, 'delete', `/api/shift-types/${code}`);
    expect(del.status).toBe(200);
    expect(del.body.shiftType.active).toBe(false);
    expect(await AuditLog.countDocuments({ action: 'shift_type.archive' })).toBe(1);
    expect((await send(owner, 'delete', `/api/shift-types/${code}`)).status).toBe(404);

    const list = await owner.get('/api/shift-types');
    expect(list.body.shiftTypes.some((t: { code: string }) => t.code === code)).toBe(false);
    const all = await owner.get('/api/shift-types?includeArchived=true');
    expect(all.body.shiftTypes.some((t: { code: string }) => t.code === code)).toBe(true);
    expect((await assign(sanaId, DAY, code)).status).toBe(404);

    const after = await week();
    const entry = after.entries.find((e) => e.trainerId === trainerId && e.date === DAY)!;
    expect(entry).toMatchObject({ shiftCode: code, segments: [{ start: '12:00', end: '18:00' }] });
    expect(after.trainers.find((t) => t.trainerId === trainerId)!.minutes).toBe(mins);
    expect(JSON.stringify(after.cover)).toBe(JSON.stringify(before.cover));

    // Every role can still resolve the name from the catalog.
    for (const agent of [owner, admin, trainer]) {
      const cat = await agent.get('/api/shift-types/catalog');
      expect(cat.status).toBe(200);
      expect(cat.body.shiftTypes.find((t: { code: string }) => t.code === code)).toMatchObject({
        name: 'Late',
        active: false,
        builtIn: false,
      });
    }
  });

  it('a name can be reused after the old type is archived', async () => {
    const { code } = (await create()).body.shiftType;
    await send(owner, 'delete', `/api/shift-types/${code}`);
    expect((await create()).status).toBe(201);
  });
});

describe('custom types in the rules, requests and attendance', () => {
  it('a custom type counts for cover by its segments', async () => {
    const { code } = (await create({ name: 'Early', segments: [{ start: '06:00', end: '12:00' }] }))
      .body.shiftType;
    const emptyDay = async () => {
      const w = await week();
      return w.cover.find((c) => c.date === DAY && c.block === 'MORNING')!;
    };
    const before = (await emptyDay()).onFloor;
    await assign(trainerId, DAY, code);
    expect((await emptyDay()).onFloor).toBe(before + 1);
  });

  it('swap request with a custom entry: impact preview and approval move the entry intact', async () => {
    const { code } = (await create()).body.shiftType;
    await assign(trainerId, DAY, code);
    await assign(sanaId, DAY, 'MORNING');
    const sana = await loginAs(app, 'trainer', trainerEmail('Sana'));
    void sana;
    const made = await send(trainer, 'post', '/api/requests', {
      type: 'swap',
      date: DAY,
      swapWithId: sanaId,
      reason: 'family event',
    });
    expect(made.status).toBe(201);
    const id = made.body.request.id;
    expect((await owner.get(`/api/requests/${id}/preview`)).status).toBe(200);
    const res = await send(owner, 'post', `/api/requests/${id}/approve`, {});
    expect(res.status).toBe(200);
    const mine = await RosterEntry.findOne({ trainerId: sanaId, date: DAY });
    expect(mine).toMatchObject({ shiftCode: code });
    expect(mine!.segments.map((s) => `${s.start}-${s.end}`)).toEqual(['12:00-18:00']);
    expect((await RosterEntry.findOne({ trainerId, date: DAY }))!.shiftCode).toBe('MORNING');
  });

  it('day-off request on a custom entry turns it into Off', async () => {
    const { code } = (await create()).body.shiftType;
    await assign(trainerId, DAY, code);
    const made = await send(trainer, 'post', '/api/requests', {
      type: 'day_off',
      date: DAY,
      reason: 'appointment',
    });
    expect(made.status).toBe(201);
    expect(
      (await send(owner, 'post', `/api/requests/${made.body.request.id}/approve`, {})).status,
    ).toBe(200);
    expect((await RosterEntry.findOne({ trainerId, date: DAY }))!.shiftCode).toBe('OFF');
  });

  it('a scan works on an entry with a custom type, even after it is archived', async () => {
    const { code } = (await create({ name: 'Mid', segments: [{ start: '10:00', end: '14:00' }] }))
      .body.shiftType;
    await assign(trainerId, TODAY, code);
    await send(owner, 'delete', `/api/shift-types/${code}`);
    now = new Date(istInstant(TODAY, '10:00').getTime() + 5 * 60_000);
    const qr = makeQrPayload(env.SCAN_QR_SECRET, env.SCAN_LOCATION_ID);
    const res = await send(trainer, 'post', '/api/attendance/scan', { qr });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      shiftCode: code,
      attendance: { segment: 0, status: 'late', lateMinutes: 5, start: '10:00', end: '14:00' },
    });
  });
});

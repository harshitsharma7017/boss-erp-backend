import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { addDays, todayIst } from './domain/roster-rules';
import { AuditLog } from './models/audit-log';
import { RosterEntry } from './models/roster-entry';
import { ShiftType } from './models/shift-type';
import { createUser, loginAs } from './test/auth-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { createTrainer, seedRosterBasics, send } from './test/roster-helpers';

let app: Express;
beforeAll(async () => {
  await connectTestDb();
  await AuditLog.createCollection();
  await createUser('owner');
  await createUser('admin');
  await createUser('trainer');
  app = createApp({ env: testEnv() });
});
afterAll(closeTestDb);

const newMorning = [{ start: '05:30', end: '11:30' }];

describe('shift types (R-01)', () => {
  it('lists the four shift types for owner and admin', async () => {
    await seedRosterBasics();
    for (const role of ['owner', 'admin'] as const) {
      const res = await (await loginAs(app, role)).get('/api/shift-types');
      expect(res.status).toBe(200);
      expect(res.body.shiftTypes.map((t: { code: string }) => t.code)).toEqual([
        'MORNING',
        'EVENING',
        'SPLIT',
        'OFF',
      ]);
    }
  });

  it('without applyFrom, existing entries keep their times', async () => {
    await seedRosterBasics();
    const trainer = await createTrainer('Asha');
    const morning = (await ShiftType.findOne({ code: 'MORNING' }))!;
    await RosterEntry.create({
      trainerId: trainer.id,
      date: addDays(todayIst(), 3),
      shiftCode: 'MORNING',
      shiftTypeId: morning._id,
      segments: morning.segments,
    });
    const owner = await loginAs(app, 'owner');
    const res = await send(owner, 'put', '/api/shift-types/MORNING', { segments: newMorning });
    expect(res.status).toBe(200);
    expect(res.body.updatedEntries).toBe(0);
    expect(res.body.shiftType.segments).toEqual(newMorning);
    const entry = (await RosterEntry.findOne({}).lean())!;
    expect(entry.segments.map((s) => ({ start: s.start, end: s.end }))).toEqual([
      { start: '06:00', end: '12:00' },
    ]);
  });

  it('with applyFrom, only entries on or after the date change; CUSTOM is untouched; audited', async () => {
    await seedRosterBasics();
    const trainer = await createTrainer('Asha');
    const morning = (await ShiftType.findOne({ code: 'MORNING' }))!;
    const today = todayIst();
    const from = addDays(today, 7);
    const mk = (date: string, shiftCode: 'MORNING' | 'CUSTOM', typed: boolean) =>
      RosterEntry.create({
        trainerId: trainer.id,
        date,
        shiftCode,
        shiftTypeId: typed ? morning._id : null,
        segments: typed ? morning.segments : [{ start: '07:00', end: '09:00' }],
      });
    await mk(addDays(from, -1), 'MORNING', true); // before applyFrom
    await mk(from, 'MORNING', true);
    await mk(addDays(from, 1), 'CUSTOM', false);
    const owner = await loginAs(app, 'owner');
    const res = await send(owner, 'put', '/api/shift-types/MORNING', {
      segments: newMorning,
      applyFrom: from,
    });
    expect(res.status).toBe(200);
    expect(res.body.updatedEntries).toBe(1);
    const seg = async (date: string) =>
      (await RosterEntry.findOne({ date }).lean())!.segments.map((s) => `${s.start}-${s.end}`);
    expect(await seg(addDays(from, -1))).toEqual(['06:00-12:00']);
    expect(await seg(from)).toEqual(['05:30-11:30']);
    expect(await seg(addDays(from, 1))).toEqual(['07:00-09:00']);
    const log = await AuditLog.findOne({ action: 'shift_type.update' }).sort({ at: -1 }).lean();
    expect(log!.after).toMatchObject({ applyFrom: from, updatedEntries: 1 });
    expect(log!.before).toMatchObject({ code: 'MORNING' });
  });

  it('rejects applyFrom of today or the past, and wrong segment counts', async () => {
    await seedRosterBasics();
    const owner = await loginAs(app, 'owner');
    for (const applyFrom of [todayIst(), addDays(todayIst(), -3)]) {
      const res = await send(owner, 'put', '/api/shift-types/MORNING', {
        segments: newMorning,
        applyFrom,
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('apply_from_not_future');
    }
    const two = await send(owner, 'put', '/api/shift-types/MORNING', {
      segments: [...newMorning, { start: '13:00', end: '14:00' }],
    });
    expect(two.status).toBe(400);
    const overnight = await send(owner, 'put', '/api/shift-types/EVENING', {
      segments: [{ start: '22:00', end: '02:00' }],
    });
    expect(overnight.body.error.code).toBe('validation_error');
    const unknown = await send(owner, 'put', '/api/shift-types/NOPE', { segments: [] });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('shift_type_not_found');
    expect(await AuditLog.countDocuments({ action: 'shift_type.update' })).toBe(0);
  });

  it('is owner-only for writes (R-10) and needs a session and CSRF', async () => {
    await seedRosterBasics();
    const body = { segments: newMorning };
    expect(
      (await send(await loginAs(app, 'admin'), 'put', '/api/shift-types/MORNING', body)).status,
    ).toBe(403);
    const trainer = await loginAs(app, 'trainer');
    expect((await send(trainer, 'put', '/api/shift-types/MORNING', body)).status).toBe(403);
    expect((await trainer.get('/api/shift-types')).status).toBe(403);
    expect((await request(app).get('/api/shift-types')).status).toBe(401);
    const owner = await loginAs(app, 'owner');
    expect((await owner.put('/api/shift-types/MORNING').send(body)).status).toBe(403);
  });
});

describe('settings', () => {
  const settings = {
    blocks: {
      MORNING: { start: '05:00', end: '11:00' },
      EVENING: { start: '17:00', end: '22:00' },
    },
    graceMinutes: 10,
    coverRules: [
      { block: 'MORNING', dayType: 'WEEKDAY', requiredCount: 4 },
      { block: 'MORNING', dayType: 'SUNDAY', requiredCount: 3 },
      { block: 'EVENING', dayType: 'WEEKDAY', requiredCount: 3 },
      { block: 'EVENING', dayType: 'SUNDAY', requiredCount: 2 },
    ],
  };

  it('owner and admin read; owner writes in one transaction with an audit entry', async () => {
    await seedRosterBasics();
    const admin = await loginAs(app, 'admin');
    const read = await admin.get('/api/settings');
    expect(read.status).toBe(200);
    expect(read.body.settings.graceMinutes).toBe(0);
    expect(read.body.coverRules).toHaveLength(4);

    expect((await send(admin, 'put', '/api/settings', settings)).status).toBe(403);
    const owner = await loginAs(app, 'owner');
    const res = await send(owner, 'put', '/api/settings', settings);
    expect(res.status).toBe(200);
    expect(res.body.settings.blocks.MORNING).toEqual({ start: '05:00', end: '11:00' });
    expect(res.body.settings.graceMinutes).toBe(10);
    expect(
      res.body.coverRules.find(
        (r: { block: string; dayType: string }) => r.block === 'MORNING' && r.dayType === 'WEEKDAY',
      ).requiredCount,
    ).toBe(4);
    const log = await AuditLog.findOne({ action: 'settings.update' }).lean();
    expect(log!.before).toMatchObject({ settings: { graceMinutes: 0 } });
    expect(log!.after).toMatchObject({ settings: { graceMinutes: 10 } });
  });

  it('validates input', async () => {
    await seedRosterBasics();
    const owner = await loginAs(app, 'owner');
    const bad = [
      { ...settings, graceMinutes: 61 },
      { ...settings, coverRules: settings.coverRules.slice(1) },
      { ...settings, coverRules: settings.coverRules.map((r) => ({ ...r, requiredCount: 21 })) },
      { ...settings, blocks: { ...settings.blocks, MORNING: { start: '11:00', end: '05:00' } } },
    ];
    for (const b of bad) expect((await send(owner, 'put', '/api/settings', b)).status).toBe(400);
    expect(await AuditLog.countDocuments({ action: 'settings.update' })).toBe(0);
    expect((await request(app).get('/api/settings')).status).toBe(401);
    expect((await (await loginAs(app, 'trainer')).get('/api/settings')).status).toBe(403);
  });
});

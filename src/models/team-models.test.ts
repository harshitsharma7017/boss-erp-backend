import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeTestDb, connectTestDb } from '../test/helpers';
import { clearTeam, syncTeamIndexes } from '../test/team-helpers';
import { KpiTarget } from './kpi-target';
import { StaffTarget } from './staff-target';
import { StaffTask } from './staff-task';

beforeAll(async () => {
  await connectTestDb();
  await syncTeamIndexes();
});
afterAll(closeTestDb);
beforeEach(clearTeam);

const oid = () => new Types.ObjectId();
// Rows are built loosely so the tests can pass values the types forbid.
const kpi = (o: Record<string, unknown> = {}) =>
  new KpiTarget({ month: '2026-12', kpi: 'revenue', value: 1, updatedBy: oid(), ...o }).save();
const target = (o: Record<string, unknown> = {}) =>
  new StaffTarget({
    staffId: oid(),
    month: '2026-12',
    metric: 'memberships_sold',
    target: 10,
    createdBy: oid(),
    ...o,
  }).save();
const task = (o: Record<string, unknown> = {}) =>
  new StaffTask({
    title: 'Call renewals',
    assigneeId: oid(),
    createdBy: oid(),
    clientId: 'c1',
    ...o,
  }).save();

describe('kpi_targets (ANA-11)', () => {
  it('is unique on (month, kpi) and allows other months and KPIs', async () => {
    await kpi();
    await expect(kpi({ value: 5 })).rejects.toMatchObject({ code: 11000 });
    await kpi({ month: '2027-01' });
    await kpi({ kpi: 'new_members' });
    expect(await KpiTarget.countDocuments()).toBe(3);
  });
  it('rejects an unknown KPI, a bad month and a negative value', async () => {
    await expect(kpi({ kpi: 'profit' })).rejects.toThrow();
    await expect(kpi({ month: '2026-13' })).rejects.toThrow();
    await expect(kpi({ value: -1 })).rejects.toThrow();
  });
});

describe('staff_targets (ANA-14)', () => {
  it('is unique per staff, month, metric and label key', async () => {
    const staffId = oid();
    await target({ staffId });
    await expect(target({ staffId, target: 3 })).rejects.toMatchObject({ code: 11000 });
    await target({ staffId, metric: 'renewals_sold' });
    await target({ staffId, month: '2027-01' });
    await target({ staffId: oid() });
    expect(await StaffTarget.countDocuments()).toBe(4);
  });
  it('allows several custom targets in a month when their labels differ', async () => {
    const staffId = oid();
    const custom = (label: string) =>
      target({ staffId, metric: 'custom', label, labelKey: label.toLowerCase() });
    await custom('PT upsells');
    await custom('Referrals');
    await expect(custom('pt upsells')).rejects.toMatchObject({ code: 11000 });
  });
  it('defaults progress to 0 and rejects a zero target or an unknown metric', async () => {
    expect((await target()).manualProgress).toBe(0);
    await expect(target({ target: 0 })).rejects.toThrow();
    await expect(target({ metric: 'profit' })).rejects.toThrow();
  });
});

describe('staff_tasks (ANA-15)', () => {
  it('defaults to Plan with no due day and no done time', async () => {
    const t = await task();
    expect(t).toMatchObject({ status: 'plan', dueOn: null, doneAt: null, note: '' });
  });
  it('is idempotent on (createdBy, clientId)', async () => {
    const createdBy = oid();
    await task({ createdBy });
    await expect(task({ createdBy })).rejects.toMatchObject({ code: 11000 });
    await task({ createdBy, clientId: 'c2' });
    await task({ createdBy: oid() });
  });
  it('rejects a long title, a bad status and a bad due date', async () => {
    await expect(task({ title: 'x'.repeat(121), clientId: 'a' })).rejects.toThrow();
    await expect(task({ status: 'later', clientId: 'b' })).rejects.toThrow();
    await expect(task({ dueOn: '17/12/2026', clientId: 'c' })).rejects.toThrow();
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { BuddyProfile } from './models/buddy-profile';
import { User } from './models/user';
import { createUser, loginAs } from './test/auth-helpers';
import { createMember, seedProfile } from './test/buddy-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

const app = createApp({ env: testEnv() });
let admin: Awaited<ReturnType<typeof loginAs>>;
let member: Awaited<ReturnType<typeof loginAs>>;

beforeAll(async () => {
  await connectTestDb();
  await BuddyProfile.syncIndexes();
});
afterAll(closeTestDb);
beforeEach(async () => {
  await User.deleteMany({});
  await BuddyProfile.deleteMany({});
  await AuditLog.deleteMany({});
  await createUser('owner');
  await createUser('admin');
  await createUser('trainer');
  await createUser('member');
  admin = await loginAs(app, 'admin');
  member = await loginAs(app, 'member');
});

describe('member details (staff)', () => {
  it('GET /users carries memberDetails for managed members only', async () => {
    const m = await createMember('Asha', { gender: 'female', dob: '1990-01-02' });
    await seedProfile('Beta');
    const res = await admin.get('/api/users');
    const byId = new Map(res.body.users.map((u: { id: string }) => [u.id, u]));
    expect((byId.get(m.id) as { memberDetails: unknown }).memberDetails).toEqual({
      gender: 'female',
      dateOfBirth: '1990-01-02',
      womenOnlyVerified: false,
      buddyRestricted: false,
      buddyOptedIn: false,
      feedRestrictedAt: null,
    });
    const beta = res.body.users.find((u: { firstName: string }) => u.firstName === 'Beta');
    expect(beta.memberDetails.buddyOptedIn).toBe(true);
    const trainer = res.body.users.find((u: { role: string }) => u.role === 'trainer');
    expect(trainer.memberDetails).toBeNull();
  });

  it('exposes feedRestrictedAt as an ISO string once paused', async () => {
    const m = await createMember('Asha', { gender: null, dob: null });
    const at = new Date('2026-12-01T10:00:00.000Z');
    await User.updateOne({ _id: m.id }, { $set: { feedRestrictedAt: at } });
    const res = await admin.get('/api/users');
    const row = res.body.users.find((u: { id: string }) => u.id === m.id);
    expect(row.memberDetails.feedRestrictedAt).toBe(at.toISOString());
  });

  it('PATCH updates gender and DOB, audits field names only', async () => {
    const m = await createMember('Asha', { gender: null, dob: null });
    const res = await send(admin, 'patch', `/api/users/${m.id}/member-details`, {
      gender: 'female',
      dateOfBirth: '1991-03-04',
    });
    expect(res.status).toBe(200);
    expect(res.body.user.memberDetails).toMatchObject({
      gender: 'female',
      dateOfBirth: '1991-03-04',
    });
    const log = await AuditLog.findOne({ action: 'user.update_member_details' }).lean();
    expect(log!.after).toEqual({ genderChanged: true, dateOfBirthChanged: true });
    expect(JSON.stringify(log)).not.toContain('1991');
  });

  it('PATCH validates, rejects non-members and unknown ids', async () => {
    const m = await createMember('Asha');
    const trainer = await User.findOne({ role: 'trainer' });
    expect((await send(admin, 'patch', `/api/users/${m.id}/member-details`, {})).status).toBe(400);
    const res = await send(admin, 'patch', `/api/users/${trainer!.id}/member-details`, {
      gender: 'male',
    });
    expect([res.status, res.body.error.code]).toEqual([400, 'not_a_member']);
    expect(
      (
        await send(admin, 'patch', '/api/users/64b000000000000000000000/member-details', {
          gender: 'male',
        })
      ).status,
    ).toBe(404);
    expect(
      (await send(member, 'patch', `/api/users/${m.id}/member-details`, { gender: 'male' })).status,
    ).toBe(403);
  });

  it('a DOB under 18 removes the member from Gym Buddy', async () => {
    const m = await seedProfile('Asha');
    const res = await send(admin, 'patch', `/api/users/${m.id}/member-details`, {
      dateOfBirth: '2015-01-01',
    });
    expect(res.status).toBe(200);
    expect(await BuddyProfile.countDocuments({ memberId: m._id })).toBe(0);
  });

  it('verification needs a female member; unverify and gender change turn women-only off', async () => {
    const man = await createMember('Raj', { gender: 'male' });
    const bad = await send(admin, 'post', `/api/users/${man.id}/women-only-verification`);
    expect([bad.status, bad.body.error.code]).toEqual([409, 'gender_not_female']);

    const w = await seedProfile('Asha', { womenOnly: true }, { gender: 'female' });
    const ok = await send(admin, 'post', `/api/users/${w.id}/women-only-verification`);
    expect(ok.body.user.memberDetails.womenOnlyVerified).toBe(true);
    const un = await send(admin, 'delete', `/api/users/${w.id}/women-only-verification`);
    expect(un.body.user.memberDetails.womenOnlyVerified).toBe(false);
    expect((await BuddyProfile.findOne({ memberId: w._id }))!.womenOnly).toBe(false);

    await send(admin, 'post', `/api/users/${w.id}/women-only-verification`);
    await BuddyProfile.updateOne({ memberId: w._id }, { womenOnly: true });
    await send(admin, 'patch', `/api/users/${w.id}/member-details`, { gender: 'male' });
    const after = await User.findById(w._id);
    expect(after!.womenOnlyVerifiedAt).toBeNull();
    expect((await BuddyProfile.findOne({ memberId: w._id }))!.womenOnly).toBe(false);
    const actions = (await AuditLog.find({}).lean()).map((l) => l.action);
    expect(actions).toEqual(
      expect.arrayContaining(['user.verify_women_only', 'user.unverify_women_only']),
    );
  });
});

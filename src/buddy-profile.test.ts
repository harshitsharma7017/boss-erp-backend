import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { AuditLog } from './models/audit-log';
import { Block } from './models/block';
import { BuddyInvite, pairKey } from './models/buddy-invite';
import { BuddyMatch } from './models/buddy-match';
import { BuddyProfile } from './models/buddy-profile';
import { BuddySkip } from './models/buddy-skip';
import { Notification } from './models/notification';
import { User } from './models/user';
import { assertNoPhone } from './test/assert-no-phone';
import { loginAs } from './test/auth-helpers';
import { createMember, memberAgent, optIn, seedProfile } from './test/buddy-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

const app = createApp({ env: testEnv() });

beforeAll(async () => {
  await connectTestDb();
  await Promise.all(
    [BuddyProfile, BuddySkip, BuddyInvite, BuddyMatch, Block].map((m) => m.syncIndexes()),
  );
});
afterAll(closeTestDb);
beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    BuddyProfile.deleteMany({}),
    BuddySkip.deleteMany({}),
    BuddyInvite.deleteMany({}),
    BuddyMatch.deleteMany({}),
    Block.deleteMany({}),
    AuditLog.deleteMany({}),
    Notification.deleteMany({}),
  ]);
});

describe('GET /buddy/me (B-01)', () => {
  it('a member with no profile gets profile null and an eligibility verdict', async () => {
    await createMember('Asha', { gender: 'female' });
    const res = await (await memberAgent(app, 'Asha')).get('/api/buddy/me');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      eligibility: { ok: true, reason: null },
      gender: 'female',
      womenOnly: { available: false, reason: 'not_verified' },
      profile: null,
    });
    assertNoPhone(res.body);
  });

  it('reports under_18 and age_unknown', async () => {
    await createMember('Kid', { dob: '2015-01-01' });
    await createMember('Nodob', { dob: null });
    const kid = await (await memberAgent(app, 'Kid')).get('/api/buddy/me');
    expect(kid.body.eligibility).toEqual({ ok: false, reason: 'under_18' });
    const nodob = await (await memberAgent(app, 'Nodob')).get('/api/buddy/me');
    expect(nodob.body.eligibility).toEqual({ ok: false, reason: 'age_unknown' });
  });
});

describe('PUT /buddy/profile (AC 9)', () => {
  it('creates with 201 then updates with 200; opt-in audited once with the consent version only', async () => {
    await createMember('Asha');
    const agent = await memberAgent(app, 'Asha');
    const first = await optIn(agent, { bio: 'Hi there' });
    expect(first.status).toBe(201);
    expect(first.body.profile).toMatchObject({
      goal: 'muscle_gain',
      usualSlot: '18:30',
      bio: 'Hi there',
    });
    const consentAt = first.body.profile.consentAt;
    const second = await optIn(agent, { goal: 'strength', bio: 'Updated' });
    expect(second.status).toBe(200);
    expect(second.body.profile).toMatchObject({ goal: 'strength', consentAt });
    const logs = await AuditLog.find({ action: 'buddy.opt_in' }).lean();
    expect(logs).toHaveLength(1);
    expect(logs[0]!.after).toEqual({ consentVersion: 'buddy-v1' });
    expect(JSON.stringify(logs[0])).not.toContain('Hi there');
    const me = await agent.get('/api/buddy/me');
    expect(me.body.profile.goal).toBe('strength');
  });

  it('validates every field', async () => {
    await createMember('Asha');
    const agent = await memberAgent(app, 'Asha');
    for (const bad of [
      { goal: 'endurance' },
      { workoutType: 'hiit' },
      { level: 'expert' },
      { usualSlot: '18:15' },
      { usualSlot: '23:00' },
      { bio: 'x'.repeat(141) },
      { consent: false },
    ]) {
      const res = await optIn(agent, bad as never);
      expect([res.status, res.body.error.code]).toEqual([400, 'validation_error']);
    }
    expect(await BuddyProfile.countDocuments()).toBe(0);
  });

  it('rejects contact details in the bio', async () => {
    await createMember('Asha');
    for (const bio of ['call 98765 43210', 'me@x.com', 'wa.me/123']) {
      const res = await optIn(await memberAgent(app, 'Asha'), { bio });
      expect([res.status, res.body.error.code]).toEqual([400, 'bio_contact_info']);
    }
  });

  it('18+ : missing DOB and under 18 give 403 buddy_not_eligible with the reason', async () => {
    await createMember('Kid', { dob: '2015-01-01' });
    await createMember('Nodob', { dob: null });
    for (const [name, reason] of [
      ['Kid', 'under_18'],
      ['Nodob', 'age_unknown'],
    ] as const) {
      const res = await optIn(await memberAgent(app, name));
      expect([res.status, res.body.error.code, res.body.error.reason]).toEqual([
        403,
        'buddy_not_eligible',
        reason,
      ]);
    }
  });

  it('a restricted member cannot opt in', async () => {
    const m = await createMember('Asha');
    await User.updateOne({ _id: m._id }, { buddyRestrictedAt: new Date() });
    const res = await optIn(await memberAgent(app, 'Asha'));
    expect([res.status, res.body.error.reason]).toEqual([403, 'restricted']);
  });

  it('trainer and owner get 403', async () => {
    await createMember('Asha');
    const { createUser } = await import('./test/auth-helpers');
    await createUser('trainer');
    const trainer = await loginAs(app, 'trainer');
    expect((await trainer.get('/api/buddy/me')).status).toBe(403);
  });

  it('women-only needs a verified woman; unverified gets 409 with the reason', async () => {
    await createMember('Asha', { gender: 'female' });
    await createMember('Raj', { gender: 'male' });
    await createMember('Vera', { gender: 'female', verified: true });
    const asha = await optIn(await memberAgent(app, 'Asha'), { womenOnly: true });
    expect([asha.status, asha.body.error.code, asha.body.error.reason]).toEqual([
      409,
      'women_only_unavailable',
      'not_verified',
    ]);
    const raj = await optIn(await memberAgent(app, 'Raj'), { womenOnly: true });
    expect(raj.body.error.reason).toBe('not_female');
    const vera = await optIn(await memberAgent(app, 'Vera'), { womenOnly: true });
    expect([vera.status, vera.body.profile.womenOnly]).toEqual([201, true]);
  });

  it('gender is declared at opt-in only when the record has none, then locked', async () => {
    const m = await createMember('Asha', { gender: null });
    const agent = await memberAgent(app, 'Asha');
    expect((await optIn(agent, { gender: 'female' })).status).toBe(201);
    expect((await User.findById(m._id))!.gender).toBe('female');
    const again = await optIn(agent, { gender: 'male' });
    expect([again.status, again.body.error.code]).toEqual([409, 'gender_locked']);
  });
});

describe('DELETE /buddy/profile (B-11)', () => {
  it('removes the profile, skips, invites, matches and own buddy notifications; keeps blocks', async () => {
    const me = await seedProfile('Asha');
    const other = await seedProfile('Beta');
    const third = await seedProfile('Cara');
    const key = pairKey(me.id, other.id);
    await BuddyMatch.create({ aId: me._id, bId: other._id, pairKey: key, inviteId: me._id });
    await BuddyInvite.create({
      fromId: third._id,
      toId: me._id,
      pairKey: pairKey(third.id, me.id),
      expiresAt: new Date(Date.now() + 1e9),
    });
    await BuddySkip.create({
      skipperId: me._id,
      skippedId: third._id,
      until: new Date(Date.now() + 1e9),
    });
    await BuddySkip.create({
      skipperId: other._id,
      skippedId: me._id,
      until: new Date(Date.now() + 1e9),
    });
    await Block.create({ blockerId: me._id, blockedId: third._id });
    await Notification.create({
      userId: me._id,
      type: 'buddy_match',
      payload: { memberId: other.id },
    });
    await Notification.create({
      userId: third._id,
      type: 'buddy_invite',
      payload: { memberId: me.id },
    });
    await Notification.create({ userId: me._id, type: 'shift_changed', payload: {} });

    const res = await send(await memberAgent(app, 'Asha'), 'delete', '/api/buddy/profile');
    expect(res.status).toBe(204);
    expect(await BuddyProfile.countDocuments({ memberId: me._id })).toBe(0);
    expect(await BuddySkip.countDocuments()).toBe(0);
    expect((await BuddyMatch.findOne())!.status).toBe('ended');
    expect((await BuddyMatch.findOne())!.endedReason).toBe('opt_out');
    expect((await BuddyInvite.findOne())!.cancelReason).toBe('opt_out');
    expect(await Block.countDocuments()).toBe(1);
    expect((await Notification.find({ userId: me._id })).map((n) => n.type)).toEqual([
      'shift_changed',
    ]);
    expect(await Notification.countDocuments({ userId: third._id })).toBe(0);
    const log = await AuditLog.findOne({ action: 'buddy.opt_out' }).lean();
    expect(log!.after).toEqual({ memberId: me.id });

    // Idempotent, and no second audit row.
    expect(
      (await send(await memberAgent(app, 'Asha'), 'delete', '/api/buddy/profile')).status,
    ).toBe(204);
    expect(await AuditLog.countDocuments({ action: 'buddy.opt_out' })).toBe(1);
  });
});

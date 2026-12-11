import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { Block } from './models/block';
import { BuddySkip } from './models/buddy-skip';
import { User } from './models/user';
import { assertNoPhone } from './test/assert-no-phone';
import {
  clearBuddy,
  memberAgent,
  seedProfile,
  syncBuddyIndexes,
  testClock,
} from './test/buddy-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { send } from './test/roster-helpers';

const clock = testClock(new Date('2026-12-11T10:00:00Z'));
const app = createApp({ env: testEnv(), clock });

beforeAll(async () => {
  await connectTestDb();
  await syncBuddyIndexes();
});
afterAll(closeTestDb);
beforeEach(async () => {
  clock.set(new Date('2026-12-11T10:00:00Z'));
  await clearBuddy();
});

const top = async (name: string) => (await memberAgent(app, name)).get('/api/buddy/top-match');

describe('GET /buddy/top-match (B-02)', () => {
  it('Aarav and Kabir are each other top match with PRD reasons and exact FR-B6 keys', async () => {
    const aarav = await seedProfile('Aarav');
    const kabir = await seedProfile('Kabir');
    await seedProfile('Rohan', { usualSlot: '07:00', goal: 'strength', workoutType: 'cardio' });
    const res = await top('Aarav');
    expect(res.status).toBe(200);
    expect(res.body.remaining).toBe(0);
    const c = res.body.candidate;
    expect(Object.keys(c).sort()).toEqual(['goal', 'member', 'reasons', 'score', 'usualSlot']);
    expect(c.member).toEqual({ id: kabir.id, firstName: 'Kabir', role: 'member' });
    expect(c.score).toBe(100);
    expect(c.reasons.map((r: { text: string }) => r.text)).toEqual([
      'Same 6:30 PM slot',
      'Same goal: muscle gain',
      'Similar level',
      'Same workout type: weights',
    ]);
    expect((await top('Kabir')).body.candidate.member.id).toBe(aarav.id);
    assertNoPhone(res.body);
    expect(JSON.stringify(res.body)).not.toMatch(/email|lastName|dateOfBirth|gender/);
  });

  it('no profile gives 409 not_opted_in and nobody sees a member without a profile (B-01)', async () => {
    await seedProfile('Aarav');
    const { createMember } = await import('./test/buddy-helpers');
    await createMember('Ghost');
    const res = await top('Ghost');
    expect([res.status, res.body.error.code]).toEqual([409, 'not_opted_in']);
    expect((await top('Aarav')).body).toEqual({ candidate: null, remaining: 0 });
  });

  it('ineligible and suspended members are not in the pool', async () => {
    await seedProfile('Aarav');
    await seedProfile('Kid', {}, { dob: '2015-01-01' });
    const s = await seedProfile('Sus');
    await User.updateOne({ _id: s._id }, { status: 'suspended' });
    expect((await top('Aarav')).body.candidate).toBeNull();
  });

  it('counts remaining candidates', async () => {
    await seedProfile('Aarav');
    await seedProfile('B1');
    await seedProfile('B2', { level: 'beginner' });
    const res = await top('Aarav');
    expect(res.body.remaining).toBe(1);
    expect(res.body.candidate.member.firstName).toBe('B1');
  });

  it('blocks hide both people from each other', async () => {
    const a = await seedProfile('Aarav');
    const k = await seedProfile('Kabir');
    await Block.create({ blockerId: a._id, blockedId: k._id });
    expect((await top('Aarav')).body.candidate).toBeNull();
    expect((await top('Kabir')).body.candidate).toBeNull();
  });
});

describe('women-only pool (B-07)', () => {
  it('Diya sees only Meera; Aarav never sees Diya or Meera', async () => {
    await seedProfile('Aarav');
    await seedProfile(
      'Diya',
      { womenOnly: true, usualSlot: '06:30' },
      { gender: 'female', verified: true },
    );
    await seedProfile(
      'Meera',
      { womenOnly: true, usualSlot: '06:30' },
      { gender: 'female', verified: true },
    );
    await seedProfile('Rohan', { usualSlot: '06:30' });
    await seedProfile('Riya', { usualSlot: '06:30' }, { gender: 'female' });
    expect((await top('Diya')).body.candidate.member.firstName).toBe('Meera');
    expect((await top('Diya')).body.remaining).toBe(0);
    const aarav = await top('Aarav');
    expect(aarav.body.candidate.member.firstName).not.toMatch(/Diya|Meera/);
    const rohan = await top('Rohan');
    expect(rohan.body.candidate.member.firstName).toBe('Riya');
    expect(rohan.body.remaining).toBe(1); // Aarav, never the women-only pool
  });

  it('an unverified woman with womenOnly set on her profile is not shown to women-only members', async () => {
    await seedProfile('Diya', { womenOnly: true }, { gender: 'female', verified: true });
    await seedProfile('Fake', { womenOnly: true }, { gender: 'female', verified: false });
    expect((await top('Diya')).body.candidate).toBeNull();
  });
});

describe('POST /buddy/skip (B-10)', () => {
  it('hides the member for 30 days, then they return', async () => {
    await seedProfile('Aarav');
    const k = await seedProfile('Kabir');
    const agent = await memberAgent(app, 'Aarav');
    expect((await send(agent, 'post', '/api/buddy/skip', { memberId: k.id })).status).toBe(204);
    expect((await agent.get('/api/buddy/top-match')).body.candidate).toBeNull();
    expect((await top('Kabir')).body.candidate.member.firstName).toBe('Aarav');
    clock.advance(30 * 86_400_000 - 60_000);
    expect((await agent.get('/api/buddy/top-match')).body.candidate).toBeNull();
    clock.advance(2 * 60_000);
    expect((await agent.get('/api/buddy/top-match')).body.candidate.member.id).toBe(k.id);
  });

  it('rejects skipping yourself and unknown members', async () => {
    const a = await seedProfile('Aarav');
    const agent = await memberAgent(app, 'Aarav');
    const self = await send(agent, 'post', '/api/buddy/skip', { memberId: a.id });
    expect([self.status, self.body.error.code]).toEqual([400, 'skip_self']);
    const none = await send(agent, 'post', '/api/buddy/skip', {
      memberId: '64b000000000000000000000',
    });
    expect([none.status, none.body.error.code]).toEqual([404, 'member_not_found']);
    expect((await send(agent, 'post', '/api/buddy/skip', {})).status).toBe(400);
    expect((await send(agent, 'post', '/api/buddy/skip', { memberId: 'x' })).status).toBe(404);
  });

  it('skipping twice keeps one row', async () => {
    await seedProfile('Aarav');
    const k = await seedProfile('Kabir');
    const agent = await memberAgent(app, 'Aarav');
    await send(agent, 'post', '/api/buddy/skip', { memberId: k.id });
    await send(agent, 'post', '/api/buddy/skip', { memberId: k.id });
    expect(await BuddySkip.countDocuments()).toBe(1);
  });
});

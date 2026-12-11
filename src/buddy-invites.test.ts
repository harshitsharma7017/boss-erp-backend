import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app';
import { renderPushText } from './domain/notifications/render';
import { Block } from './models/block';
import { BuddyInvite } from './models/buddy-invite';
import { BuddyMatch } from './models/buddy-match';
import { Notification } from './models/notification';
import { assertNoPhone } from './test/assert-no-phone';
import {
  clearBuddy,
  memberAgent,
  seedProfile,
  syncBuddyIndexes,
  testClock,
} from './test/buddy-helpers';
import { closeTestDb, connectTestDb, testEnv } from './test/helpers';
import { RecordingJobQueue } from './test/recording-queue';
import { send } from './test/roster-helpers';

const START = new Date('2026-12-11T10:00:00Z');
const clock = testClock(START);
const queue = new RecordingJobQueue();
const app = createApp({ env: testEnv(), clock, queue });

beforeAll(async () => {
  await connectTestDb();
  await syncBuddyIndexes();
});
afterAll(closeTestDb);
beforeEach(async () => {
  clock.set(START);
  queue.pushes.length = 0;
  await clearBuddy();
});

async function pair() {
  const a = await seedProfile('Aarav');
  const k = await seedProfile('Kabir');
  return { a, k, aa: await memberAgent(app, 'Aarav'), ka: await memberAgent(app, 'Kabir') };
}
const invite = (agent: Awaited<ReturnType<typeof memberAgent>>, memberId: string) =>
  send(agent, 'post', '/api/buddy/invites', { memberId });

describe('POST /buddy/invites (B-03)', () => {
  it('creates an invite, notifies the invitee and enqueues a push', async () => {
    const { a, k, aa, ka } = await pair();
    const res = await invite(aa, k.id);
    expect(res.status).toBe(201);
    expect(res.body.invite).toMatchObject({
      direction: 'sent',
      status: 'pending',
      member: { id: k.id, firstName: 'Kabir', role: 'member' },
      usualSlot: '18:30',
      goal: 'muscle_gain',
    });
    expect(Object.keys(res.body.invite).sort()).toEqual([
      'createdAt',
      'direction',
      'expiresAt',
      'goal',
      'id',
      'member',
      'reasons',
      'status',
      'usualSlot',
    ]);
    const n = await Notification.find({ userId: k._id });
    expect(n).toHaveLength(1);
    expect(n[0]).toMatchObject({
      type: 'buddy_invite',
      payload: { inviteId: res.body.invite.id, memberId: a.id, firstName: 'Aarav' },
    });
    expect(queue.pushes).toEqual([n[0]!.id]);
    expect(renderPushText('buddy_invite', n[0]!.payload)).toMatchObject({
      title: 'New training invite',
      body: 'Aarav wants to train with you.',
      url: '/member/buddy/invites',
    });

    const inbox = await ka.get('/api/buddy/invites');
    expect(inbox.body.received).toHaveLength(1);
    expect(inbox.body.received[0]).toMatchObject({
      direction: 'received',
      member: { firstName: 'Aarav' },
    });
    expect(inbox.body.sent).toEqual([]);
    expect((await aa.get('/api/buddy/invites')).body.sent).toHaveLength(1);
    const feed = await ka.get('/api/notifications');
    expect(feed.body.items[0]).toMatchObject({ type: 'buddy_invite' });
    assertNoPhone(inbox.body);
  });

  it('duplicate gives 409 invite_pending; unknown, self, low-score and blocked give candidate_unavailable', async () => {
    const { a, k, aa } = await pair();
    await invite(aa, k.id);
    const dup = await invite(aa, k.id);
    expect([dup.status, dup.body.error.code]).toEqual([409, 'invite_pending']);
    const low = await seedProfile('Far', {
      usualSlot: '06:00',
      goal: 'fat_loss',
      workoutType: 'yoga',
    });
    expect((await invite(aa, low.id)).body.error.code).toBe('candidate_unavailable');
    expect((await invite(aa, a.id)).body.error.code).toBe('candidate_unavailable');
    expect((await invite(aa, 'nope')).body.error.code).toBe('candidate_unavailable');
    const c = await seedProfile('Cara');
    await Block.create({ blockerId: c._id, blockedId: a._id });
    const blocked = await invite(aa, c.id);
    expect([blocked.status, blocked.body.error.code]).toEqual([409, 'candidate_unavailable']);
  });

  it('not opted in gives 409 not_opted_in', async () => {
    const { k } = await pair();
    const { createMember } = await import('./test/buddy-helpers');
    await createMember('Ghost');
    const res = await invite(await memberAgent(app, 'Ghost'), k.id);
    expect([res.status, res.body.error.code]).toEqual([409, 'not_opted_in']);
  });

  it('allows 10 invites per rolling 24 h, the 11th gives 429 invite_limit, and it resets', async () => {
    const aa = await (async () => {
      await seedProfile('Aarav');
      return memberAgent(app, 'Aarav');
    })();
    const targets = [];
    for (let i = 0; i < 11; i++) targets.push(await seedProfile(`T${i}`));
    for (let i = 0; i < 10; i++) expect((await invite(aa, targets[i]!.id)).status).toBe(201);
    const over = await invite(aa, targets[10]!.id);
    expect([over.status, over.body.error.code]).toEqual([429, 'invite_limit']);
    clock.advance(24 * 3600_000 + 1000);
    expect((await invite(aa, targets[10]!.id)).status).toBe(201);
  });

  it('cooldown: after a decline the inviter cannot invite that member for 30 days', async () => {
    const { k, a, aa, ka } = await pair();
    const sent = await invite(aa, k.id);
    expect(
      (await send(ka, 'post', `/api/buddy/invites/${sent.body.invite.id}/decline`)).status,
    ).toBe(204);
    // Decline is silent: no notification for the inviter.
    expect(await Notification.countDocuments({ userId: a._id })).toBe(0);
    // Both are hidden from each other's discovery, and the invite is refused.
    expect((await aa.get('/api/buddy/top-match')).body.candidate).toBeNull();
    expect((await ka.get('/api/buddy/top-match')).body.candidate).toBeNull();
    expect((await invite(aa, k.id)).body.error.code).toBe('invite_cooldown');
    clock.advance(31 * 86_400_000);
    expect((await invite(aa, k.id)).status).toBe(201);
  });

  it('an unswept expired invite does not block a new one', async () => {
    const { k, aa } = await pair();
    await invite(aa, k.id);
    clock.advance(8 * 86_400_000);
    expect((await aa.get('/api/buddy/invites')).body.sent).toEqual([]);
    expect((await invite(aa, k.id)).status).toBe(201);
    expect(await BuddyInvite.countDocuments({ status: 'expired' })).toBe(1);
  });

  it('a reverse invite becomes an instant match and both get buddy_match', async () => {
    const { a, k, aa, ka } = await pair();
    await invite(aa, k.id);
    queue.pushes.length = 0;
    const res = await invite(ka, a.id);
    expect(res.status).toBe(201);
    expect(res.body.autoMatched).toBe(true);
    expect(res.body.match).toMatchObject({ partner: { firstName: 'Aarav' }, celebrate: false });
    expect(await BuddyMatch.countDocuments({ status: 'active' })).toBe(1);
    expect(await BuddyInvite.countDocuments({ status: 'pending' })).toBe(0);
    expect(
      (await Notification.find({ type: 'buddy_match' })).map((n) => String(n.userId)).sort(),
    ).toEqual([a.id, k.id].sort());
    expect(queue.pushes).toHaveLength(2);
    expect((await invite(aa, k.id)).body.error.code).toBe('already_matched');
  });
});

describe('accept, decline, withdraw (B-04)', () => {
  it('accept creates one match; inviter celebrates, accepter does not; /seen clears it', async () => {
    const { a, k, aa, ka } = await pair();
    const sent = await invite(aa, k.id);
    queue.pushes.length = 0;
    const res = await send(ka, 'post', `/api/buddy/invites/${sent.body.invite.id}/accept`);
    expect(res.status).toBe(200);
    expect(res.body.match).toMatchObject({
      partner: { id: a.id, firstName: 'Aarav' },
      level: 'intermediate',
      workoutType: 'weights',
      celebrate: false,
      nextBooking: null,
    });
    const n = await Notification.find({ userId: a._id, type: 'buddy_match' });
    expect(n).toHaveLength(1);
    expect(renderPushText('buddy_match', n[0]!.payload)).toMatchObject({
      title: "It's a match",
      body: 'You and Kabir can now book a session.',
      url: `/member/buddy/matches/${res.body.match.id}`,
    });
    expect(queue.pushes).toEqual([n[0]!.id]);
    // The invitee's now-stale invite notification is gone.
    expect(await Notification.countDocuments({ userId: k._id, type: 'buddy_invite' })).toBe(0);

    const mine = await aa.get('/api/buddy/matches');
    expect(mine.body.matches).toHaveLength(1);
    expect(mine.body.matches[0].celebrate).toBe(true);
    expect(
      (await send(aa, 'post', `/api/buddy/matches/${mine.body.matches[0].id}/seen`)).status,
    ).toBe(204);
    expect((await aa.get('/api/buddy/matches')).body.matches[0].celebrate).toBe(false);
    expect((await ka.get('/api/buddy/matches')).body.matches[0].celebrate).toBe(false);
    assertNoPhone(mine.body);
    expect(JSON.stringify(mine.body)).not.toMatch(/email|lastName|dateOfBirth|gender/);
    // Matched members drop out of discovery.
    expect((await aa.get('/api/buddy/top-match')).body.candidate).toBeNull();
  });

  it('a concurrent double accept gives one 200 and one 409', async () => {
    const { k, aa, ka } = await pair();
    const sent = await invite(aa, k.id);
    const url = `/api/buddy/invites/${sent.body.invite.id}/accept`;
    const [r1, r2] = await Promise.all([send(ka, 'post', url), send(ka, 'post', url)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect(await BuddyMatch.countDocuments({ status: 'active' })).toBe(1);
  });

  it('only the invitee accepts; unknown, expired and answered invites fail', async () => {
    const { k, aa, ka } = await pair();
    const sent = await invite(aa, k.id);
    const url = `/api/buddy/invites/${sent.body.invite.id}`;
    expect((await send(aa, 'post', `${url}/accept`)).status).toBe(404);
    expect(
      (await send(ka, 'post', '/api/buddy/invites/64b000000000000000000000/accept')).body.error
        .code,
    ).toBe('invite_not_found');
    expect((await send(ka, 'post', `${url}/cancel`)).status).toBe(404);
    clock.advance(8 * 86_400_000);
    const late = await send(ka, 'post', `${url}/accept`);
    expect([late.status, late.body.error.code]).toEqual([409, 'invite_not_pending']);
  });

  it('accept after a block gives 409 candidate_unavailable', async () => {
    const { a, k, aa, ka } = await pair();
    const sent = await invite(aa, k.id);
    await Block.create({ blockerId: a._id, blockedId: k._id });
    const res = await send(ka, 'post', `/api/buddy/invites/${sent.body.invite.id}/accept`);
    expect([res.status, res.body.error.code]).toEqual([409, 'candidate_unavailable']);
  });

  it('withdraw cancels silently and removes the invitee notification', async () => {
    const { k, a, aa, ka } = await pair();
    const sent = await invite(aa, k.id);
    expect(
      (await send(aa, 'post', `/api/buddy/invites/${sent.body.invite.id}/cancel`)).status,
    ).toBe(204);
    expect((await BuddyInvite.findById(sent.body.invite.id))!.cancelReason).toBe('withdrawn');
    expect(await Notification.countDocuments({ userId: k._id })).toBe(0);
    expect(await Notification.countDocuments({ userId: a._id })).toBe(0);
    expect((await ka.get('/api/buddy/invites')).body.received).toEqual([]);
    const again = await send(aa, 'post', `/api/buddy/invites/${sent.body.invite.id}/cancel`);
    expect([again.status, again.body.error.code]).toEqual([409, 'invite_not_pending']);
    // The inviter may invite again right after a withdrawal.
    expect((await invite(aa, k.id)).status).toBe(201);
  });

  it('seen on someone else match gives 404', async () => {
    const { k, aa, ka } = await pair();
    const sent = await invite(aa, k.id);
    const m = await send(ka, 'post', `/api/buddy/invites/${sent.body.invite.id}/accept`);
    await seedProfile('Cara');
    const cara = await memberAgent(app, 'Cara');
    const res = await send(cara, 'post', `/api/buddy/matches/${m.body.match.id}/seen`);
    expect([res.status, res.body.error.code]).toEqual([404, 'match_not_found']);
  });
});

describe('writer rate limit', () => {
  it('61 writes in a minute from one member get 429 rate_limited', async () => {
    await seedProfile('Aarav');
    const aa = await memberAgent(app, 'Aarav');
    let last = 0;
    for (let i = 0; i < 61; i++) {
      last = (await send(aa, 'post', '/api/buddy/skip', { memberId: '64b000000000000000000000' }))
        .status;
    }
    expect(last).toBe(429);
  });
});

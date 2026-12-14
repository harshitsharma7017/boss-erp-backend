import { randomUUID } from 'node:crypto';
import type request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { istInstant } from './domain/attendance';
import { addDays } from './domain/roster-rules';
import { CheckIn } from './models/check-in';
import { CheckInStats } from './models/check-in-stats';
import { GymEventModel } from './models/event';
import { Story } from './models/story';
import { User } from './models/user';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, loginAs } from './test/auth-helpers';
import { createMember, memberAgent } from './test/buddy-helpers';
import { seedCheckIns, syncCheckInIndexes } from './test/checkin-helpers';
import { feedApp, makeJpeg, uploadImage } from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';
import { send } from './test/roster-helpers';

type Agent = ReturnType<typeof request.agent>;
const TODAY = '2026-12-14';
let now = istInstant(TODAY, '10:00');
let ctx: Awaited<ReturnType<typeof feedApp>>;
let admin: Agent;
let aarav: Agent;
let aaravId: string;

const dashboard = async (agent = aarav) => {
  const res = await agent.get('/api/members/me/dashboard');
  expect(res.status).toBe(200);
  assertNoPersonalData(res.body);
  return res.body;
};
const event = (title: string, date: string) =>
  send(admin, 'post', '/api/admin/events', {
    clientId: randomUUID(),
    title,
    date,
    startTime: '06:00',
    endTime: '07:00',
    location: 'Boss Gandhipark',
  });

beforeAll(async () => {
  await connectTestDb();
  await syncCheckInIndexes();
  ctx = await feedApp({ clock: () => now });
  await createUser('admin');
  aaravId = (await createMember('Aarav')).id;
  await createMember('Kabir');
  admin = await loginAs(ctx.app, 'admin');
  aarav = await memberAgent(ctx.app, 'Aarav');
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  now = istInstant(TODAY, '10:00');
  await CheckIn.deleteMany({});
  await CheckInStats.deleteMany({});
  await GymEventModel.deleteMany({});
  await Story.deleteMany({});
});

describe('GET /api/members/me/dashboard', () => {
  it('H-03: a new member gets real empty states', async () => {
    expect(await dashboard()).toEqual({
      today: TODAY,
      streak: {
        state: 'none',
        current: 0,
        best: 0,
        checkedInToday: false,
        lastCheckInDate: null,
        restDaysLeft: null,
      },
      rank: { status: 'unranked', rank: null, rankedCount: null, visits: 0, windowDays: 30 },
      events: [],
      community: { eligible: true, reason: null, challenge: null },
    });
  });

  it('H-02: streak, rank and the next three events match the database', async () => {
    const kabirId = (await User.findOne({ firstName: 'Kabir' }))!.id;
    await seedCheckIns(
      aaravId,
      [0, 1, 3, 4, 5].map((n) => addDays(TODAY, -n)),
    );
    await seedCheckIns(
      kabirId,
      [0, 1, 2, 3, 4, 5, 6].map((n) => addDays(TODAY, -n)),
    );
    for (const [title, d] of [
      ['Fourth', 4],
      ['First', 1],
      ['Third', 3],
      ['Second', 2],
    ] as const) {
      await event(title, addDays(TODAY, d));
    }
    const off = (await event('Cancelled', addDays(TODAY, 1))).body.event.id;
    await send(admin, 'post', `/api/admin/events/${off}/cancel`, {});
    const body = await dashboard();
    expect(body.streak).toMatchObject({
      state: 'active',
      current: 5,
      best: 5,
      checkedInToday: true,
    });
    expect(body.rank).toMatchObject({ status: 'ranked', rank: 2, rankedCount: 2, visits: 5 });
    expect(body.events.map((e: { title: string }) => e.title)).toEqual([
      'First',
      'Second',
      'Third',
    ]);
  });

  it('H-04: an ineligible member gets the reason and no challenge, and Home still works', async () => {
    await createMember('Ishaan', { dob: null });
    const ishaan = await memberAgent(ctx.app, 'Ishaan');
    await pinChallenge();
    expect((await dashboard(ishaan)).community).toEqual({
      eligible: false,
      reason: 'age_unknown',
      challenge: null,
    });
  });

  it('H-05: the challenge pointer is set only while the pinned story is live', async () => {
    const story = await pinChallenge();
    expect((await dashboard()).community.challenge).toEqual({
      authorId: String(story.authorId),
      storyId: story.id,
    });
    now = new Date(story.expiresAt.getTime() + 1000);
    expect((await dashboard()).community.challenge).toBeNull();
  });

  it('is members only', async () => {
    expect((await admin.get('/api/members/me/dashboard')).status).toBe(403);
  });
});

async function pinChallenge() {
  const mediaId = (
    await uploadImage(admin, await makeJpeg(), 'story', { url: '/api/admin/media/upload' })
  ).body.media.id;
  const res = await send(admin, 'post', '/api/admin/stories/challenge', {
    clientId: randomUUID(),
    mediaId,
    caption: '30 day plank',
  });
  expect(res.status).toBe(201);
  return (await Story.findById(res.body.story.id))!;
}

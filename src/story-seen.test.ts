import { Types } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from './models/audit-log';
import { Block } from './models/block';
import { Media } from './models/media';
import { Story } from './models/story';
import { StoryView } from './models/story-view';
import { User } from './models/user';
import { assertNoPersonalData } from './test/assert-no-phone';
import { createUser, csrfToken, loginAs } from './test/auth-helpers';
import { createStory, eligibleMember, feedApp, seedChannels } from './test/feed-helpers';
import { closeTestDb, connectTestDb } from './test/helpers';

const EXTRA = ['exif', 'gps', 'key', 'path', 'filename'];
type Agent = ReturnType<typeof request.agent>;
let now = new Date('2026-12-11T10:00:00Z');
let ctx: Awaited<ReturnType<typeof feedApp>>;

beforeAll(async () => {
  await connectTestDb();
  await StoryView.syncIndexes();
  ctx = await feedApp({ clock: () => now });
});
afterAll(async () => {
  await ctx.cleanup();
  await closeTestDb();
});
beforeEach(async () => {
  now = new Date('2026-12-11T10:00:00Z');
  await Promise.all([
    Story.deleteMany({}),
    StoryView.deleteMany({}),
    Media.deleteMany({}),
    User.deleteMany({}),
    Block.deleteMany({}),
    AuditLog.deleteMany({}),
  ]);
  await seedChannels();
});

const seen = async (a: Agent, storyIds: string[]) =>
  a
    .post('/api/stories/seen')
    .set('X-CSRF-Token', await csrfToken(a))
    .send({ storyIds });
const groups = async (a: Agent) => (await a.get('/api/stories')).body.groups;
const authors = (g: { author: { firstName: string } }[]) => g.map((x) => x.author.firstName);

async function setup() {
  const aarav = await eligibleMember(ctx.app, 'Aarav');
  const kabir = await eligibleMember(ctx.app, 'Kabir');
  const diya = await eligibleMember(ctx.app, 'Diya');
  const sA = (await createStory(aarav.agent)).body.story.id as string;
  now = new Date(now.getTime() + 60_000);
  const sK = (await createStory(kabir.agent)).body.story.id as string;
  now = new Date(now.getTime() + 60_000);
  const sD = (await createStory(diya.agent)).body.story.id as string;
  return { aarav, kabir, diya, sA, sK, sD };
}

describe('POST /api/stories/seen (AC 21)', () => {
  it('starts unseen, then marks seen and moves seen groups after unseen ones', async () => {
    const { aarav, sK, sD } = await setup();
    let g = await groups(aarav.agent);
    expect(authors(g)).toEqual(['Aarav', 'Diya', 'Kabir']);
    expect(g.every((x: { allSeen: boolean }) => !x.allSeen)).toBe(true);

    expect((await seen(aarav.agent, [sD])).status).toBe(204);
    g = await groups(aarav.agent);
    // Mine stays first; the seen Diya group drops behind the unseen Kabir group.
    expect(authors(g)).toEqual(['Aarav', 'Kabir', 'Diya']);
    expect(g.map((x: { allSeen: boolean }) => x.allSeen)).toEqual([false, false, true]);
    expect(g[2].stories[0].seen).toBe(true);
    expect(g[1].stories[0].seen).toBe(false);
    assertNoPersonalData(g, { extraKeys: EXTRA, path: 'groups' });

    await seen(aarav.agent, [sK]);
    g = await groups(aarav.agent);
    expect(authors(g)).toEqual(['Aarav', 'Diya', 'Kabir']);
  });

  it('is idempotent and expires with the story', async () => {
    const { aarav, sK } = await setup();
    await seen(aarav.agent, [sK]);
    await seen(aarav.agent, [sK, sK]);
    const views = await StoryView.find({ storyId: sK }).lean();
    expect(views).toHaveLength(1);
    const story = (await Story.findById(sK).lean())!;
    expect(views[0]!.expiresAt.getTime()).toBe(story.expiresAt.getTime());
    expect(views[0]!.seenAt.getTime()).toBe(now.getTime());
    const first = views[0]!.seenAt;
    now = new Date(now.getTime() + 5000);
    await seen(aarav.agent, [sK]);
    expect((await StoryView.findOne({ storyId: sK }).lean())!.seenAt).toEqual(first);
    const idx = await StoryView.collection.indexes();
    expect(idx.some((i) => i.expireAfterSeconds === 0 && i.key.expiresAt === 1)).toBe(true);
  });

  it('keeps seen state private to the viewer', async () => {
    const { aarav, kabir, sA } = await setup();
    await seen(kabir.agent, [sA]);
    const own = await groups(aarav.agent);
    expect(
      own.find((x: { author: { firstName: string } }) => x.author.firstName === 'Aarav'),
    ).toMatchObject({
      allSeen: false,
    });
    expect(JSON.stringify(own)).not.toMatch(/viewer|views|viewedBy/i);
  });

  it('silently ignores stories the viewer cannot see, with the same 204', async () => {
    const { aarav, kabir, diya, sK, sD } = await setup();
    await Block.create({ blockerId: aarav.user.id, blockedId: kabir.user.id });
    await User.updateOne({ _id: diya.user.id }, { status: 'suspended' });
    const expired = await Story.create({
      authorId: new Types.ObjectId(),
      authorRole: 'member',
      media: (await Story.findById(sK).lean())!.media,
      expiresAt: new Date(now.getTime() - 1),
    });
    const hidden = await Story.create({
      authorId: new Types.ObjectId(),
      authorRole: 'member',
      media: (await Story.findById(sK).lean())!.media,
      expiresAt: new Date(now.getTime() + 1e6),
      status: 'hidden',
    });
    const res = await seen(aarav.agent, [
      sK,
      sD,
      String(expired._id),
      String(hidden._id),
      new Types.ObjectId().toString(),
      'not-an-id',
    ]);
    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    expect(await StoryView.countDocuments()).toBe(0);
  });

  it('validates the batch: 1 to 50 ids', async () => {
    const { aarav, sK } = await setup();
    expect((await seen(aarav.agent, [])).status).toBe(400);
    expect((await seen(aarav.agent, Array(51).fill(sK))).status).toBe(400);
    expect((await seen(aarav.agent, Array(50).fill(sK))).status).toBe(204);
  });

  it('keeps the pinned challenge first even when seen, and expiry exact', async () => {
    const { aarav, diya, sD } = await setup();
    const owner = await createUser('owner');
    const challenge = await Story.create({
      authorId: owner._id,
      authorRole: 'owner',
      media: (await Story.findById(sD).lean())!.media,
      isChallenge: true,
      pinned: true,
      expiresAt: new Date(now.getTime() + 3_600_000),
    });
    await seen(aarav.agent, [String(challenge._id)]);
    const g = await groups(aarav.agent);
    expect(g[0]).toMatchObject({ isChallenge: true, allSeen: true });
    expect(authors(g.slice(1))).toEqual(['Aarav', 'Diya', 'Kabir']);
    expect(diya.user.id).toBeTruthy();
    now = new Date(challenge.expiresAt.getTime() - 1);
    expect((await groups(aarav.agent))[0].isChallenge).toBe(true);
    now = challenge.expiresAt;
    expect((await groups(aarav.agent)).some((x: { isChallenge: boolean }) => x.isChallenge)).toBe(
      false,
    );
  });

  it('needs a member, feed eligibility and CSRF', async () => {
    const { aarav, sK } = await setup();
    await createUser('trainer');
    const trainer = await loginAs(ctx.app, 'trainer');
    expect((await seen(trainer, [sK])).status).toBe(403);
    const noCsrf = await aarav.agent.post('/api/stories/seen').send({ storyIds: [sK] });
    expect(noCsrf.status).toBe(403);
    await User.updateOne({ _id: aarav.user.id }, { feedRestrictedAt: now });
    const r = await seen(aarav.agent, [sK]);
    expect([r.status, r.body.error.code]).toEqual([403, 'feed_not_eligible']);
  });
});

import type { Types } from 'mongoose';
import { extractTags } from '../../domain/feed/tags';
import { KIND, oid } from './ids';
import { MEMBERS, byKey } from './users';

/** The 12 source images in seed-media/. Each is run through the real pipeline once and copied per post. */
export const SEED_IMAGE_COUNT = 12;
export const MEDIA_FILES = Array.from(
  { length: SEED_IMAGE_COUNT },
  (_, i) => `seed-${String(i + 1).padStart(2, '0')}.svg`,
);

export const CHANNELS = [
  { slug: 'general', name: 'General' },
  { slug: 'transformations', name: 'Transformations' },
  { slug: 'nutrition', name: 'Nutrition' },
  { slug: 'challenges', name: 'Challenges' },
].map((c, i) => ({ _id: oid(KIND.channel, i + 1), ...c, order: i + 1, active: true }));

const CAPTIONS = [
  'Leg day done. #legday #gym',
  'Morning session complete. #fitness',
  'New personal best today. #pb #gym',
  'Meal prep for the week. #mealprep #nutrition',
  'Consistency over intensity. #consistency',
  'Back and biceps. #gym #backday',
  'Cardio finisher. #cardio #fitness',
  'Stretching after a long day. #mobility',
];

/** A deterministic client id so a reseed is stable (the API requires a UUID from real clients). */
export const seedClientId = (kind: number, n: number) =>
  `00000000-0000-4000-8000-${kind.toString(16).padStart(4, '0')}${n.toString(16).padStart(8, '0')}`;

export interface PostFixture {
  _id: Types.ObjectId;
  authorId: Types.ObjectId;
  authorRole: 'member' | 'owner';
  caption: string;
  channelId: Types.ObjectId;
  tags: string[];
  status: 'published';
  /** Index into the 12 processed seed images; replaced by embedded media when seeding. */
  mediaSeed: number;
  likeCount: number;
  commentCount: number;
  clientId: string;
  createdAt: Date;
}

export function buildPosts(now: Date): PostFixture[] {
  return Array.from({ length: 120 }, (_, i) => {
    const caption = CAPTIONS[i % CAPTIONS.length]!;
    return {
      _id: oid(KIND.post, i + 1),
      authorId: MEMBERS[i % MEMBERS.length]!._id,
      authorRole: 'member' as const,
      caption,
      channelId: CHANNELS[i % CHANNELS.length]!._id,
      tags: extractTags(caption),
      status: 'published' as const,
      mediaSeed: i % SEED_IMAGE_COUNT,
      likeCount: likersFor(i).length,
      commentCount: 0,
      clientId: seedClientId(KIND.post, i + 1),
      // one post every 30 minutes going back in time
      createdAt: new Date(now.getTime() - i * 30 * 60_000),
    };
  });
}

/** Members who liked post i (never its author): 0 to 5 of them, rotating. */
function likersFor(i: number): Types.ObjectId[] {
  const author = i % MEMBERS.length;
  const count = (i * 5) % 6;
  return Array.from({ length: count }, (_, k) => MEMBERS[(author + 1 + k) % MEMBERS.length]!._id);
}

export function buildPostLikes(posts: PostFixture[]) {
  return posts.flatMap((p, i) =>
    likersFor(i).map((userId) => ({
      postId: p._id,
      userId,
      createdAt: new Date(p.createdAt.getTime() + 60_000),
    })),
  );
}

export interface StoryFixture {
  _id: Types.ObjectId;
  authorId: Types.ObjectId;
  authorRole: 'owner' | 'member';
  caption: string;
  mediaSeed: number;
  isChallenge: boolean;
  pinned: boolean;
  status: 'published';
  clientId: string;
  createdAt: Date;
  expiresAt: Date;
}

export function buildStories(now: Date): StoryFixture[] {
  const owner = byKey('owner')._id;
  return Array.from({ length: 10 }, (_, i) => {
    const challenge = i === 0;
    const createdAt = new Date(now.getTime() - i * 10 * 60_000);
    return {
      _id: oid(KIND.story, i + 1),
      authorId: challenge ? owner : MEMBERS[i % MEMBERS.length]!._id,
      authorRole: challenge ? ('owner' as const) : ('member' as const),
      caption: challenge ? '30-day plank challenge starts today' : '',
      mediaSeed: i % SEED_IMAGE_COUNT,
      isChallenge: challenge,
      pinned: challenge,
      status: 'published' as const,
      clientId: seedClientId(KIND.story, i + 1),
      createdAt,
      expiresAt: new Date(createdAt.getTime() + 24 * 3600_000),
    };
  });
}

/** One welcome post by the owner in General, so the staff authoring path has seed data. */
export function buildStaffPosts(now: Date): PostFixture[] {
  const owner = byKey('owner');
  const caption = 'Welcome to the BOSS Fitness community. Be kind and train safe. #community';
  return [
    {
      _id: oid(KIND.post, 1001),
      authorId: owner._id,
      authorRole: 'owner',
      caption,
      channelId: CHANNELS[0]!._id,
      tags: extractTags(caption),
      status: 'published',
      mediaSeed: 0,
      likeCount: 0,
      commentCount: 0,
      clientId: seedClientId(KIND.post, 1001),
      // older than the 120 member posts, so it ends the feed and member posts keep their positions
      createdAt: new Date(now.getTime() - 120 * 30 * 60_000),
    },
  ];
}

export interface CommentFixture {
  _id: Types.ObjectId;
  postId: Types.ObjectId;
  parentId: Types.ObjectId | null;
  authorId: Types.ObjectId;
  authorRole: 'member';
  body: string;
  status: 'published';
  replyCount: number;
  clientId: string;
  createdAt: Date;
}

const ROOT_BODIES = [
  'Great work, keep it up!',
  'That form looks solid.',
  'Inspiring, see you at the gym.',
  'Nice one! What was your top set?',
  'Love the consistency.',
];
const REPLY_BODIES = ['Thanks, appreciate it!', 'Will share the plan soon.', 'See you there.'];

const isBlockedPair = (a: Types.ObjectId, b: Types.ObjectId) => {
  const [r, i] = [byKey('rohan')._id, byKey('ishaan')._id];
  return (a.equals(r) && b.equals(i)) || (a.equals(i) && b.equals(r));
};

/**
 * 30 comments on the 20 newest posts: one root each, plus an author reply on the first 10.
 * No comment is ever between Rohan and Ishaan (the seeded blocked pair). Rohan's root on post 4
 * (a post Ishaan can see) is the blocked-pair check: Ishaan must not see that comment.
 */
export function buildComments(posts: PostFixture[], now: Date): CommentFixture[] {
  const out: CommentFixture[] = [];
  let n = 0;
  const make = (
    post: PostFixture,
    parent: CommentFixture | null,
    authorId: Types.ObjectId,
    body: string,
    minutes: number,
  ): CommentFixture => {
    n += 1;
    const c: CommentFixture = {
      _id: oid(KIND.comment, n),
      postId: post._id,
      parentId: parent?._id ?? null,
      authorId,
      authorRole: 'member',
      body,
      status: 'published',
      replyCount: 0,
      clientId: seedClientId(KIND.comment, n),
      createdAt: new Date(Math.min(now.getTime(), post.createdAt.getTime() + minutes * 60_000)),
    };
    out.push(c);
    return c;
  };
  for (let i = 0; i < 20; i++) {
    const post = posts[i]!;
    let commenter = MEMBERS[(i + 1) % MEMBERS.length]!;
    if (isBlockedPair(commenter._id, post.authorId)) commenter = MEMBERS[(i + 2) % MEMBERS.length]!;
    const root = make(post, null, commenter._id, ROOT_BODIES[i % ROOT_BODIES.length]!, 5);
    if (i < 10) {
      make(post, root, post.authorId, REPLY_BODIES[i % REPLY_BODIES.length]!, 10);
      root.replyCount = 1;
    }
  }
  return out;
}

/** Counts of published comments (roots and replies) per post, as the API recounts them. */
export function commentCounts(comments: CommentFixture[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of comments) m.set(String(c.postId), (m.get(String(c.postId)) ?? 0) + 1);
  return m;
}

/** The reports are filed with snapshots, as POST /reports does. Post media is filled in when seeding. */
export function buildReports(now: Date, posts: PostFixture[], comments: CommentFixture[]) {
  const post = (n: number) => posts.find((p) => p._id.equals(oid(KIND.post, n)))!;
  const postReports = [
    { post: 7, reporter: 'diya', reason: 'inappropriate' },
    { post: 42, reporter: 'rohan', reason: 'spam' },
  ].map((r, i) => {
    const p = post(r.post);
    return {
      _id: oid(KIND.report, i + 1),
      reporterId: byKey(r.reporter)._id,
      targetType: 'post' as const,
      targetId: p._id,
      reason: r.reason,
      context: 'feed' as const,
      status: 'open' as const,
      createdAt: now,
      /** The post whose photo the snapshot embeds (and whose media gets the evidence hold). */
      mediaPostId: p._id as Types.ObjectId | null,
      snapshot: {
        authorId: p.authorId,
        authorRole: p.authorRole,
        postId: null,
        text: p.caption,
        contentCreatedAt: p.createdAt,
        expiresAt: null,
      },
    };
  });
  // Diya reports Rohan's comment on Meera's 4th post.
  const c = comments.find((x) => x.authorId.equals(byKey('rohan')._id))!;
  const commentReport = {
    _id: oid(KIND.report, 3),
    reporterId: byKey('diya')._id,
    targetType: 'comment' as const,
    targetId: c._id,
    reason: 'harassment',
    context: 'feed' as const,
    status: 'open' as const,
    createdAt: now,
    mediaPostId: null as Types.ObjectId | null,
    snapshot: {
      authorId: c.authorId,
      authorRole: c.authorRole,
      postId: c.postId,
      text: c.body,
      contentCreatedAt: c.createdAt,
      expiresAt: null,
    },
  };
  return [...postReports, commentReport];
}

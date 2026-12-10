import type { Types } from 'mongoose';
import { KIND, oid } from './ids';
import { MEMBERS, byKey } from './users';

export const MEDIA_FILES = Array.from(
  { length: 12 },
  (_, i) => `seed-${String(i + 1).padStart(2, '0')}.svg`,
);

export const CHANNELS = ['General', 'Transformations', 'Nutrition', 'Challenges'].map(
  (name, i) => ({
    _id: oid(KIND.channel, i + 1),
    name,
  }),
);

const CAPTIONS = [
  'Leg day done.',
  'Morning session complete.',
  'New personal best today.',
  'Meal prep for the week.',
  'Consistency over intensity.',
  'Back and biceps.',
  'Cardio finisher.',
  'Stretching after a long day.',
];

export interface PostFixture {
  _id: Types.ObjectId;
  authorId: Types.ObjectId;
  caption: string;
  channelId: Types.ObjectId;
  tags: string[];
  status: 'published';
  media: { url: string; thumbUrl: string; blurhash: string; width: number; height: number }[];
  likeCount: number;
  commentCount: number;
  createdAt: Date;
}

export function buildPosts(mediaBaseUrl: string, now: Date): PostFixture[] {
  return Array.from({ length: 120 }, (_, i) => {
    const file = MEDIA_FILES[i % MEDIA_FILES.length]!;
    const url = `${mediaBaseUrl}/${file}`;
    return {
      _id: oid(KIND.post, i + 1),
      authorId: MEMBERS[i % MEMBERS.length]!._id,
      caption: `${CAPTIONS[i % CAPTIONS.length]!} #${i + 1}`,
      channelId: CHANNELS[i % CHANNELS.length]!._id,
      tags: [i % 2 === 0 ? 'gym' : 'fitness'],
      status: 'published' as const,
      media: [
        { url, thumbUrl: url, blurhash: 'L6PZfSi_.AyE_3t7t7R**0o#DgR4', width: 1080, height: 1350 },
      ],
      likeCount: (i * 7) % 40,
      commentCount: (i * 3) % 9,
      // one post every 30 minutes going back in time
      createdAt: new Date(now.getTime() - i * 30 * 60_000),
    };
  });
}

export interface StoryFixture {
  _id: Types.ObjectId;
  authorId: Types.ObjectId;
  mediaUrl: string;
  isChallenge: boolean;
  pinned: boolean;
  createdAt: Date;
  expiresAt: Date;
}

export function buildStories(mediaBaseUrl: string, now: Date): StoryFixture[] {
  const owner = byKey('owner')._id;
  return Array.from({ length: 10 }, (_, i) => {
    const challenge = i === 0;
    const createdAt = new Date(now.getTime() - i * 10 * 60_000);
    return {
      _id: oid(KIND.story, i + 1),
      authorId: challenge ? owner : MEMBERS[i % MEMBERS.length]!._id,
      mediaUrl: `${mediaBaseUrl}/${MEDIA_FILES[i % MEDIA_FILES.length]!}`,
      isChallenge: challenge,
      pinned: challenge,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + 24 * 3600_000),
    };
  });
}

export function buildReports(now: Date) {
  return [
    { post: 7, reporter: 'diya', reason: 'inappropriate' },
    { post: 42, reporter: 'rohan', reason: 'spam' },
  ].map((r, i) => ({
    _id: oid(KIND.report, i + 1),
    reporterId: byKey(r.reporter)._id,
    targetType: 'post' as const,
    targetId: oid(KIND.post, r.post),
    reason: r.reason,
    status: 'open' as const,
    createdAt: now,
  }));
}

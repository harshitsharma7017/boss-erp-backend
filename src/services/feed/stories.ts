import mongoose from 'mongoose';
import type { CreateStory, StoriesResponse } from '../../contract';
import { STORIES_PER_DAY, STORY_TTL_HOURS } from '../../domain/feed/constants';
import { groupStories } from '../../domain/feed/stories';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { Media } from '../../models/media';
import { Story } from '../../models/story';
import { StoryView } from '../../models/story-view';
import { claimMedia, embedMedia } from './attach';
import { loadAuthors, storyDto } from './dto';
import { reportedIds } from './reported';
import { hiddenAuthorsFor } from './visibility';

const HOUR_MS = 3_600_000;

export async function loadStories(
  meId: string,
  now: Date,
  mediaBase: string,
): Promise<StoriesResponse> {
  const [hidden, reported] = await Promise.all([
    hiddenAuthorsFor(meId),
    reportedIds(meId, 'story'),
  ]);
  const rows = await Story.find({
    status: 'published',
    expiresAt: { $gt: now },
    authorId: { $nin: [...hidden] },
    _id: { $nin: [...reported] },
  }).lean();
  const views = await StoryView.find(
    { viewerId: meId, storyId: { $in: rows.map((r) => r._id) } },
    { storyId: 1 },
  ).lean();
  const seen = new Set(views.map((v) => String(v.storyId)));
  const groups = groupStories(
    rows.map((r) => ({ ...r, id: String(r._id), authorId: String(r.authorId) })),
    meId,
    now,
    seen,
  );
  const authors = await loadAuthors(groups.map((g) => g.authorId));
  return {
    groups: groups.flatMap((g) => {
      const author = authors.get(g.authorId);
      if (!author) return [];
      return [
        {
          author,
          isChallenge: g.isChallenge,
          allSeen: g.allSeen,
          stories: g.stories.map((s) => storyDto(s, meId, mediaBase, seen.has(s.id))),
        },
      ];
    }),
  };
}

export async function createStory(
  me: { id: string; role: 'member' | 'owner' | 'admin' },
  input: CreateStory,
  now: Date,
  opts: { challenge?: boolean } = {},
): Promise<{ story: InstanceType<typeof Story>; created: boolean }> {
  const replay = await Story.findOne({ authorId: me.id, clientId: input.clientId });
  if (replay) return { story: replay, created: false };
  const recent = await Story.countDocuments({
    authorId: me.id,
    createdAt: { $gt: new Date(now.getTime() - 24 * HOUR_MS) },
  });
  if (recent >= STORIES_PER_DAY) {
    throw new HttpError(429, 'Too many stories, try again later', 'rate_limited');
  }
  const expiresAt = new Date(now.getTime() + STORY_TTL_HOURS * HOUR_MS);
  const session = await mongoose.startSession();
  try {
    let story: InstanceType<typeof Story> | null = null;
    await session.withTransaction(async () => {
      const media = await claimMedia(input.mediaId, me.id, 'story', session);
      if (opts.challenge) {
        // One pinned challenge at a time: the new one replaces the pin.
        await Story.updateMany({ pinned: true }, { $set: { pinned: false } }, { session });
      }
      const [doc] = await Story.create(
        [
          {
            authorId: me.id,
            authorRole: me.role,
            media: embedMedia(media),
            caption: input.caption,
            isChallenge: !!opts.challenge,
            pinned: !!opts.challenge,
            clientId: input.clientId,
            createdAt: now,
            expiresAt,
          },
        ],
        { session },
      );
      await Media.updateOne(
        { _id: media._id },
        { attachedTo: { type: 'story', id: doc!._id }, expiresAt },
        { session },
      );
      if (opts.challenge) {
        await audit(
          { actorId: me.id, action: 'story.create_challenge', entity: 'story', entityId: doc!.id },
          { session },
        );
      }
      story = doc!;
    });
    return { story: story!, created: true };
  } catch (e) {
    const winner = await Story.findOne({ authorId: me.id, clientId: input.clientId });
    if (winner) return { story: winner, created: false };
    throw e;
  } finally {
    await session.endSession();
  }
}

/** Marks stories seen for this viewer. Stories they cannot see are ignored without a word. */
export async function markStoriesSeen(meId: string, ids: string[], now: Date): Promise<void> {
  const valid = [...new Set(ids.filter((id) => /^[0-9a-f]{24}$/i.test(id)))];
  if (valid.length === 0) return;
  const [hidden, reported] = await Promise.all([
    hiddenAuthorsFor(meId),
    reportedIds(meId, 'story'),
  ]);
  const visible = await Story.find(
    {
      _id: { $in: valid.filter((id) => !reported.has(id)) },
      status: 'published',
      expiresAt: { $gt: now },
      authorId: { $nin: [...hidden] },
    },
    { expiresAt: 1 },
  ).lean();
  if (visible.length === 0) return;
  await StoryView.bulkWrite(
    visible.map((s) => ({
      updateOne: {
        filter: { storyId: s._id, viewerId: meId },
        update: { $setOnInsert: { seenAt: now, expiresAt: s.expiresAt } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
}

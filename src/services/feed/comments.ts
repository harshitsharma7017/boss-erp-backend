import mongoose, { type ClientSession, type Types } from 'mongoose';
import type { Comment as CommentDto, CommentsPage, CreateComment } from '../../contract';
import {
  canDeleteComment,
  commentRecipients,
  resolveParent,
  visibleThread,
} from '../../domain/feed/comments';
import {
  COMMENTS_PER_HOUR,
  COMMENTS_PER_MINUTE,
  COMMENT_PAGE_SIZE,
} from '../../domain/feed/constants';
import { decodeCursor, encodeCursor } from '../../domain/feed/cursor';
import type { Notifier } from '../notifier';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { Block } from '../../models/block';
import { Comment } from '../../models/comment';
import { Notification } from '../../models/notification';
import { Post } from '../../models/post';
import { User } from '../../models/user';
import { loadAuthors } from './dto';
import { loadVisiblePost } from './posts';
import { reportedIds } from './reported';
import { hiddenAuthorsFor } from './visibility';

const notFound = () => new HttpError(404, 'Comment not found', 'comment_not_found');
const isId = (s: string) => /^[0-9a-f]{24}$/i.test(s);

interface Row {
  _id: Types.ObjectId;
  postId: Types.ObjectId;
  parentId: Types.ObjectId | null;
  authorId: Types.ObjectId;
  body: string;
  createdAt: Date;
  replyCount: number;
}

/** Turns rows into DTOs. People are only id, firstName and role. */
async function commentDtos(
  rows: Row[],
  meId: string,
  postAuthorId: string,
  replyCounts?: Map<string, number>,
): Promise<CommentDto[]> {
  const authors = await loadAuthors(rows.map((r) => r.authorId));
  return rows.flatMap((r) => {
    const author = authors.get(String(r.authorId));
    if (!author) return [];
    return [
      {
        id: String(r._id),
        postId: String(r.postId),
        parentId: r.parentId ? String(r.parentId) : null,
        author,
        body: r.body,
        createdAt: r.createdAt.toISOString(),
        mine: String(r.authorId) === meId,
        canDelete:
          canDeleteComment({
            meId,
            commentAuthorId: String(r.authorId),
            postAuthorId,
          }) !== false,
        replyCount: replyCounts?.get(String(r._id)) ?? r.replyCount,
      },
    ];
  });
}

/** Oldest first, paged by (createdAt, _id). */
async function page(
  filter: Record<string, unknown>,
  cursor: string | undefined,
  limit: number,
): Promise<{ rows: Row[]; nextCursor: string | null }> {
  const f = { ...filter };
  if (cursor !== undefined) {
    const c = decodeCursor(cursor);
    if (!c) throw new HttpError(400, 'Invalid cursor', 'invalid_cursor');
    f.$or = [{ createdAt: { $gt: c.createdAt } }, { createdAt: c.createdAt, _id: { $gt: c.id } }];
  }
  const found = (await Comment.find(f)
    .sort({ createdAt: 1, _id: 1 })
    .limit(limit + 1)
    .lean()) as Row[];
  const rows = found.slice(0, limit);
  const last = rows[rows.length - 1];
  return {
    rows,
    nextCursor:
      found.length > limit && last
        ? encodeCursor({ createdAt: last.createdAt, id: String(last._id) })
        : null,
  };
}

async function postOr404(meId: string, postId: string) {
  const post = await loadVisiblePost(meId, postId);
  if (!post) throw new HttpError(404, 'Post not found', 'post_not_found');
  return post;
}

export async function listComments(
  meId: string,
  postId: string,
  q: { cursor?: string | undefined; limit?: number | undefined },
): Promise<CommentsPage> {
  const post = await postOr404(meId, postId);
  const [hidden, reported] = await Promise.all([
    hiddenAuthorsFor(meId),
    reportedIds(meId, 'comment'),
  ]);
  const { rows, nextCursor } = await page(
    {
      postId: post._id,
      parentId: null,
      status: 'published',
      authorId: { $nin: [...hidden] },
      _id: { $nin: [...reported] },
    },
    q.cursor,
    q.limit ?? COMMENT_PAGE_SIZE,
  );
  // Reply counts as this viewer sees them, so a hidden author's reply never shows up as a count.
  const counts = await Comment.aggregate<{ _id: Types.ObjectId; n: number }>([
    {
      $match: {
        parentId: { $in: rows.map((r) => r._id) },
        status: 'published',
        authorId: { $nin: [...hidden].map((id) => new mongoose.Types.ObjectId(id)) },
        _id: { $nin: [...reported].map((id) => new mongoose.Types.ObjectId(id)) },
      },
    },
    { $group: { _id: '$parentId', n: { $sum: 1 } } },
  ]);
  const replyCounts = new Map(counts.map((c) => [String(c._id), c.n]));
  return {
    comments: await commentDtos(rows, meId, String(post.authorId), replyCounts),
    nextCursor,
  };
}

export async function listReplies(
  meId: string,
  postId: string,
  commentId: string,
  q: { cursor?: string | undefined; limit?: number | undefined },
): Promise<CommentsPage> {
  const post = await postOr404(meId, postId);
  if (!isId(commentId)) throw notFound();
  const root = await Comment.findOne({
    _id: commentId,
    postId: post._id,
    parentId: null,
    status: 'published',
  }).lean();
  if (!root) throw notFound();
  const [hidden, reported] = await Promise.all([
    hiddenAuthorsFor(meId),
    reportedIds(meId, 'comment'),
  ]);
  // A reply under a hidden person's (or a reported) comment makes no sense alone: the thread is gone.
  const thread = visibleThread(
    [{ id: commentId, authorId: String(root.authorId), parentId: null }],
    hidden,
    reported,
  );
  if (thread.length === 0) throw notFound();
  const { rows, nextCursor } = await page(
    {
      postId: post._id,
      parentId: root._id,
      status: 'published',
      authorId: { $nin: [...hidden] },
      _id: { $nin: [...reported] },
    },
    q.cursor,
    q.limit ?? COMMENT_PAGE_SIZE,
  );
  return { comments: await commentDtos(rows, meId, String(post.authorId)), nextCursor };
}

/** Recounts inside the transaction so hide, delete and cascade can never drift. */
export async function recountComments(
  postId: Types.ObjectId | string,
  rootIds: (Types.ObjectId | string)[],
  session: ClientSession,
): Promise<number> {
  const commentCount = await Comment.countDocuments({ postId, status: 'published' }).session(
    session,
  );
  await Post.updateOne({ _id: postId }, { $set: { commentCount } }, { session });
  for (const rootId of rootIds) {
    const replyCount = await Comment.countDocuments({
      parentId: rootId,
      status: 'published',
    }).session(session);
    await Comment.updateOne({ _id: rootId }, { $set: { replyCount } }, { session });
  }
  return commentCount;
}

/** Deletes the in-app comment notifications for these comments, or for every comment on a post. */
export async function deleteCommentNotifications(
  target: { commentIds: (Types.ObjectId | string)[] } | { postId: Types.ObjectId | string },
  session: ClientSession,
): Promise<void> {
  const filter =
    'postId' in target
      ? { 'payload.postId': String(target.postId) }
      : { 'payload.commentId': { $in: target.commentIds.map(String) } };
  await Notification.deleteMany({ type: 'comment_on_post', ...filter }, { session });
}

export async function createComment(
  me: { id: string; role: 'member' },
  postId: string,
  input: CreateComment,
  now: Date,
  notifier: Notifier,
): Promise<{ comment: CommentDto; commentCount: number; created: boolean }> {
  const post = await postOr404(me.id, postId);
  const postAuthorId = String(post.authorId);
  const replay = await Comment.findOne({ authorId: me.id, clientId: input.clientId }).lean();
  if (replay) {
    if (String(replay.postId) !== String(post._id)) {
      throw new HttpError(409, 'This clientId was used for another post', 'client_id_reused');
    }
    const [comment] = await commentDtos([replay as Row], me.id, postAuthorId);
    return { comment: comment!, commentCount: post.commentCount, created: false };
  }

  let parent = null;
  if (input.parentId !== undefined) {
    const found = isId(input.parentId) ? await Comment.findById(input.parentId).lean() : null;
    const [hidden, reported] = await Promise.all([
      hiddenAuthorsFor(me.id),
      reportedIds(me.id, 'comment'),
    ]);
    const result = resolveParent(
      found && {
        id: String(found._id),
        postId: String(found.postId),
        parentId: found.parentId ? String(found.parentId) : null,
        status: found.status,
      },
      String(post._id),
    );
    // Replying under a hidden person's comment looks the same as a missing comment.
    if (
      !found ||
      (!result.ok && result.code === 'comment_not_found') ||
      hidden.has(String(found.authorId)) ||
      reported.has(String(found._id))
    ) {
      throw notFound();
    }
    if (!result.ok)
      throw new HttpError(400, 'You can only reply to a top-level comment', result.code);
    parent = found;
  }

  const [lastMinute, lastHour] = await Promise.all([
    Comment.countDocuments({
      authorId: me.id,
      createdAt: { $gt: new Date(now.getTime() - 60_000) },
    }),
    Comment.countDocuments({
      authorId: me.id,
      createdAt: { $gt: new Date(now.getTime() - 3_600_000) },
    }),
  ]);
  if (lastMinute >= COMMENTS_PER_MINUTE || lastHour >= COMMENTS_PER_HOUR) {
    throw new HttpError(429, 'Too many comments, try again later', 'rate_limited');
  }

  const session = await mongoose.startSession();
  try {
    let doc: InstanceType<typeof Comment> | null = null;
    let commentCount = 0;
    const notified: string[] = [];
    await session.withTransaction(async () => {
      notified.length = 0;
      const [created] = await Comment.create(
        [
          {
            postId: post._id,
            parentId: parent?._id ?? null,
            authorId: me.id,
            authorRole: me.role,
            body: input.body,
            clientId: input.clientId,
            createdAt: now,
          },
        ],
        { session },
      );
      doc = created!;
      commentCount = await recountComments(post._id, parent ? [parent._id] : [], session);
      notified.push(
        ...(await notifyComment(
          me.id,
          { authorId: post.authorId, authorRole: post.authorRole },
          parent && { authorId: parent.authorId, authorRole: parent.authorRole },
          { postId: post._id, commentId: doc._id },
          notifier,
          session,
        )),
      );
    });
    await notifier.dispatch(notified);
    const [comment] = await commentDtos([doc!.toObject() as Row], me.id, postAuthorId);
    return { comment: comment!, commentCount, created: true };
  } catch (e) {
    // Two taps with one clientId: the loser sees the winner's comment.
    const winner = await Comment.findOne({ authorId: me.id, clientId: input.clientId }).lean();
    if (winner && String(winner.postId) === String(post._id)) {
      const fresh = await Post.findById(post._id, { commentCount: 1 }).lean();
      const [comment] = await commentDtos([winner as Row], me.id, postAuthorId);
      return { comment: comment!, commentCount: fresh?.commentCount ?? 0, created: false };
    }
    throw e;
  } finally {
    await session.endSession();
  }
}

/** In-app notification (and push after commit) to the post author and, for a reply, the parent author. */
async function notifyComment(
  commenterId: string,
  post: { authorId: Types.ObjectId; authorRole: string },
  parent: { authorId: Types.ObjectId; authorRole: string } | null,
  ids: { postId: Types.ObjectId; commentId: Types.ObjectId },
  notifier: Notifier,
  session: ClientSession,
): Promise<string[]> {
  const candidates = [post.authorId, ...(parent ? [parent.authorId] : [])];
  const [users, blocks, commenter] = await Promise.all([
    User.find({ _id: { $in: candidates } }, { status: 1, feedRestrictedAt: 1 }, { session }).lean(),
    Block.find(
      { $or: [{ blockerId: commenterId }, { blockedId: commenterId }] },
      { blockerId: 1, blockedId: 1 },
      { session },
    ).lean(),
    User.findById(commenterId, { firstName: 1 }, { session }).lean(),
  ]);
  const recipients = commentRecipients({
    commenterId,
    post: { authorId: String(post.authorId), authorRole: post.authorRole },
    parent: parent && { authorId: String(parent.authorId), authorRole: parent.authorRole },
    blockedPairs: blocks.map((b) => ({
      blockerId: String(b.blockerId),
      blockedId: String(b.blockedId),
    })),
    inactiveIds: users
      .filter((u) => u.status === 'suspended' || u.feedRestrictedAt)
      .map((u) => String(u._id)),
  });
  const out: string[] = [];
  for (const kind of ['comment', 'reply'] as const) {
    out.push(
      ...(await notifier.notify(
        recipients.filter((r) => r.kind === kind).map((r) => r.userId),
        'comment_on_post',
        {
          postId: String(ids.postId),
          commentId: String(ids.commentId),
          memberId: commenterId,
          firstName: commenter?.firstName ?? '',
          kind,
        },
        { session },
      )),
    );
  }
  return out;
}

/** Removes my comment, or any comment on my post. Idempotent. Hidden or deleted content is left alone. */
export async function removeComment(
  meId: string,
  postId: string,
  commentId: string,
  now: Date,
): Promise<void> {
  if (!isId(postId) || !isId(commentId)) throw notFound();
  const comment = await Comment.findOne({ _id: commentId, postId });
  const post = comment ? await Post.findById(postId, { authorId: 1 }).lean() : null;
  if (!comment || !post) throw notFound();
  const by = canDeleteComment({
    meId,
    commentAuthorId: String(comment.authorId),
    postAuthorId: String(post.authorId),
  });
  if (!by) throw notFound();
  if (comment.status !== 'published') return;

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const gone = { status: 'removed', removedBy: meId, removedAt: now };
      const res = await Comment.updateOne(
        { _id: comment._id, status: 'published' },
        { $set: gone },
        { session },
      );
      if (res.modifiedCount !== 1) return;
      const rootId = comment.parentId ?? comment._id;
      const goneIds: Types.ObjectId[] = [comment._id];
      if (!comment.parentId) {
        const replies = await Comment.find(
          { parentId: comment._id, status: 'published' },
          { _id: 1 },
          { session },
        ).lean();
        goneIds.push(...replies.map((r) => r._id));
        await Comment.updateMany(
          { parentId: comment._id, status: 'published' },
          { $set: { ...gone, cascadedFrom: comment._id } },
          { session },
        );
      }
      await recountComments(post._id, [rootId], session);
      await deleteCommentNotifications({ commentIds: goneIds }, session);
      await audit(
        {
          actorId: meId,
          action: by === 'own' ? 'comment.remove_own' : 'comment.remove_on_own_post',
          entity: 'comment',
          entityId: String(comment._id),
        },
        { session },
      );
    });
  } finally {
    await session.endSession();
  }
}

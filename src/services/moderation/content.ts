import type { AuditAction } from '../../contract';
import type { ClientSession, Model, Types } from 'mongoose';
import {
  contentTransition,
  evidenceRetainUntil,
  type ModerationOp,
} from '../../domain/feed/moderation';
import { audit } from '../../lib/audit';
import { HttpError } from '../../lib/http-error';
import { Comment } from '../../models/comment';
import { Media } from '../../models/media';
import { Notification } from '../../models/notification';
import { Post } from '../../models/post';
import { Story } from '../../models/story';
import { deleteCommentNotifications, recountComments } from '../feed/comments';
import type { Notifier } from '../notifier';

export type ContentKind = 'post' | 'story' | 'comment';

/** The fields every moderated document shares. */
interface Moderated {
  _id: Types.ObjectId;
  status: string;
  authorId: Types.ObjectId;
  authorRole: string;
  postId?: Types.ObjectId;
  parentId?: Types.ObjectId | null;
}

const models = { post: Post, story: Story, comment: Comment } as unknown as Record<
  ContentKind,
  Model<Moderated>
>;

export interface ModerateInput {
  kind: ContentKind;
  id: string;
  op: ModerationOp;
  actorId: string;
  now: Date;
  notifier: Notifier;
  session: ClientSession;
  note?: string | null | undefined;
}

export interface ModerateResult {
  /** `gone` means the document no longer exists (an expired story removed by its TTL). */
  outcome: 'changed' | 'noop' | 'gone';
  /** Notification ids to dispatch after the transaction commits. */
  notified: string[];
}

const AUDIT = {
  post: { hide: 'post.hide', unhide: 'post.unhide', delete: 'post.delete' },
  story: { hide: 'story.hide', delete: 'story.delete' },
  comment: { hide: 'comment.hide', unhide: 'comment.unhide', delete: 'comment.delete' },
} as const;

/**
 * The one moderation transaction step (staff actions and report reviews both call it inside their
 * own transaction): status change, media retention, counts, stale notifications, author notice, audit.
 */
export async function moderateContent(input: ModerateInput): Promise<ModerateResult> {
  const { kind, id, op, actorId, now, notifier, session } = input;
  if (kind === 'story' && op === 'unhide') {
    throw new HttpError(400, 'Stories cannot be unhidden', 'validation_error');
  }
  const doc = await models[kind].findById(id).session(session);
  if (!doc) {
    // A story's document goes by TTL; keep its files for a delete decision anyway.
    if (kind !== 'comment' && op === 'delete') await retainMedia(kind, id, now, session);
    return { outcome: 'gone', notified: [] };
  }
  const next = contentTransition(doc.status as never, op);
  if (typeof next === 'object') throw new HttpError(409, 'Content was deleted', next.error);
  if (next === 'noop') return { outcome: 'noop', notified: [] };

  const by =
    op === 'delete'
      ? { deletedBy: actorId, deletedAt: now }
      : op === 'hide'
        ? { hiddenBy: actorId, hiddenAt: now }
        : { hiddenBy: null, hiddenAt: null };
  const res = await models[kind].updateOne(
    { _id: doc._id, status: doc.status },
    { $set: { status: next, ...by, ...(kind === 'post' ? { updatedAt: now } : {}) } },
    { session },
  );
  if (res.modifiedCount !== 1) return { outcome: 'noop', notified: [] };

  if (kind !== 'comment' && op === 'delete') await retainMedia(kind, id, now, session);

  if (kind === 'comment') {
    const rootId = doc.parentId ?? doc._id;
    const affected: Types.ObjectId[] = [doc._id];
    if (!doc.parentId) {
      const filter: Record<string, unknown> = {
        parentId: doc._id,
        ...(op === 'unhide'
          ? { status: 'hidden', cascadedFrom: doc._id }
          : op === 'hide'
            ? { status: 'published' }
            : { status: { $in: ['published', 'hidden'] } }),
      };
      const replies = await Comment.find(filter, { _id: 1 }, { session }).lean();
      affected.push(...replies.map((r) => r._id));
      await Comment.updateMany(
        filter,
        op === 'unhide'
          ? { $set: { status: 'published', cascadedFrom: null } }
          : { $set: { status: next, cascadedFrom: doc._id, ...by } },
        { session },
      );
    }
    await recountComments(doc.postId!, [rootId], session);
    if (op !== 'unhide') await deleteCommentNotifications({ commentIds: affected }, session);
  } else if (kind === 'post' && op !== 'unhide') {
    await deleteCommentNotifications({ postId: doc._id }, session);
  }

  // The member is told once per change; undoing a hide takes the notice back.
  await Notification.deleteMany(
    { type: 'content_moderated', 'payload.targetId': String(doc._id) },
    { session },
  );
  const notified =
    op !== 'unhide' && doc.authorRole === 'member'
      ? await notifier.notify(
          [String(doc.authorId)],
          'content_moderated',
          {
            targetType: kind,
            targetId: String(doc._id),
            postId: kind === 'comment' ? String(doc.postId) : null,
            action: op === 'hide' ? 'hidden' : 'deleted',
          },
          { session },
        )
      : [];

  const action = (AUDIT[kind] as Record<string, AuditAction>)[op]!;
  await audit(
    {
      actorId,
      action,
      entity: kind,
      entityId: String(doc._id),
      ...(input.note ? { after: { note: input.note } } : {}),
    },
    { session },
  );
  return { outcome: 'changed', notified };
}

/** Deleted content keeps its files for the evidence retention period, then the sweep removes them. */
async function retainMedia(kind: 'post' | 'story', id: string, now: Date, session: ClientSession) {
  await Media.updateMany(
    { 'attachedTo.type': kind, 'attachedTo.id': id },
    { $set: { status: 'deleted', retainUntil: evidenceRetainUntil(now) } },
    { session },
  );
}

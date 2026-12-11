import type { Types } from 'mongoose';
import type { AdminComment, AdminPost, AdminStory, PublicUser } from '../../contract';
import { Report } from '../../models/report';
import { User } from '../../models/user';
import { loadAuthors, postDtos, storyDto } from '../feed/dto';

/** Open report counts for content of one type, keyed by target id. */
export async function openReportCounts(
  type: 'post' | 'story' | 'comment',
  ids: (Types.ObjectId | string)[],
): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await Report.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { status: 'open', targetType: type, targetId: { $in: ids } } },
    { $group: { _id: '$targetId', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

type Status = AdminPost['status'];
interface PostRow {
  _id: Types.ObjectId;
  authorId: Types.ObjectId;
  caption?: string | null;
  channelId: Types.ObjectId;
  tags?: string[] | null;
  media?: unknown[] | null;
  likeCount: number;
  commentCount: number;
  createdAt: Date;
  status: Status;
  hiddenAt?: Date | null;
  hiddenBy?: Types.ObjectId | null;
  deletedAt?: Date | null;
  deletedBy?: Types.ObjectId | null;
  removedAt?: Date | null;
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Staff post rows: any status, people only as id, firstName and role. */
export async function adminPostDtos(
  rows: PostRow[],
  staffId: string,
  mediaBase: string,
): Promise<AdminPost[]> {
  const [posts, counts] = await Promise.all([
    postDtos(rows, staffId, mediaBase),
    openReportCounts(
      'post',
      rows.map((r) => r._id),
    ),
  ]);
  const byId = new Map(rows.map((r) => [String(r._id), r]));
  const staff = await loadAuthors(
    rows.flatMap((r) => [r.hiddenBy, r.deletedBy]).filter((x) => !!x) as Types.ObjectId[],
  );
  const restricted = new Map(
    (
      await User.find(
        { _id: { $in: rows.map((r) => r.authorId) }, feedRestrictedAt: { $ne: null } },
        { feedRestrictedAt: 1 },
      ).lean()
    ).map((u) => [String(u._id), u.feedRestrictedAt]),
  );
  return posts.map((p) => {
    const r = byId.get(p.id)!;
    const by = r.deletedBy ?? r.hiddenBy;
    return {
      ...p,
      status: r.status,
      hiddenAt: iso(r.hiddenAt),
      deletedAt: iso(r.deletedAt),
      removedAt: iso(r.removedAt),
      moderatedBy: by ? (staff.get(String(by)) ?? null) : null,
      openReports: counts.get(p.id) ?? 0,
      authorFeedRestrictedAt: iso(restricted.get(String(r.authorId))),
    };
  });
}

interface CommentRow {
  _id: Types.ObjectId;
  postId: Types.ObjectId;
  parentId?: Types.ObjectId | null;
  authorId: Types.ObjectId;
  body: string;
  status: Status;
  createdAt: Date;
  replyCount: number;
}

export async function adminCommentDtos(rows: CommentRow[]): Promise<AdminComment[]> {
  const [authors, counts] = await Promise.all([
    loadAuthors(rows.map((r) => r.authorId)),
    openReportCounts(
      'comment',
      rows.map((r) => r._id),
    ),
  ]);
  return rows.flatMap((r) => {
    const author: PublicUser | undefined = authors.get(String(r.authorId));
    if (!author) return [];
    return [
      {
        id: String(r._id),
        postId: String(r.postId),
        parentId: r.parentId ? String(r.parentId) : null,
        author,
        body: r.body,
        createdAt: r.createdAt.toISOString(),
        mine: false,
        canDelete: r.status !== 'deleted',
        replyCount: r.replyCount,
        status: r.status,
        openReports: counts.get(String(r._id)) ?? 0,
      },
    ];
  });
}

interface StoryRow {
  _id: Types.ObjectId;
  authorId: Types.ObjectId;
  media: unknown;
  caption?: string | null;
  isChallenge: boolean;
  pinned: boolean;
  status: Status;
  createdAt: Date;
  expiresAt: Date;
}

export async function adminStoryDtos(rows: StoryRow[], mediaBase: string): Promise<AdminStory[]> {
  const [authors, counts] = await Promise.all([
    loadAuthors(rows.map((r) => r.authorId)),
    openReportCounts(
      'story',
      rows.map((r) => r._id),
    ),
  ]);
  return rows.flatMap((r) => {
    const author = authors.get(String(r.authorId));
    if (!author) return [];
    return [
      {
        ...storyDto(r, '', mediaBase),
        author,
        status: r.status,
        pinned: r.pinned,
        openReports: counts.get(String(r._id)) ?? 0,
      },
    ];
  });
}

import type { Role } from '../../contract';
import type { ReportedType } from './reported';
import { HttpError } from '../../lib/http-error';
import { Comment } from '../../models/comment';
import type { ReportDoc } from '../../models/report';
import { Story } from '../../models/story';
import { loadVisiblePost } from './posts';
import { reportedIds } from './reported';
import { hiddenAuthorsFor } from './visibility';

const isId = (s: string) => /^[0-9a-f]{24}$/i.test(s);
const isStaff = (role: string) => role === 'owner' || role === 'admin';

const NOT_FOUND = {
  post: ['Post not found', 'post_not_found'],
  story: ['Story not found', 'story_not_found'],
  comment: ['Comment not found', 'comment_not_found'],
} as const;

/** What a report keeps of the content, copied when the report is filed. */
export interface ReportTarget {
  authorId: string;
  authorRole: Role;
  postId: string | null;
  text: string;
  media: NonNullable<ReportDoc['snapshot']>['media'];
  contentCreatedAt: Date;
  expiresAt: Date | null;
}

/**
 * The content this member may report: visible to them, not theirs, not staff-written.
 * Anything else is the same generic 404, so a report cannot probe hidden or staff content.
 */
export async function resolveReportTarget(
  meId: string,
  type: ReportedType,
  id: string,
  now: Date,
): Promise<ReportTarget> {
  const [msg, code] = NOT_FOUND[type];
  const notFound = () => new HttpError(404, msg, code);
  if (!isId(id)) throw notFound();
  let found: ReportTarget | null = null;
  if (type === 'post') {
    const post = await loadVisiblePost(meId, id);
    if (post) {
      found = {
        authorId: String(post.authorId),
        authorRole: post.authorRole,
        postId: null,
        text: post.caption ?? '',
        media: post.media?.[0] ?? null,
        contentCreatedAt: post.createdAt,
        expiresAt: null,
      };
    }
  } else if (type === 'story') {
    const [hidden, reported] = await Promise.all([
      hiddenAuthorsFor(meId),
      reportedIds(meId, 'story'),
    ]);
    const story = await Story.findOne({
      _id: id,
      status: 'published',
      expiresAt: { $gt: now },
    }).lean();
    if (story && !hidden.has(String(story.authorId)) && !reported.has(id)) {
      found = {
        authorId: String(story.authorId),
        authorRole: story.authorRole,
        postId: null,
        text: story.caption ?? '',
        media: story.media,
        contentCreatedAt: story.createdAt,
        expiresAt: story.expiresAt,
      };
    }
  } else {
    const comment = await Comment.findOne({ _id: id, status: 'published' }).lean();
    const post = comment ? await loadVisiblePost(meId, String(comment.postId)) : null;
    if (comment && post) {
      const [hidden, reported] = await Promise.all([
        hiddenAuthorsFor(meId),
        reportedIds(meId, 'comment'),
      ]);
      if (!hidden.has(String(comment.authorId)) && !reported.has(id)) {
        found = {
          authorId: String(comment.authorId),
          authorRole: comment.authorRole,
          postId: String(comment.postId),
          text: comment.body,
          media: null,
          contentCreatedAt: comment.createdAt,
          expiresAt: null,
        };
      }
    }
  }
  if (!found) throw notFound();
  if (found.authorId === meId)
    throw new HttpError(400, 'You cannot report yourself', 'report_self');
  if (isStaff(found.authorRole)) throw notFound();
  return found;
}

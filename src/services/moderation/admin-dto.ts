import type { AdminReport, Role } from '../../contract';
import { BuddyProfile } from '../../models/buddy-profile';
import { Comment } from '../../models/comment';
import { Post } from '../../models/post';
import { Report, type ReportDoc } from '../../models/report';
import { Story } from '../../models/story';
import { User } from '../../models/user';
import { embeddedMediaDto } from '../feed/dto';

const pub = (u: { _id: unknown; firstName: string; role: Role }) => ({
  id: String(u._id),
  firstName: u.firstName,
  role: u.role,
});

type Current = NonNullable<AdminReport['targetContent']>['currentStatus'];

/** Status of the live document: `expired` once a story is past its time, `gone` once it no longer exists. */
async function currentStatuses(docs: ReportDoc[], now: Date): Promise<Map<string, Current>> {
  const ids = (type: string) => docs.filter((r) => r.targetType === type).map((r) => r.targetId);
  const [posts, stories, comments] = await Promise.all([
    Post.find({ _id: { $in: ids('post') } }, { status: 1 }).lean(),
    Story.find({ _id: { $in: ids('story') } }, { status: 1, expiresAt: 1 }).lean(),
    Comment.find({ _id: { $in: ids('comment') } }, { status: 1 }).lean(),
  ]);
  const out = new Map<string, Current>();
  for (const p of posts) out.set(String(p._id), p.status);
  for (const c of comments) out.set(String(c._id), c.status);
  for (const s of stories) out.set(String(s._id), s.expiresAt <= now ? 'expired' : s.status);
  for (const r of docs) {
    if (r.targetType === 'member' || out.has(String(r.targetId))) continue;
    const expires = r.snapshot?.expiresAt;
    out.set(
      String(r.targetId),
      r.targetType === 'story' && expires && expires <= now ? 'expired' : 'gone',
    );
  }
  return out;
}

/** Moderation rows. People are only id, firstName and role; content comes from the report's snapshot. */
export async function reportDtos(
  docs: (ReportDoc & { id: string })[],
  now: Date,
  mediaBase: string,
): Promise<AdminReport[]> {
  if (docs.length === 0) return [];
  const userIds = new Set<string>();
  for (const r of docs) {
    userIds.add(String(r.reporterId));
    userIds.add(String(r.snapshot?.authorId ?? r.targetId));
    if (r.reviewedBy) userIds.add(String(r.reviewedBy));
  }
  const members = docs.filter((r) => r.targetType === 'member').map((r) => r.targetId);
  const [users, profiles, openCounts, current] = await Promise.all([
    User.find({ _id: { $in: [...userIds] } }, { firstName: 1, role: 1 }).lean(),
    BuddyProfile.find({ memberId: { $in: members } }).lean(),
    Report.aggregate<{ _id: { t: string; id: unknown }; n: number }>([
      {
        $match: {
          status: 'open',
          $or: [...new Set(docs.map((r) => r.targetType))].map((t) => ({
            targetType: t,
            targetId: { $in: docs.filter((r) => r.targetType === t).map((r) => r.targetId) },
          })),
        },
      },
      { $group: { _id: { t: '$targetType', id: '$targetId' }, n: { $sum: 1 } } },
    ]),
    currentStatuses(docs, now),
  ]);
  const byId = new Map(users.map((u) => [String(u._id), u]));
  const profileOf = new Map(profiles.map((p) => [String(p.memberId), p]));
  const openOn = new Map(openCounts.map((c) => [`${c._id.t}:${String(c._id.id)}`, c.n]));

  return docs.map((r) => {
    const isMember = r.targetType === 'member';
    const authorId = String(isMember ? r.targetId : (r.snapshot?.authorId ?? ''));
    const target = byId.get(authorId);
    const reporter = byId.get(String(r.reporterId));
    const prof = isMember ? profileOf.get(String(r.targetId)) : undefined;
    const reviewer = r.reviewedBy ? byId.get(String(r.reviewedBy)) : undefined;
    const snap = r.snapshot;
    return {
      id: r.id,
      targetType: r.targetType,
      target: target ? pub(target) : null,
      targetProfile: prof ? { usualSlot: prof.usualSlot, goal: prof.goal, bio: prof.bio } : null,
      reporter: reporter
        ? pub(reporter)
        : { id: String(r.reporterId), firstName: '', role: 'member' },
      reason: r.reason,
      note: r.note ?? null,
      context: r.context ?? null,
      status: r.status,
      action: r.action ?? null,
      actions: r.actions ?? [],
      targetContent:
        !isMember && snap
          ? {
              kind: r.targetType as 'post' | 'story' | 'comment',
              id: String(r.targetId),
              postId: snap.postId ? String(snap.postId) : null,
              text: snap.text ?? '',
              media: snap.media ? embeddedMediaDto(snap.media, mediaBase) : null,
              contentCreatedAt: snap.contentCreatedAt.toISOString(),
              currentStatus: current.get(String(r.targetId)) ?? 'gone',
            }
          : null,
      createdAt: r.createdAt.toISOString(),
      reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
      reviewedBy: reviewer ? pub(reviewer) : null,
      reviewNote: r.reviewNote ?? null,
      openReportsOnTarget: openOn.get(`${r.targetType}:${String(r.targetId)}`) ?? 0,
    };
  });
}

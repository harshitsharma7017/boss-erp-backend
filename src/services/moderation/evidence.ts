import type { ClientSession } from 'mongoose';
import { evidenceRetainUntil } from '../../domain/feed/moderation';
import { Media } from '../../models/media';
import { Report } from '../../models/report';

/**
 * Called inside the review transaction after the report row is updated. An actioned review keeps
 * the files for the retention period; a dismissal frees them unless another report is still open.
 */
export async function releaseEvidence(
  target: { targetType: 'member' | 'post' | 'story' | 'comment'; targetId: string },
  outcome: 'actioned' | 'dismissed',
  now: Date,
  session: ClientSession,
): Promise<void> {
  const type = target.targetType;
  if (type !== 'post' && type !== 'story') return;
  const filter = { 'attachedTo.type': type, 'attachedTo.id': target.targetId };
  if (outcome === 'actioned') {
    await Media.updateMany(
      filter,
      { $set: { evidenceHold: false, retainUntil: evidenceRetainUntil(now) } },
      { session },
    );
    return;
  }
  const stillOpen = await Report.exists({
    targetType: target.targetType,
    targetId: target.targetId,
    status: 'open',
  }).session(session);
  if (!stillOpen) {
    await Media.updateMany(filter, { $set: { evidenceHold: false } }, { session });
  }
}

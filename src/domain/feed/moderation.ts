import { REPORT_REASONS } from '../../contract';
import { EVIDENCE_RETENTION_DAYS } from './constants';

export const CONTENT_STATUSES = ['published', 'removed', 'hidden', 'deleted'] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];
export type ModerationOp = 'hide' | 'unhide' | 'delete';

export type Transition = ContentStatus | 'noop' | { error: 'content_deleted' };

/** Status after a staff op. `deleted` is terminal; an op that changes nothing is `noop`. */
export function contentTransition(status: ContentStatus, op: ModerationOp): Transition {
  if (status === 'deleted') return op === 'delete' ? 'noop' : { error: 'content_deleted' };
  if (op === 'delete') return 'deleted';
  if (op === 'hide') return status === 'published' ? 'hidden' : 'noop';
  return status === 'hidden' ? 'published' : 'noop';
}

export type ReportAction =
  'none' | 'buddy_restricted' | 'content_hidden' | 'content_deleted' | 'feed_restricted';

/** Most severe first. */
const SEVERITY: readonly ReportAction[] = [
  'content_deleted',
  'feed_restricted',
  'content_hidden',
  'buddy_restricted',
  'none',
];

export type OutcomeResult =
  | { ok: true; actions: ReportAction[]; summary: ReportAction }
  | { ok: false; code: 'validation_error' };

export function reviewOutcome(input: {
  outcome: 'dismissed' | 'actioned';
  targetType: 'member' | 'post' | 'story' | 'comment';
  contentAction?: 'hide' | 'delete' | undefined;
  restrictFeed?: boolean | undefined;
  restrictBuddy?: boolean | undefined;
}): OutcomeResult {
  const isContent = input.targetType !== 'member';
  if (input.restrictBuddy && isContent) return { ok: false, code: 'validation_error' };
  if (input.contentAction && !isContent) return { ok: false, code: 'validation_error' };
  if (input.outcome === 'dismissed') return { ok: true, actions: [], summary: 'none' };
  const picked = new Set<ReportAction>();
  if (input.contentAction === 'hide') picked.add('content_hidden');
  if (input.contentAction === 'delete') picked.add('content_deleted');
  if (input.restrictFeed) picked.add('feed_restricted');
  if (input.restrictBuddy) picked.add('buddy_restricted');
  const actions = SEVERITY.filter((a) => picked.has(a));
  if (actions.length === 0) return { ok: true, actions: ['none'], summary: 'none' };
  return { ok: true, actions, summary: actions[0]! };
}

export function evidenceRetainUntil(at: Date): Date {
  return new Date(at.getTime() + EVIDENCE_RETENTION_DAYS * 86_400_000);
}

/** Content reports cannot use `fake_profile`. */
export function reasonsFor(targetType: 'member' | 'post' | 'story' | 'comment') {
  return targetType === 'member'
    ? [...REPORT_REASONS]
    : REPORT_REASONS.filter((r) => r !== 'fake_profile');
}

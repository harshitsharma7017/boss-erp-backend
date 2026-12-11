import { DECLINE_COOLDOWN_DAYS, DAY_MS, INVITE_DAILY_LIMIT, MAX_PENDING_SENT } from './constants';

export type InviteErrorCode =
  | 'candidate_unavailable'
  | 'invite_pending'
  | 'already_matched'
  | 'invite_cooldown'
  | 'invite_limit'
  | 'too_many_pending';

export type InviteDecision =
  | { kind: 'create' }
  | { kind: 'auto_match'; reverseInviteId: string }
  | { kind: 'error'; code: InviteErrorCode };

/**
 * candidate is null when the target is not a ranked candidate for me (blocked, ineligible,
 * women-only mismatch or score under 50): one code so a block is never revealed.
 */
export function decideInvite(input: {
  now: Date;
  sentLast24h: number;
  pendingSent: number;
  existingPending: 'none' | 'same' | 'reverse';
  reverseInviteId?: string | null;
  matched: boolean;
  declinedByTargetAt: Date | null;
  candidate: unknown | null;
}): InviteDecision {
  const err = (code: InviteErrorCode): InviteDecision => ({ kind: 'error', code });
  if (!input.candidate) return err('candidate_unavailable');
  if (input.matched) return err('already_matched');
  if (input.existingPending === 'same') return err('invite_pending');
  if (input.existingPending === 'reverse' && input.reverseInviteId) {
    return { kind: 'auto_match', reverseInviteId: input.reverseInviteId };
  }
  if (
    input.declinedByTargetAt &&
    input.now.getTime() - input.declinedByTargetAt.getTime() < DECLINE_COOLDOWN_DAYS * DAY_MS
  ) {
    return err('invite_cooldown');
  }
  if (input.sentLast24h >= INVITE_DAILY_LIMIT) return err('invite_limit');
  if (input.pendingSent >= MAX_PENDING_SENT) return err('too_many_pending');
  return { kind: 'create' };
}

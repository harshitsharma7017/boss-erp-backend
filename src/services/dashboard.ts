import type { MemberDashboard } from '../contract';
import { todayIst } from '../domain/roster-rules';
import { GymEventModel, type EventRow } from '../models/event';
import { Story } from '../models/story';
import { myRank } from './checkins/rank';
import { streakFor } from './checkins/stats';
import { daySummary } from './diet/summary';
import { eventDto } from './events/events';
import { feedEligibilityFor } from './feed/eligible';

/** Member Home above the fold: own streak and rank, the next three events, Community access. */
export async function memberDashboard(
  memberId: string,
  now: Date,
  mediaBase: string,
): Promise<MemberDashboard> {
  const today = todayIst(now);
  const [streak, rank, events, eligibility, nutrition] = await Promise.all([
    streakFor(memberId, today),
    myRank(memberId, today),
    GymEventModel.find({ status: 'scheduled', endsAt: { $gt: now } })
      .sort({ startsAt: 1, _id: 1 })
      .limit(3)
      .lean(),
    feedEligibilityFor(memberId, now),
    daySummary(memberId, today),
  ]);
  const challenge = eligibility.ok
    ? await Story.findOne(
        { pinned: true, isChallenge: true, status: 'published', expiresAt: { $gt: now } },
        { authorId: 1 },
      ).lean()
    : null;
  return {
    today,
    streak,
    rank,
    nutrition,
    events: (events as EventRow[]).map((e) => eventDto(e, mediaBase)),
    community: {
      eligible: eligibility.ok,
      reason: eligibility.ok ? null : eligibility.reason,
      challenge: challenge
        ? { authorId: String(challenge.authorId), storyId: String(challenge._id) }
        : null,
    },
  };
}
